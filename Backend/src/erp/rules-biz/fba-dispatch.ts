/**
 * FBA DISPATCH: the figures the screen works out from the Finished Goods ledger (rows with txnType FBA), the Master Database, the
 * sales orders and the FBA lists. Pure copy of the page rules in Replenish-App/src/app/inventory/:
 *   fba-dispatch.js      fbaLegacy, fbaState, fbaAll, fbaMatches, fbaRows, the KPI tiles of renderFba, FBA_OLD_DAYS
 *   fba-ship-excel.js    FBA_STALE_DAYS, fbaStale
 *   fba-dispatch-view.js fbvBrandOf, fbvAccountOf, fbvAgeOf, fbvKeeps, fbvParts, fbvLanesOf, fbvPiecesOf, fbvArticles, fbvArticleLanes,
 *                        fbvColumns, fbvSearchNote / fbvNoMatchNote, the age and account chips of fbvDrawAges
 *   fg-fba-repeat.js     fapDayOf
 *   fba-lists.js         fblAllotted, fblShowing, fblClaimLive      fba-lists-view.js  fblvWaiting, fblvRecentlyShipped
 * and the small helpers they lean on (fgiOutParts, pdIso, ptIsoDate, ptDtMs, ptList, dDiff, dTodayIndia, soShipMode, mdbOf).
 * Nothing here reads a database or the clock by itself: `now` is handed in.
 *
 * KNOWN DIFFERENCES FROM THE PAGE (said, not hidden):
 *  - dates are read as India time (UTC+05:30), the zone the people use the page in; the page uses the browser's zone. A date text with
 *    no zone and a time ("2026-11-05T10:00") is read as India time; dd/mm/yyyy[, hh:mm] and yyyy-mm-dd give the same day as there.
 *  - a dispatch whose sent date is a nonsense day ("2026-13-45") is put in "sent date not known"; the page throws on it and the screen
 *    stops drawing.
 *  - plain-object look-ups on text from the data (the account of "constructor", a lane called "constructor") are own-property
 *    look-ups here; the page would find an Object function. Never matters for real data.
 *  - a list whose store is neither SP nor CPC cannot be added up (the page throws): it is left out of fblAllotted/fblShowing.
 * NOT PORTED: fbvOrders / fbvOrdersOpen (the orders behind a figure) read ordLines(), the order book page code, and are not here.
 */

import { fgNum, fgKey } from './fg-stock.ts';

export type Row = Record<string, any>;
const isObj = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
const own = (o: object, k: unknown): boolean => Object.prototype.hasOwnProperty.call(o, String(k));

/* ---- constants (the page's) ---- */
export const FBA_STALE_DAYS = 3;                 // fba-ship-excel.js
export const FBA_OLD_DAYS = 30;                  // fba-dispatch.js
export const FBA_LIST_LIMIT = 600;               // the most lines a table draws
export const FBLV_RECENT_DAYS = 30;              // a shipped list is shown this long
export const FBL_CLAIM_MS = 5 * 60 * 1000;
export const FBL_LANES = ['air', 'sea', 'awd'] as const;
export const FBL_ALLOTTING = ['open', 'packed', 'shipping'];
export const LANE_NAMES: Record<string, string> = { air: 'Air', sea: 'Sea', awd: 'AWD' };
export const NO_LANE = '—';
export const NO_ACCOUNT = 'none';
export const STORE_OF: Record<string, string> = { 'Ridhi FBA': 'SP', 'CPC FBA': 'CPC' };
export const FIGURES: [string, string][] = [['waiting', 'Waiting'], ['accepted', 'Accepted, not shipped'], ['shipped', 'Shipped'],
  ['returned', 'Returned'], ['sheet', 'From the sheet']];
export const AGES = [{ key: '0-7', label: '0–7 days', upTo: 7 }, { key: '8-30', label: '8–30 days', upTo: 30 },
  { key: '31-90', label: '31–90 days', upTo: 90 }, { key: 'over90', label: 'over 90 days', upTo: Infinity }];
export const AGE_UNKNOWN = { key: 'unknown', label: 'sent date not known' };
export const AGE_KEYS = [...AGES.map(a => a.key), AGE_UNKNOWN.key];
export const STATUSES = ['', 'todo', 'waiting', 'accepted', 'shipped', 'returned', 'sheet'];

/* ---- registers as lists (ptList) and dates (read in India time) ---- */
export function ptList(raw: unknown): Row[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(v => v != null) as Row[];
  if (typeof raw !== 'object') return [];
  const o = raw as Row;
  return Object.keys(o).map(k => { const v = o[k]; return (v && typeof v === 'object' && !Array.isArray(v)) ? Object.assign({ _key: k }, v) : { _key: k, value: v }; });
}
const IST_MS = 330 * 60000;
const NO_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
/** ptDtMs: milliseconds of a date text (day first "26/08/2026, 15:20"); 0 = unreadable. */
export function ptDtMs(s: unknown): number {
  if (!s) return 0;
  const m = String(s).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (m) return Date.UTC(+m[3]!, +m[2]! - 1, +m[1]!, +(m[4] || 0), +(m[5] || 0)) - IST_MS;
  const t = String(s);
  const d = new Date(NO_ZONE.test(t) ? t.replace(' ', 'T') + '+05:30' : t);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}
/** Date.parse, with a text that has no zone read as India time. NaN when unreadable. */
export function dateParse(v: unknown): number {
  const t = String(v);
  return Date.parse(NO_ZONE.test(t) ? t.replace(' ', 'T') + '+05:30' : t);
}
const istDay = (ms: number): string => { try { return new Date(ms + IST_MS).toISOString().slice(0, 10); } catch { return ''; } };
/** ptIsoDate: the India day of a record's date, or ''. */
export const ptIsoDate = (v: unknown): string => { const ms = ptDtMs(v); return ms ? istDay(ms) : ''; };
/** pdIso: yyyy-mm-dd of a text written year first or day first, else ''. */
export function pdIso(v: unknown): string {
  const d = String(v == null ? '' : v).trim();
  if (!d) return '';
  let m = d.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = d.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})/);
  if (m) return m[3] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
  return '';
}
/** dDiff: b minus a in days (both yyyy-mm-dd). */
export const dDiff = (a: string, b: string): number => Math.round((new Date(b + 'T00:00:00').getTime() - new Date(a + 'T00:00:00').getTime()) / 86400000);
/** dTodayIndia */
export const dTodayIndia = (now: number): string => new Date(now + 330 * 60000).toISOString().slice(0, 10);
/** fapDayOf: the India date a movement was made on. */
export function fapDayOf(r: Row): string {
  const ms = dateParse(r.createdAt);
  return ms ? istDay(ms) : ptIsoDate(r.date) || '';
}

/* ---- the state of one dispatch ---- */
export interface FbaState { st: 'waiting' | 'accepted' | 'shipped' | 'returned' | 'sheet'; qty: number; returned: number; open: number }
export const fbaLegacy = (r: Row): boolean => /^sheet/i.test(String((r && r.source) || '')) && !(r.fbaAcceptedAt || r.fbaShippedAt || fgNum(r.fbaReturned));
export function fbaState(r: Row): FbaState {
  const qty = fgNum(r.qty), returned = Math.min(qty, Math.max(0, fgNum(r.fbaReturned)));
  const open = qty - returned;
  let st: FbaState['st'] = 'waiting';
  if (fbaLegacy(r)) st = 'sheet';
  else if (open <= 0) st = 'returned';
  else if (r.fbaShippedAt) st = 'shipped';
  else if (r.fbaAcceptedAt) st = 'accepted';
  return { st, qty, returned, open };
}
/** fbaStale: whole days since it was accepted, for an accepted dispatch only. */
export function fbaStale(r: Row, now: number): number {
  const s = fbaState(r); if (s.st !== 'accepted') return 0;
  const ms = dateParse(r.fbaAcceptedAt || ''); return ms ? Math.floor((now - ms) / 864e5) : 0;
}
export const fbaAll = (rows: unknown[]): Row[] => (rows || []).filter((r: any) => r && r.txnType === 'FBA') as Row[];
export const rowId = (r: Row): string => (r && (r._id || r.id)) || '';

/* ---- what the screen looks things up in ---- */
export interface Ctx {
  /** SKU key -> master row (first row wins, as mdbIndex) */
  master: Map<string, Row>;
  /** PTG.mdb */
  masterRows: Row[];
  /** order number key -> sales order */
  sales: Map<string, Row>;
  now: number;
  today: string;
}
export function masterIndex(rows: Row[]): Map<string, Row> {
  const m = new Map<string, Row>();
  rows.forEach(r => { if (r && r.sku) { const k = fgKey(r.sku); if (!m.has(k)) m.set(k, r); } });
  return m;
}
export const salesIndex = (rows: Row[]): Map<string, Row> => new Map(rows.map(o => [fgKey(o._id), o] as [string, Row]));
export const makeCtx = (masterRows: Row[], salesRows: Row[], now: number): Ctx =>
  ({ master: masterIndex(masterRows), masterRows, sales: salesIndex(salesRows), now, today: dTodayIndia(now) });
const masterOf = (c: Ctx, sku: unknown): Row => c.master.get(fgKey(sku)) || {};

/* ---- the filters ---- */
export const brandOf = (c: Ctx, sku: unknown): string => String(masterOf(c, sku).brand || '').trim();
export const accountOf = (r: Row): string => (own(STORE_OF, r.issuedFor) ? STORE_OF[String(r.issuedFor)]! : NO_ACCOUNT);
export function ageOf(c: Ctx, r: Row): string {
  const sent = pdIso(r.date) || fapDayOf(r);
  if (!sent) return AGE_UNKNOWN.key;
  const days = dDiff(sent, c.today);
  const a = AGES.find(x => days <= x.upTo);
  return a ? a.key : AGE_UNKNOWN.key;     // the page throws here on a nonsense day
}
export interface Filters { status: string; q: string; d1: string; d2: string; brand: string; account: string; age: string; extended: boolean }
export interface Over { status?: string; account?: string; age?: string }
export function fbaMatches(c: Ctx, r: Row, q: string): boolean {
  const m = masterOf(c, r.sku);
  return [r.sku, r.issuedFor, r.reason, r.remarks, r.fbaShipment, m.color, m.size, m.articleType, m.subtype].join(' ').toLowerCase().includes(q);
}
function keeps(c: Ctx, f: Filters, r: Row, over: Over): boolean {
  const account = over.account !== undefined ? over.account : f.account;
  const age = over.age !== undefined ? over.age : (f.status === 'accepted' ? f.age : '');
  return (!f.brand || brandOf(c, r.sku) === f.brand) && (!account || accountOf(r) === account) && (!age || ageOf(c, r) === age);
}
export interface Item { s: FbaState; r: Row }
/** fbaRows: the dispatches the filters leave, newest first. all: the FBA rows (fbaAll). */
export function fbaRows(c: Ctx, all: Row[], f: Filters, over: Over = {}): Item[] {
  const st = over.status !== undefined ? over.status : f.status, q = f.q.trim().toLowerCase();
  const from = f.d1 ? Date.parse(f.d1 + 'T00:00:00+05:30') : 0;
  const to = f.d2 ? Date.parse(f.d2 + 'T23:59:59+05:30') : Infinity;
  return all.map(r => ({ s: fbaState(r), r }))
    .filter(x => st === 'todo' ? (x.s.st === 'waiting' || x.s.st === 'accepted') : (!st || x.s.st === st))
    .filter(x => { const m = ptDtMs(x.r.date) || ptDtMs(x.r.createdAt); return !m || (m >= from && m <= to); })
    .filter(x => !q || fbaMatches(c, x.r, q))
    .filter(x => !f.extended || keeps(c, f, x.r, over))
    .sort((a, b) => String(b.r.createdAt || '').localeCompare(String(a.r.createdAt || '')));
}

/* ---- the tiles ---- */
export interface Kpis {
  waiting: { pieces: number; count: number }; accepted: { pieces: number; count: number }; stale: number;
  shipped: { pieces: number; count: number }; returnedPieces: number; sheet: number;
}
export function kpis(all: Row[], now: number): Kpis {
  const states = all.map(r => fbaState(r));
  const sum = (st: string) => states.filter(s => s.st === st).reduce((t, s) => t + s.open, 0);
  const cnt = (st: string) => states.filter(s => s.st === st).length;
  return { waiting: { pieces: sum('waiting'), count: cnt('waiting') }, accepted: { pieces: sum('accepted'), count: cnt('accepted') },
    stale: all.filter(r => fbaStale(r, now) >= FBA_STALE_DAYS).length, shipped: { pieces: sum('shipped'), count: cnt('shipped') },
    returnedPieces: states.filter(s => s.st !== 'sheet').reduce((t, s) => t + s.returned, 0), sheet: cnt('sheet') };
}
/** The brand dropdown. */
export const brandList = (c: Ctx, all: Row[]): string[] => [...new Set(all.map(r => brandOf(c, r.sku)).filter(Boolean))].sort();

/* ---- orders a dispatch names, and its lane ---- */
const soModeOf = (id: unknown): string => { const m = String(id || '').toUpperCase().match(/-(AIR|SEA)$/); return m ? m[1]! : ''; };
export const soShipMode = (o: Row | undefined): string => String(soModeOf(o && o._id) || (o && o.shipMode) || '').toUpperCase();
/** fgiOutParts: the orders an outward row names. */
export function outParts(r: Row): { orderNo: string; qty: number; sign: number }[] {
  if (!r || (r.txnType !== 'ISSUE' && r.txnType !== 'FBA' && r.txnType !== 'FBA_RETURN')) return [];
  const sign = r.txnType === 'FBA_RETURN' ? -1 : 1;
  const list: any[] = Array.isArray(r.orders) ? r.orders : (r.orders && typeof r.orders === 'object' ? Object.values(r.orders) : []);
  if (list.length) return list.filter(p => p && p.orderNo && fgNum(p.qty) > 0).map(p => ({ orderNo: fgKey(p.orderNo), qty: fgNum(p.qty), sign }));
  if (r.orderNo) return [{ orderNo: fgKey(r.orderNo), qty: fgNum(r.qty), sign }];
  return [];
}
/** A dispatch's pieces by the order they name; no = '' for the pieces that name none. */
export function dispatchParts(r: Row): { no: string; pcs: number }[] {
  let left = fgNum(r.qty);
  const parts = outParts(r).map(p => { const pcs = Math.min(left, p.qty); left -= pcs; return { no: p.orderNo, pcs }; });
  return parts.concat({ no: '', pcs: left }).filter(p => p.pcs > 0);
}
const laneName = (key: unknown): string => (own(LANE_NAMES, key) ? LANE_NAMES[String(key)]! : '');
function orderLane(c: Ctx, no: string): string {
  const mode = soShipMode(c.sales.get(no) || { _id: no });
  return laneName(mode.toLowerCase()) || NO_LANE;
}
/** The lanes of one dispatch, each once. */
export function lanesOf(c: Ctx, r: Row): string[] {
  const own1 = laneName(r.fbaLane);
  if (own1) return [own1];
  const lanes = dispatchParts(r).map(p => orderLane(c, p.no));
  return lanes.length ? [...new Set(lanes)] : [NO_LANE];
}

/* ---- the article table ---- */
export const piecesOf = ({ s }: Item, figure: string): number => {
  if (figure === 'sent') return s.qty;
  if (figure === 'returned') return s.st === 'sheet' ? 0 : s.returned;
  return s.st === figure ? s.open : 0;
};
const sumOf = <T,>(list: T[], of: (x: T) => number): number => list.reduce((n, x) => n + of(x), 0);
export interface Article { sku: string; items: Item[]; waiting: number; accepted: number; shipped: number; returned: number; sheet: number }
export function articles(rows: Item[]): Article[] {
  const bySku = new Map<string, Item[]>();
  rows.forEach(x => { const sku = fgKey(x.r.sku); if (!bySku.has(sku)) bySku.set(sku, []); bySku.get(sku)!.push(x); });
  const todo = (a: Article) => a.waiting + a.accepted;
  return [...bySku].map(([sku, items]) => {
    const fig: Record<string, number> = {};
    FIGURES.forEach(([k]) => { fig[k] = sumOf(items, x => piecesOf(x, k)); });
    return Object.assign({ sku, items }, fig) as unknown as Article;
  }).sort((a, b) => todo(b) - todo(a) || a.sku.localeCompare(b.sku));
}
export function articleLanes(c: Ctx, a: Article): string[] {
  const found = new Set(a.items.flatMap(x => lanesOf(c, x.r)));
  return Object.values(LANE_NAMES).concat(NO_LANE).filter(lane => found.has(lane));
}
/** The figure columns shown: the sheet's history only when the list holds some. */
export const columnsOf = (list: Article[]): [string, string][] => FIGURES.filter(([k]) => k !== 'sheet' || list.some(a => a.sheet));

/* ---- the chips: how long accepted pieces have waited, and whose ---- */
export interface Chip { key: string; label: string; pieces: number; picked: boolean }
export function ageChips(c: Ctx, rows: Item[], f: Filters): Chip[] {
  const out: Chip[] = [];
  for (const a of [...AGES, AGE_UNKNOWN]) {
    const pieces = sumOf(rows.filter(x => ageOf(c, x.r) === a.key), x => x.s.open), picked = f.status === 'accepted' && f.age === a.key;
    if (pieces || picked || a !== AGE_UNKNOWN) out.push({ key: a.key, label: a.label, pieces, picked });
  }
  return out;
}
export function accountChips(rows: Item[], f: Filters): Chip[] {
  const out: Chip[] = [];
  for (const [key, label] of (Object.values(STORE_OF) as string[]).map(s => [s, s] as [string, string]).concat([[NO_ACCOUNT, 'not named']])) {
    const pieces = sumOf(rows.filter(x => accountOf(x.r) === key), x => x.s.open), picked = f.status === 'accepted' && f.account === key;
    if (pieces || picked || key !== NO_ACCOUNT) out.push({ key, label: label!, pieces, picked });
  }
  return out;
}

/* ---- a search that finds nothing ---- */
export const masterMatches = (r: Row, q: string): boolean => [r.sku, r.articleType, r.subtype, r.color, r.size, r.remark].join(' ').toLowerCase().includes(q);
function noMatchNote(c: Ctx, all: Row[], text: string): string {
  const q = text.toLowerCase(), master = c.masterRows || [];
  if (all.some(r => fbaMatches(c, r, q))) return 'Matching dispatches are in FBA Dispatch but hidden by the filters.';
  if (master.some(m => masterMatches(m, q))) return 'Matching products are not in FBA Dispatch.';
  if (!master.length) return `"${text}" could not be checked — the Master Database was not read. Press Refresh to try again.`;
  if (/^FBA[0-9A-Z]{6,}$/i.test(text)) return `No dispatch carries the shipment id ${fgKey(text)}.`;
  return /^\S*[\d-]\S*$/.test(text) ? `SKU ${fgKey(text)} does not exist.` : `Nothing in the Master Database matches "${text}".`;
}
/** Why a search does not list what was typed, or ''. typed: the box as typed. rows: the dispatches listed. */
export function searchNote(c: Ctx, all: Row[], typed: string, rows: Item[]): string {
  const text = typed.trim(), code = fgKey(text);
  if (!code || rows.some(x => fgKey(x.r.sku) === code)) return '';
  if (all.some(r => fgKey(r.sku) === code)) return `SKU ${code} is in FBA Dispatch but hidden by the filters.`;
  if (c.master.get(code)) return `SKU ${code} is not in FBA Dispatch.`;
  return rows.length ? '' : noMatchNote(c, all, text);
}

/* ---- the FBA lists (pt_fgiSettings/_fbaLists, _fbaListsDone) ---- */
export const listClaimLive = (l: Row, now: number): boolean => !!l.claimAt && now - Date.parse(l.claimAt) <= FBL_CLAIM_MS;
const linesOf = (l: Row): [string, Row][] => Object.entries(isObj(l.lines) ? l.lines : {}).filter(([, v]) => isObj(v)) as [string, Row][];
/** The pieces the lists keep, per SKU key: { total, SP: [air, sea, awd], CPC: [...] }. A list the page could not add up is left out. */
export function fblAllotted(lists: unknown): Record<string, { total: number; SP: number[]; CPC: number[] }> {
  const out: Record<string, any> = {};
  Object.values(isObj(lists) ? lists : {}).filter((l: any) => l && FBL_ALLOTTING.includes(l.status)).forEach((l: any) => {
    if (l.store !== 'SP' && l.store !== 'CPC') return;
    linesOf(l).forEach(([key, line]) => {
      const had = out[key] || { total: 0, SP: [0, 0, 0], CPC: [0, 0, 0] };
      const lanes = had[l.store].slice();
      lanes[(FBL_LANES as readonly string[]).indexOf(l.lane)] += fgNum(line.qty);
      out[key] = Object.assign({}, had, { total: had.total + fgNum(line.qty), [l.store]: lanes });
    });
  });
  return out;
}
/** What the stock list shows of the lists, per SKU key: { packed, lanes: [air, sea, awd] }. */
export function fblShowing(lists: unknown): Record<string, { packed: number; lanes: number[] }> {
  const out: Record<string, any> = {};
  Object.values(isObj(lists) ? lists : {}).filter((l: any) => l && FBL_ALLOTTING.includes(l.status)).forEach((l: any) => {
    linesOf(l).forEach(([key, line]) => {
      const had = out[key] || { packed: 0, lanes: [0, 0, 0] }, lanes = had.lanes.slice();
      const packed = l.status === 'open' ? 0 : Math.min(fgNum(line.packed), fgNum(line.qty));
      lanes[(FBL_LANES as readonly string[]).indexOf(l.lane)] += fgNum(line.qty) - packed;
      out[key] = { packed: had.packed + packed, lanes };
    });
  });
  return out;
}
/** Lists as [id, list], the newest first by the time named. */
export const newestFirst = (lists: unknown, when: string): [string, Row][] =>
  (Object.entries(isObj(lists) ? lists : {}) as [string, Row][]).filter(([, l]) => l)
    .sort((a, b) => String(b[1][when]).localeCompare(String(a[1][when])));
export const waitingLists = (set: Row): [string, Row][] => newestFirst(set._fbaLists, 'at').filter(([, l]) => FBL_ALLOTTING.includes(l.status));
export function recentlyShipped(set: Row, now: number): [string, Row][] {
  const since = now - FBLV_RECENT_DAYS * 864e5;
  return newestFirst(set._fbaListsDone, 'shippedAt').filter(([, l]) => l.status === 'shipped' && Date.parse(l.shippedAt) >= since);
}
export const packable = (l: Row): boolean => l.status === 'open' || l.status === 'packed';
export const shippable = (l: Row, now: number): boolean => l.status === 'packed' || (l.status === 'shipping' && !listClaimLive(l, now));
