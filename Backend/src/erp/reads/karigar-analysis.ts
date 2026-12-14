/* KARIGAR ANALYSIS, WORKED OUT BY THE SERVER (screen key ka). Read only.
 *
 * The page (masters/cloth-per-piece.js: kaTable, kaMix, kaDetail; reports/day-by-day-target.js: kaDaily, kaTargetRows, kaTargetOf)
 * works out, in the browser, from the same registers as the production analysis, one of five tables per karigar: the weeks
 * (a metric per week), the days of a month or of custom dates, the month against its target, the easy / medium / hard mix, and the
 * detail of one karigar. Here the server keeps the registers (registers-cache) and works out the same.
 *
 * EXACTLY THE PAGE'S: kaTable (metrics recv / issued / value / days / perDay / rej; groups karigar / article / dept; peers' median and
 * top quarter per week), kaDaily + kaTargetRows (target = own figure, or per-person figure x team size; pace = done / (target x working
 * days gone / working days in the month), on track >= 100%, behind 80-100%, far behind below; Monday to Saturday are working days),
 * kaMix (levels are the ones set per article in pt_articleLevel; people not on the list are kept; salaried stitchers and non-stitching
 * departments are left out), kaDetail (what they made, what is still with them). Labour value uses the rate matcher of payout-rate.ts.
 *
 * NOT the page's: saving targets and levels stays on the page; the "levels" dialog's article list (kaArticles) is not served. Days,
 * weeks and months are India days. Money-adjacent (labour value, targets in rupees): the wiring should rights-check it like payouts.
 * Refused rather than guessed: a figure that is not a number, a range over 93 days, a study that runs past its time budget, any failed
 * register read. */

import { Ctx, RegsFeed, DAY, IST_MS, paN, ptNum, paIsKarigar, paIsSalaried, paMedian, paQuant, dtMs, dayIso, isoToMs, weekLabel, istMidnight, istDow,
  assertFinite, BudgetError, productionFactsPaths, type FeedDeps, type Regs } from '../rules-biz/production-facts.ts';

type Obj = Record<string, any>;

/** The registers this read needs. */
export const karigarAnalysisPaths: string[] = [...productionFactsPaths];
export const KA_MAX_DAYS = 93;
export const KA_MAX_WEEKS = 52;
export const KA_MAX_ROWS = 2000;
export const KA_GROUPS = ['karigar', 'article', 'dept', 'daily', 'target', 'mix'] as const;
export const KA_METRICS = ['recv', 'issued', 'value', 'days', 'perDay', 'rej'] as const;
export const KA_DAILY_METRICS = ['recv', 'issued', 'value'] as const;
const MIX_SORTS = ['name', 'pcs', 'easyPct', 'midPct', 'hardPct', 'nonePct', 'avgRate', 'value', 'perDay'];

export interface KaQuery {
  group: typeof KA_GROUPS[number]; metric: typeof KA_METRICS[number]; weeks: number; month: string; d1: string; d2: string; custom: boolean;
  dept: string; q: string; pick: string; sort: { k: string; dir: 1 | -1 }; offset: number; limit: number;
}

const isDay = (s: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.getUTCFullYear() === +m[1]! && d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]!;
};

export function checkKaQuery(x: unknown, nowMs: number = Date.now()): { q: KaQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Obj;
  const group = o.group == null || o.group === '' ? 'karigar' : String(o.group).trim().toLowerCase();
  if (!(KA_GROUPS as readonly string[]).includes(group)) return { error: `group must be one of ${KA_GROUPS.join(', ')}.` };
  const metric = o.metric == null || o.metric === '' ? 'recv' : String(o.metric).trim();
  if (!(KA_METRICS as readonly string[]).includes(metric)) return { error: `metric must be one of ${KA_METRICS.join(', ')}.` };
  const wRaw = o.weeks == null || o.weeks === '' ? 8 : o.weeks;
  const custom = String(wRaw).toLowerCase() === 'custom';
  const weeks = custom ? 8 : Number(wRaw);
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > KA_MAX_WEEKS) return { error: `weeks must be 1 to ${KA_MAX_WEEKS} (or "custom" with d1 and d2).` };
  const month = o.month == null || o.month === '' ? dayIso(nowMs).slice(0, 7) : String(o.month).trim();
  const d1 = o.d1 == null ? '' : String(o.d1).trim(), d2 = o.d2 == null ? '' : String(o.d2).trim();
  const byDates = group === 'daily' && (d1 || d2) ? true : (group === 'karigar' && custom);
  if (byDates) {
    if (!isDay(d1) || !isDay(d2) || d2 < d1) return { error: 'Pick a From date and a To date on or after it (d1 and d2, like 2026-11-05).' };
    const n = Math.round((isoToMs(d2) - isoToMs(d1)) / DAY) + 1;
    if (n > KA_MAX_DAYS) return { error: `That is ${n} days — pick ${KA_MAX_DAYS} or fewer, or use the weeks.` };
  } else if ((group === 'daily' || group === 'target') && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { error: 'month must look like 2026-11.' };
  if (group === 'target' && byDates) return { error: 'A target is a month, and only a month.' };
  const text = (k: string): string => (o[k] == null ? '' : String(o[k]));
  const dept = text('dept'), q = text('q'), pick = text('pick');
  if (dept.length > 200 || q.length > 200 || pick.length > 200) return { error: 'dept, q or pick is too long.' };
  const sk = o.sort && typeof o.sort === 'object' ? String(o.sort.k || '') : '';
  const dirIn = o.sort && typeof o.sort === 'object' ? Number(o.sort.dir) : 0;
  if (sk && !MIX_SORTS.includes(sk) && !/^type:.{1,100}$/.test(sk)) return { error: 'sort.k is not a column of the mix.' };
  const dir: 1 | -1 = dirIn === 1 ? 1 : dirIn === -1 ? -1 : (sk === 'name' ? 1 : -1);
  const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? KA_MAX_ROWS);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > KA_MAX_ROWS) return { error: `limit must be 1 to ${KA_MAX_ROWS}.` };
  return { q: { group: group as KaQuery['group'], metric: metric as KaQuery['metric'], weeks, month, d1: byDates ? d1 : '', d2: byDates ? d2 : '', custom: byDates,
    dept, q: q.trim(), pick: paN(pick), sort: { k: sk || 'pcs', dir }, offset, limit } };
}

/* ---- kaTable: a metric per week ---- */
const METRICS: Record<string, { label: string; of: (w: Obj) => number; lowGood?: boolean }> = {
  recv: { label: 'Pieces made', of: w => w.received },
  issued: { label: 'Pieces issued', of: w => w.issued },
  value: { label: 'Labour value ₹', of: w => Math.round(w.value) },
  days: { label: 'Days with work', of: w => w.days },
  perDay: { label: 'Pieces per person per day', of: w => (w.pd ? Math.round(w.received / w.pd * 10) / 10 : 0) },
  rej: { label: 'Rejection %', of: w => w.received ? Math.round(w.rejected / w.received * 1000) / 10 : 0, lowGood: true },
};

export function kaTable(c: Ctx, metric: string, group: string, weeksN: number, dept: string, q: string) {
  const M = METRICS[metric] || METRICS.recv!;
  const weeks = c.weeksList().slice(-weeksN);
  const facts = weeks.map(w => c.facts(w));
  const rows = new Map<string, Obj>();
  if (group === 'karigar') [...c.roster.values()].filter(p => paIsKarigar(p.dept) && !paIsSalaried(p.type))
    .forEach(p => rows.set(paN(p.name), { key: paN(p.name), name: p.name, dept: p.dept, type: p.type, cells: weeks.map(() => null) }));
  const agg = () => ({ received: 0, issued: 0, rejected: 0, value: 0, recvDays: new Set<string>(), days: 0, pd: 0 });
  facts.forEach((f, i) => {
    if (group === 'article') {
      Object.entries(f.byArt).forEach(([at, pcs]) => {
        let r = rows.get(at); if (!r) { r = { key: at, name: at, dept: '', type: '', cells: weeks.map(() => null) }; rows.set(at, r); }
        const cell = r.cells[i] || (r.cells[i] = agg()); cell.received += pcs;
      });
      return;
    }
    f.people.forEach(w => {
      const k = group === 'dept' ? (w.dept || '(not on the list)') : w.key;
      let r = rows.get(k);
      if (!r) { r = { key: k, name: group === 'dept' ? k : w.name, dept: group === 'dept' ? '' : (w.dept || '(not on the list)'), type: w.type, cells: weeks.map(() => null) }; rows.set(k, r); }
      const cell = r.cells[i] || (r.cells[i] = agg());
      cell.received += w.received; cell.issued += w.issued; cell.rejected += w.rejected; cell.value += w.value; w.recvDays.forEach(d => cell.recvDays.add(d));
      cell.days += w.days || 0; cell.pd += w.personDays || 0;
    });
  });
  let list = [...rows.values()];
  if (dept && group === 'karigar') list = list.filter(r => paN(r.dept) === paN(dept));
  if (q) list = list.filter(r => paN(r.name + ' ' + r.dept + ' ' + r.type).includes(paN(q)));
  const val = (cell: Obj | null) => cell ? M.of(cell) : 0;
  list.forEach(r => {
    const tot = r.cells.reduce((a: Obj, cell: Obj | null) => { if (!cell) return a; a.received += cell.received; a.issued += cell.issued; a.rejected += cell.rejected; a.value += cell.value; cell.recvDays.forEach((d: string) => a.recvDays.add(d)); a.days += cell.days; a.pd += cell.pd; return a; }, agg());
    r.total = M.of(tot); r.values = r.cells.map(val);
    r.worked = r.cells.filter((cell: Obj | null) => cell && (cell.received || cell.issued)).length;
  });
  list.sort((a, b) => (M.lowGood ? a.total - b.total : b.total - a.total) || a.name.localeCompare(b.name));
  const colMed = weeks.map((_, i) => paMedian(list.map(r => r.values[i]).filter((v: number) => v > 0)));
  const colP75 = weeks.map((_, i) => paQuant(list.map(r => r.values[i]).filter((v: number) => v > 0), 0.75));
  return { weeks, rows: list, colMed, colP75, metric: M };
}

/* ---- kaDaily / kaTargetRows ---- */
const kaWorkDay = (ms: number): boolean => istDow(ms) !== 0;           // Monday to Saturday

/** A month as a range of India days. */
export function kaMonthRange(ym: string) {
  const [y, m] = String(ym || '').split('-').map(Number) as [number, number];
  const from = Date.UTC(y, m - 1, 1) - IST_MS, to = Date.UTC(y, m, 1) - IST_MS;
  const days: number[] = [];
  for (let t = from; t < to; t += DAY) days.push(t);
  return { from, to, days };
}
/** From one day to another, both included. null when the dates make no range. */
export function kaRange(d1: string, d2: string) {
  const a = isoToMs(d1), b = isoToMs(d2);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  const days: number[] = [];
  for (let t = a; t <= b; t += DAY) days.push(t);
  return { from: a, to: b + DAY, days };
}

export function kaDaily(c: Ctx, ym: string | { d1: string; d2: string }, dept: string, q: string) {
  const { from, to, days } = ym && typeof ym === 'object' ? (kaRange(ym.d1, ym.d2) || { from: 0, to: 0, days: [] as number[] }) : kaMonthRange(ym);
  const roster = c.roster;
  const rows = new Map<string, Obj>();
  const blank = () => days.map(() => ({ received: 0, issued: 0, value: 0 }));
  const rowOf = (k: string, raw: unknown): Obj => {
    let r = rows.get(k);
    if (!r) {
      const ro = roster.get(k);
      r = { key: k, name: ro ? ro.name : String(raw || '').trim(), dept: ro ? ro.dept : '(not on the list)', type: ro ? ro.type : '', cells: blank() };
      rows.set(k, r);
    }
    return r;
  };
  [...roster.values()].filter(p => paIsKarigar(p.dept) && !paIsSalaried(p.type)).forEach(p => rowOf(paN(p.name), p.name));
  const dayIx = (ms: number) => { for (let i = days.length - 1; i >= 0; i--) if (ms >= days[i]!) return i; return -1; };
  c.regs.base.forEach(r => {
    if (!r || !String(r.empName || '').trim()) return;
    const k = paN(r.empName);
    const im = dtMs(r.issueDate), rm = r.receivingDate ? dtMs(r.receivingDate) : 0;
    if (im && im >= from && im < to) rowOf(k, r.empName).cells[dayIx(im)].issued += ptNum(r.issuePieces);
    const got = ptNum(r.receivedPieces);
    if (rm && rm >= from && rm < to && got > 0) {
      const row = rowOf(k, r.empName), cell = row.cells[dayIx(rm)];
      cell.received += got; cell.value += c.value(r, got, row.type);
    }
  });
  let list = [...rows.values()];
  if (dept) list = list.filter(r => paN(r.dept) === paN(dept));
  if (q) list = list.filter(r => paN(r.name + ' ' + r.dept + ' ' + r.type).includes(paN(q)));
  return { ym, days, rows: list };
}

/** kaTargetOf: a name's own target if one is set, or the per-person figure times its people. */
export function kaTargetOf(c: Ctx, key: string, ms?: number): number {
  const t = c.regs.targets || {};
  const own = t.by && t.by[key];
  if (own != null && own !== '' && isFinite(+own)) return +own;
  const per = +t.perPerson || 0;
  return per ? per * c.teamSize(key, ms || c.now) : 0;
}

export function kaTargetRows(c: Ctx, ym: string, dept: string, q: string) {
  const now = c.now;
  const d = kaDaily(c, ym, dept, q);
  const work = d.days.filter(kaWorkDay);
  const endOfToday = istMidnight(now) + DAY;
  const gone = work.filter(ms => ms < endOfToday).length, total = work.length, left = Math.max(0, total - gone);
  const rows = d.rows.map(r => {
    const done = Math.round(r.cells.reduce((a: number, cell: Obj) => a + cell.value, 0));
    const made = r.cells.reduce((a: number, cell: Obj) => a + cell.received, 0);
    const target = Math.round(kaTargetOf(c, r.key, d.days[0]));
    const expected = total ? Math.round(target * gone / total) : 0;
    const pace: number | null = expected > 0 ? done / expected : null;
    const status = !target ? 'none' : !gone ? 'future' : (pace != null && pace >= 1) ? 'ok' : (pace != null && pace >= 0.8) ? 'behind' : 'far';
    return Object.assign({}, r, { done, made, target, expected, pace, status,
      short: Math.max(0, expected - done),
      needPerDay: target && left ? Math.max(0, Math.round((target - done) / left)) : 0,
      projected: gone ? Math.round(done / gone * total) : 0,
      daysWorked: r.cells.filter((cell: Obj) => cell.received || cell.issued).length });
  }).filter(r => r.target || r.done);
  const rank: Record<string, number> = { far: 0, behind: 1, ok: 2, future: 3, none: 4 };
  rows.sort((a, b) => rank[a.status]! - rank[b.status]! || (a.pace == null ? 1 : 0) - (b.pace == null ? 1 : 0)
    || (a.pace || 0) - (b.pace || 0) || b.target - a.target || a.name.localeCompare(b.name));
  return { ym, gone, total, left, rows };
}
export const KA_TGT_STATUS: Record<string, string> = { ok: 'On track', behind: 'Behind', far: 'Far behind', future: 'Not started', none: 'No target' };

/* ---- kaMix ---- */
const kaLevelKey = (at: unknown, sub: unknown): string => (paN(at) + '__' + paN(sub)).replace(/[.$#\[\]\/]/g, '_') || '__';
export function kaLevelOf(c: Ctx, at: unknown, sub: unknown): 'easy' | 'mid' | 'hard' | 'none' {
  const v = (c.regs.levels || {})[kaLevelKey(at, sub)];
  const l = v && (typeof v === 'object' ? v.level : v);
  return l === 'easy' || l === 'mid' || l === 'hard' ? l : 'none';
}

export function kaMix(c: Ctx, weeksN: number, dept: string, q: string, sort: { k: string; dir: number }) {
  const weeks = c.weeksList().slice(-weeksN);
  const from = isoToMs(weeks[0]), to = isoToMs(weeks[weeks.length - 1]) + 7 * DAY;
  const roster = c.roster;
  const people = new Map<string, Obj>();
  const blank = (key: string, name: string, dept0: string, type: string): Obj => ({ key, name, dept: dept0, type, pcs: 0, value: 0, rated: 0, pd: 0,
    lv: { easy: 0, mid: 0, hard: 0, none: 0 }, byType: Object.create(null) });
  const all = blank('', 'All karigars', '', '');
  const typeTot: Record<string, number> = Object.create(null);
  c.regs.base.forEach(r => {
    if (!r) return;
    const rm = r.receivingDate ? dtMs(r.receivingDate) : 0, got = ptNum(r.receivedPieces);
    if (!rm || rm < from || rm >= to || !(got > 0)) return;
    const k = paN(r.empName), ro = roster.get(k);
    if (ro && (paIsSalaried(ro.type) || !paIsKarigar(ro.dept))) return;
    const type = r.empType || (ro ? ro.type : '');
    const rate = c.rate(r.articleType, r.articleSubtype, r.size, type) || 0;
    const lv = kaLevelOf(c, r.articleType, r.articleSubtype);
    const at = String(r.articleType || '').trim() || '(no article)';
    let p = people.get(k);
    if (!p) { p = blank(k, ro ? ro.name : String(r.empName || '').trim(), ro ? ro.dept : '(not on the list)', type); people.set(k, p); }
    [p, all].forEach(o => {
      o.pcs += got; o.lv[lv] += got; o.byType[at] = (o.byType[at] || 0) + got;
      if (rate) { o.value += got * rate; o.rated += got; }
    });
    typeTot[at] = (typeTot[at] || 0) + got;
  });
  weeks.forEach(w => c.facts(w).people.forEach(x => { const p = people.get(x.key); if (p) { p.pd += x.personDays || 0; all.pd += x.personDays || 0; } }));
  let rows = [...people.values()];
  if (dept) rows = rows.filter(r => paN(r.dept) === paN(dept));
  if (q) rows = rows.filter(r => paN(r.name + ' ' + r.dept + ' ' + r.type).includes(paN(q)));
  const pct = (n: number, d: number) => d ? n / d * 100 : 0;
  const finish = (r: Obj) => {
    r.easyPct = pct(r.lv.easy, r.pcs); r.midPct = pct(r.lv.mid, r.pcs); r.hardPct = pct(r.lv.hard, r.pcs); r.nonePct = pct(r.lv.none, r.pcs);
    r.avgRate = r.rated ? r.value / r.rated : 0;
    r.perDay = r.pd ? r.pcs / r.pd : 0;
  };
  rows.forEach(finish); finish(all);
  const types = Object.entries(typeTot).sort((a, cc) => cc[1] - a[1]).map(([t]) => t);
  const sortKey = sort.k || 'pcs', dir = sort.dir || -1;
  const sv = (r: Obj): any => sortKey === 'name' ? r.name.toLowerCase() : sortKey.indexOf('type:') === 0 ? (r.byType[sortKey.slice(5)] || 0) : (r[sortKey] || 0);
  rows.sort((a, cc) => { const x = sv(a), y = sv(cc); return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir || cc.pcs - a.pcs; });
  return { weeks, rows, all, types };
}

/* ---- kaDetail ---- */
export function kaDetail(c: Ctx, key: string, weeksN: number) {
  const weeks = c.weeksList().slice(-weeksN);
  const from = isoToMs(weeks[0]);
  const roster = c.roster.get(key) || { name: key, dept: '', type: '' };
  const rows = c.regs.base.filter(r => r && paN(r.empName) === key);
  const byArt: Record<string, { pcs: number; value: number; t: unknown; s: unknown }> = Object.create(null);
  let made = 0, value = 0, rej = 0; const turn: number[] = [], days = new Set<string>();
  rows.forEach(r => {
    const rm = r.receivingDate ? dtMs(r.receivingDate) : 0, got = ptNum(r.receivedPieces);
    if (!rm || rm < from || !got) return;
    const at = [r.articleType, r.articleSubtype].filter(Boolean).join(' · ') || '(unknown)';
    const v = c.value(r, got, roster.type);
    byArt[at] = byArt[at] || { pcs: 0, value: 0, t: r.articleType, s: r.articleSubtype }; byArt[at]!.pcs += got; byArt[at]!.value += v;
    made += got; value += v; rej += ptNum(r.rejectionPieces); days.add(dayIso(rm));
    const im = dtMs(r.issueDate); if (im && rm >= im) turn.push((rm - im) / DAY);
  });
  const open = rows.filter(r => !r.frozen && ptNum(r.pendingPieces) > 0)
    .map(r => ({ sku: r.sku, order: r.orderNo, pcs: ptNum(r.pendingPieces), since: r.issueDate, days: Math.floor((c.now - dtMs(r.issueDate)) / DAY) }))
    .sort((a, b) => b.days - a.days);
  const last = rows.map(r => dtMs(r.receivingDate) || dtMs(r.issueDate)).filter(Boolean).sort((a, b) => b - a)[0] || 0;
  let pd = 0, workDays = 0;
  weeks.forEach(w => { const p = c.facts(w).people.find(x => x.key === key); if (p) { pd += p.personDays; workDays += p.days; } });
  return { name: roster.name, dept: roster.dept, type: roster.type, made, value, rej, days: days.size, turn: paMedian(turn), pd, workDays, people: c.teamSize(key, c.now),
    byArt: Object.entries(byArt).sort((a, b) => b[1].pcs - a[1].pcs).map(([article, v]) => ({ article, pcs: v.pcs, value: v.value, rate: v.pcs ? v.value / v.pcs : 0,
      level: kaLevelOf(c, v.t, v.s) })), open, last };
}

/** renderKa without the DOM, for the registers given at the moment given. */
export function buildKarigarAnalysis(regs: Regs, q: KaQuery, nowMs: number, o: { budgetMs?: number; clock?: () => number } = {}) {
  const c = new Ctx(regs, nowMs, o);
  const depts = [...new Set([...c.roster.values()].map(p => p.dept).filter(Boolean))].sort().filter(d => paIsKarigar(d));
  const head = { group: q.group, departments: depts };
  let out: Obj;
  if (q.group === 'daily' || (q.group === 'karigar' && q.custom)) {
    const metric = (KA_DAILY_METRICS as readonly string[]).includes(q.metric) ? q.metric : 'recv';
    const d = kaDaily(c, q.custom ? { d1: q.d1, d2: q.d2 } : q.month, q.dept, q.q);
    const of = (cell: Obj) => (metric === 'issued' ? cell.issued : metric === 'value' ? Math.round(cell.value) : cell.received);
    const rows = d.rows.map(r => Object.assign({}, r, { vals: r.cells.map(of), total: r.cells.reduce((a: number, cell: Obj) => a + of(cell), 0),
      worked: r.cells.filter((cell: Obj) => cell.received || cell.issued).length })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    const med = d.days.map((_, i) => paMedian(rows.map(r => r.vals[i]).filter((v: number) => v > 0)));
    const p75 = d.days.map((_, i) => paQuant(rows.map(r => r.vals[i]).filter((v: number) => v > 0), 0.75));
    const colTot = d.days.map((_, i) => rows.reduce((a, r) => a + r.vals[i], 0));
    for (const r of rows) assertFinite('a day line', r.total, r.worked, ...r.vals);
    out = { view: 'daily', metric, range: q.custom ? { d1: q.d1, d2: q.d2 } : { month: q.month }, days: d.days.map(ms => ({ ms, iso: dayIso(ms), sunday: !kaWorkDay(ms) })),
      colMedian: med, colP75: p75, colTotal: colTot, grandTotal: colTot.reduce((a, v) => a + v, 0),
      rows: rows.map(r => ({ key: r.key, name: r.name, dept: r.dept, type: r.type, vals: r.vals, total: r.total, worked: r.worked })) };
  } else if (q.group === 'target') {
    const t = kaTargetRows(c, q.month, q.dept, q.q);
    const has = !!(c.regs.targets && (c.regs.targets.perPerson || Object.keys(c.regs.targets.by || {}).length));
    for (const r of t.rows) assertFinite('a target line', r.done, r.made, r.target, r.expected, r.short, r.needPerDay, r.projected, r.daysWorked);
    const cnt = (s: string) => t.rows.filter(r => r.status === s).length;
    out = { view: 'target', month: q.month, daysGone: t.gone, workingDays: t.total, daysLeft: t.left, targetsSet: has,
      counts: { far: cnt('far'), behind: cnt('behind'), ok: cnt('ok') },
      rows: t.rows.map(r => ({ key: r.key, name: r.name, dept: r.dept, type: r.type, people: c.teamSize(r.key, c.now), target: r.target, done: r.done, made: r.made,
        expected: r.expected, pace: r.pace, status: r.status, stage: KA_TGT_STATUS[r.status], short: r.short, needPerDay: r.needPerDay, projected: r.projected, daysWorked: r.daysWorked })) };
  } else if (q.group === 'mix') {
    const t = kaMix(c, q.weeks, q.dept, q.q, q.sort);
    const line = (r: Obj) => ({ key: r.key, name: r.name, dept: r.dept, type: r.type, pcs: r.pcs, value: r.value, avgRate: r.avgRate, perDay: r.perDay, personDays: r.pd,
      levels: r.lv, easyPct: r.easyPct, midPct: r.midPct, hardPct: r.hardPct, nonePct: r.nonePct, byType: { ...r.byType } });
    assertFinite('the mix', t.all.pcs, t.all.value, t.all.avgRate, t.all.perDay);
    for (const r of t.rows) assertFinite('a mix line', r.pcs, r.value, r.avgRate, r.perDay, r.easyPct, r.midPct, r.hardPct, r.nonePct);
    out = { view: 'mix', weeks: t.weeks.map(w => ({ wk: w, label: weekLabel(w) })), types: t.types, all: line(t.all), rows: t.rows.map(line) };
  } else {
    const t = kaTable(c, q.metric, q.group, q.weeks, q.dept, q.q);
    for (const r of t.rows) assertFinite('a week line', r.total, r.worked, ...r.values);
    out = { view: 'weeks', metric: q.metric, metricLabel: t.metric.label, lowGood: !!t.metric.lowGood, weeks: t.weeks.map(w => ({ wk: w, label: weekLabel(w) })),
      colMedian: t.colMed, colP75: t.colP75,
      rows: t.rows.map(r => ({ key: r.key, name: r.name, dept: r.dept, type: r.type, people: q.group === 'karigar' ? c.teamSize(r.key, c.now) : null,
        values: r.values, total: r.total, worked: r.worked })) };
  }
  if (q.pick && ['karigar', 'mix', 'daily', 'target'].includes(q.group)) {
    const dt = kaDetail(c, q.pick, q.weeks);
    assertFinite('the karigar detail', dt.made, dt.value, dt.rej, dt.pd, dt.workDays, dt.turn);
    out.detail = dt;
  }
  return { ...head, ...out };
}

export interface KarigarAnalysisDeps extends FeedDeps { budgetMs?: number }

export class KarigarAnalysisService {
  private feed: RegsFeed;
  private d: KarigarAnalysisDeps;
  constructor(d: KarigarAnalysisDeps) { this.d = d; this.feed = new RegsFeed(d); }

  /** One karigar table. Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown) {
    try {
      const nowMs = (this.d.now || Date.now)();
      const chk = checkKaQuery(raw, nowMs);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.feed.current('karigar analysis');
      const a: Obj = buildKarigarAnalysis(cur.regs, q, nowMs, { budgetMs: this.d.budgetMs });
      const rows = (a.rows as unknown[]) || [];
      return { ok: true as const, at: new Date(cur.at).toISOString(), ...a, total: rows.length, offset: q.offset, rows: rows.slice(q.offset, q.offset + q.limit) };
    } catch (e: any) {
      return { ok: false as const, error: (e instanceof BudgetError ? 'Too slow: ' : '') + String(e?.message || e).slice(0, 300) };
    }
  }
}
