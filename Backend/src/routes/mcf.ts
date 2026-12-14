/* ?mcf=preview | create | status | recent | track — Amazon MCF (Multi-Channel Fulfilment): shipping a Shopify order out of FBA stock.
 * Apps Script (Code.gs doPost, all POST, all behind the shared key):
 *
 *   if (p.mcf === 'preview') return json_(mcfPreview_(p.order || {}));
 *   if (p.mcf === 'create')  return json_(mcfCreate_(p.order || {}));
 *   if (p.mcf === 'status')  return json_(mcfStatus_(p.mcfId, p.brand));
 *   if (p.mcf === 'recent')  return json_(mcfRecent_());
 *   { mcf: 'track', mcfId, brand }  ->  mcfTrack_(mcfId, brand)      (McfTrack.gs; the line was never added to Code.gs)
 *
 * Ported from Pricing-API/Mcf.gs and McfTrack.gs. The request fields and the answer shapes are the same, so the screens (Shopify Orders,
 * Returns, Creator Orders, India-USA express) need no change:
 *
 *   preview  { mcf, order:{ no, id, at, ship:{name,a1,a2,city,state,zip,country,phone}, items:[{sku,qty}], brand, shop } }
 *              -> { ok, mcfId, previews:[{ speed, ok, fee, cur, weight, arriveBy, unfulfillable:[…] }] }        creates nothing
 *   create   { mcf, order:{ …as above…, speed, comment } }
 *              -> { ok:true, mcfId, already, shop:{…} }      PLACES A REAL PARCEL. `already:true` = Amazon already had this order id
 *   status   { mcf, mcfId, brand }  -> { ok, mcfId, status, trk:[…], trkCo, shippedAt }
 *   recent   { mcf }                -> { ok, at, days:30, orders:[{ id, no, st, at, brand }] }                  both brands, cached 20 minutes
 *   track    { mcf, mcfId, brand }  -> { ok, mcfId, brand, status, received, speed, shown, packages:[{ pkg, trk, carrier, shipDate, eta, state, … }] }
 *
 * EVERY Amazon call goes through the gateway (dataset "mcf", job "route:mcf"). The dataset belongs to Apps Script until backend.controls
 * owner:mcf is set to "backend", so until then every route answers { ok:false, blocked:'owner', error:'Not fetched: "mcf" belongs to
 * apps-script, not this backend.' } and sends nothing.
 *
 * CREATE HAS A SECOND SWITCH. It is the only call here that spends money, so besides owner:mcf = backend it needs the setting
 * MCF_CREATE to be exactly "on":
 *   MCF_CREATE unset or anything but "on" / "dry"  -> { ok:false, blocked:'switch' }                 nothing sent, the gateway is not even asked for
 *   MCF_CREATE = "dry"   -> { ok:false, dry:true, wouldMcfId, wouldSend:{ method, path, body } }  the input is checked and the exact request is shown;
 *                           nothing is sent. ok is FALSE on purpose: the screens save `mcfId` and write "sent to Amazon" on any ok answer.
 *   MCF_CREATE = "on" AND owner:mcf = backend -> the parcel is placed.
 *
 * THE DUPLICATE GUARD (kept exactly): the Amazon order id is DERIVED from the order number ("SHOP-" + its letters and digits, upper case),
 * never generated, so a double click, a retry after a time-out or two people on one list cannot ship an order twice. Amazon refusing a
 * repeat (DuplicateRequest) is the safety net working: it answers { ok:true, already:true }, never an error. A call that times out, or that
 * the gateway retried after a 5xx, may or may not have been placed; the answer says so and a second press is safe for the same reason.
 *
 * THE SHOPIFY HALF: after Amazon has the parcel the Shopify order is moved to "in progress" (mcf-shopify.ts). It can never fail the MCF
 * order: every outcome comes back as data in `shop`. It is OFF unless the setting SHOPIFY_INPROGRESS is "on".
 *
 * A 429 (Amazon's, or our own speed limit) is never an error answer: { ok:false, throttled:true, retryAfterMs, error:"… throttled … try
 * again later" }. The word "throttled" and "429" keep the screens' "Amazon is busy, try again in a minute" message working.
 *
 * Differences from Apps Script, all on purpose, are listed at the top of mcf-core.ts (inputs refused that the .gs let through) and here:
 *   - brand is required and must be SP or CPC (any case); the .gs read everything but "CPC" as SP, and a missing brand as SP;
 *   - status needs an id and a brand; a status answer without the order in it is refused (the .gs answered status "" and the screen saved it);
 *   - track asks Amazon once, not twice, for an order it has just found; an id with a "/" or "?" can no longer be sent;
 *   - recent that cannot be read whole (a list longer than 60 pages, or one brand failing) is an error, never a half list; the .gs cut it short
 *     after 200 pages. The screen already keeps working without it;
 *   - every call has a time limit (30 s; create 60 s) and a failed call never comes back as an empty answer. */

import type { Ctx, Params, Route } from '../lib/router.ts';
import { amazonGateway } from '../lib/router.ts';
import { AmazonError, NotOwnerError, PausedError, ThrottledError, type AmazonGateway, type Req } from '../lib/gateway.ts';
import type { Op } from '../lib/amazon-limits.ts';
import type { Brand } from '../lib/env.ts';
import { marketplaceId } from '../lib/amazon.ts';
import { withTimeout } from '../lib/with-timeout.ts';
import {
  BadAnswer, InputError, MAX_LIST_ORDERS, OUTBOUND, PACKAGE_NUMBER, applyTracking, createBody, findInList, list, lookupId, mapPreview, mapStatus,
  mcfBody, mcfBrand, mcfIdOf, mcfShop, mcfSpeed, messageOf, orderDay, orderNumber, packagesOf, payloadOf, previewBody, recentRows, sortOrders, trackAnswer,
  type RecentOrder,
} from './mcf-core.ts';
import { markShopInProgress, type ShopifyStepDeps } from './mcf-shopify.ts';

export { mcfIdOf, mcfBody, mapPreview, mapStatus, orderNumber, lookupId, mcfBrand, mcfShop, mcfSpeed, InputError, BadAnswer } from './mcf-core.ts';
export { markShopInProgress, inProgressOn } from './mcf-shopify.ts';

export const JOB = 'route:mcf';
export const CALL_TIMEOUT_MS = 30_000;
export const CREATE_TIMEOUT_MS = 60_000;
export const RECENT_DAYS = 30;
export const RECENT_TTL_MS = 1_200_000;      // MCF_RECENT_CACHE_S = 1200 in the .gs
export const FIND_DAYS = 14;                 // mcfFindId_ looks back this far
export const MAX_PAGES = 60;                 // 60 pages of up to 50 orders; the .gs stopped at 200 and said nothing to the caller
const CALL = { dataset: 'mcf', job: JOB } as const;
const BRANDS: readonly Brand[] = ['SP', 'CPC'];

export interface McfRouteDeps extends Pick<ShopifyStepDeps, 'shopify' | 'progress'> {
  callTimeoutMs?: number;
  createTimeoutMs?: number;
  shopifyTimeoutMs?: number;
  recentTtlMs?: number;
}

interface Limits { callMs: number; createMs: number; shopMs: number | undefined; ttlMs: number; shopify: ShopifyStepDeps['shopify']; progress: ShopifyStepDeps['progress'] }

/* ------------------------------------------------------------------ answers */

/** Every way a call can end, as an Apps-Script-shaped answer. Never throws. */
function failed(e: unknown, max = 300): object {
  if (e instanceof ThrottledError) {
    const secs = Math.max(1, Math.ceil(e.retryAfterMs / 1000));
    const text = /Amazon said slow down/.test(e.message)
      ? `Amazon said slow down (HTTP 429, throttled): try again later, in about ${secs} s.`
      : `Amazon calls are throttled by our own speed limit: try again later, in about ${secs} s.`;
    return { ok: false, throttled: true, retryAfterMs: e.retryAfterMs, error: text.slice(0, max) };
  }
  if (e instanceof NotOwnerError) return { ok: false, blocked: 'owner', error: e.message.slice(0, max) };
  if (e instanceof PausedError) return { ok: false, blocked: 'paused', error: e.message.slice(0, max) };
  return { ok: false, error: messageOf(e).slice(0, max) };
}

/** The gateway for one request; its call counts are added to the call log when the work ends. */
async function withGateway<T>(ctx: Ctx, work: (gw: AmazonGateway) => Promise<T>): Promise<T> {
  const gw = await amazonGateway(ctx);
  try { return await work(gw); } finally { await gw.flush(ctx.db); }
}

const call = <T = any>(gw: AmazonGateway, op: Op, brand: Brand, req: Req, ms: number, what: string): Promise<T> =>
  withTimeout(() => gw.call<T>(op, brand, req, CALL), ms, what);

function orderOf(p: Params): Record<string, unknown> {
  const o = p.order;
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new InputError('No order was sent.');
  return o as Record<string, unknown>;
}

/** Amazon's "this id is already an order": a 4xx whose body carries DuplicateRequest (mcfCreate_ looked for that word in the message). */
export function isDuplicate(e: unknown): boolean {
  return e instanceof AmazonError && e.status >= 400 && e.status < 500 && /DuplicateRequest/.test(e.body || e.message);
}

/* ------------------------------------------------------------------ preview / create */

async function preview(p: Params, ctx: Ctx, l: Limits): Promise<object> {
  try {
    const o = orderOf(p);
    const brand = mcfBrand(o.brand);
    const no = orderNumber(o.no);
    const b = mcfBody(o);
    return await withGateway(ctx, async gw => {
      const r = await call(gw, 'outbound.getFulfillmentPreview', brand,
        { method: 'POST', path: OUTBOUND + '/fulfillmentOrders/preview', body: previewBody(b, marketplaceId(ctx.env, brand)) },
        l.callMs, 'asking Amazon for the shipping options');
      return { ok: true, mcfId: mcfIdOf(no), previews: mapPreview(payloadOf(r, 'the shipping options')) };
    });
  } catch (e) { return failed(e); }
}

const CREATE_PATH = OUTBOUND + '/fulfillmentOrders';

async function create(p: Params, ctx: Ctx, l: Limits): Promise<object> {
  try {
    // 1. everything is checked BEFORE anything can be sent, and before the switches are looked at: a bad order is a bad order either way
    const o = orderOf(p);
    const brand = mcfBrand(o.brand);
    const shop = mcfShop(o.shop);
    const speed = mcfSpeed(o.speed);
    const no = orderNumber(o.no);
    const id = mcfIdOf(no);
    const b = mcfBody(o);
    const body = createBody(o, b, { marketplaceId: marketplaceId(ctx.env, brand), id, no, speed, day: orderDay(o.at, ctx.now()) });

    // 2. the second switch (the first, owner:mcf, is the gateway's and is checked again there)
    const mode = ctx.env('MCF_CREATE');
    if (mode === 'dry') {
      return {
        ok: false, dry: true, wouldMcfId: id,
        error: 'DRY RUN (MCF_CREATE=dry): the order is valid and nothing was sent to Amazon.',
        wouldSend: { brand, op: 'outbound.createFulfillmentOrder', method: 'POST', path: CREATE_PATH, body },
      };
    }
    if (mode !== 'on') {
      return { ok: false, blocked: 'switch', error: 'MCF create is switched off on this backend (the setting MCF_CREATE is not "on"). Nothing was sent to Amazon.' };
    }

    // 3. place it
    let already = false;
    await withGateway(ctx, async gw => {
      try {
        await call(gw, 'outbound.createFulfillmentOrder', brand, { method: 'POST', path: CREATE_PATH, body }, l.createMs, 'placing the order with Amazon');
      } catch (e) {
        // A repeat of an order already placed is NOT a failure. Amazon rejecting the duplicate is the safety net doing its job.
        if (!isDuplicate(e)) throw e;
        already = true;
      }
    });
    // 4. the Shopify half: never throws, never changes the answer above
    const shopAnswer = await markShopInProgress({ id: o.id, shop }, { env: ctx.env, shopify: l.shopify, progress: l.progress, timeoutMs: l.shopMs });
    return { ok: true, mcfId: id, already, shop: shopAnswer };
  } catch (e) {
    const m = messageOf(e);
    if (/took longer than \d+ s$/.test(m)) {
      return { ok: false, error: (m + '. Amazon may or may not have placed the order: press Send again, a repeat is safe because the order id is the same.').slice(0, 400) };
    }
    return failed(e, 400);
  }
}

/* ------------------------------------------------------------------ reads */

/** One order, by its exact id. The fallback is mcfTrackById_'s: an id typed by hand with & in it is refused when encoded, so it is tried once
 *  with only its spaces encoded. Only ids made of the characters lookupId allows ever get there, so nothing can change the address. */
async function fetchOrder(gw: AmazonGateway, brand: Brand, id: string, l: Limits): Promise<Record<string, any>> {
  const ask = (path: string) => call(gw, 'outbound.getFulfillmentOrder', brand, { path }, l.callMs, 'asking Amazon about the MCF order');
  try {
    return payloadOf(await ask(OUTBOUND + '/fulfillmentOrders/' + encodeURIComponent(id)), 'this order');
  } catch (e) {
    if (!(e instanceof AmazonError) || e.status !== 400 || !/[^A-Za-z0-9 _.-]/.test(id) || !/^[A-Za-z0-9 _.&-]+$/.test(id)) throw e;
    try {
      return payloadOf(await ask(OUTBOUND + '/fulfillmentOrders/' + id.replace(/ /g, '%20')), 'this order');
    } catch (e1) {
      if (e1 instanceof ThrottledError || e1 instanceof NotOwnerError || e1 instanceof PausedError) throw e1;
      throw new BadAnswer('Amazon will not look up this id (it has characters like & in it): ' + id);
    }
  }
}

/** mcfExists_: the order (its payload) when Amazon has this exact id, null when it says there is none (404; 400 for an id it will not take). */
async function existing(gw: AmazonGateway, brand: Brand, id: string, l: Limits): Promise<Record<string, any> | null> {
  try {
    const r = await call(gw, 'outbound.getFulfillmentOrder', brand, { path: OUTBOUND + '/fulfillmentOrders/' + encodeURIComponent(id) }, l.callMs, 'asking Amazon about the MCF order');
    return payloadOf(r, 'this order');
  } catch (e) {
    if (e instanceof AmazonError && (e.status === 404 || e.status === 400)) return null;
    throw e;
  }
}

/** mcfListSince_: every MCF order of one brand created or changed since a time, newest first. A list that cannot be read whole is an error. */
async function listSince(gw: AmazonGateway, brand: Brand, fromIso: string, l: Limits): Promise<any[]> {
  let out: any[] = [], token = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await call(gw, 'outbound.listAllFulfillmentOrders', brand,
      { path: OUTBOUND + '/fulfillmentOrders', query: { queryStartDate: fromIso, nextToken: token || undefined } }, l.callMs, 'asking Amazon for the MCF orders');
    const pl = payloadOf(r, 'the MCF orders');
    out = out.concat(list(pl.fulfillmentOrders, 'the MCF orders'));
    token = typeof pl.nextToken === 'string' ? pl.nextToken : '';
    if (out.length > MAX_LIST_ORDERS) throw new BadAnswer(`Amazon's MCF list holds over ${MAX_LIST_ORDERS} orders; it is not shown.`);
    if (!token) return sortOrders(out);
  }
  throw new BadAnswer(`Amazon's MCF list is longer than ${MAX_PAGES} pages; it is not shown half-read.`);
}

/** mcfFindId_: the id as typed, then as Sellora makes it (SHOP-…), then a match on the customer's order number among the last 14 days. */
async function findId(gw: AmazonGateway, brand: Brand, asked: string, l: Limits, nowMs: number): Promise<{ id: string; payload?: Record<string, any> } | null> {
  const first = await existing(gw, brand, asked, l);
  if (first) return { id: asked, payload: first };
  const made = mcfIdOf(asked);
  if (made !== asked && made !== 'SHOP-') {
    const second = await existing(gw, brand, made, l);
    if (second) return { id: made, payload: second };
  }
  const orders = await listSince(gw, brand, new Date(nowMs - FIND_DAYS * 86_400_000).toISOString(), l);
  const id = findInList(asked, orders);
  return id ? { id } : null;
}

async function status(p: Params, ctx: Ctx, l: Limits): Promise<object> {
  try {
    const id = lookupId(p.mcfId);
    const brand = mcfBrand(p.brand);
    return await withGateway(ctx, async gw => {
      const r = await call(gw, 'outbound.getFulfillmentOrder', brand, { path: OUTBOUND + '/fulfillmentOrders/' + encodeURIComponent(id) }, l.callMs, 'asking Amazon about the MCF order');
      return mapStatus(id, payloadOf(r, 'this order'));
    });
  } catch (e) { return failed(e); }
}

async function track(p: Params, ctx: Ctx, l: Limits): Promise<object> {
  try {
    if (!(typeof p.mcfId === 'string' || typeof p.mcfId === 'number') || !String(p.mcfId).trim()) {
      return { ok: false, error: 'Give the MCF order id (for example SHOP-RBP8633) or the order number (RBP8633).' };
    }
    const asked = lookupId(p.mcfId);
    const brand = mcfBrand(p.brand);
    return await withGateway(ctx, async gw => {
      const found = await findId(gw, brand, asked, l, ctx.now());
      if (!found) {
        return { ok: false, error: `No MCF order "${asked}" in ${brand} (tried ${asked}, ${mcfIdOf(asked)} and the last ${FIND_DAYS} days). Is it the other brand, or older?` };
      }
      const payload = found.payload || await fetchOrder(gw, brand, found.id, l);
      const pkgs = packagesOf(payload);
      for (const x of pkgs) {
        if (!PACKAGE_NUMBER.test(String(x.pkg))) { x.error = 'The parcel number is not one that can be looked up.'; continue; }
        try {
          const r = await call(gw, 'outbound.getPackageTrackingDetails', brand,
            { path: OUTBOUND + '/tracking', query: { packageNumber: String(x.pkg) } }, l.callMs, 'asking Amazon where the parcel is');
          applyTracking(x, payloadOf(r, 'this parcel'));
        } catch (e) {
          // A refusal that means "come back later" is not swallowed (the .gs threw it too): the answer is "try again later", not "tracking failed".
          if (e instanceof ThrottledError || e instanceof NotOwnerError || e instanceof PausedError) throw e;
          x.error = messageOf(e).slice(0, 300);
        }
      }
      return trackAnswer(found.id, brand, payload, pkgs);
    });
  } catch (e) { return failed(e); }
}

/** mcfRecent_: every MCF order both brands hold from the last 30 days; one shared copy for 20 minutes, one Amazon read at a time. */
function makeRecent(l: Limits): (ctx: Ctx) => Promise<object> {
  let cache: { until: number; value: object } | null = null;
  let inflight: Promise<object> | null = null;
  return async (ctx) => {
    const t = ctx.now();
    if (cache && t < cache.until) return cache.value;
    if (inflight) return inflight;
    const run = (async (): Promise<object> => {
      try {
        const from = new Date(t - RECENT_DAYS * 86_400_000).toISOString();
        const orders: RecentOrder[] = [];
        await withGateway(ctx, async gw => {
          for (const b of BRANDS) orders.push(...recentRows(await listSince(gw, b, from, l), b));
        });
        const value = { ok: true, at: new Date(t).toISOString(), days: RECENT_DAYS, orders };
        cache = { until: t + l.ttlMs, value };
        return value;
      } catch (e) { return failed(e); }
    })();
    inflight = run;
    try { return await run; } finally { if (inflight === run) inflight = null; }
  };
}

/* ------------------------------------------------------------------ the routes */

/** The five routes. Register them: `apiRoutes: [...ROUTES, ...ageRoutes, ...makeMcfRoutes()]`. They answer "belongs to apps-script" and send nothing
 *  until owner:mcf is set to backend; create also needs MCF_CREATE=on. */
export function makeMcfRoutes(deps: McfRouteDeps = {}): Route[] {
  const l: Limits = {
    callMs: deps.callTimeoutMs ?? CALL_TIMEOUT_MS, createMs: deps.createTimeoutMs ?? CREATE_TIMEOUT_MS, shopMs: deps.shopifyTimeoutMs,
    ttlMs: deps.recentTtlMs ?? RECENT_TTL_MS, shopify: deps.shopify, progress: deps.progress,
  };
  const recent = makeRecent(l);
  const r = (value: string, run: Route['run']): Route => ({ name: 'mcf:' + value, method: 'POST', param: 'mcf', value, auth: 'key', run });
  return [
    r('preview', (p, ctx) => preview(p, ctx, l)),
    r('create', (p, ctx) => create(p, ctx, l)),
    r('status', (p, ctx) => status(p, ctx, l)),
    r('recent', (_p, ctx) => recent(ctx)),
    r('track', (p, ctx) => track(p, ctx, l)),
  ];
}
