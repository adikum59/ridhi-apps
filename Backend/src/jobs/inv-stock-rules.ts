/* THE INVENTORY SNAPSHOT: THE RULES (port of the `inv` step of Pricing-API/InvSync.gs, 12 Dec 2026).
 *
 * Pure logic, no network, no clock of its own (the caller passes `now`): from what Amazon said (FBA summaries, AWD inventory) and
 * what the store holds (orders, shipments, catalogue, catalogue edits, settings) it works out one object per SKU, keyed by the
 * column names the Inventory app and the Replenish snapshot (erp/rules-biz/repl-snap.ts) read:
 *
 *   SKU, Image, ASIN, Parent ASIN, Color, Size, Sub-Category, Total Stock, warehouse, fulfillable, Unsellable, reserved,
 *   <one "<Mon> 'yy Rec." column per month that has receipts>, inbound_working, inbound_shipped, inbound_receiving,
 *   reserved_orders, AWD Available, AWD Transit, Yesterday, Today, Last 7 Days, Last 14 Days, Last 30 Days, Last 90 Days,
 *   Last 90 Days $, This Month, Air DoS, Air Qty, Sea DoS, Sea Qty
 *
 * (the names are the .gs ones, letter for letter; repl-snap reads headers case-insensitively.)
 *
 * QUIRKS KEPT ON PURPOSE (the .gs does them; the node:vm tests prove identical output on fixed + random fixtures):
 *  - Sales buckets count an order on its Los Angeles date (the stored order_date); MCF and Cancelled lines and units 0 are left out;
 *    "Last N Days" is date >= today - N (so it spans N+1 dates); the 90-day figure starts 90 days back, and the daily average
 *    is l30/30 when l90 equals l30, else l90/90.
 *  - A SKU starting "amzn" (any case) is left out of the output; the rest is sorted by Last 30 Days, largest first (stable).
 *  - The SKU set is the union of FBA, the catalogue (including a SKU that only has a hand edit) and the receipts.
 *  - A catalogue value held always wins ... but here only a NON-EMPTY hand edit overrides (parent, image, color, size, subcat).
 *  - warehouse = fulfillable + reserved + researching - pending customer orders.
 *  - A Checked In shipment is counted once: its units already in inbound_receiving are not added to the monthly Rec. again; the
 *    oldest month is trimmed first.
 *  - STAR-* shipments (my warehouse -> AWD) never count as receipts; they only time the AWD Transit arrivals (what no shipment
 *    explains lands on the sea transit day).
 *  - Month of a receipt = the shipment's selling month, else the month of its ETA after the cutoff day (India calendar).
 *  - Air/Sea plan: 90-day target, sea transit from the settings (80 when 0), safety 10, India columns left out.
 * DIFFERENCES (deliberate):
 *  - numbers from Amazon are forced to numbers (the .gs would have concatenated a text "5" into the sums);
 *  - a shipment whose selling month is not "YYYY-MM" takes the month of its ETA instead (the .gs would make a column "undefined Rec.");
 *  - a STAR-* line with neither an ETA nor a ship date lands on the sea transit day (the .gs would give "NaN");
 *  - the result is checked: a figure that is not a finite number, a repeated SKU or a missing column refuses the whole result. */

import type { CatalogEdit, CatalogRow, OrderRow, ShipmentRow } from '../lib/inventory-store.ts';

export const DAY = 86_400_000;
export type Dict<T> = Record<string, T>;
/** A plain dictionary with no prototype: "__proto__" is just a SKU, and integer-like SKUs list in the same order as the .gs gives. */
export const dict = <T>(): Dict<T> => Object.create(null) as Dict<T>;

export const STOCK = {
  /** orders and sales buckets are cut on the Los Angeles calendar (INV.pt) */
  ptZone: 'America/Los_Angeles',
  /** the Rec. months and the cutoff day follow the India calendar */
  istOffsetMs: 330 * 60_000,
  salesDays: 90,
  planTarget: 90,
  planSafety: 10,
  /** a result with more SKUs than this is refused */
  maxRows: 100_000,
  /** the new set must keep at least this share of the stored one (or of the last FBA list) unless forced */
  minKeepRatio: 0.8,
} as const;

/* ---------- settings (invSettings_) ---------- */
export interface Settings { air: number; sea: number; awd: number; cutoff: number; safety: number; growth: number }
export const DEFAULT_SETTINGS: Settings = { air: 15, sea: 80, awd: 7, cutoff: 20, safety: 30, growth: 0 };

/** invSettings_: every field a finite number, else its default ('' and null count as missing). */
export function parseSettings(raw: unknown): Settings {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const n = (k: keyof Settings): number => {
    const v = s[k];
    if (v === '' || v == null) return DEFAULT_SETTINGS[k];
    const x = Number(v);
    return Number.isFinite(x) ? x : DEFAULT_SETTINGS[k];
  };
  return { air: n('air'), sea: n('sea'), awd: n('awd'), cutoff: n('cutoff'), safety: n('safety'), growth: n('growth') };
}

/* ---------- days and months ---------- */
const ptFormat = new Intl.DateTimeFormat('en-CA', { timeZone: STOCK.ptZone, year: 'numeric', month: '2-digit', day: '2-digit' });
/** invPtToday_: the Los Angeles date (YYYY-MM-DD) of an instant. */
export function ptDay(ms: number): string {
  if (!Number.isFinite(ms)) throw new Error('the clock did not give a real time');
  const p = ptFormat.formatToParts(ms);
  const g = (t: string) => p.find(x => x.type === t)!.value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** invAddDaysStr_ */
export function addDays(day: string, n: number): string { return isoDay(Date.parse(day + 'T00:00:00Z') + n * DAY); }
/** "YYYY-MM" of an instant on the India calendar (Utilities.formatDate(…, 'Asia/Kolkata', 'yyyy-MM')). */
export function istMonth(ms: number): string { return new Date(ms + STOCK.istOffsetMs).toISOString().slice(0, 7); }

/** invSellMonth_: an ETA after the cutoff day sells next month. Returns 'YYYY-MM' (India calendar). */
export function sellMonth(etaMs: number, cutoff: number): string {
  const d = new Date(etaMs + STOCK.istOffsetMs);
  let y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  if (d.getUTCDate() > cutoff) { m++; if (m > 12) { m = 1; y++; } }
  return y + '-' + ('0' + m).slice(-2);
}
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The column name of a receipts month: "Jan '27 Rec.". */
export const recLabel = (ym: string): string => ABBR[+ym.slice(5) - 1] + " '" + ym.slice(2, 4) + ' Rec.';

/* ---------- sales buckets (invSalesBuckets_) ---------- */
export interface Bucket { y: number; t: number; l7: number; l14: number; l30: number; l90: number; l90amt: number; tm: number }
export const newBucket = (): Bucket => ({ y: 0, t: 0, l7: 0, l14: 0, l30: 0, l90: 0, l90amt: 0, tm: 0 });
const ZERO: Readonly<Bucket> = Object.freeze(newBucket());

/** The oldest order date the buckets read, for a given today (the store is asked for [this, today]). */
export const salesFrom = (today: string): string => addDays(today, -STOCK.salesDays);

export function salesBuckets(rows: readonly OrderRow[], today: string): Dict<Bucket> {
  const tMs = Date.parse(today + 'T00:00:00Z');
  if (!Number.isFinite(tMs)) throw new Error(`"${today}" is not a date`);
  const from = isoDay(tMs - STOCK.salesDays * DAY), monthStart = today.slice(0, 7) + '-01', yStr = isoDay(tMs - DAY);
  const cut = { l7: addDays(today, -7), l14: addDays(today, -14), l30: addDays(today, -30), l90: from };
  const out = dict<Bucket>();
  for (const r of rows) {
    const sku = String(r.sku || '').trim(), units = Number(r.units) || 0, d = String(r.order_date || '');
    if (!sku || !units || r.mcf === true || String(r.status ?? '').toLowerCase() === 'cancelled' || d < from) continue;
    const s = out[sku] || (out[sku] = newBucket());
    if (d === today) s.t += units;
    if (d === yStr) s.y += units;
    if (d >= cut.l7) s.l7 += units;
    if (d >= cut.l14) s.l14 += units;
    if (d >= cut.l30) s.l30 += units;
    if (d >= cut.l90) { s.l90 += units; s.l90amt += Number(r.revenue) || 0; }
    if (d >= monthStart) s.tm += units;
  }
  return out;
}

/* ---------- the Air/Sea plan (invPlan_) ---------- */
export interface Arrival { day: number; qty: number }
/** [Air DoS, Air Qty, Sea DoS, Sea Qty]; the two DoS are '' when there is no daily average. */
export type Plan = [number | '', number, number | '', number];

export function plan(ads: number, imm: number, pipe: number, arrivals: readonly Arrival[], set: Pick<Settings, 'sea'>): Plan {
  const TARGET = STOCK.planTarget, SEA = set.sea || 80, SAFETY = STOCK.planSafety;
  const airDoS = ads > 0 ? Math.round(imm / ads) : '', seaDoS = ads > 0 ? Math.round(pipe / ads) : '';
  let airQty = 0, seaQty = 0;
  if (ads > 0) {
    const ev = arrivals.filter(x => x.day > 0 && x.day <= TARGET).sort((x, y) => x.day - y.day);
    let on = imm, day = 0, min = imm;
    for (const e of ev) { on -= ads * (e.day - day); if (on < min) min = on; on += e.qty; day = e.day; }
    on -= ads * (TARGET - day); if (on < min) min = on;
    if (min < 0) airQty = Math.round(-min);
    const dos = pipe / ads;
    seaQty = dos <= TARGET ? Math.max(0, Math.round(TARGET * ads)) : Math.max(0, Math.round((TARGET + SEA + SAFETY - dos) * ads));
  }
  return [airDoS, airQty, seaDoS, seaQty];
}

/* ---------- Amazon's figures ---------- */
/** FBA summary per SKU: [asin, total, fulfillable, unfulfillable, reserved, pendingCustomerOrders, inboundWorking, inboundShipped, inboundReceiving, researching]. */
export type FbaTuple = [string, number, number, number, number, number, number, number, number, number];
export interface AwdQty { avail: number; transit: number }
const ZERO_FBA: Readonly<FbaTuple> = Object.freeze(['', 0, 0, 0, 0, 0, 0, 0, 0, 0]) as unknown as FbaTuple;
const ZERO_AWD: Readonly<AwdQty> = Object.freeze({ avail: 0, transit: 0 });

/* ---------- the catalogue with the hand edits on top (invCatalogMap_) ---------- */
export interface CatInfo { asin?: string; parent?: string; image?: string; color?: string; size?: string; subcat?: string }
const EDIT_FIELD: Record<string, keyof CatInfo> = {
  parent: 'parent', parent_asin: 'parent', image: 'image', image_url: 'image', color: 'color', size: 'size', subcat: 'subcat', sub_category: 'subcat',
};

export function catalogMap(cat: readonly CatalogRow[], edits: readonly CatalogEdit[]): Dict<CatInfo> {
  const map = dict<CatInfo>();
  for (const r of cat) {
    map[r.sku] = { asin: r.asin ?? '', parent: r.parent_asin ?? '', image: r.image_url ?? '', color: r.color ?? '', size: r.size ?? '', subcat: r.sub_category ?? '' };
  }
  for (const e of edits) {
    const m = map[e.sku] || (map[e.sku] = {});
    const f = EDIT_FIELD[String(e.field)];
    if (f && e.value) m[f] = e.value;
  }
  return map;
}

/* ---------- receipts from the shipments ---------- */
const ms = (v: unknown): number => { if (!v) return 0; const x = Date.parse(String(v)); return Number.isFinite(x) ? x : 0; };
export interface Receipts { recv: Dict<Dict<number>>; awdArr: Dict<Arrival[]>; trimmed: number }

/** `inbRecv(sku)` = the FBA inbound_receiving units of that SKU (what a Checked In shipment may already be inside). */
export function receipts(ships: readonly ShipmentRow[], inbRecv: (sku: string) => number, set: Pick<Settings, 'sea' | 'cutoff'>, now: number): Receipts {
  const recv = dict<Dict<number>>(), chk = dict<Dict<number>>(), awdArr = dict<Arrival[]>();
  for (const r of ships) {
    const sku = String(r.sku || '').trim(), qty = Number(r.qty) || 0;
    if (!sku || !qty) continue;
    const shipMs = ms(r.ship_date), etaMs = ms(r.eta);
    if (/^\s*STAR-/i.test(String(r.shipment_name ?? '')) || /^\s*STAR-/i.test(String(r.fba_id ?? ''))) {   // my warehouse → AWD: timing only
      const eta = etaMs || (shipMs ? shipMs + set.sea * DAY : 0);
      const day = eta ? Math.max(0, Math.round((eta - now) / DAY)) : set.sea;
      (awdArr[sku] = awdArr[sku] || []).push({ day, qty });
      continue;
    }
    const given = r.selling_month && YM.test(r.selling_month) ? r.selling_month : '';
    const ym = given || (etaMs ? sellMonth(etaMs, set.cutoff) : '');
    if (!ym) continue;
    const tgt = r.status === 'Checked In' ? chk : recv;
    const t = tgt[sku] || (tgt[sku] = dict<number>());
    t[ym] = (t[ym] || 0) + qty;
  }
  let trimmed = 0;
  for (const sku of Object.keys(chk)) {
    let inRecv = inbRecv(sku) || 0;
    for (const ym of Object.keys(chk[sku]).sort()) {
      const q = chk[sku][ym], take = Math.min(q, inRecv);
      inRecv -= take; trimmed += take;
      if (q - take > 0) { const t = recv[sku] || (recv[sku] = dict<number>()); t[ym] = (t[ym] || 0) + (q - take); }
    }
  }
  for (const s of Object.keys(awdArr)) awdArr[s].sort((x, y) => x.day - y.day);
  return { recv, awdArr, trimmed };
}

/* ---------- the whole snapshot ---------- */
export interface StockInput {
  fba: Dict<FbaTuple>;
  awd: Dict<AwdQty>;
  set: Settings;
  catalog: readonly CatalogRow[];
  edits: readonly CatalogEdit[];
  /** the orders of [salesFrom(today), today] */
  orders: readonly OrderRow[];
  ships: readonly ShipmentRow[];
  now: number;
}
export interface StockResult { cols: string[]; rows: Record<string, unknown>[]; months: string[]; checkedInTrimmed: number; fbaSkus: number }

const HEAD = ['SKU', 'Image', 'ASIN', 'Parent ASIN', 'Color', 'Size', 'Sub-Category', 'Total Stock', 'warehouse', 'fulfillable', 'Unsellable', 'reserved'];
const MID = ['inbound_working', 'inbound_shipped', 'inbound_receiving', 'reserved_orders', 'AWD Available', 'AWD Transit',
  'Yesterday', 'Today', 'Last 7 Days', 'Last 14 Days', 'Last 30 Days', 'Last 90 Days', 'Last 90 Days $', 'This Month', 'Air DoS', 'Air Qty', 'Sea DoS', 'Sea Qty'];

export function buildStock(i: StockInput): StockResult {
  const { fba, awd, set, now } = i;
  const sales = salesBuckets(i.orders, ptDay(now));
  const cat = catalogMap(i.catalog, i.edits);
  const { recv, awdArr, trimmed } = receipts(i.ships, s => (fba[s] || ZERO_FBA)[8], set, now);
  const curYM = istMonth(now);

  const monthSet = dict<1>();
  for (const s of Object.keys(recv)) for (const k of Object.keys(recv[s])) monthSet[k] = 1;
  const months = Object.keys(monthSet).sort();
  const cols = HEAD.concat(months.map(recLabel), MID);

  const skuSet = dict<1>();
  for (const o of [fba, cat, recv]) for (const s of Object.keys(o)) skuSet[s] = 1;
  const list = Object.keys(skuSet).filter(s => String(s).toLowerCase().indexOf('amzn') !== 0)
    .sort((x, y) => (sales[y] || ZERO).l30 - (sales[x] || ZERO).l30);

  const rows = list.map(sku => {
    const r = fba[sku] || ZERO_FBA, a = awd[sku] || ZERO_AWD, c = cat[sku] || {}, s = sales[sku] || ZERO, rc = recv[sku] || {};
    const warehouse = r[2] + r[4] + r[9] - r[5];
    const arrivals: Arrival[] = [];
    for (const ym of Object.keys(rc)) {
      if (ym > curYM && rc[ym]) arrivals.push({ day: Math.round((Date.UTC(+ym.slice(0, 4), +ym.slice(5) - 1, 1) - now) / DAY), qty: rc[ym] });
    }
    if (a.transit > 0) {
      let left = a.transit;
      for (const x of awdArr[sku] || []) { if (left <= 0) continue; const q = Math.min(x.qty, left); arrivals.push({ day: x.day, qty: q }); left -= q; }
      if (left > 0) arrivals.push({ day: set.sea, qty: left });
    }
    const ads = (s.l90 === s.l30) ? (s.l30 / 30) : (s.l90 / 90);
    const p = plan(ads, warehouse + r[8] + (rc[curYM] || 0) + a.avail, r[1] + a.avail + a.transit, arrivals, set);
    const vals: unknown[] = [sku, c.image || '', r[0] || c.asin || '', c.parent || '', c.color || '', c.size || '', c.subcat || '', r[1], warehouse, r[2], r[3], r[4]]
      .concat(months.map(k => rc[k] || 0),
        [r[6], r[7], r[8], r[5], a.avail, a.transit, s.y, s.t, s.l7, s.l14, s.l30, s.l90, Math.round(s.l90amt * 100) / 100, s.tm], p);
    const o: Record<string, unknown> = {};
    cols.forEach((name, n) => { o[name] = vals[n]; });
    return o;
  });
  return { cols, rows, months, checkedInTrimmed: trimmed, fbaSkus: Object.keys(fba).length };
}

/** Refuse a result that cannot be right: empty, too many rows, a repeated or empty SKU, a column missing, a number that is not finite. */
export function checkStock(res: StockResult): void {
  if (!res.rows.length) throw new Error('the new inventory has no SKUs - refusing it');
  if (res.rows.length > STOCK.maxRows) throw new Error(`the new inventory has ${res.rows.length} SKUs, over the limit of ${STOCK.maxRows} - refusing it`);
  const seen = new Set<string>();
  for (const r of res.rows) {
    const sku = r.SKU;
    if (typeof sku !== 'string' || !sku) throw new Error('a row of the new inventory has no SKU - refusing it');
    if (seen.has(sku)) throw new Error(`the SKU "${sku}" is twice in the new inventory - refusing it`);
    seen.add(sku);
    for (const c of res.cols) {
      if (!(c in r)) throw new Error(`the row of ${sku} has no "${c}" column - refusing it`);
      const v = r[c];
      if (typeof v === 'number' && !Number.isFinite(v)) throw new Error(`"${c}" of ${sku} is not a finite number - refusing the inventory`);
    }
  }
}

/* ---------- the plausibility rule ---------- */
/** The new set must not be empty and, when something is stored, not fewer than 80% of it (a broken feed, not a quiet week).
 *  `force` lifts the 80% rule only; an empty set is never written. Returns the reason to refuse, or null. */
export function implausible(what: string, newN: number, storedN: number | null, force = false): string | null {
  if (!Number.isInteger(newN) || newN < 1) return `the new ${what} is empty`;
  if (force || storedN == null || !(storedN > 0)) return null;
  if (newN < Math.ceil(storedN * STOCK.minKeepRatio)) {
    return `the new ${what} has ${newN}, fewer than ${Math.round(STOCK.minKeepRatio * 100)}% of the ${storedN} before (use force to write it anyway)`;
  }
  return null;
}
