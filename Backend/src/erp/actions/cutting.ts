/* ACTION · CUTTING DATA, ADD / EDIT / DELETE A CUTTING ENTRY (9 Dec, production phase).
 *
 * Page: Replenish-App/src/app/core/look-alike-skus.js (cwSave, cutWrite, cutSaveHeld, cutGuard), core/edit-dialog.js (cutEdit, cutBelowIssued).
 * Register pt_cuttingData/<id>. Today the page checks and writes by itself (ptPut / ptDelete); here, as the signed-in person, in ONE
 * transaction, under a lock on the order line:
 *   add     the SKU is in the master (or the Custom SKUs list); whole pieces; the fabric (from the Fabric Type master, or the SKU's own cloth, or
 *           "other cloth": rejected tablecloth / wastage); cloth figures not negative and waste not more than the cloth used; a real date,
 *           not ahead, at most 60 days back (an admin may go further back); an Order ID; the order's room (cutGuard — a page lookup, see deps);
 *           the month not frozen (pt_cuttingFreezes). The id comes from the request, so a repeat writes nothing twice.
 *   edit    pieces / fabric / order / remarks / cloth figures / (admin) cut date; the order's room with THIS entry left out; the cut on an order
 *           never goes below what karigars were already given (cutBelowIssued — a page lookup); frozen months; a box sent empty clears the cloth figure
 *   delete  admin only; refused while it would take the cut below what was issued, and in a frozen month
 * Rights: add = admin or the Cutting Data screen ('pcut'); edit = admin or "Can edit production" (prodEdit); delete = admin. Never a vendor.
 *
 * DEPS the page works out (page code, like job-work-page.ts): cutGuard, belowIssued, and optionally skuOf (look-alike fill) and qcDirect.
 * Without cutGuard / belowIssued the action refuses in words (nothing guessed); without skuOf it reads the master and Custom SKUs itself.
 *
 * Not copied from the page (its bugs): the edit let a month's entry be moved OUT of a frozen month and the delete ignored the freeze (both
 * checked here); the edit did not check waste against cloth used (checked here); 2.5 pieces was saved as 2 when the switch was off (refused);
 * the page's own-cloth rule refused every fabric when the Fabric Type master read empty (here an empty list checks nothing). */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey } from './tx-kit.ts';

export const CUT_NO_SCREEN = 'This screen is not open to your account.';
export const CUT_NO_EDIT = 'Changing an entry needs permission. Ask an admin to switch on "Can edit production entries" for your account — you can still add new entries.';
export const CUT_NO_DELETE = 'Deleting an entry is an admin\'s only.';
export const CUT_DATE_BACK_DAYS = 60;

export interface CutPerms { admin?: boolean; vendor?: boolean; prodEdit?: boolean; tabs?: string[]; replTabs?: string[] }
export interface CutDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<CutPerms | null>;
  now: () => number;
  /** cutGuard: '' when the order line has room for `pieces` more (the entry `exclId` left out), else the sentence to show. */
  cutGuard?: (sql: Sql, orderNo: string, sku: string, pieces: number, exclId: string) => Promise<string>;
  /** cutBelowIssued: '' when the line keeps at least what was issued once this entry has `pcs` good pieces (0 = it leaves the line). */
  belowIssued?: (sql: Sql, orderNo: string, sku: string, exclId: string, pcs: number) => Promise<string>;
  /** cutSkuOf: the master row of a SKU (look-alike fill included). Optional: without it the master and Custom SKUs are read here. */
  skuOf?: (sql: Sql, sku: string) => Promise<any>;
  /** flowPlanQcDirect: an embroidered line goes straight to QC. Optional: without it the entry is not marked. */
  qcDirect?: (sql: Sql, orderNo: string, sku: string) => Promise<boolean>;
}
export interface CutInput {
  requestId: string; op: 'add' | 'edit' | 'delete'; id?: string;
  sku?: string; orderNo?: string; pieces?: number | string; fabric?: string; clothFrom?: '' | 'rejected' | 'waste';
  fabricUsed?: number | string | null; fabricWaste?: number | string | null; fabricWasteWidth?: number | string | null;
  remarks?: string; cutDate?: string;    // YYYY-MM-DD
}

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const ID_OK = /^[A-Za-z0-9_-]{1,100}$/;
const CLOTH_OTHER: Record<string, string> = { rejected: 'Rejected tablecloth', waste: 'Wastage fabric' };
const entriesOf = (v: any): any[] => (v && typeof v === 'object' ? (Array.isArray(v) ? v : Object.values(v)) : []).filter((r: any) => r && typeof r === 'object');
const hasTab = (p: CutPerms, t: string) => ([] as string[]).concat(p.tabs || [], p.replTabs || []).includes(t);
const strip = (v: any) => { if (v && typeof v === 'object' && !Array.isArray(v)) { const o = { ...v }; delete o._key; return o; } return v; };
const p2 = (n: number) => String(n).padStart(2, '0');
const isLegacy = (no: unknown) => /^LEG-/i.test(s(no));

/** Right to add: admin or the Cutting Data screen. */
export const mayAdd = (p: CutPerms | null) => !!p && !p.vendor && (p.admin === true || hasTab(p, 'pcut'));
/** Right to edit: admin or prodEdit (the page's ptCanEdit). */
export const mayEditCut = (p: CutPerms | null) => !!p && !p.vendor && (p.admin === true || p.prodEdit === true);

/** The page's date rule for something done (ptDateErr 'done'): a real day, not ahead of today in India, within 60 days back unless admin. '' = fine. */
export function cutDateErr(date: string, nowMs: number, admin: boolean): string {
  const t = s(date).slice(0, 10);
  if (!t) return 'Enter the cutting date.';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(t) ? new Date(t + 'T00:00:00Z') : null;
  if (!d || isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== t) return `Cutting date: "${t}" is not a date.`;
  const today = new Date(nowMs + 330 * 60000).toISOString().slice(0, 10), words = t.split('-').reverse().join('-');
  if (t > today) return `Cutting date ${words} is in the future — pick today or an earlier day.`;
  const back = Math.round((Date.parse(today + 'T00:00:00Z') - d.getTime()) / 86400000);
  if (!admin && back > CUT_DATE_BACK_DAYS) return `Cutting date ${words} is more than ${CUT_DATE_BACK_DAYS} days back — ask an admin to enter it.`;
  return '';
}

/** The stored date text of the page (ptStampDate): "DD/MM/YYYY, HH:MM". timeOf = the time-of-day to keep (an edit keeps the entry's own). */
export function cutStamp(date: string, time: string): string {
  const [y, mo, d] = date.slice(0, 10).split('-').map(Number);
  return `${p2(d)}/${p2(mo)}/${y}, ${time}`;
}
/** YYYY-MM-DD from a stored date ("DD/MM/YYYY, HH:MM", or ISO); '' when unreadable. */
export function cutIso(v: unknown): string {
  const t = s(v);
  const m = t.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${p2(+m[2])}-${p2(+m[1])}`;
  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : '';
}
const timeOf = (v: unknown) => { const m = s(v).match(/(\d{1,2}):(\d{2})/); return m ? `${p2(+m[1])}:${m[2]}` : '00:00'; };

/** A typed cloth figure: '' = empty (undefined), else a number, 0 or more. Throws the sentence to show. */
function figure(raw: unknown, label: string): number | undefined {
  const t = s(raw);
  if (t === '') return undefined;
  const n = Number(t);
  if (!Number.isFinite(n)) throw new Error(`${label}: "${t}" is not a number.`);
  if (n < 0) throw new Error(`${label} cannot be below 0 — you typed ${t}.`);
  if (n > 1_000_000) throw new Error(`${label}: ${t} is too large — check the number.`);
  return n;
}
/** Waste is part of the cloth used: waste needs the cloth used, and cannot be more. '' = fine. */
export const wasteWhy = (used: number | undefined, waste: number | undefined) =>
  !(waste && waste > 0) ? '' : used === undefined ? 'Type the cloth used too: the waste back is checked against it.' : waste > used ? `Waste back (${waste} m) cannot be more than the cloth used (${used} m).` : '';
const piecesOf = (raw: unknown): number => {
  const t = s(raw);
  if (!/^\d+$/.test(t)) throw new Error(t === '' ? 'Enter how many pieces were cut.' : `Pieces cut must be whole pieces, 1 or more — you typed ${t}.`);
  const n = parseInt(t, 10);
  if (n < 1 || n > 1_000_000) throw new Error('Pieces cut must be between 1 and 1,000,000.');
  return n;
};

export function checkCutting(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['add', 'edit', 'delete'].includes(x.op)) return 'Say whether to add, edit or delete a cutting entry.';
  if (x.op !== 'add' && !ID_OK.test(s(x.id))) return 'Which cutting entry? (id)';
  if (x.op === 'delete') return '';
  for (const k of ['sku', 'orderNo', 'fabric', 'cutDate']) if (x[k] != null && typeof x[k] !== 'string') return `"${k}" must be text.`;
  if ([x.sku, x.orderNo, x.fabric].some(f => s(f).length > 200) || s(x.remarks).length > 500) return 'A box is too long.';
  if (x.clothFrom != null && !['', 'rejected', 'waste'].includes(x.clothFrom)) return 'The other cloth must be "rejected" or "waste".';
  if (x.op === 'add' && !uc(x.sku)) return 'Enter the SKU.';
  return '';
}

export async function cutting(email: string, x: CutInput, d: CutDeps): Promise<any> {
  const bad = checkCutting(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor) throw new Error(CUT_NO_SCREEN);
  const admin = p.admin === true;
  if (x.op === 'add' && !mayAdd(p)) throw new Error(CUT_NO_SCREEN);
  if (x.op === 'edit' && !mayEditCut(p)) throw new Error(CUT_NO_EDIT);
  if (x.op === 'delete' && !admin) throw new Error(CUT_NO_DELETE);
  if (x.op !== 'delete' && !d.cutGuard) throw new Error('The order\'s room for cutting cannot be checked on this server yet, so a cutting entry cannot be saved here — nothing was saved.');
  if (x.op !== 'add' && !d.belowIssued) throw new Error('What karigars were already given cannot be checked on this server yet, so a cutting entry cannot be changed here — nothing was saved.');
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString();
  const ist = new Date(nowMs + 330 * 60000), nowTime = `${p2(ist.getUTCHours())}:${p2(ist.getUTCMinutes())}`;

  return d.tx(async sql => {
    const t = txKit(sql);
    const frozen = async (iso: string) => {
      const m = iso.slice(0, 7);
      if (!m) return '';
      const f: any = await t.get('pt_cuttingFreezes/' + m);
      return f ? `${m} is frozen — cutting entries for that month are locked.` : '';
    };

    if (x.op === 'add') {
      const id = 'cut_' + requestKey(email, 'cutting', x.requestId);
      const sku = uc(x.sku), orderNo = s(x.orderNo);
      await t.lock('cut-line:' + orderNo.toUpperCase() + '|' + sku);
      const had: any = await t.get('pt_cuttingData/' + id);
      if (had && had.sku) return { ok: true, repeat: true, id, sku: uc(had.sku) };

      let m: any = d.skuOf ? await d.skuOf(sql, sku) : null;
      if (!m && !d.skuOf) {
        m = entriesOf(await t.get('pt_masterDB', 'sku', sku)).find(r => uc(r.sku) === sku) || entriesOf(await t.get('pt_customSkus', 'sku', sku)).find(r => uc(r.sku) === sku) || null;
      }
      if (!m) throw new Error(`SKU ${sku} is not in the master database.`);
      const pcs = piecesOf(x.pieces);
      const fabric = s(x.fabric), from = s(x.clothFrom);
      if (!fabric && !from) throw new Error('Pick the fabric.');
      if (!from) {
        const names = new Set(entriesOf(await t.get('pt_masters/fabricType')).filter(f => f.active !== false).map(f => s(f.desc || f.code)).filter(Boolean));
        if (names.size && !names.has(fabric) && fabric !== s(m.fabric)) throw new Error(`"${fabric}" is not in the Fabric Type master. Add it there first.`);
      }
      const cloth: Record<string, number> = {};
      for (const [k, label] of [['fabricUsed', 'Fabric used'], ['fabricWaste', 'Fabric waste'], ['fabricWasteWidth', 'Waste width']] as const) {
        const n = figure((x as any)[k], label); if (n !== undefined) cloth[k] = n;
      }
      const ww = wasteWhy(cloth.fabricUsed, cloth.fabricWaste); if (ww) throw new Error(ww);
      const dErr = cutDateErr(s(x.cutDate), nowMs, admin); if (dErr) throw new Error(dErr);
      if (!orderNo) throw new Error('Select an Order ID — every cutting entry is recorded against an order.');
      if (isLegacy(orderNo)) throw new Error(`${orderNo.toUpperCase()} is the legacy order — it only holds the pieces made before 15 Oct and takes no new cutting or issue. Pick the order these pieces are for.`);
      const gErr = await d.cutGuard!(sql, orderNo, sku, pcs, ''); if (gErr) throw new Error('Not saved — ' + gErr);
      const fz = await frozen(s(x.cutDate).slice(0, 10)); if (fz) throw new Error(fz);
      const qcDirect = d.qcDirect ? await d.qcDirect(sql, orderNo, sku) : false;
      const rec = { id, sku, articleType: s(m.articleType), articleSubtype: s(m.subtype || m.articleSubtype), color: s(m.color), size: s(m.size), pieces: pcs,
        cutDate: cutStamp(s(x.cutDate), nowTime), fabricWidth: from ? CLOTH_OTHER[from] : fabric, ...(from ? { clothFrom: from } : {}), ...cloth,
        orderNo, remarks: s(x.remarks), ...(qcDirect ? { qcDirect: true } : {}), addedBy: email, addedAt: nowIso };
      await t.save([{ k: 'put', p: 'pt_cuttingData/' + id, v: rec, t: nowIso }], 'server · cutting add');
      return { ok: true, repeat: false, id, sku, pieces: pcs, orderNo };
    }

    const id = s(x.id);
    await t.lock('cut-row:' + id);
    const raw: any = await t.get('pt_cuttingData/' + id), r = strip(raw);
    if (x.op === 'delete') {
      if (!r || !r.sku) return { ok: true, repeat: true, id, removed: 0 };      // already gone: a second press is not an error
      await t.lock('cut-line:' + s(r.orderNo).toUpperCase() + '|' + uc(r.sku));
      const below = await d.belowIssued!(sql, s(r.orderNo), s(r.sku), id, 0); if (below) throw new Error('Not deleted — ' + below);
      const fz = await frozen(cutIso(r.cutDate)); if (fz) throw new Error('Not deleted — ' + fz);
      await t.save([{ k: 'put', p: 'pt_cuttingData/' + id, v: null, t: nowIso }], 'server · cutting delete');
      return { ok: true, repeat: false, id, removed: 1, sku: uc(r.sku), pieces: Number(r.pieces) || 0 };
    }

    // edit
    if (!r || !r.sku) throw new Error('That cutting entry is not on the list any more — press Refresh.');
    await t.lock('cut-line:' + s(r.orderNo).toUpperCase() + '|' + uc(r.sku));
    const pcs = piecesOf(x.pieces === undefined ? r.pieces : x.pieces);
    const fabricWidth = x.fabric === undefined ? s(r.fabricWidth) : s(x.fabric);
    if (!fabricWidth) throw new Error('Enter the fabric.');
    const ord = x.orderNo === undefined ? s(r.orderNo) : s(x.orderNo), was = s(r.orderNo);
    if (!ord && was) throw new Error('Pick the Order ID these pieces were cut for.');
    if (ord && ord !== was && isLegacy(ord)) throw new Error(`${ord.toUpperCase()} is the legacy order — it only holds the pieces made before 15 Oct and takes no new cutting or issue. Pick the order these pieces are for.`);
    if (ord) { const g = await d.cutGuard!(sql, ord, s(r.sku), pcs, ord === was ? id : ''); if (g) throw new Error('Not saved — ' + g); }
    const good = Math.max(0, pcs - (r.rejected === true ? (parseInt(r.rejPieces, 10) || 0) : 0));
    const below = await d.belowIssued!(sql, was, s(r.sku), id, ord === was ? good : 0); if (below) throw new Error('Not saved — ' + below);
    const oldIso = cutIso(r.cutDate);
    let cutDate = r.cutDate;
    if (x.cutDate !== undefined && s(x.cutDate) && s(x.cutDate).slice(0, 10) !== oldIso) {
      if (!admin) throw new Error('Only an admin may change the cut date.');
      const dErr = cutDateErr(s(x.cutDate), nowMs, true); if (dErr) throw new Error(dErr);
      cutDate = cutStamp(s(x.cutDate), timeOf(r.cutDate));
    }
    const newIso = cutIso(cutDate);
    for (const iso of new Set([oldIso, newIso])) { const fz = await frozen(iso); if (fz) throw new Error(fz); }     // neither out of nor into a frozen month
    const next: any = { ...r, orderNo: ord, pieces: pcs, fabricWidth, remarks: x.remarks === undefined ? s(r.remarks) : s(x.remarks), cutDate, editedBy: email, editedAt: nowIso };
    if (ord !== was) { next.orderWas = was; next.orderSetBy = email; next.orderSetAt = nowIso; }
    for (const [k, label] of [['fabricUsed', 'Fabric used'], ['fabricWaste', 'Fabric waste'], ['fabricWasteWidth', 'Waste width']] as const) {
      const v = (x as any)[k];
      if (v === undefined) continue;                           // not sent: the stored figure stays
      const n = figure(v, label);
      if (n === undefined) delete next[k]; else next[k] = n;   // a box emptied empties the field: a blank and a nought are different
    }
    const ww = wasteWhy(next.fabricUsed, next.fabricWaste); if (ww) throw new Error(ww);
    await t.save([{ k: 'put', p: 'pt_cuttingData/' + id, v: next, t: nowIso }], 'server · cutting edit');
    return { ok: true, repeat: false, id, sku: uc(r.sku), pieces: pcs, orderNo: ord };
  }, email);
}
