process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import {
  num, ymIn, recYM, daysToMonth, projShort, buildHist, buildRows, buildBrandSnapshot, checkInputs, histMonths, snapshotDocs, staleChunkPaths,
  implausible, diffRows, chunked, REPL, type BrandInputs, type Brand,
} from '../src/erp/rules-biz/repl-snap.ts';

const NOW = Date.UTC(2026, 11, 12, 6, 30);                  // Sat 12 Dec 2026, 12:00 India time
const DAY = 86_400_000;
const plain = (x: unknown) => JSON.parse(JSON.stringify(x));

/* ---------------- hand-checked pieces ---------------- */
test('num: commas and spaces dropped, rubbish is 0', () => {
  assert.equal(num('1,234.5'), 1234.5); assert.equal(num(' 7 '), 7); assert.equal(num(''), 0); assert.equal(num(undefined), 0); assert.equal(num('abc'), 0); assert.equal(num(null), 0);
});

test('recYM: month labels', () => {
  assert.equal(recYM("Jan '27 Rec."), '2027-01'); assert.equal(recYM('Dec 26 Rec.'), '2026-12'); assert.equal(recYM('mar27 rec'), '2027-03');
  assert.equal(recYM('Xyz 27 Rec.'), null); assert.equal(recYM('Recommended'), null);
});

test('ymIn: the month in India time and in UTC', () => {
  const t = Date.UTC(2026, 10, 30, 20, 0);                  // 30 Nov 20:00 UTC = 1 Dec 01:30 India
  assert.equal(ymIn('Asia/Kolkata', t), '2026-12'); assert.equal(ymIn('UTC', t), '2026-11');
});

test('projShort: units short at the lowest point, hand-checked', () => {
  assert.equal(projShort(10, 1, [{ day: 5, qty: 3 }], 20), 7);              // 10-5=5, +3=8, then 8-15=-7
  assert.equal(projShort(10, 1, [{ day: 5, qty: 30 }], 20), 0);             // the arrival saves it
  assert.equal(projShort(10, 0, [], 20), 0);                                 // no sales, no shortage
  assert.equal(projShort(10, 1, [{ day: 0, qty: 99 }, { day: 25, qty: 99 }], 20), 10);   // day 0 and beyond the target do not count
  assert.equal(projShort(10, 1, undefined, 90), 80);
});

test('daysToMonth: from now to the 1st of the month (UTC), rounded', () => { assert.equal(daysToMonth('2027-02', NOW), 51); });

const COLS = ['SKU', 'Total Stock', 'Warehouse', 'Last 30 Days', 'Last 90 Days', 'Last 90 Days $'];
const noHist = () => buildHist([], 0, NOW);
const one = (cols: string[], row: unknown[], ships: unknown[][] = [], hist = noHist()) => buildRows('SP', { cols, rows: [row], at: NOW - 1000 }, ships, [], hist, NOW).rows[0];

test('a selling SKU running short: category A, air + sea, hand-checked', () => {
  const r = one(COLS, ['K1', 40, 40, 60, 180, 18000]);
  assert.equal(r.category, 'A'); assert.equal(r.monthlyAmt, 6000); assert.equal(r.avgSale, 2); assert.equal(r.coverDos, 20);
  assert.deepEqual([r.airReq, r.seaReq, r.awdReq, r.decision], [140, 60, 0, 'Air+Sea']);       // s90 = 180-40, s120 = 200, month = 60
  assert.equal(r.awdTransfer, false); assert.deepEqual(r.inflow, { m: 0, awd: 0, awdDay: null, fut: [] });
});

test('plenty of cover: decision OK; 120+ days cover with a thin tail asks AWD', () => {
  assert.equal(one(COLS, ['K2', 1000, 1000, 30, 90, 9000]).decision, 'OK');             // run 1/day, cover 1000 days
  const r = one([...COLS, 'Jun 27 Rec.'], ['K3', 130, 130, 30, 90, 9000, 0]);            // run 1/day, 130 days cover, nothing coming: short 20 at 150
  assert.deepEqual([r.decision, r.awdReq, r.airReq, r.seaReq], ['AWD', 20, 0, 0]);
});

test('the sheet total row, amzn placeholders and empty SKUs are left out; a missing value is 0 / "undefined" as the .gs gives', () => {
  const t = buildRows('SP', { cols: COLS, rows: [['TOTAL', 1, 1, 1, 1, 1], ['AMZN.gid.X', 1, 1, 1, 1, 1], ['', 1, 1, 1, 1, 1], ['ok', 1]], at: 0 }, [], [], noHist(), NOW);
  assert.deepEqual(t.rows.map(r => r.sku), ['ok']);
  assert.equal(t.rows[0].totalStock, 1); assert.equal(t.rows[0].last90, 0);
  const u = buildRows('SP', { cols: ['Color', 'SKU'], rows: [['red']], at: 0 }, [], [], noHist(), NOW);        // a short row: the SKU cell is missing
  assert.equal(u.rows[0].sku, 'undefined');                                                                    // quirk kept
});

test('"Women" / "Dress" sub-categories are stopped: listed on Amazon, not stocked in India', () => {
  const r = one([...COLS, 'Sub-Category'], ['W1', 5, 5, 0, 0, 0, ' Women ']);
  assert.deepEqual([r.status, r.stopped, r.stopReason], ['Discontinued', true, '"Women" is listed on Amazon but not stocked in India']);
  assert.equal(one([...COLS, 'Sub-Category'], ['W2', 5, 5, 0, 0, 0, 'Kurta']).stopped, false);
});

test('this month\'s receipt counts now, a later month is an arrival; the label is shortened', () => {
  const r = one([...COLS, 'Dec 26 Rec.', 'Feb 27 Rec.', 'Nov 26 Rec.'], ['R1', 10, 10, 30, 90, 9000, 25, 40, 99]);
  assert.deepEqual(r.inflow, { m: 25, awd: 0, awdDay: null, fut: [{ l: 'Feb 27', q: 40, d: 51 }] });         // November (past) is ignored
  assert.deepEqual(r.rec, { 'Dec 26 Rec.': 25, 'Feb 27 Rec.': 40, 'Nov 26 Rec.': 99 });
});

test('AWD in transit: matched to STAR-* shipments (ETA, or ship date + 80 days), the rest lands on day 80', () => {
  const ships = [
    [0, NOW + 10 * DAY, '', 'STAR-1', 'T1', 60, 'AWD'],                         // ETA given
    [NOW - 70 * DAY, 0, '', 'x', 'T1', 30, 'AWD', '', '', 'STAR-2'],            // no ETA: ship date + 80 days = day 10; the name is in column 9
    [0, NOW + 5 * DAY, '', 'FBA-9', 'T1', 500, 'Air'],                          // not a STAR shipment
  ];
  const r = one([...COLS, 'AWD Transit', 'AWD Available'], ['T1', 0, 0, 30, 90, 9000, 100, 0], ships);
  assert.deepEqual(r.inflow, { m: 0, awd: 100, awdDay: 10, fut: [] });
  const none = one([...COLS, 'AWD Transit'], ['T2', 0, 0, 30, 90, 9000, 100], []);
  assert.equal(none.inflow.awdDay, 80);
});

test('AWD transfer flag: AWD stock on hand and less than 30 days at the FBA side', () => {
  const c = [...COLS, 'AWD Available'];
  assert.equal(one(c, ['F1', 10, 10, 30, 90, 9000, 50]).awdTransfer, true);       // run 1, FBA side 10 < 30
  assert.equal(one(c, ['F2', 40, 40, 30, 90, 9000, 50]).awdTransfer, false);
  assert.equal(one(c, ['F3', 0, 0, 0, 0, 0, 50]).awdTransfer, false);             // no sales
});

test('year history: units per SKU, MCF / cancelled / zero left out, hand-checked', () => {
  const o = (sku: string, when: string, date: string, units: number, status = 'Shipped', mcf: unknown = 0) => ['O', when, date, sku, 'A', units, 1, status, 'Amazon', mcf];
  const h = buildHist([{ ym: '2026-11', rows: [o('X', '2026-11-20T10:00:00Z', '2026-11-20', 6), o('X', '', '2026-11-21', 1), o('X', 'z', '2026-11-22', 10, 'Shipped', 'MCF'), o('X', 'z', '2026-11-22', 10, 'Cancelled'), o('X', 'z', '2026-11-22', 0), o('', 'z', '2026-11-22', 3)] },
    { ym: '2026-10', rows: [o('X', '2026-10-05T10:00:00Z', '2026-10-05', 4)] }], 77, NOW);
  assert.deepEqual([h.map.X.flat, h.map.X.months, h.map.X.recon], [11 / 365, 2, 11 / (2 * 30.4)]);
  assert.equal(h.map.X.lastMs, Date.parse('2026-11-21T12:00:00Z'));                // no purchase time: the date at 12:00 UTC
  assert.deepEqual(h.diag, { cached: false, builtAt: new Date(NOW).toISOString(), scanned: 7, skus: 1, ordersAt: 77 });
  assert.deepEqual(h.map.X.lym, [0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 7, 0]);             // units per month, same month last year .. last month
});

test('out of stock: a long-out SKU takes its year average, a recent one its recent speed', () => {
  const hist = (lastMs: number, flat: number, recon: number, months: number) => ({ map: { O1: { flat, recon, months, lastMs } }, diag: { cached: false as const, builtAt: '', scanned: 0, skus: 1, ordersAt: 0 } });
  const c = [...COLS];
  const d = one(c, ['O1', 0, 0, 0, 0, 0], [], hist(NOW - 3 * DAY, 0.5, 0.9, 6));
  assert.deepEqual([d.category, d.oosLong, d.oosYear, d.avgSale, d.avgHist], ['D', false, false, 0.9, true]);   // no sales, history current (sold 3 days ago): not "long out"
  const long = one(c, ['O1', 0, 0, 0, 0, 0], [], hist(NOW - 60 * DAY, 0.5, 0.9, 6));
  assert.deepEqual([long.oosLong, long.oosYear, long.avgSale, long.yrUnits, long.yrMonths, long.oosDays], [true, true, 0.9, 183, 6, undefined]);   // history not current: daysSince unknown
  const stale = one(c, ['O1', 0, 0, 0, 40, 100], [], hist(NOW - 10 * DAY, 0.1, 0.2, 3));
  assert.deepEqual([stale.category, stale.oosLong, stale.avgSale], ['C', true, 0.2]);                             // last 30 days zero, history 10 days old (> 3): treated as long out
  const recent = one(c, ['O1', 0, 0, 0, 40, 100], [], hist(NOW - 1 * DAY, 0.1, 0.2, 3));
  assert.deepEqual([recent.oosLong, recent.inStockDays, recent.oosDays, recent.avgSale], [true, 89, 1, 0.45]);   // sold yesterday: speed over the 89 days it was in stock
});

/* ---------------- rules: the documents, the plausibility rule, the diff ---------------- */
test('implausible: empty is never written; under 80% of the current is refused unless forced', () => {
  assert.match(implausible(0, 100)!, /empty/); assert.match(implausible(0, 100, true)!, /empty/);             // force never lifts "empty"
  assert.match(implausible(79, 100)!, /fewer than 80%/); assert.equal(implausible(80, 100), null); assert.equal(implausible(79, 100, true), null);
  assert.equal(implausible(5, null), null); assert.equal(implausible(5, 0), null); assert.match(implausible(NaN, 10)!, /empty/);
});

test('snapshotDocs: chunk sizes, header counts, slim and shop copies, order of the two lists', () => {
  const rows = Array.from({ length: 1501 }, (_, i) => ({ sku: 'S' + i, image: i ? 'img' : '', color: 'c', size: '', subcat: 'k', status: '', warehouse: 3, fulfillable: i % 5, category: 'A', totalStock: 1, awdAvail: 0, awdTransit: 0, last90: 1, last30: 1, asin: 'a', parent: 'p', extra: 1 }));
  const d = snapshotDocs('SP', { rows, recCols: ['Dec 26 Rec.'], catalogSkus: ['S1'], histDiag: { x: 1 }, invAt: NOW - 5000, stoppedN: 0 }, NOW);
  assert.deepEqual(d.counts, { full: 3, slim: 1, shop: 2 });
  assert.deepEqual(d.rowDocs.map(x => x.p), ['replrows/SP_0', 'replrows/SP_1', 'replrows/SP_2', 'replslimrows/SP_0', 'replshoprows/SP_0', 'replshoprows/SP_1']);
  assert.deepEqual(d.headerDocs.map(x => x.p), ['repl/SP', 'replslim/SP', 'replshop/SP']);
  assert.equal(d.rowDocs[0].v.r.length, 700); assert.equal(d.rowDocs[2].v.r.length, 101);
  const [h, sl, sh] = d.headerDocs.map(x => x.v);
  assert.deepEqual([h.chunks, h.n, h.rows, h.source, h.at], [3, 1501, null, 'fabricrush-inventory', new Date(NOW).toISOString()]);
  assert.deepEqual([sl.chunks, sl.n, sh.chunks, sh.n, sh.dataAt], [1, 1501, 2, 1501, new Date(NOW - 5000).toISOString()]);
  assert.equal(sh.ful.S7, 2); assert.equal(Object.keys(sh.ful).length, 1501);
  assert.equal(d.rowDocs[3].v.r[0].extra, undefined);                                                 // slim has only its fields
  assert.equal('image' in d.rowDocs[4].v.r[0], false);                                                // shop leaves out empty text (image '' of row 0)
  assert.equal('image' in d.rowDocs[4].v.r[1], true);
});

test('chunked: an empty list is one empty document; a document over the size limit is refused', () => {
  assert.deepEqual(chunked('replrows', 'SP', [], 700), [{ p: 'replrows/SP_0', v: { r: [] } }]);
  const huge = [{ sku: 'x', note: 'y'.repeat(REPL.maxDocChars) }];
  assert.throws(() => snapshotDocs('SP', { rows: huge, recCols: [], catalogSkus: [], histDiag: {}, invAt: 0, stoppedN: 0 }, NOW), /too big for one document/);
});

test('staleChunkPaths: only chunks a smaller snapshot no longer uses', () => {
  assert.deepEqual(staleChunkPaths('SP', { full: 2, slim: 1, shop: 1 }, { full: 4, slim: 1, shop: 2 }), ['replrows/SP_2', 'replrows/SP_3', 'replshoprows/SP_1']);
  assert.deepEqual(staleChunkPaths('SP', { full: 4, slim: 1, shop: 1 }, { full: 2, slim: 1, shop: 1 }), []);
});

test('diffRows: same / changed fields / only on one side / repeated SKUs by occurrence', () => {
  const a = [{ sku: 'A', x: 1 }, { sku: 'B', x: 1 }, { sku: 'C', x: 1 }, { sku: 'D', x: 1 }, { sku: 'D', x: 2 }];
  const b = [{ sku: 'A', x: 1 }, { sku: 'B', x: 2, y: 3 }, { sku: 'E', x: 1 }, { sku: 'D', x: 1 }, { sku: 'D', x: 9 }];
  const d = diffRows(a, b);
  assert.deepEqual([d.newRows, d.storedRows, d.same, d.changed, d.onlyNew, d.onlyStored, d.onlyNewCount], [5, 5, 2, 2, ['C'], ['E'], 1]);
  assert.deepEqual(d.byField, { x: 2, y: 1 }); assert.deepEqual(d.samples.map(s => s.sku), ['B', 'D']);
  assert.equal(diffRows([], []).same, 0);
});

test('inputs are guarded: no inventory, rubbish shapes and over-limit sizes are refused', async () => {
  const ok = (): BrandInputs => ({ inv: { cols: COLS, rows: [['A', 1, 1, 1, 1, 1]], at: 1 }, ships: [], cat: [], orders: { at: 0, months: [], read: async () => [] } });
  await buildBrandSnapshot('SP', ok(), NOW);
  await assert.rejects(buildBrandSnapshot('SP', { ...ok(), inv: null }, NOW), /no inventory stored for SP yet/);
  await assert.rejects(buildBrandSnapshot('SP', { ...ok(), inv: { cols: COLS, rows: [], at: 1 } }, NOW), /no inventory stored/);
  await assert.rejects(buildBrandSnapshot('SP', { ...ok(), inv: { cols: 'x' as any, rows: [[]], at: 1 } }, NOW), /no inventory stored/);
  await assert.rejects(buildBrandSnapshot('SP', { ...ok(), ships: 'x' as any }, NOW), /shipments/);
  await assert.rejects(buildBrandSnapshot('SP', { ...ok(), cat: [1] as any }, NOW), /catalogue/);
  await assert.rejects(buildBrandSnapshot('SP', { ...ok(), orders: null as any }, NOW), /orders are not readable/);
  await assert.rejects(buildBrandSnapshot('SP', { ...ok(), orders: { at: 0, months: ['2026-11'], read: async () => 'x' as any } }, NOW), /not a list of rows/);
  await assert.rejects(buildBrandSnapshot('SP', null as any, NOW), /no snapshot inputs/);
  assert.throws(() => checkInputs('SP', { ...ok(), inv: { cols: COLS, rows: new Array(REPL.maxInvRows + 1).fill([]), at: 1 } }), /over the limit/);
});

test('only the order months that matter are read (from the month 15 months back)', async () => {
  assert.deepEqual(histMonths(['2025-08', '2025-09', '2026-11', '2025-10'], NOW), ['2025-09', '2025-10', '2026-11']);
  const read: string[] = [];
  await buildBrandSnapshot('SP', { inv: { cols: COLS, rows: [['A', 1, 1, 1, 1, 1]], at: 1 }, ships: [], cat: [], orders: { at: 0, months: ['2025-01', '2026-11'], read: async ym => { read.push(ym); return []; } } }, NOW);
  assert.deepEqual(read, ['2026-11']);
});

/* ---------------- the .gs functions, run as written, against the port ---------------- */
const GS = join(import.meta.dirname, '..', '..', 'Pricing-API', 'ReplSnap.gs'), SBM = join(import.meta.dirname, '..', '..', 'Pricing-API', 'SbMirror.gs');
const haveGs = existsSync(GS) && existsSync(SBM);
const cut = (src0: string, from: string, to: string) => { const src = src0.replace(/\r\n/g, '\n'); const i = src.indexOf(from); assert.ok(i >= 0, from); const j = src.indexOf(to, i); assert.ok(j > i, to); return src.slice(i, j); };

interface Fx { b: Brand; sets: Record<string, { idx: any; rows: unknown[][] }>; docs: Record<string, any>; old: { full: number; slim: number; shop: number } }

function genFx(seed: number, b: Brand): Fx {
  let s = seed; const rnd = (n: number) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >> 4) % n; };
  const pick = <T,>(a: T[]): T => a[rnd(a.length)];
  const numCell = (max: number): unknown => { const k = rnd(10); if (k < 2) return ''; if (k < 4) return String(rnd(max)); if (k < 5) return '1,' + String(100 + rnd(899)); return rnd(max); };
  const recPool = ['Oct 26 Rec.', 'Nov 26 Rec.', 'Dec 26 Rec.', 'Jan 27 Rec.', 'Feb 27 Rec.', "Mar '27 Rec", 'Apr 27 Rec.', 'May 27 Rec.', 'Jun 27 Rec.', 'Nov 27 Rec.', 'Xyz 27 Rec.'];
  const recs = recPool.filter(() => rnd(2) === 0);
  const cols = ['SKU', 'Image', 'ASIN', 'Parent ASIN', 'Color', 'Size', pick(['Sub-Category', 'Sub Category']), 'Total Stock', 'Warehouse', 'Fulfillable', 'Unsellable', pick(['Reserved_Orders', 'Reserved Orders']),
    pick(['Inbound_Receiving', 'Inbound Receiving']), 'AWD Available', 'AWD Transit', 'Last 7 Days', 'Last 14 Days', 'Last 30 Days', 'Last 90 Days', 'Last 90 Days $', 'Air DOS', 'Air Qty', 'Sea DOS', 'Sea Qty', ...recs, 'Rec.', 'Recommended'];
  if (rnd(5) === 0) cols.push('Color');
  const subs = ['Kurta', 'Women', 'Dress', 'Dresses', 'Lamp Shade', 'Quilt', 'Chair Pad', 'Seat Cushion', 'Cushion Insert', 'Curtain', ' women ', 'Pillow'];
  const n = 6 + rnd(24), skus: string[] = [];
  const rows: unknown[][] = [];
  for (let i = 0; i < n; i++) {
    const k = rnd(30);
    const sku = k === 0 ? 'TOTAL' : k === 1 ? 'AMZN.gid.' + i : k === 2 ? '' : k === 3 ? '  S' + i + '  ' : 'S' + i;
    if (sku.trim() && !/^total$|^amzn/i.test(sku.trim())) skus.push(sku.trim());
    const sales = rnd(4) === 0 ? 0 : 1;
    const row = cols.map(c => {
      const l = c.toLowerCase();
      if (l === 'sku') return sku;
      if (l === 'image') return rnd(3) ? 'http://img/' + i : '';
      if (l === 'asin') return 'B0' + i; if (l === 'parent asin') return 'P' + (i % 4); if (l === 'color') return pick(['Red', ' Blue ', 'Green']); if (l === 'size') return pick(['S', 'M', 'L', '']);
      if (l.startsWith('sub')) return pick(subs);
      if (l === 'last 30 days') return sales ? numCell(120) : 0; if (l === 'last 90 days') return sales ? numCell(360) : 0; if (l === 'last 90 days $') return sales ? numCell(120000) : 0;
      if (l.startsWith('last')) return numCell(80);
      if (/rec\.?\s*$/.test(l) && !/^rec/.test(l)) return rnd(3) ? numCell(200) : 0;
      if (l === 'rec.' || l === 'recommended') return 'zz';
      return numCell(rnd(2) ? 60 : 400);
    });
    if (rnd(20) === 0) row.length = rnd(row.length);
    rows.push(row);
  }
  const sets: Fx['sets'] = {}, docs: Fx['docs'] = {};
  sets['inv/' + b] = { idx: { cols, at: NOW - 3_600_000 }, rows };
  const ships: unknown[][] = [];
  for (const sku of skus) for (let k = rnd(3); k > 0; k--) {
    const star = rnd(3) > 0, inName9 = rnd(2) === 0;
    ships.push([rnd(4) ? NOW - rnd(100) * DAY : 0, rnd(3) ? NOW + (rnd(120) - 20) * DAY : 0, 'Jan', star && !inName9 ? 'STAR-' + rnd(99) : 'FBA' + rnd(99), sku, rnd(5) ? 1 + rnd(120) : 0, 'AWD', 'Shipped', '', star && inName9 ? ' STAR-x' : 'n', '']);
  }
  sets['ship/' + b] = { idx: { n: 1 }, rows: ships };
  const cat: unknown[][] = [];
  for (let i = 0; i < n + 3; i++) cat.push([rnd(4) ? pick(skus.length ? skus : ['q']).toLowerCase() : rnd(2) ? '' : ' X' + i + ' ', 'B0']);
  sets['cat/' + b] = { idx: { n: 1 }, rows: cat };
  const months: Record<string, number> = {}, ordMonths = ['2025-06', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
  const recent = rnd(3) > 0;
  for (const ym of ordMonths) {
    months[ym] = 1;
    if (!rnd(6)) continue;
    const rowsM: unknown[][] = [];
    const maxDay = ym === '2026-12' ? (recent ? 12 : 5) : 28;
    for (let k = rnd(18); k > 0; k--) {
      const late = ym === '2026-12' && recent;                                   // orders in the last 2-3 days: the history is "current"
      const dd = late ? String(10 + rnd(3)) : String(1 + rnd(maxDay)).padStart(2, '0'), date = ym + '-' + dd;
      const when = rnd(8) === 0 ? pick(['', 'garbage']) : date + 'T' + String(late ? rnd(6) : rnd(24)).padStart(2, '0') + ':00:00Z';
      rowsM.push(['O' + k, when, rnd(10) ? date : '', pick(skus.length ? skus : ['q']), 'B0', rnd(6) === 0 ? 0 : 1 + rnd(5), 100, rnd(8) === 0 ? 'Cancelled' : 'Shipped', 'Amazon.in', pick([0, 0, 0, 1, 'MCF'])]);
    }
    sets['ord/' + b + '_' + ym] = { idx: { n: 1 }, rows: rowsM };
  }
  docs['idx/ord_' + b] = { months, at: NOW - 7200_000 };
  return { b, sets, docs, old: { full: rnd(8), slim: rnd(3), shop: rnd(4) } };
}

const inputsOf = (fx: Fx): BrandInputs => {
  const inv = fx.sets['inv/' + fx.b];
  return { inv: { cols: inv.idx.cols, rows: inv.rows, at: inv.idx.at }, ships: fx.sets['ship/' + fx.b]?.rows ?? [], cat: fx.sets['cat/' + fx.b]?.rows ?? [],
    orders: { at: fx.docs['idx/ord_' + fx.b].at, months: Object.keys(fx.docs['idx/ord_' + fx.b].months), read: async ym => fx.sets[`ord/${fx.b}_${ym}`]?.rows ?? [] } };
};

function gsContext(fx: Fx) {
  const gs = readFileSync(GS, 'utf8'), sbm = readFileSync(SBM, 'utf8');
  const ctx: any = vm.createContext({ console, __now: NOW, __fx: JSON.stringify(fx) });
  vm.runInContext(`const RD = Date; Date = class extends RD { constructor(...a) { if (a.length === 0) super(__now); else super(...a); } static now() { return __now; } };
    const FX = JSON.parse(__fx); const __commits = [];
    const Utilities = { formatDate(d, tz, fmt) { const x = new RD(d.getTime() + (tz === 'Asia/Kolkata' ? 19800000 : 0)); return x.getUTCFullYear() + '-' + String(x.getUTCMonth() + 1).padStart(2, '0'); } };
    function invGet_(p) { return FX.docs[p] === undefined ? null : FX.docs[p]; }
    function invReadSet_(coll, base, idxName) { const s = FX.sets[coll + '/' + base]; return s ? { idx: s.idx, rows: s.rows } : { idx: null, rows: [] }; }
    function invSettings_() { return {}; }
    function invPut_() {}
    function rsChunksNow_(path) { return path.indexOf('repl/') === 0 ? FX.old.full : path.indexOf('replslim/') === 0 ? FX.old.slim : FX.old.shop; }
    function rsCommit_(w) { __commits.push(w); }`, ctx);
  vm.runInContext(cut(gs, 'var REPL_SNAP = {', '/* ---------- Firestore of the Replenish app'), ctx);
  vm.runInContext(cut(gs, 'function rsName_', 'function rsCommit_'), ctx);
  vm.runInContext(cut(gs, '/* ---------- inputs ---------- */', '/** Write the three copies'), ctx);
  vm.runInContext(cut(gs, '/** Write the three copies', '/** Step `repl`'), ctx);
  vm.runInContext(cut(sbm, 'function sbmDec_', '/** After a Firestore commit'), ctx);
  return ctx;
}

const FIXTURES: Fx[] = [];
for (let i = 0; i < 41; i++) FIXTURES.push(genFx(1000 + i * 7919, i % 2 ? 'CPC' : 'SP'));

test('the rows are identical to ReplSnap.gs (replSnapRows_ run as written) on 41 fixtures', { skip: !haveGs && 'ReplSnap.gs not found' }, async () => {
  let rowsSeen = 0, withHistCurrent = 0, awd = 0, stopped = 0;
  for (const [i, fx] of FIXTURES.entries()) {
    const ctx = gsContext(fx);
    const theirs = JSON.parse(vm.runInContext(`JSON.stringify(replSnapRows_(${JSON.stringify(fx.b)}))`, ctx));
    const mine = plain(await buildBrandSnapshot(fx.b, inputsOf(fx), NOW));
    assert.deepEqual(mine, theirs, `fixture ${i} (${fx.b})`);
    rowsSeen += mine.rows.length; stopped += mine.stoppedN; if (mine.histDiag.histCurrent) withHistCurrent++;
    awd += mine.rows.filter((r: any) => r.awdTransfer || r.inflow.awdDay !== null).length;
  }
  assert.ok(rowsSeen > 300 && stopped > 0 && withHistCurrent > 3 && awd > 5, `the fixtures must exercise the rules (rows ${rowsSeen}, stopped ${stopped}, hist current ${withHistCurrent}, awd ${awd})`);
});

test('the documents are identical to ReplSnap.gs (replSnapWrite_ run as written): same paths, same values, rows before headers, same stale chunks', { skip: !haveGs && 'ReplSnap.gs not found' }, async () => {
  for (const [i, fx] of FIXTURES.entries()) {
    const ctx = gsContext(fx);
    const out = JSON.parse(vm.runInContext(`(function () { const d = replSnapRows_(${JSON.stringify(fx.b)}); replSnapWrite_(${JSON.stringify(fx.b)}, d);
      const dec = function (w) { return w.update ? { put: w.update.name.split('/documents/')[1], v: (function () { const o = {}; Object.keys(w.update.fields).forEach(function (k) { o[k] = sbmDec_(w.update.fields[k]); }); return o; })() } : { del: w['delete'].split('/documents/')[1] }; };
      return JSON.stringify(__commits.map(function (c) { return c.map(dec); })); })()`, ctx));
    assert.equal(out.length, 2, 'two commits: rows, then headers');
    const mineSnap = await buildBrandSnapshot(fx.b, inputsOf(fx), NOW);
    const mine = snapshotDocs(fx.b, mineSnap, NOW), stale = staleChunkPaths(fx.b, mine.counts, fx.old);
    assert.deepEqual(out[0].filter((x: any) => x.put).map((x: any) => ({ p: x.put, v: x.v })), plain(mine.rowDocs), `rows fixture ${i}`);
    assert.deepEqual(out[0].filter((x: any) => x.del).map((x: any) => x.del).sort(), [...stale].sort(), `stale fixture ${i}`);
    assert.deepEqual(out[1].map((x: any) => ({ p: x.put, v: x.v })), plain(mine.headerDocs), `headers fixture ${i}`);
  }
});

test('the plain functions match the .gs on odd values', { skip: !haveGs && 'ReplSnap.gs not found' }, () => {
  const ctx = gsContext(FIXTURES[0]);
  for (const v of ['1,234.5', ' 7 ', '', null, undefined, 'abc', '1e3', '-4', 12, '٣']) assert.equal(vm.runInContext(`rsNum_(${JSON.stringify(v) ?? 'undefined'})`, ctx), num(v), String(v));
  for (const l of ["Jan '27 Rec.", 'Dec 26 Rec.', 'Xyz 27 Rec.', 'Recommended', 'sep26', 'FEB   28 rec']) assert.equal(vm.runInContext(`rsRecYM_(${JSON.stringify(l)})`, ctx), recYM(l), l);
  for (const [im, ads, arr, t] of [[10, 1, [{ day: 5, qty: 3 }], 20], [0, 2, [{ day: 3, qty: 4 }, { day: 1, qty: 1 }], 90], [5, 0.5, [], 150], [-3, 1, [{ day: 10, qty: 5 }], 30]] as const)
    assert.equal(vm.runInContext(`rsProjShort_(${im}, ${ads}, ${JSON.stringify(arr)}, ${t})`, ctx), projShort(im, ads, arr as any, t));
});
