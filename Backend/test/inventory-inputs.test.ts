process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import {
  CATALOG_TAB, INV_CAT_COLS, INV_ORD_COLS, INV_SHIP_COLS, LIMITS, STOCK_LEAD, STOCK_TAIL, catalogLines, noCaches, orderLine, ordersWindow, shipLine, stockTable,
  storeCatalogSource, storeOrdersSource, storeSnapshotInputs,
} from '../src/jobs/inventory-inputs.ts';
import { makeReplSnapJob } from '../src/jobs/repl-snap-job.ts';
import { buildBrandSnapshot, type BrandInputs } from '../src/erp/rules-biz/repl-snap.ts';
import { makeOrderAuditsJob } from '../src/jobs/order-audits.ts';
import { CATALOG_TABS, skuAsinMap, skuImages } from '../src/routes/sku-pictures.ts';
import { ptToday } from '../src/lib/dates.ts';
import type { Brand, CatalogEdit, CatalogRow, OrderRow, ShipmentRow } from '../src/lib/inventory-store.ts';
import { MemInventoryStore } from './support-inventory.ts';

const NOW = Date.UTC(2026, 11, 12, 6, 30);                  // 12 Dec 2026 12:00 India; 11 Dec 22:30 in Los Angeles
const TODAY_LA = '2026-12-11';
const GS = join(import.meta.dirname, '..', '..', 'Pricing-API');
const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const mkRnd = (seed: number) => { let s = seed; return (n: number) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >> 8) % n; }; };   // high bits: the low ones of this generator repeat
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const DAYMS = 86_400_000;

/* ------------------------------------------------------------------ the column orders are InvSync's own */

test('the column orders and tab names are the ones in InvSync.gs and the route', () => {
  const f = join(GS, 'InvSync.gs');
  if (!existsSync(f)) return;
  const src = read(f);
  const arr = (name: string) => [...src.match(new RegExp('var ' + name + ' = \\[(.*?)\\];'))![1].matchAll(/'([^']*)'/g)].map(m => m[1]);
  assert.deepEqual([...INV_ORD_COLS], arr('INV_ORD_COLS'));
  assert.deepEqual([...INV_SHIP_COLS], arr('INV_SHIP_COLS'));
  assert.deepEqual([...INV_CAT_COLS], arr('INV_CAT_COLS'));
  const seg = src.slice(src.indexOf('var cols = ['), src.indexOf("'Sea Qty']") + 10);
  let at = -1;
  for (const n of [...STOCK_LEAD, ...STOCK_TAIL]) { const i = seg.indexOf(`'${n}'`); assert.ok(i > at, `${n} is in the .gs header order`); at = i; }
  assert.equal(src.match(/SP:\s*\{[^}]*catTab: '([^']*)'/)![1], CATALOG_TAB.SP);
  assert.equal(src.match(/CPC:\s*\{[^}]*catTab: '([^']*)'/)![1], CATALOG_TAB.CPC);
  assert.deepEqual(CATALOG_TAB, CATALOG_TABS);
});

/* ------------------------------------------------------------------ the row mappers */

const ord = (o: Partial<OrderRow> = {}): OrderRow => ({ order_id: '111-1', sku: 'S1', asin: 'B0AAAAAAA1', purchased_at: '2026-11-10T08:15:30+00:00', order_date: '2026-11-10', units: 2, revenue: 59.9,
  status: 'Shipped', channel: 'Amazon.com', mcf: false, ...o });
const shp = (o: Partial<ShipmentRow> = {}): ShipmentRow => ({ fba_id: 'FBA1', sku: 'S1', ship_date: '2026-11-01T00:00:00Z', eta: '2026-12-20T00:00:00Z', selling_month: 'Jan 2027', qty: 40, mode: 'Sea',
  status: 'In Transit', transit_days: 80, shipment_name: 'STAR-1', date_from: 'created', ...o });
const cat = (sku: string, o: Partial<CatalogRow> = {}): CatalogRow => ({ sku, asin: 'B0AAAAAAA1', fnsku: 'X0' + sku, parent_asin: 'B0PARENT01', title: 'T ' + sku, brand_name: 'Ridhi', image_url: 'http://i/' + sku,
  color: 'Red', size: 'M', sub_category: 'Kurta', listing_type: 'Child', parent_title: 'PT', ...o });

test('an order line: INV_ORD_COLS order, ISO purchase time, LA day as stored, MCF as the word', () => {
  assert.deepEqual(orderLine(ord()), ['111-1', '2026-11-10T08:15:30.000Z', '2026-11-10', 'S1', 'B0AAAAAAA1', 2, 59.9, 'Shipped', 'Amazon.com', '']);
  assert.deepEqual(orderLine(ord({ mcf: true, asin: null, status: null, channel: null, purchased_at: null })), ['111-1', '', '2026-11-10', 'S1', '', 2, 59.9, '', '', 'MCF']);
  assert.equal(orderLine(ord({ revenue: '12.50' as unknown as number }))[6], 12.5);
});
test('an order line that cannot be read is refused, not guessed', () => {
  for (const bad of [{ order_id: '' }, { sku: ' ' }, { order_date: '2026-13-40' }, { order_date: '10/11/2026' }, { units: NaN }, { revenue: 'x' as unknown as number }, { purchased_at: 'yesterday' }])
    assert.throws(() => orderLine(ord(bad)), Error, JSON.stringify(bad));
  assert.throws(() => orderLine(null as unknown as OrderRow));
});
test('a shipment line: INV_SHIP_COLS order, dates in ms, blanks as empty text', () => {
  assert.deepEqual(shipLine(shp()), [Date.UTC(2026, 10, 1), Date.UTC(2026, 11, 20), 'Jan 2027', 'FBA1', 'S1', 40, 'Sea', 'In Transit', 80, 'STAR-1', 'created']);
  assert.deepEqual(shipLine(shp({ ship_date: null, eta: null, transit_days: null, mode: null, status: null, shipment_name: null, date_from: null, selling_month: null })), ['', '', '', 'FBA1', 'S1', 40, '', '', '', '', '']);
  for (const bad of [{ fba_id: '' }, { sku: '' }, { eta: 'soon' }, { qty: NaN }]) assert.throws(() => shipLine(shp(bad)), Error, JSON.stringify(bad));
});

test('the catalogue: INV_CAT_COLS order and the catedit rule (non-empty edit wins; unknown field / unknown SKU ignored; duplicates refused)', () => {
  const rows = catalogLines([cat('A'), cat('B', { asin: null, image_url: null })], []);
  assert.deepEqual(rows[0], ['A', 'B0AAAAAAA1', 'X0A', 'B0PARENT01', 'T A', 'Ridhi', 'http://i/A', 'Red', 'M', 'Kurta', '', 'Child', 'PT']);
  assert.deepEqual([rows[1][1], rows[1][6]], ['', '']);
  const edits: CatalogEdit[] = [
    { sku: 'A', field: 'parent', value: 'P2' }, { sku: 'A', field: 'image', value: 'http://new' }, { sku: 'A', field: 'color', value: '' }, { sku: 'A', field: 'size', value: null },
    { sku: 'A', field: 'subcat', value: 'Saree' }, { sku: 'A', field: 'title', value: 'ignored' }, { sku: 'ZZ', field: 'color', value: 'Blue' }, { sku: 'B', field: 'sub_category', value: 'Top' },
    { sku: 'B', field: 'image_url', value: 'http://b' },
  ];
  const out = catalogLines([cat('A'), cat('B')], edits);
  assert.deepEqual([out[0][3], out[0][6], out[0][7], out[0][8], out[0][9], out[0][4]], ['P2', 'http://new', 'Red', 'M', 'Saree', 'T A']);
  assert.deepEqual([out[1][9], out[1][6]], ['Top', 'http://b']);
  assert.equal(out.length, 2);
  assert.throws(() => catalogLines([cat('A'), cat('A')], []), /twice/);
  assert.throws(() => catalogLines([cat('')], []), /empty/);
});

test('the stock columns: SKU first, InvSync order, receipts in calendar order, other keys sorted; rows follow; missing = empty', () => {
  const t = stockTable([
    { SKU: 'B', Image: 'i', 'Total Stock': 1, "Jan '27 Rec.": 5, "Dec '26 Rec.": 3, 'Last 7 Days': 2, zzz: 'x' },
    { SKU: 'A', 'Air Qty': 4, aaa: 1, "Nov '26 Rec.": null, 'AWD Transit': true },
  ], 123);
  assert.deepEqual(t.cols, ['SKU', 'Image', 'Total Stock', "Nov '26 Rec.", "Dec '26 Rec.", "Jan '27 Rec.", 'AWD Transit', 'Last 7 Days', 'Air Qty', 'aaa', 'zzz']);
  assert.deepEqual(t.rows[0], ['B', 'i', 1, '', 3, 5, '', 2, '', '', 'x']);
  assert.deepEqual(t.rows[1], ['A', '', '', '', '', '', true, '', 4, 1, '']);
  assert.equal(t.at, 123);
  assert.deepEqual(stockTable([{ SKU: 'A', b: 1, a: 2 }], 1).cols, ['SKU', 'a', 'b']);
});
test('the stock is refused when a row has no SKU, repeats a SKU, holds a nested value, or the set has too many columns', () => {
  assert.throws(() => stockTable([{ SKU: '' }], 1), /empty/);
  assert.throws(() => stockTable([{ x: 1 }], 1), /empty/);
  assert.throws(() => stockTable([{ SKU: 'A' }, { SKU: 'A' }], 1), /twice/);
  assert.throws(() => stockTable([{ SKU: 'A', n: { a: 1 } }], 1), /nested/);
  assert.throws(() => stockTable([[1] as unknown as Record<string, unknown>], 1), /not an object/);
  const wide: Record<string, unknown> = { SKU: 'A' };
  for (let i = 0; i <= LIMITS.maxStockCols; i++) wide['c' + i] = 1;
  assert.throws(() => stockTable([wide], 1), /columns/);
});

/* ------------------------------------------------------------------ (1) the snapshot inputs */

const COLS_GS = ['SKU', 'Image', 'ASIN', 'Parent ASIN', 'Color', 'Size', 'Sub-Category', 'Total Stock', 'warehouse', 'fulfillable', 'Unsellable', 'reserved'];
const TAIL_GS = ['inbound_working', 'inbound_shipped', 'inbound_receiving', 'reserved_orders', 'AWD Available', 'AWD Transit', 'Yesterday', 'Today', 'Last 7 Days', 'Last 14 Days', 'Last 30 Days',
  'Last 90 Days', 'Last 90 Days $', 'This Month', 'Air DoS', 'Air Qty', 'Sea DoS', 'Sea Qty'];
const ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

async function fixedStore() {
  const s = new MemInventoryStore();
  await s.setStock('SP', [
    { SKU: 'S1', Image: 'http://i/S1', ASIN: 'B0AAAAAAA1', 'Total Stock': 50, warehouse: 40, fulfillable: 40, Unsellable: 0, reserved: 0, "Jan '27 Rec.": 30, 'AWD Available': 0, 'Last 30 Days': 30, 'Last 90 Days': 90, 'Last 90 Days $': 9000 },
    { SKU: 'S2', 'Total Stock': 0, 'Last 30 Days': 0, 'Last 90 Days': 0, 'Sub-Category': 'Women' },
    { SKU: 'TOTAL', 'Total Stock': 999 },
  ], '2026-12-12T03:00:00Z');
  await s.upsertShipments('SP', [shp(), shp({ fba_id: 'FBA2', ship_date: null, eta: null })]);
  await s.upsertCatalog('SP', [cat('S1'), cat('S2')]);
  await s.upsertOrders('SP', [
    ord({ order_id: 'O1', sku: 'S1', order_date: '2026-11-10', units: 3 }), ord({ order_id: 'O2', sku: 'S1', order_date: '2026-12-01', purchased_at: '2026-12-01T10:00:00Z', units: 1 }),
    ord({ order_id: 'O3', sku: 'S1', order_date: '2026-12-02', purchased_at: '2026-12-02T10:00:00Z', mcf: true }), ord({ order_id: 'O0', sku: 'S1', order_date: '2024-05-05' }),
  ]);
  return s;
}

test('forBrand: stock, shipments, catalogue and the months of orders, in the shapes repl-snap reads', async () => {
  const s = await fixedStore();
  const i = await storeSnapshotInputs(s, { now: () => NOW }).forBrand('SP');
  assert.equal(i.inv!.cols[0], 'SKU');
  assert.deepEqual(i.inv!.cols.slice(0, 5), ['SKU', 'Image', 'ASIN', 'Sub-Category', 'Total Stock']);
  assert.equal(i.inv!.at, Date.parse('2026-12-12T03:00:00Z'));
  assert.equal(i.inv!.rows.length, 3);
  assert.equal(i.ships.length, 2);
  assert.equal(i.ships[0][0], Date.UTC(2026, 10, 1));
  assert.deepEqual(i.cat.map(r => r[0]), ['S1', 'S2']);
  assert.deepEqual(i.orders.months, ['2026-11', '2026-12']);     // the 2024 order is outside the window the snapshot reads
  assert.equal((await i.orders.read('2026-12')).length, 2);
  assert.deepEqual(await i.orders.read('2026-10'), []);
  await assert.rejects(i.orders.read('Dec 2026'), /not a month/);
  assert.equal(i.orders.at, NOW);
  const mcf = (await i.orders.read('2026-12')).find(r => r[0] === 'O3')!;
  assert.equal(mcf[9], 'MCF');
  // the snapshot is built from it
  const snap = await buildBrandSnapshot('SP', i, NOW);
  assert.deepEqual(snap.rows.map(r => r.sku), ['S1', 'S2']);                 // TOTAL is skipped by the rules
  assert.equal(snap.rows[0].category, 'A');
  assert.equal(snap.rows[1].stopped, true);                                  // sub-category Women
  assert.equal(snap.histDiag.scanned, 3);
  assert.deepEqual(snap.catalogSkus, ['S1', 'S2']);
  assert.deepEqual(snap.recCols, ["Jan '27 Rec."]);
});

test('no stock rows: inv is null (and repl-snap then refuses with "no inventory stored")', async () => {
  const s = new MemInventoryStore();
  await s.upsertCatalog('CPC', [cat('C1')]);
  const i = await storeSnapshotInputs(s, { now: () => NOW }).forBrand('CPC');
  assert.equal(i.inv, null); assert.deepEqual(i.ships, []); assert.equal(i.cat.length, 1); assert.deepEqual(i.orders.months, []);
  await assert.rejects(buildBrandSnapshot('CPC', i, NOW), /no inventory stored for CPC/);
});

test('a partial set is never handed over: any failing read, a broken row or an oversized set throws', async () => {
  for (const m of ['getStock', 'getShipments', 'getCatalog', 'getCatalogEdits', 'getOrders']) {
    const s = await fixedStore(); s.failNext.add(m);
    await assert.rejects(storeSnapshotInputs(s, { now: () => NOW }).forBrand('SP'), new RegExp(`store ${m} failed`), m);
  }
  await assert.rejects(storeSnapshotInputs(await fixedStore()).forBrand('XX' as Brand), /unknown brand/);
  const withBad = async (f: (s: MemInventoryStore) => Promise<unknown>, re: RegExp) => { const s = await fixedStore(); await f(s); await assert.rejects(storeSnapshotInputs(s, { now: () => NOW }).forBrand('SP'), re); };
  await withBad(s => s.upsertOrders('SP', [ord({ order_id: 'BAD', order_date: '2026-11-11', revenue: Number.NaN })]), /revenue/);
  await withBad(s => s.upsertShipments('SP', [shp({ fba_id: 'F9', eta: 'never' })]), /ETA/);
  await withBad(async s => { s.stock.get('SP')!.rows.push({ SKU: 'S1' }); }, /twice/);
  await withBad(async s => { s.stock.get('SP')!.at = 'not a time'; }, /snapshot time/);
  // rows but no time at all
  const s2 = await fixedStore();
  s2.getStock = async () => ({ rows: [{ SKU: 'A' }], at: null });
  await assert.rejects(storeSnapshotInputs(s2, { now: () => NOW }).forBrand('SP'), /snapshot time/);
  // size limits
  const L = LIMITS as unknown as Record<string, number>, keep = { ...L };
  try {
    for (const [k, re] of [['maxShips', /shipments/], ['maxCat', /catalogue/], ['maxStock', /stock/], ['maxOrders', /orders/]] as const) {
      L[k] = 1;
      await assert.rejects(storeSnapshotInputs(await fixedStore(), { now: () => NOW }).forBrand('SP'), re, k);
      L[k] = keep[k];
    }
  } finally { Object.assign(L, keep); }
});

test('the order window: from the month repl-snap needs (never before 2025-01-01) to today in Los Angeles; nothing outside it', async () => {
  assert.deepEqual(ordersWindow(NOW), { from: '2025-08-01', to: TODAY_LA });
  assert.equal(ordersWindow(Date.UTC(2025, 5, 1)).from, '2025-01-01');
  const s = new MemInventoryStore();
  await s.setStock('SP', [{ SKU: 'S1' }], '2026-12-12T00:00:00Z');
  await s.upsertOrders('SP', [ord({ order_id: 'a', order_date: '2025-07-31' }), ord({ order_id: 'b', order_date: '2025-08-01' }), ord({ order_id: 'c', order_date: TODAY_LA }), ord({ order_id: 'd', order_date: '2026-12-12' })]);
  const i = await storeSnapshotInputs(s, { now: () => NOW }).forBrand('SP');
  assert.deepEqual(i.orders.months, ['2025-08', '2026-12']);
  assert.deepEqual((await i.orders.read('2026-12')).map(r => r[0]), ['c']);
});

/* ---- random fixtures: the store-built inputs and hand-built InvSync-shaped inputs give the SAME snapshot ---- */

function world(seed: number) {
  const rnd = mkRnd(seed), brand: Brand = rnd(2) ? 'SP' : 'CPC';
  const nSku = 1 + rnd(14), skus = Array.from({ length: nSku }, (_, i) => (rnd(12) === 0 ? 'AMZN-' : 'SKU-') + i);
  const months: string[] = [];
  for (let k = -1; k < 6; k++) { const d = new Date(Date.UTC(2026, 11 + k, 1)); if (rnd(2)) months.push(`${ABBR[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)} Rec.`); }
  const num = (max: number) => (rnd(4) === 0 ? 0 : rnd(max)), asNum = (n: number) => (rnd(9) === 0 ? String(n).replace(/(\d)(\d{3})$/, '$1,$2') : n);
  const stock = skus.map((sku, i) => {
    const r: Record<string, unknown> = { SKU: sku, 'Total Stock': asNum(num(300)), warehouse: num(200), fulfillable: num(200), Unsellable: num(5), reserved: num(5), inbound_receiving: num(20), reserved_orders: num(5),
      'AWD Available': num(50), 'AWD Transit': num(80), 'Last 7 Days': num(20), 'Last 14 Days': num(40), 'Last 30 Days': num(120), 'Last 90 Days': num(400), 'Last 90 Days $': num(40000), Image: 'http://i/' + i,
      ASIN: 'B0' + String(i).padStart(8, '0'), 'Sub-Category': ['Kurta', 'Women', 'Quilt Cover', 'Dresses', 'Sheet'][rnd(5)], Color: ['Red', 'Blue'][rnd(2)], Size: ['S', 'M'][rnd(2)] };
    for (const m of months) if (rnd(2)) r[m] = num(60);
    for (const k of Object.keys(r)) if (k !== 'SKU' && rnd(25) === 0) delete r[k];
    return r;
  });
  const orders: OrderRow[] = [];
  for (let i = rnd(70); i > 0; i--) {
    const at = NOW - rnd(440 * 24 * 60) * 60_000, sku = skus[rnd(nSku)];
    orders.push({ order_id: 'O' + orders.length, sku, asin: rnd(5) ? 'B0' + sku.slice(-3).padStart(8, '0') : null, purchased_at: rnd(8) ? new Date(at).toISOString() : null, order_date: ptToday(at),
      units: rnd(5), revenue: rnd(300) / 4, status: ['Shipped', 'Cancelled', 'Pending', null][rnd(4)], channel: ['Amazon.com', null][rnd(2)], mcf: rnd(6) === 0 });
  }
  const ships: ShipmentRow[] = [];
  for (let i = rnd(10); i > 0; i--) {
    const eta = rnd(3) ? new Date(NOW + (rnd(120) - 10) * DAYMS).toISOString() : null;
    ships.push(shp({ fba_id: 'F' + i, sku: skus[rnd(nSku)], eta, ship_date: rnd(3) ? new Date(NOW - rnd(90) * DAYMS).toISOString() : null, qty: rnd(100), shipment_name: rnd(2) ? 'STAR-' + i : 'plain', mode: 'AWD' }));
  }
  const catalog = skus.filter(() => rnd(4) !== 0).map(s => cat(s)), edits: CatalogEdit[] = catalog.filter(() => rnd(3) === 0).map(c => ({ sku: c.sku, field: 'color', value: 'Edited' }));
  return { brand, stock, orders, ships, catalog, edits, at: new Date(NOW - rnd(48) * 3_600_000).toISOString() };
}

/** the inputs as InvSync's Firestore sets hold them, built here without the code under test */
function legacyInputs(w: ReturnType<typeof world>): BrandInputs {
  const recs = [...new Set(w.stock.flatMap(r => Object.keys(r)).filter(k => / Rec\.$/.test(k)))]
    .sort((a, b) => { const k = (l: string) => Number(l.slice(5, 7)) * 100 + ABBR.indexOf(l.slice(0, 3)); const y = (l: string) => Number(l.slice(5, 7)); return y(a) - y(b) || ABBR.indexOf(a.slice(0, 3)) - ABBR.indexOf(b.slice(0, 3)) || k(a) - k(b); });
  const cols = [...COLS_GS, ...recs, ...TAIL_GS];
  const byMonth = new Map<string, unknown[][]>();
  for (const o of w.orders) {
    const line = [o.order_id, o.purchased_at ? new Date(o.purchased_at).toISOString() : '', o.order_date, o.sku, o.asin ?? '', o.units, o.revenue, o.status ?? '', o.channel ?? '', o.mcf ? 'MCF' : ''];
    const ym = o.order_date.slice(0, 7); byMonth.set(ym, [...(byMonth.get(ym) || []), line]);
  }
  return {
    inv: { cols, rows: w.stock.map(r => cols.map(c => (r[c] == null ? '' : r[c]))), at: Date.parse(w.at) },
    ships: w.ships.map(r => [r.ship_date ? Date.parse(r.ship_date) : '', r.eta ? Date.parse(r.eta) : '', r.selling_month ?? '', r.fba_id, r.sku, r.qty, r.mode ?? '', r.status ?? '', r.transit_days ?? '', r.shipment_name ?? '', r.date_from ?? '']),
    cat: w.catalog.map(c => [c.sku]),
    orders: { at: NOW, months: [...byMonth.keys()].sort(), read: async (ym: string) => byMonth.get(ym) || [] },
  };
}

test('40 random fixtures: the snapshot built from the store equals the snapshot built from InvSync-shaped inputs (and the job runs dry on it)', async () => {
  let built = 0, withOrders = 0, withStopped = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const w = world(seed * 7919);
    const s = new MemInventoryStore();
    if (!w.stock.some(r => !/^amzn/i.test(String(r.SKU)))) w.stock.push({ SKU: 'KEEP-1', 'Total Stock': 5, 'Last 90 Days': 9 });
    await s.setStock(w.brand, clone(w.stock), w.at);
    if (w.ships.length) await s.upsertShipments(w.brand, w.ships);
    if (w.catalog.length) await s.upsertCatalog(w.brand, w.catalog);
    if (w.orders.length) await s.upsertOrders(w.brand, w.orders);
    s.edits.push(...w.edits.map(e => ({ ...e, brand: w.brand })));
    const mine = await storeSnapshotInputs(s, { now: () => NOW }).forBrand(w.brand);
    const a = await buildBrandSnapshot(w.brand, mine, NOW), b = await buildBrandSnapshot(w.brand, legacyInputs(w), NOW);
    // the store hands the catalogue over in SKU order, InvSync kept it in sheet order: only the ORDER of catalogSkus (a list in the header doc) may differ
    assert.deepEqual({ ...a, catalogSkus: [...a.catalogSkus].sort() }, { ...b, catalogSkus: [...b.catalogSkus].sort() }, `seed ${seed}`);
    built++; if (a.histDiag.scanned) withOrders++; if (a.stoppedN) withStopped++;
    // the catalogue handed over carries the edits (checked on the rows, not through the snapshot)
    const edited = new Set(w.edits.map(e => e.sku));
    for (const r of mine.cat) assert.equal(r[7], edited.has(String(r[0])) ? 'Edited' : 'Red', `seed ${seed} ${r[0]}`);
    // the real job, dry, on the same inputs
    const job = makeReplSnapJob({ mode: 'dry', inputs: { forBrand: b2 => storeSnapshotInputs(s, { now: () => NOW }).forBrand(b2) }, current: async () => ({ SP: null, CPC: null }), now: () => NOW });
    const res = await (job.run as any)({ job: 'repl-snap', brand: w.brand }, {});
    assert.equal(res.rows, 0);
    assert.equal(res.details.brands[0].rows, a.rows.length, `seed ${seed} job rows`);
    assert.equal(res.details.brands[0].compare.onlyNewCount, a.rows.length);
  }
  assert.equal(built, 40); assert.ok(withOrders > 10 && withStopped > 3, `the fixtures exercise orders (${withOrders}) and stopped SKUs (${withStopped})`);
});

test('the job over both brands: a brand with no stock fails loudly (nothing written, nothing guessed)', async () => {
  const s = await fixedStore();
  const job = makeReplSnapJob({ mode: 'dry', inputs: storeSnapshotInputs(s, { now: () => NOW }), current: async () => ({ SP: null, CPC: null }), now: () => NOW });
  await assert.rejects((job.run as any)({ job: 'repl-snap' }, {}), /CPC: no inventory stored for CPC/);
});

/* ------------------------------------------------------------------ (2) order audits */

async function ordersStore() {
  const s = new MemInventoryStore();
  await s.upsertOrders('SP', [
    ord({ order_id: 'A1', sku: 'S1', asin: 'B0AAAAAAA1', order_date: '2026-11-10' }), ord({ order_id: 'A1', sku: 'S1-alt', asin: 'B0AAAAAAA1', order_date: '2026-11-10' }),   // the same order line twice (two SKUs, one ASIN)
    ord({ order_id: 'A2', sku: 'S2', asin: 'B0AAAAAAA2', order_date: '2026-11-11', channel: 'Amazon.com.mx' }), ord({ order_id: 'A3', sku: 'S3', asin: 'B0AAAAAAA3', order_date: TODAY_LA, mcf: true }),
    ord({ order_id: 'OLD', sku: 'S4', order_date: '2024-12-31' }), ord({ order_id: 'FUT', sku: 'S5', order_date: '2026-12-12' }),
  ]);
  await s.upsertOrders('CPC', [ord({ order_id: 'C1', sku: 'C', order_date: '2026-11-12' })]);
  return s;
}

test('the Orders rows: window since 2025-01-01 to today in Los Angeles, oldest day first, columns A..J', async () => {
  const s = await ordersStore();
  const src = storeOrdersSource(s, { now: () => NOW });
  const rows = await src.rows('SP');
  assert.deepEqual(rows.map(r => r[0]), ['A1', 'A1', 'A2', 'A3']);                     // 2024 and tomorrow-in-LA are outside
  assert.deepEqual(rows.map(r => r[3]), ['S1', 'S1-alt', 'S2', 'S3']);
  assert.ok(rows.every(r => r.length === 10));
  assert.equal(rows[2][8], 'Amazon.com.mx'); assert.equal(rows[3][9], 'MCF'); assert.equal(rows[0][2], '2026-11-10');
  assert.deepEqual((await src.rows('CPC')).map(r => r[0]), ['C1']);
  assert.deepEqual((await storeOrdersSource(s, { from: '2026-11-11', to: '2026-11-11' }).rows('SP')).map(r => r[0]), ['A2']);
  assert.deepEqual(await storeOrdersSource(s, { now: () => NOW }).rows('SP').then(r => r.length), 4);
});
test('the Orders source refuses: bad dates, a backwards window, an unknown brand, a failing or oversized store; an empty window is []', async () => {
  const s = await ordersStore();
  assert.throws(() => storeOrdersSource(s, { from: '2025-1-1' }), /from must be/);
  assert.throws(() => storeOrdersSource(s, { to: 'today' }), /to must be/);
  await assert.rejects(storeOrdersSource(s, { from: '2026-12-01', to: '2026-11-01' }).rows('SP'), /backwards/);
  await assert.rejects(storeOrdersSource(s).rows('XX' as Brand), /unknown brand/);
  s.failNext.add('getOrders');
  await assert.rejects(storeOrdersSource(s).rows('SP'), /store getOrders failed/);
  assert.deepEqual(await storeOrdersSource(await ordersStore(), { from: '2020-01-01', to: '2020-01-02' }).rows('SP'), []);
  const L = LIMITS as unknown as Record<string, number>, keep = L.maxOrders;
  try { L.maxOrders = 2; await assert.rejects(storeOrdersSource(await ordersStore(), { now: () => NOW }).rows('SP'), /orders/); } finally { L.maxOrders = keep; }
  const bad = await ordersStore(); await bad.upsertOrders('SP', [ord({ order_id: 'X', order_date: '2026-11-11', units: Number.NaN })]);
  await assert.rejects(storeOrdersSource(bad, { now: () => NOW }).rows('SP'), /units/);
});

test('noCaches answers null for both names', async () => {
  assert.equal(await noCaches.read('daily'), null); assert.equal(await noCaches.read('weekly'), null);
});

test('the real order-audits job, dry, on the store rows: the duplicate is found, the clean brand is ok, missing caches are told', async () => {
  const s = await ordersStore();
  const job = makeOrderAuditsJob({ orders: storeOrdersSource(s, { now: () => NOW }), caches: noCaches, sink: { put: async () => { throw new Error('dry must not write'); } }, mode: 'dry' });
  const ctx: any = { now: () => NOW, env: () => '' };
  const sp = await (job.run as any)({ job: 'order-audits', brand: 'SP', args: { days: 60 } }, ctx);
  const fact = (k: string) => sp.details.docs.find((d: any) => d.path === 'orderAudits/SP_' + k);
  assert.equal(fact('dup').status, 'fail'); assert.match(fact('dup').headline, /1/);
  assert.equal(fact('daily').status, 'fail'); assert.equal(fact('daily').headline, 'the daily cache was never written');
  assert.equal(fact('weekly').status, 'fail'); assert.match(fact('weekly').headline, /cache/);
  assert.equal(sp.rows, 0);
  const cpc = await (job.run as any)({ job: 'order-audits', brand: 'CPC', args: { kinds: ['dup'] } }, ctx);
  assert.equal(cpc.details.docs[0].status, 'ok');
  // a store that fails is an 'error' check, never an 'ok'
  s.failNext.add('getOrders');
  const down = await (job.run as any)({ job: 'order-audits', brand: 'SP', args: { kinds: ['dup'] } }, ctx);
  assert.equal(down.details.docs[0].status, 'error'); assert.match(down.details.docs[0].error, /getOrders failed/);
});

/* ------------------------------------------------------------------ (3) the SKU pictures catalogue */

test('catalogue tabs: "Catalog" for SP and "CPC Catalog" for CPC, header first (SKU col A, ASIN col B); another name is an unknown tab', async () => {
  const s = new MemInventoryStore();
  await s.upsertCatalog('SP', [cat('S1'), cat('S2', { asin: null })]); await s.upsertCatalog('CPC', [cat('C1')]);
  s.edits.push({ brand: 'SP', sku: 'S1', field: 'image', value: 'http://edited' });
  const src = storeCatalogSource(s);
  const sp = await src.load('SP', 'Catalog');
  assert.deepEqual(sp.rows![0], [...INV_CAT_COLS]);
  assert.deepEqual(sp.rows!.slice(1).map(r => [r[0], r[1]]), [['S1', 'B0AAAAAAA1'], ['S2', '']]);
  assert.equal(sp.rows![1][6], 'http://edited');
  assert.deepEqual((await src.load('CPC', 'CPC Catalog')).rows!.map(r => r[0]), ['SKU', 'C1']);
  assert.deepEqual(await src.load('SP', 'CPC Catalog'), { rows: null, tabsSeen: ['Catalog'] });
  assert.deepEqual(await src.load('CPC', 'Catalog'), { rows: null, tabsSeen: ['CPC Catalog'] });
  assert.deepEqual(await src.load('SP', 'Orders'), { rows: null, tabsSeen: ['Catalog'] });
  assert.deepEqual((await src.load('CPC', 'CPC Catalog')).rows!.length, 2);
  const empty = await storeCatalogSource(new MemInventoryStore()).load('SP', 'Catalog');
  assert.deepEqual(empty.rows, [[...INV_CAT_COLS]]);                                     // the route says "that tab is empty"
  await assert.rejects(src.load('XX' as Brand, 'Catalog'), /unknown brand/);
  s.failNext.add('getCatalogEdits');
  await assert.rejects(src.load('SP', 'Catalog'), /getCatalogEdits failed/);
  s.failNext.add('getCatalog');
  await assert.rejects(src.load('SP', 'Catalog'), /getCatalog failed/);
  const dup = new MemInventoryStore(); await dup.upsertCatalog('SP', [cat('S1')]);
  dup.getCatalog = async () => [cat('S1'), cat('S1')];
  await assert.rejects(storeCatalogSource(dup).load('SP', 'Catalog'), /twice/);
  const L = LIMITS as unknown as Record<string, number>, keep = L.maxCat;
  try { L.maxCat = 1; await assert.rejects(storeCatalogSource(s).load('SP', 'Catalog'), /catalogue/); } finally { L.maxCat = keep; }
});

const imgFor = (a: string) => (a.charCodeAt(9) % 3 === 0 ? '' : 'https://m.media/' + a + '.jpg');
const failFor = (first: string) => first.charCodeAt(9) % 7 === 0;
function skuWorld(tabs: { R: unknown[][] | null; C: unknown[][] | null }) {
  const calls: string[] = [], sleeps = { n: 0 };
  const ctx: any = vm.createContext({ console, __tabs: JSON.stringify({ R: tabs.R && { rows: tabs.R }, C: tabs.C && { rows: tabs.C } }), __calls: calls, __sleeps: sleeps, __img: imgFor, __fail: failFor, __want: '' });
  vm.runInContext(`const RIDHI_SHEET_ID = 'R', CPC_SHEET_ID = 'C';
    const Utilities = { sleep: () => { __sleeps.n++; } };
    const __T = JSON.parse(__tabs);
    function bookOpen_(id) { const t = __T[id];
      return { getSheetByName: () => t ? { getLastRow: () => t.rows.length, getLastColumn: () => t.rows.reduce((m, r) => Math.max(m, r.length), 0),
        getRange: (r, c, nr, nc) => ({ getValues: () => t.rows.slice(r - 1, r - 1 + nr).map(x => { const o = x.slice(c - 1, c - 1 + nc); while (o.length < nc) o.push(''); return o; }) }) } : null,
        getSheets: () => ['Orders', 'Settings'].map(x => ({ getName: () => x })) }; }
    function lhImages_(csv) { __calls.push(csv); const list = csv.split(','); if (__fail(list[0])) throw new Error('boom');
      const d = {}; list.forEach(a => { const u = __img(a); if (u) d[a] = u; }); return { ok: true, images: d }; }`, ctx);
  vm.runInContext(read(join(GS, 'SkuPictures.gs')), ctx);
  return { calls, sleeps, ask: (want: string) => { ctx.__want = want; return JSON.parse(vm.runInContext('JSON.stringify(skuImages_(__want))', ctx)); } };
}

test('40 random catalogues: the imgsku logic on the store tabs answers exactly what the real SkuPictures.gs answers on the same tabs', async () => {
  if (!existsSync(join(GS, 'SkuPictures.gs'))) return;
  let pairs = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const rnd = mkRnd(seed * 104729), s = new MemInventoryStore();
    const key = () => 'B0' + Array.from({ length: 8 }, () => 'ABCDEFGHIJ0123456789'[rnd(20)]).join('');
    for (const brand of ['SP', 'CPC'] as Brand[]) {
      const n = rnd(5) === 0 ? 0 : 1 + rnd(30);
      await s.upsertCatalog(brand, Array.from({ length: n }, (_, i) => cat((brand === 'SP' ? 'Sku-' : 'cpc-') + i, { asin: rnd(6) === 0 ? null : rnd(8) === 0 ? 'short' : key() })));
    }
    const src = storeCatalogSource(s);
    const tabs = { R: (await src.load('SP', 'Catalog')).rows, C: (await src.load('CPC', 'CPC Catalog')).rows };
    const want = Array.from({ length: 1 + rnd(40) }, () => (rnd(3) ? 'sku-' : 'CPC-') + rnd(40)).join(',');
    const g = skuWorld(clone(tabs)), theirs = g.ask(want);
    const calls: string[] = []; let sleeps = 0;
    const mine = await skuImages(want, { catalog: src, images: async asins => { calls.push(asins.join(',')); if (failFor(asins[0])) throw new Error('boom'); return Object.fromEntries(asins.filter(a => imgFor(a)).map(a => [a, imgFor(a)])); }, sleep: async () => { sleeps++; } });
    assert.deepEqual(clone(mine.answer), theirs, `seed ${seed}`);
    assert.deepEqual(calls, g.calls, `seed ${seed} calls`); assert.equal(sleeps, g.sleeps.n);
    pairs += (await skuAsinMap(src)).diag.reduce((t, d) => t + d.n, 0);
  }
  assert.ok(pairs > 100, `the fixtures carry SKU-ASIN pairs (${pairs})`);
});
