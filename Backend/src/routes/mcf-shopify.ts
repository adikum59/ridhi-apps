/* The Shopify half of MCF create: "in progress" after Amazon has the parcel (Pricing-API/Mcf.gs mcfMarkShopInProgress_ +
 * shopifyMarkInProgress_).
 *
 * DELIBERATELY UNABLE TO FAIL THE MCF ORDER. By the time this runs the parcel is booked with Amazon and money is committed; reporting a
 * failure for something that succeeded invites the next move, pressing the button again. So markShopInProgress NEVER throws: every outcome
 * comes back as data on the answer's `shop` field, and the caller shows it.
 *
 *   off      { ok:false, off:true, note }       env SHOPIFY_INPROGRESS is not 'on' (any case): nothing was called
 *   skipped  { ok:true, skipped:true, note }    the order id is not a Shopify number (an IMP-… imported order, REPL-…, CC-…): Shopify never had it
 *   already  { ok:true, already:true, note }    no OPEN fulfilment order on it (a second run finds nothing to move)
 *   moved    { ok:true, moved:[{ id, status }] } what Shopify itself says each fulfilment order became
 *   failed   { ok:false, error, moved? }        anything else, cut to 220 characters; `moved` only when some were moved before the failure
 *
 * Reading goes through the existing read client (lib/shopify.ts, REST, with its time limits and request budget); the one write goes through
 * lib/shopify-gql.ts. Only fulfilment orders that are OPEN are touched. */

import type { Env, Brand } from '../lib/env.ts';
import { createShopifyClient, type ShopifyClient } from '../lib/shopify.ts';
import { createShopifyProgress, type ShopifyProgress } from '../lib/shopify-gql.ts';
import { withTimeout } from '../lib/with-timeout.ts';
import { messageOf } from './mcf-core.ts';

export interface ShopStep {
  ok: boolean;
  off?: true; skipped?: true; already?: true;
  note?: string; error?: string;
  moved?: { id: unknown; status: string }[];
}

export interface ShopifyStepDeps {
  env: Env;
  /** reads the fulfilment orders; built from env when absent */
  shopify?: ShopifyClient;
  /** the one write; built from env when absent */
  progress?: ShopifyProgress;
  /** the whole step's time limit */
  timeoutMs?: number;
}

export const SHOPIFY_STEP_TIMEOUT_MS = 30_000;
const MAX_OPEN = 10;
const NUMERIC_ID = /^\d{1,20}$/;

export const NOTE_OFF = 'Shopify "in progress" is switched off (setting SHOPIFY_INPROGRESS).';
export const NOTE_SKIPPED = 'Not a Shopify-fetched order — nothing to move.';
export const NOTE_ALREADY = 'No open fulfilment order on this Shopify order.';

/** Is the step armed? (mcfMarkShopInProgress_: String(prop_('SHOPIFY_INPROGRESS')).toLowerCase() === 'on'.) */
export const inProgressOn = (env: Env): boolean => String(env('SHOPIFY_INPROGRESS') || '').toLowerCase() === 'on';

/** Move the order's open fulfilment orders to "in progress". Never throws. */
export async function markShopInProgress(order: { id: unknown; shop: Brand }, d: ShopifyStepDeps): Promise<ShopStep> {
  const moved: { id: unknown; status: string }[] = [];
  try {
    if (!inProgressOn(d.env)) return { ok: false, off: true, note: NOTE_OFF };
    return await withTimeout(async (): Promise<ShopStep> => {
      // An IMPORTED order (Etsy, CPC Shopify) has an id like "IMP-…" and does not exist in this Shopify store at all.
      const id = String(order.id || '').trim();
      if (!NUMERIC_ID.test(id)) return { ok: true, skipped: true, note: NOTE_SKIPPED };

      const shopify = d.shopify || createShopifyClient({ env: d.env, tries: 2, timeoutMs: 10_000, budget: 6 });
      const progress = d.progress || createShopifyProgress({ env: d.env });
      const page = await shopify.get(order.shop, '/orders/' + id + '/fulfillment_orders.json');
      const all = page.json.fulfillment_orders;
      if (all !== undefined && all !== null && !Array.isArray(all)) throw new Error('Shopify sent fulfilment orders that are not a list.');
      const open = ((all || []) as any[]).filter(f => String(f?.status || '').toLowerCase() === 'open');
      if (!open.length) return { ok: true, already: true, note: NOTE_ALREADY };
      if (open.length > MAX_OPEN) throw new Error(`Shopify lists ${open.length} open fulfilment orders on one order; that is not believed.`);

      for (const f of open) {
        const fid = String(f?.id ?? '');
        if (!NUMERIC_ID.test(fid)) throw new Error('Shopify sent a fulfilment order id that is not a number.');
        const r = await progress.reportProgress(order.shop, fid);
        moved.push({ id: f.id, status: r.status });
      }
      return { ok: true, moved };
    }, d.timeoutMs ?? SHOPIFY_STEP_TIMEOUT_MS, 'moving the Shopify order to in progress');
  } catch (e) {
    return { ok: false, error: messageOf(e).slice(0, 220), ...(moved.length ? { moved } : {}) };
  }
}
