process.env.TZ = 'Asia/Kolkata';

/* PROOF that the TypeScript MCF routes do what Pricing-API/Mcf.gs and McfTrack.gs do: the REAL .gs (mcfIdOf_, mcfBody_, mcfPreview_, mcfCreate_,
 * mcfStatus_, mcfMarkShopInProgress_ / shopifyMarkInProgress_, mcfTrack_ with mcfFindId_ / mcfExists_ / mcfTrackById_, mcfRecent_; from SpApi.gs
 * prop_, marketplaceId_; setBrand_ and setShopBrand_ cut out of Code.gs and Shopify.gs) runs in a node:vm with only Apps Script's services
 * replaced (sp_ = a canned Amazon, shopifyGet_ / shopifyGql_ = a canned Shopify, CacheService, Utilities, the clock). The same canned Amazon sits
 * behind the TypeScript route (a fake gateway), and on fixed AND random orders and Amazon answers:
 *   - the requests sent (method, path with its query, JSON body) are identical, call for call (preview, create, status, recent);
 *   - the answers are identical (track asks Amazon once less, so only its answers are compared).
 * Then the places where the TypeScript deliberately REFUSES what the .gs let through are shown on both sides: the .gs accepts, the TypeScript says no. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { gsPath, haveGs, rng, plainJson, type Rng } from './support-shopify.ts';
import { AmazonError, ThrottledError } from '../src/lib/gateway.ts';
import { createShopifyClient } from '../src/lib/shopify.ts';
import { createShopifyProgress, REPORT_PROGRESS_QUERY } from '../src/lib/shopify-gql.ts';
import { makeMcfRoutes, mcfBody, mcfIdOf } from '../src/routes/mcf.ts';
import { FakeGw, post, type Sent } from './support-mcf.ts';
import { envFrom } from './fakes.ts';

const GS = haveGs('Mcf.gs', 'McfTrack.gs', 'SpApi.gs', 'Code.gs', 'Shopify.gs');
const skip = GS ? false : 'the Pricing-API .gs files are not next to Backend/';

/* ---------- a canned Amazon, the same for both sides ---------- */

interface AmzReply { status: number; json: any }
type Amazon = (method: string, pathQuery: string, body: any) => AmzReply;
interface Logged { method: string; pathQuery: string; body: any }

interface Amz {
  preview?: any;
  createStatus?: number; createJson?: any;
  orders: Record<string, any>;
  pages: Record<string, { orders: any[]; next?: string }>;
  tracking: Record<string, any>;
}
const OUT = '/fba/outbound/2020-07-01';
function amazonOf(st: Amz): Amazon {
  const nf = (): AmzReply => ({ status: 404, json: { errors: [{ code: 'NotFound', message: 'no such thing' }] } });
  return (method, pq, body) => {
    void body;
    if (!pq.startsWith(OUT)) return nf();
    const [pathPart, query = ''] = pq.slice(OUT.length).split('?');
    const q = new URLSearchParams(query);
    if (method === 'POST' && pathPart === '/fulfillmentOrders/preview') return { status: 200, json: { payload: st.preview } };
    if (method === 'POST' && pathPart === '/fulfillmentOrders') return { status: st.createStatus || 200, json: st.createJson || {} };
    if (method === 'GET' && pathPart === '/fulfillmentOrders') {
      const pg = st.pages[q.get('nextToken') || ''];
      return pg ? { status: 200, json: { payload: { fulfillmentOrders: pg.orders, ...(pg.next ? { nextToken: pg.next } : {}) } } } : nf();
    }
    const one = /^\/fulfillmentOrders\/(.+)$/.exec(pathPart);
    if (method === 'GET' && one) { const id = decodeURIComponent(one[1]); return st.orders[id] ? { status: 200, json: { payload: st.orders[id] } } : nf(); }
    if (method === 'GET' && pathPart === '/tracking') { const t = st.tracking[q.get('packageNumber') || '']; return t ? { status: 200, json: { payload: t } } : nf(); }
    return nf();
  };
}
const emptyAmz = (): Amz => ({ orders: {}, pages: { '': { orders: [] } }, tracking: {} });

/* ---------- the REAL .gs in a vm ---------- */

interface ShopStub { get: (path: string) => any; gql: (q: string, vars: { id: string }) => any }

function gsWorld(o: { amazon: Amazon; ms: number; props?: Record<string, string>; shop?: ShopStub }) {
  const props = o.props || {};
  const log: Logged[] = [];
  const gql: { q: string; id: string }[] = [];
  class Pinned extends Date {
    constructor(...a: any[]) { if (a.length === 0) super(o.ms); else super(...(a as [number])); }
    static now() { return o.ms; }
  }
  const g: any = {
    Date: Pinned, ACTIVE_PREFIX: 'SP',
    Logger: { log() { /* quiet */ } }, Utilities: { sleep() { /* no waiting */ } },
    CacheService: { getScriptCache: () => ({ get: () => null, put() { /* none */ }, remove() { /* none */ } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => props[k] ?? null }) },
    UrlFetchApp: { fetch() { throw new Error('the real .gs must not reach the network in this test'); } },
    shopifyGet_: (p: string) => (o.shop ? o.shop.get(p) : (() => { throw new Error('no Shopify in this scenario'); })()),
  };
  g.__sp = (path: string, method: string | undefined, payload: unknown) => {
    const m = String(method || 'get').toUpperCase();
    const body = payload === undefined ? undefined : JSON.parse(JSON.stringify(payload));
    log.push({ method: m, pathQuery: path, body });
    const r = o.amazon(m, path, body);
    if (r.status >= 300) throw new Error('SP-API ' + r.status + ' on ' + path + ' :: ' + JSON.stringify(r.json));
    return JSON.parse(JSON.stringify(r.json));
  };
  g.__gql = (q: string, vars: { id: string }) => {
    gql.push({ q, id: vars.id });
    if (!o.shop) throw new Error('no Shopify in this scenario');
    return o.shop.gql(q, vars);
  };
  const ctx = vm.createContext(g);
  const load = (f: string) => vm.runInContext(readFileSync(gsPath(f), 'utf8'), ctx, { filename: f });
  load('SpApi.gs'); load('Mcf.gs'); load('McfTrack.gs');
  // the two one-line brand switches, cut out of the files they live in
  const cut = (file: string, re: RegExp) => { const m = re.exec(readFileSync(gsPath(file), 'utf8')); if (!m) throw new Error('could not find ' + re + ' in ' + file); return m[0]; };
  vm.runInContext(cut('Code.gs', /function setBrand_\(b\) \{[\s\S]*?\n\}/), ctx);
  vm.runInContext('var SHOP_PREFIX = "";' + cut('Shopify.gs', /function setShopBrand_\(b\) \{[\s\S]*?\n\}/), ctx);
  vm.runInContext('sp_ = __sp; shopifyGql_ = __gql;', ctx);                  // only the services are replaced
  const run = (code: string, args: Record<string, unknown> = {}) => { Object.assign(g, args); return vm.runInContext(code, ctx); };
  return { log, gql, run, ctx, g };
}

/* ---------- the TypeScript side, behind a fake gateway fed by the same canned Amazon ---------- */

async function mine(body: Record<string, unknown>, amazon: Amazon, o: { ms: number; env?: Record<string, string>; deps?: Parameters<typeof makeMcfRoutes>[0] }) {
  const sent: Logged[] = [];
  const gw = new FakeGw((s: Sent) => {
    sent.push({ method: s.method, pathQuery: s.pathQuery, body: s.body });
    const r = amazon(s.method, s.pathQuery, s.body);
    if (r.status === 429) throw new ThrottledError(s.op, 9000, 'amazon');
    if (r.status >= 300) throw new AmazonError(s.op, r.status, JSON.stringify(r.json));
    return JSON.parse(JSON.stringify(r.json));
  });
  const answer = await post(body, { routes: makeMcfRoutes(o.deps), env: o.env, gateway: async () => gw.asGateway(), now: () => o.ms });
  return { answer, sent };
}

/* ---------- random material ---------- */

const ALPHA = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const TEXT = ALPHA + '  -.,#/&\'éñß';
const str = (r: Rng, pool: string, min: number, max: number) => Array.from({ length: min + r.int(max - min + 1) }, () => pool[r.int(pool.length)]).join('');
const word = (r: Rng, min: number, max: number) => ALPHA[r.int(ALPHA.length)] + str(r, TEXT, Math.max(0, min - 1), max - 1);   // starts with a letter or digit, never blank
const day = (r: Rng) => `2026-${String(1 + r.int(12)).padStart(2, '0')}-${String(1 + r.int(28)).padStart(2, '0')}`;
const iso = (r: Rng) => day(r) + `T${String(r.int(24)).padStart(2, '0')}:${String(r.int(60)).padStart(2, '0')}:00Z`;
const maybe = <T,>(r: Rng, p: number, v: () => T): T | undefined => (r.chance(p) ? v() : undefined);

/** An order every rule of the TypeScript accepts, with everything the .gs cut or defaulted: long text, blanks, padded SKUs, dropped lines. */
function rndOrder(r: Rng): any {
  const ship: any = {
    name: r.pick([undefined, '', 'Ann Lee', word(r, 1, 80), 'Zoë Ñandú']), a1: word(r, 1, 90), a2: r.pick([undefined, '', null, word(r, 1, 80)]),
    city: word(r, 1, 70), state: r.pick([undefined, '', 'NY', str(r, ALPHA, 1, 170)]), zip: r.pick([undefined, '', '10001', 12345, str(r, ALPHA, 18, 30)]),
    country: r.pick(['US', 'us', 'Ca', 'IN', 'gb']), phone: r.pick([undefined, '', null, '555-0100', 5551234, str(r, '0123456789', 15, 30)]),
  };
  const items: any[] = [];
  for (let i = 0, n = 1 + r.int(5); i < n; i++) {
    const good = i === 0 || r.chance(0.7);                                   // the first line is always shippable: an order with none is a refusal tested apart
    items.push({
      sku: good ? r.pick([' pad-' + i + ' ', 'SKU-' + word(r, 2, 20), 1000 + i]) : r.pick(['', undefined, null, 'DROP-' + i]),
      qty: good ? r.pick([1, 2, 3, '4', 10, ' 7 ']) : r.pick([0, '0', '', null, undefined, 'abc', -1, false]),
    });
  }
  return {
    // (the TypeScript also trims the number shown to the customer; the .gs sent it padded: not generated here, see the report)
    no: r.pick(['#' + (1000 + r.int(9000)), 'RBP' + r.int(99999), 'ab-' + r.int(999), 4000 + r.int(900), 'REPL-' + r.int(99)]),
    id: r.pick(['601' + r.int(99999999), 'IMP-' + r.int(999), '', undefined]),
    at: r.pick([undefined, '', day(r)]), brand: r.pick(['SP', 'CPC']), shop: r.pick([undefined, '', 'CPC']), speed: r.pick(['Standard', 'Expedited', 'Priority', undefined, '']),
    comment: r.pick([undefined, '', 'Enjoy!', str(r, TEXT, 1, 1300)]), ship, items,
  };
}

const MS = Date.UTC(2026, 11, 14, 6, 0, 0);
const N = 160;
const gsThrows = (f: () => unknown): string | null => { try { f(); return null; } catch (e) { return String((e as Error).message); } };

/* ---------- ids and the body ---------- */

test('mcfIdOf: the same id as mcfIdOf_ for fixed and random order numbers', { skip }, () => {
  const w = gsWorld({ amazon: amazonOf(emptyAmz()), ms: MS });
  const same = (x: unknown) => assert.equal(mcfIdOf(x), w.run('mcfIdOf_(__x)', { __x: x }), JSON.stringify(x));
  for (const x of ['#1042', '1042', ' #1042 ', 'rbp8633', 'RBP-8633', 'SHOP-1042', 'a b&c/d', 'éñß', '', '   ', '###', 0, null, undefined, 1042, 12.5]) same(x);
  const r = rng(11);
  for (let i = 0; i < 400; i++) same(str(r, TEXT + '#_~!@$%^*()+=[]{}|;:<>?"', 0, 40));
  assert.equal(mcfIdOf('#1042'), 'SHOP-1042');
});

test('mcfBody: the same address and items as mcfBody_ (cut lengths, defaults, padded and dropped lines), and the same two refusals', { skip }, () => {
  const w = gsWorld({ amazon: amazonOf(emptyAmz()), ms: MS });
  const r = rng(21);
  const check = (o: any, label: string) => {
    const old = (() => { try { return { ok: plainJson(w.run('mcfBody_(__o)', { __o: JSON.parse(JSON.stringify(o)) })) }; } catch (e) { return { err: String((e as Error).message) }; } })();
    const now = (() => { try { return { ok: plainJson(mcfBody(JSON.parse(JSON.stringify(o)))) }; } catch (e) { return { err: String((e as Error).message) }; } })();
    assert.deepEqual(now, old, label);
  };
  for (let i = 0; i < N; i++) check(rndOrder(r), 'random ' + i);
  const o = rndOrder(rng(5));
  const noAddr = { ...o, ship: { ...o.ship, a1: '' } };
  const noCity = { ...o, ship: { ...o.ship, city: undefined } };
  const noLines = { ...o, items: [{ sku: 'A', qty: 0 }, { sku: '', qty: 2 }] };
  for (const [bad, label] of [[noAddr, 'a1'], [noCity, 'city'], [{ ...o, ship: undefined }, 'ship'], [noLines, 'lines'], [{ ...o, items: undefined }, 'items']] as const) check(bad, label);
  assert.equal(gsThrows(() => w.run('mcfBody_(__o)', { __o: noAddr })), 'The order has no usable shipping address.');
  assert.equal(gsThrows(() => w.run('mcfBody_(__o)', { __o: noLines })), 'No line has a SKU Amazon could ship.');
});

/* ---------- preview ---------- */

function rndPreview(r: Rng): any {
  const previews: any[] = [];
  for (let i = 0, n = r.int(5); i < n; i++) {
    previews.push({
      shippingSpeedCategory: r.pick(['Standard', 'Expedited', 'Priority', undefined]), isFulfillable: r.pick([true, false, undefined]),
      estimatedFees: maybe(r, 0.8, () => Array.from({ length: r.int(4) }, () => r.pick([
        { name: 'F', amount: { currencyCode: r.pick(['USD', 'INR']), value: r.pick(['1.10', '0.333', '2', '', 7, 0.005, '12.345']) } }, { name: 'NoAmount' }]))),
      estimatedShippingWeight: maybe(r, 0.7, () => ({ unit: 'LB', value: r.pick(['1.2', 0, 3, undefined]) })),
      fulfillmentPreviewShipments: maybe(r, 0.8, () => Array.from({ length: r.int(4) }, () => r.pick([{ latestArrivalDate: iso(r) }, {}, { latestArrivalDate: '' }]))),
      unfulfillablePreviewItems: maybe(r, 0.4, () => Array.from({ length: 1 + r.int(2) }, (_, k) => ({ sellerSku: 'S' + k, itemUnfulfillableReasons: maybe(r, 0.8, () => Array.from({ length: r.int(3) }, (_, j) => 'Why' + j)) }))),
    });
  }
  return { fulfillmentPreviews: r.chance(0.9) ? previews : undefined };
}

test('preview: the same request and the same answer as mcfPreview_ on random orders and random Amazon previews', { skip }, async () => {
  const r = rng(31);
  for (let i = 0; i < N; i++) {
    const st = emptyAmz(); st.preview = rndPreview(r);
    const order = rndOrder(r);
    const w = gsWorld({ amazon: amazonOf(st), ms: MS });
    const old = plainJson(w.run('mcfPreview_(__o)', { __o: JSON.parse(JSON.stringify(order)) }));
    const m = await mine({ mcf: 'preview', order }, amazonOf(st), { ms: MS });
    assert.deepEqual(m.answer, old, 'answer ' + i);
    assert.deepEqual(m.sent.map(x => ({ ...x, body: plainJson(x.body) })), w.log.map(x => ({ ...x, body: plainJson(x.body) })), 'requests ' + i);
  }
});

/* ---------- status ---------- */

function rndShipments(r: Rng): any[] {
  return Array.from({ length: r.int(4) }, () => ({
    shippingDate: r.pick([undefined, iso(r), '']), estimatedArrivalDate: r.pick([undefined, iso(r)]),
    fulfillmentShipmentPackage: maybe(r, 0.9, () => Array.from({ length: r.int(4) }, () => ({
      packageNumber: r.pick([7001, 7002, 7003, undefined, 0]), carrierCode: r.pick(['UPS', 'USPS', '', undefined]),
      trackingNumber: r.pick([' 1Z' + r.int(99) + ' ', '', undefined, 'DUP', '9400' + r.int(9)]), estimatedArrivalDate: r.pick([undefined, iso(r)]),
    }))),
  }));
}

test('status: the same request and the same answer as mcfStatus_ on random orders', { skip }, async () => {
  const r = rng(41);
  for (let i = 0; i < N; i++) {
    const st = emptyAmz();
    const id = 'SHOP-' + (1000 + i);
    st.orders[id] = { fulfillmentOrder: { fulfillmentOrderStatus: r.pick(['COMPLETE', 'RECEIVED', 'CANCELLED', '', undefined]) }, fulfillmentShipments: maybe(r, 0.9, () => rndShipments(r)) };
    const brand = r.pick(['SP', 'CPC']);
    const w = gsWorld({ amazon: amazonOf(st), ms: MS });
    const old = plainJson(w.run('mcfStatus_(__id, __b)', { __id: id, __b: brand }));
    const m = await mine({ mcf: 'status', mcfId: id, brand }, amazonOf(st), { ms: MS });
    assert.deepEqual(m.answer, old, 'answer ' + i);
    assert.deepEqual(m.sent, w.log, 'requests ' + i);
  }
});

/* ---------- recent ---------- */

test('recent: the same requests (paging, the 30-day start) and the same list as mcfRecent_', { skip }, async () => {
  const r = rng(51);
  for (let i = 0; i < 60; i++) {
    const st = emptyAmz();
    const pageCount = 1 + r.int(3);
    for (let p = 0; p < pageCount; p++) {
      st.pages[p === 0 ? '' : 'T' + p] = {
        orders: Array.from({ length: r.int(5) }, (_, k) => ({
          sellerFulfillmentOrderId: r.pick(['SHOP-' + (p * 10 + k), undefined, '']), displayableOrderId: r.pick(['#' + k, undefined, 'RBP' + k]),
          fulfillmentOrderStatus: r.pick(['COMPLETE', 'RECEIVED', 'CANCELLED', undefined]), receivedDate: r.pick([day(r) + 'T10:00:00Z', day(r) + 'T11:00:00Z', undefined, day(r)]),
        })),
        ...(p < pageCount - 1 ? { next: 'T' + (p + 1) } : {}),
      };
    }
    const w = gsWorld({ amazon: amazonOf(st), ms: MS });
    const old = plainJson(w.run('mcfRecent_()'));
    const m = await mine({ mcf: 'recent' }, amazonOf(st), { ms: MS });
    assert.deepEqual(m.answer, old, 'answer ' + i);
    assert.deepEqual(m.sent, w.log, 'requests ' + i);
  }
});

/* ---------- track ---------- */

function rndTracking(r: Rng, num: string): any {
  return {
    trackingNumber: r.pick(['1Z' + num, '', undefined]), carrierCode: r.pick(['UPS', '', undefined]), shipDate: r.pick([undefined, iso(r)]),
    estimatedArrivalDate: r.pick([undefined, iso(r)]), currentStatus: r.pick(['DELIVERED', 'IN_TRANSIT', 'UNDELIVERABLE', '', undefined]),
    currentStatusDescription: r.pick([undefined, 'Delivered to door', '']), signedForBy: r.pick([undefined, 'A LEE']), customerTrackingLink: r.pick([undefined, 'https://t/x']),
    carrierURL: r.pick([undefined, 'https://c/x']),
    trackingEvents: maybe(r, 0.9, () => Array.from({ length: r.int(5) }, () => ({
      eventDate: r.pick([iso(r), '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', undefined]), eventCode: r.pick(['EVENT_301', 'EVENT_304', undefined]),
      eventDescription: r.pick(['Shipped', '', undefined, 'Out for delivery']),
      eventAddress: r.pick([undefined, { city: 'Reno' }, { city: 'Reno', state: 'NV', country: 'US' }, { country: 'US' }]),
    }))),
  };
}

/** Parcels whose tracking could not be read carry the error TEXT of each side (a vm string, an Amazon error): only that they have one is compared. */
const maskErrors = (a: any) => { if (a && Array.isArray(a.packages)) for (const p of a.packages) if (p.error) p.error = true; return a; };

test('track: the same answer as mcfTrack_ however the order is found (exact id, order number, the 14-day list), and the same "not found"', { skip }, async () => {
  const r = rng(61);
  let found = 0, notFound = 0;
  for (let i = 0; i < 120; i++) {
    const st = emptyAmz();
    const n = String(1000 + r.int(9000));
    const shipments = rndShipments(r);
    const payload = { fulfillmentOrder: { sellerFulfillmentOrderId: 'x', displayableOrderId: r.pick(['#' + n, '', undefined]), receivedDate: r.pick([iso(r), undefined]),
      fulfillmentOrderStatus: r.pick(['COMPLETE', 'RECEIVED', undefined]), shippingSpeedCategory: r.pick(['Standard', undefined]) }, fulfillmentShipments: shipments };
    for (const num of ['7001', '7002', '7003', '0']) if (r.chance(0.85)) st.tracking[num] = rndTracking(r, num);
    const kind = r.pick(['id', 'number', 'list', 'none']);
    let asked: string;
    if (kind === 'id') { asked = 'SHOP-' + n; st.orders[asked] = payload; }
    else if (kind === 'number') { asked = r.pick(['#' + n, n, ' #' + n + ' ']).trim(); st.orders['SHOP-' + n] = payload; }
    else if (kind === 'list') {
      asked = 'RBP' + n;
      st.pages[''] = { orders: [{ sellerFulfillmentOrderId: 'OTHER-1', displayableOrderId: '#1', receivedDate: iso(r) }, { sellerFulfillmentOrderId: 'REL-' + n, displayableOrderId: '#rbp-' + n, receivedDate: iso(r) }] };
      st.orders['REL-' + n] = payload;
    } else { asked = r.pick(['NOPE-' + n, 'zz' + n]); st.pages[''] = { orders: [{ sellerFulfillmentOrderId: 'OTHER-1', displayableOrderId: '#1', receivedDate: iso(r) }] }; }
    const brand = r.pick(['SP', 'CPC']);
    const w = gsWorld({ amazon: amazonOf(st), ms: MS });
    const old = maskErrors(plainJson(w.run('mcfTrack_(__id, __b)', { __id: asked, __b: brand })));
    const m = await mine({ mcf: 'track', mcfId: asked, brand }, amazonOf(st), { ms: MS });
    if (old.ok) {
      found++;
      assert.deepEqual(maskErrors(m.answer), old, `${kind} ${i}`);
    } else {
      notFound++;
      assert.equal(m.answer.ok, false);
      // both say the same until the hint: the .gs ends with "Run mcfListTest() ...", the TypeScript has no editor to point at
      const head = (s: string) => s.slice(0, s.indexOf('last 14 days)') + 'last 14 days)'.length);
      assert.equal(head(m.answer.error), head(old.error), `${kind} ${i}`);
    }
  }
  assert.ok(found > 60 && notFound > 10, `found ${found}, not found ${notFound}`);                // the random mix really covered both
});

/* ---------- create ---------- */

const ON = { MCF_CREATE: 'on' };

test('create: the same request body, path and method as mcfCreate_ on random orders; the duplicate guard answers the same; the id is the same', { skip }, async () => {
  const r = rng(71);
  for (let i = 0; i < N; i++) {
    const st = emptyAmz();
    const dup = r.chance(0.25);
    if (dup) { st.createStatus = 400; st.createJson = { errors: [{ code: 'DuplicateRequest', message: 'exists' }] }; }
    const order = rndOrder(r);
    const w = gsWorld({ amazon: amazonOf(st), ms: MS });
    const old = plainJson(w.run('mcfCreate_(__o)', { __o: JSON.parse(JSON.stringify(order)) }));
    const m = await mine({ mcf: 'create', order }, amazonOf(st), { ms: MS, env: ON });
    assert.deepEqual({ ok: m.answer.ok, mcfId: m.answer.mcfId, already: m.answer.already, shopOff: m.answer.shop.off, shopOk: m.answer.shop.ok },
      { ok: old.ok, mcfId: old.mcfId, already: old.already, shopOff: old.shop.off, shopOk: old.shop.ok }, 'answer ' + i);
    assert.equal(old.already, dup);
    assert.deepEqual(m.sent.map(x => ({ ...x, body: plainJson(x.body) })), w.log.map(x => ({ ...x, body: plainJson(x.body) })), 'requests ' + i);
  }
});

test('create: every other Amazon refusal is an error on both sides, and nothing about Shopify is reported', { skip }, async () => {
  const st = emptyAmz(); st.createStatus = 400; st.createJson = { errors: [{ code: 'InvalidRequestException', message: 'SellerSKU is invalid' }] };
  const order = rndOrder(rng(3));
  const w = gsWorld({ amazon: amazonOf(st), ms: MS });
  const err = gsThrows(() => w.run('mcfCreate_(__o)', { __o: JSON.parse(JSON.stringify(order)) }));
  assert.match(err!, /SP-API 400/);
  assert.match(err!, /SellerSKU is invalid/);
  const m = await mine({ mcf: 'create', order }, amazonOf(st), { ms: MS, env: ON });
  assert.equal(m.answer.ok, false);
  assert.match(m.answer.error, /400/);
  assert.match(m.answer.error, /SellerSKU is invalid/);
  assert.equal(m.answer.shop, undefined);
});

/* ---------- the Shopify half ---------- */

interface Scenario { label: string; id: unknown; fos: any[] | 'error' | undefined; moves?: (id: string) => 'ok' | { userError: string } | 'throw' }

const SCENARIOS: Scenario[] = [
  { label: 'imported order', id: 'IMP-12345', fos: [{ id: 1, status: 'open' }] },
  { label: 'repl id', id: 'REPL-9', fos: [{ id: 1, status: 'open' }] },
  { label: 'no id', id: undefined, fos: [{ id: 1, status: 'open' }] },
  { label: 'nothing open', id: '6012345678901', fos: [{ id: 1, status: 'closed' }, { id: 2, status: 'in_progress' }, { id: 3, status: 'scheduled' }] },
  { label: 'no list at all', id: '6012345678901', fos: undefined },
  { label: 'one open', id: '6012345678901', fos: [{ id: 111, status: 'open' }, { id: 112, status: 'closed' }] },
  { label: 'two open, mixed case', id: 6012345678901, fos: [{ id: 111, status: 'OPEN' }, { id: 222, status: 'Open' }] },
  { label: 'a user error on the first', id: '6012345678901', fos: [{ id: 111, status: 'open' }], moves: () => ({ userError: 'Fulfillment order cannot be moved.' }) },
  { label: 'user errors cut at 200', id: '6012345678901', fos: [{ id: 111, status: 'open' }], moves: () => ({ userError: 'u'.repeat(500) }) },
  { label: 'the read fails', id: '6012345678901', fos: 'error' },
];

function shopWorldFor(s: Scenario) {
  const stub: ShopStub = {
    get: () => { if (s.fos === 'error') throw new Error('Shopify 401: token refused ' + 'z'.repeat(300)); return { json: s.fos === undefined ? {} : { fulfillment_orders: s.fos } }; },
    gql: (_q, vars) => {
      const id = vars.id.split('/').pop()!;
      const mv = s.moves ? s.moves(id) : 'ok';
      if (mv === 'throw') throw new Error('Shopify GraphQL: boom');
      if (mv !== 'ok') return { fulfillmentOrderReportProgress: { fulfillmentOrder: null, userErrors: [{ message: mv.userError }] } };
      return { fulfillmentOrderReportProgress: { fulfillmentOrder: { id: vars.id, status: 'IN_PROGRESS' }, userErrors: [] } };
    },
  };
  return stub;
}

/** The TypeScript's Shopify, REAL clients over a fake fetch that answers what the same scenario makes the .gs stubs answer. */
function tsShopify(s: Scenario, stub: ShopStub) {
  const seen: { url: string; query?: string; id?: string }[] = [];
  const f = (async (url: any, init: RequestInit = {}) => {
    const u = String(url);
    if (u.includes('/graphql.json')) {
      const b = JSON.parse(String(init.body));
      seen.push({ url: u, query: b.query, id: b.variables.id });
      const d = stub.gql(b.query, b.variables);
      return new Response(JSON.stringify({ data: d }), { status: 200 });
    }
    seen.push({ url: u });
    try { return new Response(JSON.stringify(stub.get(u)?.json ?? {}), { status: 200 }); }
    catch { return new Response('{"errors":"refused"}', { status: 401 }); }
  }) as typeof fetch;
  const env = envFrom({ SHOPIFY_SP_DOMAIN: 'ridhi.myshopify.com', SHOPIFY_SP_TOKEN: 'shpat_0123456789abcdef', SHOPIFY_INPROGRESS: 'on', MCF_CREATE: 'on' });
  void s;
  return { seen, deps: { shopify: createShopifyClient({ env, fetch: f, sleep: async () => {}, tries: 1 }), progress: createShopifyProgress({ env, fetch: f }) } };
}

test('shopify: the same outcome as mcfMarkShopInProgress_ in every scenario; the same mutation text and the same ids are sent', { skip }, async () => {
  for (const s of SCENARIOS) {
    const stub = shopWorldFor(s);
    const w = gsWorld({ amazon: amazonOf(emptyAmz()), ms: MS, props: { SHOPIFY_INPROGRESS: 'on' }, shop: stub });
    const old = plainJson(w.run('mcfMarkShopInProgress_(__o)', { __o: { id: s.id } }));
    const ts = tsShopify(s, stub);
    const m = await mine({ mcf: 'create', order: { ...rndOrder(rng(9)), id: s.id } }, amazonOf(emptyAmz()), { ms: MS, env: { ...ON, SHOPIFY_INPROGRESS: 'on' }, deps: ts.deps });
    assert.equal(m.answer.ok, true, s.label);
    const mineShop = { ...m.answer.shop };
    if (mineShop.ok === false && mineShop.error && s.fos === 'error') {
      // the .gs repeats Shopify's own words, the TypeScript client says what it saw in its own plain sentence: both are an error, cut to 220
      assert.equal(old.ok, false, s.label); assert.ok(old.error.length <= 220 && mineShop.error.length <= 220, s.label);
    } else {
      if (mineShop.ok === false) delete mineShop.moved;                       // an addition: what was moved before a failure
      assert.deepEqual(mineShop, old, s.label);
    }
    // the same mutation, the same fulfilment orders asked about
    assert.deepEqual(ts.seen.filter(x => x.id).map(x => x.id), w.gql.map(x => x.id), s.label);
    for (const g of w.gql) assert.equal(g.q, REPORT_PROGRESS_QUERY, s.label);
  }
});

test('shopify: off, as in the .gs: the same answer shape and no call, whatever the order', { skip }, async () => {
  const stub = shopWorldFor(SCENARIOS[5]);
  const w = gsWorld({ amazon: amazonOf(emptyAmz()), ms: MS, props: {}, shop: stub });
  const old = plainJson(w.run('mcfMarkShopInProgress_(__o)', { __o: { id: '6012345678901' } }));
  assert.deepEqual([old.ok, old.off], [false, true]);
  assert.equal(w.gql.length, 0);
  const ts = tsShopify(SCENARIOS[5], stub);
  const m = await mine({ mcf: 'create', order: { ...rndOrder(rng(9)), id: '6012345678901' } }, amazonOf(emptyAmz()), { ms: MS, env: ON, deps: ts.deps });
  assert.deepEqual([m.answer.shop.ok, m.answer.shop.off], [false, true]);
  assert.equal(ts.seen.length, 0);
});

/* ---------- the deliberate differences: the .gs lets it through, the TypeScript refuses ---------- */

test('differences on purpose: each of these the .gs accepts and the TypeScript turns away before anything is sent', { skip }, async () => {
  const good = () => rndOrder(rng(2)) && ({
    no: '#1042', id: '1', at: '2026-12-10', brand: 'SP', speed: 'Standard',
    ship: { name: 'A', a1: '1 St', city: 'T', state: 'NY', zip: '1', country: 'US' }, items: [{ sku: 'A', qty: 1 }],
  });
  const cases: [string, (o: any) => void, (b: any) => void][] = [
    ['a country name is cut to two letters', o => { o.ship.country = 'United States'; }, b => assert.equal(b.address.countryCode, 'UN')],
    ['a fractional quantity is sent', o => { o.items[0].qty = 2.5; }, b => assert.equal(b.items[0].quantity, 2.5)],
    ['a blank SKU is sent empty', o => { o.items = [{ sku: '  ', qty: 1 }]; }, b => assert.equal(b.items[0].sellerSku, '')],
    ['an address line that is an object becomes "[object Object]"', o => { o.ship.a1 = { x: 1 }; }, b => assert.equal(b.address.addressLine1, '[object Object]')],
    ['a whitespace-only address line is a usable address', o => { o.ship.a1 = '   '; }, b => assert.equal(b.address.addressLine1, '   ')],
  ];
  for (const [label, change, saw] of cases) {
    const o = good(); change(o);
    const w = gsWorld({ amazon: amazonOf(emptyAmz()), ms: MS });
    saw(plainJson(w.run('mcfBody_(__o)', { __o: JSON.parse(JSON.stringify(o)) })));      // the .gs builds a body
    assert.throws(() => mcfBody(JSON.parse(JSON.stringify(o))), /./, label);              // the TypeScript does not
    const m = await mine({ mcf: 'create', order: o }, amazonOf(emptyAmz()), { ms: MS, env: ON });
    assert.equal(m.answer.ok, false, label);
    assert.equal(m.sent.length, 0, label);
  }
  // an order number that makes an id Amazon would refuse: the .gs sends it, the TypeScript will not cut it short either
  const long = good(); long.no = 'A'.repeat(40);
  const w = gsWorld({ amazon: amazonOf(emptyAmz()), ms: MS });
  assert.equal(plainJson(w.run('mcfCreate_(__o)', { __o: long })).mcfId, 'SHOP-' + 'A'.repeat(40));
  const m = await mine({ mcf: 'create', order: long }, amazonOf(emptyAmz()), { ms: MS, env: ON });
  assert.equal(m.answer.ok, false); assert.equal(m.sent.length, 0);
  // a missing brand: the .gs ships from SP, the TypeScript asks which account
  const nob = good(); delete nob.brand;
  assert.equal(w.run('(function(o){ setBrand_(o.brand || "SP"); return ACTIVE_PREFIX; })(__o)', { __o: nob }), 'SP');
  assert.equal((await mine({ mcf: 'create', order: nob }, amazonOf(emptyAmz()), { ms: MS, env: ON })).answer.ok, false);
});

test('differences on purpose: a status answer without the order, and a track key with nothing in it', { skip }, async () => {
  const st = emptyAmz(); st.orders['SHOP-1'] = { fulfillmentShipments: [] };
  const w = gsWorld({ amazon: amazonOf(st), ms: MS });
  assert.equal(plainJson(w.run('mcfStatus_("SHOP-1", "SP")')).status, '');             // the .gs: ok, status "", which the screen then saves
  assert.equal((await mine({ mcf: 'status', mcfId: 'SHOP-1', brand: 'SP' }, amazonOf(st), { ms: MS })).answer.ok, false);
  const st2 = emptyAmz(); st2.pages[''] = { orders: [{ sellerFulfillmentOrderId: 'SHOP-9', displayableOrderId: '#9', receivedDate: iso(rng(1)) }] }; st2.orders['SHOP-9'] = { fulfillmentOrder: {}, fulfillmentShipments: [] };
  const w2 = gsWorld({ amazon: amazonOf(st2), ms: MS });
  assert.equal(plainJson(w2.run('mcfTrack_("&&", "SP")')).mcfId, 'SHOP-9');          // the .gs: a key of nothing matches the first order of the list
  assert.match((await mine({ mcf: 'track', mcfId: '&&', brand: 'SP' }, amazonOf(st2), { ms: MS })).answer.error, /^No MCF order/);
});
