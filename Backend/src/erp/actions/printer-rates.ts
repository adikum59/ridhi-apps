/* ACTIONS · PRINTER RATES — approve or refuse, approve many, delete (9 Dec). What a vendor is PAID per metre or piece.
 *
 * Today (Replenish-App/src/app/people-pay/printer-rates.js prSetOk, hrPrOkAll, prEdit's delete) the page changes a row of
 * pt_printerRates in its own copy of the list and writes the difference with ptPatch. An approved rate is what prices every
 * matching vendor order line and the vendor payout, so this is money. The only guard today is the page's own `prCanApprove`.
 *
 * Here, as the signed-in person, in ONE database transaction:
 *   1. the right is checked by the server: admin or "Approve vendor rates" (rateApprove), never a vendor — the page's
 *      prCanApprove (the database rules in rules-biz/access.ts say the same: pt_printerRates is written by rateApprove)
 *   2. the row is read FRESH. Only a PENDING rate can be approved or refused ("That rate is already approved."); a row with
 *      no status counts as approved, as on the page
 *   3. each row is written with compare-and-set: somebody changed it in between = nothing saved
 *   4. approve many = one lock, all or nothing; rows already decided or gone are skipped and counted, not forced
 * Adding, editing and importing rates are NOT here yet: they carry the page's long prCheck rules and come next.
 * Record shapes and words are the page's. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, CHANGED } from './tx-kit.ts';

export const NO_APPROVE = 'Approving a vendor rate is granted separately. Ask an admin for it.';
const KEY_OK = /^[A-Za-z0-9_-]{1,80}$/;

export interface Perms { admin?: boolean; vendor?: boolean; rateApprove?: boolean }
export interface PrDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
}

/** The page's prStatus: a row with no status is Approved. */
export function prStatus(r: any): 'Approved' | 'Pending' | 'Refused' {
  const s = String((r && r.status) || '').trim().toLowerCase();
  return s === 'pending' ? 'Pending' : (s === 'refused' || s === 'rejected' ? 'Refused' : 'Approved');
}
const canApprove = (p: Perms | null) => !!p && !p.vendor && (p.admin === true || p.rateApprove === true);
const reqErr = (x: any) => (!x || typeof x !== 'object' ? 'Nothing was sent.'
  : typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100 ? 'The request has no id (requestId). Refresh the page and try again.' : '');
const path = (key: string) => 'pt_printerRates/' + key;

/** The row as the page writes it when approved / refused. */
export function stamped(r: any, ok: boolean, email: string, nowIso: string, why = ''): any {
  const row = { ...r }; delete row._key;
  return ok
    ? { ...row, status: 'Approved', approvedBy: email, approvedAt: nowIso, refusedBy: '', refusedAt: '', refusedWhy: '' }
    : { ...row, status: 'Refused', refusedBy: email, refusedAt: nowIso, refusedWhy: String(why || '').trim(), approvedBy: '', approvedAt: '' };
}

/* ===================== approve / refuse one ===================== */
export interface DecideInput { requestId: string; key: string; ok: boolean; why?: string }

export function checkDecideInput(x: any): string {
  const r = reqErr(x); if (r) return r;
  if (!KEY_OK.test(String(x.key || ''))) return 'Which rate? (key is missing)';
  if (typeof x.ok !== 'boolean') return 'Say whether to approve or refuse.';
  if (String(x.why || '').length > 300) return 'The reason is too long.';
  return '';
}

export async function decidePrinterRate(email: string, x: DecideInput, d: PrDeps): Promise<{ ok: true; key: string; status: string }> {
  const bad = checkDecideInput(x);
  if (bad) throw new Error(bad);
  if (!canApprove(await d.perms(email))) throw new Error(NO_APPROVE);
  const nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    const r: any = await t.get(path(x.key));
    if (!r || typeof r !== 'object') throw new Error('That rate is no longer in the list.');
    if (prStatus(r) !== 'Pending') throw new Error(`That rate is already ${prStatus(r).toLowerCase()}.`);
    const next = stamped(r, x.ok, email, nowIso, x.why);
    if ((await t.cas(path(x.key), r, next)) === CHANGED) throw new Error('This rate was changed by someone else — nothing was saved. Refresh and try again.');
    return { ok: true as const, key: x.key, status: next.status };
  }, email);
}

/* ===================== approve many ===================== */
export interface ApproveAllInput { requestId: string; keys: string[] }

export function checkApproveAllInput(x: any): string {
  const r = reqErr(x); if (r) return r;
  if (!Array.isArray(x.keys) || !x.keys.length) return 'Nothing in this view is waiting for approval.';
  if (x.keys.length > 2000) return 'Too many rates at once.';
  if (x.keys.some((k: unknown) => !KEY_OK.test(String(k || '')))) return 'A rate key is wrong.';
  return '';
}

export async function approveAllPrinterRates(email: string, x: ApproveAllInput, d: PrDeps): Promise<{ ok: true; approved: number; skipped: number; vendors: number }> {
  const bad = checkApproveAllInput(x);
  if (bad) throw new Error(bad);
  if (!canApprove(await d.perms(email))) throw new Error(NO_APPROVE);
  const keys = [...new Set(x.keys)];
  const nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('printer-rates');
    const changes: { k: 'put'; p: string; v: unknown; t: string }[] = [];
    const vendors = new Set<string>();
    let skipped = 0;
    for (const k of keys) {
      const r: any = await t.get(path(k));
      if (!r || typeof r !== 'object' || prStatus(r) !== 'Pending') { skipped++; continue; }   // gone, or somebody decided it meanwhile
      changes.push({ k: 'put', p: path(k), v: stamped(r, true, email, nowIso), t: nowIso });
      vendors.add(String(r.vendor || ''));
    }
    await t.save(changes, 'server · approve printer rates');                             // same transaction: all, or none
    return { ok: true as const, approved: changes.length, skipped, vendors: vendors.size };
  }, email);
}

/* ===================== delete ===================== */
export interface DeleteRateInput { requestId: string; key: string }

export async function deletePrinterRate(email: string, x: DeleteRateInput, d: PrDeps): Promise<{ ok: true; key: string }> {
  const r0 = reqErr(x); if (r0) throw new Error(r0);
  if (!KEY_OK.test(String(x.key || ''))) throw new Error('Which rate? (key is missing)');
  // deleting is the approvers' (the page: onDelete only when prCanApprove); a proposal is refused, not deleted, so a record of the decision stays
  if (!canApprove(await d.perms(email))) throw new Error(NO_APPROVE);
  return d.tx(async sql => {
    const t = txKit(sql);
    const r: any = await t.get(path(x.key));
    if (!r || typeof r !== 'object') throw new Error('That rate is no longer in the list.');
    if ((await t.cas(path(x.key), r, null)) === CHANGED) throw new Error('This rate was changed by someone else — nothing was saved. Refresh and try again.');
    return { ok: true as const, key: x.key };
  }, email);
}
