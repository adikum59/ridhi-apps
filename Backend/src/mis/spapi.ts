/* Amazon SP-API beyond order metrics, for the MIS page (Umesh, 30 Nov 2026). The same Sales API login as amazon.ts.
 *
 *   Reports (ask → Amazon builds it → collect next hour):  traffic, returns, account health, aged stock, stranded stock
 *   Direct calls:  FBA inventory, inbound shipments, catalog sales rank, finances (fees and refunds)
 *
 * Every parser keeps figures and product names only — no customer names, comments, addresses or order numbers. */

import { gunzipSync } from 'node:zlib';
import { call, callJson, downloadSignal } from './http.ts';
import { lwaToken, SP_HOST, MARKETPLACE_US, type LwaCred } from './amazon.ts';

const r2 = (v: unknown) => Math.round((Number(v) || 0) * 100) / 100;
const num = (v: unknown) => Number(v) || 0;

async function sp<T = any>(c: LwaCred, what: string, path: string, init: RequestInit = {}): Promise<T> {
  const token = await lwaToken(c);
  return callJson<T>(what, SP_HOST + path, { ...init, headers: { 'x-amz-access-token': token, Accept: 'application/json', 'Content-Type': 'application/json', ...(init.headers || {}) } }, 5, 3000);
}

/* ---------------- reports ---------------- */
export type ReportKind = 'traffic' | 'returns' | 'health' | 'aged' | 'stranded' | 'inactive';
export const REPORTS: Record<ReportKind, { type: string; days?: number; options?: Record<string, string> }> = {
  traffic: { type: 'GET_SALES_AND_TRAFFIC_REPORT', options: { dateGranularity: 'DAY', asinGranularity: 'CHILD' } },
  returns: { type: 'GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA', days: 30 },
  health: { type: 'GET_V2_SELLER_PERFORMANCE_REPORT' },
  aged: { type: 'GET_FBA_INVENTORY_PLANNING_DATA' },
  stranded: { type: 'GET_STRANDED_INVENTORY_UI_DATA' },
  /* Listings that are not selling. STRANDED above is the neighbouring case — stock Amazon holds with no listing
     attached to it — and the two do not overlap: this one is the listing switched off while the stock, if there
     is any, is filed correctly. A listing can sit here for weeks earning nothing, because nothing complains. */
  inactive: { type: 'GET_MERCHANT_LISTINGS_INACTIVE_DATA' },
};

/** Ask for a report. `from`/`to` are ISO times (only for reports with a date range). Returns the report id. */
export async function createReport(c: LwaCred, kind: ReportKind, from?: string, to?: string): Promise<string> {
  const R = REPORTS[kind];
  const body: any = { reportType: R.type, marketplaceIds: [MARKETPLACE_US] };
  if (from) body.dataStartTime = from;
  if (to) body.dataEndTime = to;
  if (R.options) body.reportOptions = R.options;
  const j = await sp<{ reportId?: string }>(c, 'Amazon report ' + R.type, '/reports/2021-06-30/reports', { method: 'POST', body: JSON.stringify(body) });
  if (!j || !j.reportId) throw new Error('Amazon report ' + R.type + ': no report id');
  return j.reportId;
}

export interface SpReportStatus { status: string; ready: boolean; failed: boolean; documentId: string }
export async function reportState(c: LwaCred, id: string): Promise<SpReportStatus> {
  const j = await sp<any>(c, 'Amazon report status', `/reports/2021-06-30/reports/${encodeURIComponent(id)}`) || {};
  const status = String(j.processingStatus || '');
  return { status, ready: status === 'DONE', failed: status === 'FATAL' || status === 'CANCELLED', documentId: String(j.reportDocumentId || '') };
}

/** The report's text (unzipped when Amazon zipped it). */
export async function reportText(c: LwaCred, documentId: string): Promise<string> {
  const d = await sp<any>(c, 'Amazon report document', `/reports/2021-06-30/documents/${encodeURIComponent(documentId)}`);
  // a long limit, not the ordinary 20 s: a returns or traffic report runs to megabytes (http.ts, downloadSignal)
  const r = await call('Amazon report download', d.url, { signal: downloadSignal() }, 4, 3000);
  const buf = Buffer.from(await r.arrayBuffer());
  return String(d.compressionAlgorithm || '').toUpperCase() === 'GZIP' ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
}

/** Tab-separated report → rows keyed by lower-case header ("return-date", "sku", …). */
export function tsv(text: string): Record<string, string>[] {
  const lines = text.replace(/\r/g, '').split('\n').filter(l => l.trim());
  if (!lines.length) return [];
  const head = lines[0].split('\t').map(h => h.trim().toLowerCase());
  return lines.slice(1).map(l => { const c = l.split('\t'); const o: Record<string, string> = {}; head.forEach((h, i) => { o[h] = (c[i] || '').trim(); }); return o; });
}
const pick = (o: Record<string, string>, ...names: string[]) => { for (const n of names) if (o[n] != null && o[n] !== '') return o[n]; return ''; };

/** Sales & Traffic by child ASIN for one day → totals + per ASIN (sessions, page views, Buy Box, units, sales). */
export function parseTraffic(text: string) {
  const j = JSON.parse(text || '{}');
  const asins = (j.salesAndTrafficByAsin || []).map((a: any) => {
    const s = a.salesByAsin || {}, t = a.trafficByAsin || {};
    return { asin: a.childAsin || a.parentAsin || '', parent: a.parentAsin || '', sku: a.sku || '',
      units: num(s.unitsOrdered), sales: r2(s.orderedProductSales && s.orderedProductSales.amount),
      sessions: num(t.sessions), pageViews: num(t.pageViews), buyBox: r2(t.buyBoxPercentage), conversion: r2(t.unitSessionPercentage) };
  });
  /* EVERY by-date row, not just the first. We ask for one PT day, so there is normally one — but the range
     is sent as UTC instants and Amazon rounds it to whole marketplace days, so a report can come back split
     across two rows. Taking [0] then reported part of a day as the whole of it. Summing is right either way:
     with one row it is that row. */
  const dates = (j.salesAndTrafficByDate || []);
  const sumBy = (f: (x: any) => number) => dates.reduce((t: number, d: any) => t + (f(d) || 0), 0);
  const sessions = sumBy(d => num((d.trafficByDate || {}).sessions)) || asins.reduce((t: number, a: any) => t + a.sessions, 0);
  const pageViews = sumBy(d => num((d.trafficByDate || {}).pageViews)) || asins.reduce((t: number, a: any) => t + a.pageViews, 0);
  const units = sumBy(d => num((d.salesByDate || {}).unitsOrdered)) || asins.reduce((t: number, a: any) => t + a.units, 0);
  const sales = r2(sumBy(d => num(((d.salesByDate || {}).orderedProductSales || {}).amount)) || asins.reduce((t: number, a: any) => t + a.sales, 0));
  // Buy Box: weighted by page views, as Amazon's own account-level figure is.
  const bbW = asins.reduce((t: number, a: any) => t + a.buyBox * a.pageViews, 0);
  const bbDate = dates.length === 1 ? num((dates[0].trafficByDate || {}).buyBoxPercentage) : 0;
  const kept = asins.sort((a: any, b: any) => b.sales - a.sales).slice(0, 200);
  /* WHAT THE KEPT ROWS ADD UP TO, written down rather than left to be rediscovered.
     The two halves of this report do not reconcile. On 7 Dec 2026 the by-date section said 583 units and
     $20,616.55 for Ridhi — matched to the cent by the Sales API's own orderMetrics, which is a different
     endpoint entirely — while the top 200 by-ASIN rows alone summed to 966 units and $33,972: a subset
     larger than the whole. Across eleven days the by-ASIN sum ran 1.0 to 2.5 times the by-date total, the
     multiple moving day to day, so it is not a definition that can be converted.
     Two independent Amazon endpoints agreeing makes the by-date total the one to trust. The by-ASIN rows are
     still the only per-product shape there is, so they are kept for ranking — and their sum is stored beside
     the totals so anything reading this can see the gap and scale to it, instead of re-adding 200 rows a day
     and guessing why they do not fit. */
  const asinTotals = kept.reduce((t: any, a: any) => ({ units: t.units + a.units, sales: r2(t.sales + a.sales), sessions: t.sessions + a.sessions }),
    { units: 0, sales: 0, sessions: 0 });
  return {
    sessions, pageViews, units, sales,
    buyBox: bbDate || (pageViews ? r2(bbW / pageViews) : 0),
    conversion: (dates.length === 1 && num((dates[0].trafficByDate || {}).unitSessionPercentage)) || (sessions ? r2(units / sessions * 100) : 0),
    days: dates.length, asins: kept, asinTotals,
  };
}

/** Customer returns (last 30 days) → per day: units, per-reason counts, per-product counts. No order ids or comments. */
export function parseReturns(text: string): Map<string, { units: number; reasons: Record<string, number>; products: Record<string, number> }> {
  const out = new Map<string, { units: number; reasons: Record<string, number>; products: Record<string, number> }>();
  for (const r of tsv(text)) {
    const day = pick(r, 'return-date').slice(0, 10);
    if (!/^\d{4}-\d\d-\d\d$/.test(day)) continue;
    const q = num(pick(r, 'quantity')) || 1, reason = pick(r, 'reason') || 'UNKNOWN', prod = pick(r, 'sku') + ' · ' + pick(r, 'product-name').slice(0, 60);
    const d = out.get(day) || { units: 0, reasons: {}, products: {} };
    d.units += q; d.reasons[reason] = (d.reasons[reason] || 0) + q; d.products[prod] = (d.products[prod] || 0) + q;
    out.set(day, d);
  }
  return out;
}

/** Account health (JSON) → the figures a CEO looks at. Amazon nests them differently by account; read them loosely. */
export function parseHealth(text: string) {
  const j = JSON.parse(text || '{}');
  const pm = (j.performanceMetrics || [])[0] || {};
  const rate = (x: any) => (x == null ? null : typeof x === 'number' ? x : x.rate != null ? Number(x.rate) : null);
  const odr = pm.orderDefectRate || {};
  const count = (x: any) => (x && (x.defectsCount != null ? Number(x.defectsCount) : x.count != null ? Number(x.count) : null));
  const ahr = pm.accountHealthRating || j.accountHealthRating || {};
  const policies = ['listingPolicyViolations', 'productAuthenticityCustomerComplaints', 'productConditionCustomerComplaints', 'productSafetyCustomerComplaints',
    'receivedIntellectualPropertyComplaints', 'restrictedProductPolicyViolations', 'suspectedIntellectualPropertyViolations', 'foodAndProductSafetyIssues',
    'customerProductReviewsPolicyViolations', 'otherPolicyViolations', 'documentRequests'];
  const policy: Record<string, number> = {};
  for (const p of policies) { const c = count(pm[p]); if (c) policy[p] = c; }
  /* THE DENOMINATORS. A rate on its own cannot be read, and this account proves it: Amazon answers 0 for
     every one of these, and 0 means two completely different things. Order defects is the FBA figure and 0
     there is a real, clean result over real orders. Late shipment, valid tracking and on-time delivery are
     seller-fulfilled measures, and every Amazon order here ships FBA, so their 0 is "does not apply" wearing
     the same clothes. With only the rate stored, the board showed 0.00% first as a clean sheet and then as
     "not reported", and both were guesses about data we already had and threw away.
     Amazon sends the counts alongside each rate. Keeping them costs nothing and settles it: a rate with
     orders behind it is a result, a rate with none is a metric this account does not have. Field names vary
     by metric, so each is tried in turn and absent stays null rather than becoming a zero. */
  const num_ = (x: any, ...names: string[]) => {
    if (!x || typeof x !== 'object') return null;
    for (const n of names) if (x[n] != null && x[n] !== '') return Number(x[n]);
    return null;
  };
  const defects = (x: any) => num_(x, 'defectsCount', 'count', 'lateShipmentCount', 'cancellationCount', 'invoiceDefectCount');
  const orders = (x: any) => num_(x, 'orderCount', 'ordersCount', 'shipmentCount', 'shipmentsCount', 'totalCount', 'invoiceCount');
  const pair = (x: any) => ({ defects: defects(x), orders: orders(x) });
  const counts = {
    orderDefect: pair(odr.afn || odr.mfn || odr),
    lateShipment: pair(pm.lateShipmentRate),
    cancel: pair(pm.preFulfillmentCancellationRate),
    validTracking: pair(pm.validTrackingRate),
    onTimeDelivery: pair(pm.onTimeDeliveryRate),
    invoiceDefect: pair(pm.invoiceDefectRate),
  };
  return {
    ahrScore: ahr.ahrScore != null ? Number(ahr.ahrScore) : null, ahrStatus: ahr.ahrStatus || null,
    orderDefectRate: rate(odr.afn) ?? rate(odr.mfn) ?? rate(odr), lateShipmentRate: rate(pm.lateShipmentRate),
    cancelRate: rate(pm.preFulfillmentCancellationRate), validTrackingRate: rate(pm.validTrackingRate),
    onTimeDeliveryRate: rate(pm.onTimeDeliveryRate), invoiceDefectRate: rate(pm.invoiceDefectRate),
    counts,
    policyIssues: Object.values(policy).reduce((t, v) => t + v, 0), policy,
  };
}

/** FBA inventory planning (aged stock) → per SKU age buckets, storage cost next month, days of supply + totals. */
export function parseAged(text: string) {
  const rows = tsv(text).map(r => ({
    sku: pick(r, 'sku'), asin: pick(r, 'asin'), name: pick(r, 'product-name').slice(0, 80), available: num(pick(r, 'available')),
    a0_90: num(pick(r, 'inv-age-0-to-90-days')), a91_180: num(pick(r, 'inv-age-91-to-180-days')), a181_270: num(pick(r, 'inv-age-181-to-270-days')),
    a271_365: num(pick(r, 'inv-age-271-to-365-days')), a365: num(pick(r, 'inv-age-365-plus-days', 'inv-age-366-to-455-days')) + num(pick(r, 'inv-age-456-plus-days')),
    storageNext: r2(pick(r, 'estimated-storage-cost-next-month')), daysOfSupply: num(pick(r, 'days-of-supply', 'total-days-of-supply-including-units-from-open-shipments')),
    shipped30: num(pick(r, 'units-shipped-t30')), action: pick(r, 'recommended-action'), excess: num(pick(r, 'estimated-excess-quantity')),
  })).filter(r => r.sku);
  const sum = (k: keyof typeof rows[number]) => rows.reduce((t, r) => t + (Number(r[k]) || 0), 0);
  return { totals: { available: sum('available'), a0_90: sum('a0_90'), a91_180: sum('a91_180'), a181_270: sum('a181_270'), a271_365: sum('a271_365'), a365: sum('a365'),
    storageNext: r2(sum('storageNext')), excess: sum('excess') }, skus: rows.sort((a, b) => (b.a181_270 + b.a271_365 + b.a365) - (a.a181_270 + a.a271_365 + a.a365)).slice(0, 300) };
}

/** Stranded inventory → units and SKUs that cannot sell. */
export function parseStranded(text: string) {
  const rows = tsv(text).map(r => ({ sku: pick(r, 'sku'), asin: pick(r, 'asin'), name: pick(r, 'product-name').slice(0, 80),
    reason: pick(r, 'status-primary', 'stranded-reason', 'primary-action'), fulfillable: num(pick(r, 'fulfillable-qty')), unfulfillable: num(pick(r, 'unfulfillable-qty')),
    price: r2(pick(r, 'your-price')) })).filter(r => r.sku);
  return { skus: rows.length, units: rows.reduce((t, r) => t + r.fulfillable + r.unfulfillable, 0), value: r2(rows.reduce((t, r) => t + r.price * (r.fulfillable + r.unfulfillable), 0)), rows: rows.slice(0, 200) };
}

/** Inactive listings → one row per SKU, with Amazon's own reason where it gives one.
 *  WHY THE STOCK SPLIT IS NOT DONE HERE. "Suppressed", "stock on the way", "stock sitting there and still not
 *  live" are the three cases worth acting on, and they differ only by what stock stands behind the SKU — which
 *  this report does not carry, and the inventory feed written the same hour does. Joining them here would mean
 *  fetching inventory twice, and would freeze the split at the moment the report was parsed. The counts are
 *  left to whoever holds both feeds, and this stays what Amazon actually said. */
export function parseInactive(text: string) {
  const rows = tsv(text).map(r => ({
    sku: pick(r, 'seller-sku', 'sku'), asin: pick(r, 'asin1', 'asin'),
    name: pick(r, 'item-name', 'product-name').slice(0, 80),
    reason: pick(r, 'status', 'item-condition-note', 'listing-status'),
    price: r2(pick(r, 'price', 'your-price')), qty: num(pick(r, 'quantity')),
  })).filter(r => r.sku);
  /* Amazon words suppression differently across accounts and report versions, so the test is on the text rather
     than on one exact value — and a row that says nothing recognisable is counted as inactive, never as
     suppressed, because overstating a suppression sends somebody hunting for a problem that is not there. */
  const suppressed = rows.filter(r => /suppress|incomplete|quality|search/i.test(r.reason)).length;
  return { skus: rows.length, suppressed, rows: rows.slice(0, 200) };
}

/* ---------------- FBA inventory (direct) ---------------- */
export async function inventorySummaries(c: LwaCred) {
  const out: any[] = [];
  let next = '';
  for (let page = 0; page < 60; page++) {
    const q = new URLSearchParams({ details: 'true', granularityType: 'Marketplace', granularityId: MARKETPLACE_US, marketplaceIds: MARKETPLACE_US });
    if (next) q.set('nextToken', next);
    const j = await sp<any>(c, 'Amazon FBA inventory', '/fba/inventory/v1/summaries?' + q);
    out.push(...((j.payload && j.payload.inventorySummaries) || []));
    next = (j.pagination && j.pagination.nextToken) || '';
    if (!next) break;
  }
  return foldInventory(out);
}
export function foldInventory(list: any[]) {
  const skus = list.map(x => {
    const d = x.inventoryDetails || {}, res = d.reservedQuantity || {}, un = d.unfulfillableQuantity || {}, rs = d.researchingQuantity || {};
    return { sku: x.sellerSku || '', asin: x.asin || '', name: String(x.productName || '').slice(0, 80),
      fulfillable: num(d.fulfillableQuantity), inbound: num(d.inboundWorkingQuantity) + num(d.inboundShippedQuantity) + num(d.inboundReceivingQuantity),
      reserved: num(res.totalReservedQuantity), unfulfillable: num(un.totalUnfulfillableQuantity), researching: num(rs.totalResearchingQuantity), total: num(x.totalQuantity) };
  }).filter(s => s.sku);
  const t = (k: 'fulfillable' | 'inbound' | 'reserved' | 'unfulfillable' | 'researching') => skus.reduce((a, s) => a + s[k], 0);
  return { totals: { skus: skus.length, fulfillable: t('fulfillable'), inbound: t('inbound'), reserved: t('reserved'), unfulfillable: t('unfulfillable'), researching: t('researching') }, skus };
}

/* ---------------- inbound shipments (direct) ---------------- */
export async function inboundShipments(c: LwaCred) {
  const q = new URLSearchParams({ MarketplaceId: MARKETPLACE_US, QueryType: 'SHIPMENT', ShipmentStatusList: 'WORKING,READY_TO_SHIP,SHIPPED,IN_TRANSIT,DELIVERED,CHECKED_IN,RECEIVING' });
  const j = await sp<any>(c, 'Amazon inbound shipments', '/fba/inbound/v0/shipments?' + q);
  const list = ((j.payload && j.payload.ShipmentData) || []).map((s: any) => ({ id: s.ShipmentId || '', name: String(s.ShipmentName || '').slice(0, 60), status: s.ShipmentStatus || '',
    center: s.DestinationFulfillmentCenterId || '', boxContents: s.BoxContentsSource || '' }));
  const byStatus: Record<string, number> = {};
  for (const s of list) byStatus[s.status] = (byStatus[s.status] || 0) + 1;
  return { count: list.length, byStatus, shipments: list.slice(0, 100) };
}

/* ---------------- catalog sales rank (direct) ---------------- */
export async function salesRanks(c: LwaCred, asins: string[]) {
  const out: any[] = [];
  for (const asin of asins.slice(0, 15)) {
    try {
      const j = await sp<any>(c, 'Amazon catalog', `/catalog/2022-04-01/items/${encodeURIComponent(asin)}?marketplaceIds=${MARKETPLACE_US}&includedData=salesRanks,summaries`);
      const sr = ((j.salesRanks || [])[0]) || {}, cls = (sr.classificationRanks || [])[0] || {}, disp = (sr.displayGroupRanks || [])[0] || {};
      const sum = ((j.summaries || [])[0]) || {};
      out.push({ asin, name: String(sum.itemName || '').slice(0, 80), rank: cls.rank ?? disp.rank ?? null, category: cls.title || disp.title || '' });
    } catch (e) { out.push({ asin, error: String((e as Error).message || e).slice(0, 120) }); }
  }
  return { items: out };
}

/* ---------------- finances: fees and refunds per Pacific day (direct) ---------------- */
export async function financialEvents(c: LwaCred, fromIso: string, toIso: string) {
  const events: any[] = [];
  let next = '';
  for (let page = 0; page < 40; page++) {
    const q = new URLSearchParams({ PostedAfter: fromIso, PostedBefore: toIso, MaxResultsPerPage: '100' });
    if (next) q.set('NextToken', next);
    const j = await sp<any>(c, 'Amazon finances', '/finances/v0/financialEvents?' + q);
    events.push((j.payload && j.payload.FinancialEvents) || {});
    next = (j.payload && j.payload.NextToken) || '';
    if (!next) break;
  }
  return events;
}
/** Fold the finance pages into one row per Pacific day: product sales charged, Amazon fees by type, refunds. */
export function foldFinances(pages: any[], dayOf: (ms: number) => string) {
  const out = new Map<string, { principal: number; fees: number; feeTypes: Record<string, number>; refunds: number; refundUnits: number; promo: number }>();
  const get = (iso: string) => { const d = dayOf(Date.parse(iso)); let x = out.get(d); if (!x) { x = { principal: 0, fees: 0, feeTypes: {}, refunds: 0, refundUnits: 0, promo: 0 }; out.set(d, x); } return x; };
  const amt = (m: any) => num(m && (m.CurrencyAmount ?? m.Amount));
  for (const p of pages) {
    for (const ev of p.ShipmentEventList || []) {
      if (!ev.PostedDate) continue; const x = get(ev.PostedDate);
      for (const it of ev.ShipmentItemList || []) {
        for (const ch of it.ItemChargeList || []) if (ch.ChargeType === 'Principal') x.principal += amt(ch.ChargeAmount);
        for (const f of it.ItemFeeList || []) { const v = -amt(f.FeeAmount); x.fees += v; x.feeTypes[f.FeeType] = (x.feeTypes[f.FeeType] || 0) + v; }
        for (const pr of it.PromotionList || []) x.promo += -amt(pr.PromotionAmount);
      }
    }
    for (const ev of p.RefundEventList || []) {
      if (!ev.PostedDate) continue; const x = get(ev.PostedDate);
      for (const it of ev.ShipmentItemAdjustmentList || []) {
        x.refundUnits += num(it.QuantityShipped);
        for (const ch of it.ItemChargeAdjustmentList || []) if (ch.ChargeType === 'Principal') x.refunds += -amt(ch.ChargeAmount);
        for (const f of it.ItemFeeAdjustmentList || []) { const v = -amt(f.FeeAmount); x.fees += v; x.feeTypes[f.FeeType] = (x.feeTypes[f.FeeType] || 0) + v; }
      }
    }
    for (const ev of p.ServiceFeeEventList || []) {
      for (const f of ev.FeeList || []) { const x = get(ev.PostedDate || new Date().toISOString()); const v = -amt(f.FeeAmount); x.fees += v; x.feeTypes[f.FeeType] = (x.feeTypes[f.FeeType] || 0) + v; }
    }
  }
  for (const x of out.values()) { x.principal = r2(x.principal); x.fees = r2(x.fees); x.refunds = r2(x.refunds); x.promo = r2(x.promo); for (const k of Object.keys(x.feeTypes)) x.feeTypes[k] = r2(x.feeTypes[k]); }
  return out;
}
