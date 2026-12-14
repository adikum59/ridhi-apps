import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRfdCover, checkQuery, cpActiveOf, RfdCoverService, rfdCoverPaths, MAX_LIMIT, type StockFeed } from '../src/erp/reads/rfd-cover.ts';

const SHEET = 'SHEETING 72';
const plan = (name: string, metres: number, qty: number) => ({ qty, fabric: { name, metres } });
const waiting = (key: string, orderNo: string, orderDate: string, s: object) =>
  ({ r: { orderNo, orderDate, sku: 'SKU-' + key, qty: 999 }, s: { key, bucket: 'demand', needFab: true, route: 'stitch', ...s } });
const held = { r: { orderNo: 'H-1', orderDate: '2026-01-01' }, s: { key: 'H1', bucket: 'cut', route: 'stitch', plan: plan(SHEET, 80, 10), demand: { fabricReady: { what: SHEET, metres: 80 } } } };
const rows = () => [
  held,
  waiting('L460', 'ORD-0460', '2026-11-15', { plan: plan(SHEET, 150, 50) }),
  waiting('L450', 'ORD-0450', '2026-11-10', { route: 'inhouse', plan: plan(SHEET, 300, 100), fabSent: 100 }),
  waiting('L1001', 'SHP-1001', '2026-11-28', { plan: plan(SHEET, 96, 40) }),
];
const challans = () => [{ no: 'C1', date: '2026-11-05', lines: [{ fabric: 'sheeting 72 ', metres: 120 }] }];
// stock = ledger 620 - challan 120 (on/after 2026-10-01) + desk 0 = 500
const feed = (over: Partial<StockFeed> = {}): StockFeed => ({ deskRead: true, ledgerRfd: { 'sheeting 72': 620 }, ledgerStartDay: { [SHEET]: '2026-10-01' }, ...over });
const Q = checkQuery({}) as { q: any };
const input = (over: object = {}) => ({ rows: rows(), challans: challans(), demand: {}, stock: feed(), ...over });

test('paths: the registers the read needs', () => {
  assert.ok(rfdCoverPaths.includes('pt_flowChallans') && rfdCoverPaths.includes('pt_flowDemand'));
});

test('builder equals the page: SHP first, then oldest; third line short 26', () => {
  const a: any = buildRfdCover(input(), Q.q);
  assert.equal(a.ok, true);
  assert.deepEqual(a.lines.map((l: any) => l.key), ['L1001', 'L450', 'L460']);
  assert.deepEqual(a.lines.map((l: any) => [l.need, l.avail, l.short, l.ready]), [[96, 420, 0, true], [200, 324, 0, true], [150, 124, 26, false]]);
  assert.deepEqual(a.fabrics, [{ name: SHEET, stock: 500, known: true, held: 80, need: 446, lines: 3, free: 420, short: 26 }]);
  assert.deepEqual(a.totals, { fabrics: 1, lines: 3, shortLines: 1, shortMetres: 26 });
  assert.equal(a.stockKnown, true); assert.equal(a.total, 3); assert.equal(a.skipped, 0);
});

test('a line in Cut to size takes no cloth; a sent one counts again if its challan was cancelled', () => {
  const a: any = buildRfdCover(input({ demand: { L460: { cutPc: { status: 'wait' } } } }), Q.q);
  assert.deepEqual(a.lines.map((l: any) => l.key), ['L1001', 'L450']);
  assert.equal(a.fabrics[0].need, 296); assert.equal(a.fabrics[0].short, 0);
  const sent = { L460: { cutPc: { status: 'sent', challan: 'C9' } } };
  const live = [...challans(), { no: 'C9', date: '2026-11-20', lines: [] }];
  assert.equal(buildRfdCover(input({ demand: sent, challans: live }), Q.q).ok && (buildRfdCover(input({ demand: sent, challans: live }), Q.q) as any).lines.length, 3);
  const cancelled = [...challans(), { no: 'C9', date: '2026-11-20', cancelled: true, lines: [] }];
  assert.equal((buildRfdCover(input({ demand: sent, challans: cancelled }), Q.q) as any).lines.length, 2);
});

test('cpActiveOf follows flowCpActive', () => {
  const none = () => false;
  assert.equal(cpActiveOf('A', {}, {}, none), false);
  assert.equal(cpActiveOf('A', { A: { cutPc: { status: 'cut', noPrint: true } } }, {}, none), false);   // no printing, cut: done
  assert.equal(cpActiveOf('A', { A: { cutPc: { status: 'wait', noPrint: true } } }, {}, () => true), false);   // pieces on Cutting Data
  assert.equal(cpActiveOf('A', { A: { cutPc: { status: 'wait' } } }, {}, none), true);
  const sending = { A: { cutPc: { status: 'sending', no: 'N1', sendingAt: '2026-11-01T10:00:00Z' } } };
  assert.equal(cpActiveOf('A', sending, {}, none), true);
  assert.equal(cpActiveOf('A', sending, { X: { fromCut: 'N1', at: '2026-11-01T10:01:00Z', lines: [{ key: 'A' }] } }, none), false);
  assert.equal(cpActiveOf('A', { A: { cutPc: { status: 'sent', challan: 'X' } } }, { X: {} }, none), false);
  assert.equal(cpActiveOf('A', { A: { cutPc: { status: 'sent', challan: 'X' } } }, { X: { cancelled: true } }, none), true);
});

test('desk not read: stock is not known, said so', () => {
  const a: any = buildRfdCover(input({ stock: feed({ deskRead: false }) }), Q.q);
  assert.equal(a.stockKnown, false); assert.equal(a.fabrics[0].known, false);
});

test('filters and paging', () => {
  const f: any = buildRfdCover(input(), (checkQuery({ fabric: 'voil' }) as any).q);
  assert.equal(f.total, 0); assert.deepEqual(f.fabrics, []);
  const o: any = buildRfdCover(input(), (checkQuery({ order: 'shp' }) as any).q);
  assert.deepEqual(o.lines.map((l: any) => l.key), ['L1001']); assert.equal(o.fabrics.length, 1);
  const p: any = buildRfdCover(input(), (checkQuery({ offset: 1, limit: 1 }) as any).q);
  assert.deepEqual(p.lines.map((l: any) => l.key), ['L450']); assert.equal(p.total, 3);
  // paging does not change the cover: figures are over every line
  assert.equal(p.fabrics[0].need, 446);
});

test('bad rows are skipped and counted', () => {
  const a: any = buildRfdCover(input({ rows: [...rows(), null, { r: {}, s: {} }, 'x'] }), Q.q);
  assert.equal(a.ok, true); assert.equal(a.skipped, 3); assert.equal(a.total, 3);
});

test('checkQuery', () => {
  assert.deepEqual((checkQuery(undefined) as any).q, { fabric: '', order: '', offset: 0, limit: MAX_LIMIT });
  assert.deepEqual((checkQuery({ fabric: ' sheeting 72 ', order: 'shp-1' }) as any).q, { fabric: SHEET, order: 'SHP-1', offset: 0, limit: MAX_LIMIT });
  for (const bad of ['x', 5, [1], { fabric: 5 }, { order: {} }, { fabric: 'a'.repeat(121) }, { order: 'a'.repeat(61) },
    { limit: 0 }, { limit: MAX_LIMIT + 1 }, { limit: 1.5 }, { offset: -1 }, { offset: 'a' }]) {
    const r: any = checkQuery(bad); assert.ok(typeof r.error === 'string' && r.error.length > 5, JSON.stringify(bad));
  }
});

test('builder refuses broken registers in plain words', () => {
  for (const bad of [{ rows: 'x' }, { rows: { a: 1 } }, { challans: 'x' }, { demand: 5 }, { stock: null }, { stock: { deskRead: 'yes' } },
    { stock: feed({ deskShelf: [] as any }) }]) {
    const a: any = buildRfdCover(input(bad), Q.q);
    assert.equal(a.ok, false, JSON.stringify(bad)); assert.ok(a.error.length > 10);
  }
  assert.equal((buildRfdCover(null as any, Q.q) as any).ok, false);
});

/* ---- the service ---- */
const okCache = (data: Record<string, unknown> = { pt_flowChallans: challans(), pt_flowDemand: {} }) =>
  ({ refresh: async () => [] as string[], data, complete: true }) as any;
const deps = (over: object = {}) => ({ cache: okCache(), lines: async () => rows(), stock: async () => feed(), ...over });

test('service answers from the cache', async () => {
  const s = new RfdCoverService(deps());
  const a: any = await s.query({});
  assert.equal(a.ok, true); assert.equal(a.total, 3); assert.equal(a.fabrics[0].short, 26); assert.ok(a.at);
});

test('service: a lines object with .rows is accepted (FlowReadService.current)', async () => {
  const a: any = await new RfdCoverService(deps({ lines: async () => ({ rows: rows() }) })).query({});
  assert.equal(a.ok, true); assert.equal(a.total, 3);
});

test('service: bad question, never throws', async () => {
  const s = new RfdCoverService(deps());
  assert.equal(((await s.query({ limit: 0 })) as any).ok, false);
  assert.equal(((await s.query('x')) as any).ok, false);
});

test('service: cache incomplete or a register failed -> plain error, no half answer', async () => {
  const inc: any = await new RfdCoverService(deps({ cache: { ...okCache(), complete: false } })).query({});
  assert.equal(inc.ok, false); assert.match(inc.error, /first read incomplete/);
  const fail: any = await new RfdCoverService(deps({ cache: { ...okCache(), refresh: async () => ['pt_flowChallans'] } })).query({});
  assert.equal(fail.ok, false); assert.match(fail.error, /pt_flowChallans/);
  const boom: any = await new RfdCoverService(deps({ cache: { ...okCache(), refresh: async () => { throw new Error('db down'); } } })).query({});
  assert.equal(boom.ok, false);
});

test('service: bad register shape -> error', async () => {
  const a: any = await new RfdCoverService(deps({ cache: okCache({ pt_flowChallans: 'oops', pt_flowDemand: {} }) })).query({});
  assert.equal(a.ok, false); assert.match(a.error, /challans/);
  const b: any = await new RfdCoverService(deps({ lines: async () => 'nope' })).query({});
  assert.equal(b.ok, false);
});

test('service: no lines or stock connected -> says so', async () => {
  const a: any = await new RfdCoverService({ cache: okCache() }).query({});
  assert.equal(a.ok, false); assert.match(a.error, /not available on the server yet/);
});

test('service: a failed refresh keeps the last good answer and says why', async () => {
  let t = 0, fail = false;
  const cache = { refresh: async () => (fail ? ['pt_flowChallans'] : []), data: { pt_flowChallans: challans(), pt_flowDemand: {} }, complete: true } as any;
  const s = new RfdCoverService({ cache, lines: async () => rows(), stock: async () => feed(), now: () => t, maxAgeMs: 10 });
  assert.equal(((await s.query({})) as any).ok, true);
  t = 100; fail = true;
  const b: any = await s.query({});
  assert.equal(b.ok, true); assert.match(b.stale, /pt_flowChallans/);
});
