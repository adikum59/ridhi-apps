/* Shopify Admin REST API, read only, for both stores (SP = Ridhi, CPC = Cotton Print Club).
 *
 * One small client for the jobs that move the Shopify Apps Script files (Pricing-API/Shopify.gs, ShopifySkuSales.gs,
 * ShopifyCache.gs) into the backend. It does what shopifyGet_ did and a little more:
 *
 *   - every call has a timeout (a stuck Shopify never holds a job for ever);
 *   - 429 waits for Retry-After (Shopify's own number), 5xx and network hiccups are tried again a few times;
 *   - a REQUEST BUDGET per client: a job that loops by mistake stops at the budget instead of hammering the store;
 *   - the bucket header (X-Shopify-Shop-Api-Call-Limit) is read, and a nearly full bucket slows the next call down;
 *   - it only ever throws ShopifyError: a short plain sentence, the kind of failure, never the token (every message
 *     is scrubbed), never a raw fetch / JSON error;
 *   - paging (`walk`) follows the Link header, with a page limit and a deadline, and says honestly whether it stopped early.
 *
 * SETTINGS (names only; the values live in the server's secrets, never in code or logs. See .env.example):
 *   SHOPIFY_SP_DOMAIN   SP store, "mystore.myshopify.com" (the admin.shopify.com/store/<handle> form is understood too)
 *   SHOPIFY_SP_TOKEN    SP Admin API access token (shpat_...)
 *   SHOPIFY_CPC_DOMAIN / SHOPIFY_CPC_TOKEN   the same for CPC
 *   SHOPIFY_API_VERSION optional, "YYYY-MM" (default 2024-10, what Shopify.gs used)
 * They are the Apps Script's SHOPIFY_STORE / SHOPIFY_TOKEN (SP) and CPC_SHOPIFY_STORE / CPC_SHOPIFY_TOKEN (CPC). */

import type { Env } from './env.ts';

export type ShopifyStore = 'SP' | 'CPC';
export const SHOPIFY_STORES: readonly ShopifyStore[] = ['SP', 'CPC'];
export const SHOPIFY_API_VERSION = '2024-10';

export type ShopifyErrorKind = 'config' | 'request' | 'auth' | 'rate' | 'http' | 'network' | 'timeout' | 'body' | 'budget';

/** The only error this client throws. `message` is a plain sentence with no secret in it. */
export class ShopifyError extends Error {
  kind: ShopifyErrorKind;
  status?: number;
  store?: ShopifyStore;
  constructor(kind: ShopifyErrorKind, message: string, o: { status?: number; store?: ShopifyStore } = {}) {
    super(message);
    this.name = 'ShopifyError';
    this.kind = kind;
    if (o.status !== undefined) this.status = o.status;
    if (o.store) this.store = o.store;
  }
}

/** Take anything that looks like a Shopify token (or the one in use) out of a text. */
export function scrub(text: string, token = ''): string {
  let s = String(text);
  if (token) s = s.split(token).join('***');
  return s.replace(/shp[a-z]{2}_[A-Za-z0-9]{8,}/g, '***');
}

/* ---------- settings ---------- */

/** The store's domain, as shopifyStore_ read it: https:// and paths dropped, the admin URL form turned into the myshopify
 *  domain, ".myshopify.com" added when missing. Stricter than before in one way: the result must be a plain host name,
 *  so a typo can never send the token to some other address. */
export function normalizeDomain(raw: string): string {
  let s = String(raw ?? '').trim().replace(/^https?:\/\//i, '');
  if (!s) throw new ShopifyError('config', 'The Shopify store domain is empty.');
  const m = s.match(/admin\.shopify\.com\/store\/([^/?#]+)/i);
  if (m) s = m[1] + '.myshopify.com';
  else {
    s = s.replace(/\/.*$/, '');
    if (/^admin\.shopify\.com$/i.test(s)) {
      throw new ShopifyError('config', 'The store setting is the admin URL. Use the myshopify domain instead, e.g. "yourstore.myshopify.com".');
    }
    if (s.indexOf('.myshopify.com') < 0) s += '.myshopify.com';
  }
  if (!/^[a-z0-9][a-z0-9.-]{0,120}\.myshopify\.com$/i.test(s)) {
    throw new ShopifyError('config', 'The Shopify store domain is not a plain "name.myshopify.com" host name.');
  }
  return s;
}

/** The Admin API token: spaces and newlines (a paste brings them) trimmed; the app SECRET (shpss_) refused with a clear
 *  sentence; anything with a space or control character inside refused (it would break the header). */
export function checkToken(raw: string): string {
  const t = String(raw ?? '').trim();
  if (!t) throw new ShopifyError('config', 'The Shopify Admin API access token is missing.');
  if (t.startsWith('shpss_')) throw new ShopifyError('config', "The token setting holds the app's SECRET (shpss_...), not an Admin API access token (shpat_...).");
  if (!/^[\x21-\x7e]{8,200}$/.test(t)) throw new ShopifyError('config', 'The Shopify token has an odd shape (spaces or unusual characters inside).');
  return t;
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** True for a real calendar day written yyyy-MM-dd. */
export function isIsoDay(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = ISO_DAY.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/* ---------- Shopify's own conventions (Shopify.gs) ---------- */

/** The page_info of the "next" link, or null. A link that is there but cannot be read is an error, not "no more pages"
 *  (that would pass a half-read list off as complete). */
export function nextPageInfo(link: string | null | undefined): string | null {
  const m = String(link || '').match(/<[^>]*[?&]page_info=([^>&]+)[^>]*>;\s*rel="next"/);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); }
  catch { throw new ShopifyError('body', 'Shopify sent a next-page link that cannot be read.'); }
}

/** THE QUERY WINDOW (shopWindow_): widened by a day at each end, because the store's own day is not UTC; the exact
 *  trimming is then done on the store-local date (dayOf / inWindow). */
export function shopWindow(fromIso: string, toIso: string): string {
  if (!isIsoDay(fromIso) || !isIsoDay(toIso)) throw new ShopifyError('request', 'The order window needs two real dates (yyyy-MM-dd).');
  const shift = (iso: string, days: number) => new Date(Date.parse(iso + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
  return '&created_at_min=' + encodeURIComponent(shift(fromIso, -1) + 'T00:00:00Z')
    + '&created_at_max=' + encodeURIComponent(shift(toIso, 1) + 'T23:59:59Z');
}
/** The store-local trading date of an order: the first ten characters of created_at (Shopify stamps the STORE's offset). */
export const dayOf = (o: any): string => String((o && o.created_at) || '').slice(0, 10);
export function inWindow(o: any, fromIso: string, toIso: string): boolean {
  const d = dayOf(o);
  return !!d && d >= fromIso && d <= toIso;
}

/* ---------- the client ---------- */

export interface ShopifyPage { json: any; link: string; date: string }

export interface WalkOptions {
  /** Most pages one walk may read (the old code used 80 / 100 / 300 depending on the call). */
  maxPages: number;
  /** Stop after the page that ends past this time (ms, the client's clock). */
  deadlineMs?: number;
  /** Carry on from a page_info a previous walk stopped at. */
  startPageInfo?: string | null;
}
export interface WalkResult {
  pages: number;
  /** true = Shopify has more pages that were NOT read (page limit or deadline). The caller must not treat the result as whole. */
  more: boolean;
  /** Where it stopped (a page_info), when `more`. */
  next: string | null;
}

export interface ShopifyClientOptions {
  env: Env;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** One try's time limit. */
  timeoutMs?: number;
  /** Tries per call (429, 5xx, network each use one). */
  tries?: number;
  /** Most requests (every try counts) this client may make in its life. */
  budget?: number;
  /** Longest answer accepted, in characters. */
  maxBodyChars?: number;
}

export interface ShopifyClient {
  configured(store: ShopifyStore): boolean;
  get(store: ShopifyStore, pathQuery: string): Promise<ShopifyPage>;
  walk(store: ShopifyStore, firstPath: string, nextPath: (pageInfo: string) => string, onPage: (page: ShopifyPage) => void, o: WalkOptions): Promise<WalkResult>;
  /** Requests made so far, and what is left of the budget. */
  used(): number;
  budgetLeft(): number;
}

export const DEFAULTS = { timeoutMs: 20_000, tries: 5, budget: 400, maxBodyChars: 20_000_000 };

const realSleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const PATH_OK = /^\/[A-Za-z0-9_\-./,=&%?+:*]{1,3000}$/;

/** A guard on what is asked: a path under /admin/api, nothing that could change the host or smuggle a header. */
export function checkPath(p: unknown): string {
  if (typeof p !== 'string' || !PATH_OK.test(p) || p.includes('..') || p.includes('//')) {
    throw new ShopifyError('request', 'The Shopify request path is not an allowed one.');
  }
  return p;
}

export function createShopifyClient(o: ShopifyClientOptions): ShopifyClient {
  const f = o.fetch || fetch;
  const sleep = o.sleep || realSleep;
  const now = o.now || Date.now;
  const timeoutMs = o.timeoutMs ?? DEFAULTS.timeoutMs;
  const tries = Math.max(1, Math.min(10, o.tries ?? DEFAULTS.tries));
  const budget = Math.max(1, o.budget ?? DEFAULTS.budget);
  const maxBody = o.maxBodyChars ?? DEFAULTS.maxBodyChars;
  const version = (() => {
    const v = o.env('SHOPIFY_API_VERSION');
    return /^\d{4}-\d{2}$/.test(v) ? v : SHOPIFY_API_VERSION;
  })();
  let used = 0;

  const cfg = (store: ShopifyStore) => {
    if (store !== 'SP' && store !== 'CPC') throw new ShopifyError('request', `Unknown store "${String(store)}".`);
    try {
      return { domain: normalizeDomain(o.env(`SHOPIFY_${store}_DOMAIN`)), token: checkToken(o.env(`SHOPIFY_${store}_TOKEN`)) };
    } catch (e) {
      if (e instanceof ShopifyError) throw new ShopifyError('config', `${store}: ${e.message}`, { store });
      throw new ShopifyError('config', `${store}: the Shopify settings could not be read.`, { store });
    }
  };

  const client: ShopifyClient = {
    configured(store) {
      try { cfg(store); return true; } catch { return false; }
    },

    async get(store, pathQuery) {
      checkPath(pathQuery);
      const { domain, token } = cfg(store);
      const url = `https://${domain}/admin/api/${version}${pathQuery}`;
      let last: ShopifyError = new ShopifyError('network', `Shopify ${store}: no answer.`, { store });
      for (let att = 0; att < tries; att++) {
        if (used >= budget) throw new ShopifyError('budget', `Shopify ${store}: the request budget (${budget}) for this run is used up.`, { store });
        used++;
        let r: Response;
        try {
          r = await f(url, { method: 'GET', headers: { 'X-Shopify-Access-Token': token, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
        } catch (e) {
          const name = String((e as { name?: unknown })?.name || '');
          last = name === 'TimeoutError' || name === 'AbortError'
            ? new ShopifyError('timeout', `Shopify ${store}: no answer within ${Math.round(timeoutMs / 1000)} s.`, { store })
            : new ShopifyError('network', `Shopify ${store}: the connection failed.`, { store });
          if (att < tries - 1) await sleep(1000 * (att + 1));
          continue;
        }
        if (r.status === 429) {
          last = new ShopifyError('rate', `Shopify ${store}: too many requests (429), tried ${att + 1} time(s).`, { status: 429, store });
          const ra = Number(r.headers.get('retry-after'));
          if (att < tries - 1) await sleep(ra > 0 && ra <= 30 ? Math.ceil(ra * 1000) : 2500);
          await r.body?.cancel().catch(() => {});
          continue;
        }
        if (r.status >= 500) {
          last = new ShopifyError('http', `Shopify ${store}: server error ${r.status}.`, { status: r.status, store });
          if (att < tries - 1) await sleep(1000 * (att + 1));
          await r.body?.cancel().catch(() => {});
          continue;
        }
        let text: string;
        try { text = await r.text(); }
        catch { last = new ShopifyError('network', `Shopify ${store}: the answer could not be read.`, { store }); if (att < tries - 1) await sleep(1000 * (att + 1)); continue; }
        if (r.status === 401 || r.status === 403) {
          throw new ShopifyError('auth', `Shopify ${store}: ${r.status}, the token was refused (wrong, revoked or missing a scope).`, { status: r.status, store });
        }
        if (r.status >= 300) {
          throw new ShopifyError('http', `Shopify ${store} ${r.status}: ${scrub(text, token).slice(0, 200)}`, { status: r.status, store });
        }
        if (text.length > maxBody) throw new ShopifyError('body', `Shopify ${store}: the answer is larger than ${maxBody} characters.`, { store });
        let json: any;
        try { json = JSON.parse(text || '{}'); }
        catch { throw new ShopifyError('body', `Shopify ${store}: the answer is not JSON.`, { store }); }
        if (!json || typeof json !== 'object' || Array.isArray(json)) throw new ShopifyError('body', `Shopify ${store}: the answer is not an object.`, { store });
        /* a nearly full bucket ("39/40"): give it a moment before the next call */
        const lim = /^(\d+)\/(\d+)$/.exec(r.headers.get('x-shopify-shop-api-call-limit') || '');
        if (lim && +lim[2] - +lim[1] <= 2) await sleep(1000);
        return { json, link: r.headers.get('link') || '', date: r.headers.get('date') || '' };
      }
      throw last;
    },

    async walk(store, firstPath, nextPath, onPage, w) {
      if (!Number.isInteger(w.maxPages) || w.maxPages < 1) throw new ShopifyError('request', 'A page limit of at least 1 is needed.');
      let pageInfo: string | null = w.startPageInfo ?? null, pages = 0;
      do {
        const page = await client.get(store, pageInfo ? nextPath(pageInfo) : firstPath);
        onPage(page);
        pages++;
        pageInfo = nextPageInfo(page.link);
      } while (pageInfo && pages < w.maxPages && (!w.deadlineMs || now() < w.deadlineMs));
      return { pages, more: !!pageInfo, next: pageInfo };
    },

    used: () => used,
    budgetLeft: () => Math.max(0, budget - used),
  };
  return client;
}
