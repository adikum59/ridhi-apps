/**
 * Projection / season rule — the server copy of the page's rolling forecast
 * (Replenish-App/src/app/core/multi-select-filter.js: buildFcPlan, fcSeasonBase, fcSeasonOf, replForecast).
 *
 * Pure functions only. Everything the page reads from globals is passed in:
 *   season  = FC_SEASON (season on), hand = FC_HAND (use typed values), overrides = PROJ_OVR,
 *   today   = the date the page would use, stopped = the page's isStopped(r) answer,
 *   nlAuto  = the page's nlAutoOf(r, p) answer (new-launch rule lives elsewhere).
 * The answer must equal the page's exactly: same Math.round, same clamp-then-round, same edge cases.
 */

export const FC_SEASON_MIN = 0.5;
export const FC_SEASON_MAX = 2.5;
export const FC_DEFAULT_MONTHS = 9;
const MON_ABBR: string[] = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export interface PlanMonth {
  y: number; m: number; days: number; dim: number; partial: boolean; key: string; label: string;
}

export interface SeasonRow {
  sku?: string;
  avgSale?: number | null; last30?: number | null; last90?: number | null;
  avgHist?: boolean | null; oosYear?: boolean | null;
  lym?: unknown; lyw30?: number | null; lyw90?: number | null;
  warehouse?: number | null; inbReceiving?: number | null; awdAvail?: number | null; awdTransit?: number | null;
  /** receipts per plan month, keyed 'YYYY-MM' (the page keys by the sheet's column label; the caller maps it) */
  rec?: Record<string, unknown> | null;
}

export interface SeasonBase { perDay: number; win: string; units?: number }
export interface SeasonFactor { f: number; raw: number; ly: number; dimLy: number; base: SeasonBase }
export interface NewLaunch { q: number; how?: string }

export interface ForecastOpts {
  season: boolean;
  hand: boolean;
  stopped?: boolean;
  overrides?: Record<string, unknown> | null;
  /** index into the plan where AWD transit lands (-1 / undefined = never) */
  awdIdx?: number;
  nlAuto?: ((p: PlanMonth, i: number) => NewLaunch | null) | null;
}

export interface ForecastMonth {
  oh: number; proj: number; exc: number; inc: number; auto: number; flat: number;
  sea: SeasonFactor | null; nl: NewLaunch | null; manual: boolean; typed: number | null; awd: number;
}

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
/** days in month m (0-11) of year y, leap-aware, no time zone involved */
export const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/** The plan months from today's month on. today = calendar parts (local date the page would see). */
export function buildPlan(today: { y: number; m: number; d: number }, horizon?: number): PlanMonth[] {
  const plan: PlanMonth[] = [];
  if (!today || !Number.isInteger(today.y) || !Number.isInteger(today.m) || !Number.isInteger(today.d)) return plan;
  const n = Number(horizon) || FC_DEFAULT_MONTHS;
  for (let i = 0; i < n && i < 120; i++) {
    const t = today.m + i, y = today.y + Math.floor(t / 12), m = ((t % 12) + 12) % 12;
    const dim = daysInMonth(y, m);
    const days = i === 0 ? Math.max(0, dim - today.d + 1) : dim;
    plan.push({ y, m, days, dim, partial: i === 0,
      key: y + '-' + String(m + 1).padStart(2, '0'),
      label: MON_ABBR[m]!.charAt(0).toUpperCase() + MON_ABBR[m]!.slice(1) + " '" + String(y).slice(2) });
  }
  return plan;
}

/** Last year's per-day pace over the same window today's Avg/day comes from; null = no season. */
export function seasonBase(r: SeasonRow): SeasonBase | null {
  if (!r || !Array.isArray(r.lym)) return null;
  const lym = r.lym as unknown[];
  const yr = lym.reduce((t: number, v) => t + (Number(v) || 0), 0);
  if (yr < 12) return null;
  const a30 = (r.last30 || 0) / 30, a90 = (r.last90 || 0) / 90, avg = r.avgSale || 0;
  if (r.avgHist || r.oosYear) return { perDay: yr / 365, win: 'the last 12 months' };
  const lyw30 = num(r.lyw30), lyw90 = num(r.lyw90);
  if (a30 > a90 && Math.abs(avg - a30) < 0.01 && lyw30 > 0) return { perDay: lyw30 / 30, win: 'the 30 days to this date last year', units: lyw30 };
  if (lyw90 > 0) return { perDay: lyw90 / 90, win: 'the 90 days to this date last year', units: lyw90 };
  return { perDay: yr / 365, win: 'the last 12 months' };
}

/** Season factor for plan month p (index i); null = flat (x1). */
export function seasonOf(r: SeasonRow, p: PlanMonth, i: number, base: SeasonBase | null, season: boolean): SeasonFactor | null {
  if (!season || !base || !(base.perDay > 0) || i >= 12 || !Array.isArray(r.lym)) return null;
  const ly = Number((r.lym as unknown[])[p.m]) || 0;
  if (!ly) return null;
  const dimLy = daysInMonth(p.y - 1, p.m), raw = (ly / dimLy) / base.perDay;
  return { f: Math.round(Math.min(FC_SEASON_MAX, Math.max(FC_SEASON_MIN, raw)) * 100) / 100, raw, ly, dimLy, base };
}

/** A typed whole-month Proj for one SKU and month, or null (same as the page's projOvrOf). */
export function overrideOf(overrides: Record<string, unknown> | null | undefined, sku: unknown, monthKey: string): number | null {
  if (!overrides || typeof overrides !== 'object') return null;
  const v = overrides[String(sku ?? '').trim().toUpperCase() + '|' + monthKey];
  return (v == null || v === '') ? null : Number(v);
}

/** True when the factor was kept inside 0.5-2.5 (the tooltip's "(kept to 0.5-2.5)" note). */
export const seasonClamped = (s: SeasonFactor): boolean => s.f !== Math.round(s.raw * 100) / 100;

/** The rolling forecast for one SKU: On Hand -> Proj -> Excess per plan month. */
export function forecastRow(r: SeasonRow, plan: PlanMonth[], o: ForecastOpts): ForecastMonth[] {
  if (!r || !Array.isArray(plan) || !o) return [];
  const stopped = !!o.stopped;
  const ads = stopped ? 0 : (r.avgSale || 0);
  const rec = (key: string): number => (r.rec && typeof r.rec === 'object' ? num(r.rec[key]) : 0);
  const awdIdx = Number.isInteger(o.awdIdx) ? (o.awdIdx as number) : -1, awdQty = r.awdTransit || 0;
  const base = seasonBase(r);
  let carry = 0;
  return plan.map((p, i): ForecastMonth => {
    let inc = i === 0
      ? (r.warehouse || 0) + (r.inbReceiving || 0) + rec(p.key) + (r.awdAvail || 0)
      : rec(p.key);
    if (i === awdIdx) inc += awdQty;
    const oh = Math.max(0, carry) + inc;
    const ovr = o.hand ? overrideOf(o.overrides, r.sku, p.key) : null;
    const sea = ads ? seasonOf(r, p, i, base, o.season) : null, flat = Math.round(ads * p.days);
    const own = sea ? Math.round(ads * p.days * sea.f) : flat;
    let nl: NewLaunch | null = null;
    if (o.season && !stopped && typeof o.nlAuto === 'function') {
      try { nl = o.nlAuto(p, i); } catch { nl = null; }
    }
    const nlWins = !!nl && Number.isFinite(nl.q) && nl.q > own;
    const auto = nlWins ? nl!.q : own;
    const man = ovr != null && isFinite(ovr), part = man && p.partial && !!p.dim && p.days < p.dim;
    const proj = man ? (part ? Math.round((ovr as number) * p.days / p.dim) : (ovr as number)) : auto;
    const exc = oh - proj;
    carry = exc;
    return { oh, proj, exc, inc, auto, flat, sea, nl: nlWins ? nl : null, manual: man, typed: man ? ovr : null, awd: i === awdIdx ? awdQty : 0 };
  });
}
