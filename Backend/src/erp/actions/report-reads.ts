/* READ · REPORT TOTALS FOR PRODUCTION ANALYSIS, KARIGAR ANALYSIS AND REPORTS (9 Dec, Phase 6). NOTHING IS WRITTEN.
 *
 * Page: Replenish-App/src/app/reports/production-karigar-analysis.js (paWeekFacts, paRoster, paValue), reports/day-by-day-target.js (kaDaily),
 * masters/cloth-per-piece.js (kaTable, kaDetail), people-pay/finance-hr.js (rateFor), core/database-read.js (ptList, ptDtMs, ptNum).
 * Today those screens download whole registers (pt_baseData + pt_baseDone, pt_cuttingData, pt_pressInventory, the employee list and the rate list)
 * into the browser and add them up there. Here the SAME sums are made on the server, inside ONE read-only database transaction as the signed-in
 * person (so the database's own read rights still apply), and only the totals go back:
 *
 *   op 'karigar'     one row per karigar over a range of days: pieces issued (by issue date), pieces made = received (by receiving date),
 *                    rejected, labour value in rupees at the rate list's piece rate, days with a receipt; totals; totals per department.
 *                    The rows and rules are kaDaily's (every piece-rate stitcher on the list even with nothing; everybody else with work).
 *   op 'production'  the factory's totals over the range, paWeekFacts's: cut (cutting data, by cut date), issued, received (made), rejected,
 *                    pressed (press inventory, by entry date), labour value, pieces with no rate, received pieces still undated, made by article,
 *                    the same by day, working days, work still out with karigars at the end and how much of it is over 3 days old.
 *
 * RIGHTS (the page shows these screens by section only, core/auth.js ME.tabs; there is no extra right):
 *   admin, or the section in the person's list (tabs or replTabs):  karigar = 'ka' or 'pa';  production = 'pa', 'ka' or 'rep'.
 *   Pay (labour value, pieces with no rate) goes only to admin, 'pa' or 'ka': a person with only 'rep' gets pieces, never rupees.
 *   Never a vendor.
 *
 * BOUNDS: a range of at most 93 days (the page's KA_MAX_DAYS); a register of more than 400,000 rows is refused, not guessed at; at most 500 karigar
 * rows come back (the totals are over all of them, and `truncated` says so); text boxes 100 characters.
 *
 * DIFFERENCES TO THE PAGE are in the report that came with this file; the main ones: dates are read and cut at India midnight whatever the
 * server's clock zone is; the weekly study's per-day "people / karigar-day" figures (team sizes, attendance) are not worked out here. */

import type { Sql } from '../../lib/pg.ts';
import { txKit } from './tx-kit.ts';

export const REP_NO_SCREEN = 'This report is not open to your account. Ask an admin to switch on "Reports", "Production Analysis" or "Karigar Analysis" for you.';
export const REP_MAX_DAYS = 93;
export const REP_MAX_ROWS = 500;
export const REP_MAX_SCAN = 400_000;

export interface ReportPerms { admin?: boolean; vendor?: boolean; tabs?: string[]; replTabs?: string[] }
export interface ReportDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<ReportPerms | null>;
  now: () => number;
}
export interface ReportInput { op: 'karigar' | 'production'; from: string; to: string; dept?: string; q?: string; limit?: number }

const DAY = 864e5, IST_MS = 330 * 60000;
const s = (v: unknown) => String(v == null ? '' : v).trim();
const hasTab = (p: ReportPerms, t: string) => ([] as string[]).concat(p.tabs || [], p.replTabs || []).includes(t);

/* ---------- the page's own small helpers, copied (database-read.js, production-karigar-analysis.js, finance-hr.js) ---------- */

/** ptList: a register as a plain list. An object keyed by id gets its key as _key; a primitive or an array value is wrapped as { _key, value }. */
export function ptList(raw: any): any[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(v => v != null);
  if (typeof raw !== 'object') return [];
  return Object.keys(raw).map(k => {
    const v = raw[k];
    return (v && typeof v === 'object' && !Array.isArray(v)) ? Object.assign({ _key: k }, v) : { _key: k, value: v };
  });
}
/** ptDtMs: "26/08/2026, 15:20" (day first) or any date text, as milliseconds; 0 when it cannot be read. The page reads in the browser's zone (India);
 *  here the zone is India's (+05:30) whatever the server's is, so a day is the same day on both. */
export function ptDtMs(v: unknown): number {
  if (!v) return 0;
  const t = String(v);
  const m = t.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0)) - IST_MS;
  const zoneless = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(t);
  const d = new Date(zoneless ? t.replace(' ', 'T') + '+05:30' : t);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}
export const ptNum = (v: unknown) => { const n = Number(v); return isFinite(n) ? n : 0; };
const paN = (v: unknown) => String(v == null ? '' : v).trim().toLowerCase();
const paIsKarigar = (dept: unknown) => /stitch/i.test(String(dept || ''));
const paIsSalaried = (type: unknown) => /company role/i.test(String(type || ''));
const paMedian = (a: number[]) => { if (!a.length) return 0; const x = a.slice().sort((p, q) => p - q); const m = Math.floor(x.length / 2); return x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2; };
/** the India calendar day (YYYY-MM-DD) of a moment: the page's paDayIso */
const istDay = (ms: number) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const PT_EMP_TYPE_NAMES = ['Company Contractor', 'External Contractor'];

/** pt_baseData with the completed part (pt_baseDone/<day>/<id>) joined, by entry id; an entry in both takes the open part's fields (order-alerts.ts mergeBase). */
export function mergeBase(open: unknown, done: unknown): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [day, grp] of Object.entries((done as Record<string, any>) || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !grp || typeof grp !== 'object') continue;
    for (const [id, r] of Object.entries(grp)) if (r && typeof r === 'object') out[id] = r;
  }
  const openObj: Record<string, any> = Array.isArray(open)
    ? Object.fromEntries(open.map((r: any, i: number) => [r && r.id ? r.id : String(i), r]).filter(([, r]) => r))
    : ((open as Record<string, any>) || {});
  for (const [id, r] of Object.entries(openObj)) if (r && typeof r === 'object') out[id] = Object.assign({}, out[id] || {}, r);
  return out;
}

/** The people on the employee list, by name (paRoster). A stitching line wins over another role of the same name; the other role is kept in `also`. */
export function roster(empRaw: unknown): Map<string, { name: string; type: string; dept: string; also: string[] }> {
  const m = new Map<string, { name: string; type: string; dept: string; also: string[] }>();
  // the page's ptLoadEmp: an array row as it is, any other row as [r[0], r[1], r[2], r[3]]; a row with no name, or a name that is an employment type, is skipped
  const emp = ptList(empRaw).map((r: any) => (Array.isArray(r) ? r : [r[0], r[1], r[2], r[3]])).filter((e: any) => e && e[1] && !PT_EMP_TYPE_NAMES.includes(String(e[1]).trim()));
  emp.forEach((e: any) => {
    const k = paN(e[1]), p = { name: String(e[1]).trim(), type: String(e[0] || '').trim(), dept: String(e[2] || '').trim(), also: [] as string[] };
    const was = m.get(k);
    if (!was) { m.set(k, p); return; }
    const keepNew = paIsKarigar(p.dept) && !paIsKarigar(was.dept);
    const win = keepNew ? p : was, lose = keepNew ? was : p;
    win.also = [...new Set((was.also || []).concat(lose.dept && lose.dept !== win.dept ? [lose.dept] : []))];
    m.set(k, win);
  });
  return m;
}

/** The rate list as the page keeps it (HR.rate): rows [article, subtype, size, applicable for, rate, commission], with a row that is a { value: [...] } wrapper opened. */
export function rateRows(raw: unknown): any[][] {
  const hrRow = (r: any) => (Array.isArray(r) ? r : (r && Array.isArray(r.value) ? r.value : []));
  return ptList(raw).map(hrRow).filter((x: any[]) => x.length && x[1]);
}
/** rateFor: the old tool's rate lookup, fallbacks and all — exact, then without the article, then without size. 0 where no rate is set. */
export function rateLookup(L: any[][]) {
  const n = (v: unknown) => String(v == null ? '' : v).trim().toLowerCase();
  const memo = new Map<string, number>();
  return (at: unknown, sub: unknown, size: unknown, applicableFor: unknown): number => {
    const key = [at, sub, size, applicableFor].map(n).join('\u0001');
    const hit = memo.get(key); if (hit !== undefined) return hit;
    let r = L.find(x => n(x[0]) === n(at) && n(x[1]) === n(sub) && n(x[2]) === n(size) && n(x[3]) === n(applicableFor));
    if (!r) r = L.find(x => n(x[1]) === n(sub) && n(x[2]) === n(size) && n(x[3]) === n(applicableFor));
    if (!r) r = L.find(x => n(x[1]) === n(sub) && n(x[3]) === n(applicableFor));
    const v = r ? (parseFloat(r[4]) || 0) : 0;
    memo.set(key, v); return v;
  };
}

/* ---------- the question ---------- */

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (t: string) => { if (!ISO.test(t)) return NaN; const ms = Date.parse(t + 'T00:00:00Z'); return !isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === t && +t.slice(0, 4) >= 2020 && +t.slice(0, 4) <= 2100 ? ms : NaN; };

/** '' when the question is fine, else the sentence to show. */
export function checkReport(x: any): string {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return 'Nothing was sent.';
  if (x.op !== 'karigar' && x.op !== 'production') return 'Say which report: "karigar" or "production".';
  if (typeof x.from !== 'string' || typeof x.to !== 'string') return 'Give the first and last day, like 2026-12-01.';
  const a = realDay(x.from), b = realDay(x.to);
  if (isNaN(a) || isNaN(b)) return 'Days must be real dates like 2026-12-01.';
  if (b < a) return 'The last day is before the first day.';
  const days = Math.round((b - a) / DAY) + 1;
  if (days > REP_MAX_DAYS) return `A report covers at most ${REP_MAX_DAYS} days — you asked for ${days}.`;
  for (const k of ['dept', 'q']) if (x[k] != null && (typeof x[k] !== 'string' || x[k].length > 100)) return `"${k}" must be short text.`;
  if (x.limit != null && (!Number.isInteger(x.limit) || x.limit < 1 || x.limit > REP_MAX_ROWS)) return `limit must be a whole number from 1 to ${REP_MAX_ROWS}.`;
  return '';
}
/** The range as the page's [from, to): from India midnight of the first day, to India midnight after the last. */
export function rangeOf(from: string, to: string) {
  const a = realDay(from), b = realDay(to);
  const fromMs = a - IST_MS, toMs = b + DAY - IST_MS;
  return { fromMs, toMs, days: Math.round((toMs - fromMs) / DAY) };
}

const MONEY = (v: number) => Math.round(v);

/* ---------- op 'karigar' (kaDaily's rows and rules, totals instead of day cells) ---------- */

export function karigarTotals(baseRows: any[], empRaw: unknown, rates: any[][], range: { fromMs: number; toMs: number }, f: { dept?: string; q?: string; limit?: number }, money: boolean) {
  const ro = roster(empRaw), rate = rateLookup(rates);
  const paValue = (r: any, pcs: number, type: string) => pcs * (rate(r.articleType, r.articleSubtype, r.size, r.empType || type) || 0);
  type Row = { key: string; name: string; dept: string; type: string; issued: number; received: number; rejected: number; value: number; noRatePcs: number; recvDays: Set<string> };
  const rows = new Map<string, Row>();
  const rowOf = (k: string, raw: unknown): Row => {
    let r = rows.get(k);
    if (!r) {
      const p = ro.get(k);
      r = { key: k, name: p ? p.name : String(raw || '').trim(), dept: p ? p.dept : '(not on the list)', type: p ? p.type : '', issued: 0, received: 0, rejected: 0, value: 0, noRatePcs: 0, recvDays: new Set() };
      rows.set(k, r);
    }
    return r;
  };
  [...ro.values()].filter(p => paIsKarigar(p.dept) && !paIsSalaried(p.type)).forEach(p => rowOf(paN(p.name), p.name));
  const inRange = (ms: number) => !!ms && ms >= range.fromMs && ms < range.toMs;
  baseRows.forEach(r => {
    if (!r || !String(r.empName || '').trim()) return;
    const k = paN(r.empName);
    const im = ptDtMs(r.issueDate), rm = r.receivingDate ? ptDtMs(r.receivingDate) : 0;
    if (inRange(im)) rowOf(k, r.empName).issued += ptNum(r.issuePieces);
    const got = ptNum(r.receivedPieces);
    if (inRange(rm) && got > 0) {
      const row = rowOf(k, r.empName), v = paValue(r, got, row.type);
      row.received += got; row.value += v; if (!v) row.noRatePcs += got;
      row.rejected += ptNum(r.rejectionPieces);
      row.recvDays.add(istDay(rm));
    }
  });
  let list = [...rows.values()];
  if (f.dept) list = list.filter(r => paN(r.dept) === paN(f.dept));
  if (f.q) list = list.filter(r => paN(r.name + ' ' + r.dept + ' ' + r.type).includes(paN(f.q)));
  list.sort((a, b) => (b.received - a.received) || a.name.localeCompare(b.name));
  const sum = (g: (r: Row) => number) => list.reduce((a, r) => a + g(r), 0);
  const byDept = new Map<string, { dept: string; karigars: number; issued: number; received: number; rejected: number; value: number }>();
  list.forEach(r => {
    const k = r.dept || '(not on the list)';
    const d = byDept.get(k) || byDept.set(k, { dept: k, karigars: 0, issued: 0, received: 0, rejected: 0, value: 0 }).get(k)!;
    d.karigars++; d.issued += r.issued; d.received += r.received; d.rejected += r.rejected; d.value += r.value;
  });
  const cap = Math.min(f.limit || REP_MAX_ROWS, REP_MAX_ROWS);
  const out = {
    totals: { karigars: list.length, issued: sum(r => r.issued), received: sum(r => r.received), rejected: sum(r => r.rejected),
      ...(money ? { value: MONEY(sum(r => r.value)), noRatePcs: sum(r => r.noRatePcs) } : {}) },
    byDept: [...byDept.values()].sort((a, b) => b.received - a.received || a.dept.localeCompare(b.dept))
      .map(d => ({ dept: d.dept, karigars: d.karigars, issued: d.issued, received: d.received, rejected: d.rejected, ...(money ? { value: MONEY(d.value) } : {}) })),
    rowsTotal: list.length, truncated: list.length > cap,
    rows: list.slice(0, cap).map(r => ({ key: r.key, name: r.name, dept: r.dept, type: r.type, issued: r.issued, received: r.received, rejected: r.rejected,
      rejectionPct: r.received ? Math.round(r.rejected / r.received * 1000) / 10 : 0, receiptDays: r.recvDays.size,
      ...(money ? { value: MONEY(r.value), noRatePcs: r.noRatePcs } : {}) })),
  };
  return out;
}

/* ---------- op 'production' (paWeekFacts's totals over the range) ---------- */

export function productionTotals(baseRows: any[], cutRows: any[], pressRows: any[], empRaw: unknown, rates: any[][], range: { fromMs: number; toMs: number }, nowMs: number, money: boolean) {
  const ro = roster(empRaw), rate = rateLookup(rates);
  const { fromMs: from, toMs: to } = range;
  const n = Math.round((to - from) / DAY);
  const inWk = (ms: number) => !!ms && ms >= from && ms < to;
  const days: { ms: number; iso: string; cut: number; issued: number; received: number; pressed: number }[] = [];
  for (let i = 0; i < n; i++) days.push({ ms: from + i * DAY, iso: istDay(from + i * DAY), cut: 0, issued: 0, received: 0, pressed: 0 });
  const dayOf = (ms: number) => days[Math.floor((ms - from) / DAY)];
  // the type a name is paid as: the roster's, else the first row seen of that name (paWeekFacts's person())
  const typeOfName = new Map<string, string>();
  const typeOf = (r: any) => { const k = paN(r.empName); if (!typeOfName.has(k)) { const p = ro.get(k); typeOfName.set(k, p ? p.type : String(r.empType || '')); } return typeOfName.get(k)!; };

  let received = 0, issued = 0, rejected = 0, cut = 0, pressed = 0, value = 0, noRate = 0, undated = 0;
  const turn: number[] = [], byArt: Record<string, number> = {};
  baseRows.filter(Boolean).forEach(r => {
    const im = ptDtMs(r.issueDate), rm = r.receivingDate ? ptDtMs(r.receivingDate) : 0;
    if (inWk(im)) { const p = ptNum(r.issuePieces); issued += p; dayOf(im).issued += p; typeOf(r); }
    const got = ptNum(r.receivedPieces);
    if (got > 0 && !rm && inWk(im)) undated += got;
    if (inWk(rm) && got > 0) {
      const type = typeOf(r), v = got * (rate(r.articleType, r.articleSubtype, r.size, r.empType || type) || 0);
      received += got; dayOf(rm).received += got;
      rejected += ptNum(r.rejectionPieces);
      value += v; if (!v) noRate += got;
      const at = String(r.articleType || '').trim() || '(unknown)';
      byArt[at] = (byArt[at] || 0) + got;
      if (im && rm >= im) turn.push((rm - im) / DAY);
    }
  });
  cutRows.forEach(r => { const ms = r && ptDtMs(r.cutDate); if (inWk(ms)) { const p = ptNum(r.pieces); cut += p; dayOf(ms).cut += p; } });
  pressRows.forEach(r => { const ms = r && ptDtMs(r.entryDate); if (inWk(ms)) { const p = ptNum(r.pieces); pressed += p; dayOf(ms).pressed += p; } });

  // the days the factory worked: any cutting, issue or receipt at all; days still to come are not counted
  const workDays = days.filter(d => d.ms <= nowMs && (d.cut + d.issued + d.received) > 0).length;
  // work left with karigars at the end of the range (or now, if the range is not over), and how much of it is old
  const endMs = Math.min(to, nowMs);
  let wip = 0, wipOld = 0;
  baseRows.filter(Boolean).forEach(r => {
    const im = ptDtMs(r.issueDate), rm = r.receivingDate ? ptDtMs(r.receivingDate) : 0;
    if (!im || im >= endMs || (rm && rm < endMs)) return;
    const p = ptNum(r.issuePieces); wip += p;
    if (endMs - im > 3 * DAY) wipOld += p;
  });
  return {
    cut, issued, received, rejected, pressed,
    rejectionPct: received ? Number((rejected / received * 100).toFixed(1)) : 0,
    ...(money ? { value: MONEY(value), noRate } : {}),
    undated, workDays, turnMedian: paMedian(turn), wip, wipOld, partial: to > nowMs,
    byArticle: Object.entries(byArt).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([article, pieces]) => ({ article, pieces })),
    days: days.map(d => ({ day: d.iso, cut: d.cut, issued: d.issued, received: d.received, pressed: d.pressed })),
  };
}

/* ---------- the action ---------- */

/** How many rows a register holds, counting the completed Job Work days; refuses a register too big to read here. */
const sizeOf = (v: any): number => (v && typeof v === 'object' ? (Array.isArray(v) ? v.length : Object.keys(v).length) : 0);

export async function reportReads(email: string, x: ReportInput, d: ReportDeps): Promise<any> {
  const bad = checkReport(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor) throw new Error(REP_NO_SCREEN);
  const admin = p.admin === true;
  const money = admin || hasTab(p, 'pa') || hasTab(p, 'ka');
  const allowed = x.op === 'karigar' ? (admin || hasTab(p, 'ka') || hasTab(p, 'pa')) : (admin || hasTab(p, 'pa') || hasTab(p, 'ka') || hasTab(p, 'rep'));
  if (!allowed) throw new Error(REP_NO_SCREEN);
  const range = rangeOf(x.from, x.to);
  const nowMs = d.now();

  // ONE transaction as the person; only reads below (rt_get). Nothing is saved, no lock is taken.
  const data = await d.tx(async sql => {
    const t = txKit(sql);
    const [open, done, emp, rate] = [await t.get('pt_baseData'), await t.get('pt_baseDone'), await t.get('pt_empList'), money ? await t.get('pt_rateList') : null];
    const cut = x.op === 'production' ? await t.get('pt_cuttingData') : null;
    const press = x.op === 'production' ? await t.get('pt_pressInventory') : null;
    return { open, done, emp, rate, cut, press };
  }, email);

  // a register too big to add up here is said so, never cut short
  let scan = sizeOf(data.open) + sizeOf(data.cut) + sizeOf(data.press) + sizeOf(data.emp) + sizeOf(data.rate);
  for (const [day, grp] of Object.entries((data.done as Record<string, any>) || {})) if (/^\d{4}-\d{2}-\d{2}$/.test(day)) scan += sizeOf(grp);
  if (scan > REP_MAX_SCAN) throw new Error('The registers are too big to add up on the server in one go — nothing was worked out.');
  const base = ptList(mergeBase(data.open, data.done));
  // an empty answer is not a quiet "zero": a register that came back with nothing means the read failed or the data is not there
  if (!base.length) throw new Error('The Job Work Register came back empty, so nothing was worked out. Try again, and tell an admin if it stays empty.');
  if (!ptList(data.emp).length) throw new Error('The employee list came back empty, so nothing was worked out. Try again, and tell an admin if it stays empty.');
  const rates = rateRows(data.rate);
  if (money && !rates.length) throw new Error('The rate list came back empty, so labour value cannot be worked out. Try again, and tell an admin if it stays empty.');

  const head = { ok: true, op: x.op, from: x.from, to: x.to, days: range.days, readAt: new Date(nowMs).toISOString() };
  if (x.op === 'karigar') return { ...head, ...karigarTotals(base, data.emp, rates, range, { dept: s(x.dept), q: s(x.q), limit: x.limit }, money) };
  return { ...head, ...productionTotals(base, ptList(data.cut), ptList(data.press), data.emp, rates, range, nowMs, money) };
}
