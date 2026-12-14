process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeInvStockJob, invStockMode, lastKey, SETTINGS_KEY, type InvStockDeps } from '../src/jobs/inv-stock.ts';
import { fetchAwd, fetchFba, type AmzOpts } from '../src/jobs/inv-stock-amazon.ts';
import { compareStock, normCell } from '../src/jobs/inv-stock-compare.ts';
import { AmazonError, NotOwnerError, PausedError, ThrottledError } from '../src/lib/gateway.ts';
import { OPS } from '../src/lib/amazon-limits.ts';
import { DATASETS } from '../src/lib/controls.ts';
import type { Task } from '../src/lib/tasks.ts';
import { MemInventoryStore } from './support-inventory.ts';
import { FakeGateway } from './support-inv-stock.ts';

const NOW = Date.UTC(2026, 11, 12, 6, 30);
const TASK: Task = { job: 'inv-stock', brand: 'SP' };
const env = (n: string) => (n === 'SP_MARKETPLACE_ID' ? 'MPSP' : n === 'CPC_MARKETPLACE_ID' ? 'MPCPC' : '');
const ctxFor = (gw: FakeGateway | null, now: () => number = () => NOW) => ({ env, db: {} as any, now, gateway: async () => { if (!gw) throw new Error('the gateway must not be asked for'); return gw as any; } });
const items = (n: number, from = 1) => Array.from({ length: n }, (_, i) => ({ sellerSku: 'S' + (from + i), asin: 'B0' + (from + i), totalQuantity: 10 + from + i, inventoryDetails: { fulfillableQuantity: 5 + from + i } }));
const sleeps: number[] = [];
const mk = (store: MemInventoryStore, mode: InvStockDeps['mode'], extra: Partial<InvStockDeps> = {}) =>
  makeInvStockJob({ mode, store, now: () => NOW, sleep: async ms => { sleeps.push(ms); }, ...extra });
async function baseline(store: MemInventoryStore, n = 10, brand: 'SP' | 'CPC' = 'SP') {
  const gw = new FakeGateway({ fbaItems: items(n), awdItems: [] });
  await mk(store, 'write').run({ job: 'inv-stock', brand }, ctxFor(gw));
  store.calls.length = 0;
}
const rowsOf = (s: MemInventoryStore, b: 'SP' | 'CPC' = 'SP') => s.stock.get(b)?.rows ?? [];
const err = (status: number) => new AmazonError('fbaInventory.getInventorySummaries', status, 'boom');
const FBA = 'fbaInventory.getInventorySummaries';

/* ---------- the switch ---------- */

test('the switch: off by default, dry and write only when spelled so; anything else is off', () => {
  for (const v of [undefined, '', 'off', 'OFF', 'on', 'true', '1', 'writes', 'dryrun', 'yes']) assert.equal(invStockMode(v), 'off', String(v));
  assert.equal(invStockMode('dry'), 'dry');
  assert.equal(invStockMode(' Write '), 'write');
});

test('off: nothing is asked of Amazon and nothing of the store', async () => {
  const store = new MemInventoryStore();
  const r = await mk(store, 'off').run(TASK, ctxFor(null)) as any;
  assert.equal(r.rows, 0);
  assert.match(r.details.skipped, /off/);
  assert.deepEqual(store.calls, []);
});

test('a task for a brand that does not exist is refused; args.force must be exactly true', async () => {
  const store = new MemInventoryStore();
  await assert.rejects(mk(store, 'write').run({ job: 'inv-stock', brand: 'XX' as any }, ctxFor(null)), /not SP or CPC/);
  await baseline(store, 10);
  const gw = new FakeGateway({ fbaItems: items(3), awdItems: [] });
  await assert.rejects(mk(store, 'write').run({ ...TASK, args: { force: 'true' } }, ctxFor(gw)), /fewer than 80%/);
  assert.equal(rowsOf(store).length, 10);
});

/* ---------- write ---------- */

test('write: Amazon through the gateway only (right operation, dataset, job, marketplace, token), then the rows and a note for the next run', async () => {
  const store = new MemInventoryStore();
  const gw = new FakeGateway({ fbaItems: items(7), awdItems: [{ sku: 'S2', totalOnhandQuantity: 4, totalInboundQuantity: 9 }] }, 3);
  const r = await mk(store, 'write').run(TASK, ctxFor(gw)) as any;
  assert.equal(r.rows, 7);
  const fbaCalls = gw.calls.filter(c => c.op === FBA), awdCalls = gw.calls.filter(c => c.op === 'awd.listInventory');
  assert.equal(fbaCalls.length, 3);                                   // 7 SKUs, 3 a page
  assert.equal(awdCalls.length, 1);
  for (const c of gw.calls) { assert.equal(c.brand, 'SP'); assert.deepEqual(c.ctx, { dataset: 'fba-inventory', job: 'inv-stock' }); assert.ok(Object.hasOwn(OPS, c.op)); }
  assert.ok((DATASETS as readonly string[]).includes('fba-inventory'));
  assert.deepEqual(fbaCalls[0].req, { path: '/fba/inventory/v1/summaries', query: { details: 'true', granularityType: 'Marketplace', granularityId: 'MPSP', marketplaceIds: 'MPSP' } });
  assert.equal(fbaCalls[1].req.query.nextToken, 'tok3');
  assert.deepEqual(awdCalls[0].req, { path: '/awd/2024-05-09/inventory', query: { details: 'SHOW', maxResults: 200 } });
  const stored = rowsOf(store);
  assert.equal(stored.length, 7);
  assert.equal(stored.find(x => x.SKU === 'S2')!['AWD Available'], 4);
  assert.equal(stored.find(x => x.SKU === 'S2')!['AWD Transit'], 9);
  assert.equal(store.stock.get('SP')!.at, new Date(NOW).toISOString());
  const note = store.meta.get(lastKey('SP')) as any;
  assert.equal(note.fbaSkus, 7);
  assert.equal(note.rows, 7);
});

test('the orders are read for the 90 days up to the Los Angeles date; settings come from the meta key "settings"', async () => {
  const store = new MemInventoryStore();
  const asked: unknown[][] = [], metaAsked: string[] = [];
  const g = store.getOrders.bind(store), m = store.getMeta.bind(store);
  store.getOrders = async (b, f, t) => { asked.push([b, f, t]); return g(b, f, t); };
  store.getMeta = async k => { metaAsked.push(k); return m(k); };
  await mk(store, 'write').run(TASK, ctxFor(new FakeGateway({ fbaItems: items(2), awdItems: [] })));
  assert.deepEqual(asked, [['SP', '2026-09-12', '2026-12-11']]);
  assert.ok(metaAsked.includes(SETTINGS_KEY));
});

test('both brands when no brand is given; one brand failing does not undo the other, and is said', async () => {
  const store = new MemInventoryStore();
  const gw = new FakeGateway({ fbaItems: items(4), awdItems: [] });
  gw.hook = (_i, op, _req) => undefined;
  await mk(store, 'write').run({ job: 'inv-stock' }, ctxFor(gw));
  assert.equal(rowsOf(store, 'SP').length, 4);
  assert.equal(rowsOf(store, 'CPC').length, 4);
  assert.deepEqual([...new Set(gw.calls.map(c => c.brand))], ['SP', 'CPC']);
  // now CPC's Amazon fails
  const store2 = new MemInventoryStore();
  const gw2 = new FakeGateway({ fbaItems: items(4), awdItems: [] });
  const logged: any[] = [];
  gw2.hook = (_i, op) => (op === FBA && gw2.calls[gw2.calls.length - 1].brand === 'CPC' ? Promise.reject(err(500)) : undefined);
  await assert.rejects(mk(store2, 'write', { log: l => logged.push(l) }).run({ job: 'inv-stock' }, ctxFor(gw2)), /CPC: FBA inventory page 1 failed \(4 tries\)/);
  assert.equal(rowsOf(store2, 'SP').length, 4);
  assert.equal(rowsOf(store2, 'CPC').length, 0);
  assert.equal(logged.length, 1);
});

/* ---------- the hard rule: a failed FBA page never becomes zeros ---------- */

test('a page that fails 4 times stops the run; the old figures stay, nothing is written', async () => {
  const store = new MemInventoryStore();
  await baseline(store, 10);
  const before = JSON.stringify(rowsOf(store));
  sleeps.length = 0;
  const gw = new FakeGateway({ fbaItems: items(10, 1), awdItems: [] }, 4);
  gw.hook = (i) => (i >= 1 ? Promise.reject(err(503)) : undefined);              // page 1 fine, page 2 never answers
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(gw)), /FBA inventory page 2 failed \(4 tries\) - old inventory kept/);
  assert.equal(gw.calls.length, 5);
  assert.deepEqual(sleeps, [3000, 6000, 9000]);
  assert.equal(JSON.stringify(rowsOf(store)), before);
  assert.ok(!store.calls.includes('setStock') && !store.calls.includes('setMeta'));
});

test('a page that fails once is tried again and the run goes on', async () => {
  const store = new MemInventoryStore();
  const gw = new FakeGateway({ fbaItems: items(5), awdItems: [] }, 2);
  gw.hook = (i) => (i === 1 ? Promise.reject(err(500)) : undefined);
  await mk(store, 'write').run(TASK, ctxFor(gw));
  assert.equal(rowsOf(store).length, 5);
});

test('an answer that is not a page (no payload, null, text) counts as a failed page, never as an empty list', async () => {
  for (const bad of [{}, null, 'oops', { payload: null }, { payload: { inventorySummaries: 'x' } }]) {
    const store = new MemInventoryStore();
    await baseline(store, 6);
    const gw = new FakeGateway({ fbaItems: [], awdItems: [] });
    gw.hook = (_i, op) => (op === FBA ? bad : undefined);
    await assert.rejects(mk(store, 'write').run(TASK, ctxFor(gw)), /FBA inventory page 1 failed/, JSON.stringify(bad));
    assert.equal(rowsOf(store).length, 6);
  }
});

test('a list with no SKU at all is refused (an account with an empty list is a broken answer here)', async () => {
  const store = new MemInventoryStore();
  await baseline(store, 6);
  const gw = new FakeGateway({ fbaItems: [{ asin: 'x' }, { sellerSku: '' }, { sellerSku: 5 }], awdItems: [] });
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(gw)), /no SKU at all/);
  assert.equal(rowsOf(store).length, 6);
});

test('an expired page token (400) makes the list start again from page 1, once; a second one stops the run', async () => {
  const store = new MemInventoryStore();
  const gw = new FakeGateway({ fbaItems: items(6), awdItems: [] }, 2);
  gw.hook = (i) => (i === 1 ? Promise.reject(err(400)) : undefined);
  const logged: any[] = [];
  await mk(store, 'write', { log: l => logged.push(l) }).run(TASK, ctxFor(gw));
  assert.equal(rowsOf(store).length, 6);                                         // each SKU once, no page doubled
  assert.equal(logged[0].brands[0].fbaRestarted, true);
  assert.equal(gw.calls.filter(c => c.op === FBA).length, 1 + 1 + 3);            // p1, p2(400), then p1 p2 p3 again = 1 + 1 + 3
  const s2 = new MemInventoryStore();
  await baseline(s2, 6);
  const gw2 = new FakeGateway({ fbaItems: items(6), awdItems: [] }, 2);
  gw2.hook = (i, op) => (op === FBA && i > 0 && gw2.calls[i].req.query.nextToken ? Promise.reject(err(400)) : undefined);
  await assert.rejects(mk(s2, 'write').run(TASK, ctxFor(gw2)), /FBA inventory page 2 failed \(1 try\)/);
  assert.equal(rowsOf(s2).length, 6);
});

test('a 400 without a token, and a 403, are answers and are not retried', async () => {
  const store = new MemInventoryStore();
  const gw = new FakeGateway({ fbaItems: items(3), awdItems: [] });
  gw.hook = (_i, op) => (op === FBA ? Promise.reject(err(403)) : undefined);
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(gw)), /failed \(1 try\)/);
  assert.equal(gw.calls.length, 1);
});

test('wait, pause and not-owner answers of the gateway are passed on as they are (the queue retries a wait)', async () => {
  const store = new MemInventoryStore();
  const gw = new FakeGateway({ fbaItems: items(3), awdItems: [] });
  gw.hook = () => Promise.reject(new ThrottledError(FBA, 12_000, 'amazon'));
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(gw)), (e: any) => e instanceof ThrottledError && e.retryAfterMs === 12_000);
  assert.equal(gw.calls.length, 1);                                               // not tried again by the job
  const gw2 = new FakeGateway({ fbaItems: items(3), awdItems: [] });
  gw2.hook = () => Promise.reject(new PausedError('the job "inv-stock"'));
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(gw2)), /paused/);
  assert.equal(gw2.calls.length, 1);
  const gw3 = new FakeGateway({ fbaItems: items(3), awdItems: [] });
  gw3.hook = () => Promise.reject(new NotOwnerError('fba-inventory', 'apps-script'));
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(gw3)), /belongs to apps-script/);
  assert.deepEqual(store.calls.filter(c => c === 'setStock'), []);
});

test('timeouts: an Amazon call that never answers is cut off, tried again, and then the run stops', async () => {
  const store = new MemInventoryStore();
  const gw = new FakeGateway({ fbaItems: items(3), awdItems: [] });
  gw.hook = () => new Promise(() => { /* never */ });
  await assert.rejects(mk(store, 'write', { callTimeoutMs: 15, attempts: 2 }).run(TASK, ctxFor(gw)), /FBA inventory page 1 failed \(2 tries\).*took longer than/);
  assert.equal(gw.calls.length, 2);
  assert.deepEqual(store.calls.filter(c => c === 'setStock'), []);
});

test('a store read that never answers is cut off too', async () => {
  const store = new MemInventoryStore();
  store.getCatalog = () => new Promise(() => { /* never */ });
  await assert.rejects(mk(store, 'write', { loadTimeoutMs: 15 }).run(TASK, ctxFor(new FakeGateway({ fbaItems: items(3), awdItems: [] }))), /the catalogue took longer than/);
  assert.deepEqual(store.calls.filter(c => c === 'setStock'), []);
});

test('limits: a repeated page token, too many pages, too many SKUs, and the time budget each stop the run', async () => {
  const store = new MemInventoryStore();
  await baseline(store, 6);
  const loop = new FakeGateway({ fbaItems: items(6), awdItems: [] });
  loop.hook = (_i, op) => (op === FBA ? { payload: { inventorySummaries: items(2) }, pagination: { nextToken: 'same' } } : undefined);
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(loop)), /same page token again/);
  await assert.rejects(mk(store, 'write', { maxPages: 2 }).run(TASK, ctxFor(new FakeGateway({ fbaItems: items(9), awdItems: [] }, 2))), /more than 2 pages/);
  await assert.rejects(mk(store, 'write', { maxSkus: 5 }).run(TASK, ctxFor(new FakeGateway({ fbaItems: items(9), awdItems: [] }))), /more than 5 SKUs/);
  let t = NOW;
  const slow = new FakeGateway({ fbaItems: items(9), awdItems: [] }, 2);
  await assert.rejects(mk(store, 'write', { budgetMs: 150_000, now: () => (t += 100_000) }).run(TASK, ctxFor(slow, () => t)), /time budget/);
  assert.equal(rowsOf(store).length, 6);
  assert.deepEqual(store.calls.filter(c => c === 'setStock'), []);
});

/* ---------- AWD ---------- */

test('AWD: not allowed (403) is an empty AWD and is said; any other failure stops the run unless args.awdFailOk is true', async () => {
  const store = new MemInventoryStore();
  const logged: any[] = [];
  const gw = new FakeGateway({ fbaItems: items(3), awdItems: [] });
  gw.hook = (_i, op) => (op === 'awd.listInventory' ? Promise.reject(new AmazonError(op, 403, 'Unauthorized')) : undefined);
  await mk(store, 'write', { log: l => logged.push(l) }).run(TASK, ctxFor(gw));
  assert.equal(rowsOf(store).length, 3);
  assert.match(logged[0].brands[0].awdNote, /not allowed/);
  assert.equal(rowsOf(store)[0]['AWD Available'], 0);

  const s2 = new MemInventoryStore();
  await baseline(s2, 3);
  const gw2 = new FakeGateway({ fbaItems: items(3), awdItems: [] });
  gw2.hook = (_i, op) => (op === 'awd.listInventory' ? Promise.reject(new AmazonError(op, 500, 'down')) : undefined);
  await assert.rejects(mk(s2, 'write').run(TASK, ctxFor(gw2)), /AWD inventory page 1 failed \(4 tries\) - old inventory kept/);
  assert.deepEqual(s2.calls.filter(c => c === 'setStock'), []);
  await mk(s2, 'write').run({ ...TASK, args: { awdFailOk: true } }, ctxFor(gw2));
  assert.deepEqual(s2.calls.filter(c => c === 'setStock').length, 1);
});

test('AWD pages: two pages are both read; a repeated token stops the run', async () => {
  const store = new MemInventoryStore();
  const awdItems = [1, 2, 3, 4, 5].map(i => ({ sku: 'S' + i, totalOnhandQuantity: i, totalInboundQuantity: i * 2 }));
  const gw = new FakeGateway({ fbaItems: items(5), awdItems }, 2);
  await mk(store, 'write').run(TASK, ctxFor(gw));
  assert.equal(gw.calls.filter(c => c.op === 'awd.listInventory').length, 3);
  assert.deepEqual(rowsOf(store).map(r => [r.SKU, r['AWD Available'], r['AWD Transit']]).sort(), [['S1', 1, 2], ['S2', 2, 4], ['S3', 3, 6], ['S4', 4, 8], ['S5', 5, 10]]);
  const gw2 = new FakeGateway({ fbaItems: items(5), awdItems: [] });
  gw2.hook = (_i, op) => (op === 'awd.listInventory' ? { inventory: [], nextToken: 'again' } : undefined);
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(gw2)), /AWD inventory: Amazon sent the same page token again/);
});

/* ---------- refusals ---------- */

test('under 80% of the stored SKUs is refused (nothing written); 80% is fine; force lifts it; the stored set is replaced whole', async () => {
  const store = new MemInventoryStore();
  await baseline(store, 10);
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(new FakeGateway({ fbaItems: items(7), awdItems: [] }))), /refused to write: .*fewer than 80%/);
  assert.equal(rowsOf(store).length, 10);
  await mk(store, 'write').run(TASK, ctxFor(new FakeGateway({ fbaItems: items(8), awdItems: [] })));
  assert.equal(rowsOf(store).length, 8);                                          // S9, S10 left the set
  await baseline(store, 10);
  const r = await mk(store, 'write').run({ ...TASK, args: { force: true } }, ctxFor(new FakeGateway({ fbaItems: items(3), awdItems: [] }))) as any;
  assert.equal(r.rows, 3);
  assert.equal(rowsOf(store).length, 3);
});

test('a cut FBA list is caught even when the catalogue keeps the row count up (against the last run\'s FBA count)', async () => {
  const store = new MemInventoryStore();
  for (let i = 1; i <= 30; i++) store.catalog.set('SP\u0001C' + i, { sku: 'C' + i, asin: null, fnsku: null, parent_asin: null, title: null, brand_name: null, image_url: null, color: null, size: null, sub_category: null, listing_type: null, parent_title: null });
  await baseline(store, 10);
  assert.equal(rowsOf(store).length, 40);
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(new FakeGateway({ fbaItems: items(7), awdItems: [] }))), /the new FBA list has 7, fewer than 80% of the 10/);
  assert.equal(rowsOf(store).length, 40);
  await mk(store, 'write').run({ ...TASK, args: { force: true } }, ctxFor(new FakeGateway({ fbaItems: items(7), awdItems: [] })));
  assert.equal((store.meta.get(lastKey('SP')) as any).fbaSkus, 7);
});

test('when the stored stock or the last-run note cannot be read, the check cannot be made: refused unless forced', async () => {
  const store = new MemInventoryStore();
  await baseline(store, 5);
  store.failNext.add('getStock');
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(new FakeGateway({ fbaItems: items(5), awdItems: [] }))), /current stock could not be read/);
  store.failNext.add('getStock');
  await mk(store, 'write').run({ ...TASK, args: { force: true } }, ctxFor(new FakeGateway({ fbaItems: items(5), awdItems: [] })));
  // the note: getMeta is called for the settings first, then the note
  let n = 0; const m = store.getMeta.bind(store);
  store.getMeta = async k => { if (k === lastKey('SP')) throw new Error('meta down'); n++; return m(k); };
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(new FakeGateway({ fbaItems: items(5), awdItems: [] }))), /last-run note could not be read/);
  assert.ok(n >= 1);
});

test('a store read failing (orders) stops the run before anything is written', async () => {
  const store = new MemInventoryStore();
  store.failNext.add('getOrders');
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(new FakeGateway({ fbaItems: items(3), awdItems: [] }))), /store getOrders failed/);
  assert.deepEqual(store.calls.filter(c => c === 'setStock'), []);
});

test('a write that fails keeps the old set (the store is all-or-nothing) and the run fails', async () => {
  const store = new MemInventoryStore();
  await baseline(store, 5);
  store.failNext.add('setStock');
  await assert.rejects(mk(store, 'write').run(TASK, ctxFor(new FakeGateway({ fbaItems: items(5, 100), awdItems: [] }))), /store setStock failed/);
  assert.equal(rowsOf(store)[0].SKU, 'S1');
  assert.ok(!store.calls.includes('setMeta'));
});

test('a note that cannot be saved after the write is a warning, not a failure', async () => {
  const store = new MemInventoryStore();
  store.failNext.add('setMeta');
  const logged: any[] = [];
  const r = await mk(store, 'write', { log: l => logged.push(l) }).run(TASK, ctxFor(new FakeGateway({ fbaItems: items(3), awdItems: [] }))) as any;
  assert.equal(r.rows, 3);
  assert.match(logged[0].brands[0].warnings[0], /note for the next run could not be saved/);
});

test('one run at a time: a second one that starts while the first is going is skipped', async () => {
  const store = new MemInventoryStore();
  const job = mk(store, 'write');
  const slowGw = new FakeGateway({ fbaItems: items(3), awdItems: [] });
  let go!: () => void;
  const gate = new Promise<void>(r => { go = r; });
  const orig = slowGw.call;
  slowGw.call = async (...a: Parameters<typeof orig>) => { await gate; return orig(...a); };
  const first = job.run(TASK, ctxFor(slowGw));
  await new Promise(r => setTimeout(r, 5));
  const second = await job.run(TASK, ctxFor(slowGw)) as any;
  assert.match(second.details.skipped, /still going/);
  go();
  await first;
  assert.equal(rowsOf(store).length, 3);
});

/* ---------- dry ---------- */

test('dry: writes NOTHING and reports rows, SKUs only new / only stored, the columns that differ and samples', async () => {
  const store = new MemInventoryStore();
  await baseline(store, 10);
  const before = JSON.stringify(rowsOf(store)), at = store.stock.get('SP')!.at;
  // 3 SKUs left (S1..S3 dropped from Amazon's list), 2 new (S11, S12), S4 changed
  const fbaItems = [...items(1, 4).map(i => ({ ...i, totalQuantity: 999 })), ...items(6, 5), ...items(2, 11)];
  const r = await mk(store, 'dry').run(TASK, ctxFor(new FakeGateway({ fbaItems, awdItems: [] }))) as any;
  assert.equal(r.rows, 0);
  assert.equal(JSON.stringify(rowsOf(store)), before);
  assert.equal(store.stock.get('SP')!.at, at);
  assert.deepEqual(store.calls.filter(c => c === 'setStock' || c === 'setMeta' || c === 'upsertOrders' || c === 'upsertCatalog'), []);
  const c = r.details.brands[0].compare;
  assert.equal(c.newRows, 9);
  assert.equal(c.storedRows, 10);
  assert.equal(c.onlyNewCount, 2);
  assert.deepEqual(c.onlyNew.sort(), ['S11', 'S12']);
  assert.equal(c.onlyStoredCount, 3);
  assert.deepEqual(c.onlyStored.sort(), ['S1', 'S2', 'S3']);
  assert.equal(c.changed, 1);
  assert.equal(c.same, 6);
  assert.deepEqual(c.byColumn, { 'Total Stock': 1 });
  assert.deepEqual(c.samples, [{ sku: 'S4', columns: ['Total Stock'] }]);
  assert.deepEqual(c.columnsOnlyNew, []);
  assert.equal(r.details.brands[0].wouldRefuse, undefined);
});

test('dry says what write would refuse, and what it cannot compare when the stored set is unreadable', async () => {
  const store = new MemInventoryStore();
  await baseline(store, 10);
  const r = await mk(store, 'dry').run(TASK, ctxFor(new FakeGateway({ fbaItems: items(5), awdItems: [] }))) as any;
  assert.match(r.details.brands[0].wouldRefuse, /fewer than 80%/);
  assert.equal(rowsOf(store).length, 10);
  store.failNext.add('getStock');
  const r2 = await mk(store, 'dry').run(TASK, ctxFor(new FakeGateway({ fbaItems: items(10), awdItems: [] }))) as any;
  assert.match(r2.details.brands[0].compare.error, /could not be read/);
});

test('dry with an Amazon failure still reports it as a failed run (and writes nothing)', async () => {
  const store = new MemInventoryStore();
  const gw = new FakeGateway({ fbaItems: items(3), awdItems: [] });
  gw.hook = (_i, op) => (op === FBA ? Promise.reject(err(500)) : undefined);
  await assert.rejects(mk(store, 'dry').run(TASK, ctxFor(gw)), /failed/);
  assert.deepEqual(store.calls.filter(c => c === 'setStock'), []);
});

/* ---------- the pieces ---------- */

test('compareStock: numbers equal their text, empty equals missing, header drift shows up as columns', () => {
  assert.equal(normCell('5'), 5);
  assert.equal(normCell(' 5.50 '), 5.5);
  assert.equal(normCell(null), '');
  assert.equal(normCell(undefined), '');
  assert.equal(normCell('abc'), 'abc');
  const d = compareStock([{ SKU: 'A', x: 5, y: '' }, { SKU: 'B', x: 1 }], [{ SKU: 'A', x: '5', z: 1 }, { SKU: 'C', x: 1 }]);
  assert.deepEqual([d.same, d.changed, d.onlyNewCount, d.onlyStoredCount], [0, 1, 1, 1]);
  assert.deepEqual(d.byColumn, { z: 1 });
  assert.deepEqual(d.columnsOnlyNew, ['y']);
  assert.deepEqual(d.columnsOnlyStored, ['z']);
});

test('fetchFba / fetchAwd directly: numbers from text are numbers; junk is 0; nothing but strings counts as a SKU', async () => {
  const gw = new FakeGateway({ fbaItems: [{ sellerSku: 'T1', asin: 5, totalQuantity: '12', inventoryDetails: { fulfillableQuantity: 'x', reservedQuantity: null } }], awdItems: [{ sku: 'T1', totalOnhandQuantity: '3' }] });
  const o: AmzOpts = { gw, brand: 'SP', now: () => NOW, sleep: async () => {}, callTimeoutMs: 1000, attempts: 2, retryDelayMs: 1, deadline: NOW + 1000, maxPages: 5, maxSkus: 5 };
  const f = await fetchFba({ ...o, marketplace: 'M' });
  assert.deepEqual(Object.entries(f.rows), [['T1', ['5', 12, 0, 0, 0, 0, 0, 0, 0, 0]]]);
  const a = await fetchAwd(o);
  assert.deepEqual(Object.entries(a.map), [['T1', { avail: 3, transit: 0 }]]);
});
