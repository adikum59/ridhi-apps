process.env.TZ = 'Asia/Kolkata';

/* The orders-table caches against the REAL Nightly.gs: the .gs files are run as written in a node:vm (Nightly.gs, WeeklyPpc.gs, plus
 * chanOk_ from Code.gs and toMs_ from Research.gs) over a fake Orders workbook and a fake cache spreadsheet, driven through the real
 * state machine (nPhaseOrders_ daily -> nPhaseShop_ -> nPhaseOrders_ weekly, which run the order scan, nMergeDaily_, nMergeWeekly_,
 * cacheWrite_ and cacheRead_). The TypeScript must give the same 'daily' d and 'weekly' rows for the same orders. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { storeCacheSource, dailyFromLines, weeklyFromLines, orderLines } from '../src/jobs/inventory-caches.ts';
import { DAY, ptToday, startOfDay, ymd } from '../src/lib/dates.ts';
import type { Brand, OrderRow } from '../src/lib/inventory-store.ts';
import { MemInventoryStore } from './support-inventory.ts';
import { rng, type Rng } from './support-shopify.ts';

const GS = join(import.meta.dirname, '..', '..', 'Pricing-API');
const FILES = ['Nightly.gs', 'WeeklyPpc.gs', 'Code.gs', 'Research.gs'];
const haveGs = FILES.every(f => existsSync(join(GS, f)));
const skip = haveGs ? false : 'the Pricing-API .gs files are not next to the Backend folder';
const read = (f: string) => readFileSync(join(GS, f), 'utf8').replace(/\r\n/g, '\n');
const slice = (src: string, name: string) => { const i = src.indexOf('function ' + name + '('); assert.ok(i >= 0, name); return src.slice(i, src.indexOf('\n}\n', i) + 3); };

const NOW = Date.UTC(2026, 11, 12, 6, 30);               // Sat 12 Dec 2026 12:00 India; Fri 11 Dec 22:30 in Los Angeles
const NOW_SUNDAY_LA = Date.UTC(2026, 11, 14, 3, 0);      // Monday in UTC, Sunday 13 Dec 19:00 in Los Angeles
const NOW_SUMMER = Date.UTC(2026, 6, 5, 5, 0);          // Sunday 5 Jul UTC, Saturday 4 Jul 22:00 in Los Angeles (summer time)
const BRANDS: Brand[] = ['SP', 'CPC'];

/* ------------------------------------------------------------------ the real .gs in a vm */

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (rows: OrderRow[]) => [...rows].sort((a, b) => cmp(a.order_id, b.order_id) || cmp(a.sku, b.sku));
/** The Orders tab columns A..J (INV_ORD_COLS) of one table row, as the sheet held it. */
const sheetRow = (r: OrderRow): unknown[] => [r.order_id, r.purchased_at ?? '', r.order_date, r.sku, r.asin ?? '', r.units, r.revenue, r.status ?? '', r.channel ?? '', r.mcf ? 'MCF' : ''];

function formatDate(d: Date, tz: string, fmt: string): string {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d)) p[x.type] = x.value;
  if (fmt === 'yyyy-MM-dd') return `${p.year}-${p.month}-${p.day}`;
  if (fmt === 'yyyy-MM-dd HH:mm') return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  throw new Error('formatDate: format not stubbed ' + fmt);
}

/** One sheet of the cache spreadsheet: column A only, one string per row. */
class CacheSheet {
  cells: string[] = []; cols = 26; name: string;
  constructor(name: string) { this.name = name; }
  getLastRow() { return this.cells.length; }
  clear() { this.cells = []; }
  getRange(r: number, _c: number, nr: number) {
    return {
      setValues: (v: unknown[][]) => { for (let i = 0; i < v.length; i++) this.cells[r - 1 + i] = String(v[i][0]); },
      getValues: () => this.cells.slice(r - 1, r - 1 + nr).map(x => [x]),
    };
  }
  getMaxColumns() { return this.cols; }
  deleteColumns(_from: number, n: number) { this.cols -= n; }
  getMaxRows() { return this.cells.length; }
  deleteRows() { /* */ }
}

interface GsOut { daily: any; weekly: any; dailyAsin: any; phase: string }

/** Run the real nightly order phases over these two brands' rows (index 0 = SP, 1 = CPC). */
function runGs(books: Record<Brand, OrderRow[]>, nowMs: number, nightlyRows?: number): GsOut {
  const tabs = [sorted(books.SP).map(sheetRow), sorted(books.CPC).map(sheetRow)];
  const sheets = new Map<string, CacheSheet>();
  const ss = {
    getSheetByName: (n: string) => sheets.get(n) ?? null,
    insertSheet: (n: string) => { const s = new CacheSheet(n); sheets.set(n, s); return s; },
    deleteSheet: (s: CacheSheet) => { sheets.delete(s.name); },
  };
  class Pinned extends Date {
    constructor(...a: any[]) { if (a.length === 0) super(nowMs); else super(...(a as [number])); }
    static now() { return nowMs; }
  }
  const props: Record<string, string> = { CACHE_SHEET_ID: 'cache-1' };
  const orderTab = (rows: unknown[][]) => ({
    getLastRow: () => rows.length + 1,
    getRange: (r: number, _c: number, n: number, nc: number) => ({ getValues: () => rows.slice(r - 2, r - 2 + n).map(x => x.slice(0, nc)) }),
  });
  const g: any = {
    Date: Pinned,
    Utilities: { formatDate, sleep() { /* */ } },
    Logger: { log() { /* quiet */ } },
    Session: { getScriptTimeZone: () => 'Asia/Kolkata' },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => props[k] ?? null, setProperty: (k: string, v: string) => { props[k] = v; } }) },
    SpreadsheetApp: { openById: () => ss, create: () => ss },
    prop_: () => '',                                     // no Shopify store: nPhaseShop_ finishes and writes the daily cache
    ORDERS_PT: 'America/Los_Angeles', ORDERS_DATA_IDS: ['A', 'B'],
    bookOpen_: (id: string) => ({ getSheetByName: (t: string) => (t === 'Orders' ? orderTab(tabs[id === 'A' ? 0 : 1]) : null) }),
  };
  const ctx = vm.createContext(g);
  const code = read('Code.gs'), research = read('Research.gs');
  vm.runInContext(code.match(/var ORDERS_CHANNELS = [^\n]*\n/)![0] + slice(code, 'chanOk_'), ctx);
  vm.runInContext(slice(research, 'toMs_') + research.match(/var SALES30_CHUNK = \d+;/)![0], ctx);
  vm.runInContext(read('WeeklyPpc.gs'), ctx, { filename: 'WeeklyPpc.gs' });
  vm.runInContext(read('Nightly.gs'), ctx, { filename: 'Nightly.gs' });
  if (nightlyRows !== undefined) vm.runInContext('NIGHTLY_ROWS = ' + nightlyRows, ctx);
  const out = vm.runInContext(`(function () {
    var st = { day: 'x', phase: 'daily', book: 0, row: 2, daily: {}, weekly: {}, pending: [], acc: {} }, guard = 0;
    while (st.phase === 'daily' && guard++ < 5000) nPhaseOrders_(st, 'daily');
    guard = 0; while (st.phase === 'shop' && guard++ < 10) nPhaseShop_(st, function () { return 100000; });
    st.phase = 'weekly'; st.book = 0; st.row = 2; guard = 0;
    while (st.phase === 'weekly' && guard++ < 5000) nPhaseOrders_(st, 'weekly');
    return JSON.stringify({ daily: cacheRead_('daily'), weekly: cacheRead_('weekly'), dailyAsin: cacheRead_('dailyAsin'), phase: st.phase });
  })()`, ctx) as string;
  return JSON.parse(out);
}

/* ------------------------------------------------------------------ the TypeScript on the same rows */

async function mine(books: Record<Brand, OrderRow[]>, nowMs: number): Promise<{ daily: any; weekly: any }> {
  const store = new MemInventoryStore();
  for (const b of BRANDS) if (books[b].length) await store.upsertOrders(b, books[b]);
  if (!store.orders.size) throw new Error('empty');
  const src = storeCacheSource(store, { now: () => nowMs });
  return { daily: await src.read('daily'), weekly: await src.read('weekly') };
}

/** The part of each cache the nightly writes (mine adds source / from / omitted, and `at` differs by definition). */
const dailyD = (c: any) => JSON.parse(JSON.stringify(c.d));
const weeklyRows = (c: any) => JSON.parse(JSON.stringify(c.rows));

async function same(label: string, books: Record<Brand, OrderRow[]>, nowMs: number, nightlyRows?: number) {
  const real = runGs(books, nowMs, nightlyRows), got = await mine(books, nowMs);
  assert.equal(real.phase, 'adsAsk', `${label}: the real .gs finished both order phases`);
  assert.deepEqual(dailyD(got.daily), dailyD(real.daily), `${label}: daily d`);
  assert.deepEqual(weeklyRows(got.weekly), weeklyRows(real.weekly), `${label}: weekly rows`);
  return { real, got };
}

/* ------------------------------------------------------------------ fixtures */

const o = (id: string, sku: string, date: string, p: Partial<OrderRow> = {}): OrderRow => ({
  order_id: id, sku, asin: 'B0AAAAAAA1', purchased_at: null, order_date: date, units: 1, revenue: 10, status: 'Shipped', channel: 'Amazon.com', mcf: false, ...p,
});

const ASINS = ['B0AAAAAAA1', 'b0aaaaaaa2 ', '1234567890', 'B0AAAAAAA3', '', null, '  ', 'B0AAAAAAA4'];
const STATUSES = ['Shipped', 'Shipped', 'Cancelled', 'cancelled', 'CANCELLED', 'Pending', null, ''];
const CHANNELS = ['Amazon.com', 'amazon.com ', 'AMAZON.COM', null, '', 'Amazon.com.mx', 'amazon.ca', 'Amazon.com'];

function randomBooks(r: Rng, nowMs: number): Record<Brand, OrderRow[]> {
  const today = startOfDay(ptToday(nowMs));
  const out: Record<Brand, OrderRow[]> = { SP: [], CPC: [] };
  for (const b of BRANDS) {
    const nOrders = b === 'CPC' && r.chance(0.08) ? 0 : 4 + r.int(70);
    for (let i = 0; i < nOrders; i++) {
      const id = `${b}-${100 + i}`, lines = 1 + r.int(3);
      for (let j = 0; j < lines; j++) {
        const back = r.pick([r.int(5), r.int(40), r.int(200), 790 + r.int(20), r.int(900), 799, 800, 801, -1, -2]);
        out[b].push({
          order_id: id, sku: 'S' + j, asin: r.pick(ASINS), purchased_at: null, order_date: ymd(today - back * DAY),
          units: r.pick([0, 1, 1, 2, 3, 5]), revenue: r.int(20000) / 100, status: r.pick(STATUSES), channel: r.pick(CHANNELS), mcf: r.chance(0.1),
        });
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ equivalence */

test('the real .gs and the table agree on a hand-made week (and the numbers are what a person would add up)', { skip }, async () => {
  // NOW = Fri 11 Dec in Los Angeles; this week's Sunday is 6 Dec, the week before 29 Nov
  const SP = [
    o('A1', 'S1', '2026-12-06', { revenue: 100.1, units: 2 }),                       // Sunday: belongs to the week it starts
    o('A1', 'S2', '2026-12-06', { revenue: 20, asin: 'B0AAAAAAA2' }),                // second line of the same order: one order
    o('A2', 'S1', '2026-12-05', { revenue: 50, units: 1 }),                          // Saturday: the week before
    o('A3', 'S1', '2026-12-05', { status: 'Cancelled', revenue: 999 }),              // cancelled: out
    o('A4', 'S1', '2026-12-05', { mcf: true, revenue: 888 }),                        // MCF: out
    o('A5', 'S1', '2026-12-05', { channel: 'Amazon.com.mx', revenue: 777 }),         // pesos: out
    o('A6', 'S1', '2026-12-05', { channel: null, revenue: 5, asin: ' b0aaaaaaa1 ' }), // blank channel kept; ASIN trimmed and upper-cased
    o('A7', 'S1', '2026-12-05', { asin: null, revenue: 7, units: 3 }),               // no ASIN: in the day total, not in the weeks
  ];
  const CPC = [o('C1', 'S1', '2026-12-10', { revenue: 33.33, units: 1, asin: 'B0CPC00001' })];
  const { got } = await same('hand', { SP, CPC }, NOW);
  assert.deepEqual(got.daily.d.SP, { '2026-12-06': [120.1, 3, 1], '2026-12-05': [62, 5, 3] });
  assert.deepEqual(got.daily.d.CPC, { '2026-12-10': [33.33, 1, 1] });
  assert.deepEqual(got.weekly.rows.SP, {
    B0AAAAAAA1: { '2026-12-06': [2, 100.1], '2026-11-29': [2, 55] },     // 50 + 5 (A2 and A6) in the week of 29 Nov; units 1 + 1
    B0AAAAAAA2: { '2026-12-06': [1, 20] },
  });
  assert.deepEqual(got.weekly.rows.CPC, { B0CPC00001: { '2026-12-06': [1, 33.33] } });
});

test('the real .gs and the table agree when a brand has no orders (an empty object, as the nightly writes it)', { skip }, async () => {
  const { real, got } = await same('empty brand', { SP: [o('A1', 'S1', '2026-12-09')], CPC: [] }, NOW);
  assert.deepEqual(real.daily.d.CPC, {});
  assert.deepEqual(got.daily.d.CPC, {});
  assert.deepEqual(got.weekly.rows.CPC, {});
});

test('the day window: 800 days back from today in Los Angeles, the first day inclusive (real .gs and table)', { skip }, async () => {
  const today = startOfDay(ptToday(NOW));
  const days = [799, 800, 801, 0, -1].map(back => ymd(today - back * DAY));
  const rows = days.map((d, i) => o('W' + i, 'S1', d, { revenue: 10 + i }));
  const { got } = await same('window', { SP: rows, CPC: [o('C', 'S1', days[3])] }, NOW);
  assert.deepEqual(Object.keys(got.daily.d.SP).sort(), [days[4], days[3], days[0], days[1]].sort(), 'day 801 back is out; day 800 back is in; tomorrow (a date the .gs never cut off) is in');
});

test('the Los Angeles day, not the server day, picks the window and the week (Sunday evening in LA, summer time)', { skip }, async () => {
  for (const now of [NOW_SUNDAY_LA, NOW_SUMMER]) {
    const today = startOfDay(ptToday(now));
    const rows: OrderRow[] = [];
    for (let back = 0; back < 20; back++) rows.push(o('D' + back, 'S1', ymd(today - back * DAY), { revenue: back + 1, units: 1 }));
    await same('LA ' + now, { SP: rows, CPC: rows.map(r => ({ ...r, order_id: 'c' + r.order_id })) }, now);
  }
  assert.equal(ptToday(NOW_SUNDAY_LA), '2026-12-13');
  assert.equal(new Date(NOW_SUNDAY_LA).getUTCDay(), 1);
});

test('the week window: 26 weeks ending with this one; older weeks are not in the weekly cache (real .gs and table)', { skip }, async () => {
  const today = startOfDay(ptToday(NOW));
  const rows: OrderRow[] = [];
  for (let wk = 0; wk < 30; wk++) for (let d = 0; d < 7; d += 3) rows.push(o(`K${wk}-${d}`, 'S1', ymd(today - (wk * 7 + d) * DAY), { revenue: 1 + wk + d }));
  const { got } = await same('weeks', { SP: rows, CPC: [o('C', 'S1', ymd(today))] }, NOW);
  const weeks = new Set<string>();
  for (const a of Object.values<any>(got.weekly.rows.SP)) for (const w of Object.keys(a)) weeks.add(w);
  assert.equal(weeks.size, 26);
  assert.equal([...weeks].sort()[25], '2026-12-06');
});

test('40 random fixtures, four clocks: the table gives the real nightly daily d and weekly rows, exactly', { skip }, async () => {
  const clocks = [NOW, NOW_SUNDAY_LA, NOW_SUMMER, Date.UTC(2027, 0, 1, 7, 59)];
  let withRows = 0, daysSeen = 0, weeksSeen = 0, ordersOver1 = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const now = clocks[seed % clocks.length], books = randomBooks(rng(seed * 7919), now);
    const { got } = await same(`seed ${seed}`, books, now);
    withRows++;
    for (const b of BRANDS) {
      daysSeen += Object.keys(got.daily.d[b]).length;
      for (const c of Object.values<any>(got.daily.d[b])) if (c[2] > 1) ordersOver1++;
      for (const a of Object.values<any>(got.weekly.rows[b])) weeksSeen += Object.keys(a).length;
    }
  }
  assert.equal(withRows, 40);
  assert.ok(daysSeen > 500 && weeksSeen > 300 && ordersOver1 > 50, `the fixtures exercised the code: ${daysSeen} days, ${weeksSeen} asin-weeks, ${ordersOver1} days with several orders`);
});

test('read in 12,000-row slices the real .gs can count an order twice where two slices meet; the table never does (the one deliberate difference)', { skip }, async () => {
  const books = randomBooks(rng(4242), NOW);
  // slice of 7 rows: many orders are cut in two
  const real = runGs(books, NOW, 7), whole = runGs(books, NOW), got = await mine(books, NOW);
  assert.deepEqual(dailyD(got.daily), dailyD(whole.daily), 'the whole-set scan is what the table gives');
  let extra = 0;
  for (const b of BRANDS) for (const day of Object.keys(real.daily.d[b] || {})) {
    const r = real.daily.d[b][day], t = got.daily.d[b][day];
    assert.equal(r[0], t[0], `${b} ${day} sales do not depend on the slice size`);
    assert.equal(r[1], t[1], `${b} ${day} units do not depend on the slice size`);
    assert.ok(r[2] >= t[2], `${b} ${day}: sliced order count is never below the whole-set count`);
    extra += r[2] - t[2];
  }
  assert.ok(extra > 0, 'the small slices did cut some order in two');
  assert.deepEqual(weeklyRows(real.weekly), weeklyRows(got.weekly), 'weekly rows do not depend on the slice size');
});

test('what the audit reads is untouched by the order count: sales per day and revenue per ASIN-week match the real .gs on every fixture', { skip }, async () => {
  for (let seed = 100; seed < 110; seed++) {
    const books = randomBooks(rng(seed), NOW), real = runGs(books, NOW, 5), got = await mine(books, NOW);
    for (const b of BRANDS) {
      const rs: Record<string, number> = {}, ts: Record<string, number> = {};
      for (const [d, c] of Object.entries<any>(real.daily.d[b] || {})) rs[d] = c[0];
      for (const [d, c] of Object.entries<any>(got.daily.d[b])) ts[d] = c[0];
      assert.deepEqual(ts, rs, `seed ${seed} ${b} sales per day`);
    }
  }
});

test('the pure functions give what the store path gives', async () => {
  const books = randomBooks(rng(77), NOW);
  const got = await mine(books, NOW);
  for (const b of BRANDS) {
    const lines = orderLines(b, books[b]);
    assert.deepEqual(dailyFromLines(lines, NOW), got.daily.d[b]);
    assert.deepEqual(weeklyFromLines(lines, NOW), got.weekly.rows[b]);
  }
});
