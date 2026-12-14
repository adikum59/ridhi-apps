/* THE STORE SHELF (screen key fab: Store Desk, printed cloth in metres and printed pieces), ANSWERED BY THE SERVER. Read only.
 *
 * The page (Replenish-App/src/app/inventory/store.js renderStoreHand, with fabric-flow.js renderFab sending the Fabric tab there) takes the
 * store book (pt_storeLedger) and works out every item's shelf: IN Stock, Received, Issued, Returned, the KPI boxes and the quick-filter
 * counts. Here the server keeps the store book (registers-cache) and works out the same list, with the page's own functions ported in
 * rules-biz/store-shelf.ts (compared with the page's code in the test).
 *
 * WHAT THE SERVER CAN AND CANNOT DO ALONE (the page's stMoves = typed rows + stFlowMoves):
 *  - typed rows (opening, in, out, return, correction) and the waste a cutting sent back to Printed Fabric: worked out here, from pt_storeLedger;
 *  - the production flow's own moves (printer receipts on challans, pieces issued to karigars, PPC plans, cutting entries) need the vendor
 *    orders, PPC plans, master rows and cutting consumption rules - page code that is not ported. They are taken as an INPUT, `flowMoves`,
 *    in the page's move shape (the provider the wiring passes, e.g. from the production-flow read). Without it the answer is REFUSED
 *    ("the shelf would not be the screen's") unless the caller asks for { typedOnly: true }, which answers typed + waste only and says so
 *    (`flowIncluded: false`).
 *  - the "No open order" quick filter and its KPI need the order book and are not served (the pick is refused, the KPI is absent).
 * The other fabric views of the same tab (ledger balances, greige to RFD, lots, flow) are switched off on the live page (ST_MANUAL_ONLY forces
 * the store view) and are not served here.
 *
 * NOT the page's, written again and said plainly: dates read as India time; localeCompare of the server's locale; the page draws every
 * item, here offset/limit page through them (default 600, most 2000); a date text whose day cannot be told for certain falls back to its
 * first 10 characters and is counted in `dateGuesses` (it only affects the date filter / display, never a quantity).
 * Refused rather than guessed: a register not read or not a list, more rows than the limits, a figure that is not a finite number, an
 * answer that is too large. A failed refresh never answers with an older copy.
 * MONEY: no. Stock quantities only (the wiring still rights-checks the screen). */

import type { RegistersCache } from '../registers-cache.ts';
import { ptIsoDate } from './rfd-cover-feed.ts';
import { allMoves, stAllRow, stBalances, stName, stPickHas, sumTenth, ST_PICKS, type Balance, type Move, type Row } from '../rules-biz/store-shelf.ts';

/** The ERP registers this read needs. */
export const storeShelfPaths: string[] = ['pt_storeLedger'];

export const MAX_LIMIT = 2000;
export const DEFAULT_LIMIT = 600;
const MAX_STORE_ROWS = 300_000, MAX_FLOW_MOVES = 300_000, MAX_ANSWER_CHARS = 2_000_000, REFRESH_TIMEOUT_MS = 60_000, MAX_TEXT = 200;

export type ShelfPick = 'all' | 'm' | 'pcs' | 'neg' | 'ret';
export interface ShelfQuery { pick: ShelfPick; q: string; d1: string; d2: string; offset: number; limit: number; typedOnly: boolean }

const RE_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkShelfQuery(x: unknown): { q: ShelfQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Record<string, unknown>;
  const pick = o.pick == null || o.pick === '' ? 'all' : String(o.pick).trim().toLowerCase();
  if (pick === 'noord') return { error: 'The "No open order" filter needs the order book and is not served by the server yet.' };
  if (!ST_PICKS.some(p => p[0] === pick)) return { error: 'pick must be "all", "m", "pcs", "neg" or "ret".' };
  const qv = o.q == null ? '' : o.q;
  if (typeof qv !== 'string' && typeof qv !== 'number') return { error: 'The search must be text.' };
  if (String(qv).length > MAX_TEXT) return { error: 'The search is too long.' };
  const day = (k: string): string | { error: string } => {
    const v = o[k] == null ? '' : String(o[k]).trim();
    if (v && (!RE_DAY.test(v) || Number.isNaN(Date.parse(v + 'T00:00:00Z')))) return { error: `${k} must look like 2026-11-05.` };
    return v;
  };
  const d1 = day('d1'); if (typeof d1 !== 'string') return d1;
  const d2 = day('d2'); if (typeof d2 !== 'string') return d2;
  if (o.typedOnly != null && typeof o.typedOnly !== 'boolean') return { error: 'typedOnly must be true or false.' };
  const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? DEFAULT_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { pick: pick as ShelfPick, q: String(qv).trim().toLowerCase(), d1, d2, offset, limit, typedOnly: o.typedOnly === true } };
}

/** ptList: an array without its nulls; a keyed object as a list of its values (with _key). Anything else is not a list. */
export function ptList(raw: unknown): Row[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(v => v != null) as Row[];
  if (typeof raw !== 'object') throw new Error('a register is not a list of records');
  const o = raw as Record<string, unknown>;
  return Object.keys(o).map(k => {
    const v = o[k];
    return (v && typeof v === 'object' && !Array.isArray(v)) ? Object.assign({ _key: k }, v) : { _key: k, value: v };
  });
}

/** The store book as the page's STORE.rows. */
export function storeRegisters(data: Record<string, unknown>): Row[] {
  if (data.pt_storeLedger === undefined) throw new Error('the store book (pt_storeLedger) was not read');
  const rows = ptList(data.pt_storeLedger);
  if (rows.length > MAX_STORE_ROWS) throw new Error(`the store book has ${rows.length} rows, more than the ${MAX_STORE_ROWS} this read works on`);
  return rows;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const STR = (v: unknown) => typeof v === 'string';

/** A flow move given by the wiring, checked: refuses a move the shelf maths could not trust. */
export function checkFlowMoves(list: unknown): Move[] {
  if (!Array.isArray(list)) throw new Error('the production flow gave no list of store moves');
  if (list.length > MAX_FLOW_MOVES) throw new Error(`the production flow gave ${list.length} store moves, more than the ${MAX_FLOW_MOVES} this read works on`);
  list.forEach((m, i) => {
    if (!m || typeof m !== 'object' || (m.unit !== 'm' && m.unit !== 'pcs') || !finite(m.qty) || !STR(m.src) || !STR(m.id) || !STR(m.at))
      throw new Error(`store move ${i + 1} from the production flow is not in the page's shape (src, id, unit m/pcs, qty, at)`);
  });
  return list as Move[];
}

export interface ShelfInput { rows: readonly Row[]; flow: readonly Move[] | null }

/** The answer for one question (renderStoreHand without the DOM). Throws a plain-words Error when a figure is broken. */
export function buildShelf(inp: ShelfInput, q: ShelfQuery) {
  let dateGuesses = 0;
  const day = (at: unknown): string => {
    try { return ptIsoDate(at) || String(at || '').slice(0, 10); } catch { dateGuesses++; return String(at || '').slice(0, 10); }
  };
  const moves = allMoves(inp.rows, inp.flow || [], day).filter(mv => (!q.q || [stName(mv), mv.what, mv.remark, mv.who].join(' ').toLowerCase().includes(q.q))
    && (!q.d1 || String(mv.date || '') >= q.d1) && (!q.d2 || String(mv.date || '') <= q.d2));
  const all = stBalances(moves).slice().sort((a, b) => (a.unit === b.unit ? 0 : a.unit === 'm' ? -1 : 1) || String(a.name).localeCompare(String(b.name)));
  const bal = all.filter(b => stPickHas(b, q.pick));
  const met = all.filter(b => b.unit === 'm'), pcs = all.filter(b => b.unit === 'pcs');
  const kpis = { clothInStockM: sumTenth(met, 'qty'), clothItems: met.length, piecesInStock: sumTenth(pcs, 'qty'), pieceSkus: pcs.length,
    returnedM: sumTenth(met, 'returned'), returnedPcs: sumTenth(pcs, 'returned'), entries: moves.length };
  if (![kpis.clothInStockM, kpis.piecesInStock, kpis.returnedM, kpis.returnedPcs].every(finite)) throw new Error('a store total is not a number, so nothing is shown');
  const picks = Object.fromEntries(ST_PICKS.map(p => [p[0], all.filter(b => stPickHas(b, p[0])).length]));
  const rows = bal.map((b: Balance) => {
    const r = stAllRow(b), out = b.outQty - b.returned;
    if (![r.inStock, r.received, r.issued, r.returned].every(finite)) throw new Error('a shelf figure is not a number (' + b.name.slice(0, 60) + '), so nothing is shown');
    return { ...r, entries: b.n, below: r.inStock < 0, planOut: b.planOut || 0, cutOut: b.cutOut,
      typedOut: Math.max(0, out - (b.planOut || 0) - b.cutOut), typedIn: Math.max(0, b.inQty - (b.fromPrinter || 0)), fromPrinter: b.fromPrinter };
  });
  return { kpis, picks, total: rows.length, rows, dateGuesses };
}

export interface StoreShelfDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  /** The production flow's store moves in the page's shape (printer receipts, karigar issues, PPC plans, cutting). Optional. */
  flowMoves?: () => Promise<readonly Move[]>;
  now?: () => number;
  maxAgeMs?: number;
  refreshTimeoutMs?: number;
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> => {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error('timed out')), ms); })]).finally(() => clearTimeout(t));
};

export class StoreShelfService {
  private d: StoreShelfDeps;
  private rows: Row[] | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: StoreShelfDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    const failed = await withTimeout(this.d.cache.refresh(), this.d.refreshTimeoutMs ?? REFRESH_TIMEOUT_MS);
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.rows = storeRegisters({ ...this.d.cache.data });
    this.at = (this.d.now || Date.now)();
  }

  private async current(): Promise<{ rows: Row[]; at: number }> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.rows || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); this.rows = null; })
        .finally(() => { this.running = null; });
      await this.running;
      if (this.lastError) throw new Error('The store could not be worked out because the registers could not be read just now (' + this.lastError + '). Try again in a minute.');
    }
    if (!this.rows) throw new Error('The store is not ready yet: ' + (this.lastError || 'still reading'));
    return { rows: this.rows, at: this.at };
  }

  /** `_who` = the signed-in email (the door passes it; the wiring does the rights check). Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown, _who?: string) {
    try {
      const chk = checkShelfQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      let flow: Move[] | null = null;
      if (this.d.flowMoves) {
        try { flow = checkFlowMoves(await withTimeout(this.d.flowMoves(), REFRESH_TIMEOUT_MS)); }
        catch (e: any) { return { ok: false as const, error: 'The production flow\'s store moves could not be had just now (' + String(e?.message || e).slice(0, 160) + '), so the shelf would not match the screen.' }; }
      } else if (!q.typedOnly) {
        return { ok: false as const, error: 'The shelf needs the production flow\'s store moves (printer receipts, karigar issues, PPC plans, cutting) and the server has no source for them yet; ask with typedOnly: true for what was typed by hand only.' };
      }
      const cur = await this.current();
      const a = buildShelf({ rows: cur.rows, flow }, q);
      const out = { ok: true as const, at: new Date(cur.at).toISOString(), flowIncluded: flow !== null, pick: q.pick, kpis: a.kpis, picks: a.picks,
        dateGuesses: a.dateGuesses, total: a.total, offset: q.offset, rows: a.rows.slice(q.offset, q.offset + q.limit) };
      if (JSON.stringify(out).length > MAX_ANSWER_CHARS) return { ok: false as const, error: 'The answer is too large; narrow it with a search or a smaller limit.' };
      return out;
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
