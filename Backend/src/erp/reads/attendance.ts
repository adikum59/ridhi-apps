/* ATTENDANCE REGISTER, ANSWERED BY THE SERVER (screen key att). Read only.
 *
 * The page (Replenish-App/src/app/production/attendance.js, renderAtt + renderAttMonth) downloads the attendance register and the
 * employee list and works out, in the browser: one line per person for the day (state in / out / absent / not marked, hours) with
 * the six figures above it, or the month (days present, days absent, hours, days with no punch out per person) with its four.
 * Here the server keeps those two registers (registers-cache) and works out the same answer.
 *
 * EXACTLY THE PAGE'S: attPeople (the employee list, sorted by name), attOfDay (a later row for the same person and day wins),
 * attNameKey, attHours (ehHours: 10:00 to 10:00 is 24, an overnight pair wraps), attState, the department / type / search / state
 * filters, the six day figures over the FILTERED lines (hours summed then rounded to one decimal), and the month rule ("present" =
 * not absent and has a punch in; hours only where both ends are known; people with no present and no absent day are dropped;
 * sorted by days present, then name).
 *
 * NOT the page's: saving (punch, absent, typed times) stays on the page; "today" is the India day. Never throws: a failure is
 * { ok: false, error }. Refused rather than guessed: a figure that is not a number, and any failed register read. */

import { RegsFeed, ptList, dayIso, assertFinite, type FeedDeps } from '../rules-biz/production-facts.ts';

type Obj = Record<string, any>;

/** The registers this read needs. */
export const attendancePaths: string[] = ['pt_attend', 'pt_empList'];
export const MAX_LIMIT = 2000;
export const ATT_STATES = ['none', 'in', 'out', 'absent'] as const;
export type AttState = typeof ATT_STATES[number];

export interface AttendanceQuery { view: 'day' | 'month'; day: string; month: string; dept: string; type: string; q: string; state: '' | AttState; offset: number; limit: number }

const validDay = (s: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.getUTCFullYear() === +m[1]! && d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]!;
};

/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkAttendanceQuery(x: unknown, nowMs: number = Date.now()): { q: AttendanceQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Obj;
  const view = o.view == null || o.view === '' ? 'day' : String(o.view).trim().toLowerCase();
  if (view !== 'day' && view !== 'month') return { error: 'view must be "day" or "month".' };
  const today = dayIso(nowMs);
  const day = o.day == null || o.day === '' ? today : String(o.day).trim();
  if (!validDay(day)) return { error: 'day must look like 2026-11-05.' };
  const month = o.month == null || o.month === '' ? today.slice(0, 7) : String(o.month).trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { error: 'month must look like 2026-11.' };
  const text = (k: string, label: string): string | { error: string } => {
    const v = o[k] == null ? '' : String(o[k]);
    return v.length > 200 ? { error: `${label} is too long.` } : v;
  };
  const dept = text('dept', 'The department'); if (typeof dept !== 'string') return dept;
  const type = text('type', 'The type'); if (typeof type !== 'string') return type;
  const q = text('q', 'The search'); if (typeof q !== 'string') return q;
  const state = o.state == null ? '' : String(o.state).trim().toLowerCase();
  if (state && !(ATT_STATES as readonly string[]).includes(state)) return { error: 'state must be none, in, out or absent (or empty for all).' };
  const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { view, day, month, dept, type, q: q.trim().toLowerCase(), state: state as AttendanceQuery['state'], offset, limit } };
}

/* ---- the page's helpers, as written ---- */
const attNameKey = (n: unknown): string => String(n || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
/** ehHours (people-pay/finance-hr.js): hours between two clock times; overnight wraps; null when either is not HH:MM. */
export function ehHours(from: unknown, to: unknown): number | null {
  const m = (s: unknown) => { const p = String(s || '').match(/^(\d{1,2}):(\d{2})$/); return p ? (+p[1]!) * 60 + (+p[2]!) : null; };
  const a = m(from), b = m(to);
  if (a == null || b == null) return null;
  let d = b - a;
  if (d <= 0) d += 24 * 60;
  return Math.round((d / 60) * 100) / 100;
}
const attHours = (r: Obj | null): number | null => { if (!r || !r.inAt || !r.outAt) return null; const h = ehHours(r.inAt, r.outAt); return h == null ? null : h; };
const attState = (r: Obj | null): AttState => !r ? 'none' : (r.status === 'A' ? 'absent' : (r.outAt ? 'out' : (r.inAt ? 'in' : 'none')));

export interface AttRegs { att: any[]; emp: any[][] }
export interface AttPerson { type: string; name: string; dept: string; phone: string }

/** The page's ATT.rows and PTE.emp from the raw registers. */
export function attendanceRegisters(data: Record<string, unknown>): AttRegs {
  for (const p of ['pt_attend', 'pt_empList']) { const v = data[p]; if (v != null && typeof v !== 'object') throw new Error(`${p} cannot be read: expected a list`); }
  const TYPES = ['Company Contractor', 'External Contractor'];
  return {
    att: ptList(data.pt_attend),
    emp: ptList(data.pt_empList).map((r: any) => (Array.isArray(r) ? r : [r[0], r[1], r[2], r[3]]))
      .filter((e: any) => e && e[1] && !TYPES.includes(String(e[1]).trim())),
  };
}

/** attPeople: everybody on the employee list, sorted by name. */
export const attPeople = (emp: any[][]): AttPerson[] => emp.filter(e => e && String(e[1] || '').trim())
  .map(e => ({ type: String(e[0] || '').trim(), name: String(e[1]).trim(), dept: String(e[2] || '').trim(), phone: String(e[3] || '').trim() }))
  .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

const uniq = (v: string[]) => [...new Set(v.filter(Boolean))].sort();

export interface DayRow { name: string; dept: string; type: string; phone: string; inAt: string; outAt: string; hours: number | null; state: AttState; status: string;
  remarks: string; updatedBy: string }

/** renderAtt / renderAttMonth without the DOM. Throws a plain-words Error when a figure is broken. */
export function buildAttendance(regs: AttRegs, q: AttendanceQuery) {
  const people = attPeople(regs.emp);
  const keep = people.filter(p => (!q.dept || p.dept === q.dept) && (!q.type || p.type === q.type) && (!q.q || p.name.toLowerCase().includes(q.q)));
  const lists = { departments: uniq(people.map(p => p.dept)), types: uniq(people.map(p => p.type)) };

  if (q.view === 'month') {
    const rows = regs.att.filter(r => r && String(r.day || '').slice(0, 7) === q.month);
    const by = new Map<string, { p: AttPerson; days: number; hours: number; absent: number; noOut: number }>();
    keep.forEach(p => by.set(attNameKey(p.name), { p, days: 0, hours: 0, absent: 0, noOut: 0 }));
    rows.forEach(r => {
      const g = by.get(attNameKey(r.empName)); if (!g) return;
      if (r.status === 'A') { g.absent++; return; }
      if (!r.inAt) return;
      g.days++;
      const h = attHours(r);
      if (h == null) g.noOut++; else g.hours += h;
    });
    const out = [...by.values()].filter(g => g.days || g.absent);
    const r1 = (v: number) => Math.round(v * 10) / 10;
    const summary = { peopleMarked: out.length, daysPresent: out.reduce((a, g) => a + g.days, 0), daysAbsent: out.reduce((a, g) => a + g.absent, 0),
      hours: r1(out.reduce((a, g) => a + g.hours, 0)) };
    assertFinite('the month', summary.peopleMarked, summary.daysPresent, summary.daysAbsent, summary.hours);
    const lines = out.sort((a, b) => b.days - a.days || a.p.name.localeCompare(b.p.name))
      .map(g => ({ name: g.p.name, dept: g.p.dept, type: g.p.type, daysPresent: g.days, daysAbsent: g.absent, hours: r1(g.hours), noPunchOut: g.noOut }));
    for (const l of lines) assertFinite('a month line', l.daysPresent, l.daysAbsent, l.hours, l.noPunchOut);
    return { view: 'month' as const, month: q.month, onTheList: people.length, ...lists, summary, total: lines.length, rows: lines };
  }

  const marked = new Map<string, Obj>();
  regs.att.forEach(r => { if (r && String(r.day) === String(q.day)) marked.set(attNameKey(r.empName), r); });
  const rows = keep.map(p => ({ p, r: marked.get(attNameKey(p.name)) || null })).filter(x => !q.state || attState(x.r) === q.state);
  const inN = rows.filter(x => attState(x.r) === 'in').length;
  const outN = rows.filter(x => attState(x.r) === 'out').length;
  const absN = rows.filter(x => attState(x.r) === 'absent').length;
  const noneN = rows.filter(x => attState(x.r) === 'none').length;
  const hours = rows.reduce((a, x) => a + (attHours(x.r) || 0), 0);
  const summary = { listed: rows.length, present: inN + outN, stillIn: inN, absent: absN, notMarked: noneN, hours: Math.round(hours * 10) / 10 };
  assertFinite('the day', summary.listed, summary.present, summary.stillIn, summary.absent, summary.notMarked, summary.hours);
  const lines: DayRow[] = rows.map(({ p, r }) => ({
    name: p.name, dept: p.dept, type: p.type, phone: p.phone, inAt: (r && r.inAt) || '', outAt: (r && r.outAt) || '', hours: attHours(r),
    state: attState(r), status: !r ? 'not marked' : (r.status === 'A' ? 'absent' : 'present'), remarks: (r && r.remarks) || '', updatedBy: (r && r.updatedBy) || '' }));
  return { view: 'day' as const, day: q.day, onTheList: people.length, ...lists, summary, total: lines.length, rows: lines };
}

export interface AttendanceDeps extends FeedDeps {}

export class AttendanceService {
  private feed: RegsFeed<AttRegs>;
  private d: AttendanceDeps;
  constructor(d: AttendanceDeps) { this.d = d; this.feed = new RegsFeed<AttRegs>(d, attendanceRegisters); }

  /** The attendance for a day or a month. Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown) {
    try {
      const nowMs = (this.d.now || Date.now)();
      const chk = checkAttendanceQuery(raw, nowMs);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.feed.current('attendance');
      const a = buildAttendance(cur.regs, q);
      return { ok: true as const, at: new Date(cur.at).toISOString(), ...a, offset: q.offset, rows: a.rows.slice(q.offset, q.offset + q.limit) };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
