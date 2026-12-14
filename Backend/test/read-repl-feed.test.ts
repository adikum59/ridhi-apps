import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replFeedProvider } from '../src/erp/reads/repl-feed.ts';

type Docs = Record<string, unknown>;
const reader = (docs: Docs, fail: string[] = []) => async (coll: string, id: string) => {
  const k = `${coll}/${id}`;
  if (fail.includes(k)) throw new Error('boom ' + k);
  return k in docs ? docs[k] : null;
};
const row = (sku: string) => ({ sku, totalStock: 5 });
const base = (): Docs => ({
  'repl/SP': { n: 3, chunks: 2, at: '2026-12-12T09:00:00Z', recCols: ['Dec 2026'], catalogSkus: ['A1'] },
  'replrows/SP_0': { r: [row('A1'), row('A2')] },
  'replrows/SP_1': { r: [row('A3')] },
  'repl/CPC': { n: 1, rows: [row('C1')], recCols: [] },
  'repl/prodstatus': { statusOverride: { A1: 'Discontinue' }, disc: { A2: true }, hidden: { A3: true }, projOverride: { 'A1|2026-12': 10, 'A2|2026-12': 5 } },
  'repl/projoverride': { map: { 'A1|2026-12': 99 } },
  'health/SP': { chunks: 1 },
  'healthrows/SP_0': { r: [{ s: ' a1 ' }, { s: 'A2' }, { x: 1 }] },
});

test('the snapshot, the typed notes (new projections win) and the US listings are read as the page reads them', async () => {
  const f = await replFeedProvider({ fsDoc: reader(base()) })();
  assert.deepEqual(f.snapshot.SP!.rows.map((r: any) => r.sku), ['A1', 'A2', 'A3']);
  assert.deepEqual(f.snapshot.SP!.recCols, ['Dec 2026']);
  assert.deepEqual(f.snapshot.SP!.catalogSkus, ['A1']);
  assert.deepEqual(f.snapshot.CPC!.rows.map((r: any) => r.sku), ['C1']);            // a header with the rows inside (before chunking)
  assert.deepEqual(f.statusOverride, { A1: 'Discontinue' });
  assert.deepEqual(f.disc, { A2: true });
  assert.deepEqual(f.hidden, { A3: true });
  assert.deepEqual(f.projOverride, { 'A1|2026-12': 99, 'A2|2026-12': 5 });          // projoverride.map laid over the older field
  assert.deepEqual([...(f.usSkus as string[])].sort(), ['A1', 'A2']);               // trimmed, upper case
});

test('a brand with no snapshot is left out; no snapshot at all is refused', async () => {
  const d = base(); delete d['repl/CPC'];
  const f = await replFeedProvider({ fsDoc: reader(d) })();
  assert.equal(f.snapshot.CPC, null);
  const none: Docs = {};
  await assert.rejects(replFeedProvider({ fsDoc: reader(none) })(), /no replenishment snapshot/);
});

test('a missing chunk, a chunk that is not a list, or a row count that differs from the header is refused', async () => {
  const miss = base(); delete miss['replrows/SP_1'];
  await assert.rejects(replFeedProvider({ fsDoc: reader(miss) })(), /replrows\/SP_1 is missing/);
  const bad = base(); bad['replrows/SP_1'] = { r: 'x' };
  await assert.rejects(replFeedProvider({ fsDoc: reader(bad) })(), /not a list/);
  const short = base(); (short['repl/SP'] as any).n = 4;
  await assert.rejects(replFeedProvider({ fsDoc: reader(short) })(), /header says 4 rows but 3 were found/);
  const nochunk = base(); nochunk['repl/SP'] = { n: 0 };
  await assert.rejects(replFeedProvider({ fsDoc: reader(nochunk) })(), /neither chunks nor rows/);
  const huge = base(); (huge['repl/SP'] as any).chunks = 100000;
  await assert.rejects(replFeedProvider({ fsDoc: reader(huge) })(), /chunk count/);
});

test('a read that fails is refused; the typed notes not being readable is refused', async () => {
  await assert.rejects(replFeedProvider({ fsDoc: reader(base(), ['replrows/SP_0']) })(), /boom replrows\/SP_0/);
  await assert.rejects(replFeedProvider({ fsDoc: reader(base(), ['repl/prodstatus']) })(), /boom/);
  const bad = base(); bad['repl/prodstatus'] = 'x';
  await assert.rejects(replFeedProvider({ fsDoc: reader(bad) })(), /typed notes/);
});

test("the page's own fallbacks: no projoverride document or an unreadable one leaves the older field; unreadable US listings hide nothing", async () => {
  const f1 = await replFeedProvider({ fsDoc: reader(base(), ['repl/projoverride']) })();
  assert.deepEqual(f1.projOverride, { 'A1|2026-12': 10, 'A2|2026-12': 5 });
  const f2 = await replFeedProvider({ fsDoc: reader(base(), ['healthrows/SP_0']) })();
  assert.equal(f2.usSkus, null);
  const d = base(); delete d['health/SP'];
  assert.equal((await replFeedProvider({ fsDoc: reader(d) })()).usSkus, null);
});

test('missing notes give empty notes (hidden = none), not a refusal', async () => {
  const d = base(); delete d['repl/prodstatus'];
  const f = await replFeedProvider({ fsDoc: reader(d) })();
  assert.deepEqual([f.statusOverride, f.disc, f.hidden], [{}, {}, {}]);
});

test('a document that never answers is given up on, with a sentence', async () => {
  const slow = () => new Promise<unknown>(() => {});
  await assert.rejects(replFeedProvider({ fsDoc: slow, timeoutMs: 20 })(), /did not answer/);
});
