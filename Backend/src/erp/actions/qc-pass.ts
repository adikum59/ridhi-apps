/* ACTION · QC PASS — one QC check saved out of "Waiting for QC" (3 Dec).
 *
 * Today (Replenish-App/src/app/production/quality-control.js, qcInboxSave + qcCheckRecords) the page works out what is
 * still waiting on ONE Job Work row (or one cutting entry marked qcDirect) from its own copy of the registers, then writes
 * 1 to 3 records under pt_qcChecks in one multi-path patch: the check (passed / alteration / rejected) and a "send" record
 * per dept (spotting, touching). Nothing else is written: no stock movement, no issuance (alteration issue is its own form).
 *
 * Here, in ONE database transaction, as the signed-in person:
 *   1. the right is checked: admin, "Can edit production entries" (prodEdit), or the QC tab — what shows the page's buttons;
 *      never a vendor
 *   2. one lock per SKU (pg_advisory_xact_lock) so two people checking the same SKU go one after the other — what the
 *      page's register hold ('qc') does
 *   3. the row, every Job Work row and qcDirect cutting entry of that SKU, and every QC check of that SKU are read FRESH;
 *      "waiting" is worked out exactly as the page does (qcInboxEntries: receipts from 05/10/2026 IST, LEG- orders count
 *      every receipt, capped at receivedPieces, minus checks against the row, minus old-form checks oldest row first)
 *   4. if a record of this request is already there, it is a repeat: nothing is written twice
 *   5. each record is written with compare-and-set on an empty path (core.rt_cas): 'changed' undoes the whole action
 * Any failure anywhere: nothing at all is saved. Record shapes are exactly the page's. */

import type { Sql } from '../../lib/pg.ts';

export interface QcPassInput {
  requestId: string;
  baseId: string;                       // pt_baseData id, or a pt_cuttingData id (fromCut)
  fromCut?: boolean;
  id?: string;                          // the page's draft id (qc_…); else one is made from requestId
  passed?: number | string; forAlteration?: number | string; rejected?: number | string;
  spotting?: number | string; touching?: number | string;
  checkedBy?: string; remarks?: string; rejWhy?: string; rejNote?: string;
  date?: string;                        // admin only, YYYY-MM-DD
}

export const REJ_REASONS = ['Stitching fault', 'Fabric fault or hole', 'Print fault', 'Stain', 'Wrong size', 'Torn or burnt', 'Other'];
export const NO_RIGHT = 'Saving a QC check needs permission. Ask an admin to give you the QC tab or "Can edit production entries".';
export const QC_INBOX_FROM = '2026-10-05';
const IST = 5.5 * 3600_000;
const SPLIT = ['passed', 'forAlteration', 'rejected', 'spotting', 'touching'] as const;
const DEPTS = ['spotting', 'touching'] as const;
const KEY_OK = /^[^/\s.#$[\]][^/.#$[\]]{0,199}$/;
const ID_OK = /^qc_[a-z0-9]{4,40}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const pcs = (v: unknown) => parseInt(String(v ?? ''), 10) || 0;          // qcPcs
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };   // ptNum
const norm = (v: unknown) => String(v == null ? '' : v).trim().toUpperCase();         // qcNorm / obUC
const p2 = (n: number) => String(n).padStart(2, '0');

/** ptDtMs, read in India time: "26/08/2026, 15:20" day first; else an ISO date. */
export function dtMs(s: unknown): number {
  if (!s) return 0;
  const m = String(s).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0)) - IST;
  const t = Date.parse(String(s));
  return Number.isNaN(t) ? 0 : t;
}
/** ptNow in India: DD/MM/YYYY, HH:MM. With a picked day (ptStampFrom): that day, the time now. */
export function istStamp(ms: number, day?: string): string {
  const d = new Date(ms + IST);
  let [y, mo, dd] = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
  if (day) [y, mo, dd] = day.split('-').map(Number) as [number, number, number];
  return `${p2(dd || 1)}/${p2(mo || 1)}/${y}, ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}
const fromMs = () => Date.parse(QC_INBOX_FROM + 'T00:00:00Z') - IST;

/** repRecvParts: when the pieces of one row came back. */
export function recvParts(r: any): { ms: number; pcs: number }[] {
  const got = num(r && r.receivedPieces);
  if (!(got > 0)) return [];
  const list = (Array.isArray(r.receipts) ? r.receipts : Object.values(r.receipts || {}))
    .map((x: any) => ({ ms: x && x.at ? dtMs(x.at) : 0, pcs: num(x && x.qty) })).filter((x: any) => x.ms && x.pcs > 0)
    .sort((a: any, b: any) => a.ms - b.ms);
  const out: { ms: number; pcs: number }[] = [];
  let left = got;
  for (const x of list) { if (left <= 0) break; const p = Math.min(x.pcs, left); out.push({ ms: x.ms, pcs: p }); left -= p; }
  if (left > 0) out.push({ ms: r.receivingDate ? dtMs(r.receivingDate) : 0, pcs: left });
  return out;
}

export interface QcEntry { r: any; since: number; accepted: number; wait: number; last: number }

/** qcInboxEntries over the given rows (keyed by id), cutting entries and checks. Pure. */
export function inboxEntries(base: Record<string, any>, cut: Record<string, any>, checks: any[], nowMs: number): QcEntry[] {
  const from = fromMs();
  const took = new Map<string, number>();
  checks.forEach(c => { if (c && c.baseId) took.set(c.baseId, (took.get(c.baseId) || 0) + num(c.checked)); });
  const out: QcEntry[] = [];
  for (const [k, r0] of Object.entries(base || {})) {
    if (!r0 || typeof r0 !== 'object') continue;
    const r = { ...r0, id: r0.id || k };
    let since = 0, last = 0;
    const legacy = /^LEG-/i.test(String(r.orderNo || ''));
    recvParts(r).forEach(p => { if (legacy || p.ms >= from) { since += p.pcs; if (p.ms > last) last = p.ms; } });
    since = Math.min(since, num(r.receivedPieces));
    const accepted = took.get(r.id) || 0, wait = Math.max(0, since - accepted);
    if (!(since > 0)) continue;
    out.push({ r, since, accepted, wait, last });
  }
  for (const [k, c] of Object.entries(cut || {})) {
    const id = c && (c.id || k); if (!id || !c.qcDirect || !c.orderNo) continue;
    const ms = dtMs(c.cutDate) || dtMs(c.addedAt) || 0; if (ms && ms < from) continue;
    const n = num(c.pieces), accepted = took.get(id) || 0, wait = Math.max(0, n - accepted);
    if (!(n > 0)) continue;
    out.push({ r: { id, sku: c.sku, orderNo: c.orderNo, articleType: c.articleType || '', articleSubtype: c.articleSubtype || '', color: c.color || '', size: c.size || '',
      empName: 'Cut after embroidery', receivedPieces: n, fromCut: true, ...(c.test ? { test: true } : {}) }, since: n, accepted, wait, last: ms || nowMs });
  }
  out.sort((a, b) => a.last - b.last);
  const free = new Map<string, number>();
  checks.forEach(c => { if (!c || c.baseId || !c.orderNo || dtMs(c.date) < from) return;
    const k = norm(c.orderNo) + '|' + norm(c.sku); free.set(k, (free.get(k) || 0) + num(c.checked)); });
  if (free.size) out.forEach(x => { const k = norm(x.r.orderNo) + '|' + norm(x.r.sku), f = free.get(k) || 0; if (!f) return;
    const take = Math.min(f, x.wait); x.wait -= take; x.accepted += take; free.set(k, f - take); });
  return out;
}

/** Plain-words reason the input cannot be used, or ''. (Shape only; the waiting pieces are checked under the lock.) */
export function checkQcInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!KEY_OK.test(String(x.baseId || ''))) return 'Which entry is this? Press Refresh and try again.';
  if (x.id !== undefined && !ID_OK.test(String(x.id))) return 'The check id looks wrong. Refresh the page and try again.';
  if (x.date !== undefined && x.date !== '' && !DAY.test(String(x.date))) return 'The date must look like 2026-12-03.';
  for (const k of SPLIT) { const v = x[k]; if (v !== undefined && v !== null && v !== '' && !Number.isFinite(Number(v))) return 'Passed, alteration, rejected, spotting and touching must be whole numbers.'; }
  for (const k of ['checkedBy', 'remarks', 'rejNote']) if (x[k] !== undefined && String(x[k]).length > 500) return 'A text box is too long (500 letters at most).';
  return '';
}

/** qcInboxRefusal: why this split cannot be saved against this entry, or ''. Pure. */
export function qcRefusal(e: QcEntry | undefined, x: QcPassInput): string {
  if (!e || !(e.wait > 0)) return 'That entry is no longer waiting — press Refresh.';
  if (SPLIT.some(k => pcs(x[k]) < 0)) return 'Passed, alteration, rejected, spotting and touching cannot be negative.';
  const q = SPLIT.reduce((a, k) => a + pcs(x[k]), 0);
  if (!(q > 0)) return 'Type how many pieces passed, or went for alteration, rejected, spotting or touching.';
  if (q > e.wait) return `Passed + alteration + rejected + spotting + touching is ${q} — only ${e.wait} piece(s) of this entry are waiting.`;
  const rj = pcs(x.rejected), why = String(x.rejWhy || '').trim(), note = String(x.rejNote || '').trim();
  if (rj > 0 && !REJ_REASONS.includes(why)) return `Pick why the ${rj} piece(s) were rejected.`;
  if (rj > 0 && why === 'Other' && !note) return 'Type a short note saying why — "Other" needs one.';
  return '';
}

/** The page's check id from the request: same request, same id (that is what makes a repeat write nothing twice). */
export function idFromRequest(requestId: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < requestId.length; i++) { const c = requestId.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 ^ c, 2246822519) >>> 0; }
  return 'qc_' + h1.toString(36) + h2.toString(36);
}

export interface SkuParts { at: string; sub: string; col: string; size: string; brand: string }

/** qcCheckRecords: every record, in the page's shape. Spotting/touching ids are the check id + 's' / 't' always. Pure. */
export function planQcRecords(r: any, x: QcPassInput, id: string, date: string, by: string, nowIso: string, parts: SkuParts | null): Record<string, any>[] {
  const p = parts || { at: '', sub: '', col: '', size: '', brand: '' };
  const common: Record<string, any> = {
    date, checkedBy: String(x.checkedBy || '').trim() || by.split('@')[0], brand: p.brand,
    articleType: p.at || r.articleType || '', subtype: p.sub || r.articleSubtype || '', color: p.col || r.color || '', size: p.size || r.size || '',
    sku: norm(r.sku), ...(r.orderNo ? { orderNo: norm(r.orderNo) } : {}),
    baseId: r.id, karigar: r.empName || '', from: 'waiting', ...(r.test ? { test: true } : {}),
    addedBy: by, addedAt: nowIso,
  };
  const ok = pcs(x.passed), al = pcs(x.forAlteration), rj = pcs(x.rejected), kept = ok + al + rj;
  const why = String(x.rejWhy || '').trim(), note = String(x.rejNote || '').trim();
  const recs: Record<string, any>[] = [];
  if (kept > 0) recs.push({ id, ...common, checked: kept, ok, forAlteration: al, rejected: rj,
    remarks: String(x.remarks || '').trim() || 'Accepted from Waiting for QC',
    ...(rj > 0 && why ? { rejWhy: why, ...(note ? { rejNote: note } : {}) } : {}) });
  for (const d of DEPTS) {
    const n = pcs(x[d]); if (!(n > 0)) continue;
    recs.push({ id: id + d[0], ...common, checked: n, ok: 0, forAlteration: 0, rejected: 0, dept: d, [d]: n,
      remarks: 'Sent to ' + d + ' from Waiting for QC' });
  }
  return recs;
}

export interface QcPerms { admin?: boolean; prodEdit?: boolean; tabs?: string[]; vendor?: boolean }
export const mayQc = (p: QcPerms | null) => !!p && !p.vendor && !!(p.admin || p.prodEdit || (Array.isArray(p.tabs) && p.tabs.includes('qc')));

export interface QcDeps {
  /** one transaction as the signed-in person (PgDb.tx with asEmail) */
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  now: () => number;
  /** the person's rights as the server reads them (pt_perms) */
  perms: (email: string) => Promise<QcPerms | null>;
  /** the cutting SKU master's parts for a SKU (cutSkuOf), or null — the base row is used then, brand '' */
  skuParts?: (sql: Sql, sku: string) => Promise<SkuParts | null>;
}

export async function qcPass(email: string, x: QcPassInput, d: QcDeps): Promise<{ ok: true; ids: string[]; repeat: boolean }> {
  const bad = checkQcInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!mayQc(p)) throw new Error(NO_RIGHT);
  if (x.date && !p!.admin) throw new Error('Only an admin can save a QC check on another day.');
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString();
  const id = x.id || idFromRequest(x.requestId);

  return d.tx(async sql => {
    const get = async (path: string, by: string | null = null, eq: unknown = null) =>
      (await sql.query('select core.rt_get($1, $2, $3::jsonb, null) as v', [path, by, eq == null ? null : JSON.stringify(eq)]))[0]?.v ?? null;
    const cas = async (path: string, expect: unknown, next: unknown) =>
      String((await sql.query('select core.rt_cas($1, $2::jsonb, $3::jsonb) as r', [path, JSON.stringify(expect), JSON.stringify(next)]))[0]?.r ?? '');

    const row = await get((x.fromCut ? 'pt_cuttingData/' : 'pt_baseData/') + x.baseId);
    if (!row || typeof row !== 'object') throw new Error('That entry is no longer waiting — press Refresh.');
    const SKU = norm(row.sku);
    if (!SKU) throw new Error('That entry has no SKU — it cannot be checked here.');
    await sql.query('select pg_advisory_xact_lock(hashtext($1))', ['qc|' + SKU]);   // one QC save per SKU at a time

    const asMap = (v: any): Record<string, any> => (v && typeof v === 'object' ? (Array.isArray(v) ? Object.fromEntries(v.map((o: any, i: number) => [o?.id || String(i), o])) : v) : {});
    const checksMap = asMap(await get('pt_qcChecks', 'sku', SKU));
    const checks = Object.entries(checksMap).map(([k, c]) => (c && typeof c === 'object' ? { ...c, id: c.id || k } : null)).filter(Boolean);
    const want = [id, id + 's', id + 't'];
    // a repeat is found by the ids themselves (path reads), so it is found even if the entry's SKU was changed since
    const mine: string[] = [];
    for (const w of want) if (await get('pt_qcChecks/' + w) != null) mine.push(w);
    if (mine.length) return { ok: true as const, ids: mine, repeat: true };

    const skus = Array.from(new Set([SKU, String(row.sku)]));
    const base: Record<string, any> = {}, cut: Record<string, any> = {};
    for (const s of skus) { Object.assign(base, asMap(await get('pt_baseData', 'sku', s))); Object.assign(cut, asMap(await get('pt_cuttingData', 'sku', s))); }
    (x.fromCut ? cut : base)[x.baseId] = row;                     // the row as just read, whatever its SKU spelling
    const e = inboxEntries(base, cut, checks, nowMs).find(y => y.r.id === x.baseId && !!y.r.fromCut === !!x.fromCut);
    const why = qcRefusal(e, x);
    if (why) throw new Error(why);

    const parts = d.skuParts ? await d.skuParts(sql, SKU) : null;
    const date = x.date ? istStamp(nowMs, x.date) : istStamp(nowMs);
    const recs = planQcRecords(e!.r, x, id, date, email, nowIso, parts);
    for (const rec of recs) {
      if (await cas('pt_qcChecks/' + rec.id, null, rec) === 'changed') throw new Error('This QC check was changed by someone else — nothing was saved. Press Refresh and try again.');
    }
    return { ok: true as const, ids: recs.map(r => r.id as string), repeat: false };
  }, email);
}
