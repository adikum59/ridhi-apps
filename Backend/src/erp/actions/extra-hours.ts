/* ACTIONS · EXTRA HOURS — log, edit / delete, authorise (8 Dec). Three actions in this file, one transaction each.
 *
 * Today (Replenish-App/src/app/people-pay/printer-rates.js hrEhNew / hrEditEh, vendor-payout.js ehSetOne / hrAuthAll) the page
 * checks everything on its own copy and writes pt_extraHours/<id> with ptPut. Authorising is what lets hours reach a payout,
 * and the only guard is the page's own `ME.admin`.
 *
 * Here, as the signed-in person, in ONE database transaction:
 *   1. rights are checked by the server: log / edit / delete = admin or the Finance & HR tab (hr), never a vendor;
 *      authorise = admin only (as the page)
 *   2. everything is read FRESH (employee list, the day's other entries, the month freeze pt_ehFreezes/<YYYY-MM>)
 *   3. a frozen month refuses the change (the page's ehFrozen), on the old date and on the new one
 *   4. a row is written with compare-and-set (core.rt_cas) against what was read: changed in between = nothing saved
 *   5. the id of a new entry comes from the request (requestKey), so a repeat writes nothing twice
 *   6. authorise many = one lock and one list of changes, all or nothing (the page's single multi-path patch)
 * Record shapes, words and rules are the page's. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf, CHANGED } from './tx-kit.ts';

export const NO_HR = 'Extra hours need the Finance & HR screen. Ask an admin to give you access to it.';
export const NO_AUTH = 'Only an admin can authorise extra hours.';
const STATUSES = ['pending', 'authorized'];
const DATE_OK = /^\d{4}-\d{2}-\d{2}$/;
const ID_OK = /^eh_[A-Za-z0-9_]{1,60}$/;

export interface Perms { admin?: boolean; vendor?: boolean; tabs?: string[] }
export interface EhDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
}

/* ---- the page's own small helpers (finance-hr.js:110-122), the same rules ---- */
export const hrN = (s: unknown) => String(s == null ? '' : s).trim().toLowerCase();
export const ehMonthKey = (d: unknown) => String(d || '').slice(0, 7);
/** Hours between two clock times; past midnight counts; null = not both times. */
export function ehHours(from: unknown, to: unknown): number | null {
  const m = (s: unknown) => { const p = String(s || '').match(/^(\d{1,2}):(\d{2})$/); return p ? (+p[1]) * 60 + (+p[2]) : null; };
  const a = m(from), b = m(to);
  if (a == null || b == null) return null;
  let d = b - a;
  if (d <= 0) d += 24 * 60;
  return Math.round((d / 60) * 100) / 100;
}

const canHr = (p: Perms | null) => !!p && !p.vendor && (p.admin === true || (Array.isArray(p.tabs) && p.tabs.includes('hr')));
const frozenOf = async (t: ReturnType<typeof txKit>, date: unknown) => { const k = ehMonthKey(date); return DATE_OK.test(String(date || '')) ? !!(await t.get('pt_ehFreezes/' + k)) : false; };
const frozenMsg = (date: unknown) => `${ehMonthKey(date)} is frozen — extra hours for that month are locked.`;
const hoursErr = (from: unknown, to: unknown): string => {
  const h = ehHours(from, to);
  if (h == null) return 'Enter both times as HH:MM.';
  if (h <= 0) return 'The end time must be after the start time.';
  if (h > 24) return 'Extra hours cannot be more than 24 in a day.';
  return '';
};
const reqErr = (x: any) => (!x || typeof x !== 'object' ? 'Nothing was sent.'
  : typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100 ? 'The request has no id (requestId). Refresh the page and try again.' : '');

/* ===================== 1. LOG ===================== */
export interface LogEhInput { requestId: string; date: string; dept: string; name: string; from: string; to: string; remarks?: string }

export function checkLogInput(x: any): string {
  const r = reqErr(x); if (r) return r;
  if (!DATE_OK.test(String(x.date || '').trim())) return 'Enter the date.';
  if (!String(x.dept || '').trim()) return 'Select the department.';
  if (!String(x.name || '').trim()) return 'Enter the employee.';
  if (String(x.remarks || '').length > 500) return 'Remarks are too long.';
  return hoursErr(x.from, x.to);
}

export async function logExtraHours(email: string, x: LogEhInput, d: EhDeps): Promise<{ ok: true; id: string; repeat: boolean }> {
  const bad = checkLogInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!canHr(p)) throw new Error(NO_HR);
  const date = String(x.date).trim(), dept = String(x.dept).trim(), name = String(x.name).trim();
  const id = 'eh_' + requestKey(email, 'log-extra-hours', x.requestId);
  const nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    const have = await t.get('pt_extraHours/' + id);
    if (have) return { ok: true as const, id, repeat: true };                      // this very request was saved before
    const emp = valuesOf(await t.get('pt_empList'));
    /* matched on name AND department together (the same name can be in two departments) */
    const rec = emp.find((e: any) => hrN(e?.[1]) === hrN(name) && hrN(e?.[2]) === hrN(dept));
    if (!rec) {
      const anywhere = emp.some((e: any) => hrN(e?.[1]) === hrN(name));
      throw new Error(anywhere ? `"${name}" is not listed under ${dept}. Pick the right department.` : `"${name}" is not in the employee list. Add them there first.`);
    }
    const all = valuesOf(await t.get('pt_extraHours'));
    if (all.some((r: any) => r.date === date && hrN(r.empName) === hrN(name))) throw new Error(`${name} already has an entry on ${date}. Edit that one instead.`);
    if (await frozenOf(t, date)) throw new Error(frozenMsg(date));
    const row = {
      id, date, empName: rec[1], department: rec[2], hours: ehHours(x.from, x.to),
      fromTime: String(x.from).trim(), toTime: String(x.to).trim(),
      remarks: String(x.remarks || '').trim(), status: 'pending',
      enteredBy: email, enteredByName: email, enteredAt: nowIso,
      authorizedBy: '', authorizedByName: '', authorizedAt: '',
    };
    if ((await t.cas('pt_extraHours/' + id, null, row)) === CHANGED) throw new Error('Someone saved at the same moment — nothing was saved. Try again.');
    return { ok: true as const, id, repeat: false };
  }, email);
}

/* ===================== 2. EDIT / DELETE ===================== */
export interface EditEhInput { requestId: string; id: string; from?: string; to?: string; remarks?: string; status?: string; date?: string; remove?: boolean }

export function checkEditInput(x: any): string {
  const r = reqErr(x); if (r) return r;
  if (!ID_OK.test(String(x.id || ''))) return 'Which entry? (id is missing)';
  if (x.remove === true) return '';
  if (x.date != null && !DATE_OK.test(String(x.date))) return 'The date is wrong.';
  if (x.status != null && !STATUSES.includes(String(x.status))) return 'The authorisation must be pending or authorized.';
  if (String(x.remarks || '').length > 500) return 'Remarks are too long.';
  return hoursErr(x.from, x.to);
}

export async function editExtraHours(email: string, x: EditEhInput, d: EhDeps): Promise<{ ok: true; id: string; removed: boolean; row: any }> {
  const bad = checkEditInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!canHr(p)) throw new Error(NO_HR);
  const admin = p!.admin === true;
  const path = 'pt_extraHours/' + x.id;
  const nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    const r: any = await t.get(path);
    if (!r || typeof r !== 'object') throw new Error('That entry is gone — refresh and try again.');
    if (x.remove === true) {
      if (await frozenOf(t, r.date)) throw new Error(frozenMsg(r.date));
      if ((await t.cas(path, r, null)) === CHANGED) throw new Error('This entry was changed by someone else — nothing was saved. Refresh and try again.');
      return { ok: true as const, id: x.id, removed: true, row: null };
    }
    /* the date is an admin-only field on the page; everybody else keeps the entry's own day */
    const date = String((admin && x.date) || r.date).trim();
    if ((await frozenOf(t, date)) || (await frozenOf(t, r.date))) throw new Error(frozenMsg(date));
    const hours = ehHours(x.from, x.to) as number;
    if (date !== r.date) {
      const all = valuesOf(await t.get('pt_extraHours'));
      if (all.some((y: any) => y.id !== r.id && y.date === date && hrN(y.empName) === hrN(r.empName))) throw new Error(`${r.empName} already has an entry on ${date}.`);
    }
    const was = String(r.status || 'pending');
    const timesChanged = hours !== (Number(r.hours) || 0);
    let status = admin ? String(x.status || r.status || 'pending') : was;
    // A changed figure is not the figure that was approved.
    if (timesChanged && was === 'authorized' && status === 'authorized' && !admin) status = 'pending';
    const next: any = { ...r, date, hours, fromTime: String(x.from).trim(), toTime: String(x.to).trim(), remarks: String(x.remarks || '').trim(), status, editedBy: email, editedAt: nowIso };
    if (status === 'authorized' && was !== 'authorized') { next.authorizedBy = email; next.authorizedByName = email; next.authorizedAt = nowIso; }
    if (status !== 'authorized') { next.authorizedBy = ''; next.authorizedByName = ''; next.authorizedAt = ''; }
    if ((await t.cas(path, r, next)) === CHANGED) throw new Error('This entry was changed by someone else — nothing was saved. Refresh and try again.');
    return { ok: true as const, id: x.id, removed: false, row: next };
  }, email);
}

/* ===================== 3. AUTHORISE (one or many) ===================== */
export interface AuthEhInput { requestId: string; ids: string[]; on: boolean }

export function checkAuthInput(x: any): string {
  const r = reqErr(x); if (r) return r;
  if (!Array.isArray(x.ids) || !x.ids.length) return 'Nothing to authorise.';
  if (x.ids.length > 2000) return 'Too many entries at once.';
  if (x.ids.some((i: unknown) => !ID_OK.test(String(i || '')))) return 'An entry id is wrong.';
  if (typeof x.on !== 'boolean') return 'Say whether to authorise or move back to pending.';
  return '';
}

export async function authoriseExtraHours(email: string, x: AuthEhInput, d: EhDeps): Promise<{ ok: true; changed: number; already: number; frozen: number; hours: number }> {
  const bad = checkAuthInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || p.admin !== true) throw new Error(NO_AUTH);
  const ids = [...new Set(x.ids)];
  const nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('extra-hours');
    const changes: { k: 'put'; p: string; v: unknown; t: string }[] = [];
    let already = 0, frozen = 0, hours = 0, firstFrozen = '';
    const months: Record<string, boolean> = {};
    for (const id of ids) {
      const r: any = await t.get('pt_extraHours/' + id);
      if (!r || typeof r !== 'object') throw new Error('An entry is gone — refresh and try again. Nothing was changed.');
      const m = ehMonthKey(r.date);
      if (!(m in months)) months[m] = await frozenOf(t, r.date);
      if (months[m]) { frozen++; firstFrozen = firstFrozen || r.date; continue; }
      if ((String(r.status || 'pending') === 'authorized') === x.on) { already++; continue; }
      const next: any = { ...r, status: x.on ? 'authorized' : 'pending', authorizedBy: x.on ? email : '', authorizedByName: x.on ? email : '', authorizedAt: x.on ? nowIso : '' };
      delete next._key;
      changes.push({ k: 'put', p: 'pt_extraHours/' + id, v: next, t: nowIso });
      hours += Number(r.hours) || 0;
    }
    if (!changes.length && frozen && !already) throw new Error(frozenMsg(firstFrozen));
    await t.save(changes, 'server · authorise extra hours');                         // same transaction: all of them, or none
    return { ok: true as const, changed: changes.length, already, frozen, hours };
  }, email);
}
