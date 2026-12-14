process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, buildStock, catalogMap, checkStock, dict, implausible, parseSettings, plan, ptDay, receipts, recLabel, salesBuckets, sellMonth, DEFAULT_SETTINGS,
  type FbaTuple, type StockInput,
} from '../src/jobs/inv-stock-rules.ts';
import { makeInvStockJob } from '../src/jobs/inv-stock.ts';
import { buildHist, buildRows } from '../src/erp/rules-biz/repl-snap.ts';
import type { OrderRow, ShipmentRow } from '../src/lib/inventory-store.ts';
import { haveGs, loadGs, plainJson, FakeShopify, rng } from './support-shopify.ts';
import { FakeGateway, gsWorld, makeFixture, storeFor, DAY } from './support-inv-stock.ts';

const GS = haveGs('InvSync.gs');
const NOW = Date.UTC(2026, 11, 12, 6, 30);        // Sat 12 Dec 2026, 12:00 IST = 11 Dec 22:30 Los Angeles

const ctxFor = (gw: FakeGateway, now: number) => ({ env: (_: string) => '', db: {} as any, now: () => now, gateway: async () => gw as any });
const asObjects = (cols: string[], rows: any[][]) => rows.map(r => Object.fromEntries(cols.map((c, i) => [c, r[i]])));

/* ---------- the small pure rules against the real .gs ---------- */

test('sellMonth: identical to invSellMonth_ over month ends, cutoffs and 400 random instants', { skip: !GS }, () => {
  const w = gsWorld(makeFixture(1));
  const r = rng(5);
  const edge: number[] = [];
  for (let m = 0; m < 14; m++) for (const d of [1, 19, 20, 21, 28, 30, 31]) for (const h of [0, 18, 19, 23]) edge.push(Date.UTC(2026, m, d, h, 29));
  for (let i = 0; i < 400; i++) edge.push(Date.UTC(2025, 0, 1) + r.int(900 * DAY) + r.int(DAY));
  for (const ms of edge) {
    const cutoff = r.pick([1, 5, 20, 28, 31, 0]);
    const gs = w.run(`invSellMonth_(${ms}, ${cutoff})`);
    assert.equal(sellMonth(ms, cutoff), gs, `${new Date(ms).toISOString()} cutoff ${cutoff}`);
  }
});

test('plan: identical to invPlan_ on fixed and 400 random inputs', { skip: !GS }, () => {
  const w = gsWorld(makeFixture(1));
  const r = rng(9);
  const cases: [number, number, number, { day: number; qty: number }[], { sea: number }][] = [
    [0, 100, 100, [], { sea: 80 }], [1.5, 100, 50, [{ day: 30, qty: 40 }], { sea: 80 }], [2, 0, 0, [{ day: 91, qty: 10 }, { day: 0, qty: 5 }], { sea: 0 }],
  ];
  for (let i = 0; i < 400; i++) {
    const arr = Array.from({ length: r.int(5) }, () => ({ day: r.int(160) - 10, qty: r.int(200) }));
    cases.push([r.pick([0, 0.4, 1, 2.75, r.int(100) / 7]), r.int(400) - 20, r.int(900), arr, { sea: r.pick([80, 60, 0, 120]) }]);
  }
  for (const [ads, imm, pipe, arr, set] of cases) {
    const gs = plainJson(w.run(`invPlan_(${ads}, ${imm}, ${pipe}, ${JSON.stringify(arr)}, ${JSON.stringify(set)})`));
    assert.deepEqual(plainJson(plan(ads, imm, pipe, arr, set)), gs, JSON.stringify([ads, imm, pipe, arr, set]));
  }
});

test('sales buckets: identical to invSalesBuckets_ on 40 random worlds (MCF, Cancelled, units 0, padded SKUs, old and future dates)', { skip: !GS }, () => {
  for (let seed = 1; seed <= 40; seed++) {
    const fx = makeFixture(seed);
    if (seed % 5 === 0) fx.orders.push({ ...fx.orders[0] ?? { order_id: 'x', sku: 'A', asin: null, purchased_at: null, units: 2, revenue: 3, status: 'Shipped', channel: null, mcf: false }, order_id: 'zz-future', order_date: addDays(ptDay(fx.nowMs), 2), units: 4 });
    const w = gsWorld(fx);
    const gs = plainJson(w.run('invSalesBuckets_("SP").buckets'));
    // the store hands orders back sorted by Order ID + SKU, which is the order the .gs reads them in (sums of cents are order-sensitive in the last bit)
    const sorted = [...fx.orders].sort((a, b) => (a.order_id + a.sku).localeCompare(b.order_id + b.sku));
    assert.deepEqual(plainJson(salesBuckets(sorted, ptDay(fx.nowMs))), gs, `seed ${seed}`);
  }
});

/* ---------- the whole snapshot, job against INV_STEPS.inv ---------- */

async function sameAsGs(seed: number) {
  const fx = makeFixture(seed), r = rng(seed * 7);
  const g = gsWorld(fx);
  const res = g.run<{ done: boolean; err?: string }>('INV_STEPS.inv("SP", {}, Date.now() + 600000)');
  assert.equal(res.done, true);
  const gs = g.written()!;
  const store = storeFor(fx), gw = new FakeGateway(fx, 1 + r.int(9));
  const job = makeInvStockJob({ mode: 'write', store, now: () => fx.nowMs, sleep: async () => {} });
  const out = await job.run({ job: 'inv-stock', brand: 'SP' }, ctxFor(gw, fx.nowMs));
  const got = store.stock.get('SP')!;
  assert.equal((out as any).rows, got.rows.length);
  assert.deepEqual(Object.keys(got.rows[0]), plainJson(gs.cols),`seed ${seed}: the columns, in order`);
  assert.deepEqual(got.rows, plainJson(asObjects(gs.cols, gs.rows)), `seed ${seed}`);
  assert.equal(got.at, new Date(fx.nowMs).toISOString());
}

test('the whole snapshot: identical to INV_STEPS.inv (cols, order, every figure) on 40 random worlds, Amazon paged 1-9 per page', { skip: !GS }, async () => {
  for (let seed = 1; seed <= 40; seed++) await sameAsGs(seed);
});

test('the whole snapshot: identical on 40 more worlds (other seeds, the same code)', { skip: !GS }, async () => {
  for (let seed = 101; seed <= 140; seed++) await sameAsGs(seed);
});

/* ---------- hand-checked ---------- */

const fba = (o: Partial<Record<string, any>> = {}): any => ({
  sellerSku: 'X', asin: 'B0XXXXXXX1', totalQuantity: 100,
  inventoryDetails: { fulfillableQuantity: 80, reservedQuantity: { totalReservedQuantity: 10, pendingCustomerOrderQuantity: 4 }, unfulfillableQuantity: { totalUnfulfillableQuantity: 3 },
    researchingQuantity: { totalResearchingQuantity: 2 }, inboundWorkingQuantity: 7, inboundShippedQuantity: 8, inboundReceivingQuantity: 30 }, ...o,
});
const order = (id: string, date: string, units: number, extra: Partial<OrderRow> = {}): OrderRow =>
  ({ order_id: id, sku: 'X', asin: null, purchased_at: null, order_date: date, units, revenue: units * 10, status: 'Shipped', channel: null, mcf: false, ...extra });
const ship = (id: string, o: Partial<ShipmentRow> = {}): ShipmentRow =>
  ({ fba_id: id, sku: 'X', ship_date: new Date(NOW - 20 * DAY).toISOString(), eta: null, selling_month: '2026-12', qty: 50, mode: 'Sea', status: 'Checked In', transit_days: 80, shipment_name: id, date_from: 'name', ...o });

function inputFor(over: Partial<StockInput> = {}): StockInput {
  const f: Record<string, FbaTuple> = dict<FbaTuple>();
  f.X = ['B0XXXXXXX1', 100, 80, 3, 10, 4, 7, 8, 30, 2];
  return {
    fba: f, awd: dict(), set: DEFAULT_SETTINGS, catalog: [], edits: [], now: NOW,
    orders: [order('o1', '2026-11-20', 30), order('o2', '2026-12-10', 3), order('o3', '2026-12-11', 2)],
    ships: [ship('FBA1')], ...over,
  };
}

test('hand-checked row: warehouse, sales buckets, a Checked In shipment counted once, the Air/Sea plan', () => {
  const res = buildStock(inputFor());
  assert.equal(res.rows.length, 1);
  const x = res.rows[0];
  // warehouse = fulfillable 80 + reserved 10 + researching 2 - pending 4
  assert.equal(x.warehouse, 88);
  assert.deepEqual([x.Yesterday, x.Today, x['Last 7 Days'], x['Last 14 Days'], x['Last 30 Days'], x['Last 90 Days'], x['Last 90 Days $'], x['This Month']], [3, 2, 5, 5, 35, 35, 350, 5]);
  // 50 units checked in, 30 of them already inside inbound_receiving: only 20 count as December receipts
  assert.equal(x["Dec '26 Rec."], 20);
  assert.equal(res.checkedInTrimmed, 30);
  // immediate = 88 + 30 receiving + 20 this month = 138; ads = 35/30; pipe = 100
  assert.deepEqual([x['Air DoS'], x['Air Qty'], x['Sea DoS'], x['Sea Qty']], [118, 0, 86, 105]);
  assert.deepEqual([x['Total Stock'], x.fulfillable, x.Unsellable, x.reserved, x.inbound_working, x.inbound_shipped, x.inbound_receiving, x.reserved_orders], [100, 80, 3, 10, 7, 8, 30, 4]);
});

test('hand-checked columns: the exact header list and order, month columns between "reserved" and "inbound_working"', () => {
  const res = buildStock(inputFor({ ships: [ship('FBA1', { selling_month: '2027-02', status: 'Shipped', qty: 9 }), ship('FBA2', { selling_month: '2027-01', status: 'Shipped', qty: 4 })] }));
  assert.deepEqual(res.cols, ['SKU', 'Image', 'ASIN', 'Parent ASIN', 'Color', 'Size', 'Sub-Category', 'Total Stock', 'warehouse', 'fulfillable', 'Unsellable', 'reserved',
    "Jan '27 Rec.", "Feb '27 Rec.", 'inbound_working', 'inbound_shipped', 'inbound_receiving', 'reserved_orders', 'AWD Available', 'AWD Transit', 'Yesterday', 'Today',
    'Last 7 Days', 'Last 14 Days', 'Last 30 Days', 'Last 90 Days', 'Last 90 Days $', 'This Month', 'Air DoS', 'Air Qty', 'Sea DoS', 'Sea Qty']);
  assert.deepEqual(Object.keys(res.rows[0]), res.cols);
  assert.equal(recLabel('2026-09'), "Sep '26 Rec.");
});

test('a Checked In shipment: the oldest month is trimmed first, never below zero; other statuses are not trimmed', () => {
  const ships = [ship('A', { selling_month: '2026-10', qty: 20 }), ship('B', { selling_month: '2026-11', qty: 25 }), ship('C', { selling_month: '2026-11', qty: 10, status: 'Shipped' })];
  const r = receipts(ships, () => 30, { sea: 80, cutoff: 20 }, NOW);
  assert.deepEqual(plainJson(r.recv.X), { '2026-11': 15 + 10 });      // 20 (Oct) all inside receiving, 10 of Nov's 25 too; the Shipped one stays whole
  assert.equal(r.trimmed, 30);
  assert.deepEqual(plainJson(receipts(ships, () => 0, { sea: 80, cutoff: 20 }, NOW).recv.X), { '2026-10': 20, '2026-11': 35 });
});

test('STAR-* shipments only time the AWD Transit; what no shipment explains lands on the sea day; amzn* SKUs are left out; sorted by Last 30 Days', () => {
  const f = dict<FbaTuple>();
  f.X = ['', 10, 10, 0, 0, 0, 0, 0, 0, 0]; f.Y = ['', 10, 10, 0, 0, 0, 0, 0, 0, 0]; f['AMZN.gr.1'] = ['', 5, 5, 0, 0, 0, 0, 0, 0, 0];
  const aw = dict<{ avail: number; transit: number }>();
  aw.X = { avail: 0, transit: 100 };
  const orders = [order('o1', '2026-12-05', 1, { sku: 'Y' }), order('o2', '2026-12-05', 9, { sku: 'Y' }), order('o3', '2026-12-05', 2)];
  const star = ship('STAR-1', { sku: 'X', qty: 40, eta: new Date(NOW + 20 * DAY).toISOString(), status: 'Shipped', selling_month: null });
  const res = buildStock({ ...inputFor(), fba: f, awd: aw, orders, ships: [star] });
  assert.deepEqual(res.rows.map(r => r.SKU), ['Y', 'X']);                          // Y sold 10, X sold 2; AMZN left out
  assert.equal(res.months.length, 0);                                              // a STAR line is no receipt
  const x = res.rows[1];
  // X: ads = 2/30 (l90 = l30), immediate 10, arrivals: day 20 qty 40 and day 80 qty 60 (inside the 90-day target)
  // Air DoS = round(10 / (2/30)) = 150; Sea DoS = round((10 + 100) / (2/30)) = 1650
  assert.deepEqual([x['AWD Transit'], x['Air DoS'], x['Sea DoS']], [100, 150, 1650]);
});

test('a SKU that only has a hand edit still gets a row; only a non-empty edit overrides the catalogue; both edit spellings work', () => {
  const cat = [{ sku: 'C1', asin: 'B0C', fnsku: null, parent_asin: 'PAR', title: null, brand_name: null, image_url: 'img', color: 'Red', size: 'M', sub_category: 'Kurta', listing_type: null, parent_title: null }];
  const edits = [{ sku: 'C1', field: 'color', value: 'Blue' }, { sku: 'C1', field: 'sub_category', value: 'Pants' }, { sku: 'C1', field: 'size', value: '' }, { sku: 'EDIT-ONLY', field: 'parent_asin', value: 'P2' }];
  const m = catalogMap(cat, edits);
  assert.deepEqual(plainJson(m.C1), { asin: 'B0C', parent: 'PAR', image: 'img', color: 'Blue', size: 'M', subcat: 'Pants' });
  assert.deepEqual(plainJson(m['EDIT-ONLY']), { parent: 'P2' });
  const res = buildStock(inputFor({ catalog: cat, edits }));
  assert.deepEqual(res.rows.map(r => r.SKU).sort(), ['C1', 'EDIT-ONLY', 'X']);
  const c1 = res.rows.find(r => r.SKU === 'C1')!;
  assert.deepEqual([c1.ASIN, c1['Parent ASIN'], c1.Color, c1.Size, c1['Sub-Category'], c1.Image, c1['Total Stock']], ['B0C', 'PAR', 'Blue', 'M', 'Pants', 'img', 0]);
});

test('nulls from the database never reach a figure: a null catalogue value is empty text', () => {
  const cat = [{ sku: 'N1', asin: null, fnsku: null, parent_asin: null, title: null, brand_name: null, image_url: null, color: null, size: null, sub_category: null, listing_type: null, parent_title: null }];
  const n = buildStock(inputFor({ catalog: cat })).rows.find(r => r.SKU === 'N1')!;
  assert.deepEqual([n.ASIN, n['Parent ASIN'], n.Color, n.Size, n['Sub-Category'], n.Image], ['', '', '', '', '', '']);
});

test('settings: a missing, empty or unreadable value takes its default; text numbers are numbers', () => {
  assert.deepEqual(parseSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(parseSettings({ sea: '', cutoff: 'abc', air: null, awd: '9', growth: 2 }), { ...DEFAULT_SETTINGS, awd: 9, growth: 2 });
  assert.deepEqual(parseSettings([1, 2]), DEFAULT_SETTINGS);
});

test('a shipment with a bad selling month takes the month of its ETA; one with no date at all is left out; STAR with no date lands on the sea day', () => {
  const eta = Date.UTC(2026, 11, 28);                       // after the cutoff 20 → January
  const r = receipts([ship('A', { selling_month: '2026-9', eta: new Date(eta).toISOString(), status: 'Shipped' }), ship('B', { selling_month: null, eta: null, status: 'Shipped' }),
    ship('STAR-9', { eta: null, ship_date: null, selling_month: null, qty: 7 })], () => 0, { sea: 80, cutoff: 20 }, NOW);
  assert.deepEqual(plainJson(r.recv.X), { '2027-01': 50 });
  assert.deepEqual(plainJson(r.awdArr.X), [{ day: 80, qty: 7 }]);
});

test('"__proto__" and number-like SKUs are plain SKUs', () => {
  const f = dict<FbaTuple>();
  f.__proto__ = ['', 1, 1, 0, 0, 0, 0, 0, 0, 0]; f['10'] = ['', 1, 1, 0, 0, 0, 0, 0, 0, 0];
  const res = buildStock({ ...inputFor(), fba: f, orders: [], ships: [] });
  assert.deepEqual(res.rows.map(r => r.SKU), ['10', '__proto__']);
});

test('checkStock refuses what cannot be right', () => {
  const ok = buildStock(inputFor());
  checkStock(ok);
  assert.throws(() => checkStock({ ...ok, rows: [] }), /no SKUs/);
  assert.throws(() => checkStock({ ...ok, rows: [ok.rows[0], ok.rows[0]] }), /twice/);
  assert.throws(() => checkStock({ ...ok, rows: [{ ...ok.rows[0], 'Last 30 Days': NaN }] }), /finite/);
  assert.throws(() => checkStock({ ...ok, rows: [{ ...ok.rows[0], 'Last 30 Days': Infinity }] }), /finite/);
  const lacking = { ...ok.rows[0] }; delete lacking.warehouse;
  assert.throws(() => checkStock({ ...ok, rows: [lacking] }), /no "warehouse" column/);
  assert.throws(() => checkStock({ ...ok, rows: [{ ...ok.rows[0], SKU: '' }] }), /no SKU/);
});

test('the plausibility rule: empty never; under 80% refused; 80% fine; force lifts only the 80%', () => {
  assert.match(implausible('inventory', 0, 100, true)!, /empty/);
  assert.equal(implausible('inventory', 80, 100), null);
  assert.match(implausible('inventory', 79, 100)!, /fewer than 80%/);
  assert.equal(implausible('inventory', 79, 100, true), null);
  assert.equal(implausible('inventory', 5, null), null);
  assert.equal(implausible('inventory', 5, 0), null);
});

/* ---------- what the Replenish snapshot reads ---------- */

test('the output is what repl-snap reads: every header found, figures arrive in the right fields', () => {
  const res = buildStock(inputFor({ catalog: [{ sku: 'X', asin: null, fnsku: null, parent_asin: 'PAR', title: null, brand_name: null, image_url: 'img.png', color: 'Red', size: 'M', sub_category: 'Women', listing_type: null, parent_title: null }] }));
  const x = res.rows[0];
  const table = { cols: res.cols, rows: [res.cols.map(c => x[c])], at: NOW };
  const built = buildRows('SP', table, [], [], buildHist([], 0, NOW), NOW);
  assert.equal(built.rows.length, 1);
  const o = built.rows[0];
  assert.deepEqual(built.recCols, ["Dec '26 Rec."]);
  assert.deepEqual([o.sku, o.image, o.asin, o.parent, o.color, o.size, o.subcat, o.status], ['X', 'img.png', 'B0XXXXXXX1', 'PAR', 'Red', 'M', 'Women', 'Discontinued']);
  assert.deepEqual([o.totalStock, o.warehouse, o.fulfillable, o.unsellable, o.resOrders, o.inbReceiving, o.awdAvail, o.awdTransit], [100, 88, 80, 3, 4, 30, 0, 0]);
  assert.deepEqual([o.last7, o.last14, o.last30, o.last90, o.l90amt, o.airDos, o.airQty, o.seaDos, o.seaQty], [5, 5, 35, 35, 350, 118, 0, 86, 105]);
  assert.equal(o.rec["Dec '26 Rec."], 20);
});

/* ---------- the bits that are not .gs ---------- */

test('days: the Los Angeles day, month ends, and addDays', () => {
  assert.equal(ptDay(NOW), '2026-12-11');
  assert.equal(ptDay(Date.UTC(2026, 11, 12, 8, 0)), '2026-12-12');         // 00:00 PST
  assert.equal(ptDay(Date.UTC(2026, 11, 12, 7, 59)), '2026-12-11');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.throws(() => ptDay(NaN), /real time/);
  assert.equal(sellMonth(Date.UTC(2026, 11, 28), 20), '2027-01');
  assert.equal(sellMonth(Date.UTC(2026, 11, 20, 18, 29), 20), '2026-12');
});

test('loadGs is the real file: InvSync.gs has the functions that were ported', { skip: !GS }, () => {
  const w = loadGs(['InvSync.gs'], { clock: { ms: NOW }, shop: new FakeShopify([]) });
  for (const f of ['invSalesBuckets_', 'invPlan_', 'invSellMonth_', 'invSettings_', 'invCatalogMap_', 'invTransit_']) assert.equal(w.run(`typeof ${f}`), 'function');
  assert.equal(w.run('typeof INV_STEPS.inv'), 'function');
});
