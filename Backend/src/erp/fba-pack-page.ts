/* THE PACKING LIST'S TWO FBA LOOKUPS (9 Dec, step 2e). A packing list started from an FBA list (packing-lists.ts) needs
 *   fbaPlan(sql, listId)              the open FBA list it is packed for: its account and its lines (SKU, pieces), or null when the
 *                                     list is not open for packing any more
 *   boxesChanged(sql, listId, totals) what the boxes now hold per SKU, written onto the FBA list as its "packed" figure
 * Both read and write the FBA list (pt_fgiSettings/_fbaLists/<id>) in the CALLER'S transaction, with the same rules as the FBA list's own
 * `pack` op (actions/fba-lists.ts): only a list still 'open' or 'packed' takes boxes, every SKU must be on the list, never more than the
 * list's pieces, whole numbers only; the list becomes 'packed' while any line has packed pieces, and 'open' again when the boxes are empty.
 * The FBA lists' own lock ('fba-lists') is taken first, so a box change and an FBA list action never write the same list together. */

import type { Sql } from '../lib/pg.ts';
import { txKit } from './actions/tx-kit.ts';
import { FBL_PATH } from './actions/fba-lists.ts';

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const num = (v: unknown) => { const n = parseFloat(String(v)); return isFinite(n) ? n : 0; };
const keyOfSku = (list: any, sku: string): string | undefined => Object.keys(list.lines || {}).find(k => uc(list.lines[k].sku) === uc(sku));
const OPEN = ['open', 'packed'];
const idOk = (id: string) => /^[A-Za-z0-9_-]{1,100}$/.test(id);

export const fbaPlan = async (sql: Sql, listId: string) => {
  if (!idOk(s(listId))) return null;
  const open: any = await txKit(sql).get(`${FBL_PATH}/${s(listId)}`);
  if (!open || !OPEN.includes(open.status)) return null;
  const lines = Object.values<any>(open.lines || {}).filter(l => l && uc(l.sku) && num(l.qty) > 0).map(l => ({ sku: uc(l.sku), qty: num(l.qty) }));
  return { account: s(open.account), lines };
};

export const boxesChanged = async (sql: Sql, listId: string, totals: Record<string, number>) => {
  const id = s(listId);
  if (!idOk(id)) throw new Error('Which FBA list? The list number is not valid — nothing was saved.');
  const t = txKit(sql);
  await t.lock('fba-lists');
  const open: any = await t.get(`${FBL_PATH}/${id}`);
  if (!open || !OPEN.includes(open.status)) throw new Error('This FBA list is no longer open for packing — press Refresh. Nothing was saved.');
  const counts: Record<string, number> = {};
  for (const [sku, n] of Object.entries(totals || {})) {
    const key = keyOfSku(open, sku);
    if (!key) throw new Error(`${uc(sku)} is not on this FBA list — take it out of the boxes. Nothing was saved.`);
    counts[key] = (counts[key] || 0) + Number(n);
    if (!Number.isInteger(Number(n)) || Number(n) < 0 || counts[key] > num(open.lines[key].qty))
      throw new Error(`${open.lines[key].sku}: the FBA list has ${num(open.lines[key].qty)} piece(s) — pack no more than that, in whole pieces. Nothing was saved.`);
  }
  const lines: Record<string, any> = {};
  for (const [k, l] of Object.entries<any>(open.lines)) lines[k] = { ...l, packed: counts[k] || 0 };
  const next = { ...open, lines, status: Object.values<any>(lines).some(l => num(l.packed) > 0) ? 'packed' : 'open' };
  await t.save([{ k: 'put', p: `${FBL_PATH}/${id}`, v: next, t: new Date().toISOString() }], 'server · FBA list packed (from a packing list)');
};
