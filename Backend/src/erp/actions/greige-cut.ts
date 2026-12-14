/* ACTION · GREIGE DESK, PART 3 — send RFD to cutting, cut to size, and the approval of a cut to size (9 Dec, stock phase part 6).
 *
 * Same desk, same lock ("greige-desk") as parts 1 and 2. Rights are the page's sections: gdesk (send, ask), gdcut (approve or refuse a
 * cut to size — the production head or accounts head); admin holds all. Never a vendor.
 *   CUT     thans of ONE lot off the RFD shelf to the cutting table, FOR the ticked no-printing product lines (Ravi, 21 Nov): at least one line,
 *           and the thans (or metres, for a lot with no thans listed) must cover what the lines need — the extra goes with them, less is refused.
 *           In ONE write: the ledger row (ISSUE_TO_CUTTING) and each line's fabricReady in pt_flowDemand. A line that already has a challan or
 *           a cutting entry is refused; the line's old mark is kept on the row (lineWas) so removing the entry puts it back.
 *   SIZE    cloth cut with no product behind it: width × length (inches) and whole pieces; metres = pieces × length × 0.0254. Needs the RFD
 *           width in Master data; a piece wider than the cloth is refused. The entry WAITS (approval pending) and counts nowhere until decided.
 *   DECIDE  approve (the shelf is checked again — the metres may have gone since) or refuse (a reason is required).
 *
 * WHAT STAYS WITH THE PAGE, said plainly: which lines are "waiting" for this cloth and how many metres each needs (the flow's flowCutLines) —
 * the page sends the ticked lines with their metres, and the server checks each line exists and is not already given cloth, but cannot yet
 * recompute the need. Sending cut pieces to a printer (it makes an RFD challan through the flow) belongs with the shop-floor phase. */

import { txKit, requestKey } from './tx-kit.ts';
import { s, num, r1, r2, nf, todayIndia, fabQty, fabLots, mstOf, cutRfdOf, lotThans, ctsMetres } from '../greige-rules.ts';
import type { Row } from '../greige-rules.ts';
import { GD_NODE, GD_NO_DESK, GD_NO_RIGHT, may, rowsOf, listOf } from './greige-po.ts';
import type { GdDeps } from './greige-po.ts';

export const NOT_CUT_APPROVER = 'Only the production head or accounts head can approve cutting to size.';
const FLOW_DEMAND = 'pt_flowDemand';

export type CutInput =
  | { op: 'cut'; requestId: string; lot: string; thans?: string[]; qty?: number | string; to?: string; remark?: string; lines: { key: string; orderNo?: string; metres: number | string }[] }
  | { op: 'size'; requestId: string; lot: string; w: number | string; l: number | string; pcs: number | string; to?: string; remark?: string }
  | { op: 'size-decide'; id: string; approve: boolean; reason?: string };

const idOk = (v: unknown) => typeof v === 'string' && /^[\w.-]{2,100}$/.test(v);
const NUM_MAX = 9_999_999.99;
const ctsN = (n: number) => r2(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });

export function checkCutInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (!['cut', 'size', 'size-decide'].includes(x.op)) return 'Pick what to do.';
  if (x.op === 'size-decide') {
    if (!idOk(x.id)) return 'Which cut?';
    if (typeof x.approve !== 'boolean') return 'Approve it or refuse it.';
    return s(x.reason).length > 300 ? 'The reason is too long.' : '';
  }
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!s(x.lot) || s(x.lot).length > 40) return 'Which lot?';
  if (s(x.to).length > 100 || s(x.remark).length > 300) return 'A box is too long.';
  if (x.op === 'size') {
    if (!(num(x.w) > 0) || !(num(x.l) > 0) || !(num(x.pcs) > 0) || num(x.w) > 1000 || num(x.l) > 100000 || num(x.pcs) > 1e7) return 'Type the width, the length and the pieces.';
    return '';
  }
  if (x.thans != null && (!Array.isArray(x.thans) || x.thans.length > 500 || x.thans.some((t: unknown) => !s(t) || s(t).length > 40))) return 'A than is not valid.';
  if (num(x.qty) > NUM_MAX) return 'The metres are not valid.';
  if (!Array.isArray(x.lines) || !x.lines.length) return 'Tick the products this cloth is for.';
  if (x.lines.length > 300) return 'Too many products on one cutting entry.';
  const keys = new Set<string>();
  for (const l of x.lines) {
    if (!l || typeof l.key !== 'string' || !l.key || l.key.length > 200 || /[.#$\[\]\/]/.test(l.key) || keys.has(l.key)) return 'A product line is not valid.';
    keys.add(l.key);
    if (!(num(l.metres) >= 0) || num(l.metres) > NUM_MAX || s(l.orderNo).length > 100) return 'A product line is not valid.';
  }
  return '';
}

export async function greigeCut(email: string, x: CutInput, d: GdDeps): Promise<any> {
  const bad = checkCutInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (x.op === 'size-decide' ? !may(p, 'gdcut') : !may(p, 'gdesk')) throw new Error(x.op === 'size-decide' ? NOT_CUT_APPROVER : GD_NO_RIGHT);
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString(), today = todayIndia(nowMs);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('greige-desk');
    const put = (path: string, v: unknown) => ({ k: 'put', p: path, v, t: nowIso });
    const co = await t.get(`${GD_NODE}/co`);
    if (!co || typeof co !== 'object') throw new Error(GD_NO_DESK);
    const fab = rowsOf(await t.get(`${GD_NODE}/fab`));
    const lots = fabLots(fab);

    // ---------- DECIDE a cut to size ----------
    if (x.op === 'size-decide') {
      const r = fab.find(f => f.id === x.id);
      if (!r || !r.cutToSize || !r.approval || r.approval.status !== 'pending') throw new Error('This cut is not waiting for approval any more.');
      if (!x.approve && !s(x.reason)) throw new Error('Type why the cut is refused, so the person who asked will see it.');
      const g = lots.find(l => l.lot === r.lot);
      if (x.approve && (!g || fabQty(r) > g.rfdLeft + 1e-9))
        throw new Error(`Lot ${r.lot} holds ${ctsN(g ? g.rfdLeft : 0)} m of RFD now, less than the ${ctsN(fabQty(r))} m this cut needs. Refuse it, or approve once more RFD is in.`);
      const approval = { ask: r.approval.ask, by: email, at: nowIso, ...(x.approve ? { status: 'approved' } : { status: 'refused', why: s(x.reason) }) };
      await t.save([put(`${GD_NODE}/fab/${r.id}/approval`, approval)], 'server · cut to size decided');   // that row's approval alone, as the page writes it
      return { ok: true, op: x.op, id: r.id, text: (x.approve ? 'Approved: ' : 'Refused: ') + r.approval.ask + (x.approve ? '. The metres have left the RFD shelf.' : '. Nothing moved.') };
    }

    const key = requestKey(email, 'greige-cut-' + x.op, x.requestId);
    const id = `${key}-1`;
    if (fab.some(f => f.id === id)) return { ok: true, op: x.op, repeat: true, id, text: 'This request was already saved.' };
    const mst = listOf(await t.get(`${GD_NODE}/mst`));
    const lot = s(x.lot), g = lots.find(l => l.lot === lot);
    if (!g || g.rfdLeft <= 0.05) throw new Error(`Lot ${lot} has no RFD on the shelf.`);
    const rfd = cutRfdOf(mst, g);

    // ---------- CUT TO SIZE (ask) ----------
    if (x.op === 'size') {
      const w = num(x.w), l = num(x.l), pcs = num(x.pcs);
      if (pcs !== Math.floor(pcs)) throw new Error('Pieces are whole numbers.');
      const rw = num((mstOf(mst, rfd) || {}).rfdWidth);
      if (!(rw > 0)) throw new Error(`Put the RFD width of ${rfd} in Master data first.`);
      if (w > rw) throw new Error(`${rfd} is ${ctsN(rw)}" wide — a ${ctsN(w)}" piece can't be cut from it.`);
      const metres = ctsMetres(pcs, l);
      if (!(metres > 0)) throw new Error('Metres have to be more than nothing.');
      if (metres > g.rfdLeft + 1e-9) throw new Error(`Lot ${lot} holds ${nf(g.rfdLeft)} m of RFD.`);
      const row: Row = { id, date: today, lot, fabricType: rfd, txnType: 'ISSUE_TO_CUTTING', qty: metres, party: s(x.to) || 'Cutting', bill: '', orderNo: g.poNo || '', done: false, by: email,
        size: { w, l }, pcs, cutToSize: true,
        approval: { status: 'pending', ask: `Cut ${nf(pcs)} pcs of ${ctsN(w)} × ${ctsN(l)} (${ctsN(metres)} m) from RFD ${rfd}, lot ${lot}`, by: email, at: nowIso } };
      if (s(x.remark)) row.remark = s(x.remark);
      await t.save([put(`${GD_NODE}/fab/${id}`, row)], 'server · cut to size asked');
      return { ok: true, op: 'size', id, metres, text: 'Saved — waits for the production head or accounts head to approve.' };
    }

    // ---------- CUT FOR PRODUCTS ----------
    const thans = lotThans(fab, lot);
    let picked: { than: string; m: number }[] | null = null, q: number;
    if (thans.length) {
      const want = new Set((x.thans || []).map(s));
      picked = thans.filter(th => want.has(th.than));
      const missing = [...want].filter(w => !thans.some(th => th.than === w));
      if (missing.length) throw new Error(`Than ${missing.join(', ')} is not on the shelf of lot ${lot}.`);
      if (!picked.length) throw new Error('Tick the thans that are going to cutting.');
      q = r1(picked.reduce((a, th) => a + th.m, 0));
    } else q = num(x.qty);
    if (!(q > 0)) throw new Error('How many metres are going to cutting?');
    const need = r1(x.lines.reduce((a, l) => a + num(l.metres), 0));
    if (q < need - 0.05) throw new Error(picked
      ? `The thans come to ${nf(q)} m; the ticked products need ${nf(need)} m. Tick another than or fewer products.`
      : `${nf(q)} m is going; the ticked products need ${nf(need)} m. Send more metres or tick fewer products.`);
    if (q > g.rfdLeft + 1e-9) throw new Error(`Lot ${lot} holds ${nf(g.rfdLeft)} m of RFD.`);
    // each line must exist and must not already have been given cloth; its old mark is kept to put back
    const lineWas: Record<string, unknown> = {}, changes: object[] = [];
    for (const l of x.lines) {
      const dem = await t.get(`${FLOW_DEMAND}/${l.key}`);
      if (!dem || typeof dem !== 'object') throw new Error(`The product line ${l.key} is not on the flow any more.`);
      const fr = dem.fabricReady;
      if (fr && (fr.challan || fr.cutEntry)) throw new Error(`${s(l.orderNo) || l.key} already has its cloth (${fr.challan ? 'RFD challan ' + fr.challan : 'cutting entry'}).`);
      lineWas[l.key] = fr || null;
    }
    const row: Row = { id, date: today, lot, fabricType: rfd, txnType: 'ISSUE_TO_CUTTING', qty: q, party: s(x.to) || 'Cutting', bill: '', orderNo: g.poNo || '', done: false, by: email };
    if (picked) row.thans = picked.map(th => th.than);
    if (s(x.remark)) row.remark = s(x.remark);
    row.lines = x.lines.map(l => l.key); row.lineWas = lineWas;
    row.forOrders = [...new Set(x.lines.map(l => s(l.orderNo)).filter(Boolean))].join(', ');
    changes.push(put(`${GD_NODE}/fab/${id}`, row));
    for (const l of x.lines) changes.push(put(`${FLOW_DEMAND}/${l.key}/fabricReady`, { at: nowIso, by: email, what: rfd, metres: r1(num(l.metres)), note: 'Sent to cutting · ' + lot, lot, cutEntry: id }));
    await t.save(changes, 'server · greige sent to cutting');
    return { ok: true, op: 'cut', id, metres: q, lines: row.lines,
      text: `${picked ? nf(picked.length) + ' than(s), ' : ''}${nf(q)} m of RFD ${rfd} from ${lot} sent to cutting for ${row.forOrders || x.lines.length + ' product(s)'}.` };
  }, email);
}
