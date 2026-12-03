/* ACTION · APPROVE A SALES ORDER — into production (28 Nov).
 *
 * Today (Replenish-App/src/app/orders/raise-sales-order.js, soApproveRun) the page:
 *   1. writes the order as approved, then
 *   2. writes the order-book rows 200 at a time — an order can carry 1,200 SKUs, so a failed batch leaves the order
 *      "approved" with only part of it in the order book.
 * And the right to approve (soApprove) is only checked in the browser.
 *
 * Here: the server checks the right itself (admin, or "Can approve sales orders"; never a vendor), reads the order and
 * the order book FRESH, and writes the approval and every missing order-book row in ONE rt_save — all or nothing.
 * Approving twice adds nothing twice: a row exists per order + SKU, and those already in the book are left alone.
 * The records are the same shape the page writes, so every screen reads them as before. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, valuesOf, CHANGED } from './tx-kit.ts';

export interface ApproveInput {
  requestId: string;
  orderId: string;
  mode: 'complete' | 'lines';      // one date for the whole order, or the date already on each line
  date?: string;                   // YYYY-MM-DD, for 'complete'
  remarks?: string;
}
export interface Change { k: 'put'; p: string; v: unknown; t: string }

export const UC = (s: unknown) => String(s == null ? '' : s).trim().toUpperCase();
const linesOf = (o: any): any[] => (Array.isArray(o?.lines) ? o.lines : Object.values(o?.lines || {})).filter(Boolean);
const isB2B = (ch: unknown) => UC(ch) === 'B2B';
const KEY_OK = /^[^/\s][^/]{0,199}$/;

export const NO_RIGHT = 'Approving a sales order needs permission. Ask an admin to switch on "Can approve sales orders" for your account.';

export function checkApproveInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!KEY_OK.test(String(x.orderId || ''))) return 'Which order?';
  if (x.mode !== 'complete' && x.mode !== 'lines') return 'Pick how delivery is dated: one date, or the date on each line.';
  if (x.mode === 'complete' && !/^\d{4}-\d{2}-\d{2}$/.test(String(x.date || ''))) return 'Set the delivery date for the order, or switch to the date already on each line.';
  return '';
}

/** The approved order and the order-book rows to add, or a plain reason. Pure: works on what was read. */
export function planApproval(o: any, existingBookSkus: Set<string>, master: Map<string, any>, x: ApproveInput, by: string, nowIso: string)
  : { order: any; rows: any[] } | { error: string } {
  if (!o || typeof o !== 'object') return { error: 'That order is gone — press Refresh.' };
  const st = String(o.status || 'draft').toLowerCase();
  if (o.deleted || o.cancelled || ['cancelled', 'canceled', 'deleted', 'rejected'].includes(st)) return { error: `This order is ${st === 'draft' ? 'deleted' : st} — it cannot be approved.` };
  const again = st === 'approved';   // approving again only fills in missing book lines; the FIRST approval's name and time stay
  let lines = linesOf(o).slice();
  if (!lines.length) return { error: 'This order has no lines to approve.' };
  if (x.mode === 'complete') lines = lines.map(l => ({ ...l, deliveryDate: x.date }));
  else {
    const missing = lines.filter(l => !l.deliveryDate).length;
    if (missing) return { error: `${missing} line(s) have no delivery date, so there is nothing to approve them against.` };
  }
  const order = {
    ...o, lines, status: 'approved', saRemarks: String(x.remarks || '').trim().slice(0, 1000),
    approvedAt: again && o.approvedAt ? o.approvedAt : nowIso, approvedBy: again && o.approvedBy ? o.approvedBy : by,
    ...(again ? { reapprovedAt: nowIso, reapprovedBy: by } : {}),
    deliveryMode: x.mode === 'complete' ? 'complete' : 'partial',
    deliveryDate: x.mode === 'complete' ? x.date : '',
  };

  // one order-book row per SKU, at a key made of the order and the SKU: approving twice lands on the same keys
  const per = new Map<string, number>(), firstOf = new Map<string, any>();
  for (const l of lines) {
    const s = UC(l.sku); if (!s) continue;
    per.set(s, (per.get(s) || 0) + (parseFloat(l.qty) || 0));
    if (!firstOf.has(s)) firstOf.set(s, l);
  }
  const b2b = isB2B(o.channel), rows: any[] = [];
  for (const [s, v] of per) {
    const qty = Math.round(v);
    if (qty <= 0 || existingBookSkus.has(s)) continue;
    const m = master.get(s) || {}, l = firstOf.get(s) || {};
    const bits = b2b ? [l.brand, l.itemName, l.material && 'Material: ' + l.material,
      l.label && !/^no$/i.test(l.label) && 'Label: ' + l.label,
      l.customization && !/^no$/i.test(l.customization) && 'Customization: ' + l.customization].filter(Boolean) : [];
    rows.push({
      id: 'ob_so_' + UC(o._id ?? x.orderId) + '_' + s, orderNo: o._id ?? x.orderId, orderDate: o.orderDate || nowIso.slice(0, 10),
      sku: s, articleType: String(m.articleType || ''), articleSubtype: String(m.subtype || ''),
      color: String(m.color || (b2b ? l.color : '') || ''), size: String(m.size || l.size || ''), qty,
      remarks: 'From approved Sales Order' + (o.buyerName ? ' · ' + o.buyerName : '') + (bits.length ? ' · ' + bits.join(' · ') : ''), src: 'SO',
      uploadedBy: by, uploadedAt: nowIso,
      ...(o.saleMonth ? { saleMonth: o.saleMonth } : {}),
      ...(b2b ? { needsSku: !master.has(s), shopImg: String(l.img || ''), brand: String(l.brand || ''), itemName: String(l.itemName || ''),
        label: String(l.label || ''), material: String(l.material || ''), customization: String(l.customization || '') } : {}),
    });
  }
  if (rows.length > 1990) return { error: `This order has ${rows.length} SKUs to add; one save takes at most 1,990. Split the order.` };
  return { order, rows };
}

export interface ApproveDeps {
  /** one database transaction as the signed-in person (PgDb.tx): everything is saved, or nothing */
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  /** the person's rights as the server reads them, with the server key */
  perms: (email: string) => Promise<{ admin?: boolean; soApprove?: boolean; vendor?: boolean } | null>;
  now: () => number;
  beforeSave?: (changes: Change[]) => Promise<void>;
}

/** 3 Dec (review): ONE transaction. One approval of an order at a time (lock), the order written only if nobody changed it
 *  since it was read (compare-and-set), then the missing book rows. An edit made in between is never lost: the person is
 *  told to refresh. Repeats add nothing: the book is read fresh and rows sit at keys made of order + SKU. */
export async function approveSalesOrder(email: string, x: ApproveInput, d: ApproveDeps): Promise<{ ok: true; orderId: string; added: number; alreadyInBook: number }> {
  const bad = checkApproveInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin || p.soApprove)) throw new Error(NO_RIGHT);

  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('approve-sales-order|' + x.orderId);
    const path = 'pt_salesOrders/' + x.orderId;
    const o = await t.get(path);
    const id = (o as any)?._id ?? x.orderId;
    const have = new Set(valuesOf(await t.get('pt_orderBook', 'orderNo', id)).filter(r => UC(r.orderNo) === UC(id)).map(r => UC(r.sku)));
    const nowIso = new Date(d.now()).toISOString();
    // 3 Dec (speed): which rows are missing does not depend on the SKU master, so plan first without it and read the
    // whole master only when there is at least one row to fill in (a repeat approval with every SKU in the book skips it)
    let plan = planApproval(o, have, new Map(), x, email, nowIso);
    if (!('error' in plan) && plan.rows.length) {
      const master = new Map<string, any>(valuesOf(await t.get('pt_masterDB')).map((r: any) => [UC(r.sku), r]));
      plan = planApproval(o, have, master, x, email, nowIso);
    }
    if ('error' in plan) throw new Error(plan.error);
    const rows: Change[] = plan.rows.map((r): Change => ({ k: 'put', p: 'pt_orderBook/' + r.id, v: r, t: nowIso }));
    if (d.beforeSave) await d.beforeSave([{ k: 'put', p: path, v: plan.order, t: nowIso }, ...rows]);
    if (await t.cas(path, o, plan.order) === CHANGED) throw new Error('This order was changed by someone else just now — nothing was saved. Press Refresh and approve again.');
    await t.save(rows, 'server · approve sales order');          // same transaction: with the approval, or not at all
    return { ok: true as const, orderId: x.orderId, added: plan.rows.length, alreadyInBook: have.size };
  }, email);
}
