/* The Amazon side of the inventory snapshot: FBA inventory summaries and AWD inventory, read page by page THROUGH THE GATEWAY
 * (the only way this backend calls Amazon: switches, speed limit, counting). Port of the first two parts of INV_STEPS.inv.
 *
 * Hard rules from InvSync.gs, kept:
 *  - A failed FBA page is retried; if it still fails the run STOPS and the old figures stay. Never a page of zeros: a page that is
 *    not shaped like an answer is a failed page, and a list with no SKU at all is refused.
 *  - The whole list is read inside ONE run (Amazon's page token does not survive a pause). A token Amazon calls expired (400) makes
 *    the list start again from page 1, once.
 * Limits (the .gs had none but its 6-minute stop): every call has a timeout; a page limit; a SKU limit; the run's time budget; a token
 * Amazon repeats is a loop and stops the run.
 * Differences, on purpose:
 *  - the .gs retried a 400/403/404 too; here those are answers, not hiccups, and are not retried (the gateway already retries 429 and 5xx);
 *  - AWD: "not allowed" (401/403) is an empty AWD, as in the .gs, and is said; any OTHER AWD failure stops the run and the old figures
 *    stay (the .gs wrote zeros for every AWD figure after a hiccup), unless the task says args.awdFailOk === true, which keeps what was read;
 *  - a Throttled / Paused / not-owner answer from the gateway is passed on untouched, so the queue can try the task again later. */

import { AmazonError, NotOwnerError, PausedError, ThrottledError, type AmazonGateway } from '../lib/gateway.ts';
import type { Brand } from '../lib/env.ts';
import type { Dataset } from '../lib/controls.ts';
import { withTimeout } from '../lib/with-timeout.ts';
import { dict, type AwdQty, type Dict, type FbaTuple } from './inv-stock-rules.ts';

/** All the job needs of the gateway (tests give a fake). */
export type Caller = Pick<AmazonGateway, 'call'>;
export const JOB = 'inv-stock';
export const FBA_DATASET: Dataset = 'fba-inventory';

export interface AmzOpts {
  gw: Caller;
  brand: Brand;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** one Amazon call, answer and all */
  callTimeoutMs: number;
  /** tries per page (3 pauses of 3 s, 6 s, 9 s between them by default) */
  attempts: number;
  retryDelayMs: number;
  /** the run's end: no new page is asked for after it */
  deadline: number;
  maxPages: number;
  maxSkus: number;
}

const num = (v: unknown): number => { if (typeof v === 'number' && Number.isFinite(v)) return v; const x = Number(v); return Number.isFinite(x) ? x : 0; };
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {});
const text = (e: unknown) => String((e as Error)?.message || e).slice(0, 200);
const statusOf = (e: unknown) => (e instanceof AmazonError ? e.status : 0);
/** Answers a retry cannot change. */
const settled = (s: number) => s === 400 || s === 401 || s === 403 || s === 404;
/** Passed on as they are: the queue (not this job) decides about those. */
const passOn = (e: unknown) => e instanceof ThrottledError || e instanceof PausedError || e instanceof NotOwnerError;

type Tried = { ok: true; res: any } | { ok: false; err: unknown; status: number; tries: number };

async function tryCall(o: AmzOpts, op: 'fbaInventory.getInventorySummaries' | 'awd.listInventory', path: string, query: Record<string, string | number | undefined>,
  what: string, shaped: (res: any) => boolean): Promise<Tried> {
  let last: unknown, tries = 0;
  for (let a = 0; a < o.attempts; a++) {
    if (o.now() > o.deadline) throw new Error(`${what}: the run is over its time budget - old inventory kept`);
    tries++;
    try {
      const res = await withTimeout(() => o.gw.call(op, o.brand, { path, query }, { dataset: FBA_DATASET, job: JOB }), o.callTimeoutMs, what);
      if (!shaped(res)) throw new Error(`${what}: Amazon's answer was not shaped like a page`);
      return { ok: true, res };
    } catch (e) {
      if (passOn(e)) throw e;
      last = e;
      if (settled(statusOf(e))) break;
      if (a + 1 < o.attempts) await o.sleep(o.retryDelayMs * (a + 1));
    }
  }
  return { ok: false, err: last, status: statusOf(last), tries };
}

/* ---------- FBA ---------- */
export interface FbaResult { rows: Dict<FbaTuple>; pages: number; restarted: boolean }

const fbaShaped = (r: any) => !!r && typeof r === 'object' && !!r.payload && typeof r.payload === 'object'
  && (r.payload.inventorySummaries === undefined || Array.isArray(r.payload.inventorySummaries));

export async function fetchFba(o: AmzOpts & { marketplace: string }): Promise<FbaResult> {
  let rows = dict<FbaTuple>(), pages = 0, count = 0, token: string | undefined, restarted = false;
  let seen = new Set<string>();
  for (;;) {
    if (pages >= o.maxPages) throw new Error(`FBA inventory has more than ${o.maxPages} pages - refused, old inventory kept`);
    const r = await tryCall(o, 'fbaInventory.getInventorySummaries', '/fba/inventory/v1/summaries', {
      details: 'true', granularityType: 'Marketplace', granularityId: o.marketplace, marketplaceIds: o.marketplace, nextToken: token,
    }, `FBA inventory page ${pages + 1}`, fbaShaped);
    if (!r.ok) {
      if (token && !restarted && r.status === 400) {        // expired page token: read the list again from page 1, once
        rows = dict<FbaTuple>(); pages = 0; count = 0; token = undefined; restarted = true; seen = new Set();
        continue;
      }
      throw new Error(`FBA inventory page ${pages + 1} failed (${r.tries} ${r.tries === 1 ? 'try' : 'tries'}) - old inventory kept. ${text(r.err)}`);
    }
    for (const it of (r.res.payload.inventorySummaries || []) as any[]) {
      const sku = it?.sellerSku;
      if (typeof sku !== 'string' || !sku) continue;
      const d = obj(it.inventoryDetails), rsv = obj(d.reservedQuantity), unf = obj(d.unfulfillableQuantity), rsh = obj(d.researchingQuantity);
      if (!(sku in rows)) { count++; if (count > o.maxSkus) throw new Error(`FBA inventory has more than ${o.maxSkus} SKUs - refused, old inventory kept`); }
      rows[sku] = [String(it.asin || ''), num(it.totalQuantity), num(d.fulfillableQuantity), num(unf.totalUnfulfillableQuantity),
        num(rsv.totalReservedQuantity), num(rsv.pendingCustomerOrderQuantity), num(d.inboundWorkingQuantity), num(d.inboundShippedQuantity),
        num(d.inboundReceivingQuantity), num(rsh.totalResearchingQuantity)];
    }
    pages++;
    const next = obj(r.res.pagination).nextToken;
    if (next === undefined || next === null || next === '') break;
    if (typeof next !== 'string' || seen.has(next)) throw new Error('FBA inventory: Amazon sent the same page token again - stopped, old inventory kept');
    seen.add(next); token = next;
  }
  if (!count) throw new Error('FBA inventory came back with no SKU at all - refused, old inventory kept');
  return { rows, pages, restarted };
}

/* ---------- AWD ---------- */
export interface AwdResult { map: Dict<AwdQty>; pages: number; note: string }

const awdShaped = (r: any) => !!r && typeof r === 'object' && (r.inventory === undefined || Array.isArray(r.inventory));

export async function fetchAwd(o: AmzOpts & { failOk?: boolean }): Promise<AwdResult> {
  let map = dict<AwdQty>(), pages = 0, token: string | undefined;
  const seen = new Set<string>();
  const out = (note: string): AwdResult => ({ map, pages, note });
  for (;;) {
    if (pages >= o.maxPages) throw new Error(`AWD inventory has more than ${o.maxPages} pages - refused, old inventory kept`);
    let r: Tried;
    try {
      r = await tryCall(o, 'awd.listInventory', '/awd/2024-05-09/inventory', { details: 'SHOW', maxResults: 200, nextToken: token }, `AWD inventory page ${pages + 1}`, awdShaped);
    } catch (e) { if (passOn(e)) throw e; if (o.failOk) return out(text(e)); throw e; }
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) { map = dict<AwdQty>(); return out('AWD not allowed for this login: ' + text(r.err)); }   // as the .gs: empty AWD
      if (o.failOk) return out(`AWD stopped on page ${pages + 1} (${text(r.err)}); what was read so far is used`);
      throw new Error(`AWD inventory page ${pages + 1} failed (${r.tries} ${r.tries === 1 ? 'try' : 'tries'}) - old inventory kept. ${text(r.err)}`);
    }
    for (const it of (r.res.inventory || []) as any[]) {
      if (it && typeof it.sku === 'string' && it.sku) map[it.sku] = { avail: num(it.totalOnhandQuantity), transit: num(it.totalInboundQuantity) };
    }
    pages++;
    const next = r.res.nextToken;
    if (next === undefined || next === null || next === '') break;
    if (typeof next !== 'string' || seen.has(next)) {
      if (o.failOk) return out('AWD sent the same page token again; what was read so far is used');
      throw new Error('AWD inventory: Amazon sent the same page token again - stopped, old inventory kept');
    }
    seen.add(next); token = next;
  }
  return out('');
}
