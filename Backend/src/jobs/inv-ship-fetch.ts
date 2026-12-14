/* INVENTORY SHIPMENTS · reading Amazon (through the gateway, nothing else). Classic inbound v0 shipments + their items, and AWD
 * shipments + their details. Every call has a timeout; every loop has a page limit and a time limit; a repeated page token, a page
 * limit reached, a time limit reached or an answer that is not the expected shape is an ERROR (the job then writes nothing), never
 * a quietly shorter list. The old step swallowed a failed items call and wrote the shipment with no lines: not any more.
 *
 * Two answers are not faults and are told as warnings: a shipment whose items/detail Amazon says do not exist (404), and an AWD role
 * that is not granted (403 on the AWD list): the classic shipments are then still used. */

import { AmazonError, ThrottledError, type AmazonGateway } from '../lib/gateway.ts';
import type { Brand } from '../lib/env.ts';
import { withTimeout } from '../lib/with-timeout.ts';
import { AWD_KEEP, SHIP_ALL_STATUSES, SHIP_KEEP, SHIP_MONTHS, DAY, type AwdHead, type ClassicHead } from './inv-ship-rules.ts';

export const MAX_LIST_PAGES = 200;      // the old guard; reaching it is now a refusal
export const MAX_ITEM_PAGES = 50;
export const MAX_AWD_PAGES = 100;
export const MAX_SHIPMENTS = 5000;      // classic or AWD, per brand

export class RunOutOfTime extends Error {
  constructor(what: string) { super(`out of time while ${what}; nothing was written`); }
}

export interface FetchEnv {
  gw: AmazonGateway;
  brand: Brand;
  marketplace: string;
  now: () => number;
  /** ms since epoch; no new Amazon call starts after it */
  deadline: number;
  callMs: number;
  job: string;
  warnings: string[];
}

async function call<T>(f: FetchEnv, op: Parameters<AmazonGateway['call']>[0], req: Parameters<AmazonGateway['call']>[2], what: string): Promise<T> {
  if (f.now() > f.deadline) throw new RunOutOfTime(what);
  return withTimeout(() => f.gw.call<T>(op, f.brand, req, { dataset: 'inbound-shipments', job: f.job }), f.callMs, what);
}
const isStatus = (e: unknown, s: number) => e instanceof AmazonError && e.status === s;
const obj = (x: unknown): Record<string, any> | null => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, any>) : null);

/** Classic shipments updated in the last 5 months, statuses kept (INV_SHIP_KEEP), one entry per shipment id. */
export async function listClassic(f: FetchEnv): Promise<ClassicHead[]> {
  const after = new Date(f.now() - SHIP_MONTHS * 30 * DAY).toISOString(), before = new Date(f.now()).toISOString();
  const out: ClassicHead[] = [], ids = new Set<string>(), tokens = new Set<string>();
  let next: string | null = null, pages = 0, noId = 0;
  do {
    if (++pages > MAX_LIST_PAGES) throw new Error(`the shipment list went past ${MAX_LIST_PAGES} pages; refusing to use a cut list`);
    const r: unknown = await call<unknown>(f, 'inboundV0.getShipments', {
      path: '/fba/inbound/v0/shipments',
      query: next
        ? { MarketplaceId: f.marketplace, QueryType: 'NEXT_TOKEN', NextToken: next }
        : { MarketplaceId: f.marketplace, QueryType: 'DATE_RANGE', ShipmentStatusList: SHIP_ALL_STATUSES, LastUpdatedAfter: after, LastUpdatedBefore: before },
    }, `shipment list page ${pages}`);
    const p = obj(obj(r)?.payload);
    if (!p) throw new Error(`Amazon's shipment list page ${pages} had no payload`);
    if (p.ShipmentData !== undefined && !Array.isArray(p.ShipmentData)) throw new Error(`Amazon's shipment list page ${pages} was not a list`);
    for (const raw of (p.ShipmentData as unknown[] | undefined) || []) {
      const s = obj(raw);
      if (!s) continue;
      const code = String(s.ShipmentStatus || '').toUpperCase();
      if (!Object.hasOwn(SHIP_KEEP, code)) continue;
      const id = String(s.ShipmentId || '');
      if (!id) { noId++; continue; }
      if (ids.has(id)) continue;
      ids.add(id);
      out.push({ id, name: String(s.ShipmentName || ''), status: SHIP_KEEP[code] });
    }
    if (out.length > MAX_SHIPMENTS) throw new Error(`more than ${MAX_SHIPMENTS} shipments; refusing`);
    const nt: string | null = typeof p.NextToken === 'string' && p.NextToken ? p.NextToken : null;
    if (nt && tokens.has(nt)) throw new Error('Amazon repeated a page token in the shipment list; refusing a looping list');
    if (nt) tokens.add(nt);
    next = nt;
  } while (next);
  if (noId) f.warnings.push(`${noId} listed shipment(s) had no id and were skipped`);
  return out;
}

/** All items of one classic shipment. `missing` = Amazon says the shipment has no items resource (404). */
export async function classicItems(f: FetchEnv, id: string): Promise<{ items: unknown[]; missing: boolean }> {
  const items: unknown[] = [], tokens = new Set<string>();
  let next: string | null = null, pages = 0;
  do {
    if (++pages > MAX_ITEM_PAGES) throw new Error(`shipment ${id}: items went past ${MAX_ITEM_PAGES} pages; refusing`);
    let r: unknown;
    try {
      r = await call<unknown>(f, 'inboundV0.getShipmentItems', next
        ? { path: '/fba/inbound/v0/shipmentItems', query: { MarketplaceId: f.marketplace, QueryType: 'NEXT_TOKEN', NextToken: next } }
        : { path: `/fba/inbound/v0/shipments/${encodeURIComponent(id)}/items`, query: { MarketplaceId: f.marketplace } }, `items of ${id}`);
    } catch (e) {
      if (pages === 1 && isStatus(e, 404)) { f.warnings.push(`shipment ${id}: Amazon has no items for it (404)`); return { items: [], missing: true }; }
      throw e;
    }
    const p = obj(obj(r)?.payload);
    if (!p) throw new Error(`shipment ${id}: Amazon's items answer had no payload`);
    if (p.ItemData !== undefined && !Array.isArray(p.ItemData)) throw new Error(`shipment ${id}: Amazon's items were not a list`);
    items.push(...((p.ItemData as unknown[] | undefined) || []));
    const nt: string | null = typeof p.NextToken === 'string' && p.NextToken ? p.NextToken : null;
    if (nt && tokens.has(nt)) throw new Error(`shipment ${id}: Amazon repeated a page token`);
    if (nt) tokens.add(nt);
    next = nt;
  } while (next);
  return { items, missing: false };
}

/** AWD shipments (statuses INV_AWD_KEEP). `unavailable` = the AWD role is not granted for this login (403): classic only. */
export async function listAwd(f: FetchEnv): Promise<{ list: AwdHead[]; unavailable: boolean }> {
  const out: AwdHead[] = [], ids = new Set<string>(), tokens = new Set<string>();
  let tok: string | null = null, pages = 0;
  do {
    if (++pages > MAX_AWD_PAGES) throw new Error(`the AWD list went past ${MAX_AWD_PAGES} pages; refusing to use a cut list`);
    let r: unknown;
    try {
      r = await call<unknown>(f, 'awd.listInboundShipments', {
        path: '/awd/2024-05-09/inboundShipments',
        query: { maxResults: 200, sortBy: 'UPDATED_AT', sortOrder: 'DESCENDING', nextToken: tok || undefined },
      }, `AWD list page ${pages}`);
    } catch (e) {
      if (pages === 1 && isStatus(e, 403)) { f.warnings.push('AWD is not allowed for this login (403): only classic shipments were read'); return { list: [], unavailable: true }; }
      throw e;
    }
    const a = obj(r);
    if (!a) throw new Error(`Amazon's AWD list page ${pages} was not an object`);
    if (a.shipments !== undefined && !Array.isArray(a.shipments)) throw new Error(`Amazon's AWD list page ${pages} was not a list`);
    for (const raw of (a.shipments as unknown[] | undefined) || []) {
      const s = obj(raw);
      if (!s) continue;
      const code = String(s.shipmentStatus || '').toUpperCase();
      if (!Object.hasOwn(AWD_KEEP, code) || !s.shipmentId) continue;
      const id = String(s.shipmentId);
      if (ids.has(id)) continue;
      ids.add(id);
      out.push({ id, status: AWD_KEEP[code], createdAt: String(s.createdAt || '') });
    }
    if (out.length > MAX_SHIPMENTS) throw new Error(`more than ${MAX_SHIPMENTS} AWD shipments; refusing`);
    const nt: string | null = typeof a.nextToken === 'string' && a.nextToken ? a.nextToken : null;
    if (nt && tokens.has(nt)) throw new Error('Amazon repeated a page token in the AWD list; refusing a looping list');
    if (nt) tokens.add(nt);
    tok = nt;
  } while (tok);
  return { list: out, unavailable: false };
}

/** One AWD shipment's detail (units per SKU). null = Amazon says it does not exist (404). */
export async function awdDetail(f: FetchEnv, id: string): Promise<unknown | null> {
  try {
    const r = await call<unknown>(f, 'awd.getInboundShipment', { path: `/awd/2024-05-09/inboundShipments/${encodeURIComponent(id)}`, query: { skuQuantities: 'SHOW' } }, `AWD shipment ${id}`);
    if (!obj(r)) throw new Error(`AWD shipment ${id}: Amazon's answer was not an object`);
    return r;
  } catch (e) {
    if (isStatus(e, 404)) { f.warnings.push(`AWD shipment ${id}: Amazon says it does not exist (404)`); return null; }
    throw e;
  }
}

export { ThrottledError };
