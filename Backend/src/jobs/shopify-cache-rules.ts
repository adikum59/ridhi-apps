/* The rules of the shared Shopify orders copy, pure and in one place: port of the helpers in Pricing-API/ShopifyCache.gs
 * (scMs_, scDone_, scStrip_, scMerge_) and its settings (SC). Nothing here talks to anyone. The job (shopify-cache-job.ts)
 * and the tests both use these, and the tests run the .gs next to them. */

import { istDay } from './shopify-time.ts';
import type { SinkDoc } from '../lib/doc-sink.ts';

/** The settings of ShopifyCache.gs, with the same values. */
export const SC = {
  ver: 1,                         // = SO_COPY.ver in Replenish-App/src/app/shopify/shopify-copy.js
  startH: 8, endH: 22,            // working hours, IST
  overlapMs: 5 * 60 * 1000,       // every "changed since" starts five minutes before the last one ended
  fillDays: 30,                   // a store with no copy yet is filled with this many days
  keepDays: 90,                   // finished orders older than this leave the shared copy
  stripDays: 60,                  // customer details leave every order older than this
  budget: 5000,                   // writes a day before the job slows to every 30 minutes
  slowEvery: 30,
  alertAfter: 3,                  // failed syncs in a row before one alert
  deadlineMs: 4 * 60 * 1000,
  logMax: 20,
  maxDocBytes: 900000,            // a document this big is refused, loudly (the old Firestore limit was 1 MB)
};
export const CACHE_BRANDS = ['SP', 'CPC'] as const;
export type CacheBrand = (typeof CACHE_BRANDS)[number];
export const META_COLL = 'shopify_cache';
export const DAYS_COLL = 'shopify_cache_days';
export const META_PATH = `${META_COLL}/meta`;
export const dayPath = (b: string, d: string) => `${DAYS_COLL}/${b}_${d}`;

export interface StoreState { cursor?: string; syncedAt?: number; filledFrom?: string; days: Record<string, number> }
export interface Meta {
  v: number; stores: Record<string, StoreState>; log: any[];
  writes?: { day: string; n: number }; prunedDay?: string; countedDay?: string;
}

/** A time text as ms; 0 when it is not a time. */
export function scMs(iso: unknown): number { const t = Date.parse(String(iso || '')); return isNaN(t) ? 0 : t; }

/** A finished order: shipped in full, or cancelled. */
export function scDone(o: any): boolean { return !!o && (String(o.ff || '').toLowerCase() === 'fulfilled' || !!o.cancelledAt); }

/** No name, street, zip, phone or email on a finished order, nor on any order older than 60 days. */
export function scStrip(o: any, nowMs: number): any {
  const old = String(o.at || '') < istDay(nowMs - SC.stripDays * 86400000);
  if (!scDone(o) && !old) return o;
  const s = o.ship || {}, c = JSON.parse(JSON.stringify(o));
  c.email = '';
  c.ship = { name: '', company: '', a1: '', a2: '', city: '', zip: '', phone: '', state: s.state || '', country: s.country || '' };
  return c;
}

/** Merge into one day's orders by id: a removal drops it, an older version never replaces a newer one. Returns how many changed. */
export function scMerge(map: Record<string, any>, incoming: any[] | null | undefined, nowMs: number): number {
  let n = 0;
  (incoming || []).forEach(o => {
    if (!o || !o.id) return;
    const id = String(o.id), had = Object.hasOwn(map, id) ? map[id] : undefined;
    if (o.gone) { if (had) { delete map[id]; n++; } return; }
    if (had && scMs(o.upd) < scMs(had.upd)) return;
    map[id] = scStrip(o, nowMs);
    n++;
  });
  return n;
}

/** scPut_: a document ready to send, refused when it is too big. `at` is when it was made. */
export function putDoc(path: string, obj: unknown, atMs: number): SinkDoc {
  const s = JSON.stringify(obj);
  if (s.length > SC.maxDocBytes) throw new Error(`${path} is ${s.length} bytes — over what one document holds`);
  return { k: 'put', p: path, v: { json: s, at: atMs } };
}
export const delDoc = (path: string): SinkDoc => ({ k: 'delete', p: path });

/** The same text for the same content, whatever the key order. */
export function canon(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v as object).sort().map(k => JSON.stringify(k) + ':' + canon((v as any)[k])).join(',') + '}';
  return JSON.stringify(v) ?? 'null';
}
