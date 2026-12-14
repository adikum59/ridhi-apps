process.env.TZ = 'Asia/Kolkata';

/* The Shopify half of MCF create: the GraphQL write client (src/lib/shopify-gql.ts) and the "in progress" step (src/routes/mcf-shopify.ts) with
 * the real read client in front of a fake Shopify. No network, no keys. Whatever Shopify does, the step answers with data and never throws. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShopifyProgress, GQL_VERSION, REPORT_PROGRESS_QUERY } from '../src/lib/shopify-gql.ts';
import { createShopifyClient, ShopifyError } from '../src/lib/shopify.ts';
import { markShopInProgress, inProgressOn } from '../src/routes/mcf-shopify.ts';
import { envFrom } from './fakes.ts';

const TOKEN = 'shpat_0123456789abcdef';
const SETTINGS: Record<string, string> = {
  SHOPIFY_SP_DOMAIN: 'ridhi.myshopify.com', SHOPIFY_SP_TOKEN: TOKEN,
  SHOPIFY_CPC_DOMAIN: 'https://admin.shopify.com/store/cpc-store', SHOPIFY_CPC_TOKEN: 'shpat_cpccpccpccpc',
  SHOPIFY_INPROGRESS: 'on',
};
const envWith = (more: Record<string, string> = {}) => envFrom({ ...SETTINGS, ...more });

interface Req { url: string; method: string; headers: Record<string, string>; body?: any; redirect?: string }
function fakeShopify(answer: (r: Req) => Response | Promise<Response>) {
  const calls: Req[] = [];
  const f = (async (url: any, init: RequestInit = {}) => {
    const r: Req = { url: String(url), method: String(init.method || 'GET'), headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body ? JSON.parse(String(init.body)) : undefined, redirect: init.redirect };
    calls.push(r);
    return answer(r);
  }) as typeof fetch;
  return { f, calls };
}
const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const GOOD = (status = 'IN_PROGRESS', id = 'gid://shopify/FulfillmentOrder/111') =>
  j({ data: { fulfillmentOrderReportProgress: { fulfillmentOrder: { id, status }, userErrors: [] } } });

/* ---------- the GraphQL write client ---------- */

test('reportProgress: one POST with the fixed query, the numeric id as a gid, the store\'s token, on the 2026-07 version', async () => {
  const k = fakeShopify(() => GOOD());
  const got = await createShopifyProgress({ env: envWith(), fetch: k.f }).reportProgress('SP', '111');
  assert.deepEqual(got, { id: 'gid://shopify/FulfillmentOrder/111', status: 'IN_PROGRESS' });
  assert.equal(k.calls.length, 1);
  const c = k.calls[0];
  assert.equal(c.url, 'https://ridhi.myshopify.com/admin/api/' + GQL_VERSION + '/graphql.json');
  assert.equal(GQL_VERSION, '2026-07');
  assert.equal(c.method, 'POST');
  assert.equal(c.headers['x-shopify-access-token'], TOKEN);
  assert.equal(c.redirect, 'error');
  assert.deepEqual(c.body, { query: REPORT_PROGRESS_QUERY, variables: { id: 'gid://shopify/FulfillmentOrder/111' } });
  assert.match(REPORT_PROGRESS_QUERY, /^mutation\(\$id: ID!\)/);
  assert.match(REPORT_PROGRESS_QUERY, /fulfillmentOrderReportProgress\(id: \$id\)/);
});

test('reportProgress: CPC\'s own store (the admin URL form is understood); a write token beats the read token; the version can be set', async () => {
  const k = fakeShopify(() => GOOD());
  const env = envWith({ SHOPIFY_CPC_WRITE_TOKEN: 'shpat_writewritewrite', SHOPIFY_GQL_VERSION: '2027-01' });
  await createShopifyProgress({ env, fetch: k.f }).reportProgress('CPC', '5');
  assert.equal(k.calls[0].url, 'https://cpc-store.myshopify.com/admin/api/2027-01/graphql.json');
  assert.equal(k.calls[0].headers['x-shopify-access-token'], 'shpat_writewritewrite');
  const k2 = fakeShopify(() => GOOD());
  await createShopifyProgress({ env: envWith({ SHOPIFY_GQL_VERSION: 'latest' }), fetch: k2.f }).reportProgress('SP', '5');
  assert.match(k2.calls[0].url, /\/admin\/api\/2026-07\//);                  // a version that is not YYYY-MM is ignored
});

test('reportProgress: an id that is not a plain number, or an unknown store, is refused before anything is sent', async () => {
  const k = fakeShopify(() => GOOD());
  const p = createShopifyProgress({ env: envWith(), fetch: k.f });
  for (const id of ['', 'abc', '1 2', '1/2', 'gid://shopify/FulfillmentOrder/1', '1'.repeat(21), '-1', '1.5', 5 as any, null as any]) {
    await assert.rejects(() => p.reportProgress('SP', id), (e: any) => e instanceof ShopifyError && e.kind === 'request', String(id));
  }
  await assert.rejects(() => p.reportProgress('XX' as any, '1'), /Unknown store/);
  assert.equal(k.calls.length, 0);
});

test('reportProgress: missing or wrong settings are a plain sentence, with no token in it', async () => {
  const k = fakeShopify(() => GOOD());
  await assert.rejects(() => createShopifyProgress({ env: envFrom({}), fetch: k.f }).reportProgress('SP', '1'), (e: any) => e.kind === 'config' && /^SP: /.test(e.message));
  await assert.rejects(() => createShopifyProgress({ env: envWith({ SHOPIFY_SP_TOKEN: 'shpss_secretsecretsecret' }), fetch: k.f }).reportProgress('SP', '1'),
    (e: any) => e.kind === 'config' && /SECRET/.test(e.message) && !e.message.includes('shpss_secret'));
  await assert.rejects(() => createShopifyProgress({ env: envWith({ SHOPIFY_SP_DOMAIN: 'bad host!' }), fetch: k.f }).reportProgress('SP', '1'), (e: any) => e.kind === 'config');
  assert.equal(k.calls.length, 0);
});

test('reportProgress: 401/403 say the token cannot write; 429, 5xx, redirects and odd bodies are errors, never "moved"; no retry', async () => {
  const cases: [Response, string, RegExp][] = [
    [j({ errors: 'no' }, 401), 'auth', /cannot write fulfilment orders.*write_merchant_managed_fulfillment_orders/],
    [j({ errors: 'no' }, 403), 'auth', /403/],
    [j({}, 429), 'rate', /429.*nothing was changed/],
    [new Response('down ' + TOKEN, { status: 502 }), 'http', /^Shopify 502: down \*\*\*$/],          // the token is scrubbed out of what Shopify echoes
    [new Response('<html>', { status: 200 }), 'body', /not JSON/],
    [j([1, 2]), 'body', /not an object/],
    [j({ data: {} }), 'body', /no progress result/],
    [j({ data: { fulfillmentOrderReportProgress: null } }), 'body', /no progress result/],
    [j({}), 'body', /no progress result/],
    [j({ errors: [{ message: 'Access denied for fulfillmentOrderReportProgress field.' }] }), 'request', /^Shopify GraphQL: Access denied/],
    [j({ data: { fulfillmentOrderReportProgress: { fulfillmentOrder: null, userErrors: [{ field: ['id'], message: 'Fulfillment order does not exist.' }, { message: 'second' }] } } }), 'request', /^Fulfillment order does not exist\.; second$/],
  ];
  for (const [res, kind, re] of cases) {
    const k = fakeShopify(() => res.clone());
    await assert.rejects(() => createShopifyProgress({ env: envWith(), fetch: k.f }).reportProgress('SP', '1'),
      (e: any) => e instanceof ShopifyError && e.kind === kind && re.test(e.message) && !e.message.includes(TOKEN), `${kind} ${re}`);
    assert.equal(k.calls.length, 1, kind);                                    // a write is not repeated behind anyone's back
  }
});

test('reportProgress: the answer may not be huge; a network failure and a time-out are plain errors', async () => {
  const big = fakeShopify(() => new Response('{"data":' + ' '.repeat(100) + '{}}'));
  await assert.rejects(() => createShopifyProgress({ env: envWith(), fetch: big.f, maxBodyChars: 50 }).reportProgress('SP', '1'), /larger than 50 characters/);
  const down = fakeShopify(() => { throw new TypeError('fetch failed: ECONNREFUSED'); });
  await assert.rejects(() => createShopifyProgress({ env: envWith(), fetch: down.f }).reportProgress('SP', '1'), (e: any) => e.kind === 'network' && !/ECONNREFUSED/.test(e.message));
  const forever = ((_u: any, init: RequestInit) => new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(init.signal!.reason)))) as typeof fetch;
  await assert.rejects(() => createShopifyProgress({ env: envWith(), fetch: forever, timeoutMs: 20 }).reportProgress('SP', '1'), (e: any) => e.kind === 'timeout');
});

test('reportProgress: a status Shopify leaves blank is returned blank (what Shopify says, not what was hoped)', async () => {
  const k = fakeShopify(() => j({ data: { fulfillmentOrderReportProgress: { fulfillmentOrder: { id: 'gid://x/1' }, userErrors: [] } } }));
  assert.deepEqual(await createShopifyProgress({ env: envWith(), fetch: k.f }).reportProgress('SP', '9'), { id: 'gid://x/1', status: '' });
});

/* ---------- the step, with the real read client and the real write client in front of a fake Shopify ---------- */

function shopStore(o: { fos?: unknown; gqlStatus?: number; userError?: string; getStatus?: number } = {}) {
  return fakeShopify(r => {
    if (r.url.includes('/graphql.json')) {
      if (o.gqlStatus) return j({ errors: 'x' }, o.gqlStatus);
      const id = r.body.variables.id as string;
      return o.userError
        ? j({ data: { fulfillmentOrderReportProgress: { fulfillmentOrder: null, userErrors: [{ message: o.userError }] } } })
        : GOOD('IN_PROGRESS', id);
    }
    if (o.getStatus) return j({ errors: 'x' }, o.getStatus);
    return j({ fulfillment_orders: o.fos ?? [{ id: 111, status: 'open' }, { id: 222, status: 'closed' }] });
  });
}
const stepDeps = (k: ReturnType<typeof fakeShopify>, more: Record<string, string> = {}) => {
  const env = envWith(more);
  return { env, shopify: createShopifyClient({ env, fetch: k.f, sleep: async () => {}, tries: 2 }), progress: createShopifyProgress({ env, fetch: k.f }) };
};

test('step: reads the fulfilment orders (REST 2024-10) and moves only the OPEN ones (GraphQL 2026-07)', async () => {
  const k = shopStore();
  const got = await markShopInProgress({ id: '6012345678901', shop: 'SP' }, stepDeps(k));
  assert.deepEqual(got, { ok: true, moved: [{ id: 111, status: 'IN_PROGRESS' }] });
  assert.deepEqual(k.calls.map(c => [c.method, c.url]), [
    ['GET', 'https://ridhi.myshopify.com/admin/api/2024-10/orders/6012345678901/fulfillment_orders.json'],
    ['POST', 'https://ridhi.myshopify.com/admin/api/2026-07/graphql.json'],
  ]);
});

test('step: off, skipped and already never touch Shopify unless they must', async () => {
  const k = shopStore();
  assert.equal(inProgressOn(envWith()), true);
  for (const v of ['', 'off', 'true']) assert.equal(inProgressOn(envWith({ SHOPIFY_INPROGRESS: v })), false);
  const off = await markShopInProgress({ id: '1', shop: 'SP' }, stepDeps(k, { SHOPIFY_INPROGRESS: 'off' }));
  assert.deepEqual([off.ok, off.off], [false, true]);
  for (const id of ['IMP-1', '', undefined, 'REPL-2']) assert.deepEqual((await markShopInProgress({ id, shop: 'SP' }, stepDeps(k))).skipped, true);
  assert.equal(k.calls.length, 0);
  const none = shopStore({ fos: [] });
  assert.equal((await markShopInProgress({ id: '1', shop: 'SP' }, stepDeps(none))).already, true);
  assert.equal(none.calls.length, 1);
});

test('step: it NEVER throws, whatever Shopify does: every failure is { ok:false, error } cut to 220 characters', async () => {
  for (const o of [{ getStatus: 401 }, { getStatus: 404 }, { gqlStatus: 403 }, { gqlStatus: 429 }, { userError: 'x'.repeat(400) }, { fos: 'oops' }]) {
    const got = await markShopInProgress({ id: '1', shop: 'SP' }, stepDeps(shopStore(o)));
    assert.equal(got.ok, false, JSON.stringify(o).slice(0, 40));
    assert.ok(typeof got.error === 'string' && got.error.length > 0 && got.error.length <= 220, JSON.stringify(o).slice(0, 40));
    assert.ok(!got.error!.includes(TOKEN));
  }
  const noSettings = await markShopInProgress({ id: '1', shop: 'SP' }, { env: envFrom({ SHOPIFY_INPROGRESS: 'on' }) });     // nothing configured at all
  assert.equal(noSettings.ok, false);
  assert.match(noSettings.error!, /SP: /);
  const broken = await markShopInProgress({ id: '1', shop: 'SP' }, { env: envWith(), shopify: { get: () => { throw 'a string, not an Error'; } } as any, progress: {} as any });
  assert.deepEqual(broken, { ok: false, error: 'a string, not an Error' });
});

test('step: the whole step has a time limit', async () => {
  const k = fakeShopify(() => new Promise<Response>(() => {}));
  const got = await markShopInProgress({ id: '1', shop: 'SP' }, { ...stepDeps(k), timeoutMs: 20 });
  assert.equal(got.ok, false);
  assert.match(got.error!, /took longer than/);
});

test('step: CPC uses the CPC store and token', async () => {
  const k = shopStore();
  await markShopInProgress({ id: '7', shop: 'CPC' }, stepDeps(k));
  assert.ok(k.calls.every(c => c.url.startsWith('https://cpc-store.myshopify.com/')));
  assert.ok(k.calls.every(c => c.headers['x-shopify-access-token'] === 'shpat_cpccpccpccpc'));
});
