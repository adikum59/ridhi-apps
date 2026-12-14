/* Shared by the Shopify job tests: a fake Shopify (paged, with Link headers), a fake Firestore, random order fixtures, and the
 * loader that runs the REAL .gs files in a node:vm so the TypeScript can be compared with them. No network anywhere. */

import vm from 'node:vm';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const gsPath = (f: string) => join(import.meta.dirname, '..', '..', 'Pricing-API', f);
export const haveGs = (...f: string[]) => f.every(x => existsSync(gsPath(x)));

/** A seeded random generator (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r = { next, int: (n: number) => Math.floor(next() * n), pick: <T>(l: T[]): T => l[Math.floor(next() * l.length)], chance: (p: number) => next() < p };
  return r;
}
export type Rng = ReturnType<typeof rng>;

export const SKUS = ['KUR-RED-M', 'KUR-RED-L', 'PNT-BLU-S', 'PNT-BLU-M', 'SHT-WHT-XL', ' pad-sku ', 'dup-1', 'dup-2', 'A', 'B', ''];
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** An ISO time with a store offset, from ms. */
function stamp(ms: number, offMin: number): string {
  const d = new Date(ms + offMin * 60000);
  const sign = offMin < 0 ? '-' : '+', a = Math.abs(offMin);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** One random Shopify order, with every oddity the mapping has a rule for. */
export function randomOrder(r: Rng, id: number, nowMs: number, spanDays: number): any {
  const off = r.pick([-300, -240, 0, 330]);
  const created = nowMs - r.int(spanDays * 86400000);
  const upd = Math.min(nowMs, created + r.int(3 * 86400000));
  const nl = r.int(4);
  const items: any[] = [];
  for (let i = 0; i < nl; i++) {
    items.push({
      id: 9000 + id * 10 + i, sku: r.pick([...SKUS, null as any]), quantity: r.pick([0, 1, 1, 2, 3, '2', null as any]),
      price: r.pick(['10.00', '12.50', 19.99, '0.10', null as any, 'abc', '7.333']), grams: r.pick([0, 100, 250, null as any]),
      title: 'Item ' + i, variant_title: r.pick(['', 'M', null as any]), product_id: r.pick([0, 55, 56]), variant_id: r.pick([0, 77, 78]),
      fulfillable_quantity: r.pick([null as any, 0, 1, 2]), current_quantity: r.pick([null as any, 0, 1, 2]), fulfillment_status: r.pick([null, 'fulfilled', 'partial']),
    });
  }
  const o: any = {
    id, name: r.chance(0.9) ? '#' + (3000 + id) : '', order_number: 3000 + id, created_at: stamp(created, off), updated_at: stamp(upd, off),
    cancelled_at: r.chance(0.12) ? stamp(upd, off) : null, cancel_reason: r.pick([null, 'customer', 'other']),
    financial_status: r.pick(['paid', 'paid', 'pending', 'voided', 'refunded', 'PAID', null]),
    fulfillment_status: r.pick([null, null, 'fulfilled', 'partial']), currency: r.pick(['USD', 'INR', null]), total_price: r.pick(['25.00', '100', null, 'x']),
    shipping_address: r.chance(0.8) ? { first_name: 'A', last_name: 'B', name: r.pick(['', 'Ann Lee']), company: 'Co', address1: '1 Road', address2: '', city: 'Town', province_code: r.pick(['', 'NY']), province: 'New York', zip: '10001', country_code: 'US', country: 'United States', phone: r.pick(['', '555']) } : null,
    email: r.pick(['a@b.com', '', null]), phone: r.pick(['', '123']), note: r.pick(['', 'gift']), tags: r.pick(['', 'vip']), line_items: items,
    refunds: r.chance(0.2) && items.length ? [{ refund_line_items: [{ line_item_id: items[0].id, quantity: 1 }, { line_item_id: null, quantity: 2 }] }] : [],
    fulfillments: r.chance(0.35) ? [
      { status: r.pick(['success', 'cancelled']), tracking_numbers: r.pick([['T1', 'T2', ' T1 '], [], null as any]), tracking_number: r.pick(['T9', null, '']), tracking_company: r.pick(['UPS', '']), tracking_url: r.pick(['http://t/1', null]), tracking_urls: ['http://t/2'], created_at: stamp(upd, off) },
      { status: 'success', tracking_numbers: [], tracking_number: 'T3', created_at: stamp(created, off) },
    ] : [],
  };
  return o;
}

export interface ShopSpec { domain: string; token: string; orders: any[]; products: any[]; pageSize: number; dateHeader?: string }
export interface FakeReply { status: number; headers: Record<string, string>; text: string }

/** A fake Shopify, one per store, picked by the host name. Pages by `pageSize`, Link headers with page_info tokens (odd characters on purpose). */
export class FakeShopify {
  shops: Record<string, ShopSpec>;
  calls: { host: string; path: string }[] = [];
  private tokens = new Map<string, { list: any[]; off: number; key: string; host: string }>();
  private n = 0;
  /** tests: answer the next calls with these instead (status, headers, text) */
  script: FakeReply[] = [];
  constructor(shops: ShopSpec[]) { this.shops = Object.fromEntries(shops.map(s => [s.domain, s])); }

  handle(url: string, headers: Record<string, string>): FakeReply {
    const u = new URL(url);
    this.calls.push({ host: u.host, path: u.pathname + u.search });
    if (this.script.length) return this.script.shift() as FakeReply;
    const shop = this.shops[u.host];
    if (!shop) return { status: 404, headers: {}, text: '{"errors":"Not Found"}' };
    const tok = Object.entries(headers).find(([k]) => k.toLowerCase() === 'x-shopify-access-token')?.[1];
    if (tok !== shop.token) return { status: 401, headers: {}, text: '{"errors":"Invalid API key or access token"}' };
    const m = /\/admin\/api\/[\d-]+\/([a-z]+)\.json$/.exec(u.pathname);
    const kind = m?.[1];
    const q = u.searchParams;
    const base: Record<string, string> = { date: shop.dateHeader || 'Wed, 18 Nov 2026 06:30:00 GMT' };
    if (kind === 'shop') return { status: 200, headers: base, text: JSON.stringify({ shop: { iana_timezone: 'America/New_York' } }) };
    if (kind !== 'orders' && kind !== 'products') return { status: 404, headers: {}, text: '{}' };
    let list: any[], off = 0, key = kind;
    const pi = q.get('page_info');
    if (pi) {
      const t = this.tokens.get(pi);
      if (!t || t.host !== u.host) return { status: 400, headers: {}, text: '{"errors":"Invalid page_info"}' };
      list = t.list; off = t.off; key = t.key;
    } else if (kind === 'orders') {
      list = shop.orders.filter(o => {
        const c = Date.parse(o.created_at), mn = q.get('created_at_min'), mx = q.get('created_at_max'), um = q.get('updated_at_min');
        if (mn && c < Date.parse(mn)) return false;
        if (mx && c > Date.parse(mx)) return false;
        if (um && Date.parse(o.updated_at) < Date.parse(um)) return false;
        if (q.get('fulfillment_status') === 'unfulfilled' && o.fulfillment_status === 'fulfilled') return false;
        return true;
      }).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
    } else list = shop.products.slice();
    const page = list.slice(off, off + shop.pageSize);
    const h = { ...base };
    const links: string[] = [];
    const mk = (o: number, rel: string) => {
      const t = `tk${++this.n}==/+${key}`;
      this.tokens.set(t, { list, off: o, key, host: u.host });
      links.push(`<https://${u.host}/admin/api/2024-10/${kind}.json?limit=250&page_info=${encodeURIComponent(t)}>; rel="${rel}"`);
    };
    if (off > 0) mk(Math.max(0, off - shop.pageSize), 'previous');
    if (off + shop.pageSize < list.length) mk(off + shop.pageSize, 'next');
    if (links.length) h.link = links.join(', ');
    return { status: 200, headers: h, text: JSON.stringify({ [kind]: page }) };
  }

  /** As a fetch() for the TypeScript client. */
  fetch = async (url: any, init: any = {}): Promise<Response> => {
    const r = this.handle(String(url), init.headers || {});
    return new Response(r.text, { status: r.status, headers: r.headers });
  };
}

/** A fake Firestore for the Apps Script: GET a document, POST :commit. */
export class FakeFirestore {
  docs = new Map<string, { json: string; at: number }>();
  commits: any[][] = [];
  handle(url: string, opts: any): FakeReply {
    const root = '/databases/(default)/documents';
    const i = url.indexOf(root);
    const rest = url.slice(i + root.length);
    if (rest.startsWith(':commit')) {
      const writes = JSON.parse(opts.payload).writes;
      this.commits.push(writes);
      for (const w of writes) {
        if (w.delete) this.docs.delete(w.delete.split(root + '/')[1]);
        else this.docs.set(w.update.name.split(root + '/')[1], { json: w.update.fields.json.stringValue, at: Number(w.update.fields.at.integerValue) });
      }
      return { status: 200, headers: {}, text: '{}' };
    }
    const d = this.docs.get(rest.slice(1));
    if (!d) return { status: 404, headers: {}, text: '{}' };
    return { status: 200, headers: {}, text: JSON.stringify({ fields: { json: { stringValue: d.json }, at: { integerValue: String(d.at) } } }) };
  }
}

/** Utilities.formatDate for the formats the .gs files use. */
function formatDate(d: Date, tz: string, fmt: string): string {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d)) p[x.type] = x.value;
  switch (fmt) {
    case 'yyyy-MM-dd': return `${p.year}-${p.month}-${p.day}`;
    case 'yyyy-MM-dd HH:mm': return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
    case 'H': return String(Number(p.hour));
    case 'm': return String(Number(p.minute));
    default: throw new Error('formatDate: format not stubbed ' + fmt);
  }
}

export interface GsWorld { ctx: vm.Context; clock: { ms: number }; run: <T = any>(code: string) => T }

/** The real .gs files in one vm, with Apps Script's services replaced by fakes. */
export function loadGs(files: string[], o: { clock: { ms: number }; shop: FakeShopify; fire?: FakeFirestore; props?: Record<string, string>; sent?: any[]; other?: (url: string, opts: any) => FakeReply }): GsWorld {
  const clock = o.clock;
  class Pinned extends Date {
    constructor(...a: any[]) { if (a.length === 0) super(clock.ms); else super(...(a as [number])); }
    static now() { return clock.ms; }
  }
  const resp = (r: FakeReply) => ({ getResponseCode: () => r.status, getContentText: () => r.text, getHeaders: () => r.headers });
  const props = o.props || {};
  const g: any = {
    Date: Pinned,
    Utilities: { formatDate, sleep() { /* no waiting */ } },
    UrlFetchApp: {
      fetch(url: string, opts: any = {}) {
        if (url.includes('firestore.googleapis.com')) return resp((o.fire as FakeFirestore).handle(url, opts));
        if (o.other && url.includes('supabase.co')) return resp(o.other(url, opts));
        return resp(o.shop.handle(url, opts.headers || {}));
      },
    },
    ScriptApp: { getOAuthToken: () => 'oauth' },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() { /* */ } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => props[k] ?? null, setProperty: (k: string, v: string) => { props[k] = v; } }) },
    Logger: { log() { /* quiet */ } },
    MailApp: { sendEmail: (...a: any[]) => { o.sent?.push(a); } },
    Session: { getScriptTimeZone: () => 'Asia/Kolkata', getEffectiveUser: () => ({ getEmail: () => 'x@y.z' }) },
    prop_: (k: string) => props[k] || '',
    ORDERS_PT: 'America/Los_Angeles',
  };
  const ctx = vm.createContext(g);
  for (const f of files) vm.runInContext(readFileSync(gsPath(f), 'utf8'), ctx, { filename: f });
  return { ctx, clock, run: <T = any>(code: string) => vm.runInContext(code, ctx) as T };
}

/** A value from the vm as plain host JSON, so the two sides can be compared without realm trouble. */
export const plainJson = (v: unknown): any => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
