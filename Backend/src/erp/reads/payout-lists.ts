/* FINANCE AND HR LISTS, ANSWERED BY THE SERVER: the pay-rate list, the extra-hours list and the salary slip. Read only.
 *
 * The companion of payouts.ts (the cc / ec payout lines). It answers three more views of Replenish-App/src/app/people-pay/
 * finance-hr.js (renderHr, view "rate" and view "eh") and vendor-payout.js (renderSlip), working from the same ERP registers
 * (registers-cache) and reusing payouts.ts for every payout figure (payRows, payAdvance, the frozen halves, the rate rule).
 * No page code is loaded.
 *
 * EXACTLY THE PAGE'S (copied line by line):
 *  - RATE LIST: HR.rate = rows with a name in column 2 (hrRow / ptList / filter x[1]), the search over [article, subtype, size,
 *    applicable for] (lower case), the row position (the page's `i`), the rate as parseFloat(r[4]) || 0, the commission shown as
 *    nothing when it is "NA" or empty, and the four tiles (rates, distinct subtypes, lowest, highest; 0 when there are none).
 *  - EXTRA HOURS: status = status || 'pending'; the status filter, the search over [employee, department, remarks], the order
 *    (date, then id, both latest first), the tiles (entries, hours, hours still pending, hours authorised, people), the
 *    "frozen" flag of a row (pt_ehFreezes by the month key = the first 7 characters of the date).
 *  - SALARY SLIP (renderSlip): the Company Contractor payout of the two halves worked separately and merged BY ARTICLE TYPE
 *    ("(unknown)" when empty), sorted by article type, with no rate column; the advance of that person for the month
 *    (payAdvance); net = Math.max(0, gross - advance); department / employment type / phone from the employee list (the page's
 *    "—" and "Company Contractor" when missing); extra hours of the person in the month, authorised and still waiting
 *    (status !== 'authorized'), shown but NOT added; the correction notes. Nothing is rounded: gross, advance and net are the
 *    page's own numbers; the page rounds only when it draws a figure (rs()), and `display` carries those drawn texts.
 *
 * NOT the page's, written again and said plainly:
 *  - the page's extra-hours view has no month; here a month is asked for (the slip's own month test: the first 7 characters of
 *    the date) and the tiles cover that month's filtered rows. Rows are paged (offset / limit), the tiles cover every row.
 *  - the page lists only the people who have a payout in the month for the slip; the same here: another name is refused.
 *  - the sort uses localeCompare of the server's locale, as the page uses the browser's.
 *  - dates in the payout come in India time, as payouts.ts says.
 *  - the vendor payout view (vpayRows / renderVpay) is NOT served: it is not a pure function of these registers. It reads the
 *    live vendor orders (VO.rows: voLines, voDels, vlOk, voRunning, voDayOf), the printer rate rows (prRateRowFor, prRateWhy,
 *    prLineServices, prCols, pt_printerRates) and the masters database (mdbOf) and the page's freeze helpers for the vendor
 *    type. None of those is in the server yet; copying them in part would guess money.
 * Refused rather than guessed (plain words, nothing shown): a rate that is text which is not a number (the page draws Rs.0
 * there), a rate that is not finite, hours that are not a number, an extra-hours entry that is not a record, a freeze list that is
 * not a map, a payout line with a figure that is not a number, a name with no payout in the month, and any failed or incomplete
 * register read. A failed refresh never answers with an older copy: money is not served stale. */

import type { RegistersCache } from '../registers-cache.ts';
import { payoutsPaths, payoutRegisters, payRows, payAdvance, MAX_LIMIT, type PayRegs } from './payouts.ts';
import { hrN, rateValue } from '../rules-biz/payout-rate.ts';

export { MAX_LIMIT };

/** The ERP registers this read needs: the payout ones plus the employee list, extra hours and their month freezes. */
export const payoutListsPaths: string[] = [...payoutsPaths, 'pt_empList', 'pt_extraHours', 'pt_ehFreezes'];

const CC = 'Company Contractor';

export type ListView = 'rate' | 'eh' | 'slip';
export type EhStatus = '' | 'pending' | 'authorized';
export interface ListsQuery { view: ListView; month: string; status: EhStatus; employee: string; q: string; offset: number; limit: number }

/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkListsQuery(x: unknown): { q: ListsQuery } | { error: string } {
  if (x == null || typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object with a view.' };
  const o = x as Record<string, unknown>;
  const view = o.view == null ? '' : String(o.view).trim().toLowerCase();
  if (view !== 'rate' && view !== 'eh' && view !== 'slip') return { error: 'view must be "rate" (pay-rate list), "eh" (extra hours) or "slip" (salary slip).' };
  const month = o.month == null ? '' : String(o.month).trim();
  if (view === 'rate') {
    if (month) return { error: 'The pay-rate list is not by month.' };
  } else {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
    if (!m) return { error: 'month is needed and must look like 2026-11.' };
    if (Number(m[1]) < 2000 || Number(m[1]) > 2100) return { error: 'month must be a year from 2000 to 2100.' };
  }
  const st = o.status == null ? '' : String(o.status).trim().toLowerCase();
  if (st !== '' && st !== 'pending' && st !== 'authorized') return { error: 'status must be "pending" or "authorized".' };
  if (st && view !== 'eh') return { error: 'A status can be asked for on the extra-hours list only.' };
  const employee = o.employee == null ? '' : String(o.employee);
  if (employee.length > 200) return { error: 'The employee name is too long.' };
  if (view === 'slip' && !employee.trim()) return { error: 'employee is needed for the salary slip.' };
  if (employee && view !== 'slip') return { error: 'An employee can be asked for on the salary slip only; use q to search the lists.' };
  const q = o.q == null ? '' : String(o.q);
  if (q.length > 200) return { error: 'The search is too long.' };
  if (q.trim() && view === 'slip') return { error: 'The salary slip has no search.' };
  const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { view, month, status: st as EhStatus, employee, q: q.trim().toLowerCase(), offset, limit } };
}

/* ---- the page's small helpers (database-read.js, finance-hr.js) ---- */

/** ptList: an array without its nulls; a keyed object as a list of its values (with _key). */
function ptList(raw: any): any[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(v => v != null);
  if (typeof raw !== 'object') return [];
  return Object.keys(raw).map(k => {
    const v = raw[k];
    return (v && typeof v === 'object' && !Array.isArray(v)) ? Object.assign({ _key: k }, v) : { _key: k, value: v };
  });
}
const hrRow = (r: any): any[] => (Array.isArray(r) ? r : (r && Array.isArray(r.value) ? r.value : []));
const rs = (v: unknown) => 'Rs.' + (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const text = (v: unknown): string => (v == null ? '' : String(v));
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const ehMonthKey = (d: unknown): string => String(d || '').slice(0, 7);

/** The employee list as the page holds it: rows with a name in column 2. */
export function employeeList(raw: unknown): any[][] {
  return ptList(raw).map(hrRow).filter(x => x.length && x[1]);
}

/** The extra-hours list (HR.eh). An entry that is not a record is refused: it cannot be read as hours. */
export function extraHoursList(raw: unknown): any[] {
  const list = ptList(raw);
  for (const r of list) if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('an extra-hours entry is not a record, so extra hours are not shown');
  return list;
}

/** The month freezes of extra hours (HR.freeze = f || {}). Anything but a map is refused. */
export function extraHoursFreezes(raw: unknown): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, any>;
  throw new Error('the extra-hours freezes are not a map, so extra hours are not shown');
}

/** The page's ptNum(r.hours), except that hours which are not a number are refused instead of counting 0. */
function hoursOf(r: any): number {
  const v = r.hours;
  if (v == null || v === '') return 0;
  const n = (typeof v === 'number' || typeof v === 'string') ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new Error('extra hours for ' + (text(r.empName) || 'a person') + ' on ' + text(r.date) + ' are not a number, so nothing is shown');
  return n;
}

/* ---- the pay-rate list (renderHr view "rate") ---- */

export interface RateLine { index: number; articleType: string; subtype: string; size: string; applicableFor: string; rate: number; commission: string | null }

function rateCell(r: any[]): number {
  const raw = r[4];
  if (raw == null || String(raw).trim() === '') return 0;              // no rate typed: the page's parseFloat(..) || 0
  const n = rateValue(raw);
  if (!Number.isFinite(n) || Number.isNaN(parseFloat(String(raw)))) throw new Error('a rate is not a number (' + [r[0], r[1], r[2], r[3]].map(text).filter(Boolean).join(' / ').slice(0, 120) + '), so the rate list is not shown');
  return n;
}

/** The rate list rows, all of them, the filtered ones with the summary. Throws a plain-words Error when a figure is broken. */
export function buildRateList(rateRows: any[][], q: ListsQuery) {
  const rows = rateRows.map((r, i) => ({ r, i }))
    .filter(({ r }) => !q.q || [r[0], r[1], r[2], r[3]].join(' ').toLowerCase().includes(q.q));
  const vals = rows.map(({ r }) => rateCell(r));
  const lowest = vals.length ? vals.reduce((a, b) => Math.min(a, b)) : 0;
  const highest = vals.length ? vals.reduce((a, b) => Math.max(a, b)) : 0;
  const lines: RateLine[] = rows.map(({ r, i }, k) => ({ index: i, articleType: text(r[0]), subtype: text(r[1]), size: text(r[2]), applicableFor: text(r[3]),
    rate: vals[k]!, commission: (String(r[5]) === 'NA' || !r[5]) ? null : String(r[5]) }));
  return { all: rateRows.length, summary: { rates: rows.length, subtypes: new Set(rows.map(({ r }) => r[1]).filter(Boolean)).size, lowest, highest }, rows: lines };
}

/* ---- the extra-hours list (renderHr view "eh") ---- */

export interface HoursLine { id: string; date: string; empName: string; department: string; fromTime: string; toTime: string; hours: number;
  status: string; frozen: boolean; enteredBy: string; remarks: string }

export function buildExtraHours(eh: any[], freeze: Record<string, any>, q: ListsQuery) {
  const rows = eh
    .filter(r => ehMonthKey(r.date) === q.month)
    .filter(r => !q.status || (r.status || 'pending') === q.status)
    .filter(r => !q.q || [r.empName, r.department, r.remarks].join(' ').toLowerCase().includes(q.q))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.id || '').localeCompare(String(a.id || '')))
    .map(r => ({ r, h: hoursOf(r) }));
  const hrs = (s: string) => rows.filter(({ r }) => (r.status || 'pending') === s).reduce((a, { h }) => a + h, 0);
  const total = rows.reduce((a, { h }) => a + h, 0), pending = hrs('pending'), authorised = hrs('authorized');
  if (!finite(total) || !finite(pending) || !finite(authorised)) throw new Error('the extra-hours total is not a number, so nothing is shown');
  const lines: HoursLine[] = rows.map(({ r, h }) => ({ id: text(r.id), date: text(r.date), empName: text(r.empName), department: text(r.department),
    fromTime: text(r.fromTime), toTime: text(r.toTime), hours: h, status: String(r.status || 'pending'), frozen: !!freeze[ehMonthKey(r.date)],
    enteredBy: String(r.enteredByName || r.enteredBy || '').split('@')[0]!, remarks: text(r.remarks) }));
  return { all: eh.length, summary: { entries: rows.length, hours: total, pendingHours: pending, authorisedHours: authorised,
    people: new Set(rows.map(({ r }) => r.empName).filter(Boolean)).size }, rows: lines };
}

/* ---- the salary slip (vendor-payout.js renderSlip) ---- */

export interface SlipLine { articleType: string; recvPcs: number; amount: number }

export function buildSlip(regs: PayRegs, emp: any[][], eh: any[], q: ListsQuery) {
  const ym = q.month, [yr, mo] = ym.split('-').map(Number) as [number, number];
  const name = q.employee;
  const people = [...new Set(payRows(regs, CC, 3, yr, mo).map(r => r.empName).filter(Boolean))].sort();
  if (!people.includes(name)) throw new Error(people.length ? 'That name has no Company Contractor payout in ' + ym + ', so there is no slip.' : 'Nobody has a Company Contractor payout in ' + ym + '.');

  const merged: Record<string, SlipLine> = {}, adjNotes: string[] = [];
  [1, 2].forEach(p => payRows(regs, CC, p, yr, mo).filter(r => r.empName === name).forEach(r => {
    if (r.adj && r.note) adjNotes.push(r.note);
    const k = r.articleType || '(unknown)';
    if (!merged[k]) merged[k] = { articleType: k, recvPcs: 0, amount: 0 };
    merged[k].recvPcs += r.recvPcs; merged[k].amount += r.amount;
  }));
  const lines = Object.values(merged).sort((a, b) => String(a.articleType).localeCompare(String(b.articleType)));
  for (const l of lines) if (!finite(l.recvPcs) || !finite(l.amount)) throw new Error('a salary slip line has a figure that is not a number (' + l.articleType.slice(0, 120) + '), so nothing is shown');
  const pcs = lines.reduce((s, r) => s + r.recvPcs, 0);
  const gross = lines.reduce((s, r) => s + r.amount, 0);
  const adv = payAdvance(regs, name, ym);
  const net = Math.max(0, gross - adv);
  if (!finite(pcs) || !finite(gross) || !finite(adv) || !finite(net)) throw new Error('the salary slip total is not a number, so nothing is shown');
  const rec = emp.find(e => hrN(e[1]) === hrN(name)) || [];
  const hours = eh.filter(r => hrN(r.empName) === hrN(name) && String(r.date || '').slice(0, 7) === ym);
  const hAuth = hours.filter(r => (r.status || 'pending') === 'authorized').reduce((s, r) => s + hoursOf(r), 0);
  const hPend = hours.filter(r => (r.status || 'pending') !== 'authorized').reduce((s, r) => s + hoursOf(r), 0);
  if (!finite(hAuth) || !finite(hPend)) throw new Error('the extra-hours total is not a number, so nothing is shown');
  return {
    employee: name, month: ym,
    department: String(rec[2] || '—'), employmentType: String(rec[0] || CC), phone: String(rec[3] || '—'),
    lines, pieces: pcs, gross, advance: adv, net, advanceCapped: adv > gross,
    display: { gross: rs(gross), advance: adv ? '− ' + rs(adv) : rs(0), net: rs(net) },
    notes: adjNotes,
    extraHours: { authorised: hAuth, waiting: hPend },
  };
}

/* ---- the service ---- */

export interface PayoutListsDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  now?: () => number;
  maxAgeMs?: number;
}

interface Snap { data: Record<string, unknown>; at: number; regs?: PayRegs; emp?: any[][]; eh?: any[]; freeze?: Record<string, any> }

export class PayoutListsService {
  private d: PayoutListsDeps;
  private snap: Snap | null = null;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: PayoutListsDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.snap = { data: { ...this.d.cache.data }, at: (this.d.now || Date.now)() };
  }

  /** The registers, read again when older than maxAgeMs (default 30 s). Two requests at once share one refresh.
   *  A failed refresh throws: an older copy is never served for money. */
  private async current(): Promise<Snap> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.snap || now - this.snap.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
      if (this.lastError) throw new Error('The list could not be worked out because the registers could not be read just now (' + this.lastError + '). Try again in a minute.');
    }
    if (!this.snap) throw new Error('The list is not ready yet: ' + (this.lastError || 'still reading'));
    return this.snap;
  }

  /** The pay-rate list, the extra hours of a month, or one salary slip. Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown) {
    try {
      const chk = checkListsQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const s = await this.current();
      const at = new Date(s.at).toISOString();
      if (q.view === 'rate') {
        s.regs ??= payoutRegisters(s.data);
        const a = buildRateList(s.regs.rate, q);
        return { ok: true as const, view: q.view, at, summary: a.summary, all: a.all, total: a.rows.length, offset: q.offset, rows: a.rows.slice(q.offset, q.offset + q.limit) };
      }
      if (q.view === 'eh') {
        s.eh ??= extraHoursList(s.data.pt_extraHours);
        s.freeze ??= extraHoursFreezes(s.data.pt_ehFreezes);
        const a = buildExtraHours(s.eh, s.freeze, q);
        return { ok: true as const, view: q.view, month: q.month, status: q.status, at, summary: a.summary, all: a.all, total: a.rows.length, offset: q.offset, rows: a.rows.slice(q.offset, q.offset + q.limit) };
      }
      s.regs ??= payoutRegisters(s.data);
      s.emp ??= employeeList(s.data.pt_empList);
      s.eh ??= extraHoursList(s.data.pt_extraHours);
      return { ok: true as const, view: q.view, at, slip: buildSlip(s.regs, s.emp, s.eh, q) };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
