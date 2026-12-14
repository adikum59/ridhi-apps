/* ACTION · FINISHED GOODS SCANNING — a scanned batch received or issued, and the FNSKU list (9 Dec, stock phase part 10).
 *
 * Page: Replenish-App/src/app/inventory/fg-scanning.js. A scanner types a code (an FNSKU from the label, or a SKU) and Enter; each scan adds
 * pieces to a line per SKU, and each SKU becomes ONE ledger row (scanned: true) with the same rules as typing the entry in.
 *   op 'scan'   { batchId, type: RECEIVE | ISSUE, date, who?, orderNo?, orderPick?, extFrom?, lines: [{ code, qty, over? }] }
 *               The server turns each code into a SKU itself (the master first, then pt_fnskuMap) — a code that is neither is refused, never
 *               guessed. The row's id comes from batchId + SKU, so the same batch sent again with MORE pieces adds only the new ones to that
 *               same row (the page's auto mode: every scan adds), and with the same count writes nothing. All SKUs of a call are checked
 *               and written together or not at all. RECEIVE: the page's receipt-order check (more than ordered needs a reason on the line,
 *               flagged overStatus 'open'). ISSUE: the shelf, the page's order check dealt the Auto way, the store-share check.
 *   op 'fnsku'  { lines: [{ fnsku, sku }], src, shrinkOk? } — replaces the FNSKU list (pasted, uploaded or pulled from Amazon by the page). Never
 *               an empty list over a good one; a list under half the size of the one it replaces needs shrinkOk.
 * Rights: "Can add stock entries" (fgiEntry), "Can edit finished goods" (fgiEdit) or admin; never a vendor.
 * NOT HERE (said, not hidden): SCAN OUT TO FBA — stock goes to FBA by FBA lists, so it is refused in words, as in fg-entry; the Amazon-listing
 * alert after a scan stays in the page; "undo a scan" is fg-change's delete (or correction request). */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';
import { fgStock } from './fg-store.ts';
import type { FgEntryChecks } from '../fg-entry-page.ts';
import { FGI_NO_ENTRY } from './fg-entry.ts';

export const FN_PATH = 'pt_fnskuMap';
export interface ScanPerms { admin?: boolean; vendor?: boolean; fgiEdit?: boolean; fgiEntry?: boolean }
export interface ScanDeps extends Partial<FgEntryChecks> {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<ScanPerms | null>;
  now: () => number;
}
export type ScanInput =
  | { op: 'scan'; batchId: string; type: 'RECEIVE' | 'ISSUE' | 'FBA'; date: string; who?: string; orderNo?: string; orderPick?: 'console' | 'external' | ''; extFrom?: string; lines: { code: string; qty: number; over?: string }[] }
  | { op: 'fnsku'; lines: { fnsku: string; sku: string }[]; src?: string; shrinkOk?: boolean };

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const FN_MAX = 200_000;

export function checkScan(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (x.op === 'fnsku') {
    if (!Array.isArray(x.lines) || !x.lines.length) return 'The list has no codes.';
    if (x.lines.length > FN_MAX) return 'The list is too long.';
    return '';
  }
  if (x.op !== 'scan') return 'Pick what to do.';
  if (typeof x.batchId !== 'string' || x.batchId.length < 8 || x.batchId.length > 100) return 'The batch has no id (batchId). Refresh the page and try again.';
  if (x.type === 'FBA') return 'Send to FBA is not scanned here — stock goes to FBA by the FBA lists.';
  if (x.type !== 'RECEIVE' && x.type !== 'ISSUE') return 'Pick what kind of movement this is.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s(x.date))) return 'Put in the date.';
  if (!Array.isArray(x.lines) || !x.lines.length) return 'Nothing is scanned yet.';
  if (x.lines.length > 500) return 'Too many lines in one batch.';
  for (const l of x.lines) {
    if (!l || !uc(l.code)) return 'A scanned line has no code.';
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > 1_000_000) return `${uc(l.code)}: put in how many pieces (a whole number, 1 or more).`;
  }
  if (x.type === 'ISSUE' && !s(x.who)) return 'Say who or what these are for.';
  if (x.type === 'RECEIVE' && !uc(x.orderNo)) return x.orderPick === 'external' ? 'Put in the external order number.' : 'Pick the Order Console order these pieces were received against.';
  if (x.type === 'RECEIVE' && x.orderPick === 'external' && !s(x.extFrom)) return 'Say who placed the external order.';
  for (const k of ['who', 'orderNo', 'extFrom']) if (s((x as any)[k]).length > 300) return `${k} is too long.`;
  return '';
}

export async function fgScan(email: string, x: ScanInput, d: ScanDeps): Promise<any> {
  const bad = checkScan(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || p.fgiEdit === true || p.fgiEntry === true)) throw new Error(FGI_NO_ENTRY);
  const nowIso = new Date(d.now()).toISOString();

  if (x.op === 'fnsku') {
    const seen = new Map<string, string>();
    for (const l of x.lines) { const f = uc(l && l.fnsku), k = uc(l && l.sku); if (f && k) seen.set(f, k); }
    if (!seen.size) throw new Error('No row carried both an FNSKU and a SKU.');
    const list = [...seen].map(([f, k]) => f + '\t' + k).join('\n');
    return d.tx(async sql => {
      const t = txKit(sql);
      const old: any = await t.get(FN_PATH);
      const was = Number(old && old.n) || 0;
      if (was > 100 && seen.size < was / 2 && x.shrinkOk !== true) throw new Error(`The new list has ${nf(seen.size)} codes, the one it replaces has ${nf(was)}. If that is right, send it again with "shrinkOk" — nothing was saved.`);
      await t.save([{ k: 'put', p: FN_PATH, v: { at: nowIso, by: email, n: seen.size, src: s(x.src).slice(0, 80) || 'saved', list }, t: nowIso }], 'server · finished goods FNSKU list');
      return { ok: true, op: 'fnsku', n: seen.size, was };
    }, email);
  }

  // ---- a scanned batch ----
  if (x.type === 'RECEIVE' && !d.recvOrderCheck) throw new Error('The order check for a receipt is not on this server yet, so scanned stock cannot be received here — nothing was saved.');
  if (x.type === 'ISSUE' && !(d.outOrderCheck && d.shareRefusal)) throw new Error('The order and store-share checks for an issue are not on this server yet, so scanned stock cannot be issued here — nothing was saved.');
  const [yy, mm, dd] = s(x.date).split('-'), date = `${dd}/${mm}/${yy}`;
  const dir = x.type === 'ISSUE' ? -1 : 1, pre = x.type === 'ISSUE' ? 'ISS-' : 'RCP-';

  return d.tx(async sql => {
    const t = txKit(sql);
    // codes → SKUs, here: the master first, then the FNSKU list; an unknown code stops the batch
    const master = new Set(valuesOf(await t.get('pt_masterDB')).map(r => uc(r.sku)).filter(Boolean));
    const fn = new Map<string, string>();
    const fnRec: any = await t.get(FN_PATH);
    for (const line of s(fnRec && fnRec.list).split('\n')) { const [f, k] = line.split('\t'); if (f && k) fn.set(uc(f), uc(k)); }
    const bySku = new Map<string, { qty: number; over: string }>(), unknown: string[] = [];
    for (const l of x.lines) {
      const c = uc(l.code), sku = master.has(c) ? c : fn.get(c) || '';
      if (!sku) { unknown.push(c); continue; }
      if (!master.has(sku)) throw new Error(`${sku} is not in the master database.`);
      const had = bySku.get(sku) || { qty: 0, over: '' };
      bySku.set(sku, { qty: had.qty + l.qty, over: s(l.over) || had.over });
    }
    if (unknown.length) throw new Error(`${nf(unknown.length)} scanned code(s) are not known (${unknown.slice(0, 5).join(', ')}) — not a SKU, and not an FNSKU in the list. Nothing was saved.`);

    const skus = [...bySku.keys()].sort();
    for (const k of skus) await t.lock('fg-sku:' + k);
    const changes: any[] = [], results: any[] = [];
    for (const sku of skus) {
      const line = bySku.get(sku)!, id = pre + requestKey(email, 'fg-scan', x.batchId + '|' + sku);
      const rows = valuesOf(await t.get('pt_fgiLedger', 'sku', sku)).filter(r => uc(r.sku) === sku);
      const old: any = await t.get('pt_fgiLedger/' + id);
      const have = old && old.txnType ? Number(old.qty) || 0 : 0;
      const n = line.qty - have;
      if (n <= 0) { results.push({ sku, id, qty: have, added: 0, repeat: true }); continue; }
      const fail = (m: string) => new Error(`${sku}: ${m}`);
      let extra: any = {}, orders: any[] = [];
      if (x.type === 'RECEIVE') {
        const r = await d.recvOrderCheck!(rows, { sku, qty: n, orderNo: x.orderNo, pick: x.orderPick || '', extFrom: x.extFrom, over: line.over });
        if (r.err) throw fail(r.err);
        const { orderNo, orderSource, overQty, overReason, overOrdered, extFrom, extQty } = r;
        extra = { ...(orderNo ? { orderNo, orderSource } : {}),
          ...(orderSource === 'external' ? { extOrderFrom: extFrom, ...(extQty ? { extOrderQty: extQty } : {}) } : {}),
          ...(overQty ? { overQty, overReason, overOrdered, overStatus: 'open' } : {}) };
      } else {
        const stock = fgStock(rows, sku).current;
        if (n > stock) throw fail(`You don't have enough stock — it has ${nf(Math.max(0, stock))} piece(s) in the India Store and this scan asks for ${nf(n)}.`);
        const out = await d.outOrderCheck!(rows, { sku, qty: n, type: 'ISSUE', order: '', why: '' });
        if (out.err) throw fail(out.err);
        orders = out.fields.orders || [];
        const kept = await d.shareRefusal!(sql, rows, [{ sku, qty: n, orders }]);
        if (kept) throw fail(kept);
        extra = out.fields;
      }
      if (old && old.txnType) {
        // more scans of the same SKU in the same batch: the same row grows; only the new pieces were checked
        const base = `pt_fgiLedger/${id}/`;
        changes.push({ k: 'put', p: base + 'qty', v: line.qty, t: nowIso });
        if (orders.length) {
          const m = new Map<string, number>((Array.isArray(old.orders) ? old.orders : []).map((o: any) => [uc(o.orderNo), Number(o.qty) || 0] as [string, number]));
          for (const o of orders) m.set(uc(o.orderNo), (m.get(uc(o.orderNo)) || 0) + o.qty);
          changes.push({ k: 'put', p: base + 'orders', v: [...m].map(([orderNo, qty]) => ({ orderNo, qty })), t: nowIso });
        }
        if (extra.overQty) {
          changes.push({ k: 'put', p: base + 'overQty', v: (Number(old.overQty) || 0) + extra.overQty, t: nowIso }, { k: 'put', p: base + 'overOrdered', v: extra.overOrdered, t: nowIso },
            { k: 'put', p: base + 'overReason', v: extra.overReason, t: nowIso }, { k: 'put', p: base + 'overStatus', v: 'open', t: nowIso });
        }
      } else {
        const row = { _id: id, txnType: x.type, sku, qty: n, date, reason: '', scanned: true, ...extra,
          [dir < 0 ? 'issuedFor' : 'receivedFrom']: s(x.who) || 'Scanned in', remarks: 'scanned', createdAt: nowIso, createdBy: email };
        changes.push({ k: 'put', p: 'pt_fgiLedger/' + id, v: row, t: nowIso });
      }
      results.push({ sku, id, qty: line.qty, added: n, repeat: false, ...(extra.overQty ? { over: extra.overQty } : {}) });
    }
    if (changes.length) await t.save(changes, 'server · finished goods scan');
    return { ok: true, op: 'scan', results, pieces: results.reduce((a, r) => a + r.added, 0), over: results.filter(r => r.over).length };
  }, email);
}
