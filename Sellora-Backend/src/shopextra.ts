/* Shopify beyond sales, for the MIS page (Umesh, 30 Nov 2026): new vs returning customers, refunds by product, orders
 * waiting to ship, abandoned checkouts, and sessions / conversion. Figures and product names only — no customer names,
 * emails or addresses are kept. */

import { call, callJson } from './http.ts';
import { storeHost, SHOP_API_VERSION } from './shopify.ts';

const r2 = (v: unknown) => Math.round((Number(v) || 0) * 100) / 100;
const num = (v: unknown) => Number(v) || 0;

async function gql<T = any>(store: string, token: string, query: string, variables: Record<string, unknown> = {}, version = SHOP_API_VERSION): Promise<T> {
  const j = await callJson<any>('Shopify GraphQL', `https://${storeHost(store)}/admin/api/${version}/graphql.json`, {
    method: 'POST', headers: { 'X-Shopify-Access-Token': token.trim(), 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }),
  }, 5, 2500);
  if (j && j.errors && !j.data) throw new Error('Shopify GraphQL: ' + JSON.stringify(j.errors).slice(0, 300));
  return j.data as T;
}

/** Orders created since `fromIso`, with what the customer / refund / fulfilment cards need (all pages). */
export async function recentOrders(store: string, token: string, fromIso: string): Promise<any[]> {
  const q = `query($q:String!,$after:String){orders(first:100,after:$after,query:$q,sortKey:CREATED_AT){pageInfo{hasNextPage endCursor}
    nodes{createdAt cancelledAt test displayFulfillmentStatus displayFinancialStatus
      totalPriceSet{shopMoney{amount}}
      customer{createdAt numberOfOrders}
      refunds{createdAt note refundLineItems(first:50){nodes{quantity subtotalSet{shopMoney{amount}} lineItem{title sku}}}}}}}`;
  const out: any[] = [];
  let after: string | null = null;
  for (let page = 0; page < 100; page++) {
    const d: any = await gql(store, token, q, { q: `created_at:>='${fromIso}'`, after });
    out.push(...d.orders.nodes);
    if (!d.orders.pageInfo.hasNextPage) break;
    after = d.orders.pageInfo.endCursor;
  }
  return out.filter(o => !o.test);
}

/** New vs returning per day. An order is from a NEW customer when the customer record was made within a day before it
 * (their first order makes the record) or they have only one order; otherwise RETURNING. Guest orders count apart. */
export function foldCustomers(orders: any[], dayOf: (ms: number) => string) {
  const out = new Map<string, { orders: number; newC: number; returning: number; guest: number; newSales: number; returningSales: number }>();
  for (const o of orders) {
    if (o.cancelledAt) continue;
    const d = dayOf(Date.parse(o.createdAt)), x = out.get(d) || { orders: 0, newC: 0, returning: 0, guest: 0, newSales: 0, returningSales: 0 };
    const amt = num(o.totalPriceSet && o.totalPriceSet.shopMoney && o.totalPriceSet.shopMoney.amount);
    x.orders++;
    if (!o.customer) x.guest++;
    else {
      const made = Date.parse(o.customer.createdAt), at = Date.parse(o.createdAt);
      const isNew = num(o.customer.numberOfOrders) <= 1 || (made <= at && at - made < 86400000);
      if (isNew) { x.newC++; x.newSales += amt; } else { x.returning++; x.returningSales += amt; }
    }
    out.set(d, x);
  }
  for (const x of out.values()) { x.newSales = r2(x.newSales); x.returningSales = r2(x.returningSales); }
  return out;
}

/** Refunds of these orders by product (count, units, amount) and by reason note. */
export function foldRefunds(orders: any[]) {
  const prod: Record<string, { units: number; amount: number }> = {}, notes: Record<string, number> = {};
  let refunds = 0, amount = 0;
  for (const o of orders) for (const rf of o.refunds || []) {
    refunds++;
    const note = String(rf.note || '').trim().slice(0, 60) || 'no reason given';
    notes[note] = (notes[note] || 0) + 1;
    for (const li of (rf.refundLineItems && rf.refundLineItems.nodes) || []) {
      const k = String((li.lineItem && (li.lineItem.title || li.lineItem.sku)) || 'unknown').slice(0, 80), a = num(li.subtotalSet && li.subtotalSet.shopMoney && li.subtotalSet.shopMoney.amount);
      const p = prod[k] || (prod[k] = { units: 0, amount: 0 });
      p.units += num(li.quantity); p.amount = r2(p.amount + a); amount += a;
    }
  }
  const orderCount = orders.filter(o => !o.cancelledAt).length;
  return { orders: orderCount, refunds, amount: r2(amount), rate: orderCount ? r2(refunds / orderCount * 100) : 0,
    products: Object.entries(prod).sort((a, b) => b[1].amount - a[1].amount).slice(0, 20).map(([name, v]) => ({ name, ...v })),
    reasons: Object.entries(notes).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([note, n]) => ({ note, n })) };
}

/** Orders still to ship, and how many of them are late (placed more than `lateDays` ago). */
export function foldFulfilment(orders: any[], nowMs: number, lateDays = 2) {
  const open = orders.filter(o => !o.cancelledAt && /UNFULFILLED|PARTIALLY_FULFILLED|IN_PROGRESS|ON_HOLD|SCHEDULED/.test(String(o.displayFulfillmentStatus || '')));
  const late = open.filter(o => nowMs - Date.parse(o.createdAt) > lateDays * 86400000);
  const oldest = open.reduce((m, o) => Math.min(m, Date.parse(o.createdAt)), Infinity);
  const shippedToday = orders.filter(o => /^FULFILLED$/.test(String(o.displayFulfillmentStatus || '')) && nowMs - Date.parse(o.createdAt) < 86400000).length;
  return { waiting: open.length, late: late.length, oldestHours: isFinite(oldest) ? Math.round((nowMs - oldest) / 3600000) : 0, fulfilledLast24h: shippedToday };
}

/** Abandoned checkouts created since `fromIso`, per day: how many and the value left in them. */
export async function abandonedCheckouts(store: string, token: string, fromIso: string, dayOf: (ms: number) => string) {
  const out = new Map<string, { count: number; value: number }>();
  let url = `https://${storeHost(store)}/admin/api/${SHOP_API_VERSION}/checkouts.json?limit=250&created_at_min=${encodeURIComponent(fromIso)}`;
  for (let page = 0; page < 50 && url; page++) {
    const r = await call('Shopify abandoned checkouts', url, { headers: { 'X-Shopify-Access-Token': token.trim() } }, 4, 2500);
    const j = await r.json() as { checkouts?: any[] };
    for (const c of j.checkouts || []) {
      if (c.completed_at) continue;
      const d = dayOf(Date.parse(c.created_at)), x = out.get(d) || { count: 0, value: 0 };
      x.count++; x.value = r2(x.value + num(c.total_price)); out.set(d, x);
    }
    const m = String(r.headers.get('link') || '').match(/<([^>]+)>;\s*rel="next"/);
    url = m ? m[1] : '';
  }
  return out;
}

/** Sessions and conversion per day through ShopifyQL (needs the read_reports scope; fails clearly without it).
 * ShopifyQL came back in Admin API 2025-10 with a new shape (tableData.rows, parseErrors as strings); 2024-10's old
 * TableResponse fragment is refused (1 Dec), so this one call uses 2025-10. Rows may be objects or arrays: read both. */
export const SHOPIFYQL_VERSION = '2025-10';
export async function sessionsByDay(store: string, token: string, days = 30) {
  const q = `{shopifyqlQuery(query:"FROM sessions SHOW sessions, conversion_rate TIMESERIES day SINCE -${days}d UNTIL today"){
    tableData{columns{name} rows} parseErrors}}`;
  const d: any = await gql(store, token, q, {}, SHOPIFYQL_VERSION);
  const r = d && d.shopifyqlQuery;
  if (!r) throw new Error('ShopifyQL: no answer');
  if (r.parseErrors && r.parseErrors.length) throw new Error('ShopifyQL: ' + r.parseErrors.map((e: any) => typeof e === 'string' ? e : e.message).join('; '));
  const td = r.tableData || {};
  const cols = (td.columns || []).map((c: any) => String(c.name));
  let rows: any = td.rows ?? td.rowData ?? [];
  if (typeof rows === 'string') { try { rows = JSON.parse(rows); } catch { rows = []; } }
  const out = new Map<string, { sessions: number; conversion: number }>();
  for (const row of Array.isArray(rows) ? rows : []) {
    const o: Record<string, any> = Array.isArray(row) ? {} : { ...row };
    if (Array.isArray(row)) cols.forEach((c: string, i: number) => { o[c] = row[i]; });
    const day = String(o.day || o.date || '').slice(0, 10);
    if (day) out.set(day, { sessions: num(o.sessions), conversion: r2(num(o.conversion_rate) * (num(o.conversion_rate) <= 1 ? 100 : 1)) });
  }
  return out;
}
