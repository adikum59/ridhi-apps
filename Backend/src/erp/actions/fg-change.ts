/* ACTION · FINISHED GOODS, CHANGING AND REMOVING — edit one movement, change many, delete one or many, correct a SKU's count (9 Dec, stock phase part 4).
 *
 * Today (Replenish-App/src/app/inventory/fg-change-remove.js, fg-corrections.js) the page works out the new row, the below-zero check and the
 * delete plan against ITS copy of the ledger and writes with ptPatch. Here, as the signed-in person, in ONE database transaction each:
 *   1. the right by the server: "Can edit finished goods" (fgiEdit) or admin; never a vendor
 *   2. every SKU the change touches is locked (sorted, so two requests cannot wait on each other) and its ledger read FRESH
 *   3. the page's rules, in its words: a marker cannot be edited; a transfer / FBA return / acted-on FBA dispatch keeps its pieces and SKU;
 *      a change may not push a SKU below zero unless it already was and the change makes it no worse; a delete follows ONE plan
 *      (a transfer takes its markers and gives its pieces back to the press row; an FBA dispatch takes its returns; a return alone takes its
 *      pieces off the dispatch; a movement shipped on an FBA list is never deleted here)
 *   4. what a row said before is kept: every edit appends { at, by, was } to its `edits`, and only the changed fields are written
 * `dry: true` on a delete answers what WOULD go (the page's confirmation) and writes nothing.
 * NOT HERE (said, not hidden): changing the KIND of a movement (delete it and enter it again); changing pieces or SKU of a Send-to-FBA row
 * (the FBA-lists check is not on this server); raising an issue's pieces / changing its SKU or deleting a return from FBA unless the store-share
 * check is given (as in fg-entry); an order-number change on a receive unless the receipt order check is given. Each is refused in plain words. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf, CHANGED } from './tx-kit.ts';
import { fgStock } from './fg-store.ts';
import type { FgEntryChecks } from '../fg-entry-page.ts';

export const FGI_NO_EDIT = 'Only somebody with "Can edit finished goods" (or an admin) can change the store. Ask an admin to tick it in Sellora → Settings → Access.';
export interface Perms { admin?: boolean; vendor?: boolean; fgiEdit?: boolean }
export interface ChangeDeps extends Partial<Pick<FgEntryChecks, 'recvOrderCheck' | 'shareRefusal'>> {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
}
export interface EditFields { date?: string; reason?: string; remarks?: string; who?: string; sku?: string; qty?: number | string; orderNo?: string; txnType?: string }
export type ChangeInput =
  | ({ op: 'edit'; id: string } & EditFields)
  | { op: 'bulk-edit'; ids: string[]; date?: string; who?: string; reason?: string; remarks?: string }
  | { op: 'delete'; ids?: string[]; skus?: string[]; dry?: boolean }
  | { op: 'sku-edit'; requestId: string; sku: string; count?: number | string; reason?: string; reorder?: number | string | null; tag?: string }
  | { op: 'sku-bulk-edit'; skus: string[]; reorder?: number | string; tag?: string };

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const num = (v: unknown) => { const n = parseFloat(String(v)); return isFinite(n) ? n : 0; };
const nf = (n: number) => Number(n).toLocaleString('en-US');
const idOk = (v: unknown) => /^[A-Za-z0-9_.-]{1,100}$/.test(s(v));
const TAGS = ['', 'Listed', 'Need listing', 'Discontinue', 'Etsy'];
const KINDS: Record<string, { dir: number }> = { RECEIVE: { dir: 1 }, ISSUE: { dir: -1 }, FBA: { dir: -1 } };
export const CHANGE_MAX = 500;

export const rowId = (r: any) => s(r && (r._id || r.id));
const isMarker = (r: any) => !!r && (r.txnType === 'RECEIPT_CONFIRM' || r.txnType === 'RETURN_TO_PRESS');
/** a ledger date as yyyy-mm-dd: the page writes dd/mm/yyyy, older rows may be ISO */
export const isoOf = (d: unknown) => { const v = s(d); const m = v.match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
const dmy = (iso: string) => { const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? `${m[3]}/${m[2]}/${m[1]}` : iso; };
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;

/** What a row does to its SKU's balance, signed (page: fgiEffect). Markers and pieces still in transit do nothing. */
export function effectOf(r: any): number {
  if (!r) return 0;
  const q = num(r.qty);
  switch (r.txnType) {
    case 'OPENING': case 'RECEIVE': case 'FBA_RETURN': return q;
    case 'TRANSFER_IN': return (r.confirmed === true && r.reversed !== true) ? q : 0;
    case 'ISSUE': case 'FBA': return -q;
    default: return 0;
  }
}
/** Why a row's pieces, SKU and type cannot be changed, or '' (page: fgiEditLocked). */
export function editLocked(r: any): string {
  if (r.txnType === 'TRANSFER_IN') return 'A transfer from press: its pieces and SKU are what the press entry gave up, so only the date, reason and note can change here.';
  if (r.txnType === 'FBA_RETURN') return 'Pieces returned by the FBA team: the dispatch they came back from carries the same figure, so only the date, reason and note can change. Delete the return to undo it.';
  if (r.txnType === 'FBA' && (r.fbaAcceptedAt || r.fbaShippedAt || num(r.fbaReturned) > 0))
    return 'The FBA team has already acted on this dispatch, so its pieces, SKU and type are fixed. Undo their step in FBA Dispatch to change them; the date, reason and note can still change.';
  return '';
}

export function checkChange(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  const ids = (v: unknown) => Array.isArray(v) && v.length > 0 && v.length <= CHANGE_MAX && v.every(idOk);
  switch (x.op) {
    case 'edit':
      if (!idOk(x.id)) return 'Which movement?';
      for (const k of ['date', 'reason', 'remarks', 'who', 'sku', 'orderNo']) if (s(x[k]).length > 300) return `${k} is too long.`;
      if (x.date !== undefined && x.date !== '' && !isDay(s(x.date))) return 'Put in the date.';
      if (x.qty !== undefined && !(Number.isInteger(num(x.qty)) && Math.abs(num(x.qty)) <= 1_000_000)) return 'Pieces must be a whole number.';
      return '';
    case 'bulk-edit':
      if (!ids(x.ids)) return `Tick between 1 and ${CHANGE_MAX} movements.`;
      if (x.date && !isDay(s(x.date))) return 'Put in the date.';
      if (!s(x.date) && !s(x.who) && !s(x.reason) && !s(x.remarks)) return 'Nothing to change — every box is empty.';
      return ['who', 'reason', 'remarks'].some(k => s(x[k]).length > 300) ? 'A box is too long.' : '';
    case 'delete':
      if (x.ids !== undefined && !ids(x.ids)) return `Tick between 1 and ${CHANGE_MAX} movements.`;
      if (x.skus !== undefined && !(Array.isArray(x.skus) && x.skus.length > 0 && x.skus.length <= 100 && x.skus.every((k: unknown) => uc(k) && uc(k).length <= 60))) return 'Which SKUs?';
      return x.ids === undefined && x.skus === undefined ? 'Nothing is ticked.' : '';
    case 'sku-edit':
      if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
      if (!uc(x.sku) || uc(x.sku).length > 60) return 'Which SKU?';
      if (x.count !== undefined && x.count !== '' && !(Number.isInteger(num(x.count)) && num(x.count) >= 0 && num(x.count) <= 10_000_000)) return 'The counted figure has to be a whole number, zero or more.';
      if (x.tag !== undefined && !TAGS.includes(s(x.tag))) return 'That tag is not one of the list.';
      return s(x.reason).length > 300 ? 'The reason is too long.' : '';
    case 'sku-bulk-edit':
      if (!(Array.isArray(x.skus) && x.skus.length > 0 && x.skus.length <= CHANGE_MAX && x.skus.every((k: unknown) => uc(k) && uc(k).length <= 60))) return 'Tick at least one SKU.';
      if (x.tag !== undefined && !TAGS.includes(s(x.tag))) return 'That tag is not one of the list.';
      if (x.tag === undefined && (x.reorder === undefined || s(x.reorder) === '')) return 'Nothing to change — pick a tag or put in a re-order level.';
      return s(x.reorder) !== '' && !(num(x.reorder) >= 0) ? 'The re-order level has to be zero or more.' : '';
    default: return 'Pick what to do.';
  }
}

const skuRows = async (t: ReturnType<typeof txKit>, sku: string) => valuesOf(await t.get('pt_fgiLedger', 'sku', sku)).filter(r => uc(r.sku) === sku);
export async function lockSkus(t: ReturnType<typeof txKit>, skus: Iterable<string>) { for (const k of [...new Set([...skus].map(uc).filter(Boolean))].sort()) await t.lock('fg-sku:' + k); }

/** The edit of ONE row, worked out against fresh rows. Returns what to write and say; throws the page's words. Shared with the correction requests. */
export async function planEdit(t: ReturnType<typeof txKit>, sql: Sql, r: any, input: EditFields, d: ChangeDeps, by: string, nowIso: string, extra: { requestedBy?: string } = {}) {
  if (isMarker(r)) throw new Error('That row is a marker for a transfer and cannot be edited.');
  const id = rowId(r), locked = editLocked(r), has = (k: keyof EditFields) => input[k] !== undefined && input[k] !== null;
  if (has('txnType') && input.txnType !== r.txnType) throw new Error('The kind of movement is not changed here — delete the movement and enter it again.');
  if (locked && ['sku', 'qty'].some(f => has(f as keyof EditFields) && String(f === 'sku' ? uc(input.sku) : num(input.qty)) !== String(f === 'sku' ? uc(r.sku) : num(r.qty)))) throw new Error(locked);
  const next: Record<string, any> = {};
  const isoWas = isoOf(r.date) || s(r.createdAt).slice(0, 10);
  if (has('date') && s(input.date) && s(input.date) !== isoWas) next.date = dmy(s(input.date));
  if (has('reason')) next.reason = s(input.reason);
  if (has('remarks')) next.remarks = s(input.remarks);
  if (!locked) {
    next.sku = uc(has('sku') ? input.sku : r.sku);
    next.qty = has('qty') ? Math.trunc(num(input.qty)) : num(r.qty);
    if (!next.sku) throw new Error('Put in the SKU.');
    if (next.sku !== uc(r.sku) && !valuesOf(await t.get('pt_masterDB', 'sku', next.sku)).some(x => uc(x.sku) === next.sku)) throw new Error(`${next.sku} is not in the master database.`);
    if (r.txnType === 'OPENING' ? next.qty === 0 : next.qty < 1) throw new Error(r.txnType === 'OPENING' ? 'Put in the pieces — a correction may be negative, but not zero.' : 'Put in how many pieces.');
  }
  const kind = KINDS[r.txnType];
  if (kind) {
    const who = s(has('who') ? input.who : (r.issuedFor || r.receivedFrom));
    if (!who) throw new Error(kind.dir < 0 ? 'Say who or what these are for.' : 'Say where these came from.');
    next[kind.dir < 0 ? 'issuedFor' : 'receivedFrom'] = who;
  }
  const after = { ...r, ...next };
  // the pieces of a send to FBA, and more pieces / another SKU on an issue, need checks this server does not have yet
  const piecesMoved = !locked && (uc(after.sku) !== uc(r.sku) || num(after.qty) !== num(r.qty));
  if (piecesMoved && r.txnType === 'FBA') throw new Error('The pieces and SKU of a send to FBA are changed on FBA Dispatch — the FBA-lists check is not on this server yet, so nothing was saved.');
  const rowsOfSku = new Map<string, any[]>();
  for (const k of new Set([uc(r.sku), uc(after.sku)])) rowsOfSku.set(k, await skuRows(t, k));
  if (piecesMoved && r.txnType === 'ISSUE' && (uc(after.sku) !== uc(r.sku) || num(after.qty) > num(r.qty))) {
    if (!d.shareRefusal) throw new Error('Raising an issue, or moving it to another SKU, needs the store-share check, which is not on this server yet — nothing was saved.');
    const kept = await d.shareRefusal(sql, rowsOfSku.get(uc(after.sku)) || [], [{ sku: uc(after.sku), qty: uc(after.sku) === uc(r.sku) ? num(after.qty) - num(r.qty) : num(after.qty), orders: r.orders || [] }]);
    if (kept) throw new Error(kept);
  }
  if (r.txnType === 'RECEIVE' && has('orderNo') && uc(input.orderNo) !== uc(r.orderNo)) {
    const ord = uc(input.orderNo);
    if (!ord) { if (r.orderNo) throw new Error('A receive needs the order it belongs to.'); }
    else {
      if (!d.recvOrderCheck) throw new Error('The order check for a receipt is not on this server yet, so the order cannot be changed here — nothing was saved.');
      const others = (rowsOfSku.get(uc(after.sku)) || []).filter(x => rowId(x) !== id);
      const c = await d.recvOrderCheck(others, { sku: uc(after.sku), qty: next.qty ?? num(r.qty), orderNo: ord, pick: '', extFrom: '', extQty: '', over: '' });
      if (c.err) throw new Error(c.err);
      next.orderNo = c.orderNo || ord; next.orderSource = c.orderSource || 'external';
    }
  }
  // the balance after, for every SKU the edit touches: not below zero unless it already was and this makes it no worse
  const hit = new Map<string, number>();
  hit.set(uc(r.sku), -effectOf(r));
  hit.set(uc(after.sku), (hit.get(uc(after.sku)) || 0) + effectOf(after));
  for (const [sku, dl] of hit) {
    const before = fgStock(rowsOfSku.get(sku) || [], sku).current, then = before + dl;
    if (then < 0 && then < before) throw new Error(`You don't have enough stock — that would take ${sku} to ${nf(then)}, below zero. The India Store has ${nf(before)} piece(s) now.`);
  }
  const was: Record<string, any> = {}, writes: Record<string, any> = {};
  for (const f of Object.keys(next)) {
    const old = r[f] == null ? '' : r[f];
    if (String(old) === String(next[f])) continue;
    was[f] = old; writes[f] = next[f];
  }
  if (!Object.keys(was).length) throw new Error('Nothing was changed.');
  const edits = (Array.isArray(r.edits) ? r.edits : []).concat({ at: nowIso, by, was, ...(extra.requestedBy ? { requestedBy: extra.requestedBy } : {}) });
  writes.edits = edits;
  const changes = Object.entries(writes).map(([f, v]) => ({ k: 'put', p: `pt_fgiLedger/${id}/${f}`, v, t: nowIso }));
  return { changes, was, sku: uc(after.sku), stockAfter: fgStock((rowsOfSku.get(uc(after.sku)) || []).map(x => rowId(x) === id ? { ...x, ...writes } : x), uc(after.sku)).current };
}

/** The delete plan (page: fgiDeletePlan), against fresh rows. */
export async function planDelete(t: ReturnType<typeof txKit>, ids: string[], d: ChangeDeps, nowIso: string) {
  const byId = new Map<string, any>(), all: any[] = [];
  const need = new Set<string>();
  for (const id of ids) { const r = await t.get('pt_fgiLedger/' + id); if (r && r.txnType) { r._id = r._id || id; byId.set(id, r); need.add(uc(r.sku)); } }
  await lockSkus(t, need);
  byId.clear();
  const rowsBySku = new Map<string, any[]>();
  for (const sku of need) {
    const rows = await skuRows(t, sku); rowsBySku.set(sku, rows);
    for (const r of rows) { all.push(r); byId.set(rowId(r), r); }
  }
  const want = new Set(ids), gone = new Set<string>(), refused: { id: string; sku: string; why: string }[] = [], notes: string[] = [];
  const pressBack = new Map<string, number>(), fbaBack = new Map<string, number>(), changes: any[] = [];
  const take = (id: string) => { gone.add(id); changes.push({ k: 'put', p: 'pt_fgiLedger/' + id, v: null, t: nowIso }); };
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) { refused.push({ id, sku: '', why: 'gone already' }); continue; }
    if (gone.has(id)) continue;
    if (r.fbaListId) { refused.push({ id, sku: uc(r.sku), why: 'this was shipped on an FBA list — undo the shipment on FBA Dispatch' }); continue; }
    if (isMarker(r)) { if (!want.has(s(r.linkedTransferId))) refused.push({ id, sku: uc(r.sku), why: 'a marker for a transfer, not a movement of its own — delete the transfer itself and this goes with it' }); continue; }
    if (r.txnType === 'FBA_RETURN') {
      const parent = byId.get(s(r.linkedFbaId));
      if (!want.has(s(r.linkedFbaId)) || (parent && parent.fbaListId)) {
        if (parent && parent.fbaShippedAt && !parent.fbaListId) { refused.push({ id, sku: uc(r.sku), why: 'the rest of that FBA dispatch is already shipped — undo the shipment in FBA Dispatch first' }); continue; }
        if (!d.shareRefusal) { refused.push({ id, sku: uc(r.sku), why: 'deleting a return from FBA sends pieces to FBA again, and the store-share check is not on this server yet' }); continue; }
        if (parent) fbaBack.set(rowId(parent), (fbaBack.get(rowId(parent)) || 0) + num(r.qty));
      }
    }
    take(id);
    if (r.txnType === 'TRANSFER_IN') {
      for (const x of all) if (x && s(x.linkedTransferId) === id) take(rowId(x));
      if (!r.reversed && s(r.fromPress)) pressBack.set(s(r.fromPress), (pressBack.get(s(r.fromPress)) || 0) + num(r.qty));
    }
    if (r.txnType === 'FBA') {
      for (const x of all) if (x && x.txnType === 'FBA_RETURN' && s(x.linkedFbaId) === id) take(rowId(x));
      if (r.fbaShippedAt) notes.push(`${uc(r.sku)}: the FBA team marked this dispatch SHIPPED${r.fbaShipment ? ' (' + r.fbaShipment + ')' : ''} — deleting it puts those pieces back in the store.`);
      else if (r.fbaAcceptedAt) notes.push(`${uc(r.sku)}: the FBA team had already accepted this dispatch.`);
    }
  }
  for (const [pid, q] of fbaBack) if (!gone.has(pid)) changes.push({ k: 'put', p: `pt_fgiLedger/${pid}/fbaReturned`, v: Math.max(0, num(byId.get(pid).fbaReturned) - q), t: nowIso });
  const delta = new Map<string, number>();
  for (const id of gone) { const r = byId.get(id); delta.set(uc(r.sku), (delta.get(uc(r.sku)) || 0) - effectOf(r)); }
  const skus = [...delta.keys()].map(sku => { const before = fgStock(rowsBySku.get(sku) || [], sku).current; return { sku, before, after: before + delta.get(sku)! }; });
  return { changes, gone: [...gone], refused, notes, skus, pressBack, rows: [...gone].map(id => byId.get(id)) };
}

type Plan = Awaited<ReturnType<typeof planDelete>>;
/** The page's refusals before a delete is written: nothing to delete, or a SKU taken below zero. */
export function refuseDelete(plan: Plan) {
  if (!plan.gone.length) throw new Error(plan.refused.length ? 'Nothing could be deleted: ' + plan.refused[0].why + '.' : 'Nothing is ticked.');
  const short = plan.skus.filter(k => k.after < 0 && k.after < k.before);
  if (short.length) throw new Error(`That would take ${short.map(k => `${k.sku} to ${nf(k.after)}`).join(', ')} — below zero. Those pieces have already left the store, so the movement that took them out has to go first (or be corrected) — a store cannot hold less than nothing.`);
}
/** A deleted transfer gives its pieces back to the press row (compare-and-set), or they are lost to both sides. */
export async function givePressBack(t: ReturnType<typeof txKit>, plan: Plan) {
  for (const [key, q] of plan.pressBack) {
    await t.lock('fg-press:' + key);
    const press: any = await t.get('pt_pressInventory/' + key);
    if (!press) { plan.notes.push(`A press entry (${key}) could not be found, so nothing was given back to it — check Press Inventory.`); continue; }
    if ((await t.cas('pt_pressInventory/' + key, press, { ...press, transferredQty: Math.max(0, num(press.transferredQty) - q) })) === CHANGED)
      throw new Error('A press row was changed by someone else — nothing was saved. Refresh and try again.');
  }
}

const allowed = async (email: string, d: ChangeDeps) => {
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || p.fgiEdit === true)) throw new Error(FGI_NO_EDIT);
};

export async function fgChange(email: string, x: ChangeInput, d: ChangeDeps): Promise<any> {
  const bad = checkChange(x);
  if (bad) throw new Error(bad);
  await allowed(email, d);
  const nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);

    if (x.op === 'edit') {
      const first = await t.get('pt_fgiLedger/' + x.id);
      if (!first || !first.txnType) throw new Error('That movement is gone — somebody deleted it.');
      await lockSkus(t, [s(first.sku), s(x.sku)]);
      const r = await t.get('pt_fgiLedger/' + x.id);   // read again under the lock: an FBA dispatch is the one row somebody else writes to
      if (!r || !r.txnType) throw new Error('That movement is gone — somebody deleted it.');
      r._id = r._id || x.id;
      const { op: _o, id: _i, ...fields } = x;
      const p = await planEdit(t, sql, r, fields, d, email, nowIso);
      await t.save(p.changes, 'server · finished goods edit');
      return { ok: true, op: 'edit', id: x.id, changed: Object.keys(p.was), text: `Changed: ${Object.keys(p.was).join(', ')} on ${uc(r.sku)} · ${p.sku} now reads ${nf(p.stockAfter)}.` };
    }

    if (x.op === 'bulk-edit') {
      const rows: any[] = [];
      for (const id of x.ids) { const r = await t.get('pt_fgiLedger/' + id); if (r && r.txnType) { r._id = r._id || id; rows.push(r); } }
      await lockSkus(t, rows.map(r => r.sku));
      const changes: object[] = [], touched: string[] = [];
      let noWho = 0;
      for (const id of new Set(rows.map(rowId))) {
        const r = await t.get('pt_fgiLedger/' + id);
        if (!r || isMarker(r)) continue;
        const was: Record<string, any> = {}, set: Record<string, any> = {};
        if (s(x.date) && dmy(s(x.date)) !== r.date) { was.date = r.date || ''; set.date = dmy(s(x.date)); }
        if (s(x.reason) && s(x.reason) !== (r.reason || '')) { was.reason = r.reason || ''; set.reason = s(x.reason); }
        if (s(x.remarks) && s(x.remarks) !== (r.remarks || '')) { was.remarks = r.remarks || ''; set.remarks = s(x.remarks); }
        if (s(x.who)) {
          const k = KINDS[r.txnType];
          if (!k) noWho++;
          else { const f = k.dir < 0 ? 'issuedFor' : 'receivedFrom'; if (s(x.who) !== (r[f] || '')) { was[f] = r[f] || ''; set[f] = s(x.who); } }
        }
        if (!Object.keys(set).length) continue;
        for (const [f, v] of Object.entries(set)) changes.push({ k: 'put', p: `pt_fgiLedger/${id}/${f}`, v, t: nowIso });
        changes.push({ k: 'put', p: `pt_fgiLedger/${id}/edits`, v: (Array.isArray(r.edits) ? r.edits : []).concat({ at: nowIso, by: email, was }), t: nowIso });
        touched.push(String(id));
      }
      if (!touched.length) throw new Error('Every ticked row already says that — nothing to change.');
      await t.save(changes, 'server · finished goods bulk edit');
      return { ok: true, op: 'bulk-edit', changed: touched.length, noWho, text: `${nf(touched.length)} movement(s) changed${noWho ? ` · the name was left alone on ${nf(noWho)} row(s) that are not a receive, issue or FBA dispatch` : ''} · no balance moved, because no pieces changed.` };
    }

    if (x.op === 'delete') {
      let ids = x.ids || [];
      if (x.skus) {
        const want = new Set(x.skus.map(uc));
        for (const k of want) for (const r of await skuRows(t, k)) ids = ids.concat(rowId(r));
        ids = [...new Set(ids)];
        if (!ids.length) throw new Error('Those SKUs have no movements to delete.');
      }
      const plan = await planDelete(t, ids, d, nowIso);
      const out = { ok: true, op: 'delete', gone: plan.gone, refused: plan.refused, notes: plan.notes, skus: plan.skus, pressBack: Object.fromEntries(plan.pressBack) };
      if (x.dry) return { ...out, dry: true };
      refuseDelete(plan);
      await givePressBack(t, plan);
      await t.save(plan.changes, 'server · finished goods delete');
      return { ...out, notes: plan.notes, text: `Deleted ${nf(plan.gone.length)} movement(s) across ${nf(plan.skus.length)} SKU(s)${plan.refused.length ? ` · ${nf(plan.refused.length)} left alone (${plan.refused[0].why})` : ''}.` };
    }

    if (x.op === 'sku-edit') {
      const sku = uc(x.sku);
      await lockSkus(t, [sku]);
      const rows = await skuRows(t, sku), cur = fgStock(rows, sku).current;
      const key = requestKey(email, 'fg-sku-edit', x.requestId), adjId = 'ADJ-' + key;
      if (await t.get('pt_fgiLedger/' + adjId)) return { ok: true, op: 'sku-edit', repeat: true, sku };
      const count = x.count === undefined || x.count === '' ? cur : Math.trunc(num(x.count)), diff = count - cur;
      if (diff && !s(x.reason)) throw new Error(`That changes ${sku} by ${diff > 0 ? '+' : ''}${nf(diff)} — say why (a count, damage found…).`);
      const set: any = (await t.get('pt_fgiSettings/' + sku)) || {};
      const reorder = x.reorder === undefined ? (set.reorder ?? null) : (s(x.reorder) !== '' && num(x.reorder) > 0 ? num(x.reorder) : null);
      const remark = x.tag === undefined ? s(set.remark) : s(x.tag);
      const setChanged = String(reorder ?? '') !== String(set.reorder ?? '') || remark !== s(set.remark);
      if (!diff && !setChanged) throw new Error('Nothing was changed.');
      const changes: object[] = [];
      if (diff) changes.push({ k: 'put', p: 'pt_fgiLedger/' + adjId, t: nowIso, v: { _id: adjId, txnType: 'OPENING', adjust: true, sku, qty: diff, date: dmy(new Date(d.now() + 330 * 60000).toISOString().slice(0, 10)),
        reason: s(x.reason), receivedFrom: 'Stock count', remarks: `counted ${count}, the ledger said ${cur}`, createdAt: nowIso, createdBy: email } });
      if (setChanged) changes.push({ k: 'put', p: 'pt_fgiSettings/' + sku, t: nowIso, v: { reorder, remark, at: nowIso, by: email } });
      await t.save(changes, 'server · finished goods sku edit');
      return { ok: true, op: 'sku-edit', sku, diff, text: `${sku}: ` + [diff ? `stock corrected by ${diff > 0 ? '+' : ''}${nf(diff)} to ${nf(count)}` : '', setChanged ? 're-order level and tag saved' : ''].filter(Boolean).join(' · ') + '.' };
    }

    // sku-bulk-edit
    const skus = [...new Set(x.skus.map(uc))];
    const keepTag = x.tag === undefined, hasRo = x.reorder !== undefined && s(x.reorder) !== '', n = num(x.reorder);
    const changes: object[] = [];
    for (const sku of skus) {
      if (!keepTag) changes.push({ k: 'put', p: `pt_fgiSettings/${sku}/remark`, v: s(x.tag), t: nowIso });
      if (hasRo) changes.push({ k: 'put', p: `pt_fgiSettings/${sku}/reorder`, v: n > 0 ? n : null, t: nowIso });
      changes.push({ k: 'put', p: `pt_fgiSettings/${sku}/at`, v: nowIso, t: nowIso }, { k: 'put', p: `pt_fgiSettings/${sku}/by`, v: email, t: nowIso });
    }
    await t.save(changes, 'server · finished goods sku bulk edit');
    return { ok: true, op: 'sku-bulk-edit', changed: skus.length, text: `${nf(skus.length)} SKU(s) changed${!keepTag ? ` · tag ${s(x.tag) ? '"' + s(x.tag) + '"' : 'cleared'}` : ''}${hasRo ? ` · re-order level ${n > 0 ? nf(n) : 'cleared'}` : ''}.` };
  }, email);
}
