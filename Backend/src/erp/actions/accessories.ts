/* ACTIONS · ACCESSORIES — the store's movements, the item list and the CSV import (9 Dec, stock phase).
 *
 * Today (Replenish-App/src/app/inventory/accessories.js) the page builds each ledger row in the browser, checks the shelf against
 * ITS copy of the ledger, and writes pt_accLedger/<id> or the whole pt_masters/accessories list with ptPut. A stale copy can let
 * an issue through, or write a whole list back over someone else's change.
 *
 * Here, as the signed-in person, in ONE database transaction each:
 *   1. the right by the server: a movement needs accEntry or accEdit (or admin); changing or deleting one, the item list and the
 *      import need accEdit (or admin). Never a vendor.
 *   2. the shelf is counted from the ledger read FRESH inside the transaction, under a lock on the item (page's ptAccBalance:
 *      OPENING + IN + RETURN − OUT ± ADJUST), so two people issuing the same zipper one after the other see each other
 *   3. the page's own checks and words (accTxnCheck): item, quantity, only an adjustment is negative, date, OUT / RETURN need a name,
 *      nothing leaves a shelf that has not got it
 *   4. a lent thing comes back only up to what that person still holds (accTakeBack)
 *   5. the item list is changed one item at a time on the list read fresh (compare-and-set), never written whole from a stale copy
 *
 * WHERE THIS IS STRICTER THAN THE PAGE (said, not hidden): the page lets an EDIT or DELETE of an old row, and the CSV import, push
 * a shelf below nothing. Here such a change is refused only when it leaves the item below zero AND worse than it was (a shelf that
 * is already short can still be corrected upwards). */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf, CHANGED } from './tx-kit.ts';

export const ACC_TYPES = ['OPENING', 'IN', 'OUT', 'RETURN', 'ADJUST'] as const;
export const ACC_CATS = ['Zipper', 'Thread', 'Label', 'Tool', 'Packing', 'Other'] as const;
export const ACC_NO_ENTRY = 'Recording an accessory movement needs permission. Ask an admin to switch on "Can record accessory movements" for your account.';
export const ACC_NO_EDIT = 'Changing the accessories record needs permission. Ask an admin to switch on "Can edit accessories" for your account — you may still record movements.';

export interface Perms { admin?: boolean; vendor?: boolean; accEntry?: boolean; accEdit?: boolean }
export interface AccDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
}

const s = (v: unknown) => String(v == null ? '' : v).trim();
export const accCode = (c: unknown) => s(c).toUpperCase();
const num = (v: unknown) => { const n = parseFloat(String(v)); return isFinite(n) ? n : 0; };
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const DAY_OK = /^\d{4}-\d{2}-\d{2}$/;
const nf = (n: number) => Number(n).toLocaleString('en-US');

/** What a movement does to the shelf (page: accSign × accQty). */
export const accMove = (r: any) => {
  const q = num(r && r.qty), t = r && r.txnType;
  return t === 'OPENING' || t === 'IN' || t === 'RETURN' || t === 'ADJUST' ? q : t === 'OUT' ? -q : 0;
};
/** The shelf of one item (page: ptAccBalance); `exceptId` is the row being changed, which must not count against itself. */
export function accBalance(rows: any[], code: string, exceptId?: string): number {
  const k = accCode(code);
  return r3(rows.reduce((b, r) => (!r || accCode(r.itemCode) !== k || (exceptId && r._id === exceptId) ? b : b + accMove(r)), 0));
}
/** The list as an array, whatever shape it is kept in (array, { value: [...] } or keyed). */
const listOf = (v: any): any[] => (Array.isArray(v) ? v : v && Array.isArray(v.value) ? v.value : valuesOf(v));

async function who(email: string, d: AccDeps, need: 'entry' | 'edit'): Promise<void> {
  const p = await d.perms(email);
  const ok = !!p && !p.vendor && (p.admin === true || p.accEdit === true || (need === 'entry' && p.accEntry === true));
  if (!ok) throw new Error(need === 'entry' ? ACC_NO_ENTRY : ACC_NO_EDIT);
}

/* ---------------------------------------------------------------- movements */
export interface MoveInput {
  requestId: string; op: 'add' | 'return' | 'edit' | 'delete'; id?: string;
  txnType?: string; itemCode?: string; qty?: number | string; date?: string; issuedTo?: string; ref?: string; remarks?: string;
}
export function checkMoveInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['add', 'return', 'edit', 'delete'].includes(x.op)) return 'Unknown operation.';
  if ((x.op === 'edit' || x.op === 'delete') && !/^[A-Za-z0-9_.-]{1,80}$/.test(s(x.id))) return 'Which movement?';
  if (x.op === 'delete') return '';
  if (!s(x.itemCode)) return 'Pick the item.';
  if (x.op === 'add' || x.op === 'edit') if (!ACC_TYPES.includes(x.txnType)) return `The movement is one of ${ACC_TYPES.join(', ')}.`;
  const q = parseFloat(x.qty);
  if (!isFinite(q) || q === 0) return x.op === 'return' ? 'Enter how much is coming back.' : 'Enter a quantity.';
  if (x.op === 'return' && q < 0) return 'Enter how much is coming back.';
  if (q < 0 && x.txnType !== 'ADJUST') return 'Only an adjustment can carry a negative quantity.';
  if (!DAY_OK.test(s(x.date))) return 'Enter the date.';
  if ((x.op === 'return' || x.txnType === 'OUT' || x.txnType === 'RETURN') && !s(x.issuedTo)) return x.txnType === 'RETURN' || x.op === 'return' ? 'Say who it is coming back from.' : 'Say who it is being issued to.';
  for (const k of ['issuedTo', 'ref', 'remarks', 'itemCode']) if (s(x[k]).length > 200) return `${k} is too long.`;
  return '';
}

const shortMsg = (type: string, code: string, move: number, bal: number) =>
  `${type === 'OUT' ? 'Cannot issue' : 'Cannot adjust by'} ${nf(Math.abs(move))} — "${code}" has ${nf(bal)} in stock${bal < 0 ? ' (already short)' : ''}. That would leave ${nf(r3(bal + move))}. Take in stock first.`;

export async function accessoryMovement(email: string, x: MoveInput, d: AccDeps): Promise<{ ok: true; id: string; repeat: boolean; row?: any; held?: number }> {
  const bad = checkMoveInput(x);
  if (bad) throw new Error(bad);
  await who(email, d, x.op === 'add' || x.op === 'return' ? 'entry' : 'edit');
  const nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    const code = s(x.itemCode);
    // one at a time per item, so the shelf we count is the shelf we write against
    await t.lock('acc-item:' + accCode(code));
    const items = listOf(await t.get('pt_masters/accessories'));
    const ledger = valuesOf(await t.get('pt_accLedger'));

    if (x.op === 'delete' || x.op === 'edit') {
      const id = s(x.id);
      const was: any = await t.get('pt_accLedger/' + id);
      if (!was) throw new Error('That movement is not there any more.');
      const oldCode = was.itemCode;
      // the lock above is on the code the screen sent; take the row's own as well when they differ
      if (accCode(oldCode) !== accCode(code)) await t.lock('acc-item:' + accCode(oldCode));
      if (x.op === 'delete') {
        const before = accBalance(ledger, oldCode), after = accBalance(ledger, oldCode, id);
        if (after < 0 && after < before) throw new Error(`"${s(oldCode)}" would be left at ${nf(after)} without this movement (now ${nf(before)}). Correct the stock first.`);
        await t.save([{ k: 'put', p: 'pt_accLedger/' + id, v: null, t: nowIso }], 'server · accessory movement deleted');
        return { ok: true as const, id, repeat: false };
      }
      // edit
      if (accCode(oldCode) !== accCode(code) && !items.some(i => i && accCode(i.code) === accCode(code))) throw new Error(`"${code}" is not on the accessories list.`);
      const move = accMove({ txnType: x.txnType, qty: x.qty });
      const next: any = Object.assign({}, was, { txnType: x.txnType, itemCode: code, qty: parseFloat(String(x.qty)), date: s(x.date), ref: s(x.ref),
        issuedTo: s(x.issuedTo), remarks: s(x.remarks), editedBy: email, editedAt: nowIso });
      delete next._key;
      const touched = new Set([accCode(oldCode), accCode(code)]);
      for (const c of touched) {
        const before = accBalance(ledger, c);
        const after = accBalance(ledger, c, id) + (accCode(code) === c ? move : 0);
        if (after < 0 && after < before) {
          if (accCode(code) === c && move < 0) throw new Error(shortMsg(x.txnType!, code, move, accBalance(ledger, c, id)));
          throw new Error(`"${c}" would be left at ${nf(after)} (now ${nf(before)}). Correct the stock first.`);
        }
      }
      if ((await t.cas('pt_accLedger/' + id, was, next)) === CHANGED) throw new Error('This movement was changed by someone else — nothing was saved. Refresh and try again.');
      return { ok: true as const, id, repeat: false, row: next };
    }

    // add / return: a new row with an id the request decides, so a repeat finds it
    const id = 'acc_' + requestKey(email, 'accessory-movement', x.requestId);
    const had: any = await t.get('pt_accLedger/' + id);
    if (had) return { ok: true as const, id, repeat: true, row: had };
    if (!items.some(i => i && accCode(i.code) === accCode(code))) throw new Error(`"${code}" is not on the accessories list.`);
    const q = parseFloat(String(x.qty));
    let rec: any;
    if (x.op === 'return') {
      let out = 0, back = 0, canon = code;
      for (const r of ledger) {
        if (accCode(r.itemCode) !== accCode(code) || s(r.issuedTo).toLowerCase() !== s(x.issuedTo).toLowerCase()) continue;
        if (r.txnType === 'OUT') out += num(r.qty); else if (r.txnType === 'RETURN') back += num(r.qty);
        canon = r.itemCode;
      }
      const held = r3(out - back);
      if (held <= 0) throw new Error(`Nothing is out with ${s(x.issuedTo)} for that item.`);
      if (q > held) throw new Error(`Only ${nf(held)} is out with ${s(x.issuedTo)} — more than that cannot come back.`);
      rec = { _id: id, txnType: 'RETURN', itemCode: canon, qty: q, date: s(x.date), issuedTo: s(x.issuedTo), ref: '', remarks: s(x.remarks), createdBy: email, createdAt: nowIso };
    } else {
      const move = accMove({ txnType: x.txnType, qty: q });
      if (move < 0) {
        const bal = accBalance(ledger, code);
        if (bal + move < 0) throw new Error(shortMsg(x.txnType!, code, move, bal));
      }
      rec = { _id: id, txnType: x.txnType, itemCode: code, qty: q, date: s(x.date), ref: s(x.ref), remarks: s(x.remarks), issuedTo: s(x.issuedTo), createdBy: email, createdAt: nowIso };
    }
    await t.save([{ k: 'put', p: 'pt_accLedger/' + id, v: rec, t: nowIso }], 'server · accessory movement');
    return { ok: true as const, id, repeat: false, row: rec };
  }, email);
}

/* --------------------------------------------------------------------- items */
export interface ItemInput {
  requestId: string; op: 'add' | 'edit' | 'delete'; code: string; newCode?: string;
  name?: string; category?: string; unit?: string; reorderLevel?: number | string | null; returnable?: 'follow' | 'yes' | 'no';
}
export function checkItemInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['add', 'edit', 'delete'].includes(x.op)) return 'Unknown operation.';
  if (!s(x.code)) return 'Enter the code.';
  if (s(x.code).length > 60 || s(x.newCode).length > 60 || s(x.name).length > 200 || s(x.unit).length > 30) return 'Something is too long.';
  if (x.returnable != null && !['follow', 'yes', 'no'].includes(x.returnable)) return 'Comes back? is follow the kind, yes or no.';
  if (x.reorderLevel != null && x.reorderLevel !== '' && !isFinite(parseFloat(x.reorderLevel))) return 'The re-order level is a number.';
  return '';
}
/** The item record the page writes (accItemRec); a blank re-order level is null, "follow the kind" writes no flag. */
export function itemRec(v: Partial<ItemInput>, code: string): any {
  const rl = v.reorderLevel == null || v.reorderLevel === '' ? null : parseFloat(String(v.reorderLevel));
  const rec: any = { code, name: s(v.name), reorderLevel: rl != null && isFinite(rl) ? rl : null,
    category: (ACC_CATS as readonly string[]).includes(s(v.category)) ? s(v.category) : 'Other', unit: s(v.unit) || 'pcs' };
  if (v.returnable === 'yes') rec.returnable = true; else if (v.returnable === 'no') rec.returnable = false;
  return rec;
}

export async function saveAccessoryItem(email: string, x: ItemInput, d: AccDeps): Promise<{ ok: true; op: string; count: number }> {
  const bad = checkItemInput(x);
  if (bad) throw new Error(bad);
  await who(email, d, 'edit');
  const nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('acc-items');
    const cur = await t.get('pt_masters/accessories');
    const list = listOf(cur).slice();
    const at = list.findIndex(i => i && accCode(i.code) === accCode(x.code));
    let next: any[];
    if (x.op === 'add') {
      if (at >= 0) throw new Error(`${s(x.code)} already exists.`);
      next = list.concat([itemRec(x, s(x.code))]);
    } else {
      if (at < 0) throw new Error(`${s(x.code)} is not on the list any more.`);
      const used = valuesOf(await t.get('pt_accLedger')).filter(r => accCode(r.itemCode) === accCode(x.code)).length;
      if (x.op === 'delete') {
        if (used) throw new Error(`${list[at].code} cannot be removed — ${nf(used)} movement(s) point at it.`);
        next = list.filter((_, j) => j !== at);
      } else {
        // renaming a code that movements point at would orphan every one of them, so it is locked (as on the page)
        const code = used || !s(x.newCode) ? list[at].code : s(x.newCode);
        if (accCode(code) !== accCode(list[at].code) && list.some(i => i && accCode(i.code) === accCode(code))) throw new Error(`${code} already exists.`);
        next = list.slice(); next[at] = itemRec(x, code);
      }
    }
    if ((await t.cas('pt_masters/accessories', cur ?? null, next.length ? next : null)) === CHANGED) throw new Error('The accessories list was changed by someone else — nothing was saved. Refresh and try again.');
    void nowIso;
    return { ok: true as const, op: x.op, count: next.length };
  }, email);
}

/* ----------------------------------------------------------------------- CSV */
export interface CsvRow {
  code: string; name?: string; category?: string; unit?: string; reorderLevel?: number | string | null;
  txnType?: string; qty?: number | null; date?: string; issuedTo?: string; ref?: string; remarks?: string;
}
export const CSV_MAX_ROWS = 2000;
export function checkCsvInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!Array.isArray(x.rows) || !x.rows.length) return 'The file has no lines.';
  if (x.rows.length > CSV_MAX_ROWS) return `A file can have at most ${CSV_MAX_ROWS} lines; split it.`;
  for (let i = 0; i < x.rows.length; i++) {
    const r = x.rows[i], line = i + 1;
    if (!r || typeof r !== 'object' || !s(r.code)) return `Line ${line}: no code.`;
    if (r.category && !(ACC_CATS as readonly string[]).some(c => c.toLowerCase() === s(r.category).toLowerCase())) return `Line ${line}: "${r.category}" is not one of ${ACC_CATS.join(', ')}.`;
    if (r.txnType) {
      if (!ACC_TYPES.includes(r.txnType)) return `Line ${line}: "${r.txnType}" is not one of ${ACC_TYPES.join(', ')}.`;
      const q = r.qty == null ? NaN : parseFloat(String(r.qty));
      if (!isFinite(q) || q === 0) return `Line ${line}: "${r.qty ?? ''}" is not a quantity.`;
      if (q < 0 && r.txnType !== 'ADJUST') return `Line ${line}: only an adjustment can be negative.`;
      if ((r.txnType === 'OUT' || r.txnType === 'RETURN') && !s(r.issuedTo)) return `Line ${line}: an ${r.txnType} needs a name in "Issued to".`;
      if (!DAY_OK.test(s(r.date))) return `Line ${line}: the date is wrong.`;
    }
  }
  return '';
}

export async function importAccessories(email: string, x: { requestId: string; rows: CsvRow[] }, d: AccDeps): Promise<{ ok: true; items: number; moves: number; repeat: boolean }> {
  const bad = checkCsvInput(x);
  if (bad) throw new Error(bad);
  await who(email, d, 'edit');
  const nowIso = new Date(d.now()).toISOString(), key = requestKey(email, 'import-accessories', x.requestId);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('acc-items');
    const cur = await t.get('pt_masters/accessories');
    const items = listOf(cur).slice();
    const ledger = valuesOf(await t.get('pt_accLedger'));
    // a repeat of this request: its first movement is already there
    const firstId = 'acc_csv_' + key + '_0';
    if (x.rows.some(r => r.txnType) && ledger.some(r => r._id === firstId)) return { ok: true as const, items: 0, moves: 0, repeat: true };

    // items first, in one list: a blank column leaves what is already there alone (a movement file is not a chance to wipe names)
    const seen = new Map(items.map((i, n) => [accCode(i && i.code), n]));
    let added = 0;
    for (const r of x.rows) {
      const k = accCode(r.code), at = seen.get(k), was = at === undefined ? null : items[at];
      const cat = s(r.category) ? ACC_CATS.find(c => c.toLowerCase() === s(r.category).toLowerCase())! : '';
      const rl = r.reorderLevel == null || r.reorderLevel === '' ? null : parseFloat(String(r.reorderLevel));
      const rec: any = {
        code: was ? was.code : s(r.code),
        name: s(r.name) || (was && was.name) || '',
        category: cat || (was && was.category) || (/^\d+$/.test(s(r.code)) ? 'Zipper' : 'Other'),
        unit: s(r.unit) || (was && was.unit) || 'pcs',
        reorderLevel: rl != null && isFinite(rl) ? rl : (was ? was.reorderLevel ?? null : null),
      };
      if (was && was.returnable !== undefined) rec.returnable = was.returnable;
      if (at === undefined) { seen.set(k, items.length); items.push(rec); added++; } else items[at] = rec;
    }

    // the shelf after the whole file must not be below nothing where it was not already
    const moves = x.rows.filter(r => r.txnType);
    const delta = new Map<string, number>();
    for (const r of moves) delta.set(accCode(r.code), (delta.get(accCode(r.code)) || 0) + accMove({ txnType: r.txnType, qty: r.qty }));
    for (const [c, dl] of delta) {
      const before = accBalance(ledger, c), after = r3(before + dl);
      if (after < 0 && after < before) throw new Error(`"${c}" would be left at ${nf(after)} by this file (now ${nf(before)}). Put its opening or in-stock lines in the file, or take in stock first.`);
    }

    const changes: object[] = [];
    moves.forEach((r, i) => {
      const id = 'acc_csv_' + key + '_' + i;
      changes.push({ k: 'put', p: 'pt_accLedger/' + id, t: nowIso, v: { _id: id, txnType: r.txnType, itemCode: items[seen.get(accCode(r.code))!].code, qty: parseFloat(String(r.qty)),
        date: s(r.date), issuedTo: s(r.issuedTo), ref: s(r.ref), remarks: s(r.remarks), createdBy: email, createdAt: nowIso } });
    });
    if ((await t.cas('pt_masters/accessories', cur ?? null, items)) === CHANGED) throw new Error('The accessories list was changed by someone else — nothing was saved. Refresh and try again.');
    await t.save(changes, 'server · accessories import');
    return { ok: true as const, items: added, moves: moves.length, repeat: false };
  }, email);
}
