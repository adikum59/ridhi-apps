/* ACTION · GREIGE DESK, PART 4 — the fabric ledger's own entries: write-offs, RFD opening stock, RFD bought ready, corrections, removal,
 * and the "fulfilled" tick (9 Dec, stock phase part 7).
 *
 * Right: gdledit ("correct the fabric ledger" — what the page's canLedgerEdit asks); admin holds all; never a vendor. Same lock as the rest of
 * the desk ("greige-desk"), every figure read FRESH inside the transaction.
 *   add     DAMAGE (a write-off: needs a reason; greige or RFD by the name typed), OPENING_RFD, PURCHASE_RFD (needs the supplier's bill).
 *           The other kinds are made on their own screens (parts 1–3), exactly as the page sends you there.
 *   edit    correct a row, keeping its id and its place, and what it carries (challan, pieces, thans, products, approval, fulfilled tick).
 *           Rows of a cut to size, cut pieces to a printer, and a cutting entry made FOR products are refused: remove the cutting entry and send again.
 *   delete  take a row off; a cutting entry's products wait for cloth again (their old mark is put back).
 *   done    tick / untick "fulfilled", with who and when.
 * Beyond the page, said plainly: an edit or removal that would leave a lot's greige or RFD below nothing is REFUSED (the page lets it through and
 * the stock goes negative). A fabric name is checked against the desk's own Master pairs; the page prefers the app's Master database when it
 * has one, so a name only that holds is refused here until the two are the same. */

import { txKit, requestKey } from './tx-kit.ts';
import { s, num, nf, isDay, todayIndia, fabQty, fabLots, fabRfdOfGreige, gpoStatus, rfdChNewNo } from '../greige-rules.ts';
import type { Row } from '../greige-rules.ts';
import { GD_NODE, GD_NO_DESK, may, rowsOf, listOf } from './greige-po.ts';
import type { GdDeps } from './greige-po.ts';

export const NOT_LEDGER = 'Writing off and correcting the fabric ledger needs the right to correct it ("Greige Desk — correct the ledger"). Ask an admin.';
const FLOW_DEMAND = 'pt_flowDemand';
const ADD_KINDS = ['DAMAGE', 'OPENING_RFD', 'PURCHASE_RFD'];
const ALL_KINDS = ['RECEIVE_GREIGE', 'ISSUE_TO_RFD', 'RECEIVE_RFD', 'OPENING_RFD', 'PURCHASE_RFD', 'ISSUE_TO_CUTTING', 'DAMAGE'];
const CAN_RETURN = ['RECEIVE_GREIGE', 'RECEIVE_RFD', 'PURCHASE_RFD'];
const BILL_REQUIRED = ['RECEIVE_GREIGE', 'RECEIVE_RFD', 'PURCHASE_RFD'];
const LABEL: Record<string, string> = { RECEIVE_GREIGE: 'Greige received', ISSUE_TO_RFD: 'Greige sent for RFD', RECEIVE_RFD: 'RFD received', OPENING_RFD: 'RFD opening stock',
  PURCHASE_RFD: 'RFD bought (received ready)', ISSUE_TO_CUTTING: 'RFD to cutting', DAMAGE: 'Write-off' };

export type LedgerInput =
  | { op: 'add'; requestId: string; kind: string; date: string; lot: string; fabric: string; qty: number | string; party?: string; bill?: string; remark?: string; returned?: number | string }
  | { op: 'edit'; id: string; date: string; lot: string; fabric: string; qty: number | string; party?: string; bill?: string; poNo?: string; remark?: string; returned?: number | string; final?: boolean }
  | { op: 'delete'; id: string }
  | { op: 'done'; id: string; done: boolean };

const idOk = (v: unknown) => typeof v === 'string' && /^[\w.-]{2,100}$/.test(v);

export function checkLedgerInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (!['add', 'edit', 'delete', 'done'].includes(x.op)) return 'Pick what to do.';
  if (x.op !== 'add' && !idOk(x.id)) return 'Which entry?';
  if (x.op === 'delete') return '';
  if (x.op === 'done') return typeof x.done === 'boolean' ? '' : 'Tick it or untick it.';
  if (x.op === 'add') {
    if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
    if (!ADD_KINDS.includes(x.kind)) return 'Pick what kind of movement this is.';
  }
  if (!isDay(x.date)) return 'Put a date on it.';
  if (!s(x.lot) || s(x.lot).length > 40) return 'Every movement belongs to a lot. Give it one.';
  if (!s(x.fabric) || s(x.fabric).length > 120) return 'Which cloth?';
  if (!(num(x.qty) > 0)) return 'Metres have to be more than nothing.';
  if (num(x.qty) > 9_999_999 || num(x.returned) > 9_999_999 || num(x.returned) < 0) return 'The metres are not valid.';
  if (s(x.party).length > 120 || s(x.bill).length > 80 || s(x.remark).length > 300 || s(x.poNo).length > 60) return 'A box is too long.';
  return '';
}

/** The page's fabNamesFor: which names a kind of entry may use (from the desk's own Master pairs). */
function namesFor(mst: Row[], kind: string): string[] {
  const greige = mst.map(m => s(m.greige)), rfd = mst.map(m => s(m.rfd));
  return (kind === 'RECEIVE_GREIGE' || kind === 'ISSUE_TO_RFD' ? greige : kind === 'DAMAGE' ? rfd.concat(greige) : rfd).filter(Boolean);
}

/** The page's fabEntryCheck. `rows` is the ledger WITHOUT the row being corrected. '' when it is acceptable. */
function entryCheck(e: { kind: string; date: string; lot: string; fabric: string; qty: number; returned: number; poNo: string; party: string; remark: string },
  rows: Row[], mst: Row[], gpos: Row[]): string {
  const { kind, lot, fabric, qty, returned: back } = e;
  if (!ALL_KINDS.includes(kind)) return 'Pick what kind of movement this is.';
  if (!(qty > 0)) return 'Metres have to be more than nothing.';
  if (back) {
    if (!CAN_RETURN.includes(kind)) return 'Cloth can only be sent back on a receipt.';
    if (back >= qty) return `If all ${nf(qty)} m went back, nothing was received — do not write the entry at all.`;
  }
  const poNo = e.poNo.toUpperCase();
  if (kind === 'RECEIVE_GREIGE' && poNo) {
    const po = gpos.find(p => s(p.poNo).toUpperCase() === poNo);
    if (!po) return `There is no greige PO ${poNo}.`;
    if (gpoStatus(po, rows) === 'cancelled') return `PO ${poNo} was cancelled.`;
    const names = (po.lines || []).map((l: Row) => s(l.greige));
    if (!names.some((n: string) => n.toLowerCase() === fabric.toLowerCase())) return `PO ${poNo} is not for ${fabric} — it is for ${names.join(', ')}.`;
  }
  const g = fabLots(rows).find(l => l.lot === lot);
  if (kind === 'RECEIVE_GREIGE') {
    if (g && g.greigeIn > 0) return `Lot ${lot} already has ${nf(g.greigeIn)} m against it. A second receipt into the same lot is how one bale ends up counted twice — open a new lot.`;
    if (!fabRfdOfGreige(mst, fabric)) return `Nobody has said what ${fabric} becomes once it is processed. Masters → fabric type holds the pair; without it, "RFD received" cannot rename the lot.`;
  }
  if (kind === 'ISSUE_TO_RFD') {
    if (!g || g.greigeIn <= 0) return `Lot ${lot} has no greige against it.`;
    if (fabric.toLowerCase() !== s(g.fabricType).toLowerCase() && fabRfdOfGreige(mst, g.fabricType).toLowerCase() === fabric.toLowerCase())
      return `Lot ${lot} is still greige. It goes out as ${g.fabricType}; it comes back as ${fabric}.`;
    if (qty > g.greigeLeft + 1e-9) return `Only ${nf(g.greigeLeft)} m is left in lot ${lot} (${nf(g.greigeIn)} received, ${nf(g.toRfd)} already sent).`;
    if (!e.party) return 'Which processing house is it going to?';
  }
  if (kind === 'RECEIVE_RFD') {
    if (g && g.closed) return `Lot ${lot} was closed when the last challan came in. Nothing more is expected back from the processor on it.`;
    if (!g || g.withProcessor <= 1e-9) return `Lot ${lot} has nothing out at a processor.`;
    if (qty > g.withProcessor + 1e-9) return `Only ${nf(g.withProcessor)} m of lot ${lot} is out there. More has come back than went — check the challan.`;
    const becomes = fabRfdOfGreige(mst, g.fabricType);
    if (becomes && becomes.toLowerCase() !== fabric.toLowerCase()) return `Lot ${lot} was ${g.fabricType}, which comes back as ${becomes}, not ${fabric}.`;
  }
  if (kind === 'DAMAGE') {
    if (!g) return `Lot ${lot} is not in the register.`;
    const isGreige = !!fabRfdOfGreige(mst, fabric), have = isGreige ? g.greigeLeft : g.rfdLeft;
    if (have <= 1e-9) return `Lot ${lot} has no ${isGreige ? 'greige' : 'RFD'} left to write off.`;
    if (qty > have + 1e-9) return `Lot ${lot} holds ${nf(have)} m of ${isGreige ? 'greige' : 'RFD'}.`;
    if (!e.remark) return 'Say what is wrong with it — a write-off needs a reason.';
  }
  if (kind === 'ISSUE_TO_CUTTING') {
    if (!g || g.rfdLeft <= 1e-9) return `Lot ${lot} has no RFD on the shelf.`;
    if (qty > g.rfdLeft + 1e-9) return `Lot ${lot} holds ${nf(g.rfdLeft)} m of RFD.`;
  }
  return '';
}

/** These rows are decided from other screens; the ledger's own correction would drop their size, approval or products (page: ctsLedgerLocked). */
const locked = (r: Row) => r.cutToSize === true || r.txnType === 'CUT_TO_PRINTER' || !!r.cutNo;

/** A lot that was not below nothing must not be after the change. */
function breaks(before: Row[], after: Row[], lots: string[]): string {
  const b = fabLots(before), a = fabLots(after);
  for (const lot of new Set(lots)) {
    const x = b.find(l => l.lot === lot), y = a.find(l => l.lot === lot);
    if (!y) continue;
    if (y.greigeLeft < -1e-9 && (!x || y.greigeLeft < x.greigeLeft - 1e-9)) return `Lot ${lot} would be left with ${nf(y.greigeLeft)} m of greige — less than nothing. Put right what was sent on from it first.`;
    if (y.rfdLeft < -1e-9 && (!x || y.rfdLeft < x.rfdLeft - 1e-9)) return `Lot ${lot} would be left with ${nf(y.rfdLeft)} m of RFD — less than nothing. Put right what was cut or written off from it first.`;
  }
  return '';
}

export async function greigeLedger(email: string, x: LedgerInput, d: GdDeps): Promise<any> {
  const bad = checkLedgerInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!may(p, 'gdledit')) throw new Error(NOT_LEDGER);
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString(), today = todayIndia(nowMs);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('greige-desk');
    const put = (path: string, v: unknown) => ({ k: 'put', p: path, v, t: nowIso });
    const co = await t.get(`${GD_NODE}/co`);
    if (!co || typeof co !== 'object') throw new Error(GD_NO_DESK);
    const fab = rowsOf(await t.get(`${GD_NODE}/fab`));
    const mst = listOf(await t.get(`${GD_NODE}/mst`));

    if (x.op === 'done') {
      const r = fab.find(f => f.id === x.id);
      if (!r) throw new Error('This entry is not in the ledger any more.');
      if (r.approval && r.approval.status === 'pending') throw new Error('This entry is waiting for approval; it cannot be ticked yet.');
      const next: Row = { ...r, done: x.done };
      if (x.done) { next.doneBy = email; next.doneAt = nowIso; } else { delete next.doneBy; delete next.doneAt; }
      await t.save([put(`${GD_NODE}/fab/${r.id}`, next)], 'server · ledger fulfilled tick');
      return { ok: true, op: 'done', id: r.id, done: x.done };
    }

    if (x.op === 'delete') {
      const r = fab.find(f => f.id === x.id);
      if (!r) throw new Error('This entry is not in the ledger any more.');
      if (locked(r)) throw new Error('This entry is decided from the Inventory (cut to size); it cannot be removed here.');
      const rest = fab.filter(f => f.id !== r.id);
      const why = breaks(fab, rest, [s(r.lot)]);
      if (why) throw new Error(why);
      const changes: object[] = [put(`${GD_NODE}/fab/${r.id}`, null)];
      for (const k of (Array.isArray(r.lines) ? r.lines : [])) {
        const dem = await t.get(`${FLOW_DEMAND}/${k}`);
        // only a line still showing THIS entry's mark goes back; a line given other cloth since keeps it
        if (dem && dem.fabricReady && dem.fabricReady.cutEntry === r.id) changes.push(put(`${FLOW_DEMAND}/${k}/fabricReady`, (r.lineWas || {})[k] || null));
      }
      await t.save(changes, 'server · ledger entry removed');
      return { ok: true, op: 'delete', id: r.id, text: `${LABEL[r.txnType] || r.txnType} of ${nf(fabQty(r))} m taken off lot ${r.lot}.` };
    }

    // ---------- add / edit ----------
    const isEdit = x.op === 'edit';
    const prev = isEdit ? fab.find(f => f.id === x.id) : null;
    if (isEdit) {
      if (!prev) throw new Error('This entry is not in the ledger any more.');
      if (locked(prev)) throw new Error('This entry is decided from the Inventory (cut to size); it cannot be corrected here.');
      if (prev.txnType === 'ISSUE_TO_CUTTING' && ((Array.isArray(prev.lines) && prev.lines.length) || (Array.isArray(prev.thans) && prev.thans.length)))
        throw new Error('This cutting entry is for products and thans. Remove it and send to cutting again.');
    }
    const kind = isEdit ? s(prev!.txnType) : (x as any).kind as string;
    const id = isEdit ? prev!.id : `${requestKey(email, 'greige-ledger-add', (x as any).requestId)}-1`;
    if (!isEdit && fab.some(f => f.id === id)) return { ok: true, op: 'add', repeat: true, id, text: 'This request was already saved.' };
    const rows = fab.filter(f => f.id !== id);   // the row being corrected is left out of every balance
    const gpos = kind === 'RECEIVE_GREIGE' ? listOf(await t.get(`${GD_NODE}/gpo`)) : [];
    const date = s(x.date), lot = s(x.lot), fabric = s(x.fabric), qtyTyped = num(x.qty), back = CAN_RETURN.includes(kind) ? num(x.returned) : 0;
    const e = { kind, date, lot, fabric, qty: qtyTyped, returned: back, poNo: kind === 'RECEIVE_GREIGE' && isEdit ? s((x as any).poNo) : '', party: s(x.party), remark: s(x.remark) };
    if (!isEdit && date > today) throw new Error('A movement cannot be dated in the future.');
    let err = entryCheck(e, rows, mst, gpos);
    if (!err && !namesFor(mst, kind).some(n => n.toLowerCase() === fabric.toLowerCase()))
      err = `"${fabric}" is not a fabric in Master data. Pick it from the list (a new fabric is added in Setup → Masters → Fabric type).`;
    let bill = s(x.bill);
    if (!err && BILL_REQUIRED.includes(kind) && !bill) err = { RECEIVE_GREIGE: 'Supplier challan no.', RECEIVE_RFD: 'Processor’s challan no.', PURCHASE_RFD: 'Supplier challan / bill no.' }[kind] + ' is required.';
    if (!err && kind === 'ISSUE_TO_RFD') {
      if (!bill) bill = rfdChNewNo(co, rows);
      const twin = rows.find(f => f.txnType === 'ISSUE_TO_RFD' && s(f.bill).toUpperCase() === bill.toUpperCase() && f.lot !== lot);
      if (twin && (twin.party !== e.party || twin.date !== date)) err = `RFD challan ${bill} already belongs to ${twin.lot} to ${twin.party}.`;
    }
    if (err) throw new Error(err);

    // greige comes back as the RFD fabric it was bought for
    let cloth = fabric;
    if (kind === 'RECEIVE_RFD') { const g = fabLots(rows).find(l => l.lot === lot); const becomes = g ? fabRfdOfGreige(mst, g.fabricType) : ''; if (becomes) cloth = becomes; }
    const row: Row = { id, date, lot, fabricType: cloth, txnType: kind, qty: qtyTyped, party: e.party, bill, orderNo: e.poNo || (prev ? s(prev.orderNo) : ''), done: prev ? !!prev.done : false };
    if (!isEdit) row.by = email;
    if (prev) {   // what the row carries survives a correction
      for (const k of ['chId', 'vehicle', 'lr', 'pieces', 'by', 'doneBy', 'doneAt', 'lines', 'lineWas', 'forOrders', 'thans', 'bales', 'baleM', 'at'])
        if (prev[k] != null) row[k] = prev[k];
      if (prev.approval && kind === 'RECEIVE_RFD') row.approval = prev.approval;
    }
    if (kind === 'RECEIVE_RFD') row.final = (x as any).final === undefined ? (prev ? prev.final !== false : true) : !!(x as any).final;
    if (back > 0) { row.gross = qtyTyped; row.returned = back; row.qty = qtyTyped - back; }
    if (e.remark) row.remark = e.remark;
    if (kind === 'DAMAGE') { row.note = e.remark; row.state = fabRfdOfGreige(mst, fabric) ? 'GREIGE' : 'RFD'; }

    const after = rows.concat([row]);
    const why = isEdit ? breaks(fab, after, [lot, s(prev!.lot)]) : '';
    if (why) throw new Error(why);
    await t.save([put(`${GD_NODE}/fab/${id}`, row)], isEdit ? 'server · ledger entry corrected' : 'server · ledger entry added');
    return { ok: true, op: x.op, id, text: isEdit
      ? `Lot ${lot} corrected — ${LABEL[kind]}, ${fabQty(prev) !== row.qty ? nf(fabQty(prev)) + ' m → ' + nf(row.qty) + ' m' : nf(row.qty) + ' m'}.`
      : `${LABEL[kind]} · lot ${lot} · ${nf(qtyTyped)} m written to the register.` };
  }, email);
}
