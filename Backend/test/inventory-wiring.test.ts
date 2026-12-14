process.env.TZ = 'Asia/Kolkata';

/* WIRING of repl-snap, order-audits, imgsku and piclinks (src/jobs/inventory-wiring.ts, called by standalone.ts). Fakes only: no
 * network, no database, no Amazon. A fake `core` records every rpc; a spy around the in-memory inventory store records every call. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REPL_COLLECTIONS, REPL_TIMER_SCHEDULE, ownedBy, pictureRoutes, wireInventoryPieces, type InventoryWiringDeps } from '../src/jobs/inventory-wiring.ts';
import type { JobCtx, JobDef } from '../src/lib/tasks.ts';
import type { TimerLike } from '../src/lib/local-queue.ts';
import type { Route, Ctx } from '../src/lib/router.ts';
import type { CatalogRow, OrderRow, ShipmentRow } from '../src/lib/inventory-store.ts';
import { MemInventoryStore } from './support-inventory.ts';

const NOW = Date.UTC(2026, 11, 12, 6, 30);

const ord = (o: Partial<OrderRow> = {}): OrderRow => ({ order_id: '111-1', sku: 'S1', asin: 'B0AAAAAAA1', purchased_at: '2026-11-10T08:15:30+00:00', order_date: '2026-11-10', units: 2, revenue: 59.9,
  status: 'Shipped', channel: 'Amazon.com', mcf: false, ...o });
const shp = (o: Partial<ShipmentRow> = {}): ShipmentRow => ({ fba_id: 'FBA1', sku: 'S1', ship_date: '2026-11-01T00:00:00Z', eta: '2026-12-20T00:00:00Z', selling_month: 'Jan 2027', qty: 40, mode: 'Sea',
  status: 'In Transit', transit_days: 80, shipment_name: 'STAR-1', date_from: 'created', ...o });
const cat = (sku: string, o: Partial<CatalogRow> = {}): CatalogRow => ({ sku, asin: 'B0AAAAAAA1', fnsku: 'X0' + sku, parent_asin: 'B0PARENT01', title: 'T ' + sku, brand_name: 'Ridhi', image_url: 'http://i/' + sku,
  color: 'Red', size: 'M', sub_category: 'Kurta', listing_type: 'Child', parent_title: 'PT', ...o });

async function filledStore() {
  const s = new MemInventoryStore();
  await s.setStock('SP', [
    { SKU: 'S1', Image: 'http://i/S1', ASIN: 'B0AAAAAAA1', 'Total Stock': 50, warehouse: 40, fulfillable: 40, Unsellable: 0, reserved: 0, "Jan '27 Rec.": 30, 'AWD Available': 0, 'Last 30 Days': 30, 'Last 90 Days': 90, 'Last 90 Days $': 9000 },
    { SKU: 'S2', 'Total Stock': 0, 'Last 30 Days': 0, 'Last 90 Days': 0, 'Sub-Category': 'Women' },
  ], '2026-12-12T03:00:00Z');
  await s.upsertShipments('SP', [shp()]);
  await s.upsertCatalog('SP', [cat('S1'), cat('S2')]);
  await s.upsertOrders('SP', [
    ord({ order_id: 'O1', sku: 'S1', order_date: '2026-11-10', units: 3 }), ord({ order_id: 'O2', sku: 'S1', order_date: '2026-12-01', purchased_at: '2026-12-01T10:00:00Z', units: 1 }),
    ord({ order_id: 'O3', sku: 'S2', order_date: '2026-12-02', purchased_at: '2026-12-02T10:00:00Z' }),
  ]);
  return s;
}

/** every method call on the store, by name */
function spied(store: MemInventoryStore) {
  const touched: string[] = [];
  const proxy = new Proxy(store, { get(t, k, r) { const v = Reflect.get(t, k, r); return typeof v === 'function' ? (...a: unknown[]) => { touched.push(String(k)); return v.apply(t, a); } : v; } });
  return { store: proxy as MemInventoryStore, touched };
}

/** a fake `core` client: records every rpc; fs_get finds nothing (no snapshot / no audit documents yet), fs_docs_put takes every put */
function fakeCore() {
  const calls: { fn: string; args: any }[] = [];
  let built = 0;
  const db: any = {
    async rpc(fn: string, args: any) {
      calls.push({ fn, args });
      if (fn === 'fs_get') return null;
      if (fn === 'fs_docs_put') return args.p_docs.filter((d: any) => d.k === 'put').length;
      if (fn === 'mirror') return args.p_changes.length;
      throw new Error('unexpected rpc ' + fn);
    },
  };
  return { calls, db, factory: () => { built++; return db; }, built: () => built };
}

const envOf = (m: Record<string, string> = {}) => (n: string) => m[n] ?? '';

function setup(envMap: Record<string, string> = {}, o: { timersOff?: boolean; store?: MemInventoryStore } = {}) {
  const sp = spied(o.store ?? new MemInventoryStore());
  const core = fakeCore();
  const jobs: Record<string, JobDef> = {}, timerList: TimerLike[] = [], logs: any[] = [], alerts: string[] = [];
  const deps: InventoryWiringDeps = {
    env: envOf(envMap), timersOff: !!o.timersOff, store: sp.store, coreDb: core.factory, jobs, timerList, log: l => logs.push(l),
    alert: async t => { alerts.push(t); }, now: () => NOW,
  };
  const w = wireInventoryPieces(deps);
  return { w, jobs, timerList, logs, alerts, core, ...sp };
}

let amazonCalls = 0;
const jobCtx = (): JobCtx => ({ env: envOf(), db: {} as any, now: () => NOW, gateway: async () => { amazonCalls++; throw new Error('a job must not call Amazon here'); } });

/* ------------------------------------------------------------------ everything off */

test('all switches off (unset): no job, no timer, no database client built, the store untouched; only the two refused routes exist', () => {
  const s = setup();
  assert.deepEqual([s.w.replSnap, s.w.orderAudits, s.w.registered], ['off', 'off', []]);
  assert.deepEqual(Object.keys(s.jobs), []);
  assert.deepEqual(s.timerList, []);
  assert.equal(s.core.built(), 0);
  assert.deepEqual(s.core.calls, []);
  assert.deepEqual(s.touched, []);
  assert.deepEqual(s.logs, []);
  assert.deepEqual(s.w.routes.map(r => [r.name, r.method, r.param, r.auth]), [['imgsku', 'GET', 'imgsku', 'key'], ['piclinks', 'GET', 'piclinks', 'key']]);
});

test('the wrong word is off, never write: on / true / 1 / yes / a typo / empty', () => {
  for (const word of ['on', 'true', '1', 'yes', 'writes', 'dry-run', 'wr1te', ' ', '']) {
    const s = setup({ REPL_SNAP_JOB: word, ORDER_AUDITS_JOB: word });
    assert.deepEqual([s.w.replSnap, s.w.orderAudits], ['off', 'off'], JSON.stringify(word));
    assert.deepEqual(Object.keys(s.jobs), [], JSON.stringify(word));
    assert.deepEqual(s.timerList, []);
    assert.equal(s.core.built(), 0);
  }
});

test('a test server (TIMERS=off) registers no job and adds no timer even with a switch on, and says so', () => {
  const s = setup({ REPL_SNAP_JOB: 'write', ORDER_AUDITS_JOB: 'write' }, { timersOff: true });
  assert.deepEqual(Object.keys(s.jobs), []);
  assert.deepEqual(s.timerList, []);
  assert.equal(s.core.built(), 0);
  assert.match(s.logs[0].msg, /TIMERS=off/);
  assert.equal(s.w.routes.length, 2);                        // the routes are still there (and refused)
});

test('bad deps are refused at once', () => {
  assert.throws(() => wireInventoryPieces({ env: envOf() } as any), /needs env, store/);
});

/* ------------------------------------------------------------------ job repl-snap */

test('REPL_SNAP_JOB=dry registers the job and an "every 3 hours" timer (a form the local queue runs); only the other job stays out', async () => {
  const s = setup({ REPL_SNAP_JOB: 'dry' }, { store: await filledStore() });
  assert.deepEqual(s.w.registered, ['repl-snap']);
  assert.deepEqual(Object.keys(s.jobs), ['repl-snap']);
  assert.equal(s.jobs['repl-snap'].name, 'repl-snap');
  assert.equal(s.timerList.length, 1);
  assert.deepEqual([s.timerList[0].name, s.timerList[0].schedule], ['replsnap', REPL_TIMER_SCHEDULE]);
  assert.match(s.timerList[0].schedule, /^every \d+ hours$/);
  assert.deepEqual(s.timerList[0].tasks(), [{ job: 'repl-snap' }]);
  assert.equal(s.core.built(), 0);                           // nothing is built until the job runs
});

test('repl-snap dry: builds the snapshot from the store, compares, and sends NOTHING to ERP data (reads only), no Amazon', async () => {
  const s = setup({ REPL_SNAP_JOB: 'dry' }, { store: await filledStore() });
  const r: any = await s.jobs['repl-snap'].run({ job: 'repl-snap', brand: 'SP' }, jobCtx());
  assert.equal(r.rows, 0);
  assert.equal(r.details.mode, 'dry');
  assert.equal(r.details.brands[0].rows, 2);
  assert.ok(r.details.brands[0].compare && !('error' in r.details.brands[0].compare));
  assert.ok(s.touched.includes('getStock') && s.touched.includes('getCatalog') && s.touched.includes('getOrders'));
  assert.ok(s.core.calls.length > 0 && s.core.calls.every(c => c.fn === 'fs_get'));
  assert.equal(s.core.built(), 1);                           // one client, built on first use
  assert.equal(amazonCalls, 0);
});

test('repl-snap write: the documents go through the one writer, only into the snapshot collections, rows before headers, replshop mirrored', async () => {
  const s = setup({ REPL_SNAP_JOB: 'write' }, { store: await filledStore() });
  const r: any = await s.jobs['repl-snap'].run({ job: 'repl-snap', brand: 'SP' }, jobCtx());
  assert.equal(r.rows, 2);
  const puts = s.core.calls.filter(c => c.fn === 'fs_docs_put');
  assert.ok(puts.length >= 2);
  const paths = puts.flatMap(c => c.args.p_docs.map((d: any) => d.p as string));
  assert.ok(paths.length > 0 && paths.every(p => (REPL_COLLECTIONS as readonly string[]).includes(p.split('/')[0])), paths.join(','));
  assert.ok(paths.indexOf('replrows/SP_0') < paths.indexOf('repl/SP'), 'rows first, header last');
  const mirrored = s.core.calls.filter(c => c.fn === 'mirror').flatMap(c => c.args.p_changes.map((x: any) => x.p));
  assert.deepEqual(mirrored.sort(), ['fs/replshop/SP', 'fs/replshoprows/SP_0']);
  assert.equal(amazonCalls, 0);
});

test('repl-snap write with no inventory stored: refused, nothing written', async () => {
  const s = setup({ REPL_SNAP_JOB: 'write' });
  await assert.rejects((s.jobs['repl-snap'].run as any)({ job: 'repl-snap', brand: 'SP' }, jobCtx()));
  assert.equal(s.core.calls.filter(c => c.fn === 'fs_docs_put' || c.fn === 'mirror').length, 0);
});

/* ------------------------------------------------------------------ job order-audits */

test('ORDER_AUDITS_JOB=dry registers the job and NO timer (Apps Script never ran it on one)', () => {
  const s = setup({ ORDER_AUDITS_JOB: 'dry' });
  assert.deepEqual(s.w.registered, ['order-audits']);
  assert.deepEqual(Object.keys(s.jobs), ['order-audits']);
  assert.deepEqual(s.timerList, []);
  assert.equal(s.core.built(), 1);                           // the reader of the stored documents
});

test('order-audits dry: the orders and caches come from the store; nothing is written and no alert is sent', async () => {
  const s = setup({ ORDER_AUDITS_JOB: 'dry' }, { store: await filledStore() });
  const r: any = await s.jobs['order-audits'].run({ job: 'order-audits' }, jobCtx());
  assert.equal(r.details.mode, 'dry');
  assert.equal(r.details.docs.length, 6);                    // 2 brands x dup / daily / weekly
  assert.ok(s.touched.includes('getOrders'));
  assert.ok(s.core.calls.every(c => c.fn === 'fs_get'));
  assert.deepEqual(s.alerts, []);
  assert.equal(amazonCalls, 0);
});

test('order-audits write: documents only in orderAudits/, the alert goes out for what failed, CPC (no orders) is an error not a clean book', async () => {
  const s = setup({ ORDER_AUDITS_JOB: 'write' }, { store: await filledStore() });
  await assert.rejects((s.jobs['order-audits'].run as any)({ job: 'order-audits' }, jobCtx()), /could not be made/);
  const docs = s.core.calls.filter(c => c.fn === 'fs_docs_put').flatMap(c => c.args.p_docs as any[]);
  assert.equal(docs.length, 6);
  assert.ok(docs.every(d => d.p.startsWith('orderAudits/')));
  assert.equal(docs.find(d => d.p === 'orderAudits/CPC_dup').v.status, 'error');
  assert.equal(s.alerts.length, 1);
  assert.match(s.alerts[0], /^Order audits need a look/);
  assert.equal(amazonCalls, 0);
});

test('both on: both registered, one timer (repl-snap only), one core client shared', () => {
  const s = setup({ REPL_SNAP_JOB: 'dry', ORDER_AUDITS_JOB: 'dry' });
  assert.deepEqual(s.w.registered, ['repl-snap', 'order-audits']);
  assert.deepEqual(s.timerList.map(t => t.name), ['replsnap']);
  assert.equal(s.core.built(), 1);
});

/* ------------------------------------------------------------------ routes imgsku / piclinks */

const ctxWith = (rows: { key: string; value: unknown }[] | 'throw', gw?: any): Ctx => ({
  env: envOf(), method: 'GET', now: () => NOW, who: null,
  db: { async select() { if (rows === 'throw') throw new Error('controls unreadable'); return rows; } } as any,
  gateway: gw ? async () => gw : undefined,
});
const byName = (routes: Route[], n: string) => routes.find(r => r.name === n)!;

test('imgsku and piclinks are REFUSED while owner:catalog is not backend (unset, apps-script, unreadable) - and read/fetch nothing', async () => {
  const s = setup({}, { store: await filledStore() });
  for (const rows of [[], [{ key: 'owner:catalog', value: 'apps-script' }], [{ key: 'owner:catalog', value: 'Backend ' }], 'throw'] as const) {
    // only the exact word `backend` opens it: 'Backend ' is refused too
    await assert.rejects(byName(s.w.routes, 'imgsku').run({ imgsku: 'S1' }, ctxWith(rows as any)), /Not fetched: "catalog" belongs to .+, not this backend/);
    await assert.rejects(byName(s.w.routes, 'piclinks').run({ piclinks: 'https://imgur.com/abc' }, ctxWith(rows as any)), /Not fetched: "catalog" belongs to/);
  }
  await assert.rejects(byName(s.w.routes, 'imgsku').run({ imgsku: 'S1' }, ctxWith([])), /belongs to apps-script, not this backend/);   // the unset default is the safe one
  assert.deepEqual(s.touched, []);                           // the catalogue was never read
});

test('imgsku with owner:catalog=backend: catalogue rows come from the store, the picture from the gateway (dataset catalog); piclinks answers', async () => {
  const s = setup({}, { store: await filledStore() });
  const seen: any[] = [];
  const gw = { async call(op: string, brand: string, _req: any, c: any) { seen.push([op, brand, c]); return { items: [{ asin: 'B0AAAAAAA1', images: [{ images: [{ variant: 'MAIN', link: 'https://i/main.jpg', width: 600 }] }] }] }; }, async flush() { /* counts */ } };
  const owned = ctxWith([{ key: 'owner:catalog', value: 'backend' }], gw);
  const a: any = await byName(s.w.routes, 'imgsku').run({ imgsku: 's1' }, owned);
  assert.equal(a.ok, true);
  assert.deepEqual(a.d, { S1: 'https://i/main.jpg' });
  assert.deepEqual(seen, [['catalog.searchCatalogItems', 'SP', { dataset: 'catalog', job: 'route:imgsku' }]]);
  assert.ok(s.touched.includes('getCatalog'));
  assert.deepEqual(await byName(s.w.routes, 'piclinks').run({ piclinks: 'https://example.com/not-a-share-page' }, owned), { d: {}, n: 0 });   // not one of the three sites: nothing fetched
});

test('ownedBy keeps the route\'s own name and discriminator; pictureRoutes needs no switch to be built', () => {
  const inner: Route = { name: 'x', method: 'GET', param: 'x', auth: 'key', run: async () => ({ ok: true }) };
  const o = ownedBy('catalog', inner);
  assert.deepEqual([o.name, o.method, o.param, o.auth], ['x', 'GET', 'x', 'key']);
  assert.equal(pictureRoutes(new MemInventoryStore()).length, 2);
});
