/* Shopify catalog, stock, refunds and returns for one store, into the Flowmerce tables (migration 23, cat_ingest).
 *
 *  shopify.catalog  shop, locations, collections every hour; products (with variants, pictures, collections and stock) as one full pass a
 *                   day (a pass that runs out of time carries on next run), and in between only the products changed since the last run.
 *                   Products a full pass did not see are marked removed. Then order lines are linked to their product and variant,
 *                   and orders that came from a Meta or Google link get their attribution row.
 *  shopify.refunds  orders that have a refund or a return, oldest change first: refunds with their lines, and returns.
 * READS ONLY. No customer data is read: refund notes, addresses and names are never asked for. */

import type { Db } from './db.ts';
import type { Shopify } from './shopify.ts';

const HOUR = 3_600_000;
const SYNC_EVERY_MS = 55 * 60_000;
const FULL_EVERY_MS = 24 * HOUR;
const REFUNDS_EVERY_MS = 25 * 60_000;
const OVERLAP_MS = 10 * 60_000;
const NEEDS_TIME_MS = 12_000;

const gid = (v: unknown): string => String(v ?? '');
const money = (v: unknown): number | null => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const GRAMS: Record<string, number> = { GRAMS: 1, KILOGRAMS: 1000, OUNCES: 28.3495, POUNDS: 453.592 };

export function mapProduct(p: any, currency: string) {
  const image = p.featuredMedia?.preview?.image?.url || null;
  return {
    external_id: gid(p.id), handle: p.handle || '', title: p.title || '', product_type: p.productType || null, vendor: p.vendor || null,
    tags: p.tags || [], status: String(p.status || 'ACTIVE').toLowerCase(), online_store_url: p.onlineStoreUrl || null, featured_image_url: image,
    seo_title: p.seo?.title || null, seo_description: p.seo?.description || null, src_created_at: p.createdAt || null, src_updated_at: p.updatedAt || null,
    variants: (p.variants?.nodes || []).map((v: any) => {
      const w = v.inventoryItem?.measurement?.weight;
      return {
        external_id: gid(v.id), inventory_item_id: gid(v.inventoryItem?.id) || null, sku: v.sku || null, barcode: v.barcode || null, title: v.title || '',
        price: money(v.price), compare_at_price: money(v.compareAtPrice), cost: money(v.inventoryItem?.unitCost?.amount), currency,
        weight_grams: w && money(w.value) !== null ? Math.round(money(w.value)! * (GRAMS[w.unit] ?? 1)) : null,
        levels: (v.inventoryItem?.inventoryLevels?.nodes || []).map((l: any) => {
          const q: Record<string, number> = Object.fromEntries((l.quantities || []).map((x: any) => [x.name, x.quantity]));
          return { location_external_id: gid(l.location?.id), available: q.available ?? null, on_hand: q.on_hand ?? null, committed: q.committed ?? null, incoming: q.incoming ?? null };
        }),
      };
    }),
    images: (p.media?.nodes || []).filter((m: any) => m && m.image?.url).map((m: any, i: number) => ({ external_id: gid(m.id), url: m.image.url, alt_text: m.alt || null, position: i + 1 })),
    collections: (p.collections?.nodes || []).map((c: any) => gid(c.id)),
  };
}

export const mapCollection = (c: any) => ({ external_id: gid(c.id), handle: c.handle || '', title: c.title || '', kind: c.ruleSet ? 'smart' : 'custom',
  seo_title: c.seo?.title || null, seo_description: c.seo?.description || null });
export const mapLocation = (l: any) => ({ external_id: gid(l.id), name: l.name || '', country: l.address?.countryCode || null, is_active: l.isActive !== false });
export const mapShop = (s: any) => ({ external_id: gid(s.id), name: s.name || '', myshopify_domain: s.myshopifyDomain || '', primary_domain: s.primaryDomain?.host || null,
  timezone: s.ianaTimezone || null, currency: s.currencyCode || null, plan_name: s.plan?.displayName || null });

/** Refunds and returns of one order page. The refund note is never kept (it can hold customer words). */
export function mapRefundOrders(nodes: any[]) {
  const refunds: any[] = [], returns: any[] = [];
  for (const o of nodes) {
    for (const r of o.refunds || []) {
      refunds.push({ external_id: gid(r.id), order_external_id: gid(o.id), created_at: r.createdAt || null,
        amount: money(r.totalRefundedSet?.shopMoney?.amount), currency: r.totalRefundedSet?.shopMoney?.currencyCode || null, reason: null,
        lines: (r.refundLineItems?.nodes || []).map((l: any) => ({ line_external_id: gid(l.lineItem?.id), quantity: l.quantity ?? 0,
          subtotal: money(l.subtotalSet?.shopMoney?.amount), restock_type: l.restockType ? String(l.restockType).toLowerCase() : null })) });
    }
    for (const t of o.returns?.nodes || []) {
      const tr = (t.reverseFulfillmentOrders?.nodes || []).flatMap((x: any) => x.reverseDeliveries?.nodes || []).map((d: any) => d.deliverable?.tracking).find((x: any) => x && x.number);
      const reason = (t.returnLineItems?.nodes || []).map((x: any) => x?.returnReason).find(Boolean);
      returns.push({ external_id: gid(t.id), order_external_id: gid(o.id), status: String(t.status || 'OPEN').toLowerCase(), reason: reason ? String(reason).toLowerCase() : null,
        return_tracking_number: tr?.number || null, return_carrier: tr?.carrierName || null, created_at: null, closed_at: t.closedAt || null });
    }
  }
  return { refunds, returns };
}

export interface CatalogResult { store: string; ok: boolean; written: number; calls: number; done: boolean; skipped?: string; error?: string; notes: string[] }

export async function runCatalog(db: Db, shop: Shopify, owner: string, budgetMs = 120_000, trigger = 'schedule', now: () => number = Date.now): Promise<CatalogResult> {
  const store = shop.cred.code, t0 = now(), left = () => budgetMs - (now() - t0);
  const res: CatalogResult = { store, ok: true, written: 0, calls: 0, done: false, notes: [] };
  const js = await db.jobStart(store, 'shopify.catalog', 'incremental', owner, trigger);
  if (!js.ok) return { ...res, skipped: js.reason };
  const jobId = js.job_id!, runId = js.run_id!;
  const cursor: Record<string, any> = { ...(js.cursor || {}) };
  const startedIso = new Date(t0).toISOString();
  let error: string | null = null;

  const due = !!cursor.pass || !cursor.synced_at || t0 - Date.parse(cursor.synced_at) >= SYNC_EVERY_MS;
  if (!due) { await db.jobFinish(jobId, runId, owner, 'skipped', cursor, 0, 0, 0, null); return { ...res, skipped: 'not due', done: true }; }

  const put = async (kind: string, rows: unknown[]) => { if (rows.length) res.written += Number(await db.catIngest(store, kind, rows)) || 0; };
  // one part failing (a permission the app does not have) must not stop the others; the reason is kept
  const part = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); } catch (e) { const m = `${name}: ${String((e as Error).message || e).slice(0, 300)}`; res.notes.push(m); error = error ? `${error} | ${m}` : m; }
  };

  let currency = String(cursor.currency || '');
  await part('shop', async () => { const s = await shop.shopInfo(); await put('shop', [mapShop(s)]); currency = s.currencyCode || currency; cursor.currency = currency; });
  await part('locations', async () => { await put('location', (await shop.locations()).map(mapLocation)); });
  await part('collections', async () => {
    let after: string | null = null;
    for (;;) { const p = await shop.collectionsPage(after); await put('collection', p.nodes.map(mapCollection)); if (!p.pageInfo.hasNextPage) break; after = p.pageInfo.endCursor; }
  });

  let finished = false;
  await part('products', async () => {
    const full = !!cursor.pass || !cursor.full_at || t0 - Date.parse(cursor.full_at) >= FULL_EVERY_MS;
    if (full && !cursor.pass) cursor.pass = { after: null, started: startedIso };
    const search = full ? null : `updated_at:>='${new Date(Date.parse(cursor.since || cursor.full_at) - OVERLAP_MS).toISOString()}'`;
    let after: string | null = full ? cursor.pass.after : null;
    for (;;) {
      if (left() < NEEDS_TIME_MS) return;                                  // out of time: a full pass remembers where it got to
      const p = await shop.productsPage(search, after);
      await put('product', p.nodes.map(n => mapProduct(n, currency || 'USD')));
      after = p.pageInfo.endCursor;
      if (full) cursor.pass.after = after;
      if (!p.pageInfo.hasNextPage) break;
    }
    if (full) { await db.catIngest(store, 'sweep', [{ before: cursor.pass.started }]); cursor.full_at = cursor.pass.started; delete cursor.pass; }
    cursor.since = startedIso;
    finished = true;
  });
  await part('link', async () => { await db.catIngest(store, 'link', []); await db.catIngest(store, 'attribution', []); });

  if (!cursor.pass && (finished || !error)) cursor.synced_at = startedIso;
  res.calls = shop.calls; res.done = !cursor.pass;
  if (error) { res.ok = false; res.error = String(error).slice(0, 1500); }
  await db.jobFinish(jobId, runId, owner, error ? (res.written ? 'partial' : 'failed') : (res.done ? 'ok' : 'partial'), cursor, res.written, res.written, shop.calls, res.error ?? null);
  return res;
}

const REFUND_FILTER = '(financial_status:refunded OR financial_status:partially_refunded OR return_status:return_requested OR return_status:in_progress OR return_status:returned)';

export async function runRefunds(db: Db, shop: Shopify, owner: string, budgetMs = 120_000, trigger = 'schedule', now: () => number = Date.now): Promise<CatalogResult> {
  const store = shop.cred.code, t0 = now(), left = () => budgetMs - (now() - t0);
  const res: CatalogResult = { store, ok: true, written: 0, calls: 0, done: false, notes: [] };
  const js = await db.jobStart(store, 'shopify.refunds', 'incremental', owner, trigger);
  if (!js.ok) return { ...res, skipped: js.reason };
  const jobId = js.job_id!, runId = js.run_id!;
  const cursor: Record<string, any> = { ...(js.cursor || {}) };
  if (cursor.caught_up_at && t0 - Date.parse(cursor.caught_up_at) < REFUNDS_EVERY_MS) {
    await db.jobFinish(jobId, runId, owner, 'skipped', cursor, 0, 0, 0, null);
    return { ...res, skipped: 'not due', done: true };
  }
  let error: string | null = null;
  try {
    const since = cursor.updated_at ? new Date(Date.parse(cursor.updated_at) - OVERLAP_MS).toISOString() : '2020-01-01T00:00:00Z';
    const search = `updated_at:>='${since}' AND ${REFUND_FILTER}`;
    let after: string | null = null, more = true, last = cursor.updated_at as string | undefined;
    while (more && left() >= NEEDS_TIME_MS) {
      const p = await shop.refundsPage(search, after);
      const { refunds, returns } = mapRefundOrders(p.nodes);
      if (refunds.length) res.written += Number(await db.catIngest(store, 'refund', refunds)) || 0;
      if (returns.length) res.written += Number(await db.catIngest(store, 'return', returns)) || 0;
      if (p.nodes.length) last = p.nodes[p.nodes.length - 1].updatedAt || last;
      more = p.pageInfo.hasNextPage; after = p.pageInfo.endCursor;
    }
    if (last) cursor.updated_at = last;
    res.done = !more;
    if (res.done) cursor.caught_up_at = new Date(t0).toISOString(); else delete cursor.caught_up_at;
  } catch (e) { error = String((e as Error).message || e).slice(0, 1500); res.ok = false; res.error = error; }
  res.calls = shop.calls;
  await db.jobFinish(jobId, runId, owner, error ? (res.written ? 'partial' : 'failed') : (res.done ? 'ok' : 'partial'), cursor, res.written, res.written, shop.calls, error);
  return res;
}
