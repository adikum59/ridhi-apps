/**
 * Replenishment screen (repl) — the rules that work on ONE row. Server copy of the page's own code:
 *   core/multi-select-filter.js          supplyPlan   (India stock -> batch in production -> late / fresh, per month)
 *   replenishment/in-production.js       inProdReadyMap, buildLaneCtx, shipFromMs, fcLanes (sea / air / late per short month)
 *   replenishment/replenishment.js       stockState, applyStatus, replReq, replIndiaAlloc, replMode, replRemark
 *   replenishment/priority.js            markTopSellers, coverBucket, usHasProof / isNonUsSku (the US-only gate)
 *
 * Pure functions. What the page reads from globals (India stock map, lead times, the plan, today) is passed in.
 * Rows are plain objects read with the page's own JavaScript coercions (a string "12" in a numeric field behaves as it does in the
 * browser), so the expressions are kept as the page writes them on purpose.
 */

import { DAY_MS, istMidnight, pdIso, inProdArrivalMonth, type Lead, type Today, type PlanLike } from './india-projection.ts';
import { REPL_STOP_RE } from './repl-forecast.ts';

type Row = Record<string, any>;
const skuKey = (v: unknown): string => String(v == null ? '' : v).trim().toUpperCase();
export const nf = (v: unknown): string => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US'));

/* ---------------- one row's status, requirement, India share ---------------- */

/** applyStatus: the typed status override / the old discontinue flag onto a row. CHANGES the row it is given (a private copy). */
export function applyStatus(r: Row, statusOvr: Record<string, unknown>, disc: Record<string, unknown>): Row {
  r._autoStatus = (r.status || '').trim();
  const skuU = String(r.sku).trim().toUpperCase();
  const ovr = statusOvr[skuU];
  if (ovr) {
    r.status = ovr; r._statusManual = true;
    r.stopped = REPL_STOP_RE.test(ovr as string);
    r.stopReason = r.stopped ? `Manually set to "${ovr}"` : '';
  } else if (disc[String(r.sku).trim().toUpperCase()]) {
    r.stopped = true; r.stopReason = 'Manually discontinued';
  }
  return r;
}

export const replMode = (r: Row): '' | 'air' | 'sea' => (r.airQty > 0 ? 'air' : r.seaQty > 0 ? 'sea' : '');

export function stockState(r: Row): 'out' | 'low' | 'ok' {
  if (!(r.totalStock > 0) && !(r.awdAvail > 0)) return 'out';
  if (r.airQty > 0) return 'low';
  const dos = [r.airDos, r.seaDos].filter(d => d > 0);
  if (dos.length && Math.min(...dos) <= 30) return 'low';
  return 'ok';
}

export interface Req { air: number; sea: number; awd: number }
export function replReq(r: Row): Req {
  if (r.stopped) return { air: 0, sea: 0, awd: 0 };
  return { air: r.airReq || 0, sea: r.seaReq || 0, awd: r.awdReq || 0 };
}

export const MIN_SHIP = 5;
export interface IndiaAlloc { india: number; airInd: number; seaInd: number }
/** replIndiaAlloc. The page looks the stock up by the SKU in upper case WITHOUT trimming it (unlike the supply plan); kept. */
export function replIndiaAlloc(r: Row, req: Req, indiaOf: (upperSku: string) => unknown): IndiaAlloc {
  const india = Number(indiaOf(String(r.sku).toUpperCase())) || 0;
  let airInd = (req.air > 0 && !r.airExcluded) ? Math.min(req.air, india) : 0;
  if (airInd < MIN_SHIP) airInd = 0;
  let seaInd = Math.min(req.sea || 0, Math.max(0, india - airInd));
  if (seaInd < MIN_SHIP) seaInd = 0;
  return { india, airInd, seaInd };
}

/** replRemark: the sentence on the Remark note. */
export function replRemark(r: Row): { s: string; muted?: number | boolean } {
  if (r.stopped) return { s: `${r.stopReason || `India listing status is "${r.status || 'Discontinued'}"`} — this SKU is stopped, so no further stock is projected for it.`, muted: 1 };
  const avg = r.avgSale || 0;
  if (!(avg > 0)) return { s: 'No sales run-rate yet, so nothing can be projected.', muted: 1 };
  const cover = r.coverDos, air = r.airReq || 0, sea = r.seaReq || 0, awd = r.awdReq || 0, tot = air + sea + awd;
  const inf = r.inflow || { m: 0, awd: 0, awdDay: null, fut: [] };
  const perDay = Math.round(avg * 10) / 10;
  const parts = [`Current cover is about ${cover == null ? '—' : cover} days at ~${perDay} units/day.`];
  const inc: string[] = [];
  if (inf.m > 0) inc.push(`${nf(inf.m)} units are being received into FBA this month`);
  if (inf.awd > 0) inc.push(`${nf(inf.awd)} units are inbound from AWD${inf.awdDay != null ? ` (arriving in ~${inf.awdDay} days)` : ''}`);
  (inf.fut || []).forEach((f: Row) => inc.push(`${nf(f.q)} units arrive in ${f.l}`));
  parts.push(inc.length ? `Incoming: ${inc.join('; ')}.` : 'No further stock is on the way.');
  if (r.awdTransfer) parts.push(`FBA stock is running low while ${nf(r.awdAvail || 0)} units sit in AWD — move those to FBA first.`);
  if (!tot) {
    parts.push(cover != null && cover >= 150
      ? 'You already hold 5+ months of cover, so nothing needs to be sent.'
      : 'The incoming stock already covers you to the target, so nothing needs to be sent right now.');
    return { s: parts.join(' '), muted: !r.awdTransfer };
  }
  if (air && sea) parts.push(`Even so, at this pace you end up about ${nf(air)} units short of the 90-day level, so send ${nf(air)} by air now, and ${nf(sea)} more by sea to build up to about 120 days.`);
  else if (air) parts.push(`Send ${nf(air)} units by air to bring cover back to the 90-day level.`);
  else if (sea) parts.push(r.airExcluded && cover != null && cover < 90
    ? `This sub-category can't ship by air, so send ${nf(sea)} units by sea to build back up to about 120 days.`
    : `Send ${nf(sea)} units by sea to top up to about 120 days.`);
  else if (awd) parts.push(`Move ${nf(awd)} units via AWD to top up to about 150 days.`);
  return { s: parts.join(' ') };
}

/* ---------------- the supply plan ---------------- */

export interface SupplyMonth { india: number; needProd: number; prod: number; late: number; fresh: number }
export interface SupplyPlan { m: SupplyMonth[]; indiaLeft: number; prodLeft: number; prodQty: number; ready: string; arrival: number }

/**
 * supplyPlan: per month, the shortfall (negative Excess) is met from India stock first, then from the batch in production once it can be
 * sold; what a batch STILL TO ARRIVE could cover is "late" (chase that batch, do not open a new order); only the rest is fresh production.
 * Both balances carry from month to month. `p` is the SKU's entry of inProdMap (or { qty: 0, ready: '' }); `arrival` is its plan month.
 */
export function supplyPlan(fc: readonly Row[], months: number, india0: number, p: { qty: number; ready: string }, arrival: number): SupplyPlan {
  let india = india0, prod = 0;
  const m: SupplyMonth[] = [];
  for (let i = 0; i < months; i++) {
    if (i === arrival) prod += p.qty;
    const need = Math.max(0, -((fc[i] || {}).exc || 0));
    const fromIndia = Math.min(need, india); india -= fromIndia;
    let rem = need - fromIndia;
    const needProd = rem;
    const fromProd = Math.min(rem, prod); prod -= fromProd; rem -= fromProd;
    const comingLater = (arrival < 0 || arrival > i) ? p.qty : 0;
    const late = Math.min(rem, comingLater);
    rem -= late;
    m.push({ india: fromIndia, needProd, prod: fromProd, late, fresh: rem });
  }
  return { m, indiaLeft: india, prodLeft: prod, prodQty: p.qty, ready: p.ready, arrival };
}

/** The supply plan of a SKU straight from the maps the page holds. */
export function supplyOf(r: Row, fc: readonly Row[], plan: readonly PlanLike[], lead: Pick<Lead, 'disp' | 'sea'>, today: Today,
  pmap: Record<string, { qty: number; ready: string }>, indiaOf: (upperSku: string) => unknown): SupplyPlan {
  const key = skuKey(r.sku);
  const p = pmap[key] || { qty: 0, ready: '' };
  const arrival = inProdArrivalMonth(p.ready, plan, lead, today);
  const v = indiaOf(key);
  return supplyPlan(fc, plan.length, typeof v === 'number' ? v : 0, p, arrival);
}

/* ---------------- sea / air / late per short month ---------------- */

/** A calendar day as the page's `new Date(iso + 'T00:00:00')` reads it (India midnight); NaN when the browser would refuse it. */
function readyMs(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return NaN;
  const mo = +m[2]! - 1, d = +m[3]!;
  if (mo < 0 || mo > 11 || d < 1 || d > 31) return NaN;       // a day the month lacks (31 Feb) is rolled forward, as the browser does
  return istMidnight(+m[1]!, mo, d);
}

/** inProdReadyMap: SKU -> the earliest moment a batch is ready (ms). A row with no usable date is ASSUMED to take a full production cycle. */
export function inProdReadyMap(rows: readonly Row[], leadProd: number, today: Today): { ready: Map<string, number>; guessed: Set<string> } {
  const ready = new Map<string, number>(), guessed = new Set<string>();
  const guess = istMidnight(today.y, today.m, today.d) + (leadProd || 0) * DAY_MS;
  for (const r of rows) {
    const k = String(r.sku || '').trim().toUpperCase(); if (!k) continue;
    if (!(Number(r.qty) > 0)) continue;
    const d = pdIso(r.ready);
    let ms = d ? readyMs(d) : NaN;
    if (isNaN(ms)) { ms = guess; guessed.add(k); }
    const cur = ready.get(k);
    if (cur == null || ms < cur) ready.set(k, ms);
  }
  return { ready, guessed };
}

export interface LaneCtx { today: number; ready0: number; readyNew: number; disp: number; air: number; sea: number; needBy: number[] }
export function buildLaneCtx(plan: readonly PlanLike[], lead: Lead, today: Today): LaneCtx {
  const t = istMidnight(today.y, today.m, today.d);
  return { today: t, ready0: t, readyNew: t + lead.prod * DAY_MS, disp: lead.disp * DAY_MS, air: lead.air * DAY_MS, sea: lead.sea * DAY_MS,
    needBy: plan.map((p, i) => i === 0 ? t : istMidnight(p.y, p.m, 1)) };
}

export interface Lanes { air: number; sea: number; late: number; by: string[]; byDate: (number | null)[]; from: number; seaLand: number; airLand: number; seaBy: number | null; airBy: number | null }

/** fcLanes: for each short month, can SEA still land in time? else AIR? else nothing will (late). Air-excluded sub-categories can never fly. */
export function fcLanes(r: Row, fc: readonly Row[], C: LaneCtx, indiaOf: (upperSku: string) => unknown, readyOf: ReadonlyMap<string, number>): Lanes {
  const key = String(r.sku || '').trim().toUpperCase();
  const from = ((): number => {
    if (((indiaOf(key) as number) || 0) > 0) return C.ready0 + C.disp;
    const rd = readyOf.get(key);
    if (rd != null) return (rd > C.today ? rd : C.today) + C.disp;
    return C.readyNew + C.disp;
  })();
  const seaLand = from + C.sea, airLand = from + C.air;
  const excluded = !!r.airExcluded;
  const out: Lanes = { air: 0, sea: 0, late: 0, by: [], byDate: [], from, seaLand, airLand, seaBy: null, airBy: null };
  const n = fc ? fc.length : 0;
  for (let i = 0; i < n; i++) {
    const short = fc[i]!.exc < 0 ? -fc[i]!.exc : 0;
    if (!short) { out.by.push(''); out.byDate.push(null); continue; }
    const needBy = C.needBy[i]!;
    const seaShip = needBy - C.sea, airShip = needBy - C.air;
    if (from <= seaShip) {
      out.sea += short; out.by.push('sea'); out.byDate.push(seaShip);
      if (out.seaBy == null || seaShip < out.seaBy) out.seaBy = seaShip;
    } else if (!excluded && from <= airShip) {
      out.air += short; out.by.push('air'); out.byDate.push(airShip);
      if (out.airBy == null || airShip < out.airBy) out.airBy = airShip;
    } else {
      out.late += short; out.by.push('late');
      out.byDate.push(excluded ? seaShip : airShip);
    }
  }
  return out;
}

/* ---------------- top sellers, cover buckets, the US-only gate ---------------- */

/** markTopSellers: flags (r._top) the SKUs that together earn 60% of their brand's monthly revenue, over the rows given. */
export function markTopSellers(rows: Row[]): void {
  const byBrand: Record<string, Row[]> = {};
  rows.forEach(r => { r._top = false; (byBrand[r.brand] = byBrand[r.brand] || []).push(r); });
  Object.values(byBrand).forEach(rs => {
    const ranked = [...rs].sort((x, y) => (y.monthlyAmt || 0) - (x.monthlyAmt || 0));
    const total = ranked.reduce((sum, r) => sum + (r.monthlyAmt || 0), 0);
    if (!(total > 0)) return;
    let cum = 0;
    for (const r of ranked) {
      r._top = true;
      cum += (r.monthlyAmt || 0);
      if (cum >= total * 0.6) break;
    }
  });
}

export const COVER_KEYS = ['outsell', 'outdead', '15', '30', '45', '60', 'ok'] as const;
export type CoverKey = typeof COVER_KEYS[number];
/** coverBucket: every SKU lands in exactly one bucket. */
export function coverBucket(r: Row, sold90: (r: Row) => boolean): CoverKey {
  if (r._state === 'out') return sold90(r) ? 'outsell' : 'outdead';
  const d = r.coverDos;
  if (d == null) return 'ok';
  if (d <= 15) return '15';
  if (d <= 30) return '30';
  if (d <= 45) return '45';
  if (d <= 60) return '60';
  return 'ok';
}

/** usHasProof: stock or sales in the US vouch for a SKU whatever the listings snapshot says. */
export const usHasProof = (r: Row): boolean => (Number(r.totalStock) || 0) > 0 || (Number(r.fulfillable) || 0) > 0
  || (Number(r.awdAvail) || 0) > 0 || (Number(r.awdTransit) || 0) > 0 || (Number(r.inbReceiving) || 0) > 0
  || (Number(r.last90) || 0) > 0 || (Number(r.last30) || 0) > 0;

/** isNonUsSku: only when the US listing set is known (not empty), US-only is on, the SKU is not in it and nothing else vouches for it. */
export function isNonUsSku(r: Row, usOnly: boolean, usSkus: ReadonlySet<string>): boolean {
  if (!usOnly || !usSkus.size) return false;
  if (usSkus.has(skuKey(r.sku))) return false;
  return !usHasProof(r);
}
