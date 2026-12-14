/* MCF, the pure part: ids, the request bodies, input checks and the mapping of Amazon's answers. No Amazon, no Shopify, no clock here, so
 * every function can be compared with the real Pricing-API/Mcf.gs and McfTrack.gs (test/mcf-equivalence.test.ts).
 *
 * Ported from Mcf.gs: mcfIdOf_, mcfBody_, the mapping inside mcfPreview_ and mcfStatus_, the body of mcfCreate_;
 * from McfTrack.gs: the mapping inside mcfTrackById_, the match inside mcfFindId_, the rows of mcfRecent_.
 *
 * Differences from the .gs, all on purpose and all of the kind "refuse a doubtful input / a broken answer" (the .gs let them through):
 *   - the order number must have 1 to 35 letters or digits (an Amazon fulfilment order id is at most 40 characters: "SHOP-" and 35).
 *     The .gs would send a longer id and let Amazon refuse it; cutting it short instead could make two orders share one id, so it is refused;
 *   - the country must be a two-letter code. The .gs cut anything to two letters, so "United States" went out as "UN";
 *   - a line with a SKU and a quantity above 0 must have a whole-number quantity up to 10,000 and a SKU of 1 to 50 characters with no
 *     control characters (the .gs sent 2.5, or an empty SKU after trimming, and let Amazon refuse it); at most 50 lines;
 *   - an address field that is neither text nor a number is refused (the .gs wrote "[object Object]" into the address);
 *   - an Amazon answer whose lists are not lists, or whose fee is not a number, is refused (the .gs showed it as empty or as null). */

import type { Brand } from '../lib/env.ts';

export const OUTBOUND = '/fba/outbound/2020-07-01';
export const SPEEDS = ['Standard', 'Expedited', 'Priority'] as const;
export type Speed = typeof SPEEDS[number];

export const MAX_ID_KEY = 35;          // letters and digits after "SHOP-" (Amazon's id limit is 40 characters)
export const MAX_LINES = 50;
export const MAX_QTY = 10_000;
export const MAX_SKU = 50;
export const MAX_PACKAGES = 60;
export const MAX_LIST_ORDERS = 5000;
export const MAX_EVENTS = 200;

/** A request the caller got wrong. The message is a plain sentence meant for the screen. */
export class InputError extends Error {}
/** An answer from Amazon (or Shopify) that cannot be used. Never turned into an empty result. */
export class BadAnswer extends Error {}

const msg = (e: unknown): string => String((e as Error)?.message || e);
export { msg as messageOf };

const CTRL_ALL = /[\u0000-\u001f\u007f]/g;
const CTRL_ANY = /[\u0000-\u001f\u007f]/;

/* ------------------------------------------------------------------ ids */

/** 'SHOP-1042' from Shopify's '#1042'. Literally mcfIdOf_. */
export function mcfIdOf(orderNo: unknown): string {
  return 'SHOP-' + String(orderNo || '').replace(/[^A-Za-z0-9]+/g, '').toUpperCase();
}

/** The order number as sent, checked: a string or number, 1 to 60 characters, no control characters, 1 to 35 letters or digits in it. */
export function orderNumber(v: unknown): string {
  if (typeof v === 'number' && !Number.isFinite(v)) throw new InputError('The order number is not usable.');
  if (typeof v !== 'string' && typeof v !== 'number') throw new InputError('The order has no order number.');
  const s = String(v).trim();
  if (!s) throw new InputError('The order has no order number.');
  if (s.length > 60 || CTRL_ANY.test(s)) throw new InputError('The order number is not usable (too long, or it has control characters).');
  const key = s.replace(/[^A-Za-z0-9]+/g, '');
  if (!key) throw new InputError('The order number has no letters or digits in it.');
  if (key.length > MAX_ID_KEY) throw new InputError(`The order number is too long for an Amazon order id (at most ${MAX_ID_KEY} letters and digits).`);
  return s;
}

/** An MCF id (or an order number such as "#1042") to look up: letters, digits, space and _ . - & #, 1 to 64 characters. Never / ? % or control
 *  characters, so what is typed can only ever be one encoded piece of an address. */
const LOOKUP_ID = /^[A-Za-z0-9 _.&#-]{1,64}$/;
export function lookupId(v: unknown): string {
  const s = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  if (!s) throw new InputError('There is no MCF order id.');
  if (!LOOKUP_ID.test(s)) throw new InputError('That is not an MCF order id (letters, digits, space and _ . - & # only, at most 64).');
  return s;
}

export function mcfBrand(v: unknown): Brand {
  const s = typeof v === 'string' ? v.trim().toUpperCase() : '';
  if (s === 'SP' || s === 'CPC') return s;
  throw new InputError(`The brand must be SP or CPC (got "${String(v ?? '').slice(0, 20)}").`);
}

/** Which Shopify store the order lives in: blank or SP = Ridhi's, CPC = Cotton Print Club's. Anything else is refused. */
export function mcfShop(v: unknown): Brand {
  if (v === undefined || v === null || v === '') return 'SP';
  const s = typeof v === 'string' ? v.trim().toUpperCase() : '';
  if (s === '' || s === 'SP') return 'SP';
  if (s === 'CPC') return 'CPC';
  throw new InputError(`The shop must be blank, SP or CPC (got "${String(v).slice(0, 20)}").`);
}

export function mcfSpeed(v: unknown): Speed {
  const s = v ? (typeof v === 'string' ? v : '?') : 'Standard';
  if ((SPEEDS as readonly string[]).includes(s)) return s as Speed;
  throw new InputError(`Unknown shipping speed "${String(typeof v === 'string' ? v : '?').slice(0, 20)}".`);
}

/** The order day (yyyy-MM-dd), or today's UTC day when none was sent, as the .gs did. */
export function orderDay(v: unknown, nowMs: number): string {
  if (!v) return new Date(nowMs).toISOString().slice(0, 10);
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  if (!m || !d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) {
    throw new InputError('The order date must be a real day written yyyy-MM-dd.');
  }
  return v as string;
}

/* ------------------------------------------------------------------ the body */

export interface McfAddress {
  name: string; addressLine1: string; addressLine2: string | undefined; city: string; stateOrRegion: string; postalCode: string;
  countryCode: string; phone: string | undefined;
}
export interface McfItem { sellerSku: string; sellerFulfillmentOrderItemId: string; quantity: number }
export interface McfBody { address: McfAddress; items: McfItem[] }

/** Text out of a field the way String(v || '') read it, but only text or a number is accepted; control characters become spaces. */
function field(v: unknown, what: string): string {
  if (!v) return '';
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new InputError(`${what} is not usable.`); return String(v); }
  if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
  return v.replace(CTRL_ALL, ' ');
}

/** mcfBody_: the address and item shape both preview and create need. */
export function mcfBody(o: Record<string, unknown>): McfBody {
  const a: Record<string, unknown> = o.ship === undefined || o.ship === null || o.ship === '' ? {} : (o.ship as Record<string, unknown>);
  if (typeof a !== 'object' || Array.isArray(a)) throw new InputError('The order has no usable shipping address.');
  const a1 = field(a.a1, 'The address line'), city = field(a.city, 'The city'), country = field(a.country, 'The country').trim();
  if (!a1.trim() || !city.trim() || !country) throw new InputError('The order has no usable shipping address.');
  if (!/^[A-Za-z]{2}$/.test(country)) throw new InputError(`The shipping country must be a two-letter code (got "${country.slice(0, 20)}").`);

  const raw: unknown = o.items === undefined || o.items === null ? [] : o.items;
  if (!Array.isArray(raw)) throw new InputError('The order lines must be a list.');
  if (raw.length > MAX_LINES) throw new InputError(`The order has ${raw.length} lines; at most ${MAX_LINES} are sent in one parcel.`);
  const kept: { sku: string; qty: number }[] = [];
  for (const i of raw) {
    if (!i || typeof i !== 'object' || Array.isArray(i)) throw new InputError('An order line is not an object.');
    const line = i as Record<string, unknown>;
    // filter(i.sku && Number(i.qty) > 0): a line without a SKU or without a quantity above 0 is left out, as before
    const qtyIn = typeof line.qty === 'number' || typeof line.qty === 'string' ? Number(line.qty) : 0;
    if (!line.sku || !(qtyIn > 0)) continue;
    if (typeof line.sku !== 'string' && typeof line.sku !== 'number') throw new InputError('A SKU must be text.');
    const sku = String(line.sku).trim();
    if (!sku || sku.length > MAX_SKU || CTRL_ANY.test(sku)) throw new InputError(`A SKU is not usable (1 to ${MAX_SKU} characters, no control characters).`);
    if (!Number.isInteger(qtyIn) || qtyIn > MAX_QTY) throw new InputError(`The quantity for ${sku.slice(0, 40)} must be a whole number from 1 to ${MAX_QTY}.`);
    kept.push({ sku, qty: qtyIn });
  }
  if (!kept.length) throw new InputError('No line has a SKU Amazon could ship.');
  return {
    address: {
      name: field(a.name, 'The name').slice(0, 50) || 'Customer',
      addressLine1: a1.slice(0, 60),
      addressLine2: field(a.a2, 'The second address line').slice(0, 60) || undefined,
      city: city.slice(0, 50),
      stateOrRegion: field(a.state, 'The state').slice(0, 150),
      postalCode: field(a.zip, 'The postal code').slice(0, 20),
      countryCode: country.slice(0, 2).toUpperCase(),
      phone: field(a.phone, 'The phone number').slice(0, 20) || undefined,
    },
    items: kept.map((x, n) => ({
      sellerSku: x.sku,
      // Amazon keys its response by this, so it has to be stable AND unique inside the order.
      sellerFulfillmentOrderItemId: String(n + 1),
      quantity: x.qty,
    })),
  };
}

/** The body Amazon's createFulfillmentOrder gets (mcfCreate_). */
export function createBody(o: Record<string, unknown>, b: McfBody, f: { marketplaceId: string; id: string; no: string; speed: Speed; day: string }): object {
  return {
    marketplaceId: f.marketplaceId,
    sellerFulfillmentOrderId: f.id,
    displayableOrderId: String(f.no || f.id).slice(0, 40),
    displayableOrderDate: f.day + 'T00:00:00Z',
    displayableOrderComment: field(o.comment, 'The comment').slice(0, 1000) || 'Thank you for your order.',
    shippingSpeedCategory: f.speed,
    destinationAddress: b.address,
    items: b.items,
  };
}

/** The body Amazon's getFulfillmentPreview gets (mcfPreview_): every speed at once. */
export function previewBody(b: McfBody, marketplaceId: string): object {
  return { marketplaceId, address: b.address, items: b.items, shippingSpeedCategories: [...SPEEDS] };
}

/* ------------------------------------------------------------------ Amazon's answers */

/** An answer's list: nothing = empty, a list = itself, anything else = a broken answer. */
export function list(v: unknown, what: string): any[] {
  if (v === undefined || v === null) return [];
  if (Array.isArray(v)) return v;
  throw new BadAnswer(`Amazon sent ${what} that is not a list.`);
}
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});

/** Amazon's { payload: {...} } answer: the payload, or a refusal when there is none. */
export function payloadOf(r: unknown, what: string): Record<string, any> {
  const p = r && typeof r === 'object' ? (r as { payload?: unknown }).payload : undefined;
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new BadAnswer(`Amazon answered nothing readable about ${what}.`);
  return p as Record<string, any>;
}

export interface PreviewRow { speed: unknown; ok: boolean; fee: number; cur: string; weight: unknown; arriveBy: string; unfulfillable: string[] }

/** The mapping inside mcfPreview_: what Amazon would charge and when it would arrive, per speed. */
export function mapPreview(payload: Record<string, any>): PreviewRow[] {
  return list(payload.fulfillmentPreviews, 'the previews').map((p: any): PreviewRow => {
    const fees = list(p?.estimatedFees, 'the fees');
    let total = 0;
    for (const f of fees) {
      const v = Number((f?.amount && f.amount.value) || 0);
      if (!Number.isFinite(v)) throw new BadAnswer('Amazon sent a fee that is not a number.');
      total += v;
    }
    const dates = list(p?.fulfillmentPreviewShipments, 'the shipments').map((x: any) => String(x?.latestArrivalDate || '').slice(0, 10)).filter(Boolean).sort();
    return {
      speed: p?.shippingSpeedCategory,
      // Amazon says outright when it cannot ship this; showing a fee beside "not fulfillable" would invite somebody to click it.
      ok: p?.isFulfillable !== false,
      fee: Math.round(total * 100) / 100,
      cur: (fees[0] || {}).amount ? String(fees[0].amount.currencyCode || 'USD') : 'USD',
      weight: (p?.estimatedShippingWeight && p.estimatedShippingWeight.value) || null,
      arriveBy: dates[dates.length - 1] || '',
      unfulfillable: list(p?.unfulfillablePreviewItems, 'the unfulfillable items').map((u: any) => String(u?.sellerSku) + ': ' + list(u?.itemUnfulfillableReasons, 'the reasons').join(', ')),
    };
  });
}

export interface StatusAnswer { ok: true; mcfId: string; status: string; trk: string[]; trkCo: string; shippedAt: string }

/** The mapping inside mcfStatus_: Amazon's order status, tracking numbers, carrier, first ship day. */
export function mapStatus(mcfId: string, payload: Record<string, any>): StatusAnswer {
  const fo = payload.fulfillmentOrder;
  if (!fo || typeof fo !== 'object' || Array.isArray(fo)) throw new BadAnswer('Amazon answered without the order itself.');
  const trk: string[] = [];
  let co = '', shipped = '';
  for (const sh of list(payload.fulfillmentShipments, 'the shipments')) {
    for (const k of list(sh?.fulfillmentShipmentPackage, 'the packages')) {
      const t = String(k?.trackingNumber || '').trim();
      if (t && !trk.includes(t)) trk.push(t);
      if (!co && k?.carrierCode) co = String(k.carrierCode);
    }
    const d = String(sh?.shippingDate || '').slice(0, 10);
    if (d && (!shipped || d < shipped)) shipped = d;
  }
  return { ok: true, mcfId, status: fo.fulfillmentOrderStatus || '', trk, trkCo: co, shippedAt: shipped };
}

export interface TrackEvent { at: string; where: string; code: string; what: string }
export interface TrackPackage {
  pkg: unknown; trk: string; carrier: string; shipDate: string; eta: string;
  state?: string; stateText?: string; signedBy?: string; link?: string; deliveredAt?: string; last?: TrackEvent | null; events?: TrackEvent[]; error?: string;
}

/** The parcels of an order (the first half of mcfTrackById_): one per package number, in order. */
export function packagesOf(payload: Record<string, any>): TrackPackage[] {
  const seen = new Set<string>();
  const pkgs: TrackPackage[] = [];
  for (const sh of list(payload.fulfillmentShipments, 'the shipments')) {
    for (const k of list(sh?.fulfillmentShipmentPackage, 'the packages')) {
      const n = k?.packageNumber;
      if (n === undefined || n === null || seen.has(String(n))) continue;
      seen.add(String(n));
      pkgs.push({
        pkg: n, trk: String(k.trackingNumber || '').trim(), carrier: String(k.carrierCode || ''),
        shipDate: String(sh.shippingDate || '').slice(0, 10),
        eta: String(k.estimatedArrivalDate || sh.estimatedArrivalDate || '').slice(0, 10),
      });
    }
  }
  if (pkgs.length > MAX_PACKAGES) throw new BadAnswer(`Amazon lists ${pkgs.length} parcels for one order; that is not believed.`);
  return pkgs;
}

/** A package number that is safe to put in an address. */
export const PACKAGE_NUMBER = /^[A-Za-z0-9_-]{1,40}$/;

/** What one tracking answer adds to its parcel (the second half of mcfTrackById_). */
export function applyTracking(x: TrackPackage, t: Record<string, any>): TrackPackage {
  const where = (a: any) => { a = a || {}; return [a.city, a.state, a.country].filter(Boolean).join(', '); };
  const events: TrackEvent[] = list(t.trackingEvents, 'the tracking events').slice(0, MAX_EVENTS).map((ev: any) => ({
    at: String(ev?.eventDate || ''), where: where(ev?.eventAddress), code: String(ev?.eventCode || ''),
    what: String(ev?.eventDescription || ev?.eventCode || ''),
  })).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));   // newest first
  x.trk = x.trk || String(t.trackingNumber || '');
  x.carrier = x.carrier || String(t.carrierCode || '');
  x.shipDate = x.shipDate || String(t.shipDate || '').slice(0, 10);
  x.eta = String(t.estimatedArrivalDate || x.eta || '').slice(0, 10);
  x.state = String(t.currentStatus || '');
  x.stateText = String(t.currentStatusDescription || '');
  x.signedBy = String(t.signedForBy || '');
  x.link = String(t.customerTrackingLink || t.carrierURL || '');
  x.deliveredAt = /DELIVERED/i.test(x.state) && events.length ? events[0].at : '';
  x.last = events[0] || null;
  x.events = events;
  return x;
}

export interface TrackAnswer {
  ok: true; mcfId: string; brand: Brand; status: string; received: string; speed: string; shown: string; packages: TrackPackage[];
}
/** The answer of mcfTrackById_. */
export function trackAnswer(id: string, brand: Brand, payload: Record<string, any>, packages: TrackPackage[]): TrackAnswer {
  const fo = obj(payload.fulfillmentOrder);
  return {
    ok: true, mcfId: id, brand, status: String(fo.fulfillmentOrderStatus || ''), received: String(fo.receivedDate || '').slice(0, 10),
    speed: String(fo.shippingSpeedCategory || ''), shown: String(fo.displayableOrderId || ''), packages,
  };
}

/** The key two ids are compared by in mcfFindId_: letters and digits only, upper case. */
export const matchKey = (v: unknown): string => String(v || '').replace(/[^A-Za-z0-9]+/g, '').toUpperCase();

/** The MCF order of a 14-day list that matches what was typed (mcfFindId_'s last step); '' when none. A key with nothing in it matches nothing
 *  (the .gs matched everything: indexOf('') is 0). */
export function findInList(asked: string, orders: any[]): string {
  const key = matchKey(asked);
  if (!key) return '';
  const hit = orders.find(o => [o?.sellerFulfillmentOrderId, o?.displayableOrderId].some(v => matchKey(v).indexOf(key) >= 0));
  return hit ? String(hit.sellerFulfillmentOrderId || '') : '';
}

/** Newest first, exactly the .gs comparison (it answers 1 for two equal dates, so ties keep a fixed order). */
export function sortOrders(orders: any[]): any[] {
  return orders.slice().sort((a, b) => (String(b?.receivedDate || '') < String(a?.receivedDate || '') ? -1 : 1));
}

export interface RecentOrder { id: string; no: string; st: string; at: string; brand: Brand }
/** The rows of mcfRecent_ for one brand (the list already newest first). */
export function recentRows(orders: any[], brand: Brand): RecentOrder[] {
  return orders.map(o => ({
    id: String(o?.sellerFulfillmentOrderId || ''), no: String(o?.displayableOrderId || ''),
    st: String(o?.fulfillmentOrderStatus || ''), at: String(o?.receivedDate || '').slice(0, 10), brand,
  }));
}
