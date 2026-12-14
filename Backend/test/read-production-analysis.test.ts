process.env.TZ = 'Asia/Kolkata';          // the page cuts days in the browser's zone; the people are in India

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { ProductionAnalysisService, productionAnalysisPaths, buildProductionAnalysis, checkPaQuery, signalsOf, factsOut } from '../src/erp/reads/production-analysis.ts';
import { Ctx, productionRegisters, weekFacts, avgBase, needFor, verdictFor, productionFactsPaths, dtMs, weekLabel } from '../src/erp/rules-biz/production-facts.ts';

const NOW = Date.UTC(2026, 10, 18, 6, 30);               // Wed 18 Nov 2026, 12:00 India time (week of Mon 16 Nov)
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};

/* A small factory, hand-checked.
 *   Roster: Ravi (Company Contractor, Stitching), Meena (Company Contractor, Stitching), Pradeep (External Contractor, Stitching, a team of 20 from 9 Nov),
 *           Old (Company Contractor, Stitching, last worked 7 weeks ago), Sal (Company Role, Stitching), Pressman (Company Role, Press).
 *   Week of 9 Nov: Ravi received 100, Meena 60.  Week of 16 Nov (this one, Mon 16, Tue 17, Wed 18 so far):
 *   Ravi issued 80 on Mon, received 60 on Tue (rate 5 -> 300); Meena issued 40 on Mon, received 40 Wed (rate 4 -> 160); Pradeep issued 200 on Mon, received 100 Wed
 *   (rate 5 -> 500); cutting 300 on Mon, press 50 on Tue. */
const REGS = (): any => ({
  pt_empList: [['Company Contractor', 'Ravi', 'Stitching', ''], ['Company Contractor', 'Meena', 'Stitching', ''], ['External Contractor', 'Pradeep', 'Stitching', ''],
    ['Company Contractor', 'Old', 'Stitching', ''], ['Company Role', 'Sal', 'Stitching', ''], ['Company Role', 'Pressman', 'Press', '']],
  pt_rateList: [['Kurta', 'Plain', 'M', 'Company Contractor', '5', '0'], ['Kurta', 'Plain', 'M', 'External Contractor', '5', '0'], ['Kurta', 'Plain', 'L', 'Company Contractor', '4', '0']],
  pt_teamSize: { pradeep: { name: 'Pradeep', sizes: [{ n: 20, from: '2026-11-09' }] } },
  pt_baseData: {
    a: { id: 'a', empName: 'Ravi', empType: 'Company Contractor', articleType: 'Kurta', articleSubtype: 'Plain', size: 'M', issueDate: '02/11/2026, 10:00', issuePieces: 100, receivingDate: '10/11/2026, 12:00', receivedPieces: 100, rejectionPieces: 2 },
    b: { id: 'b', empName: 'Meena', empType: 'Company Contractor', articleType: 'Kurta', articleSubtype: 'Plain', size: 'L', issueDate: '02/11/2026, 10:00', issuePieces: 60, receivingDate: '11/11/2026, 12:00', receivedPieces: 60 },
    c: { id: 'c', empName: 'Ravi', empType: 'Company Contractor', articleType: 'Kurta', articleSubtype: 'Plain', size: 'M', issueDate: '16/11/2026, 10:00', issuePieces: 80, receivingDate: '17/11/2026, 12:00', receivedPieces: 60, rejectionPieces: 1, pendingPieces: 20, sku: 'S1', orderNo: 'O1' },
    d: { id: 'd', empName: 'Meena', empType: 'Company Contractor', articleType: 'Kurta', articleSubtype: 'Plain', size: 'L', issueDate: '16/11/2026, 10:00', issuePieces: 40, receivingDate: '18/11/2026, 09:00', receivedPieces: 40 },
    e: { id: 'e', empName: 'Pradeep', empType: 'External Contractor', articleType: 'Kurta', articleSubtype: 'Plain', size: 'M', issueDate: '16/11/2026, 10:00', issuePieces: 200, receivingDate: '18/11/2026, 09:00', receivedPieces: 100 },
    f: { id: 'f', empName: 'Old', empType: 'Company Contractor', articleType: 'Kurta', articleSubtype: 'Plain', size: 'M', issueDate: '28/09/2026, 10:00', issuePieces: 10, receivingDate: '30/09/2026, 10:00', receivedPieces: 10 },
  },
  pt_cuttingData: { x: { id: 'x', cutDate: '16/11/2026, 09:00', pieces: 300 }, y: { id: 'y', cutDate: '09/11/2026, 09:00', pieces: 500 } },
  pt_pressInventory: { p: { id: 'p', entryDate: '17/11/2026, 09:00', pieces: 50 } },
  pt_attend: { t1: { day: '2026-11-16', status: 'P', empName: 'Ravi', dept: 'Stitching' } },
});

test('paths: every register the study reads', () => {
  for (const p of ['pt_baseData', 'pt_baseDone', 'pt_cuttingData', 'pt_pressInventory', 'pt_empList', 'pt_rateList', 'pt_attend', 'pt_teamSize', 'pt_articleLevel', 'pt_kaTargets']) assert.ok(productionAnalysisPaths.includes(p), p);
  assert.equal(new Set(productionAnalysisPaths).size, productionAnalysisPaths.length);
  assert.deepEqual(productionAnalysisPaths, productionFactsPaths);
});

test('the week, hand-checked: flow, who worked, the average, the karigars needed, the verdict', () => {
  const a: any = buildProductionAnalysis(productionRegisters(REGS()), { week: '', target: 1000, basis: 'week' }, NOW);
  assert.equal(a.week, '2026-11-16'); assert.equal(a.facts.partial, true);
  assert.deepEqual([a.facts.cut, a.facts.issued, a.facts.received, a.facts.pressed], [300, 320, 200, 50]);
  assert.equal(a.facts.value, 960);                         // 60*5 + 40*4 + 100*5
  assert.equal(a.facts.workDays, 3);
  assert.equal(a.facts.ccPeople, 2); assert.equal(a.facts.ccPcs, 100);
  // Ravi has work in hand on Mon, Tue, Wed (issued Mon, returned Tue noon: still open Tue): 2 days with work? Mon + Tue; Meena Mon + Tue + Wed(until 09:00 return)
  assert.deepEqual(a.facts.people.filter((w: any) => w.name === 'Ravi' || w.name === 'Meena').map((w: any) => [w.name, w.days]), [['Ravi', 2], ['Meena', 3]]);
  assert.equal(a.base.personDays, 5); assert.equal(a.base.avg, 20);
  assert.equal(a.need.perWeek, 120);
  assert.equal(a.need.ext[0].peopleNext, 20);
  assert.equal(a.facts.idle.map((p: any) => p.name).join(), ''); assert.equal(a.facts.dormant.map((p: any) => p.name).join(), 'Old');
  assert.equal(a.gap, 800); assert.equal(a.pct, 20);
  assert.equal(a.verdict.key, 'hire');
  assert.equal(a.trend.length, a.weeks.length > 8 ? 8 : a.weeks.length);
  assert.equal(a.perWorkingDay.made, 67);
  assert.ok(a.signals.some((s: any) => /empty-handed|no work for|not worked for a month/.test(s.title + s.text)));
});

test('check: bad questions are refused in plain words', () => {
  for (const x of [[], 'x', { week: 'last' }, { target: 0 }, { target: 1.5 }, { target: 99_999_999 }, { basis: 'year' }]) assert.ok('error' in checkPaQuery(x), JSON.stringify(x));
  const ok: any = checkPaQuery(null); assert.equal(ok.q.target, 20000); assert.equal(ok.q.basis, 'week');
});

test('an unknown week falls back to this week, as the page does', () => {
  const a: any = buildProductionAnalysis(productionRegisters(REGS()), { week: '2020-01-06', target: 1000, basis: 'week' }, NOW);
  assert.equal(a.week, '2026-11-16');
});

test('a study that runs past its time budget is refused', () => {
  let t = 0; const clock = () => (t += 1000);
  assert.throws(() => buildProductionAnalysis(productionRegisters(REGS()), { week: '', target: 1000, basis: '4w' }, NOW, { budgetMs: 1500, clock }), /took too long/);
});

/* ---- against the page's own functions, run as written ---- */
const APP = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const F = { dbr: join(APP, 'core/database-read.js'), last: join(APP, 'reports/last-week.js'), hr: join(APP, 'people-pay/finance-hr.js'), pa: join(APP, 'reports/production-karigar-analysis.js') };
const havePage = Object.values(F).every(f => existsSync(f));
const slice = (src0: string, from: string, to: string) => { const src = src0.replace(/\r\n/g, '\n'); const i = src.indexOf(from); assert.ok(i >= 0, from); return src.slice(i, src.indexOf(to, i) + to.length); };
function pageCtx(regs: any, now: number) {
  const ctx: any = vm.createContext({ console, __now: now });
  vm.runInContext(`const RD = Date; Date = class extends RD { constructor(...a) { if (a.length === 0) super(__now); else super(...a); } static now() { return __now; } };
    let PT, PTG, PTE, HR, ATT;`, ctx);
  const dbr = readFileSync(F.dbr, 'utf8'), last = readFileSync(F.last, 'utf8'), hr = readFileSync(F.hr, 'utf8');
  vm.runInContext(slice(dbr, 'function ptList(raw)', '\n}\n'), ctx);
  vm.runInContext(slice(dbr, 'function ptDtMs(s)', '\n}\n'), ctx);
  vm.runInContext(slice(dbr, 'const ptNum =', '\n'), ctx);
  vm.runInContext(slice(last, 'const repWkIso =', '\n'), ctx);
  vm.runInContext(slice(hr, 'const hrN =', '\n'), ctx);
  vm.runInContext(slice(hr, 'function rateFor(', '\n}\n'), ctx);
  vm.runInContext(slice(readFileSync(join(APP, 'core/setup.js'), 'utf8'), 'const nf =', '\n'), ctx);
  vm.runInContext(readFileSync(F.pa, 'utf8'), ctx);
  const r = productionRegisters(regs);
  ctx.__fx = JSON.stringify(r);
  vm.runInContext(`const fx = JSON.parse(__fx); PT = { base: fx.base, cut: fx.cut }; PTG = { press: fx.press, mdb: [] }; PTE = { emp: fx.emp }; HR = { rate: fx.rate };
    ATT = { rows: fx.att }; PA.team = fx.team; KA.levels = fx.levels; KA.targets = fx.targets;`, ctx);
  return ctx;
}
/** Run an expression in the page and bring the answer back as plain data (Sets as sorted lists, Maps as entries, functions dropped). */
const inPage = (ctx: any, expr: string) => JSON.parse(vm.runInContext(`JSON.stringify(${expr}, (k, v) => v instanceof Set ? [...v].sort() : v instanceof Map ? [...v] : v)`, ctx) ?? 'null');
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (k, x) => x instanceof Set ? [...x].sort() : x instanceof Map ? [...x] : x));

function compareAll(regsIn: any, label: string) {
  const ctx = pageCtx(regsIn, NOW), c = new Ctx(productionRegisters(regsIn), NOW);
  assert.deepEqual(c.weeksList(), inPage(ctx, 'paWeeks()'), label + ' weeks');
  const weeks = c.weeksList();
  for (const wk of weeks.slice(-4)) {
    const mine = weekFacts(c, wk), page = inPage(ctx, `paWeekFacts(${JSON.stringify(wk)}, ${NOW})`);
    assert.deepEqual(plain(mine), page, label + ' facts ' + wk);
    assert.equal(weekLabel(wk), vm.runInContext(`paWeekLabel(${JSON.stringify(wk)})`, ctx), label + ' label');
    for (const basis of ['week', '4w']) for (const target of [500, 20000]) {
      const pageBase = inPage(ctx, `paAvgBase(paWeekFacts(${JSON.stringify(wk)}, ${NOW}), ${JSON.stringify(basis)})`);
      const f = c.facts(wk), b = avgBase(c, f, basis);
      assert.deepEqual(plain(b), pageBase, label + ' base ' + basis);
      const pageNeed = inPage(ctx, `paNeed(paWeekFacts(${JSON.stringify(wk)}, ${NOW}), ${target}, paAvgBase(paWeekFacts(${JSON.stringify(wk)}, ${NOW}), ${JSON.stringify(basis)}))`);
      const need = needFor(c, f, target, b);
      assert.deepEqual(plain(need), pageNeed, label + ' need');
      const pv = inPage(ctx, `(() => { const f = paWeekFacts(${JSON.stringify(wk)}, ${NOW}); return paVerdict(f, paNeed(f, ${target}, paAvgBase(f, ${JSON.stringify(basis)})), ${target}); })()`);
      assert.deepEqual(verdictFor(f, need, target), pv, label + ' verdict');
    }
  }
}

test('equals the page\'s paWeekFacts / paAvgBase / paNeed / paVerdict on the hand-checked factory', { skip: !havePage && 'page source not beside the backend' }, () => {
  compareAll(REGS(), 'fixed');
});

test('equals the page on many random factories', { skip: !havePage && 'page source not beside the backend' }, () => {
  let seed = 777;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const names = ['Ravi', 'Meena', 'pradeep', 'Old Hand', 'Sal', 'Kiran  ', 'Vikas Mahawar', 'Prakash'], depts = ['Stitching', 'Press', 'Stitching', 'Cutting', ''], types = ['Company Contractor', 'External Contractor', 'Company Role', 'Staff'];
  const fmt = (ms: number) => { const d = new Date(ms + 5.5 * 3600_000), p = (n: number) => String(n).padStart(2, '0'); return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };
  const rdate = (back = 60) => { const k = rnd(20); return k === 0 ? '' : k === 1 ? 'x' : k === 2 ? new Date(NOW - rnd(back) * 864e5).toISOString().slice(0, 10) : fmt(NOW - rnd(back) * 864e5 + rnd(86400) * 1000 + (rnd(10) === 0 ? 5 * 864e5 : 0)); };
  const arts = ['Kurta', 'Pant', 'Top', ''], subs = ['Plain', 'Printed', ''], sizes = ['M', 'L', 'XL', ''];
  for (let round = 0; round < 40; round++) {
    const emp = Array.from({ length: 3 + rnd(8) }, () => [types[rnd(types.length)], names[rnd(names.length)], depts[rnd(depts.length)], '']);
    const rate = Array.from({ length: rnd(10) }, () => [arts[rnd(arts.length)], subs[rnd(subs.length)], sizes[rnd(sizes.length)], types[rnd(types.length)], ['5', '4.5', 'x', 7][rnd(4)], '0']);
    const base = Array.from({ length: rnd(80) }, (_, i) => ({ id: 'b' + i, empName: names[rnd(names.length)] + (rnd(9) === 0 ? ' ' : ''), empType: rnd(3) ? types[rnd(types.length)] : undefined,
      articleType: arts[rnd(arts.length)], articleSubtype: subs[rnd(subs.length)], size: sizes[rnd(sizes.length)], issueDate: rdate(), issuePieces: [10, 25, '40', 'z', 0][rnd(5)],
      receivingDate: rnd(3) ? rdate(40) : '', receivedPieces: [0, 5, 12, '30', 'q', -2][rnd(6)], rejectionPieces: [0, 1, 2, ''][rnd(4)] }));
    const cut = Array.from({ length: rnd(10) }, (_, i) => ({ id: 'c' + i, cutDate: rdate(), pieces: [100, 250, '30'][rnd(3)] }));
    const press = Array.from({ length: rnd(8) }, (_, i) => ({ id: 'p' + i, entryDate: rdate(), pieces: [20, 40][rnd(2)] }));
    const att = Array.from({ length: rnd(14) }, () => ({ day: new Date(NOW - rnd(30) * 864e5).toISOString().slice(0, 10), status: rnd(4) ? 'P' : 'A', empName: names[rnd(names.length)], dept: depts[rnd(depts.length)] }));
    const team: any = {}; if (rnd(2)) team[names[rnd(names.length)]!.trim().toLowerCase()] = { sizes: [{ n: 1 + rnd(20), from: '2026-10-' + String(1 + rnd(28)).padStart(2, '0') }, { n: 3, from: '2026-11-10' }] };
    compareAll({ pt_empList: emp, pt_rateList: rate, pt_baseData: Object.fromEntries(base.map(b => [b.id, b])), pt_cuttingData: cut, pt_pressInventory: press, pt_attend: att, pt_teamSize: team }, 'round ' + round);
  }
});

/* ---- the whole read ---- */
const make = (o: { regs?: any; failed?: string[]; t?: () => number; budgetMs?: number } = {}) => {
  const cache = cacheOf(o.regs ?? REGS(), { failed: o.failed });
  return { cache, svc: new ProductionAnalysisService({ cache, now: o.t || (() => NOW), budgetMs: o.budgetMs }) };
};

test('service: answers, never throws, refuses bad questions', async () => {
  const { svc } = make();
  const a: any = await svc.query({ target: 1000 });
  assert.equal(a.ok, true); assert.equal(a.facts.received, 200); assert.equal(a.verdict.key, 'hire');
  assert.equal(((await svc.query({ target: -5 })) as any).ok, false);
  assert.equal(((await svc.query(7)) as any).ok, false);
});

test('service: a failed read is refused (never an older copy), a copy under 30 s is reused', async () => {
  let t = NOW;
  const { svc, cache } = make({ t: () => t });
  await svc.query({}); await svc.query({});
  assert.equal(cache.calls, 1);
  cache.failed = ['pt_baseData']; t += 31_000;
  const bad: any = await svc.query({});
  assert.equal(bad.ok, false); assert.match(bad.error, /pt_baseData/);
  assert.equal(((await make({ failed: ['pt_rateList'] }).svc.query({})) as any).ok, false);
  assert.equal(((await new ProductionAnalysisService({ cache: cacheOf(REGS(), { complete: false }), now: () => NOW }).query({})) as any).ok, false);
});

test('service: a register that is not a list, and a study over its time budget, are refused in plain words', async () => {
  const regs = REGS(); regs.pt_baseData = 'oops';
  assert.match(((await make({ regs }).svc.query({})) as any).error, /pt_baseData cannot be read/);
  const slow: any = await make({ budgetMs: -1 }).svc.query({});
  assert.equal(slow.ok, false); assert.match(slow.error, /Too slow/);
});

test('helpers: dtMs reads day-first text in India time; signalsOf names the problems', () => {
  assert.equal(dtMs('18/11/2026, 12:00'), NOW);
  assert.equal(dtMs('2026-11-18T12:00'), NOW);
  assert.equal(dtMs('nonsense'), 0);
  const c = new Ctx(productionRegisters(REGS()), NOW), f = weekFacts(c, '2026-11-16');
  assert.ok(signalsOf(f).length > 0); assert.equal(factsOut(f).wk, '2026-11-16');
});
