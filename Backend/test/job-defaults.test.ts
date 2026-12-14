import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withJobDefaults, DRY_BY_DEFAULT } from '../src/lib/job-defaults.ts';
import { invOrdersMode } from '../src/jobs/inv-orders.ts';
import { invMode } from '../src/jobs/inv-shipments.ts';
import { catMode } from '../src/jobs/inv-catalog.ts';
import { invStockMode } from '../src/jobs/inv-stock.ts';

const reader = (m: Record<string, string>) => (n: string) => m[n] ?? '';

test('an empty switch reads as dry, for every listed job, and never as write', () => {
  const env = withJobDefaults(reader({}));
  for (const n of DRY_BY_DEFAULT) assert.equal(env(n), 'dry', n);
  assert.ok(!DRY_BY_DEFAULT.some(n => env(n) === 'write'));
});

test('a switch that is set wins: off stays off, write stays write', () => {
  const env = withJobDefaults(reader({ INV_ORDERS_JOB: 'off', INV_STOCK_JOB: 'write', REPL_SNAP_JOB: 'dry' }));
  assert.equal(env('INV_ORDERS_JOB'), 'off');
  assert.equal(env('INV_STOCK_JOB'), 'write');
  assert.equal(env('REPL_SNAP_JOB'), 'dry');
});

test('names that are not job switches pass straight through, empty stays empty', () => {
  const env = withJobDefaults(reader({ SUPABASE_URL: 'https://x', MCF_CREATE: '', SHOPIFY_INPROGRESS: '', OTHER: 'a' }));
  assert.equal(env('SUPABASE_URL'), 'https://x');
  assert.equal(env('MCF_CREATE'), '');           // MCF create never defaults on, not even to dry
  assert.equal(env('SHOPIFY_INPROGRESS'), '');
  assert.equal(env('OTHER'), 'a');
});

test('JOBS_DEFAULT=off puts every empty switch back to off', () => {
  for (const v of ['off', 'OFF', '0', 'false', 'no']) {
    const env = withJobDefaults(reader({ JOBS_DEFAULT: v }));
    for (const n of DRY_BY_DEFAULT) assert.equal(env(n), '', `${n} with JOBS_DEFAULT=${v}`);
  }
  assert.equal(withJobDefaults(reader({ JOBS_DEFAULT: 'dry' }))('INV_ORDERS_JOB'), 'dry');
});

test('the real mode readers turn the defaulted word into dry, never write', () => {
  const env = withJobDefaults(reader({}));
  assert.equal(invOrdersMode(env('INV_ORDERS_JOB')), 'dry');
  assert.equal(invMode(env('INV_SHIPMENTS_JOB')), 'dry');
  assert.equal(catMode(env('INV_CATALOG_JOB')), 'dry');
  assert.equal(invStockMode(env('INV_STOCK_JOB')), 'dry');
});
