/* Orders from Shopify, shaped for the shared copy: the port of shopifyOrders_ and shopifyOrderIds_ (Pricing-API/Shopify.gs).
 *
 * Only what ShopifyCache.gs asks for is ported: the DATED ask ("every order placed between two days", used by the first
 * fill and the count check's reload) and the CHANGED-SINCE ask. The by-id ask and the photo pass (opts.photos) are not
 * used by the cache and are not ported. One request less than before: the dated ask also read the store's timezone
 * (/shop.json) for a field the cache never looks at. */

import { dayOf, inWindow, shopWindow, isIsoDay, ShopifyError, type ShopifyClient, type ShopifyStore } from '../lib/shopify.ts';

export interface CacheOrderItem {
  lid: string; rq: number; fq: number | null; cq: number | null; ffl: string; sku: string; name: string; variant: string;
  qty: number; price: number; grams: number; pid: string; vid: string;
}
export interface CacheOrder {
  id: string; upd: string; no: string; at: string; cancelledAt: string; cancelReason: string; fin: string; refUnits: number;
  ff: string; trk: string[]; trkCo: string; trkUrl: string; shippedAt: string; cur: string; total: number; note: string; tags: string;
  ship: { name: string; company: string; a1: string; a2: string; city: string; state: string; zip: string; country: string; phone: string };
  email: string; items: CacheOrderItem[];
}
/** What a "changed since" answer says about a voided order: it has to leave the copy. */
export interface GoneOrder { id: string; upd: string; at: string; gone: 'voided' }
export type OrderOut = CacheOrder | GoneOrder;

export const ORDER_FIELDS = 'id,name,order_number,created_at,cancelled_at,cancel_reason,'
  + 'financial_status,fulfillment_status,currency,updated_at,'
  + 'total_price,shipping_address,email,phone,note,line_items,tags,fulfillments,refunds';

export type OrderMode = 'dates' | 'since';

/** One raw Shopify order into the copy's shape, or null when it is left out. A line-for-line port of the loop body. */
export function mapOrder(o: any, mode: OrderMode, q: { fromIso?: string; toIso?: string; unfulfilled?: boolean }): OrderOut | null {
  if (!o || typeof o !== 'object') return null;
  const fin = String(o.financial_status || '').toLowerCase();
  if (mode === 'since') {
    if (fin === 'voided') return { id: String(o.id), upd: String(o.updated_at || ''), at: dayOf(o), gone: 'voided' };
  } else {
    if (mode === 'dates' && !inWindow(o, q.fromIso as string, q.toIso as string)) return null;
    const ff0 = String(o.fulfillment_status || '').toLowerCase();
    if (q.unfulfilled && ff0 === 'fulfilled') return null;
    if (fin === 'voided') return null;
  }
  const a = o.shipping_address || {};
  const refBy: Record<string, number> = {};
  (o.refunds || []).forEach((rf: any) => {
    (rf.refund_line_items || []).forEach((rl: any) => {
      const k = String(rl.line_item_id || '');
      if (k) refBy[k] = (refBy[k] || 0) + (Number(rl.quantity) || 0);
    });
  });
  let refUnits = 0;
  const items: CacheOrderItem[] = (o.line_items || []).map((li: any) => {
    const lid = li.id ? String(li.id) : '';
    const rq = refBy[lid] || 0;
    refUnits += rq;
    return {
      lid, rq,
      fq: li.fulfillable_quantity == null ? null : Number(li.fulfillable_quantity),
      cq: li.current_quantity == null ? null : Number(li.current_quantity),
      ffl: li.fulfillment_status || '',
      sku: String(li.sku || '').trim(),
      name: li.title || '',
      variant: li.variant_title || '',
      qty: Number(li.quantity) || 0,
      price: Number(li.price) || 0,
      grams: (Number(li.grams) || 0) * (Number(li.quantity) || 0),
      pid: li.product_id ? String(li.product_id) : '',
      vid: li.variant_id ? String(li.variant_id) : '',
    };
  });
  /* Tracking across every fulfilment; cancelled fulfilments dropped (their numbers point at parcels that never went). */
  const trk: string[] = [];
  let trkCo = '', trkUrl = '', shippedAt = '';
  (o.fulfillments || []).forEach((f: any) => {
    if (String(f.status || '').toLowerCase() === 'cancelled') return;
    const list = (f.tracking_numbers && f.tracking_numbers.length) ? f.tracking_numbers : [f.tracking_number];
    list.forEach((t: any) => {
      const s = String(t || '').trim();
      if (s && trk.indexOf(s) < 0) trk.push(s);
    });
    if (!trkCo && f.tracking_company) trkCo = String(f.tracking_company);
    const u = f.tracking_url || (f.tracking_urls && f.tracking_urls[0]);
    if (!trkUrl && u) trkUrl = String(u);
    const c = String(f.created_at || '').slice(0, 10);
    if (c && (!shippedAt || c < shippedAt)) shippedAt = c;
  });
  return {
    id: String(o.id),
    upd: String(o.updated_at || ''),
    no: o.name || ('#' + o.order_number),
    at: String(o.created_at || '').slice(0, 10),
    cancelledAt: String(o.cancelled_at || '').slice(0, 10),
    cancelReason: o.cancel_reason || '',
    fin: o.financial_status || '',
    refUnits,
    ff: String(o.fulfillment_status || 'unfulfilled'),
    trk, trkCo, trkUrl, shippedAt,
    cur: o.currency || 'USD',
    total: Number(o.total_price) || 0,
    note: o.note || '',
    tags: o.tags || '',
    ship: {
      name: a.name || ((a.first_name || '') + ' ' + (a.last_name || '')).trim(),
      company: a.company || '', a1: a.address1 || '', a2: a.address2 || '',
      city: a.city || '', state: a.province_code || a.province || '',
      zip: a.zip || '', country: a.country_code || a.country || '',
      phone: a.phone || o.phone || '',
    },
    email: o.email || '',
    items,
  };
}

export interface OrdersAsk {
  /** 'dates': every order placed between two store-local days. 'since': every order changed since an ISO time. */
  mode: OrderMode;
  fromIso?: string; toIso?: string; unfulfilled?: boolean;
  since?: string; next?: string;
}
export interface OrdersResult {
  mode: OrderMode; n: number; more: boolean; orders: OrderOut[];
  /** Where the NEXT "changed since" starts, on SHOPIFY's clock (its first reply's time, or the newest change it sent if earlier). */
  cursor: string;
  /** When a changed-since ran out of time: where it stopped. */
  next?: string;
}

export const ORDER_PAGES = 300;

/** shopifyOrders_ without the photo pass and the id ask. `ctl.deadlineMs` is on the client's clock. */
export async function fetchOrders(client: ShopifyClient, store: ShopifyStore, q: OrdersAsk, ctl: { deadlineMs?: number; maxPages?: number }): Promise<OrdersResult> {
  let first: string;
  if (q.mode === 'since') {
    if (typeof q.since !== 'string' || !Number.isFinite(Date.parse(q.since))) throw new ShopifyError('request', 'A "changed since" ask needs a real time.');
    first = '/orders.json?status=any&limit=250&fields=' + ORDER_FIELDS + '&updated_at_min=' + encodeURIComponent(q.since);
  } else if (q.mode === 'dates') {
    first = '/orders.json?status=any&limit=250&fields=' + ORDER_FIELDS + (q.unfulfilled ? '&fulfillment_status=unfulfilled' : '') + shopWindow(q.fromIso as string, q.toIso as string);
  } else throw new ShopifyError('request', 'Unknown order ask.');
  const nextPath = (pi: string) => '/orders.json?limit=250&fields=' + ORDER_FIELDS + '&page_info=' + encodeURIComponent(pi);
  const out: OrderOut[] = [];
  let shopNow = 0, newest = 0;
  const w = await client.walk(store, first, nextPath, page => {
    const d = Date.parse(page.date || '');
    if (d && !shopNow) shopNow = d;
    const orders: any[] = Array.isArray(page.json.orders) ? page.json.orders : [];
    if (page.json.orders != null && !Array.isArray(page.json.orders)) throw new ShopifyError('body', `Shopify ${store}: "orders" is not a list.`, { store });
    orders.forEach(o => {
      const u = Date.parse(o && o.updated_at || '');
      if (u && u > newest) newest = u;
    });
    orders.forEach(o => { const m = mapOrder(o, q.mode, q); if (m) out.push(m); });
  }, { maxPages: ctl.maxPages ?? ORDER_PAGES, deadlineMs: ctl.deadlineMs, startPageInfo: q.mode === 'since' && q.next ? String(q.next) : null });
  const cur = shopNow && newest ? Math.min(shopNow, newest) : (shopNow || newest);
  const res: OrdersResult = { mode: q.mode, n: out.length, more: w.more, orders: out, cursor: cur ? new Date(cur).toISOString() : '' };
  if (q.mode === 'since' && w.more && w.next) res.next = w.next;
  return res;
}

export interface OrderIdsResult { days: Record<string, string[]>; more: boolean }
export const ORDER_ID_PAGES = 100;

/** shopifyOrderIds_: the order ids Shopify has for each day placed (voided left out), for the count check. */
export async function fetchOrderIds(client: ShopifyClient, store: ShopifyStore, fromIso: string, toIso: string, ctl: { deadlineMs?: number }): Promise<OrderIdsResult> {
  if (!isIsoDay(fromIso) || !isIsoDay(toIso)) throw new ShopifyError('request', 'The count needs two real dates.');
  const fields = 'id,created_at,financial_status';
  const first = '/orders.json?status=any&limit=250&fields=' + fields + shopWindow(fromIso, toIso);
  const nextPath = (pi: string) => '/orders.json?limit=250&fields=' + fields + '&page_info=' + encodeURIComponent(pi);
  const days: Record<string, string[]> = {};
  const w = await client.walk(store, first, nextPath, page => {
    ((page.json.orders as any[]) || []).forEach(o => {
      if (!inWindow(o, fromIso, toIso)) return;
      if (String(o.financial_status || '').toLowerCase() === 'voided') return;
      const d = dayOf(o);
      (days[d] = days[d] || []).push(String(o.id));
    });
  }, { maxPages: ORDER_ID_PAGES, deadlineMs: ctl.deadlineMs });
  return { days, more: w.more };
}
