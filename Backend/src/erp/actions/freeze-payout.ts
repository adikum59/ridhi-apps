/* ACTION · FREEZE PAYOUT — freeze (or re-open) one half of a month's contractor / vendor payout so its figures cannot change (3 Dec).
 *
 * Today (Replenish-App/src/app/people-pay/finance-hr.js paySetFreeze, vendor-payout.js vpaySetFreeze) the page builds the whole
 * pt_payoutFreezes/<type|YYYY-MM> document from its own (minutes old) copy in HR.freezes and overwrites it with ptPut. If another
 * admin froze or re-opened a half since the page loaded, that change is silently lost (last writer wins).
 *
 * Here, in ONE database transaction, as the signed-in person:
 *   1. the right is checked by the server (admin only, as the page)
 *   2. the document is read FRESH (core.rt_get); only the chosen half is touched, the other half and legacy records are kept
 *   3. it is written with compare-and-set (core.rt_cas): anybody changed it in between -> nothing is saved
 *   4. no half left frozen -> the document is DELETED (null), never written as {}
 * The live rows are still worked out by the page (payRows / vpayLive are large page calculations); the server checks their shape,
 * refuses vendor lines without an approved rate, and works out meta (lines / pieces / amount) itself.
 * Repeat-safe: freezing a half that is already frozen keeps the FIRST snapshot and writes nothing; re-opening an open half writes nothing. */

import type { Sql } from '../../lib/pg.ts';

export type PayKind = 'cc' | 'ec' | 'vpay';
export const EMP_TYPE: Record<PayKind, string> = { cc: 'Company Contractor', ec: 'External Contractor', vpay: 'Vendor' };

export interface FreezePayoutInput {
  requestId: string;
  kind: PayKind;
  yr: number;
  mo: number;                // 1-12
  per: 1 | 2;                // 1 = 1st-15th, 2 = 16th-end
  on: boolean;               // true = freeze, false = re-open
  rows?: any[];              // the live rows (freeze only), as the page works them out
}

export const NO_RIGHT = 'Only an admin can freeze or re-open a period.';
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown) => (v == null ? '' : String(v));

export const payFreezeKey = (kind: PayKind, yr: number, mo: number) => EMP_TYPE[kind] + '|' + yr + '-' + String(mo).padStart(2, '0');

/** Legacy rule (payFrozen): no `frozen` map -> a half counts frozen when periods[per] exists. */
export function isFrozen(rec: any, per: 1 | 2): boolean {
  if (!rec || typeof rec !== 'object') return false;
  if (rec.frozen && typeof rec.frozen === 'object') return !!rec.frozen[String(per)];
  return !!(rec.periods && rec.periods[String(per)]);
}

/** Plain-words reason the input cannot be used, or ''. */
export function checkFreezeInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!(x.kind in EMP_TYPE)) return 'Pick contractors (CC / EC) or vendor payouts first.';
  if (!Number.isInteger(x.yr) || x.yr < 2020 || x.yr > 2100 || !Number.isInteger(x.mo) || x.mo < 1 || x.mo > 12) return 'The month is wrong.';
  if (x.per === 3) return 'Freeze a fortnight, not the whole month — the two halves are settled separately.';
  if (x.per !== 1 && x.per !== 2) return 'Pick the first or second half of the month.';
  if (typeof x.on !== 'boolean') return 'Say whether to freeze or re-open.';
  if (x.on) {
    if (!Array.isArray(x.rows) || !x.rows.length) return 'Nothing to freeze in this period.';
    if (x.rows.length > 5000) return 'Too many lines in one period.';
    if (x.rows.some((r: any) => !r || typeof r !== 'object' || Array.isArray(r))) return 'A line in this period is wrong.';
    if (x.kind === 'vpay') {
      const bad = x.rows.filter((r: any) => r.rate == null);
      if (bad.length) return bad.length + ' line(s) in this period have NO approved rate — '
        + bad.slice(0, 3).map((r: any) => str(r.vendor || r.vendorCode) + ' · ' + str(r.what)).join('; ') + (bad.length > 3 ? '; …' : '')
        + '. Freezing would settle that work at nothing, where no later rate could reach it. Price them first.';
    }
    for (const r of x.rows) {
      if (!num(r.amount)) return 'A line has no amount — refresh and try again.';
      if (r.rate != null && !num(r.rate)) return 'A line has a rate that is not a number.';
      if (x.kind !== 'vpay' && (!num(r.recvPcs) || !str(r.empName).trim())) return 'A line has no person or pieces — refresh and try again.';
    }
  }
  return '';
}

/** The record after this freeze / re-open; next null = delete the document; changed false = nothing to write. Pure. */
export function planFreeze(cur: any, x: FreezePayoutInput, email: string, nowIso: string): { next: any; changed: boolean } {
  const per = String(x.per);
  const rec: any = cur && typeof cur === 'object' ? JSON.parse(JSON.stringify(cur)) : {};
  if (isFrozen(cur, x.per) === x.on) return { next: cur ?? null, changed: false };
  // a legacy record (no `frozen` map) gets one built from its periods, so the other half stays frozen
  if (!rec.frozen || typeof rec.frozen !== 'object') {
    rec.frozen = {};
    for (const k of Object.keys(rec.periods || {})) rec.frozen[k] = true;
  }
  rec.periods = rec.periods && typeof rec.periods === 'object' ? rec.periods : {};
  rec.meta = rec.meta && typeof rec.meta === 'object' ? rec.meta : {};
  if (x.on) {
    const live = x.rows || [];
    rec.frozen[per] = true;
    if (x.kind === 'vpay') {
      rec.periods[per] = live.map((r: any) => ({ key: r.key, vendorCode: r.vendorCode, vendor: r.vendor, run: r.run, unit: r.unit, what: r.what,
        service: r.service, rate: r.rate, rateNote: r.rateNote, qty: r.qty, over: r.over, rej: r.rej, gone: r.gone, amount: r.amount, dels: r.dels }));
      rec.meta[per] = { by: email, at: nowIso, lines: live.length, amount: live.reduce((s: number, r: any) => s + (+r.amount || 0), 0) };
    } else {
      rec.periods[per] = live.map((r: any) => ({ empName: r.empName, articleType: r.articleType, subtype: r.subtype, size: r.size,
        recvPcs: r.recvPcs, rate: r.rate, amount: r.amount }));
      rec.meta[per] = { by: email, at: nowIso, lines: live.length,
        pieces: live.reduce((s: number, r: any) => s + (+r.recvPcs || 0), 0),
        amount: live.reduce((s: number, r: any) => s + (+r.amount || 0), 0) };   // unrounded, as the page saves it
    }
  } else {
    delete rec.frozen[per]; delete rec.periods[per]; delete rec.meta[per];
  }
  const empty = !Object.keys(rec.frozen).length;
  return { next: empty ? null : JSON.parse(JSON.stringify(rec)), changed: true };   // JSON round trip drops undefined, as the page's save does
}

export interface FreezeDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<{ admin?: boolean; vendor?: boolean } | null>;
  now: () => number;
}

export async function freezePayout(email: string, x: FreezePayoutInput, d: FreezeDeps): Promise<{ ok: true; key: string; frozen: boolean; already: boolean; record: any }> {
  const bad = checkFreezeInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !p.admin) throw new Error(NO_RIGHT);
  const key = payFreezeKey(x.kind, x.yr, x.mo), path = 'pt_payoutFreezes/' + key;
  const nowIso = new Date(d.now()).toISOString();

  return d.tx(async sql => {
    const cur = (await sql.query('select core.rt_get($1, null, null, null) as v', [path]))[0]?.v ?? null;
    const plan = planFreeze(cur, x, email, nowIso);
    if (!plan.changed) return { ok: true as const, key, frozen: x.on, already: true, record: cur };
    const r = String((await sql.query('select core.rt_cas($1, $2::jsonb, $3::jsonb) as r', [path, JSON.stringify(cur), JSON.stringify(plan.next)]))[0]?.r ?? '');
    if (r === 'changed') throw new Error('This period was changed by someone else — nothing was saved. Press Refresh and try again.');
    return { ok: true as const, key, frozen: x.on, already: false, record: plan.next };
  }, email);
}
