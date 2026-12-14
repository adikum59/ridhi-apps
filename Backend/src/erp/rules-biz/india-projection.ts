/**
 * India Stock — the list and the month-by-month projection. Server copy of the page's own rules:
 *   replenishment/india-stock.js        renderIndia (the list view: rows, filters, KPIs)
 *   replenishment/india-projection.js   inProdArrivalMonth, indiaProjRows (the cascade), renderIndiaProj's totals
 *   replenishment/in-production.js      inProdMap
 *   orders/production-to-shipping.js    pdIso, ordDueIndex, ordProdRows (what is being made, one row per open order line)
 *   replenishment/shared-lookups.js     replRowMap, catalogSet, onAmazon
 *   replenishment/replenishment.js      replMasterSync (the master's details laid over the snapshot rows)
 *
 * Pure functions. Everything the page reads from globals is passed in. The page's clock is the browser's (India); every date here is
 * read as India time (UTC+05:30) from "now", so the answer does not depend on the server's time zone.
 *
 * THE CASCADE (page comment, kept): per month the India stock is used first, then what is already in production once it can be
 * sold (ready date + dispatch days + sea days), and what is left is fresh production. Both balances carry between months.
 */

import type { ForecastMonth } from './projection-season.ts';

type Row = Record<string, any>;
export const IST_MS = 5.5 * 3600_000;
export const DAY_MS = 86_400_000;
export const BRAND_NAME: Readonly<Record<string, string>> = { SP: 'Ridhi', CPC: 'CPC' };

export interface Lead { prod: number; disp: number; air: number; sea: number }
export const DEFAULT_LEAD: Readonly<Lead> = { prod: 45, disp: 3, air: 15, sea: 80 };
export interface Today { y: number; m: number; d: number }

/** The India calendar date of a moment. */
export function istToday(ms: number): Today {
  const d = new Date(ms + IST_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() };
}
/** Midnight (India) of a calendar day, as a moment. */
export const istMidnight = (y: number, m: number, d: number): number => Date.UTC(y, m, d) - IST_MS;

const upper = (v: unknown): string => String(v == null ? '' : v).trim().toUpperCase();

/* ---------------- what is being made (production-to-shipping.js) ---------------- */

/** A date as the registers write it, as YYYY-MM-DD, or '' when it is not a date at all (pdIso). */
export function pdIso(v: unknown): string {
  const d = String(v == null ? '' : v).trim();
  if (!d) return '';
  let m = d.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = d.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})/);   // day first, as India writes it
  if (m) return m[3] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
  return '';
}

const soLines = (o: Row): Row[] => (Array.isArray(o.lines) ? o.lines : Object.values(o.lines || {})).filter(Boolean);

/** ptList: an array without its nulls; a keyed object as the list of its values, each with its key as _key. */
export function ptList(raw: unknown): Row[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(v => v != null) as Row[];
  if (typeof raw !== 'object') return [];
  const o = raw as Row;
  return Object.keys(o).map(k => {
    const v = o[k];
    return (v && typeof v === 'object' && !Array.isArray(v)) ? Object.assign({ _key: k }, v) : { _key: k, value: v };
  });
}

/** ordDueIndex: order + SKU -> the earliest date that order promised (the line's own delivery date, else the order's). */
export function ordDueIndex(salesOrders: readonly Row[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const o of salesOrders || []) {
    if (!o) continue;
    const no = upper(o._id || o._key), ord = pdIso(o.deliveryDate);
    for (const l of soLines(o)) {
      const d = pdIso(l.deliveryDate) || ord;
      if (!d) continue;
      const k = no + '|' + upper(l.sku);
      const cur = m.get(k);
      if (!cur || d < cur) m.set(k, d);
    }
  }
  return m;
}

export interface InProdRow { sku: string; qty: number; start: string; ready: string; supplier: string; orderNo: string; stage: 'made' }

/** ordProdRows: one row per open order line of ordered minus pressed. `lines` are the Order Console's own lines (ordLines()). */
export function ordProdRows(lines: readonly Row[], due: Map<string, string>): InProdRow[] {
  const out: InProdRow[] = [];
  for (const r of lines) {
    if (!r || !r.open) continue;
    const left = Math.max(0, r.qty - r.pressed);
    if (!left) continue;
    out.push({ sku: r.sku, qty: left, start: pdIso(r.orderDate), ready: due.get(r.orderNo + '|' + r.sku) || '', supplier: r.orderNo, orderNo: r.orderNo, stage: 'made' });
  }
  return out;
}

export interface InProdEntry { qty: number; start: string; ready: string; sup: string[]; parts: { q: number; ready: string; supplier: string }[]; noDate: number }

/** inProdMap: units of a SKU being made, summed over its rows; the window spans the earliest start to the latest ready. */
export function inProdMap(rows: readonly Row[]): Record<string, InProdEntry> {
  const m: Record<string, InProdEntry> = Object.create(null);
  for (const r of rows) {
    const k = String(r.sku || '').trim().toUpperCase(); if (!k) continue;
    const e = m[k] || (m[k] = { qty: 0, start: '', ready: '', sup: [], parts: [], noDate: 0 });
    const q = Number(r.qty) || 0;
    e.qty += q;
    const s = String(r.start || '').trim(), rd = String(r.ready || '').trim(), sp = String(r.supplier || '').trim();
    if (s && (!e.start || s < e.start)) e.start = s;
    if (rd && (!e.ready || rd > e.ready)) e.ready = rd;
    if (sp && !e.sup.includes(sp)) e.sup.push(sp);
    e.parts.push({ q, ready: rd, supplier: sp });
    if (!rd) e.noDate += q;
  }
  return m;
}

/* ---------------- the master's details over the snapshot (replMasterSync) ---------------- */

export const REPL_STOP_RE = /discontinu|use ?in ?mix/i;
const pick = (a: unknown, b: unknown): string => (String(a == null ? '' : a).trim() || (b as string) || '');

/** The snapshot rows with the master's colour, size, sub-category and listing status laid over them; the rows themselves are not changed. */
export function syncWithMaster(rows: readonly Row[], mdbOf: (sku: unknown) => Row | null | undefined): Row[] {
  return rows.map(r => {
    const m = r && r.sku ? mdbOf(r.sku) : null;
    if (!m) return r;
    const ls = String(m.listingStatus || '').trim();
    const st: Row = ls ? {
      status: ls,
      stopped: REPL_STOP_RE.test(ls) || (!!r.stopped && /not stocked in India/.test(r.stopReason || '')),
      stopReason: REPL_STOP_RE.test(ls) ? `Master Database: listing status "${ls}"` : (r.stopped && /not stocked in India/.test(r.stopReason || '') ? r.stopReason : ''),
    } : {};
    return Object.assign({}, r, { color: pick(m.color, r.color), size: pick(m.size, r.size), subcat: pick(m.subtype, r.subcat) }, st);
  });
}

/** replRowMap: SKU (upper case) -> its snapshot row with the brand, SP first, the first row of a SKU wins. */
export function replRowMap(brands: { SP?: readonly Row[] | null; CPC?: readonly Row[] | null }): Record<string, Row> {
  const m: Record<string, Row> = Object.create(null);
  (['SP', 'CPC'] as const).forEach(b => (brands[b] || []).forEach(r => {
    const k = String((r && r.sku) || '').trim().toUpperCase();
    if (k && !m[k]) m[k] = { ...r, brand: b };
  }));
  return m;
}

/** catalogSet: every SKU that exists as a listing (the snapshot's catalogSkus of both brands). */
export function catalogSet(lists: readonly (readonly unknown[] | null | undefined)[]): Set<string> {
  const s = new Set<string>();
  for (const l of lists) for (const k of l || []) { const u = String(k || '').trim().toUpperCase(); if (u) s.add(u); }
  return s;
}

/* ---------------- the projection ---------------- */

export interface PlanLike { y: number; m: number }

/** inProdArrivalMonth: the plan month a batch becomes usable in (-1 = no usable date, plan.length = after the horizon). */
export function inProdArrivalMonth(readyStr: unknown, plan: readonly PlanLike[], lead: Pick<Lead, 'disp' | 'sea'>, today: Today): number {
  if (!readyStr) return -1;
  const t = String(readyStr).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (!m) return -1;
  const y = +m[1]!, mo = +m[2]! - 1, d = +m[3]!;
  // Page quirk kept: a day the month does not have (30 Feb) is not refused, the browser rolls it into the next month (2 Mar).
  if (mo < 0 || mo > 11 || d < 1 || d > 31) return -1;
  const land = istMidnight(y, mo, d) + (lead.disp + lead.sea) * DAY_MS;
  if (!Number.isFinite(land)) return -1;
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i]!;
    const need = i === 0 ? istMidnight(today.y, today.m, today.d) : istMidnight(p.y, p.m, 1);     // the current month is "now"
    if (land <= need) return i;
  }
  return plan.length;                                // lands after the horizon: real, but too late
}

export interface Cascade { usedByMonth: number[]; shortByMonth: number[]; usedTotal: number; fromProd: number; fresh: number; india: number; prod: number }

/** The page's loop of indiaProjRows for one SKU: India stock first, then the batch once it can be sold, then fresh production. */
export function cascade(exc: readonly (number | undefined)[], india0: number, prodQty: number, arrival: number, months: number): Cascade {
  let india = india0, prod = 0, usedTotal = 0, fromProd = 0, fresh = 0;
  const usedByMonth: number[] = [], shortByMonth: number[] = [];
  for (let i = 0; i < months; i++) {
    if (i === arrival) prod += prodQty;
    const need = Math.max(0, -(exc[i] || 0));
    const fromIndia = Math.min(need, india); india -= fromIndia; usedTotal += fromIndia;
    let rem = need - fromIndia;
    const fp = Math.min(rem, prod); prod -= fp; fromProd += fp; rem -= fp;
    fresh += rem;
    usedByMonth.push(fromIndia);
    shortByMonth.push(rem);
  }
  return { usedByMonth, shortByMonth, usedTotal, fromProd, fresh, india, prod };
}

export interface IndiaStockRow { sku: string; qty: number }
export interface ProjRow {
  sku: string; key: string; brand: string; subcat: string; color: string; india0: number; usedByMonth: number[]; shortByMonth: number[];
  usedTotal: number; indiaLeft: number; prodQty: number; ready: string; supplier: string; arrival: number; fromProd: number; prodLeft: number;
  fresh: number; stopped: boolean; known: boolean; outAt: number;
}
export interface ProjFilters { brand: string; subcat: string; color: string; sku: string }

export interface ProjInputs {
  india: readonly IndiaStockRow[];
  rmap: Record<string, Row>;
  pmap: Record<string, InProdEntry>;
  plan: readonly PlanLike[];
  lead: Pick<Lead, 'disp' | 'sea'>;
  today: Today;
  /** the forecast of a snapshot row (fcFor), only asked for a SKU that is not stopped */
  forecastOf: (m: Row) => readonly ForecastMonth[];
  isStopped: (m: Row) => boolean;
  filters: ProjFilters;
}

/** indiaProjRows: every SKU that has India stock, something being made, or a shortfall; biggest fresh-production need first. */
export function indiaProjRows(inp: ProjInputs): ProjRow[] {
  const keys = new Set<string>();
  inp.india.forEach(r => { const k = String(r.sku || '').trim().toUpperCase(); if (k) keys.add(k); });
  Object.keys(inp.pmap).forEach(k => keys.add(k));
  const indiaQty: Record<string, number> = Object.create(null);
  inp.india.forEach(r => { const k = String(r.sku || '').trim().toUpperCase(); if (k) indiaQty[k] = Number(r.qty) || 0; });
  const f = inp.filters, fSku = f.sku.trim().toLowerCase();
  const out: ProjRow[] = [];
  keys.forEach(key => {
    const m = inp.rmap[key] || null;
    const india0 = indiaQty[key] ?? 0;
    const p = inp.pmap[key] || { qty: 0, start: '', ready: '', sup: [] as string[], parts: [], noDate: 0 };
    const sku = (m && m.sku) || (inp.india.find(r => String(r.sku || '').trim().toUpperCase() === key) || {} as Partial<IndiaStockRow>).sku || key;
    const brand = m ? m.brand : '', subcat = m ? (m.subcat || '') : '', color = m ? (m.color || '') : '';
    if (f.brand !== 'ALL' && brand !== f.brand) return;
    if (f.subcat && subcat !== f.subcat) return;
    if (f.color && color !== f.color) return;
    if (fSku && !String(sku).toLowerCase().includes(fSku)) return;
    const stopped = m ? inp.isStopped(m) : false;
    // A stopped SKU is never re-ordered, so it has no requirement to eat the stock — but the stock and what is in production still exist.
    const fc = (m && !stopped) ? inp.forecastOf(m) : [];
    const arrival = inProdArrivalMonth(p.ready, inp.plan, inp.lead, inp.today);
    const c = cascade(fc.map(x => x && x.exc), india0, p.qty, arrival, inp.plan.length);
    const outAt = (() => { let bal = india0; for (let i = 0; i < c.usedByMonth.length; i++) { bal -= c.usedByMonth[i]!; if (bal <= 0 && india0 > 0) return i; } return -1; })();
    const row: ProjRow = { sku: String(sku), key, brand, subcat, color, india0, usedByMonth: c.usedByMonth, shortByMonth: c.shortByMonth, usedTotal: c.usedTotal,
      indiaLeft: c.india, prodQty: p.qty, ready: p.ready, supplier: p.sup.join(', '), arrival, fromProd: c.fromProd, prodLeft: c.prod, fresh: c.fresh,
      stopped, known: !!m, outAt };
    if (!row.india0 && !row.prodQty && !row.fresh) return;   // nothing to say about this SKU
    out.push(row);
  });
  out.sort((a, b) => (b.fresh - a.fresh) || (b.india0 - a.india0));
  return out;
}

export interface ProjTotals {
  rows: number; india: number; used: number; left: number; prod: number; fresh: number; fromProd: number; outOfStock: number; usedByMonth: number[];
}
/** The KPI tiles and the SUBTOTAL line of renderIndiaProj, over every row (not only the ones drawn). */
export function projTotals(rows: readonly ProjRow[], months: number): ProjTotals {
  const tot = (f: (r: ProjRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  return { rows: rows.length, india: tot(r => r.india0), used: tot(r => r.usedTotal), left: tot(r => r.indiaLeft), prod: tot(r => r.prodQty), fresh: tot(r => r.fresh),
    fromProd: tot(r => r.fromProd), outOfStock: rows.filter(r => r.outAt >= 0).length,
    usedByMonth: Array.from({ length: months }, (_, i) => tot(r => r.usedByMonth[i] || 0)) };
}

/* ---------------- the list view (renderIndia) ---------------- */

export interface ListRow { sku: string; key: string; qty: number; known: boolean; noFba: boolean; brand: string; subcat: string; color: string; size: string }
export type ShowBucket = 'all' | 'zero' | 'pos' | 'unknown' | 'known';
export const SHOW_BUCKETS: readonly ShowBucket[] = ['all', 'zero', 'pos', 'unknown', 'known'];
export interface ListFilters extends ProjFilters { show: ShowBucket }
export interface ListAnswer {
  kpis: { skus: number; units: number; zero: number; notOnAmazon: number };
  subtotal: number;
  rows: ListRow[];
}

/** renderIndia: every Finished-Goods SKU with what Amazon's side knows of it, the filters, and the KPIs of the view without the "Show" bucket. */
export function indiaList(india: readonly IndiaStockRow[], rmap: Record<string, Row>, cat: ReadonlySet<string>, f: ListFilters): ListAnswer {
  let rows: ListRow[] = india.map(r => {
    const k = String(r.sku || '').trim().toUpperCase();
    const m = rmap[k] || null;
    return { sku: r.sku, key: k, qty: Number(r.qty) || 0, known: !!rmap[k] || cat.has(k), noFba: !m && cat.has(k),
      brand: m ? m.brand : '', subcat: m ? (m.subcat || '') : '', color: m ? (m.color || '') : '', size: m ? (m.size || '') : '' };
  });
  if (f.brand !== 'ALL') rows = rows.filter(r => r.brand === f.brand);
  const fSku = f.sku.trim().toLowerCase();
  if (f.subcat) rows = rows.filter(r => r.subcat === f.subcat);
  if (f.color) rows = rows.filter(r => r.color === f.color);
  if (fSku) rows = rows.filter(r => r.sku.toLowerCase().includes(fSku));
  const base = rows;                           // the KPIs describe this view, not the "Show" bucket
  if (f.show === 'zero') rows = rows.filter(r => r.qty <= 0);
  else if (f.show === 'pos') rows = rows.filter(r => r.qty > 0);
  else if (f.show === 'unknown') rows = rows.filter(r => !r.known);
  else if (f.show === 'known') rows = rows.filter(r => r.known);
  return { kpis: { skus: base.length, units: base.reduce((s, r) => s + r.qty, 0), zero: base.filter(r => r.qty <= 0).length, notOnAmazon: base.filter(r => !r.known).length },
    subtotal: rows.reduce((s, r) => s + r.qty, 0), rows };
}
