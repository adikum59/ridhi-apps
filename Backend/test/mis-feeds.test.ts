/* The hourly MIS run, with Amazon and Shopify faked: every parser, the report ask → collect cycle, pacing, privacy. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { FakeDb, fakeFetch, json, env } from './mis-fakes.ts';
import { runMis } from '../src/mis/feeds.ts';
import * as sp from '../src/mis/spapi.ts';
import * as sx from '../src/mis/shopextra.ts';
import { ptDay } from '../src/mis/time.ts';

const NOW = Date.parse('2026-11-30T18:00:00Z');

const TRAFFIC = { salesAndTrafficByDate: [{ date: '2026-11-29', salesByDate: { unitsOrdered: 30, orderedProductSales: { amount: 900 } }, trafficByDate: { sessions: 300, pageViews: 450, buyBoxPercentage: 97.5, unitSessionPercentage: 10 } }],
  salesAndTrafficByAsin: [
    { parentAsin: 'P1', childAsin: 'A1', salesByAsin: { unitsOrdered: 20, orderedProductSales: { amount: 600 } }, trafficByAsin: { sessions: 200, pageViews: 300, buyBoxPercentage: 99, unitSessionPercentage: 10 } },
    { parentAsin: 'P2', childAsin: 'A2', salesByAsin: { unitsOrdered: 10, orderedProductSales: { amount: 300 } }, trafficByAsin: { sessions: 100, pageViews: 150, buyBoxPercentage: 95, unitSessionPercentage: 10 } }] };
const RETURNS = 'return-date\torder-id\tsku\tasin\tfnsku\tproduct-name\tquantity\tfulfillment-center-id\tdetailed-disposition\treason\tstatus\tlicense-plate-number\tcustomer-comments\n' +
  '2026-11-28T10:00:00+00:00\t111-SECRET-ORDER\tSKU1\tA1\tX\tQueen sheet set\t2\tFC1\tSELLABLE\tNOT_AS_DESCRIBED\tUnit returned\tLPN\tI hated the colour, my name is Jane\n' +
  '2026-11-29T10:00:00+00:00\t112-SECRET-ORDER\tSKU2\tA2\tY\tPillow pair\t1\tFC1\tDAMAGED\tDEFECTIVE\tUnit returned\tLPN\t\n';
const HEALTH = { performanceMetrics: [{ accountHealthRating: { ahrScore: 230, ahrStatus: 'GOOD' }, orderDefectRate: { afn: { rate: 0.003 } }, lateShipmentRate: { rate: 0.011 },
  preFulfillmentCancellationRate: { rate: 0.004 }, listingPolicyViolations: { defectsCount: 2 } }] };
const AGED = 'sku\tasin\tproduct-name\tavailable\tinv-age-0-to-90-days\tinv-age-91-to-180-days\tinv-age-181-to-270-days\tinv-age-271-to-365-days\tinv-age-365-plus-days\testimated-storage-cost-next-month\tdays-of-supply\n' +
  'SKU1\tA1\tQueen sheet set\t100\t60\t20\t10\t5\t5\t12.5\t40\n';
const STRANDED = 'sku\tasin\tproduct-name\tstatus-primary\tfulfillable-qty\tunfulfillable-qty\tyour-price\nSKU9\tA9\tOld quilt\tNo listing\t4\t1\t20\n';

function routes(opts: { reportsReady?: boolean; noReadReports?: boolean } = {}) {
  return [
    (u: URL) => u.hostname === 'api.amazon.com' ? json({ access_token: 'tok', expires_in: 3600 }) : null,
    (u: URL) => u.pathname === '/fba/inventory/v1/summaries' ? json({ payload: { inventorySummaries: [
      { sellerSku: 'SKU1', asin: 'A1', productName: 'Queen sheet set', totalQuantity: 130, inventoryDetails: { fulfillableQuantity: 100, inboundWorkingQuantity: 10, inboundShippedQuantity: 5, inboundReceivingQuantity: 5, reservedQuantity: { totalReservedQuantity: 8 }, unfulfillableQuantity: { totalUnfulfillableQuantity: 2 } } }] } }) : null,
    (u: URL, i: RequestInit) => u.pathname === '/reports/2021-06-30/reports' && i.method === 'POST' ? json({ reportId: 'R-' + JSON.parse(String(i.body)).reportType }) : null,
    (u: URL) => u.pathname.startsWith('/reports/2021-06-30/reports/') ? json({ processingStatus: opts.reportsReady ? 'DONE' : 'IN_PROGRESS', reportDocumentId: 'D-' + u.pathname.split('/').pop() }) : null,
    (u: URL) => u.pathname.startsWith('/reports/2021-06-30/documents/') ? json({ url: 'https://dl.example/' + u.pathname.split('/').pop(), compressionAlgorithm: 'GZIP' }) : null,
    (u: URL) => {
      if (u.hostname !== 'dl.example') return null;
      const t = u.pathname.includes('SALES_AND_TRAFFIC') ? JSON.stringify(TRAFFIC) : u.pathname.includes('RETURNS') ? RETURNS : u.pathname.includes('PERFORMANCE') ? JSON.stringify(HEALTH)
        : u.pathname.includes('PLANNING') ? AGED : STRANDED;
      return new Response(gzipSync(Buffer.from(t)), { status: 200 });
    },
    (u: URL) => u.pathname === '/fba/inbound/v0/shipments' ? json({ payload: { ShipmentData: [{ ShipmentId: 'FBA1', ShipmentName: 'Nov restock', ShipmentStatus: 'IN_TRANSIT', DestinationFulfillmentCenterId: 'ONT8' }] } }) : null,
    (u: URL) => u.pathname === '/finances/v0/financialEvents' ? json({ payload: { FinancialEvents: {
      ShipmentEventList: [
        // one sale on the first day asked for, so the older 4-day chunks have something to keep
        { PostedDate: new Date(Date.parse(u.searchParams.get('PostedAfter') || '') + 12 * 3600000).toISOString(), ShipmentItemList: [{ ItemChargeList: [{ ChargeType: 'Principal', ChargeAmount: { CurrencyAmount: 10 } }] }] },
        { PostedDate: '2026-11-29T12:00:00Z', ShipmentItemList: [{ ItemChargeList: [{ ChargeType: 'Principal', ChargeAmount: { CurrencyAmount: 50 } }], ItemFeeList: [{ FeeType: 'FBAPerUnitFulfillmentFee', FeeAmount: { CurrencyAmount: -6.5 } }, { FeeType: 'Commission', FeeAmount: { CurrencyAmount: -7.5 } }] }] }],
      RefundEventList: [{ PostedDate: '2026-11-29T15:00:00Z', ShipmentItemAdjustmentList: [{ QuantityShipped: 1, ItemChargeAdjustmentList: [{ ChargeType: 'Principal', ChargeAmount: { CurrencyAmount: -25 } }] }] }] } } }) : null,
    (u: URL) => u.pathname.startsWith('/catalog/2022-04-01/items/') ? json({ salesRanks: [{ classificationRanks: [{ rank: 1234, title: 'Sheet Sets' }] }], summaries: [{ itemName: 'Queen sheet set' }] }) : null,
    (u: URL, i: RequestInit) => {
      if (!u.pathname.endsWith('/graphql.json')) return null;
      const q = String(JSON.parse(String(i.body)).query);
      if (q.includes('shopifyqlQuery')) return opts.noReadReports ? json({ errors: [{ message: 'Access denied for shopifyqlQuery field. Required access: `read_reports`' }] })
        : json({ data: { shopifyqlQuery: { tableData: { columns: [{ name: 'day' }, { name: 'sessions' }, { name: 'conversion_rate' }], rows: [{ day: '2026-11-29', sessions: 500, conversion_rate: 0.032 }] }, parseErrors: [] } } });
      return json({ data: { orders: { pageInfo: { hasNextPage: false }, nodes: [
        { createdAt: '2026-11-29T18:00:00Z', test: false, displayFulfillmentStatus: 'FULFILLED', totalPriceSet: { shopMoney: { amount: '100' } }, customer: { createdAt: '2026-11-29T17:59:00Z', numberOfOrders: 1, email: 'never@kept.com' }, refunds: [] },
        { createdAt: '2026-11-29T19:00:00Z', test: false, displayFulfillmentStatus: 'UNFULFILLED', totalPriceSet: { shopMoney: { amount: '80' } }, customer: { createdAt: '2025-01-01T00:00:00Z', numberOfOrders: 5 },
          refunds: [{ createdAt: '2026-11-30T10:00:00Z', note: 'too small', refundLineItems: { nodes: [{ quantity: 1, subtotalSet: { shopMoney: { amount: '40' } }, lineItem: { title: 'Throw blanket', sku: 'T1' } }] } }] },
        { createdAt: '2026-11-25T10:00:00Z', test: false, displayFulfillmentStatus: 'UNFULFILLED', totalPriceSet: { shopMoney: { amount: '60' } }, customer: null, refunds: [] },
        { createdAt: '2026-11-29T10:00:00Z', test: true, displayFulfillmentStatus: 'UNFULFILLED', totalPriceSet: { shopMoney: { amount: '999' } }, customer: null, refunds: [] }] } } });
    },
    (u: URL) => u.pathname.endsWith('/checkouts.json') ? json({ checkouts: [{ created_at: '2026-11-29T20:00:00Z', total_price: '55.5', completed_at: null, email: 'never@kept.com' }, { created_at: '2026-11-29T21:00:00Z', total_price: '10', completed_at: '2026-11-29T21:05:00Z' }] }) : null,
  ];
}

test('first hour: inventory, inbound, fees and Shopify written; reports asked for, not yet collected', async () => {
  const db = new FakeDb(), f = fakeFetch(routes());
  try {
    const out = await runMis(db as any, env, NOW);
    const bad = out.filter(r => !r.ok);
    assert.deepEqual(bad.map(r => r.job + ':' + r.brand + ' ' + r.error), []);
    const inv = db.rows('mis_snapshot').find(r => r.kind === 'inventory' && r.brand === 'SP');
    assert.equal(inv.data.totals.fulfillable, 100);
    assert.equal(inv.data.totals.inbound, 20);
    const fees = db.rows('mis_snapshot').find(r => r.kind === 'fees' && r.day === '2026-11-29');
    assert.equal(fees.data.fees, 14);
    assert.equal(fees.data.refunds, 25);
    assert.equal(db.rows('mis_snapshot').find(r => r.kind === 'inbound').data.count, 1);
    // Shopify: test order left out, new vs returning, late order, refunds, checkouts, sessions
    const cust = db.rows('mis_snapshot').find(r => r.kind === 'shop_customers' && r.day === '2026-11-29');
    assert.deepEqual([cust.data.orders, cust.data.newC, cust.data.returning], [2, 1, 1]);
    const ful = db.rows('mis_snapshot').find(r => r.kind === 'shop_fulfil');
    assert.deepEqual([ful.data.waiting, ful.data.late], [2, 1]);
    const ref = db.rows('mis_snapshot').find(r => r.kind === 'shop_refunds');
    assert.equal(ref.data.products[0].name, 'Throw blanket');
    assert.equal(db.rows('mis_snapshot').find(r => r.kind === 'shop_checkouts').data.count, 1);
    assert.equal(db.rows('mis_snapshot').find(r => r.kind === 'shop_sessions').data.conversion, 3.2);
    /* Reports: one ask per kind per brand, and the number is pinned deliberately. Amazon's createReport allows a
       burst of 15, so an added kind that quietly took this past six per brand would start losing reports in the
       worst hour — the failure would show up as a gap in a feed days later, not here. */
    assert.equal(f.calls.filter(c => c.url.endsWith('/reports/2021-06-30/reports') && c.method === 'POST').length, 12);
    assert.ok(12 / 2 <= 6, 'six report kinds per brand is the ceiling the burst limit allows');
    // nothing personal kept
    const all = JSON.stringify(db.rows('mis_snapshot'));
    assert.ok(!/never@kept|Jane|SECRET-ORDER/.test(all));
  } finally { f.restore(); }
});

test('next hour: reports collected and parsed; paced steps do not run again', async () => {
  const db = new FakeDb();
  let f = fakeFetch(routes());
  try { await runMis(db as any, env, NOW); } finally { f.restore(); }
  f = fakeFetch(routes({ reportsReady: true }));
  try {
    const out = await runMis(db as any, env, NOW + 3600000);
    assert.ok(out.every(r => r.ok), JSON.stringify(out.filter(r => !r.ok)));
    assert.ok(!out.some(r => r.job === 'mis_inbound'), 'six-hourly steps wait');
    assert.ok(out.some(r => r.job === 'mis_fees'), 'fees run hourly while the 31 days are still being filled in');
    assert.ok(db.rows('mis_snapshot').some(r => r.kind === 'fees' && r.day < '2026-11-20'), 'an older 4-day chunk of fees was read');
    const tr = db.rows('mis_snapshot').find(r => r.kind === 'traffic' && r.brand === 'SP');
    assert.equal(tr.day, '2026-11-27');                                       // 3 days back: Amazon's traffic is complete by then
    assert.deepEqual([tr.data.sessions, tr.data.buyBox, tr.data.conversion], [300, 97.5, 10]);
    const ret = db.rows('mis_snapshot').filter(r => r.kind === 'returns' && r.brand === 'SP');
    assert.equal(ret.length, 31);
    assert.equal(ret.find(r => r.day === '2026-11-28').data.reasons.NOT_AS_DESCRIBED, 2);
    const h = db.rows('mis_snapshot').find(r => r.kind === 'health');
    assert.deepEqual([h.data.ahrScore, h.data.orderDefectRate, h.data.policyIssues], [230, 0.003, 2]);
    assert.equal(db.rows('mis_snapshot').find(r => r.kind === 'aged').data.totals.a365, 5);
    assert.equal(db.rows('mis_snapshot').find(r => r.kind === 'stranded').data.units, 5);
    assert.deepEqual(db.state['mis_top_asins:SP'].top, ['A1', 'A2']);
    assert.ok(!/Jane|SECRET-ORDER/.test(JSON.stringify(db.rows('mis_snapshot'))));
  } finally { f.restore(); }
});

test('a Shopify token without read_reports: sessions say why, everything else still written', async () => {
  const db = new FakeDb(), f = fakeFetch(routes({ noReadReports: true }));
  try {
    const out = await runMis(db as any, env, NOW);
    const s = out.find(r => r.job === 'mis_shopify')!;
    assert.ok(s.ok);
    assert.match(String((s.details as any).sessions), /read_reports/);
    assert.ok(db.rows('mis_snapshot').some(r => r.kind === 'shop_customers'));
  } finally { f.restore(); }
});

test('Amazon refusing one report only fails that report', async () => {
  const db = new FakeDb(), base = routes();
  const f = fakeFetch([(u: URL, i: RequestInit) => u.pathname === '/reports/2021-06-30/reports' && i.method === 'POST' && String(i.body).includes('PERFORMANCE')
    ? json({ errors: [{ code: 'Unauthorized', message: 'Access to requested resource is denied.' }] }, 403) : null, ...base]);
  try {
    const out = await runMis(db as any, env, NOW);
    const r = out.find(x => x.job === 'mis_reports' && x.brand === 'SP')!;
    assert.ok(r.ok);
    assert.match(JSON.stringify(r.details), /health: .*403/);
  } finally { f.restore(); }
});

test('parsers on their own', () => {
  assert.equal(sp.parseTraffic(JSON.stringify(TRAFFIC)).asins[0].asin, 'A1');
  assert.equal(sp.foldInventory([]).totals.skus, 0);
  assert.equal(sx.foldFulfilment([], NOW).waiting, 0);
  assert.equal(ptDay(NOW), '2026-11-30');
});

test('traffic: every by-date row counts, and what the kept ASIN rows add up to is written down', () => {
  // one day: the totals are that day's, and the kept rows happen to agree with it
  const one = sp.parseTraffic(JSON.stringify(TRAFFIC));
  assert.deepEqual([one.units, one.sales, one.sessions, one.days], [30, 900, 300, 1]);
  assert.deepEqual(one.asinTotals, { units: 30, sales: 900, sessions: 300 });
  assert.equal(one.buyBox, 97.5);                      // Amazon's own figure is used when there is one day
  assert.equal(one.conversion, 10);

  /* Split across two rows: Amazon rounds the UTC range we send to whole marketplace days, so a one-day ask
     can come back as two. Taking the first row reported half a day as the whole of it. */
  const split = sp.parseTraffic(JSON.stringify({ ...TRAFFIC, salesAndTrafficByDate: [
    TRAFFIC.salesAndTrafficByDate[0],
    { date: '2026-11-30', salesByDate: { unitsOrdered: 12, orderedProductSales: { amount: 360 } }, trafficByDate: { sessions: 100, pageViews: 150 } }] }));
  assert.deepEqual([split.units, split.sales, split.sessions, split.days], [42, 1260, 400, 2]);
  assert.equal(split.conversion, 10.5);                // recomputed, not taken from one of the two rows

  /* The real account's shape: the kept rows add up to more than the whole day. Both are reported as they
     are — no scaling here, so whoever reads it can see the gap. */
  const gap = sp.parseTraffic(JSON.stringify({ ...TRAFFIC,
    salesAndTrafficByDate: [{ date: '2026-11-29', salesByDate: { unitsOrdered: 30, orderedProductSales: { amount: 900 } }, trafficByDate: { sessions: 300 } }],
    salesAndTrafficByAsin: [{ childAsin: 'A1', salesByAsin: { unitsOrdered: 50, orderedProductSales: { amount: 1500 } }, trafficByAsin: { sessions: 290 } }] }));
  assert.equal(gap.units, 30);                         // by-date wins: orderMetrics agrees with it
  assert.equal(gap.asinTotals.units, 50);              // and the gap is visible rather than folklore
});

test('inactive listings: Amazon’s own wording decides suppressed, and an unknown reason never invents one', () => {
  const head = 'item-name\tseller-sku\tasin1\tprice\tquantity\tstatus\n';
  const x = sp.parseInactive(head +
    'Queen sheet set\tSKU1\tA1\t39.99\t0\tInactive (Suppressed)\n' +
    'Pillow pair\tSKU2\tA2\t19.99\t4\tIncomplete listing\n' +
    'Throw\tSKU3\tA3\t24.99\t0\tInactive (Out of Stock)\n' +
    'Quilt\tSKU4\tA4\t59.99\t0\t\n' +
    '\t\t\t\t\t\n');                                   // a blank line is not a listing
  assert.equal(x.skus, 4);
  assert.equal(x.suppressed, 2);                        // "Suppressed" and "Incomplete", not the other two
  assert.deepEqual([x.rows[0].sku, x.rows[0].asin, x.rows[0].name], ['SKU1', 'A1', 'Queen sheet set']);
  assert.equal(x.rows[1].qty, 4);
  // an empty report is an empty answer, never a crash and never a zero that means "unknown"
  assert.deepEqual(sp.parseInactive('').skus, 0);
  assert.deepEqual(sp.parseInactive(head).suppressed, 0);
});

test('health: the count behind each rate is kept, so 0% clean and 0% not-applicable can be told apart', () => {
  const h = sp.parseHealth(JSON.stringify({ performanceMetrics: [{
    accountHealthRating: { ahrScore: 1000, ahrStatus: 'GREAT' },
    orderDefectRate: { afn: { rate: 0, defectsCount: 0, orderCount: 12431 } },   // real: clean over real orders
    lateShipmentRate: { rate: 0 },                                              // no orders behind it: FBA only
  }] }));
  assert.equal(h.orderDefectRate, 0);
  assert.deepEqual(h.counts.orderDefect, { defects: 0, orders: 12431 });
  assert.deepEqual(h.counts.lateShipment, { defects: null, orders: null });
  // a metric Amazon leaves out entirely stays null all the way down, never a zero
  assert.equal(h.validTrackingRate, null);
  assert.deepEqual(h.counts.validTracking, { defects: null, orders: null });
  assert.deepEqual(sp.parseHealth('{}').counts.orderDefect, { defects: null, orders: null });
});

test('orders to ship: refunded / voided / closed orders are not waiting; shipped = fulfilments made in the last 24 h; split by age', () => {
  const at = (days: number) => new Date(NOW - days * 86400000).toISOString();
  const o = (days: number, ful: string, pay = 'PAID', extra: object = {}) => ({ createdAt: at(days), displayFulfillmentStatus: ful, displayFinancialStatus: pay, fulfillments: [], ...extra });
  const x = sx.foldFulfilment([
    o(1, 'UNFULFILLED'), o(5, 'UNFULFILLED'), o(10, 'PARTIALLY_FULFILLED'), o(20, 'UNFULFILLED'),
    o(20, 'UNFULFILLED', 'REFUNDED'), o(9, 'UNFULFILLED', 'VOIDED'), o(12, 'UNFULFILLED', 'PAID', { closedAt: at(3) }), o(3, 'UNFULFILLED', 'PAID', { cancelledAt: at(2) }),
    o(6, 'FULFILLED', 'PAID', { fulfillments: [{ createdAt: at(0.5) }] }), o(8, 'FULFILLED', 'PAID', { fulfillments: [{ createdAt: at(3) }] }),
  ], NOW);
  assert.equal(x.waiting, 4);
  assert.deepEqual(x.ages, { d0_2: 1, d3_7: 1, d8_14: 1, d15: 1 });
  assert.equal(x.late, 3);
  assert.equal(x.fulfilledLast24h, 1);
  assert.equal(x.leftOut, 3);
});
