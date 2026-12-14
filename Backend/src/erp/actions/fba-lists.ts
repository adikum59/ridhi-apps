/* ACTION · FBA LISTS — make, pack, ship, cancel, undo a shipment (9 Dec, stock phase part 4).
 *
 * Today (Replenish-App/src/app/inventory/fba-lists.js) the browser reads the lists, checks the limits against ITS copy of the stock,
 * claims the list, and writes the movements and the lists with several separate saves (a claim, a patch, a give-back of released pieces,
 * a settle step) so that a lost answer can be picked up again.
 *
 * Here, as the signed-in person, in ONE database transaction under ONE lock for all FBA lists ("fba-lists": a list keeps pieces
 * from the stock no other list has, so two people making or shipping lists must see each other):
 *   MAKE    the right (FBA Dispatch section or admin; never a vendor) → the page's own limits (fba-list-page.ts: the lane's share, the
 *           releases, the 7-day repeat rule — a repeat SKU only by the approver or an admin) → the list is written, the releases it
 *           used are written in the same step, so nothing has to be given back afterwards
 *   PACK    the packed pieces per SKU saved on the list; no stock moves
 *   SHIP    exactly the packed pieces: the stock beside the other lists and the Amazon-listing rule by the page's own checks, one
 *           ledger movement per SKU (FBA-<list>-<n>, already accepted and shipped), the list moved to the finished ones, the unused
 *           released pieces given back — all together
 *   CANCEL  by its maker or an admin; the pieces are free again, the released pieces go back
 *   UNDO    a shipment's movements deleted and the list packed again (refused when any piece was returned from FBA)
 * Every id comes from the request (list FBL-<key>), so a repeat finds what the first one wrote and writes nothing twice.
 * NOT HERE (said, not hidden): the Amazon listing alert after a shipment stays with the page — the finished list keeps
 * owed:{back:{}} so the page's own settle step raises it. The page's claim (claimBy/claimAt, for browsers that cannot lock) is respected
 * when a browser holds one, but this action takes none: the lock is the claim. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';
import type { FbaChecks } from '../fba-list-page.ts';

export const FBA_NO_RIGHT = 'Only the FBA team (the FBA Dispatch tab) can do this to an FBA list.';
export const FBL_PATH = 'pt_fgiSettings/_fbaLists';
export const FBL_DONE_PATH = 'pt_fgiSettings/_fbaListsDone';
const SHOP_RELEASES = 'pt_fgiSettings/_shopHold/releases';
const ACCOUNTS: Record<string, string> = { 'Ridhi FBA': 'SP', 'CPC FBA': 'CPC' };
const LANES = ['air', 'sea', 'awd'];
const CLAIM_MS = 5 * 60 * 1000;
const DONE_BACK_DAYS = 60;
export const MOVED = 'The list was changed by somebody else just now — press Refresh and try again.';
export interface Perms { admin?: boolean; vendor?: boolean; fbaRepeatApprove?: boolean; tabs?: string[]; replTabs?: string[] }
export interface FbaDeps extends Partial<FbaChecks> {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
}
export type FbaInput =
  | { op: 'make'; requestId: string; account: string; lane: string; lines: { sku: string; qty: number }[] }
  | { op: 'pack'; id: string; packId?: string; packed: Record<string, number> }
  | { op: 'ship'; id: string; shipment: string; date?: string; packed?: Record<string, number> }
  | { op: 'cancel'; id: string }
  | { op: 'undo'; id: string };

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const num = (v: unknown) => { const n = parseFloat(String(v)); return isFinite(n) ? n : 0; };
const nf = (n: number) => Number(n).toLocaleString('en-US');
const dmy = (iso: string) => iso.split('-').reverse().join('/');
const claimLive = (l: any, now: number) => !!l && !!l.claimAt && now - Date.parse(l.claimAt) <= CLAIM_MS;
const todayIndia = (now: number) => new Date(now + 330 * 60000).toISOString().slice(0, 10);

const mayFba = (p: Perms | null) => !!p && !p.vendor && (p.admin === true || ([] as string[]).concat(p.tabs || [], p.replTabs || []).includes('fba'));

export function checkFbaInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (!['make', 'pack', 'ship', 'cancel', 'undo'].includes(x.op)) return 'Pick what to do with the FBA list.';
  if (x.op === 'make') {
    if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
    if (!ACCOUNTS[x.account]) return 'Pick the FBA account — ' + Object.keys(ACCOUNTS).join(' or ') + '.';
    if (!LANES.includes(x.lane)) return 'Pick the lane — Air, Sea or AWD.';
    if (!Array.isArray(x.lines) || !x.lines.length) return 'Tick at least one SKU.';
    if (x.lines.length > 200) return 'A list may have at most 200 SKUs.';
    for (const l of x.lines) {
      if (!l || !uc(l.sku) || uc(l.sku).length > 60) return `Put in a whole number of pieces for ${uc(l && l.sku) || 'every SKU'}.`;
      if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > 1_000_000) return `Put in a whole number of pieces for ${uc(l.sku)}.`;
    }
    return '';
  }
  if (typeof x.id !== 'string' || !/^[\w.-]{3,80}$/.test(x.id)) return 'Which FBA list? The list id is missing.';
  if (x.op === 'pack') {
    if (!x.packed || typeof x.packed !== 'object' || Array.isArray(x.packed)) return 'Nothing is packed to save.';
    if (Object.keys(x.packed).length > 300) return 'Too many SKUs in the boxes.';
  }
  if (x.op === 'ship') {
    if (!s(x.shipment)) return 'Put in the shipment id — a shipment nobody can trace is not a shipment.';
    if (s(x.shipment).length > 100) return 'The shipment id is too long.';
    if (x.date != null && x.date !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(s(x.date))) return 'Ship date: put in a date.';
  }
  return '';
}

const keyOfSku = (list: any, sku: string): string | undefined => Object.keys(list.lines || {}).find(k => uc(list.lines[k].sku) === uc(sku));

export async function fbaList(email: string, x: FbaInput, d: FbaDeps): Promise<any> {
  const bad = checkFbaInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!mayFba(p)) throw new Error(FBA_NO_RIGHT);
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('fba-lists');
    const put = (path: string, v: unknown) => ({ k: 'put', p: path, v, t: nowIso });

    // ---------- MAKE ----------
    if (x.op === 'make') {
      if (!d.makeCheck) throw new Error('The FBA list limits are not on this server yet, so a list cannot be made here — nothing was saved.');
      const id = 'FBL-' + requestKey(email, 'fba-list', x.requestId);
      const [open, done] = await Promise.all([t.get(`${FBL_PATH}/${id}`), t.get(`${FBL_DONE_PATH}/${id}`)]);
      const earlier = open || done;
      if (earlier) {
        const want = x.lines.reduce((m: Record<string, number>, l) => { m[uc(l.sku)] = (m[uc(l.sku)] || 0) + l.qty; return m; }, {});
        const had = Object.values<any>(earlier.lines || {}).reduce((m: Record<string, number>, l) => { m[uc(l.sku)] = l.qty; return m; }, {});
        return JSON.stringify([earlier.account, earlier.lane, Object.entries(had).sort()]) === JSON.stringify([x.account, x.lane, Object.entries(want).sort()])
          ? { ok: true, op: 'make', id, repeat: true, list: earlier }
          : (() => { throw new Error('This form has already saved a different list — close it and make a new one.'); })();
      }
      const fresh: any[] = [];
      for (const sku of new Set(x.lines.map(l => uc(l.sku)))) fresh.push(...valuesOf(await t.get('pt_fgiLedger', 'sku', sku)).filter(r => uc(r.sku) === sku));
      const store = ACCOUNTS[x.account];
      const checked = await d.makeCheck(sql, fresh, { store, lane: x.lane, lines: x.lines, mayRepeat: p!.admin === true || p!.fbaRepeatApprove === true, email, nowIso });
      if (checked.err) throw new Error(checked.err);
      const rec: any = { account: x.account, store, lane: x.lane, status: 'open', by: email, at: nowIso, lines: checked.lines };
      if (checked.plan) rec.released = checked.plan.used;
      await t.save([put(`${FBL_PATH}/${id}`, rec), ...(checked.plan ? [put(SHOP_RELEASES, checked.plan.next)] : [])], 'server · FBA list made');
      return { ok: true, op: 'make', id, repeat: false, list: rec };
    }

    const id = x.id;
    const [open, done] = await Promise.all([t.get(`${FBL_PATH}/${id}`), t.get(`${FBL_DONE_PATH}/${id}`)]);

    // ---------- PACK ----------
    if (x.op === 'pack') {
      if (!open || !['open', 'packed'].includes(open.status)) throw new Error('This FBA list is no longer open for packing — press Refresh.');
      if (claimLive(open, nowMs)) throw new Error(`${s(open.claimBy).split('@')[0]} is working on this list just now — press Refresh in ${CLAIM_MS / 60000} minutes.`);
      const counts: Record<string, number> = {};
      for (const [sku, n] of Object.entries(x.packed)) {
        const key = keyOfSku(open, sku);
        if (!key) throw new Error(`${uc(sku)} is not on this FBA list — take it out of the boxes.`);
        counts[key] = (counts[key] || 0) + Number(n);
        if (!Number.isInteger(Number(n)) || Number(n) < 0 || counts[key] > open.lines[key].qty)
          throw new Error(`${open.lines[key].sku}: the list has ${nf(open.lines[key].qty)} piece(s) — pack no more than that, in whole pieces.`);
      }
      const lines: Record<string, any> = {};
      for (const [k, l] of Object.entries<any>(open.lines)) lines[k] = { ...l, packed: counts[k] || 0 };
      const next = { ...open, lines, status: Object.values<any>(lines).some(l => l.packed > 0) ? 'packed' : 'open', ...(x.packId ? { packId: s(x.packId) } : {}) };
      await t.save([put(`${FBL_PATH}/${id}`, next)], 'server · FBA list packed');
      return { ok: true, op: 'pack', id, list: next };
    }

    // ---------- CANCEL ----------
    if (x.op === 'cancel') {
      if (done && done.status === 'cancelled') return { ok: true, op: 'cancel', id, repeat: true };
      if (!open) throw new Error('This FBA list is no longer open — press Refresh.');
      if (!(p!.admin === true || open.by === email)) throw new Error('Only the person who made this FBA list or an admin can cancel it.');
      if (open.status === 'shipping' && claimLive(open, nowMs)) throw new Error(`${s(open.claimBy).split('@')[0]} is working on this list just now — press Refresh in ${CLAIM_MS / 60000} minutes.`);
      const gone: any = { ...open, status: 'cancelled', cancelledBy: email, cancelledAt: nowIso };
      delete gone.released; delete gone.claimBy; delete gone.claimAt;
      const changes: object[] = [put(`${FBL_PATH}/${id}`, null), put(`${FBL_DONE_PATH}/${id}`, gone)];
      const used = open.released || {};
      if (Object.keys(used).length) {
        const rel: any = (await t.get(SHOP_RELEASES)) || {};
        const next = { ...rel };
        for (const [rid, pcs] of Object.entries<number>(used)) if (next[rid]) next[rid] = { ...next[rid], left: num(next[rid].left) + pcs, uses: (next[rid].uses || []).concat({ pcs: -pcs, by: email, at: nowIso }) };
        changes.push(put(SHOP_RELEASES, next));
      }
      await t.save(changes, 'server · FBA list cancelled');
      return { ok: true, op: 'cancel', id, repeat: false };
    }

    // ---------- SHIP ----------
    if (x.op === 'ship') {
      const shipment = s(x.shipment);
      if (!open) {
        if (done && done.status === 'shipped' && done.shipment === shipment) return { ok: true, op: 'ship', id, repeat: true, list: done };
        throw new Error('This FBA list is no longer waiting to ship — press Refresh.');
      }
      if (!d.shipCheck) throw new Error('The FBA shipping checks are not on this server yet, so a list cannot be shipped here — nothing was saved.');
      if (open.status === 'shipping' && claimLive(open, nowMs)) throw new Error(`${s(open.claimBy).split('@')[0]} is working on this list just now — press Refresh in ${CLAIM_MS / 60000} minutes.`);
      if (!['packed', 'shipping'].includes(open.status)) throw new Error('Pack this FBA list before shipping it.');
      const today = todayIndia(nowMs), date = s(x.date) || today;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date + 'T00:00:00Z'))) throw new Error('Ship date: put in a date.');
      if (date > today) throw new Error('Ship date is in the future — pick today or an earlier day.');
      if (p!.admin !== true && (Date.parse(today) - Date.parse(date)) / 864e5 > DONE_BACK_DAYS) throw new Error(`Ship date is more than ${DONE_BACK_DAYS} days back — ask an admin to enter it.`);
      // what the boxes hold must be what the list says is packed (the Ship box showed these)
      const qty: Record<string, number> = {};
      for (const [k, l] of Object.entries<any>(open.lines)) qty[k] = num(l.packed);
      if (x.packed) {
        const boxed: Record<string, number> = {};
        for (const [sku, n] of Object.entries(x.packed)) { const k = keyOfSku(open, sku); boxed[k || uc(sku)] = (boxed[k || uc(sku)] || 0) + Number(n); }
        const keys = new Set([...Object.keys(boxed), ...Object.keys(open.lines)]);
        if ([...keys].some(k => (boxed[k] || 0) !== (qty[k] || 0))) throw new Error('The packing changed since this box was opened — close it and press Ship again.');
      }
      if (!Object.values(qty).some(n => n > 0)) throw new Error('Nothing to ship — pack this FBA list first.');
      const fresh: any[] = [];
      for (const l of Object.values<any>(open.lines)) fresh.push(...valuesOf(await t.get('pt_fgiLedger', 'sku', uc(l.sku))).filter(r => uc(r.sku) === uc(l.sku)));
      const checked = await d.shipCheck(sql, fresh, { id, list: open, qty, email, nowIso });
      if (checked.err) throw new Error(checked.err);
      const rows = Object.keys(open.lines).sort().map((key, n) => {
        const line = open.lines[key];
        if (!(qty[key] > 0)) return null;
        const orders = (checked.orders || {})[key] || [];
        return { _id: `FBA-${id}-${n + 1}`, txnType: 'FBA', sku: line.sku, qty: qty[key], date: dmy(date), issuedFor: open.account, reason: '', remarks: 'fba list',
          createdAt: nowIso, createdBy: email, fbaAcceptedAt: nowIso, fbaAcceptedBy: email, fbaShippedAt: nowIso, fbaShippedBy: email,
          fbaShipment: shipment, fbaShipDate: dmy(date), fbaListId: id, fbaLane: open.lane, source: 'fba list',
          ...(orders.length ? { orders } : {}), ...(line.repeatBy ? { fbaRepeatBy: line.repeatBy } : {}) };
      }).filter(Boolean) as any[];
      const lines: Record<string, any> = {};
      for (const [k, l] of Object.entries<any>(open.lines)) lines[k] = { ...l, shipped: qty[k] };
      const rec: any = { ...open, status: 'shipped', lines, released: checked.split!.kept, shipment, shipDate: dmy(date), shippedAt: nowIso, shippedBy: email,
        owed: { at: nowIso, back: {} } };
      delete rec.claimBy; delete rec.claimAt;
      if (!Object.keys(rec.released || {}).length) delete rec.released;
      const changes: object[] = [put(`${FBL_PATH}/${id}`, null), put(`${FBL_DONE_PATH}/${id}`, rec), ...rows.map(r => put('pt_fgiLedger/' + r._id, r))];
      if (checked.releasesNext) changes.push(put(SHOP_RELEASES, checked.releasesNext));
      await t.save(changes, 'server · FBA list shipped');
      return { ok: true, op: 'ship', id, repeat: false, rows: rows.length, list: rec };
    }

    // ---------- UNDO ----------
    if (!open && !done) throw new Error(`The record of this shipment is removed after ${DONE_BACK_DAYS} days, so it cannot be undone — use Return on its row on FBA Dispatch instead.`);
    if (!done) { if (open!.status === 'packed') return { ok: true, op: 'undo', id, repeat: true }; throw new Error('This FBA list is not shipped — press Refresh.'); }
    if (done.status !== 'shipped') throw new Error('This FBA list is not shipped — press Refresh.');
    if (claimLive(done, nowMs)) throw new Error(`${s(done.claimBy).split('@')[0]} is working on this list just now — press Refresh in ${CLAIM_MS / 60000} minutes.`);
    if (done.owed && Object.keys(done.owed.back || {}).length) throw new Error('The shipment was not undone yet — its released pieces are still to be given back: press Refresh on FBA Dispatch, then try again.');
    const moved = valuesOf(await t.get('pt_fgiLedger', 'fbaListId', id)).filter(r => r.txnType === 'FBA' && r.fbaListId === id);
    const movedIds = new Set(moved.map(r => r._id || r.id));
    const returned = moved.find(r => num(r.fbaReturned) > 0);
    if (returned) throw new Error(`${returned.sku}: pieces of this shipment were returned from FBA — delete that return in Finished Goods first.`);
    for (const r of moved) {
      const back = valuesOf(await t.get('pt_fgiLedger', 'sku', uc(r.sku))).find(q => q.txnType === 'FBA_RETURN' && movedIds.has(q.linkedFbaId));
      if (back) throw new Error(`${r.sku}: pieces of this shipment were returned from FBA — delete that return in Finished Goods first.`);
    }
    const lines: Record<string, any> = {};
    for (const [k, l] of Object.entries<any>(done.lines)) if (num(l.shipped) > 0) { lines[k] = { ...l, qty: l.shipped, packed: l.shipped }; delete lines[k].shipped; }
    const backList: any = { ...done, status: 'packed', lines };
    for (const f of ['shipment', 'shipDate', 'shippedAt', 'shippedBy', 'claimBy', 'claimAt', 'owed']) delete backList[f];
    await t.save([put(`${FBL_DONE_PATH}/${id}`, null), put(`${FBL_PATH}/${id}`, backList), ...[...movedIds].map(rid => put('pt_fgiLedger/' + rid, null))], 'server · FBA shipment undone');
    return { ok: true, op: 'undo', id, repeat: false, removed: movedIds.size };
  }, email);
}
