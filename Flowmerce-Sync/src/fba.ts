/* Amazon FBA stock for one store (Amazon FBA Inventory API, summaries with details), into fba_stock every 6 hours.
 * One row per seller SKU: fulfillable, inbound (working + shipped + receiving), reserved, unfulfillable. READS ONLY. */

import type { Db } from './db.ts';
import type { Amazon } from './amazon.ts';

const MARKETPLACE = 'ATVPDKIKX0DER';            // amazon.com
const EVERY_MS = 6 * 3_600_000;
const NEEDS_TIME_MS = 8_000;
const PAGE_LIMIT = 100;                         // safety: 100 pages of 50 SKUs

const n = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? Math.max(0, Math.round(x)) : 0; };

export function mapStock(s: any) {
  const d = s.inventoryDetails || {};
  return {
    seller_sku: String(s.sellerSku || '').trim(), fnsku: s.fnSku || null, asin: s.asin || null,
    fulfillable: n(d.fulfillableQuantity), inbound: n(d.inboundWorkingQuantity) + n(d.inboundShippedQuantity) + n(d.inboundReceivingQuantity),
    reserved: n(d.reservedQuantity?.totalReservedQuantity), unfulfillable: n(d.unfulfillableQuantity?.totalUnfulfillableQuantity),
  };
}

export interface FbaResult { store: string; ok: boolean; written: number; done: boolean; skipped?: string; error?: string }

export async function runFba(db: Db, amazon: Amazon, store: string, owner: string, budgetMs = 60_000, trigger = 'schedule', now: () => number = Date.now): Promise<FbaResult> {
  const t0 = now(), left = () => budgetMs - (now() - t0);
  const res: FbaResult = { store, ok: true, written: 0, done: false };
  const js = await db.jobStart(store, 'amazon.fba', 'incremental', owner, trigger);
  if (!js.ok) return { ...res, skipped: js.reason };
  const jobId = js.job_id!, runId = js.run_id!;
  const cursor: Record<string, any> = { ...(js.cursor || {}) };
  if (cursor.at && t0 - Date.parse(cursor.at) < EVERY_MS) { await db.jobFinish(jobId, runId, owner, 'skipped', cursor, 0, 0, 0, null); return { ...res, skipped: 'not due', done: true }; }
  let error: string | null = null;
  try {
    let token: string | null = null, pages = 0;
    for (;;) {
      if (left() < NEEDS_TIME_MS || pages++ >= PAGE_LIMIT) break;
      const q: Record<string, string> = token ? { nextToken: token, marketplaceIds: MARKETPLACE, granularityType: 'Marketplace', granularityId: MARKETPLACE }
        : { details: 'true', granularityType: 'Marketplace', granularityId: MARKETPLACE, marketplaceIds: MARKETPLACE };
      const j: any = await amazon.get('Amazon FBA stock', '/fba/inventory/v1/summaries', q);
      const rows = (j?.payload?.inventorySummaries || []).map(mapStock).filter((r: any) => r.seller_sku);
      if (rows.length) res.written += Number(await db.catIngest(store, 'fba', rows)) || 0;
      token = j?.pagination?.nextToken || null;
      if (!token) { res.done = true; break; }
    }
    if (res.done) cursor.at = new Date(t0).toISOString();
  } catch (e) { error = String((e as Error).message || e).slice(0, 1500); res.ok = false; res.error = error; }
  await db.jobFinish(jobId, runId, owner, error ? (res.written ? 'partial' : 'failed') : (res.done ? 'ok' : 'partial'), cursor, res.written, res.written, amazon.calls, error);
  return res;
}
