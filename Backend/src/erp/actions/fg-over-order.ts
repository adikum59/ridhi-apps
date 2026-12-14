/* ACTION · FINISHED GOODS, "RECEIVED MORE THAN ORDERED" — mark reviewed (9 Dec, stock phase part 6).
 *
 * Page: Replenish-App/src/app/inventory/fg-over-order.js. A receipt that took an Order Console order past what it asked for is saved
 * (fg-stock-entry) with overQty, overOrdered, overReason and overStatus 'open'. Anybody who can edit finished goods marks it reviewed.
 * The pieces stay in stock either way; the flag is about knowing why they exist.
 * Here: the right by the server ("Can edit finished goods" or admin; never a vendor); the row is read FRESH under a lock; it must be a
 * RECEIVE with extra pieces and still open (a second press says "already reviewed", and writes nothing); only the three review fields are
 * written, at the row's own paths, so nothing else on the row is overwritten. */

import type { Sql } from '../../lib/pg.ts';
import { txKit } from './tx-kit.ts';

export const NOT_REVIEWER = 'Only somebody with "Can edit finished goods" (or an admin) can review a receipt above its order. Ask an admin to tick it in Sellora → Settings → Access.';
export interface OverDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<{ admin?: boolean; vendor?: boolean; fgiEdit?: boolean } | null>;
  now: () => number;
}
export interface OverInput { id: string }

export async function fgOverReview(email: string, x: OverInput, d: OverDeps): Promise<any> {
  if (!x || !/^[A-Za-z0-9_.-]{1,100}$/.test(String(x.id || ''))) throw new Error('Which receipt?');
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || p.fgiEdit === true)) throw new Error(NOT_REVIEWER);
  const nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    const first: any = await t.get('pt_fgiLedger/' + x.id);
    if (!first || !first.txnType) throw new Error('That receipt is gone.');
    await t.lock('fg-sku:' + String(first.sku || '').trim().toUpperCase());
    const r: any = await t.get('pt_fgiLedger/' + x.id);
    if (!r || !r.txnType) throw new Error('That receipt is gone.');
    if (r.txnType !== 'RECEIVE' || !(parseFloat(String(r.overQty)) > 0)) throw new Error('That receipt did not come in above its order.');
    if (r.overStatus !== 'open') throw new Error('That one is already reviewed.');
    const base = 'pt_fgiLedger/' + x.id + '/';
    await t.save([{ k: 'put', p: base + 'overStatus', v: 'reviewed', t: nowIso }, { k: 'put', p: base + 'overReviewedBy', v: email, t: nowIso },
      { k: 'put', p: base + 'overReviewedAt', v: nowIso, t: nowIso }], 'server · finished goods over-order reviewed');
    return { ok: true, id: x.id, sku: String(r.sku || '').toUpperCase(), overQty: Number(r.overQty) };
  }, email);
}
