/* ACTION · PRESS INVENTORY, EDIT / DELETE AN ENTRY (9 Dec, production phase).
 *
 * Page: Replenish-App/src/app/production/press.js (data-press-edit, pressGuard, pressMonthFrozen) + core/edit-dialog.js (pressEdit: onSave / onDelete).
 * Press ADD (press.js pwSave) is switched off on the page since 5 Oct 2026 and is NOT here. Today the page checks and writes by itself (ptPut / ptDelete);
 * here, as the signed-in person, in ONE transaction each, under a lock on the entry (and, for an edit, on the order line):
 *   edit    pieces (a whole number, at least 1), remarks, and — admin only — the entry date (the day changes, the time already on the entry stays).
 *           The SKU and the order are never changed here. Pieces stay capped at what the order line asked for (the entry itself does not count against
 *           itself). The month of the entry, and the month it moves to, must not be frozen (pt_pressFreezes). Stamps: editedBy, editedAt.
 *           Fields the page does not show are kept (the page wrote back the whole row it had read, stale or not).
 *   delete  admin only (the page offers Delete to admins only); a month that is frozen is refused; a second press finds it gone and is not an error.
 * Rights: admin or "Can edit production entries" (prodEdit) for an edit; admin for a delete. Never a vendor. */

import type { Sql } from '../../lib/pg.ts';
import { txKit } from './tx-kit.ts';

export const PRESS_NO_EDIT = 'Changing an entry needs permission. Ask an admin to switch on "Can edit production entries" for your account.';
export const PRESS_NO_DELETE = 'Deleting a press entry is for an admin only.';
export interface PressPerms { admin?: boolean; vendor?: boolean; prodEdit?: boolean }
export interface PressDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<PressPerms | null>;
  now: () => number;
  /** Pieces in one pack of a SKU (page: obPcsPerPack) — only asked for a Shopify order line that carries no `pcs` of its own. */
  pcsPerPack?: (sku: string) => number;
}
export interface PressInput {
  requestId: string; op: 'edit' | 'delete'; id: string;
  values?: { pieces?: unknown; remarks?: unknown; entryDate?: unknown };   // entryDate: yyyy-mm-dd, admin only
}

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const p2 = (n: number) => String(n).padStart(2, '0');
const entriesOf = (v: any): [string, any][] => (v && typeof v === 'object' ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object') as [string, any][];

/** 'yyyy-mm-dd' when it is a real calendar day, else ''. */
export function isoDay(v: unknown): string {
  const m = s(v).match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!m) return '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? s(v) : '';
}
/** The day of a stored stamp ('dd/mm/yyyy, hh:mm', or an ISO text) as 'yyyy-mm-dd'; '' when it cannot be read. */
export function stampDay(v: unknown): string {
  const t = s(v);
  const m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return isoDay(`${m[3]}-${p2(+m[2])}-${p2(+m[1])}`);
  const i = t.match(/^(\d{4}-\d{2}-\d{2})/);
  return i ? isoDay(i[1]) : '';
}
export const monthOf = (day: string) => (day ? day.slice(0, 7) : '');
/** The stamp with the day changed and the time kept (page: ptStampFrom); a stamp with no time takes the time now in India. */
export function restamp(old: unknown, day: string, nowMs: number): string {
  const [y, mo, d] = day.split('-').map(Number);
  const t = s(old).match(/,\s*(\d{1,2}):(\d{2})/);
  const ist = new Date(nowMs + 330 * 60000);
  const hh = t ? +t[1] : ist.getUTCHours(), mm = t ? +t[2] : ist.getUTCMinutes();
  return `${p2(d)}/${p2(mo)}/${y}, ${p2(hh)}:${p2(mm)}`;
}

export function checkPress(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (x.op !== 'edit' && x.op !== 'delete') return 'Say whether to edit or delete the press entry.';
  if (typeof x.id !== 'string' || !s(x.id) || s(x.id).includes('/') || s(x.id).length > 100) return 'Which press entry? (id)';
  if (x.op === 'delete') return '';
  const v = x.values;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'The form values are missing.';
  const pcs = s(v.pieces);
  if (!/^\d+$/.test(pcs) || Number(pcs) < 1) return 'Pieces must be at least 1.';
  if (Number(pcs) > 1_000_000) return 'Pieces is too large.';
  if (v.remarks != null && typeof v.remarks !== 'string') return 'Remarks must be text.';
  if (s(v.remarks).length > 500) return 'Remarks is too long.';
  if (s(v.entryDate) !== '' && !isoDay(v.entryDate)) return 'The entry date is not a date (use year-month-day).';
  return '';
}

/** Pieces an order line asks for (page: obPieces summed over the order book rows of the order + SKU). '' error text when it cannot be told. */
function orderedOf(rows: [string, any][], orderNo: string, sku: string, pack?: (sku: string) => number): { n: number; err: string } {
  let n = 0;
  for (const [, r] of rows) {
    if (uc(r.orderNo) !== orderNo || uc(r.sku) !== sku) continue;
    const q = parseInt(String(r.qty), 10) || 0;
    const shop = s(r.src) === 'SHP' || orderNo.startsWith('SHP-');
    if (!shop) { n += q; continue; }
    const pcs = parseInt(String(r.pcs), 10);
    if (pcs > 0) { n += pcs; continue; }
    let per = 0; try { per = Number(pack ? pack(sku) : 0); } catch { per = 0; }
    if (!(per > 0)) return { n: 0, err: `Order ${orderNo} · ${sku}: the pieces per pack are not known here, so the order's pieces cannot be worked out. Use the Order Console figures or ask an admin.` };
    n += q * per;
  }
  return { n, err: '' };
}

export async function pressEdit(email: string, x: PressInput, d: PressDeps): Promise<any> {
  const bad = checkPress(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  const mayEdit = !!p && !p.vendor && (p.admin === true || p.prodEdit === true);
  if (!mayEdit) throw new Error(PRESS_NO_EDIT);
  const isAdmin = p!.admin === true;
  if (x.op === 'delete' && !isAdmin) throw new Error(PRESS_NO_DELETE);
  const nowIso = new Date(d.now()).toISOString();
  const id = s(x.id), path = 'pt_pressInventory/' + id;

  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('press-entry:' + id);
    const cur: any = await t.get(path);
    const frozen = async (day: string) => { const f: any = await t.get('pt_pressFreezes'); return !!day && !!f && typeof f === 'object' && !!f[monthOf(day)]; };

    if (x.op === 'delete') {
      if (!cur || typeof cur !== 'object') return { ok: true, repeat: true, id, removed: 0 };   // already gone: a second press is not an error
      const day = stampDay(cur.entryDate);
      if (await frozen(day)) throw new Error(`${monthOf(day)} is frozen — press entries for that month are locked.`);
      await t.save([{ k: 'put', p: path, v: null, t: nowIso }], 'server · press entry delete');
      return { ok: true, repeat: false, id, removed: 1, sku: uc(cur.sku), pieces: parseInt(String(cur.pieces), 10) || 0 };
    }

    if (!cur || typeof cur !== 'object' || !cur.sku) throw new Error('That press entry is not on the list any more — press Refresh.');
    const v = x.values!;
    const pcs = parseInt(s(v.pieces), 10), remarks = s(v.remarks);
    const oldDay = stampDay(cur.entryDate), newDay = isoDay(v.entryDate);
    if (newDay && newDay !== oldDay && !isAdmin) throw new Error('Only an admin can change the entry date.');
    const moves = !!newDay && newDay !== oldDay;
    // nothing differs = the same request again (or a save of nothing): write nothing
    if ((parseInt(String(cur.pieces), 10) || 0) === pcs && s(cur.remarks) === remarks && !moves) return { ok: true, repeat: true, id, pieces: pcs };

    const sku = uc(cur.sku), orderNo = uc(cur.orderNo);
    if (orderNo) {
      await t.lock('press-line:' + orderNo + '|' + sku);
      const ordered = orderedOf(entriesOf(await t.get('pt_orderBook', 'orderNo', orderNo)), orderNo, sku, d.pcsPerPack);
      if (ordered.err) throw new Error(ordered.err);
      if (!ordered.n) throw new Error(`Order ${orderNo} has no line for SKU ${sku} — pick the correct Order ID.`);
      const used = entriesOf(await t.get('pt_pressInventory', 'orderNo', orderNo))
        .filter(([k, r]) => k !== id && uc(r.orderNo) === orderNo && uc(r.sku) === sku)
        .reduce((a, [, r]) => a + (parseInt(String(r.pieces), 10) || 0), 0);
      if (used + pcs > ordered.n)
        throw new Error(`Order ${orderNo} · ${sku}: ordered ${nf(ordered.n)} pcs, already pressed ${nf(used)} pcs — at most ${nf(ordered.n - used)} more allowed. Entry blocked.`);
    }
    for (const day of moves ? [oldDay, newDay] : [oldDay])     // the month it leaves and the month it lands in
      if (await frozen(day)) throw new Error(`${monthOf(day)} is frozen — press entries for that month are locked.`);

    const rec: any = { ...cur, pieces: pcs, remarks, editedBy: email, editedAt: nowIso };
    delete rec._key;
    if (moves) rec.entryDate = restamp(cur.entryDate, newDay, d.now());
    await t.save([{ k: 'put', p: path, v: rec, t: nowIso }], 'server · press entry edit');
    return { ok: true, repeat: false, id, sku, pieces: pcs };
  }, email);
}
