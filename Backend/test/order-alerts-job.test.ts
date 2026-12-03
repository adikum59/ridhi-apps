import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeOrderAlertsJob, alertChanges, alertsMode } from '../src/jobs/order-alerts-job.ts';

/* A tiny built page: the production block with just enough for the job (ordLines, ordDueIndex, ptList, oalEntry). */
const PAGE = `<script type="module">
/* ================= PRODUCTION TRACKER */
let PTG = {}, PT = {}, QC = {}, SOX = {}, MDBX = {}, FLOW = {}, ORD_IX = {};
function ptList(raw) { return raw ? Object.values(raw) : []; }
function ordDueIndex() { return new Map(); }
function ordLines() { return (PTG.ob || []).map(r => ({ open: true, orderNo: r.orderNo, sku: r.sku, qty: r.qty })); }
function oalEntry(l) { return l.open ? { no: l.orderNo, sku: l.sku, ch: 'AMZ', what: 'x', qty: l.qty, pr: 0, fs: 0, due: '', dh: '', st: 'make', tab: 'ord', id: l.orderNo + '__' + l.sku } : null; }
/* ================= SHOPIFY ORDERS & ADJUSTMENTS */
</script>`;
/* The page file goes in the system temp folder, or beside the tests when that one cannot be written (this office PC). */
const pagePath = () => {
  let d: string;
  try { d = mkdtempSync(join(tmpdir(), 'oal-')); }
  catch { const base = join(import.meta.dirname, '.tmp'); mkdirSync(base, { recursive: true }); d = mkdtempSync(join(base, 'oal-')); }
  const p = join(d, 'index.html'); writeFileSync(p, PAGE); return p;
};

function fakeCache(ob: Record<string, any>, stored: Record<string, any>, failed: string[] = []) {
  return { data: { pt_orderBook: ob, pt_orderAlerts: { l: stored } } as any, last: {}, complete: true, refresh: async () => failed };
}
const e = (no: string, qty: number) => ({ no, sku: 'S', ch: 'AMZ', what: 'x', qty, pr: 0, fs: 0, due: '', dh: '', st: 'make', tab: 'ord', id: no + '__S' });

test('off by default: an unknown or empty setting is off, and an off job does nothing', async () => {
  assert.equal(alertsMode(undefined), 'off'); assert.equal(alertsMode('yes'), 'off'); assert.equal(alertsMode('dry'), 'dry');
  let saved = 0;
  const job = makeOrderAlertsJob({ pg: null as any, pagePath: pagePath(), mode: 'off', cache: fakeCache({}, {}), save: async () => { saved++; } });
  const out: any = await job.run({ job: 'order-alerts' }, {} as any);
  assert.equal(saved, 0); assert.match(out.details.skipped, /off/);
});

test('dry: works the list out and counts the differences, but never saves', async () => {
  let saved = 0;
  const job = makeOrderAlertsJob({ pg: null as any, pagePath: pagePath(), mode: 'dry', now: () => 1000,
    cache: fakeCache({ a: { orderNo: 'A', sku: 'S', qty: 2 } }, { 'A__S': e('A', 1), 'GONE__S': e('GONE', 1) }), save: async () => { saved++; } });
  const out: any = await job.run({ job: 'order-alerts' }, {} as any);
  assert.equal(saved, 0);
  assert.deepEqual([out.details.change, out.details.remove, out.rows], [1, 1, 0]);
  assert.deepEqual(out.details.samples, { add: [], change: [{ key: 'A__S', fields: 'qty' }], remove: ['GONE__S'] });
});

test('write: saves exactly the changed and removed lines, marked as the server\'s', async () => {
  const saves: any[] = [];
  const job = makeOrderAlertsJob({ pg: null as any, pagePath: pagePath(), mode: 'write', now: () => 5000,
    cache: fakeCache({ a: { orderNo: 'A', sku: 'S', qty: 2 } }, { 'A__S': e('A', 1), 'GONE__S': e('GONE', 1) }), save: async c => { saves.push(...c); } });
  await job.run({ job: 'order-alerts' }, {} as any);
  assert.deepEqual(saves.map(c => [c.p, c.v ? c.v.qty : 'gone', c.v ? c.v.w : 'gone']), [['pt_orderAlerts/l/A__S', 2, 's'], ['pt_orderAlerts/l/GONE__S', 'gone', 'gone']]);
});

test('write: a broken-looking result is refused and nothing is saved', async () => {
  let saved = 0;
  const stored = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`O${i}__S`, e(`O${i}`, 1)]));
  const job = makeOrderAlertsJob({ pg: null as any, pagePath: pagePath(), mode: 'write', cache: fakeCache({}, stored), save: async () => { saved++; } });
  await assert.rejects(job.run({ job: 'order-alerts' }, {} as any), /refused to write: the server worked out no lines/);
  assert.equal(saved, 0);
});

test('a list that could not be read stops the run before any work or save', async () => {
  let saved = 0;
  const job = makeOrderAlertsJob({ pg: null as any, pagePath: pagePath(), mode: 'write', cache: fakeCache({}, {}, ['pt_baseData']), save: async () => { saved++; } });
  await assert.rejects(job.run({ job: 'order-alerts' }, {} as any), /registers not read: pt_baseData/);
  assert.equal(saved, 0);
});

test('alertChanges: puts for added and changed lines, null for removed ones', () => {
  const next = new Map([['N__S', e('N', 1)]]);
  const c = alertChanges(next as any, { add: ['N__S'], change: [], remove: ['X__S'] }, 0);
  assert.deepEqual(c.map(x => [x.k, x.p, x.v === null]), [['put', 'pt_orderAlerts/l/N__S', false], ['put', 'pt_orderAlerts/l/X__S', true]]);
});
