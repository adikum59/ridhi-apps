/* ACCESSORIES: THE PAGE'S OWN STOCK MATHS, PORTED (screen key acc). Pure functions, no registers, no clock.
 *
 * From Replenish-App/src/app/inventory/accessories.js, as written: ACC_SIGN, accCat, accUnit, accReturnable, accWho, accSign, accKnown,
 * accQty, accMove, accCode, accBalances, accLow, accOutWith. The balance of an item is the sum of its ledger rows (never a stored
 * number); who-has-what is issued less returned, by person and item.
 *
 * Page quirks kept on purpose:
 *  - a movement against a code nobody entered is an ORPHAN row (shown and counted, never hidden);
 *  - an unknown movement type has sign 0 and still counts as a movement (n++) but moves nothing;
 *  - accBalances keys a plain object by the upper-cased code, so number-like codes (zipper chain lengths) come first in insertion order
 *    before the final sort; two items with the same code collapse into the LAST one's name and reorder level (first one's position);
 *  - accLow: a reorder level that is not a positive number means 1000;
 *  - accOutWith counts only OUT and RETURN; a row with nobody named goes under "(nobody named)"; the item is the FIRST master row with that code. */

export type Row = Record<string, any>;

export const ACC_SIGN: Readonly<Record<string, number>> = Object.freeze({ OPENING: 1, IN: 1, OUT: -1, RETURN: 1, ADJUST: 1 });
export const ACC_TYPES = ['OPENING', 'IN', 'OUT', 'RETURN', 'ADJUST'] as const;
export const NOBODY = '(nobody named)';

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export const accCat = (it: Row | null | undefined): string => String((it && it.category) || '').trim() || 'Other';
export const accUnit = (it: Row | null | undefined): string => String((it && it.unit) || '').trim() || 'pcs';
export const accReturnable = (it: Row | null | undefined): boolean => (it && it.returnable !== undefined) ? it.returnable === true : accCat(it) === 'Tool';
export const accWho = (r: Row | null | undefined): string => String((r && r.issuedTo) || '').trim();
/** ACC_SIGN[tt], 0 when unknown (page: ACC_SIGN[tt] === undefined ? 0). Own keys only, so a type like "constructor" is unknown. */
export const accSign = (tt: unknown): number => (typeof tt === 'string' && has(ACC_SIGN, tt) ? ACC_SIGN[tt]! : 0);
export const accKnown = (tt: unknown): boolean => typeof tt === 'string' && has(ACC_SIGN, tt);
export const accQty = (r: Row | null | undefined): number => { const n = parseFloat(r && r.qty); return isFinite(n) ? n : 0; };
export const accMove = (r: Row | null | undefined): number => accQty(r) * accSign(r && r.txnType);
export const accCode = (c: unknown): string => String(c == null ? '' : c).trim().toUpperCase();
export const accLow = (it: Row | null | undefined): number => { const n = parseFloat(it && it.reorderLevel); return isFinite(n) && n > 0 ? n : 1000; };

export interface AccBalance { code: any; name: string; reorderLevel?: any; orphan?: boolean; inQty: number; outQty: number; qty: number; n: number }

/** accBalances: one row per item plus one per orphan code, sorted by code. */
export function accBalances(items: readonly Row[], ledger: readonly Row[]): AccBalance[] {
  const b: Record<string, AccBalance> = Object.create(null);
  items.forEach(it => { b[accCode(it.code)] = { code: it.code, name: it.name || '', reorderLevel: it.reorderLevel, inQty: 0, outQty: 0, qty: 0, n: 0 }; });
  ledger.forEach(r => {
    const k = accCode(r.itemCode);
    if (!b[k]) b[k] = { code: r.itemCode || '(unknown)', name: '', orphan: true, inQty: 0, outQty: 0, qty: 0, n: 0 };
    const e = b[k]!, m = accMove(r);
    e.n++;
    if (m >= 0) e.inQty += m; else e.outQty += -m;
    e.qty += m;
  });
  return Object.values(b).sort((a, b2) => String(a.code).localeCompare(String(b2.code)));
}

export interface AccHeld { who: string; code: string; name: string; unit: string; cat: string; returnable: boolean; out: number; back: number; n: number; last: string; held: number }

/** accOutWith: what is out with people, by person and item: issued less returned. */
export function accOutWith(items: readonly Row[], ledger: readonly Row[]): AccHeld[] {
  const by = new Map<string, AccHeld>();
  ledger.forEach(r => {
    if (r.txnType !== 'OUT' && r.txnType !== 'RETURN') return;
    const who = accWho(r) || NOBODY;
    const code = accCode(r.itemCode);
    const k = who.toLowerCase() + '|' + code;
    const it = items.find(x => accCode(x.code) === code);
    const e: AccHeld = by.get(k) || { who, code: r.itemCode || code, name: (it && it.name) || '',
      unit: accUnit(it), cat: accCat(it), returnable: accReturnable(it), out: 0, back: 0, n: 0, last: '', held: 0 };
    if (r.txnType === 'OUT') e.out += accQty(r); else e.back += accQty(r);
    e.n++;
    if (String(r.date || '') > e.last) e.last = String(r.date || '');
    by.set(k, e);
  });
  return [...by.values()].map(e => Object.assign(e, { held: e.out - e.back }))
    .sort((a, b) => b.held - a.held || String(a.who).localeCompare(String(b.who)));
}
