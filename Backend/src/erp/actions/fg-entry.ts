/* ACTION · FINISHED GOODS STOCK ENTRY — Receive and Issue (9 Dec, stock phase part 3).
 *
 * Today (Replenish-App/src/app/inventory/fg-other-movements.js fgiEntrySave) the page checks the SKU, the shelf, the order side and
 * the day's twins against ITS copy of the ledger and writes pt_fgiLedger/<id> with ptPut.
 *
 * Here, as the signed-in person, in ONE database transaction:
 *   1. the right by the server: "Can add stock entries" (fgiEntry), "Can edit finished goods" (fgiEdit) or admin; never a vendor
 *   2. the SKU must be in the master database; pieces a whole number; who it came from / went to is required
 *   3. under a lock on the SKU, THIS SKU's ledger is read fresh: the shelf is counted from it (page: fgiStock), so two people
 *      issuing the same pieces see each other
 *   4. RECEIVE: the page's own fgiRecvOrderCheck (Order Console order or external order; more than ordered needs a reason and is
 *      flagged overStatus 'open'). ISSUE: the shelf, then the page's own fgiOutOrderCheck (which orders the pieces leave for, or a
 *      reason for "not for an order")
 *   5. the page's two warnings (the same delivery twice today; the other way the same day) refuse once; sending `again: true` goes ahead
 *   6. the id comes from the request, so a repeat finds the row and writes nothing twice
 * NOT HERE (said, not hidden): SEND TO FBA (it goes by FBA lists / the dispatch part), and the store-share refusal that an ISSUE meets
 * when stock is shared between Custom, FBA and Excess (fgaIssueRefusal needs the website-hold figures and FBA lists, which this server
 * does not keep yet): an issue is refused in plain words until a `shareRefusal` check is given. The Amazon-listing alert stays in the page. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';
import { fgStock } from './fg-store.ts';
import type { FgEntryChecks } from '../fg-entry-page.ts';

export const FGI_NO_ENTRY = 'Only somebody with "Can add stock entries" or "Can edit finished goods" (or an admin) can enter stock. Ask an admin to tick it in Sellora → Settings → Access.';
export interface Perms { admin?: boolean; vendor?: boolean; fgiEdit?: boolean; fgiEntry?: boolean }
export interface EntryDeps extends Partial<FgEntryChecks> {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
  /** the store-share refusal for an issue ('' = go ahead); not given = issues are refused */
}
export interface EntryInput {
  requestId: string; type: 'RECEIVE' | 'ISSUE' | 'FBA'; sku: string; qty: number; date: string; who: string; reason?: string; remarks?: string;
  // receive
  orderNo?: string; orderPick?: 'console' | 'external' | ''; extFrom?: string; extQty?: number | string; over?: string;
  // issue
  order?: string; why?: string; inv?: string; trans?: string; lr?: string;
  /** go ahead past the two "already today" warnings */
  again?: boolean;
}

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');

export function checkEntry(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['RECEIVE', 'ISSUE', 'FBA'].includes(x.type)) return 'Pick what kind of movement this is.';
  if (x.type === 'FBA') return 'Send to FBA is not entered here — it goes by the FBA lists.';
  if (!uc(x.sku)) return 'Put in the SKU.';
  if (uc(x.sku).length > 60) return 'The SKU is too long.';
  if (!Number.isInteger(x.qty) || x.qty < 1 || x.qty > 1_000_000) return 'Put in how many pieces.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s(x.date))) return 'Put in the date.';
  if (!s(x.who)) return x.type === 'ISSUE' ? 'Say who or what these are for — a movement with nobody on it cannot be traced.' : 'Say where these came from.';
  for (const k of ['who', 'reason', 'remarks', 'orderNo', 'extFrom', 'over', 'order', 'why', 'inv', 'trans', 'lr']) if (s((x as any)[k]).length > 300) return `${k} is too long.`;
  return '';
}

export async function stockEntry(email: string, x: EntryInput, d: EntryDeps): Promise<{ ok: true; id: string; repeat: boolean; row?: any; stockNow?: number; warning?: string }> {
  const bad = checkEntry(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || p.fgiEdit === true || p.fgiEntry === true)) throw new Error(FGI_NO_ENTRY);
  if (x.type === 'RECEIVE' && !d.recvOrderCheck) throw new Error("The order check for a receipt is not on this server yet, so stock cannot be received here — nothing was saved.");
  if (x.type === 'ISSUE' && !(d.outOrderCheck && d.shareRefusal)) throw new Error('The order and store-share checks for an issue are not on this server yet, so stock cannot be issued here — nothing was saved.');
  const sku = uc(x.sku), nowIso = new Date(d.now()).toISOString();
  const [yy, mm, dd] = s(x.date).split('-'), date = `${dd}/${mm}/${yy}`;
  const dir = x.type === 'ISSUE' ? -1 : 1;
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('fg-sku:' + sku);
    const id = (x.type === 'ISSUE' ? 'ISS-' : 'RCP-') + requestKey(email, 'fg-entry', x.requestId);
    const had: any = await t.get('pt_fgiLedger/' + id);
    if (had) return { ok: true as const, id, repeat: true, row: had };
    if (!valuesOf(await t.get('pt_masterDB', 'sku', sku)).some(r => uc(r.sku) === sku)) throw new Error(`${sku} is not in the master database.`);
    const rows = valuesOf(await t.get('pt_fgiLedger', 'sku', sku)).filter(r => uc(r.sku) === sku);

    let extra: any = {}, out: any = null, warning = '';
    if (x.type === 'RECEIVE') {
      const r = await d.recvOrderCheck!(rows, { sku, qty: x.qty, orderNo: x.orderNo, pick: x.orderPick || '', extFrom: x.extFrom, extQty: x.extQty, over: x.over });
      if (r.err) throw new Error(r.err);
      const { orderNo, orderSource, overQty, overReason, overOrdered, extFrom, extQty } = r;
      extra = { ...(orderNo ? { orderNo, orderSource } : {}),
        ...(orderSource === 'external' ? { extOrderFrom: extFrom, ...(extQty ? { extOrderQty: extQty } : {}) } : {}),
        ...(overQty ? { overQty, overReason, overOrdered, overStatus: 'open' } : {}) };
      if (overQty) warning = `${nf(overQty)} piece(s) more than the order — flagged for review.`;
    } else {
      // the store cannot go short: counted from this SKU's ledger read just now
      const have = fgStock(rows, sku).current;
      if (x.qty > have) throw new Error(`You don't have enough stock — ${sku} has ${nf(Math.max(0, have))} piece(s) in the India Store and this issue asks for ${nf(x.qty)}.`);
      out = await d.outOrderCheck!(rows, { sku, qty: x.qty, type: 'ISSUE', order: x.order, why: x.why, inv: x.inv, trans: x.trans, lr: x.lr });
      if (out.err) throw new Error(out.err);
      const kept = await d.shareRefusal!(sql, rows, [{ sku, qty: x.qty, orders: out.fields.orders || [] }]);
      if (kept) throw new Error(kept);
      extra = out.fields;
    }

    // the page's two warnings: refused once, "again" goes ahead
    if (!x.again) {
      const sameDay = rows.filter(r => r.date === date);
      const twin = sameDay.find(r => r.txnType === x.type && s(r.issuedFor || r.receivedFrom).toLowerCase() === s(x.who).toLowerCase());
      const other = sameDay.find(r => (r.txnType === 'ISSUE' || r.txnType === 'FBA' ? -1 : r.txnType === 'RECEIVE' ? 1 : 0) === -dir);
      const said: string[] = [];
      if (twin) said.push(`${sku} was already ${dir < 0 ? 'sent to' : 'received from'} "${s(x.who)}" today — ${nf(Number(twin.qty) || 0)} piece(s)${twin.createdAt ? ' at ' + String(twin.createdAt).slice(11, 16) : ''}. If this is a second, separate movement, press save again.`);
      if (other) said.push(`${sku} was already ${other.txnType === 'RECEIVE' ? 'received' : 'sent out'} today — ${nf(Number(other.qty) || 0)} piece(s). Moving it the other way on the same day is usually the wrong type picked. Press save again if it is right.`);
      if (said.length) throw new Error(said.join(' '));
    }

    const row = { _id: id, txnType: x.type, sku, qty: x.qty, date, reason: s(x.reason), ...extra,
      [dir < 0 ? 'issuedFor' : 'receivedFrom']: s(x.who), remarks: s(x.remarks), createdAt: nowIso, createdBy: email };
    await t.save([{ k: 'put', p: 'pt_fgiLedger/' + id, v: row, t: nowIso }], 'server · finished goods stock entry');
    return { ok: true as const, id, repeat: false, row, stockNow: fgStock(rows.concat(row), sku).current, ...(warning ? { warning } : {}) };
  }, email);
}
