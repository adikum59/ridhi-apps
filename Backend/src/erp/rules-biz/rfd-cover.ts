/**
 * RFD COVER — how much ready-for-dyeing/printing (RFD) cloth covers the open order lines.
 *
 * A pure copy of the page rule flowRfdCover (Replenish-App/src/app/flow/flow-demand.js) and its helpers:
 * flowRfdStock, flowRfdChallanOut/Moves, flowLedgerAfter, flowClothOrder, flowFabOwed, flowToPrint, flowRemFrac.
 * Same rounding, same order, same edge cases. Nothing here reads or writes a database: the caller hands in the records.
 * The answer is never stored; it is worked out again from the records each time.
 */

export const R2 = (n: unknown): number => Math.round((+(n as number) || 0) * 100) / 100;
export const fabKey = (n: unknown): string => String(n ?? '').trim().toUpperCase();
const num = (n: unknown): number => { const v = +(n as number); return Number.isFinite(v) ? v : 0; };
const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
const list = <T>(x: unknown): T[] => (Array.isArray(x) ? x as T[] : isObj(x) ? Object.values(x) as T[] : []);

/* ---------------- A. STOCK OF ONE FABRIC ---------------- */

export interface ChallanLine { fabric?: string; metres?: number }
export interface Challan {
  no?: string; date?: string; at?: string; cancelled?: boolean; standing?: boolean; fromCut?: boolean; fromPrinterStock?: boolean; recordOnly?: boolean; deduct?: boolean;
  lines?: ChallanLine[];
  moved?: Record<string, { fabric?: string; settles?: Record<string, { how?: string; as?: string; metres?: number }> }>;
}
export interface ChallanMove { no: string; date: string; metres: number }

const IST_MS = 330 * 60_000;

/**
 * The India (IST) calendar day 'YYYY-MM-DD' of a saved time stamp, or '' when it cannot be read. The page's ptIsoDate does
 * this in the browser's own time zone (IST at the office). Accepts an ISO time ('2026-11-05T18:40:00.000Z'; one with no zone
 * is read as IST), a plain 'YYYY-MM-DD', or the older 'dd/mm/yyyy[, hh:mm]'. A number is read as epoch milliseconds.
 */
export function istDay(v: unknown): string {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? new Date(v + IST_MS).toISOString().slice(0, 10) : '';
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return '';
  const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (dmy) {
    const [, dd, mm, yy] = dmy, d = +dd, m = +mm;
    if (m < 1 || m > 12 || d < 1 || d > 31) return '';
    return `${yy}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Number.isNaN(Date.parse(s)) ? '' : s;
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : s.replace(' ', 'T') + '+05:30';
  const ms = Date.parse(zoned);
  return Number.isNaN(ms) ? '' : new Date(ms + IST_MS).toISOString().slice(0, 10);
}

/** The flow's own challans for one fabric from a day on (that day counted): > 0 left the shelf, < 0 came back as RFD. */
export function rfdChallanMoves(name: string, fromDay: string, challans: unknown): ChallanMove[] {
  const k = fabKey(name), out: ChallanMove[] = [];
  list<Challan>(challans).forEach(c => {
    if (!isObj(c) || c.cancelled) return;
    // The page: String(c.date || ptIsoDate(c.at) || '').slice(0, 10). A challan with no date of its own is dated by its
    // time stamp; without this it got '' and, once a from-day was set, was silently dropped from the RFD-out sum.
    const d = String(c.date || istDay(c.at) || '').slice(0, 10);
    let back = 0;
    list<any>(c.moved).forEach(m => list<any>(isObj(m) ? m.settles : null).forEach(x => {
      if (isObj(x) && x.how === 'store' && x.as === 'rfd' && fabKey(m.fabric) === k) back += num(x.metres);
    }));
    if (fromDay && d < fromDay) return;
    let m = 0;
    // …nor a challan made from cloth the printer already held (page flowChFromShelf: !c.fromPrinterStock)
    if (!c.standing && !c.fromCut && !c.fromPrinterStock && !(c.recordOnly && !c.deduct)) {
      list<ChallanLine>(c.lines).forEach(l => { if (isObj(l) && fabKey(l.fabric) === k) m += num(l.metres); });
    }
    if (m) out.push({ no: String(c.no || ''), date: d, metres: R2(m) });
    if (back) out.push({ no: String(c.no || ''), date: d, metres: -R2(back) });
  });
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
}

/** Sum of rfdChallanMoves, rounded. */
export function rfdChallanOut(name: string, fromDay: string, challans: unknown): number {
  return R2(rfdChallanMoves(name, fromDay, challans).reduce((a, m) => a + m.metres, 0));
}

/** Old-ledger RFD moves (in +, out −) dated strictly after a day. Each move: { date: 'YYYY-MM-DD', metres: signed }. */
export function rfdLedgerAfter(moves: unknown, day: string): number {
  return list<any>(moves).reduce((a: number, r: any) => (isObj(r) && String(r.date || '').slice(0, 10) > day ? a + num(r.metres) : a), 0);
}

export interface StockInput {
  name: string;
  /** Greige Desk state is 'ok' (the desk was read). When false the stock is not known. */
  deskRead: boolean;
  /** GD.rfdShelf(name). */
  deskShelf?: number;
  /** GD.rfdOpened(name): the desk's opening day, '' when none. */
  openedDay?: string;
  /** Old ledger RFD moves of this fabric (for the opened path). */
  ledgerMoves?: { date: string; metres: number }[];
  /** fabStockOf(name, 'RFD') (for the not-opened path). */
  ledgerRfd?: number;
  /** flowLedgerStart(name). */
  ledgerStartDay?: string;
  challans?: unknown;
}
export interface StockResult { stock: number; known: boolean }

/** flowRfdStock. `known` is false when the desk has not been read: the page must not show 0 or "short" then. */
export function rfdStock(i: StockInput): StockResult {
  if (!isObj(i)) return { stock: 0, known: false };
  const known = i.deskRead === true;
  const desk = known ? num(i.deskShelf) : 0;
  const opened = known ? String(i.openedDay || '') : '';
  if (opened) return { stock: Math.max(0, R2(desk + rfdLedgerAfter(i.ledgerMoves, opened) - rfdChallanOut(i.name, opened, i.challans))), known };
  return { stock: Math.max(0, R2(num(i.ledgerRfd) - rfdChallanOut(i.name, String(i.ledgerStartDay || ''), i.challans))) + desk, known };
}

/* ---------------- C. LINE NEED ---------------- */

export interface PlanFabric { name?: string; metres?: number; fromPrinted?: number; printedUnit?: string }
export interface Plan { qty?: number; fabric?: PlanFabric }
export interface LineState {
  key: string; plan?: Plan | null; route?: string; bucket?: string; needFab?: boolean;
  cut?: number; issued?: number; made?: number; given?: number; fabSent?: number; fabUnit?: string;
  demand?: { fabricReady?: { what?: string; metres?: number; challan?: unknown; cutEntry?: unknown } | null } | null;
}
export interface OrderLine { orderNo?: string; orderDate?: string; sku?: string; qty?: number }
export interface CoverRow { r: OrderLine; s: LineState; /** flowCpActive(s.key): the line is in Cut to size. */ cpActive?: boolean }

export const isPrinted = (route: unknown): boolean => route === 'inhouse' || route === 'emb';

export function toPrint(r: { qty?: unknown }, p: Plan | null | undefined): { pcs: number; metres: number } {
  const qty = num(r && r.qty), f = (p && p.fabric) || {}, m = R2(num(f.metres)), fp = num(f.fromPrinted);
  if (f.printedUnit === 'pcs') { const pcs = Math.max(0, qty - fp); return { pcs, metres: qty ? R2(m * pcs / qty) : 0 }; }
  return { pcs: qty, metres: R2(Math.max(0, m - fp)) };
}

export function remFrac(r: { qty?: unknown }, s: LineState | null | undefined): number {
  const q = num(r && r.qty); if (!(q > 0) || !s) return 1;
  const done = Math.min(q, Math.max(num(s.cut), num(s.issued), num(s.made)));
  return (q - done) / q;
}

export function fabOwed(r: { qty?: unknown }, s: LineState): { unit: 'pcs' | 'm'; need: number; left: number; metres: number } {
  const tp = toPrint(r, s.plan), pcsWise = s.fabUnit === 'pcs';
  const need = pcsWise ? tp.pcs : tp.metres, rem = remFrac(r, s);
  const left = Math.max(0, Math.min(need - (num(s.fabSent) || 0), need * rem));
  return { unit: pcsWise ? 'pcs' : 'm', need, left: R2(left), metres: pcsWise ? (need ? R2(tp.metres * left / need) : 0) : R2(left) };
}

/** Metres a waiting line still needs. Note r is { qty: plan.qty }, not the order line's qty — as the page does. */
export function lineNeed(s: LineState): number {
  const p = s.plan || {}, r = { qty: num(p.qty) };
  return isPrinted(s.route) ? fabOwed(r, s).metres : R2(toPrint(r, p).metres * remFrac(r, s));
}

export const isShpOrder = (orderNo: unknown): boolean => /^SHP-/i.test(String(orderNo || '').trim());
export const clothOrder = (a: OrderLine, b: OrderLine): number => (Number(isShpOrder(b.orderNo)) - Number(isShpOrder(a.orderNo)))
  || String(a.orderDate || '').localeCompare(String(b.orderDate || '')) || String(a.orderNo).localeCompare(String(b.orderNo));

/** A line waiting on Demand → RFD (flowInView 'drfd'), and not in Cut to size. */
export const isWaiting = (row: CoverRow): boolean => !!row.s && row.s.bucket === 'demand' && !!row.s.needFab && !row.cpActive;

/* ---------------- B + D. THE COVER ---------------- */

export interface FabCover { name: string; stock: number; known: boolean; held: number; need: number; lines: number; free: number; short: number }
export interface LineCover { name: string; need: number; avail: number; short: number }
export interface Cover { fab: Record<string, FabCover>; line: Record<string, LineCover> }

/**
 * flowRfdCover. stockOf(name) gives a fabric's stock (rfdStock). A missing or broken answer counts as 0, not known.
 * Bad rows are skipped, never thrown on.
 */
export function rfdCover(rowsIn: unknown, stockOf: (name: string) => StockResult | number | null | undefined): Cover {
  const fab: Record<string, FabCover> = {}, line: Record<string, LineCover> = {};
  const rows = list<CoverRow>(rowsIn).filter(x => isObj(x) && isObj(x.s));
  const F = (name: string): FabCover => {
    const k = fabKey(name);
    if (fab[k]) return fab[k];
    let st: StockResult = { stock: 0, known: false };
    try {
      const v = typeof stockOf === 'function' ? stockOf(name) : null;
      st = typeof v === 'number' ? { stock: num(v), known: true } : isObj(v) ? { stock: num(v.stock), known: v.known !== false } : st;
    } catch { st = { stock: 0, known: false }; }
    return (fab[k] = { name: String(name || '').trim(), stock: st.stock, known: st.known, held: 0, need: 0, lines: 0, free: 0, short: 0 });
  };
  rows.forEach(({ s }) => {
    const fr = s.demand && s.demand.fabricReady, p = s.plan;
    if (!fr || !p || fr.challan || fr.cutEntry || s.route === 'outsource' || s.cut || s.issued || s.given) return;
    const name = fr.what || (p.fabric && p.fabric.name); if (!name) return;
    F(name).held += +(fr.metres as number) || +((p.fabric && p.fabric.metres) as number) || 0;
  });
  rows.filter(isWaiting)
    .sort((a, b) => clothOrder(a.r || {}, b.r || {}))
    .forEach(({ s }) => {
      const p = s.plan || {}, name = p.fabric && p.fabric.name;
      const need = lineNeed(s);
      if (!name) { line[s.key] = { name: '', need, short: need, avail: 0 }; return; }
      const f = F(name), avail = Math.max(0, f.stock - f.held - f.need);
      line[s.key] = { name: f.name, need, avail: R2(avail), short: R2(Math.max(0, need - avail)) };
      f.need = R2(f.need + need); f.lines++;
    });
  Object.values(fab).forEach(f => { f.free = R2(f.stock - f.held); f.short = R2(Math.max(0, f.need - Math.max(0, f.free))); });
  return { fab, line };
}

/* ---------------- E. DOWNSTREAM FIGURES ---------------- */

export const GD_LOSS = 0.05;

/** Cover bar (invCoverPct). Pass the desk row from greigeToOrder, whose free is already floored at 0, as the page does. */
export const coverPct = (f: { need: number; free: number } | null | undefined): number =>
  (f && num(f.need) > 0.05 ? Math.min(100, Math.round((num(f.free) || 0) / num(f.need) * 100)) : 0);
export const coverTone = (pct: number): 'ok' | 'warn' | 'bad' => (pct >= 100 ? 'ok' : pct >= 50 ? 'warn' : 'bad');

/** Greige to order for one fabric (gdPpcMap): null when the fabric needs nothing (need <= 0.05). */
export interface DeskRow { name: string; need: number; free: number; short: number; onWay: number; toOrder: number; greigeM: number }
export function greigeToOrder(f: { name?: string; need: number; free: number; short: number } | null | undefined, onWay: number): DeskRow | null {
  if (!f || !(num(f.need) > 0.05)) return null;
  const ow = num(onWay), toOrder = Math.max(0, num(f.short) - ow);
  return { name: String(f.name || ''), need: num(f.need), free: Math.max(0, num(f.free)), short: num(f.short), onWay: ow, toOrder,
    greigeM: toOrder > 0.05 ? Math.ceil(toOrder / (1 - GD_LOSS)) : 0 };
}

/** The cutting list counts a line ready when its cover short is <= 0.05 and it names a fabric. */
export const lineReady = (c: LineCover | null | undefined): boolean => !!c && !!c.name && c.short <= 0.05;
