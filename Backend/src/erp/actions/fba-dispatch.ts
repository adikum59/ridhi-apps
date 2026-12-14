/* ACTION · FBA DISPATCH — accept, ship (one, many, or from an Excel's matches), return to the store, undo a step (9 Dec, stock phase part 5).
 *
 * Today (Replenish-App/src/app/inventory/fba-dispatch.js and fba-ship-excel.js) the browser reads each dispatch again, works out its
 * state and writes field patches on pt_fgiLedger/<id>. Here, as the signed-in person, in ONE transaction under the SAME lock as the FBA
 * lists ("fba-lists": a list keeps pieces from the same stock a return puts back, so they must see each other):
 *   the right: the FBA Dispatch section or admin; never a vendor
 *   every dispatch is read again inside the lock; one that is deleted or no longer in the right state is LEFT ALONE and said
 *   (the page's "left alone: 2 already shipped"); nothing done at all → refused with that sentence
 *   ACCEPT   waiting → accepted
 *   SHIP     waiting/accepted → shipped under a shipment id and date (an admin may use any past day, others 60 days back; never future).
 *            One dispatch may ship fewer pieces than are open: the rest come back to the store as an FBA_RETURN row (a reason is
 *            required) tagged fbaShipBack = the shipment, so undoing the shipment takes it back out. Excel: whole dispatches only.
 *   RETURN   waiting/accepted (or shipped by an FBA list whose record has been removed) → the pieces go back to the store as an
 *            FBA_RETURN row naming the dispatch (linkedFbaId); the dispatch keeps the running total fbaReturned
 *   UNDO     shipped → accepted (a part shipment's leftover return row is taken out with it, if the store still has those pieces and
 *            the page's release rules allow the pieces to go back to FBA), accepted → waiting; a shipment an FBA list made is
 *            undone with its whole list (fba-list · undo), and a return is undone by deleting it in Finished Goods
 * Ids come from the request (FBR-<key>-<n>), so a repeat of a return or part shipment writes nothing twice. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';
import { fgStock } from './fg-store.ts';
import type { FbaChecks } from '../fba-list-page.ts';
import { FBL_PATH, FBL_DONE_PATH, FBA_NO_RIGHT } from './fba-lists.ts';
import type { Perms } from './fba-lists.ts';

const SHOP_RELEASES = 'pt_fgiSettings/_shopHold/releases';
const BACK_DAYS = 60;
export interface DispatchDeps extends Partial<FbaChecks> {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
}
export type DispatchInput =
  | { op: 'accept'; ids: string[] }
  | { op: 'ship'; requestId: string; items: { id: string; shipment: string; date?: string; qty?: number; reason?: string }[]; note?: string; via?: 'excel' }
  | { op: 'return'; requestId: string; ids: string[]; reason: string; qty?: number; remarks?: string }
  | { op: 'undo'; id: string };

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const num = (v: unknown) => { const n = parseFloat(String(v)); return isFinite(n) ? n : 0; };
const nf = (n: number) => Number(n).toLocaleString('en-US');
const dmy = (iso: string) => iso.split('-').reverse().join('/');
const todayIndia = (now: number) => new Date(now + 330 * 60000).toISOString().slice(0, 10);
const idOk = (v: unknown) => typeof v === 'string' && /^[\w.-]{2,100}$/.test(v);

export const PILL: Record<string, string> = { waiting: 'waiting', accepted: 'accepted', shipped: 'shipped', returned: 'returned', sheet: 'from the sheet' };
/** The page's fbaState: where a dispatch stands, from its own fields. */
export function dispatchState(r: any): { st: string; qty: number; returned: number; open: number } {
  const qty = num(r.qty), returned = Math.min(qty, Math.max(0, num(r.fbaReturned))), open = qty - returned;
  const legacy = /^sheet/i.test(s(r.source)) && !(r.fbaAcceptedAt || r.fbaShippedAt || num(r.fbaReturned));
  const st = legacy ? 'sheet' : open <= 0 ? 'returned' : r.fbaShippedAt ? 'shipped' : r.fbaAcceptedAt ? 'accepted' : 'waiting';
  return { st, qty, returned, open };
}

export function checkDispatchInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (!['accept', 'ship', 'return', 'undo'].includes(x.op)) return 'Pick what to do with the dispatch.';
  const reqId = () => (typeof x.requestId === 'string' && x.requestId.length >= 8 && x.requestId.length <= 100) ? '' : 'The request has no id (requestId). Refresh the page and try again.';
  if (x.op === 'undo') return idOk(x.id) ? '' : 'Which dispatch?';
  if (x.op === 'accept' || x.op === 'return') {
    if (!Array.isArray(x.ids) || !x.ids.length) return 'Tick at least one dispatch.';
    if (x.ids.length > 300 || !x.ids.every(idOk)) return 'Too many dispatches, or an id is not valid.';
    if (x.op === 'accept') return '';
    if (reqId()) return reqId();
    if (!s(x.reason)) return 'Say why these are not going to Amazon.';
    if (s(x.reason).length > 300 || s(x.remarks).length > 300) return 'The reason or note is too long.';
    if (x.qty != null && (x.ids.length !== 1 || !Number.isInteger(x.qty) || x.qty < 1)) return 'Put in how many pieces are coming back.';
    return '';
  }
  if (reqId()) return reqId();
  if (!Array.isArray(x.items) || !x.items.length) return 'Tick at least one dispatch.';
  if (x.items.length > 300) return 'Too many dispatches in one shipment.';
  for (const it of x.items) {
    if (!it || !idOk(it.id)) return 'A dispatch id is not valid.';
    if (!s(it.shipment)) return 'Put in the shipment id — a shipment nobody can trace is not a shipment.';
    if (s(it.shipment).length > 100) return 'The shipment id is too long.';
    if (it.date != null && it.date !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(s(it.date))) return 'Ship date: put in a date.';
    if (it.qty != null && (x.items.length !== 1 || !Number.isInteger(it.qty) || it.qty < 1)) return 'Put in how many pieces are shipping.';
    if (s(it.reason).length > 300) return 'The reason is too long.';
  }
  if (s(x.note).length > 300) return 'The note is too long.';
  return '';
}

const skipText = (sk: { why: string }[]) => {
  if (!sk.length) return '';
  const by: Record<string, number> = {};
  sk.forEach(k => { by[k.why] = (by[k.why] || 0) + 1; });
  return ' · left alone: ' + Object.entries(by).map(([w, c]) => `${nf(c)} ${w}`).join(', ');
};

export async function fbaDispatch(email: string, x: DispatchInput, d: DispatchDeps): Promise<any> {
  const bad = checkDispatchInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || ([] as string[]).concat(p.tabs || [], p.replTabs || []).includes('fba'))) throw new Error(FBA_NO_RIGHT);
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString(), today = todayIndia(nowMs);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('fba-lists');
    const put = (path: string, v: unknown) => ({ k: 'put', p: path, v, t: nowIso });
    // the row as stored; its id is readable as ._id but is only written back if the stored row had one
    const fresh = async (id: string) => {
      const r = await t.get('pt_fgiLedger/' + id);
      if (!r || r.txnType !== 'FBA') return null;
      const out = { ...r };
      if (out._id == null) Object.defineProperty(out, '_id', { value: id, enumerable: false });
      return out;
    };
    const dateWhy = (date: string) => {
      if (isNaN(Date.parse(date + 'T00:00:00Z')) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) return `Ship date: "${date}" is not a date.`;
      if (date > today) return `Ship date ${dmy(date).replace(/\//g, '-')} is in the future — pick today or an earlier day.`;
      if (p.admin !== true && (Date.parse(today) - Date.parse(date)) / 864e5 > BACK_DAYS) return `Ship date ${dmy(date).replace(/\//g, '-')} is more than ${BACK_DAYS} days back — ask an admin to enter it.`;
      return '';
    };

    // ---------- ACCEPT ----------
    if (x.op === 'accept') {
      const done: any[] = [], skipped: { id: string; why: string }[] = [], changes: object[] = [];
      for (const id of new Set(x.ids)) {
        const row = await fresh(id);
        if (!row) { skipped.push({ id, why: 'deleted from the store' }); continue; }
        const st = dispatchState(row).st;
        if (st !== 'waiting') { skipped.push({ id, why: 'already ' + PILL[st] }); continue; }
        changes.push(put('pt_fgiLedger/' + id, { ...stripId(row), fbaAcceptedAt: nowIso, fbaAcceptedBy: email }));
        done.push(row);
      }
      if (!done.length) throw new Error('Nothing was accepted' + skipText(skipped) + '.');
      await t.save(changes, 'server · FBA dispatch accepted');
      return { ok: true, op: 'accept', done: done.map(r => r._id), skipped, pieces: done.reduce((n, r) => n + dispatchState(r).open, 0), text: `${nf(done.length)} dispatch(es) accepted · ${nf(done.reduce((n, r) => n + dispatchState(r).open, 0))} piece(s)${skipText(skipped)}.` };
    }

    // ---------- SHIP ----------
    if (x.op === 'ship') {
      const done: any[] = [], skipped: { id: string; why: string }[] = [], changes: object[] = [], backs: any[] = [];
      let n = 0;
      for (const it of x.items) {
        const dWhy = dateWhy(s(it.date) || today);
        if (dWhy) throw new Error(dWhy);
      }
      for (const it of x.items) {
        const id = it.id, row = await fresh(id);
        if (!row) { skipped.push({ id, why: 'deleted from the store' }); continue; }
        const st = dispatchState(row);
        if (st.st !== 'waiting' && st.st !== 'accepted') { skipped.push({ id, why: 'already ' + PILL[st.st] }); continue; }
        let shipQty = st.open;
        if (it.qty != null) {
          shipQty = it.qty;
          if (shipQty > st.open) throw new Error(`Only ${nf(st.open)} piece(s) of this dispatch are open.`);
          if (shipQty < st.open && !s(it.reason)) throw new Error(`${nf(st.open - shipQty)} piece(s) would come back to the store — say why.`);
        }
        const shipDate = dmy(s(it.date) || today), shipment = s(it.shipment);
        const set: Record<string, unknown> = { fbaShippedAt: nowIso, fbaShippedBy: email, fbaShipment: shipment, fbaShipDate: shipDate };
        if (x.via === 'excel') set.fbaShipVia = 'excel';
        if (!row.fbaAcceptedAt) { set.fbaAcceptedAt = nowIso; set.fbaAcceptedBy = email; }
        if (s(x.note)) set.fbaNote = s(x.note);
        if (shipQty < st.open) {
          const back = st.open - shipQty, rid = `FBR-${requestKey(email, 'fba-dispatch', x.requestId)}-${++n}`;
          if (await t.get('pt_fgiLedger/' + rid)) { skipped.push({ id, why: 'already saved by this request' }); continue; }
          const rec = { _id: rid, txnType: 'FBA_RETURN', sku: uc(row.sku), qty: back, date: dmy(today), linkedFbaId: id, receivedFrom: 'FBA team', reason: s(it.reason),
            remarks: 'not shipped in ' + shipment, createdAt: nowIso, createdBy: email, fbaShipBack: shipment };
          changes.push(put('pt_fgiLedger/' + rid, rec)); backs.push(rec);
          set.fbaReturned = st.returned + back;
        }
        changes.push(put('pt_fgiLedger/' + id, { ...stripId(row), ...set }));
        done.push({ ...row, ...set, _id: id });
      }
      if (!done.length) throw new Error('Nothing was shipped' + skipText(skipped) + '.');
      await t.save(changes, 'server · FBA dispatch shipped');
      const shp = [...new Set(done.map(r => r.fbaShipment))];
      return { ok: true, op: 'ship', done: done.map(r => r._id), skipped, pieces: done.reduce((a, r) => a + dispatchState(r).open, 0), back: backs.reduce((a, b) => a + b.qty, 0),
        text: `${nf(done.length)} dispatch(es) shipped as ${shp.join(', ')}${skipText(skipped)}.` };
    }

    // ---------- RETURN ----------
    if (x.op === 'return') {
      const done: [any, any, number][] = [], skipped: { id: string; why: string }[] = [], changes: object[] = [];
      let n = 0;
      for (const id of new Set(x.ids)) {
        const row = await fresh(id);
        n++;
        if (!row) { skipped.push({ id, why: 'deleted from the store' }); continue; }
        const st = dispatchState(row);
        const listGone = st.st === 'shipped' && !!row.fbaListId && !(await t.get(`${FBL_PATH}/${row.fbaListId}`)) && !(await t.get(`${FBL_DONE_PATH}/${row.fbaListId}`));
        if (!(st.st === 'waiting' || st.st === 'accepted' || listGone)) { skipped.push({ id, why: 'already ' + PILL[st.st] }); continue; }
        const rid = `FBR-${requestKey(email, 'fba-return', x.requestId)}-${n}`;
        if (await t.get('pt_fgiLedger/' + rid)) { skipped.push({ id, why: 'already returned by this request' }); continue; }
        let q = st.open;
        if (x.qty != null) { q = x.qty; if (q > st.open) throw new Error(`Only ${nf(st.open)} piece(s) of this dispatch are open.`); }
        const rec = { _id: rid, txnType: 'FBA_RETURN', sku: uc(row.sku), qty: q, date: dmy(today), linkedFbaId: id, receivedFrom: 'FBA team', reason: s(x.reason),
          remarks: s(x.remarks), createdAt: nowIso, createdBy: email };
        changes.push(put('pt_fgiLedger/' + rid, rec));
        changes.push(put('pt_fgiLedger/' + id, { ...stripId(row), fbaReturned: st.returned + q, fbaReturnedAt: nowIso, fbaReturnedBy: email }));
        done.push([row, rec, st.returned + q]);
      }
      if (!done.length) throw new Error('Nothing was returned' + skipText(skipped) + '.');
      await t.save(changes, 'server · FBA dispatch returned');
      const pcs = done.reduce((a, r) => a + r[1].qty, 0);
      return { ok: true, op: 'return', done: done.map(r => r[0]._id), returnRows: done.map(r => r[1]._id), skipped, pieces: pcs,
        text: `${nf(pcs)} piece(s) from ${nf(done.length)} dispatch(es) returned to the store${skipText(skipped)}.` };
    }

    // ---------- UNDO ----------
    const id = x.id, row = await fresh(id);
    if (!row) throw new Error('That dispatch was deleted from the store.');
    const st = dispatchState(row);
    if (st.st === 'shipped' && row.fbaListId) throw new Error(`This shipment was made by FBA list ${row.fbaListId} — undo the whole list (FBA lists → Undo shipment).`);
    const sku = uc(row.sku);
    if (st.st === 'shipped') {
      const ship = s(row.fbaShipment);
      const all = valuesOf(await t.get('pt_fgiLedger', 'sku', sku)).filter(r => uc(r.sku) === sku);
      const backs = all.filter(r => r.txnType === 'FBA_RETURN' && r.linkedFbaId === id && (r.fbaShipBack != null ? r.fbaShipBack === ship : r.remarks === 'not shipped in ' + ship));
      const back = backs.reduce((a, r) => a + num(r.qty), 0);
      const changes: object[] = [];
      let what = 'no longer shipped — back to accepted';
      const next: any = { ...stripId(row) };
      for (const f of ['fbaShippedAt', 'fbaShippedBy', 'fbaShipment', 'fbaShipDate', 'fbaShipVia']) delete next[f];
      if (back) {
        const left = fgStock(all, sku).current - back;
        if (left < 0) throw new Error(`${sku}: the ${nf(back)} piece(s) that came back when this shipment went have left the store since (it would read ${nf(left)}). Take out the movement that sent them away first.`);
        if (!d.backCheck) throw new Error('The release rules for pieces going back to FBA are not on this server yet, so this shipment cannot be undone here — nothing was saved.');
        const c = await d.backCheck(sql, all, backs.map(r => ({ sku, qty: num(r.qty) })), { email, nowIso });
        if (c.err) throw new Error(c.err);
        if (c.plan) changes.push(put(SHOP_RELEASES, c.plan.next));
        backs.forEach(r => changes.push(put('pt_fgiLedger/' + (r._id || r.id), null)));
        next.fbaReturned = Math.max(0, num(row.fbaReturned) - back);
        if (!next.fbaReturned) delete next.fbaReturned;
        what += `, and the ${nf(back)} piece(s) it left behind are with the FBA team again`;
      }
      changes.push(put('pt_fgiLedger/' + id, next));
      await t.save(changes, 'server · FBA shipment undone');
      return { ok: true, op: 'undo', id, text: `${sku}: ${what}.` };
    }
    if (st.st === 'accepted') {
      const next: any = { ...stripId(row) };
      delete next.fbaAcceptedAt; delete next.fbaAcceptedBy;
      await t.save([put('pt_fgiLedger/' + id, next)], 'server · FBA acceptance undone');
      return { ok: true, op: 'undo', id, text: `${sku}: no longer accepted — back to waiting.` };
    }
    throw new Error(`This dispatch is ${PILL[st.st]}; there is no step to undo here.`);
  }, email);
}

/** a copy of the row as stored (a hidden ._id is not copied) */
function stripId(r: any) { return { ...r }; }
