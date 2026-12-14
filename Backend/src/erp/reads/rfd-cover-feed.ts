/* DEMAND: RFD FABRIC OUT, THE TWO FEEDS (read only). Pure ports of what the Production-flow page takes, for rfd-cover.ts's RfdCoverService:
 *
 *   stockFromRegisters(data)  the StockFeed: GD.rfdShelf / GD.rfdOpened (Replenish-App flow/greige-desk.js: fabFlowRows, fabLineOf,
 *                             fabRfdOfGreige, gdRfdShelf, gdRfdOpened), the old fabric ledger's RFD figures (inventory/fabric.js FAB_SIGN,
 *                             fabState, fabKnown; vendors/rfd/rfd-stock-auto.js fabAutoRows, fabRfdStart, fabAll, fabMove; vendors/greige/
 *                             fabric-flow.js fabStockOf; flow/flow-demand.js flowLedgerStart, flowLedgerAfter). Same sums in the same order.
 *   linesFromRegisters(data)  NOT PORTED. The flow lines { r, s } (flowRows -> flowState) lean on the order book (ordLines), the vendor, QC and
 *                             Finished-Goods indexes, the print orders, challan index, scrap rules, the printed store ... about two dozen
 *                             page files. A copy would be a guess, so it refuses in words. The lines come from the page's own code, run by
 *                             reads/flow.ts (FlowReadService.current()): pass it as opts.flowLines to rfdCoverProviders.
 *
 * Registers needed (add to the cache): pt_gdTest, pt_fabInvLedger, pt_rfdDecisions (plus rfd-cover.ts's own pt_flowChallans, pt_flowDemand).
 *
 * WHEN THE STOCK IS "NOT KNOWN" (deskRead false, with the reason in `note`; the cover then says so and never shows 0 / short):
 *   - a register was not read (undefined), or the Greige Desk register is empty / not a desk record (the page would seed or refuse it);
 *   - a date is in a form whose day depends on the computer's time zone (the page runs in India; only forms that read the same on any
 *     computer, or that can be read as Indian time with certainty, are taken: dd/mm/yyyy[ hh:mm], yyyy-mm-dd, ISO with Z or an offset,
 *     ISO without zone as Indian time). Anything else is refused, never guessed.
 *
 * KNOWN DIFFERENCES FROM THE PAGE (said, not hidden):
 *   - "desk was read": the page needs the Greige Desk loaded on that PC (GD.state() 'ok'); here it means pt_gdTest was read and is a desk.
 *   - the greige/RFD name pairs: the page uses the desk's in-memory pairs, which are the Master Data's once the desk was opened on that PC
 *     (gdLinkMasters) and the stored copy before. Here the stored pairs (pt_gdTest.mst) are used.
 *   - the order records are taken in the register's own key order; the page gets Firebase's key order. Metres are summed in that order.
 *   - a row whose type is nonsense like "constructor" is not treated the way the page's plain-object lookups would.
 * Never throws: a failure is { deskRead: false, note }. */

import type { RegistersCache } from '../registers-cache.ts';
import type { StockFeed } from './rfd-cover.ts';

/** The registers the stock feed reads (rfd-cover.ts's rfdCoverPaths holds them too). */
export const rfdFeedPaths: string[] = ['pt_gdTest', 'pt_fabInvLedger', 'pt_rfdDecisions'];

class NotExact extends Error {}
type Row = Record<string, any>;
const isObj = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
const dict = <T,>(): Record<string, T> => Object.create(null);
const keyOf = (v: unknown): string => String(v || '').trim().toUpperCase();
const asRow = (x: unknown): Row => (isObj(x) ? x : {});

/* ---- dates (ptIsoDate, as the page reads them in India) ---- */
const IST = 330 * 60000;
const RE_SLASH = /(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/;
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const RE_LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?$/;

/** ptIsoDate: the Indian calendar day of a record's date, '' when it cannot be read. Throws NotExact for a form that cannot be read with certainty. */
export function ptIsoDate(v: unknown): string {
  if (!v) return '';
  const s = String(v);
  let ms: number;
  const m = RE_SLASH.exec(s);
  if (m) ms = Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0)) - IST;       // day first, the clock as written
  else if (RE_DATE.test(s) || RE_ZONED.test(s)) ms = new Date(s).getTime();
  else if (RE_LOCAL.test(s)) ms = new Date(s + '+05:30').getTime();                    // no zone written: the page's own, Indian time
  else throw new NotExact(`a date ("${s.slice(0, 40)}") is in a form whose day cannot be told for certain`);
  if (!ms) return '';
  return new Date(ms + IST).toISOString().slice(0, 10);
}

/* ---- ptList: a register as a list of records ---- */
function ptList(raw: unknown): Row[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(v => v != null).map(asRow);
  if (typeof raw !== 'object') throw new NotExact('a register is not a list of records');
  return Object.keys(raw as object).map(k => asRow((raw as any)[k]));
}
/** gdFromStore's list(): the values of a keyed object (or array), blanks dropped. */
function deskList(o: unknown): Row[] {
  if (!o) return [];
  if (typeof o !== 'object') throw new NotExact('the Greige Desk register has a list in a shape this read does not know');
  return Object.keys(o as object).map(k => (o as any)[k]).filter(Boolean).map(asRow);
}

/* ---- the Greige Desk's own figures (greige-desk.js, inside GD) ---- */
const GD_TXN_STATE = new Map<string, string>([['RECEIVE_GREIGE', 'GREIGE'], ['ISSUE_TO_RFD', 'GREIGE'], ['RECEIVE_RFD', 'RFD'],
  ['OPENING_RFD', 'RFD'], ['PURCHASE_RFD', 'RFD'], ['ISSUE_TO_CUTTING', 'RFD'], ['CUT_TO_PRINTER', 'RFD']]);
const gdState = (r: Row): string => String((GD_TXN_STATE.get(String(r.txnType)) || r.state) || 'PRINTED').trim().toUpperCase();
const gdCounts = (r: Row): boolean => !(r.approval && r.approval.status !== 'approved');
const gdQty = (r: Row): number => parseFloat(String(r.qty)) || 0;

/** fabRfdOfGreige over the desk's pairs: the FIRST active pair with that greige name (its rfd may be blank, then ''). */
function pairOf(mst: Row[]): (greige: unknown) => string {
  const first = new Map<string, string>();
  for (const x of mst) {
    if (x.active === false) continue;
    const g = String(x.greige || '').trim().toLowerCase();
    if (!first.has(g)) first.set(g, String(x.rfd || '').trim());
  }
  return greige => first.get(String(greige || '').trim().toLowerCase()) ?? '';
}

interface Shelf { open: number; buy: number; rfdIn: number; out: number; dmg: number }
/** gdRfdShelf for every fabric: Math.max(0, fabFlowRows' rfdLeft), under the RFD name a greige name becomes. */
function deskShelves(rows: Row[], rfdOfGreige: (g: unknown) => string): Record<string, number> {
  const by = dict<Shelf>();
  for (const r of rows) {
    if (!gdCounts(r)) continue;
    const f = String(r.fabricType || '').trim();
    const n = rfdOfGreige(f) || f; if (!n) continue;
    const k = n.toUpperCase();
    const g = by[k] || (by[k] = { open: 0, buy: 0, rfdIn: 0, out: 0, dmg: 0 });
    const q = gdQty(r);
    if (r.txnType === 'RECEIVE_RFD') g.rfdIn += q;
    else if (r.txnType === 'OPENING_RFD') g.open += q;
    else if (r.txnType === 'PURCHASE_RFD') g.buy += q;
    else if (r.txnType === 'ISSUE_TO_CUTTING') g.out += q;
    else if (r.txnType === 'DAMAGE') { if (gdState(r) !== 'GREIGE') g.dmg += q; }
  }
  const out = dict<number>();
  for (const k of Object.keys(by)) { const g = by[k]; out[k] = Math.max(0, g.open + g.buy + g.rfdIn - g.out - g.dmg); }
  return out;
}

/** gdRfdOpened for every fabric: the newest OPENING_RFD day (dd-mm-yyyy turned round, first 10 characters, compared as text). */
function deskOpened(rows: Row[]): Record<string, string> {
  const out = dict<string>();
  for (const r of rows) {
    if (r.txnType !== 'OPENING_RFD') continue;
    const k = keyOf(r.fabricType);
    let x = String(r.date || '');
    const m = x.match(/^(\d{2})-(\d{2})-(\d{4})/); if (m) x = m[3] + '-' + m[2] + '-' + m[1];
    x = x.slice(0, 10);
    if (x > (out[k] || '')) out[k] = x;
  }
  return out;
}

/* ---- the old fabric ledger (inventory/fabric.js and rfd-stock-auto.js, at page level) ---- */
const FAB_SIGN = new Map<string, number>([['OPENING', 1], ['RECEIVE_WHITE', 1], ['RECEIVE_PRINTED', 1], ['RECEIVE_FROM_FABRICATOR', 1],
  ['SEND_TO_PRINTER', -1], ['ISSUE_TO_CUTTING', -1], ['ISSUE_TO_STITCHERS', -1], ['SEND_TO_FABRICATOR', -1], ['CUT_WHITE', 0], ['ADJUST', 1],
  ['RECEIVE_GREIGE', 1], ['ISSUE_TO_RFD', -1], ['RECEIVE_RFD', 1], ['OPENING_RFD', 1], ['PURCHASE_RFD', 1], ['RFD_TO_PRINTER', -1]]);
const FAB_TXN_STATE = new Map<string, string>([['RECEIVE_GREIGE', 'GREIGE'], ['ISSUE_TO_RFD', 'GREIGE'], ['RECEIVE_RFD', 'RFD'],
  ['OPENING_RFD', 'RFD'], ['PURCHASE_RFD', 'RFD'], ['RFD_TO_PRINTER', 'RFD']]);
const fabState = (r: Row): string => String((FAB_TXN_STATE.get(String(r.txnType)) || r.state) || 'PRINTED').trim().toUpperCase();
const fabKnown = (r: Row): boolean => FAB_SIGN.has(String(r.txnType));
const fabQty = (r: Row): number => { const n = parseFloat(String(r.qty)); return Number.isFinite(n) ? n : 0; };
const fabMove = (r: Row): number => fabQty(r) * (FAB_SIGN.get(String(r.txnType)) ?? 0);

/** fabRfdStart: per fabric and overall, the earliest createdAt (raw text) of an OPENING_RFD row. */
function fabRfdStart(ledger: Row[]): { by: Map<string, string>; first: string } {
  const by = new Map<string, string>(); let first = '';
  for (const r of ledger) {
    if (r.txnType !== 'OPENING_RFD') continue;
    const t = String(r.createdAt || ''); if (!t) continue;
    const k = keyOf(r.fabricType), was = by.get(k);
    if (!was || t < was) by.set(k, t);
    if (!first || t < first) first = t;
  }
  return { by, first };
}

/** fabAutoRows: the RFD office's hand-overs in metres, as ledger rows (RFD_TO_PRINTER, minus), only after the opening count. */
function fabAutoRows(ledger: Row[], decisions: unknown): Row[] {
  const st = fabRfdStart(ledger), out: Row[] = [];
  if (!st.first) return out;
  const since = (fab: unknown) => st.by.get(keyOf(fab)) || st.first;
  const dec = decisions || {};
  if (typeof dec !== 'object') return out;
  for (const rid of Object.keys(dec)) {
    const d = (dec as any)[rid];
    if (!isObj(d) || d.unit === 'pcs' || !String(d.fabric || '').trim()) continue;
    const sends: unknown[] = (Array.isArray(d.sends) ? d.sends : isObj(d.sends) ? Object.values(d.sends) : []).filter(Boolean);
    for (const x of sends) {
      if (!isObj(x)) continue;
      const at = String(x.at || ''), q = parseFloat(String(x.qty)) || 0;
      if (!(q > 0) || !at || at <= since(d.fabric)) continue;
      out.push({ txnType: 'RFD_TO_PRINTER', date: ptIsoDate(at) || at.slice(0, 10), createdAt: at, fabricType: String(d.fabric).trim(), state: 'RFD', qty: q });
    }
  }
  return out;
}

/* ---- the stock feed ---- */
export function stockFromRegisters(data: Record<string, unknown>): StockFeed {
  const no = (note: string): StockFeed => ({ deskRead: false, note });
  try {
    if (!isObj(data)) return no('The registers were not given, so the RFD stock is not known.');
    const gd = data.pt_gdTest;
    if (gd === undefined) return no('The Greige Desk register (pt_gdTest) was not read, so the RFD stock is not known.');
    if (!isObj(gd)) return no(gd == null ? 'The Greige Desk register is empty, so the RFD stock is not known.' : 'The Greige Desk register is not a desk record, so the RFD stock is not known.');
    if (data.pt_fabInvLedger === undefined) return no('The old fabric ledger (pt_fabInvLedger) was not read, so the RFD stock is not known.');
    if (data.pt_rfdDecisions === undefined) return no('The RFD office register (pt_rfdDecisions) was not read, so the RFD stock is not known.');

    const deskRows = deskList(gd.fab);
    const mst = Array.isArray(gd.mst) ? gd.mst.filter(Boolean).map(asRow) : deskList(gd.mst);
    const deskShelf = deskShelves(deskRows, pairOf(mst));
    const openedDay = deskOpened(deskRows);

    const ledger = ptList(data.pt_fabInvLedger);
    const all = ledger.concat(fabAutoRows(ledger, data.pt_rfdDecisions));
    const ledgerRfd = dict<number>(), ledgerMoves = dict<{ date: string; metres: number }[]>();
    for (const r of all) {
      if (fabState(r) !== 'RFD') continue;
      const k = keyOf(r.fabricType), known = fabKnown(r);
      ledgerRfd[k] = (ledgerRfd[k] ?? 0) + (known ? fabMove(r) : 0);                  // fabStockOf(name, 'RFD')
      if (known) (ledgerMoves[k] || (ledgerMoves[k] = [])).push({ date: String(ptIsoDate(r.createdAt || r.date) || ''), metres: fabMove(r) });   // flowLedgerAfter
    }
    const st = fabRfdStart(ledger), ledgerStartDay = dict<string>();
    for (const [k, t] of st.by) ledgerStartDay[k] = String(ptIsoDate(t) || '');         // flowLedgerStart
    return { deskRead: true, deskShelf, openedDay, ledgerMoves, ledgerRfd, ledgerStartDay, ledgerFirstDay: String(ptIsoDate(st.first) || '') };
  } catch (e: any) {
    return no(`The RFD stock could not be worked out exactly (${String(e?.message || e).slice(0, 160)}), so it is not known.`);
  }
}

/** NOT PORTED (see the top of this file): says so, never guesses. */
export function linesFromRegisters(_data: Record<string, unknown>): never {
  throw new Error('The order lines are not worked out from registers alone on the server: flowRows needs the order book, vendor, QC and Finished Goods indexes (about two dozen page files). Pass the production flow read (FlowReadService.current) as flowLines.');
}

export interface RfdCoverProviders { lines: () => Promise<unknown>; stock: () => Promise<StockFeed> }

/** The two providers for RfdCoverService's constructor. flowLines: the flow lines (reads/flow.ts: () => flow.current(), whose .rows the service takes). */
export function rfdCoverProviders(cache: Pick<RegistersCache, 'data'>, opts: { flowLines?: () => Promise<unknown> } = {}): RfdCoverProviders {
  const data = () => ((cache.data || {}) as Record<string, unknown>);
  return {
    lines: typeof opts.flowLines === 'function' ? opts.flowLines : async () => linesFromRegisters(data()),
    stock: async () => stockFromRegisters(data()),
  };
}
