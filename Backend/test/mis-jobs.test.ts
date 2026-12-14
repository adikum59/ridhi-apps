/* The two MIS jobs as this backend sees them: both switched off by default, both refusing to run half-configured,
 * and the rule for when a run of many steps counts as a failure. No network and no keys: nothing here calls out. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTask } from '../src/lib/tasks.ts';
import { JOBS } from '../src/jobs/index.ts';
import { summarise, SKIPPED } from '../src/jobs/mis-run.ts';
import type { StepResult } from '../src/mis/live.ts';
import { FakeDb, envFrom, ENV } from './fakes.ts';

const NOW = Date.parse('2026-12-07T10:00:00Z');
const noGateway = async () => { throw new Error('this test does not call Amazon'); };
const deps = (over: Record<string, string>, db = new FakeDb()) =>
  ({ jobs: JOBS, env: envFrom({ ...ENV, ...over }), db, gateway: noGateway as any, now: () => NOW });

test('every MIS job is registered under the name its timer queues', () => {
  for (const job of ['mis-live', 'mis-feeds', 'mis-sales']) {
    assert.ok(Object.hasOwn(JOBS, job), `${job} is not in JOBS`);
    assert.equal(JOBS[job].name, job);
  }
});

test('with the switch off a MIS job does nothing, and says so instead of writing a silent zero', async () => {
  // mis-sales has no switch of its own: with MIS_LIVE blank it stops too (see mis-sales.test.ts).
  for (const [job, sw] of [['mis-live', 'MIS_LIVE'], ['mis-feeds', 'MIS_FEEDS'], ['mis-sales', 'MIS_LIVE']]) {
    const db = new FakeDb();
    const r = await runTask({ job }, deps({ MIS_LIVE: '', MIS_FEEDS: '', MIS_SALES: '' }, db));
    assert.equal(r.outcome, 'done', `${job} should not fail when it is simply off`);
    assert.equal(r.rows, 0);
    assert.deepEqual(db.runs[0].details, { skipped: `${sw} is not "on"` });
    assert.deepEqual(db.tables, {}, `${job} wrote something while switched off`);
  }
});

test('"on" without a Supabase key fails loudly rather than running half-configured', async () => {
  const db = new FakeDb();
  const r = await runTask({ job: 'mis-live' }, deps({ MIS_LIVE: 'on', SUPABASE_SERVICE_KEY: '' }, db));
  assert.equal(r.outcome, 'failed');
  assert.match(db.runs[0].error!, /SUPABASE_SERVICE_KEY is not set/);
});

test('the switch is read per run, so a task queued by hand while it is off still does nothing', async () => {
  const off = await runTask({ job: 'mis-feeds' }, deps({ MIS_FEEDS: 'off' }));
  assert.equal(off.outcome, 'done');
  assert.equal(off.rows, 0);
});

const step = (job: string, ok: boolean, rows = 0): StepResult =>
  ({ job, brand: 'SP', ok, rows, ms: 1, ...(ok ? {} : { error: 'it broke' }) });

test('one source failing is not an outage: the run is still OK, and the error is kept', () => {
  const out = summarise('MIS live run', [step('amazon_sales', true, 40), step('meta_ads', false)]);
  assert.equal(out.rows, 40);
  const d = out.details as { steps: number; failed: number; errors: string[] };
  assert.equal(d.steps, 2);
  assert.equal(d.failed, 1);
  assert.deepEqual(d.errors, ['meta_ads:SP — it broke']);
});

test('every step failing IS an outage: the whole run fails, with the first errors named', () => {
  assert.throws(() => summarise('MIS live run', [step('amazon_sales', false), step('shopify', false)]),
    /every step failed · amazon_sales:SP — it broke · shopify:SP — it broke/);
});

test('a run with no steps at all is not called a failure (nothing was due)', () => {
  const out = summarise('MIS feeds run', []);
  assert.equal(out.rows, 0);
  assert.equal((out.details as { steps: number }).steps, 0);
});

test('SKIPPED names the switch that is off, so the log says which one to turn on', () => {
  assert.deepEqual(SKIPPED('MIS_LIVE'), { rows: 0, details: { skipped: 'MIS_LIVE is not "on"' } });
});
