import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withJobDefaults, DRY_BY_DEFAULT, WRITE_BY_DEFAULT } from '../src/lib/job-defaults.ts';
import { invOrdersMode } from '../src/jobs/inv-orders.ts';
import { invMode } from '../src/jobs/inv-shipments.ts';
import { catMode } from '../src/jobs/inv-catalog.ts';
import { invStockMode } from '../src/jobs/inv-stock.ts';

const reader = (m: Record<string, string>) => (n: string) => m[n] ?? '';
const WRITERS = ['INV_CATALOG_JOB', 'INV_ORDERS_JOB', 'INV_SHIPMENTS_JOB', 'INV_STOCK_JOB', 'REPL_SNAP_JOB'];

test('an empty switch reads as dry for every dry-listed job, and never as write', () => {
  const env = withJobDefaults(reader({}));
  for (const n of DRY_BY_DEFAULT) assert.equal(env(n), 'dry', n);
  assert.ok(!DRY_BY_DEFAULT.some(n => env(n) === 'write'));
});

test('write is a default for exactly the five inventory jobs Umesh said yes to, and nothing else', () => {
  assert.deepEqual([...WRITE_BY_DEFAULT], WRITERS);
  const env = withJobDefaults(reader({}));
  for (const n of WRITERS) assert.equal(env(n), 'write', n);
  // the two lists never overlap, so a job has one default only
  assert.ok(!WRITE_BY_DEFAULT.some(n => DRY_BY_DEFAULT.includes(n)));
  // the order audits and the Shopify jobs are still dry
  for (const n of ['ORDER_AUDITS_JOB', 'SHOPIFY_CACHE_JOB', 'SHOPIFY_SKU_JOB']) assert.equal(env(n), 'dry', n);
});

test('a switch that is set wins: off stays off, dry stays dry, write stays write', () => {
  const env = withJobDefaults(reader({
    INV_ORDERS_JOB: 'off', INV_STOCK_JOB: 'dry', ORDER_AUDITS_JOB: 'write', INV_CATALOG_JOB: 'dry',
  }));
  assert.equal(env('INV_ORDERS_JOB'), 'off');
  assert.equal(env('INV_STOCK_JOB'), 'dry');                         // a write default can be pulled by one word
  assert.equal(env('ORDER_AUDITS_JOB'), 'write');
  assert.equal(env('INV_CATALOG_JOB'), 'dry');
  assert.equal(withJobDefaults(reader({ REPL_SNAP_JOB: 'off' }))('REPL_SNAP_JOB'), 'off');
});

test('names that are not job switches pass straight through, empty stays empty', () => {
  const env = withJobDefaults(reader({ SUPABASE_URL: 'https://x', MCF_CREATE: '', SHOPIFY_INPROGRESS: '', OTHER: 'a' }));
  assert.equal(env('SUPABASE_URL'), 'https://x');
  assert.equal(env('MCF_CREATE'), '');           // MCF create never defaults on, not even to dry
  assert.equal(env('SHOPIFY_INPROGRESS'), '');
  assert.equal(env('OTHER'), 'a');
});

test('JOBS_DEFAULT=off puts every empty switch back to off, the write defaults too', () => {
  for (const v of ['off', 'OFF', '0', 'false', 'no']) {
    const env = withJobDefaults(reader({ JOBS_DEFAULT: v }));
    for (const n of [...DRY_BY_DEFAULT, ...WRITE_BY_DEFAULT]) assert.equal(env(n), '', `${n} with JOBS_DEFAULT=${v}`);
  }
  assert.equal(withJobDefaults(reader({ JOBS_DEFAULT: 'dry' }))('ORDER_AUDITS_JOB'), 'dry');
});

test('JOBS_WRITE_DEFAULT=off turns only the write defaults back to dry', () => {
  for (const v of ['off', 'OFF', '0', 'false', 'no']) {
    const env = withJobDefaults(reader({ JOBS_WRITE_DEFAULT: v }));
    for (const n of WRITERS) assert.equal(env(n), 'dry', `${n} with ${v}`);
    assert.equal(env('ORDER_AUDITS_JOB'), 'dry', v);                  // dry defaults are unaffected
  }
  // a set switch still beats it
  assert.equal(withJobDefaults(reader({ JOBS_WRITE_DEFAULT: 'off', INV_ORDERS_JOB: 'write' }))('INV_ORDERS_JOB'), 'write');
});

test('the real mode readers turn every defaulted inventory switch into write', () => {
  const env = withJobDefaults(reader({}));
  assert.equal(catMode(env('INV_CATALOG_JOB')), 'write');
  assert.equal(invOrdersMode(env('INV_ORDERS_JOB')), 'write');
  assert.equal(invMode(env('INV_SHIPMENTS_JOB')), 'write');
  assert.equal(invStockMode(env('INV_STOCK_JOB')), 'write');
});
