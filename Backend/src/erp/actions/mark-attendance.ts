/* ACTION · MARK ATTENDANCE — one person's day: punch in, punch out, typed times, absent / present (9 Dec).
 *
 * Today (Replenish-App/src/app/production/attendance.js attSave) the page builds the day's record from its own copy and writes
 * pt_attend/<day>__<NAME> with ptPut. Payroll reads these hours downstream. Its guards (the right, "punch in first", "out after
 * in") live only in the page.
 *
 * Here, as the signed-in person, in ONE database transaction:
 *   1. the right by the server: admin or "Can mark attendance" (attendMark), never a vendor
 *   2. the PERSON comes from the employee list (type and department as the list has them) — never from the page
 *   3. the day's record is read FRESH and the change applied to it exactly as attSave does (status A clears both times;
 *      an out time with no in time is refused; out must be after in); a punch refuses a second in / out and an out before an in
 *   4. written with compare-and-set (a change in between saves nothing). Record shape and words are the page's. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, CHANGED } from './tx-kit.ts';

export const ATT_NO_MARK = 'Marking attendance needs permission. Ask an admin to switch on "Can mark attendance" for your account.';
const DAY_OK = /^\d{4}-\d{2}-\d{2}$/;
const TIME_OK = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface Perms { admin?: boolean; vendor?: boolean; attendMark?: boolean }
export interface AttDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
}
export interface AttInput {
  requestId: string; day: string; name: string;
  punch?: 'in' | 'out';                                   // the quick buttons: times are the clock's
  inAt?: string; outAt?: string; status?: 'P' | 'A'; remarks?: string;   // or typed times / absent / present
}

/** A key that is safe in the database and says what it is: 2026-09-12__RINKU_KOLI (the page's attNameKey / attId). */
export const attNameKey = (n: unknown) => String(n || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
export const attId = (day: string, name: string) => String(day) + '__' + attNameKey(name);

export function checkAttInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!DAY_OK.test(String(x.day || '').trim())) return 'Pick the day first.';
  if (!String(x.name || '').trim() || !attNameKey(x.name)) return 'Who?';
  if (x.punch != null && x.punch !== 'in' && x.punch !== 'out') return 'A punch is in or out.';
  if (x.punch && !TIME_OK.test(String(x.punch === 'in' ? x.inAt : x.outAt || ''))) return 'The time is wrong.';
  for (const k of ['inAt', 'outAt'] as const) if (x[k] != null && x[k] !== '' && !TIME_OK.test(String(x[k]))) return 'Enter times as HH:MM.';
  if (x.status != null && x.status !== 'P' && x.status !== 'A') return 'The status is present or absent.';
  if (String(x.remarks || '').length > 300) return 'Remarks are too long.';
  return '';
}

export async function markAttendance(email: string, x: AttInput, d: AttDeps): Promise<{ ok: true; id: string; row: any }> {
  const bad = checkAttInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || p.attendMark === true)) throw new Error(ATT_NO_MARK);
  const day = String(x.day).trim(), nowIso = new Date(d.now()).toISOString();
  const id = attId(day, x.name);
  return d.tx(async sql => {
    const t = txKit(sql);
    const emp = (await t.get('pt_empList')) as any;
    const list: any[] = Array.isArray(emp) ? emp : (emp && Array.isArray(emp.value) ? emp.value : []);
    const e = list.find(r => Array.isArray(r) && attNameKey(r[1]) === attNameKey(x.name));
    if (!e) throw new Error('That person is not on the employee list any more.');
    const was: any = await t.get('pt_attend/' + id);

    // the quick punch buttons' own refusals (attPunch)
    if (x.punch === 'in' && was && was.inAt) throw new Error(`${e[1]} was already punched in at ${was.inAt}.`);
    if (x.punch === 'out' && (!was || !was.inAt)) throw new Error(`${e[1]} has not been punched in yet.`);
    if (x.punch === 'out' && was && was.outAt) throw new Error(`${e[1]} was already punched out at ${was.outAt}.`);

    const patch: any = {};
    if (x.punch === 'in') { patch.inAt = x.inAt; patch.status = 'P'; }
    else if (x.punch === 'out') patch.outAt = x.outAt;
    else {
      if (x.inAt !== undefined) patch.inAt = x.inAt;
      if (x.outAt !== undefined) patch.outAt = x.outAt;
      if (x.status !== undefined) patch.status = x.status;
      if (x.remarks !== undefined) patch.remarks = String(x.remarks).trim();
    }
    const next: any = Object.assign({
      id, day, empName: String(e[1]).trim(), empType: String(e[0] || '').trim(), dept: String(e[2] || '').trim(),
      inAt: '', outAt: '', status: 'P', remarks: '',
      markedBy: (was && was.markedBy) || email, markedAt: (was && was.markedAt) || nowIso,
    }, was || {}, patch, { updatedBy: email, updatedAt: nowIso });

    /* A DAY THAT CANNOT HAVE HAPPENED IS NOT SAVED. Payroll reads these hours. */
    if (next.status === 'A') { next.inAt = ''; next.outAt = ''; }
    if (next.outAt && !next.inAt) throw new Error('Punch in first — an out time with no in time is not a day.');
    if (next.inAt && next.outAt && String(next.outAt) <= String(next.inAt)) throw new Error('The out time has to be after the in time.');

    if ((await t.cas('pt_attend/' + id, was ?? null, next)) === CHANGED) throw new Error('This day was changed by someone else — nothing was saved. Refresh and try again.');
    return { ok: true as const, id, row: next };
  }, email);
}
