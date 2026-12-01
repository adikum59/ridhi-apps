import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCatalog, runRefunds, mapProduct, mapRefundOrders } from '../src/catalog.ts';
import { runFba, mapStock } from '../src/fba.ts';

const T0 = Date.parse('2026-12-01T10:00:00Z');

function fakeDb(cursor: Record<string, any> = {}) {
  const calls: { kind: string; rows: any[] }[] = [], finished: any[] = [];
  return {
    calls, finished,
    jobStart: async () => ({ ok: true, job_id: 'j', run_id: 'r', cursor }),
    jobFinish: async (_j: string, _r: string, _o: string, status: string, cur: any, _a: number, written: number, _c: number, err: string | null) => { finished.push({ status, cursor: cur, written, err }); },
    catIngest: async (_s: string, kind: string, rows: any[]) => { calls.push({ kind, rows }); return rows.length || 1; },
  } as any;
}
const page = (nodes: any[], next: string | null = null) => ({ pageInfo: { hasNextPage: !!next, endCursor: next || 'end' }, nodes });
function fakeShop(over: Record<string, any> = {}) {
  const asked: { search: string | null; after: string | null }[] = [];
  return { asked, cred: { code: 'RBP' }, calls: 0,
    shopInfo: async () => ({ id: 'gid://shopify/Shop/1', name: 'S', myshopifyDomain: 's.myshopify.com', currencyCode: 'USD', primaryDomain: { host: 's.com' } }),
    locations: async () => [{ id: 'gid://shopify/Location/1', name: 'Main', isActive: true, address: { countryCode: 'IN' } }],
    collectionsPage: async () => page([{ id: 'gid://shopify/Collection/1', handle: 'a', title: 'A', ruleSet: null }]),
    productsPage: async (search: string | null, after: string | null) => { asked.push({ search, after }); return page([{ id: 'gid://shopify/Product/1', handle: 'p', title: 'P', status: 'ACTIVE', variants: { nodes: [] } }]); },
    refundsPage: async () => page([]),
    ...over } as any;
}
const kinds = (db: any) => db.calls.map((c: any) => c.kind);

test('a product with its variants, stock, weight, pictures and collections', () => {
  const p = mapProduct({ id: 'gid://shopify/Product/9', handle: 'h', title: 'T', status: 'DRAFT', tags: ['a'], productType: 'Rug', featuredMedia: { preview: { image: { url: 'https://i/1.jpg' } } },
    media: { nodes: [{ id: 'm1', alt: 'x', image: { url: 'https://i/1.jpg' } }, {}] }, collections: { nodes: [{ id: 'gid://shopify/Collection/5' }] },
    variants: { nodes: [{ id: 'v1', sku: 'S1', title: 'Default', price: '10.50', compareAtPrice: null,
      inventoryItem: { id: 'ii1', unitCost: { amount: '4.0' }, measurement: { weight: { value: 2, unit: 'KILOGRAMS' } },
        inventoryLevels: { nodes: [{ location: { id: 'L1' }, quantities: [{ name: 'available', quantity: 5 }, { name: 'on_hand', quantity: 7 }] }] } } }] } }, 'USD');
  assert.equal(p.status, 'draft');
  assert.equal(p.featured_image_url, 'https://i/1.jpg');
  assert.equal(p.images.length, 1);
  assert.deepEqual(p.collections, ['gid://shopify/Collection/5']);
  const v = p.variants[0];
  assert.equal(v.price, 10.5); assert.equal(v.cost, 4); assert.equal(v.weight_grams, 2000); assert.equal(v.compare_at_price, null);
  assert.deepEqual(v.levels[0], { location_external_id: 'L1', available: 5, on_hand: 7, committed: null, incoming: null });
});

test('first catalog run: shop, locations, collections, a full pass of products, then removed ones are swept and lines linked', async () => {
  const db = fakeDb(), shop = fakeShop();
  const r = await runCatalog(db, shop, 'owner', 120_000, 'schedule', () => T0);
  assert.equal(r.ok, true); assert.equal(r.done, true);
  assert.deepEqual(kinds(db), ['shop', 'location', 'collection', 'product', 'sweep', 'link', 'attribution']);
  assert.equal(db.calls.find((c: any) => c.kind === 'sweep').rows[0].before, new Date(T0).toISOString());
  assert.equal(shop.asked[0].search, null);                                   // a full pass asks for every product
  const cur = db.finished[0].cursor;
  assert.ok(cur.full_at && cur.synced_at); assert.equal(cur.pass, undefined);
  assert.equal(db.finished[0].status, 'ok');
});

test('a second run soon after does nothing; an hour later it asks only for changed products', async () => {
  const first = fakeDb(); await runCatalog(first, fakeShop(), 'owner', 120_000, 'schedule', () => T0);
  const soon = fakeDb(first.finished[0].cursor), shop1 = fakeShop();
  const r = await runCatalog(soon, shop1, 'owner', 120_000, 'schedule', () => T0 + 10 * 60_000);
  assert.equal(r.skipped, 'not due'); assert.equal(shop1.asked.length, 0); assert.equal(soon.finished[0].status, 'skipped');
  const later = fakeDb(first.finished[0].cursor), shop2 = fakeShop();
  await runCatalog(later, shop2, 'owner', 120_000, 'schedule', () => T0 + 60 * 60_000);
  assert.match(shop2.asked[0].search!, /^updated_at:>='2026-12-01T09:50:00.000Z'$/);   // since the last run, minus a 10 minute overlap
  assert.ok(!kinds(later).includes('sweep'));                                          // only a full pass sweeps
});

test('a full pass that runs out of time remembers where it got to and carries on', async () => {
  let clock = T0;
  const shop = fakeShop({ productsPage: async (_s: string | null, after: string | null) => { clock += 15_000; return after ? page([{ id: 'p2', variants: { nodes: [] } }]) : page([{ id: 'p1', variants: { nodes: [] } }], 'cur-1'); } });
  const db = fakeDb();
  const r1 = await runCatalog(db, shop, 'owner', 25_000, 'schedule', () => clock);
  assert.equal(r1.done, false);
  assert.equal(db.finished[0].cursor.pass.after, 'cur-1');
  assert.equal(db.finished[0].status, 'partial');
  const db2 = fakeDb(db.finished[0].cursor), t = clock;
  const r2 = await runCatalog(db2, shop, 'owner', 120_000, 'schedule', () => (clock += 1_000, t + 1_000));
  assert.equal(r2.done, true);
  assert.ok(kinds(db2).includes('sweep'));
  assert.equal(db2.finished[0].cursor.full_at, new Date(Date.parse(db.finished[0].cursor.pass.started)).toISOString());
});

test('a part Shopify refuses does not stop the others, and its reason is kept', async () => {
  const db = fakeDb(), shop = fakeShop({ locations: async () => { throw new Error('Shopify: ACCESS_DENIED read_locations'); } });
  const r = await runCatalog(db, shop, 'owner', 120_000, 'schedule', () => T0);
  assert.equal(r.ok, false); assert.match(r.error!, /locations: .*ACCESS_DENIED/);
  assert.ok(kinds(db).includes('product'));
  assert.equal(db.finished[0].status, 'partial');
});

test('refunds and returns: lines, tracking and reason are kept, the refund note never is', () => {
  const { refunds, returns } = mapRefundOrders([{ id: 'gid://shopify/Order/1', updatedAt: 'x',
    refunds: [{ id: 'gid://shopify/Refund/1', createdAt: '2026-11-01T00:00:00Z', note: 'customer said private things', totalRefundedSet: { shopMoney: { amount: '12.5', currencyCode: 'USD' } },
      refundLineItems: { nodes: [{ quantity: 1, restockType: 'RETURN', subtotalSet: { shopMoney: { amount: '12.5' } }, lineItem: { id: 'gid://shopify/LineItem/3' } }] } }],
    returns: { nodes: [{ id: 'gid://shopify/Return/1', status: 'CLOSED', closedAt: '2026-11-05T00:00:00Z', returnLineItems: { nodes: [{ returnReason: 'WRONG_ITEM' }] },
      reverseFulfillmentOrders: { nodes: [{ reverseDeliveries: { nodes: [{ deliverable: { tracking: { number: '1Z 99', carrierName: 'UPS' } } }] } }] } }] } }]);
  assert.equal(refunds[0].amount, 12.5); assert.equal(refunds[0].reason, null); assert.equal(JSON.stringify(refunds).includes('private'), false);
  assert.equal(refunds[0].lines[0].restock_type, 'return');
  assert.equal(returns[0].status, 'closed'); assert.equal(returns[0].reason, 'wrong_item'); assert.equal(returns[0].return_tracking_number, '1Z 99'); assert.equal(returns[0].return_carrier, 'UPS');
});

test('refund run: reads from the start, moves the cursor to the last change, then waits 25 minutes', async () => {
  const node = { id: 'gid://shopify/Order/1', updatedAt: '2026-11-30T08:00:00Z', refunds: [{ id: 'r1', createdAt: 'c', totalRefundedSet: { shopMoney: { amount: '1', currencyCode: 'USD' } }, refundLineItems: { nodes: [] } }], returns: { nodes: [] } };
  const searches: string[] = [];
  const shop = fakeShop({ refundsPage: async (s: string) => { searches.push(s); return page([node]); } });
  const db = fakeDb();
  const r = await runRefunds(db, shop, 'owner', 120_000, 'schedule', () => T0);
  assert.equal(r.done, true); assert.match(searches[0], /^updated_at:>='2020-01-01T00:00:00Z' AND \(financial_status:refunded/);
  assert.deepEqual(kinds(db), ['refund']);
  const cur = db.finished[0].cursor; assert.equal(cur.updated_at, '2026-11-30T08:00:00Z');
  const soon = fakeDb(cur), r2 = await runRefunds(soon, shop, 'owner', 120_000, 'schedule', () => T0 + 5 * 60_000);
  assert.equal(r2.skipped, 'not due');
  const later = fakeDb(cur); await runRefunds(later, shop, 'owner', 120_000, 'schedule', () => T0 + 30 * 60_000);
  assert.match(searches.at(-1)!, /updated_at:>='2026-11-30T07:50:00.000Z'/);
});

test('FBA stock: sums inbound, follows the next page, waits 6 hours', async () => {
  assert.deepEqual(mapStock({ sellerSku: ' S1 ', fnSku: 'X', asin: 'B0', inventoryDetails: { fulfillableQuantity: 4, inboundWorkingQuantity: 1, inboundShippedQuantity: 2, inboundReceivingQuantity: 3,
    reservedQuantity: { totalReservedQuantity: 5 }, unfulfillableQuantity: { totalUnfulfillableQuantity: 6 } } }),
    { seller_sku: 'S1', fnsku: 'X', asin: 'B0', fulfillable: 4, inbound: 6, reserved: 5, unfulfillable: 6 });
  const asked: any[] = [];
  const amazon = { calls: 0, get: async (_w: string, _p: string, q: any) => { asked.push(q); return q.nextToken ? { payload: { inventorySummaries: [{ sellerSku: 'B' }] } }
    : { payload: { inventorySummaries: [{ sellerSku: 'A' }, { sellerSku: '' }] }, pagination: { nextToken: 'n1' } }; } } as any;
  const db = fakeDb();
  const r = await runFba(db, amazon, 'RBP', 'owner', 60_000, 'schedule', () => T0);
  assert.equal(r.done, true); assert.equal(asked.length, 2); assert.equal(asked[1].nextToken, 'n1');
  assert.deepEqual(db.calls.flatMap((c: any) => c.rows.map((x: any) => x.seller_sku)), ['A', 'B']);   // the empty SKU is dropped
  const soon = fakeDb(db.finished[0].cursor);
  assert.equal((await runFba(soon, amazon, 'RBP', 'owner', 60_000, 'schedule', () => T0 + 3_600_000)).skipped, 'not due');
});

test('FBA: Amazon refusing the role gives a clear error and writes nothing', async () => {
  const amazon = { calls: 0, get: async () => { throw new Error('Amazon FBA stock 403: Unauthorized'); } } as any;
  const db = fakeDb(); const r = await runFba(db, amazon, 'RBP', 'owner', 60_000, 'schedule', () => T0);
  assert.equal(r.ok, false); assert.match(r.error!, /403/); assert.equal(db.finished[0].status, 'failed');
});

test('a job that is switched off does nothing', async () => {
  const db = fakeDb(); db.jobStart = async () => ({ ok: false, reason: 'job is switched off' });
  const shop = fakeShop({ shopInfo: async () => { throw new Error('no'); } });
  assert.equal((await runCatalog(db, shop, 'owner', 1, 'schedule', () => T0)).skipped, 'job is switched off');
  assert.equal((await runRefunds(db, shop, 'owner', 1, 'schedule', () => T0)).skipped, 'job is switched off');
});
