/* ACTIONS · FINISHED GOODS, THE STORE'S OWN LEDGER — send from press, count in, send back, opening stock (9 Dec, stock phase part 2).
 *
 * Today (Replenish-App/src/app/inventory/finished-goods.js) the page builds each ledger row and the press row's new "transferred"
 * figure in the browser and writes them with ptPatch. A press row opened on two screens can be sent twice; a count-in can be done twice.
 *
 * Here, as the signed-in person, in ONE database transaction each:
 *   1. the right by the server: SEND FROM PRESS is admin only (as the page); count in, send back and opening stock need
 *      "Can edit finished goods" (fgiEdit) or admin. Never a vendor.
 *   2. what is left on a press row is read FRESH, under a lock on that row, and the new transferredQty is written with
 *      compare-and-set — the same pieces can never go twice
 *   3. a transfer is counted in once, only if the count MATCHES what was sent, and only while it is still waiting; sending back
 *      needs a reason and hands the pieces back to the press row
 *   4. opening stock needs every SKU in the master database; a negative line (a miscount correction) is refused only when it leaves
 *      the SKU below zero AND worse than it was
 *   5. every id comes from the request (requestKey), so a repeat finds what the first wrote and writes nothing again.
 * Record shapes and words are the page's. NOT here yet: the stock entry form (receive / issue / FBA with their order checks), scanning,
 * Excel, edit / delete / corrections, FBA lists (next parts). */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf, CHANGED } from './tx-kit.ts';

export const FGI_NO_EDIT = 'Only somebody with "Can edit finished goods" (or an admin) can change the store. Ask an admin to switch it on for your account.';
export const FGI_NO_SEND = 'Only an admin can send finished pieces to the store.';
export interface Perms { admin?: boolean; vendor?: boolean; fgiEdit?: boolean; replTabs?: string[] }
export interface FgDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
}

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const num = (v: unknown) => { const n = parseFloat(String(v)); return isFinite(n) ? n : 0; };
const nf = (n: number) => Number(n).toLocaleString('en-US');
const reqOk = (x: any) => typeof x?.requestId === 'string' && x.requestId.length >= 8 && x.requestId.length <= 100;
const NO_ID = 'The request has no id (requestId). Refresh the page and try again.';

/** The stock of one SKU from its ledger rows (page: fgiStock). pending = sent from press, not yet counted in. */
export function fgStock(rows: any[], sku: string) {
  const k = uc(sku), b = { opening: 0, received: 0, pending: 0, issued: 0, fba: 0, current: 0 };
  for (const r of rows) {
    if (!r || uc(r.sku) !== k) continue;
    const q = num(r.qty);
    if (r.txnType === 'OPENING') b.opening += q;
    else if (r.txnType === 'RECEIVE') b.received += q;
    else if (r.txnType === 'TRANSFER_IN') { if (r.reversed === true) continue; if (r.confirmed === true) b.received += q; else b.pending += q; }
    else if (r.txnType === 'ISSUE') b.issued += q;
    else if (r.txnType === 'FBA') { b.issued += q; b.fba += q; }
    else if (r.txnType === 'FBA_RETURN') { b.issued -= q; b.fba -= q; }
  }
  b.current = b.opening + b.received - b.issued;
  return b;
}
const pressLeft = (r: any) => Math.max(0, (parseInt(r?.pieces, 10) || 0) - num(r?.transferredQty));

/* need: 'send' = admin only; 'edit' = admin or "Can edit finished goods"; 'accept' = 'edit' OR the "From QC, to accept" box (fgacc), which is the
 * person who counts in what passed QC (or sends it back) and does nothing else in the store — so ONLY count-in / send-back use 'accept'
 * (decision 1 of the 9 Dec checklist, settled the way the page's own words say: Access box "From QC, to accept", core/auth.js). */
async function allowed(email: string, d: AccessDeps, need: 'send' | 'edit' | 'accept') {
  const p = await d.perms(email);
  if (!p || p.vendor) throw new Error(need === 'send' ? FGI_NO_SEND : FGI_NO_EDIT);
  const edit = p.admin === true || p.fgiEdit === true;
  const accept = edit || (Array.isArray(p.replTabs) && p.replTabs.includes('fgacc'));
  if (need === 'send' ? p.admin !== true : !(need === 'accept' ? accept : edit)) throw new Error(need === 'send' ? FGI_NO_SEND : FGI_NO_EDIT);
}
type AccessDeps = Pick<FgDeps, 'perms'>;

/* ------------------------------------------------------- send from press */
export interface TransferInput { requestId: string; picks: { id: string; qty: number }[]; remarks?: string }
export const TRANSFER_MAX = 200;
export function checkTransfer(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (!reqOk(x)) return NO_ID;
  if (!Array.isArray(x.picks) || !x.picks.length) return 'Put a quantity against at least one row.';
  if (x.picks.length > TRANSFER_MAX) return `At most ${TRANSFER_MAX} rows at a time.`;
  const seen = new Set<string>();
  for (const p of x.picks) {
    if (!p || !/^[A-Za-z0-9_.-]{1,80}$/.test(s(p.id))) return 'One of those press rows is not valid — refresh and try again.';
    if (seen.has(p.id)) return 'The same press row is listed twice.';
    seen.add(p.id);
    if (!Number.isInteger(p.qty) || p.qty < 1) return 'Put a whole number of pieces against each row.';
  }
  if (s(x.remarks).length > 300) return 'Remarks are too long.';
  return '';
}

export async function transferToStore(email: string, x: TransferInput, d: FgDeps): Promise<{ ok: true; repeat: boolean; sent: { id: string; sku: string; qty: number }[] }> {
  const bad = checkTransfer(x);
  if (bad) throw new Error(bad);
  await allowed(email, d, 'send');
  const nowIso = new Date(d.now()).toISOString(), key = requestKey(email, 'fg-transfer', x.requestId);
  return d.tx(async sql => {
    const t = txKit(sql);
    const firstId = 'TRF-' + key + '-0';
    if (await t.get('pt_fgiLedger/' + firstId)) return { ok: true as const, repeat: true, sent: [] };
    const sent: { id: string; sku: string; qty: number }[] = [];
    let i = 0;
    for (const p of x.picks) {
      await t.lock('fg-press:' + p.id);
      const r: any = await t.get('pt_pressInventory/' + p.id);
      if (!r) throw new Error('One of those press rows is no longer there — refresh and try again.');
      const left = pressLeft(r);
      if (p.qty > left) throw new Error(`${uc(r.sku)} has only ${nf(left)} piece(s) left on that press entry, not ${nf(p.qty)}.`);
      const id = 'TRF-' + key + '-' + i++;
      const rec = { _id: id, txnType: 'TRANSFER_IN', sku: uc(r.sku), qty: p.qty, fromPress: p.id, orderNo: s(r.orderNo), remarks: s(x.remarks),
        confirmed: false, createdAt: nowIso, createdBy: email };
      // the press row remembers how much of it has gone, so it can never be sent twice
      if ((await t.cas('pt_pressInventory/' + p.id, r, { ...r, transferredQty: num(r.transferredQty) + p.qty })) === CHANGED)
        throw new Error('A press row was changed by someone else — nothing was saved. Refresh and try again.');
      await t.save([{ k: 'put', p: 'pt_fgiLedger/' + id, v: rec, t: nowIso }], 'server · finished goods transfer');
      sent.push({ id, sku: rec.sku, qty: p.qty });
    }
    return { ok: true as const, repeat: false, sent };
  }, email);
}

/* ------------------------------------------------- count in / send back */
export interface CountInput { requestId: string; id: string; counted?: number; remarks?: string; op: 'count' | 'back' }
export function checkCount(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (!reqOk(x)) return NO_ID;
  if (x.op !== 'count' && x.op !== 'back') return 'Unknown operation.';
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(s(x.id))) return 'Which transfer?';
  if (x.op === 'count' && !(Number.isInteger(x.counted) && x.counted >= 0)) return 'Put in how many pieces you counted.';
  if (x.op === 'back' && !s(x.remarks)) return 'Say why it is going back — that remark is the only record of what was wrong.';
  if (s(x.remarks).length > 300) return 'Remarks are too long.';
  return '';
}

export async function countOrReturnTransfer(email: string, x: CountInput, d: FgDeps): Promise<{ ok: true; repeat: boolean; sku: string; qty: number; gaveBack?: boolean }> {
  const bad = checkCount(x);
  if (bad) throw new Error(bad);
  await allowed(email, d, 'accept');
  const nowIso = new Date(d.now()).toISOString(), key = requestKey(email, 'fg-count', x.requestId);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('fg-transfer:' + x.id);
    const tr: any = await t.get('pt_fgiLedger/' + x.id);
    const markerId = (x.op === 'count' ? 'RCV-' : 'RET-') + key;
    const had: any = await t.get('pt_fgiLedger/' + markerId);
    if (had) return { ok: true as const, repeat: true, sku: uc(had.sku), qty: num(had.qty) };
    if (!tr || tr.txnType !== 'TRANSFER_IN') throw new Error('That transfer is gone.');
    if (tr.reversed === true) throw new Error('That transfer was already sent back to press.');
    if (tr.confirmed === true) throw new Error('That transfer was already counted in.');
    const sent = num(tr.qty);
    if (x.op === 'count') {
      if (x.counted !== sent) throw new Error(`${nf(sent)} were sent and ${nf(x.counted!)} were counted. Find the difference first — send the transfer back to press if it was wrong, or count again.`);
      const marker = { _id: markerId, txnType: 'RECEIPT_CONFIRM', sku: uc(tr.sku), qty: x.counted, linkedTransferId: x.id, remarks: s(x.remarks),
        receivedBy: email, createdAt: nowIso, createdBy: email };
      const next = { ...tr, confirmed: true, confirmedAt: nowIso, receivedBy: email, receivedQty: x.counted };
      // both in this one transaction: a confirmed transfer with no marker, or a marker with an unconfirmed transfer, would tell two stories
      if ((await t.cas('pt_fgiLedger/' + x.id, tr, next)) === CHANGED) throw new Error('That transfer was changed by someone else — nothing was saved. Refresh and try again.');
      await t.save([{ k: 'put', p: 'pt_fgiLedger/' + markerId, v: marker, t: nowIso }], 'server · finished goods count in');
      return { ok: true as const, repeat: false, sku: marker.sku, qty: x.counted! };
    }
    const marker = { _id: markerId, txnType: 'RETURN_TO_PRESS', sku: uc(tr.sku), qty: sent, linkedTransferId: x.id, remarks: s(x.remarks), createdAt: nowIso, createdBy: email };
    const next = { ...tr, reversed: true, reversedAt: nowIso };
    if ((await t.cas('pt_fgiLedger/' + x.id, tr, next)) === CHANGED) throw new Error('That transfer was changed by someone else — nothing was saved. Refresh and try again.');
    // the pieces become available on the press row again, or they are lost to both sides
    let gaveBack = false;
    if (s(tr.fromPress)) {
      await t.lock('fg-press:' + tr.fromPress);
      const press: any = await t.get('pt_pressInventory/' + tr.fromPress);
      if (press) {
        if ((await t.cas('pt_pressInventory/' + tr.fromPress, press, { ...press, transferredQty: Math.max(0, num(press.transferredQty) - sent) })) === CHANGED)
          throw new Error('The press row was changed by someone else — nothing was saved. Refresh and try again.');
        gaveBack = true;
      }
    }
    await t.save([{ k: 'put', p: 'pt_fgiLedger/' + markerId, v: marker, t: nowIso }], 'server · finished goods back to press');
    return { ok: true as const, repeat: false, sku: marker.sku, qty: sent, gaveBack };
  }, email);
}

/* ---------------------------------------------------------- opening stock */
export interface OpeningInput { requestId: string; lines: { sku: string; qty: number }[]; remarks?: string }
export const OPENING_MAX = 500;
export function checkOpening(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (!reqOk(x)) return NO_ID;
  if (!Array.isArray(x.lines) || !x.lines.length) return 'Nothing to add.';
  if (x.lines.length > OPENING_MAX) return `At most ${OPENING_MAX} lines at a time; split it.`;
  for (let i = 0; i < x.lines.length; i++) {
    const l = x.lines[i];
    if (!l || !uc(l.sku)) return `Line ${i + 1}: no SKU.`;
    if (uc(l.sku).length > 60) return `Line ${i + 1}: the SKU is too long.`;
    if (typeof l.qty !== 'number' || !isFinite(l.qty) || l.qty === 0) return `Line ${i + 1}: "${l.qty ?? ''}" is not a quantity.`;
  }
  if (s(x.remarks).length > 300) return 'Remarks are too long.';
  return '';
}

export async function addOpeningStock(email: string, x: OpeningInput, d: FgDeps): Promise<{ ok: true; repeat: boolean; lines: number; pieces: number }> {
  const bad = checkOpening(x);
  if (bad) throw new Error(bad);
  await allowed(email, d, 'edit');
  const nowIso = new Date(d.now()).toISOString(), key = requestKey(email, 'fg-opening', x.requestId);
  return d.tx(async sql => {
    const t = txKit(sql);
    if (await t.get('pt_fgiLedger/OPN-' + key + '-0')) return { ok: true as const, repeat: true, lines: 0, pieces: 0 };
    const skus = [...new Set(x.lines.map(l => uc(l.sku)))];
    // a SKU the master does not know would sit in the store with no name, size or picture for ever
    const unknown: string[] = [];
    for (const k of skus) {
      const m = valuesOf(await t.get('pt_masterDB', 'sku', k)).find(r => uc(r.sku) === k);
      if (!m) unknown.push(k);
    }
    if (unknown.length) throw new Error(`Not in the master database: ${unknown.slice(0, 6).join(', ')}${unknown.length > 6 ? ` and ${unknown.length - 6} more` : ''}. Add them there first, or take those lines out.`);
    // a negative line (a miscount correction) must not sink a SKU below nothing where it was not already
    const delta = new Map<string, number>();
    for (const l of x.lines) delta.set(uc(l.sku), (delta.get(uc(l.sku)) || 0) + l.qty);
    for (const [k, dl] of delta) {
      if (dl >= 0) continue;
      const before = fgStock(valuesOf(await t.get('pt_fgiLedger', 'sku', k)), k).current, after = before + dl;
      if (after < 0 && after < before) throw new Error(`${k} would be left at ${nf(after)} pieces in stock (now ${nf(before)}). Check the count.`);
    }
    const changes = x.lines.map((l, i) => {
      const id = 'OPN-' + key + '-' + i;
      return { k: 'put', p: 'pt_fgiLedger/' + id, t: nowIso, v: { _id: id, txnType: 'OPENING', sku: uc(l.sku), qty: l.qty, remarks: s(x.remarks), createdAt: nowIso, createdBy: email } };
    });
    await t.save(changes, 'server · finished goods opening stock');
    return { ok: true as const, repeat: false, lines: changes.length, pieces: x.lines.reduce((a, l) => a + l.qty, 0) };
  }, email);
}
