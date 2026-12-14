/* INDIA STOCK (screen key india), ANSWERED BY THE SERVER: the stock list and the month-by-month projection. Read only.
 *
 * The page (Replenish-App/src/app/replenishment/india-stock.js + india-projection.js) loads the Replenishment snapshot (8 MB), the
 * Finished-Goods ledger, the order book and the sales orders, works the forecast of every SKU out in the browser and then walks it:
 * India stock first, then what is already in production (once it can be sold), then fresh production. Here the server does the same
 * with the rules-biz ports (india-projection.ts, repl-forecast.ts, projection-method.ts, projection-season.ts, fg-stock.ts). No page
 * code is loaded.
 *
 * WHAT THIS FILE TAKES FROM THE REGISTERS CACHE: pt_fgiLedger (India stock = Finished Goods), pt_masterDB (pack, colour, size,
 * sub-category, listing status), pt_salesOrders (the dates the orders promised).
 * WHAT IT IS GIVEN (said, not hidden — these are not in the registers cache):
 *   repl()        the Replenishment snapshot of both brands (Firestore repl / replrows today; rows, recCols, catalogSkus) and the typed
 *                 notes beside it (status overrides, discontinue flags, typed projections: rp_statusOverride, rp_projOverride)
 *   orderLines()  the Order Console's lines as the page's ordLines() gives them (OrderLinesService.current().lines): what is being made
 *   pcsPerPack?   the page's obPcsPerPack fallback (pieces in one sellable unit when the master records no pack). NOT PORTED: without
 *                 it a SKU with no recorded pack counts as 1 piece per unit, so its India stock can read higher than on the page.
 *
 * VIEWS OF THE PROJECTION: 'a' (article x colour, Ravi's method — the page's default), 'f' (flat), '0' (typed by hand, else flat).
 * The two season views ('s', '1') need the page's new-SKU model (colour-trend.js nlAutoOf), which is NOT ported: they are refused.
 *
 * Never throws from query(). A failed or incomplete read of anything is { ok: false, error }, except that the last good answer's data
 * is kept for up to STALE_MS and then says so (`stale`). A snapshot with no rows, an order-line list that is not a list, or a stock
 * ledger that was not read are refused: an empty column would ask for production that may already be running. */

import type { RegistersCache } from '../registers-cache.ts';
import { fgStock, fgIndia } from '../rules-biz/fg-stock.ts';
import { buildFcPlan, isStopped, replForecast, PROJ_VIEWS, type ProjView, type PlanCol } from '../rules-biz/repl-forecast.ts';
import { xmIndex, type MethodIndex } from '../rules-biz/projection-method.ts';
import type { ForecastMonth } from '../rules-biz/projection-season.ts';
import {
  istToday, ptList, ordDueIndex, ordProdRows, inProdMap, syncWithMaster, replRowMap, catalogSet, indiaProjRows, projTotals, indiaList,
  DEFAULT_LEAD, SHOW_BUCKETS, type Lead, type Today, type InProdEntry, type ProjRow, type ProjTotals, type IndiaStockRow, type ShowBucket,
} from '../rules-biz/india-projection.ts';

type Row = Record<string, any>;
const isObj = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);

/** The registers this read needs in the cache. */
export const indiaProjectionPaths: string[] = ['pt_fgiLedger', 'pt_masterDB', 'pt_salesOrders'];

export const MAX_LIMIT = 600;             // rows in one answer
export const DEFAULT_LIMIT = 300;         // what the page draws
export const MAX_HORIZON = 24;
export const DEFAULT_HORIZON = 9;
const MAX_ROWS = 400_000;                 // snapshot rows / order lines / ledger rows taken in at all
const STALE_MS = 10 * 60_000;             // an older good copy is served this long when a refresh fails, and says so
const FEED_MS = 25_000;                   // time a provider has to answer

export interface SnapBrand { rows: Row[]; recCols?: string[]; catalogSkus?: string[]; at?: string | number | null }
export interface ReplFeed {
  snapshot: { SP?: SnapBrand | null; CPC?: SnapBrand | null };
  /** SKU (upper case) -> 'Listed' | 'Need Listing' | 'Discontinue' | 'Use In Mix' */
  statusOverride?: Record<string, unknown> | null;
  /** SKU (upper case) -> true: discontinued by the old Top-ASIN flag */
  disc?: Record<string, unknown> | null;
  /** "SKU|YYYY-MM" -> typed projection */
  projOverride?: Record<string, unknown> | null;
}

export interface IndiaQuery {
  view: 'projection' | 'list'; proj: ProjView; horizon: number; lead: Lead;
  brand: 'ALL' | 'SP' | 'CPC'; subcat: string; color: string; sku: string; show: ShowBucket; offset: number; limit: number;
}

const leadNum = (v: unknown, name: string): number | string => {
  const n = Number(v);
  if (v === '' || !Number.isFinite(n) || n < 0 || n > 3650) return `lead.${name} must be a number of days from 0 to 3650.`;
  return Math.round(n);                                      // the page keeps whole days
};

/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkQuery(x: unknown): { q: IndiaQuery } | { error: string } {
  if (x != null && (typeof x !== 'object' || Array.isArray(x))) return { error: 'The question must be an object.' };
  const o = (x || {}) as Row;
  const view = o.view == null || o.view === '' ? 'projection' : String(o.view);
  if (view !== 'projection' && view !== 'list') return { error: 'view must be "projection" or "list".' };
  const proj = o.proj == null || o.proj === '' ? 'a' : String(o.proj);
  if (proj === 's' || proj === '1') return { error: 'The season views of the projection (s, 1) need the new-SKU model of the page, which the server does not have. Use a (article x colour), f (flat) or 0 (typed by hand).' };
  if (!(PROJ_VIEWS as readonly string[]).includes(proj)) return { error: 'proj must be "a", "f" or "0".' };
  const horizon = o.horizon == null || o.horizon === '' ? DEFAULT_HORIZON : Number(o.horizon);
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > MAX_HORIZON) return { error: `horizon must be a whole number of months, 1 to ${MAX_HORIZON}.` };
  const lead: Lead = { ...DEFAULT_LEAD };
  if (o.lead != null) {
    if (!isObj(o.lead)) return { error: 'lead must be an object with prod, disp, air, sea (days).' };
    for (const k of ['prod', 'disp', 'air', 'sea'] as const) {
      if (o.lead[k] == null) continue;
      const v = leadNum(o.lead[k], k); if (typeof v === 'string') return { error: v };
      lead[k] = v;
    }
  }
  const brand = o.brand == null || o.brand === '' ? 'ALL' : String(o.brand).toUpperCase();
  if (brand !== 'ALL' && brand !== 'SP' && brand !== 'CPC') return { error: 'brand must be ALL, SP or CPC.' };
  for (const k of ['subcat', 'color', 'sku'] as const) {
    if (o[k] != null && typeof o[k] !== 'string') return { error: `${k} must be text.` };
    if (o[k] != null && o[k].length > 200) return { error: `The ${k} filter is too long.` };
  }
  const show = o.show == null || o.show === '' ? 'all' : String(o.show);
  if (!(SHOW_BUCKETS as readonly string[]).includes(show)) return { error: 'show must be all, zero, pos, unknown or known.' };
  const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? DEFAULT_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { view: view as IndiaQuery['view'], proj: proj as ProjView, horizon, lead, brand: brand as IndiaQuery['brand'],
    subcat: String(o.subcat ?? ''), color: String(o.color ?? ''), sku: String(o.sku ?? ''), show: show as ShowBucket, offset, limit } };
}

/** Everything the answers are built from, worked out once per refresh. */
export interface IndiaState {
  at: number; today: Today;
  rowsByBrand: { SP: Row[]; CPC: Row[] };
  rmap: Record<string, Row>; cat: Set<string>; recCols: string[];
  india: IndiaStockRow[]; pmap: Record<string, InProdEntry>;
  method: MethodIndex;
  statusOverride: Record<string, unknown>; disc: Record<string, unknown>; projOverride: Record<string, unknown>;
  snapshotAt: Record<string, string | null>;
  forecasts: Map<string, Map<string, readonly ForecastMonth[]>>;
}

const atText = (v: unknown): string | null => {
  if (v == null || v === '') return null;
  const t = typeof v === 'number' ? v : Date.parse(String(v));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** The state from plain registers and the two provided feeds. Throws a plain-words Error for anything it cannot read exactly. */
export function buildState(data: Record<string, unknown>, feed: ReplFeed, lines: readonly Row[], now: number,
  pcsPerPack?: (sku: string) => unknown): IndiaState {
  for (const p of indiaProjectionPaths) if (data[p] === undefined) throw new Error(`The register ${p} was not read, so India stock is not known.`);
  if (!isObj(feed) || !isObj(feed.snapshot)) throw new Error('The Replenishment snapshot was not given.');
  const brands: Record<string, SnapBrand | null | undefined> = { SP: feed.snapshot.SP, CPC: feed.snapshot.CPC };
  let total = 0;
  for (const b of ['SP', 'CPC']) {
    const s = brands[b];
    if (s != null && !(isObj(s) && Array.isArray(s.rows))) throw new Error(`The Replenishment snapshot of ${b} is not a list of rows.`);
    total += s ? s.rows.length : 0;
  }
  if (!total) throw new Error('The Replenishment snapshot has no rows, so there is no forecast to project from.');
  if (total > MAX_ROWS) throw new Error('The Replenishment snapshot is too big to work out at once.');
  if (!Array.isArray(lines)) throw new Error('The order lines are not a list, so what is being made is not known.');
  if (lines.length > MAX_ROWS) throw new Error('There are too many order lines to work out at once.');
  for (const k of ['pt_fgiLedger', 'pt_masterDB', 'pt_salesOrders'] as const) {
    const v = data[k];
    if (v != null && typeof v !== 'object') throw new Error(`The register ${k} has a shape this read does not know.`);
  }

  // the master, as mdbOf: the first row of a SKU wins
  const mdbMap = new Map<string, Row>();
  for (const r of ptList(data.pt_masterDB)) { if (r && r.sku) { const k = String(r.sku).trim().toUpperCase(); if (!mdbMap.has(k)) mdbMap.set(k, r); } }
  const mdbOf = (sku: unknown): Row | undefined => mdbMap.get(String(sku == null ? '' : sku).trim().toUpperCase());

  const rowsByBrand = { SP: syncWithMaster(brands.SP?.rows || [], mdbOf), CPC: syncWithMaster(brands.CPC?.rows || [], mdbOf) };
  const today = istToday(now);
  const method = xmIndex(rowsByBrand, { y: today.y, m: today.m }, mdbOf);
  const recCols = [...new Set(['SP', 'CPC'].flatMap(b => (brands[b] && brands[b]!.recCols) || []))];

  // India stock: what Finished Goods holds, in sellable units (pieces / pack)
  const stock = fgStock(data.pt_fgiLedger);
  const d = fgIndia(stock, sku => (mdbOf(sku) || {}).packOf, pcsPerPack ? sku => pcsPerPack(sku) : () => 0);
  const india: IndiaStockRow[] = Object.keys(d).map(k => ({ sku: k, qty: d[k]![0] }));

  const pmap = inProdMap(ordProdRows(lines, ordDueIndex(ptList(data.pt_salesOrders))));
  return { at: now, today, rowsByBrand, rmap: replRowMap(rowsByBrand), cat: catalogSet([brands.SP?.catalogSkus, brands.CPC?.catalogSkus]), recCols, india, pmap, method,
    statusOverride: isObj(feed.statusOverride) ? feed.statusOverride : {}, disc: isObj(feed.disc) ? feed.disc : {}, projOverride: isObj(feed.projOverride) ? feed.projOverride : {},
    snapshotAt: { SP: atText(brands.SP?.at), CPC: atText(brands.CPC?.at) }, forecasts: new Map() };
}

export type IndiaAnswer =
  | { ok: true; view: 'projection'; proj: ProjView; horizon: number; at: string; stale?: string; snapshotAt: Record<string, string | null>; notes: string[];
      plan: { key: string; label: string; days: number }[]; totals: ProjTotals; total: number; offset: number; rows: ProjRow[] }
  | { ok: true; view: 'list'; at: string; stale?: string; snapshotAt: Record<string, string | null>; notes: string[];
      kpis: { skus: number; units: number; zero: number; notOnAmazon: number }; subtotal: number; total: number; offset: number; rows: Row[] }
  | { ok: false; error: string };

const NOTE_PACK = 'India stock is in sellable units (pieces / the pack the Master Database records); a SKU with no recorded pack counts as 1 piece per unit here, where the page also applies its own pack rule.';

/** The answer for one question from a state. Pure apart from the state's forecast cache. */
export function answer(st: IndiaState, q: IndiaQuery, stale?: string): IndiaAnswer {
  const notes = [NOTE_PACK];
  const base = { at: new Date(st.at).toISOString(), ...(stale ? { stale } : {}), snapshotAt: st.snapshotAt, notes };
  if (q.view === 'list') {
    const a = indiaList(st.india, st.rmap, st.cat, { brand: q.brand, subcat: q.subcat, color: q.color, sku: q.sku, show: q.show });
    return { ok: true, view: 'list', ...base, kpis: a.kpis, subtotal: a.subtotal, total: a.rows.length, offset: q.offset, rows: a.rows.slice(q.offset, q.offset + q.limit) };
  }
  const plan: PlanCol[] = buildFcPlan(st.today, q.horizon, st.recCols);
  const ck = q.proj + '|' + q.horizon;
  let memo = st.forecasts.get(ck);
  if (!memo) { memo = new Map(); st.forecasts.set(ck, memo); }
  const stoppedOf = (m: Row): boolean => isStopped(m, st.statusOverride, st.disc);
  const forecastOf = (m: Row): readonly ForecastMonth[] => {
    const k = String(m.sku || '').trim().toUpperCase();
    let v = memo!.get(k);
    if (v === undefined) {
      v = replForecast(m, { plan, today: st.today, view: q.proj, stopped: stoppedOf(m), overrides: st.projOverride, method: st.method });
      memo!.set(k, v);
    }
    return v;
  };
  const rows = indiaProjRows({ india: st.india, rmap: st.rmap, pmap: st.pmap, plan, lead: q.lead, today: st.today, forecastOf, isStopped: stoppedOf,
    filters: { brand: q.brand, subcat: q.subcat, color: q.color, sku: q.sku } });
  const totals = projTotals(rows, plan.length);
  // refuse a result that is not made of numbers: the page would draw garbage there
  for (const n of [totals.india, totals.used, totals.left, totals.prod, totals.fresh, totals.fromProd, ...totals.usedByMonth]) {
    if (!Number.isFinite(n)) return { ok: false, error: 'A figure of the projection is not a number, so nothing is shown. Check the snapshot and the India stock.' };
  }
  if (q.proj === '0') notes.push('Typed projections are used where they exist (view 0).');
  return { ok: true, view: 'projection', proj: q.proj, horizon: q.horizon, ...base, plan: plan.map(p => ({ key: p.key, label: p.label, days: p.days })),
    totals, total: rows.length, offset: q.offset, rows: rows.slice(q.offset, q.offset + q.limit) };
}

export interface IndiaDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  repl: () => Promise<ReplFeed>;
  orderLines: () => Promise<readonly Row[] | { lines: readonly Row[] }>;
  pcsPerPack?: (sku: string) => unknown;
  now?: () => number;
  maxAgeMs?: number;
  timeoutMs?: number;
}

/** A promise that gives up after ms, with a plain sentence. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: any;
  const guard = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} did not answer within ${Math.round(ms / 1000)} seconds.`)), ms); });
  return Promise.race([p, guard]).finally(() => clearTimeout(t));
}

export class IndiaProjectionService {
  private d: IndiaDeps;
  private state: IndiaState | null = null;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: IndiaDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    const ms = this.d.timeoutMs ?? FEED_MS, now = (this.d.now || Date.now)();
    const failed = await within(this.d.cache.refresh(), ms * 2, 'The registers read');
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    const [feed, got] = await Promise.all([within(this.d.repl(), ms, 'The Replenishment snapshot'), within(this.d.orderLines(), ms, 'The order lines')]);
    const lines = Array.isArray(got) ? got : (isObj(got) ? (got as Row).lines : null);
    this.state = buildState({ ...this.d.cache.data }, feed, lines as Row[], now, this.d.pcsPerPack);
  }

  /** The state, worked out again when older than maxAgeMs (default 30 s). Two requests at once share one refresh. When a refresh
   *  fails the last good state is served for up to ten minutes and says why (`stale`); older than that, the failure is the answer. */
  private async current(): Promise<{ st: IndiaState; stale?: string }> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.state || now - this.state.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 300); })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.state) throw new Error('India stock is not ready: ' + (this.lastError || 'still reading'));
    if (this.lastError) {
      if (now - this.state.at > STALE_MS) throw new Error('India stock could not be read just now (' + this.lastError + ').');
      return { st: this.state, stale: this.lastError };
    }
    return { st: this.state };
  }

  /** One answer. Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown, _who?: string): Promise<IndiaAnswer> {
    try {
      const chk = checkQuery(raw);
      if ('error' in chk) return { ok: false, error: chk.error };
      const cur = await this.current();
      return answer(cur.st, chk.q, cur.stale);
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
