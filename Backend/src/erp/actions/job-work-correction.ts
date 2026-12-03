/* ACTION · JOB WORK CORRECTION REQUESTS — ask / approve / reject / close (3 Dec, Phase D).
 *
 * Today (Replenish-App/src/app/production/job-work-corrections.js) the page:
 *   ask      jwCorrAsk     one put of pt_jwCorrReqs/<id>, checked against the page's own copy of the requests (two tabs
 *                          can both ask for the same entry)
 *   approve  jwCorrApprove one ptPatch of the entry (pt_baseData/<row>) and the request, checked against the page's copy of
 *                          the entry and the request — somebody else's edit in between, or a second approve, is overwritten
 *   reject   jwCorrReject  one put of the request
 *   close    jwCorrClose   one put of the request, with the pay difference (debit) worked out from pt_rateList
 * The right to approve (ptCanEdit: admin or prodEdit), the admin-only keys and "not your own request" are only checked in
 * the browser.
 *
 * Here, in ONE database transaction, as the signed-in person:
 *   - the rights are checked by the server
 *   - the entry and the request are read FRESH (core.rt_get) and written with compare-and-set (core.rt_cas): if anybody
 *     changed either since it was read, the whole action is undone ("changed by someone else — nothing was saved")
 *   - every record keeps EXACTLY the shape the page writes (request, snapshot, clean change strings, rej* fields, the
 *     'DD/MM/YYYY, HH:MM' stamps in India time), so every screen and finance-hr.js keep reading them as before
 * Repeat-safety: a repeat of the same ask (same person, same entry, same change, same reason) hands back the waiting
 * request instead of a second one; a repeat of the same answer by the same person is "already done", nothing written.
 * Numbers: none. Since the 3 Dec review the ask's id is 'jwc_' + the request's key (tx-kit requestKey), not time + random
 * letters: a repeat finds its own request by path even after it was answered or the server restarted.
 *
 * Lookups the page does from its own memory come in as deps (the coordinator wires them):
 *   skuOf (master SKU, cutSkuOf), orderCapErr (bdGuard), qcTook (qcTookOf), recycle (the recycle-bin copy ptPatch makes).
 * When one is missing and needed, the action refuses in plain words — it never skips a check. */

import type { Sql } from '../../lib/pg.ts';
import { requestKey, stableId } from './tx-kit.ts';

export type JwcOp = 'ask' | 'approve' | 'reject' | 'close';
export interface JwcInput {
  requestId: string;
  op: JwcOp;
  rowId?: string;                     // ask: the entry (pt_baseData/<rowId>)
  change?: Record<string, unknown>;   // ask: the dialog's values (the 8 fields, rejWhy, rejNote)
  why?: string;                       // ask
  kind?: string;                      // ask: 'delete' to ask for the whole entry to go
  id?: string;                        // approve / reject / close: the request (pt_jwCorrReqs/<id>)
  note?: string;                      // reject: why refused
  lineHold?: boolean;                 // the page's lineHold switch (one number rule, one date rule, reasons for rejects)
}
export interface JwcPerms { admin?: boolean; prodEdit?: boolean; vendor?: boolean; tabs?: string[]; replTabs?: string[] }
export interface SkuMaster { articleType?: string; subtype?: string; color?: string; size?: string }

export const JWC_FIELDS = ['empName', 'issuePieces', 'receivedPieces', 'rejectionPieces', 'remarks', 'sku', 'issueDate', 'receivingDate'] as const;
export const JWC_ADMIN_ONLY = ['sku', 'issueDate', 'receivingDate'];
export const REJ_REASONS = ['Stitching fault', 'Fabric fault or hole', 'Print fault', 'Stain', 'Wrong size', 'Torn or burnt', 'Other'];
export const PT_NO_EDIT = 'Changing an entry needs permission. Ask an admin to switch on '
  + '"Can edit production entries" for your account — you can still add new entries.';
const NO_SCREEN = 'This screen is not open to your account.';
const CHANGED = 'was changed by someone else just now — nothing was saved. Press Refresh and try again.';

const KEY_OK = /^[^/\s.#$[\]][^/.#$[\]]{0,199}$/;
const CHANGE_KEYS = new Set<string>([...JWC_FIELDS, 'rejWhy', 'rejNote']);
const PIECES = ['issuePieces', 'receivedPieces', 'rejectionPieces'];
const DATES = ['issueDate', 'receivingDate'];

/* ---- the page's small helpers, the same rules ---- */
export const ptNum = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const obUC = (s: unknown) => String(s == null ? '' : s).trim().toUpperCase();
const p2 = (n: number) => String(n).padStart(2, '0');
const nf = (n: number) => Number(n).toLocaleString('en-IN');
const ist = (ms: number) => new Date(ms + 5.5 * 3600_000);          // read with getUTC* = India wall clock
const DMY = /(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/;

/** 'DD/MM/YYYY, HH:MM' in India time (ptNow on a browser in India). */
export function ptNow(ms: number): string {
  const d = ist(ms);
  return `${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}, ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}
/** A stamp as YYYY-MM-DD, India day (ptIsoDate). '' when it is not a date. */
export function ptIsoDate(v: unknown): string {
  if (!v) return '';
  const m = String(v).match(DMY);
  if (m) { const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])); return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10); }
  const ms = Date.parse(String(v));
  return isNaN(ms) ? '' : ist(ms).toISOString().slice(0, 10);
}
/** Keep the time of day already on the record; only the day changes (ptStampFrom). India time when there is none. */
export function ptStampFrom(existing: unknown, yyyymmdd: unknown, nowMs: number): string {
  const [y, mo, d] = String(yyyymmdd).split('-').map(Number);
  let hh: number, mm: number;
  const m = existing ? String(existing).match(DMY) : null;
  if (m) { hh = +(m[4] || 0); mm = +(m[5] || 0); }
  else {
    const ms = existing ? Date.parse(String(existing)) : NaN;
    const t = ist(isNaN(ms) || !ms ? nowMs : ms); hh = t.getUTCHours(); mm = t.getUTCMinutes();
  }
  return `${p2(d || 1)}/${p2(mo || 1)}/${y}, ${p2(hh)}:${p2(mm)}`;
}
function ptNumErr(raw: unknown, label: string, zeroOk: boolean): string {
  const t = String(raw == null ? '' : raw).trim();
  if (!t) return zeroOk ? '' : `${label}: type a number.`;
  const n = Number(t);
  if (!Number.isFinite(n)) return `${label}: "${t}" is not a number.`;
  if (n < 0) return `${label} cannot be below 0 — you typed ${t}.`;
  if (!Number.isInteger(n)) return `${label} must be whole pieces — you typed ${t}.`;
  if (n === 0 && !zeroOk) return `${label} must be more than 0.`;
  return '';
}
const dayWords = (t: string) => { const [y, m, d] = t.split('-'); return `${d}/${m}/${y}`; };
function ptDateErr(ds: unknown, label: string, today: string): string {
  const t = String(ds == null ? '' : ds).trim().slice(0, 10);
  if (!t) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(t) ? new Date(t + 'T00:00:00Z') : null;
  if (!d || isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== t) return `${label}: "${t}" is not a date.`;
  if (t > today) return `${label} ${dayWords(t)} is in the future — pick today or an earlier day.`;
  return '';
}
function ptDateOrderErr(steps: [string, string][]): string {
  const set = steps.filter(([, d]) => String(d || '').trim());
  for (let i = 1; i < set.length; i++)
    if (set[i][1] < set[i - 1][1]) return `${set[i][0]} date ${dayWords(set[i][1])} is before the ${set[i - 1][0]} date ${dayWords(set[i - 1][1])}.`;
  return '';
}
/* ---- why rejected (reject-reason.js) ---- */
interface Reason { why: string; note: string; by?: string }
export const rejWhyOf = (v: any): Reason => ({ why: String((v && v.rejWhy) || '').trim(), note: String((v && v.rejNote) || '').trim() });
const rejWhyNeeded = (pcs: number, hold: boolean) => hold && pcs > 0;
function rejWhyErr(pcs: number, reason: Reason, hold: boolean): string {
  if (!rejWhyNeeded(pcs, hold)) return '';
  if (!REJ_REASONS.includes(reason.why)) return `Pick why the ${nf(pcs)} piece(s) were rejected.`;
  if (reason.why === 'Other' && !reason.note) return 'Type a short note saying why — "Other" needs one.';
  return '';
}
export function rejWhySaved(pcs: number, reason: Reason): Record<string, string> {
  if (!(pcs > 0) || !reason.why) return {};
  const out: Record<string, string> = { rejWhy: reason.why };
  if (reason.note) out.rejNote = reason.note;
  return out;
}
function rejLogTrimmed(log: Record<string, any>, most: number): Record<string, any> {
  const newestFirst = Object.entries(log).sort(([, a], [, b]) => String(b?.at).localeCompare(String(a?.at)));
  let over = newestFirst.reduce((t, [, x]) => t + ptNum(x?.pcs), 0) - most;
  const kept: Record<string, any> = {};
  for (const [id, x] of newestFirst) {
    const back = Math.max(0, Math.min(over, ptNum(x?.pcs)));
    over -= back;
    if (ptNum(x?.pcs) > back) kept[id] = back ? { ...x, pcs: ptNum(x.pcs) - back } : x;
  }
  return kept;
}
export function rejLogFor(row: any, rejected: number, reason: Reason, hold: boolean, nowIso: string, rejId: string): Record<string, unknown> {
  const before = ptNum(row.rejectionPieces), added = rejected - before;
  const log = row.rejections ? rejLogTrimmed(row.rejections, Math.min(before, rejected)) : null;
  if (!rejWhyNeeded(added, hold) || !reason.why) return log ? { rejections: log } : {};
  const line = Object.assign({ at: nowIso, pcs: added, why: reason.why, by: reason.by || '' }, reason.note ? { note: reason.note } : {});
  return { rejections: Object.assign({}, log, { [rejId]: line }) };
}

/** Plain-words reason the input cannot be used, or ''. */
export function checkJwcInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['ask', 'approve', 'reject', 'close'].includes(x.op)) return 'What should be done — ask, approve, reject or close?';
  if (x.lineHold !== undefined && typeof x.lineHold !== 'boolean') return 'The lineHold switch is wrong.';
  if (x.op === 'ask') {
    if (!KEY_OK.test(String(x.rowId || ''))) return 'Which entry?';
    if (x.kind !== undefined && x.kind !== '' && x.kind !== 'delete') return 'What to ask — a change or a delete?';
    if (typeof x.why !== 'string' || x.why.length > 1000) return 'Say what is wrong — the person approving it has to know.';
    const c = x.change ?? {};
    if (!c || typeof c !== 'object' || Array.isArray(c)) return 'The change sent is wrong.';
    for (const [k, v] of Object.entries(c)) {
      if (!CHANGE_KEYS.has(k)) return `"${k}" cannot be changed here.`;
      if (v !== null && v !== undefined && typeof v !== 'string' && typeof v !== 'number') return `${k}: the value sent is wrong.`;
      if (String(v ?? '').length > 500) return `${k}: too long.`;
    }
    return '';
  }
  if (!KEY_OK.test(String(x.id || '')) || !String(x.id).startsWith('jwc_')) return 'Which request?';
  if (x.op === 'reject' && (typeof x.note !== 'string' || x.note.length > 1000)) return 'Say why it is refused — the person who asked will see it.';
  return '';
}

/** The fields a request would actually change, as [field, from, to] (jwCorrDiff). Pure. */
export function jwcDiff(r: any, change: any): [string, string, string][] {
  const out: [string, string, string][] = [];
  for (const k of JWC_FIELDS) {
    if (!change || change[k] === undefined) continue;
    const now = DATES.includes(k) ? ptIsoDate(r[k]) : String(r[k] == null ? '' : r[k]);
    const to = String(change[k] == null ? '' : change[k]).trim();
    const same = PIECES.includes(k) ? ptNum(now) === ptNum(to) : k === 'sku' ? obUC(now) === obUC(to) : String(now).trim() === to;
    if (!same) out.push([k, now, to]);
  }
  return out;
}

const hasOf = (c: any) => (k: string) => c[k] !== undefined && c[k] !== null && String(c[k]).trim() !== '';
/** What the plan will need looked up: a new SKU's master row, and the order cap for a new issued figure. Pure. */
export function jwcNeeds(r: any, change: any): { sku?: string; cap?: { orderNo: string; sku: string; issued: number } } {
  const c = change || {}, has = hasOf(c), out: { sku?: string; cap?: { orderNo: string; sku: string; issued: number } } = {};
  const sku = has('sku') ? obUC(c.sku) : obUC(r.sku || '');
  if (sku !== obUC(r.sku || '')) out.sku = sku;
  const issued = has('issuePieces') ? parseInt(String(c.issuePieces), 10) : ptNum(r.issuePieces);
  if (r.orderNo && Number.isFinite(issued) && issued !== ptNum(r.issuePieces)) out.cap = { orderNo: String(r.orderNo), sku, issued };
  return out;
}

export interface PlanCtx {
  by?: string; lineHold: boolean; today: string; nowMs: number; nowIso: string; rejId: string;
  skuMaster?: SkuMaster | null;   // the new SKU's master row (null = not in the master)
  capErr?: string;                // the order cap's answer for the new issued figure
}
/** What the entry would become with these changes, checked the way the Edit box checks it (jwCorrPlan). Pure. */
export function planJwc(r: any, change: any, o: PlanCtx): { next: any } | { err: string } {
  const c = change || {}, has = hasOf(c);
  const name = has('empName') ? String(c.empName).trim() : (r.empName || '');
  const issued = has('issuePieces') ? parseInt(String(c.issuePieces), 10) : ptNum(r.issuePieces);
  const recv = has('receivedPieces') ? parseInt(String(c.receivedPieces), 10) : ptNum(r.receivedPieces);
  const rej = has('rejectionPieces') ? parseInt(String(c.rejectionPieces), 10) : ptNum(r.rejectionPieces);
  const sku = has('sku') ? obUC(c.sku) : obUC(r.sku || '');
  if (o.lineHold) {
    const iss = has('issueDate') ? String(c.issueDate).trim() : ptIsoDate(r.issueDate), rcv = has('receivingDate') ? String(c.receivingDate).trim() : ptIsoDate(r.receivingDate);
    const dateErr = (has('issueDate') ? ptDateErr(iss, 'Issue date', o.today) : '') || (has('receivingDate') ? ptDateErr(rcv, 'Receiving date', o.today) : '')
      || ((has('issueDate') || has('receivingDate')) ? ptDateOrderErr([['Issue', iss], ['Receiving', rcv]]) : '');
    if (dateErr) return { err: dateErr };
  }
  if (!name) return { err: 'Enter the karigar\'s name.' };
  if (o.lineHold) {
    const rules: [string, string, boolean][] = [['issuePieces', 'Issued pieces', false], ['receivedPieces', 'Received pieces', true], ['rejectionPieces', 'Rejected pieces', true]];
    const numErr = rules.map(([k, label, zeroOk]) => (has(k) ? ptNumErr(c[k], label, zeroOk) : '')).find(Boolean);
    if (numErr) return { err: numErr };
  }
  if (!Number.isFinite(issued) || issued < 1) return { err: 'Issued pieces must be at least 1.' };
  if (!Number.isFinite(recv) || recv < 0) return { err: 'Received pieces cannot be negative.' };
  if (!Number.isFinite(rej) || rej < 0) return { err: 'Rejected pieces cannot be negative.' };
  if (recv + rej > issued) return { err: `Received ${recv} plus rejected ${rej} is more than the ${issued} issued.` };
  const reason: Reason = Object.assign(rejWhyOf(c), { by: o.by });
  const whyErr = rejWhyErr(rej - ptNum(r.rejectionPieces), reason, o.lineHold);
  if (whyErr) return { err: whyErr };
  let at = r.articleType, sub = r.articleSubtype, col = r.color, sz = r.size;
  if (sku !== obUC(r.sku || '')) {
    const m = o.skuMaster;
    if (!m) return { err: `SKU ${sku} is not in the master database.` };
    at = m.articleType || ''; sub = m.subtype || ''; col = m.color || ''; sz = m.size || '';
  }
  if (r.orderNo && issued !== ptNum(r.issuePieces)) {
    if (o.capErr === undefined) return { err: 'The order\'s cap could not be checked on the server.' };
    if (o.capErr) return { err: o.capErr };
  }
  const pending = Math.max(0, issued - recv - rej);
  const next: any = Object.assign({}, r, {
    empName: name, sku, articleType: at, articleSubtype: sub, color: col, size: sz,
    issuePieces: issued, receivedPieces: recv, rejectionPieces: rej, pendingPieces: pending, frozen: pending <= 0,
    remarks: c.remarks !== undefined ? String(c.remarks || '').trim() : (r.remarks || ''),
  }, rejLogFor(r, rej, reason, o.lineHold, o.nowIso, o.rejId));
  if (has('issueDate')) next.issueDate = ptStampFrom(r.issueDate, c.issueDate, o.nowMs);
  if (c.receivingDate !== undefined) next.receivingDate = String(c.receivingDate || '').trim() ? ptStampFrom(r.receivingDate, c.receivingDate, o.nowMs) : '';
  if (next.frozen && !next.receivingDate) next.receivingDate = ptNow(o.nowMs);
  delete next._key;
  return { next };
}

/** The rate for this entry's work (jwCorrRateOf). Pure. */
export function jwcRateOf(L: any[][], r: any): number {
  const N = (x: unknown) => String(x == null ? '' : x).trim().toLowerCase(), ap = N(r.empType);
  const x = L.find(x => N(x[0]) === N(r.articleType) && N(x[1]) === N(r.articleSubtype) && N(x[2]) === N(r.size) && N(x[3]) === ap)
    || L.find(x => N(x[1]) === N(r.articleSubtype) && N(x[2]) === N(r.size) && N(x[3]) === ap) || L.find(x => N(x[1]) === N(r.articleSubtype) && N(x[3]) === ap);
  return x ? (parseFloat(String(x[4])) || 0) : 0;
}
/** What closing puts on the bill (jwCorrMoney). Pure. */
export function jwcMoney(q: any, r: any, L: any[][]) {
  const oldRecv = ptNum(r.receivedPieces);
  const newRecv = q.kind === 'delete' ? 0 : (q.change && q.change.receivedPieces !== undefined && String(q.change.receivedPieces).trim() !== '' ? ptNum(q.change.receivedPieces) : oldRecv);
  const rate = jwcRateOf(L, r), pcs = newRecv - oldRecv;
  return { pcs, rate, amount: pcs * rate, oldRecv, newRecv };
}
/** The rate list as rows [articleType, subtype, size, empType, rate] (jwCorrRates). Pure. */
export function rateRows(v: unknown): any[][] {
  const list: any[] = Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v as object) : []);
  return list.map(r => (Array.isArray(r) ? r : (r && Array.isArray(r.value) ? r.value : []))).filter(x => x.length && x[1]);
}

export interface JwcDeps {
  /** one transaction as the signed-in person (PgDb.tx with asEmail) */
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<JwcPerms | null>;
  now: () => number;
  newId?: () => string;
  /** the master database's row for a SKU (cutSkuOf), null when there is none */
  skuOf?: (sql: Sql, sku: string) => Promise<SkuMaster | null>;
  /** the order cap (bdGuard): '' when this issued figure fits, else the plain reason */
  orderCapErr?: (sql: Sql, orderNo: string, sku: string, issued: number, rowId: string) => Promise<string>;
  /** pieces QC has already taken off this entry (qcTookOf) */
  qcTook?: (sql: Sql, rowId: string) => Promise<number>;
  /** the recycle-bin copy ptPatch makes of a completed entry before it is deleted */
  recycle?: (sql: Sql, path: string, row: unknown) => Promise<void>;
}
export interface JwcResult { ok: true; op: JwcOp; id: string; repeat: boolean; debit?: unknown }

const strip = (v: any) => { if (v && typeof v === 'object' && !Array.isArray(v)) { const o = { ...v }; delete o._key; return o; } return v; };
const sameJson = (a: unknown, b: unknown) => {
  const canon = (v: any): any => (v && typeof v === 'object' ? (Array.isArray(v) ? v.map(canon) : Object.keys(v).sort().reduce((o: any, k) => { if (k !== '_key') o[k] = canon(v[k]); return o; }, {})) : v);
  return JSON.stringify(canon(a ?? null)) === JSON.stringify(canon(b ?? null));
};

export async function jobWorkCorrection(email: string, x: JwcInput, d: JwcDeps): Promise<JwcResult> {
  const bad = checkJwcInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor) throw new Error(x.op === 'ask' ? NO_SCREEN : PT_NO_EDIT);
  const admin = !!p.admin, canEdit = admin || !!p.prodEdit;
  const tabs = ([] as string[]).concat(p.tabs || [], p.replTabs || []);
  if (x.op === 'ask' && !admin && !tabs.includes('pbase')) throw new Error(NO_SCREEN);
  if (x.op !== 'ask' && !canEdit) throw new Error(PT_NO_EDIT);

  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString(), today = ist(nowMs).toISOString().slice(0, 10);
  // 3 Dec review: ids come from the request (no time + Math.random), so a repeat — even after a restart, even after the
  // request was answered — aims at the very same record and finds it
  const askId = x.op !== 'ask' ? '' : 'jwc_' + (d.newId ? d.newId() : requestKey(email, 'jwc-ask', x.requestId));
  const rejIdFor = (reqId: string) => 'rej_' + (d.newId ? d.newId() : stableId(reqId + '|approve'));
  const hold = x.lineHold === true;

  return d.tx(async sql => {
    // compare-and-set always expects EXACTLY what was read (raw, before _key is taken off); a path never read expects nothing
    const raw = new Map<string, unknown>();
    const get = async (path: string) => {
      const v = (await sql.query('select core.rt_get($1, null, null, null) as v', [path]))[0]?.v ?? null;
      raw.set(path, v); return strip(v);
    };
    const cas = async (path: string, _read: unknown, next: unknown) =>
      String((await sql.query('select core.rt_cas($1, $2::jsonb, $3::jsonb) as r', [path, JSON.stringify(raw.has(path) ? raw.get(path) : null), JSON.stringify(next ?? null)]))[0]?.r ?? '');
    const lookups = async (r: any, change: any) => {
      const need = jwcNeeds(r, change);
      let skuMaster: SkuMaster | null | undefined, capErr: string | undefined;
      if (need.sku) { if (!d.skuOf) throw new Error('A changed SKU cannot be checked on this server yet — nothing was saved.'); skuMaster = await d.skuOf(sql, need.sku); }
      if (need.cap && d.orderCapErr) capErr = await d.orderCapErr(sql, need.cap.orderNo, need.cap.sku, need.cap.issued, String(r.id));
      return { skuMaster, capErr };
    };

    /* ---------------- ASK ---------------- */
    if (x.op === 'ask') {
      const rowId = String(x.rowId);
      const r: any = await get('pt_baseData/' + rowId);
      if (!r || typeof r !== 'object') throw new Error('That entry is gone — press Refresh.');
      // this very request was already saved (whatever has happened to it since): hand it back, write nothing
      const mine: any = await get('pt_jwCorrReqs/' + askId);
      if (mine && typeof mine === 'object') {
        if (mine.by !== email || mine.rowId !== rowId) throw new Error('Could not make a request id. Refresh the page and try again.');
        return { ok: true as const, op: x.op, id: askId, repeat: true };
      }
      const why = String(x.why || '').trim();
      if (!why) throw new Error('Say what is wrong — the person approving it has to know.');
      const del = x.kind === 'delete';
      const clean: Record<string, string> = {};
      if (!del) {
        const change = x.change || {};
        const diff = jwcDiff(r, change);
        if (!diff.length) throw new Error('Nothing is different from what the entry already says.');
        for (const [k, , to] of diff) clean[k] = to;
        Object.assign(clean, rejWhySaved(ptNum(clean.rejectionPieces) - ptNum(r.rejectionPieces), rejWhyOf(change)));
      }
      // two tabs asking at once: hold a lock on this entry's asks until the transaction ends, so the second sees the first
      await sql.query('select pg_advisory_xact_lock(hashtext($1))', ['jwc_ask:' + rowId]);
      const all = await get('pt_jwCorrReqs');
      const waiting = Object.values(all && typeof all === 'object' ? all : {}).find((q: any) => q && q.status === 'pending' && q.rowId === rowId) as any;
      if (waiting) {
        // the same ask again (a retry after a lost answer): hand back the request already waiting, write nothing
        if (waiting.by === email && waiting.why === why && sameJson(waiting.change || {}, clean) && (waiting.kind === 'delete') === del)
          return { ok: true as const, op: x.op, id: String(waiting.id), repeat: true };
        throw new Error('A change to this entry is already waiting for approval.');
      }
      if (!del) {
        const plan = planJwc(r, clean, { lineHold: hold, today, nowMs, nowIso, rejId: 'rej_check', ...(await lookups(r, clean)) });
        if ('err' in plan) throw new Error(plan.err);
      }
      const id = askId;
      if (!KEY_OK.test(id)) throw new Error('Could not make a request id. Try again.');
      const snapshot: any = { ...r }; delete snapshot._key;
      const rec = { id, rowId, sku: r.sku || '', empName: r.empName || '', orderNo: r.orderNo || '',
        snapshot, change: clean, why, by: email, at: nowIso, status: 'pending', ...(del ? { kind: 'delete' } : {}) };
      if (await cas('pt_jwCorrReqs/' + id, null, rec) === 'changed') throw new Error('The new request id was taken just now — nothing was saved. Try again.');
      return { ok: true as const, op: x.op, id, repeat: false };
    }

    /* ---------------- ANSWERS: the request, fresh ---------------- */
    const id = String(x.id), qPath = 'pt_jwCorrReqs/' + id;
    const q: any = await get(qPath);
    const doneAs = x.op === 'approve' ? 'approved' : x.op === 'reject' ? 'rejected' : 'closed';
    if (q && q.status === doneAs && q.answeredBy === email) return { ok: true as const, op: x.op, id, repeat: true, ...(q.debit ? { debit: q.debit } : {}) };
    if (!q || typeof q !== 'object' || q.status !== 'pending') throw new Error('That request has already been answered.');

    if (x.op === 'reject') {
      const note = String(x.note || '').trim();
      if (!note) throw new Error('Say why it is refused — the person who asked will see it.');
      const done = { ...q, status: 'rejected', answeredBy: email, answeredAt: nowIso, answerNote: note };
      if (await cas(qPath, q, done) === 'changed') throw new Error('The request ' + CHANGED);
      return { ok: true as const, op: x.op, id, repeat: false };
    }

    if (x.op === 'close') {
      if (q.by === email && !admin) throw new Error('You asked for this change — somebody else has to close it.');
      const r: any = q.rowId && KEY_OK.test(String(q.rowId)) ? await get('pt_baseData/' + q.rowId) : null;
      let L: any[][];
      try { L = rateRows(await get('pt_rateList')); }
      catch (e) { throw new Error('The job work rates could not be read, so the debit cannot be worked out: ' + ((e as Error).message || e)); }
      const m = r && typeof r === 'object' ? jwcMoney(q, r, L) : null;
      const debit = m && m.pcs ? { empName: r.empName || q.empName, empType: r.empType || '', sku: r.sku || q.sku, articleType: r.articleType || '',
        subtype: r.articleSubtype || '', size: r.size || '', pcs: m.pcs, rate: m.rate, amount: m.amount, oldRecv: m.oldRecv, newRecv: m.newRecv,
        rowRecvDate: r.receivingDate || '' } : null;
      const done = { ...q, status: 'closed', answeredBy: email, answeredAt: nowIso, closedAt: nowIso,
        answerNote: 'Closed — the entry had moved on (QC / later steps), so it was left as it is' + (debit ? '; the pay difference goes on the next bill' : ''), ...(debit ? { debit } : {}) };
      if (await cas(qPath, q, done) === 'changed') throw new Error('The request ' + CHANGED);
      return { ok: true as const, op: x.op, id, repeat: false, ...(debit ? { debit } : {}) };
    }

    /* ---------------- APPROVE ---------------- */
    if (q.by === email && !admin) throw new Error('You asked for this change — somebody else has to approve it.');
    if (Object.keys(q.change || {}).some(k => JWC_ADMIN_ONLY.includes(k)) && !admin)
      throw new Error('It changes the SKU or a date, which only an admin may change — an admin has to approve it.');
    if (!KEY_OK.test(String(q.rowId || ''))) throw new Error('The entry it is about has been deleted — reject the request.');
    const rPath = 'pt_baseData/' + q.rowId;
    const r: any = await get(rPath);
    if (!r || typeof r !== 'object') throw new Error('The entry it is about has been deleted — reject the request.');
    const rowId = String(r.id ?? q.rowId);
    if (!d.qcTook) throw new Error('What QC has taken off this entry cannot be read on this server yet — nothing was saved.');
    const took = ptNum(await d.qcTook(sql, rowId));

    if (q.kind === 'delete') {
      if (!admin) throw new Error('Deleting an entry is an admin\'s to approve.');
      if (took > 0) throw new Error(`QC has already taken ${nf(took)} piece(s) of this entry — it cannot be deleted. Use Close (debit) instead.`);
      if (!d.recycle) throw new Error('Deleting an entry is not switched on on this server yet — nothing was deleted.');
      await d.recycle(sql, rPath, r);
      if (await cas(rPath, r, null) === 'changed') throw new Error('The entry ' + CHANGED);
      for (const path of ['pt_accLedger/acc_auto_' + rowId, 'pt_fabInvLedger/fab_ruf_' + rowId]) {
        const v = await get(path);                     // a ledger line that was never posted is simply nothing to delete
        if (v != null && await cas(path, v, null) === 'changed') throw new Error('The stock ledger ' + CHANGED);
      }
      if (await cas(qPath, q, { ...q, status: 'approved', answeredBy: email, answeredAt: nowIso }) === 'changed') throw new Error('The request ' + CHANGED);
      return { ok: true as const, op: x.op, id, repeat: false };
    }

    if (rejWhyNeeded(ptNum((q.change || {}).rejectionPieces) - ptNum(r.rejectionPieces), hold) && !rejWhyOf(q.change).why)
      throw new Error(`This request was sent before a reason was asked for rejected pieces — reject it and ask ${String(q.by || '').split('@')[0]} to send it again with the reason.`);
    const plan = planJwc(r, q.change, { by: q.by, lineHold: hold, today, nowMs, nowIso, rejId: rejIdFor(id), ...(await lookups(r, q.change)) });
    if ('err' in plan) throw new Error('Cannot be applied as it stands now: ' + plan.err);
    if (ptNum(plan.next.receivedPieces) < took)
      throw new Error(`Cannot be applied: QC has already taken ${nf(took)} piece(s) of this entry — received cannot be less than that.`);
    const next = Object.assign(plan.next, { editedBy: email, editedAt: nowIso, correctedBy: q.by, correctionId: id });
    const done = { ...q, status: 'approved', answeredBy: email, answeredAt: nowIso };
    if (await cas(rPath, r, next) === 'changed') throw new Error('The entry ' + CHANGED);
    if (await cas(qPath, q, done) === 'changed') throw new Error('The request ' + CHANGED);
    return { ok: true as const, op: x.op, id, repeat: false };
  }, email);
}
