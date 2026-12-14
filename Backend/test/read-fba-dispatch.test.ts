import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import {
  checkFbaQuery, snapshotFrom, buildFbaDispatch, FbaDispatchService, fbaDispatchPaths, MAX_LIMIT, MAX_FBA_ROWS, type FbaQuery,
} from '../src/erp/reads/fba-dispatch.ts';
import {
  fbaState, fbaStale, fapDayOf, ageOf, accountOf, makeCtx, fbaAll, fbaRows, fblAllotted, fblShowing, articles, articleLanes, columnsOf, ageChips,
  accountChips, searchNote, waitingLists, recentlyShipped, packable, shippable, lanesOf, kpis, brandList, ptList, pdIso, type Filters,
} from '../src/erp/rules-biz/fba-dispatch.ts';

/* 12 Dec 2026, 11:30 in India */
const NOW = Date.UTC(2026, 11, 12, 6, 0, 0);
const DAY = 864e5;
const iso = (daysAgo: number, hh = 6) => new Date(Date.UTC(2026, 11, 12, hh, 0, 0) - daysAgo * DAY).toISOString();
const Q = (o: Partial<FbaQuery> = {}): FbaQuery => ({ status: '', q: '', d1: '', d2: '', brand: '', account: '', age: '', extended: true, view: 'dispatch', open: [], offset: 0, limit: MAX_LIMIT, ...o });
const F = (o: Partial<Filters> = {}): Filters => ({ status: '', q: '', d1: '', d2: '', brand: '', account: '', age: '', extended: true, ...o });

/* ---------- a small ledger, hand-checked ---------- */
const MASTER = {
  m1: { sku: 'S1', brand: 'CPC', articleType: 'Cushion', subtype: 'Velvet', color: 'Red', size: '16x16' },
  m2: { sku: 'S2', brand: 'SP', articleType: 'Cushion', subtype: 'Cotton', color: 'Blue', size: '18x18' },
  m3: { sku: 'S1', brand: 'DUP', color: 'Never' },     // second row of the same SKU: the first wins
};
const SALES = { a: { _id: 'AMZ-261101-AIR', shipMode: '' }, b: { _id: 'AMZ-261102', shipMode: 'sea' }, c: { _id: 'EXT-9' } };
const LEDGER: Record<string, any> = {
  d1: { _id: 'd1', txnType: 'FBA', sku: 's1', qty: 10, issuedFor: 'Ridhi FBA', createdAt: iso(1), date: '11/12/2026', createdBy: 'a@x', orders: [{ orderNo: 'amz-261101-air', qty: 4 }] },                       // waiting; 4 AIR + 6 no order
  d2: { _id: 'd2', txnType: 'FBA', sku: 'S1', qty: 8, issuedFor: 'CPC FBA', createdAt: iso(10), fbaAcceptedAt: iso(9), fbaAcceptedBy: 'f@x', orderNo: 'AMZ-261102' },                    // accepted 9 days ago, lane Sea
  d3: { _id: 'd3', txnType: 'FBA', sku: 'S2', qty: 5, issuedFor: 'Ridhi FBA', createdAt: iso(40), fbaAcceptedAt: iso(39), fbaShippedAt: iso(35), fbaShipment: 'FBA15AAA1111', fbaLane: 'awd' },  // shipped
  d4: { _id: 'd4', txnType: 'FBA', sku: 'S2', qty: 6, issuedFor: 'Ridhi FBA', createdAt: iso(50), fbaAcceptedAt: iso(49), fbaReturned: 6 },                                               // returned in full
  d5: { _id: 'd5', txnType: 'FBA', sku: 'S2', qty: 12, createdAt: iso(500), source: 'sheet: ready goods' },                                                                          // history from the sheet
  d6: { _id: 'd6', txnType: 'FBA', sku: 'S1', qty: 7, issuedFor: 'CPC FBA', createdAt: iso(2), fbaAcceptedAt: iso(1), fbaReturned: 2 },                                                    // accepted, 2 back, 5 open
  x1: { _id: 'x1', txnType: 'ISSUE', sku: 'S1', qty: 99 },                                                                                                                              // not an FBA movement
};
const SET = {
  _fbaLists: {
    L1: { account: 'Ridhi FBA', store: 'SP', lane: 'air', status: 'open', by: 'a@x', at: '2026-12-10T05:00:00Z', lines: { S1: { sku: 'S1', qty: 6, packed: 0 } } },
    L2: { account: 'CPC FBA', store: 'CPC', lane: 'sea', status: 'packed', by: 'b@x', at: '2026-12-11T05:00:00Z', lines: { S2: { sku: 'S2', qty: 9, packed: 7 }, S1: { sku: 'S1', qty: 2, packed: 2 } } },
    L3: { account: 'CPC FBA', store: 'CPC', lane: 'sea', status: 'shipping', at: '2026-12-09T05:00:00Z', claimAt: new Date(NOW - 60_000).toISOString(), lines: {} },
    L4: { account: 'CPC FBA', store: 'CPC', lane: 'sea', status: 'cancelled', lines: { S1: { sku: 'S1', qty: 50 } } },
  },
  _fbaListsDone: {
    D1: { account: 'Ridhi FBA', lane: 'awd', status: 'shipped', shipment: 'FBA15BBB', shipDate: '01/12/2026', shippedAt: iso(11), shippedBy: 'c@x', lines: { S1: { sku: 'S1', qty: 3, shipped: 3 } } },
    D2: { account: 'Ridhi FBA', lane: 'air', status: 'shipped', shippedAt: iso(45), lines: {} },     // older than 30 days
    D3: { account: 'Ridhi FBA', lane: 'air', status: 'cancelled', shippedAt: iso(2), lines: {} },
  },
};
const REGS = (o: Record<string, unknown> = {}): Record<string, unknown> => ({ pt_fgiLedger: LEDGER, pt_masterDB: MASTER, pt_salesOrders: SALES, pt_fgiSettings: SET, ...o });
const answer = (o: Partial<FbaQuery> = {}, regs = REGS()): any => buildFbaDispatch(snapshotFrom(regs, NOW), Q(o), NOW);

test('paths: the four registers, once each', () => {
  assert.deepEqual([...fbaDispatchPaths].sort(), ['pt_fgiLedger', 'pt_fgiSettings', 'pt_masterDB', 'pt_salesOrders']);
});

test('state of a dispatch: waiting, accepted, shipped, returned, sheet, partial return (hand-checked)', () => {
  const st = (id: string) => fbaState(LEDGER[id]);
  assert.deepEqual(['d1', 'd2', 'd3', 'd4', 'd5', 'd6'].map(id => st(id).st), ['waiting', 'accepted', 'shipped', 'returned', 'sheet', 'accepted']);
  assert.deepEqual([st('d6').qty, st('d6').returned, st('d6').open], [7, 2, 5]);
  assert.equal(fbaStale(LEDGER.d2, NOW), 9); assert.equal(fbaStale(LEDGER.d6, NOW), 1); assert.equal(fbaStale(LEDGER.d1, NOW), 0);
  assert.equal(fapDayOf(LEDGER.d1), '2026-12-11');
});

test('tiles, brands and the list newest first (hand-checked)', () => {
  const a = answer();
  assert.deepEqual(a.kpis, { waiting: { pieces: 10, count: 1 }, accepted: { pieces: 13, count: 2 }, stale: 1, shipped: { pieces: 5, count: 1 }, returnedPieces: 8, sheet: 1 });
  assert.deepEqual(a.brands, ['CPC', 'SP']);
  assert.deepEqual(a.rows.map((r: any) => r.id), ['d1', 'd6', 'd2', 'd3', 'd4', 'd5']);
  assert.equal(a.total, 6); assert.equal(a.history, 1);
  assert.equal(a.notReturned, 10 + 8 + 5 + 5 + 0 + 12);
  const d1 = a.rows[0];
  assert.deepEqual(d1.lanes, ['Air', '—']); assert.deepEqual(d1.orders, [{ no: 'AMZ-261101-AIR', pcs: 4 }, { no: '', pcs: 6 }]);
  assert.equal(d1.item.brand, 'CPC'); assert.equal(d1.item.subtype, 'Velvet'); assert.equal(d1.account, 'SP'); assert.equal(d1.age, '0-7');
  assert.deepEqual(a.rows[2].lanes, ['Sea']);           // lane from the shipMode of AMZ-261102
  assert.deepEqual(a.rows[3].lanes, ['AWD']);           // fbaLane wins
  assert.equal(a.rows[2].pill, 'accepted'); assert.equal(answer({ status: 'accepted' }).rows.length, 2);
});

test('filters: status, todo, search, dates, brand, account, age (hand-checked)', () => {
  const ids = (o: Partial<FbaQuery>) => answer(o).rows.map((r: any) => r.id);
  assert.deepEqual(ids({ status: 'todo' }), ['d1', 'd6', 'd2']);
  assert.deepEqual(ids({ status: 'waiting' }), ['d1']);
  assert.deepEqual(ids({ q: 'FBA15AAA' }), ['d3']);
  assert.deepEqual(ids({ q: 'blue' }), ['d3', 'd4', 'd5']);                       // the colour comes from the master
  assert.deepEqual(ids({ brand: 'CPC' }), ['d1', 'd6', 'd2']);
  assert.deepEqual(ids({ account: 'none' }), ['d5']);
  assert.deepEqual(ids({ account: 'CPC' }), ['d6', 'd2']);
  assert.deepEqual(ids({ d1: '2026-12-01', d2: '2026-12-11' }), ['d1', 'd6', 'd2']);
  assert.deepEqual(ids({ d1: '2026-12-12' }), []);
  assert.deepEqual(ids({ status: 'accepted', age: '8-30' }), ['d2']);
  assert.deepEqual(ids({ age: '8-30' }), ['d1', 'd6', 'd2', 'd3', 'd4', 'd5']);   // the picked age counts only while accepted ones are listed
  assert.deepEqual(ids({ brand: 'CPC', extended: false }), ['d1', 'd6', 'd2', 'd3', 'd4', 'd5']);   // plain screen: brand filter is not there
  assert.equal(answer({ extended: false }).rows[0].lanes, null);
});

test('article view: one line per article, most to do first, totals, lanes (hand-checked)', () => {
  const a = answer({ view: 'article', open: ['S1'] });
  assert.equal(a.view, 'article'); assert.equal(a.total, 2);
  const [s1, s2] = a.articles;
  assert.deepEqual([s1.sku, s1.waiting, s1.accepted, s1.shipped, s1.returned, s1.sheet, s1.dispatches], ['S1', 10, 13, 0, 2, 0, 3]);
  assert.deepEqual([s2.sku, s2.waiting, s2.accepted, s2.shipped, s2.returned, s2.sheet], ['S2', 0, 0, 5, 6, 12]);
  assert.deepEqual(s1.lanes, ['Air', 'Sea', '—']);
  assert.deepEqual(s1.items.map((x: any) => x.id), ['d1', 'd6', 'd2']); assert.equal(s2.items, undefined);
  assert.deepEqual(a.columns.map((c: any) => c.key), ['waiting', 'accepted', 'shipped', 'returned', 'sheet']);
  assert.deepEqual(a.totals, { waiting: 10, accepted: 13, shipped: 5, returned: 8, sheet: 12 });
  const noSheet = answer({ view: 'article', status: 'todo' });
  assert.deepEqual(noSheet.columns.map((c: any) => c.key), ['waiting', 'accepted', 'shipped', 'returned']);
});

test('chips: age and account of the accepted pieces (hand-checked)', () => {
  const c = answer().chips;
  assert.deepEqual(c.ages.map((x: any) => [x.key, x.pieces]), [['0-7', 5], ['8-30', 8], ['31-90', 0], ['over90', 0]]);
  assert.deepEqual(c.accounts.map((x: any) => [x.key, x.pieces]), [['SP', 0], ['CPC', 13]]);
  const picked = answer({ status: 'accepted', account: 'none', age: 'unknown' }).chips;
  assert.deepEqual(picked.ages.at(-1), { key: 'unknown', label: 'sent date not known', pieces: 0, picked: true });
  assert.ok(picked.accounts.some((x: any) => x.key === 'none' && x.picked));
});

test('search that finds nothing says why (hand-checked)', () => {
  assert.equal(answer({ q: 's2', status: 'accepted' }).sought, 'SKU S2 is in FBA Dispatch but hidden by the filters.');
  assert.equal(answer({ q: 'zzz9' }).sought, 'SKU ZZZ9 does not exist.');
  assert.equal(answer({ q: 'purple cushion' }).sought, 'Nothing in the Master Database matches "purple cushion".');
  assert.equal(answer({ q: 'FBA15ZZZZZZZ' }).sought, 'No dispatch carries the shipment id FBA15ZZZZZZZ.');
  assert.equal(answer({ q: 'velvet', status: 'sheet' }).sought, 'Matching dispatches are in FBA Dispatch but hidden by the filters.');
  assert.equal(answer({ q: 's1' }).sought, '');
  assert.match(answer({ q: 'zzz9' }, REGS({ pt_masterDB: null })).sought, /Master Database was not read/);
});

test('lists panel: waiting lists newest first, shipped in the last 30 days only (hand-checked)', () => {
  const l = answer().lists;
  assert.deepEqual(l.waiting.map((x: any) => x.id), ['L2', 'L1', 'L3']);
  assert.deepEqual(l.waiting.map((x: any) => [x.packable, x.shippable, x.claimLive]), [[true, true, false], [true, false, false], [false, false, true]]);
  assert.equal(l.waiting[0].title, 'Sea · CPC FBA'); assert.deepEqual(l.waiting[0].lines.map((x: any) => [x.sku, x.qty, x.packed]), [['S2', 9, 7], ['S1', 2, 2]]);
  assert.deepEqual(l.recentlyShipped.map((x: any) => x.id), ['D1']); assert.equal(l.recentlyShipped[0].lines[0].shipped, 3);
  assert.deepEqual(fblAllotted(SET._fbaLists), { S1: { total: 8, SP: [6, 0, 0], CPC: [0, 2, 0] }, S2: { total: 9, SP: [0, 0, 0], CPC: [0, 9, 0] } });
  assert.deepEqual(fblShowing(SET._fbaLists), { S1: { packed: 2, lanes: [6, 0, 0] }, S2: { packed: 7, lanes: [0, 2, 0] } });
});

test('a list the page could not add up is left out, not a broken answer', () => {
  const odd = { X: { status: 'open', store: 'ZZ', lane: 'air', lines: { A: { qty: 1 } } }, Y: { status: 'open', store: 'SP', lane: 'sea', lines: { A: { qty: 2 }, B: null } } };
  assert.deepEqual(fblAllotted(odd), { A: { total: 2, SP: [0, 2, 0], CPC: [0, 0, 0] } });
  assert.deepEqual(fblAllotted(null), {}); assert.deepEqual(fblShowing('x'), {});
});

test('bad data: a sent date that is nonsense is "not known" (the page would stop), junk ledger is refused', () => {
  const c = makeCtx([], [], NOW);
  assert.equal(ageOf(c, { date: '2026-13-45' }), 'unknown'); assert.equal(ageOf(c, {}), 'unknown');
  assert.equal(pdIso('3-4-2026'), '2026-04-03');
  assert.throws(() => snapshotFrom({ pt_fgiLedger: 'x' }, NOW), /not a list/);
  assert.throws(() => snapshotFrom({ pt_masterDB: 5 }, NOW), /not a list/);
  const big = snapshotFrom({ pt_fgiLedger: [{ txnType: 'FBA', qty: 'abc' }, null, 7, 'x'] }, NOW);
  assert.equal(big.all.length, 1); assert.equal(fbaState(big.all[0]!).st, 'returned');       // qty not a number -> 0 pieces
  const noSales = answer({}, REGS({ pt_salesOrders: undefined }));
  assert.match(noSales.salesNote, /sales orders were not read/); assert.deepEqual(noSales.rows[2].lanes, ['—']);
  assert.ok(MAX_FBA_ROWS > 0);
});

test('checkFbaQuery: plain refusals', () => {
  assert.ok('q' in checkFbaQuery(undefined)); assert.ok('q' in checkFbaQuery({ filters: { status: 'todo', age: '8-30' } }));
  for (const bad of [5, [], { status: 'lost' }, { account: 'XX' }, { age: 'old' }, { d1: '2026-02-31x' }, { d1: '2026-13-01' }, { view: 'x' }, { extended: 'yes' }, { q: 'a'.repeat(201) },
    { open: 'a' }, { open: Array(21).fill('A') }, { offset: -1 }, { limit: 0 }, { limit: MAX_LIMIT + 1 }, { offset: 1.5 }]) assert.ok('error' in checkFbaQuery(bad), JSON.stringify(bad));
  const ok = checkFbaQuery({ open: [' s1 '], q: ' Blue ' }) as any;
  assert.deepEqual(ok.q.open, ['S1']); assert.equal(ok.q.q, ' Blue ');
});

test('offset and limit page the list; a page past the end is empty, not an error', () => {
  const a = answer({ offset: 2, limit: 2 }); assert.deepEqual(a.rows.map((r: any) => r.id), ['d2', 'd3']); assert.equal(a.total, 6);
  assert.deepEqual(answer({ offset: 50 }).rows, []);
});

/* ---------- the whole read, with a fake registers cache ---------- */
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};

test('service: answers, keeps 30 s, then reads again; two at once share one read', async () => {
  let t = NOW; const cache = cacheOf(REGS());
  const svc = new FbaDispatchService({ cache, now: () => t });
  const [a, b]: any[] = await Promise.all([svc.query({ status: 'todo' }), svc.query({ view: 'article' })]);
  assert.equal(a.ok, true); assert.equal(b.ok, true); assert.equal(cache.calls, 1);
  assert.deepEqual(a.rows.map((r: any) => r.id), ['d1', 'd6', 'd2']); assert.equal(a.at,new Date(NOW).toISOString());
  await svc.query({}); assert.equal(cache.calls, 1);
  t += 31_000; await svc.query({}); assert.equal(cache.calls, 2);
});

test('service: bad question and failed reads are said in words, never thrown, never an old copy', async () => {
  const cache = cacheOf(REGS());
  const svc = new FbaDispatchService({ cache, now: () => NOW });
  assert.match(((await svc.query({ status: 'lost' })) as any).error, /status must be/);
  assert.equal(cache.calls, 0);
  cache.failed = ['pt_fgiLedger'];
  const bad: any = await svc.query({}); assert.equal(bad.ok, false); assert.match(bad.error, /pt_fgiLedger/);
  cache.failed = []; cache.complete = false;
  assert.match(((await svc.query({})) as any).error, /first read incomplete/);
  cache.complete = true;
  assert.equal(((await svc.query({})) as any).ok, true);
  // a copy that worked is not served once the next read fails
  let t = NOW; const c2 = cacheOf(REGS()); const s2 = new FbaDispatchService({ cache: c2, now: () => t });
  assert.equal(((await s2.query({})) as any).ok, true);
  t += 31_000; c2.failed = ['pt_masterDB'];
  assert.equal(((await s2.query({})) as any).ok, false);
  const junk = new FbaDispatchService({ cache: cacheOf(REGS({ pt_fgiLedger: 'x' })), now: () => NOW });
  assert.match(((await junk.query({})) as any).error, /not a list/);
});

test('service: a read that never answers is given up', async () => {
  const cache: any = { data: REGS(), complete: true, refresh: () => new Promise(() => {}) };
  const svc = new FbaDispatchService({ cache, now: () => NOW, refreshMs: 30 });
  const a: any = await svc.query({}); assert.equal(a.ok, false); assert.match(a.error, /too long/);
});

/* ---------- against the page's own functions, run as written ---------- */
const APP = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const FILES = ['core/helpers.js', 'core/gates.js', 'core/lookups.js', 'core/database-read.js', 'production/whatsapp.js', 'orders/production-to-shipping.js',
  'orders/vendor-holdings.js', 'orders/raise-sales-order.js', 'orders/sales-orders.js', 'inventory/finished-goods.js', 'inventory/fg-change-remove.js',
  'inventory/fg-fba-repeat.js', 'inventory/fg-store-alloc.js', 'inventory/fba-ship-excel.js', 'inventory/fba-dispatch.js', 'inventory/fba-dispatch-view.js',
  'inventory/fba-lists.js', 'inventory/fba-lists-view.js'];
const havePage = FILES.every(f => existsSync(join(APP, f)));
const inIndia = new Date().getTimezoneOffset() === -330;       // the page reads dates in the computer's zone; the server reads India time
const skipPage = !havePage ? 'page source not beside the backend' : !inIndia ? 'run on a computer set to India time to compare with the page' : false;

class FixedDate extends Date {
  constructor(...a: any[]) { if (a.length === 0) super(NOW); else super(...(a as [any])); }
  static now() { return NOW; }
}
const src = (f: string) => readFileSync(join(APP, f), 'utf8').replace(/\r\n/g, '\n');
function cut(file: string, from: string, to?: string, withEnd = false): string {
  const s = src(file), i = s.indexOf(from);
  if (i < 0) throw new Error(`${file}: ${from} not found`);
  const j = to === undefined ? s.indexOf('\n', i) : s.indexOf(to, i + from.length);
  if (j < 0) throw new Error(`${file}: ${to} not found`);
  return s.slice(i, j + (withEnd && to ? to.length : 0));
}
function pageEngine() {
  const ctx: any = vm.createContext({ console, Date: FixedDate });
  const run = (code: string) => vm.runInContext(code, ctx);
  run(`var __ui = {}, __ext = true, PTG = { mdb: [] }, FGI = { rows: [], set: {} }, FGA_SALES = { rows: [], err: '' };
    var $ = id => ({ value: __ui[id] == null ? '' : __ui[id], classList: { add() {}, toggle() {} }, addEventListener() {} });
    var fgaOn = () => __ext; var esc = s => String(s == null ? '' : s); var nf = v => Number(v).toLocaleString('en-US');`);
  run(cut('core/helpers.js', 'const dDiff =')); run(cut('core/helpers.js', 'const dTodayIndia ='));
  run(cut('core/gates.js', 'const obUC ='));
  run(cut('core/lookups.js', 'let MDB_IX', 'const mdbOf = sku => mdbIndex().get(obUC(sku));', true));
  run(cut('core/database-read.js', 'function ptList(raw)', '/** Fill a <select>'));
  run(cut('production/whatsapp.js', 'const ptIsoDate = v => {', '};\n', true));
  run(cut('orders/production-to-shipping.js', 'function pdIso(v) {', '\n}\n', true));
  run(cut('orders/vendor-holdings.js', 'function fgiOutParts(r) {', '\n}\n', true));
  run(cut('orders/raise-sales-order.js', 'const soModeOf =')); run(cut('orders/sales-orders.js', 'const soShipMode ='));
  run(cut('inventory/finished-goods.js', 'const fgiNum =')); run(cut('inventory/finished-goods.js', 'const fgiMatches ='));
  run(cut('inventory/finished-goods.js', 'const fgiMaster ='));
  run(cut('inventory/fg-change-remove.js', 'const fgiRowId ='));
  run(cut('inventory/fg-fba-repeat.js', 'function fapDayOf(r) {', '\n}\n', true));
  run(cut('inventory/fg-store-alloc.js', 'const FGA_STORE_OF ='));
  run(cut('inventory/fba-ship-excel.js', 'const FBA_STALE_DAYS', '/**\n * The rows of a shipment file'));
  run(cut('inventory/fba-dispatch.js', 'const fbaLegacy', 'let FBA ='));
  run(cut('inventory/fba-dispatch.js', 'function fbaState(r) {', 'async function ensureFba'));
  run(cut('inventory/fba-dispatch.js', 'function fbaMatches(r, q) {', 'const FBA_LIST_LIMIT'));
  run(cut('inventory/fba-dispatch-view.js', 'const FBV_LANE_HEAD', '/* ---- the article table'));
  run(cut('inventory/fba-dispatch-view.js', '/* ---- a search that finds nothing', '/* ---- accepted and not shipped'));
  run(cut('inventory/fba-dispatch-view.js', 'function fbvChip(', '/** Each count follows'));
  run(`fbvChip = (attr, key, label, pieces, picked) => JSON.stringify({ key, label, pieces, picked }) + '|';`);
  run(cut('inventory/fba-lists.js', 'const FBL_PATH', 'const FBL_SOURCE')); run(cut('inventory/fba-lists.js', 'const fblLists ='));
  run(cut('inventory/fba-lists.js', 'const fblDone =')); run(cut('inventory/fba-lists.js', '/** The pieces the lists keep', '/* ---- making ---- */'));
  run(cut('inventory/fba-lists.js', 'const fblClaimLive ='));
  run(cut('inventory/fba-lists-view.js', 'const FBLV_RECENT_DAYS', 'const fblvMayList'));
  run(cut('inventory/fba-lists-view.js', 'const fblvPackable', 'function fblvButton'));
  // the tile sums, as renderFba writes them (the lines are inline in a function that draws)
  const tiles = cut('inventory/fba-dispatch.js', 'const all = fbaAll().map(r => fbaState(r));', "const sheet = cnt('sheet');");
  return (fx: { rows: any[]; set: any; mdb: any[]; sales: any[]; ui: Record<string, string>; age: string; ext: boolean }) => {
    ctx.__fx = JSON.stringify(fx);
    return JSON.parse(run(`(() => {
      const fx = JSON.parse(__fx); __ui = fx.ui; __ext = fx.ext;
      PTG = { mdb: fx.mdb }; FGI = { rows: fx.rows, set: fx.set }; FGA_SALES = { rows: fx.sales, err: '' }; FBV.age = fx.age;
      const rows = fbaRows(), view = fbaAll();
      ${tiles}
      const stale = fbaAll().filter(r => fbaStale(r) >= FBA_STALE_DAYS).length;
      const returned = all.filter(s => s.st !== 'sheet').reduce((t, s) => t + s.returned, 0);
      const sales = fbvSalesByNo(), status = $('fbaStatus').value;
      const arts = fbvArticles(rows);
      const byAge = fbaRows({ status: 'accepted', age: '' }), byAccount = fbaRows({ status: 'accepted', account: '' });
      const chips = s => s.split('|').filter(Boolean).map(x => JSON.parse(x));
      const lists = fblvWaiting(), shipped = fblvRecentlyShipped();
      return JSON.stringify({
        ids: rows.map(x => fgiRowId(x.r)), states: rows.map(x => x.s),
        lanes: rows.map(x => fbvLanesOf(x.r, sales)), ages: rows.map(x => fbvAgeOf(x.r)), accounts: rows.map(x => fbvAccountOf(x.r)),
        kpi: { waiting: { pieces: sum('waiting', s => s.open), count: cnt('waiting') }, accepted: { pieces: sum('accepted', s => s.open), count: cnt('accepted') },
          stale, shipped: { pieces: sum('shipped', s => s.open), count: cnt('shipped') }, returnedPieces: returned, sheet: cnt('sheet') },
        notReturned: rows.reduce((t, x) => t + x.s.open, 0),
        brands: [...new Set(fbaAll().map(r => fbvBrandOf(r.sku)).filter(Boolean))].sort(),
        arts: arts.map(a => ({ sku: a.sku, waiting: a.waiting, accepted: a.accepted, shipped: a.shipped, returned: a.returned, sheet: a.sheet,
          items: a.items.map(x => fgiRowId(x.r)), lanes: fbvArticleLanes(a, sales) })),
        cols: fbvColumns(arts).map(c => c[0]),
        ageChips: chips(fbvAgeChips(byAge, status)), accountChips: chips(fbvAccountChips(byAccount, status)),
        sought: fbvSearchNote($('fbaQ').value, rows),
        waitingLists: lists.map(([id, l]) => [id, fblvPackable(l), fblvShippable(l)]), shippedLists: shipped.map(([id]) => id),
        allotted: fblAllotted(fblLists()), showing: fblShowing(fblLists()),
      });
    })()`));
  };
}

/* the same question, answered by the server code */
function serverEngine(fx: { rows: any[]; set: any; mdb: any[]; sales: any[]; ui: Record<string, string>; age: string; ext: boolean }) {
  const c = makeCtx(ptList(fx.mdb), ptList(fx.sales), NOW);
  const all = fbaAll(ptList(fx.rows));
  const f: Filters = { status: fx.ui.fbaStatus || '', q: fx.ui.fbaQ || '', d1: fx.ui.fbaD1 || '', d2: fx.ui.fbaD2 || '', brand: fx.ui.fbvBrand || '', account: fx.ui.fbvAccount || '', age: fx.age, extended: fx.ext };
  const rows = fbaRows(c, all, f);
  const arts = articles(rows);
  const id = (r: any) => (r && (r._id || r.id)) || '';
  return {
    ids: rows.map(x => id(x.r)), states: rows.map(x => x.s), lanes: rows.map(x => lanesOf(c, x.r)), ages: rows.map(x => ageOf(c, x.r)),
    kpi: kpis(all, NOW), notReturned: rows.reduce((t, x) => t + x.s.open, 0), brands: brandList(c, all),
    arts: arts.map(a => ({ sku: a.sku, waiting: a.waiting, accepted: a.accepted, shipped: a.shipped, returned: a.returned, sheet: a.sheet, items: a.items.map(x => id(x.r)), lanes: articleLanes(c, a) })),
    cols: columnsOf(arts).map(x => x[0]),
    ageChips: ageChips(c, fbaRows(c, all, f, { status: 'accepted', age: '' }), f), accountChips: accountChips(fbaRows(c, all, f, { status: 'accepted', account: '' }), f),
    sought: searchNote(c, all, fx.ui.fbaQ || '', rows),
    accounts: rows.map(x => accountOf(x.r)),
    waitingLists: waitingLists(fx.set || {}).map(([i, l]) => [i, packable(l), shippable(l, NOW)]),
    shippedLists: recentlyShipped(fx.set || {}, NOW).map(([i]) => i),
    allotted: fblAllotted((fx.set || {})._fbaLists), showing: fblShowing((fx.set || {})._fbaLists),
  };
}
const same = (fx: Parameters<typeof serverEngine>[0], page: any, why: string) => {
  const mine: any = serverEngine(fx);
  for (const k of Object.keys(mine)) assert.deepEqual(mine[k], page[k], `${why}: ${k}`);
};

const FIXED_FX = () => ({
  rows: ptList(LEDGER), set: SET, mdb: ptList(MASTER), sales: ptList(SALES), age: '', ext: true,
  ui: { fbaStatus: '', fbaQ: '', fbaD1: '', fbaD2: '', fbvBrand: '', fbvAccount: '' } as Record<string, string>,
});

test('equals the page on the hand-checked fixture, every filter', { skip: skipPage }, () => {
  const page = pageEngine();
  const variants: Partial<Record<string, string>>[] = [{}, { fbaStatus: 'todo' }, { fbaStatus: 'accepted' }, { fbaQ: 'blue' }, { fbaQ: 's2' , fbaStatus: 'accepted' }, { fbaQ: 'zzz9' }, { fbaQ: 'purple cushion' },
    { fbaQ: 'FBA15ZZZZZZZ' }, { fbvBrand: 'CPC' }, { fbvAccount: 'none' }, { fbvAccount: 'CPC', fbaStatus: 'accepted' }, { fbaD1: '2026-12-01', fbaD2: '2026-12-11' }, { fbaD1: '2026-12-12' }];
  for (const [i, v] of variants.entries()) {
    for (const age of ['', '8-30']) for (const ext of [true, false]) {
      const fx = FIXED_FX(); Object.assign(fx.ui, v); fx.age = age; fx.ext = ext;
      same(fx, page(fx), `variant ${i} age ${age} ext ${ext}`);
    }
  }
  // the page and the server give the same rows with the extra filters switched off
  assert.ok(page(FIXED_FX()).ids.length === 6);
});

test('equals the page on many random fixtures', { skip: skipPage }, () => {
  const page = pageEngine();
  let seed = 424242;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const pick = <T,>(a: T[]): T => a[rnd(a.length)]!;
  const skus = ['S1', 's1', ' S2 ', 'S3', 'T9', 'Z-1', '', 'q 7'];
  const dateOf = (): string | undefined => pick([undefined, '', '11/12/2026', '01/11/2026, 10:30', '2026-12-05', '2026-10-01', '3-4-2026', '05.12.2026', 'junk']);
  const stamp = (): string | undefined => pick([undefined, iso(rnd(120), rnd(24)), iso(rnd(5)), '2026-11-20T10:00:00+05:30', '', 'not a date', '2026-12-01T04:00:00Z', '12/11/2026, 09:15']);
  const qty = () => pick<unknown>([1, 5, 10, '8', '12abc', 0, -3, 'x', undefined, 2.5, 100]);
  const topics = ['AMZ-261101-AIR', 'AMZ-261102-SEA', 'amz-9', 'EXT-1', 'SO-77-air', ''];
  for (let round = 0; round < 40; round++) {
    const rows: any[] = Array.from({ length: rnd(40) }, (_, i) => {
      const r: any = { _id: 'r' + i, txnType: rnd(8) ? 'FBA' : pick(['ISSUE', 'RECEIVE', 'FBA_RETURN']), sku: pick(skus), qty: qty() };
      if (rnd(2)) r.createdAt = stamp(); if (rnd(2)) r.date = dateOf(); if (rnd(3)) r.issuedFor = pick(['Ridhi FBA', 'CPC FBA', 'Other', '']);
      if (rnd(3) === 0) r.fbaAcceptedAt = stamp(); if (rnd(4) === 0) r.fbaShippedAt = stamp(); if (rnd(4) === 0) r.fbaReturned = qty();
      if (rnd(8) === 0) r.source = pick(['sheet: ready goods', 'Sheet', 'scan']);
      if (rnd(3) === 0) r.fbaLane = pick(['air', 'sea', 'awd', 'xx', '']);
      if (rnd(3) === 0) r.orders = rnd(2) ? [{ orderNo: pick(topics), qty: pick([2, 3, '4', 0, 'x']) }, { orderNo: pick(topics), qty: 1 }] : { a: { orderNo: pick(topics), qty: 5 } };
      else if (rnd(5) === 0) r.orderNo = pick(topics);
      if (rnd(4) === 0) r.reason = pick(['redo', 'urgent Blue']); if (rnd(4) === 0) r.fbaShipment = pick(['FBA15AB12345', 'FBA9']); if (rnd(8) === 0) r.remarks = 'note';
      return r;
    });
    const mdb = Array.from({ length: rnd(8) }, () => ({ sku: pick(['S1', 'S2', 's3', 'T9', 'Q 7']), brand: pick(['CPC', 'SP', ' CPC ', '', undefined]), color: pick(['Blue', 'Red', '', undefined]),
      size: pick(['16x16', '', undefined]), articleType: pick(['Cushion', undefined]), subtype: pick(['Velvet', 'Cotton', undefined]) }));
    const sales = Array.from({ length: rnd(6) }, () => ({ _id: pick(topics), shipMode: pick(['air', 'SEA', 'awd', 'Express', '', undefined]) }));
    const lists: any = {}, done: any = {};
    for (let i = 0; i < rnd(5); i++) lists['L' + i] = { account: pick(['Ridhi FBA', 'CPC FBA']), store: pick(['SP', 'CPC']), lane: pick(['air', 'sea', 'awd']), status: pick(['open', 'packed', 'shipping', 'cancelled']),
      at: pick([iso(rnd(20)), undefined]), claimAt: rnd(3) ? undefined : new Date(NOW - rnd(600_000)).toISOString(),
      lines: Object.fromEntries(Array.from({ length: rnd(4) }, (_, j) => ['K' + j, { sku: 'K' + j, qty: rnd(20), packed: pick([0, 3, '2', 30, undefined]) }])) };
    for (let i = 0; i < rnd(5); i++) done['D' + i] = { status: pick(['shipped', 'cancelled']), lane: 'air', account: 'Ridhi FBA', shippedAt: pick([iso(rnd(60)), undefined, 'junk']), lines: {} };
    const fx = { rows: ptList(rows), set: { _fbaLists: lists, _fbaListsDone: done }, mdb: ptList(mdb), sales: ptList(sales), age: pick(['', '0-7', '8-30', '31-90', 'over90', 'unknown']), ext: !!rnd(4),
      ui: { fbaStatus: pick(['', 'todo', 'waiting', 'accepted', 'shipped', 'returned', 'sheet']), fbaQ: pick(['', 's1', ' Blue ', 'zzz', 'fba15ab', 'q 7', 'sku-9', 'cushion', 'S2']), fbaD1: pick(['', '', '2026-11-01', '2026-12-05']),
        fbaD2: pick(['', '', '2026-12-10', '2026-12-12']), fbvBrand: pick(['', '', 'CPC', 'SP']), fbvAccount: pick(['', '', 'SP', 'CPC', 'none']) } as Record<string, string> };
    same(fx, page(fx), 'round ' + round);
  }
});

test('page quirk: a nonsense sent date stops the page; the server says "not known"', { skip: skipPage }, () => {
  const page = pageEngine();
  const fx = FIXED_FX(); fx.rows = ptList({ z: { _id: 'z', txnType: 'FBA', sku: 'S1', qty: 1, date: '2026-13-45' } });
  assert.throws(() => page(fx));
  assert.deepEqual((serverEngine(fx) as any).ages, ['unknown']);
});
