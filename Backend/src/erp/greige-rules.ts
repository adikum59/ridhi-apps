/* THE GREIGE DESK'S OWN RULES, in plain functions (9 Dec, stock phase part 6).
 *
 * Replenish-App/src/app/flow/greige-desk.js keeps the desk's working in one closure with the screen (DB.gpo = greige POs,
 * DB.fab = the fabric ledger). The server cannot run that closure, so the rules the saves rest on are written here once,
 * word for word from the page: what has come on a PO, its status, its numbers, its close / cancel / reopen / request steps,
 * the lots and what a lot holds. Plain data in, plain data out; nothing here reads or writes the database, so every
 * rule can be tested alone. Where a function is the page's, its name is the page's. */

export const s = (v: unknown) => String(v == null ? '' : v).trim();
export const num = (v: unknown) => { const n = parseFloat(String(v)); return isFinite(n) ? n : 0; };
export const r1 = (n: number) => Math.round((n || 0) * 10) / 10;
export const nf = (n: number) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 3 });
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-12-09 → 09-Dec-26 (page: fmtD) */
export function fmtD(d: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s(d));
  return m ? m[3] + '-' + MON3[parseInt(m[2], 10) - 1] + '-' + m[1].slice(2) : s(d);
}
/** The business day in India for a clock reading (the page used the PC's clock; the server's is always India). */
export const todayIndia = (nowMs: number) => new Date(nowMs + 330 * 60000).toISOString().slice(0, 10);
export const isDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;

/** The 10% a line may take in over what it ordered (Ravi, 13 Oct). */
export const RD_TOL = 0.10;
/** More than this much shrinkage on a closed lot waits for approval. */
export const RR_SHRINK_LIMIT = 5;

export type Row = Record<string, any>;

/** a ledger row counts unless an approval on it is still waiting or was refused (page: fabCounts) */
export const fabCounts = (r: Row | null | undefined) => !(r && r.approval && r.approval.status !== 'approved');
export const fabQty = (r: Row | null | undefined) => num(r && r.qty);

// ------------------------------------------------------------------ purchase orders

/** Metres received per greige name (lower case) against a PO number (page: gpoReceived). */
export function gpoReceived(po: Row | null, fab: Row[]): Record<string, number> {
  const no = s(po && po.poNo).toUpperCase(), by: Record<string, number> = {};
  if (!no) return by;
  for (const r of fab) {
    if (r.txnType !== 'RECEIVE_GREIGE' || s(r.orderNo).toUpperCase() !== no) continue;
    const k = s(r.fabricType).toLowerCase();
    by[k] = (by[k] || 0) + fabQty(r);
  }
  return by;
}
export interface PoLine { rfd: string; greige: string; rate: unknown; disc?: unknown; desc?: string; due?: string; metres: unknown;
  ordered: number; received: number; pending: number }
export function gpoProgress(po: Row | null, fab: Row[]): { lines: PoLine[]; ordered: number; received: number; pending: number } {
  const got = gpoReceived(po, fab);
  const lines = ((po && po.lines) || []).map((l: Row) => {
    const rec = got[s(l.greige).toLowerCase()] || 0, ordered = num(l.metres);
    return { rfd: l.rfd, greige: l.greige, rate: l.rate, disc: l.disc, desc: l.desc, due: l.due, metres: l.metres, ordered, received: rec, pending: Math.max(0, ordered - rec) };
  });
  const ordered = lines.reduce((a: number, l: PoLine) => a + l.ordered, 0), received = lines.reduce((a: number, l: PoLine) => a + l.received, 0);
  return { lines, ordered, received, pending: Math.max(0, ordered - received) };
}
/** sent · part · received · cancelled (page: gpoStatus) */
export function gpoStatus(po: Row | null, fab: Row[]): string {
  if (!po) return '';
  if (po.status === 'cancelled') return 'cancelled';
  const p = gpoProgress(po, fab);
  if ((p.ordered > 0 && p.received >= p.ordered - 1e-9) || po.closed) return 'received';
  if (p.received > 0) return 'part';
  return 'sent';
}
export const gpoDiscPct = (l: Row) => { const p = parseFloat(String(l && l.disc)); return isFinite(p) ? Math.min(100, Math.max(0, p)) : 0; };
/** goods value of a line, in paise and rounded once (page: gpoLineMoney) */
export function gpoLineMoney(l: Row) {
  const gross = Math.round(num(l.metres) * num(l.rate) * 100) / 100;
  const disc = Math.round(gross * gpoDiscPct(l)) / 100, amount = Math.round((gross - disc) * 100) / 100;
  return { gross, disc, amount, total: amount };
}
export function gpoTotals(po: Row | null) {
  return ((po && po.lines) || []).reduce((t: any, l: Row) => { const m = gpoLineMoney(l); t.metres += num(l.metres); t.gross += m.gross; t.disc += m.disc; t.amount += m.amount; t.total += m.total; return t; },
    { metres: 0, gross: 0, disc: 0, amount: 0, total: 0 });
}
/** the next PO number: one more than the highest in the series, never below the Company page's starting point (page: gpoNewNo) */
export function gpoNewNo(co: Row | null, gpos: Row[]): string {
  const c = co || {}, pre = s(c.poPrefix) || 'RIDHI/PO/GREIG/';
  let max = 0;
  for (const p of gpos) {
    const no = s(p.poNo);
    if (no.toUpperCase().indexOf(pre.toUpperCase()) !== 0) continue;
    const n = parseInt(no.slice(pre.length), 10);
    if (!isNaN(n)) max = Math.max(max, n);
  }
  let n = String(Math.max(max + 1, parseInt(c.poNext, 10) || 1));
  while (n.length < 3) n = '0' + n;
  return pre + n;
}
/** the supplement PO a PO's next one will be: its own number, -S1, -S2 (page: supNoFor) */
export const supNoFor = (po: Row, gpos: Row[]) => po.poNo + '-S' + (gpos.filter(p => p.supplementOf === po.poNo).length + 1);
/** a line of metres a PO line may still take with the 10% allowance (page: rdRoom) */
export const rdRoom = (l: { ordered: number; received: number }) => Math.max(0, r1(l.ordered * (1 + RD_TOL) - l.received));

// ---- close, cancel, reopen and the store's close request (page: gpoClose … gpoDecideAsk). They change the PO object they are given.
export function gpoLog(po: Row, what: string, who: string, note: string, nowIso: string) {
  po.log = (po.log || []).concat([{ at: nowIso, what, by: who || '', note: note || '' }]);
}
export function gpoClearAsk(po: Row, who: string, why: string, nowIso: string) { delete po.closeAsk; gpoLog(po, 'close request cleared', who, why, nowIso); }
/** Close the PO; a request still waiting is answered by it. Returns the metres not supplied. */
export function gpoClose(po: Row, fab: Row[], who: string, how: string, day: string, nowIso: string): number {
  const short = gpoProgress(po, fab).pending;
  if (po.closeAsk) gpoClearAsk(po, who, 'the PO was closed', nowIso);
  po.closed = { at: day, short, by: who || '', how };
  delete po.closeDown;
  gpoLog(po, 'closed', who, how + ' · ' + nf(short) + ' m not supplied', nowIso);
  return short;
}
export function gpoReopen(po: Row, fab: Row[], who: string, nowIso: string) { delete po.closed; gpoLog(po, 'reopened', who, nf(gpoProgress(po, fab).pending) + ' m due again', nowIso); }
/** Cancel: only a PO nothing has come on. Returns why not, or ''. */
export function gpoCancel(po: Row, fab: Row[], who: string, day: string, nowIso: string): string {
  if (gpoProgress(po, fab).received > 0.05) return po.poNo + ' has greige in already, so it cannot be cancelled. Close it instead.';
  if (po.closeAsk) gpoClearAsk(po, who, 'the PO was cancelled', nowIso);
  po.status = 'cancelled'; po.cancelled = { at: day, by: who || '' };
  gpoLog(po, 'cancelled', who, '', nowIso);
  return '';
}
export function gpoUncancel(po: Row, who: string, nowIso: string) { delete po.status; delete po.cancelled; gpoLog(po, 'cancel undone', who, '', nowIso); }
export function gpoAskClose(po: Row, fab: Row[], who: string, challan: string, nowIso: string) {
  po.closeAsk = { at: nowIso, by: who || '', challan: challan || '' };
  delete po.closeDown;
  gpoLog(po, 'close asked', who, 'on challan ' + (challan || '—') + ' · ' + nf(gpoProgress(po, fab).pending) + ' m not come', nowIso);
}
/** The accounts head's answer to a request. Returns why it could not be done, or ''. */
export function gpoDecideAsk(po: Row, fab: Row[], who: string, approve: boolean, reason: string, day: string, nowIso: string): string {
  const ask = po.closeAsk;
  if (!ask) return 'No close request is waiting on ' + po.poNo + '.';
  if (!approve && !s(reason)) return 'Type why the close is turned down, so the store knows.';
  delete po.closeAsk;
  if (approve) { gpoClose(po, fab, who, 'asked by ' + (ask.by || 'the store') + ' on challan ' + (ask.challan || '—') + ', approved', day, nowIso); return ''; }
  po.closeDown = { at: nowIso, by: who || '', reason: s(reason), askedBy: ask.by || '' };
  gpoLog(po, 'close turned down', who, s(reason), nowIso);
  return '';
}

// ------------------------------------------------------------------ names: suppliers and fabric pairs

export const venKind = (v: Row) => { const k = s(v && v.kind); return k === 'Mill' ? 'Supplier' : k === 'Processor' ? 'RFD Processor' : k; };
/** The Master data spelling of a supplier typed in any case; '' when it is not one of the pickable suppliers (page: gpoPickedMill) */
export function pickedMill(ven: Row[], name: unknown): string {
  const k = s(name).toLowerCase();
  const names = ven.filter(v => v.active !== false && !v.deskOnly && (venKind(v) === 'Supplier' || v.kind === 'Both')).map(v => s(v.name));
  return names.find(n => n.toLowerCase() === k) || '';
}
/** A pair the desk knows: an active fabric type with this greige name (page: gpoFabrics). */
export const knownGreige = (mst: Row[], greige: unknown, rfd: unknown) => {
  const g = s(greige).toLowerCase(), r = s(rfd).toLowerCase();
  return mst.some(m => m.active !== false && s(m.greige).toLowerCase() === g && (!r || s(m.rfd).toLowerCase() === r));
};

// ------------------------------------------------------------------ the fabric ledger, lot by lot (page: fabLots, fabEntryCheck, lotBales)

const FAB_TXN_STATE: Record<string, string> = { RECEIVE_GREIGE: 'GREIGE', ISSUE_TO_RFD: 'GREIGE', RECEIVE_RFD: 'RFD', OPENING_RFD: 'RFD', PURCHASE_RFD: 'RFD', ISSUE_TO_CUTTING: 'RFD', CUT_TO_PRINTER: 'RFD' };
export const fabState = (r: Row) => s((r && (FAB_TXN_STATE[r.txnType] || r.state)) || 'PRINTED').toUpperCase();
/** the RFD fabric a greige name becomes (page: fabRfdOfGreige); '' when nobody has said */
export const fabRfdOfGreige = (mst: Row[], greige: unknown) => {
  const k = s(greige).toLowerCase();
  const m = mst.find(x => x.active !== false && s(x.greige).toLowerCase() === k);
  return m ? s(m.rfd) : '';
};
export interface Lot { lot: string; fabricType: string; rfdFabric: string; mill: string; processor?: string; bill: string; date: string; poNo: string;
  greigeIn: number; toRfd: number; rfdIn: number; rfdOpen: number; rfdBuy: number; rfdOut: number; dmgGreige: number; dmgRfd: number; closed: boolean;
  greigeLeft: number; rfdLeft: number; withProcessor: number }
/** Every lot with what it holds, from the ledger (page: fabLots). Rows waiting for approval do not count. */
export function fabLots(rows: Row[]): Lot[] {
  const by: Record<string, any> = {}, order: string[] = [];
  for (const r of rows) {
    if (!fabCounts(r)) continue;
    const lot = s(r.lot); if (!lot) continue;
    if (!by[lot]) { by[lot] = { lot, fabricType: '', rfdFabric: '', mill: '', processor: '', bill: '', date: '', poNo: '', greigeIn: 0, toRfd: 0, rfdIn: 0, rfdOpen: 0, rfdBuy: 0, rfdOut: 0, dmgGreige: 0, dmgRfd: 0, closed: false }; order.push(lot); }
    const g = by[lot], q = fabQty(r);
    if (r.txnType === 'RECEIVE_GREIGE') { g.greigeIn += q; g.fabricType = g.fabricType || r.fabricType; g.mill = g.mill || r.party; g.bill = g.bill || r.bill; g.date = g.date || r.date; g.poNo = g.poNo || r.orderNo; }
    else if (r.txnType === 'ISSUE_TO_RFD') { g.toRfd += q; g.processor = r.party || g.processor; }
    else if (r.txnType === 'RECEIVE_RFD') { g.rfdIn += q; g.rfdFabric = r.fabricType || g.rfdFabric; if (r.final !== false) g.closed = true; }
    else if (r.txnType === 'OPENING_RFD' || r.txnType === 'PURCHASE_RFD') {
      if (r.txnType === 'OPENING_RFD') g.rfdOpen += q; else g.rfdBuy += q;
      g.fabricType = g.fabricType || r.fabricType; g.rfdFabric = g.rfdFabric || r.fabricType; g.date = g.date || r.date; g.mill = g.mill || r.party;
    } else if (r.txnType === 'ISSUE_TO_CUTTING') g.rfdOut += q;
    else if (r.txnType === 'DAMAGE') { if (fabState(r) === 'GREIGE') g.dmgGreige += q; else g.dmgRfd += q; }
  }
  return order.map(k => {
    const g = by[k];
    g.greigeLeft = g.greigeIn - g.toRfd - g.dmgGreige;
    g.rfdLeft = g.rfdOpen + g.rfdBuy + g.rfdIn - g.rfdOut - g.dmgRfd;
    const gap = Math.max(0, g.toRfd - g.rfdIn);
    g.withProcessor = g.closed ? 0 : gap;
    return g as Lot;
  });
}
/** The bales a lot's challan brought in, each with what is left of it (page: lotBales). Part of a bale may go; older rows took the whole bale or only metres. */
export function lotBales(rows: Row[], lot: string): { than: string; m: number; full: number }[] {
  const all: { than: string; m: number; full: number }[] = [];
  for (const r of rows) if (r.lot === lot && r.txnType === 'RECEIVE_GREIGE' && fabCounts(r)) for (const p of (r.pieces || [])) all.push({ than: String(p.than), m: num(p.m), full: num(p.m) });
  const gone: Record<string, number> = {}, took: Record<string, number> = {};
  let legacy = 0;
  for (const r of rows) {
    if (r.lot !== lot || r.txnType !== 'ISSUE_TO_RFD' || !fabCounts(r)) continue;
    if (r.baleM) for (const t of Object.keys(r.baleM)) took[t] = (took[t] || 0) + num(r.baleM[t]);
    else if (Array.isArray(r.bales) && r.bales.length) for (const t of r.bales) gone[String(t)] = 1; else legacy += fabQty(r);
  }
  const left = all.filter(b => !gone[b.than]).map(b => { b.m = r1(b.m - (took[b.than] || 0)); return b; }).filter(b => b.m > 0.05);
  while (legacy > 0.05 && left.length) { legacy -= left[0].m; left.shift(); }
  return left;
}
/** Our RFD challan number: its own series, one more than the highest (page: rfdChNewNo). */
export function rfdChNewNo(co: Row | null, fab: Row[]): string {
  const pre = s(co && co.rfdPrefix) || 'RIDHI/RFD/';
  let max = 0;
  for (const r of fab) {
    if (r.txnType !== 'ISSUE_TO_RFD') continue;
    const no = s(r.bill);
    if (no.toUpperCase().indexOf(pre.toUpperCase()) !== 0) continue;
    const n = parseInt(no.slice(pre.length), 10); if (!isNaN(n)) max = Math.max(max, n);
  }
  return pre + String(max + 1).padStart(3, '0');
}
/** The RFD processors the desk offers: Master data's, and any name already on a challan (page: lmProcessors). */
export function processorsOf(ven: Row[], fab: Row[]): string[] {
  const off = new Set(ven.filter(v => v.active === false).map(v => s(v.name).toLowerCase()));
  const named = ven.filter(v => v.active !== false && (venKind(v) === 'RFD Processor' || v.kind === 'Both')).map(v => s(v.name));
  const used = fab.filter(r => r.txnType === 'ISSUE_TO_RFD' || r.txnType === 'RECEIVE_RFD').map(r => s(r.party));
  return [...new Set(named.concat(used).filter(Boolean))].filter(n => !off.has(n.toLowerCase()));
}
/** More back than this share of the metres sent closes a lot by itself (Ravi, 25 Nov). */
export const RR_CLOSE_METRES_SHARE = 0.95;
export const rrLotCloses = (g: Lot, q: number, last: boolean) => last || (g.toRfd > 0 && g.rfdIn + q >= g.toRfd * RR_CLOSE_METRES_SHARE - 1e-9);
/** Shrinkage of a lot once it is closed: pct is null while it is still open; need = over the limit (page: rrShrink). */
export function rrShrink(g: Lot, add: number, fin: boolean) {
  const back = g.rfdIn + add, pct = g.toRfd > 0 ? Math.round(((g.toRfd - back) / g.toRfd) * 1000) / 10 : 0;
  return { back, pct: fin ? pct : null, need: fin && pct > RR_SHRINK_LIMIT };
}
/** the day greige of these lots first went to the RFD processor: no RFD can have come back before it (page: rrSentOn) */
export const rrSentOn = (fab: Row[], lots: string[]) => lots.map(lot => fab.filter(r => r.lot === lot && r.txnType === 'ISSUE_TO_RFD').map(r => s(r.date)).sort()[0] || '').filter(Boolean).sort()[0] || '';

// ---- cutting (page: lotThans, cutRfdOf, ctsMetres, mstOf)
export const r2 = (n: number) => Math.round((n || 0) * 100) / 100;
export const CTS_INCH_METRES = 0.0254;
/** metres of cloth for pieces of one length in inches (page: ctsMetres) */
export const ctsMetres = (pcs: number, length: number) => r2(pcs * length * CTS_INCH_METRES);
/** the fabric type a name belongs to, whether it is the RFD name or the greige one (page: mstOf) */
export const mstOf = (mst: Row[], name: unknown) => { const k = s(name).toLowerCase(); return k ? mst.find(m => s(m.rfd).toLowerCase() === k || s(m.greige).toLowerCase() === k) || null : null; };
/** the RFD fabric a lot's cloth is, by the name the flow and PPC use (page: cutRfdOf) */
export const cutRfdOf = (mst: Row[], g: { rfdFabric: string; fabricType: string }) => g.rfdFabric || fabRfdOfGreige(mst, g.fabricType) || g.fabricType;
/** The thans of a lot the RFD processor sent back and that have not gone to cutting; older issues and write-offs that named only metres come off the first thans (page: lotThans). */
export function lotThans(rows: Row[], lot: string): { than: string; m: number }[] {
  const all: { than: string; m: number }[] = [];
  for (const r of rows) if (r.lot === lot && r.txnType === 'RECEIVE_RFD' && fabCounts(r)) for (const p of (r.pieces || [])) all.push({ than: String(p.than), m: num(p.m) });
  const gone: Record<string, number> = {};
  let legacy = 0;
  for (const r of rows) {
    if (r.lot !== lot || !fabCounts(r)) continue;
    if (r.txnType === 'ISSUE_TO_CUTTING') { if (Array.isArray(r.thans) && r.thans.length) for (const t of r.thans) gone[String(t)] = 1; else legacy += fabQty(r); }
    if (r.txnType === 'DAMAGE' && fabState(r) !== 'GREIGE') legacy += fabQty(r);
  }
  const left = all.filter(b => !gone[b.than]);
  while (legacy > 0.05 && left.length) { legacy -= left[0].m; left.shift(); }
  return left;
}

// ------------------------------------------------------------------ lots

/** the next lot number in the series: one more than the highest LOT-nnn on any row (page: fabNextLot) */
export function nextLotNo(fab: Row[]): number {
  let max = 0;
  for (const r of fab) { const m = /^LOT-(\d+)$/i.exec(s(r.lot)); if (m) max = Math.max(max, parseInt(m[1], 10)); }
  return max + 1;
}
export const lotName = (n: number) => 'LOT-' + String(n).padStart(3, '0');
