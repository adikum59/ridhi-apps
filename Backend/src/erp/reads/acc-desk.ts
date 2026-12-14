/* ACCESSORIES SCREEN (key acc), ANSWERED BY THE SERVER. Read only.
 *
 * The page (Replenish-App/src/app/inventory/accessories.js, renderAcc) downloads the accessories master (pt_masters.accessories) and the
 * movement ledger (pt_accLedger) and works out in the browser: the stock balance of every item (the ledger's sum, never a stored number),
 * the re-order alert, the orphan codes (movements against a code nobody entered), who holds what (issued less returned) and the
 * seven KPI boxes. Here the server keeps those two registers (registers-cache) and works out the same three views:
 *   stock   one row per item / orphan code: in, out, balance, re-order level, movements, out with people
 *   who     one row per person and item: issued, returned, still with them
 *   ledger  the movements, newest first (date range applies to this view only, as on the page)
 * The maths is rules-biz/accessories-stock.ts (the page's own functions, ported as written and compared with them in the test).
 *
 * NOT the page's, written again and said plainly:
 *  - dates are read as India time (UTC+05:30), the zone the page is used in; the page uses the browser's;
 *  - sorting uses localeCompare of the server's locale, as the page uses the browser's;
 *  - the page draws at most 600 ledger rows; here offset/limit page through all of them (default 600, most 2000), with `total`;
 *  - a movement type that is a JavaScript built-in name (e.g. "constructor") makes the page compute NaN; here it is an unknown type (moves nothing).
 * Refused rather than guessed: a register that was not read, a register in a shape that is not a list of records, more rows than the limits
 * below, a figure that is not a finite number, an answer larger than MAX_ANSWER_CHARS. A failed refresh never answers with an older copy.
 * MONEY: no. Stock quantities only (the wiring still rights-checks the screen, as for every read). */

import type { RegistersCache } from '../registers-cache.ts';
import { accBalances, accCat, accCode, accKnown, accLow, accMove, accOutWith, accQty, accUnit, accWho, ACC_TYPES, NOBODY, type AccBalance, type AccHeld, type Row } from '../rules-biz/accessories-stock.ts';

/** The ERP registers this read needs. */
export const accDeskPaths: string[] = ['pt_accLedger', 'pt_masters'];

export const MAX_LIMIT = 2000;
export const DEFAULT_LIMIT = 600;
const MAX_LEDGER_ROWS = 300_000, MAX_ITEMS = 50_000, MAX_ANSWER_CHARS = 2_000_000, REFRESH_TIMEOUT_MS = 60_000, MAX_TEXT = 200;
const IST_MS = 5.5 * 3600_000;

export type AccView = 'stock' | 'who' | 'ledger';
export interface AccQuery { view: AccView; cat: string; q: string; d1: string; d2: string; offset: number; limit: number }

const RE_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkAccQuery(x: unknown): { q: AccQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Record<string, unknown>;
  const view = o.view == null || o.view === '' ? 'stock' : String(o.view).trim().toLowerCase();
  if (view !== 'stock' && view !== 'who' && view !== 'ledger') return { error: 'view must be "stock", "who" or "ledger".' };
  const text = (k: string, label: string): string | { error: string } => {
    const v = o[k] == null ? '' : o[k];
    if (typeof v !== 'string' && typeof v !== 'number') return { error: `${label} must be text.` };
    const s = String(v);
    return s.length > MAX_TEXT ? { error: `${label} is too long.` } : s;
  };
  const cat = text('cat', 'The kind'); if (typeof cat !== 'string') return cat;
  const q = text('q', 'The search'); if (typeof q !== 'string') return q;
  const day = (k: string): string | { error: string } => {
    const v = o[k] == null ? '' : String(o[k]).trim();
    if (v && (!RE_DAY.test(v) || Number.isNaN(Date.parse(v + 'T00:00:00Z')))) return { error: `${k} must look like 2026-11-05.` };
    return v;
  };
  const d1 = day('d1'); if (typeof d1 !== 'string') return d1;
  const d2 = day('d2'); if (typeof d2 !== 'string') return d2;
  const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? DEFAULT_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { view, cat: cat.trim(), q: q.trim().toLowerCase(), d1, d2, offset, limit } };
}

/* ---- the page's helpers (database-read.js), dates read in India time ---- */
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
const NO_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
/** ptDtMs, with the clock read as India time. 0 = unreadable. */
export function dtMs(s: unknown): number {
  if (!s) return 0;
  const m = String(s).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (m) return Date.UTC(+m[3]!, +m[2]! - 1, +m[1]!, +(m[4] || 0), +(m[5] || 0)) - IST_MS;
  const t = String(s);
  const d = new Date(NO_ZONE.test(t) ? t.replace(' ', 'T') + '+05:30' : t);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}
/** ptInRange: empty limits mean no limit; a row whose date cannot be read is OUT once a limit is set. */
export function inRange(when: unknown, d1: string, d2: string): boolean {
  if (!d1 && !d2) return true;
  const ms = dtMs(when);
  if (!ms) return false;
  if (d1 && ms < new Date(d1 + 'T00:00:00+05:30').getTime()) return false;
  if (d2 && ms > new Date(d2 + 'T23:59:59+05:30').getTime()) return false;
  return true;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export interface AccRegs { items: Row[]; ledger: Row[] }
/** The page's ACC.items / ACC.ledger from the raw registers. Throws a plain-words Error when a register cannot be read as a list. */
export function accRegisters(data: Record<string, unknown>): AccRegs {
  if (data.pt_accLedger === undefined) throw new Error('the accessories ledger (pt_accLedger) was not read');
  if (data.pt_masters === undefined) throw new Error('the masters (pt_masters) were not read');
  const masters = data.pt_masters;
  if (masters != null && (typeof masters !== 'object' || Array.isArray(masters))) throw new Error('pt_masters is not a record of masters');
  const ledger = ptList(data.pt_accLedger), items = ptList((masters as Row | null)?.accessories);
  if (ledger.length > MAX_LEDGER_ROWS) throw new Error(`the accessories ledger has ${ledger.length} rows, more than the ${MAX_LEDGER_ROWS} this read works on`);
  if (items.length > MAX_ITEMS) throw new Error(`the accessories master has ${items.length} items, more than the ${MAX_ITEMS} this read works on`);
  return { items, ledger };
}

/** The answer for one question from plain registers (renderAcc without the DOM). Throws a plain-words Error when a figure is broken. */
export function buildAccDesk(regs: AccRegs, q: AccQuery) {
  const { items, ledger } = regs;
  const itemOf = (code: unknown): Row | undefined => items.find(x => accCode(x.code) === accCode(code));
  const inCat = (code: unknown): boolean => !q.cat || accCat(itemOf(code)) === q.cat;
  const cats = [...new Set(items.map(accCat))].sort();
  const bal = accBalances(items, ledger).filter(b => inCat(b.code));
  const low = bal.filter(b => !b.orphan && b.qty <= accLow(b));
  const out = accOutWith(items, ledger).filter(e => inCat(e.code));
  const held = out.filter(e => e.held > 0);
  const heldTotal = held.reduce((t, e) => t + e.held, 0), inStock = bal.reduce((s, b) => s + b.qty, 0);
  if (!finite(heldTotal) || !finite(inStock)) throw new Error('a stock total is not a number, so nothing is shown');
  const kpis = { items: items.length, movements: ledger.length, inStock, lowCount: low.length, orphanCount: bal.filter(b => b.orphan).length,
    outWithPeople: heldTotal, peopleHolding: new Set(held.map(e => e.who.toLowerCase())).size };

  let rows: Record<string, unknown>[];
  if (q.view === 'stock') {
    rows = bal.filter(b => !q.q || [b.code, b.name].join(' ').toLowerCase().includes(q.q)).map((b: AccBalance) => {
      const it = itemOf(b.code);
      const heldHere = out.filter(e => accCode(e.code) === accCode(b.code) && e.held > 0).reduce((t, e) => t + e.held, 0);
      if (![b.inQty, b.outQty, b.qty, heldHere].every(finite)) throw new Error('a stock figure is not a number (' + String(b.code).slice(0, 60) + '), so nothing is shown');
      return { code: b.code, name: b.name, kind: accCat(it), unit: accUnit(it), inQty: b.inQty, outQty: b.outQty, balance: b.qty,
        reorderAt: b.orphan ? null : accLow(b), low: !b.orphan && b.qty <= accLow(b), orphan: !!b.orphan, movements: b.n, outWithPeople: heldHere };
    });
  } else if (q.view === 'who') {
    rows = out.filter(e => !q.q || [e.who, e.code, e.name].join(' ').toLowerCase().includes(q.q)).map((e: AccHeld) => {
      if (![e.out, e.back, e.held].every(finite)) throw new Error('a held figure is not a number (' + e.who.slice(0, 60) + '), so nothing is shown');
      return { who: e.who, code: e.code, name: e.name, kind: e.cat, unit: e.unit, returnable: e.returnable, issued: e.out, returned: e.back,
        held: e.held, movements: e.n, last: e.last, canTakeBack: e.held > 0 && e.who !== NOBODY };
    });
  } else {
    const [d1, d2] = [q.d1, q.d2];
    const list = ledger.filter(r => inCat(r.itemCode)).filter(r => inRange(r && r.date, d1, d2))
      .filter(r => !q.q || [r.itemCode, r.ref, r.remarks, r.issuedTo].join(' ').toLowerCase().includes(q.q))
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b._id || '').localeCompare(String(a._id || '')));
    rows = list.map(r => {
      const m = accMove(r), qty = accQty(r);
      if (!finite(m) || !finite(qty)) throw new Error('a movement quantity is not a number, so nothing is shown');
      const who = accWho(r);
      return { id: r._id ?? r._key ?? null, date: String(r.date ?? ''), txnType: r.txnType ?? '', known: accKnown(r.txnType), auto: !!r.auto,
        itemCode: r.itemCode ?? '', qty, effect: m, who, nobodyNamed: !who && (r.txnType === 'OUT' || r.txnType === 'RETURN'),
        ref: r.ref ?? '', remarks: r.remarks ?? '', createdBy: String(r.createdBy || '').split('@')[0] };
    });
  }
  return { categories: cats, kpis, total: rows.length, rows, noMaster: items.length === 0 };
}

export interface AccDeskDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  now?: () => number;
  maxAgeMs?: number;
  refreshTimeoutMs?: number;
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> => {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error('timed out')), ms); })]).finally(() => clearTimeout(t));
};

export class AccDeskService {
  private d: AccDeskDeps;
  private regs: AccRegs | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: AccDeskDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    const failed = await withTimeout(this.d.cache.refresh(), this.d.refreshTimeoutMs ?? REFRESH_TIMEOUT_MS);
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.regs = accRegisters({ ...this.d.cache.data });
    this.at = (this.d.now || Date.now)();
  }

  /** The registers, read again when older than maxAgeMs (default 30 s). Two requests at once share one refresh. A failed refresh throws:
   *  an older copy is never served. */
  private async current(): Promise<{ regs: AccRegs; at: number }> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.regs || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); this.regs = null; })
        .finally(() => { this.running = null; });
      await this.running;
      if (this.lastError) throw new Error('The accessories could not be worked out because the registers could not be read just now (' + this.lastError + '). Try again in a minute.');
    }
    if (!this.regs) throw new Error('The accessories are not ready yet: ' + (this.lastError || 'still reading'));
    return { regs: this.regs, at: this.at };
  }

  /** `_who` = the signed-in email (the door passes it; the wiring does the rights check). Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown, _who?: string) {
    try {
      const chk = checkAccQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.current();
      const a = buildAccDesk(cur.regs, q);
      const out = { ok: true as const, view: q.view, at: new Date(cur.at).toISOString(), categories: a.categories, kpis: a.kpis, noMaster: a.noMaster,
        total: a.total, offset: q.offset, rows: a.rows.slice(q.offset, q.offset + q.limit) };
      if (JSON.stringify(out).length > MAX_ANSWER_CHARS) return { ok: false as const, error: 'The answer is too large; narrow it with a search or a smaller limit.' };
      return out;
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}

export { ACC_TYPES };
