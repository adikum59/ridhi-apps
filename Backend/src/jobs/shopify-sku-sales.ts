/* JOB · SHOPIFY SKU SALES (port of Pricing-API/ShopifySkuSales.gs + shopSkuBuild_ in Nightly.gs).
 *
 * Per store (SP = Ridhi, CPC = Cotton Print Club): what sold per SKU in the last 90 days (and the last 30 out of the same
 * walk), and what is on hand per SKU right now. The Replenish screens read it as the cache "shopSku" / "shopSkuCPC".
 *
 *   SHOPIFY_SKU_JOB unset / 'off'   the job does nothing (the default)
 *   SHOPIFY_SKU_JOB = 'dry'         fetches and works the snapshot out, compares it with what ERP data holds now, reports the
 *                                   differences; writes NOTHING
 *   SHOPIFY_SKU_JOB = 'write'       also puts the snapshot (needs Umesh's yes before it is ever set anywhere)
 *
 * WHERE IT GOES. The Apps Script kept this cache in a Google Sheet (cacheWrite_, sheet "shopSku" / "shopSkuCPC"), not in
 * Firestore, so there is nothing to double-write. The snapshot goes to ERP data as ONE document per store, shaped like the
 * Shopify copies: collection "shop_sku_cache", ids "SP" and "CPC", value { json: '<snapshot as text>', at: <ms> }. The
 * snapshot itself is exactly what cacheWrite_ stored. A new collection needs a rule in core.fs_can (and a reader for the
 * screens) before anyone can read it; that is outside this file.
 *
 * Rules kept from the Apps Script:
 *   - cancelled orders and voided orders are not demand; refunds are NOT deducted (a known overstatement, the safe way);
 *   - a window that was not walked to its end is NOT written (half the orders would read as a real 90-day figure);
 *   - stock is read AFTER the sales, and when its walk did not finish the stock is null ("no figure"), never 0 / partial;
 *   - a SKU absent from Shopify is absent from stock, never 0.
 * Added here: a page limit that runs out counts as "not walked to the end" (the old loop stopped silently after 80
 * pages and passed it off as whole), an empty or collapsed result over a good stored copy is refused, and the snapshot
 * size is capped. */

import type { JobDef } from '../lib/tasks.ts';
import type { Env } from '../lib/env.ts';
import { createShopifyClient, inWindow, dayOf, shopWindow, SHOPIFY_STORES, ShopifyError, type ShopifyClient, type ShopifyStore } from '../lib/shopify.ts';
import type { DocSink, DocSource } from '../lib/doc-sink.ts';
import { dayIn, stampIn, TZ_IST, TZ_PT } from './shopify-time.ts';

export type SkuMode = 'off' | 'dry' | 'write';
export const skuMode = (v: string | undefined): SkuMode => (v === 'dry' || v === 'write' ? v : 'off');

export const SKU_COLL = 'shop_sku_cache';
export const SKU_DAYS = 90;
export const SKU_PAGES = 80;
export const SKU_MAX_JSON = 2_500_000;
export const SKU_DEADLINE_MS = 5 * 60 * 1000;

type Pair = [number, number];
export type SkuMap = Record<string, Pair>;
export interface SalesResult { more: boolean; n: number; d: SkuMap; n30?: number; d30?: SkuMap; from30?: string }
export interface StockResult { more: boolean; stock: Record<string, number> }

export interface SkuSnapshot {
  at: string; from: string; to: string; days: number; orders: number; d: SkuMap; shop: ShopifyStore;
  d30: SkuMap | undefined; orders30: number | undefined; from30: string | undefined;
  stock: Record<string, number> | null; stockAt: string;
}

const round2 = (x: number) => Math.round(x * 100) / 100;
/** A map with no inherited keys, so a SKU that is called "constructor" is just a SKU. */
const dict = <T>(): Record<string, T> => Object.create(null);

/** shopifySkuSales_: units and money per SKU over a window (store-local days, both ends included). */
export async function skuSales(client: ShopifyClient, store: ShopifyStore, fromIso: string, toIso: string, deadlineMs?: number): Promise<SalesResult> {
  const fields = 'id,created_at,cancelled_at,financial_status,line_items';
  const first = '/orders.json?status=any&limit=250&fields=' + fields + shopWindow(fromIso, toIso);
  const nextPath = (pi: string) => '/orders.json?limit=250&fields=' + fields + '&page_info=' + encodeURIComponent(pi);
  const out = dict<Pair>(), out30 = dict<Pair>();
  let orders = 0, orders30 = 0;
  /* THE LAST 30 DAYS TOO (Ravi, 29 Sep): an order on or after this day counts in both. */
  const from30 = new Date(Date.parse(toIso + 'T00:00:00Z') - 29 * 86400000).toISOString().slice(0, 10);
  const w = await client.walk(store, first, nextPath, page => {
    if (page.json.orders != null && !Array.isArray(page.json.orders)) throw new ShopifyError('body', `Shopify ${store}: "orders" is not a list.`, { store });
    ((page.json.orders as any[]) || []).forEach(o => {
      if (!inWindow(o, fromIso, toIso)) return;
      if (o.cancelled_at) return;
      if (String(o.financial_status || '').toLowerCase() === 'voided') return;
      orders++;
      const recent = dayOf(o) >= from30;
      if (recent) orders30++;
      (o.line_items || []).forEach((li: any) => {
        const sku = String(li.sku || '').trim(); if (!sku) return;
        const q = Number(li.quantity) || 0;
        const e = out[sku] || (out[sku] = [0, 0]);                  // units, revenue
        e[0] += q;
        e[1] += (Number(li.price) || 0) * q;
        if (recent) { const e3 = out30[sku] || (out30[sku] = [0, 0]); e3[0] += q; e3[1] += (Number(li.price) || 0) * q; }
      });
    });
  }, { maxPages: SKU_PAGES, deadlineMs });
  if (w.more) return { more: true, n: orders, d: out };
  Object.keys(out).forEach(k => { out[k][1] = round2(out[k][1]); });
  Object.keys(out30).forEach(k => { out30[k][1] = round2(out30[k][1]); });
  return { more: false, n: orders, d: out, n30: orders30, d30: out30, from30 };
}

/** shopifyStock_: on-hand units per SKU, summed over every location, off the product variants. */
export async function skuStock(client: ShopifyClient, store: ShopifyStore, deadlineMs?: number): Promise<StockResult> {
  const nextPath = (pi: string) => '/products.json?limit=250&fields=variants&page_info=' + encodeURIComponent(pi);
  const out = dict<number>();
  const w = await client.walk(store, '/products.json?limit=250&fields=variants', nextPath, page => {
    if (page.json.products != null && !Array.isArray(page.json.products)) throw new ShopifyError('body', `Shopify ${store}: "products" is not a list.`, { store });
    ((page.json.products as any[]) || []).forEach(p => {
      (p.variants || []).forEach((v: any) => {
        const sku = String(v.sku || '').trim(); if (!sku) return;
        out[sku] = (out[sku] || 0) + (Number(v.inventory_quantity) || 0);
      });
    });
  }, { maxPages: SKU_PAGES, deadlineMs });
  return { more: w.more, stock: out };
}

/** shopSkuBuild_: one store's snapshot. `more` = the sales were not walked to the end: nothing to write. */
export async function buildSkuSnapshot(client: ShopifyClient, store: ShopifyStore, nowMs: number, deadlineMs: number, clock: () => number): Promise<{ more: true } | { more: false; snap: SkuSnapshot }> {
  const from = dayIn(nowMs - SKU_DAYS * 86400000, TZ_PT), to = dayIn(nowMs, TZ_PT);
  const s = await skuSales(client, store, from, to, deadlineMs - 30000);
  if (s.more) return { more: true };                              // a part-walked window is NOT written
  const st = await skuStock(client, store, deadlineMs - 5000);
  return {
    more: false,
    snap: {
      at: stampIn(nowMs, TZ_IST), from, to, days: SKU_DAYS, orders: s.n, d: s.d, shop: store,
      d30: s.d30, orders30: s.n30, from30: s.from30,
      stock: st.more ? null : st.stock,
      stockAt: st.more ? '' : stampIn(clock(), TZ_IST),
    },
  };
}

/* ---------- the rules before a write, and the comparison for dry ---------- */

/** Why this snapshot must not be written over the stored one (null = fine). */
export function refuseSnapshot(next: SkuSnapshot, stored: SkuSnapshot | null): string | null {
  if (!next || !next.d || typeof next.d !== 'object' || !Number.isFinite(next.orders)) return 'the snapshot is not shaped as expected';
  const n = Object.keys(next.d).length;
  if (stored) {
    const sn = Object.keys(stored.d || {}).length;
    if (next.orders === 0 && Number(stored.orders) > 0) return `no orders came back, but the stored copy has ${stored.orders}`;
    if (sn >= 20 && n < sn / 2) return `${n} SKUs came back where the stored copy has ${sn}`;
  }
  if (JSON.stringify(next).length > SKU_MAX_JSON) return 'the snapshot is larger than one document may be';
  return null;
}

export interface SkuDiff {
  storedAt: string | null;
  orders: [number | null, number];
  skus: [number | null, number];
  onlyNew: number; onlyStored: number; unitsDiffer: number; revenueDiffer: number; stockDiffer: number; stockSkusOnlyNew: number;
  samples: string[];
}
const own = (o: any, k: string) => !!o && Object.prototype.hasOwnProperty.call(o, k);

/** What differs between the snapshot just worked out and the stored one. Same orders and the same minute would give 0 everywhere. */
export function diffSnapshots(next: SkuSnapshot, stored: SkuSnapshot | null): SkuDiff {
  const nd = next.d || {}, sd = stored?.d || {};
  const r: SkuDiff = { storedAt: stored ? String(stored.at || '') : null, orders: [stored ? Number(stored.orders) : null, next.orders],
    skus: [stored ? Object.keys(sd).length : null, Object.keys(nd).length], onlyNew: 0, onlyStored: 0, unitsDiffer: 0, revenueDiffer: 0, stockDiffer: 0, stockSkusOnlyNew: 0, samples: [] };
  if (!stored) return r;
  const note = (s: string) => { if (r.samples.length < 12) r.samples.push(s); };
  for (const k of Object.keys(nd)) {
    if (!own(sd, k)) { r.onlyNew++; note(`${k}: new ${nd[k][0]}u`); continue; }
    if (nd[k][0] !== sd[k][0]) { r.unitsDiffer++; note(`${k}: units ${sd[k][0]} stored, ${nd[k][0]} now`); }
    else if (nd[k][1] !== sd[k][1]) r.revenueDiffer++;
  }
  for (const k of Object.keys(sd)) if (!own(nd, k)) { r.onlyStored++; note(`${k}: only in stored (${sd[k][0]}u)`); }
  if (next.stock && stored.stock) {
    for (const k of Object.keys(next.stock)) {
      if (!own(stored.stock, k)) r.stockSkusOnlyNew++;
      else if (next.stock[k] !== stored.stock[k]) { r.stockDiffer++; note(`${k}: stock ${stored.stock[k]} stored, ${next.stock[k]} now`); }
    }
  }
  return r;
}

/* ---------- the job ---------- */

export interface SkuSalesDeps {
  mode: SkuMode;
  sink: DocSink;
  source: DocSource;
  /** One client per run (it carries the request budget). Default: from the server's settings. */
  client?: (env: Env) => ShopifyClient;
  now?: () => number;
  deadlineMs?: number;
  log?: (line: object) => void;
}

function parseDoc(v: unknown, what: string): SkuSnapshot | null {
  if (v == null) return null;
  const j = (v as any)?.json;
  if (typeof j !== 'string' || !j) return null;
  try { const o = JSON.parse(j); return o && typeof o === 'object' ? o as SkuSnapshot : null; }
  catch { throw new Error(`${what}: the stored copy cannot be read.`); }
}

export function makeShopifySkuSalesJob(d: SkuSalesDeps): JobDef {
  let busy = false;
  return {
    name: 'shopify-sku-sales',
    async run(task, ctx) {
      if (d.mode === 'off') return { rows: 0, details: { skipped: 'SHOPIFY_SKU_JOB is off' } };
      if (busy) return { rows: 0, details: { skipped: 'the last run is still going' } };
      busy = true;
      try {
        const now = d.now || ctx.now || Date.now;
        const stores: ShopifyStore[] = task.brand ? [task.brand] : [...SHOPIFY_STORES];
        const client = (d.client || ((env) => createShopifyClient({ env, now })))(ctx.env);
        const t0 = now(), deadline = t0 + (d.deadlineMs ?? SKU_DEADLINE_MS);
        const report: Record<string, unknown> = {};
        const failures: string[] = [];
        let rows = 0;
        for (const store of stores) {
          if (!client.configured(store)) { report[store] = { skipped: 'Shopify settings missing' }; continue; }
          try {
            const b = await buildSkuSnapshot(client, store, now(), deadline, now);
            if (b.more) { report[store] = { refused: 'the sales were not walked to the end; nothing written' }; failures.push(`${store}: sales walk incomplete`); continue; }
            const stored = parseDoc(await d.source.get(`${SKU_COLL}/${store}`), `${SKU_COLL}/${store}`);
            const why = refuseSnapshot(b.snap, stored);
            const diff = diffSnapshots(b.snap, stored);
            const facts = { mode: d.mode, orders: b.snap.orders, skus: Object.keys(b.snap.d).length, stockSkus: b.snap.stock ? Object.keys(b.snap.stock).length : null, requests: client.used(), diff };
            if (why) { report[store] = { ...facts, refused: why }; failures.push(`${store}: ${why}`); continue; }
            if (d.mode === 'write') {
              await d.sink.put([{ k: 'put', p: `${SKU_COLL}/${store}`, v: { json: JSON.stringify(b.snap), at: now() } }]);
              rows++;
            }
            report[store] = { ...facts, wrote: d.mode === 'write' };
          } catch (e) {
            const msg = e instanceof ShopifyError ? e.message : String((e as Error)?.message || e).slice(0, 200);
            report[store] = { error: msg }; failures.push(`${store}: ${msg}`);
          }
        }
        d.log?.({ job: 'shopify-sku-sales', mode: d.mode, report, ms: now() - t0 });
        /* a failed write run is a failed run (job_runs shows it); a dry run reports its failures in the details instead,
         * so the comparison of the store that did work is not lost */
        if (failures.length && d.mode === 'write') throw new Error(`shopify-sku-sales (write): ${failures.join(' | ')}`.slice(0, 480));
        return { rows, details: { mode: d.mode, stores: report, failures, ms: now() - t0 } };
      } finally { busy = false; }
    },
  };
}
