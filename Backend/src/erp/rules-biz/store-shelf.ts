/* THE STORE (printed cloth and printed pieces before stitching): THE PAGE'S SHELF MATHS, PORTED (screen key fab). Pure functions.
 *
 * From Replenish-App/src/app/inventory/store.js, as written: stNum, stKey, stName, stIssueOrder, the typed half of stMoves (pt_storeLedger rows),
 * the "left over fabric back from cutting" half of stFlowMoves (also pt_storeLedger rows), stBalances, stAllRow, stPickHas, and the sums
 * renderStoreHand draws. The shelf is the sum of the movements, never a stored figure.
 *
 * NOT PORTED HERE (said, not hidden): the rest of stFlowMoves, which needs registers and page indexes far beyond the store book:
 *   IN  printer receipts on challans (flowVlogRows: vendor orders, deliveries, pt_storeAccept), OUT pieces issued to a karigar from them,
 *   OUT PPC plans that take printed stock (FLOW.ppc, flowPrintWhat), OUT cutting entries (stCutting: master rows, ptConsPlan, PPC routes).
 * Those moves are taken as an INPUT (`flow`, in the page's own move shape); reads/store-shelf.ts says plainly when they were not given.
 * The "no open order" quick filter (stMarkNoOrder) needs the order book and is not ported either.
 *
 * Page quirks kept on purpose:
 *  - ordering is part of the result: stMoves sorts by `at` as TEXT (localeCompare), typed moves first on a tie, and stBalances then lets a
 *    jobwork / cut move take only what the shelf holds at that moment (the rest is "beyond"), so a different order is a different shelf;
 *  - a row with qty 0 / not a number moves nothing and is not counted; a RETURN or OUT row always takes OUT (its sign is forced), an
 *    ADJUST keeps its own sign, anything else (OPENING, IN, unknown) adds its absolute value;
 *  - a unit other than "m" is treated as pieces. */

export type Row = Record<string, any>;

export interface Move {
  src: string; kind?: string; id: string; unit: 'm' | 'pcs'; sku: string; fabric: string; colour: string; qty: number;
  what: string; date: string; at: string; who: string; remark: string; printer?: string; orderNo?: string; ref?: string; checkKey?: string;
}

export const obUC = (s: unknown): string => String(s == null ? '' : s).trim().toUpperCase();
export const fabKey = (v: unknown): string => String(v || '').trim().toUpperCase();
export const stNum = (v: unknown): number => { const n = parseFloat(v as string); return isFinite(n) ? n : 0; };
export const stKey = (r: Pick<Move, 'unit' | 'sku' | 'fabric' | 'colour'>): string => (r.unit === 'pcs' ? 'P|' + obUC(r.sku) : 'M|' + fabKey(r.fabric) + '|' + fabKey(r.colour));
export const stName = (r: Pick<Move, 'unit' | 'sku' | 'fabric' | 'colour'>): string =>
  (r.unit === 'pcs' ? obUC(r.sku) : [String(r.fabric || '').trim(), String(r.colour || '').trim()].filter(Boolean).join(' · '));

const ST_ORD_RE = /^[A-Za-z]{2,5}-\d{6,8}(-[A-Za-z0-9]+)*$/;
/** The order a Fabric issue was for: its own field, else the order number inside the remark "Fabric issue · for <article> · <ORDER> · ...". */
export function stIssueOrder(r: Row | null | undefined): string {
  if (!r) return '';
  if (r.orderNo) return obUC(r.orderNo);
  if (!/^Fabric issue/.test(String(r.remark || ''))) return '';
  const p = String(r.remark).split(' · ').map(x => x.trim()).find(x => ST_ORD_RE.test(x));
  return p ? obUC(p) : '';
}

/** The calendar day of a record's time: the page's `day(at)` = ptIsoDate(at) || String(at).slice(0, 10). */
export type DayOf = (at: unknown) => string;

/** The typed half of stMoves: every store-book row that moves something, in register order. */
export function typedMoves(rows: readonly Row[], day: DayOf): Move[] {
  const out: Move[] = [];
  rows.forEach(r => {
    if (!r) return;
    const q = stNum(r.qty);
    if (!q) return;
    const ret = r.kind === 'RETURN';
    out.push({ src: 'typed', kind: r.kind, id: r.id || r._key, unit: r.unit === 'm' ? 'm' : 'pcs', sku: r.sku || '', fabric: r.fabric || '', colour: r.colour || '',
      qty: r.kind === 'OUT' || ret ? -Math.abs(q) : (r.kind === 'ADJUST' ? q : Math.abs(q)),
      what: r.kind === 'OPENING' ? 'Opening stock' : ret ? 'Returned to ' + (r.printer || 'the printer') + (r.challan ? ' · ' + r.challan : '') : r.kind === 'OUT' ? 'Taken out by hand' : r.kind === 'ADJUST' ? 'Correction' : 'Taken in by hand',
      date: r.date || day(r.at), at: r.at || '', who: r.by || '',
      remark: ret ? [r.orderNo, r.reason].filter(Boolean).join(' · ') : (r.remark || ''),
      printer: r.printer || '', orderNo: r.orderNo || '', ref: r.ref || '' });
  });
  return out;
}

/** The IN of stFlowMoves read from the store book: the waste a cutting entered from a Fabric issue sent back to Printed Fabric. */
export function wasteMoves(rows: readonly Row[], day: DayOf): Move[] {
  const out: Move[] = [];
  rows.forEach(r => {
    if (!r || !r.cutDone || !r.wasteSend || !(stNum(r.wasteM) > 0) || !r.fabric) return;
    const o = stIssueOrder(r), at = String(r.cutAt || r.at || '');
    out.push({ src: 'waste', id: 'waste-' + (r.id || r._key), unit: 'm', fabric: r.fabric, colour: r.colour || '', sku: '', qty: stNum(r.wasteM),
      what: 'Left over fabric back from cutting' + (o ? ' · ' + o : ''), date: day(at), at, who: r.cutBy || '', remark: o, orderNo: o });
  });
  return out;
}

/** stMoves in the by-hand mode: typed moves, then the flow's moves (given), then the waste, all sorted by `at` as text (stable). */
export function allMoves(rows: readonly Row[], flow: readonly Move[], day: DayOf): Move[] {
  return typedMoves(rows, day).concat(flow as Move[], wasteMoves(rows, day)).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

export interface Balance {
  key: string; unit: 'm' | 'pcs'; sku: string; fabric: string; colour: string; name: string; inQty: number; outQty: number; qty: number; n: number; last: string;
  fromPrinter: number; cutIn: number; cutOut: number; issued: number; typed: number; beyond: number; returned: number; planOut?: number; printers: string[];
}

/** stBalances: one line per item (piece SKU, or cloth fabric + colour) with where it came from and where it went. */
export function stBalances(moves: readonly Move[]): Balance[] {
  const by = new Map<string, any>();
  moves.forEach(mv => {
    const k = stKey(mv);
    let e = by.get(k);
    if (!e) { e = { key: k, unit: mv.unit, sku: mv.sku, fabric: mv.fabric, colour: mv.colour, name: stName(mv), inQty: 0, outQty: 0, qty: 0, n: 0, last: '',
      fromPrinter: 0, cutIn: 0, cutOut: 0, issued: 0, typed: 0, beyond: 0, printers: new Set<string>() }; by.set(k, e); }
    e.n++;
    if (mv.qty >= 0) e.inQty += mv.qty; else if (mv.src !== 'jobwork' && mv.src !== 'cut') e.outQty += -mv.qty;
    if (mv.qty < 0 && (mv.src === 'jobwork' || mv.src === 'cut')) {
      const take = Math.min(-mv.qty, Math.max(0, e.qty));
      e.qty -= take; e.outQty += take; e.beyond += (-mv.qty - take);
    } else e.qty += mv.qty;
    if (mv.kind === 'RETURN') e.returned = (e.returned || 0) - mv.qty;
    if (mv.src === 'printer') { e.fromPrinter += mv.qty; if (mv.printer) e.printers.add(mv.printer); }
    else if (mv.src === 'cut') { if (mv.qty >= 0) e.cutIn += mv.qty; else e.cutOut += -mv.qty; }
    else if (mv.src === 'waste') e.cutIn += mv.qty;
    else if (mv.src === 'jobwork') e.issued += -mv.qty;
    else if (mv.src === 'typed') e.typed += mv.qty;
    else if (mv.src === 'plan') e.planOut = (e.planOut || 0) - mv.qty;
    if (String(mv.at) > e.last) e.last = String(mv.at);
    if (!e.sku && mv.sku) e.sku = mv.sku;
  });
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return [...by.values()].map(e => Object.assign(e, { qty: r2(e.qty), inQty: r2(e.inQty), outQty: r2(e.outQty),
      returned: r2(e.returned || 0), fromPrinter: r2(e.fromPrinter), cutIn: r2(e.cutIn), cutOut: r2(e.cutOut), issued: r2(e.issued), typed: r2(e.typed), beyond: r2(e.beyond), printers: [...e.printers] }))
    .sort((a: Balance, b: Balance) => a.unit.localeCompare(b.unit) || a.name.localeCompare(b.name));
}

export interface ShelfRow { key: string; unit: 'm' | 'pcs'; sku: string; item: string; last: string; inStock: number; received: number; issued: number; returned: number }
/** stAllRow: IN Stock = on the shelf, Received = everything that came in, Issued = everything that left except what went back to a printer. */
export function stAllRow(b: Balance): ShelfRow {
  const r2 = (v: unknown) => Math.round((+(v as number) || 0) * 100) / 100, pcs = b.unit === 'pcs', returned = r2(b.returned);
  return { key: b.key, unit: pcs ? 'pcs' : 'm', sku: pcs ? String(b.sku || '') : '', item: b.name, last: b.last || '',
    inStock: r2(b.qty), received: r2(b.inQty), issued: r2((+b.outQty || 0) - returned), returned };
}

export const ST_PICKS: ReadonlyArray<readonly [string, string]> = [['all', 'All'], ['m', 'Cloth (m)'], ['pcs', 'Pieces'], ['neg', 'Below zero'], ['ret', 'Returned']];
/** stPickHas without the "no open order" pick (needs the order book). */
export const stPickHas = (b: Balance, pick: string): boolean => (pick === 'm' || pick === 'pcs' ? b.unit === pick : pick === 'neg' ? b.qty < 0 : pick === 'ret' ? b.returned > 0 : true);

/** renderStoreHand's sum(list, key): rounded to one decimal. */
export const sumTenth = (list: readonly Balance[], k: keyof Balance): number => Math.round(list.reduce((a, b) => a + (b[k] as number), 0) * 10) / 10;
