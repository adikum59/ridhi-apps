process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createShopifyClient } from '../src/lib/shopify.ts';
import { skuSales, skuStock, buildSkuSnapshot, refuseSnapshot, diffSnapshots, makeShopifySkuSalesJob, skuMode, SKU_COLL, type SkuSnapshot } from '../src/jobs/shopify-sku-sales.ts';
import type { DocSink, DocSource, SinkDoc } from '../src/lib/doc-sink.ts';
import { FakeShopify, loadGs, haveGs, gsPath, rng, randomOrder, plainJson, type ShopSpec } from './support-shopify.ts';

const NOW = Date.UTC(2026, 10, 18, 6, 30);        // 18 Nov 2026 12:00 IST, 17 Nov 22:30 PT
const TOKEN = 'shpat_SECRET1234567890';
const DOMAINS = { SP: 'sp-store.myshopify.com', CPC: 'cpc-store.myshopify.com' };
const ENV: Record<string, string> = { SHOPIFY_SP_DOMAIN: 'sp-store', SHOPIFY_SP_TOKEN: TOKEN, SHOPIFY_CPC_DOMAIN: 'cpc-store.myshopify.com', SHOPIFY_CPC_TOKEN: 'shpat_CPC_TOKEN_123456' };
const env = (n: string) => ENV[n] || '';
const spec = (store: 'SP' | 'CPC', orders: any[], products: any[], pageSize: number): ShopSpec =>
  ({ domain: DOMAINS[store], token: store === 'SP' ? TOKEN : ENV.SHOPIFY_CPC_TOKEN, orders, products, pageSize });
const client = (shop: FakeShopify, extra: any = {}) => createShopifyClient({ env, fetch: shop.fetch as any, sleep: async () => {}, now: () => NOW, ...extra });

function randomProducts(r: ReturnType<typeof rng>, n: number): any[] {
  return Array.from({ length: n }, (_, i) => ({ id: i + 1, variants: Array.from({ length: r.int(4) }, () => ({ sku: r.pick(['KUR-RED-M', ' KUR-RED-L ', 'PNT-BLU-S', 'dup-1', 'dup-1', 'x' + r.int(30), '', null as any]), inventory_quantity: r.pick([0, 5, 12, -3, '7', null as any, 'n']) })) }));
}

/* ---------- the .gs run side by side ---------- */

const world = (shop: FakeShopify) => loadGs(['Shopify.gs', 'ShopifySkuSales.gs'], { clock: { ms: NOW }, shop, props: { SHOPIFY_STORE: 'sp-store', SHOPIFY_TOKEN: TOKEN, CPC_SHOPIFY_STORE: 'cpc-store', CPC_SHOPIFY_TOKEN: ENV.SHOPIFY_CPC_TOKEN } });
const GS = haveGs('Shopify.gs', 'ShopifySkuSales.gs');

async function compareOne(seed: number) {
  const r = rng(seed);
  const store = r.pick(['SP', 'CPC'] as const);
  const orders = Array.from({ length: r.int(120) }, (_, i) => randomOrder(r, i + 1, NOW, 120));
  const products = randomProducts(r, r.int(60));
  const shop = new FakeShopify([spec('SP', store === 'SP' ? orders : [], store === 'SP' ? products : [], 2 + r.int(40)), spec('CPC', store === 'CPC' ? orders : [], store === 'CPC' ? products : [], 2 + r.int(40))]);
  const to = r.pick(['2026-11-18', '2026-11-17', '2026-12-31']), fromDays = 1 + r.int(100);
  const from = new Date(Date.parse(to + 'T00:00:00Z') - fromDays * 86400000).toISOString().slice(0, 10);
  const w = world(shop);
  w.run(`setShopBrand_('${store === 'CPC' ? 'CPC' : ''}')`);
  const oldSales = plainJson(w.run(`shopifySkuSales_('${from}','${to}', Date.now() + 1e9)`));
  const oldStock = plainJson(w.run('shopifyStock_(Date.now() + 1e9)'));
  const c = client(shop);
  const mine = plainJson(await skuSales(c, store, from, to, NOW + 1e9));
  const mineStock = plainJson(await skuStock(c, store, NOW + 1e9));
  delete oldSales.ok; delete oldStock.ok;
  assert.deepEqual(mine, oldSales, `sales, seed ${seed}`);
  assert.deepEqual(mineStock, oldStock, `stock, seed ${seed}`);
}

test('sales and stock: identical to shopifySkuSales_ / shopifyStock_ on ~40 random stores', { skip: !GS }, async () => {
  for (let seed = 1; seed <= 40; seed++) await compareOne(seed);
});

test('sales and stock: fixed hand-checked store (cancelled and voided out, 30-day split, empty SKU out, absent stays absent)', { skip: !GS }, async () => {
  const li = (sku: any, quantity: any, price: any) => ({ sku, quantity, price });
  const o = (id: number, created: string, items: any[], extra: any = {}) => ({ id, created_at: created, updated_at: created, financial_status: 'paid', cancelled_at: null, line_items: items, ...extra });
  const orders = [
    o(1, '2026-11-17T20:00:00-05:00', [li('A', 2, '10.00'), li(' B ', 1, '5.25'), li('', 3, '1')]),      // inside both windows (store day 17 Nov)
    o(2, '2026-10-01T10:00:00-05:00', [li('A', 1, '10.00')]),                                                // inside 90, outside 30
    o(3, '2026-11-10T10:00:00-05:00', [li('A', 5, '10.00')], { cancelled_at: '2026-11-11T00:00:00-05:00' }), // cancelled: not demand
    o(4, '2026-11-10T10:00:00-05:00', [li('A', 5, '10.00')], { financial_status: 'VOIDED' }),               // voided: not demand
    o(5, '2026-07-01T10:00:00-05:00', [li('A', 9, '10.00')]),                                                // outside the window
    o(6, '2026-11-18T01:00:00+05:30', [li('B', '2', 'x')]),                                                  // bad price counts as 0
  ];
  const products = [{ variants: [{ sku: 'A', inventory_quantity: 4 }, { sku: 'A', inventory_quantity: 6 }, { sku: '', inventory_quantity: 9 }] }, { variants: [{ sku: 'C', inventory_quantity: null }] }];
  const shop = new FakeShopify([spec('SP', orders, products, 2), spec('CPC', [], [], 2)]);
  const mine = await skuSales(client(shop), 'SP', '2026-08-20', '2026-11-18', NOW + 1e9);
  assert.equal(mine.n, 3); assert.equal(mine.n30, 2); assert.equal(mine.from30, '2026-10-20');
  assert.deepEqual(plainJson(mine.d), { A: [3, 30], B: [3, 5.25] });
  assert.deepEqual(plainJson(mine.d30), { A: [2, 20], B: [3, 5.25] });
  assert.deepEqual(plainJson((await skuStock(client(shop), 'SP', NOW + 1e9)).stock), { A: 10, C: 0 });
  const w = world(shop);
  const old = plainJson(w.run("shopifySkuSales_('2026-08-20','2026-11-18', Date.now() + 1e9)")); delete old.ok;
  assert.deepEqual(plainJson(mine), old);
});

test('the whole snapshot equals what shopSkuBuild_ stored in the cache (both stores), on random stores', { skip: !GS || !haveGs('Nightly.gs') }, async () => {
  const src = readFileSync(gsPath('Nightly.gs'), 'utf8');
  const a = src.indexOf('function shopSkuBuild_('), b = a + src.slice(a).search(/\r?\n\}\r?\n/);
  const cn = src.match(/function shopSkuCacheName_[^\n]*\n/);
  assert.ok(a > 0 && b > a && cn, 'the function to compare was found in Nightly.gs');
  for (let seed = 100; seed < 112; seed++) {
    const r = rng(seed), store = (seed % 2 ? 'SP' : 'CPC') as 'SP' | 'CPC';
    const orders = Array.from({ length: r.int(90) }, (_, i) => randomOrder(r, i + 1, NOW, 110));
    const shop = new FakeShopify([spec('SP', store === 'SP' ? orders : [], randomProducts(r, 20), 1 + r.int(30)), spec('CPC', store === 'CPC' ? orders : [], randomProducts(r, 20), 1 + r.int(30))]);
    const w = world(shop);
    const wrote: any[] = [];
    w.ctx.cacheWrite_ = (name: string, obj: any) => { wrote.push([name, plainJson(obj)]); };
    w.run(`function nowStamp_() { return Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd HH:mm'); }\n${cn[0]}\n${src.slice(a, b)}\n}`);
    const res = plainJson(w.run(`shopSkuBuild_('${store === 'CPC' ? 'CPC' : ''}', Date.now() + 1e9)`));
    assert.equal(res.ok, true);
    const mine = await buildSkuSnapshot(client(shop), store, NOW, NOW + 1e9, () => NOW);
    assert.equal(mine.more, false);
    assert.equal(wrote.length, 1);
    assert.equal(wrote[0][0], store === 'CPC' ? 'shopSkuCPC' : 'shopSku');
    assert.deepEqual(plainJson((mine as any).snap), wrote[0][1], 'seed ' + seed);
  }
});

/* ---------- the rules of this port ---------- */

test('a SKU called "constructor" is just a SKU (the old object map would have broken)', async () => {
  const shop = new FakeShopify([spec('SP', [{ id: 1, created_at: '2026-11-17T10:00:00+00:00', line_items: [{ sku: 'constructor', quantity: 2, price: '3' }, { sku: '__proto__', quantity: 1, price: '1' }] }], [], 5), spec('CPC', [], [], 5)]);
  const s = await skuSales(client(shop), 'SP', '2026-11-01', '2026-11-18');
  assert.deepEqual(plainJson(s.d), { constructor: [2, 6], ['__proto__']: [1, 1] } as any);
});

test('pages that run out (page limit) or time that runs out mean "not whole": no snapshot', async () => {
  const orders = Array.from({ length: 90 }, (_, i) => ({ id: i + 1, created_at: '2026-11-10T10:00:00+00:00', line_items: [{ sku: 'A', quantity: 1, price: '1' }] }));
  const shop = new FakeShopify([spec('SP', orders, [], 1), spec('CPC', [], [], 1)]);          // 90 pages, the limit is 80
  assert.equal((await skuSales(client(shop, { budget: 500 }), 'SP', '2026-11-01', '2026-11-18')).more, true);
  assert.deepEqual(await buildSkuSnapshot(client(shop, { budget: 500 }), 'SP', NOW, NOW + 1e9, () => NOW), { more: true });
  let t = NOW;
  const few = new FakeShopify([spec('SP', orders.slice(0, 10), [], 2), spec('CPC', [], [], 2)]);
  const slow2 = createShopifyClient({ env, sleep: async () => {}, now: () => t, fetch: (async (u: any, i: any) => { t += 5000; return few.fetch(u, i); }) as any });
  assert.equal((await skuSales(slow2, 'SP', '2026-11-01', '2026-11-18', t + 6000)).more, true);
});

test('stock that did not finish is null with no time, never partial or zero', async () => {
  const orders = [{ id: 1, created_at: '2026-11-17T10:00:00+00:00', line_items: [{ sku: 'A', quantity: 1, price: '1' }] }];
  const products = Array.from({ length: 10 }, (_, i) => ({ variants: [{ sku: 'S' + i, inventory_quantity: 1 }] }));
  const shop = new FakeShopify([spec('SP', orders, products, 2), spec('CPC', [], [], 2)]);
  let t = NOW;
  const c = createShopifyClient({ env, sleep: async () => {}, now: () => t, fetch: (async (u: any, i: any) => { if (String(u).includes('/products.json')) t += 30000; return shop.fetch(u, i); }) as any });
  const r: any = await buildSkuSnapshot(c, 'SP', NOW, NOW + 30100, () => t);
  assert.equal(r.more, false); assert.equal(r.snap.stock, null); assert.equal(r.snap.stockAt, ''); assert.equal(r.snap.orders, 1);
  const ok: any = await buildSkuSnapshot(client(shop), 'SP', NOW, NOW + 1e9, () => NOW);
  assert.equal(Object.keys(ok.snap.stock).length, 10); assert.equal(ok.snap.stockAt, '2026-11-18 12:00');
  assert.deepEqual([ok.snap.from, ok.snap.to, ok.snap.at], ['2026-08-19', '2026-11-17', '2026-11-18 12:00']);      // days cut in Pacific time, the stamp in India time
});

const snap = (o: Partial<SkuSnapshot> & { d?: any } = {}): SkuSnapshot => ({ at: '2026-11-18 11:00', from: 'a', to: 'b', days: 90, orders: 10, d: { A: [1, 2], B: [3, 4] }, shop: 'SP', d30: {}, orders30: 1, from30: 'c', stock: { A: 5 }, stockAt: 'x', ...o } as any);

test('refuse: empty result over a good copy, a collapsed SKU list, a broken or huge snapshot; fine otherwise', () => {
  assert.equal(refuseSnapshot(snap(), snap()), null);
  assert.equal(refuseSnapshot(snap(), null), null);
  assert.match(refuseSnapshot(snap({ orders: 0, d: {} }), snap()) as string, /no orders/);
  const big = Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['S' + i, [1, 1]]));
  assert.match(refuseSnapshot(snap({ d: { A: [1, 1] } }), snap({ d: big })) as string, /SKUs came back/);
  assert.equal(refuseSnapshot(snap({ d: Object.fromEntries(Object.keys(big).slice(0, 25).map(k => [k, [1, 1]])) }), snap({ d: big })), null);
  assert.match(refuseSnapshot(snap({ d: { A: [1, 'x'.repeat(2_600_000) as any] } }), null) as string, /larger/);
  assert.match(refuseSnapshot({ orders: NaN, d: null } as any, null) as string, /shaped/);
});

test('diff: hand-checked', () => {
  const next = snap({ orders: 12, d: { A: [2, 2], B: [3, 5], C: [1, 1] }, stock: { A: 4, Z: 1 } });
  const d = diffSnapshots(next, snap());
  assert.deepEqual([d.orders, d.skus, d.onlyNew, d.onlyStored, d.unitsDiffer, d.revenueDiffer, d.stockDiffer, d.stockSkusOnlyNew], [[10, 12], [2, 3], 1, 0, 1, 1, 1, 1]);
  assert.deepEqual(diffSnapshots(snap(), snap()).samples, []);
  assert.deepEqual(diffSnapshots(snap(), null).orders, [null, 10]);
});

/* ---------- the job ---------- */

function memory(initial: Record<string, any> = {}) {
  const docs = new Map<string, any>(Object.entries(initial));
  const puts: SinkDoc[][] = [];
  const sink: DocSink = { async put(d) { puts.push(d); for (const x of d) { if (x.k === 'put') docs.set(x.p, x.v); else docs.delete(x.p); } } };
  const source: DocSource = { async get(path) { return docs.get(path) ?? null; } };
  return { docs, puts, sink, source };
}
const ctxOf = (envFn = env) => ({ env: envFn, db: null, now: () => NOW, gateway: null }) as any;
const goodShop = (n = 12) => {
  const r = rng(77);
  return new FakeShopify([spec('SP', Array.from({ length: n }, (_, i) => randomOrder(r, i + 1, NOW, 60)), randomProducts(r, 10), 5), spec('CPC', Array.from({ length: n }, (_, i) => randomOrder(r, 100 + i, NOW, 60)), randomProducts(r, 10), 5)]);
};

test('mode: off by default, unknown words are off; an off job calls nobody', async () => {
  assert.deepEqual(['dry', 'write', 'off', '', undefined, 'yes', 'WRITE'].map(skuMode), ['dry', 'write', 'off', 'off', 'off', 'off', 'off']);
  const shop = goodShop(), m = memory();
  const out: any = await makeShopifySkuSalesJob({ mode: 'off', sink: m.sink, source: m.source, client: () => client(shop) }).run({ job: 'shopify-sku-sales' }, ctxOf());
  assert.match(out.details.skipped, /off/); assert.equal(shop.calls.length, 0); assert.equal(m.puts.length, 0);
});

test('dry: fetches, compares with what ERP data holds, writes nothing', async () => {
  const shop = goodShop();
  const first = memory();
  const mk = (m: ReturnType<typeof memory>, mode: any = 'write') => makeShopifySkuSalesJob({ mode, sink: m.sink, source: m.source, client: () => client(shop), now: () => NOW });
  await mk(first).run({ job: 'shopify-sku-sales' }, ctxOf());                                    // a first write to have something stored
  assert.deepEqual([...first.docs.keys()].sort(), [`${SKU_COLL}/CPC`, `${SKU_COLL}/SP`]);
  const stored = memory(Object.fromEntries(first.docs));
  const out: any = await mk(stored, 'dry').run({ job: 'shopify-sku-sales' }, ctxOf());
  assert.equal(stored.puts.length, 0); assert.equal(out.rows, 0);
  assert.equal(out.details.stores.SP.wrote, false);
  assert.equal(out.details.stores.SP.diff.unitsDiffer, 0); assert.equal(out.details.stores.SP.diff.onlyNew, 0);       // same data: no differences
  const changed = JSON.parse(stored.docs.get(`${SKU_COLL}/SP`).json); const k = Object.keys(changed.d)[0]; changed.d[k][0] += 7; changed.orders += 3;
  stored.docs.set(`${SKU_COLL}/SP`, { json: JSON.stringify(changed), at: 1 });
  const out2: any = await mk(stored, 'dry').run({ job: 'shopify-sku-sales' }, ctxOf());
  assert.equal(out2.details.stores.SP.diff.unitsDiffer, 1); assert.match(out2.details.stores.SP.diff.samples[0], new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(stored.puts.length, 0);
});

test('write: one document per store, shaped { json, at }; a brand in the task limits it to that store', async () => {
  const shop = goodShop(), m = memory();
  const job = makeShopifySkuSalesJob({ mode: 'write', sink: m.sink, source: m.source, client: () => client(shop), now: () => NOW });
  const out: any = await job.run({ job: 'shopify-sku-sales', brand: 'CPC' }, ctxOf());
  assert.equal(out.rows, 1); assert.deepEqual([...m.docs.keys()], [`${SKU_COLL}/CPC`]);
  const v = m.docs.get(`${SKU_COLL}/CPC`); assert.equal(v.at, NOW);
  const s = JSON.parse(v.json); assert.equal(s.shop, 'CPC'); assert.equal(s.days, 90); assert.ok(s.orders > 0 && s.stock && s.d30);
  assert.ok(!shop.calls.some(c => c.host === DOMAINS.SP));
  assert.ok(!JSON.stringify(out).includes('SECRET'));
});

test('write refuses a collapsed result and nothing is written; a failing store does not stop the other; the run is failed', async () => {
  const shop = goodShop(30), m = memory();
  const mk = (s: FakeShopify, mm = m, mode: any = 'write') => makeShopifySkuSalesJob({ mode, sink: mm.sink, source: mm.source, client: () => client(s), now: () => NOW });
  await mk(shop).run({ job: 'shopify-sku-sales' }, ctxOf());
  const before = new Map(m.docs);
  const empty = new FakeShopify([spec('SP', [], [], 5), spec('CPC', goodShop(30).shops[DOMAINS.CPC].orders, [], 5)]);
  m.puts.length = 0;
  await assert.rejects(mk(empty).run({ job: 'shopify-sku-sales' }, ctxOf()), /SP: no orders came back/);
  assert.deepEqual(m.docs.get(`${SKU_COLL}/SP`), before.get(`${SKU_COLL}/SP`));              // untouched
  assert.equal(m.puts.length, 1);                                                          // CPC was still written
  const dry: any = await mk(empty, memory(Object.fromEntries(before)), 'dry').run({ job: 'shopify-sku-sales' }, ctxOf());
  assert.equal(dry.details.failures.length, 1); assert.match(dry.details.stores.SP.refused, /no orders/);
  /* the token is wrong for SP: reported without the secret */
  const bad = new FakeShopify([{ ...spec('SP', [], [], 5), token: 'other' }, spec('CPC', [], [], 5)]);
  await assert.rejects(mk(bad, memory()).run({ job: 'shopify-sku-sales', brand: 'SP' }, ctxOf()), (e: any) => /SP: Shopify SP: 401/.test(e.message) && !e.message.includes('SECRET'));
});

test('a store with no settings is skipped, not failed; a store whose sink fails fails the run', async () => {
  const shop = goodShop(), m = memory();
  const noCpc = (n: string) => (n.startsWith('SHOPIFY_CPC') ? '' : env(n));
  const out: any = await makeShopifySkuSalesJob({ mode: 'write', sink: m.sink, source: m.source, client: () => createShopifyClient({ env: noCpc, fetch: shop.fetch as any, sleep: async () => {}, now: () => NOW }), now: () => NOW }).run({ job: 'shopify-sku-sales' }, ctxOf(noCpc));
  assert.deepEqual(out.details.stores.CPC, { skipped: 'Shopify settings missing' }); assert.equal(out.rows, 1);
  const badSink: DocSink = { async put() { throw new Error('ERP data fs_docs_put 500'); } };
  await assert.rejects(makeShopifySkuSalesJob({ mode: 'write', sink: badSink, source: m.source, client: () => client(shop), now: () => NOW }).run({ job: 'shopify-sku-sales', brand: 'SP' }, ctxOf()), /500/);
});

test('one run at a time', async () => {
  const shop = goodShop(), m = memory();
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const slowSource: DocSource = { async get(path) { await gate; return m.source.get(path); } };
  const job = makeShopifySkuSalesJob({ mode: 'dry', sink: m.sink, source: slowSource, client: () => client(shop), now: () => NOW });
  const first = job.run({ job: 'shopify-sku-sales', brand: 'SP' }, ctxOf());
  const second: any = await job.run({ job: 'shopify-sku-sales', brand: 'SP' }, ctxOf());
  assert.match(second.details.skipped, /still going/);
  release(); await first;
});
