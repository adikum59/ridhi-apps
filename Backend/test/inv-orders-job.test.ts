process.env.TZ = 'Asia/Kolkata';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { makeInvOrdersJob, invOrdersMode, parseArgs, parseHistState, histKey, type InvOrdersDeps } from '../src/jobs/inv-orders.ts';
import { gatewaySource, type ReportOutcome, type ReportSource } from '../src/jobs/inv-orders-source.ts';
import { ThrottledError, AmazonGateway } from '../src/lib/gateway.ts';
import { MemoryLimiter } from '../src/lib/limiter.ts';
import { controlsFrom } from '../src/lib/controls.ts';
import { clearTokenCache } from '../src/lib/amazon.ts';
import type { Brand, OrderRow } from '../src/lib/inventory-store.ts';
import type { Task } from '../src/lib/tasks.ts';
import { MemInventoryStore } from './support-inventory.ts';
import { env as amazonEnv, fakeFetch, json, lwa, type FakeRoute } from './fakes.ts';

const NOW = Date.UTC(2026, 11, 12, 18, 0, 0);               // Sat 12 Dec 2026, 10:00 in Los Angeles → PT today 2026-12-12, the ord window starts 2026-11-23
const HEAD = 'amazon-order-id\tmerchant-order-id\tpurchase-date\tlast-updated-date\torder-status\tfulfillment-channel\tsales-channel\tsku\tasin\tquantity\titem-price';
const line = (id: string, purchase: string, sku: string, qty: string | number, price: string | number, status = 'Shipped', chan = 'Amazon.com', asin = 'B0X') =>
  [id, 'm', purchase, 'u', status, 'Amazon', chan, sku, asin, qty, price].join('\t');
const rep = (...lines: string[]) => [HEAD, ...lines].join('\n') + '\n';
const text = (t: string): ReportOutcome => ({ kind: 'text', text: t });
const O = (id: string, sku: string, o: Partial<OrderRow> = {}): OrderRow => ({ order_id: id, sku, asin: 'B0X', purchased_at: '2026-12-05T20:00:00.000Z', order_date: '2026-12-05', units: 1, revenue: 10, status: 'Shipped', channel: 'Amazon.com', mcf: false, ...o });
const IN = '2026-12-05T20:00:00Z';                          // 12:00 on 5 Dec in Los Angeles

const CTX: any = { env: () => '', db: {}, now: () => NOW, gateway: async () => { throw new Error('this test must not reach Amazon'); } };
const ord = (brand?: Brand, args: Record<string, unknown> = {}): Task => ({ job: 'inv-orders', ...(brand ? { brand } : {}), args: { step: 'ord', ...args } });
const hist = (brand?: Brand, args: Record<string, unknown> = {}): Task => ({ job: 'inv-orders', ...(brand ? { brand } : {}), args: { step: 'hist', ...args } });

interface Call { brand: Brand; start: string; end: string; marketplace: string; wait: number }
/** A fake Amazon: answers each report request from `answer`, and records what was asked. */
function fakeSource(answer: (call: Call, n: number) => ReportOutcome | Promise<ReportOutcome> | Error): ReportSource & { calls: Call[] } {
  const calls: Call[] = [];
  const f = (async (brand, spec, wait) => {
    const c: Call = { brand, start: spec.dataStartTime!, end: spec.dataEndTime!, marketplace: spec.marketplaceIds[0], wait };
    calls.push(c);
    const a = await answer(c, calls.length);
    if (a instanceof Error) throw a;
    return a;
  }) as ReportSource & { calls: Call[] };
  f.calls = calls;
  return f;
}
const setup = (o: Partial<InvOrdersDeps> = {}) => {
  const store = new MemInventoryStore();
  const logs: object[] = [];
  const deps: InvOrdersDeps = { mode: 'write', store, now: () => NOW, log: l => logs.push(l), ...o };
  return { store, logs, deps, job: makeInvOrdersJob(deps) };
};
const seed = async (store: MemInventoryStore, brand: Brand, rows: OrderRow[]) => { await store.upsertOrders(brand, rows); store.calls.length = 0; };
const snap = (s: MemInventoryStore) => JSON.stringify([...s.orders].sort());
const writes = (s: MemInventoryStore) => s.calls.filter(c => c !== 'getOrders' && c !== 'getMeta');

/* ---------- the switch and the task ---------- */

test('the switch: only dry and write turn it on; anything else is off', () => {
  assert.equal(invOrdersMode(undefined), 'off'); assert.equal(invOrdersMode(''), 'off');
  assert.equal(invOrdersMode('dry'), 'dry'); assert.equal(invOrdersMode(' Write '), 'write'); assert.equal(invOrdersMode('DRY'), 'dry');
  for (const v of ['1', 'true', 'on', 'writes', 'write,dry', 'yes', 'drywrite']) assert.equal(invOrdersMode(v), 'off', v);
});

test('off (the default): no Amazon call, no store call, whatever the task says', async () => {
  const src = fakeSource(() => text(rep(line('1', IN, 'S', 1, 1))));
  const { job, store } = setup({ mode: 'off', source: src });
  const r = await job.run(ord('SP'), CTX) as any;
  assert.deepEqual(r, { rows: 0, details: { skipped: 'INV_ORDERS_JOB is off' } });
  assert.equal((await job.run({ job: 'inv-orders' }, CTX) as any).rows, 0);   // not even a bad task is looked at
  assert.equal(src.calls.length, 0); assert.deepEqual(store.calls, []);
});

test('a bad task is refused before anything is asked: step, brand, unknown or mistyped arguments', async () => {
  const src = fakeSource(() => text(rep(line('1', IN, 'S', 1, 1))));
  const { job, store } = setup({ source: src });
  const bad: [Task, RegExp][] = [
    [{ job: 'inv-orders' }, /args\.step/], [{ job: 'inv-orders', args: {} }, /args\.step/], [{ job: 'inv-orders', args: { step: 'inv' } }, /args\.step/],
    [{ job: 'inv-orders', brand: 'XX' as any, args: { step: 'ord' } }, /not SP or CPC/],
    [ord('SP', { frce: true }), /unknown argument frce/], [ord('SP', { force: 'true' }), /force must be true or false/], [ord('SP', { force: 1 }), /force/],
    [ord('SP', { restart: true }), /belong to step "hist"/], [ord('SP', { windows: 2 }), /belong to step "hist"/],
    [hist('SP', { windows: 0 }), /whole number from 1/], [hist('SP', { windows: 99 }), /whole number from 1/], [hist('SP', { windows: 1.5 }), /whole number/], [hist('SP', { restart: 'yes' }), /restart/],
  ];
  for (const [t, re] of bad) await assert.rejects(() => job.run(t, CTX), re, JSON.stringify(t));
  assert.equal(src.calls.length, 0); assert.deepEqual(store.calls, []);
  assert.deepEqual(parseArgs({ step: 'hist', windows: 3, restart: true, force: true }), { step: 'hist', force: true, restart: true, windows: 3 });
});

/* ---------- step ord ---------- */

test('ord dry: fetches, parses, compares with the store (same / new / changed / only in store) and WRITES NOTHING', async () => {
  const { job, store, logs } = setup({ mode: 'dry', source: fakeSource(() => text(rep(
    line('1', IN, 'S', 1, 10), line('2', IN, 'S', 2, 20), line('3', IN, 'S', 1, 10, 'Cancelled'), line('4', IN, 'S', 1, 10), line('5', IN, 'S', 1, 10)))) });
  await seed(store, 'SP', [O('1', 'S'), O('2', 'S', { units: 1, revenue: 10 }), O('3', 'S'), O('9', 'S'), O('8', 'S', { order_date: '2026-10-01' })]);
  await seed(store, 'CPC', [O('7', 'S')]);
  const before = snap(store);
  const r = await job.run(ord('SP'), CTX) as any;
  const b = r.details.brands[0];
  assert.deepEqual(b.window, { from: '2026-11-23', to: '2026-12-12' });
  assert.deepEqual([b.lines, b.rows], [5, 5]);
  const c = b.compare;
  assert.deepEqual([c.report, c.stored, c.same, c.new, c.changed, c.onlyInStore], [5, 4, 1, 2, 2, 1]);   // the 1 October line is outside the window
  assert.deepEqual(c.fields, { units: 1, revenue: 1, status: 1 });
  assert.deepEqual(c.samples.onlyInStore, [{ order_id: '9', sku: 'S' }]);
  assert.equal(r.rows, 0);
  assert.equal(snap(store), before);
  assert.deepEqual(store.calls, ['getOrders']);                              // not one write call, not even a progress record
  assert.equal(logs.length, 1);
});

test('ord write: the window is replaced all-or-nothing; a gone order does not linger; older orders and the other brand stay; mapping', async () => {
  const src = fakeSource(() => text(rep(
    line('1', IN, 'S', 2, '25.50', 'Shipped', 'Non-Amazon', 'B0A'), line('2', IN, 'T', 1, '10'), line('2', IN, 'T', 3, '30'),     // a duplicate: the later one wins
    line('3', '2026-12-10T03:30:00+00:00', 'U', 1, 5))));                                                                         // 19:30 on the 9th in LA
  const { job, store } = setup({ source: src });
  await seed(store, 'SP', [O('1', 'S'), O('GONE', 'S'), O('OLD', 'S', { order_date: '2026-11-22' })]);
  await seed(store, 'CPC', [O('GONE', 'S')]);
  const r = await job.run(ord('SP'), CTX) as any;
  assert.equal(r.rows, 3);
  const rows = await store.getOrders('SP', '2026-01-01', '2026-12-31');
  assert.deepEqual(rows.map(x => x.order_id + '/' + x.sku), ['1/S', '2/T', '3/U', 'OLD/S']);
  assert.ok(!rows.some(x => x.order_id === 'GONE'));
  const first = rows.find(x => x.order_id === '1')!;
  assert.deepEqual([first.units, first.revenue, first.asin, first.channel, first.mcf], [2, 25.5, 'B0A', 'Non-Amazon', true]);
  const two = rows.find(x => x.order_id === '2')!;
  assert.deepEqual(two, { order_id: '2', sku: 'T', asin: 'B0X', purchased_at: '2026-12-05T20:00:00.000Z', order_date: '2026-12-05', units: 3, revenue: 30, status: 'Shipped', channel: 'Amazon.com', mcf: false });
  assert.equal(rows.find(x => x.order_id === '3')!.order_date, '2026-12-09');
  assert.equal(rows.find(x => x.order_id === 'OLD')!.order_date, '2026-11-22');   // older than the window: untouched
  assert.equal((await store.getOrders('CPC', '2026-01-01', '2026-12-31')).length, 1);   // the other brand: untouched
  assert.deepEqual(src.calls[0], { brand: 'SP', start: '2026-11-23T08:00:00.000Z', end: new Date(NOW - 180000).toISOString(), marketplace: 'ATVPDKIKX0DER', wait: 240000 });
});

test('ord: a report that is broken, cut, empty or not ready never replaces anything', async () => {
  const cases: [string, ReportOutcome | Error, RegExp][] = [
    ['not the orders report', text('Settlement\tTotal\n1\t2\n'), /not the orders report/],
    ['no sku column', text('amazon-order-id\tpurchase-date\tquantity\titem-price\n1\t2\t3\t4\n'), /no column sku/],
    ['cut-off download', text(rep(line('1', IN, 'S', 1, 1)) + 'amazon-id-2\tm\t2026'), /cut short/],
    ['too many unusable lines', text(rep(...Array.from({ length: 10 }, (_, i) => line(i % 2 ? '' : 'id' + i, IN, 'S', 1, 1)))), /cannot be stored/],
    ['Amazon failed the report', new Error('Amazon failed report R9'), /Amazon failed report R9/],
  ];
  for (const [name, answer, re] of cases) {
    const { job, store } = setup({ source: fakeSource(() => answer) });
    await seed(store, 'SP', [O('KEEP', 'S')]);
    const before = snap(store);
    await assert.rejects(() => job.run(ord('SP'), CTX), re, name);
    assert.equal(snap(store), before, name);
    assert.deepEqual(writes(store), [], name);
  }
  for (const [name, answer, why] of [
    ['empty text', text(''), /no text/], ['header only', text(HEAD + '\n'), /no order lines/], ['cancelled', { kind: 'empty', why: 'Amazon cancelled report R1 (no orders in the window)' } as ReportOutcome, /cancelled/],
  ] as [string, ReportOutcome, RegExp][]) {
    const { job, store } = setup({ source: fakeSource(() => answer) });
    await seed(store, 'SP', [O('KEEP', 'S')]);
    const r = await job.run(ord('SP'), CTX) as any;                           // an empty window is not a failure — and not a reason to wipe the window
    assert.match(r.details.brands[0].skippedWhy, why, name); assert.match(r.details.brands[0].skippedWhy, /left as they are/);
    assert.equal(r.rows, 0); assert.deepEqual(writes(store), [], name); assert.equal((await store.getOrders('SP', '2026-01-01', '2026-12-31')).length, 1);
  }
  const { job, store } = setup({ source: fakeSource(() => ({ kind: 'pending', reportId: 'R1' })) });
  await seed(store, 'SP', [O('KEEP', 'S')]);
  const r = await job.run(ord('SP'), CTX) as any;
  assert.deepEqual(r.details.brands[0].pending, { from: '2026-11-23', to: '2026-12-12' }); assert.deepEqual(writes(store), []);
});

test('ord: a report much smaller than what the store holds looks partial and is refused (force lifts only that); unreadable store → refused', async () => {
  const stored = Array.from({ length: 60 }, (_, i) => O('s' + i, 'S'));
  const small = text(rep(...Array.from({ length: 30 }, (_, i) => line('s' + i, IN, 'S', 1, 10))));
  const a = setup({ source: fakeSource(() => small) });
  await seed(a.store, 'SP', stored);
  const before = snap(a.store);
  await assert.rejects(() => a.job.run(ord('SP'), CTX), /60%.*partial|looks partial/);
  assert.equal(snap(a.store), before); assert.deepEqual(writes(a.store), []);
  const ok = text(rep(...Array.from({ length: 40 }, (_, i) => line('s' + i, IN, 'S', 1, 10))));      // 40 of 60 = 67%: fine
  const b = setup({ source: fakeSource(() => ok) });
  await seed(b.store, 'SP', stored);
  assert.equal((await b.job.run(ord('SP'), CTX) as any).rows, 40);
  const c = setup({ source: fakeSource(() => small) });
  await seed(c.store, 'SP', stored);
  assert.equal((await c.job.run(ord('SP', { force: true }), CTX) as any).rows, 30);                   // forced
  const few = setup({ source: fakeSource(() => small) });                                              // a small store: the rule does not apply
  await seed(few.store, 'SP', stored.slice(0, 40));
  assert.equal((await few.job.run(ord('SP'), CTX) as any).rows, 30);
  const d = setup({ source: fakeSource(() => small) });
  await seed(d.store, 'SP', [O('KEEP', 'S')]);
  d.store.failNext.add('getOrders');
  await assert.rejects(() => d.job.run(ord('SP'), CTX), /could not be read.*cannot be made/);
  assert.deepEqual(writes(d.store), []);
  const e = setup({ source: fakeSource(() => small) });
  e.store.failNext.add('getOrders');
  assert.equal((await e.job.run(ord('SP', { force: true }), CTX) as any).rows, 30);                    // forced: goes ahead
});

test('ord: a failing replace leaves the old rows; lines outside the window are dropped and counted', async () => {
  const { job, store } = setup({ source: fakeSource(() => text(rep(line('1', IN, 'S', 1, 1), line('2', '2026-11-01T10:00:00Z', 'S', 1, 1), line('3', IN, 'T', 1, 1)))) });
  await seed(store, 'SP', [O('KEEP', 'S')]);
  store.failNext.add('replaceOrders');
  const before = snap(store);
  await assert.rejects(() => job.run(ord('SP'), CTX), /replaceOrders failed/);
  assert.equal(snap(store), before);
  const r = await job.run(ord('SP'), CTX) as any;
  assert.equal(r.rows, 2); assert.equal(r.details.brands[0].skipped.outside, 1);
});

test('ord with no brand does both, one after the other; one failing does not stop the other; the run still fails so it is seen', async () => {
  const src = fakeSource(c => c.brand === 'CPC' ? new Error('Amazon failed report C1') : text(rep(line('1', IN, 'S', 1, 1))));
  const { job, store } = setup({ source: src });
  await assert.rejects(() => job.run(ord(), CTX), (e: any) => /CPC: Amazon failed report C1/.test(e.message) && e.details.brands.length === 2 && e.details.brands[0].wrote === 1);
  assert.deepEqual(src.calls.map(c => c.brand), ['SP', 'CPC']);
  assert.equal((await store.getOrders('SP', '2026-01-01', '2026-12-31')).length, 1);
});

test('a throttled call is kept as "come back later" (retryAfterMs) so the queue retries; nothing was written', async () => {
  const { job, store } = setup({ source: fakeSource(() => new ThrottledError('reports.createReport', 61000, 'limit')) });
  await seed(store, 'SP', [O('KEEP', 'S')]);
  await assert.rejects(() => job.run(ord('SP'), CTX), (e: any) => e.retryAfterMs === 61000 && /speed limit/.test(e.message));
  assert.deepEqual(writes(store), []);
});

test('one run at a time; the report wait is cut to the time left; a run over its budget writes nothing', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const slow = setup({ mode: 'dry', source: fakeSource(async () => { await gate; return text(rep(line('1', IN, 'S', 1, 1))); }) });
  const first = slow.job.run(ord('SP'), CTX);
  const second = await slow.job.run(ord('SP'), CTX) as any;
  assert.deepEqual(second, { rows: 0, details: { skipped: 'the last run is still going' } });
  release(); await first;
  assert.ok(await slow.job.run(ord('SP'), CTX));                               // free again after the first finished

  const src = fakeSource(() => text(rep(line('1', IN, 'S', 1, 1))));
  await setup({ mode: 'dry', budgetMs: 100_000, source: src }).job.run(ord('SP'), CTX);
  assert.equal(src.calls[0].wait, 80_000);                                      // 100 s budget − 20 s kept for the store
  let t = NOW;
  const over = setup({ now: () => t, source: fakeSource(() => { t += 10 * 60_000; return text(rep(line('1', IN, 'S', 1, 1))); }) });
  await seed(over.store, 'SP', [O('KEEP', 'S')]);
  await assert.rejects(() => over.job.run(ord('SP'), CTX), /over its time budget/);
  assert.deepEqual(writes(over.store), []);
});

test('a store that hangs is cut off by its timeout (dry compare says so, write refuses)', async () => {
  class Hang extends MemInventoryStore { getOrders(): Promise<OrderRow[]> { return new Promise(() => { /* never */ }); } }
  const store = new Hang();
  const src = fakeSource(() => text(rep(line('1', IN, 'S', 1, 1))));
  const dry = makeInvOrdersJob({ mode: 'dry', store, source: src, now: () => NOW, storeTimeoutMs: 30 });
  const r = await dry.run(ord('SP'), CTX) as any;
  assert.match(r.details.brands[0].compare.error, /did not answer within/);
  const wr = makeInvOrdersJob({ mode: 'write', store, source: src, now: () => NOW, storeTimeoutMs: 30 });
  await assert.rejects(() => wr.run(ord('SP'), CTX), /could not be read/);
  assert.deepEqual(store.calls, []);
});

/* ---------- step hist ---------- */

const histRows = (...ids: [string, string][]) => text(rep(...ids.map(([id, when]) => line(id, when, 'S', 1, 5))));

test('hist write: 30-day windows from 2025-01-01, month by month, progress recorded, and a later run resumes (never repeats a window)', async () => {
  const seen: string[][] = [];
  const src = fakeSource(c => c.start.startsWith('2025-01-01')
    ? histRows(['a', '2025-01-15T20:00:00Z'], ['b', '2025-01-30T20:00:00Z'])
    : histRows(['c', '2025-02-10T20:00:00Z'], ['d', '2025-01-31T20:00:00Z'], ['e', '2025-02-28T20:00:00Z']));
  const { job, store } = setup({ source: src });
  const orig = store.upsertOrders.bind(store);
  store.upsertOrders = async (b, rows) => { seen.push(rows.map(r => r.order_date.slice(0, 7))); return orig(b, rows); };
  const r = await job.run(hist('SP', { windows: 2 }), CTX) as any;
  assert.equal(r.rows, 5);
  assert.deepEqual(src.calls.map(c => [c.start, c.end]), [['2025-01-01T08:00:00.000Z', '2025-01-31T07:59:59.000Z'], ['2025-01-31T08:00:00.000Z', '2025-03-02T07:59:59.000Z']]);
  assert.deepEqual(seen, [['2025-01', '2025-01'], ['2025-01'], ['2025-02', '2025-02']]);   // one call per month: window 1 → Jan (a, b); window 2 → Jan (d), then Feb (c, e)
  const st = await store.getMeta(histKey('SP')) as any;
  assert.deepEqual([st.cursor, st.lines, st.windows, st.done], ['2025-03-02', 5, 2, false]);
  assert.equal(store.orders.size, 5);

  src.calls.length = 0;
  const r2 = await job.run(hist('SP', { windows: 1 }), CTX) as any;                  // the next run: the window AFTER the finished ones
  assert.equal(src.calls[0].start, '2025-03-02T08:00:00.000Z');
  assert.equal(r2.details.brands[0].cursor, '2025-04-01');
  assert.equal(((await store.getMeta(histKey('SP'))) as any).windows, 3);
});

test('hist: the last window ends today, the record says done, and a finished history is only reported (restart loads it again)', async () => {
  const src = fakeSource(() => histRows(['z', '2026-12-01T20:00:00Z']));
  const { job, store } = setup({ source: src });
  await store.setMeta(histKey('SP'), { cursor: '2026-11-20', lines: 100, windows: 20, done: false, startedAt: 'x', updatedAt: 'x' });
  const r = await job.run(hist('SP'), CTX) as any;
  assert.equal(src.calls.length, 1);
  assert.equal(src.calls[0].end, new Date(NOW - 180000).toISOString());                // today's window ends 3 minutes ago
  const st = await store.getMeta(histKey('SP')) as any;
  assert.deepEqual([st.cursor, st.lines, st.windows, st.done], ['2026-12-13', 101, 21, true]);
  assert.equal(r.details.brands[0].done, true);
  src.calls.length = 0;
  const again = await job.run(hist('SP'), CTX) as any;
  assert.match(again.details.brands[0].skippedWhy, /already loaded/); assert.equal(src.calls.length, 0);
  await job.run(hist('SP', { restart: true, windows: 1 }), CTX);
  assert.equal(src.calls[0].start, '2025-01-01T08:00:00.000Z');
});

test('hist: not ready, refused, failed or a failing progress write never moves the cursor past unfinished work', async () => {
  const mk = (answer: (c: Call, n: number) => ReportOutcome | Error) => {
    const x = setup({ source: fakeSource(answer) });
    return x;
  };
  const cursorOf = async (s: MemInventoryStore) => ((await s.getMeta(histKey('SP'))) as any)?.cursor ?? null;
  const p = mk(() => ({ kind: 'pending', reportId: 'R' }));
  const r = await p.job.run(hist('SP', { windows: 3 }), CTX) as any;
  assert.deepEqual(r.details.brands[0].pending, { from: '2025-01-01', to: '2025-01-30' }); assert.equal(await cursorOf(p.store), null); assert.equal(p.store.orders.size, 0);
  const bad = mk(() => text('Settlement\tTotal\n1\t2\n'));
  await assert.rejects(() => bad.job.run(hist('SP'), CTX), /2025-01-01 → 2025-01-30: .*not the orders report/); assert.equal(await cursorOf(bad.store), null);
  const fail = mk(() => new Error('Amazon failed report H1'));
  await assert.rejects(() => fail.job.run(hist('SP'), CTX), /H1/); assert.equal(await cursorOf(fail.store), null);
  // progress write fails after the lines were stored: the cursor stays, the next run repeats the window, and the table has no duplicates
  const pw = mk(() => histRows(['a', '2025-01-15T20:00:00Z']));
  pw.store.failNext.add('setMeta');
  await assert.rejects(() => pw.job.run(hist('SP', { windows: 1 }), CTX), /setMeta failed/);
  assert.equal(await cursorOf(pw.store), null); assert.equal(pw.store.orders.size, 1);
  await pw.job.run(hist('SP', { windows: 1 }), CTX);
  assert.equal(await cursorOf(pw.store), '2025-01-31'); assert.equal(pw.store.orders.size, 1);
  // an empty window (Amazon cancelled it: no orders) moves on without writing
  const em = mk(() => ({ kind: 'empty', why: 'Amazon cancelled report E1 (no orders in the window)' }));
  await em.job.run(hist('SP', { windows: 2 }), CTX);
  assert.equal(await cursorOf(em.store), '2025-03-02'); assert.equal(em.store.orders.size, 0); assert.ok(!em.store.calls.includes('upsertOrders'));
});

test('hist: a progress record that cannot be believed stops the step (nothing is asked, nothing written, no silent restart)', async () => {
  for (const bad of [{ cursor: 'soon' }, 'x', { cursor: '2024-12-31', lines: 0, windows: 0, done: false }, { cursor: '2027-01-01', lines: 0, windows: 0, done: false }, { cursor: '2025-01-01', lines: -1, windows: 0, done: false }, { cursor: '2025-01-01', lines: 0, windows: 0, done: 'no' }]) {
    const src = fakeSource(() => text(rep(line('1', IN, 'S', 1, 1))));
    const { job, store } = setup({ source: src });
    await store.setMeta(histKey('SP'), bad);
    await assert.rejects(() => job.run(hist('SP'), CTX), /not valid.*restart/, JSON.stringify(bad));
    assert.equal(src.calls.length, 0); assert.deepEqual(store.orders.size, 0);
  }
  assert.equal(parseHistState(null, '2026-12-12', 'SP'), null);
  assert.equal(parseHistState({ cursor: '2026-12-13', lines: 1, windows: 1, done: true }, '2026-12-12', 'SP')!.done, true);
});

test('hist dry: compares the next windows with the store and writes NOTHING (no orders, no progress record)', async () => {
  const src = fakeSource(c => c.start.startsWith('2025-01-01') ? histRows(['a', '2025-01-15T20:00:00Z'], ['b', '2025-01-20T20:00:00Z']) : histRows(['c', '2025-02-10T20:00:00Z']));
  const { job, store } = setup({ mode: 'dry', source: src });
  await seed(store, 'SP', [O('a', 'S', { order_date: '2025-01-15', purchased_at: '2025-01-15T20:00:00.000Z', revenue: 5 }), O('zz', 'S', { order_date: '2025-01-22' })]);
  const before = snap(store);
  const one = await job.run(hist('SP'), CTX) as any;
  assert.equal(src.calls.length, 1);                                                  // dry looks at ONE window unless asked for more
  const w = one.details.brands[0].windows[0];
  assert.deepEqual([w.from, w.to, w.compare.same, w.compare.new, w.compare.onlyInStore], ['2025-01-01', '2025-01-30', 1, 1, 1]);
  const three = await job.run(hist('SP', { windows: 3 }), CTX) as any;
  assert.equal(three.details.brands[0].windows.length, 3);
  assert.equal(snap(store), before);
  assert.deepEqual(store.calls.filter(c => c !== 'getOrders' && c !== 'getMeta'), []);
  assert.equal(await store.getMeta(histKey('SP')), null);
});

test('hist: no window is started without the time to finish it', async () => {
  const src = fakeSource(() => histRows(['a', '2025-01-15T20:00:00Z']));
  const { job, store } = setup({ source: src, budgetMs: 60_000 });
  const r = await job.run(hist('SP', { windows: 3 }), CTX) as any;
  assert.equal(src.calls.length, 0); assert.match(r.details.brands[0].skippedWhy, /time budget/); assert.equal(store.orders.size, 0);
});

/* ---------- through the real gateway, with a fake Amazon ---------- */

const SPHOST = 'sellingpartnerapi-na.amazon.com';
function amazon(o: { statuses?: string[]; body?: string; gzip?: boolean; existing?: any[]; fileStatus?: number } = {}) {
  const posts: any[] = []; let looks = 0;
  const route: FakeRoute = (url, init) => {
    if (url.hostname === 'files.amazon.test') return o.fileStatus ? new Response('no', { status: o.fileStatus }) : new Response(o.gzip ? gzipSync(o.body ?? '') : (o.body ?? ''));
    if (url.hostname !== SPHOST) return null;
    if (init.method === 'POST') { posts.push(JSON.parse(String(init.body))); return json({ reportId: 'NEW-1' }, 202); }
    if (url.pathname === '/reports/2021-06-30/reports') return json({ reports: o.existing ?? [] });
    if (url.pathname.includes('/documents/')) return json({ url: 'https://files.amazon.test/doc', compressionAlgorithm: o.gzip ? 'GZIP' : undefined });
    const st = (o.statuses ?? ['DONE'])[Math.min(looks++, (o.statuses ?? ['DONE']).length - 1)];
    return json({ processingStatus: st, reportDocumentId: st === 'DONE' ? 'DOC-1' : undefined });
  };
  return { route, posts, looks: () => looks };
}
function realGateway(owner = 'backend') {
  let t = NOW;
  const now = () => t;
  return { now, gw: new AmazonGateway({ env: amazonEnv, now, limiter: new MemoryLimiter(now), sleep: async ms => { t += ms; }, controls: controlsFrom([{ key: 'share', value: 1 }, { key: 'owner:orders-report', value: owner }]) }) };
}
beforeEach(() => clearTokenCache());

test('through the gateway: the source reuses/creates one report, reads it (gzip too), and maps Amazon cancelled → empty, not ready → pending, failed → error', async () => {
  const clock = { t: NOW };
  const opts = { now: () => clock.t, sleep: async (ms: number) => { clock.t += ms; }, pollEveryMs: 1000 };
  const spec = { reportType: 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL', marketplaceIds: ['ATVPDKIKX0DER'], dataStartTime: '2026-11-23T08:00:00.000Z', dataEndTime: '2026-12-12T17:57:00.000Z' };
  const run = async (a: ReturnType<typeof amazon>, wait = 5000) => {
    const f = fakeFetch([lwa, a.route]);
    try { return await gatewaySource(realGateway().gw, opts)('SP', spec, wait); } finally { f.restore(); }
  };
  const ok = amazon({ statuses: ['IN_QUEUE', 'IN_PROGRESS', 'DONE'], body: 'a\tb\n1\t2\n', gzip: true });
  assert.deepEqual(await run(ok), { kind: 'text', text: 'a\tb\n1\t2\n', reportId: 'NEW-1' });
  assert.equal(ok.posts.length, 1); assert.equal(ok.posts[0].reportType, spec.reportType);
  const reused = amazon({ existing: [{ reportId: 'OLD-9', dataStartTime: spec.dataStartTime, dataEndTime: spec.dataEndTime }], body: 'x\n' });
  assert.equal(((await run(reused)) as any).reportId, 'OLD-9'); assert.equal(reused.posts.length, 0);
  assert.deepEqual(await run(amazon({ statuses: ['CANCELLED'] })), { kind: 'empty', why: 'Amazon cancelled report NEW-1 (no orders in the window)' });
  const slow = amazon({ statuses: ['IN_PROGRESS'] });
  assert.deepEqual(await run(slow, 3000), { kind: 'pending', reportId: 'NEW-1' });
  assert.ok(slow.looks() >= 2 && slow.looks() <= 5, 'looked ' + slow.looks() + ' times');           // a limited number of looks
  await assert.rejects(() => run(amazon({ statuses: ['FATAL'] })), /failed report NEW-1/);
  await assert.rejects(() => run(amazon({ statuses: ['DONE'], fileStatus: 403 })), /Downloading report/);
  await assert.rejects(() => gatewaySource(realGateway().gw, opts)('SP', spec, -1), /number of milliseconds/);
});

test('end to end through the gateway: ord write stores the lines; while Apps Script still owns the dataset nothing is fetched and nothing written', async () => {
  const body = rep(line('1', IN, 'S', 2, '9.99'), line('2', IN, 'T', 1, '5'));
  const run = async (owner: string) => {
    const a = amazon({ body, gzip: true }), g = realGateway(owner);
    const f = fakeFetch([lwa, a.route]);
    const { job, store } = setup({ source: undefined, now: g.now, sleep: async () => {}, pollEveryMs: 1000 });
    await seed(store, 'SP', [O('KEEP', 'S', { order_date: '2026-12-01' })]);
    try {
      const r = await job.run(ord('SP'), { ...CTX, now: g.now, gateway: async () => g.gw }).then(x => ({ ok: true as const, x }), e => ({ ok: false as const, e }));
      return { r, store, posts: a.posts, calls: f.calls };
    } finally { f.restore(); }
  };
  const mine = await run('backend');
  assert.ok(mine.r.ok); assert.equal((mine.r as any).x.rows, 2);
  assert.equal(mine.posts.length, 1);
  assert.deepEqual([mine.posts[0].marketplaceIds, mine.posts[0].dataStartTime], [['ATVPDKIKX0DER'], '2026-11-23T08:00:00.000Z']);
  assert.deepEqual((await mine.store.getOrders('SP', '2026-01-01', '2026-12-31')).map(x => x.order_id), ['1', '2']);
  const theirs = await run('apps-script');
  assert.ok(!theirs.r.ok); assert.match(String((theirs.r as any).e.message), /belongs to apps-script/);
  assert.equal(theirs.posts.length, 0); assert.equal(theirs.calls.filter(c => c.url.includes(SPHOST)).length, 0);
  assert.deepEqual((await theirs.store.getOrders('SP', '2026-01-01', '2026-12-31')).map(x => x.order_id), ['KEEP']);
});
