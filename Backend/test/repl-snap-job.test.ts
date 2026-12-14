process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SinkDoc, DocSink } from '../src/lib/doc-sink.ts';
import { makeReplSnapJob, replSnapMode, currentFromFeed, type CurrentSnapshots } from '../src/jobs/repl-snap-job.ts';
import { replFeedProvider } from '../src/erp/reads/repl-feed.ts';
import type { BrandInputs, Brand, SnapshotInputs } from '../src/erp/rules-biz/repl-snap.ts';

const NOW = Date.UTC(2026, 11, 12, 6, 30);
const KEY = 'sb_secret_0123456789abcdefghij';
const COLS = ['SKU', 'Total Stock', 'Warehouse', 'Last 30 Days', 'Last 90 Days', 'Last 90 Days $'];

/* (the writer itself is the shared one in lib/doc-sink.ts, tested in fs-doc-sink.test.ts, including the replshop mirror) */

/* ---------------- the job ---------------- */
const mkRow = (i: number) => [`S${i}`, 10 + (i % 7), 10, 30, 90, 9000];
const inputsFor = (n: number): BrandInputs => ({ inv: { cols: COLS, rows: Array.from({ length: n }, (_, i) => mkRow(i)), at: NOW - 1000 }, ships: [], cat: [['s1'], ['S2'], ['s1']],
  orders: { at: 0, months: [], read: async () => [] } });
const provider = (n: number, over: Partial<Record<Brand, BrandInputs | Error>> = {}): SnapshotInputs => ({
  async forBrand(b) { const o = over[b]; if (o instanceof Error) throw o; return o ?? inputsFor(n); },
});
/** a sink that keeps documents like ERP data does (path → value), and records the calls */
function memSink(store: Map<string, any> = new Map(), failOn?: (docs: SinkDoc[], n: number) => boolean) {
  const calls: SinkDoc[][] = [];
  const sink: DocSink = { async put(docs) { calls.push(docs); if (failOn?.(docs, calls.length)) throw new Error('sink down'); for (const d of docs) { if (d.k === 'delete') store.delete(d.p); else store.set(d.p, JSON.parse(JSON.stringify(d.v))); } } };
  return { sink, calls, store };
}
const readerOf = (store: Map<string, any>) => async (coll: string, id: string) => store.get(`${coll}/${id}`) ?? null;
const currentOf = (store: Map<string, any>) => currentFromFeed(replFeedProvider({ fsDoc: readerOf(store) }));

function setup(o: { mode?: 'off' | 'dry' | 'write'; n?: number; over?: Partial<Record<Brand, BrandInputs | Error>>; store?: Map<string, any>; failOn?: (d: SinkDoc[], n: number) => boolean; budgetMs?: number; now?: () => number; loadTimeoutMs?: number; current?: () => Promise<CurrentSnapshots> } = {}) {
  const m = memSink(o.store, o.failOn), logs: any[] = [];
  const job = makeReplSnapJob({ mode: o.mode ?? 'write', inputs: provider(o.n ?? 30, o.over), sink: m.sink, current: o.current ?? currentOf(m.store), now: o.now ?? (() => NOW), log: l => logs.push(l), budgetMs: o.budgetMs, loadTimeoutMs: o.loadTimeoutMs });
  return { job, ...m, logs };
}
const run = (job: ReturnType<typeof makeReplSnapJob>, task: object = { job: 'repl-snap' }) => (job.run as any)(task, {});

test('the switch: only dry and write are modes; anything else is off, never write', () => {
  assert.equal(replSnapMode(undefined), 'off'); assert.equal(replSnapMode(''), 'off'); assert.equal(replSnapMode('on'), 'off'); assert.equal(replSnapMode('true'), 'off');
  assert.equal(replSnapMode('dry'), 'dry'); assert.equal(replSnapMode(' WRITE '), 'write'); assert.equal(replSnapMode('writes'), 'off');
});

test('off: nothing is read, nothing is written', async () => {
  let touched = 0;
  const job = makeReplSnapJob({ mode: 'off', inputs: { forBrand: async () => { touched++; return inputsFor(3); } }, sink: { put: async () => { touched++; } }, current: async () => { touched++; return {}; } });
  const r = await run(job);
  assert.deepEqual([r.rows, touched], [0, 0]);
});

test('dry: builds, compares with what is stored, writes nothing', async () => {
  const store = new Map<string, any>();
  const first = setup({ store });
  await run(first.job);                                                   // a snapshot to compare with
  const stored = new Map(store); first.calls.length = 0;
  store.get('replrows/SP_0').r[0].last30 = 99;                            // someone changed a figure
  store.get('replrows/SP_0').r.pop(); store.get('repl/SP').n = 29;          // and a row is missing (the header agrees, so the reader accepts it)
  const d = setup({ mode: 'dry', store, n: 30 });
  const res = await run(d.job);
  assert.equal(d.calls.length, 0); assert.equal(res.rows, 0);
  const sp = res.details.brands.find((b: any) => b.brand === 'SP');
  assert.deepEqual([sp.rows, sp.compare.newRows, sp.compare.storedRows, sp.compare.changed, sp.compare.onlyNew], [30, 30, 29, 1, ['S29']]);
  assert.deepEqual(sp.compare.byField, { last30: 1 }); assert.equal(sp.compare.samples[0].sku, 'S0');
  assert.deepEqual([...store.keys()].sort(), [...stored.keys()].sort());   // the store is untouched (apart from the edit made above)
});

test('dry with no snapshot yet and with an unreadable store', async () => {
  const empty = setup({ mode: 'dry', n: 5 });
  const r = await run(empty.job);
  assert.equal(r.details.brands[0].compare.onlyNewCount, 5);
  const broken = setup({ mode: 'dry', n: 5, current: async () => { throw new Error('rpc down'); } });
  const r2 = await run(broken.job);
  assert.match(r2.details.brands[0].compare.error, /could not be read: rpc down/); assert.equal(broken.calls.length, 0);
});

test('write: rows first, headers last, and a reader sees the snapshot whole (rows equal, chunk counts right)', async () => {
  const w = setup({ n: 1600 });
  const r = await run(w.job);
  assert.equal(r.rows, 3200);                                              // both brands
  const order = w.calls.map(c => c.map(d => d.p.split('/')[0]));
  assert.deepEqual(order[0].filter((x, i, a) => a.indexOf(x) === i), ['replrows', 'replslimrows', 'replshoprows']);
  assert.deepEqual(order[1], ['repl', 'replslim', 'replshop']);            // SP: rows call, then headers call; CPC the same
  assert.equal(w.calls.length, 4);
  const seen = await replFeedProvider({ fsDoc: readerOf(w.store) })();
  assert.equal(seen.snapshot.SP!.rows.length, 1600); assert.equal(seen.snapshot.CPC!.rows.length, 1600);
  assert.deepEqual((seen.snapshot.SP!.rows[5] as any).sku, 'S5');
  assert.equal(w.store.get('repl/SP').chunks, 3); assert.equal(w.store.get('replshoprows/SP_1').r.length, 100);
  assert.deepEqual(seen.snapshot.SP!.catalogSkus, ['S1', 'S2']);          // catalogue: upper case, no repeats
});

test('write: a failure while writing the headers leaves the old header (the reader never sees a header ahead of its rows)', async () => {
  const store = new Map<string, any>();
  await run(setup({ store, n: 50 }).job);
  const oldHeader = JSON.stringify(store.get('repl/SP'));
  const w = setup({ store, n: 60, failOn: (docs) => docs[0].p.startsWith('repl/') });
  await assert.rejects(run(w.job), /SP: sink down/);
  assert.equal(JSON.stringify(store.get('repl/SP')), oldHeader);
  assert.equal(w.calls.length, 4);                                         // SP rows, SP header (failed); CPC rows, CPC header (failed) — each brand fails alone
});

test('write: a smaller snapshot deletes the chunks it no longer uses, after the headers', async () => {
  const store = new Map<string, any>();
  await run(setup({ store, n: 1500 }).job);                                // 3 full chunks
  assert.ok(store.has('replrows/SP_2'));
  const w = setup({ store, n: 1300 });                                     // 1300 ≥ 80% of 1500: 2 chunks
  await run(w.job);
  assert.ok(!store.has('replrows/SP_2')); assert.equal(store.get('repl/SP').chunks, 2);
  const last = w.calls.at(-1)!;
  assert.deepEqual(last.map(d => d.k), ['delete']);                        // the delete call is after the header call
  assert.deepEqual(w.calls.map(c => c[0].p.split('/')[0]).slice(0, 3), ['replrows', 'repl', 'replrows']);
});

test('write refuses an implausible snapshot: empty, or under 80% of the current; force lifts only the second', async () => {
  const store = new Map<string, any>();
  await run(setup({ store, n: 100 }).job);
  const before = JSON.stringify([...store.entries()]);
  const low = setup({ store, n: 79 });
  await assert.rejects(run(low.job), /refused to write: the new snapshot has 79 rows, fewer than 80% of the current 100/);
  assert.equal(low.calls.length, 0); assert.equal(JSON.stringify([...store.entries()]), before);
  const ok = setup({ store, n: 80 });
  assert.equal((await run(ok.job)).rows, 160);
  const forced = setup({ store, n: 10 });
  assert.equal((await run(forced.job, { job: 'repl-snap', args: { force: true } })).rows, 20);
  assert.equal(store.get('repl/SP').n, 10);
  const empty = setup({ store, n: 0 });
  await assert.rejects(run(empty.job, { job: 'repl-snap', args: { force: true } }), /no inventory stored/);        // an empty inventory is not a snapshot, forced or not
  assert.equal(store.get('repl/SP').n, 10);
  await assert.rejects(run(setup({ store, n: 5 }).job, { job: 'repl-snap', args: { force: 'yes' } }), /refused to write/);   // only the boolean true forces
});

test('write: when the current snapshot cannot be read the 80% check cannot be made, so nothing is written (unless forced)', async () => {
  const w = setup({ n: 10, current: async () => { throw new Error('rpc down'); } });
  await assert.rejects(run(w.job), /could not be read \(rpc down\)/);
  assert.equal(w.calls.length, 0);
  const f = setup({ n: 10, current: async () => { throw new Error('rpc down'); } });
  assert.equal((await run(f.job, { job: 'repl-snap', args: { force: true } })).rows, 20);
});

test('write: one brand failing does not stop or spoil the other; the run reports the failure', async () => {
  const w = setup({ n: 20, over: { CPC: new Error('inventory storage down') } });
  await assert.rejects(run(w.job), /CPC: inventory storage down/);
  assert.ok(w.store.has('repl/SP') && !w.store.has('repl/CPC'));
  assert.equal(w.logs[0].brands.find((b: any) => b.brand === 'SP').wrote.rows, 20);
  const one = setup({ n: 20 });
  assert.equal((await run(one.job, { job: 'repl-snap', brand: 'CPC' })).rows, 20);
  assert.ok(!one.store.has('repl/SP') && one.store.has('repl/CPC'));
});

test('inputs that do not answer, a brand that is not a brand, write without a sink, the time budget, one run at a time', async () => {
  const slow = makeReplSnapJob({ mode: 'dry', inputs: { forBrand: () => new Promise(() => {}) }, current: async () => ({}), loadTimeoutMs: 20 });
  await assert.rejects(run(slow), /SP inputs did not answer within/);
  const w = setup({ n: 5 });
  await assert.rejects(run(w.job, { job: 'repl-snap', brand: 'XX' }), /not SP or CPC/);
  await assert.rejects(run(makeReplSnapJob({ mode: 'write', inputs: provider(5), current: async () => ({}) })), /needs a document sink/);
  let t = NOW; const late = setup({ n: 5, budgetMs: 1000, now: () => (t += 600) });
  await assert.rejects(run(late.job), /time budget/);
  assert.ok(late.calls.length < 4);
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const busy = makeReplSnapJob({ mode: 'dry', inputs: { forBrand: async () => { await gate; return inputsFor(3); } }, current: async () => ({}) });
  const first = run(busy), second = await run(busy);
  assert.deepEqual(second.details, { skipped: 'the last run is still going' });
  release(); await first;
});

test('currentFromFeed: "no snapshot" is an answer, any other failure is passed on; nothing secret in the logs', async () => {
  assert.deepEqual(await currentFromFeed(async () => { throw new Error('There is no replenishment snapshot for either brand.'); })(), { SP: null, CPC: null });
  await assert.rejects(currentFromFeed(async () => { throw new Error('repl/SP_1 is missing'); })(), /missing/);
  const w = setup({ n: 5 });
  await run(w.job);
  assert.ok(!JSON.stringify(w.logs).includes(KEY));
});
