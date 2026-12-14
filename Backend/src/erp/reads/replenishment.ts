/* REPLENISHMENT (screen key repl), ANSWERED BY THE SERVER: the SKU table with its supply plan, the cover buckets, the filters, the sort
 * and the "Reorder summary" boxes. Read only.
 *
 * The page (Replenish-App/src/app/replenishment/revenue-target.js renderRepl, multi-select-filter.js supplyPlan, in-production.js
 * fcLanes, priority.js markTopSellers / coverBucket, replenishment.js stockState / applyStatus / replReq / replIndiaAlloc / replRemark)
 * loads the Replenishment snapshot, the Finished-Goods ledger, the order book and the sales orders and works every SKU out in the
 * browser. Here the server does the same with rules-biz/supply-plan.ts and the shared pieces of the india screen (india-projection.ts,
 * repl-forecast.ts, projection-method.ts). No page code is loaded.
 *
 * WHAT THIS FILE TAKES FROM THE REGISTERS CACHE: pt_fgiLedger (India stock), pt_masterDB, pt_salesOrders (the dates the orders promised).
 * WHAT IT IS GIVEN (said, not hidden — these are not in the registers cache):
 *   repl()        the Replenishment snapshot of both brands and the typed notes (statusOverride, disc, projOverride) — the SAME type the
 *                 india read takes (ReplFeed). Two optional extras, only used here:
 *                   hidden   the Hidden-SKUs list (Firestore repl/prodstatus.hidden): SKU (upper case) -> truthy
 *                   usSkus   the SKUs Amazon lists on the US marketplace (Listing Health snapshot, health/healthrows)
 *                 Without `hidden` no SKU is hidden and "Hidden SKUs only" is refused. Without `usSkus` the US-only gate hides nothing —
 *                 exactly what the page does while it has no US snapshot — and a note says so.
 *   orderLines()  the Order Console's lines (what is being made) — the same provider as the india read
 *   pcsPerPack?   the page's obPcsPerPack fallback (NOT PORTED when absent: a SKU with no recorded pack counts 1 piece per unit)
 *
 * NOT PORTED (refused, never guessed): the season views of the projection ('s', '1' — need the page's new-SKU model nlAutoOf).
 * NOT RETURNED: the table's HTML (cells, tooltips, pills, the CSV export, the PO seed button) — the screen draws those from this data.
 *
 * Never throws from query(). A failed or incomplete read is { ok: false, error } except that the last good state is kept for up to
 * STALE_MS and then says so (`stale`). */

import type { RegistersCache } from '../registers-cache.ts';
import { buildFcPlan, isStopped, replForecast, PROJ_VIEWS, type ProjView, type PlanCol } from '../rules-biz/repl-forecast.ts';
import type { ForecastMonth } from '../rules-biz/projection-season.ts';
import { DEFAULT_LEAD, BRAND_NAME, ordProdRows, ordDueIndex, ptList, type Lead } from '../rules-biz/india-projection.ts';
import {
  applyStatus, replMode, stockState, replReq, replIndiaAlloc, replRemark, supplyOf, inProdReadyMap, buildLaneCtx, fcLanes, markTopSellers,
  coverBucket, isNonUsSku, COVER_KEYS, type Req, type IndiaAlloc, type SupplyPlan, type Lanes, type CoverKey,
} from '../rules-biz/supply-plan.ts';
import { buildState, indiaProjectionPaths, type IndiaState, type ReplFeed } from './india-projection.ts';

type Row = Record<string, any>;
const isObj = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
const skuKey = (v: unknown): string => String(v == null ? '' : v).trim().toUpperCase();

/** The registers this read needs in the cache. */
export const replenishmentPaths: string[] = [...indiaProjectionPaths];

export const MAX_LIMIT = 600;             // rows in one answer
export const DEFAULT_LIMIT = 200;         // the page draws 200
export const MAX_HORIZON = 24;
export const DEFAULT_HORIZON = 9;
const MAX_LIST = 100;                     // values in one multi-select filter
const MAX_BUILDS = 6;                     // worked-out row sets kept per refresh
const STALE_MS = 10 * 60_000;
const FEED_MS = 25_000;

export interface ReplScreenFeed extends ReplFeed {
  hidden?: Record<string, unknown> | null;
  usSkus?: Iterable<string> | null;
}

export const NEEDS = ['', 'air', 'sea', 'any', 'out', 'awdmove', 'projman'] as const;
export type Need = typeof NEEDS[number];

export interface ReplQuery {
  brand: 'ALL' | 'SP' | 'CPC'; proj: ProjView; horizon: number; lead: Lead; market: 'us' | 'all'; showHidden: boolean; supply: boolean;
  cover: '' | CoverKey; topOnly: boolean; need: Need; q: string;
  cat: string[]; subcat: string[]; color: string[]; status: string[]; send: string[];
  sort: string; dir: 'asc' | 'desc'; offset: number; limit: number;
}

const leadNum = (v: unknown, name: string): number | string => {
  const n = Number(v);
  if (v === '' || !Number.isFinite(n) || n < 0 || n > 3650) return `lead.${name} must be a number of days from 0 to 3650.`;
  return Math.round(n);
};

/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkReplQuery(x: unknown): { q: ReplQuery } | { error: string } {
  if (x != null && (typeof x !== 'object' || Array.isArray(x))) return { error: 'The question must be an object.' };
  const o = (x || {}) as Row;
  const brand = o.brand == null || o.brand === '' ? 'ALL' : String(o.brand).toUpperCase();
  if (brand !== 'ALL' && brand !== 'SP' && brand !== 'CPC') return { error: 'brand must be ALL, SP or CPC.' };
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
  const market = o.market == null || o.market === '' ? 'us' : String(o.market);
  if (market !== 'us' && market !== 'all') return { error: 'market must be "us" or "all".' };
  for (const k of ['showHidden', 'supply', 'topOnly'] as const) if (o[k] != null && typeof o[k] !== 'boolean') return { error: `${k} must be true or false.` };
  const cover = o.cover == null ? '' : String(o.cover);
  if (cover !== '' && !(COVER_KEYS as readonly string[]).includes(cover)) return { error: 'cover must be empty or one of ' + COVER_KEYS.join(', ') + '.' };
  const need = o.need == null ? '' : String(o.need);
  if (!(NEEDS as readonly string[]).includes(need)) return { error: 'need must be empty or one of ' + NEEDS.filter(Boolean).join(', ') + '.' };
  if (o.q != null && typeof o.q !== 'string') return { error: 'q must be text.' };
  if (o.q != null && o.q.length > 200) return { error: 'The q filter is too long.' };
  const lists: Record<string, string[]> = {};
  for (const k of ['cat', 'subcat', 'color', 'status', 'send'] as const) {
    const v = o[k]; lists[k] = [];
    if (v == null) continue;
    if (!Array.isArray(v) || v.some(s => typeof s !== 'string' || s.length > 200)) return { error: `${k} must be a list of texts (200 characters at most).` };
    if (v.length > MAX_LIST) return { error: `${k} has too many values (${MAX_LIST} at most).` };
    lists[k] = (v as string[]).filter(Boolean);
  }
  const sort = o.sort == null || o.sort === '' ? 'avgSale' : String(o.sort);
  if (sort.length > 60) return { error: 'The sort column name is too long.' };
  const dir = o.dir == null || o.dir === '' ? 'desc' : String(o.dir);
  if (dir !== 'asc' && dir !== 'desc') return { error: 'dir must be asc or desc.' };
  const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? DEFAULT_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { brand: brand as ReplQuery['brand'], proj: proj as ProjView, horizon, lead, market, showHidden: o.showHidden === true, supply: o.supply === true,
    cover: cover as ReplQuery['cover'], topOnly: o.topOnly === true, need: need as Need, q: String(o.q ?? ''),
    cat: lists.cat!, subcat: lists.subcat!, color: lists.color!, status: lists.status!, send: lists.send!, sort, dir, offset, limit } };
}

/* ---------------- state ---------------- */

/** One brand pick, worked out: every row after the scope gate, with everything the page derives per row. */
interface Built { brands: string[]; plan: PlanCol[]; recCols: string[]; rows: Row[]; usHidden: number; notes: string[]; guessed: Set<string> }

export interface ReplState {
  base: IndiaState; at: number;
  has: { SP: boolean; CPC: boolean }; recColsBy: { SP: string[]; CPC: string[] };
  indiaMap: Map<string, number>; inprod: Row[];
  hidden: Record<string, unknown> | null; usSkus: Set<string> | null;
  builds: Map<string, Built>;
}

/** The state from plain registers and the provided feeds. Throws a plain-words Error for anything it cannot read exactly. */
export function buildReplState(data: Record<string, unknown>, feed: ReplScreenFeed, lines: readonly Row[], now: number, pcsPerPack?: (sku: string) => unknown): ReplState {
  const base = buildState(data, feed, lines, now, pcsPerPack);          // refuses what the india read refuses (no rows, ledger not read, ...)
  if (feed.hidden != null && !isObj(feed.hidden)) throw new Error('The hidden-SKU list is not an object.');
  if (feed.usSkus != null && (typeof feed.usSkus !== 'object' || typeof (feed.usSkus as any)[Symbol.iterator] !== 'function')) throw new Error('The US listing SKUs are not a list.');
  const snap = feed.snapshot as Row;
  const indiaMap = new Map<string, number>();
  base.india.forEach(r => { const k = String(r.sku || '').trim().toUpperCase(); if (k) indiaMap.set(k, Number(r.qty) || 0); });
  const usSkus = feed.usSkus ? new Set<string>([...feed.usSkus].map(skuKey).filter(Boolean)) : null;
  return { base, at: now, has: { SP: !!snap.SP, CPC: !!snap.CPC },
    recColsBy: { SP: (snap.SP && snap.SP.recCols) || [], CPC: (snap.CPC && snap.CPC.recCols) || [] },
    indiaMap, inprod: ordProdRows(lines, ordDueIndex(ptList(data.pt_salesOrders))),
    hidden: feed.hidden ?? null, usSkus, builds: new Map() };
}

/** The rows of one brand pick: scope gate, top sellers, status, requirement, India share, forecast, lanes, supply plan. Cached per refresh. */
function build(st: ReplState, q: ReplQuery): Built {
  const key = JSON.stringify([q.brand, q.proj, q.horizon, q.lead, q.market, q.showHidden]);
  const hit = st.builds.get(key); if (hit) return hit;
  const b0 = st.base, today = b0.today, notes: string[] = [];
  const brands = (q.brand === 'ALL' ? ['SP', 'CPC'] : [q.brand]).filter(b => st.has[b as 'SP' | 'CPC']);
  if (!brands.length) throw new Error('There is no Replenishment snapshot for ' + (q.brand === 'ALL' ? 'either brand' : q.brand) + '.');
  const recCols = [...new Set(brands.flatMap(b => st.recColsBy[b as 'SP' | 'CPC']))];
  const plan = buildFcPlan(today, q.horizon, recCols);
  const hidden = st.hidden || {};
  const isHidden = (r: Row): boolean => !!hidden[skuKey(r.sku)];
  let rows: Row[] = brands.flatMap(b => b0.rowsByBrand[b as 'SP' | 'CPC'].map(r => ({ ...r, brand: b })));
  let usHidden = 0;
  if (q.showHidden) {
    if (!st.hidden) throw new Error('The hidden-SKU list was not given, so the hidden SKUs cannot be shown.');
    rows = rows.filter(isHidden);
  } else {
    const usOnly = q.market === 'us', us = st.usSkus || new Set<string>();
    usHidden = rows.filter(r => !isHidden(r) && isNonUsSku(r, usOnly, us)).length;
    rows = rows.filter(r => !(isHidden(r) || isNonUsSku(r, usOnly, us)));
    if (!st.hidden) notes.push('The hidden-SKU list was not given, so no SKU is hidden here (the page hides the ones listed in Hidden SKUs).');
    if (usOnly && !us.size) notes.push('The US listing snapshot was not given, so no SKU is hidden as non-US (the page does the same while it has no snapshot).');
  }
  markTopSellers(rows);

  const memo = new Map<string, readonly ForecastMonth[]>();                  // the page caches the forecast by SKU: the second brand's row of a SKU reads the first one's
  const indiaOf = (k: string): unknown => st.indiaMap.get(k);
  const ctx = buildLaneCtx(plan, q.lead, today);
  const rm = inProdReadyMap(st.inprod, q.lead.prod, today), readyOf = rm.ready;
  for (const r of rows) {
    applyStatus(r, b0.statusOverride, b0.disc);
    r._mode = replMode(r); r._state = stockState(r); r._req = replReq(r); r._ind = replIndiaAlloc(r, r._req, indiaOf);
    const k = skuKey(r.sku);
    let fc = memo.get(k);
    if (fc === undefined) {
      fc = replForecast(r, { plan, today, view: q.proj, stopped: isStopped(r, b0.statusOverride, b0.disc), overrides: b0.projOverride, method: b0.method });
      memo.set(k, fc);
    }
    r._fc = fc;
    r._lanes = fcLanes(r, fc, ctx, indiaOf, readyOf);
    r._sup = supplyOf(r, fc, plan, q.lead, today, b0.pmap, indiaOf);
  }
  const built: Built = { brands, plan, recCols, rows, usHidden, notes, guessed: rm.guessed };
  if (st.builds.size >= MAX_BUILDS) st.builds.delete(st.builds.keys().next().value as string);
  st.builds.set(key, built);
  return built;
}

/* ---------------- columns (what a sort key and a subtotal mean) ---------------- */

interface Col { k: string; num?: boolean; noTotal?: boolean; val: (r: Row) => any }

function columns(b: Built, supply: boolean, indiaMap: ReadonlyMap<string, number>): Col[] {
  const raw = (k: string, num = false, noTotal = false): Col => ({ k, num, noTotal, val: r => r[k] });
  const c: Col[] = [raw('sku')];
  if (b.brands.length > 1) c.push({ k: 'brand', val: r => BRAND_NAME[r.brand] });
  c.push(raw('asin'), raw('parent'), raw('color'), raw('size'), raw('subcat'), raw('status', false, true),
    raw('totalStock', true), raw('warehouse', true), raw('fulfillable', true));
  b.recCols.forEach(rc => c.push({ k: 'rec:' + rc, num: true, val: r => (r.rec && r.rec[rc]) || 0 }));
  c.push(raw('inbReceiving', true), raw('awdAvail', true), raw('awdTransit', true), raw('last7', true), raw('last14', true), raw('last30', true),
    raw('last90', true), raw('l90amt', true), raw('category', false, true), raw('avgSale', true, true), raw('coverDos', true, true), raw('decision', false, true),
    { k: 'indiaStock', num: true, val: r => indiaMap.get(String(r.sku).toUpperCase()) },
    { k: 'inProd', num: true, val: r => r._sup.prodQty });
  b.plan.forEach((_, i) => {
    c.push({ k: `fc${i}oh`, num: true, val: r => r._fc[i].oh }, { k: `fc${i}proj`, num: true, val: r => r._fc[i].proj }, { k: `fc${i}exc`, num: true, val: r => r._fc[i].exc });
    if (supply) c.push({ k: `fc${i}ind`, num: true, val: r => r._sup.m[i].india }, { k: `fc${i}prd`, num: true, val: r => r._sup.m[i].needProd },
      { k: `fc${i}new`, num: true, val: r => r._sup.m[i].fresh });
  });
  c.push({ k: 'fcLate', num: true, val: r => r._lanes.late }, { k: 'reqAir', num: true, val: r => r._req.air }, { k: 'airIndia', num: true, val: r => r._ind.airInd },
    { k: 'reqSea', num: true, val: r => r._req.sea }, { k: 'seaIndia', num: true, val: r => r._ind.seaInd }, { k: 'reqAwd', num: true, val: r => r._req.awd },
    { k: 'remark', noTotal: true, val: r => replRemark(r).s });
  return c;
}

/* ---------------- the answer ---------------- */

export interface OutRow {
  sku: string; brand: string; asin: unknown; parent: unknown; image: unknown; color: unknown; size: unknown; subcat: unknown; category: unknown;
  status: unknown; statusManual: boolean; stopped: boolean; stopReason: unknown; top: boolean; state: 'out' | 'low' | 'ok'; mode: '' | 'air' | 'sea'; cover: CoverKey;
  totalStock: unknown; warehouse: unknown; fulfillable: unknown; inbReceiving: unknown; awdAvail: unknown; awdTransit: unknown; awdTransfer: boolean; rec: unknown;
  last7: unknown; last14: unknown; last30: unknown; last90: unknown; l90amt: unknown; monthlyAmt: unknown; avgSale: unknown; coverDos: unknown; decision: unknown;
  airExcluded: boolean; indiaStock: number | null; inProdGuessed: boolean;
  req: Req; india: IndiaAlloc; forecast: { oh: number; proj: number; exc: number; manual: boolean; typed: unknown; auto: number }[];
  lanes: { air: number; sea: number; late: number; by: string[]; byDate: (number | null)[]; from: number };
  supply: SupplyPlan; remark: string;
}

export interface KpiBrand { brand: string; name: string; air: number; sea: number; awd: number;
  cats: Record<'A' | 'B' | 'C' | 'D', { oos: number; n: number }>; top: { n: number; oos: number; rev: number; totalRev: number } }

export type ReplAnswer =
  | { ok: true; at: string; stale?: string; snapshotAt: Record<string, string | null>; notes: string[];
      plan: { key: string; label: string; days: number; partial: boolean; recCol: string | null }[]; recCols: string[];
      allRows: number; cover: Record<'' | CoverKey, number>; top: { n: number; out: number; soon: number }; usHidden: number;
      kpis: KpiBrand[]; subtotals: Record<string, number>; options: { subcat: string[]; color: string[]; status: string[] };
      total: number; offset: number; rows: OutRow[] }
  | { ok: false; error: string };

const NOTE_PACK = 'India stock is in sellable units (pieces / the pack the Master Database records); a SKU with no recorded pack counts as 1 piece per unit here, where the page also applies its own pack rule.';

/** The picker's own list (msRefine): the values still reachable plus the ones chosen, trimmed, sorted. */
const optionList = (vals: unknown[], sel: string[]): string[] =>
  [...new Set(vals.map(v => (v == null ? '' : String(v).trim())).filter(Boolean).concat(sel))].sort((a, b) => a.localeCompare(b));

/** The answer for one question from a state. Pure apart from the state's row cache. */
export function answer(st: ReplState, q: ReplQuery, stale?: string): ReplAnswer {
  const b = build(st, q);
  const cols = columns(b, q.supply, st.indiaMap);
  const sortCol = cols.find(c => c.k === q.sort);
  if (!sortCol) return { ok: false, error: `The sort column "${q.sort}" does not exist in this view.` };

  const all = b.rows;
  const sold90 = (r: Row): boolean => (Number(r.last90) || 0) > 0;
  const cover = { '': all.length } as Record<'' | CoverKey, number>;
  COVER_KEYS.forEach(k => { cover[k] = 0; });
  all.forEach(r => { r._cover = coverBucket(r, sold90); cover[r._cover as CoverKey]++; });
  const tops = all.filter(r => r._top);
  const top = { n: tops.length, out: tops.filter(r => r._state === 'out').length,
    soon: tops.filter(r => r._state !== 'out' && r.coverDos != null && Number(r.coverDos) < 60).length };

  let rows = all;
  if (q.cover) rows = rows.filter(r => r._cover === q.cover);
  if (q.topOnly) rows = rows.filter(r => r._top);
  if (q.need === 'air') rows = rows.filter(r => r._req.air > 0);
  else if (q.need === 'sea') rows = rows.filter(r => r._req.sea > 0);
  else if (q.need === 'any') rows = rows.filter(r => r._req.air > 0 || r._req.sea > 0 || r._req.awd > 0);
  else if (q.need === 'out') rows = rows.filter(r => r._state === 'out');
  else if (q.need === 'awdmove') rows = rows.filter(r => !!r.awdTransfer);
  else if (q.need === 'projman') rows = rows.filter(r => r._fc.some((f: Row) => f.manual));

  const has = (sel: string[], v: unknown): boolean => !sel.length || sel.includes(String(v || ''));
  const sendOf = (r: Row): string => (r.stopped ? 'Stopped' : (r.decision || ''));
  const attrOk = (r: Row, skip: string): boolean => (skip === 'cat' || has(q.cat, r.category)) && (skip === 'subcat' || has(q.subcat, r.subcat))
    && (skip === 'color' || has(q.color, r.color)) && (skip === 'status' || has(q.status, r.status)) && (skip === 'send' || has(q.send, sendOf(r)));
  const needle = q.q.trim().toLowerCase();
  const pool = needle ? rows.filter(r => ((r.sku || '') + ' ' + (r.asin || '') + ' ' + (r.parent || '') + ' ' + (r.color || '') + ' ' + (r.size || '')).toLowerCase().includes(needle)) : rows;
  rows = pool.filter(r => attrOk(r, ''));
  const options = {
    subcat: optionList(pool.filter(r => attrOk(r, 'subcat')).map(r => r.subcat), q.subcat),
    color: optionList(pool.filter(r => attrOk(r, 'color')).map(r => r.color), q.color),
    status: optionList(pool.filter(r => attrOk(r, 'status')).map(r => r.status), q.status),
  };

  const sign = q.dir === 'desc' ? -1 : 1;
  rows = [...rows].sort((a, c) => {
    const x = sortCol.val(a), y = sortCol.val(c);
    const d = (typeof x === 'number' && typeof y === 'number') ? x - y : String(x || '').localeCompare(String(y || ''));
    return d * sign;
  });

  const subtotals: Record<string, number> = {};
  for (const c of cols) if (c.num && !c.noTotal) subtotals[c.k] = rows.reduce((s, r) => s + (Number(c.val(r)) || 0), 0);

  const byBrand: Record<string, Row[]> = {};
  rows.forEach(r => (byBrand[r.brand] = byBrand[r.brand] || []).push(r));
  const kpis: KpiBrand[] = b.brands.map(br => {
    const rs = byBrand[br] || [];
    const cats = {} as KpiBrand['cats'];
    for (const c of ['A', 'B', 'C', 'D'] as const) {
      const inc = rs.filter(r => r.category === c);
      cats[c] = { oos: inc.filter(r => !(r.fulfillable > 0)).length, n: inc.length };
    }
    const topSet = rs.filter(r => r._top);
    return { brand: br, name: BRAND_NAME[br]!, air: rs.reduce((s, r) => s + r._req.air, 0), sea: rs.reduce((s, r) => s + r._req.sea, 0), awd: rs.reduce((s, r) => s + r._req.awd, 0), cats,
      top: { n: topSet.length, oos: topSet.filter(r => !(r.fulfillable > 0)).length, rev: topSet.reduce((s, r) => s + (r.monthlyAmt || 0), 0), totalRev: rs.reduce((s, r) => s + (r.monthlyAmt || 0), 0) } };
  });

  // refuse a result that is not made of numbers: the page would draw garbage there
  const figures = [...Object.values(subtotals), ...kpis.flatMap(k => [k.air, k.sea, k.awd, k.top.rev, k.top.totalRev])];
  if (figures.some(n => typeof n !== 'number' || !Number.isFinite(n))) return { ok: false, error: 'A figure of the Replenishment table is not a number, so nothing is shown. Check the snapshot and the India stock.' };

  const notes = [NOTE_PACK, ...b.notes];
  if (q.proj === '0') notes.push('Typed projections are used where they exist (view 0).');
  const lim = rows.slice(q.offset, q.offset + q.limit);
  return { ok: true, at: new Date(st.at).toISOString(), ...(stale ? { stale } : {}), snapshotAt: st.base.snapshotAt, notes,
    plan: b.plan.map(p => ({ key: p.key, label: p.label, days: p.days, partial: !!(p as any).partial, recCol: p.recCol })), recCols: b.recCols,
    allRows: all.length, cover, top, usHidden: b.usHidden, kpis, subtotals, options, total: rows.length, offset: q.offset, rows: lim.map(r => outRow(r, st, b)) };
}

function outRow(r: Row, st: ReplState, b: Built): OutRow {
  const lanes: Lanes = r._lanes;
  const iv = st.indiaMap.get(String(r.sku).toUpperCase());
  return { sku: r.sku, brand: r.brand, asin: r.asin, parent: r.parent, image: r.image, color: r.color, size: r.size, subcat: r.subcat, category: r.category,
    status: r.status, statusManual: !!r._statusManual, stopped: !!r.stopped, stopReason: r.stopReason, top: !!r._top, state: r._state, mode: r._mode, cover: r._cover,
    totalStock: r.totalStock, warehouse: r.warehouse, fulfillable: r.fulfillable, inbReceiving: r.inbReceiving, awdAvail: r.awdAvail, awdTransit: r.awdTransit,
    awdTransfer: !!r.awdTransfer, rec: r.rec, last7: r.last7, last14: r.last14, last30: r.last30, last90: r.last90, l90amt: r.l90amt, monthlyAmt: r.monthlyAmt,
    avgSale: r.avgSale, coverDos: r.coverDos, decision: r.decision, airExcluded: !!r.airExcluded, indiaStock: iv == null ? null : iv,
    inProdGuessed: b.guessed.has(skuKey(r.sku)) && r._sup.prodQty > 0, req: r._req, india: r._ind,
    forecast: (r._fc as ForecastMonth[]).map(f => ({ oh: f.oh, proj: f.proj, exc: f.exc, manual: !!f.manual, typed: f.typed, auto: f.auto })),
    lanes: { air: lanes.air, sea: lanes.sea, late: lanes.late, by: lanes.by, byDate: lanes.byDate, from: lanes.from }, supply: r._sup, remark: replRemark(r).s };
}

/* ---------------- the service ---------------- */

export interface ReplDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  repl: () => Promise<ReplScreenFeed>;
  orderLines: () => Promise<readonly Row[] | { lines: readonly Row[] }>;
  pcsPerPack?: (sku: string) => unknown;
  now?: () => number;
  maxAgeMs?: number;
  timeoutMs?: number;
}

function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: any;
  const guard = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} did not answer within ${Math.round(ms / 1000)} seconds.`)), ms); });
  return Promise.race([p, guard]).finally(() => clearTimeout(t));
}

export class ReplenishmentService {
  private d: ReplDeps;
  private state: ReplState | null = null;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: ReplDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    const ms = this.d.timeoutMs ?? FEED_MS, now = (this.d.now || Date.now)();
    const failed = await within(this.d.cache.refresh(), ms * 2, 'The registers read');
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    const [feed, got] = await Promise.all([within(this.d.repl(), ms, 'The Replenishment snapshot'), within(this.d.orderLines(), ms, 'The order lines')]);
    const lines = Array.isArray(got) ? got : (isObj(got) ? (got as Row).lines : null);
    this.state = buildReplState({ ...this.d.cache.data }, feed, lines as Row[], now, this.d.pcsPerPack);
  }

  /** The state, worked out again when older than maxAgeMs (default 30 s). Two requests at once share one refresh. When a refresh fails the
   *  last good state is served for up to ten minutes and says why (`stale`); older than that, the failure is the answer. */
  private async current(): Promise<{ st: ReplState; stale?: string }> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.state || now - this.state.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 300); })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.state) throw new Error('Replenishment is not ready: ' + (this.lastError || 'still reading'));
    if (this.lastError) {
      if (now - this.state.at > STALE_MS) throw new Error('Replenishment could not be read just now (' + this.lastError + ').');
      return { st: this.state, stale: this.lastError };
    }
    return { st: this.state };
  }

  /** One answer. Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown, _who?: string): Promise<ReplAnswer> {
    try {
      const chk = checkReplQuery(raw);
      if ('error' in chk) return { ok: false, error: chk.error };
      const cur = await this.current();
      return answer(cur.st, chk.q, cur.stale);
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
