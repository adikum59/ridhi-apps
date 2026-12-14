process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CACHE_BRANDS, CACHE_LIMITS, dailyFrom, dailyFromLines, nowStamp, orderLines, storeAuditSources, storeCacheSource, weeklyFromLines,
} from '../src/jobs/inventory-caches.ts';
import { dailyAudit, weeklyAudit, NIGHTLY_DAILY_DAYS } from '../src/jobs/order-audits-checks.ts';
import { makeOrderAuditsJob, type CacheSource, type OrdersSource } from '../src/jobs/order-audits.ts';
import { storeOrdersSource } from '../src/jobs/inventory-inputs.ts';
import { weeklyKeys } from '../src/routes/weekly-keys.ts';
import { DAY, ptToday, startOfDay, ymd } from '../src/lib/dates.ts';
import type { JobCtx } from '../src/lib/tasks.ts';
import type { Brand, InventoryStore, OrderRow } from '../src/lib/inventory-store.ts';
import { MemInventoryStore } from './support-inventory.ts';
import { rng } from './support-shopify.ts';
import { FakeDb } from './fakes.ts';

const NOW = Date.UTC(2026, 11, 12, 6, 30);               // Sat 12 Dec 2026 12:00 India; Fri 11 Dec 22:30 in Los Angeles
const TODAY = startOfDay(ptToday(NOW));                  // 2026-12-11
const day = (back: number) => ymd(TODAY - back * DAY);
const o = (id: string, sku: string, date: string, p: Partial<OrderRow> = {}): OrderRow => ({
  order_id: id, sku, asin: 'B0AAAAAAA1', purchased_at: null, order_date: date, units: 1, revenue: 10, status: 'Shipped', channel: 'Amazon.com', mcf: false, ...p,
});

async function storeOf(books: Partial<Record<Brand, OrderRow[]>>): Promise<MemInventoryStore> {
  const s = new MemInventoryStore();
  for (const b of CACHE_BRANDS) if (books[b]?.length) await s.upsertOrders(b, books[b]!);
  s.calls.length = 0;
  return s;
}
/** A store that answers getOrders with exactly this (for rows the real store would never hold). */
const stub = (answer: (brand: Brand, from: string, to: string) => unknown): InventoryStore => ({ getOrders: async (b: Brand, f: string, t: string) => answer(b, f, t) }) as unknown as InventoryStore;

/* ------------------------------------------------------------------ the shapes */

test('the daily cache: { at, d: { brand: { day: [sales, units, orders] } } }, with what it does not carry said out loud', async () => {
  const s = await storeOf({ SP: [o('A1', 'S1', day(1), { revenue: 100, units: 2 }), o('A1', 'S2', day(1), { revenue: 20.5 }), o('A2', 'S1', day(2), { revenue: 7 })], CPC: [o('C1', 'S1', day(1), { revenue: 9 })] });
  const c: any = await storeCacheSource(s, { now: () => NOW }).read('daily');
  assert.deepEqual(c.d, { SP: { [day(1)]: [120.5, 3, 1], [day(2)]: [7, 1, 1] }, CPC: { [day(1)]: [9, 1, 1] } });
  assert.equal(c.at, '2026-12-12 12:00');                                  // the script's own zone, as nowStamp_ writes it
  assert.equal(c.source, 'orders-table');
  assert.deepEqual(c.omitted, ['SHOP']);
  assert.equal(c.from, dailyFrom(NOW));
  assert.equal(c.d.SHOP, undefined, 'Shopify totals are not invented');
});

test('the weekly cache: { at, rows: { brand: { ASIN: { sunday: [units, revenue] } } } }, `check` said to be left out', async () => {
  const s = await storeOf({ SP: [o('A1', 'S1', '2026-12-06', { revenue: 100.1, units: 2 }), o('A2', 'S1', '2026-12-05', { revenue: 5, asin: ' b0aaaaaaa1 ' })], CPC: [o('C1', 'S1', '2026-12-09', { asin: 'B0CPC00001' })] });
  const c: any = await storeCacheSource(s, { now: () => NOW }).read('weekly');
  assert.deepEqual(c.rows, { SP: { B0AAAAAAA1: { '2026-12-06': [2, 100.1], '2026-11-29': [1, 5] } }, CPC: { B0CPC00001: { '2026-12-06': [1, 10] } } });
  assert.deepEqual([c.source, c.omitted, c.from, c.at], ['orders-table', ['check'], '2026-06-14', '2026-12-12 12:00']);
  assert.equal(c.check, undefined);
});

test('the stamp is the nightly\'s own: yyyy-MM-dd HH:mm in the script zone (India)', () => {
  assert.equal(nowStamp(NOW), '2026-12-12 12:00');
  assert.equal(nowStamp(Date.UTC(2026, 11, 31, 20, 0)), '2027-01-01 01:30');
});

test('the windows: daily 800 days back from today in Los Angeles; weekly the 26 Sundays ending with this week; the store is asked for exactly those', async () => {
  const asked: { b: string; from: string; to: string }[] = [];
  const st = stub((b, from, to) => { asked.push({ b, from, to }); return [o(b + '1', 'S1', day(1))]; });
  const src = storeCacheSource(st, { now: () => NOW });
  await src.read('daily'); await src.read('weekly');
  assert.equal(day(800), dailyFrom(NOW));
  assert.deepEqual(asked.filter(a => a.b === 'SP').map(a => [a.from, a.to]), [[day(800), '9999-12-31'], [ymd(Date.UTC(2026, 11, 6) - 25 * 7 * DAY), '9999-12-31']]);
  assert.equal(asked.length, 4);
  assert.equal(new Date(weeklyKeys(26, NOW)[0] + 'T00:00:00Z').getUTCDay(), 0, 'a week starts on Sunday');
  assert.equal(dailyFrom(NOW, 5000), day(800), 'never more than NIGHTLY_DAILY_DAYS');
  assert.equal(dailyFrom(NOW, 21), day(21));
  assert.equal(NIGHTLY_DAILY_DAYS, 800);
});

test('own windows: days and weeks can be made shorter (and nothing else is read)', async () => {
  const s = await storeOf({ SP: [o('A1', 'S1', day(1)), o('A2', 'S1', day(30))], CPC: [o('C1', 'S1', day(1))] });
  const c: any = await storeCacheSource(s, { now: () => NOW, days: 7, weeks: 2 }).read('daily');
  assert.deepEqual(Object.keys(c.d.SP), [day(1)]);
  const w: any = await storeCacheSource(s, { now: () => NOW, days: 7, weeks: 2 }).read('weekly');
  assert.deepEqual(Object.keys(w.rows.SP.B0AAAAAAA1), ['2026-12-06']);
});

/* ------------------------------------------------------------------ the counting rules (hand cases) */

test('an order is counted once per brand where its first counted line falls; skipped lines between do not split it; its other-day lines add no order', () => {
  const lines = orderLines('SP', [
    o('X', 'A', day(2)), o('X', 'B', day(2), { status: 'Cancelled' }), o('X', 'C', day(2), { mcf: true }), o('X', 'D', day(2)),       // one order, two counted lines
    o('Y', 'A', day(2)), o('Y', 'B', day(1)),                                                                                          // one order over two days: counted on the first
    o('Z', 'A', day(1), { channel: 'Amazon.com.mx' }),                                                                                 // wrong marketplace: no order at all
  ]);
  assert.deepEqual(dailyFromLines(lines, NOW), { [day(2)]: [30, 3, 2], [day(1)]: [10, 1, 0] });
});

test('MCF, cancelled (any case) and other marketplaces are out; a blank channel is kept; amazon.com is matched trimmed and in any case', () => {
  const lines = orderLines('SP', [
    o('1', 'S', day(1)), o('2', 'S', day(1), { channel: null }), o('3', 'S', day(1), { channel: ' AMAZON.COM ' }), o('4', 'S', day(1), { channel: 'amazon.ca' }),
    o('5', 'S', day(1), { status: 'CANCELLED' }), o('6', 'S', day(1), { status: 'cancelled' }), o('7', 'S', day(1), { status: null }), o('8', 'S', day(1), { mcf: true }),
  ]);
  assert.deepEqual(dailyFromLines(lines, NOW), { [day(1)]: [40, 4, 4] });            // ids 1, 2, 3 and 7
  assert.deepEqual(weeklyFromLines(lines, NOW), { B0AAAAAAA1: { '2026-12-06': [4, 40] } });
});

test('a row with no ASIN is in the day totals and not in the weeks; the ASIN is trimmed and upper-cased', () => {
  const lines = orderLines('SP', [o('1', 'S', day(1), { asin: null }), o('2', 'S', day(1), { asin: '   ' }), o('3', 'S', day(1), { asin: ' b0x ' })]);
  assert.deepEqual(dailyFromLines(lines, NOW)[day(1)], [30, 3, 3]);
  assert.deepEqual(weeklyFromLines(lines, NOW), { B0X: { '2026-12-06': [1, 10] } });
});

test('sales are rounded to cents; units are not; numbers given as text are read', () => {
  const lines = orderLines('SP', [o('1', 'S', day(1), { revenue: 0.1 }), o('2', 'S', day(1), { revenue: 0.2 }), o('3', 'S', day(1), { revenue: '12.50' as unknown as number, units: '2' as unknown as number })]);
  assert.deepEqual(dailyFromLines(lines, NOW)[day(1)], [12.8, 4, 3]);              // 0.1 + 0.2 + 12.5 is 12.8000000000000004 before rounding
});

test('the order the store answers in does not matter (rows are put in order_id, sku order)', () => {
  const rows = [o('B', 'S2', day(1)), o('A', 'S1', day(1)), o('B', 'S1', day(1)), o('A', 'S2', day(2))];
  assert.deepEqual(orderLines('SP', rows).map(l => l.id + l.sku), ['AS1', 'AS2', 'BS1', 'BS2']);
  assert.deepEqual(orderLines('SP', [...rows].reverse()).map(l => l.id + l.sku), ['AS1', 'AS2', 'BS1', 'BS2']);
});

/* ------------------------------------------------------------------ refusals */

test('an unknown cache name, a bad option or a missing clock is refused', async () => {
  const s = await storeOf({ SP: [o('A', 'S', day(1))] });
  const src = storeCacheSource(s, { now: () => NOW });
  for (const n of ['ads', 'dailyAsin', '', undefined, 5]) await assert.rejects(src.read(n as never), /no cache named/);
  for (const bad of [{ days: 0 }, { days: 801 }, { days: 1.5 }, { days: '5' }, { weeks: 0 }, { weeks: 105 }, { readTimeoutMs: 0 }, { maxOrders: 0 }, { maxOrders: -1 }])
    assert.throws(() => storeCacheSource(s, bad as never), /must be a whole number/, JSON.stringify(bad));
  await assert.rejects(storeCacheSource(s, { now: () => NaN }).read('daily'), /clock/);
  assert.deepEqual(s.calls, [], 'nothing was read for a refused call');
});

test('ONE failing read refuses the whole cache (no half set); nothing is written', async () => {
  const s = await storeOf({ SP: [o('A', 'S', day(1))], CPC: [o('C', 'S', day(1))] });
  s.failNext.add('getOrders');
  await assert.rejects(storeCacheSource(s, { now: () => NOW }).read('daily'), /getOrders failed/);
  const half = stub(b => { if (b === 'CPC') throw new Error('CPC read broke'); return [o('A', 'S', day(1))]; });
  await assert.rejects(storeCacheSource(half, { now: () => NOW }).read('weekly'), /CPC read broke/);
  assert.ok(s.calls.every(c => c === 'getOrders'), 'only reads');
});

test('a read that never answers is given up on', async () => {
  const hang = stub(() => new Promise(() => { /* never */ }));
  await assert.rejects(storeCacheSource(hang, { now: () => NOW, readTimeoutMs: 20 }).read('daily'), /took longer/);
});

test('a row that cannot be read is refused (never taken as 0, never skipped)', async () => {
  const bad: Partial<Record<string, unknown>>[] = [
    { order_id: '' }, { order_id: 5 }, { sku: ' ' }, { sku: null }, { order_date: 'x' }, { order_date: '2026-13-40' }, { order_date: '10/11/2026' }, { order_date: null },
    { units: 'abc' }, { units: null }, { units: NaN }, { revenue: 'x' }, { revenue: null }, { revenue: Infinity }, { revenue: '' },
    { mcf: 'yes' }, { mcf: 1 }, { status: 5 }, { channel: {} }, { asin: ['B0'] },
  ];
  for (const b of bad) {
    const st = stub(() => [o('A', 'S', day(1)), { ...o('B', 'S', day(1)), ...b }]);
    await assert.rejects(storeCacheSource(st, { now: () => NOW }).read('daily'), Error, JSON.stringify(b));
  }
  for (const notRow of [null, 5, 'x', undefined])
    await assert.rejects(storeCacheSource(stub(() => [notRow]), { now: () => NOW }).read('daily'), /not an object/);
  for (const notList of [null, {}, 'rows', 7])
    await assert.rejects(storeCacheSource(stub(() => notList), { now: () => NOW }).read('weekly'), /did not answer a list/);
});

test('the same order line twice in one read is refused (an overlapping page would double the sales)', async () => {
  const st = stub(() => [o('A', 'S', day(1)), o('A', 'S', day(1))]);
  await assert.rejects(storeCacheSource(st, { now: () => NOW }).read('daily'), /twice/);
});

test('a set over the size limit is refused, not cut', async () => {
  const st = stub(() => [o('A', 'S1', day(1)), o('A', 'S2', day(1)), o('A', 'S3', day(1))]);
  await assert.rejects(storeCacheSource(st, { now: () => NOW, maxOrders: 2 }).read('daily'), /over the limit of 2/);
  assert.equal(CACHE_LIMITS.maxOrders, 400_000);
  assert.equal(CACHE_LIMITS.readTimeoutMs < 90_000, true, 'gives up before the audit job\'s own 90 s');
});

test('a store with no orders at all is refused (an empty cache would read as "every day is wrong"); one empty brand is an empty object', async () => {
  const none = await storeOf({});
  await assert.rejects(storeCacheSource(none, { now: () => NOW }).read('daily'), /holds no orders/);
  await assert.rejects(storeCacheSource(none, { now: () => NOW }).read('weekly'), /holds no orders/);
  const one = await storeOf({ SP: [o('A', 'S', day(1))] });
  const c: any = await storeCacheSource(one, { now: () => NOW }).read('daily');
  assert.deepEqual(c.d.CPC, {});
  assert.deepEqual(Object.keys(c.d.SP), [day(1)]);
});

/* ------------------------------------------------------------------ into the real order-audits job */

const ctxOf = (): JobCtx => ({ env: () => '', db: new FakeDb(), now: () => NOW, gateway: async () => { throw new Error('no amazon'); } } as unknown as JobCtx);

function okBooks(): Record<Brand, OrderRow[]> {
  const mk = (p: string): OrderRow[] => [
    o(p + 'B1', 'S1', day(1), { asin: 'B0AAAAAAA1', revenue: 100, units: 1 }), o(p + 'B2', 'S1', day(1), { asin: 'B0AAAAAAA2', revenue: 50.5 }),
    o(p + 'B3', 'S1', day(2), { asin: 'B0AAAAAAA1', revenue: 25 }), o(p + 'B4', 'S1', day(3), { asin: 'B0AAAAAAA3', revenue: 70.25, units: 3 }),
    o(p + 'B5', 'S1', day(8), { asin: 'B0AAAAAAA1', revenue: 10 }), o(p + 'B6', 'S1', day(9), { asin: 'B0AAAAAAA2', revenue: 15 }),
    o(p + 'X1', 'S1', day(1), { asin: 'B0AAAAAAA1', revenue: 500, status: 'Cancelled' }), o(p + 'X2', 'S1', day(2), { asin: 'B0AAAAAAA2', revenue: 400, mcf: true }),
    o(p + 'X3', 'S1', day(2), { asin: 'B0AAAAAAA3', revenue: 300, channel: 'Amazon.com.mx' }),
  ];
  return { SP: mk('SP'), CPC: mk('CP') };
}

async function audit(store: MemInventoryStore, pick?: (s: { orders: OrdersSource; caches: CacheSource }) => { orders: OrdersSource; caches: CacheSource }) {
  const src = storeAuditSources(store, { now: () => NOW });
  const { orders, caches } = pick ? pick(src) : src;
  const puts: unknown[] = [];
  const job = makeOrderAuditsJob({ orders, caches, sink: { put: async d => { puts.push(d); } }, mode: 'dry', sourceTimeoutMs: 5000 });
  const r: any = await job.run({ job: 'order-audits' } as never, ctxOf());
  const by: Record<string, any> = Object.fromEntries(r.details.docs.map((d: any) => [d.path.replace('orderAudits/', ''), d]));
  assert.deepEqual(puts, [], 'dry writes nothing');
  return { r, by, status: Object.fromEntries(Object.entries(by).map(([k, v]: [string, any]) => [k, v.status])) };
}
const ALL_OK = { SP_dup: 'ok', SP_daily: 'ok', SP_weekly: 'ok', CPC_dup: 'ok', CPC_daily: 'ok', CPC_weekly: 'ok' };

test('the real order-audits job, dry, on consistent data: duplicates, daily and weekly all pass', async () => {
  const store = await storeOf(okBooks());
  const { r, status, by } = await audit(store);
  assert.deepEqual(status, ALL_OK);
  assert.equal(r.details.failing, 0);
  assert.equal(r.details.errors, 0);
  assert.match(by.SP_daily.headline, /^5 day\(s\) match the cache$/);
  assert.match(by.SP_weekly.headline, /^2 week\(s\) match the cache$/);
});

test('...and the same job FAILS the check that was tampered with (daily, weekly, duplicates, a stale cache), and only that one', async () => {
  const store = await storeOf(okBooks());
  const tamper = (f: (name: 'daily' | 'weekly', c: any) => void) => (s: { orders: OrdersSource; caches: CacheSource }) => ({
    orders: s.orders, caches: { read: async (n: 'daily' | 'weekly') => { const c: any = JSON.parse(JSON.stringify(await s.caches.read(n))); f(n, c); return c; } } as CacheSource,
  });

  const dailyBad = await audit(store, tamper((n, c) => { if (n === 'daily') c.d.SP[day(1)][0] *= 2; }));
  assert.deepEqual(dailyBad.status, { ...ALL_OK, SP_daily: 'fail' });
  assert.match(dailyBad.by.SP_daily.headline, new RegExp(`1 day\\(s\\) differ from the cache; worst ${day(1)} \\(sheet 151, cache 301\\)`));

  const weeklyBad = await audit(store, tamper((n, c) => { if (n === 'weekly') delete c.rows.CPC.B0AAAAAAA1; }));
  assert.deepEqual(weeklyBad.status, { ...ALL_OK, CPC_weekly: 'fail' });

  const missingDay = await audit(store, tamper((n, c) => { if (n === 'daily') delete c.d.CPC[day(3)]; }));
  assert.deepEqual(missingDay.status, { ...ALL_OK, CPC_daily: 'fail' });

  const dup = await audit(store, s => ({ caches: s.caches, orders: { rows: async b => { const r = await s.orders.rows(b); return b === 'SP' ? [...r, r[0]] : r; } } }));
  // a repeated line in the workbook is a duplicate AND makes that day and week heavier than the (deduplicated) cache
  assert.deepEqual(dup.status, { ...ALL_OK, SP_dup: 'fail', SP_daily: 'fail', SP_weekly: 'fail' });

  // a cache that was built, then orders arrived: the stale cache no longer agrees with the table
  const frozen = await storeCacheSource(store, { now: () => NOW }).read('daily');
  const frozenW = await storeCacheSource(store, { now: () => NOW }).read('weekly');
  await store.upsertOrders('SP', [o('SPNEW', 'S1', day(1), { asin: 'B0AAAAAAA9', revenue: 400 })]);
  const stale = await audit(store, s => ({ orders: s.orders, caches: { read: async n => (n === 'daily' ? frozen : frozenW) } }));
  assert.deepEqual(stale.status, { ...ALL_OK, SP_daily: 'fail', SP_weekly: 'fail' });
  const fresh = await audit(store);
  assert.deepEqual(fresh.status, ALL_OK, 'a cache built after the orders arrived agrees again');
});

test('...and a store that cannot be read makes the cache checks an ERROR (never a silent ok), the duplicate check unaffected', async () => {
  const store = await storeOf(okBooks());
  const broken = await audit(store, s => ({ orders: s.orders, caches: storeCacheSource(stub(() => { throw new Error('Supabase 503'); }), { now: () => NOW }) }));
  assert.deepEqual(broken.status, { ...ALL_OK, SP_daily: 'error', SP_weekly: 'error', CPC_daily: 'error', CPC_weekly: 'error' });
  assert.match(broken.by.SP_daily.error, /Supabase 503/);
});

test('40 random fixtures: the cache the table gives always agrees with the orders rows the table gives (daily 800 days, weekly 26 weeks)', async () => {
  const BRANDS: Brand[] = ['SP', 'CPC'];
  let checkedDays = 0, checkedWeeks = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const r = rng(seed * 104729), books: Record<Brand, OrderRow[]> = { SP: [], CPC: [] };
    for (const b of BRANDS) {
      const n = 5 + r.int(60);
      for (let i = 0; i < n; i++) {
        const lines = 1 + r.int(3);
        for (let j = 0; j < lines; j++) books[b].push(o(`${b}${i}`, 'S' + j, day(r.pick([r.int(6), r.int(30), r.int(190), r.int(800)])), {
          asin: r.pick(['B0AAAAAAA1', 'B0AAAAAAA2', 'b0aaaaaaa3 ', 'B0AAAAAAA4']) + (j ? String(j) : ''), units: 1 + r.int(4), revenue: 1 + r.int(30000) / 100,
          status: r.pick(['Shipped', 'Shipped', 'Cancelled', null]), channel: r.pick(['Amazon.com', 'amazon.com ', '', null, 'Amazon.com.mx']), mcf: r.chance(0.08),
        }));
      }
    }
    const store = await storeOf(books);
    const { orders, caches } = storeAuditSources(store, { now: () => NOW, from: '2000-01-01' });
    const daily = await caches.read('daily'), weekly = await caches.read('weekly');
    for (const b of BRANDS) {
      const rows = await orders.rows(b);
      const d = dailyAudit(rows, daily, b, NOW, 800), w = weeklyAudit(rows, weekly, b, NOW, 26);
      assert.equal(d.cacheShape, 'ok'); assert.equal(w.cacheShape, 'ok');
      assert.equal(d.bad, 0, `seed ${seed} ${b} daily`); assert.deepEqual(w.bad, [], `seed ${seed} ${b} weekly`);
      assert.ok(Math.abs(d.totS - d.totK) <= d.days.length, `seed ${seed} ${b} totals agree to the dollar per day`);
      checkedDays += d.days.length; checkedWeeks += w.rows.length;
    }
  }
  assert.ok(checkedDays > 1000 && checkedWeeks > 200, `${checkedDays} days and ${checkedWeeks} weeks were compared`);
});

test('storeAuditSources: Orders rows and both caches come from the one store with one clock; only getOrders is ever called', async () => {
  const store = await storeOf(okBooks());
  const { orders, caches } = storeAuditSources(store, { now: () => NOW });
  assert.equal((await orders.rows('SP')).length, 9);
  await caches.read('daily'); await caches.read('weekly');
  assert.deepEqual(store.calls, ['getOrders', 'getOrders', 'getOrders', 'getOrders', 'getOrders']);
  assert.throws(() => storeAuditSources(store, { from: 'soon' }), /from must be a date/);
  assert.throws(() => storeAuditSources(store, { days: 0 }), /days must be/);
  // the same orders reader as inventory-inputs gives
  assert.deepEqual(await orders.rows('CPC'), await storeOrdersSource(store, { now: () => NOW }).rows('CPC'));
});
