/* The Amazon MCF (Multi-Channel Fulfillment) job, for one store. Fills mcf_order, mcf_item and mcf_package.
 *
 * Each run, until its time budget is used:
 *   1. LIST   orders Amazon changed since the cursor (10-minute overlap). First run ever: everything since 1 Jun 2026.
 *             Saved as headers. The cursor moves only after the whole list was read (a half-read list is simply read again).
 *   2. DETAIL for orders with no detail yet, or changed since: items and parcels (one Amazon call per order), newest first.
 *   3. TRACK  parcels not delivered yet that were never checked or not for 3 hours (one call per parcel).
 * Every step is safe to repeat. Where the database is the to-do list (mcf_need_detail / mcf_need_tracking), a run that
 * stops on its time limit carries on where it was next time. Nothing personal is read into the database: no names, no
 * addresses; a scan place is "city, state". */

import type { Db } from './db.ts';
import type { Amazon } from './amazon.ts';
import { HttpError } from './http.ts';

export const MCF_FROM = '2026-06-01T00:00:00.000Z';
const OUT = '/fba/outbound/2020-07-01';
const OVERLAP_MS = 10 * 60_000;
const SPEEDS = new Set(['Standard', 'Expedited', 'Priority', 'ScheduledDelivery']);
const BATCH = 10;

export interface McfResult {
  store: string; ok: boolean; skipped?: string; listed: number; detailed: number; tracked: number;
  listDone: boolean; queueEmpty: boolean; error?: string;
}

/** Upper case, no spaces, exactly as on the label. */
export const cleanTracking = (s: unknown): string | null => {
  const t = String(s ?? '').toUpperCase().replace(/\s+/g, '');
  return t || null;
};
const iso = (v: unknown): string | null => {
  if (!v) return null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

export function mapHeader(o: any) {
  return {
    seller_fulfillment_order_id: String(o.sellerFulfillmentOrderId || ''),
    amazon_order_id: o.displayableOrderId ? String(o.displayableOrderId) : null,
    marketplace_id: o.marketplaceId ? String(o.marketplaceId) : null,
    status: o.fulfillmentOrderStatus ? String(o.fulfillmentOrderStatus) : 'UNKNOWN',
    shipping_speed: SPEEDS.has(o.shippingSpeedCategory) ? o.shippingSpeedCategory : null,
    received_at: iso(o.receivedDate),
    status_updated_at: iso(o.statusUpdatedDate),
  };
}

/** getFulfillmentOrder's payload → the order header plus items and parcels. */
export function mapDetail(p: any) {
  const header = mapHeader(p.fulfillmentOrder || {});
  const items = (p.fulfillmentOrderItems || []).map((i: any) => ({
    seller_sku: String(i.sellerSku || ''),
    quantity: Number(i.quantity) || 0,
    cancelled_quantity: Number(i.cancelledQuantity) || 0,
    unfulfillable_quantity: Number(i.unfulfillableQuantity) || 0,
  })).filter((i: any) => i.seller_sku);
  const packages: any[] = [];
  for (const s of p.fulfillmentShipments || []) {
    for (const pk of s.fulfillmentShipmentPackage || []) {
      if (pk.packageNumber == null) continue;
      packages.push({
        package_number: Number(pk.packageNumber),
        amazon_shipment_id: s.amazonShipmentId ? String(s.amazonShipmentId) : null,
        carrier_code: pk.carrierCode ? String(pk.carrierCode) : null,
        tracking_number: cleanTracking(pk.trackingNumber),
        estimated_arrival_at: iso(pk.estimatedArrivalDate || s.estimatedArrivalDate),
        shipped_at: iso(s.shippingDate),
        status: s.fulfillmentShipmentStatus ? String(s.fulfillmentShipmentStatus) : null,
      });
    }
  }
  return { ...header, items, packages };
}

/** getPackageTrackingDetails' payload → one row for mcf_package_update. The delivery address in the answer is never read. */
export function mapTracking(sellerId: string, packageNumber: number, t: any) {
  const events: any[] = (t.trackingEvents || []).filter((e: any) => iso(e.eventDate));
  events.sort((a, b) => Date.parse(b.eventDate) - Date.parse(a.eventDate));
  const newest = events[0];
  const status = t.currentStatus ? String(t.currentStatus) : null;
  const place = newest && newest.eventAddress
    ? [newest.eventAddress.city, newest.eventAddress.state].filter(Boolean).join(', ') || null : null;
  return {
    seller_fulfillment_order_id: sellerId,
    package_number: packageNumber,
    tracking_status: status,
    tracking_number: cleanTracking(t.trackingNumber),
    carrier_code: t.carrierCode ? String(t.carrierCode) : null,
    estimated_arrival_at: iso(t.estimatedArrivalDate),
    delivered_at: status === 'DELIVERED' && newest ? iso(newest.eventDate) : null,
    last_scan_at: newest ? iso(newest.eventDate) : null,
    last_scan_text: newest && newest.eventDescription ? String(newest.eventDescription).slice(0, 300) : null,
    last_scan_place: place,
  };
}

const gone = (e: unknown) => e instanceof HttpError && (e.status === 404 || e.status === 400);

export async function runMcf(db: Db, amazon: Amazon, store: string, owner: string, budgetMs = 120_000,
                             trigger = 'schedule', now: () => number = Date.now): Promise<McfResult> {
  const t0 = now();
  const left = () => budgetMs - (now() - t0);
  const res: McfResult = { store, ok: true, listed: 0, detailed: 0, tracked: 0, listDone: false, queueEmpty: false };
  const js = await db.jobStart(store, 'amazon.mcf', 'incremental', owner, trigger);
  if (!js.ok) return { ...res, skipped: js.reason };
  const jobId = js.job_id!, runId = js.run_id!;
  const cursor: Record<string, any> = { ...(js.cursor || {}) };
  let error: string | null = null;

  try {
    // 1. LIST — orders Amazon changed since the cursor
    const since = cursor.updated_at ? new Date(Date.parse(cursor.updated_at) - OVERLAP_MS).toISOString() : MCF_FROM;
    const listStart = new Date(t0).toISOString();
    let token: string | null = null;
    for (;;) {
      if (left() < budgetMs * 0.3) break;                    // keep time for detail and tracking
      const j: any = await amazon.get('Amazon MCF list', `${OUT}/fulfillmentOrders`, token ? { nextToken: token } : { queryStartDate: since });
      const p = j && j.payload || {};
      const rows = (p.fulfillmentOrders || []).map(mapHeader).filter((r: any) => r.seller_fulfillment_order_id);
      if (rows.length) { await db.mcfIngest(store, rows, runId); res.listed += rows.length; }
      token = p.nextToken || null;
      if (!token) { res.listDone = true; break; }
    }
    if (res.listDone) cursor.updated_at = listStart;

    // 2. DETAIL — items and parcels, and 3. TRACK — parcels not delivered yet.
    // They share the time that is left: detail first for half of it, tracking for the rest, so delivery statuses start
    // arriving at once instead of after every order's detail. Time one step leaves unused goes to the other.
    const stopAt = t0 + budgetMs - 6_000;                    // leave time to save and to finish the run
    const empty = { detail: false, track: false };           // set when a queue has nothing left

    const detailPass = async (until: number) => {
      let pending: any[] = [];
      const flush = async () => { if (pending.length) { await db.mcfIngest(store, pending, runId); pending = []; } };
      while (now() < until) {
        const ids: string[] = await db.mcfNeedDetail(store, 20);
        if (!ids.length) { empty.detail = true; break; }
        const missing: string[] = [];
        for (const id of ids) {
          if (now() >= until) break;
          try {
            const j: any = await amazon.get('Amazon MCF order', `${OUT}/fulfillmentOrders/${encodeURIComponent(id)}`);
            const d = mapDetail(j && j.payload || {});
            if (!d.seller_fulfillment_order_id) d.seller_fulfillment_order_id = id;
            pending.push(d); res.detailed++;
            if (pending.length >= BATCH) await flush();
          } catch (e) { if (gone(e)) missing.push(id); else throw e; }
        }
        await flush();
        if (missing.length) await db.mcfMarkDetail(store, missing);
      }
      await flush();
    };

    const trackPass = async (until: number) => {
      while (now() < until) {
        const work: { o: string; n: number }[] = await db.mcfNeedTracking(store, 20);
        if (!work.length) { empty.track = true; break; }
        const rows: any[] = [];
        for (const w of work) {
          if (now() >= until) break;
          try {
            const j: any = await amazon.get('Amazon MCF tracking', `${OUT}/tracking`, { packageNumber: String(w.n) });
            rows.push(mapTracking(w.o, w.n, j && j.payload || {})); res.tracked++;
          } catch (e) {
            // Amazon has nothing for this parcel (too old or gone): mark it checked so it is not asked every run
            if (gone(e)) rows.push({ seller_fulfillment_order_id: w.o, package_number: w.n }); else throw e;
          }
        }
        if (rows.length) await db.mcfPackageUpdate(store, rows);
      }
    };

    const middle = now() + Math.max(0, stopAt - now()) / 2;
    await detailPass(middle);
    await trackPass(stopAt);
    if (empty.track && !empty.detail) await detailPass(stopAt);   // nothing to track: all the time goes to detail
    if (empty.detail && !empty.track) await trackPass(stopAt);    // nothing left to read: all the time goes to tracking
    res.queueEmpty = empty.detail && empty.track;
  } catch (e) {
    error = String((e as Error).message || e).slice(0, 1500);
    res.ok = false; res.error = error;
  }

  const wrote = res.listed + res.detailed + res.tracked;
  const status = error ? (wrote ? 'partial' : 'failed') : (res.listDone && res.queueEmpty ? 'ok' : 'partial');
  await db.jobFinish(jobId, runId, owner, status, cursor, res.listed + res.detailed + res.tracked, wrote, amazon.calls, error);
  return res;
}
