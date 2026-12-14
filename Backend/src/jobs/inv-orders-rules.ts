/* PURE RULES of InvSync's `ord` and `hist` steps (Pricing-API/InvSync.gs): the Amazon Orders report window, the TSV reader, the
 * ten-column order line, the Los Angeles day cut, the Order ID + SKU de-duplication, and the checks that refuse a broken or
 * partial report. No network, no store, no clock of its own (every function that needs "now" is given it), so it is tested
 * against the REAL .gs functions in a node:vm (test/inv-orders-rules.test.ts).
 *
 * Ported one for one (name in InvSync.gs → here):
 *   invTsv_ → invTsv · invPick_ → invPick · invOrdBody_ → ordBody · invOrdParse_ → ordParse · invOrdMerge_ → ordMergeMonths
 *   (the Firestore part of it is the store's job now) · invPtToday_ → ptToday · invAddDaysStr_ → addDaysStr · INV_ORD_COLS → ORD_COLS
 *
 * What is NOT the same as the .gs, on purpose (each is tested):
 *   - dedupeWindow keeps ONE row per Order ID + SKU over the whole window (the table's key has no month in it); the .gs keeps one
 *     per month, so the same line in two months could sit twice. ordMergeMonths is the exact per-month copy, used to prove the rest.
 *   - toOrderRows drops what the table cannot hold (no Order ID or SKU, no real date, a number that is not a number) and COUNTS it;
 *     the job refuses a report with too many of those instead of storing a part of it. */

import type { OrderRow } from '../lib/inventory-store.ts';

export const ORD = {
  start: '2025-01-01',                 // INV.ordStart: the history begins here
  syncDays: 20,                        // INV.ordSyncDays: the rolling window
  histSpanDays: 29,                    // a history window is cursor .. cursor + 29 (30 days)
  pt: 'America/Los_Angeles',           // INV.pt: Amazon's day
  reportType: 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL',
  endLagMs: 3 * 60 * 1000,             // a report may not end later than 3 minutes ago
  maxChars: 60_000_000,                // a report text larger than this is refused (window of 30 days is a few MB at most)
  maxLines: 250_000,
  maxBadShare: 0.05,                   // more unusable lines than this share (and more than 2) refuses the whole report
} as const;

/** INV_ORD_COLS: the order of the ten values of a line. */
export const ORD_COLS = ['Order ID', 'Purchase Date/Time', 'Date', 'SKU', 'ASIN', 'Units', 'Revenue', 'Order Status', 'Sales Channel', 'MCF'] as const;
/** [Order ID, Purchase Date/Time, Date (PT), SKU, ASIN, Units, Revenue, Order Status, Sales Channel, MCF 0|1] */
export type GsOrderRow = [string, string, string, string, string, number, number, string, string, number];

const DAY = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date like 2026-12-12 (2026-02-30 is not one). */
export function isDay(s: unknown): s is string {
  if (typeof s !== 'string' || !DATE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const needDay = (s: unknown, what: string): string => { if (!isDay(s)) throw new Error(`${what} must be a date like 2026-12-12 (got "${String(s)}")`); return s; };

/* ---------- days in Los Angeles ---------- */

const ptFormat = new Intl.DateTimeFormat('en-US', { timeZone: ORD.pt, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Utilities.formatDate(d, INV.pt, 'yyyy-MM-dd') */
export function ptDay(d: Date): string {
  const p: Record<string, string> = {};
  for (const x of ptFormat.formatToParts(d)) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day}`;
}
/** invPtToday_ */
export const ptToday = (nowMs: number): string => {
  if (!Number.isFinite(nowMs)) throw new Error('the clock gave no time');
  return ptDay(new Date(nowMs));
};
/** invAddDaysStr_: a plain date plus n days (calendar arithmetic in UTC, as the .gs does). */
export function addDaysStr(s: string, n: number): string {
  needDay(s, 'the date');
  if (!Number.isInteger(n)) throw new Error('the number of days must be a whole number');
  return new Date(new Date(s + 'T00:00:00Z').getTime() + n * DAY).toISOString().slice(0, 10);
}

/** The Los Angeles offset on `d` as "-08:00": read at 12:00 UTC of that date, exactly as the .gs does (so the day a clock change
 *  happens takes the NEW offset for its midnight — a quirk kept). */
export function ptOffset(d: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: ORD.pt, timeZoneName: 'longOffset' }).formatToParts(new Date(d + 'T12:00:00Z'));
  const name = parts.find(p => p.type === 'timeZoneName')?.value || '';
  const m = /^GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/.exec(name);
  if (!m) throw new Error(`cannot read the Los Angeles offset for ${d} ("${name}")`);
  if (!m[1]) return '+00:00';
  return `${m[1]}${m[2].padStart(2, '0')}:${m[3] ?? '00'}`;
}

export interface ReportBody { reportType: string; marketplaceIds: string[]; dataStartTime: string; dataEndTime: string }

/** invOrdBody_: the report window [startStr, endStr] (PT days) as Amazon wants it; null when the window is empty
 *  (it starts at or after its own end — e.g. the day has just begun). The end never lies later than 3 minutes ago. */
export function ordBody(startStr: string, endStr: string, nowMs: number, marketplaceId: string): ReportBody | null {
  needDay(startStr, 'the window start'); needDay(endStr, 'the window end');
  if (!marketplaceId || typeof marketplaceId !== 'string') throw new Error('the marketplace id is missing');
  if (!Number.isFinite(nowMs)) throw new Error('the clock gave no time');
  const start = new Date(`${startStr}T00:00:00${ptOffset(startStr)}`);
  let end = new Date(`${endStr}T23:59:59${ptOffset(endStr)}`);
  if (end.getTime() > nowMs) end = new Date(nowMs - ORD.endLagMs);
  if (start.getTime() >= end.getTime()) return null;
  return { reportType: ORD.reportType, marketplaceIds: [marketplaceId], dataStartTime: start.toISOString(), dataEndTime: end.toISOString() };
}

/* ---------- reading the report ---------- */

/** invTsv_: header row lower-cased, one object per line; a missing cell is undefined, a blank line is skipped. */
export function invTsv(text: unknown): Record<string, string | undefined>[] {
  const lines = String(text || '').split(/\r?\n/);
  if (lines.length < 2) return [];
  const h = lines[0].split('\t').map(x => x.trim().toLowerCase()), out: Record<string, string | undefined>[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const c = lines[i].split('\t'), o: Record<string, string | undefined> = {};
    for (let j = 0; j < h.length; j++) o[h[j]] = c[j];
    out.push(o);
  }
  return out;
}
/** invPick_: the first of these columns that has a value, else ''. */
export function invPick(o: Record<string, unknown>, names: string[]): unknown {
  for (const n of names) if (o[n] !== undefined && o[n] !== '') return o[n];
  return '';
}
/** num_ (SpApi.gs): parseFloat, NaN → 0. */
export const num = (v: unknown): number => { const f = parseFloat(v as string); return Number.isNaN(f) ? 0 : f; };

/** invOrdParse_: the ten values of every line. MCF = 1 when the sales channel says Non-Amazon; Date = the PT day of the
 *  purchase time (the first 10 characters of the text when the time cannot be read). */
export function ordParse(tsv: unknown): GsOrderRow[] {
  const lines = String(tsv || '').split(/\r?\n/);
  if (lines.length < 2) return [];
  const H: Record<string, number> = Object.create(null);
  lines[0].split('\t').forEach((h, i) => { H[h.trim().toLowerCase()] = i; });
  const cell = (c: string[], name: string): string | undefined => (H[name] === undefined ? undefined : c[H[name]]);
  const out: GsOrderRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const c = lines[i].split('\t'), purch = cell(c, 'purchase-date') || '', chan = cell(c, 'sales-channel') || '';
    const pd = new Date(purch);
    const dateStr = Number.isNaN(pd.getTime()) ? String(purch).slice(0, 10) : ptDay(pd);
    out.push([cell(c, 'amazon-order-id') || '', purch, dateStr, cell(c, 'sku') || '', cell(c, 'asin') || '',
      num(cell(c, 'quantity')), num(cell(c, 'item-price')), cell(c, 'order-status') || '', chan, /non-amazon/i.test(chan) ? 1 : 0]);
  }
  return out;
}

/** The columns a usable orders report must have. A report without them is some other report (or a changed one): refuse it. */
export const REQUIRED_COLUMNS = ['amazon-order-id', 'purchase-date', 'sku', 'quantity', 'item-price'] as const;

/** Is this text an orders report we can trust? '' (Amazon's "no orders") is `empty`, not a fault. */
export function reportShape(text: string): { ok: true; empty: boolean; lines: number } | { ok: false; reason: string } {
  if (typeof text !== 'string') return { ok: false, reason: 'the report is not text' };
  if (text.length > ORD.maxChars) return { ok: false, reason: `the report is larger than ${ORD.maxChars} characters` };
  if (!text.trim()) return { ok: true, empty: true, lines: 0 };
  const lines = text.split(/\r?\n/);
  if (lines.length > ORD.maxLines) return { ok: false, reason: `the report has more than ${ORD.maxLines} lines` };
  const head = lines[0].split('\t').map(x => x.trim().toLowerCase());
  const missing = REQUIRED_COLUMNS.filter(c => !head.includes(c));
  if (missing.length) return { ok: false, reason: `the report has no column ${missing.join(', ')} — it is not the orders report we expect` };
  const need = Math.max(...REQUIRED_COLUMNS.map(c => head.lastIndexOf(c))) + 1;
  let last = '';
  for (let i = lines.length - 1; i > 0; i--) if (lines[i]) { last = lines[i]; break; }
  if (last && last.split('\t').length < need) return { ok: false, reason: 'the last line of the report is cut short — the download looks incomplete' };
  return { ok: true, empty: false, lines: lines.length - 1 };
}

/* ---------- merging and de-duplicating ---------- */

const monthsBetween = (startStr: string, endStr: string): string[] => {
  const out: string[] = [], d = new Date(startStr.slice(0, 7) + '-01T00:00:00Z');
  const last = endStr.slice(0, 7);
  for (let guard = 0; guard < 2400; guard++) {
    const ym = d.toISOString().slice(0, 7);
    if (ym > last) break;
    out.push(ym); d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out;
};
const byPurchase = (x: GsOrderRow, y: GsOrderRow) => (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0);

/** invOrdMerge_ without Firestore, month by month exactly as the .gs: the old rows of each month minus those dated inside
 *  [startStr, endStr], plus the new rows of that month; the LAST row of an Order ID + SKU wins (rows with no Order ID are all
 *  kept); sorted by purchase text. Returns { 'YYYY-MM': rows } for every month of the window and any month a new row fell in. */
export function ordMergeMonths(old: Record<string, GsOrderRow[]>, startStr: string, endStr: string, rows: GsOrderRow[]): Record<string, GsOrderRow[]> {
  const months: Record<string, GsOrderRow[]> = {};
  for (const ym of monthsBetween(startStr, endStr)) months[ym] = [];
  for (const r of rows) { const ym = String(r[2]).slice(0, 7); (months[ym] = months[ym] || []).push(r); }
  const out: Record<string, GsOrderRow[]> = {};
  for (const ym of Object.keys(months)) {
    let keep = (old[ym] || []).filter(r => !(r[2] >= startStr && r[2] <= endStr)).concat(months[ym]);
    const last: Record<string, number> = Object.create(null);
    keep.forEach((r, i) => { if (r[0]) last[r[0] + '|' + r[3]] = i; });
    keep = keep.filter((r, i) => !r[0] || last[r[0] + '|' + r[3]] === i);
    keep.sort(byPurchase);
    out[ym] = keep;
  }
  return out;
}

/** The new rows of a window, de-duplicated the way the .gs does it per month, and then once more across months (see the head). */
export function dedupeWindow(rows: GsOrderRow[], startStr: string, endStr: string): GsOrderRow[] {
  const perMonth = ordMergeMonths({}, startStr, endStr, rows);
  const all: GsOrderRow[] = [];
  for (const ym of Object.keys(perMonth).sort()) all.push(...perMonth[ym]);
  const last: Record<string, number> = Object.create(null);
  all.forEach((r, i) => { if (r[0]) last[r[0] + '|' + r[3]] = i; });
  return all.filter((r, i) => !r[0] || last[r[0] + '|' + r[3]] === i);
}

/* ---------- into the table's shape ---------- */

export interface Skipped { noKey: number; badDate: number; badNumber: number; outside: number }
export const noSkips = (): Skipped => ({ noKey: 0, badDate: 0, badNumber: 0, outside: 0 });
export const skippedTotal = (s: Skipped) => s.noKey + s.badDate + s.badNumber + s.outside;

/** The store's OrderRow for each line the table can hold. `window` (ord only) drops lines dated outside it: the table's
 *  replace function refuses a line older than the window start. Nothing is repaired or guessed — what cannot be held is counted. */
export function toOrderRows(rows: GsOrderRow[], window?: { from: string; to: string }): { rows: OrderRow[]; skipped: Skipped } {
  const out: OrderRow[] = [], skipped = noSkips();
  for (const r of rows) {
    if (!r[0] || !r[3]) { skipped.noKey++; continue; }
    if (!isDay(r[2])) { skipped.badDate++; continue; }
    if (!Number.isInteger(r[5]) || !Number.isFinite(r[6])) { skipped.badNumber++; continue; }
    if (window && (r[2] < window.from || r[2] > window.to)) { skipped.outside++; continue; }
    const t = Date.parse(r[1]);
    out.push({
      order_id: r[0], sku: r[3], asin: r[4] || null, purchased_at: Number.isNaN(t) ? null : new Date(t).toISOString(), order_date: r[2],
      units: r[5], revenue: r[6], status: r[7] || null, channel: r[8] || null, mcf: r[9] === 1,
    });
  }
  return { rows: out, skipped };
}
/** Too many unusable lines = a damaged report: the whole report is refused. Returns the reason or ''. */
export function tooManyBad(total: number, skipped: Skipped): string {
  const bad = skippedTotal(skipped);
  if (bad > Math.max(2, Math.ceil(total * ORD.maxBadShare))) {
    return `${bad} of ${total} lines of the report cannot be stored (${skipped.noKey} without Order ID or SKU, ${skipped.badDate} without a date, ${skipped.badNumber} with a bad number, ${skipped.outside} outside the window)`;
  }
  return '';
}

/* ---------- comparing with what the store holds ---------- */

export interface OrderDiff {
  report: number; stored: number; same: number; new: number; changed: number; onlyInStore: number;
  fields: Record<string, number>;
  samples: { new: { order_id: string; sku: string }[]; changed: { order_id: string; sku: string; fields: string[]; report: Partial<OrderRow>; stored: Partial<OrderRow> }[]; onlyInStore: { order_id: string; sku: string }[] };
}
const FIELDS = ['order_date', 'purchased_at', 'asin', 'units', 'revenue', 'status', 'channel', 'mcf'] as const;
const norm = (r: OrderRow, f: typeof FIELDS[number]): string | number | boolean => {
  switch (f) {
    case 'purchased_at': { const t = r.purchased_at == null ? NaN : Date.parse(String(r.purchased_at)); return Number.isNaN(t) ? '' : t; }
    case 'units': return Number(r.units) || 0;
    case 'revenue': return Math.round((Number(r.revenue) || 0) * 100);
    case 'mcf': return r.mcf === true;
    case 'order_date': return String(r.order_date ?? '').slice(0, 10);
    default: return String(r[f] ?? '');
  }
};
const SAMPLES = 5;
/** What the report would change in the store: counted, with a few examples. Reads nothing, writes nothing. */
export function compareOrders(report: OrderRow[], stored: OrderRow[]): OrderDiff {
  const key = (r: OrderRow) => r.order_id + '\u0001' + r.sku;
  const have = new Map(stored.map(r => [key(r), r]));
  const seen = new Set<string>();
  const d: OrderDiff = { report: report.length, stored: stored.length, same: 0, new: 0, changed: 0, onlyInStore: 0, fields: {}, samples: { new: [], changed: [], onlyInStore: [] } };
  for (const r of report) {
    const k = key(r), s = have.get(k);
    seen.add(k);
    if (!s) { d.new++; if (d.samples.new.length < SAMPLES) d.samples.new.push({ order_id: r.order_id, sku: r.sku }); continue; }
    const diff = FIELDS.filter(f => norm(r, f) !== norm(s, f));
    if (!diff.length) { d.same++; continue; }
    d.changed++;
    for (const f of diff) d.fields[f] = (d.fields[f] || 0) + 1;
    if (d.samples.changed.length < SAMPLES) {
      d.samples.changed.push({ order_id: r.order_id, sku: r.sku, fields: [...diff],
        report: Object.fromEntries(diff.map(f => [f, r[f]])) as Partial<OrderRow>, stored: Object.fromEntries(diff.map(f => [f, s[f]])) as Partial<OrderRow> });
    }
  }
  for (const s of stored) {
    if (seen.has(key(s))) continue;
    d.onlyInStore++;
    if (d.samples.onlyInStore.length < SAMPLES) d.samples.onlyInStore.push({ order_id: s.order_id, sku: s.sku });
  }
  return d;
}
