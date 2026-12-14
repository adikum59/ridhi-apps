/* CUSTOMER ORDERS (screen key cx), THE FIGURES WORKED OUT BY THE SERVER. Read only.
 *
 * The page (Replenish-App/src/app/orders/customer-orders.js, renderCx) downloads the customer order lines (pt_cxOrders) and
 * the finished-goods ledger (pt_fgiLedger) and works out, in the browser, for every line "what Amazon holds" and "what India
 * holds", and from those the tiles: lines, still open, Amazon can cover, India can cover, neither (has to be made), fulfilled.
 * This file works out the same from the same registers.
 *
 * EXACTLY THE PAGE'S (copied line by line from renderCx): the status filter (a line with no status is "Open"), the channel
 * filter, the search over order no / SKU / article / colour / size / channel / remarks, the sort (order date, then upload
 * time, newest first), "taken" = pieces on Fulfilled-Amazon lines per SKU, amzOf (snapshot stock less taken, floor 0, null when
 * the SKU is not in the snapshot), indiaOf (the ledger's `current`, rules-biz/fg-stock.ts, an exact port of fgiStock), and the
 * waterfall that sorts an open line into Amazon / India / neither. Quirk kept on purpose: a line of 0 pieces counts as
 * "Amazon can cover" (null || 0 >= 0), whether or not the SKU is listed.
 *
 * WHAT IS NOT IN THE REGISTERS: the Amazon figure comes from the replenishment snapshot (REPL rows: totalStock, else fba), which
 * is not an ERP register and is not held by this server. It is taken from an optional provider (`amazon`, rows in the page's
 * own order: Ridhi's first, then CPC's; the first row of a SKU wins, as in replRowMap). With no provider the answer says so
 * (amazonFrom: 'none'): the rows carry India and nothing about Amazon, and the tiles that need Amazon (Amazon can cover, India
 * can cover, neither) are null rather than guessed. `indiaCoversOpen` (open lines India alone could cover) is always given.
 * NOT served: the decision dialog, uploads, and anything that writes.
 *
 * Refused rather than guessed: a register that is not a list/record, more than MAX_LINES lines, an Amazon figure that is not a
 * number, and any failed or incomplete register read (never an older copy after a failed refresh). */

import type { RegistersCache } from '../registers-cache.ts';
import { fgStock } from '../rules-biz/fg-stock.ts';

type Obj = Record<string, any>;

/** The registers this read needs (what the parent adds to the registers cache). */
export const customerOrdersPaths: string[] = ['pt_cxOrders', 'pt_fgiLedger'];

export const MAX_LIMIT = 600;            // the page draws 600 rows
export const MAX_LINES = 200_000;        // more than this is not a customer-order list any more
const REFRESH_TIMEOUT_MS = 20_000;
const AMAZON_TIMEOUT_MS = 10_000;

export interface AmazonRow { sku?: unknown; totalStock?: unknown; fba?: unknown }
/** The replenishment snapshot's rows, Ridhi's then CPC's, or null when there is none. */
export type AmazonProvider = () => Promise<readonly AmazonRow[] | null>;

export interface CxQuery { status: string; channel: string; q: string; offset: number; limit: number }

/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkCxQuery(x: unknown): { q: CxQuery } | { error: string } {
  if (x != null && (typeof x !== 'object' || Array.isArray(x))) return { error: 'The question must be an object.' };
  const o = (x || {}) as Obj;
  const s = (k: string) => (o[k] == null ? '' : String(o[k]));
  for (const k of ['status', 'channel', 'q']) if (s(k).length > 200) return { error: `The ${k} filter is too long.` };
  const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { status: s('status'), channel: s('channel'), q: s('q').trim().toLowerCase(), offset, limit } };
}

/** core/gates.js obUC. */
const obUC = (s: unknown): string => String(s == null ? '' : s).trim().toUpperCase();

/** database-read.js ptList; a register that is neither empty, a list nor a record is refused (the page would list its characters). */
function ptList(raw: unknown, name: string): any[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(v => v != null);
  if (typeof raw !== 'object') throw new Error(`${name} cannot be read: expected a list of records`);
  const r = raw as Obj;
  return Object.keys(r).map(k => {
    const v = r[k];
    return (v && typeof v === 'object' && !Array.isArray(v)) ? Object.assign({ _key: k }, v) : { _key: k, value: v };
  });
}

/** replRowMap + cxAmz's `have`: SKU -> pieces Amazon holds (totalStock, else fba). First row of a SKU wins. */
export function amazonHave(rows: readonly AmazonRow[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const k = obUC(r.sku);
    if (!k || m.has(k)) continue;
    const have = Number(r.totalStock != null ? r.totalStock : r.fba) || 0;
    if (!Number.isFinite(have)) throw new Error(`the Amazon snapshot has a stock figure that is not a number (${k.slice(0, 60)})`);
    m.set(k, have);
  }
  return m;
}

export interface CxInputs { orders: unknown; ledger: unknown; amazon: ReadonlyMap<string, number> | null }

export interface CxRow {
  id: string; orderNo: string; orderDate: string; channel: string; sku: string; skuResolved: boolean | null;
  articleType: string; color: string; size: string; qty: number; status: string; routeRef: string; remarks: string;
  /** pieces at Amazon (null = SKU not in the snapshot); absent when no snapshot was given */
  amazon?: number | null;
  india: number;
}
export interface CxKpis {
  lines: number; open: number; fulfilled: number;
  /** open lines India alone could cover (always known) */
  indiaCoversOpen: number;
  /** the waterfall; null when there is no Amazon snapshot */
  fromAmz: number | null; fromIndia: number | null; nowhere: number | null;
}

const txt = (v: unknown): string => (v == null ? '' : String(v));

/** renderCx without the DOM. Throws a plain-words Error when a register cannot be read. */
export function buildCustomerOrders(inp: CxInputs, q: CxQuery) {
  const all = ptList(inp.orders, 'pt_cxOrders');
  if (all.length > MAX_LINES) throw new Error(`pt_cxOrders holds ${all.length} lines, more than the ${MAX_LINES} this read works on`);
  if (inp.ledger != null && typeof inp.ledger !== 'object') throw new Error('pt_fgiLedger cannot be read: expected a list of records');
  const L = (r: any): Obj => r as Obj;

  const channels = [...new Set(all.map(r => String(L(r).channel || '').trim()).filter(Boolean))].sort();
  const rows = all
    .filter(r => !q.status || (L(r).status || 'Open') === q.status)
    .filter(r => !q.channel || String(L(r).channel || '').trim() === q.channel)
    .filter(r => !q.q || [L(r).orderNo, L(r).sku, L(r).articleType, L(r).color, L(r).size, L(r).channel, L(r).remarks].join(' ').toLowerCase().includes(q.q))
    .sort((a, b) => String(L(b).orderDate || '').localeCompare(String(L(a).orderDate || ''))
      || String(L(b).uploadedAt || '').localeCompare(String(L(a).uploadedAt || '')));

  const open = all.filter(r => (L(r).status || 'Open') === 'Open');
  const count = (s: string) => all.filter(r => (L(r).status || 'Open') === s).length;
  const stock = fgStock(inp.ledger);
  const taken = new Map<string, number>();
  all.forEach(l => { if (l && L(l).status === 'Fulfilled-Amazon') { const k = obUC(L(l).sku); taken.set(k, (taken.get(k) || 0) + (parseInt(L(l).qty, 10) || 0)); } });
  const amzOf = (sku: unknown): number | null => {
    const have = inp.amazon!.get(obUC(sku)); if (have === undefined) return null;
    return Math.max(0, have - (taken.get(obUC(sku)) || 0));
  };
  const indiaOf = (sku: unknown): number => (stock.get(obUC(sku)) || { current: 0 }).current;

  let fromAmz = 0, fromIndia = 0, nowhere = 0, indiaCoversOpen = 0;
  open.forEach(r => {
    const q0 = parseInt(L(r).qty, 10) || 0;
    if (indiaOf(L(r).sku) >= q0) indiaCoversOpen++;
    if (!inp.amazon) return;
    if ((amzOf(L(r).sku) || 0) >= q0) fromAmz++;
    else if (indiaOf(L(r).sku) >= q0) fromIndia++;
    else nowhere++;
  });
  const kpis: CxKpis = { lines: all.length, open: open.length, fulfilled: count('Fulfilled-Amazon') + count('Fulfilled-India'), indiaCoversOpen,
    fromAmz: inp.amazon ? fromAmz : null, fromIndia: inp.amazon ? fromIndia : null, nowhere: inp.amazon ? nowhere : null };

  const out: CxRow[] = rows.slice(q.offset, q.offset + q.limit).map(r => {
    const o = L(r);
    const row: CxRow = { id: txt(o.id || o._key), orderNo: txt(o.orderNo), orderDate: txt(o.orderDate), channel: txt(o.channel), sku: txt(o.sku),
      skuResolved: typeof o.skuResolved === 'boolean' ? o.skuResolved : null, articleType: txt(o.articleType), color: txt(o.color), size: txt(o.size),
      qty: parseInt(o.qty, 10) || 0, status: txt(o.status || 'Open'), routeRef: txt(o.routeRef), remarks: txt(o.remarks), india: indiaOf(o.sku) };
    if (inp.amazon) row.amazon = amzOf(o.sku);
    return row;
  });
  for (const r of out) if (!Number.isFinite(r.india) || (r.amazon != null && !Number.isFinite(r.amazon)))
    throw new Error('a line has a stock figure that is not a number (' + r.sku.slice(0, 60) + '), so nothing is shown');
  return { kpis, channels, total: rows.length, rows: out };
}

export interface CxDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  /** the replenishment snapshot (optional, see the top of the file) */
  amazon?: AmazonProvider;
  now?: () => number;
  maxAgeMs?: number;
  refreshTimeoutMs?: number;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} took longer than ${Math.round(ms / 1000)} s`)), ms); });
  return Promise.race([p, limit]).finally(() => { if (t) clearTimeout(t); });
}

export class CustomerOrdersService {
  private d: CxDeps;
  private data: { orders: unknown; ledger: unknown; amazon: Map<string, number> | null } | null = null;
  private amazonError = '';
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: CxDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    const failed = await withTimeout(this.d.cache.refresh(), this.d.refreshTimeoutMs ?? REFRESH_TIMEOUT_MS, 'reading the registers');
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    const c = this.d.cache.data;
    // an Amazon snapshot that cannot be had never stops the screen: the Amazon figures are then left out, and the answer says why
    let amazon: Map<string, number> | null = null, amazonError = '';
    if (this.d.amazon) {
      try { const rows = await withTimeout(this.d.amazon(), AMAZON_TIMEOUT_MS, 'reading the Amazon snapshot'); amazon = rows ? amazonHave(rows) : null; if (!rows) amazonError = 'no Amazon snapshot yet'; }
      catch (e: any) { amazonError = String(e?.message || e).slice(0, 200); }
    }
    this.data = { orders: c.pt_cxOrders ?? null, ledger: c.pt_fgiLedger ?? null, amazon };
    this.amazonError = amazonError;
    this.at = (this.d.now || Date.now)();
  }

  /** The registers, read again when older than maxAgeMs (default 30 s). Two requests at once share one refresh.
   *  A failed refresh throws: an older copy is never served after it. */
  private async current() {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.data || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); this.data = null; })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.data) throw new Error('The customer orders are not ready: ' + (this.lastError || 'still reading'));
    return { data: this.data, at: this.at, amazonError: this.amazonError };
  }

  /** The customer-order lines and tiles. Never throws: a failure is { ok: false, error }. `_who` is accepted for the door's call shape. */
  async query(raw: unknown, _who?: string) {
    try {
      const chk = checkCxQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.current();
      const a = buildCustomerOrders(cur.data, q);
      return { ok: true as const, at: new Date(cur.at).toISOString(), amazonFrom: cur.data.amazon ? 'snapshot' as const : 'none' as const,
        amazonError: cur.amazonError || undefined, kpis: a.kpis, channels: a.channels, total: a.total, offset: q.offset, rows: a.rows };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
