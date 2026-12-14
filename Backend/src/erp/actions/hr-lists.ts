/* ACTIONS · THE HR LISTS — employees, pay rates, advances (9 Dec). Three actions, one transaction each.
 *
 * Today (Replenish-App/src/app/people-pay/finance-hr.js hrPutList, printer-rates.js hrSaveEmp / hrSaveRate, vendor-payout.js
 * hrSetAdvance) the page edits its own copy of a WHOLE list (pt_empList, pt_rateList, pt_advances) and overwrites the stored
 * list with ptPut. It first compares against what it saw (HR_SEEN), but that is read-then-write with a gap: two admins in the
 * same second still overwrite each other. The lists are positional because the production register's other tool reads them by
 * position (finance-hr.js:32), so the layout is NOT changed here: rows keep their order, new rows go at the end.
 *
 * Here, as the signed-in person, in ONE database transaction:
 *   1. rights by the server (see each action); never a vendor
 *   2. one lock per list, the list is read FRESH, the ONE change is applied to it (add / edit / delete a row found by who it is,
 *      not by a screen position), and the list is written with compare-and-set. Nobody else's change is lost.
 *   3. the page's own checks and words (duplicates, "more than zero", an employee named in live work cannot be removed)
 * Rates and advances are pay. The page lets any HR-screen user change them; the server asks for an admin (decided 8 Dec:
 * "admin only until a right is named"). Loosen it in one place (canPay) if that is wrong. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf, CHANGED } from './tx-kit.ts';

export const NO_HR = 'This needs the Finance & HR screen. Ask an admin to give you access to it.';
export const NO_PAY = 'Only an admin can change pay rates and advances.';
export const NO_DELETE = 'Only somebody with "Can add and delete employees" (or an admin) can remove an employee.';
export const RATE_FOR = ['Company Contractor', 'External Contractor'];

export interface Perms { admin?: boolean; vendor?: boolean; empEdit?: boolean; tabs?: string[] }
export interface HrDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
}

export const hrN = (s: unknown) => String(s == null ? '' : s).trim().toLowerCase();
const s = (v: unknown) => String(v == null ? '' : v).trim();
const reqErr = (x: any) => (!x || typeof x !== 'object' ? 'Nothing was sent.'
  : typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100 ? 'The request has no id (requestId). Refresh the page and try again.' : '');
/** the page's hrRow: an array node can come back as an array or as { value: [...] } */
const hrRow = (r: any): any[] => (Array.isArray(r) ? r : (r && Array.isArray(r.value) ? r.value : []));
const canEmp = (p: Perms | null) => !!p && !p.vendor && (p.admin === true || p.empEdit === true || (Array.isArray(p.tabs) && p.tabs.includes('hr')));
const canDeleteEmp = (p: Perms | null) => !!p && !p.vendor && (p.admin === true || p.empEdit === true);
const canPay = (p: Perms | null) => !!p && !p.vendor && p.admin === true;

/* ===================== 1. EMPLOYEES ===================== */
export interface EmployeeInput { requestId: string; op: 'add' | 'edit' | 'delete'; was?: { name: string; dept: string }; name?: string; type?: string; dept?: string; phone?: string }

export function checkEmployeeInput(x: any): string {
  const r = reqErr(x); if (r) return r;
  if (!['add', 'edit', 'delete'].includes(x.op)) return 'Say whether to add, edit or delete.';
  if (x.op !== 'add' && (!x.was || !s(x.was.name) || !s(x.was.dept))) return 'Which employee? (name and department are missing)';
  if (x.op === 'delete') return '';
  if (!s(x.name)) return 'Enter the name.';
  if (x.op === 'add' && !s(x.type)) return 'Select the employment type.';
  if (!s(x.dept)) return 'Select the department.';
  if ([x.name, x.type, x.dept, x.phone].some(v => s(v).length > 120)) return 'A field is too long.';
  return '';
}

export async function saveEmployee(email: string, x: EmployeeInput, d: HrDeps): Promise<{ ok: true; op: string; count: number }> {
  const bad = checkEmployeeInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!canEmp(p)) throw new Error(NO_HR);
  if (x.op === 'delete' && !canDeleteEmp(p)) throw new Error(NO_DELETE);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('emp-list');
    const cur = await t.get('pt_empList');
    const list = hrRow(cur).map(r => (Array.isArray(r) ? r.slice() : r));
    const at = (name: string, dept: string, skip = -1) => list.findIndex((e, j) => j !== skip && Array.isArray(e) && hrN(e[1]) === hrN(name) && hrN(e[2]) === hrN(dept));
    let next = list;
    if (x.op === 'add') {
      // The same name in two departments is real; the same name in the SAME one is a duplicate.
      if (at(s(x.name), s(x.dept)) >= 0) throw new Error(`${s(x.name)} is already listed under ${s(x.dept)}.`);
      next = list.concat([[s(x.type), s(x.name), s(x.dept), s(x.phone)]]);
    } else {
      const i = at(x.was!.name, x.was!.dept);
      if (i < 0) throw new Error('That employee is no longer in the list.');
      if (x.op === 'edit') {
        if (at(s(x.name), s(x.dept), i) >= 0) throw new Error(`${s(x.name)} is already listed under ${s(x.dept)}.`);
        next = list.slice(); next[i] = [s(x.type) || s(list[i][0]), s(x.name), s(x.dept), s(x.phone)];
      } else {
        // Their work would name somebody the list no longer has, and the payout reading it would pass over them.
        const n = hrN(list[i][1]);
        const base = valuesOf(await t.get('pt_baseData')).filter((r: any) => hrN(r.empName) === n).length;
        const hours = valuesOf(await t.get('pt_extraHours')).filter((r: any) => hrN(r.empName) === n).length;
        const qc = valuesOf(await t.get('pt_qcIssuance')).filter((r: any) => hrN(r.employee) === n).length;
        if (base + hours + qc) throw new Error(`${list[i][1]} cannot be removed — named in ${base} Job Work Register row(s), ${hours} extra-hours entr${hours === 1 ? 'y' : 'ies'} and ${qc} QC alteration(s).`);
        next = list.filter((_, j) => j !== i);
      }
    }
    if ((await t.cas('pt_empList', cur ?? null, next)) === CHANGED) throw new Error('The employee list was changed by someone else — nothing was saved. Refresh and try again.');
    return { ok: true as const, op: x.op, count: next.length };
  }, email);
}

/* ===================== 2. PAY RATES (pt_rateList: [article, subtype, size, for, rate, commission]) ===================== */
export interface PayRateInput { requestId: string; op: 'add' | 'edit' | 'delete'; was?: { at: string; sub: string; size: string; for: string }; at?: string; sub?: string; size?: string; for?: string; rate?: number | string; comm?: string }

export function checkPayRateInput(x: any): string {
  const r = reqErr(x); if (r) return r;
  if (!['add', 'edit', 'delete'].includes(x.op)) return 'Say whether to add, edit or delete.';
  if (x.op !== 'add' && (!x.was || !s(x.was.at) || !s(x.was.sub) || !s(x.was.size) || !s(x.was.for))) return 'Which rate? (article, subtype, size and employment type are missing)';
  if (x.op === 'delete') return '';
  if (!s(x.at)) return 'Select the article type.';
  if (!s(x.sub)) return 'Select the subtype.';
  if (!s(x.size)) return 'Enter the size.';
  if (!(parseFloat(String(x.rate)) > 0)) return 'The rate must be more than zero.';
  if (!RATE_FOR.includes(s(x.for))) return 'Pick Company Contractor or External Contractor.';
  if ([x.at, x.sub, x.size, x.comm].some(v => s(v).length > 120)) return 'A field is too long.';
  return '';
}

export async function savePayRate(email: string, x: PayRateInput, d: HrDeps): Promise<{ ok: true; op: string; count: number }> {
  const bad = checkPayRateInput(x);
  if (bad) throw new Error(bad);
  if (!canPay(await d.perms(email))) throw new Error(NO_PAY);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('rate-list');
    const cur = await t.get('pt_rateList');
    const list = hrRow(cur).map(r => (Array.isArray(r) ? r.slice() : r));
    const same = (r: any, a: string, b: string, c: string, f: string) => Array.isArray(r) && hrN(r[0]) === hrN(a) && hrN(r[1]) === hrN(b) && hrN(r[2]) === hrN(c) && hrN(r[3]) === hrN(f);
    const find = (a: string, b: string, c: string, f: string, skip = -1) => list.findIndex((r, j) => j !== skip && same(r, a, b, c, f));
    let next = list;
    if (x.op === 'delete') {
      const i = find(x.was!.at, x.was!.sub, x.was!.size, x.was!.for);
      if (i < 0) throw new Error('That rate is no longer in the list.');
      next = list.filter((_, j) => j !== i);
    } else {
      const skip = x.op === 'edit' ? find(x.was!.at, x.was!.sub, x.was!.size, x.was!.for) : -1;
      if (x.op === 'edit' && skip < 0) throw new Error('That rate is no longer in the list.');
      // A second rate for the same combination is never used (rateFor takes the first match), so it would sit there paying nothing.
      if (find(s(x.at), s(x.sub), s(x.size), s(x.for), skip) >= 0) throw new Error(`A rate already exists for ${s(x.at)} / ${s(x.sub)} / ${s(x.size)} / ${s(x.for)}.`);
      const rec = [s(x.at), s(x.sub), s(x.size), s(x.for), parseFloat(String(x.rate)) || 0, s(x.comm) || 'NA'];
      if (x.op === 'add') next = list.concat([rec]); else { next = list.slice(); next[skip] = rec; }
    }
    if ((await t.cas('pt_rateList', cur ?? null, next)) === CHANGED) throw new Error('The rate list was changed by someone else — nothing was saved. Refresh and try again.');
    return { ok: true as const, op: x.op, count: next.length };
  }, email);
}

/* ===================== 3. ADVANCE (pt_advances: one row per person per month) ===================== */
export interface AdvanceInput { requestId: string; name: string; ym: string; amount: number | string; remarks?: string }

export function checkAdvanceInput(x: any): string {
  const r = reqErr(x); if (r) return r;
  if (!s(x.name)) return 'Which person?';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s(x.ym))) return 'The month is wrong.';
  const a = parseFloat(String(x.amount)) || 0;
  if (a < 0) return 'An advance cannot be negative.';
  if (a > 100_000_000) return 'That amount is too large.';
  if (s(x.remarks).length > 300) return 'Remarks are too long.';
  return '';
}

export async function setAdvance(email: string, x: AdvanceInput, d: HrDeps): Promise<{ ok: true; amount: number; replaced: boolean }> {
  const bad = checkAdvanceInput(x);
  if (bad) throw new Error(bad);
  if (!canPay(await d.perms(email))) throw new Error(NO_PAY);
  const amt = parseFloat(String(x.amount)) || 0;
  const nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('advances');
    const cur = await t.get('pt_advances');
    const list = valuesOf(cur);
    // One row per person per month: the old one goes, so two do not stack up unnoticed.
    let next = list.filter((a: any) => !(hrN(a.empName) === hrN(x.name) && a.ym === s(x.ym)));
    const replaced = next.length !== list.length;
    if (amt > 0) next = next.concat([{ id: 'adv_' + requestKey(email, 'set-advance', x.requestId), empName: s(x.name), ym: s(x.ym), amount: amt, remarks: s(x.remarks), addedBy: email, addedAt: nowIso }]);
    if ((await t.cas('pt_advances', cur ?? null, next.length ? next : null)) === CHANGED) throw new Error('The advances were changed by someone else — nothing was saved. Refresh and try again.');
    return { ok: true as const, amount: amt, replaced };
  }, email);
}
