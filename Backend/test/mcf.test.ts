process.env.TZ = 'Asia/Kolkata';

/* The MCF routes (src/routes/mcf.ts) in front of a fake Amazon: the REAL gateway (switches, limits, counting) in front of a fake Selling
 * Partner API, so no network and no keys; plus a fake gateway where a test needs to see exactly what would be sent. The mapping's
 * equality with the real .gs is proved in mcf-equivalence.test.ts; here are the route's own rules:
 *   - while Apps Script owns "mcf" nothing is sent; create has a second switch (MCF_CREATE) and a dry run;
 *   - the duplicate guard, the Shopify half that can never fail the order, bad input, throttling, time limits, cache. */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { findRoute, type Route } from '../src/lib/router.ts';
import { clearTokenCache } from '../src/lib/amazon.ts';
import { AmazonGateway, AmazonError, ThrottledError } from '../src/lib/gateway.ts';
import { controlsFrom } from '../src/lib/controls.ts';
import { OPS } from '../src/lib/amazon-limits.ts';
import { makeMcfRoutes, isDuplicate, type McfRouteDeps } from '../src/routes/mcf.ts';
import { FakeDb, env, fakeFetch, json, lwa, type FakeRoute } from './fakes.ts';
import { FakeGw, goodOrder, post, type Sent } from './support-mcf.ts';

/* ---------- a fake Amazon (outbound API) ---------- */

interface Seen { method: string; path: string; query: string; token: string | null; body?: any }
interface World {
  seen: Seen[];
  orders: Record<string, object>;                      // id -> payload of getFulfillmentOrder
  pages: Record<string, { orders: object[]; next?: string }>;   // token ('' = first) -> one page of the list
  tracking: Record<string, object>;                    // package number -> payload
  onPreview?: () => Response; onCreate?: () => Response; onList?: () => Response; onOrder?: (id: string) => Response | null; onTrack?: (n: string) => Response | null;
}
const fresh = (): World => ({ seen: [], orders: {}, pages: { '': { orders: [] } }, tracking: {} });
let W = fresh();
beforeEach(() => { clearTokenCache(); W = fresh(); });

const PREVIEW = { fulfillmentPreviews: [
  { shippingSpeedCategory: 'Standard', isFulfillable: true, estimatedFees: [{ amount: { currencyCode: 'USD', value: '5.50' } }, { amount: { currencyCode: 'USD', value: '0.25' } }],
    estimatedShippingWeight: { unit: 'LB', value: '1.2' }, fulfillmentPreviewShipments: [{ latestArrivalDate: '2026-12-20T00:00:00Z' }, { latestArrivalDate: '2026-12-18T00:00:00Z' }] },
  { shippingSpeedCategory: 'Priority', isFulfillable: false, unfulfillablePreviewItems: [{ sellerSku: 'X', itemUnfulfillableReasons: ['NoInventory'] }] },
] };
const PREVIEW_ROWS = [
  { speed: 'Standard', ok: true, fee: 5.75, cur: 'USD', weight: '1.2', arriveBy: '2026-12-20', unfulfillable: [] },
  { speed: 'Priority', ok: false, fee: 0, cur: 'USD', weight: null, arriveBy: '', unfulfillable: ['X: NoInventory'] },
];
const DUP = () => json({ errors: [{ code: 'DuplicateRequest', message: 'Fulfillment order SHOP-1042 already exists' }] }, 400);
const retry120 = () => new Response('{"errors":[{"code":"QuotaExceeded"}]}', { status: 429, headers: { 'retry-after': '120' } });
const notFound = () => json({ errors: [{ code: 'NotFound', message: 'no such order' }] }, 404);

const OUT = '/fba/outbound/2020-07-01';
const sp: FakeRoute = (url, init) => {
  if (url.hostname !== 'sellingpartnerapi-na.amazon.com') return null;
  const method = String(init.method || 'GET');
  const s: Seen = { method, path: url.pathname, query: url.search, token: new Headers(init.headers).get('x-amz-access-token'), body: init.body ? JSON.parse(String(init.body)) : undefined };
  W.seen.push(s);
  if (!s.path.startsWith(OUT)) return json({ errors: [{ code: 'NotFound' }] }, 404);
  const rest = s.path.slice(OUT.length);
  if (rest === '/fulfillmentOrders/preview' && method === 'POST') return W.onPreview ? W.onPreview() : json({ payload: PREVIEW });
  if (rest === '/fulfillmentOrders' && method === 'POST') return W.onCreate ? W.onCreate() : json({});
  if (rest === '/fulfillmentOrders' && method === 'GET') {
    if (W.onList) return W.onList();
    const tok = new URLSearchParams(url.search).get('nextToken') || '';
    const pg = W.pages[tok];
    return pg ? json({ payload: { fulfillmentOrders: pg.orders, ...(pg.next ? { nextToken: pg.next } : {}) } }) : json({ errors: [{ code: 'InvalidInput' }] }, 400);
  }
  const one = /^\/fulfillmentOrders\/(.+)$/.exec(rest);
  if (one && method === 'GET') {
    const id = decodeURIComponent(one[1]);
    const custom = W.onOrder ? W.onOrder(id) : null;
    if (custom) return custom;
    return W.orders[id] ? json({ payload: W.orders[id] }) : notFound();
  }
  if (rest === '/tracking' && method === 'GET') {
    const n = new URLSearchParams(url.search).get('packageNumber') || '';
    const custom = W.onTrack ? W.onTrack(n) : null;
    if (custom) return custom;
    return W.tracking[n] ? json({ payload: W.tracking[n] }) : notFound();
  }
  return json({ errors: [{ code: 'NotFound' }] }, 404);
};

const OURS = [{ key: 'owner:mcf', value: 'backend' }];
let gatewaysBuilt = 0;
const gatewayOwning = (rows: { key: string; value: unknown }[] = OURS) => async () => {
  gatewaysBuilt++;
  return new AmazonGateway({ env, limiter: { take: async () => 0 }, controls: controlsFrom(rows), sleep: async () => {} });   // the speed limit itself is tested in gateway.test.ts
};
beforeEach(() => { gatewaysBuilt = 0; });

async function withAmazon<T>(work: (f: ReturnType<typeof fakeFetch>) => Promise<T>): Promise<T> {
  const f = fakeFetch([lwa, sp]);
  try { return await work(f); } finally { f.restore(); }
}
const amazonCalls = (f: ReturnType<typeof fakeFetch>) => f.calls.filter(c => !c.url.startsWith('https://api.amazon.com/'));

const routes = (d: McfRouteDeps = {}): Route[] => makeMcfRoutes(d);
interface Ask { routes?: Route[]; env?: Record<string, string>; gateway?: (() => Promise<AmazonGateway>) | null; db?: FakeDb; now?: () => number }
const ask = (body: Record<string, unknown>, o: Ask = {}) => post(body, { routes: o.routes || routes(), env: o.env, gateway: o.gateway === undefined ? gatewayOwning() : o.gateway, db: o.db, now: o.now });
const ON = { MCF_CREATE: 'on' };
const create = (order: object = goodOrder(), o: Ask = {}) => ask({ mcf: 'create', order }, { env: ON, ...o });

/* ---------- registration ---------- */

test('five POST routes named mcf:*, found by the mcf parameter, behind the key', () => {
  const rs = routes();
  assert.deepEqual(rs.map(r => [r.name, r.method, r.param, r.value, r.auth]), ['preview', 'create', 'status', 'recent', 'track'].map(v => ['mcf:' + v, 'POST', 'mcf', v, 'key']));
  for (const v of ['preview', 'create', 'status', 'recent', 'track']) assert.equal(findRoute(rs, 'POST', { mcf: v })?.name, 'mcf:' + v);
  assert.equal(findRoute(rs, 'POST', { mcf: 'cancel' }), null);
  assert.equal(findRoute(rs, 'GET', { mcf: 'create' }), null);               // never on a GET: a refresh must not place a parcel
});

test('an unknown mcf action has not moved: the front door says so', async () => {
  const got = await ask({ mcf: 'cancel' });
  assert.equal(got.ok, false);
  assert.match(got.error, /has not moved to the new backend yet/);
});

test('the two new call kinds are in the limits table, careful and marked not published', () => {
  for (const op of ['outbound.listAllFulfillmentOrders', 'outbound.getPackageTrackingDetails'] as const) {
    assert.equal(OPS[op].api, 'sp'); assert.equal(OPS[op].published, false); assert.ok(OPS[op].rate <= 2 && OPS[op].burst <= 30);
  }
  for (const op of ['outbound.getFulfillmentPreview', 'outbound.createFulfillmentOrder', 'outbound.getFulfillmentOrder'] as const) assert.equal(OPS[op].published, true);
});

/* ---------- switch off / not the owner: nothing is sent ---------- */

test('while Apps Script owns "mcf" EVERY route answers "belongs to apps-script" and sends nothing', () => withAmazon(async f => {
  const none = gatewayOwning([]);
  const bodies: Record<string, unknown>[] = [
    { mcf: 'preview', order: goodOrder() }, { mcf: 'create', order: goodOrder() }, { mcf: 'status', mcfId: 'SHOP-1042', brand: 'SP' },
    { mcf: 'recent' }, { mcf: 'track', mcfId: 'SHOP-1042', brand: 'SP' },
  ];
  for (const b of bodies) {
    const got = await ask(b, { env: ON, gateway: none });                   // create's own switch is ON here: only the owner stops it
    assert.equal(got.ok, false, String(b.mcf));
    assert.equal(got.blocked, 'owner', String(b.mcf));
    assert.match(got.error, /"mcf" belongs to apps-script/, String(b.mcf));
  }
  assert.equal(f.calls.length, 0);                                           // not even the Amazon login
}));

test('create: MCF_CREATE unset, off or anything but exactly "on" sends nothing and does not even ask for the gateway', () => withAmazon(async f => {
  for (const v of ['', 'off', 'ON', 'On', 'yes', '1', 'true', 'on ' + 'x', 'drY']) {
    const got = await ask({ mcf: 'create', order: goodOrder() }, { env: { MCF_CREATE: v } });
    assert.equal(got.ok, false, `"${v}"`);
    assert.equal(got.blocked, 'switch', `"${v}"`);
    assert.match(got.error, /switched off .*MCF_CREATE/);
    assert.match(got.error, /Nothing was sent to Amazon/);
  }
  assert.equal((await ask({ mcf: 'create', order: goodOrder() }, {})).blocked, 'switch');       // no setting at all
  assert.equal(gatewaysBuilt, 0);
  assert.equal(f.calls.length, 0);
}));

test('create: MCF_CREATE=on but owner:mcf still apps-script: refused by the gateway, nothing sent', () => withAmazon(async f => {
  const got = await create(goodOrder(), { gateway: gatewayOwning([{ key: 'owner:mcf', value: 'apps-script' }]) });
  assert.equal(got.ok, false);
  assert.equal(got.blocked, 'owner');
  assert.equal(f.calls.length, 0);
}));

test('create: paused (pause_all or pause:route:mcf) is refused and says so', () => withAmazon(async f => {
  for (const rows of [[...OURS, { key: 'pause_all', value: true }], [...OURS, { key: 'pause:route:mcf', value: true }]]) {
    const got = await create(goodOrder(), { gateway: gatewayOwning(rows) });
    assert.equal(got.ok, false);
    assert.equal(got.blocked, 'paused');
  }
  assert.equal(f.calls.length, 0);
}));

/* ---------- dry run ---------- */

test('create: MCF_CREATE=dry checks the order and shows what it WOULD send; nothing is sent, no gateway, and it is not an ok answer', () => withAmazon(async f => {
  const got = await ask({ mcf: 'create', order: goodOrder() }, { env: { MCF_CREATE: 'dry' } });
  assert.equal(got.ok, false);                                               // a screen saves mcfId and writes "sent" on ANY ok answer
  assert.equal(got.dry, true);
  assert.equal(got.mcfId, undefined);
  assert.equal(got.wouldMcfId, 'SHOP-1042');
  assert.match(got.error, /DRY RUN/);
  assert.deepEqual(got.wouldSend, {
    brand: 'SP', op: 'outbound.createFulfillmentOrder', method: 'POST', path: '/fba/outbound/2020-07-01/fulfillmentOrders',
    body: {
      marketplaceId: 'ATVPDKIKX0DER', sellerFulfillmentOrderId: 'SHOP-1042', displayableOrderId: '#1042', displayableOrderDate: '2026-12-10T00:00:00Z',
      displayableOrderComment: 'Thank you!', shippingSpeedCategory: 'Standard',
      destinationAddress: { name: 'Ann Lee', addressLine1: '1 Main St', addressLine2: 'Apt 2', city: 'Town', stateOrRegion: 'NY', postalCode: '10001', countryCode: 'US', phone: '555-0100' },
      items: [{ sellerSku: 'KUR-RED-M', sellerFulfillmentOrderItemId: '1', quantity: 2 }, { sellerSku: 'PNT-BLU-S', sellerFulfillmentOrderItemId: '2', quantity: 1 }],
    },
  });
  assert.equal(gatewaysBuilt, 0);
  assert.equal(f.calls.length, 0);
}));

test('create: a dry run of a bad order is the bad-order error, not a dry answer', async () => {
  const o = goodOrder(); o.items = [];
  const got = await ask({ mcf: 'create', order: o }, { env: { MCF_CREATE: 'dry' } });
  assert.equal(got.ok, false);
  assert.equal(got.dry, undefined);
  assert.match(got.error, /No line has a SKU/);
});

/* ---------- create: the parcel is placed ---------- */

test('create: places the order with the brand\'s login, the id derived from the order number, and answers like mcfCreate_', () => withAmazon(async f => {
  const got = await create();
  assert.equal(got.ok, true);
  assert.equal(got.mcfId, 'SHOP-1042');
  assert.equal(got.already, false);
  assert.equal(got.shop.off, true);                                          // SHOPIFY_INPROGRESS is not on
  const post1 = W.seen.find(s => s.method === 'POST')!;
  assert.equal(post1.path, OUT + '/fulfillmentOrders');
  assert.equal(post1.token, 'Atza|spid');
  assert.equal(post1.body.sellerFulfillmentOrderId, 'SHOP-1042');
  assert.equal(post1.body.shippingSpeedCategory, 'Standard');
  assert.equal(amazonCalls(f).length, 1);                                    // one call, nothing else asked of Amazon
  const cpc = goodOrder(); cpc.brand = 'cpc';
  await create(cpc);
  assert.equal(W.seen.filter(s => s.method === 'POST')[1].token, 'Atza|cpcid');
}));

test('create: the same order twice is the SAME id; Amazon\'s DuplicateRequest is already:true, never an error', () => withAmazon(async () => {
  W.onCreate = DUP;
  const got = await create();
  assert.deepEqual({ ok: got.ok, mcfId: got.mcfId, already: got.already }, { ok: true, mcfId: 'SHOP-1042', already: true });
  const other = goodOrder(); other.no = '1042'; other.id = 'IMP-9';
  assert.equal((await create(other)).mcfId, 'SHOP-1042');                    // "#1042", "1042" and " #1042 " are one order
}));

test('create: a DuplicateRequest that follows a 5xx the gateway retried is still "already" (the first try may have gone through)', () => withAmazon(async () => {
  let n = 0;
  W.onCreate = () => (++n === 1 ? new Response('upstream', { status: 503 }) : DUP());
  const got = await create();
  assert.equal(got.ok, true);
  assert.equal(got.already, true);
  assert.equal(n, 2);
}));

test('create: isDuplicate needs a 4xx that names DuplicateRequest, nothing else', () => {
  assert.equal(isDuplicate(new AmazonError('op', 400, '{"errors":[{"code":"DuplicateRequest"}]}')), true);
  assert.equal(isDuplicate(new AmazonError('op', 400, '{"errors":[{"code":"InvalidInput"}]}')), false);
  assert.equal(isDuplicate(new AmazonError('op', 500, 'DuplicateRequest')), false);
  assert.equal(isDuplicate(new Error('DuplicateRequest')), false);
  assert.equal(isDuplicate(null), false);
});

test('create: any other Amazon refusal is an error with Amazon\'s words, cut to 400, and no Shopify call is made', () => withAmazon(async () => {
  W.onCreate = () => json({ errors: [{ code: 'InvalidRequestException', message: 'SellerSKU is invalid ' + 'x'.repeat(900) }] }, 400);
  let shopifyCalls = 0;
  const shopify: any = { get: async () => { shopifyCalls++; return { json: {}, link: '', date: '' }; } };
  const got = await create(goodOrder(), { routes: routes({ shopify }), env: { ...ON, SHOPIFY_INPROGRESS: 'on' } });
  assert.equal(got.ok, false);
  assert.match(got.error, /^outbound\.createFulfillmentOrder 400/);
  assert.match(got.error, /SellerSKU is invalid/);
  assert.ok(got.error.length <= 400);
  assert.equal(shopifyCalls, 0);
}));

test('create: Amazon\'s 429 is a "try again later" answer (throttled, with when), not an error; the order id keeps a repeat safe', () => withAmazon(async () => {
  W.onCreate = retry120;
  const got = await create();
  assert.equal(got.ok, false);
  assert.equal(got.throttled, true);
  assert.equal(got.retryAfterMs, 120_000);
  assert.match(got.error, /throttled/);
  assert.match(got.error, /429/);                                            // the screens' "Amazon is busy" message looks for these
  assert.match(got.error, /try again later/);
}));

test('create: our own speed limit used up is "throttled" too, and says it is not Amazon\'s 429', () => withAmazon(async f => {
  const limiter = { take: async () => 90_000 } as any;
  const got = await create(goodOrder(), { gateway: async () => new AmazonGateway({ env, limiter, controls: controlsFrom(OURS), sleep: async () => {} }) });
  assert.equal(got.ok, false);
  assert.equal(got.throttled, true);
  assert.equal(got.retryAfterMs, 90_000);
  assert.match(got.error, /our own speed limit/);
  assert.doesNotMatch(got.error, /429/);
  assert.equal(f.calls.length, 0);
}));

test('create: a call that never answers stops waiting, and says the order may have been placed and a repeat is safe', async () => {
  const hang: any = { call: () => new Promise(() => {}), flush: async () => {} };
  const got = await create(goodOrder(), { routes: routes({ createTimeoutMs: 20 }), gateway: async () => hang });
  assert.equal(got.ok, false);
  assert.match(got.error, /placing the order with Amazon took longer than/);
  assert.match(got.error, /press Send again/);
});

test('create: without a gateway the backend says so plainly', async () => {
  const got = await create(goodOrder(), { gateway: null });
  assert.deepEqual(got, { ok: false, error: 'This backend cannot call Amazon: no gateway was set up.' });
});

test('create: every call is counted in the call log', () => withAmazon(async () => {
  const db = new FakeDb();
  await create(goodOrder(), { db });
  const rows = (db.rpcs.find(r => r.fn === 'count_calls')!.args as any).p_rows;
  assert.deepEqual(rows.map((r: any) => `${r.brand} ${r.op} ${r.outcome} ${r.n}`), ['SP outbound.createFulfillmentOrder ok 1']);
}));

/* ---------- create: bad input is refused before anything is sent ---------- */

test('create: a bad order is refused with a plain sentence before the gateway is asked for or anything is sent', () => withAmazon(async f => {
  const bad = (label: string, change: (o: any) => void, re: RegExp) => ({ label, change, re });
  const cases = [
    bad('no brand', o => { delete o.brand; }, /brand must be SP or CPC/),
    bad('brand XX', o => { o.brand = 'XX'; }, /brand must be SP or CPC/),
    bad('brand SP,CPC', o => { o.brand = 'SP,CPC'; }, /brand must be SP or CPC/),
    bad('brand number', o => { o.brand = 5; }, /brand must be SP or CPC/),
    bad('shop XX', o => { o.shop = 'XX'; }, /shop must be blank, SP or CPC/),
    bad('speed Overnight', o => { o.speed = 'Overnight'; }, /Unknown shipping speed "Overnight"/),
    bad('speed lower case', o => { o.speed = 'standard'; }, /Unknown shipping speed/),
    bad('speed object', o => { o.speed = { a: 1 }; }, /Unknown shipping speed/),
    bad('no order number', o => { delete o.no; }, /no order number/),
    bad('blank order number', o => { o.no = '   '; }, /no order number/),
    bad('order number with nothing in it', o => { o.no = '#-#'; }, /no letters or digits/),
    bad('order number too long', o => { o.no = 'A'.repeat(36); }, /too long/),
    bad('order number with a control character', o => { o.no = 'A\u0000B'; }, /not usable/),
    bad('order number an object', o => { o.no = { x: 1 }; }, /no order number/),
    bad('no lines', o => { o.items = []; }, /No line has a SKU/),
    bad('only zero lines', o => { o.items = [{ sku: 'A', qty: 0 }, { sku: '', qty: 3 }, { qty: 2 }]; }, /No line has a SKU/),
    bad('lines not a list', o => { o.items = 'A'; }, /must be a list/),
    bad('a line that is not an object', o => { o.items = [5]; }, /not an object/),
    bad('fractional quantity', o => { o.items = [{ sku: 'A', qty: 2.5 }]; }, /whole number from 1 to 10000/),
    bad('huge quantity', o => { o.items = [{ sku: 'A', qty: 10001 }]; }, /whole number from 1 to 10000/),
    bad('infinite quantity', o => { o.items = [{ sku: 'A', qty: 'Infinity' }]; }, /whole number/),
    bad('blank sku with spaces', o => { o.items = [{ sku: '   ', qty: 1 }]; }, /SKU is not usable/),
    bad('sku too long', o => { o.items = [{ sku: 'S'.repeat(51), qty: 1 }]; }, /SKU is not usable/),
    bad('sku with a control character', o => { o.items = [{ sku: 'A\nB', qty: 1 }]; }, /SKU is not usable/),
    bad('sku an object', o => { o.items = [{ sku: { a: 1 }, qty: 1 }]; }, /SKU must be text/),
    bad('too many lines', o => { o.items = Array.from({ length: 51 }, (_, i) => ({ sku: 'S' + i, qty: 1 })); }, /at most 50/),
    bad('no address', o => { delete o.ship; }, /no usable shipping address/),
    bad('address line blank', o => { o.ship.a1 = '  '; }, /no usable shipping address/),
    bad('no city', o => { o.ship.city = ''; }, /no usable shipping address/),
    bad('no country', o => { delete o.ship.country; }, /no usable shipping address/),
    bad('country a name', o => { o.ship.country = 'United States'; }, /two-letter code/),
    bad('country three letters', o => { o.ship.country = 'USA'; }, /two-letter code/),
    bad('city an object', o => { o.ship.city = { a: 1 }; }, /city must be text/),
    bad('address an array', o => { o.ship = []; }, /no usable shipping address/),
    bad('bad date', o => { o.at = '2026-13-40'; }, /real day written yyyy-MM-dd/),
    bad('date as words', o => { o.at = 'today'; }, /real day written/),
  ];
  for (const c of cases) {
    const o = goodOrder(); c.change(o);
    const got = await create(o);
    assert.equal(got.ok, false, c.label);
    assert.match(got.error, c.re, c.label);
    assert.equal(got.blocked, undefined, c.label);
  }
  for (const order of [undefined, null, 'x', [], 5]) {
    const got = await ask({ mcf: 'create', order }, { env: ON });
    assert.deepEqual(got, { ok: false, error: 'No order was sent.' });
  }
  assert.equal(gatewaysBuilt, 0);
  assert.equal(f.calls.length, 0);
}));

test('create: what is merely long is cut exactly as mcfBody_ cut it; a blank name becomes "Customer"; lines without a quantity are left out', () => withAmazon(async () => {
  const o = goodOrder();
  o.ship = { name: '', a1: 'a'.repeat(80), a2: '', city: 'c'.repeat(70), state: 's'.repeat(200), zip: 'z'.repeat(30), country: 'ca', phone: '' };
  o.items = [{ sku: ' S1 ', qty: '3' }, { sku: 'S2', qty: 0 }, { sku: 'S3', qty: 1 }];
  o.comment = 'k'.repeat(1500); o.no = 'ab-12 34';
  const got = await create(o);
  assert.equal(got.ok, true);
  const b = W.seen.find(s => s.method === 'POST')!.body;
  assert.equal(b.destinationAddress.name, 'Customer');
  assert.equal(b.destinationAddress.addressLine1.length, 60);
  assert.equal(b.destinationAddress.addressLine2, undefined);
  assert.equal(b.destinationAddress.city.length, 50);
  assert.equal(b.destinationAddress.stateOrRegion.length, 150);
  assert.equal(b.destinationAddress.postalCode.length, 20);
  assert.equal(b.destinationAddress.countryCode, 'CA');
  assert.equal(b.destinationAddress.phone, undefined);
  assert.equal(b.displayableOrderComment.length, 1000);
  assert.equal(b.sellerFulfillmentOrderId, 'SHOP-AB1234');
  assert.equal(b.displayableOrderId, 'ab-12 34');
  assert.deepEqual(b.items, [{ sellerSku: 'S1', sellerFulfillmentOrderItemId: '1', quantity: 3 }, { sellerSku: 'S3', sellerFulfillmentOrderItemId: '2', quantity: 1 }]);
}));

test('create: no date means today (UTC) and no comment means the thank-you line, as before', () => withAmazon(async () => {
  const o = goodOrder(); delete o.at; delete o.comment;
  const got = await create(o, { now: () => Date.UTC(2026, 11, 14, 23, 30) });
  assert.equal(got.ok, true);
  const b = W.seen.find(s => s.method === 'POST')!.body;
  assert.equal(b.displayableOrderDate, '2026-12-14T00:00:00Z');
  assert.equal(b.displayableOrderComment, 'Thank you for your order.');
}));

/* ---------- create: the Shopify half ---------- */

interface ShopFake { gets: { store: string; path: string }[]; moves: { store: string; id: string }[]; shopify: any; progress: any }
function shopFake(o: { fos?: unknown; getFails?: string; moveFails?: (id: string) => string | null; status?: string; hang?: boolean } = {}): ShopFake {
  const k: ShopFake = { gets: [], moves: [], shopify: null, progress: null };
  k.shopify = { get: async (store: string, path: string) => {
    k.gets.push({ store, path });
    if (o.hang) return new Promise(() => {});
    if (o.getFails) throw new Error(o.getFails);
    return { json: { fulfillment_orders: o.fos ?? [{ id: 111, status: 'open' }] }, link: '', date: '' };
  } };
  k.progress = { reportProgress: async (store: string, id: string) => {
    k.moves.push({ store, id });
    const bad = o.moveFails?.(id);
    if (bad) throw new Error(bad);
    return { id: 'gid://shopify/FulfillmentOrder/' + id, status: o.status ?? 'IN_PROGRESS' };
  } };
  return k;
}
const onShop = { ...ON, SHOPIFY_INPROGRESS: 'on' };

test('shopify: OFF unless SHOPIFY_INPROGRESS is on: no call to Shopify, and the order is placed', () => withAmazon(async () => {
  for (const v of ['', 'off', 'no', '1']) {
    const k = shopFake();
    const got = await create(goodOrder(), { routes: routes(k), env: { ...ON, SHOPIFY_INPROGRESS: v } });
    assert.equal(got.ok, true);
    assert.equal(got.shop.ok, false);
    assert.equal(got.shop.off, true);
    assert.deepEqual([k.gets.length, k.moves.length], [0, 0]);
  }
}));

test('shopify: on: the open fulfilment orders are moved and Shopify\'s own status comes back', () => withAmazon(async () => {
  const k = shopFake({ fos: [{ id: 111, status: 'open' }, { id: 222, status: 'OPEN' }, { id: 333, status: 'closed' }, { id: 444, status: 'in_progress' }] });
  const got = await create(goodOrder(), { routes: routes(k), env: { ...ON, SHOPIFY_INPROGRESS: 'ON' } });     // any case, as the .gs
  assert.equal(got.ok, true);
  assert.deepEqual(got.shop, { ok: true, moved: [{ id: 111, status: 'IN_PROGRESS' }, { id: 222, status: 'IN_PROGRESS' }] });
  assert.deepEqual(k.gets, [{ store: 'SP', path: '/orders/6012345678901/fulfillment_orders.json' }]);
  assert.deepEqual(k.moves, [{ store: 'SP', id: '111' }, { store: 'SP', id: '222' }]);
}));

test('shopify: the order\'s own store is used (shop CPC), and a CPC Amazon order in the Ridhi store is allowed', () => withAmazon(async () => {
  const k = shopFake();
  const o = goodOrder(); o.shop = 'CPC';
  await create(o, { routes: routes(k), env: onShop });
  assert.equal(k.gets[0].store, 'CPC');
  assert.equal(k.moves[0].store, 'CPC');
  const k2 = shopFake();
  const o2 = goodOrder(); o2.brand = 'CPC'; o2.shop = '';
  await create(o2, { routes: routes(k2), env: onShop });
  assert.equal(k2.gets[0].store, 'SP');
}));

test('shopify: an imported order (IMP-…) or any id that is not a Shopify number is skipped, and nothing is asked of Shopify', () => withAmazon(async () => {
  for (const id of ['IMP-12345', 'REPL-55', 'CC-1', '', undefined, '12a', '1'.repeat(21), '#5']) {
    const k = shopFake();
    const o = goodOrder(); o.id = id;
    const got = await create(o, { routes: routes(k), env: onShop });
    assert.equal(got.ok, true);
    assert.equal(got.shop.ok, true, String(id));
    assert.equal(got.shop.skipped, true, String(id));
    assert.deepEqual([k.gets.length, k.moves.length], [0, 0]);
  }
}));

test('shopify: nothing open is "already", not a failure', () => withAmazon(async () => {
  const k = shopFake({ fos: [{ id: 1, status: 'closed' }] });
  const got = await create(goodOrder(), { routes: routes(k), env: onShop });
  assert.equal(got.ok, true);
  assert.equal(got.shop.already, true);
  assert.equal(k.moves.length, 0);
}));

test('shopify: a Shopify that fails NEVER fails the MCF order: every outcome is data', () => withAmazon(async () => {
  const cases: [string, ShopFake, RegExp][] = [
    ['read fails', shopFake({ getFails: 'Shopify SP: 401, the token was refused' }), /token was refused/],
    ['write fails', shopFake({ moveFails: () => 'Shopify 403: this token cannot write fulfilment orders' }), /cannot write/],
    ['fulfilment orders not a list', shopFake({ fos: { id: 1 } }), /not a list/],
    ['an id that is not a number', shopFake({ fos: [{ id: 'abc', status: 'open' }] }), /not a number/],
    ['far too many open', shopFake({ fos: Array.from({ length: 11 }, (_, i) => ({ id: i + 1, status: 'open' })) }), /not believed/],
  ];
  for (const [label, k, re] of cases) {
    const got = await create(goodOrder(), { routes: routes(k), env: onShop });
    assert.equal(got.ok, true, label);
    assert.equal(got.mcfId, 'SHOP-1042', label);
    assert.equal(got.shop.ok, false, label);
    assert.match(got.shop.error, re, label);
    assert.ok(got.shop.error.length <= 220, label);
  }
}));

test('shopify: a failure after one fulfilment order moved still reports what was moved', () => withAmazon(async () => {
  const k = shopFake({ fos: [{ id: 111, status: 'open' }, { id: 222, status: 'open' }], moveFails: id => (id === '222' ? 'boom' : null) });
  const got = await create(goodOrder(), { routes: routes(k), env: onShop });
  assert.equal(got.ok, true);
  assert.deepEqual(got.shop, { ok: false, error: 'boom', moved: [{ id: 111, status: 'IN_PROGRESS' }] });
}));

test('shopify: a Shopify that never answers stops waiting and the MCF order is still ok', () => withAmazon(async () => {
  const k = shopFake({ hang: true });
  const got = await create(goodOrder(), { routes: routes({ ...k, shopifyTimeoutMs: 20 }), env: onShop });
  assert.equal(got.ok, true);
  assert.equal(got.shop.ok, false);
  assert.match(got.shop.error, /moving the Shopify order to in progress took longer than/);
}));

test('shopify: also after an "already" (a repeat): the step is idempotent and still reported', () => withAmazon(async () => {
  W.onCreate = DUP;
  const k = shopFake({ fos: [] });
  const got = await create(goodOrder(), { routes: routes(k), env: onShop });
  assert.equal(got.already, true);
  assert.equal(got.shop.already, true);
}));

/* ---------- preview ---------- */

test('preview: every speed at once, with the brand\'s login; answers like mcfPreview_ and creates nothing', () => withAmazon(async f => {
  const got = await ask({ mcf: 'preview', order: goodOrder() });
  assert.deepEqual(got, { ok: true, mcfId: 'SHOP-1042', previews: PREVIEW_ROWS });
  const s = W.seen[0];
  assert.deepEqual([s.method, s.path, s.token], ['POST', OUT + '/fulfillmentOrders/preview', 'Atza|spid']);
  assert.deepEqual(s.body.shippingSpeedCategories, ['Standard', 'Expedited', 'Priority']);
  assert.equal(s.body.marketplaceId, 'ATVPDKIKX0DER');
  assert.equal(amazonCalls(f).length, 1);
  assert.ok(!W.seen.some(x => x.path === OUT + '/fulfillmentOrders'));
}));

test('preview: needs no second switch (MCF_CREATE is not looked at): it only reads', () => withAmazon(async () => {
  assert.equal((await ask({ mcf: 'preview', order: goodOrder() }, { env: { MCF_CREATE: 'off' } })).ok, true);
}));

test('preview: bad input is refused before anything is sent', () => withAmazon(async f => {
  const o1 = goodOrder(); o1.brand = '';
  const o2 = goodOrder(); o2.items = [];
  const o3 = goodOrder(); delete o3.no;
  for (const o of [o1, o2, o3]) assert.equal((await ask({ mcf: 'preview', order: o })).ok, false);
  assert.equal((await ask({ mcf: 'preview' })).error, 'No order was sent.');
  assert.equal(gatewaysBuilt, 0);
  assert.equal(f.calls.length, 0);
}));

test('preview: an Amazon refusal is an error; an answer with no payload is refused, not shown as "no option"; 429 is "try again later"', () => withAmazon(async () => {
  W.onPreview = () => json({ errors: [{ code: 'InvalidInput', message: 'bad ' + 'y'.repeat(600) }] }, 400);
  const bad = await ask({ mcf: 'preview', order: goodOrder() });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /^outbound\.getFulfillmentPreview 400/);
  assert.ok(bad.error.length <= 300);
  W.onPreview = () => json({});
  const none = await ask({ mcf: 'preview', order: goodOrder() });
  assert.equal(none.ok, false);
  assert.match(none.error, /nothing readable/);
  W.onPreview = () => json({ payload: { fulfillmentPreviews: 'x' } });
  assert.match((await ask({ mcf: 'preview', order: goodOrder() })).error, /not a list/);
  W.onPreview = () => json({ payload: { fulfillmentPreviews: [{ shippingSpeedCategory: 'Standard', estimatedFees: [{ amount: { value: 'abc' } }] }] } });
  assert.match((await ask({ mcf: 'preview', order: goodOrder() })).error, /fee that is not a number/);
  W.onPreview = () => json({ payload: {} });
  assert.deepEqual(await ask({ mcf: 'preview', order: goodOrder() }), { ok: true, mcfId: 'SHOP-1042', previews: [] });
  W.onPreview = retry120;
  const t = await ask({ mcf: 'preview', order: goodOrder() });
  assert.equal(t.ok, false); assert.equal(t.throttled, true); assert.match(t.error, /429/);
}));

/* ---------- status ---------- */

const ORDER_PAYLOAD = {
  fulfillmentOrder: { sellerFulfillmentOrderId: 'SHOP-1042', displayableOrderId: '#1042', receivedDate: '2026-12-10T08:00:00Z', fulfillmentOrderStatus: 'COMPLETE', shippingSpeedCategory: 'Standard' },
  fulfillmentShipments: [
    { shippingDate: '2026-12-12T00:00:00Z', fulfillmentShipmentPackage: [{ packageNumber: 7001, carrierCode: 'UPS', trackingNumber: ' 1Z999 ', estimatedArrivalDate: '2026-12-16T00:00:00Z' }] },
    { shippingDate: '2026-12-11T00:00:00Z', fulfillmentShipmentPackage: [{ packageNumber: 7002, carrierCode: 'USPS', trackingNumber: '94001' }, { packageNumber: 7001, trackingNumber: '1Z999' }] },
  ],
};

test('status: the order\'s status, its tracking numbers (each once), the first carrier and the earliest ship day', () => withAmazon(async () => {
  W.orders['SHOP-1042'] = ORDER_PAYLOAD;
  const got = await ask({ mcf: 'status', mcfId: 'SHOP-1042', brand: 'SP' });
  assert.deepEqual(got, { ok: true, mcfId: 'SHOP-1042', status: 'COMPLETE', trk: ['1Z999', '94001'], trkCo: 'UPS', shippedAt: '2026-12-11' });
  assert.equal(W.seen[0].path, OUT + '/fulfillmentOrders/SHOP-1042');
  assert.equal(W.seen[0].token, 'Atza|spid');
}));

test('status: an unknown order, a missing or odd id or brand, and an answer without the order are errors; none is an empty status', () => withAmazon(async f => {
  const e1 = await ask({ mcf: 'status', mcfId: 'SHOP-9', brand: 'SP' });
  assert.equal(e1.ok, false);
  assert.match(e1.error, /^outbound\.getFulfillmentOrder 404/);
  W.orders['SHOP-2'] = { fulfillmentShipments: [] };
  assert.match((await ask({ mcf: 'status', mcfId: 'SHOP-2', brand: 'SP' })).error, /without the order itself/);
  const before = f.calls.length;
  for (const id of ['', '   ', '../x', 'a/b', 'a?b=1', 'a%2Fb', 'x'.repeat(65), 'a\nb', undefined, { a: 1 }, ['x']]) {
    assert.equal((await ask({ mcf: 'status', mcfId: id, brand: 'SP' })).ok, false, JSON.stringify(id));
  }
  for (const b of ['', 'XX', undefined, 5]) assert.match((await ask({ mcf: 'status', mcfId: 'SHOP-1', brand: b })).error, /brand must be SP or CPC/);
  assert.equal(f.calls.length, before);
}));

test('status: the id is put in the address safely (encoded), and CPC uses the CPC login', () => withAmazon(async () => {
  W.orders['Stella Ann'] = ORDER_PAYLOAD;
  const got = await ask({ mcf: 'status', mcfId: 'Stella Ann', brand: 'cpc' });
  assert.equal(got.ok, true);
  assert.equal(W.seen[0].path, OUT + '/fulfillmentOrders/Stella%20Ann');
  assert.equal(W.seen[0].token, 'Atza|cpcid');
}));

test('status: 429 is "try again later", never a saved empty status', () => withAmazon(async () => {
  W.onOrder = () => retry120();
  const got = await ask({ mcf: 'status', mcfId: 'SHOP-1', brand: 'SP' });
  assert.deepEqual([got.ok, got.throttled, got.status], [false, true, undefined]);
}));

/* ---------- recent ---------- */

const O = (id: string, no: string, st: string, at: string) => ({ sellerFulfillmentOrderId: id, displayableOrderId: no, fulfillmentOrderStatus: st, receivedDate: at + 'T10:00:00Z' });

test('recent: both brands, last 30 days, newest first within a brand, answers like mcfRecent_', () => withAmazon(async () => {
  W.pages[''] = { orders: [O('SHOP-1', '#1', 'RECEIVED', '2026-12-01'), O('SHOP-3', '#3', 'COMPLETE', '2026-12-09')] };
  const now = Date.UTC(2026, 11, 14, 6, 0, 0);
  const got = await ask({ mcf: 'recent' }, { now: () => now });
  assert.deepEqual(got, {
    ok: true, at: '2026-12-14T06:00:00.000Z', days: 30,
    orders: [
      { id: 'SHOP-3', no: '#3', st: 'COMPLETE', at: '2026-12-09', brand: 'SP' }, { id: 'SHOP-1', no: '#1', st: 'RECEIVED', at: '2026-12-01', brand: 'SP' },
      { id: 'SHOP-3', no: '#3', st: 'COMPLETE', at: '2026-12-09', brand: 'CPC' }, { id: 'SHOP-1', no: '#1', st: 'RECEIVED', at: '2026-12-01', brand: 'CPC' },
    ],
  });
  assert.deepEqual(W.seen.map(s => s.token), ['Atza|spid', 'Atza|cpcid']);
  assert.match(W.seen[0].query, /queryStartDate=2026-11-14T06%3A00%3A00\.000Z/);
}));

test('recent: pages are followed; a copy is shared for 20 minutes; a failure is never kept', () => withAmazon(async () => {
  W.pages[''] = { orders: [O('A', 'a', 'RECEIVED', '2026-12-01')], next: 'T1' };
  W.pages['T1'] = { orders: [O('B', 'b', 'RECEIVED', '2026-12-02')] };
  let t = Date.UTC(2026, 11, 14);
  const rs = routes();
  const first = await ask({ mcf: 'recent' }, { routes: rs, now: () => t });
  assert.deepEqual(first.orders.filter((x: any) => x.brand === 'SP').map((x: any) => x.id), ['B', 'A']);
  const n = W.seen.length;
  assert.equal(n, 4);                                                        // two pages per brand
  t += 19 * 60_000;
  assert.deepEqual(await ask({ mcf: 'recent' }, { routes: rs, now: () => t }), first);
  assert.equal(W.seen.length, n);                                            // the shared copy: Amazon is not asked
  t += 2 * 60_000;
  await ask({ mcf: 'recent' }, { routes: rs, now: () => t });
  assert.equal(W.seen.length, 2 * n);                                        // past 20 minutes: asked again
  W.onList = () => new Response('down', { status: 500 });
  t += 30 * 60_000;
  const bad = await ask({ mcf: 'recent' }, { routes: rs, now: () => t });
  assert.equal(bad.ok, false);
  W.onList = undefined;
  assert.equal((await ask({ mcf: 'recent' }, { routes: rs, now: () => t })).ok, true);   // the failure was not cached
}));

test('recent: concurrent screens share one read', () => withAmazon(async () => {
  W.pages[''] = { orders: [O('A', 'a', 'RECEIVED', '2026-12-01')] };
  const rs = routes();
  const [a, b, c] = await Promise.all([1, 2, 3].map(() => ask({ mcf: 'recent' }, { routes: rs })));
  assert.deepEqual(a, b); assert.deepEqual(b, c);
  assert.equal(W.seen.length, 2);                                            // one read per brand, not three
}));

test('recent: one brand failing or a list too long to read whole is an error, never a half list; 429 is "try again later"', () => withAmazon(async () => {
  let n = 0;
  W.onList = () => (++n === 2 ? json({ errors: [{ code: 'Boom' }] }, 400) : json({ payload: { fulfillmentOrders: [O('A', 'a', 'RECEIVED', '2026-12-01')] } }));
  const half = await ask({ mcf: 'recent' });
  assert.equal(half.ok, false);
  assert.equal(half.orders, undefined);
  W.onList = () => json({ payload: { fulfillmentOrders: [O('A', 'a', 'RECEIVED', '2026-12-01')], nextToken: 'again' } });
  const endless = await ask({ mcf: 'recent' });
  assert.equal(endless.ok, false);
  assert.match(endless.error, /longer than 60 pages/);
  W.onList = () => json({ payload: 'x' });
  assert.match((await ask({ mcf: 'recent' })).error, /nothing readable/);
  W.onList = retry120;
  const t = await ask({ mcf: 'recent' });
  assert.deepEqual([t.ok, t.throttled], [false, true]);
}));

/* ---------- track ---------- */

const TRACK_PAYLOAD = {
  fulfillmentOrder: { sellerFulfillmentOrderId: 'SHOP-1042', displayableOrderId: '#1042', receivedDate: '2026-12-10T08:00:00Z', fulfillmentOrderStatus: 'COMPLETE', shippingSpeedCategory: 'Expedited' },
  fulfillmentShipments: [{ shippingDate: '2026-12-12T00:00:00Z', fulfillmentShipmentPackage: [{ packageNumber: 7001, carrierCode: 'UPS', trackingNumber: '1Z999', estimatedArrivalDate: '2026-12-16T00:00:00Z' }] }],
};
const TRACKING = {
  trackingNumber: '1Z999', carrierCode: 'UPS', currentStatus: 'DELIVERED', currentStatusDescription: 'Delivered', signedForBy: 'A LEE', customerTrackingLink: 'https://t.example/1Z999',
  estimatedArrivalDate: '2026-12-15T00:00:00Z',
  trackingEvents: [
    { eventDate: '2026-12-13T09:00:00Z', eventCode: 'EVENT_301', eventDescription: 'Shipped', eventAddress: { city: 'Reno', state: 'NV', country: 'US' } },
    { eventDate: '2026-12-15T11:00:00Z', eventCode: 'EVENT_304', eventAddress: { city: 'Town', state: 'NY', country: 'US' } },
  ],
};

test('track: found by its exact id, every parcel with its tracking, newest scan first', () => withAmazon(async () => {
  W.orders['SHOP-1042'] = TRACK_PAYLOAD; W.tracking['7001'] = TRACKING;
  const got = await ask({ mcf: 'track', mcfId: 'SHOP-1042', brand: 'SP' });
  assert.deepEqual(got, {
    ok: true, mcfId: 'SHOP-1042', brand: 'SP', status: 'COMPLETE', received: '2026-12-10', speed: 'Expedited', shown: '#1042',
    packages: [{
      pkg: 7001, trk: '1Z999', carrier: 'UPS', shipDate: '2026-12-12', eta: '2026-12-15', state: 'DELIVERED', stateText: 'Delivered', signedBy: 'A LEE', link: 'https://t.example/1Z999',
      deliveredAt: '2026-12-15T11:00:00Z',
      last: { at: '2026-12-15T11:00:00Z', where: 'Town, NY, US', code: 'EVENT_304', what: 'EVENT_304' },
      events: [
        { at: '2026-12-15T11:00:00Z', where: 'Town, NY, US', code: 'EVENT_304', what: 'EVENT_304' },
        { at: '2026-12-13T09:00:00Z', where: 'Reno, NV, US', code: 'EVENT_301', what: 'Shipped' },
      ],
    }],
  });
  assert.equal(W.seen.filter(s => s.path === OUT + '/fulfillmentOrders/SHOP-1042').length, 1);       // the order is asked once, not twice
  assert.equal(W.seen.find(s => s.path === OUT + '/tracking')!.query, '?packageNumber=7001');
}));

test('track: the order number alone finds it (as Sellora makes the id), or the 14-day list does; unknown is "No MCF order"', () => withAmazon(async () => {
  W.orders['SHOP-RBP8633'] = TRACK_PAYLOAD; W.tracking['7001'] = TRACKING;
  const viaId = await ask({ mcf: 'track', mcfId: '#rbp-8633', brand: 'SP' });
  assert.equal(viaId.ok, true);
  assert.equal(viaId.mcfId, 'SHOP-RBP8633');
  W.pages[''] = { orders: [{ sellerFulfillmentOrderId: 'Odd Id 5', displayableOrderId: 'ETSY-5', receivedDate: '2026-12-10T00:00:00Z' }] };
  W.orders['Odd Id 5'] = TRACK_PAYLOAD;
  const viaList = await ask({ mcf: 'track', mcfId: 'etsy5', brand: 'SP' });
  assert.equal(viaList.ok, true);
  assert.equal(viaList.mcfId, 'Odd Id 5');
  const none = await ask({ mcf: 'track', mcfId: 'NOPE-1', brand: 'SP' });
  assert.equal(none.ok, false);
  assert.match(none.error, /^No MCF order "NOPE-1" in SP \(tried NOPE-1, SHOP-NOPE1 and the last 14 days\)/);
  const q = W.seen.filter(s => s.path === OUT + '/fulfillmentOrders' && s.method === 'GET').pop()!.query;
  assert.match(q, /queryStartDate=/);
}));

test('track: an empty id, an id that is not an id, a bad brand: refused, nothing sent', () => withAmazon(async f => {
  assert.match((await ask({ mcf: 'track', brand: 'SP' })).error, /Give the MCF order id/);
  assert.match((await ask({ mcf: 'track', mcfId: '  ', brand: 'SP' })).error, /Give the MCF order id/);
  for (const id of ['../x', 'a/b', 'a?b', 'a%20b', 'x'.repeat(65), { a: 1 }]) assert.equal((await ask({ mcf: 'track', mcfId: id, brand: 'SP' })).ok, false);
  assert.match((await ask({ mcf: 'track', mcfId: 'SHOP-1', brand: 'ZZ' })).error, /brand must be SP or CPC/);
  assert.equal(f.calls.length, 0);
}));

test('track: a key with nothing in it matches nothing (the .gs matched the first order of the list)', () => withAmazon(async () => {
  W.pages[''] = { orders: [O('SHOP-1', '#1', 'RECEIVED', '2026-12-10')] };
  const got = await ask({ mcf: 'track', mcfId: '&&', brand: 'SP' });
  assert.equal(got.ok, false);
  assert.match(got.error, /^No MCF order/);
}));

test('track: an id with & in it, found in the list, is tried once more with only its spaces encoded, as the .gs did', () => withAmazon(async () => {
  W.pages[''] = { orders: [{ sellerFulfillmentOrderId: 'Stella & Meredy5', displayableOrderId: 'X', receivedDate: '2026-12-10T00:00:00Z' }] };
  W.onOrder = id => (id === 'Stella & Meredy5' ? json({ errors: [{ code: 'InvalidInput' }] }, 400) : null);
  const got = await ask({ mcf: 'track', mcfId: 'meredy5', brand: 'SP' });
  assert.equal(got.ok, false);
  assert.match(got.error, /will not look up this id/);
  assert.ok(W.seen.some(s => s.path === OUT + '/fulfillmentOrders/Stella%20&%20Meredy5'));     // the second try, the spaces as %20, & as it is
  // Amazon takes the second form: the first (encoded) try is refused 400, the second answers
  W.seen = [];
  W.onOrder = id => (id === 'Stella & Meredy5' ? (W.seen[W.seen.length - 1].path.includes('%26') ? json({ errors: [{ code: 'InvalidInput' }] }, 400) : json({ payload: TRACK_PAYLOAD })) : null);
  W.tracking['7001'] = TRACKING;
  const ok = await ask({ mcf: 'track', mcfId: 'meredy5', brand: 'SP' });
  assert.equal(ok.ok, true);
  assert.equal(ok.mcfId, 'Stella & Meredy5');
}));

test('track: a parcel whose tracking cannot be read keeps its row with the error; the order is still answered', () => withAmazon(async () => {
  W.orders['SHOP-1042'] = { ...TRACK_PAYLOAD, fulfillmentShipments: [{ shippingDate: '2026-12-12', fulfillmentShipmentPackage: [{ packageNumber: 7001, trackingNumber: 'T1' }, { packageNumber: 7002 }, { packageNumber: 'a/b' }] }] };
  W.tracking['7001'] = TRACKING;
  W.onTrack = n => (n === '7002' ? json({ errors: [{ code: 'NotFound', message: 'z'.repeat(500) }] }, 404) : null);
  const got = await ask({ mcf: 'track', mcfId: 'SHOP-1042', brand: 'SP' });
  assert.equal(got.ok, true);
  assert.equal(got.packages.length, 3);
  assert.equal(got.packages[0].state, 'DELIVERED');
  assert.match(got.packages[1].error, /^outbound\.getPackageTrackingDetails 404/);
  assert.ok(got.packages[1].error.length <= 300);
  assert.match(got.packages[2].error, /not one that can be looked up/);
  assert.ok(!W.seen.some(s => s.query.includes('a%2Fb')));                                       // that number was never sent
}));

test('track: a 429 on a parcel is "try again later" for the whole answer (it is not swallowed into "tracking failed")', () => withAmazon(async () => {
  W.orders['SHOP-1042'] = TRACK_PAYLOAD;
  W.onTrack = () => retry120();
  const got = await ask({ mcf: 'track', mcfId: 'SHOP-1042', brand: 'SP' });
  assert.deepEqual([got.ok, got.throttled, got.packages], [false, true, undefined]);
}));

test('track: an order with no parcel yet answers an empty parcel list', () => withAmazon(async () => {
  W.orders['SHOP-7'] = { fulfillmentOrder: { fulfillmentOrderStatus: 'RECEIVED', receivedDate: '2026-12-14T00:00:00Z' } };
  const got = await ask({ mcf: 'track', mcfId: 'SHOP-7', brand: 'SP' });
  assert.deepEqual(got, { ok: true, mcfId: 'SHOP-7', brand: 'SP', status: 'RECEIVED', received: '2026-12-14', speed: '', shown: '', packages: [] });
}));

/* ---------- every call is one the gateway knows, with the right switches ---------- */

test('every Amazon call uses dataset "mcf" and job "route:mcf", and a call kind that is in the limits table', async () => {
  const gw = new FakeGw((s: Sent) => {
    if (s.op === 'outbound.getFulfillmentPreview') return { payload: PREVIEW };
    if (s.op === 'outbound.createFulfillmentOrder') return {};
    if (s.op === 'outbound.listAllFulfillmentOrders') return { payload: { fulfillmentOrders: [O('SHOP-1', '#1', 'RECEIVED', '2026-12-10')] } };
    if (s.op === 'outbound.getFulfillmentOrder') return { payload: TRACK_PAYLOAD };
    if (s.op === 'outbound.getPackageTrackingDetails') return { payload: TRACKING };
    throw new Error('unexpected ' + s.op);
  });
  const g = async () => gw.asGateway();
  await ask({ mcf: 'preview', order: goodOrder() }, { gateway: g });
  await create(goodOrder(), { gateway: g });
  await ask({ mcf: 'status', mcfId: 'SHOP-1042', brand: 'SP' }, { gateway: g });
  await ask({ mcf: 'recent' }, { gateway: g });
  await ask({ mcf: 'track', mcfId: 'SHOP-1042', brand: 'SP' }, { gateway: g });
  assert.deepEqual([...new Set(gw.sent.map(s => s.op))].sort(), [
    'outbound.createFulfillmentOrder', 'outbound.getFulfillmentOrder', 'outbound.getFulfillmentPreview', 'outbound.getPackageTrackingDetails', 'outbound.listAllFulfillmentOrders',
  ]);
  for (const s of gw.sent) { assert.ok(Object.hasOwn(OPS, s.op), s.op); assert.deepEqual(s.ctx, { dataset: 'mcf', job: 'route:mcf' }); }
  assert.ok(gw.flushes >= 5);                                                // counts always reach the call log
});

test('create through a fake gateway that does not own the dataset: refused, and nothing recorded as sent', async () => {
  const gw = new FakeGw(() => ({}));
  gw.owned = false;
  const got = await create(goodOrder(), { gateway: async () => gw.asGateway() });
  assert.deepEqual([got.ok, got.blocked, gw.sent.length, gw.refused], [false, 'owner', 0, 1]);
});

test('ThrottledError from the gateway is the "try again later" answer on every route', async () => {
  const gw = new FakeGw(() => { throw new ThrottledError('outbound.x', 7000, 'amazon'); });
  const g = async () => gw.asGateway();
  for (const b of [{ mcf: 'preview', order: goodOrder() }, { mcf: 'create', order: goodOrder() }, { mcf: 'status', mcfId: 'SHOP-1', brand: 'SP' }, { mcf: 'recent' }, { mcf: 'track', mcfId: 'SHOP-1', brand: 'SP' }]) {
    const got = await ask(b, { gateway: g, env: ON });
    assert.deepEqual([got.ok, got.throttled, got.retryAfterMs], [false, true, 7000], String(b.mcf));
    assert.match(got.error, /throttled/);
  }
});
