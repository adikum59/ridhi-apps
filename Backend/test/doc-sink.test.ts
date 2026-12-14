process.env.TZ = 'Asia/Kolkata';

/* The shared writer against what the Apps Script mirror (SbMirror.gs) really sent, plus the options the jobs use:
 * the collection allow-list, the time stamp it fills in, and the engine-inbox mirror for replshop. The rest of the writer's
 * rules are in fs-doc-sink.test.ts. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SupabaseDocSink, SupabaseDocSource, DEFAULT_PROJECT, type SinkDoc } from '../src/lib/doc-sink.ts';
import { FakeShopify, loadGs, haveGs, plainJson } from './support-shopify.ts';

const NOW = Date.UTC(2026, 10, 18, 6, 30);
const ALLOWED = ['shopify_cache', 'shopify_cache_days'];
const fsName = (p: string) => `projects/${DEFAULT_PROJECT}/databases/(default)/documents/${p}`;
const put = (p: string, json: string, at = 5): SinkDoc => ({ k: 'put', p, v: { json, at } });

function fakeCore(answer: (fn: string, args: any) => any = (_f, a) => a.p_docs.filter((d: any) => d.k === 'put').length) {
  const calls: { fn: string; args: any }[] = [];
  return { calls, rpc: async (fn: string, args: object) => { calls.push({ fn, args }); return answer(fn, args); } } as any;
}

test('payload is exactly what SbMirror.gs sent (same documents, same batches), on fixed + large sets', { skip: !haveGs('SbMirror.gs') }, async () => {
  const sets: SinkDoc[][] = [
    [put('shopify_cache/meta', '{"v":1}', 123), { k: 'delete', p: 'shopify_cache_days/SP_2026-01-01' }, put('shopify_cache_days/SP_2026-11-18', '{"orders":{}}', 7)],
    Array.from({ length: 650 }, (_, i) => put(`shopify_cache_days/CPC_d${i}`, '{"x":' + i + '}', i)),
    Array.from({ length: 5 }, (_, i) => put(`shopify_cache_days/SP_big${i}`, JSON.stringify({ s: 'y'.repeat(1_100_000) }), i)),
    Array.from({ length: 40 }, (_, i) => (i % 3 ? put(`shopify_cache_days/SP_m${i}`, '{"k":"' + 'z'.repeat(i * 5000) + '"}', i) : { k: 'delete', p: `shopify_cache_days/SP_m${i}` } as SinkDoc)),
  ];
  for (const docs of sets) {
    const oldCalls: any[] = [];
    const w = loadGs(['SbMirror.gs'], { clock: { ms: NOW }, shop: new FakeShopify([]), props: { SUPABASE_SERVICE_KEY: 'sb_secret_x' },
      other: (url, opts) => { const b = JSON.parse(opts.payload); oldCalls.push({ url, args: b }); return { status: 200, headers: {}, text: String(b.p_docs.filter((d: any) => d.k === 'put').length) }; } });
    const writes = docs.map(d => d.k === 'delete' ? { delete: fsName(d.p) } : { update: { name: fsName(d.p), fields: { json: { stringValue: String(d.v!.json) }, at: { integerValue: String(d.v!.at) } } } });
    w.ctx.W = writes;
    w.run('sbMirror_(W)');
    const core = fakeCore();
    await new SupabaseDocSink(core, { allowed: ALLOWED, now: () => NOW }).put(docs);
    assert.equal(core.calls.length, oldCalls.length, 'same number of sends');
    core.calls.forEach((c: any, i: number) => {
      assert.equal(c.fn, 'fs_docs_put'); assert.ok(oldCalls[i].url.endsWith('/rpc/fs_docs_put'));
      assert.deepEqual(plainJson(c.args), plainJson(oldCalls[i].args));
    });
  }
});

test('the allow-list and the document checks refuse before anything is sent', async () => {
  const core = fakeCore();
  const sink = new SupabaseDocSink(core, { allowed: ALLOWED, now: () => NOW });
  const good = put('shopify_cache/meta', '{}');
  for (const bad of [put('shopify_cache', '{}'), put('shopify_cache/a/b', '{}'), put('other_coll/x', '{}'), put('shopify_cache/ba d', '{}'), put('../x/y', '{}'),
    { k: 'put', p: 'shopify_cache/x' } as any, { k: 'zap', p: 'shopify_cache/x' } as any, null as any, { k: 'delete', p: 'other/x' }]) {
    await assert.rejects(sink.put([good, bad]), Error);
  }
  await assert.rejects(sink.put('x' as any), /list/);
  await assert.rejects(sink.put([put('other_coll/x', '{}')]), /not one this writer may touch/);
  assert.equal(core.calls.length, 0);
  await sink.put([]); assert.equal(core.calls.length, 0);
});

test('a document with no time gets the time of the send; a delete needs no value', async () => {
  const core = fakeCore();
  await new SupabaseDocSink(core, { allowed: ALLOWED, now: () => NOW }).put([put('shopify_cache/meta', '{}'), { k: 'delete', p: 'shopify_cache/old' }]);
  const t = new Date(NOW).toISOString();
  assert.deepEqual(core.calls[0].args.p_docs, [{ k: 'put', p: 'shopify_cache/meta', v: { json: '{}', at: 5 }, t }, { k: 'delete', p: 'shopify_cache/old', v: null, t }]);
});

test('a short or odd count from ERP data is a failure, but a delete of nothing takes none', async () => {
  const docs = [put('shopify_cache/a', '{}'), put('shopify_cache/b', '{}')];
  for (const ans of [1, 'x', null, undefined, {}]) await assert.rejects(new SupabaseDocSink(fakeCore(() => ans), { allowed: ALLOWED }).put(docs), /took/);
  await new SupabaseDocSink(fakeCore(() => '2'), { allowed: ALLOWED }).put(docs);                  // a number as text is fine
  await new SupabaseDocSink(fakeCore(() => 0), { allowed: ALLOWED }).put([{ k: 'delete', p: 'shopify_cache/zz' }]);
  await assert.rejects(new SupabaseDocSink({ rpc: async () => { throw new Error('ERP data fs_docs_put 500'); } } as any, { allowed: ALLOWED }).put(docs), /500/);
});

test('replshop / replshoprows also go to the engine inbox (mirror), as SbMirror.gs did; nothing else does', async () => {
  const core = fakeCore((fn, a) => (fn === 'mirror' ? 1 : a.p_docs.length));
  const m = { match: /^replshop(rows)?\//, screen: 'pricing api double write' };
  const t = '2026-12-12T06:30:00.000Z';
  const d = (p: string, k: 'put' | 'delete' = 'put'): SinkDoc => ({ k, p, v: k === 'put' ? { a: 1 } : null, t });
  await new SupabaseDocSink(core, { mirror: m }).put([d('replrows/SP_0'), d('replshoprows/SP_0'), d('replshop/SP'), d('repl/SP'), d('replshoprows/SP_9', 'delete')]);
  const mir = core.calls.filter((c: any) => c.fn === 'mirror');
  assert.equal(core.calls.filter((c: any) => c.fn === 'fs_docs_put').length, 1);
  assert.equal(mir.length, 1);
  assert.deepEqual(mir[0].args.p_changes.map((x: any) => [x.k, x.p, x.t]), [['put', 'fs/replshoprows/SP_0', t], ['put', 'fs/replshop/SP', t], ['delete', 'fs/replshoprows/SP_9', t]]);
  assert.equal(mir[0].args.p_screen, 'pricing api double write');
  const none = fakeCore();
  await new SupabaseDocSink(none).put([d('replshop/SP')]);                                            // no mirror unless asked
  assert.equal(none.calls.length, 1);
  const other = fakeCore();
  await new SupabaseDocSink(other, { mirror: m, project: 'some-other-project' }).put([d('replshop/SP')]);   // and only for the Firestore project ERP data mirrors
  assert.equal(other.calls.length, 1);
});

test('source: null for a missing document, the value otherwise, a bad path or a silent ERP data refused', async () => {
  const seen: any[] = [];
  const src = new SupabaseDocSource({ rpc: async (fn: string, a: any) => { seen.push([fn, a]); return a.p_id === 'meta' ? { json: '{}', at: 1 } : undefined; } } as any);
  assert.deepEqual(await src.get('shopify_cache/meta'), { json: '{}', at: 1 });
  assert.equal(await src.get('shopify_cache/nope'), null);
  assert.deepEqual(seen[0], ['fs_get', { p_coll: 'shopify_cache', p_id: 'meta' }]);
  await assert.rejects(src.get('shopify cache/x'), /collection\/id/);
  await assert.rejects(new SupabaseDocSource({ rpc: () => new Promise(() => {}) } as any, 30).get('shopify_cache/meta'), /took longer/);
  await assert.rejects(new SupabaseDocSource({ rpc: async () => { throw new Error('fs_get: permission denied'); } } as any).get('shopify_cache/meta'), /permission/);
});
