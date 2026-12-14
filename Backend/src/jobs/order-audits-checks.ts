/* The three audits of Pricing-API/OrderAudits.gs that can run on a timer, as plain functions over ROWS (no sheet, no log):
 *
 *   dupCheck     ordersDupCheck   are the same order lines in the workbook twice?
 *   dailyAudit   dailyAudit       the workbook against the nightly `daily` cache, day by day
 *   weeklyAudit  weeklyAudit      the workbook against the nightly per-ASIN `weekly` cache, week by week
 *
 * and render* give back exactly the lines the Apps Script wrote with Logger.log (a test runs the .gs in a node:vm on the
 * same rows and requires the same lines), so a person reading the old log and the new report sees the same thing.
 *
 * Rows are the Orders tab WITHOUT its header row (the .gs reads from row 2): [0] order id  [2] date  [4] ASIN  [5] units
 * [6] sales  [7] status  [8] sales channel  [9] "MCF" flag. The same rules as the .gs, quirks kept:
 *   - MCF rows and cancelled rows are skipped; a row with NO channel is kept (the column was added late); other channels
 *     are not dollars, so daily counts them apart (offChan) instead of adding them.
 *   - dates are read back AS WRITTEN (the yyyy-mm-dd inside the cell), never converted; a real Date object is read in the
 *     script's own zone (Asia/Kolkata), as Session.getScriptTimeZone() did.
 *   - keys are kept in PLAIN objects, as the .gs does: a 10-digit all-number ASIN sorts before the letters in the
 *     "worst first" list for the same reason it did there.
 *   - the day cutoff counts back from today's date in the MARKETPLACE's zone (America/Los_Angeles), not the server's.
 * Added here (the .gs read a sheet it could trust): a row that is not a list is skipped and counted (badRows), and a cache
 * whose shape is wrong is reported as such instead of being read as empty. */

import { DAY, ptToday, ymd } from '../lib/dates.ts';
import type { Brand } from '../lib/env.ts';
import { weekKeyOf, weeklyKeys } from '../routes/weekly-keys.ts';

export type Row = readonly unknown[];

/** Code.gs ORDERS_CHANNELS */
export const ORDERS_CHANNELS = ['amazon.com'];
/** Nightly.gs NIGHTLY_DAILY_DAYS */
export const NIGHTLY_DAILY_DAYS = 800;
/** the Apps Script project's own time zone (Research.gs toMs_ comment) */
export const SCRIPT_TZ = 'Asia/Kolkata';
export const BRAND_NAME: Record<Brand, string> = { SP: 'Ridhi', CPC: 'CPC' };
/** ORDERS_DATA_IDS order: 0 = Ridhi, 1 = CPC */
export const bookIx = (b: Brand): number => (b === 'SP' ? 0 : 1);

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);
const pad = (v: unknown, n: number) => String(v).padStart(n);
const loc = (n: number) => n.toLocaleString('en-US');
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Code.gs chanOk_ */
export function chanOk(v: unknown): boolean {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return true;
  return ORDERS_CHANNELS.indexOf(s) >= 0;
}

/** Research.gs toMs_: midnight UTC of the date in a cell, 0 when there is none. */
export function toMs(v: unknown, tz: string = SCRIPT_TZ): number {
  if (v instanceof Date && !isNaN(v.getTime())) {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(v);
    return Date.parse(day + 'T00:00:00Z');
  }
  const m = String(v == null ? '' : v).match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? Date.UTC(+m[1], (+m[2]) - 1, +m[3]) : 0;
}

const isMcf = (r: Row) => String(r[9] || '').toUpperCase() === 'MCF';
const isCancelled = (r: Row) => String(r[7] || '').toLowerCase() === 'cancelled';
const cutoffOf = (nowMs: number, back: number) => Date.parse(ptToday(nowMs) + 'T00:00:00Z') - back * DAY;

/** Only the rows that are lists (anything else is counted, never guessed at). */
function onlyRows(data: unknown): { rows: Row[]; badRows: number } {
  if (!Array.isArray(data)) throw new Error('the orders rows were not a list');
  const rows: Row[] = [];
  let badRows = 0;
  for (const r of data) { if (Array.isArray(r)) rows.push(r); else badRows++; }
  return { rows, badRows };
}

/* ------------------------------------------------------------------ duplicates */

export interface DupResult {
  kind: 'dup'; brand: Brand; back: number; rows: number; dupRows: number;
  perDay: Record<string, number>; dupDay: Record<string, number>; badRows: number;
}

export function dupCheck(data: unknown, brand: Brand, nowMs: number, days?: unknown): DupResult {
  const { rows: list, badRows } = onlyRows(data);
  const back = clamp(Number(days) || 60, 1, 400);
  const cutoff = cutoffOf(nowMs, back);
  const seen: Record<string, number> = {}, perDay: Record<string, number> = {}, dupDay: Record<string, number> = {};
  let rows = 0, dupRows = 0;
  for (const r of list) {
    if (isMcf(r)) continue;
    if (!chanOk(r[8])) continue;                    // other marketplaces, other currencies
    if (isCancelled(r)) continue;
    const dMs = toMs(r[2]); if (!dMs || dMs < cutoff) continue;
    const day = ymd(dMs);
    // Order id + ASIN + date: one line of one order on one day can only legitimately appear once.
    const key = String(r[0] || '') + '|' + String(r[4] || '') + '|' + day;
    rows++;
    perDay[day] = (perDay[day] || 0) + 1;
    if (seen[key]) { dupRows++; dupDay[day] = (dupDay[day] || 0) + 1; }
    seen[key] = (seen[key] || 0) + 1;
  }
  return { kind: 'dup', brand, back, rows, dupRows, perDay, dupDay, badRows };
}

export function renderDup(r: DupResult): string[] {
  const out = [
    'workbook  #' + bookIx(r.brand) + '  (' + BRAND_NAME[r.brand] + ')',
    'window    last ' + r.back + ' days, ' + r.rows + ' rows read',
    'duplicates ' + r.dupRows + ' row(s) repeat an order line already seen',
  ];
  if (!r.dupRows) { out.push('✅ Nothing repeated — the workbook is clean.'); return out; }
  out.push('');
  out.push('date         rows   repeated');
  Object.keys(r.perDay).sort().forEach(d => {
    out.push('  ' + d + '  ' + pad(r.perDay[d], 6) + '   ' + pad(r.dupDay[d] || 0, 6)
      + (r.dupDay[d] ? '   <-- ' + Math.round(r.dupDay[d] / r.perDay[d] * 100) + '% of this day is a repeat' : ''));
  });
  return out;
}

/* ------------------------------------------------------------------ daily */

export type CacheShape = 'ok' | 'missing' | 'malformed';

export interface DailyResult {
  kind: 'daily'; brand: Brand; back: number; cacheAt: string; cacheShape: CacheShape;
  days: { day: string; sheet: number; cache: number; ratio: number; off: boolean }[];
  bad: number; totS: number; totK: number; offRows: number; offChan: Record<string, number>; badRows: number;
}

export function dailyAudit(data: unknown, cache: unknown, brand: Brand, nowMs: number, days?: unknown): DailyResult {
  const { rows: list, badRows } = onlyRows(data);
  const back = clamp(Number(days) || 21, 1, NIGHTLY_DAILY_DAYS);
  const cutoff = cutoffOf(nowMs, back);
  // Counted exactly the way dailySalesChunk_ counts, but in ONE pass over the whole window.
  const sheet: Record<string, number> = {}, offChan: Record<string, number> = {};
  let offRows = 0;
  for (const r of list) {
    if (isMcf(r)) continue;
    if (isCancelled(r)) continue;
    const dMs = toMs(r[2]); if (!dMs || dMs < cutoff) continue;
    const day = ymd(dMs);
    // Off-marketplace rows are counted SEPARATELY rather than just skipped: a filter nobody can see hid the last bug.
    if (!chanOk(r[8])) {
      const k = String(r[8] || '(blank)');
      offChan[k] = (offChan[k] || 0) + (Number(r[6]) || 0);
      offRows++;
      continue;
    }
    sheet[day] = (sheet[day] || 0) + (Number(r[6]) || 0);
  }

  const c = cache as any;
  const cacheShape: CacheShape = c == null ? 'missing' : (isObj(c) && (c.d == null || isObj(c.d)) ? 'ok' : 'malformed');
  const cached: Record<string, any> = (cacheShape === 'ok' && c.d && c.d[brand]) || {};
  const cacheAt = String((cacheShape !== 'malformed' && c && c.at) || 'never');
  const rowsOut: DailyResult['days'] = [];
  let bad = 0, totS = 0, totK = 0;
  Object.keys(sheet).sort().forEach(d => {
    const s = Math.round(sheet[d]);
    const k = Math.round((cached[d] && cached[d][0]) || 0);
    totS += s; totK += k;
    const ratio = s ? (k / s) : 0;
    const off = !!(s && Math.abs(ratio - 1) > 0.02);
    if (off) bad++;
    rowsOut.push({ day: d, sheet: s, cache: k, ratio, off });
  });
  return { kind: 'daily', brand, back, cacheAt, cacheShape, days: rowsOut, bad, totS, totK, offRows, offChan, badRows };
}

export function renderDaily(r: DailyResult): string[] {
  const out = [
    'workbook #' + bookIx(r.brand) + ' (' + BRAND_NAME[r.brand] + ')  ·  cache written ' + r.cacheAt,
    '',
    'date            sheet        cache     ratio',
  ];
  r.days.forEach(x => out.push('  ' + x.day + '  ' + pad(x.sheet, 10) + '   ' + pad(x.cache, 10) + '   ' + x.ratio.toFixed(2) + (x.off ? '  <--' : '')));
  out.push('');
  const names = r.days.map(x => x.day);
  out.push('  TOTAL ' + (names.length ? names[0] + ' to ' + names[names.length - 1] : '(nothing)')
    + '   sheet ' + loc(Math.round(r.totS)) + '   cache ' + loc(Math.round(r.totK))
    + '   ' + (r.totS ? (r.totK / r.totS).toFixed(3) : '-') + 'x'
    + (r.totS ? '   diff ' + loc(Math.round(r.totK - r.totS)) : ''));
  if (r.offRows) {
    out.push('');
    out.push('  EXCLUDED, not on ' + ORDERS_CHANNELS.join('/') + ' -- ' + r.offRows + ' row(s), in their own marketplace currency, NOT dollars:');
    Object.keys(r.offChan).sort().forEach(k => out.push('    ' + k + '   ' + r.offChan[k].toFixed(2)));
  }
  out.push('');
  out.push(r.bad ? r.bad + ' day(s) where the cache disagrees with the sheet.' : 'OK - every day matches, the pipeline is faithful to the workbook.');
  return out;
}

/* ------------------------------------------------------------------ weekly */

export interface WeeklyResult {
  kind: 'weekly'; brand: Brand; weeks: number; cacheAt: string; cacheShape: CacheShape;
  rows: { week: string; sheet: number; cache: number; ratio: number; off: boolean }[];
  bad: string[];
  /** per disagreeing week: how many ASINs differ, and the worst 8 (by dollars out) */
  asins: Record<string, { n: number; top: { a: string; s: number; k: number }[] }>;
  badRows: number;
}

export function weeklyAudit(data: unknown, cache: unknown, brand: Brand, nowMs: number, weeks?: unknown): WeeklyResult {
  const { rows: list, badRows } = onlyRows(data);
  const keys = weeklyKeys(Number(weeks) || 26, nowMs), first = keys[0];
  const want: Record<string, number> = {};
  keys.forEach(k => { want[k] = 1; });

  // Counted exactly the way weeklySalesChunk_ counts, but in ONE pass over the whole window.
  const sheetWk: Record<string, number> = {}, sheetAsin: Record<string, Record<string, number>> = {};
  for (const r of list) {
    const asin = String(r[4] || '').trim().toUpperCase(); if (!asin) continue;
    if (isMcf(r)) continue;
    if (!chanOk(r[8])) continue;                    // other marketplaces, other currencies
    if (isCancelled(r)) continue;
    const dMs = toMs(r[2]); if (!dMs) continue;
    const wk = weekKeyOf(dMs);
    if (wk < first || !want[wk]) continue;
    const rev = Number(r[6]) || 0;
    sheetWk[wk] = (sheetWk[wk] || 0) + rev;
    const sa = sheetAsin[wk] || (sheetAsin[wk] = {});
    sa[asin] = (sa[asin] || 0) + rev;
  }

  const c = cache as any;
  const cacheShape: CacheShape = c == null ? 'missing' : (isObj(c) && (c.rows == null || isObj(c.rows)) ? 'ok' : 'malformed');
  const byAsin: Record<string, any> = (cacheShape === 'ok' && c.rows && c.rows[brand]) || {};
  const cacheAt = String((cacheShape !== 'malformed' && c && c.at) || 'never');
  const cacheWk: Record<string, number> = {}, cacheAsin: Record<string, Record<string, number>> = {};
  Object.keys(byAsin).forEach(a => {
    const byWeek = byAsin[a] || {};
    Object.keys(byWeek).forEach(w => {
      const v = (byWeek[w] && byWeek[w][1]) || 0;
      cacheWk[w] = (cacheWk[w] || 0) + v;
      const ca = cacheAsin[w] || (cacheAsin[w] = {});
      ca[a] = (ca[a] || 0) + v;
    });
  });

  const rowsOut: WeeklyResult['rows'] = [];
  const bad: string[] = [];
  keys.forEach(w => {
    const s = Math.round(sheetWk[w] || 0), k = Math.round(cacheWk[w] || 0);
    if (!s && !k) return;
    const ratio = s ? (k / s) : 0;
    const off = !!(s && Math.abs(ratio - 1) > 0.02);
    if (off) bad.push(w);
    rowsOut.push({ week: w, sheet: s, cache: k, ratio, off });
  });

  const asins: WeeklyResult['asins'] = {};
  bad.forEach(w => {
    const s = sheetAsin[w] || {}, k = cacheAsin[w] || {}, names: Record<string, number> = {};
    Object.keys(s).forEach(a => { names[a] = 1; });
    Object.keys(k).forEach(a => { names[a] = 1; });
    // Sorted by how many dollars each ASIN is out by, not by ratio: 3x on $40 is noise, 1.4x on $30,000 is the problem.
    const list2 = Object.keys(names).map(a => ({ a, s: Math.round(s[a] || 0), k: Math.round(k[a] || 0) }))
      .filter(x => Math.abs(x.k - x.s) > 1)
      .sort((p, q) => Math.abs(q.k - q.s) - Math.abs(p.k - p.s));
    asins[w] = { n: list2.length, top: list2.slice(0, 8) };
  });
  return { kind: 'weekly', brand, weeks: keys.length, cacheAt, cacheShape, rows: rowsOut, bad, asins, badRows };
}

export function renderWeekly(r: WeeklyResult): string[] {
  const out = [
    'workbook #' + bookIx(r.brand) + ' (' + BRAND_NAME[r.brand] + ')  ·  weekly cache written ' + r.cacheAt,
    '',
    'week            sheet        cache     ratio',
  ];
  r.rows.forEach(x => out.push('  ' + x.week + '  ' + pad(x.sheet, 10) + '   ' + pad(x.cache, 10) + '   ' + x.ratio.toFixed(2) + (x.off ? '  <--' : '')));
  out.push('');
  if (!r.bad.length) { out.push('OK - every week matches the workbook.'); return out; }
  out.push(r.bad.length + ' week(s) disagree with the workbook. The ASINs behind them:');
  r.bad.forEach(w => {
    const a = r.asins[w];
    out.push('  ' + w + '  ' + a.n + ' ASIN(s) differ, worst first:');
    a.top.forEach(x => out.push('    ' + x.a + '  sheet ' + pad(x.s, 8) + '   cache ' + pad(x.k, 8) + '   ' + (x.s ? (x.k / x.s).toFixed(2) : '-')));
  });
  return out;
}

/* ------------------------------------------------------------------ a verdict for a timer */

export type Status = 'ok' | 'fail' | 'error';
export interface Verdict { status: Status; headline: string }

const fin = (n: number) => Number.isFinite(n);

/** What a timer needs that a person reading a log works out alone. 'error' = the check could not be made (never "ok"). */
export function verdict(r: DupResult | DailyResult | WeeklyResult): Verdict {
  if (r.kind === 'dup') {
    if (!r.rows) return { status: 'error', headline: `no order rows in the last ${r.back} days to check` };
    if (r.dupRows) return { status: 'fail', headline: `${r.dupRows} repeated order row(s) in the last ${r.back} days` };
    return { status: 'ok', headline: `${r.rows} rows, none repeated` };
  }
  if (r.kind === 'daily') {
    if (r.cacheShape === 'malformed') return { status: 'error', headline: 'the daily cache has a shape this check cannot read' };
    if (!r.days.length) return { status: 'error', headline: `no counted order days in the last ${r.back} days to compare` };
    if (!fin(r.totS) || !fin(r.totK) || r.days.some(x => !fin(x.ratio))) return { status: 'error', headline: 'a total came out as not-a-number' };
    if (r.cacheShape === 'missing') return { status: 'fail', headline: 'the daily cache was never written' };
    if (r.bad) {
      const worst = r.days.filter(x => x.off).sort((a, b) => Math.abs(b.cache - b.sheet) - Math.abs(a.cache - a.sheet))[0];
      return { status: 'fail', headline: `${r.bad} day(s) differ from the cache; worst ${worst.day} (sheet ${worst.sheet}, cache ${worst.cache})` };
    }
    return { status: 'ok', headline: `${r.days.length} day(s) match the cache` };
  }
  if (r.cacheShape === 'malformed') return { status: 'error', headline: 'the weekly cache has a shape this check cannot read' };
  if (!r.rows.length) return { status: 'error', headline: `nothing to compare in the last ${r.weeks} weeks` };
  if (r.rows.some(x => !fin(x.ratio))) return { status: 'error', headline: 'a total came out as not-a-number' };
  if (r.cacheShape === 'missing') return { status: 'fail', headline: 'the weekly cache was never written' };
  if (r.bad.length) return { status: 'fail', headline: `${r.bad.length} week(s) differ from the cache; first ${r.bad[0]}` };
  return { status: 'ok', headline: `${r.rows.length} week(s) match the cache` };
}
