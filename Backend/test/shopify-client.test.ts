process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShopifyClient, normalizeDomain, checkToken, checkPath, nextPageInfo, shopWindow, isIsoDay, dayOf, inWindow, scrub, ShopifyError } from '../src/lib/shopify.ts';
import { FakeShopify, loadGs, haveGs, rng } from './support-shopify.ts';

const TOKEN = 'shpat_SECRET1234567890';
const ENV: Record<string, string> = { SHOPIFY_SP_DOMAIN: 'sp-store.myshopify.com', SHOPIFY_SP_TOKEN: TOKEN, SHOPIFY_CPC_DOMAIN: 'cpc-store', SHOPIFY_CPC_TOKEN: ' shpat_CPCTOKEN12345\n' };
const env = (n: string) => ENV[n] || '';
const R = (status: number, headers: Record<string, string>, text: string) => new Response(text, { status, headers });
const noSleep = () => { const waits: number[] = []; return { waits, sleep: async (ms: number) => { waits.push(ms); } }; };
const fails = async (p: Promise<unknown>, kind: string) => {
  await assert.rejects(p, (e: any) => { assert.ok(e instanceof ShopifyError, 'a ShopifyError, got ' + e); assert.equal(e.kind, kind, e.message); assert.ok(!String(e.message).includes('SECRET1234567890')); return true; });
};

test('domain: same answers as shopifyStore_ for good input, plain refusals for bad input', () => {
  const inputs = ['mystore', 'mystore.myshopify.com', ' https://mystore.myshopify.com/admin ', 'admin.shopify.com/store/abc?x=1', 'https://admin.shopify.com/store/zed/', 'Foo.MyShopify.com'];
  if (haveGs('Shopify.gs')) {
    const props: Record<string, string> = {};
    const w = loadGs(['Shopify.gs'], { clock: { ms: 0 }, shop: new FakeShopify([]), props });
    for (const i of inputs) { props.SHOPIFY_STORE = i; assert.equal(normalizeDomain(i), w.run('shopifyStore_()'), i); }
  } else for (const i of inputs) assert.match(normalizeDomain(i), /\.myshopify\.com$/);
  for (const bad of ['', '   ', 'admin.shopify.com', 'a b', 'bad_host', 'x.myshopify.com:99', 'ex@mple', 'x'.repeat(200)]) assert.throws(() => normalizeDomain(bad), (e: any) => e instanceof ShopifyError && e.kind === 'config', bad);
});

test('token: trimmed; the app SECRET, an empty one and one with spaces inside are refused', () => {
  assert.equal(checkToken(' shpat_abcdef12\n'), 'shpat_abcdef12');
  for (const bad of ['', '  ', 'shpss_abcdefghij', 'shpat_ab cdef12', 'short', 'shpat_ab\u0000cdef']) assert.throws(() => checkToken(bad), (e: any) => e instanceof ShopifyError && e.kind === 'config', bad);
});

test('scrub: tokens never survive in a text', () => {
  assert.equal(scrub(`x ${TOKEN} y shpat_AAAAAAAAAAAA z`, TOKEN), 'x *** y *** z');
});

test('path guard: only a plain path under /admin/api', () => {
  for (const ok of ['/orders.json?status=any&limit=250&fields=id,name&created_at_min=2026-11-01T00%3A00%3A00Z', '/products.json?limit=250&page_info=abc%3D%3D']) assert.equal(checkPath(ok), ok);
  for (const bad of ['orders.json', '/../x', '//evil.com/x', '/a b', '/x\n', '', 5 as any, '/' + 'a'.repeat(3100)]) assert.throws(() => checkPath(bad), (e: any) => e instanceof ShopifyError && e.kind === 'request');
});

test('next page: read from Link, "previous" ignored, unreadable link is an error not "no more"', () => {
  const link = '<https://s/admin/api/2024-10/orders.json?limit=250&page_info=PREV%3D>; rel="previous", <https://s/admin/api/2024-10/orders.json?limit=250&page_info=NX%2F%2B%3D>; rel="next"';
  assert.equal(nextPageInfo(link), 'NX/+=');
  assert.equal(nextPageInfo('<https://s/x?page_info=P>; rel="previous"'), null);
  assert.equal(nextPageInfo(''), null); assert.equal(nextPageInfo(undefined), null);
  assert.throws(() => nextPageInfo('<https://s/x?page_info=%E0%A4%A>; rel="next"'), (e: any) => e.kind === 'body');
});

test('window: same text as shopWindow_, dates checked, store-local day', () => {
  assert.ok(isIsoDay('2026-02-28') && !isIsoDay('2026-02-30') && !isIsoDay('26-1-1') && !isIsoDay(5));
  assert.throws(() => shopWindow('2026-02-30', '2026-03-01'), (e: any) => e.kind === 'request');
  const r = rng(5);
  const dates = ['2026-01-01', '2026-03-01', '2026-12-31', '2027-01-01'];
  if (haveGs('Shopify.gs')) {
    const w = loadGs(['Shopify.gs'], { clock: { ms: 0 }, shop: new FakeShopify([]) });
    for (const a of dates) for (const b of dates) assert.equal(shopWindow(a, b), w.run(`shopWindow_('${a}','${b}')`));
    for (let i = 0; i < 40; i++) {
      const o = { created_at: `2026-0${1 + r.int(9)}-${String(1 + r.int(28)).padStart(2, '0')}T${r.int(24)}:00:00-05:00` }, f = '2026-03-10', t = '2026-06-20';
      assert.equal(inWindow(o, f, t), w.run(`shopInWindow_(${JSON.stringify(o)}, '${f}', '${t}')`));
      assert.equal(dayOf(o), w.run(`shopDayOf_(${JSON.stringify(o)})`));
    }
  }
  assert.equal(dayOf(null), ''); assert.equal(inWindow({}, 'a', 'b'), false);
});

test('a good call: right URL, token only in the header, JSON, link and date back', async () => {
  const seen: any[] = [];
  const c = createShopifyClient({ env, fetch: (async (u: any, i: any) => { seen.push([u, i]); return R(200, { link: 'L', date: 'D' }, '{"orders":[]}'); }) as any });
  const p = await c.get('SP', '/orders.json?limit=1');
  assert.deepEqual([p.json, p.link, p.date], [{ orders: [] }, 'L', 'D']);
  assert.equal(seen[0][0], 'https://sp-store.myshopify.com/admin/api/2024-10/orders.json?limit=1');
  assert.equal(seen[0][1].headers['X-Shopify-Access-Token'], TOKEN);
  assert.ok(!seen[0][0].includes('shpat'));
  await c.get('CPC', '/orders.json');
  assert.equal(seen[1][0], 'https://cpc-store.myshopify.com/admin/api/2024-10/orders.json');
  assert.equal(seen[1][1].headers['X-Shopify-Access-Token'], 'shpat_CPCTOKEN12345');       // trimmed
  assert.equal(c.used(), 2);
});

test('a version can be set, a bad one is ignored', async () => {
  const urls: string[] = [];
  const f = (async (u: any) => { urls.push(String(u)); return R(200, {}, ''); }) as any;
  await createShopifyClient({ env: n => (n === 'SHOPIFY_API_VERSION' ? '2025-01' : env(n)), fetch: f }).get('SP', '/x.json');
  await createShopifyClient({ env: n => (n === 'SHOPIFY_API_VERSION' ? 'latest' : env(n)), fetch: f }).get('SP', '/x.json');
  assert.match(urls[0], /\/api\/2025-01\//); assert.match(urls[1], /\/api\/2024-10\//);
});

test('429: waits Retry-After (or 2.5 s), tries again, then gives a rate error', async () => {
  const s = noSleep();
  let n = 0;
  const c = createShopifyClient({ env, sleep: s.sleep, fetch: (async () => (++n < 3 ? R(429, { 'retry-after': '3' }, 'slow') : R(200, {}, '{"a":1}'))) as any });
  assert.deepEqual((await c.get('SP', '/a.json')).json, { a: 1 });
  assert.deepEqual(s.waits, [3000, 3000]);
  const s2 = noSleep();
  const c2 = createShopifyClient({ env, sleep: s2.sleep, fetch: (async () => R(429, { 'retry-after': '900' }, '')) as any });
  await fails(c2.get('SP', '/a.json'), 'rate');
  assert.equal(c2.used(), 5); assert.ok(s2.waits.every(w => w === 2500));         // an absurd Retry-After is not obeyed
});

test('5xx and network failures are tried again; the last one is a plain error', async () => {
  const s = noSleep();
  let n = 0;
  const c = createShopifyClient({ env, sleep: s.sleep, fetch: (async () => { n++; if (n === 1) throw new TypeError('fetch failed ' + TOKEN); if (n === 2) return R(503, {}, 'x'); return R(200, {}, '{}'); }) as any });
  await c.get('SP', '/a.json');
  assert.equal(n, 3);
  await fails(createShopifyClient({ env, sleep: s.sleep, tries: 2, fetch: (async () => { throw new TypeError('boom ' + TOKEN); }) as any }).get('SP', '/a.json'), 'network');
  await fails(createShopifyClient({ env, sleep: s.sleep, tries: 2, fetch: (async () => R(500, {}, 'oops')) as any }).get('SP', '/a.json'), 'http');
});

test('a call that never answers is cut off by the timeout', async () => {
  const c = createShopifyClient({ env, timeoutMs: 30, tries: 1, fetch: ((_u: any, init: any) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)))) as any });
  await fails(c.get('SP', '/a.json'), 'timeout');
});

test('401/403 stop at once; other errors carry a scrubbed excerpt; never the token', async () => {
  let n = 0;
  await fails(createShopifyClient({ env, fetch: (async () => { n++; return R(401, {}, 'bad ' + TOKEN); }) as any }).get('SP', '/a.json'), 'auth');
  assert.equal(n, 1);
  await assert.rejects(createShopifyClient({ env, fetch: (async () => R(404, {}, `nothing for ${TOKEN} and shpat_ZZZZZZZZZZ`)) as any }).get('SP', '/a.json'), (e: any) => e.kind === 'http' && e.status === 404 && !e.message.includes('SECRET') && !e.message.includes('ZZZZZ') && e.message.includes('***'));
});

test('bad answers: not JSON, not an object, too long', async () => {
  const mk = (text: string, max?: number) => createShopifyClient({ env, maxBodyChars: max, fetch: (async () => R(200, {}, text)) as any }).get('SP', '/a.json');
  await fails(mk('<html>'), 'body'); await fails(mk('[1]'), 'body'); await fails(mk('null'), 'body'); await fails(mk('{"a":"' + 'x'.repeat(50) + '"}', 20), 'body');
  assert.deepEqual((await mk('')).json, {});                                         // an empty answer is {} as before
});

test('settings missing or wrong: config error naming the store, no call made', async () => {
  let n = 0;
  const f = (async () => { n++; return R(200, {}, '{}'); }) as any;
  const c = createShopifyClient({ env: () => '', fetch: f });
  assert.equal(c.configured('SP'), false);
  await fails(c.get('SP', '/a.json'), 'config');
  await fails(c.get('XX' as any, '/a.json'), 'request');
  await fails(createShopifyClient({ env: n2 => (n2 === 'SHOPIFY_SP_TOKEN' ? 'shpss_abcdefghij' : env(n2)), fetch: f }).get('SP', '/a.json'), 'config');
  assert.equal(n, 0);
  assert.equal(createShopifyClient({ env, fetch: f }).configured('CPC'), true);
});

test('the request budget stops a runaway walk', async () => {
  const c = createShopifyClient({ env, budget: 3, fetch: (async () => R(200, { link: '<https://x/y?page_info=N>; rel="next"' }, '{"orders":[]}')) as any });
  await fails(c.walk('SP', '/a.json', pi => '/a.json?page_info=' + pi, () => {}, { maxPages: 50 }), 'budget');
  assert.equal(c.used(), 3); assert.equal(c.budgetLeft(), 0);
});

test('a nearly full bucket slows the next call', async () => {
  const s = noSleep();
  await createShopifyClient({ env, sleep: s.sleep, fetch: (async () => R(200, { 'x-shopify-shop-api-call-limit': '39/40' }, '{}')) as any }).get('SP', '/a.json');
  assert.deepEqual(s.waits, [1000]);
});

test('walk: follows every page; says "more" honestly when a limit or the deadline stopped it', async () => {
  const orders = Array.from({ length: 23 }, (_, i) => ({ id: i + 1, created_at: '2026-11-01T10:00:00+00:00', updated_at: '2026-11-01T10:00:00+00:00' }));
  const shop = new FakeShopify([{ domain: 'sp-store.myshopify.com', token: TOKEN, orders, products: [], pageSize: 5 }]);
  const mk = (extra: any = {}) => createShopifyClient({ env, fetch: shop.fetch as any, ...extra });
  const next = (pi: string) => '/orders.json?limit=250&page_info=' + encodeURIComponent(pi);
  let seen = 0;
  const all = await mk().walk('SP', '/orders.json?limit=250', next, p => { seen += p.json.orders.length; }, { maxPages: 10 });
  assert.deepEqual([all.pages, all.more, all.next, seen], [5, false, null, 23]);
  const cut = await mk().walk('SP', '/orders.json?limit=250', next, () => {}, { maxPages: 2 });
  assert.deepEqual([cut.pages, cut.more], [2, true]); assert.ok(cut.next);
  const rest = await mk().walk('SP', '/orders.json?limit=250', next, p => { seen += p.json.orders.length; }, { maxPages: 10, startPageInfo: cut.next });
  assert.equal(rest.more, false);
  let t = 0;
  const late = await mk({ now: () => (t += 100) }).walk('SP', '/orders.json?limit=250', next, () => {}, { maxPages: 10, deadlineMs: 250 });
  assert.deepEqual([late.pages, late.more], [3, true]);
  await fails(mk().walk('SP', '/orders.json', next, () => {}, { maxPages: 0 }), 'request');
});
