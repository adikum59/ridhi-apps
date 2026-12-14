process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShopifyClient } from '../src/lib/shopify.ts';
import { fetchOrders, fetchOrderIds, mapOrder } from '../src/jobs/shopify-orders.ts';
import { SC, scStrip, scMerge, scDone, scMs, putDoc, canon } from '../src/jobs/shopify-cache-rules.ts';
import { istDay, clockIn, dayIn, TZ_IST } from '../src/jobs/shopify-time.ts';
import { makeShopifyCacheJob, cacheMode, compareDay, type CacheMode } from '../src/jobs/shopify-cache-job.ts';
import type { DocSink, DocSource, SinkDoc } from '../src/lib/doc-sink.ts';
import { FakeShopify, FakeFirestore, loadGs, haveGs, rng, randomOrder, plainJson, type ShopSpec } from './support-shopify.ts';

const NOW = Date.UTC(2026, 10, 18, 6, 30);        // Wed 18 Nov 2026, 12:00 IST
const DAY = 86400000;
const TOKEN = 'shpat_SECRET1234567890';
const DOM = { SP: 'sp-store.myshopify.com', CPC: 'cpc-store.myshopify.com' };
const CPC_TOKEN = 'shpat_CPC_TOKEN_123456';
const ENV: Record<string, string> = { SHOPIFY_SP_DOMAIN: 'sp-store', SHOPIFY_SP_TOKEN: TOKEN, SHOPIFY_CPC_DOMAIN: 'cpc-store.myshopify.com', SHOPIFY_CPC_TOKEN: CPC_TOKEN };
const env = (n: string) => ENV[n] || '';
const spec = (store: 'SP' | 'CPC', orders: any[], pageSize: number, dateMs = NOW): ShopSpec =>
  ({ domain: DOM[store], token: store === 'SP' ? TOKEN : CPC_TOKEN, orders, products: [], pageSize, dateHeader: new Date(dateMs).toUTCString() });
const mkClient = (shop: FakeShopify, clock: { ms: number }, extra: any = {}) =>
  createShopifyClient({ env, fetch: shop.fetch as any, sleep: async () => {}, now: () => clock.ms, budget: 3000, ...extra });
const GS = haveGs('Shopify.gs', 'ShopifyCache.gs');
const iso = (ms: number) => new Date(ms).toISOString();
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

const gsWorld = (shop: FakeShopify, clock: { ms: number }, fire?: FakeFirestore) =>
  loadGs(['Shopify.gs', 'ShopifyCache.gs'], { clock, shop, fire, props: { SHOPIFY_STORE: 'sp-store', SHOPIFY_TOKEN: TOKEN, CPC_SHOPIFY_STORE: 'cpc-store', CPC_SHOPIFY_TOKEN: CPC_TOKEN } });

/* ---------- time helpers ---------- */

test('days and clock in India time: hand-checked and the same as formatDate over many instants', () => {
  assert.equal(istDay(Date.UTC(2026, 10, 18, 19, 0)), '2026-11-19');            // 00:30 IST next day
  assert.equal(istDay(Date.UTC(2026, 10, 18, 18, 29, 59)), '2026-11-18');
  assert.deepEqual(clockIn(Date.UTC(2026, 10, 18, 18, 30), TZ_IST), { hour: 0, minute: 0 });   // midnight is 0, not 24
  assert.equal(dayIn(NOW, 'America/Los_Angeles'), '2026-11-17');
  assert.throws(() => istDay(NaN), /real time/);
  if (!GS) return;
  const w = gsWorld(new FakeShopify([]), { ms: NOW });
  const r = rng(11);
  for (let i = 0; i < 200; i++) {
    const ms = NOW - r.int(400 * DAY) + (i % 3 === 0 ? 0 : r.int(86400) * 1000);
    w.ctx.T = ms;
    assert.equal(istDay(ms), w.run('scDayIso_(T)'));
    assert.equal(clockIn(ms, TZ_IST).hour, Number(w.run("Utilities.formatDate(new Date(T), 'Asia/Kolkata', 'H')")));
    assert.equal(clockIn(ms, TZ_IST).minute, Number(w.run("Utilities.formatDate(new Date(T), 'Asia/Kolkata', 'm')")));
  }
});

/* ---------- order mapping and fetching, against Shopify.gs ---------- */

async function compareOrders(seed: number) {
  const r = rng(seed);
  const orders = Array.from({ length: 5 + r.int(70) }, (_, i) => randomOrder(r, i + 1, NOW, 60));
  const shop = new FakeShopify([spec('SP', orders, 2 + r.int(25)), spec('CPC', [], 5)]);
  const w = loadGs(['Shopify.gs'], { clock: { ms: NOW }, shop, props: { SHOPIFY_STORE: 'sp-store', SHOPIFY_TOKEN: TOKEN } });
  const c = mkClient(shop, { ms: NOW });
  const from = istDay(NOW - (5 + r.int(40)) * DAY), to = istDay(NOW + r.int(2) * DAY), unf = r.chance(0.3);
  const o1 = plainJson(w.run(`shopifyOrders_('${from}','${to}',${unf},Date.now()+1e9,{photos:false})`));
  const m1 = await fetchOrders(c, 'SP', { mode: 'dates', fromIso: from, toIso: to, unfulfilled: unf }, { deadlineMs: NOW + 1e9 });
  assert.deepEqual(plainJson(m1.orders), o1.orders, `dates orders, seed ${seed}`);
  assert.deepEqual([m1.n, m1.more, m1.cursor], [o1.n, o1.more, o1.cursor]);
  const since = iso(NOW - r.int(30 * DAY));
  const o2 = plainJson(w.run(`shopifyOrders_(null,null,false,Date.now()+1e9,{since:'${since}',next:'',photos:false})`));
  const m2 = await fetchOrders(c, 'SP', { mode: 'since', since }, { deadlineMs: NOW + 1e9 });
  assert.deepEqual(plainJson(m2.orders), o2.orders, `since orders, seed ${seed}`);
  assert.deepEqual([m2.n, m2.more, m2.cursor, m2.next], [o2.n, o2.more, o2.cursor, o2.next]);
  const o3 = plainJson(w.run(`shopifyOrderIds_('${from}','${to}',Date.now()+1e9)`));
  const m3 = await fetchOrderIds(c, 'SP', from, to, { deadlineMs: NOW + 1e9 });
  assert.deepEqual([plainJson(m3.days), m3.more], [o3.days, o3.more]);
}

test('orders (dated ask, changed-since ask, id ask): identical to shopifyOrders_ / shopifyOrderIds_ on ~40 random stores', { skip: !GS }, async () => {
  for (let seed = 1; seed <= 40; seed++) await compareOrders(seed);
});

test('a cut-short changed-since hands back where it stopped, and carries on from there to the same list', { skip: !GS }, async () => {
  const r = rng(3);
  const orders = Array.from({ length: 30 }, (_, i) => randomOrder(r, i + 1, NOW, 20));
  const shop = new FakeShopify([spec('SP', orders, 4), spec('CPC', [], 5)]);
  const since = iso(NOW - 30 * DAY);
  const clock = { ms: NOW };
  const c = createShopifyClient({ env, sleep: async () => {}, now: () => clock.ms, fetch: (async (u: any, i: any) => { clock.ms += 1000; return shop.fetch(u, i); }) as any });
  const part = await fetchOrders(c, 'SP', { mode: 'since', since }, { deadlineMs: NOW + 2500 });
  assert.equal(part.more, true); assert.ok(part.next);
  const rest = await fetchOrders(c, 'SP', { mode: 'since', since, next: part.next }, { deadlineMs: clock.ms + 1e9 });
  const whole = await fetchOrders(mkClient(shop, { ms: NOW }), 'SP', { mode: 'since', since }, { deadlineMs: NOW + 1e9 });
  assert.deepEqual([...part.orders, ...rest.orders].map((o: any) => o.id), whole.orders.map((o: any) => o.id));
  if (GS) {
    const w = loadGs(['Shopify.gs'], { clock: { ms: NOW }, shop, props: { SHOPIFY_STORE: 'sp-store', SHOPIFY_TOKEN: TOKEN } });
    const old = plainJson(w.run(`shopifyOrders_(null,null,false,Date.now()+3500,{since:'${since}',next:'',photos:false})`));
    assert.equal(old.more, false);                                  // the pinned clock never passes a deadline in the vm; the TS side above is the one under test
  }
});

test('bad asks and bad answers are refused in plain words', async () => {
  const shop = new FakeShopify([spec('SP', [], 5), spec('CPC', [], 5)]);
  const c = mkClient(shop, { ms: NOW });
  await assert.rejects(fetchOrders(c, 'SP', { mode: 'since', since: 'yesterday' }, {}), /real time/);
  await assert.rejects(fetchOrders(c, 'SP', { mode: 'dates', fromIso: '2026-02-30', toIso: '2026-03-01' }, {}), /real dates/);
  await assert.rejects(fetchOrders(c, 'SP', { mode: 'nope' as any }, {}), /Unknown order ask/);
  await assert.rejects(fetchOrderIds(c, 'SP', 'x', 'y', {}), /real dates/);
  shop.script = [{ status: 200, headers: {}, text: '{"orders":{"a":1}}' }];
  await assert.rejects(fetchOrders(c, 'SP', { mode: 'since', since: iso(NOW) }, {}), /not a list/);
  assert.equal(mapOrder(null, 'dates', {}), null); assert.equal(mapOrder('x', 'since', {}), null);
});

/* ---------- the shared copy's rules, against ShopifyCache.gs ---------- */

test('strip, merge, done, ms: identical to scStrip_ / scMerge_ / scDone_ / scMs_ on ~40 random sets', { skip: !GS }, () => {
  const w = gsWorld(new FakeShopify([]), { ms: NOW });
  for (let seed = 1; seed <= 40; seed++) {
    const r = rng(seed * 7);
    const raw = Array.from({ length: 30 }, (_, i) => randomOrder(r, i + 1, NOW, 120));
    const mapped: any[] = raw.map(o => mapOrder(o, 'dates', { fromIso: '2000-01-01', toIso: '2100-01-01' })).filter(Boolean) as any[];
    const nowMs = NOW - r.int(60 * DAY);
    for (const o of mapped) {
      w.ctx.O = clone(o); w.ctx.N = nowMs;
      assert.deepEqual(plainJson(scStrip(clone(o), nowMs)), plainJson(w.run('scStrip_(O, N)')));
      assert.equal(scDone(o), w.run('scDone_(O)'));
    }
    for (const v of [undefined, '', 'x', '2026-11-18T06:30:00Z', '2026-11-18', 5]) { w.ctx.V = v; assert.equal(scMs(v), w.run('scMs_(V)')); }
    /* merge: a stored map (half the orders), then incoming: the other half, removals, older and newer versions of stored ones */
    const stored: Record<string, any> = {};
    mapped.slice(0, 15).forEach(o => { stored[o.id] = scStrip(clone(o), nowMs); });
    const incoming: any[] = [];
    mapped.slice(8, 30).forEach(o => { const k = r.int(5); incoming.push(k === 0 ? { id: o.id, upd: o.upd, at: o.at, gone: 'voided' } : k === 1 ? { ...clone(o), upd: '2000-01-01T00:00:00Z' } : k === 2 ? { ...clone(o), upd: '2099-01-01T00:00:00Z' } : clone(o)); });
    incoming.push(null, {}, { id: 0 }, { id: 'zzz', gone: 'voided' });
    const mine = clone(stored), theirs = clone(stored);
    const n1 = scMerge(mine, clone(incoming), nowMs);
    w.ctx.M = theirs; w.ctx.I = clone(incoming); w.ctx.N = nowMs;
    const n2 = w.run('scMerge_(M, I, N)');
    assert.equal(n1, n2); assert.deepEqual(plainJson(mine), plainJson(theirs), 'merge, seed ' + seed);
  }
});

test('strip by hand: finished or older than 60 days loses name, address, phone, email; state and country stay', () => {
  const o = { id: '1', at: '2026-11-17', ff: 'unfulfilled', cancelledAt: '', email: 'a@b', ship: { name: 'N', company: 'C', a1: 'x', a2: 'y', city: 'T', zip: '1', phone: '2', state: 'NY', country: 'US' } };
  assert.equal(scStrip(o, NOW), o);                                                    // live and recent: as is
  for (const x of [{ ...o, ff: 'Fulfilled' }, { ...o, cancelledAt: '2026-11-16' }, { ...o, at: '2026-09-01' }]) {
    const s = scStrip(x, NOW);
    assert.equal(s.email, ''); assert.deepEqual(s.ship, { name: '', company: '', a1: '', a2: '', city: '', zip: '', phone: '', state: 'NY', country: 'US' });
  }
  assert.equal(o.email, 'a@b');                                                         // the original is never changed
  const map: Record<string, any> = { 5: { id: '5', upd: '2026-11-02T00:00:00Z' } };
  assert.equal(scMerge(map, [{ id: '5', upd: '2026-11-01T00:00:00Z', x: 1 }], NOW), 0);   // an older version never replaces a newer one
  assert.equal(map[5].x, undefined);
});

test('putDoc refuses a document over the size, with its name', () => {
  assert.throws(() => putDoc('shopify_cache_days/SP_x', { a: 'x'.repeat(SC.maxDocBytes) }, 1), /SP_x is \d+ bytes/);
  assert.deepEqual(putDoc('shopify_cache/meta', { v: 1 }, 7), { k: 'put', p: 'shopify_cache/meta', v: { json: '{"v":1}', at: 7 } });
  assert.equal(canon({ b: 1, a: [2, { d: 1, c: undefined }] }), canon({ a: [2, { c: undefined, d: 1 }], b: 1 }));
});

/* ---------- the whole sync, side by side with shopCacheSync_ ---------- */

function memory(initial: Record<string, any> = {}) {
  const docs = new Map<string, any>(Object.entries(initial));
  const puts: SinkDoc[][] = [];
  let failOn: ((d: SinkDoc) => boolean) | null = null;
  const sink: DocSink = { async put(d) { if (failOn && d.some(failOn)) throw new Error('ERP data fs_docs_put 500'); puts.push(d); for (const x of d) { if (x.k === 'put') docs.set(x.p, x.v); else docs.delete(x.p); } } };
  const source: DocSource = { async get(path) { return docs.get(path) ?? null; } };
  return { docs, puts, sink, source, failWhen(f: ((d: SinkDoc) => boolean) | null) { failOn = f; } };
}
const jobOf = (shop: FakeShopify, clock: { ms: number }, m: ReturnType<typeof memory>, mode: CacheMode, extra: any = {}) =>
  makeShopifyCacheJob({ mode, sink: m.sink, source: m.source, client: () => mkClient(shop, clock), now: () => clock.ms, ...extra });
const ctxOf = (clock: { ms: number }) => ({ env, db: null, now: () => clock.ms, gateway: null }) as any;
const tick = (job: ReturnType<typeof makeShopifyCacheJob>, clock: { ms: number }, args: any = { force: true }) => job.run({ job: 'shopify-cache', args }, ctxOf(clock)) as Promise<any>;
const fireDocs = (f: FakeFirestore) => Object.fromEntries([...f.docs].map(([p, v]) => [p, { json: JSON.parse(v.json), at: v.at }]));
const memDocs = (m: ReturnType<typeof memory>) => Object.fromEntries([...m.docs].map(([p, v]) => [p, { json: JSON.parse(v.json), at: v.at }]));

function fixtureShop(seed: number, t0: number) {
  const r = rng(seed);
  const mk = (store: 'SP' | 'CPC', base: number) => spec(store, Array.from({ length: 12 + r.int(50) }, (_, i) => randomOrder(r, base + i, t0, 45)), 2 + r.int(20), t0);
  return new FakeShopify([mk('SP', 1), mk('CPC', 500)]);
}
function mutate(shop: FakeShopify, r: ReturnType<typeof rng>, nowMs: number, t0: number) {
  for (const dom of Object.values(DOM)) {
    const s = shop.shops[dom];
    s.dateHeader = new Date(nowMs).toUTCString();
    for (let i = 0; i < 5; i++) {
      const o = r.pick(s.orders);
      o.updated_at = iso(nowMs - 3600000);
      if (i === 0) o.fulfillment_status = 'fulfilled'; else if (i === 1) o.cancelled_at = iso(nowMs - 3600000); else if (i === 2) o.financial_status = 'voided'; else o.note = 'changed ' + i;
    }
    for (let i = 0; i < 6; i++) s.orders.push(randomOrder(r, 2000 + (dom === DOM.SP ? 0 : 100) + i, nowMs, 3));
    /* one order "changed since" never reports (created recently, not updated since the last sync): only the count check finds it */
    s.orders.push({ ...randomOrder(r, 3000 + (dom === DOM.SP ? 0 : 100), nowMs, 1), created_at: iso(nowMs - 2 * DAY), updated_at: iso(t0 - 10 * DAY) });
  }
}

test('two ticks, fill then changed-since with prune and count check: every document equals what shopCacheSync_ wrote (6 random shops)', { skip: !GS }, async () => {
  for (let seed = 1; seed <= 6; seed++) {
    const t0 = NOW - 120 * DAY;                                                    // the first tick: the whole copy is then older than 90 days at the second
    const mkPair = () => fixtureShop(seed, t0);
    const oldShop = mkPair(), newShop = mkPair();
    const oc = { ms: t0 }, nc = { ms: t0 };
    const fire = new FakeFirestore(), mem = memory();
    const w = gsWorld(oldShop, oc, fire);
    const job = jobOf(newShop, nc, mem, 'write');

    const o1 = plainJson(w.run('shopCacheSync_({force:true})'));
    const n1 = await tick(job, nc);
    assert.equal(o1.ok, true);
    assert.deepEqual(memDocs(mem), fireDocs(fire), `tick 1 documents, seed ${seed}`);
    assert.ok(Object.keys(memDocs(mem)).length > 3);
    assert.equal(n1.rows, o1.writes + 1);                                           // days + the contents page

    const r = rng(seed * 31);
    const r2 = rng(seed * 31);
    mutate(oldShop, r, NOW, t0); mutate(newShop, r2, NOW, t0);
    oc.ms = NOW; nc.ms = NOW;
    const o2 = plainJson(w.run('shopCacheSync_({force:true})'));
    await tick(job, nc);
    assert.equal(o2.ok, true);
    assert.ok(o2.count && (o2.count.SP.reloaded.length > 0 || o2.count.CPC.reloaded.length > 0), 'the count check had something to reload');
    assert.deepEqual(memDocs(mem), fireDocs(fire), `tick 2 documents, seed ${seed}`);
    assert.deepEqual([...mem.docs.keys()].sort(), [...fire.docs.keys()].sort());
  }
});

/* ---------- the rules of the job ---------- */

const seeded = async (mode: CacheMode = 'write', pageSize = 6) => {
  const clock = { ms: NOW - 2 * 3600000 };
  const shop = fixtureShop(9, clock.ms);
  Object.values(shop.shops).forEach(s => { s.pageSize = pageSize; });
  const m = memory();
  const job = jobOf(shop, clock, m, mode === 'dry' ? 'write' : mode);
  await tick(job, clock);                                                         // the first fill, written
  return { clock, shop, m };
};

test('mode: off by default and for any unknown word; off calls nobody; working hours; force', async () => {
  assert.deepEqual(['dry', 'write', 'off', '', undefined, 'yes', 'WRITE'].map(cacheMode), ['dry', 'write', 'off', 'off', 'off', 'off', 'off']);
  const clock = { ms: NOW }, shop = fixtureShop(1, NOW), m = memory();
  const off: any = await tick(jobOf(shop, clock, m, 'off'), clock);
  assert.match(off.details.skipped, /off/); assert.equal(shop.calls.length, 0);
  const night = { ms: Date.UTC(2026, 10, 18, 21, 30) };                          // 03:00 IST
  const job = jobOf(shop, night, m, 'dry');
  assert.match(((await tick(job, night, {})) as any).details.skipped, /working hours/); assert.equal(shop.calls.length, 0);
  assert.equal(((await tick(job, night, { force: true })) as any).details.mode, 'dry');
  const edge = { ms: Date.UTC(2026, 10, 18, 2, 30) };                            // 08:00 IST: in; 22:00 IST (16:30Z): out
  assert.equal(((await tick(jobOf(shop, edge, m, 'dry'), edge, {})) as any).details.skipped, undefined);
  const late = { ms: Date.UTC(2026, 10, 18, 16, 30) };
  assert.match(((await tick(jobOf(shop, late, m, 'dry'), late, {})) as any).details.skipped, /working hours/);
});

test('dry writes nothing at all; with no copy it reports a fill, with a copy it reports no differences', async () => {
  const clock = { ms: NOW }, shop = fixtureShop(2, NOW - 1000), m = memory();
  const d1: any = await tick(jobOf(shop, clock, m, 'dry'), clock);
  assert.equal(m.puts.length, 0); assert.equal(d1.rows, 0); assert.equal(m.docs.size, 0);
  assert.equal(d1.details.stores.SP.mode, 'fill'); assert.ok(d1.details.wouldWrite > 3);
  const { clock: c2, shop: s2, m: stored } = await seeded();
  c2.ms = NOW; s2.shops[DOM.SP].dateHeader = new Date(NOW).toUTCString();
  const before = new Map(stored.docs), putsBefore = stored.puts.length;
  const d2: any = await tick(jobOf(s2, c2, stored, 'dry'), c2);
  assert.equal(stored.puts.length, putsBefore); assert.deepEqual([...stored.docs], [...before]);
  for (const b of ['SP', 'CPC']) { const c = d2.details.compare[b]; assert.equal(c.contentDiffers, 0); assert.equal(c.missingInStored, 0); }
});

test('dry finds a real mapping difference: same update time, different content', async () => {
  const { clock, shop, m } = await seeded();
  const path = [...m.docs.keys()].find(k => k.startsWith('shopify_cache_days/SP_')) as string;
  const doc = JSON.parse(m.docs.get(path).json); const id = Object.keys(doc.orders)[0];
  const day = path.split('_').pop();
  /* make Shopify "change" that order so it is fetched again, while the stored copy has a wrong note at the same update time */
  const raw = shop.shops[DOM.SP].orders.find((o: any) => String(o.id) === id);
  raw.updated_at = iso(clock.ms + 1000); doc.orders[id] = { ...doc.orders[id], upd: raw.updated_at, note: 'WRONG' };
  m.docs.set(path, { json: JSON.stringify(doc), at: 1 });
  clock.ms += 600000; shop.shops[DOM.SP].dateHeader = new Date(clock.ms).toUTCString();
  const out: any = await tick(jobOf(shop, clock, m, 'dry'), clock);
  const c = out.details.compare.SP;
  assert.equal(c.contentDiffers, 1); assert.match(c.samples[0], new RegExp(`SP ${day} #${id}: .*note`));
  assert.equal(JSON.parse(m.docs.get(path).json).orders[id].note, 'WRONG');          // and it did not "fix" it: dry writes nothing
});

test('write: day documents first, the contents page LAST and alone; cursor moves; a changed order rewrites only its day', async () => {
  const { clock, shop, m } = await seeded();
  const first = m.puts.flat();
  assert.equal(first[first.length - 1].p, 'shopify_cache/meta'); assert.ok(first.slice(0, -1).every(d => d.p.startsWith('shopify_cache_days/')));
  assert.equal(m.puts[m.puts.length - 1].length, 1);
  const meta1 = JSON.parse(m.docs.get('shopify_cache/meta').json);
  assert.equal(meta1.v, 1); assert.ok(meta1.stores.SP.cursor && meta1.stores.SP.filledFrom && Object.keys(meta1.stores.SP.days).length > 0);
  assert.equal(meta1.log.length, 1); assert.equal(meta1.writes.day, istDay(clock.ms));
  clock.ms += 600000;
  const sp = shop.shops[DOM.SP]; sp.dateHeader = new Date(clock.ms).toUTCString();
  const o = sp.orders.find((x: any) => x.financial_status !== 'voided' && !x.cancelled_at); o.updated_at = iso(clock.ms - 1000); o.note = 'edited';
  m.puts.length = 0;
  const out: any = await tick(jobOf(shop, clock, m, 'write'), clock);
  const days = m.puts.flat().filter(d => d.p.startsWith('shopify_cache_days/SP_')).map(d => d.p);
  assert.ok(days.includes('shopify_cache_days/SP_' + String(o.created_at).slice(0, 10)));
  assert.ok(days.length <= 2); assert.equal(out.details.stores.SP.mode, 'since');
  const meta2 = JSON.parse(m.docs.get('shopify_cache/meta').json);
  assert.ok(meta2.stores.SP.cursor >= meta1.stores.SP.cursor); assert.equal(meta2.log.length, 2);
  assert.ok(!JSON.stringify(m.puts).includes('SECRET'));
});

test('a failed day write does NOT move the store forward (the Apps Script moved it anyway)', async () => {
  const { clock, shop, m } = await seeded();
  const metaBefore = m.docs.get('shopify_cache/meta');
  clock.ms += 600000;
  const sp = shop.shops[DOM.SP]; sp.dateHeader = new Date(clock.ms).toUTCString();
  const o = sp.orders[0]; o.updated_at = iso(clock.ms - 1000); o.note = 'edited';
  m.failWhen(d => d.p.startsWith('shopify_cache_days/SP_'));
  await assert.rejects(tick(jobOf(shop, clock, m, 'write'), clock), /shopify-cache \(write\).*ERP data fs_docs_put 500/);
  const meta = JSON.parse(m.docs.get('shopify_cache/meta').json);
  const before = JSON.parse(metaBefore.json);
  assert.equal(meta.stores.SP.cursor, before.stores.SP.cursor);                         // SP did not move
  assert.deepEqual(meta.stores.SP.days, before.stores.SP.days);
  assert.equal(meta.log.length, before.log.length + 1); assert.equal(meta.log[meta.log.length - 1].ok, false);   // the failure is on record
  m.failWhen(null);
  const again: any = await tick(jobOf(shop, clock, m, 'write'), clock);                 // and the next run still sees the change
  assert.ok(again.details.stores.SP.orders >= 1);
});

test('a contents page that cannot be written fails the run and nothing else is claimed', async () => {
  const { clock, shop, m } = await seeded();
  clock.ms += 600000;
  m.failWhen(d => d.p === 'shopify_cache/meta');
  await assert.rejects(tick(jobOf(shop, clock, m, 'write'), clock), /500/);
});

test('cut short by time: the days fetched are kept but the cursor stays, so the next run asks again from the same place', async () => {
  const { clock, shop, m } = await seeded('write', 3);
  const before = JSON.parse(m.docs.get('shopify_cache/meta').json).stores.SP;
  const sp = shop.shops[DOM.SP];
  clock.ms += 600000; sp.dateHeader = new Date(clock.ms).toUTCString();
  sp.orders.forEach((o: any) => { o.updated_at = iso(clock.ms - 1000); });                 // everything changed: many pages
  const slow = createShopifyClient({ env, sleep: async () => {}, now: () => clock.ms, budget: 3000, fetch: (async (u: any, i: any) => { clock.ms += 3 * 60000; return shop.fetch(u, i); }) as any });
  const job = makeShopifyCacheJob({ mode: 'write', sink: m.sink, source: m.source, client: () => slow, now: () => clock.ms });
  const out: any = await tick(job, clock);
  assert.equal(out.details.stores.SP.partial, true);
  const after = JSON.parse(m.docs.get('shopify_cache/meta').json).stores.SP;
  assert.equal(after.cursor, before.cursor); assert.equal(after.syncedAt, before.syncedAt);
});

test('a fill that does not fit in one run writes nothing for that store; the other store still works; the run is failed', async () => {
  const clock = { ms: NOW };
  const shop = fixtureShop(4, NOW);
  shop.shops[DOM.SP].pageSize = 1;                                                   // many pages
  const m = memory();
  const slow = createShopifyClient({ env, sleep: async () => {}, now: () => clock.ms, budget: 3000, fetch: (async (u: any, i: any) => { if (String(u).includes('sp-store')) clock.ms += 60000; else clock.ms = NOW; return shop.fetch(u, i); }) as any });
  await assert.rejects(makeShopifyCacheJob({ mode: 'write', sink: m.sink, source: m.source, client: () => slow, now: () => clock.ms }).run({ job: 'shopify-cache', args: { force: true } }, ctxOf(clock)), /first fill did not fit/);
  const keys = [...m.docs.keys()];
  assert.ok(keys.some(k => k.startsWith('shopify_cache_days/CPC_')));
  assert.ok(!keys.some(k => k.startsWith('shopify_cache_days/SP_')));
  const meta = JSON.parse(m.docs.get('shopify_cache/meta').json);
  assert.equal(meta.stores.SP, undefined); assert.ok(meta.stores.CPC.cursor);
});

test('refused: another format version in write, a cursor that is not a time, missing settings, a request budget used up', async () => {
  const clock = { ms: NOW }, shop = fixtureShop(5, NOW);
  const m = memory({ 'shopify_cache/meta': { json: JSON.stringify({ v: 2, stores: {}, log: [] }), at: 1 } });
  await assert.rejects(tick(jobOf(shop, clock, m, 'write'), clock), /format 2/);
  assert.equal(m.puts.length, 0); assert.equal(shop.calls.length, 0);
  const dry: any = await tick(jobOf(shop, clock, m, 'dry'), clock);                      // dry just reports a fill
  assert.equal(dry.details.stores.SP.mode, 'fill');
  const bad = memory({ 'shopify_cache/meta': { json: JSON.stringify({ v: 1, stores: { SP: { cursor: 'garbage', days: {} } }, log: [] }), at: 1 } });
  await assert.rejects(tick(jobOf(shop, clock, bad, 'write'), clock), /SP.*cursor is not a time/);
  const noSp = (n: string) => (n.startsWith('SHOPIFY_SP') ? '' : env(n));
  const ctx2 = { env: noSp, db: null, now: () => NOW, gateway: null } as any;
  const m3 = memory();
  await assert.rejects(makeShopifyCacheJob({ mode: 'write', sink: m3.sink, source: m3.source, client: () => createShopifyClient({ env: noSp, fetch: shop.fetch as any, sleep: async () => {}, now: () => NOW }), now: () => NOW }).run({ job: 'shopify-cache', args: { force: true } }, ctx2), /SP.*settings for this store are missing/);
  assert.ok([...m3.docs.keys()].some(k => k.includes('CPC_')));
  const tiny = memory();
  await assert.rejects(jobOf(fixtureShop(5, NOW), clock, tiny, 'write', { requestBudget: 1, client: () => mkClient(fixtureShop(5, NOW), clock, { budget: 2 }) }).run({ job: 'shopify-cache', args: { force: true } }, ctxOf(clock)), /budget/);
});

test('the day\'s write budget slows the job to once in 30 minutes; force and the first five minutes still run', async () => {
  const meta = { v: 1, stores: {}, log: [], writes: { day: '2026-11-18', n: 6000 } };
  const mk = (ms: number) => { const clock = { ms }, shop = fixtureShop(6, NOW), m = memory({ 'shopify_cache/meta': { json: JSON.stringify(meta), at: 1 } }); return { clock, shop, m, job: jobOf(shop, clock, m, 'dry') }; };
  const slowed = mk(NOW + 7 * 60000);                                                    // 12:07 IST
  assert.match(((await tick(slowed.job, slowed.clock, {})) as any).details.skipped, /write budget/); assert.equal(slowed.shop.calls.length, 0);
  assert.equal(((await tick(slowed.job, slowed.clock, { force: true })) as any).details.skipped, undefined);
  const first = mk(NOW + 2 * 60000);
  assert.equal(((await tick(first.job, first.clock, {})) as any).details.skipped, undefined);
});

test('the alert comes once, on the third failed write run in a row; a good run resets; dry never alerts', async () => {
  const clock = { ms: NOW };
  const bad = new FakeShopify([{ ...spec('SP', [], 5), token: 'other' }, { ...spec('CPC', [], 5), token: 'other' }]);
  const good = fixtureShop(7, NOW);
  const m = memory(), sent: string[][] = [];
  let shop = bad;
  const job = makeShopifyCacheJob({ mode: 'write', sink: m.sink, source: m.source, client: () => mkClient(shop, clock), now: () => clock.ms, alert: (s, b) => { sent.push([s, b]); } });
  for (let i = 0; i < 4; i++) await assert.rejects(tick(job, clock), /shopify-cache/);
  assert.equal(sent.length, 1); assert.match(sent[0][0], /3 syncs in a row failed/); assert.ok(!sent[0][1].includes('SECRET'));
  shop = good; await tick(job, clock);                                                   // good: resets
  shop = bad;
  for (let i = 0; i < 3; i++) await assert.rejects(tick(job, clock), /shopify-cache/);
  assert.equal(sent.length, 2);
  const dry = makeShopifyCacheJob({ mode: 'dry', sink: m.sink, source: m.source, client: () => mkClient(bad, clock), now: () => clock.ms, alert: () => { throw new Error('should not be called'); } });
  for (let i = 0; i < 4; i++) { const r: any = await tick(dry, clock); assert.equal(r.details.ok, false); }
  const throwing = makeShopifyCacheJob({ mode: 'write', sink: m.sink, source: m.source, client: () => mkClient(bad, clock), now: () => clock.ms, alert: () => { throw new Error('mail down'); } });
  for (let i = 0; i < 3; i++) await assert.rejects(tick(throwing, clock), /shopify-cache \(write\)/);   // a broken alert never changes the run's own answer
});

test('one run at a time', async () => {
  const clock = { ms: NOW }, shop = fixtureShop(8, NOW), m = memory();
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const slow: DocSource = { async get(path) { await gate; return m.source.get(path); } };
  const job = makeShopifyCacheJob({ mode: 'dry', sink: m.sink, source: slow, client: () => mkClient(shop, clock), now: () => clock.ms });
  const first = tick(job, clock);
  assert.match(((await tick(job, clock)) as any).details.skipped, /still going/);
  release(); await first;
});

test('compareDay: counts what is the same, newer on either side, missing, and left over', () => {
  const o = (id: string, upd: string, x = 0) => ({ id, upd, x });
  const stored = { a: o('a', '2026-11-01T00:00:00Z'), b: o('b', '2026-11-01T00:00:00Z'), c: o('c', '2026-11-05T00:00:00Z'), d: o('d', '2026-11-01T00:00:00Z'), z: o('z', '2026-01-01T00:00:00Z') };
  const merged: Record<string, any> = { a: o('a', '2026-11-01T00:00:00Z'), b: o('b', '2026-11-01T00:00:00Z', 1), c: o('c', '2026-11-02T00:00:00Z'), d: o('d', '2026-11-09T00:00:00Z'), e: o('e', '2026-11-09T00:00:00Z'), z: stored.z };
  const into = { incoming: 0, same: 0, missingInStored: 0, newerOnShopify: 0, storedIsNewer: 0, contentDiffers: 0, onlyStored: 0, samples: [] as string[] };
  compareDay(stored, merged, ['a', 'b', 'c', 'd', 'e', 'gone'], false, 'SP 2026-11-01', into);
  assert.deepEqual({ ...into, samples: into.samples.length }, { incoming: 6, same: 1, missingInStored: 1, newerOnShopify: 1, storedIsNewer: 1, contentDiffers: 1, onlyStored: 0, samples: 1 });
  const whole = { ...into, onlyStored: 0 };
  compareDay({ x: o('x', '2026-01-01T00:00:00Z'), a: stored.a }, { a: stored.a }, [], true, 'x', whole);
  assert.equal(whole.onlyStored, 1);
});

void dayIn;
