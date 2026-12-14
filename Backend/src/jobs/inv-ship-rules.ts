/* INVENTORY SHIPMENTS · the rules, pure (no network, no store). Port of the shipment part of Pricing-API/InvSync.gs
 * (invShipDateFromName_, invModeFromName_, invTransit_, invSellMonth_, invSettings_ and the row building inside INV_STEPS.ship).
 * test/inv-shipments.test.ts runs the REAL .gs functions in a node:vm next to these and requires the same answers.
 *
 * Quirks of the old step that are KEPT on purpose: an AWD shipment uses the SEA transit days (not the AWD ones); a name with a
 * date like (12/25/2026 14:30) is read in India time (the Apps Script project's zone); "first seen" is the first time WE saw the
 * shipment, kept in meta key inv-shipseen-<brand> (the old meta/shipseen_<B> document). */

import type { ShipmentRow } from '../lib/inventory-store.ts';

export const DAY = 86_400_000;
const IST_MS = 330 * 60_000;

/** Statuses kept, Amazon's word → the word the Inventory app shows (INV_SHIP_KEEP / INV_AWD_KEEP). */
export const SHIP_KEEP: Readonly<Record<string, string>> = { WORKING: 'Working', READY_TO_SHIP: 'Ready to Ship', SHIPPED: 'Shipped', IN_TRANSIT: 'In Transit', CHECKED_IN: 'Checked In' };
export const AWD_KEEP: Readonly<Record<string, string>> = { CREATED: 'Created', SHIPPED: 'Shipped' };
export const SHIP_ALL_STATUSES = 'WORKING,READY_TO_SHIP,SHIPPED,RECEIVING,IN_TRANSIT,DELIVERED,CHECKED_IN,CANCELLED,DELETED,CLOSED,ERROR';
export const SHIP_MONTHS = 5;

export const SETTINGS_KEY = 'inv-settings';
export const seenKey = (brand: string) => `inv-shipseen-${brand}`;

export interface ShipSettings { air: number; sea: number; awd: number; cutoff: number }
export const DEFAULT_SETTINGS: ShipSettings = { air: 15, sea: 80, awd: 7, cutoff: 20 };

/** invSettings_: a missing / empty / non-numeric value takes the default. A number outside a sane range is REFUSED (a typo like
 *  8000 transit days would move every shipment's month). The stored value may be missing (null) - then all defaults. */
export function parseSettings(raw: unknown): ShipSettings {
  if (raw !== null && raw !== undefined && (typeof raw !== 'object' || Array.isArray(raw))) throw new Error('the inventory settings are not an object');
  const s = (raw ?? {}) as Record<string, unknown>;
  const n = (k: string, d: number) => { const v = Number(s[k]); return Number.isNaN(v) || s[k] === '' || s[k] == null ? d : v; };
  const out: ShipSettings = { air: n('air', DEFAULT_SETTINGS.air), sea: n('sea', DEFAULT_SETTINGS.sea), awd: n('awd', DEFAULT_SETTINGS.awd), cutoff: n('cutoff', DEFAULT_SETTINGS.cutoff) };
  for (const k of ['air', 'sea', 'awd'] as const) if (!Number.isFinite(out[k]) || out[k] < 0 || out[k] > 400) throw new Error(`setting "${k}" (${out[k]}) is outside 0..400 days`);
  if (!Number.isFinite(out.cutoff) || out.cutoff < 1 || out.cutoff > 31) throw new Error(`setting "cutoff" (${out.cutoff}) is outside 1..31`);
  return out;
}

/** invShipDateFromName_: "(m/d/yyyy)" or "(m/d/yyyy h:mm)" in the name, as ms (India time); 0 when the name has none. */
export function dateFromName(name: unknown): number {
  const m = String(name ?? '').match(/\((\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?\)/);
  return m ? Date.UTC(+m[3], +m[1] - 1, +m[2], +(m[4] || 0), +(m[5] || 0)) - IST_MS : 0;
}

/** invModeFromName_ */
export function modeFromName(name: unknown): 'Sea' | 'Air' | 'AWD' {
  const n = String(name ?? '').toLowerCase();
  if (n.indexOf('ocean') !== -1 || /\bsea\b/.test(n)) return 'Sea';
  if (/\bair\b/.test(n)) return 'Air';
  return 'AWD';
}

/** invTransit_ */
export const transitDays = (mode: string, s: ShipSettings): number => (mode === 'Air' ? s.air : mode === 'AWD' ? s.awd : s.sea);

/** invSellMonth_: ETA day after the cutoff -> next month. 'YYYY-MM' on the India calendar. */
export function sellMonth(etaMs: number, cutoff: number): string {
  if (!Number.isFinite(etaMs)) throw new Error('the ETA is not a real time');
  const d = new Date(etaMs + IST_MS);
  let y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  if (d.getUTCDate() > cutoff) { m++; if (m > 12) { m = 1; y++; } }
  return y + '-' + ('0' + m).slice(-2);
}

/** parseFloat that gives 0 for rubbish (num_ in SpApi.gs). */
export const num = (v: unknown): number => { const f = parseFloat(v as string); return Number.isNaN(f) ? 0 : f; };

/** One shipment line as the .gs step built it (before the table's one-row-per-FBA-ID-and-SKU rule). */
export interface ShipLine { shipMs: number; eta: number; ym: string; id: string; sku: string; qty: number; mode: string; status: string; days: number; name: string; from: string }

/** First-seen times by shipment id (meta key inv-shipseen-<brand>); the rules add to it. */
export type SeenMap = Record<string, number>;

/** The old shipseen doc, checked: a plain map id -> ms. Anything else is refused (a corrupt map would reset every undated date). */
export function checkSeen(raw: unknown): SeenMap {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('the first-seen map is not an object');
  const out: SeenMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`the first-seen map has a bad time for "${k.slice(0, 40)}"`);
    out[k] = v;
  }
  return out;
}

/** The date a name-less-of-date shipment is given: seen map, else what the store's row already says, else now. Remembers it. */
function firstSeen(id: string, seen: SeenMap, heldMs: number | undefined, now: number): number {
  const v = (Object.hasOwn(seen, id) ? seen[id] : 0) || heldMs || now;
  seen[id] = v;
  return v;
}

export interface ClassicHead { id: string; name: string; status: string }
export interface AwdHead { id: string; status: string; createdAt: string }

/** A date taken from a NAME is believed only when it is a plausible shipping date; a wild one (year 0050, 2099) is treated as "no date". */
function plausible(ms: number, now: number): boolean {
  return ms >= Date.UTC(2015, 0, 1) && ms <= now + 2 * 365 * DAY;
}

/** INV_STEPS.ship, the classic shipment: its items -> lines. `heldMs` = what the store already holds as this shipment's "first seen". */
export function classicLines(head: ClassicHead, items: readonly unknown[], set: ShipSettings, seen: SeenMap, heldMs: number | undefined, now: number): ShipLine[] {
  const mode = modeFromName(head.name), days = transitDays(mode, set);
  let shipMs = dateFromName(head.name), from = 'name';
  if (shipMs && !plausible(shipMs, now)) shipMs = 0;
  if (!shipMs) { shipMs = firstSeen(head.id, seen, heldMs, now); from = 'first seen'; }
  const eta = shipMs + days * DAY, ym = sellMonth(eta, set.cutoff);
  const out: ShipLine[] = [];
  for (const raw of items) {
    const it = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const q = num(it.QuantityShipped);
    if (it.SellerSKU && q > 0) out.push({ shipMs, eta, ym, id: head.id, sku: String(it.SellerSKU), qty: q, mode, status: head.status, days, name: head.name, from });
  }
  return out;
}

/** INV_STEPS.ship, an AWD shipment: its detail -> lines. AWD uses the SEA transit days (kept). */
export function awdLines(a: AwdHead, detRaw: unknown, set: ShipSettings, seen: SeenMap, heldMs: number | undefined, now: number): ShipLine[] {
  const det = (detRaw && typeof detRaw === 'object' ? detRaw : {}) as any;
  const arr = (x: unknown): any[] => (Array.isArray(x) ? x : []);
  let cMs = Date.parse(String(det.createdAt || a.createdAt || '')) || 0, from = 'created';
  if (!cMs) { cMs = firstSeen(a.id, seen, heldMs, now); from = 'first seen'; }
  const eta = cMs + set.sea * DAY, ym = sellMonth(eta, set.cutoff);
  const units: Record<string, number> = Object.create(null);
  for (const cq of arr(det.shipmentContainerQuantities)) {
    const cnt = cq?.count || 0, prods = arr(cq?.distributionPackage?.contents?.products);
    for (const p of prods) if (p?.sku) units[p.sku] = (units[p.sku] || 0) + cnt * (p.quantity || 0);
  }
  const out: ShipLine[] = [];
  const line = (sku: string, qty: number) => out.push({ shipMs: cMs, eta, ym, id: a.id, sku, qty, mode: 'AWD', status: a.status, days: set.sea, name: a.id, from });
  const sl = arr(det.shipmentSkuQuantities);
  if (sl.length) {
    for (const q of sl) {
      const qty = units[q?.sku] || (q?.expectedQuantity && q.expectedQuantity.quantity) || 0;
      if (q?.sku && qty > 0) line(String(q.sku), qty);
    }
  } else for (const k of Object.keys(units)) if (units[k] > 0) line(k, units[k]);
  return out;
}

const iso = (ms: number): string => {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) throw new Error('a shipment time is not a real time');
  return d.toISOString();
};

/** Lines -> table rows. The table keeps ONE row per FBA ID + SKU, so the same SKU twice in a shipment is added up (the old
 *  document store just kept both lines). Quantities are whole units. */
export function linesToRows(lines: readonly ShipLine[]): ShipmentRow[] {
  const by = new Map<string, ShipmentRow>();
  for (const l of lines) {
    const k = l.id + '\u0001' + l.sku, qty = Math.round(l.qty);
    const had = by.get(k);
    if (had) { had.qty += qty; continue; }
    by.set(k, { fba_id: l.id, sku: l.sku, ship_date: iso(l.shipMs), eta: iso(l.eta), selling_month: l.ym, qty, mode: l.mode, status: l.status, transit_days: l.days, shipment_name: l.name, date_from: l.from });
  }
  return [...by.values()].filter(r => r.qty > 0).sort((a, b) => (a.fba_id < b.fba_id ? -1 : a.fba_id > b.fba_id ? 1 : a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));
}

/* ---------- comparing with what the store holds ---------- */

export const COMPARED = ['ship_date', 'eta', 'selling_month', 'qty', 'mode', 'status', 'transit_days', 'shipment_name', 'date_from'] as const;
export type Field = typeof COMPARED[number];

const sameValue = (f: Field, a: unknown, b: unknown): boolean => {
  if (f === 'ship_date' || f === 'eta') {
    if (a == null || b == null) return a == null && b == null;
    return Date.parse(String(a)) === Date.parse(String(b));
  }
  return (a ?? null) === (b ?? null);
};

export interface Compare<R> {
  same: number; fresh: number; changed: number; onlyInStore: number;
  /** the rows that must be written: new + changed */
  toWrite: R[];
  samples: { new: unknown[]; changed: unknown[]; onlyInStore: string[] };
}
const SAMPLE = 5;
export const rowKey = (r: { fba_id: string; sku: string }) => r.fba_id + '\u0001' + r.sku;

/** What the new rows are against the store: same / new / changed (which fields) / only in the store. `first_seen_at` is passed on for known rows. */
export function compareShipments(fresh: readonly ShipmentRow[], held: readonly ShipmentRow[]): Compare<ShipmentRow> {
  const had = new Map(held.map(r => [rowKey(r), r]));
  const seen = new Set<string>();
  const out: Compare<ShipmentRow> = { same: 0, fresh: 0, changed: 0, onlyInStore: 0, toWrite: [], samples: { new: [], changed: [], onlyInStore: [] } };
  for (const r of fresh) {
    const k = rowKey(r);
    seen.add(k);
    const h = had.get(k);
    if (!h) {
      out.fresh++; out.toWrite.push(r);
      if (out.samples.new.length < SAMPLE) out.samples.new.push({ fba_id: r.fba_id, sku: r.sku, qty: r.qty, status: r.status, selling_month: r.selling_month });
      continue;
    }
    const diff: Record<string, [unknown, unknown]> = {};
    for (const f of COMPARED) if (!sameValue(f, h[f], r[f])) diff[f] = [h[f] ?? null, r[f] ?? null];
    if (!Object.keys(diff).length) { out.same++; continue; }
    out.changed++;
    out.toWrite.push(h.first_seen_at !== undefined ? { ...r, first_seen_at: h.first_seen_at } : r);
    if (out.samples.changed.length < SAMPLE) out.samples.changed.push({ fba_id: r.fba_id, sku: r.sku, diff });
  }
  for (const h of held) {
    if (seen.has(rowKey(h))) continue;
    out.onlyInStore++;
    if (out.samples.onlyInStore.length < SAMPLE) out.samples.onlyInStore.push(`${h.fba_id} / ${h.sku}`);
  }
  return out;
}
