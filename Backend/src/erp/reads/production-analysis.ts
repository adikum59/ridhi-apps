/* PRODUCTION ANALYSIS, WORKED OUT BY THE SERVER (screen key pa). Read only.
 *
 * The page (Replenish-App/src/app/reports/production-karigar-analysis.js, rendered by renderPa in masters/cloth-per-piece.js) reads the
 * Job Work, cutting, press, employee, rate, attendance and team-size registers and works out, in the browser: one week's flow (cut ->
 * issued -> made -> pressed), the people who worked and the ones who did not, empty-handed karigar-days, work left out, the average a
 * karigar makes a day, how many karigars the weekly target needs, the verdict, the last eight weeks, the ranking and the "look into"
 * list. Here the server keeps those registers (registers-cache) and works out the same.
 *
 * EXACTLY THE PAGE'S (ported in rules-biz/production-facts.ts): paWeekFacts, paRoster, paWeeks, paTeamSize, paAvgBase, paNeed,
 * paVerdict, the figures renderPa derives (percent, gap, best week, average of the last three full weeks, per-karigar per-day rows,
 * the ranking, the per-working-day figures) and the "look into" rules. Labour value uses the rate matcher of payout-rate.ts.
 *
 * NOT the page's: the weekly target is saved in the BROWSER; here it is asked for (default 20,000, as the page's). The fabric/printer
 * card (pafCard) is another read and is not here. Days and weeks are India days. The cloth card, charts' pixel maths and the clicks
 * (team dialog) stay on the page. Money-adjacent (labour value): the wiring should rights-check it like the payout read.
 * Refused rather than guessed: a figure that is not a number, a study that runs past its time budget, any failed register read. */

import { Ctx, RegsFeed, avgBase, needFor, verdictFor, weekLabel, weekStartMs, dayIso, nf, assertFinite, BudgetError, productionFactsPaths,
  type Facts, type Who, type FeedDeps, type Regs } from '../rules-biz/production-facts.ts';

type Obj = Record<string, any>;

/** The registers this read needs. */
export const productionAnalysisPaths: string[] = [...productionFactsPaths];
export const DEFAULT_TARGET = 20000;
export const TREND_WEEKS = 8;

export interface PaQuery { week: string; target: number; basis: 'week' | '4w' }

export function checkPaQuery(x: unknown): { q: PaQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Obj;
  const week = o.week == null ? '' : String(o.week).trim();
  if (week && !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(week)) return { error: 'week must look like 2026-11-02 (the Monday).' };
  const target = o.target == null || o.target === '' ? DEFAULT_TARGET : Number(o.target);
  if (!Number.isInteger(target) || target < 1 || target > 10_000_000) return { error: 'target must be a whole number of pieces, 1 to 10,000,000.' };
  const basis = o.basis == null || o.basis === '' ? 'week' : String(o.basis).trim().toLowerCase();
  if (basis !== 'week' && basis !== '4w') return { error: 'basis must be "week" or "4w" (the last four weeks).' };
  return { q: { week, target, basis } };
}

/** A person's line, without the sets the page keeps inside it. */
const whoOut = (w: Who) => ({ key: w.key, name: w.name, type: w.type, dept: w.dept, received: w.received, issued: w.issued, rejected: w.rejected, value: w.value,
  days: w.days, people: w.people, personDays: w.personDays });

/** The week's facts as plain data (Sets and Maps turned into lists). */
export function factsOut(f: Facts) {
  return { wk: f.wk, label: weekLabel(f.wk), from: f.from, to: f.to, partial: f.partial, days: f.days, workDays: f.workDays, cut: f.cut, issued: f.issued,
    received: f.received, pressed: f.pressed, rejected: f.rejected, value: f.value, noRate: f.noRate, undated: f.undated, karigars: f.karigars, active: f.active,
    idle: f.idle, stuck: f.stuck, dormant: f.dormant, salaried: f.salaried, median: f.med, p75: f.p75, liftMedian: f.liftMedian, liftP75: f.liftP75,
    top: f.top ? whoOut(f.top) : null, turnMedian: f.turnMedian, byArticleType: f.byArt, emptyDays: f.emptyDays, emptyBy: f.emptyBy, presentEmpty: f.presentEmpty,
    attDays: f.attDays, wip: f.wip, wipOld: f.wipOld, ccPcs: f.ccPcs, ccPersonDays: f.ccPersonDays, ccPeople: f.ccPeople, people: f.people.map(whoOut) };
}

/** "Look into": the list renderPa builds from the week, as plain text (severity bad / warn / info / ok). */
export function signalsOf(f: Facts): { sev: string; title: string; text: string }[] {
  const out: { sev: string; title: string; text: string }[] = [];
  const sig = (sev: string, title: string, text: string) => out.push({ sev, title, text });
  if (f.idle.length) sig('bad', `${nf(f.idle.length)} karigar(s) got no work this week`, f.idle.map(p => p.name + (p.also && p.also.length ? ' (also ' + p.also.join(', ') + ')' : '')).join(', ') + ' — all worked in the four weeks before.');
  if (f.stuck.length) sig('bad', `${nf(f.stuck.length)} karigar(s) sat on work and returned nothing`, f.stuck.map(p => `${p.name} (${nf(p.held)} pcs)`).join(', ') + '. Not a shortage of work — find out why it is not coming back.');
  if (f.dormant.length) sig('warn', `${nf(f.dormant.length)} contractor(s) on the list have not worked for a month`, f.dormant.map(p => p.name).join(', ') + '. Still with you? Give them work — if not, take them off the list.');
  if (f.top && f.received && f.top.received / f.received >= 0.2) sig('warn', `${f.top.name} made ${Math.round(f.top.received / f.received * 100)}% of the week`, `${nf(f.top.received)} of ${nf(f.received)} pieces${f.top.people > 1 ? `, with ${nf(f.top.people)} people` : ''}. One absence there moves the whole week.`);
  if (f.emptyBy.length) sig('warn', `${nf(f.emptyDays)} empty-handed karigar-day(s)`, f.emptyBy.slice(0, 10).map(([n, d]) => `${n} (${d})`).join(', '));
  if (f.issued > f.cut * 1.25) sig('warn', 'More issued than cut', `${nf(f.issued)} issued against ${nf(f.cut)} cut. Some of it came from earlier cutting — or cutting is not all being entered.`);
  if (f.workDays && f.attDays < f.workDays) sig('warn', 'Attendance is not being marked', `Marked on ${nf(f.attDays)} of ${nf(f.workDays)} working day(s). Without it, "no work" and "did not come" look the same, and a karigar-day is only a guess from the work in hand.`);
  if (f.salaried.length) sig('info', `${nf(f.salaried.length)} salaried stitcher(s) are not in these figures`, 'Company Role staff are paid by the month and their pieces are not written into the Job Work Register — ' + f.salaried.map(p => p.name).join(', ') + '.');
  if (f.wipOld) sig('warn', `${nf(f.wipOld)} piece(s) out more than 3 days`, `Of ${nf(f.wip)} still with karigars at the end of the week.`);
  if (f.received) sig(f.rejected / f.received > 0.02 ? 'warn' : 'ok', `Rejection ${(f.rejected / f.received * 100).toFixed(1)}%`, `${nf(f.rejected)} piece(s) rejected on what came back.`);
  if (f.noRate) sig('warn', `${nf(f.noRate)} piece(s) have no rate`, 'They count as made but add nothing to the labour value. Add their rates in Finance & HR.');
  return out;
}

/** renderPa without the DOM, for the registers given at the moment given. */
export function buildProductionAnalysis(regs: Regs, q: PaQuery, nowMs: number, o: { budgetMs?: number; clock?: () => number } = {}) {
  const c = new Ctx(regs, nowMs, o);
  const weeks = c.weeksList();
  const current = dayIso(weekStartMs(nowMs));
  const wk = q.week && weeks.includes(q.week) ? q.week : current;
  const f = c.facts(wk);
  const base = avgBase(c, f, q.basis);
  const need = needFor(c, f, q.target, base);
  const verdict = verdictFor(f, need, q.target);
  const target = q.target;
  const pct = target ? Math.round(f.received / target * 100) : 0;
  const gap = Math.max(0, target - f.received);

  const trendFacts = weeks.slice(-TREND_WEEKS).map(w => (w === f.wk ? f : c.facts(w)));
  const full = trendFacts.filter(t => t.wk < f.wk && !t.partial);
  const last3 = full.slice(-3);
  const avg3 = last3.length ? Math.round(last3.reduce((a, t) => a + t.received, 0) / last3.length) : 0;
  const best = trendFacts.reduce<Facts | null>((a, t) => (!a || t.received > a.received ? t : a), null);

  const per = (w: Who) => (w.personDays ? w.received / w.personDays : 0);
  const ccRows = f.ccList.slice().sort((a, b) => per(b) - per(a)).map(w => ({ ...whoOut(w), perPersonPerDay: per(w), aboveAverage: per(w) >= base.avg }));
  const extRows = f.ext.map(w => ({ ...whoOut(w), perPersonPerDay: per(w), aboveAverage: per(w) >= base.avg }));
  const ranked = f.people.filter(w => w.received > 0).sort((a, b) => b.received - a.received);
  const needDay = Math.ceil(target / 6);
  const wd = f.workDays || 1;
  const perWorkingDay = { cut: Math.round(f.cut / wd), issued: Math.round(f.issued / wd), made: Math.round(f.received / wd) };

  const trend = trendFacts.map(t => ({ wk: t.wk, label: weekLabel(t.wk), partial: t.partial, made: t.received, cut: t.cut, issued: t.issued, ccPeople: t.ccPeople,
    perKarigarPerDay: t.ccPersonDays ? t.ccPcs / t.ccPersonDays : null, workDays: t.workDays }));

  const result = {
    week: f.wk, label: weekLabel(f.wk), current, weeks: weeks.slice().reverse().map(w => ({ wk: w, label: weekLabel(w), current: w === current })),
    target, basis: q.basis, pct, gap, facts: factsOut(f),
    base: { avg: base.avg, pcs: base.pcs, personDays: base.personDays, weeks: base.weeks, label: base.label },
    need: { ...need, ext: need.ext }, verdict,
    best: best ? { wk: best.wk, label: weekLabel(best.wk), made: best.received, pctOfTarget: target ? Math.round(best.received / target * 100) : 0, isThisWeek: best.wk === f.wk } : null,
    last3: { avg: avg3, weeks: last3.map(t => ({ wk: t.wk, label: weekLabel(t.wk), made: t.received })) },
    needDay, perWorkingDay, ccRows, extRows, ranked: ranked.map(w => ({ ...whoOut(w), shareOfWeek: f.received ? Math.round(w.received / f.received * 100) : 0 })),
    signals: signalsOf(f), trend,
  };
  assertFinite('the week', f.received, f.issued, f.cut, f.pressed, f.value, base.avg, need.need, need.perWeek, need.extOut, need.perDayToHit, pct, gap, avg3);
  for (const t of trend) assertFinite('a week of the trend', t.made, t.cut, t.issued, t.ccPeople);
  for (const w of f.people) assertFinite('a karigar line', w.received, w.issued, w.rejected, w.value, w.days, w.people);
  return result;
}

export interface ProductionAnalysisDeps extends FeedDeps { budgetMs?: number }

export class ProductionAnalysisService {
  private feed: RegsFeed;
  private d: ProductionAnalysisDeps;
  constructor(d: ProductionAnalysisDeps) { this.d = d; this.feed = new RegsFeed(d); }

  /** One week's analysis. Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown) {
    try {
      const chk = checkPaQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const cur = await this.feed.current('production analysis');
      const nowMs = (this.d.now || Date.now)();
      const a = buildProductionAnalysis(cur.regs, chk.q, nowMs, { budgetMs: this.d.budgetMs });
      return { ok: true as const, at: new Date(cur.at).toISOString(), ...a };
    } catch (e: any) {
      return { ok: false as const, error: (e instanceof BudgetError ? 'Too slow: ' : '') + String(e?.message || e).slice(0, 300) };
    }
  }
}
