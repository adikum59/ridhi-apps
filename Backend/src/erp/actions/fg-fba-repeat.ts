/* ACTION · FINISHED GOODS, REPEAT FBA DISPATCH — approve or reject a waiting request (9 Dec, stock phase part 7).
 *
 * Page: Replenish-App/src/app/inventory/fg-fba-repeat.js. A SKU that already went to FBA in the past 7 days is not sent again straight away:
 * the new entry becomes a request at pt_fgiSettings/_fbaRepeat/<id> (<id> is also the movement's own id) and the pieces stay in the store until
 * the FBA repeat approver (right fbaRepeatApprove) or an admin decides. Asking is part of the entry form, FG Scanning and the packing flows
 * and goes with them; THIS action is the deciding.
 *   reject   always possible for an approver; needs a reason the requester sees; only a request still open (waiting, or an approval that began
 *            and never finished for 2 minutes)
 *   approve  the page's own rules: refused while FBA lists are on (stock then goes to FBA by a list only: "reject it" instead) — the server
 *            is told that by `fbaListsOn`; NOT told = lists are taken as ON, the live default since 1 Dec, so approve is refused in the page's
 *            words and only rejecting works. With lists off: the store must hold the pieces now, and the store-share check (`shareRefusal`)
 *            must be given; then the movement is written (dated today in India, still in the requester's name) and the request marked approved
 *            in ONE transaction, so there is no half-approved state and no claim to put back.
 * Said plainly: the page deals a non-packing request's orders afresh (fgiOutAlloc); that is not on this server, so the orders asked with are kept. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, valuesOf, CHANGED } from './tx-kit.ts';
import { fgStock } from './fg-store.ts';
import type { FgEntryChecks } from '../fg-entry-page.ts';

export const FAP_PATH = 'pt_fgiSettings/_fbaRepeat';
export const FAP_NOT_APPROVER = 'Only the FBA repeat approver or an admin can decide a repeat FBA request.';
export const FAP_BY_LIST = 'New pieces go to FBA only by an FBA list now. A request made earlier cannot be approved: reject it, then tick the SKU on Finished Goods and put it on a list.';
const CLAIM_MS = 2 * 60 * 1000;
export interface FapPerms { admin?: boolean; vendor?: boolean; fbaRepeatApprove?: boolean }
export interface FapDeps extends Partial<Pick<FgEntryChecks, 'shareRefusal'>> {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<FapPerms | null>;
  now: () => number;
  /** are FBA lists on? not given = on (the live default) */
  fbaListsOn?: () => Promise<boolean>;
}
export type FapInput = { op: 'approve'; id: string } | { op: 'reject'; id: string; reason: string };

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const who = (e: unknown) => s(e).split('@')[0] || 'not known';
const dmy = (iso: string) => iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4);

/** can it still be decided? (page: fapOpen) */
const isOpen = (q: any, nowMs: number) => !!q && (q.status === 'waiting' || (q.status === 'approving' && nowMs - Date.parse(q.decidedAt) > CLAIM_MS));
const decidedWhy = (q: any) => !q ? 'That request is gone — press Refresh.'
  : q.status === 'approving' ? `${who(q.decidedBy)} is approving it just now — press Refresh in 2 minutes.`
    : `Already ${q.status} by ${who(q.decidedBy)} — press Refresh.`;

export function checkFap(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (!/^[A-Za-z0-9_.-]{1,120}$/.test(s(x.id))) return 'Which request?';
  if (x.op === 'approve') return '';
  if (x.op !== 'reject') return 'Pick what to do.';
  if (!s(x.reason)) return 'Say why it is rejected — the person who asked sees this.';
  return s(x.reason).length > 300 ? 'The reason is too long.' : '';
}

export async function fbaRepeat(email: string, x: FapInput, d: FapDeps): Promise<any> {
  const bad = checkFap(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || p.fbaRepeatApprove === true)) throw new Error(FAP_NOT_APPROVER);
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString(), path = FAP_PATH + '/' + x.id;
  if (x.op === 'approve') {
    const on = d.fbaListsOn ? await d.fbaListsOn() : true;
    if (on) throw new Error(FAP_BY_LIST);
    if (!d.shareRefusal) throw new Error('The store-share check for FBA is not on this server yet, so a repeat FBA cannot be approved here — nothing was saved.');
  }
  return d.tx(async sql => {
    const t = txKit(sql);
    const first: any = await t.get(path);
    if (!first) throw new Error(decidedWhy(null));
    const sku = uc(first.sku);
    await t.lock('fg-sku:' + sku);
    const was: any = await t.get(path);
    if (!isOpen(was, nowMs)) throw new Error(decidedWhy(was));

    if (x.op === 'reject') {
      const next = { ...was, status: 'rejected', reason: s(x.reason), decidedBy: email, decidedAt: nowIso };
      if ((await t.cas(path, was, next)) === CHANGED) throw new Error('Somebody else decided this request just now — press Refresh.');
      return { ok: true, op: 'reject', id: x.id };
    }

    const row0 = was.row || {};
    const qty = Number(was.qty) || 0;
    if (!sku || !(qty >= 1) || !row0.txnType) throw new Error('That request is not complete — reject it.');
    const rows = valuesOf(await t.get('pt_fgiLedger', 'sku', sku)).filter((r: any) => r && uc(r.sku) === sku);
    const have = fgStock(rows, sku).current;
    if (qty > have) throw new Error(`Not approved — ${sku} has ${nf(Math.max(0, have))} piece(s) in the India Store, not ${nf(qty)}.`);
    const kept = await d.shareRefusal!(sql, rows, [{ sku, qty, orders: row0.orders || [] }]);
    if (kept) throw new Error('Not approved — ' + kept);
    const today = new Date(nowMs + 330 * 60000).toISOString().slice(0, 10);
    // the movement leaves the store now, still in the name of who asked; the request and the movement are written together
    const row = { ...row0, _id: x.id, date: dmy(today), createdAt: nowIso, fbaRepeatId: x.id, fbaRepeatBy: email };
    const done = { ...was, status: 'approved', decidedBy: email, decidedAt: nowIso };
    if ((await t.cas(path, was, done)) === CHANGED) throw new Error('Somebody else decided this request just now — press Refresh.');
    await t.save([{ k: 'put', p: 'pt_fgiLedger/' + x.id, v: row, t: nowIso }], 'server · finished goods repeat FBA approved');
    return { ok: true, op: 'approve', id: x.id, sku, qty, text: `${sku}: ${nf(qty)} pcs approved (asked by ${who(was.askedBy)}) and sent to FBA.` };
  }, email);
}
