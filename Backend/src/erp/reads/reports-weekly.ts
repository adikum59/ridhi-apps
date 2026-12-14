/* REPORTS (screen key rep): WEEKLY PRODUCTION AND THE OTHER PRODUCTION VIEWS, ANSWERED BY THE SERVER. Read only.
 *
 * The page (Replenish-App/src/app/reports/reports.js, last-week.js, charts.js) downloads the press inventory, Job Work base data, the master
 * database, the QC checks, cutting and the contractor heads and works the report out in the browser. Here the server keeps those registers
 * (registers-cache, 30 s) and works the same figures out with the pure port in rules-biz/reports-weekly-rules.ts. No page code is loaded.
 *
 * VIEWS BUILT (page function -> view): repWeekly -> weekly (in-house twin = inhouse:true), repWow + repByWeek -> wow, repByWindow -> window,
 * repLive (+ repQcByWindow) -> live, repManpower -> manpower, repGap -> gap, repQcUnits -> qcunits, repRecvDated (+ repUndatedRows) -> receipts,
 * repAt / repBrand / repPack / repInhouse -> skus, repBrands -> brands.
 * NOT PORTED, refused in words: fgval (finished-goods value: needs the FG stock rules and pt_fgiLedger), qa (the Quality report view, a
 * page of its own), charts / CSV export (drawing, DOM, file download). Nothing here guesses at them.
 *
 * PAGE QUIRKS KEPT ON PURPOSE (each is the page's, not a choice made here):
 *  1. Production is QC passed (source "qc", the page's REP_SRC): a pass counts on its check date, under the check's karigar, else its Job
 *     Work row's. A check naming nobody is shared over the karigars who brought that order+SKU back (whole pieces, remainder to the biggest
 *     remainders); a check whose order+SKU no row has stays "unknown". Source "recv" is the old Job Work receipts count.
 *  2. A check with ok = 0 is skipped; a negative ok is kept (a pass taken back counts against the week).
 *  3. Pillow insert (and, for QC views, embroidery napkin) is kept apart and never in the weekly figures. In "recv" they are left out
 *     (repIsInsert only), in "qc" both go (qaApart).
 *  4. The master row of a SKU is the FIRST row with that SKU (upper-cased, trimmed); an unknown SKU has brand "", pack 1, article from the
 *     row, else "(unknown)", and counts as in-house.
 *  5. Pack size is the digits of packOf, 1 when none or 0; customer-facing = pieces / pack, production-facing = pieces.
 *  6. repWeekly: press entries only, legacy rows left out, a week belongs to the month its SUNDAY falls in, pieces = parseInt(pieces) || 0.
 *  7. repWow: an article is listed if ANY shown week has pieces; percentage is null (the page's "new") when the week before made nothing.
 *  8. repLive: this week (Sunday to now) against the SAME stretch of last week; the whole of last week is context only.
 *  9. repGap: working days are Monday-Saturday up to `days` (heads._days, else 6) and none still to come; busy = holding work that day; per
 *     person per day = pt_contractorHeads/_settings/perday, else 50. Pillow insert and Pradeep (contractor, by name) are left out.
 * 10. repManpower: a contractor is a name containing "pradeep"; his people come from pt_contractorHeads/<week>/<name key>.
 * 11. In "recv", pieces of a part-received row with no date are not in any week; they are counted in `undatedPieces` (the page's REP_UNDATED).
 * 12. Weeks are Sunday to Saturday; the week asked for need not be a Sunday (the page only offers Sundays; any date is read as given, so a
 *     week that is not a Sunday simply finds no week of that name).
 * 13. Sorting uses localeCompare (the page's), ties keep the register order; a figure that is not a number is a broken result and refused.
 * DIFFERENCES, said plainly: dates are read as India time (UTC+05:30), not the browser's zone; the page's "now" is the server's clock (given
 * to the read); the weekly `totals` are repRenderWeekly's inline sums (cell / rowTot / colTot / grand) copied, not a page function; list
 * views (qcunits, receipts) are paged; `skus` and `brands` answer for the SKUs asked. */

import type { RegistersCache } from '../registers-cache.ts';
import { RegsFeed } from '../rules-biz/production-facts.ts';
import { DAY } from '../rules-biz/production-facts.ts';
import { ptNum } from '../rules-biz/page-basics.ts';
import { repRegisters, repWeekly, repWeeklyTotals, repWow, repByWindow, repLive, repManpower, repGap, repQcUnits, repRecvDated, repIsInsert,
  repBrand, repAt, repPack, repInhouse, repBrands, repWeekStart, repWkShift, repWkIso, mdbOf, type RepRegs, type Src } from '../rules-biz/reports-weekly-rules.ts';

export const reportsWeeklyPaths: string[] = ['pt_pressInventory', 'pt_baseData', 'pt_baseDone', 'pt_masterDB', 'pt_qcChecks', 'pt_cuttingData', 'pt_contractorHeads'];

export const MAX_LIMIT = 2000;
export const MAX_SKUS = 200;
export const MAX_WINDOW_DAYS = 366;
export const MAX_SPAN = 12;
const MAX_ROWS = 1_500_000;                  // press + job work + QC rows taken in at all
export const VIEWS = ['weekly', 'wow', 'window', 'live', 'manpower', 'gap', 'qcunits', 'receipts', 'skus', 'brands'] as const;
export type View = typeof VIEWS[number];
const NOT_PORTED: Record<string, string> = {
  fgval: 'The finished-goods value view needs the FG stock rules and the stock ledger together; it is not served here.',
  qa: 'The Quality report view is a page of its own (charts and tables over QC checks); only its weekly pass figures are served here (views wow, live, manpower, gap).',
  charts: 'Charts are drawn by the page; the figures behind them are served as views.',
  csv: 'The CSV export is a file download made by the page; the rows behind it are served by the receipts view.',
};

export interface ReportsQuery { view: View; month: string; week: string; from: string; to: string; brand: string; inhouse: boolean; span: number; source: Src;
  skus: string[]; offset: number; limit: number }

const validDay = (s: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); if (!m) return false;
  const y = +m[1]!, mo = +m[2]!, d = +m[3]!;
  if (y < 2000 || y > 2100) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
};
const dayMs = (s: string): number => Date.parse(s + 'T00:00:00+05:30');

/** The question as the screen asks it, or a plain reason it cannot be answered. `now` gives the default week (the last finished one). */
export function checkReportsWeeklyQuery(x: unknown, now: number = Date.now()): { q: ReportsQuery } | { error: string } {
  if (x == null || typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object with a view.' };
  const o = x as Record<string, unknown>;
  const view = o.view == null || o.view === '' ? 'weekly' : String(o.view).trim().toLowerCase();
  if (NOT_PORTED[view]) return { error: NOT_PORTED[view]! };
  if (!(VIEWS as readonly string[]).includes(view)) return { error: `view must be one of ${VIEWS.join(', ')}.` };
  const text = (k: string, max: number): string | { error: string } => { const v = o[k] == null ? '' : String(o[k]).trim(); return v.length > max ? { error: `${k} is too long.` } : v; };
  const brand = text('brand', 200); if (typeof brand !== 'string') return brand;
  const source = o.source == null || o.source === '' ? 'qc' : String(o.source).trim().toLowerCase();
  if (source !== 'qc' && source !== 'recv') return { error: 'source must be "qc" (QC passed, the page\'s default) or "recv" (Job Work received).' };
  if (o.inhouse != null && typeof o.inhouse !== 'boolean') return { error: 'inhouse must be true or false.' };
  const lastWeek = repWkShift(repWkIso(repWeekStart(now)), -1);
  const week = o.week == null || o.week === '' ? lastWeek : String(o.week).trim();
  if (['wow', 'manpower', 'gap'].includes(view) && !validDay(week)) return { error: 'week must be a date like 2026-11-08 (the Sunday the week starts on).' };
  const month = o.month == null ? '' : String(o.month).trim();
  if (view === 'weekly') {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
    if (!m) return { error: 'month is needed and must look like 2026-11.' };
    if (+m[1]! < 2000 || +m[1]! > 2100) return { error: 'month must be a year from 2000 to 2100.' };
  }
  const from = o.from == null ? '' : String(o.from).trim(), to = o.to == null ? '' : String(o.to).trim();
  if (view === 'window') {
    if (!validDay(from) || !validDay(to)) return { error: 'from and to are needed and must be dates like 2026-11-02 (both days count).' };
    if (from > to) return { error: 'from must not be after to.' };
    if ((dayMs(to) - dayMs(from)) / DAY + 1 > MAX_WINDOW_DAYS) return { error: `A window can be at most ${MAX_WINDOW_DAYS} days.` };
  }
  const span = o.span == null || o.span === '' ? 4 : Number(o.span);
  if (!Number.isInteger(span) || span < 1 || span > MAX_SPAN) return { error: `span must be 1 to ${MAX_SPAN} weeks.` };
  let skus: string[] = [];
  if (view === 'skus') {
    if (!Array.isArray(o.skus) || !o.skus.length) return { error: 'skus must be a list of SKU codes.' };
    if (o.skus.length > MAX_SKUS) return { error: `Ask for at most ${MAX_SKUS} SKUs at a time.` };
    skus = o.skus.map(s => String(s == null ? '' : s));
    if (skus.some(s => s.length > 100)) return { error: 'A SKU code is too long.' };
  }
  const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { view: view as View, month, week, from, to, brand, inhouse: o.inhouse === true, span, source: source as Src, skus, offset, limit } };
}

/** A figure that is not a number (or a function where a figure should be) is a broken result: refuse the whole answer. */
export function assertClean(v: unknown, path: string, depth = 0): void {
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error(`a figure is not a number (${path.slice(0, 80)}), so nothing is shown`); return; }
  if (typeof v === 'function') throw new Error(`a figure is not a number (${path.slice(0, 80)}), so nothing is shown`);
  if (!v || typeof v !== 'object') return;
  if (depth > 8) return;
  if (Array.isArray(v)) { v.forEach((x, i) => assertClean(x, path + '[' + i + ']', depth + 1)); return; }
  for (const k of Object.keys(v as object)) assertClean((v as any)[k], path + '.' + k, depth + 1);
}

/** The answer for one question from plain registers. Throws a plain-words Error when something is broken. */
export function buildReportsWeekly(R: RepRegs, q: ReportsQuery, now: number): Record<string, unknown> {
  let out: Record<string, unknown>;
  switch (q.view) {
    case 'weekly': {
      const [yr, mo] = q.month.split('-').map(Number) as [number, number];
      const w = repWeekly(R, yr, mo, q.brand, q.inhouse);
      out = { ...w, totals: repWeeklyTotals(w), inhouseOnly: q.inhouse };
      break;
    }
    case 'wow': {
      const w = repWow(R, q.week, q.brand, q.inhouse, q.span, q.source);
      out = { week: w.week, prevWeek: w.prevWeek, weeks: w.weeks, rows: w.rows, ...(q.source === 'recv' ? { undatedPieces: w.undated } : {}), source: q.source };
      break;
    }
    case 'window': {
      const from = dayMs(q.from), to = dayMs(q.to) + DAY;
      out = { from: q.from, to: q.to, fromMs: from, toMs: to, byArt: repByWindow(R, q.brand, q.inhouse, from, to, q.source), source: q.source };
      break;
    }
    case 'live': out = { ...repLive(R, q.brand, q.inhouse, now) }; break;
    case 'manpower': out = { ...repManpower(R, q.week, q.brand, q.source), source: q.source }; break;
    case 'gap': out = { ...repGap(R, q.week, q.brand, now, q.source), source: q.source }; break;
    case 'qcunits': {
      const all = repQcUnits(R);
      out = { total: all.length, offset: q.offset, rows: all.slice(q.offset, q.offset + q.limit) };
      break;
    }
    case 'receipts': {
      const rows: Record<string, unknown>[] = [];
      let undatedRows = 0, undatedPieces = 0;
      R.base.forEach((r, i) => {
        if ((i & 1023) === 0 && R.tick) R.tick();
        if (!r || !(ptNum(r.receivedPieces) > 0)) return;
        if (q.brand && repBrand(R, r.sku) !== q.brand) return;
        const parts = repRecvDated(r), insert = repIsInsert(R, r);
        const und = parts.filter(x => !x.ms);
        if (und.length && !insert) { undatedRows++; undatedPieces += und.reduce((a, x) => a + x.pcs, 0); }
        rows.push({ id: r.id || '', sku: r.sku || '', empName: r.empName || '', article: repAt(R, r.sku, r.articleType), orderNo: r.orderNo || '',
          receivedPieces: ptNum(r.receivedPieces), insert, parts: parts.map(x => ({ ms: x.ms, at: x.at, pcs: x.pcs })) });
      });
      out = { total: rows.length, offset: q.offset, undatedRows, undatedPieces, rows: rows.slice(q.offset, q.offset + q.limit) };
      break;
    }
    case 'skus':
      out = { rows: q.skus.map(s => ({ sku: s, inMaster: !!mdbOf(R, s), brand: repBrand(R, s), article: repAt(R, s), pack: repPack(R, s), inhouse: repInhouse(R, s) })) };
      break;
    case 'brands': out = { brands: repBrands(R) }; break;
  }
  assertClean(out, q.view);
  return out;
}

export interface ReportsWeeklyDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  now?: () => number;
  maxAgeMs?: number;
  budgetMs?: number;
  clock?: () => number;
}

export class ReportsWeeklyService {
  private d: ReportsWeeklyDeps;
  private feed: RegsFeed<RepRegs>;
  constructor(d: ReportsWeeklyDeps) {
    this.d = d;
    this.feed = new RegsFeed<RepRegs>({ cache: d.cache as any, now: d.now, maxAgeMs: d.maxAgeMs }, repRegisters);
  }

  /** The Reports figures for one question. Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown, _who?: string) {
    try {
      const now = (this.d.now || Date.now)();
      const chk = checkReportsWeeklyQuery(raw, now);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.feed.current('Reports figures');
      const R = cur.regs;
      if (R.base.length + R.qc.length + R.press.length > MAX_ROWS) throw new Error('There is too much data to work the Reports figures out in one go, so nothing is shown.');
      const clock = this.d.clock || Date.now, deadline = clock() + (this.d.budgetMs ?? 15_000);
      R.tick = () => { if (clock() > deadline) throw new Error('Too slow: the Reports figures took too long and were stopped. Ask for a smaller question.'); };
      let a: Record<string, unknown>;
      try { a = buildReportsWeekly(R, q, now); R.tick(); } finally { R.tick = undefined; }
      return { ok: true as const, view: q.view, at: new Date(cur.at).toISOString(), now, ...a };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
