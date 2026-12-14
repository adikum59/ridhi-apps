/**
 * The Replenishment rolling forecast as the page runs it — server copy of Replenish-App/src/app/core/multi-select-filter.js
 * (parseMonthLabel, buildFcPlan, awdArrivalIdx, replForecast) and replenishment/in-production.js isStopped, for the three Proj views
 * that do not need the "new SKU" rule:
 *    'a'  article x colour = Ravi's Amazon projection method (the page's DEFAULT view; typed projections hidden)
 *    'f'  flat only (Avg/day x days; typed projections hidden)
 *    '0'  typed by hand, else flat
 * The two season views ('s', '1') also need nlAutoOf (colour-trend.js: a model of what the same article/size/colour family sold last
 * year); that is NOT ported, so those views are refused by the caller, never guessed.
 *
 * The month arithmetic of the season rule is reused from projection-season.ts (buildPlan, forecastRow, daysInMonth) — not copied.
 * Pure functions; the date the page reads from the browser's clock is passed in as calendar parts (the India date).
 */

import { buildPlan, forecastRow, type PlanMonth, type ForecastMonth, type SeasonRow } from './projection-season.ts';
import { xmProj, type MethodIndex } from './projection-method.ts';

type Row = Record<string, any>;
export type ProjView = 'a' | 'f' | '0';
export const PROJ_VIEWS: readonly ProjView[] = ['a', 'f', '0'];
export const REPL_STOP_RE = /discontinu|use ?in ?mix/i;

export interface Today { y: number; m: number; d: number }
export interface PlanCol extends PlanMonth { recCol: string | null }

const MON_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** The sheet's monthly "Rec." headers are free text ("Jul '26", "Jul-26", "July 2026"...): {m, y} of one, or null (parseMonthLabel). */
export function parseMonthLabel(s: unknown): { m: number; y: number | null } | null {
  const t = String(s || '').toLowerCase();
  const m = MON_ABBR.findIndex(a => t.includes(a));
  if (m < 0) return null;
  const ym = t.match(/'?(\d{2,4})\b/);
  let y: number | null = ym ? Number(ym[1]) : null;
  if (y != null && y < 100) y += 2000;
  return { m, y };
}

/** buildFcPlan: the plan months from today's month on, each with the receipts column the sheet calls it. */
export function buildFcPlan(today: Today, horizon: number, recCols: readonly unknown[] | null | undefined): PlanCol[] {
  const parsed = (recCols || []).map(c => ({ c, p: parseMonthLabel(c) }));
  return buildPlan(today, horizon).map(p => {
    const hit = parsed.find(x => x.p && x.p.m === p.m && (x.p.y == null || x.p.y === p.y));
    return { ...p, recCol: hit ? String(hit.c) : null };
  });
}

/** isStopped: a typed status wins (and an override to "Listed" clears a stop), else the legacy discontinue flag, else the row's own. */
export function isStopped(x: Row, statusOverride: Record<string, unknown> | null | undefined, disc: Record<string, unknown> | null | undefined): boolean {
  const k = String((x && x.sku) || '').trim().toUpperCase();
  const ovr = statusOverride ? statusOverride[k] : undefined;
  if (ovr) return REPL_STOP_RE.test(String(ovr));
  if (disc && disc[k]) return true;
  return !!(x && x.stopped);
}

/** Which forecast month an AWD-transit shipment lands in: today + inflow.awdDay. -1 = outside the horizon (awdArrivalIdx). */
export function awdArrivalIdx(r: Row, plan: readonly PlanMonth[], today: Today): number {
  const qty = r.awdTransit || 0;
  if (qty <= 0 || !plan.length) return -1;
  const day = r.inflow ? r.inflow.awdDay : null;
  if (day == null) return Math.min(1, plan.length - 1);
  const s = today.d + Number(day);
  if (!Number.isFinite(s) || Math.abs(s) > 1e8) return -1;
  const arr = new Date(Date.UTC(today.y, today.m, Math.trunc(s)));
  const ay = arr.getUTCFullYear(), am = arr.getUTCMonth();
  const i = plan.findIndex(p => p.y === ay && p.m === am);
  if (i >= 0) return i;
  const first = plan[0]!;
  // ETA already passed (or before the horizon starts) -> treat as landing now.
  return (ay < first.y || (ay === first.y && am < first.m)) ? 0 : -1;
}

export interface ForecastEnv {
  plan: readonly PlanCol[];
  today: Today;
  view: ProjView;
  stopped: boolean;
  /** "SKU|YYYY-MM" -> typed projection (view '0' only) */
  overrides?: Record<string, unknown> | null;
  /** the projection-method index (view 'a' only) */
  method?: MethodIndex | null;
}

/** replForecast for one SKU: On Hand -> Proj -> Excess for each plan month. Throws a plain Error for a view it cannot do exactly. */
export function replForecast(r: Row, env: ForecastEnv): ForecastMonth[] {
  if (!PROJ_VIEWS.includes(env.view)) throw new Error('the projection view "' + env.view + '" is not worked out here');
  const awdIdx = awdArrivalIdx(r, env.plan, env.today);
  const rec = (p: PlanCol): number => (p.recCol && r.rec ? (Number(r.rec[p.recCol]) || 0) : 0);

  if (env.view !== 'a') {
    // flat views: the season rule's loop with the season switched off (so no season factor, no new-SKU rule)
    const recByKey: Record<string, number> = {};
    env.plan.forEach(p => { recByKey[p.key] = rec(p); });
    const sr: SeasonRow = { ...(r as SeasonRow), rec: recByKey };
    return forecastRow(sr, [...env.plan] as PlanMonth[], { season: false, hand: env.view === '0', stopped: env.stopped, overrides: env.overrides, awdIdx, nlAuto: null });
  }

  // 'a': typed projections are not used; the projection is the method's, or nothing for a stopped SKU
  const awdQty = r.awdTransit || 0, ads = env.stopped ? 0 : (r.avgSale || 0);
  let carry = 0;
  return env.plan.map((p, i): ForecastMonth => {
    let inc = i === 0 ? (r.warehouse || 0) + (r.inbReceiving || 0) + rec(p) + (r.awdAvail || 0) : rec(p);
    if (i === awdIdx) inc += awdQty;
    const oh = Math.max(0, carry) + inc;
    const flat = Math.round(ads * p.days);
    let proj = flat;
    if (!env.stopped) {
      const ac = env.method ? xmProj(env.method, r, p) : null;
      if (!ac) throw new Error('the projection method has no figure for ' + String(r.sku) + ' (it is in neither brand\'s list)');
      proj = ac.q;
    }
    const exc = oh - proj;
    carry = exc;
    return { oh, proj, exc, inc, auto: proj, flat, sea: null, nl: null, manual: false, typed: null, awd: i === awdIdx ? awdQty : 0 };
  });
}
