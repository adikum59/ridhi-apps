process.env.TZ = 'Asia/Kolkata';          // the page cuts days in the browser's zone; the people are in India

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { ReportsWeeklyService, reportsWeeklyPaths, checkReportsWeeklyQuery, buildReportsWeekly, assertClean, MAX_LIMIT } from '../src/erp/reads/reports-weekly.ts';
import { repRegisters, repWow, repByWeek, repByWindow, repLive, repManpower, repGap, repWeekly, repQcUnits, repRecvDated, repAt, repBrand, repPack, repInhouse,
  repWeekStart, repWkIso, repIsInsert, mdbOf } from '../src/erp/rules-biz/reports-weekly-rules.ts';

const NOW = Date.UTC(2026, 10, 18, 6, 30);               // Wed 18 Nov 2026, 12:00 India time
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};

/* Hand-checked factory. Weeks are Sunday to Saturday: 1, 8, 15 Nov 2026 are Sundays.
 * Press: Kurta A1 (pack of 2) 100 pcs on Wed 4 Nov = 100 production / 50 customer in week 2026-11-01; Napkin D1 40 on 4 Nov; Tablecloth C1 20 on Tue 10 Nov;
 * a pillow insert (B1) and a legacy row are left out.
 * QC passed: Ravi 50 Kurta on Tue 17 Nov; Pradeep (contractor) 30 on 17 Nov; pillow insert 10 (apart); a check naming nobody on Tue 10 Nov for 20 pieces of O1/A1,
 * which only Ravi brought back, so Ravi gets the 20 (shared). */
const REGS = (): any => ({
  pt_masterDB: { a: { sku: 'A1', articleType: 'Kurta', brand: 'Acme', packOf: '2 pcs', cuttingRequired: 'yes' }, b: { sku: 'B1', articleType: 'Pillow Insert', brand: 'Acme' },
    c: { sku: 'C1', articleType: 'Tablecloth', brand: 'Beta', cuttingRequired: 'no' }, d: { sku: 'D1', articleType: 'Napkin', brand: 'Beta', cuttingRequired: 'no' } },
  pt_pressInventory: {
    p1: { id: 'p1', sku: 'A1', pieces: '100', entryDate: '04/11/2026, 10:00' }, p2: { id: 'p2', sku: 'B1', pieces: 30, entryDate: '02/11/2026, 10:00' },
    p3: { id: 'p3', sku: 'C1', pieces: 20, entryDate: '10/11/2026, 09:00' }, p4: { id: 'p4', sku: 'D1', pieces: 40, entryDate: '04/11/2026, 11:00' },
    p5: { id: 'p5', sku: 'A1', pieces: 500, entryDate: '04/11/2026, 11:00', legacy: true },
  },
  pt_baseData: { b1: { id: 'b1', empName: 'Ravi', sku: 'A1', orderNo: 'O1', issueDate: '12/11/2026, 10:00', issuePieces: 100, receivedPieces: 60, receivingDate: '17/11/2026, 12:00' } },
  pt_qcChecks: {
    c1: { id: 'c1', sku: 'A1', date: '17/11/2026, 10:00', ok: 50, karigar: 'Ravi', checked: 55, rejected: 5 },
    c2: { id: 'c2', sku: 'A1', date: '10/11/2026, 10:00', ok: 20, karigar: '', orderNo: 'O1' },
    c3: { id: 'c3', sku: 'B1', date: '17/11/2026, 10:00', ok: 10, karigar: 'Ravi' },
    c4: { id: 'c4', sku: 'A1', date: '17/11/2026, 11:00', ok: 30, karigar: 'Pradeep' },
  },
  pt_cuttingData: { k1: { id: 'k1', sku: 'A1', pieces: 80, cutDate: '16/11/2026, 09:00' } },
  pt_contractorHeads: { '2026-11-15': { pradeep: 12 } },
});
const q = (o: any, now = NOW) => (checkReportsWeeklyQuery(o, now) as any).q;
const R0 = () => repRegisters(REGS());

test('paths: every register the screen needs', () => {
  for (const p of ['pt_pressInventory', 'pt_baseData', 'pt_baseDone', 'pt_masterDB', 'pt_qcChecks', 'pt_cuttingData', 'pt_contractorHeads']) assert.ok(reportsWeeklyPaths.includes(p), p);
});

test('weekly: hand-checked weeks, packs, in-house twin, totals', () => {
  const a: any = buildReportsWeekly(R0(), q({ view: 'weekly', month: '2026-11' }), NOW);
  assert.deepEqual(a.weeks, ['2026-11-01', '2026-11-08']);
  assert.deepEqual(a.byWeek['2026-11-01'].Kurta, { cust: 50, prod: 100 });
  assert.deepEqual(a.arts, ['Kurta', 'Napkin', 'Tablecloth']);          // pillow insert and the legacy row are out
  assert.deepEqual(a.totals.grand, { cust: 110, prod: 160 });
  const ih: any = buildReportsWeekly(R0(), q({ view: 'weekly', month: '2026-11', inhouse: true }), NOW);
  assert.deepEqual(ih.arts, ['Kurta', 'Tablecloth']);                     // the napkin needs no cutting, the tablecloth counts in anyway
  const b: any = buildReportsWeekly(R0(), q({ view: 'weekly', month: '2026-11', brand: 'Beta' }), NOW);
  assert.deepEqual(b.arts, ['Napkin', 'Tablecloth']);
  assert.deepEqual((buildReportsWeekly(R0(), q({ view: 'weekly', month: '2026-10' }), NOW) as any).weeks, []);
});

test('week on week: hand-checked, QC passed by default', () => {
  const a: any = buildReportsWeekly(R0(), q({ view: 'wow', week: '2026-11-15', span: 2 }), NOW);
  assert.deepEqual(a.weeks, ['2026-11-08', '2026-11-15']); assert.equal(a.prevWeek, '2026-11-08');
  assert.deepEqual(a.rows, [{ art: 'Kurta', cust: 40, prod: 80, prevProd: 20, prevCust: 10, delta: 60, pct: 300, hist: [20, 80] }]);
  const n: any = buildReportsWeekly(R0(), q({ view: 'wow', week: '2026-11-08', span: 2 }), NOW);
  assert.equal(n.rows[0].pct, null);                                    // the week before made nothing: "new", no percentage
  const r: any = buildReportsWeekly(R0(), q({ view: 'wow', week: '2026-11-15', span: 1, source: 'recv' }), NOW);
  assert.deepEqual(r.rows.map((x: any) => [x.art, x.prod, x.cust]), [['Kurta', 60, 30]]);   // Job Work receipt of 17 Nov
  assert.equal(r.undatedPieces, 0);
});

test('manpower and gap, hand-checked', () => {
  const m: any = buildReportsWeekly(R0(), q({ view: 'manpower', week: '2026-11-15' }), NOW);
  assert.deepEqual([m.insert, m.unknown, m.people, m.inPcs, m.avg, m.days], [10, 0, 1, 50, 50, 6]);
  assert.deepEqual(m.karigars, [['Ravi', 50]]);
  assert.deepEqual(m.contractors, [{ name: 'Pradeep', pcs: 30, heads: 12, perDayPeople: 2, per: 15, perDay: 2.5 }]);
  const m2: any = buildReportsWeekly(R0(), q({ view: 'manpower', week: '2026-11-08' }), NOW);
  assert.deepEqual([m2.karigars, m2.shared], [[['Ravi', 20]], 20]);     // the check naming nobody went to the karigar who brought it back
  const g: any = buildReportsWeekly(R0(), q({ view: 'gap', week: '2026-11-15' }), NOW);
  // Mon 16, Tue 17, Wed 18 gone by Wed noon (the week's Sunday and the days to come are not counted)
  assert.deepEqual([g.days, g.karigars, g.made, g.perDay, g.possible, g.short], [3, 1, 50, 50, 150, 100]);
  assert.deepEqual([g.issued, g.held, g.cut], [0, 100, 80]);           // the 100 issued on 12 Nov were still out when the week began
});

test('live: this week so far against the same stretch of last week', () => {
  const a: any = buildReportsWeekly(R0(), q({ view: 'live' }), NOW);
  assert.equal(a.days, 4);                                              // Sunday is day 1; Wednesday noon is day 4
  assert.deepEqual(a.rows.map((x: any) => [x.art, x.qc, x.prevQc]), [['Kurta', 80, 20]]);   // last week's same stretch (Sunday to Wednesday noon) holds the 20 passed on 10 Nov
});

test('skus, brands, receipts, qc units', () => {
  const s: any = buildReportsWeekly(R0(), q({ view: 'skus', skus: ['a1', ' C1 ', 'zz'] }), NOW);
  assert.deepEqual(s.rows.map((x: any) => [x.inMaster, x.brand, x.article, x.pack, x.inhouse]),
    [[true, 'Acme', 'Kurta', 2, true], [true, 'Beta', 'Tablecloth', 1, true], [false, '', '(unknown)', 1, true]]);
  assert.deepEqual((buildReportsWeekly(R0(), q({ view: 'brands' }), NOW) as any).brands, ['Acme', 'Beta']);
  const r: any = buildReportsWeekly(R0(), q({ view: 'receipts' }), NOW);
  assert.deepEqual([r.total, r.undatedRows], [1, 0]); assert.equal(r.rows[0].parts[0].pcs, 60);
  const u: any = buildReportsWeekly(R0(), q({ view: 'qcunits' }), NOW);
  assert.equal(u.total, 4); assert.equal(u.rows.find((x: any) => x.shared).who, 'Ravi');
});

test('check: bad questions are refused in plain words, page views not ported are named', () => {
  for (const x of [[], 'x', { view: 'nope' }, { view: 'weekly' }, { view: 'weekly', month: '2026-13' }, { view: 'wow', week: '2026-02-30' }, { view: 'wow', week: 'x' },
    { view: 'wow', span: 0 }, { view: 'wow', span: 13 }, { view: 'window' }, { view: 'window', from: '2026-11-05', to: '2026-11-01' }, { view: 'window', from: '2020-01-01', to: '2026-11-01' },
    { view: 'live', source: 'x' }, { view: 'live', inhouse: 'yes' }, { view: 'live', brand: 'x'.repeat(300) }, { view: 'skus' }, { view: 'skus', skus: ['x'.repeat(200)] },
    { view: 'qcunits', limit: 0 }, { view: 'qcunits', limit: MAX_LIMIT + 1 }, { view: 'qcunits', offset: -1 }])
    assert.ok('error' in checkReportsWeeklyQuery(x, NOW), JSON.stringify(x));
  for (const v of ['fgval', 'qa', 'charts', 'csv']) assert.match((checkReportsWeeklyQuery({ view: v }, NOW) as any).error, /./);
  assert.ok(!('error' in checkReportsWeeklyQuery({ view: 'window', from: '2026-11-02', to: '2026-11-08' }, NOW)));
  assert.equal(q({ view: 'wow' }).week, '2026-11-08');                  // the last FINISHED week, as the page's repLastFullWeek
});

/* ---- against the page's own functions, run as written ---- */
const APP = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const F = { dbr: join(APP, 'core/database-read.js'), gates: join(APP, 'core/gates.js'), look: join(APP, 'core/lookups.js'), rep: join(APP, 'reports/reports.js'),
  last: join(APP, 'reports/last-week.js'), charts: join(APP, 'reports/charts.js') };
const havePage = Object.values(F).every(f => existsSync(f));
const slice = (src0: string, from: string, to: string) => { const src = src0.replace(/\r\n/g, '\n'); const i = src.indexOf(from); assert.ok(i >= 0, from); return src.slice(i, src.indexOf(to, i) + to.length); };
function pageCtx(R: any) {
  const ctx: any = vm.createContext({ console, __now: NOW });
  vm.runInContext(`const RD = Date; Date = class extends RD { constructor(...a) { if (a.length === 0) super(__now); else super(...a); } static now() { return __now; } };
    let PT, PTG, QC;`, ctx);
  const rd = (f: string) => readFileSync(f, 'utf8');
  const dbr = rd(F.dbr);
  vm.runInContext(slice(dbr, 'function ptList(raw)', '\n}\n'), ctx);
  vm.runInContext(slice(dbr, 'function ptDtMs(s)', '\n}\n'), ctx);
  vm.runInContext(slice(dbr, 'const ptNum =', '\n'), ctx);
  vm.runInContext(slice(rd(F.gates), 'const obUC =', '\n'), ctx);
  vm.runInContext(slice(rd(F.look), 'let MDB_IX =', 'const mdbOf = sku => mdbIndex().get(obUC(sku));'), ctx);
  vm.runInContext(rd(F.rep), ctx);
  vm.runInContext(rd(F.last), ctx);
  vm.runInContext(slice(rd(F.charts), 'function qaApart(r)', '\n}\n'), ctx);
  ctx.__fx = JSON.stringify({ mdb: R.mdb, base: R.base, cut: R.cut, press: R.press, qc: R.qc, heads: R.heads });
  vm.runInContext(`const fx = JSON.parse(__fx); PT = { base: fx.base, cut: fx.cut }; PTG = { press: fx.press, mdb: fx.mdb, qc: [] }; QC = { checks: fx.qc }; REP_HEADS = fx.heads;`, ctx);
  return ctx;
}
const inPage = (ctx: any, expr: string) => JSON.parse(vm.runInContext(`JSON.stringify(${expr})`, ctx) ?? 'null');
const plain = (v: unknown) => JSON.parse(JSON.stringify(v) ?? 'null');
const J = JSON.stringify;

function compareAll(regsIn: any, label: string) {
  const R = repRegisters(regsIn), ctx = pageCtx(R);
  const NOWS = [NOW, Date.UTC(2026, 10, 14, 19, 0), Date.UTC(2026, 10, 21, 18, 0), Date.UTC(2026, 11, 2, 3, 0)];   // a Sunday 00:30, a Saturday 23:30, ...
  const weeks = ['2026-10-25', '2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-04'];
  for (const brand of ['', 'Acme', 'Beta']) {
    for (const inh of [false, true]) {
      for (const [y, m] of [[2026, 11], [2026, 10], [2026, 12]]) assert.deepEqual(plain(repWeekly(R, y!, m!, brand, inh)), inPage(ctx, `repWeekly(${y}, ${m}, ${J(brand)}, ${inh})`), `${label} weekly ${y}-${m} ${brand} ${inh}`);
      for (const src of ['qc', 'recv'] as const) {
        vm.runInContext(`REP_SRC = ${J(src)};`, ctx);
        const bw = repByWeek(R, brand, inh, src);
        assert.deepEqual(plain(bw.byWeek), inPage(ctx, `repByWeek(${J(brand)}, ${inh})`), `${label} byWeek ${src} ${brand} ${inh}`);
        assert.equal(bw.undated, inPage(ctx, 'REP_UNDATED'), `${label} undated ${src}`);
        for (const [week, span] of [['2026-11-15', 4], ['2026-11-08', 2], ['2026-11-22', 6], ['2026-11-04', 1]] as const) {
          const mine: any = { ...repWow(R, week, brand, inh, span, src) }; delete mine.undated;
          const page = inPage(ctx, `repWow(${J(week)}, ${J(brand)}, ${inh}, ${span})`); delete page.byWeek;
          assert.deepEqual(plain(mine), page, `${label} wow ${week} ${src} ${brand} ${inh}`);
        }
        for (const [a, b] of [[Date.UTC(2026, 10, 1, 18, 30), Date.UTC(2026, 10, 8, 18, 30)], [Date.UTC(2026, 9, 1), NOW], [NOW, NOW + 3 * 864e5]])
          assert.deepEqual(plain(repByWindow(R, brand, inh, a!, b!, src)), inPage(ctx, `repByWindow(${J(brand)}, ${inh}, ${a}, ${b}, ${J(src)})`), `${label} window ${src}`);
      }
      vm.runInContext(`REP_SRC = 'qc';`, ctx);
      for (const now of NOWS) { ctx.__now = now;
        assert.deepEqual(plain(repLive(R, brand, inh, now)), inPage(ctx, `repLive(${J(brand)}, ${inh})`), `${label} live ${now} ${brand} ${inh}`); }
    }
    for (const now of NOWS) { ctx.__now = now;
      for (const week of weeks) for (const src of ['qc', 'recv'] as const) {
        assert.deepEqual(plain(repManpower(R, week, brand, src)), inPage(ctx, `repManpower(${J(week)}, ${J(brand)}, ${J(src)})`), `${label} manpower ${week} ${src} ${brand}`);
        assert.deepEqual(plain(repGap(R, week, brand, now, src)), inPage(ctx, `repGap(${J(week)}, ${J(brand)}, ${J(src)})`), `${label} gap ${week} ${src} ${brand} ${now}`);
      }
    }
    ctx.__now = NOW;
    assert.deepEqual(plain(R.base.map((r: any) => repUndatedIds(R, r, brand)).filter(Boolean)), inPage(ctx, `repUndatedRows(${J(brand)}).map(r => r.id)`), `${label} undated rows ${brand}`);
  }
  assert.deepEqual(plain(repQcUnits(R)), inPage(ctx, 'repQcUnits()'), `${label} qc units`);
  R.base.forEach((r: any, i: number) => assert.deepEqual(plain(repRecvDated(r)), inPage(ctx, `repRecvDated(PT.base[${i}])`), `${label} recvDated ${i}`));
  for (const s of ['A1', 'a1 ', 'B1', 'C1', 'D1', 'E1', '', 'X9']) {
    assert.deepEqual([repAt(R, s), repAt(R, s, ' fb '), repBrand(R, s), repPack(R, s), repInhouse(R, s)],
      inPage(ctx, `[repAt(${J(s)}), repAt(${J(s)}, ' fb '), repBrand(${J(s)}), repPack(${J(s)}), repInhouse(${J(s)})]`), `${label} sku ${s}`);
  }
}
/** The id of a base row repUndatedRows would list (a part with no date, not an insert, brand matches); undefined otherwise. */
function repUndatedIds(R: any, r: any, brand: string): string | undefined {
  if (!r) return undefined;
  const parts = repRecvDated(r).map(({ ms, pcs }) => ({ ms, pcs }));
  return parts.some(x => !x.ms) && !repIsInsert(R, r) && (!brand || repBrand(R, r.sku) === brand) ? r.id : undefined;
}

test('equals the page on the hand-checked factory', { skip: !havePage && 'page source not beside the backend' }, () => { compareAll(REGS(), 'fixed'); });

test('equals the page on many random factories', { skip: !havePage && 'page source not beside the backend' }, () => {
  let seed = 4242;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const pick = <T,>(a: T[]): T => a[rnd(a.length)]!;
  const fmt = (ms: number) => { const d = new Date(ms + 5.5 * 3600_000), p = (n: number) => String(n).padStart(2, '0'); return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };
  const iso = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 16);
  const rdate = (back = 50) => { const k = rnd(24); if (k === 0) return ''; if (k === 1) return 'x'; const ms = NOW - rnd(back) * 864e5 + rnd(86400) * 1000 + (rnd(8) === 0 ? 9 * 864e5 : 0); return k === 2 ? iso(ms) : fmt(ms); };
  const skus = ['A1', 'B1', 'C1', 'D1', 'E1', 'F1', 'ghost'], names = ['Ravi', 'Meena', 'Pradeep ', 'PRADEEP', 'Old Hand', '', 'Kiran'];
  const arts = ['Kurta', 'Pillow Insert', 'Tablecloth', 'Napkin', 'Table Runner', 'Embroidered Napkin', 'Border Napkin', ''], subs = ['', 'Ruffle', 'Plain', 'Piping'];
  for (let round = 0; round < 40; round++) {
    const mdb = skus.slice(0, 4 + rnd(3)).flatMap(s => Array.from({ length: 1 + (rnd(8) === 0 ? 1 : 0) }, () => ({ sku: rnd(10) === 0 ? s.toLowerCase() + ' ' : s, articleType: pick(arts), subtype: pick(subs), brand: pick(['Acme', 'Beta', ' Acme ', '']),
      packOf: pick(['', '2', 'Pack of 4', 'x', '0', 3, '12 pcs']), cuttingRequired: pick([true, false, 'yes', 'no', undefined]), isCustom: pick([true, false, 'Y', undefined]) })));
    const base = Array.from({ length: rnd(50) }, (_, i) => {
      const nr = rnd(4), recs = rnd(3);
      const receipts = recs === 0 ? undefined : recs === 1 ? Array.from({ length: nr }, () => ({ at: rdate(), qty: pick([5, 10, '7', 'q', 0, -3]) }))
        : Object.fromEntries(Array.from({ length: nr }, (_, k) => ['r' + k, { at: rdate(), qty: pick([5, 10, 20]) }]));
      return { id: 'b' + i, empName: pick(names), sku: pick(skus), orderNo: 'O' + rnd(3), articleType: pick(arts), articleSubtype: pick(subs), issueDate: rdate(), issuePieces: pick([10, 25, '40', 'z', 0]),
        receivedPieces: pick([0, 5, 12, '30', 'q', -2, 40]), receivingDate: rnd(3) ? rdate(30) : '', receipts };
    });
    const press = Array.from({ length: rnd(40) }, (_, i) => ({ id: 'p' + i, sku: pick(skus), articleType: pick(arts), pieces: pick([10, '25', 'z', 0, '40 pcs', -5]), entryDate: rdate(80), legacy: rnd(10) === 0 ? true : undefined }));
    const qc = Array.from({ length: rnd(70) }, (_, i) => ({ id: 'c' + i, sku: pick(skus), articleType: pick(arts), subtype: pick(subs), date: rdate(), ok: pick([0, 5, 12, '30', 'q', -4, 17, 9]), checked: pick([5, 10, '']), rejected: pick([0, 1]), forAlteration: pick([0, 2]),
      karigar: pick(names), orderNo: pick(['', 'O0', 'O1', 'O2']), baseId: rnd(3) === 0 && base.length ? 'b' + rnd(base.length) : undefined }));
    const cut = Array.from({ length: rnd(20) }, (_, i) => ({ id: 'k' + i, sku: pick(skus), articleType: pick(arts), pieces: pick([10, 20, 'x']), cutDate: rdate() }));
    const heads: any = rnd(4) ? { _settings: rnd(2) ? { perday: pick([40, '60', 'x', 0]) } : undefined } : null;
    if (heads) for (const w of ['2026-11-01', '2026-11-08', '2026-11-15']) if (rnd(2)) heads[w] = { _days: pick([5, 6, '4', 'x', 0, 7, 2.5]), pradeep: pick([10, '12', 'x']), old_hand: pick([4, 5]) };
    const regs = { pt_masterDB: Object.fromEntries(mdb.map((m, i) => ['m' + i, m])), pt_baseData: Object.fromEntries(base.map(b => [b.id, b])), pt_pressInventory: press, pt_qcChecks: Object.fromEntries(qc.map(c => [c.id, c])),
      pt_cuttingData: cut, pt_contractorHeads: heads };
    compareAll(regs, 'round ' + round);
  }
});

/* ---- the whole read ---- */
const make = (o: { regs?: any; failed?: string[]; t?: () => number; budgetMs?: number; clock?: () => number } = {}) => {
  const cache = cacheOf(o.regs ?? REGS(), { failed: o.failed });
  return { cache, svc: new ReportsWeeklyService({ cache, now: o.t || (() => NOW), budgetMs: o.budgetMs, clock: o.clock }) };
};

test('service: answers every view, pages the rows, never throws', async () => {
  const { svc } = make();
  const asks: any[] = [{ view: 'weekly', month: '2026-11' }, { view: 'wow' }, { view: 'window', from: '2026-11-02', to: '2026-11-08' }, { view: 'live' }, { view: 'manpower', week: '2026-11-15' },
    { view: 'gap', week: '2026-11-15' }, { view: 'qcunits' }, { view: 'receipts' }, { view: 'skus', skus: ['A1'] }, { view: 'brands' }];
  for (const x of asks) { const a: any = await svc.query(x); assert.equal(a.ok, true, x.view + ' ' + a.error); assert.equal(a.view, x.view); }
  const w: any = await svc.query({ view: 'window', from: '2026-11-15', to: '2026-11-21' });
  assert.equal(w.byArt.Kurta.prod, 80); assert.equal(w.byArt.Kurta.cust, 40);
  const p: any = await svc.query({ view: 'qcunits', limit: 1, offset: 1 });
  assert.equal(p.rows.length, 1); assert.equal(p.offset, 1); assert.equal(p.total, 4);
  assert.equal(((await svc.query({ view: 'nope' })) as any).ok, false);
  assert.equal(((await svc.query({ view: 'fgval' })) as any).ok, false);
  assert.equal(((await svc.query(7)) as any).ok, false);
});

test('service: a failed read is refused (never an older copy), a copy under 30 s is reused, completed job work is merged', async () => {
  let t = NOW;
  const regs = REGS(); regs.pt_baseDone = { '2026-11-10': { d1: { id: 'd1', empName: 'Kiran', sku: 'A1', receivedPieces: 8, receivingDate: '10/11/2026, 10:00' } } };
  const { svc, cache } = make({ t: () => t, regs });
  const a: any = await svc.query({ view: 'receipts' }); await svc.query({ view: 'brands' });
  assert.equal(cache.calls, 1); assert.equal(a.total, 2);
  cache.failed = ['pt_baseData']; t += 31_000;
  const bad: any = await svc.query({ view: 'brands' });
  assert.equal(bad.ok, false); assert.match(bad.error, /pt_baseData/);
  assert.equal(((await new ReportsWeeklyService({ cache: cacheOf(REGS(), { complete: false }), now: () => NOW }).query({ view: 'brands' })) as any).ok, false);
  const broken = REGS(); broken.pt_qcChecks = 'oops';
  assert.match(((await make({ regs: broken }).svc.query({ view: 'brands' })) as any).error, /pt_qcChecks cannot be read/);
  const brokenHeads = REGS(); brokenHeads.pt_contractorHeads = 'oops';
  assert.match(((await make({ regs: brokenHeads }).svc.query({ view: 'brands' })) as any).error, /pt_contractorHeads cannot be read/);
});

test('service: a slow study is refused; a figure that is not a number is refused', async () => {
  let c = 0; const slow: any = await make({ budgetMs: 100, clock: () => (c += 1000) }).svc.query({ view: 'gap', week: '2026-11-15' });
  assert.equal(slow.ok, false); assert.match(slow.error, /Too slow/);
  for (const bad of [{ a: NaN }, { a: [1, Infinity] }, { a: { b: () => 1 } }]) assert.throws(() => assertClean(bad, 'x'), /not a number/);
  assert.doesNotThrow(() => assertClean({ a: [1, null, 'x', { b: 2 }] }, 'x'));
  // DIFFERENCE from the page: its plain {} maps break for an article named like an Object method; here it is just an article
  const regs = REGS(); regs.pt_masterDB.z = { sku: 'Z1', articleType: 'constructor', brand: 'Acme' };
  regs.pt_qcChecks.c9 = { id: 'c9', sku: 'Z1', date: '17/11/2026, 10:00', ok: 5, karigar: 'Ravi' };
  const ok: any = await make({ regs }).svc.query({ view: 'wow', week: '2026-11-15' });
  assert.equal(ok.ok, true); assert.deepEqual(ok.rows.map((r: any) => [r.art, r.prod]), [['Kurta', 80], ['constructor', 5]]);
  assert.equal((Object as any).prod, undefined);
});

test('weeks: the page picks the Sunday; mdbOf takes the first row for a SKU', () => {
  const R = R0();
  assert.equal(repWkIso(repWeekStart(Date.UTC(2026, 10, 14, 19, 0))), '2026-11-15');   // Sat 14 Nov 19:00 UTC = Sun 15 Nov 00:30 India
  assert.equal(mdbOf(R, ' a1 ')!.articleType, 'Kurta');
});
