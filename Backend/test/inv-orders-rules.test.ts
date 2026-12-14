process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { gsPath, haveGs, rng, plainJson, type Rng } from './support-shopify.ts';
import {
  ORD, ORD_COLS, addDaysStr, compareOrders, dedupeWindow, invPick, invTsv, isDay, num, ordBody, ordMergeMonths, ordParse, ptDay, ptOffset, ptToday,
  reportShape, toOrderRows, tooManyBad, noSkips, type GsOrderRow,
} from '../src/jobs/inv-orders-rules.ts';
import type { OrderRow } from '../src/lib/inventory-store.ts';

const GS = haveGs('InvSync.gs', 'SpApi.gs');
const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 12, 18, 0, 0);          // Sat 12 Dec 2026, 10:00 in Los Angeles

/* ---------- the REAL InvSync.gs in a vm, with Apps Script's services replaced by small fakes ---------- */

/** Utilities.formatDate for the formats InvSync's order functions use — written independently of the TypeScript (offset from the
 *  wall clock minus the real clock, not from Intl's offset name). */
function formatDate(d: Date, tz: string, fmt: string): string {
  const p: Record<string, number> = {};
  for (const x of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(d)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  const two = (n: number) => String(n).padStart(2, '0');
  switch (fmt) {
    case 'yyyy-MM-dd': return `${p.year}-${two(p.month)}-${two(p.day)}`;
    case 'yyyy-MM': return `${p.year}-${two(p.month)}`;
    case 'Z': {
      const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second), real = Math.floor(d.getTime() / 1000) * 1000;
      const min = Math.round((wall - real) / 60000), a = Math.abs(min);
      return (min < 0 ? '-' : '+') + two(Math.floor(a / 60)) + two(a % 60);
    }
    default: throw new Error('formatDate: format not stubbed ' + fmt);
  }
}

function loadInv(clock: { ms: number }) {
  class Pinned extends Date {
    constructor(...a: any[]) { if (a.length === 0) super(clock.ms); else super(...(a as [number])); }
    static now() { return clock.ms; }
  }
  const g: any = {
    Date: Pinned, ACTIVE_PREFIX: 'SP',
    Utilities: { formatDate, sleep() { /* none */ } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
  };
  const ctx = vm.createContext(g);
  for (const f of ['SpApi.gs', 'InvSync.gs']) vm.runInContext(readFileSync(gsPath(f), 'utf8'), ctx, { filename: f });
  // InvSync's own Firestore functions are replaced by recorders; the merge logic around them is the real one
  vm.runInContext(`var __old = {}, __w = {}; invGet_ = function () { return null; }; invPut_ = function () {};
    invReadSet_ = function (c, base) { return { rows: __old[base] || [] }; };
    invWriteSet_ = function (c, base, idx, rows) { __w[base] = rows; };`, ctx);
  return { ctx, clock, run: <T = any>(code: string) => vm.runInContext(code, ctx) as T };
}
/** Plain JSON where undefined stays visible (a missing cell is not the same as an empty one). */
const canon = (v: unknown): any => JSON.parse(JSON.stringify(v, (_k, x) => (x === undefined ? '__undefined__' : x)));

/* ---------- random report fixtures ---------- */

const PURCH = [
  (r: Rng, ms: number) => new Date(ms).toISOString(),
  (r: Rng, ms: number) => new Date(ms).toISOString().replace('.000Z', '+00:00'),
  (r: Rng, ms: number) => new Date(ms).toISOString().slice(0, 10),
  (r: Rng, ms: number) => new Date(ms).toISOString().slice(0, 19) + '-08:00',
  () => '', () => 'not a date', () => '2026-13-45T00:00:00Z', () => '12/05/2026',
];
function randomReport(r: Rng, seed: number): string {
  const cols = ['amazon-order-id', 'merchant-order-id', 'purchase-date', 'last-updated-date', 'order-status', 'fulfillment-channel', 'sales-channel', 'sku', 'asin', 'quantity', 'item-price', 'currency'];
  const head = cols.map(c => r.chance(0.2) ? ` ${c.toUpperCase()} ` : c);
  if (r.chance(0.08)) head.splice(r.int(head.length), 1);                 // a missing column
  const eol = r.chance(0.3) ? '\r\n' : '\n';
  const lines = [head.join('\t')];
  const n = r.int(60);
  const ids = Array.from({ length: 1 + r.int(25) }, (_, i) => `111-${seed}${i}-0000001`);
  for (let i = 0; i < n; i++) {
    const ms = NOW - r.int(70 * DAY) + r.int(DAY);
    const rec: Record<string, string> = {
      'amazon-order-id': r.chance(0.04) ? '' : r.pick(ids), 'merchant-order-id': 'm', 'purchase-date': r.pick(PURCH)(r, ms), 'last-updated-date': 'x',
      'order-status': r.pick(['Shipped', 'Cancelled', 'Pending', 'Shipped - Delivered to Buyer', '']),
      'fulfillment-channel': r.pick(['Amazon', 'Merchant']), 'sales-channel': r.pick(['Amazon.com', 'Non-Amazon', 'non-amazon US', '']),
      sku: r.pick(['KUR-RED-M', 'KUR-RED-L', 'PNT-BLU-S', ' padded ', 'A', '']), asin: r.pick(['B0AAA', 'B0BBB', '']),
      quantity: r.pick(['1', '1', '2', '3', '', 'x', '1.5', '0', ' 4']), 'item-price': r.pick(['10.00', '12.50', '', 'abc', '1,234.5', '0.00', '7.333', '-3']), currency: 'USD',
    };
    const row = cols.map(c => rec[c]);
    if (r.chance(0.05)) row.length = r.int(row.length);                    // a short line
    lines.push(row.join('\t'));
    if (r.chance(0.06)) lines.push('');                                    // a blank line
  }
  return lines.join(eol) + (r.chance(0.5) ? eol : '');
}
const HEAD = 'amazon-order-id\tmerchant-order-id\tpurchase-date\tlast-updated-date\torder-status\tfulfillment-channel\tsales-channel\tsku\tasin\tquantity\titem-price';
const line = (id: string, purchase: string, sku: string, qty: string | number, price: string | number, status = 'Shipped', chan = 'Amazon.com', asin = 'B0X') =>
  [id, 'm', purchase, 'u', status, 'Amazon', chan, sku, asin, qty, price].join('\t');

/* ---------- days and the report window ---------- */

test('Los Angeles day, add days, offsets: hand-checked, including the clock-change days', () => {
  assert.equal(ptToday(NOW), '2026-12-12');
  assert.equal(ptToday(Date.UTC(2026, 11, 12, 7, 59, 59)), '2026-12-11');          // 23:59:59 PST the day before
  assert.equal(ptToday(Date.UTC(2026, 11, 12, 8, 0, 0)), '2026-12-12');
  assert.equal(ptDay(new Date('2026-07-01T06:59:59Z')), '2026-06-30');              // PDT: UTC-7
  assert.equal(addDaysStr('2026-12-12', -19), '2026-11-23');
  assert.equal(addDaysStr('2026-02-28', 1), '2026-03-01');
  assert.equal(addDaysStr('2024-02-28', 1), '2024-02-29');
  assert.equal(ptOffset('2026-12-12'), '-08:00');
  assert.equal(ptOffset('2026-07-01'), '-07:00');
  assert.equal(ptOffset('2026-03-08'), '-07:00');                                    // the day the clock goes forward: the new offset (a quirk kept)
  assert.equal(ptOffset('2026-11-01'), '-08:00');
  assert.throws(() => ptToday(NaN), /no time/);
  assert.throws(() => addDaysStr('2026-02-30', 1), /date/);
  assert.throws(() => addDaysStr('2026-12-12', 1.5), /whole number/);
  assert.equal(isDay('2026-02-30'), false); assert.equal(isDay('2026-2-3'), false); assert.equal(isDay(20260212), false); assert.equal(isDay('2026-12-12'), true);
});

test('the report window: hand-checked values, the 3-minute end, the empty window', () => {
  const b = ordBody('2026-12-01', '2026-12-03', NOW, 'ATVPDKIKX0DER')!;
  assert.deepEqual(b, { reportType: ORD.reportType, marketplaceIds: ['ATVPDKIKX0DER'], dataStartTime: '2026-12-01T08:00:00.000Z', dataEndTime: '2026-12-04T07:59:59.000Z' });
  const today = ordBody('2026-11-23', '2026-12-12', NOW, 'M1')!;                    // the end is today: cut to 3 minutes before now
  assert.equal(today.dataEndTime, new Date(NOW - 180000).toISOString());
  assert.equal(ordBody('2026-12-12', '2026-12-12', Date.UTC(2026, 11, 12, 8, 1), 'M1'), null);   // the day began 1 minute ago: start >= end
  assert.throws(() => ordBody('2026-12-1', '2026-12-12', NOW, 'M'), /window start/);
  assert.throws(() => ordBody('2026-12-01', '2026-12-12', NOW, ''), /marketplace/);
  assert.throws(() => ordBody('2026-12-01', '2026-12-12', NaN, 'M'), /no time/);
});

test('days and report windows are the same as InvSync.gs over many instants (incl. clock changes)', { skip: !GS && 'Pricing-API is not here' }, () => {
  const clock = { ms: NOW }, w = loadInv(clock), r = rng(21);
  for (let i = 0; i < 300; i++) {
    clock.ms = Date.UTC(2025, 0, 1) + r.int(700 * DAY) + r.int(DAY);
    assert.equal(ptToday(clock.ms), w.run('invPtToday_()'), 'ptToday');
    const day = ptToday(clock.ms), n = r.int(80) - 40;
    w.ctx.D = day; w.ctx.N = n;
    assert.equal(addDaysStr(day, n), w.run('invAddDaysStr_(D, N)'), 'addDays');
    const s = addDaysStr(day, -r.int(60)), e = addDaysStr(s, r.int(45) - 3);
    w.ctx.S = s; w.ctx.E = e;
    assert.deepEqual(ordBody(s, e, clock.ms, 'ATVPDKIKX0DER'), plainJson(w.run('invOrdBody_(S, E)')), `body ${s} ${e} at ${clock.ms}`);
  }
  for (const d of ['2025-03-09', '2025-11-02', '2026-03-08', '2026-11-01', '2026-03-07', '2026-11-02']) {      // both clock changes of both years
    clock.ms = Date.UTC(2027, 0, 1); w.ctx.S = d; w.ctx.E = addDaysStr(d, 2);
    assert.deepEqual(ordBody(d, addDaysStr(d, 2), clock.ms, 'ATVPDKIKX0DER'), plainJson(w.run('invOrdBody_(S, E)')), 'clock change ' + d);
  }
});

/* ---------- reading ---------- */

test('invTsv, invPick, num: hand-checked', () => {
  assert.deepEqual(invTsv('A \tb\n1\t2\n\n3'), [{ a: '1', b: '2' }, { a: '3', b: undefined }]);
  assert.deepEqual(invTsv('only a header'), []);
  assert.deepEqual(invTsv(null), []);
  assert.equal(invPick({ x: '', y: undefined, z: '5' }, ['x', 'y', 'z']), '5');
  assert.equal(invPick({}, ['x']), '');
  assert.equal(num('12.50'), 12.5); assert.equal(num(''), 0); assert.equal(num('abc'), 0); assert.equal(num('1,234.5'), 1); assert.equal(num(undefined), 0);
});

test('ordParse: hand-checked mapping, PT day cut, MCF flag, quirks', () => {
  const t = [HEAD,
    line('111-1', '2026-12-10T03:30:00+00:00', 'KUR-RED-M', '2', '25.50', 'Shipped', 'Amazon.com', 'B0A'),     // 19:30 PST on the 9th
    line('111-2', '2026-12-10T08:00:00Z', 'PNT-BLU-S', '1', '10', 'Cancelled', 'Non-Amazon', ''),               // 00:00 PST on the 10th, MCF
    line('111-3', '2026-12-10', 'A', 'x', 'abc'),                                                              // date-only = UTC midnight = the 9th in LA (quirk kept)
    line('111-4', 'garbage-date-here', 'B', '1', '1,234.5'),                                                   // unreadable time: first 10 characters
  ].join('\r\n');
  assert.deepEqual(ordParse(t), [
    ['111-1', '2026-12-10T03:30:00+00:00', '2026-12-09', 'KUR-RED-M', 'B0A', 2, 25.5, 'Shipped', 'Amazon.com', 0],
    ['111-2', '2026-12-10T08:00:00Z', '2026-12-10', 'PNT-BLU-S', '', 1, 10, 'Cancelled', 'Non-Amazon', 1],
    ['111-3', '2026-12-10', '2026-12-09', 'A', 'B0X', 0, 0, 'Shipped', 'Amazon.com', 0],
    ['111-4', 'garbage-date-here', 'garbage-da', 'B', 'B0X', 1, 1, 'Shipped', 'Amazon.com', 0],
  ]);
  assert.deepEqual(ordParse(''), []); assert.deepEqual(ordParse(HEAD), []); assert.deepEqual(ordParse(null), []);
  assert.equal(ORD_COLS.length, 10);
});

test('invTsv and ordParse give the same as InvSync.gs: fixed + 40 random reports (same random reports every run)', { skip: !GS && 'Pricing-API is not here' }, () => {
  const w = loadInv({ ms: NOW });
  const fixed = ['', HEAD, HEAD + '\n', [HEAD, line('1', '2026-12-01T10:00:00Z', 'S', 1, 5)].join('\n'), 'a\tb\n1', 'sku\tquantity\n\n\nX\t3\n'];
  const all = [...fixed];
  for (let seed = 1; seed <= 40; seed++) all.push(randomReport(rng(seed), seed));
  for (const [i, text] of all.entries()) {
    w.ctx.T = text;
    assert.deepEqual(canon(invTsv(text)), canon(w.run('invTsv_(T)')), `invTsv fixture ${i}`);
    assert.deepEqual(canon(ordParse(text)), canon(w.run('invOrdParse_(T)')), `ordParse fixture ${i}`);
  }
  w.ctx.O = { a: '', b: undefined, c: 'x' };
  assert.equal(invPick({ a: '', b: undefined, c: 'x' }, ['a', 'b', 'c']), w.run("invPick_(O, ['a','b','c'])"));
  assert.equal(invPick({}, ['a']), w.run("invPick_({}, ['a'])"));
  for (const v of ['1', '', 'x', '1.5', '1,2', undefined, ' 7', 'Infinity']) { w.ctx.V = v; assert.equal(num(v), w.run('num_(V)'), 'num ' + String(v)); }
});

/* ---------- merging and de-duplicating ---------- */

const rowsOf = (text: string) => ordParse(text).filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r[2]));

test('the month-by-month merge is the same as invOrdMerge_: fixed + 40 random merges with old rows', { skip: !GS && 'Pricing-API is not here' }, () => {
  const w = loadInv({ ms: NOW });
  for (let seed = 1; seed <= 40; seed++) {
    const r = rng(1000 + seed);
    const fresh = rowsOf(randomReport(r, seed)), old = rowsOf(randomReport(r, seed));       // same Order IDs on purpose: old and new lines collide
    const start = addDaysStr('2026-12-12', -(10 + r.int(70))), end = addDaysStr(start, r.int(60));
    const oldBy: Record<string, GsOrderRow[]> = {};
    for (const o of old) (oldBy[o[2].slice(0, 7)] = oldBy[o[2].slice(0, 7)] || []).push(o);
    w.ctx.__old = Object.fromEntries(Object.entries(oldBy).map(([ym, v]) => ['SP_' + ym, v]));
    w.ctx.__w = {}; w.ctx.F = fresh; w.ctx.S = start; w.ctx.E = end;
    w.run("invOrdMerge_('SP', S, E, F)");
    const gs = Object.fromEntries(Object.entries(plainJson(w.ctx.__w)).map(([k, v]) => [k.slice(3), v]));
    assert.deepEqual(plainJson(ordMergeMonths(oldBy, start, end, fresh)), gs, `merge seed ${seed} (${start} → ${end})`);
  }
});

test('dedupeWindow: last one of an Order ID + SKU wins, no-ID lines stay, sorted; once over the whole window (the .gs: once per month)', () => {
  const R = (id: string, purch: string, date: string, sku: string, units: number): GsOrderRow => [id, purch, date, sku, '', units, 1, 'Shipped', 'Amazon.com', 0];
  const out = dedupeWindow([
    R('1', 'b', '2026-12-02', 'S', 1), R('2', 'a', '2026-12-01', 'S', 1), R('1', 'c', '2026-12-02', 'S', 5), R('', 'd', '2026-12-02', 'S', 1), R('', 'e', '2026-12-02', 'S', 1), R('1', 'f', '2026-12-02', 'T', 1),
  ], '2026-12-01', '2026-12-31');
  assert.deepEqual(out.map(r => r[1]), ['a', 'c', 'd', 'e', 'f']);                  // the first '1'/S (b) lost to the later one (c)
  assert.equal(out.find(r => r[1] === 'c')![5], 5);
  // the same line in two months: the .gs would keep both, the table's key cannot — ONE stays, the later one
  const cross = dedupeWindow([R('9', 'x1', '2026-11-30', 'S', 1), R('9', 'x2', '2026-12-01', 'S', 2)], '2026-11-20', '2026-12-05');
  assert.deepEqual(cross.map(r => r[1]), ['x2']);
  assert.deepEqual(dedupeWindow([], '2026-12-01', '2026-12-05'), []);
});

/* ---------- into the table's shape, and the refusals' rules ---------- */

test('toOrderRows: mapping, and what the table cannot hold is counted, not guessed', () => {
  const rows = ordParse([HEAD,
    line('1', '2026-12-10T08:00:00Z', 'S1', '2', '10.5', 'Shipped', 'Non-Amazon', 'B0A'),
    line('', '2026-12-10T08:00:00Z', 'S2', '1', '1'),                    // no Order ID
    line('3', '2026-12-10T08:00:00Z', '', '1', '1'),                     // no SKU
    line('4', 'garbage', 'S4', '1', '1'),                                // no real date
    line('5', '2026-12-10T08:00:00Z', 'S5', '1.5', '1'),                 // 1.5 units
    line('6', '2026-12-10T08:00:00Z', 'S6', 'Infinity', '1'),            // not a count
    line('7', '2026-11-01T08:00:00Z', 'S7', '1', '1'),                   // before the window
    line('8', '', 'S8', '1', '1', '', '', ''),
  ].join('\n'));
  const win = toOrderRows(rows, { from: '2026-11-23', to: '2026-12-12' });
  assert.deepEqual(win.rows, [{ order_id: '1', sku: 'S1', asin: 'B0A', purchased_at: '2026-12-10T08:00:00.000Z', order_date: '2026-12-10', units: 2, revenue: 10.5, status: 'Shipped', channel: 'Non-Amazon', mcf: true }]);
  assert.deepEqual(win.skipped, { noKey: 2, badDate: 2, badNumber: 2, outside: 1 });
  assert.equal(toOrderRows(rows).skipped.outside, 0);
  assert.equal(toOrderRows(rows).rows.length, 2);                        // without a window: 1 and 7
  const blank = toOrderRows(ordParse(HEAD + '\n' + line('9', '2026-12-10T08:00:00Z', 'S', 1, 1, '', '', '')))   // empty status/channel/asin → null
  assert.deepEqual([blank.rows[0].status, blank.rows[0].channel, blank.rows[0].asin], [null, null, null]);
});

test('too many unusable lines refuse the report; a few do not', () => {
  const s = (n: number) => ({ ...noSkips(), noKey: n });
  assert.equal(tooManyBad(100, s(2)), ''); assert.equal(tooManyBad(100, s(5)), ''); assert.match(tooManyBad(100, s(6)), /6 of 100/);
  assert.equal(tooManyBad(10, s(2)), ''); assert.match(tooManyBad(10, s(3)), /3 of 10/);
  assert.equal(tooManyBad(0, noSkips()), '');
});

test('reportShape: the layout, the size limits, a cut-off download', () => {
  assert.deepEqual(reportShape(''), { ok: true, empty: true, lines: 0 });
  assert.deepEqual(reportShape('  \n '), { ok: true, empty: true, lines: 0 });
  assert.deepEqual(reportShape([HEAD, line('1', '2026-12-10T08:00:00Z', 'S', 1, 1)].join('\n')), { ok: true, empty: false, lines: 1 });
  const noSku = reportShape('amazon-order-id\tpurchase-date\tquantity\titem-price\n1\t2\t3\t4');
  assert.equal(noSku.ok, false); assert.match((noSku as any).reason, /no column sku/);
  assert.match((reportShape('Settlement\tTotal\n1\t2') as any).reason, /not the orders report/);
  const cut = [HEAD, line('1', '2026-12-10T08:00:00Z', 'S', 1, 1), 'amazon-id-2\tm\t2026-12-10T08:00'].join('\n');
  assert.match((reportShape(cut) as any).reason, /cut short/);
  assert.match((reportShape('x'.repeat(ORD.maxChars + 1)) as any).reason, /larger than/);
  assert.match((reportShape(HEAD + '\n'.repeat(ORD.maxLines + 5)) as any).reason, /more than/);
  assert.equal(reportShape(null as any).ok, false);
});

/* ---------- comparing ---------- */

const O = (id: string, sku: string, o: Partial<OrderRow> = {}): OrderRow => ({ order_id: id, sku, asin: 'B0A', purchased_at: '2026-12-10T08:00:00.000Z', order_date: '2026-12-10', units: 1, revenue: 10, status: 'Shipped', channel: 'Amazon.com', mcf: false, ...o });

test('compareOrders: same / new / changed / only in store, with samples, and equal values written differently', () => {
  const report = [O('1', 'S'), O('2', 'S'), O('3', 'S', { units: 3 }), O('4', 'S', { status: 'Cancelled', revenue: 0 }), O('5', 'S')];
  const stored = [
    O('1', 'S', { purchased_at: '2026-12-10T08:00:00+00:00', revenue: '10.00' as any, asin: 'B0A' }),     // the database's spelling of the same values
    O('3', 'S'), O('4', 'S'), O('9', 'S'), O('10', 'S'),
  ];
  const d = compareOrders(report, stored);
  assert.deepEqual([d.report, d.stored, d.same, d.new, d.changed, d.onlyInStore], [5, 5, 1, 2, 2, 2]);
  assert.deepEqual(d.fields, { units: 1, revenue: 1, status: 1 });
  assert.deepEqual(d.samples.new.map(x => x.order_id), ['2', '5']);
  assert.deepEqual(d.samples.onlyInStore.map(x => x.order_id), ['9', '10']);
  assert.deepEqual(d.samples.changed[0], { order_id: '3', sku: 'S', fields: ['units'], report: { units: 3 }, stored: { units: 1 } });
  const many = compareOrders(Array.from({ length: 30 }, (_, i) => O('n' + i, 'S')), []);
  assert.equal(many.new, 30); assert.equal(many.samples.new.length, 5);                                  // samples are capped
  assert.deepEqual(compareOrders([], []), { report: 0, stored: 0, same: 0, new: 0, changed: 0, onlyInStore: 0, fields: {}, samples: { new: [], changed: [], onlyInStore: [] } });
  assert.equal(compareOrders([O('1', 'S', { channel: null, mcf: true })], [O('1', 'S', { channel: 'x' })]).changed, 1);
});
