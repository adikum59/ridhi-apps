/* ACTION · FINISHED GOODS, ISSUE A SHOPIFY WEBSITE ORDER FROM THE PIECES KEPT FOR IT (9 Dec, stock phase part 12).
 *
 * Page: Replenish-App/src/app/inventory/fg-custom-issue.js. The box behind a Custom figure gets an Issue button on each order its stock is
 * counted for. The page has three saves; THIS action is the one that belongs to Finished Goods alone (fgcWebWrite): a Shopify website order
 * that is on no order-book line gets ONE issue row naming the order, which the held figure counts against it. Packing and dispatch stay with
 * shipping. Here, as the signed-in person, in ONE transaction: the right ("Can add stock entries" / "Can edit finished goods" / admin; never a
 * vendor), the SKU locked and its ledger read fresh, the shelf (cannot go short), the store-share check naming the order (that check IS the cap:
 * an issue may take only the order's own Custom pieces plus Excess), and the row — id from the request, so a repeat writes nothing twice.
 * NOT HERE (said, not hidden): the other two kinds of order are completed through the Order Console's "complete from stock" and the SHP board's
 * "From stock" — those saves belong to those screens (with the shop floor / Shopify part) and are not ported yet; an order that the floor has
 * started (production check) is theirs too, so this action is for an order with no order-book line only and refuses one that has a line
 * in progress only when the page-side `lineOf` lookup says so (not given = not checked, the web order has no line). */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';
import { fgStock } from './fg-store.ts';
import type { FgEntryChecks } from '../fg-entry-page.ts';
import { FGI_NO_ENTRY } from './fg-entry.ts';

export const FGC_REASON = 'Finished Goods — issued for a Custom order';
export interface CiPerms { admin?: boolean; vendor?: boolean; fgiEdit?: boolean; fgiEntry?: boolean }
export interface CiDeps extends Partial<Pick<FgEntryChecks, 'shareRefusal'>> {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<CiPerms | null>;
  now: () => number;
  /** the order-book line of this order and SKU, if there is one open (then this is not a web-only order); not given = not checked */
  lineOf?: (sql: Sql, orderNo: string, sku: string) => Promise<boolean>;
}
export interface CiInput { requestId: string; orderNo: string; sku: string; pcs: number; note?: string }

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');

export function checkCustomIssue(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!/^[A-Z0-9][A-Z0-9_.-]{1,40}$/.test(uc(x.orderNo))) return 'Which order?';
  if (!uc(x.sku) || uc(x.sku).length > 60) return 'Which SKU?';
  if (!Number.isInteger(x.pcs) || x.pcs < 1 || x.pcs > 1_000_000) return 'Type how many pieces to issue.';
  if (s(x.note).length > 300) return 'The note is too long.';
  return '';
}

export async function issueForWebOrder(email: string, x: CiInput, d: CiDeps): Promise<any> {
  const bad = checkCustomIssue(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || p.fgiEdit === true || p.fgiEntry === true)) throw new Error(FGI_NO_ENTRY);
  if (!d.shareRefusal) throw new Error('The store-share check is not on this server yet, so pieces cannot be issued for a Custom order here — nothing was saved.');
  const orderNo = uc(x.orderNo), sku = uc(x.sku), nowMs = d.now(), nowIso = new Date(nowMs).toISOString();
  const t0 = new Date(nowMs + 330 * 60000).toISOString().slice(0, 10), date = `${t0.slice(8, 10)}/${t0.slice(5, 7)}/${t0.slice(0, 4)}`;
  const id = 'ISS-' + requestKey(email, 'fg-custom-issue', x.requestId);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('fg-sku:' + sku);
    const had: any = await t.get('pt_fgiLedger/' + id);
    if (had && had.txnType) return { ok: true, id, repeat: true, row: had };
    if (!valuesOf(await t.get('pt_masterDB', 'sku', sku)).some(r => uc(r.sku) === sku)) throw new Error(`${sku} is not in the master database.`);
    if (d.lineOf && await d.lineOf(sql, orderNo, sku)) throw new Error(`${orderNo} has an open line for ${sku} on the order book: issue it from the Order Console or the SHP board, which complete the line too. Nothing was saved.`);
    const rows = valuesOf(await t.get('pt_fgiLedger', 'sku', sku)).filter(r => uc(r.sku) === sku);
    const have = fgStock(rows, sku).current;
    if (x.pcs > have) throw new Error(`You don't have enough stock — ${sku} has ${nf(Math.max(0, have))} piece(s) in the India Store and this issue asks for ${nf(x.pcs)}.`);
    const kept = await d.shareRefusal!(sql, rows, [{ sku, qty: x.pcs, orders: [{ orderNo, qty: x.pcs }] }]);
    if (kept) throw new Error(kept);
    const row = { _id: id, txnType: 'ISSUE', sku, qty: x.pcs, date, issuedFor: 'Shopify order ' + orderNo, reason: FGC_REASON, remarks: s(x.note), shpOrderNo: orderNo, createdAt: nowIso, createdBy: email };
    await t.save([{ k: 'put', p: 'pt_fgiLedger/' + id, v: row, t: nowIso }], 'server · finished goods custom issue');
    return { ok: true, id, repeat: false, row, stockNow: fgStock(rows.concat(row), sku).current };
  }, email);
}
