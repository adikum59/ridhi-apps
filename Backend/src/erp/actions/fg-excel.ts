/* ACTION · FINISHED GOODS, RECEIVE / ISSUE FROM EXCEL — a filled sheet becomes ledger rows (9 Dec, stock phase part 11).
 *
 * Page: Replenish-App/src/app/inventory/fg-receive-excel.js. The page reads the sheet (xlsx / csv → one object per row, header words mapped to
 * the form's own fields) and shows a preview; THIS action checks every row again on the server and writes them. Every row is checked as the
 * "+ Stock entry" form checks it (fg-entry.ts):
 *   RECEIVE  SKU in the master, whole pieces, somebody named, the page's receipt-order check (Order Console or external; more than ordered
 *            needs "Why more than the order" and is flagged overStatus 'open')
 *   ISSUE    SKU in the master, whole pieces, somebody named, the shelf, the page's order check dealt Auto ("No order — why" alone = not for
 *            an order), then the store-share check for the whole sheet
 * Rows of the same order / SKU are added up as they go: the earlier rows of the sheet are shown to the checks as if already in the ledger, so
 * the fifth row of an order sees the four before it, and two rows cannot both take the last piece.
 * ALL OR NOTHING: one bad row, and nothing is written; the answer names every bad row (sheet line) with its reason. The id of each row comes
 * from requestId + sheet line, so the same sheet sent again writes nothing twice. Dates are DD-MM-YYYY, an Excel serial or ISO (blank = today in
 * India). The two same-day warnings of the form are returned as `warnings`, not refusals (saving the sheet is the second press, as on the page).
 * Rights: "Can add stock entries", "Can edit finished goods" or admin; never a vendor. Checks (deps) not given → refused in words. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';
import { fgStock } from './fg-store.ts';
import type { FgEntryChecks } from '../fg-entry-page.ts';
import { FGI_NO_ENTRY } from './fg-entry.ts';

export interface XlPerms { admin?: boolean; vendor?: boolean; fgiEdit?: boolean; fgiEntry?: boolean }
export interface XlDeps extends Partial<FgEntryChecks> {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<XlPerms | null>;
  now: () => number;
}
export interface XlRow {
  line?: number; date?: string; sku?: string; qty?: string | number; who?: string; reason?: string; remarks?: string;
  pick?: string; orderNo?: string; extFrom?: string; extQty?: string | number; over?: string;     // receive
  order?: string; noOrderWhy?: string; inv?: string; trans?: string; lr?: string;                    // issue
}
export interface XlInput { requestId: string; type: 'RECEIVE' | 'ISSUE'; fileName?: string; rows: XlRow[] }

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
export const XL_MAX_ROWS = 2000;

/** Excel keeps a date as days since 1899-12-30; a CSV may keep the text. '' when it is not a date. (page: fgsDate) */
export function xlDate(v: unknown): string {
  const t = s(v);
  if (!t) return '';
  const n = parseFloat(t);
  if (isFinite(n) && n > 20000 && n < 80000 && !/[/-]/.test(t)) {
    const d = new Date(Math.round((n - 25569) * 86400000)), p = (x: number) => String(x).padStart(2, '0');
    return p(d.getUTCDate()) + '/' + p(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();
  }
  const m = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (m) return String(+m[1]).padStart(2, '0') + '/' + String(+m[2]).padStart(2, '0') + '/' + m[3];
  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? iso[3] + '/' + iso[2] + '/' + iso[1] : '';
}

export function checkExcel(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Choose the sheet again.';
  if (x.type !== 'RECEIVE' && x.type !== 'ISSUE') return 'Say whether this sheet receives or issues.';
  if (!Array.isArray(x.rows) || !x.rows.length) return x.type === 'ISSUE' ? 'The sheet has no rows to issue.' : 'The sheet has no rows to receive.';
  if (x.rows.length > XL_MAX_ROWS) return `The sheet has more than ${nf(XL_MAX_ROWS)} rows — split it.`;
  return '';
}

export async function fgExcel(email: string, x: XlInput, d: XlDeps): Promise<any> {
  const bad = checkExcel(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || p.fgiEdit === true || p.fgiEntry === true)) throw new Error(FGI_NO_ENTRY);
  const recv = x.type === 'RECEIVE';
  if (recv && !d.recvOrderCheck) throw new Error('The order check for a receipt is not on this server yet, so a sheet cannot be received here — nothing was saved.');
  if (!recv && !(d.outOrderCheck && d.shareRefusal)) throw new Error('The order and store-share checks for an issue are not on this server yet, so a sheet cannot be issued here — nothing was saved.');
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString();
  const t0 = new Date(nowMs + 330 * 60000).toISOString().slice(0, 10), today = `${t0.slice(8, 10)}/${t0.slice(5, 7)}/${t0.slice(0, 4)}`;
  const pre = recv ? 'RCP-' : 'ISS-', file = s(x.fileName).slice(0, 120) || 'sheet';
  const skus = [...new Set(x.rows.map(r => uc(r && r.sku)).filter(Boolean))].sort();

  return d.tx(async sql => {
    const t = txKit(sql);
    for (const k of skus) await t.lock('fg-sku:' + k);
    const first = x.rows[0] || {}, firstId = pre + requestKey(email, 'fg-excel', x.requestId + '|' + (first.line ?? 0));
    if (await t.get('pt_fgiLedger/' + firstId)) return { ok: true, repeat: true, count: x.rows.length };

    const master = new Set(valuesOf(await t.get('pt_masterDB')).map(r => uc(r.sku)).filter(Boolean));
    const ledger = new Map<string, any[]>();
    for (const k of skus) if (master.has(k)) ledger.set(k, valuesOf(await t.get('pt_fgiLedger', 'sku', k)).filter(r => uc(r.sku) === k));
    const errors: { line: number; sku: string; why: string }[] = [], recs: any[] = [], warnings: { line: number; text: string }[] = [];

    for (let i = 0; i < x.rows.length; i++) {
      const v = x.rows[i] || {}, line = Number(v.line) || i + 2, sku = uc(v.sku), who = s(v.who);
      const fail = (why: string) => { errors.push({ line, sku, why }); };
      const date = s(v.date) ? xlDate(v.date) : today;
      const qtyTxt = s(v.qty).replace(/\.0+$/, ''), qty = /^\d+$/.test(qtyTxt) ? parseInt(qtyTxt, 10) : NaN;
      if (!sku) { fail('Put in the SKU.'); continue; }
      if (!master.has(sku)) { fail(`${sku} is not in the master database.`); continue; }
      if (!isFinite(qty) || qty < 1 || qty > 1_000_000) { fail('Put in how many pieces — a whole number, 1 or more.'); continue; }
      if (!date) { fail(`"${s(v.date)}" is not a date — write it as DD-MM-YYYY.`); continue; }
      if (!who) { fail(recv ? 'Say where these came from.' : 'Say who or what these are for — a movement with nobody on it cannot be traced.'); continue; }
      if ([who, s(v.reason), s(v.remarks), s(v.orderNo), s(v.extFrom)].some(f => f.length > 300)) { fail('A box is too long.'); continue; }
      const rows = ledger.get(sku)!;     // earlier rows of this sheet are already in it: the fifth row of an order sees the four before
      let extra: any;
      if (recv) {
        const o = await d.recvOrderCheck!(rows, { sku, qty, orderNo: uc(v.orderNo), pick: /ext/i.test(s(v.pick)) ? 'external' : (/console/i.test(s(v.pick)) ? 'console' : ''), extFrom: v.extFrom, extQty: v.extQty, over: v.over });
        if (o.err) { fail(o.err); continue; }
        extra = { orderNo: o.orderNo, orderSource: o.orderSource,
          ...(o.orderSource === 'external' ? { extOrderFrom: o.extFrom, ...(o.extQty ? { extOrderQty: o.extQty } : {}) } : {}),
          ...(o.overQty ? { overQty: o.overQty, overReason: o.overReason, overOrdered: o.overOrdered, overStatus: 'open' } : {}) };
      } else {
        const have = fgStock(rows, sku).current;
        if (qty > have) { fail(`You don't have enough stock — ${sku} has ${nf(Math.max(0, have))} piece(s) in the India Store and this row asks for ${nf(qty)}.`); continue; }
        const oc = await d.outOrderCheck!(rows, { sku, qty, type: 'ISSUE', order: v.order, why: v.noOrderWhy, inv: v.inv, trans: v.trans, lr: v.lr });
        if (oc.err) { fail(oc.err); continue; }
        extra = oc.fields;
      }
      const same = rows.find(r => r.date === date && r.txnType === x.type && s(r.issuedFor || r.receivedFrom).toLowerCase() === who.toLowerCase());
      const other = rows.find(r => r.date === date && (recv ? (r.txnType === 'ISSUE' || r.txnType === 'FBA') : r.txnType === 'RECEIVE'));
      if (same) warnings.push({ line, text: `${sku} already ${recv ? 'received from' : 'issued to'} "${who}" on ${date} (${nf(Number(same.qty) || 0)} pcs)` });
      else if (other) warnings.push({ line, text: `${sku} already ${recv ? 'sent out' : 'received'} on ${date} (${nf(Number(other.qty) || 0)} pcs)` });
      const rec = { _id: pre + requestKey(email, 'fg-excel', x.requestId + '|' + line), txnType: x.type, sku, qty, date, reason: s(v.reason), ...extra,
        [recv ? 'receivedFrom' : 'issuedFor']: who, remarks: s(v.remarks), source: 'excel: ' + file, createdAt: nowIso, createdBy: email };
      rows.push(rec); recs.push(rec);
    }
    if (errors.length) throw new Error(`${nf(errors.length)} row(s) need fixing — nothing was saved. ` + errors.slice(0, 20).map(e => `Line ${e.line}${e.sku ? ' (' + e.sku + ')' : ''}: ${e.why}`).join(' ') + (errors.length > 20 ? ` … and ${errors.length - 20} more.` : ''));

    if (!recv) {
      const sums = new Map<string, { sku: string; qty: number; orders: Map<string, number> }>();
      for (const r of recs) {
        const w = sums.get(r.sku) || { sku: r.sku, qty: 0, orders: new Map() };
        w.qty += r.qty; for (const o of r.orders || []) w.orders.set(o.orderNo, (w.orders.get(o.orderNo) || 0) + o.qty);
        sums.set(r.sku, w);
      }
      const base = new Map([...ledger].map(([k, list]) => [k, list.filter(r => !recs.includes(r))] as [string, any[]]));
      const kept = await d.shareRefusal!(sql, [...base.values()].flat(), [...sums.values()].map(w => ({ sku: w.sku, qty: w.qty, orders: [...w.orders].map(([orderNo, qty]) => ({ orderNo, qty })) })));
      if (kept) throw new Error(kept + ' Nothing has been saved.');
    }
    for (let i = 0; i < recs.length; i += 400) await t.save(recs.slice(i, i + 400).map(r => ({ k: 'put', p: 'pt_fgiLedger/' + r._id, v: r, t: nowIso })), 'server · finished goods ' + (recv ? 'receive' : 'issue') + ' from Excel');
    const over = recs.filter(r => r.overQty).length;
    return { ok: true, repeat: false, count: recs.length, pieces: recs.reduce((a, r) => a + r.qty, 0), skus: new Set(recs.map(r => r.sku)).size, over, warnings };
  }, email);
}
