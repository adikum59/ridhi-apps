process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_DOCS, SEND_BYTES, SupabaseDocSink, SupabaseDocSource, batches, cleanDocs, type FsDoc } from '../src/lib/doc-sink.ts';
import { withTimeout } from '../src/lib/with-timeout.ts';

const T = '2026-11-18T06:30:00.000Z';
const put = (p: string, v: Record<string, unknown> = { a: 1 }): FsDoc => ({ k: 'put', p, v, t: T });
const rpcOf = (answer: (fn: string, args: any) => unknown = (_f, a) => a.p_docs.length) => {
  const calls: { fn: string; args: any }[] = [];
  return { calls, rpc: async (fn: string, args: object) => { calls.push({ fn, args }); return answer(fn, args) as any; } };
};

test('sink: calls fs_docs_put exactly as SbMirror.gs does (p_project, p_docs of {k,p,v,t})', async () => {
  const { calls, rpc } = rpcOf();
  await new SupabaseDocSink({ rpc }).put([put('orderAudits/SP_dup'), { k: 'delete', p: 'orderAudits/old', v: null, t: T }]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, 'fs_docs_put');
  assert.deepEqual(calls[0].args, { p_project: 'price-research-48ff3', p_docs: [put('orderAudits/SP_dup'), { k: 'delete', p: 'orderAudits/old', v: null, t: T }] });
});

test('sink: config documents lose key / secret / token / password fields, other collections keep every field', () => {
  const [a, b] = cleanDocs([put('config/api', { key: 'x', apiSecret: 'y', Token2: 'z', password: 'p', note: 'n' }), put('orderAudits/SP_dup', { key: 1 })]);
  assert.deepEqual(a.v, { note: 'n' });
  assert.deepEqual(b.v, { key: 1 });
});

test('sink: a bad document refuses the whole list and nothing is sent', async () => {
  const bad: unknown[] = [
    'x', { k: 'update', p: 'a/b', v: {}, t: T }, put('nocollection'), put('a/b/c'), put('a/'), put('a/ b'), { k: 'put', p: 'a/b', v: [1], t: T },
    { k: 'put', p: 'a/b', v: {}, t: 'yesterday' }, { k: 'put', p: 'a/b', v: null, t: T },
  ];
  for (const b of bad) {
    const { calls, rpc } = rpcOf();
    await assert.rejects(new SupabaseDocSink({ rpc }).put([put('ok/doc'), b as FsDoc]), undefined, JSON.stringify(b));
    assert.equal(calls.length, 0, JSON.stringify(b));
  }
  assert.throws(() => cleanDocs('x'), /list/);
  assert.throws(() => cleanDocs([put('a/b'), put('a/b')]), /twice/);
  assert.throws(() => cleanDocs([put('a/b', { big: 'x'.repeat(SEND_BYTES) })]), /larger than/);
});

test('sink: pieces of at most 300 documents / 3,000,000 bytes, in order, none lost', () => {
  const many = Array.from({ length: 650 }, (_, i) => put('c/d' + i));
  const parts = batches(many);
  assert.deepEqual(parts.map(p => p.length), [MAX_DOCS, MAX_DOCS, 50]);
  assert.deepEqual(parts.flat().map(d => d.p), many.map(d => d.p));
  const fat = Array.from({ length: 5 }, (_, i) => put('c/f' + i, { x: 'y'.repeat(1_400_000) }));
  assert.deepEqual(batches(fat).map(p => p.length), [2, 2, 1]);
  assert.deepEqual(batches([]), []);
});

test('sink: a short count from the database is a failure, never "mostly written"', async () => {
  const { rpc } = rpcOf(() => 1);
  await assert.rejects(new SupabaseDocSink({ rpc }).put([put('a/b'), put('a/c')]), /took 1 of 2/);
  const none = rpcOf(() => null);
  await assert.rejects(new SupabaseDocSink({ rpc: none.rpc }).put([put('a/b')]), /took 0 of 1/);
});

test('sink: an rpc failure is passed on; the time limit stops a long send between pieces; the project name is checked', async () => {
  await assert.rejects(new SupabaseDocSink({ rpc: async () => { throw new Error('Supabase fs_docs_put 500: boom'); } }).put([put('a/b')]), /500/);
  let t = 0;
  const { calls, rpc } = rpcOf();
  const sink = new SupabaseDocSink({ rpc }, { now: () => (t += 100_000), limitMs: 150_000 });
  await assert.rejects(sink.put(Array.from({ length: 700 }, (_, i) => put('c/d' + i))), /out of time/);
  assert.equal(calls.length, 1);
  assert.throws(() => new SupabaseDocSink({ rpc }, { project: 'x/y' }), /not valid/);
  assert.throws(() => new SupabaseDocSink({ rpc }, { project: '' }), /not valid/);
});

test('source: reads through fs_get as the ERP door does; anything but an object is "none"', async () => {
  const { calls, rpc } = rpcOf((_f, a) => (a.p_id === 'SP_dup' ? { status: 'ok' } : a.p_id === 'list' ? [1] : null));
  const src = new SupabaseDocSource({ rpc });
  assert.deepEqual(await src.get('orderAudits/SP_dup'), { status: 'ok' });
  assert.equal(await src.get('orderAudits/list'), null);
  assert.equal(await src.get('orderAudits/none'), null);
  assert.deepEqual(calls[0], { fn: 'fs_get', args: { p_coll: 'orderAudits', p_id: 'SP_dup' } });
  await assert.rejects(src.get('nope'), /collection\/id/);
});

test('withTimeout: answers in time, fails when late and says which call, passes errors on', async () => {
  assert.equal(await withTimeout(async () => 7, 1000, 'x'), 7);
  await assert.rejects(withTimeout(() => new Promise(() => undefined), 20, 'the thing'), /the thing took longer than 0 s/);
  await assert.rejects(withTimeout(async () => { throw new Error('inner'); }, 1000, 'x'), /inner/);
  await assert.rejects(withTimeout(() => { throw new Error('sync'); }, 1000, 'x'), /sync/);
});
