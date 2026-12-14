/* The 5-minute sales tick (src/mis/live.ts, runSalesTick + jobs/mis-sales.ts).
 *
 * What these tests hold in place is the REASON the job exists: it must run the two cheap steps and NOTHING else.
 * If someone ever adds ads, the breakdown or Meta to it, Amazon gets ~1,700 report requests a day and starts
 * throttling — so "which steps ran" is asserted exactly, not loosely. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTick, runSalesTick } from '../src/mis/live.ts';
import { FakeDb, fakeFetch, json, gz, metricsAnswer, env } from './mis-fakes.ts';
import { runTask } from '../src/lib/tasks.ts';
import { JOBS } from '../src/jobs/index.ts';
import { FakeDb as JobFakeDb, envFrom, ENV } from './fakes.ts';

// 20 Nov 2026, 9:35 PM Pacific — the same instant the live-tick tests use
const NOW = Date.parse('2026-11-21T05:35:00Z');

/* Only what the two sales steps need. Anything the tick must NOT touch (the Ads host, Meta, the backfill sheet)
 * is deliberately absent: if a step for one of them creeps in, its call finds no stub and the test fails. */
function salesServices() {
  return fakeFetch([
    u => u.hostname === 'api.amazon.com' ? json({ access_token: 'tok', expires_in: 3600 }) : null,
    u => u.pathname.startsWith('/sales/v1/orderMetrics') ? metricsAnswer(u) : null,
    u => u.hostname === 'ridhi.myshopify.com' ? json({ orders: [
      { id: 1, created_at: '2026-11-20T08:15:00-08:00', financial_status: 'paid', line_items: [{ price: '30.00', quantity: 2 }] },
      { id: 2, created_at: '2026-11-19T22:00:00-08:00', financial_status: 'paid', line_items: [{ price: '15.00', quantity: 1 }] },
    ] }) : null,
  ]);
}

test('the sales tick runs the two cheap steps only — no ads, no breakdown, no Meta, no backfill', async () => {
  const db = new FakeDb(), f = salesServices();
  try {
    const out = await runSalesTick(db as any, env, NOW);
    assert.deepEqual(out.filter(r => !r.ok), [], JSON.stringify(out.filter(r => !r.ok)));
    assert.deepEqual(out.map(r => r.job + ':' + (r.brand || '')), ['amazon_sales:SP', 'shopify:SP', 'amazon_sales:CPC']);
    // nothing an expensive step writes
    assert.deepEqual(db.rows('ads_daily'), []);
    assert.deepEqual(db.rows('shop_breakdown'), []);
  } finally { f.restore(); }
});

test('its steps log under the SAME names as the 30-minute tick, so the page\'s "data to …" follows it', async () => {
  const db = new FakeDb(), f = salesServices();
  try {
    await runSalesTick(db as any, env, NOW);
    // sellora.page_data() takes the latest fetch_runs row per job+brand; a new name would leave the page showing
    // the half-hourly tick's older timestamp and look stale.
    assert.deepEqual(db.runs.map(r => r.job + ':' + (r.brand || '')).sort(),
      ['amazon_sales:CPC', 'amazon_sales:SP', 'shopify:SP']);
    assert.ok(db.runs.every(r => r.ok));
  } finally { f.restore(); }
});

test('it writes the same sales figures the 30-minute tick writes — just more often', async () => {
  const fast = new FakeDb(), slow = new FakeDb();
  let f = salesServices();
  try { await runSalesTick(fast as any, env, NOW); } finally { f.restore(); }
  f = salesServices();
  try {
    // the full tick's other steps have no stubs here, so they fail; the two sales steps still run and write
    await runTick(slow as any, env, NOW);
  } finally { f.restore(); }

  const key = (r: Record<string, any>) => [r.brand, r.channel, r.day ?? r.hour_start].join('|');
  for (const table of ['sales_hourly', 'sales_daily']) {
    const a = fast.rows(table).map(r => key(r) + '=' + r.sales).sort();
    const b = slow.rows(table).map(r => key(r) + '=' + r.sales).sort();
    assert.deepEqual(a, b, `${table} differs between the fast tick and the 30-minute tick`);
  }
});

test('one source failing does not stop the other', async () => {
  const db = new FakeDb();
  const f = fakeFetch([
    u => u.hostname === 'api.amazon.com' ? json({ access_token: 'tok', expires_in: 3600 }) : null,
    u => u.pathname.startsWith('/sales/v1/orderMetrics') ? metricsAnswer(u) : null,
    u => u.hostname === 'ridhi.myshopify.com' ? json({ errors: 'Shopify is down' }, 500) : null,
  ]);
  try {
    const out = await runSalesTick(db as any, env, NOW);
    assert.deepEqual(out.filter(r => r.ok).map(r => r.job + ':' + r.brand), ['amazon_sales:SP', 'amazon_sales:CPC']);
    assert.deepEqual(out.filter(r => !r.ok).map(r => r.job), ['shopify']);
    assert.ok(db.rows('sales_hourly').length > 0, 'Amazon figures should still have been written');
  } finally { f.restore(); }
});

/* ---- the job wrapper ---- */

const deps = (over: Record<string, string>, db = new JobFakeDb()) =>
  ({ jobs: JOBS, env: envFrom({ ...ENV, ...over }), db, gateway: (async () => { throw new Error('no Amazon here'); }) as any, now: () => NOW });

test('mis-sales is registered under the name its timer queues', () => {
  assert.ok(Object.hasOwn(JOBS, 'mis-sales'));
  assert.equal(JOBS['mis-sales'].name, 'mis-sales');
});

/* It has NO switch of its own to turn on: it follows MIS_LIVE. The rollback for the whole MIS move is "blank
 * MIS_LIVE and resume the Firebase schedulers", so a switch of its own would have survived that rollback and gone
 * on calling Amazon beside Firebase. These two tests are what hold that rule in place. */

test('it needs no switch of its own: MIS_LIVE on is enough', async () => {
  const db = new JobFakeDb();
  const r = await runTask({ job: 'mis-sales' }, deps({ MIS_LIVE: 'on', MIS_SALES: '', SUPABASE_SERVICE_KEY: '' }, db));
  // it got past the switch and only then complained about the key — which is the point
  assert.equal(r.outcome, 'failed');
  assert.match(db.runs[0].error!, /SUPABASE_SERVICE_KEY is not set/);
});

test('blanking MIS_LIVE stops the fast tick too, so the rollback really is one switch', async () => {
  const db = new JobFakeDb();
  const r = await runTask({ job: 'mis-sales' }, deps({ MIS_LIVE: '', MIS_SALES: '' }, db));
  assert.equal(r.outcome, 'done');
  assert.equal(r.rows, 0);
  assert.deepEqual(db.runs[0].details, { skipped: 'MIS_LIVE is not "on"' });
  assert.deepEqual(db.tables, {}, 'mis-sales wrote something while MIS_LIVE was off');
});

test('MIS_SALES=off stops this one alone, even with MIS_LIVE on', async () => {
  const db = new JobFakeDb();
  const r = await runTask({ job: 'mis-sales' }, deps({ MIS_LIVE: 'on', MIS_SALES: 'off' }, db));
  assert.equal(r.outcome, 'done');
  assert.equal(r.rows, 0);
  assert.deepEqual(db.runs[0].details, { skipped: 'MIS_SALES is "off"' });
  assert.deepEqual(db.tables, {}, 'mis-sales wrote something while turned off');
});
