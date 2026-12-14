import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AmazonGateway } from '../src/lib/gateway.ts';
import { MemoryLimiter } from '../src/lib/limiter.ts';
import { controlsFrom } from '../src/lib/controls.ts';
import { runTask, type JobDef } from '../src/lib/tasks.ts';
import { handle, amazonGateway, type Route } from '../src/lib/router.ts';
import { FakeDb, env } from './fakes.ts';

/* The Amazon call counts must reach backend.amazon_calls (rpc count_calls) after every task and every route, whatever
 * the outcome. Before, only three routes flushed, so a job's "throttled" answers were never seen by anyone. */

/** A gateway whose switches refuse everything: no network is touched, and each call is counted as "refused". */
const mkGateway = () => new AmazonGateway({ env, controls: controlsFrom([{ key: 'share', value: 0.5 }]), limiter: new MemoryLimiter(() => 1_000_000) });
const callOnce = async (gw: AmazonGateway) => {
  try { await gw.call('fbaInventory.getInventorySummaries', 'SP', { path: '/x' }, { dataset: 'fba-inventory' }); } catch { /* refused: counted */ }
};
const counted = (db: FakeDb) => db.rpcs.filter(r => r.fn === 'count_calls');
const job = (name: string, run: JobDef['run']): JobDef => ({ name, run });

test('a job that works: its Amazon counts are flushed once the task ends', async () => {
  const db = new FakeDb();
  const jobs = { j: job('j', async (_t, ctx) => { await callOnce(await ctx.gateway()); return 1; }) };
  const r = await runTask({ job: 'j' }, { jobs, env, db, gateway: async () => mkGateway() });
  assert.equal(r.outcome, 'done');
  const c = counted(db);
  assert.equal(c.length, 1);
  assert.deepEqual((c[0].args as any).p_rows, [{ brand: 'SP', op: 'fbaInventory.getInventorySummaries', outcome: 'refused', n: 1 }]);
});

test('a job that fails still has its counts flushed, and the failure is still the answer', async () => {
  const db = new FakeDb();
  const jobs = { j: job('j', async (_t, ctx) => { await callOnce(await ctx.gateway()); throw new Error('boom'); }) };
  const r = await runTask({ job: 'j' }, { jobs, env, db, gateway: async () => mkGateway() });
  assert.equal(r.outcome, 'failed');
  assert.match(String(r.error), /boom/);
  assert.equal(counted(db).length, 1);
});

test('a job that asks for two gateways has both counted; a job that never calls Amazon sends nothing', async () => {
  const db = new FakeDb();
  const two = { j: job('j', async (_t, ctx) => { await callOnce(await ctx.gateway()); await callOnce(await ctx.gateway()); return 0; }) };
  await runTask({ job: 'j' }, { jobs: two, env, db, gateway: async () => mkGateway() });
  assert.equal(counted(db).length, 2);
  const db2 = new FakeDb();
  const none = { j: job('j', async () => 0) };
  await runTask({ job: 'j' }, { jobs: none, env, db: db2, gateway: async () => mkGateway() });
  assert.equal(counted(db2).length, 0);
});

test('counting is best effort: a log that fails, or a gateway fake with no flush, never fails the task', async () => {
  const bad = new FakeDb();
  (bad as any).rpc = async () => { throw new Error('log down'); };
  const jobs = { j: job('j', async (_t, ctx) => { await callOnce(await ctx.gateway()); return 5; }) };
  const r = await runTask({ job: 'j' }, { jobs, env, db: bad, gateway: async () => mkGateway() });
  assert.equal(r.outcome, 'done'); assert.equal(r.rows, 5);
  const r2 = await runTask({ job: 'j' }, { jobs: { j: job('j', async (_t, ctx) => { await ctx.gateway(); return 2; }) }, env, db: new FakeDb(), gateway: (async () => ({})) as any });
  assert.equal(r2.outcome, 'done');
});

test('a route that calls Amazon has its counts flushed too; a route that flushed itself adds nothing twice', async () => {
  const db = new FakeDb();
  const viaRoute: Route = { name: 'x', method: 'GET', param: 'x', auth: 'key', async run(_p, ctx) { await callOnce(await amazonGateway(ctx)); return { ok: true }; } };
  const selfFlush: Route = { name: 'y', method: 'GET', param: 'y', auth: 'key', async run(_p, ctx) { const g = await amazonGateway(ctx); await callOnce(g); await g.flush(ctx.db); return { ok: true }; } };
  const failing: Route = { name: 'z', method: 'GET', param: 'z', auth: 'key', async run(_p, ctx) { await callOnce(await amazonGateway(ctx)); throw new Error('nope'); } };
  const deps = { env, db, routes: [viaRoute, selfFlush, failing], gateway: async () => mkGateway() };
  const key = 'secret-key';
  await handle(deps as any, 'GET', { x: '1', key }, '');
  assert.equal(counted(db).length, 1);
  await handle(deps as any, 'GET', { y: '1', key }, '');
  assert.equal(counted(db).length, 2);                       // one more from y's own flush, none extra from the handler
  const a = await handle(deps as any, 'GET', { z: '1', key }, '');
  assert.match(a.body, /nope/);
  assert.equal(counted(db).length, 3);
});
