process.env.TZ = 'Asia/Kolkata';          // the page cuts days in the browser's zone; the people are in India

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { KarigarAnalysisService, karigarAnalysisPaths, buildKarigarAnalysis, checkKaQuery, kaTable, kaDaily, kaTargetRows, kaMix, kaDetail, KA_MAX_DAYS } from '../src/erp/reads/karigar-analysis.ts';
import { Ctx, productionRegisters, productionFactsPaths } from '../src/erp/rules-biz/production-facts.ts';

const NOW = Date.UTC(2026, 10, 18, 6, 30);               // Wed 18 Nov 2026, 12:00 India time
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};

/* Hand-checked: Ravi (Company Contractor, Stitching) received 60 Kurta Plain M on Tue 17 Nov at 5 = 300 and 40 on Mon 2 Nov at 5 = 200 (Pant Plain M, level hard);
 * Pradeep (external, a team of 4 from 1 Nov) received 100 on Wed 18 Nov at 5 = 500.  Targets: per person 12,000 a month, Ravi's own 6,000. */
const REGS = (): any => ({
  pt_empList: [['Company Contractor', 'Ravi', 'Stitching', ''], ['External Contractor', 'Pradeep', 'Stitching', ''], ['Company Role', 'Sal', 'Stitching', ''], ['Company Role', 'Pressman', 'Press', '']],
  pt_rateList: [['Kurta', 'Plain', 'M', 'Company Contractor', '5', '0'], ['Pant', 'Plain', 'M', 'Company Contractor', '5', '0'], ['Kurta', 'Plain', 'M', 'External Contractor', '5', '0']],
  pt_teamSize: { pradeep: { name: 'Pradeep', sizes: [{ n: 4, from: '2026-11-01' }] } },
  pt_articleLevel: { kurta__plain: { level: 'easy' }, pant__plain: 'hard' },
  pt_kaTargets: { perPerson: 12000, by: { ravi: 6000 } },
  pt_baseData: {
    a: { id: 'a', empName: 'Ravi', empType: 'Company Contractor', articleType: 'Kurta', articleSubtype: 'Plain', size: 'M', issueDate: '16/11/2026, 10:00', issuePieces: 80, receivingDate: '17/11/2026, 12:00', receivedPieces: 60, pendingPieces: 20, sku: 'S1', orderNo: 'O1' },
    b: { id: 'b', empName: 'Ravi', empType: 'Company Contractor', articleType: 'Pant', articleSubtype: 'Plain', size: 'M', issueDate: '02/11/2026, 10:00', issuePieces: 40, receivingDate: '02/11/2026, 18:00', receivedPieces: 40 },
    c: { id: 'c', empName: 'Pradeep', empType: 'External Contractor', articleType: 'Kurta', articleSubtype: 'Plain', size: 'M', issueDate: '16/11/2026, 10:00', issuePieces: 200, receivingDate: '18/11/2026, 09:00', receivedPieces: 100 },
  },
  pt_cuttingData: {}, pt_pressInventory: {}, pt_attend: {},
});
const q = (o: any) => (checkKaQuery(o, NOW) as any).q;

test('paths: every register the study reads', () => { assert.deepEqual(karigarAnalysisPaths, productionFactsPaths); assert.ok(karigarAnalysisPaths.includes('pt_kaTargets') && karigarAnalysisPaths.includes('pt_articleLevel')); });

test('weeks: pieces per karigar per week, hand-checked', () => {
  const a: any = buildKarigarAnalysis(productionRegisters(REGS()), q({ group: 'karigar', metric: 'recv', weeks: 2 }), NOW);
  assert.equal(a.view, 'weeks');
  assert.deepEqual(a.weeks.map((w: any) => w.wk), ['2026-11-02', '2026-11-16']);
  const ravi = a.rows.find((r: any) => r.name === 'Ravi'), prad = a.rows.find((r: any) => r.name === 'Pradeep');
  assert.deepEqual([ravi.values, ravi.total, ravi.worked], [[40, 60], 100, 2]);
  assert.deepEqual([prad.values, prad.people], [[0, 100], 4]);
  assert.equal(a.rows.find((r: any) => r.name === 'Sal'), undefined);          // salaried stitchers are not karigars here
  const v: any = buildKarigarAnalysis(productionRegisters(REGS()), q({ group: 'karigar', metric: 'value', weeks: 2 }), NOW);
  assert.equal(v.rows.find((r: any) => r.name === 'Ravi').total, 500);
});

test('day by day and the target, hand-checked', () => {
  const regs = productionRegisters(REGS());
  const d: any = buildKarigarAnalysis(regs, q({ group: 'daily', month: '2026-11', metric: 'value' }), NOW);
  assert.equal(d.days.length, 30); assert.equal(d.days[0].sunday, true);           // 1 Nov 2026 is a Sunday
  assert.deepEqual([d.grandTotal, d.rows.find((r: any) => r.name === 'Ravi').total], [1000, 500]);
  const t: any = buildKarigarAnalysis(regs, q({ group: 'target', month: '2026-11' }), NOW);
  // 1-18 Nov has 15 Mon-Sat days gone (Sundays 1, 8, 15 left out) of 25 in the month (Sundays 1, 8, 15, 22, 29)
  assert.deepEqual([t.daysGone, t.workingDays, t.daysLeft], [15, 25, 10]);
  const ravi = t.rows.find((r: any) => r.name === 'Ravi'), prad = t.rows.find((r: any) => r.name === 'Pradeep');
  assert.deepEqual([ravi.target, ravi.expected, ravi.done, ravi.status], [6000, 3600, 500, 'far']);
  assert.deepEqual([prad.target, prad.done, prad.people], [48000, 500, 4]);       // 12,000 x 4 people
  assert.equal(ravi.short, 3100); assert.equal(ravi.needPerDay, 550);
  assert.equal(t.targetsSet, true);
});

test('mix: levels the owner set, hand-checked', () => {
  const m: any = buildKarigarAnalysis(productionRegisters(REGS()), q({ group: 'mix', weeks: 8 }), NOW);
  assert.equal(m.all.pcs, 200);
  assert.deepEqual(m.all.levels, { easy: 160, mid: 0, hard: 40, none: 0 });
  assert.equal(m.all.easyPct, 80);
  assert.deepEqual(m.rows.map((r: any) => [r.name, r.pcs]), [['Ravi', 100], ['Pradeep', 100]]);   // a tie keeps the register order
});

test('detail of one karigar rides along on request', () => {
  const a: any = buildKarigarAnalysis(productionRegisters(REGS()), q({ group: 'karigar', weeks: 8, pick: 'Ravi' }), NOW);
  assert.equal(a.detail.made, 100); assert.equal(a.detail.value, 500); assert.deepEqual(a.detail.open.map((o: any) => [o.sku, o.pcs]), [['S1', 20]]);
  assert.deepEqual(a.detail.byArt.map((x: any) => [x.article, x.level]), [['Kurta · Plain', 'easy'], ['Pant · Plain', 'hard']]);
});

test('check: bad questions are refused in plain words', () => {
  for (const x of [[], 'x', { group: 'weekly' }, { metric: 'pcs' }, { weeks: 0 }, { weeks: 53 }, { group: 'daily', month: '2026-13' }, { group: 'daily', d1: '2026-01-01', d2: '2026-12-31' },
    { group: 'daily', d1: '2026-02-30', d2: '2026-03-01' }, { group: 'daily', d1: '2026-03-05', d2: '2026-03-01' }, { group: 'target', month: 'x' }, { sort: { k: 'nope' } }, { limit: 0 }, { dept: 'x'.repeat(300) }])
    assert.ok('error' in checkKaQuery(x, NOW), JSON.stringify(x));
  assert.ok(!('error' in checkKaQuery({ group: 'daily', d1: '2026-11-01', d2: '2026-11-05' }, NOW)));
  assert.ok(KA_MAX_DAYS === 93);
});

test('a study over its time budget is refused', () => {
  let t = 0; const clock = () => (t += 1000);
  assert.throws(() => buildKarigarAnalysis(productionRegisters(REGS()), q({ group: 'mix', weeks: 8 }), NOW, { budgetMs: 500, clock }), /took too long/);
});

/* ---- against the page's own functions, run as written ---- */
const APP = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const F = { dbr: join(APP, 'core/database-read.js'), last: join(APP, 'reports/last-week.js'), hr: join(APP, 'people-pay/finance-hr.js'), pa: join(APP, 'reports/production-karigar-analysis.js'),
  day: join(APP, 'reports/day-by-day-target.js'), cpp: join(APP, 'masters/cloth-per-piece.js') };
const havePage = Object.values(F).every(f => existsSync(f));
const slice = (src0: string, from: string, to: string) => { const src = src0.replace(/\r\n/g, '\n'); const i = src.indexOf(from); assert.ok(i >= 0, from); return src.slice(i, src.indexOf(to, i) + to.length); };
function pageCtx(regsIn: any) {
  const ctx: any = vm.createContext({ console, __now: NOW });
  vm.runInContext(`const RD = Date; Date = class extends RD { constructor(...a) { if (a.length === 0) super(__now); else super(...a); } static now() { return __now; } };
    let PT, PTG, PTE, HR, ATT;`, ctx);
  const rd = (f: string) => readFileSync(f, 'utf8');
  const dbr = rd(F.dbr), cpp = rd(F.cpp).replace(/\r\n/g, '\n');
  vm.runInContext(slice(dbr, 'function ptList(raw)', '\n}\n'), ctx);
  vm.runInContext(slice(dbr, 'function ptDtMs(s)', '\n}\n'), ctx);
  vm.runInContext(slice(dbr, 'const ptNum =', '\n'), ctx);
  vm.runInContext(slice(rd(F.last), 'const repWkIso =', '\n'), ctx);
  vm.runInContext(slice(rd(F.hr), 'const hrN =', '\n'), ctx);
  vm.runInContext(slice(rd(F.hr), 'function rateFor(', '\n}\n'), ctx);
  vm.runInContext(rd(F.pa), ctx);
  vm.runInContext(rd(F.day), ctx);
  vm.runInContext(cpp.slice(cpp.indexOf('const KA_METRICS'), cpp.indexOf('function renderKa()')), ctx);
  vm.runInContext(cpp.slice(cpp.indexOf('function kaDetail('), cpp.indexOf('function kaRenderDetail')), ctx);
  ctx.__fx = JSON.stringify(productionRegisters(regsIn));
  vm.runInContext(`const fx = JSON.parse(__fx); PT = { base: fx.base, cut: fx.cut }; PTG = { press: fx.press, mdb: [] }; PTE = { emp: fx.emp }; HR = { rate: fx.rate };
    ATT = { rows: fx.att }; PA.team = fx.team; KA.levels = fx.levels; KA.targets = fx.targets;`, ctx);
  return ctx;
}
const inPage = (ctx: any, expr: string) => JSON.parse(vm.runInContext(`JSON.stringify(${expr}, (k, v) => v instanceof Set ? [...v].sort() : v instanceof Map ? [...v] : v)`, ctx) ?? 'null');
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (k, x) => x instanceof Set ? [...x].sort() : x instanceof Map ? [...x] : x));

function compareAll(regsIn: any, label: string, keys: string[]) {
  const ctx = pageCtx(regsIn), c = new Ctx(productionRegisters(regsIn), NOW), J = JSON.stringify;
  for (const metric of ['recv', 'issued', 'value', 'days', 'perDay', 'rej']) for (const group of ['karigar', 'article', 'dept']) for (const weeks of [3, 8]) {
    const dept = group === 'karigar' && weeks === 3 ? 'Stitching' : '', qq = metric === 'recv' && weeks === 8 ? 'a' : '';
    assert.deepEqual(plain(kaTable(c, metric, group, weeks, dept, qq)), inPage(ctx, `kaTable(${J(metric)}, ${J(group)}, ${weeks}, ${J(dept)}, ${J(qq)})`), `${label} table ${metric} ${group} ${weeks}`);
  }
  for (const ym of ['2026-11', '2026-10', { d1: '2026-11-02', d2: '2026-11-20' }]) for (const [dept, qq] of [['', ''], ['Stitching', 'a']] as const)
    assert.deepEqual(plain(kaDaily(c, ym as any, dept, qq)), inPage(ctx, `kaDaily(${J(ym)}, ${J(dept)}, ${J(qq)})`), `${label} daily ${J(ym)}`);
  for (const ym of ['2026-11', '2026-10', '2026-12']) for (const [dept, qq] of [['', ''], ['Stitching', 'r']] as const) {
    const mine = kaTargetRows(c, ym, dept, qq), page = inPage(ctx, `kaTargetRows(${J(ym)}, ${J(dept)}, ${J(qq)}, ${NOW})`);
    assert.deepEqual(plain(mine), page, `${label} target ${ym}`);
  }
  for (const weeks of [4, 8, 26]) for (const sort of [{ k: 'pcs', dir: -1 }, { k: 'name', dir: 1 }, { k: 'hardPct', dir: -1 }, { k: 'avgRate', dir: 1 }, { k: 'type:Kurta', dir: -1 }]) {
    vm.runInContext(`KA.mixSort = ${J(sort)};`, ctx);
    assert.deepEqual(plain(kaMix(c, weeks, weeks === 4 ? 'Stitching' : '', weeks === 8 ? 'a' : '', sort)), inPage(ctx, `kaMix(${weeks}, ${J(weeks === 4 ? 'Stitching' : '')}, ${J(weeks === 8 ? 'a' : '')})`), `${label} mix ${weeks} ${J(sort)}`);
  }
  for (const k of keys) for (const weeks of [4, 8])
    assert.deepEqual(plain(kaDetail(c, k, weeks)), (() => { const p = inPage(ctx, `kaDetail(${J(k)}, ${weeks})`);
      // the page keeps the article as [label, {pcs, value, t, s}]; the read gives the level beside it instead
      p.byArt = p.byArt.map(([article, v]: any[]) => ({ article, pcs: v.pcs, value: v.value, rate: v.pcs ? v.value / v.pcs : 0,
        level: vm.runInContext(`kaLevelOf(${J(v.t)}, ${J(v.s)})`, ctx) })); return p; })(), `${label} detail ${k} ${weeks}`);
}

test('equals the page on the hand-checked factory', { skip: !havePage && 'page source not beside the backend' }, () => { compareAll(REGS(), 'fixed', ['ravi', 'pradeep', 'nobody']); });

test('equals the page on many random factories', { skip: !havePage && 'page source not beside the backend' }, () => {
  let seed = 31337;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const names = ['Ravi', 'Meena', 'pradeep', 'Old Hand', 'Sal', 'Kiran  ', 'Vikas Mahawar', 'Prakash'], depts = ['Stitching', 'Press', 'Stitching', 'Cutting', ''], types = ['Company Contractor', 'External Contractor', 'Company Role', 'Staff'];
  const fmt = (ms: number) => { const d = new Date(ms + 5.5 * 3600_000), p = (n: number) => String(n).padStart(2, '0'); return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };
  const rdate = (back = 60) => { const k = rnd(20); return k === 0 ? '' : k === 1 ? 'x' : fmt(NOW - rnd(back) * 864e5 + rnd(86400) * 1000 + (rnd(10) === 0 ? 5 * 864e5 : 0)); };
  const arts = ['Kurta', 'Pant', 'Top', ''], subs = ['Plain', 'Printed', ''], sizes = ['M', 'L', 'XL', ''];
  for (let round = 0; round < 40; round++) {
    const emp = Array.from({ length: 3 + rnd(8) }, () => [types[rnd(types.length)], names[rnd(names.length)], depts[rnd(depts.length)], '']);
    const rate = Array.from({ length: rnd(10) }, () => [arts[rnd(arts.length)], subs[rnd(subs.length)], sizes[rnd(sizes.length)], types[rnd(types.length)], ['5', '4.5', 'x', 7][rnd(4)], '0']);
    const base = Array.from({ length: rnd(80) }, (_, i) => ({ id: 'b' + i, empName: names[rnd(names.length)], empType: rnd(3) ? types[rnd(types.length)] : undefined, sku: 'S' + rnd(5), orderNo: 'O' + rnd(3),
      articleType: arts[rnd(arts.length)], articleSubtype: subs[rnd(subs.length)], size: sizes[rnd(sizes.length)], issueDate: rdate(), issuePieces: [10, 25, '40', 'z', 0][rnd(5)],
      receivingDate: rnd(3) ? rdate(40) : '', receivedPieces: [0, 5, 12, '30', 'q', -2][rnd(6)], rejectionPieces: [0, 1, 2, ''][rnd(4)], pendingPieces: [0, 4, 9][rnd(3)], frozen: rnd(8) === 0 }));
    const levels: any = {}; for (const a of arts) for (const s of subs) if (rnd(2)) levels[(a.trim().toLowerCase() + '__' + s.trim().toLowerCase())] = rnd(2) ? { level: ['easy', 'mid', 'hard', 'bogus'][rnd(4)] } : ['easy', 'hard'][rnd(2)];
    const team: any = {}; if (rnd(2)) team[names[rnd(names.length)]!.trim().toLowerCase()] = { sizes: [{ n: 1 + rnd(20), from: '2026-10-' + String(1 + rnd(28)).padStart(2, '0') }, { n: 3, from: '2026-11-10' }] };
    const targets = rnd(4) ? { perPerson: [0, 10000, 30000][rnd(3)], by: rnd(2) ? { [names[rnd(names.length)]!.trim().toLowerCase()]: [0, 5000, '8000', 'x', ''][rnd(5)] } : {} } : null;
    const regs = { pt_empList: emp, pt_rateList: rate, pt_baseData: Object.fromEntries(base.map(b => [b.id, b])), pt_cuttingData: {}, pt_pressInventory: {}, pt_attend: {}, pt_teamSize: team, pt_articleLevel: levels, pt_kaTargets: targets };
    compareAll(regs, 'round ' + round, [names[rnd(names.length)]!.trim().toLowerCase(), 'ravi']);
  }
});

/* ---- the whole read ---- */
const make = (o: { regs?: any; failed?: string[]; t?: () => number; budgetMs?: number } = {}) => {
  const cache = cacheOf(o.regs ?? REGS(), { failed: o.failed });
  return { cache, svc: new KarigarAnalysisService({ cache, now: o.t || (() => NOW), budgetMs: o.budgetMs }) };
};

test('service: answers every view, pages the rows, never throws', async () => {
  const { svc } = make();
  for (const group of ['karigar', 'article', 'dept', 'daily', 'target', 'mix']) { const a: any = await svc.query({ group, weeks: 4 }); assert.equal(a.ok, true, group); assert.ok(a.total >= 1, group); }
  const p: any = await svc.query({ group: 'karigar', limit: 1, offset: 1 });
  assert.equal(p.rows.length, 1); assert.equal(p.offset, 1);
  assert.equal(((await svc.query({ group: 'nope' })) as any).ok, false);
  assert.equal(((await svc.query(7)) as any).ok, false);
});

test('service: a failed read is refused (never an older copy), a copy under 30 s is reused, a broken register and a slow study are refused', async () => {
  let t = NOW;
  const { svc, cache } = make({ t: () => t });
  await svc.query({}); await svc.query({});
  assert.equal(cache.calls, 1);
  cache.failed = ['pt_baseData']; t += 31_000;
  const bad: any = await svc.query({});
  assert.equal(bad.ok, false); assert.match(bad.error, /pt_baseData/);
  assert.equal(((await new KarigarAnalysisService({ cache: cacheOf(REGS(), { complete: false }), now: () => NOW }).query({})) as any).ok, false);
  const regs = REGS(); regs.pt_rateList = 'oops';
  assert.match(((await make({ regs }).svc.query({})) as any).error, /pt_rateList cannot be read/);
  const slow: any = await make({ budgetMs: -1 }).svc.query({ group: 'mix' });
  assert.equal(slow.ok, false); assert.match(slow.error, /Too slow/);
});
