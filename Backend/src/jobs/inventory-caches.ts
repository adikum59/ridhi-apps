/* THE NIGHTLY 'daily' AND 'weekly' CACHES, built from the inventory orders table (13 Dec 2026), for jobs/order-audits.ts.
 *
 * WHAT THE AUDIT READS (decided from OrderAudits.gs + order-audits-checks.ts, 13 Dec):
 *   daily   cache.d[brand][day][0]            the day's SALES in dollars (the unit and order counts are never read)
 *   weekly  cache.rows[brand][asin][week][1]  the ASIN's revenue in that week (units never read)
 *   both    cache.at                          only printed
 * WHAT THIS BUILDS: the whole of both caches as Nightly.gs writes them, from the orders table alone:
 *   daily   { at, d: { SP|CPC: { 'YYYY-MM-DD': [sales, units, orders] } } }      nPhaseOrders_('daily') + nMergeDaily_
 *   weekly  { at, rows: { SP|CPC: { ASIN: { 'YYYY-MM-DD'(Sunday): [units, revenue] } } } }   nPhaseOrders_('weekly') + nMergeWeekly_
 * Counted the way the .gs counts (dailySalesChunk_ / weeklySalesChunk_ in WeeklyPpc.gs): MCF rows, cancelled rows and rows of
 * another sales channel (chanOk_: blank is kept) are out; the day is order_date (Los Angeles); a week is Sunday..Saturday; daily
 * keeps the 800 days back from today in Los Angeles; weekly keeps the 26 weeks ending with this one; sales are rounded to cents
 * the way the merges round them; ASINs are trimmed and upper-cased; daily orders are counted by a change of Order ID in
 * (order_id, sku) order, which is the .gs's own rule over a sheet whose lines of one order sit together.
 *
 * NOT BUILT (cannot come from the orders table, and the audit never reads them):
 *   daily.d.SHOP   Shopify's daily totals (nPhaseShop_ / shopifyDaily_): left out, the cache says so in `omitted`
 *   weekly.check   nWeekVsDay_'s verdict (needs the whole 800-day daily window beside the weeks): left out, listed in `omitted`
 *   the other nightly caches (dailyAsin, ads*, srchTerm, targeting, adGroup, placement, sessions, shopSku*): other sources
 *   (dailyAsin IS computable from orders - per ASIN per day for 45 days - but nothing in the audit reads it, so it is not built)
 *
 * RULES (each has a test): every read has a time limit; ONE failing read, an unreadable row (no Order ID / SKU, a date that is not
 * a date, units or revenue that are not numbers, a flag that is not true/false), the same order line twice, a set over the size
 * limit, or a store that holds no orders at all makes the call throw - never a partial or an empty cache. A brand with no orders
 * in the window gets an empty object, as the nightly gives it. Deliberate differences from the .gs: it read what a sheet held and
 * took junk as 0 (here junk is refused); its order count could count an order twice where 12,000-row slices met (here an order is
 * counted once). */

import type { Brand, InventoryStore, OrderRow } from '../lib/inventory-store.ts';
import { DAY, ptToday, startOfDay, ymd } from '../lib/dates.ts';
import { withTimeout } from '../lib/with-timeout.ts';
import { WEEKLY_WEEKS, weekKeyOf, weeklyKeys } from '../routes/weekly-keys.ts';
import { NIGHTLY_DAILY_DAYS, SCRIPT_TZ, chanOk } from './order-audits-checks.ts';
import { storeOrdersSource, type OrdersSourceOpts } from './inventory-inputs.ts';
import type { CacheSource, OrdersSource } from './order-audits.ts';

export const CACHE_BRANDS: readonly Brand[] = ['SP', 'CPC'];
export const CACHE_LIMITS = {
  /** most order rows one brand's read may hold (the store itself refuses past READ_LIMIT = 400,000) */
  maxOrders: 400_000,
  /** longest weekly window (weeklyKeys_ clamps at 104 as well) */
  maxWeeks: 104,
  readTimeoutMs: 80_000,
} as const;
/** later than any order date: the .gs never cut the window off at "today", so neither does the read */
const FAR_FUTURE = '9999-12-31';

export type DailyCell = [sales: number, units: number, orders: number];
export type WeekCell = [units: number, revenue: number];
export interface DailyCache {
  at: string; from: string; source: 'orders-table'; omitted: string[];
  d: Record<string, Record<string, DailyCell>>;
}
export interface WeeklyCache {
  at: string; from: string; source: 'orders-table'; omitted: string[];
  rows: Record<string, Record<string, Record<string, WeekCell>>>;
}

/** One order row, checked and ready to count. */
export interface Line { id: string; sku: string; asin: string; dMs: number; units: number; rev: number; cancelled: boolean; mcf: boolean; channel: string }

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (d: unknown): d is string => typeof d === 'string' && DATE.test(d) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);
const cents = (n: number) => Math.round(n * 100) / 100;

function numOf(v: unknown, what: string): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new Error(`${what} is not a number`);
  return n;
}
function textOrNull(v: unknown, what: string): string {
  if (v == null) return '';
  if (typeof v !== 'string') throw new Error(`${what} is not text`);
  return v;
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The rows of one brand, each checked, in (order_id, sku) order. Throws on anything unreadable, a repeated line, or too many rows. */
export function orderLines(brand: Brand, got: unknown, maxOrders: number = CACHE_LIMITS.maxOrders): Line[] {
  if (!Array.isArray(got)) throw new Error(`${brand} orders: the store did not answer a list`);
  if (got.length > maxOrders) throw new Error(`${brand} orders: ${got.length} rows is over the limit of ${maxOrders}; refusing a set this large`);
  const seen = new Set<string>(), out: Line[] = [];
  for (const r of got as OrderRow[]) {
    if (!r || typeof r !== 'object') throw new Error(`${brand} orders: a row is not an object`);
    if (typeof r.order_id !== 'string' || !r.order_id.trim()) throw new Error(`${brand} orders: a row has no Order ID`);
    if (typeof r.sku !== 'string' || !r.sku.trim()) throw new Error(`${brand} order ${r.order_id}: no SKU`);
    const what = `${brand} order ${r.order_id}`;
    if (!isDate(r.order_date)) throw new Error(`${what} has no valid date`);
    const key = r.order_id + '\u0001' + r.sku;
    if (seen.has(key)) throw new Error(`${what} SKU ${r.sku} is in the read twice`);
    seen.add(key);
    if (r.mcf != null && typeof r.mcf !== 'boolean') throw new Error(`${what} MCF flag is not true/false`);
    out.push({
      id: r.order_id, sku: r.sku, asin: textOrNull(r.asin, `${what} ASIN`), dMs: startOfDay(r.order_date), units: numOf(r.units, `${what} units`), rev: numOf(r.revenue, `${what} revenue`),
      cancelled: textOrNull(r.status, `${what} status`).toLowerCase() === 'cancelled', mcf: r.mcf === true, channel: textOrNull(r.channel, `${what} channel`),
    });
  }
  return out.sort((a, b) => cmp(a.id, b.id) || cmp(a.sku, b.sku));
}

/** The day window of dailySalesChunk_: [today in Los Angeles - back days, ...), back clamped to 1..800. */
export function dailyFrom(nowMs: number, days: number = NIGHTLY_DAILY_DAYS): string {
  const back = clamp(Number(days) || 400, 1, NIGHTLY_DAILY_DAYS);
  return ymd(startOfDay(ptToday(nowMs)) - back * DAY);
}

/** dailySalesChunk_ over one brand's lines + nMergeDaily_: { day: [sales, units, orders] }. */
export function dailyFromLines(lines: readonly Line[], nowMs: number, days: number = NIGHTLY_DAILY_DAYS): Record<string, DailyCell> {
  const cutoff = startOfDay(dailyFrom(nowMs, days));
  const out: Record<string, DailyCell> = {};
  let prevOrder = '';
  for (const l of lines) {
    if (l.mcf) continue;
    if (!chanOk(l.channel)) continue;                 // other marketplaces, other currencies
    if (l.cancelled) continue;
    if (!l.dMs || l.dMs < cutoff) continue;
    const b = out[ymd(l.dMs)] || (out[ymd(l.dMs)] = [0, 0, 0]);
    b[0] += l.rev;
    b[1] += l.units;
    if (l.id !== prevOrder) { b[2] += 1; prevOrder = l.id; }
  }
  // the chunk rounds each day to cents, then the merge adds it to 0 and rounds again
  for (const d of Object.keys(out)) out[d][0] = cents(cents(out[d][0]) + 0);
  return out;
}

/** weeklySalesChunk_ over one brand's lines + nMergeWeekly_: { ASIN: { week: [units, revenue] } }. */
export function weeklyFromLines(lines: readonly Line[], nowMs: number, weeks: number = WEEKLY_WEEKS): Record<string, Record<string, WeekCell>> {
  const keys = weeklyKeys(weeks, nowMs), first = keys[0], want = new Set(keys);
  const out: Record<string, Record<string, WeekCell>> = {};
  for (const l of lines) {
    const asin = l.asin.trim().toUpperCase(); if (!asin) continue;
    if (l.mcf) continue;
    if (!chanOk(l.channel)) continue;
    if (l.cancelled) continue;
    if (!l.dMs) continue;
    const wk = weekKeyOf(l.dMs);
    if (wk < first || !want.has(wk)) continue;
    const a = out[asin] || (out[asin] = {});
    const b = a[wk] || (a[wk] = [0, 0]);
    b[0] += l.units;
    b[1] += l.rev;
  }
  for (const a of Object.keys(out)) for (const w of Object.keys(out[a])) out[a][w][1] = cents(out[a][w][1] + 0);
  return out;
}

/** Nightly.gs nowStamp_: 'yyyy-MM-dd HH:mm' in the script's own zone. */
export function nowStamp(nowMs: number): string {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat('en-US', { timeZone: SCRIPT_TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(nowMs))) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export interface CacheOpts {
  now?: () => number;
  /** daily window in days (default and most: 800, NIGHTLY_DAILY_DAYS) */
  days?: number;
  /** weekly window in weeks (default 26, most 104) */
  weeks?: number;
  readTimeoutMs?: number;
  maxOrders?: number;
}

function intIn(v: unknown, what: string, lo: number, hi: number, dflt: number): number {
  if (v === undefined) return dflt;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw new Error(`${what} must be a whole number from ${lo} to ${hi}`);
  return v;
}

/** The nightly 'daily' and 'weekly' caches from the orders table. Any other name is refused; a cache that cannot be built whole throws. */
export function storeCacheSource(store: InventoryStore, o: CacheOpts = {}): CacheSource {
  const now = o.now ?? Date.now;
  const days = intIn(o.days, 'days', 1, NIGHTLY_DAILY_DAYS, NIGHTLY_DAILY_DAYS);
  const weeks = intIn(o.weeks, 'weeks', 1, CACHE_LIMITS.maxWeeks, WEEKLY_WEEKS);
  const readMs = intIn(o.readTimeoutMs, 'readTimeoutMs', 1, 3_600_000, CACHE_LIMITS.readTimeoutMs);
  const maxOrders = intIn(o.maxOrders, 'maxOrders', 1, 5_000_000, CACHE_LIMITS.maxOrders);

  async function linesOf(from: string, what: string): Promise<Record<string, Line[]>> {
    const got = await Promise.all(CACHE_BRANDS.map(async b => {
      const rows = await withTimeout(() => store.getOrders(b, from, FAR_FUTURE), readMs, `reading the ${b} orders for the ${what} cache`);
      return [b, orderLines(b, rows, maxOrders)] as const;
    }));
    if (got.every(([, l]) => !l.length)) throw new Error(`the store holds no orders from ${from}; refusing to build an empty ${what} cache`);
    return Object.fromEntries(got);
  }

  return {
    async read(name: 'daily' | 'weekly'): Promise<unknown | null> {
      if (name !== 'daily' && name !== 'weekly') throw new Error(`no cache named "${String(name).slice(0, 40)}" (only daily and weekly are built here)`);
      const t = now();
      if (!Number.isFinite(t)) throw new Error('the clock did not give a time');
      if (name === 'daily') {
        const from = dailyFrom(t, days), lines = await linesOf(from, 'daily');
        const d: DailyCache['d'] = {};
        for (const b of CACHE_BRANDS) d[b] = dailyFromLines(lines[b], t, days);
        const c: DailyCache = { at: nowStamp(t), from, source: 'orders-table', omitted: ['SHOP'], d };
        return c;
      }
      const from = weeklyKeys(weeks, t)[0], lines = await linesOf(from, 'weekly');
      const rows: WeeklyCache['rows'] = {};
      for (const b of CACHE_BRANDS) rows[b] = weeklyFromLines(lines[b], t, weeks);
      const c: WeeklyCache = { at: nowStamp(t), from, source: 'orders-table', omitted: ['check'], rows };
      return c;
    },
  };
}

/** Everything order-audits needs from the store: the Orders rows and the two caches, with one clock. */
export function storeAuditSources(store: InventoryStore, o: CacheOpts & Pick<OrdersSourceOpts, 'from' | 'to'> = {}): { orders: OrdersSource; caches: CacheSource } {
  const now = o.now ?? Date.now;
  const { from, to, ...cache } = o;
  return { orders: storeOrdersSource(store, { from, to, now }), caches: storeCacheSource(store, { ...cache, now }) };
}
