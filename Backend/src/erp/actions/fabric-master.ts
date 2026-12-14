/* ACTION · FABRIC MASTER, GREIGE & RFD FABRICS, VENDOR BOOK, HAND-ADDED FABRIC SKUs (9 Dec, masters phase).
 *
 * Pages: Replenish-App/src/app/masters/fabric-master.js (fmSave, fmAddFabric, fmAddVendor) and the fabric-SKU part of
 * Replenish-App/src/app/vendors/orders/place-vendor-order.js (fsManualCheck, fsManualSave, fsManualEdit, fsManualPlan / fsManualFile; the
 * template download, fsManualTemplate, saves nothing and stays in the browser). Today the page checks and writes by itself (ptPatch / ptCas);
 * here, as the signed-in person, in ONE transaction each, under a lock:
 *   field      one detail of a fabric (pt_masters/greigeRfd/<gNN>: count, constr, gw, rw, gsm, hsn, gr, rr) or of a vendor
 *              (pt_masters/vendorBook/<vNN>: name, contact, phone, city, gstin, pan, address, pincode, reg, tds). The page's own checks:
 *              GSTIN / PAN upper-cased and shaped, phone cleaned of spaces, dashes and +91 and 10 digits, pincode 6 digits, widths and rates a
 *              number not below zero (stored as a number, a blank stays blank), a vendor always keeps a name. The row must exist (the page
 *              wrote a stray fragment for a row that was gone) and only the details the page shows are changeable.
 *   addFabric  a new RFD fabric: the greige name is required, a fabric already on the list (same greige, or same RFD name) is refused, the
 *              numbers are checked, the code is the next gNN written ONLY where none is yet (compare-and-set; two people adding at once
 *              get two codes, the page's own 28 Nov rule)
 *   addVendor  a new vendor: name and a vendor type required, GSTIN/PAN upper-cased (PAN taken from the GSTIN when blank), the same name on
 *              the same type is refused, code = next vNN, written only where none is yet (the page wrote it blind)
 *   skuAdd     a fabric SKU typed in by hand: letters, digits, dashes; brand CPC / Ridhi / blank; colour and fabric required; direction
 *              Vertical / Horizontal / blank; side Front / Back / blank; not one the catalogue already builds from the master database; not
 *              one already added ("find it in the list and press Edit")
 *   skuEdit    an added fabric SKU changed (the SKU code stays); the same checks; it must exist; added-by / added-at are kept
 *   skuSheet   the filled-in sheet (rows as read from the file), planned as the page plans it (header found in the first 15 rows, columns by
 *              their names, a SKU already added is updated, a new one is added) and ALL OR NOTHING: one bad row and nothing is written
 * Safe to repeat: ids and markers come from the request (requestKey); a repeat finds its own row (field req) and writes nothing twice.
 * Rights: the fabric and vendor lists = admin only (the page: fmAdmin); fabric SKUs = admin or "Can edit the master database" (mdbEdit),
 * never a vendor (the page: mdbCanEdit).
 * NOT PORTED: reading the .xlsx file and making the template (browser work: the page sends the rows it read); the picture from the catalogue.
 * NEEDS A LOOKUP THE SERVER CANNOT MAKE ITSELF: the SKUs the catalogue builds from the master database (the page's fsBuiltSkus, from colour
 * codes and pictures). Take it as the optional dep builtSkus; without it every fabric-SKU save is refused in words — nothing is guessed. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, CHANGED } from './tx-kit.ts';
import { MDB_NO_EDIT } from './master-database.ts';

export const FM_NO_ADMIN = 'Only an admin can change the master data.';
export const FM_NO_BUILT = 'The server cannot yet tell which fabric SKUs the catalogue builds from the master database, so a fabric SKU cannot be saved from here. Nothing was saved.';
export interface FmPerms { admin?: boolean; vendor?: boolean; mdbEdit?: boolean }
export interface FmDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<FmPerms | null>;
  now: () => number;
  /** the fabric SKUs the catalogue builds by itself (page: fsBuiltSkus); optional — refused in words when missing */
  builtSkus?: () => Promise<Iterable<string> | null | undefined>;
}
export type FmOp = 'field' | 'addFabric' | 'addVendor' | 'skuAdd' | 'skuEdit' | 'skuSheet';
export interface FmInput { requestId: string; op: FmOp; list?: string; id?: string; field?: string; value?: unknown; values?: Record<string, any>; sku?: string; sheet?: any[][] }

const s = (v: unknown) => String(v == null ? '' : v).trim();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const fmKey = (v: unknown) => s(v).toLowerCase();
const fmVKey = (v: unknown) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const entriesOf = (v: any): [string, any][] => (v && typeof v === 'object' ? Object.entries(v) : []).filter(([k, r]) => !k.startsWith('_') && r && typeof r === 'object') as [string, any][];
const NUMERIC = ['gw', 'rw', 'gr', 'rr'];

export const FM_VTYPES = ['greige', 'rfd', 'quilt', 'cut', 'run'];
const FEAT_FIELDS = ['count', 'constr', 'gw', 'rw', 'gsm', 'hsn', 'gr', 'rr'];
const VENDOR_FIELDS = ['name', 'contact', 'phone', 'city', 'gstin', 'pan', 'address', 'pincode', 'reg', 'tds'];
const FM_RX: Record<string, [RegExp, string]> = {
  gstin: [/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'A GSTIN is 15 characters, e.g. 08ACMPJ6106C1ZV.'], pan: [/^[A-Z]{5}\d{4}[A-Z]$/, 'A PAN is 10 characters, e.g. ACMPJ6106C.'],
  phone: [/^[6-9]\d{9}$/, 'A phone number is 10 digits.'], pincode: [/^\d{6}$/, 'A pincode is 6 digits.'] };

/** One detail checked (page: fmCheck). '' = fine. */
export function fmCheck(k: string, v: string): string {
  if (v === '') return '';
  const r = FM_RX[k]; if (r && !r[0].test(v)) return r[1];
  if (NUMERIC.includes(k) && !(isFinite(+v) && +v >= 0)) return 'A number, please.';
  return '';
}
const cleanPhone = (v: string) => v.replace(/[\s-]/g, '').replace(/^\+?91(?=\d{10}$)/, '');

/* ---- the fabric SKU rules (page: place-vendor-order.js) ---- */
const FS_MAN_COLS: [string, string[]][] = [['sku', ['sku', 'fabric sku']], ['brand', ['brand']], ['code', ['colour code', 'color code', 'code']],
  ['colour', ['colour', 'color']], ['fabric', ['fabric', 'fabric type']], ['dir', ['print direction', 'direction', 'dir']], ['side', ['side']],
  ['imageUrl', ['picture url', 'picture', 'image url', 'image']], ['note', ['note', 'remarks', 'remark']]];
const fsBrandKey = (v: unknown) => { const t = s(v).toUpperCase(); return !t ? '' : (/^CPC/.test(t) ? 'CPC' : (/^(RBP|RIDHI)/.test(t) ? 'RBP' : '?')); };
const fsDirOf = (v: unknown) => { const t = s(v).toLowerCase(); return !t ? '' : (/^v/.test(t) ? 'Vertical' : (/^h/.test(t) ? 'Horizontal' : '?')); };
export const fsManKey = (sku: unknown) => s(sku).toUpperCase().replace(/[.#$\[\]\/]/g, '_');

/** One row, checked (page: fsManualCheck). taken = the SKUs the catalogue builds; seen = earlier in the same sheet. */
export function fsManualCheck(v: any, taken: Set<string> | null, seen: Set<string> | null): { err?: string; rec?: any } {
  const sku = s(v.sku).toUpperCase();
  if (!sku) return { err: 'Put in the fabric SKU.' };
  if (!/^[A-Z0-9][A-Z0-9_-]*$/.test(sku)) return { err: `${sku}: a fabric SKU is letters, digits and dashes only.` };
  if (taken && taken.has(sku)) return { err: `${sku} is already in the catalogue — it is built from the master database and cannot be added again.` };
  if (seen && seen.has(sku)) return { err: `${sku} is in the sheet twice.` };
  const brand = fsBrandKey(v.brand);
  if (brand === '?') return { err: `${sku}: brand is CPC or Ridhi (or blank).` };
  const colour = s(v.colour), fabric = s(v.fabric);
  if (!colour) return { err: `${sku}: put in the colour.` };
  if (!fabric) return { err: `${sku}: put in the fabric.` };
  const dir = fsDirOf(v.dir);
  if (dir === '?') return { err: `${sku}: print direction is Vertical or Horizontal (or blank).` };
  const side = s(v.side);
  if (side && !/^(front|back)$/i.test(side)) return { err: `${sku}: side is Front or Back (or blank).` };
  return { rec: { sku, brand, code: s(v.code), colour, fabric, dir, side: side ? side[0].toUpperCase() + side.slice(1).toLowerCase() : '', imageUrl: s(v.imageUrl), note: s(v.note) } };
}

/** The sheet, read and checked (page: fsManualPlan). Nothing is written here. rowsHave = keys already added by hand. */
export function fsManualPlan(rows: any[][], taken: Set<string>, rowsHave: Set<string>): { err?: string; add: any[]; upd: any[]; bad: string[] } {
  const none = { add: [] as any[], upd: [] as any[], bad: [] as string[] };
  let h = -1;
  for (let i = 0; i < Math.min(15, (rows || []).length); i++) {
    const low = (rows[i] || []).map(x => s(x).toLowerCase());
    if ((low.indexOf('sku') >= 0 || low.indexOf('fabric sku') >= 0) && (low.indexOf('fabric') >= 0 || low.indexOf('fabric type') >= 0)) { h = i; break; }
  }
  if (h < 0) return { ...none, err: 'No header row with SKU and Fabric — download the template and fill that.' };
  const low = rows[h].map(x => s(x).toLowerCase());
  const ix: Record<string, number> = {};
  FS_MAN_COLS.forEach(([k, names]) => { ix[k] = -1; for (const n of names) { const i = low.indexOf(n); if (i >= 0) { ix[k] = i; break; } } });
  const seen = new Set<string>(), add: any[] = [], upd: any[] = [], bad: string[] = [];
  rows.slice(h + 1).forEach((r, i) => {
    if (!(r || []).some(x => s(x))) return;
    const v: any = {}; FS_MAN_COLS.forEach(([k]) => { v[k] = ix[k] >= 0 ? s(r[ix[k]]) : ''; });
    const c = fsManualCheck(v, taken, seen);
    if (c.err) { bad.push('row ' + (h + 2 + i) + ': ' + c.err); return; }
    seen.add(c.rec.sku);
    (rowsHave.has(fsManKey(c.rec.sku)) ? upd : add).push(c.rec);
  });
  return { add, upd, bad };
}

export function checkFm(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['field', 'addFabric', 'addVendor', 'skuAdd', 'skuEdit', 'skuSheet'].includes(x.op)) return 'Say what to save: a detail, a new fabric, a new vendor, a fabric SKU or a sheet of fabric SKUs.';
  if (x.op === 'field') {
    if (!['greigeRfd', 'vendorBook'].includes(x.list)) return 'Which list — the fabrics or the vendors?';
    if (!s(x.id) || s(x.id).includes('/') || s(x.id).length > 100 || s(x.id).startsWith('_')) return 'That row is not valid. Press Refresh.';
    if (!(x.list === 'greigeRfd' ? FEAT_FIELDS : VENDOR_FIELDS).includes(x.field)) return 'That detail cannot be changed here.';
    if (x.value != null && typeof x.value === 'object') return 'The new value is not valid.';
    if (s(x.value).length > 500) return 'A box is too long.';
    return '';
  }
  if (x.op === 'skuSheet') {
    if (!Array.isArray(x.sheet) || x.sheet.some((r: any) => !Array.isArray(r))) return 'The sheet rows are missing.';
    if (x.sheet.length > 5000) return 'The sheet has too many rows (the most is 5,000). Split it.';
    if (x.sheet.some((r: any[]) => r.some(c => (typeof c === 'string' && c.length > 2000) || (c != null && typeof c === 'object')))) return 'A cell is too long or not valid.';
    return '';
  }
  if (!x.values || typeof x.values !== 'object' || Array.isArray(x.values)) return 'The form values are missing.';
  if (x.op === 'skuEdit' && !s(x.sku)) return 'Which fabric SKU?';
  if (Object.values(x.values).some(f => typeof f === 'string' && f.length > (x.op === 'skuAdd' || x.op === 'skuEdit' ? 2000 : 500))) return 'A box is too long.';
  return '';
}

const nextId = (list: any, p: string) => {
  const n = Object.keys(list && typeof list === 'object' ? list : {}).map(k => +((String(k).match(new RegExp('^' + p + '(\\d+)$')) || [])[1]) || 0);
  return p + String(Math.max(0, ...n) + 1).padStart(2, '0');
};

export async function fabricMaster(email: string, x: FmInput, d: FmDeps): Promise<any> {
  const bad = checkFm(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  const isSku = x.op.startsWith('sku');
  if (isSku) { if (!p || p.vendor || !(p.admin === true || p.mdbEdit === true)) throw new Error(MDB_NO_EDIT); }
  else if (!p || p.vendor || p.admin !== true) throw new Error(FM_NO_ADMIN);
  const nowIso = new Date(d.now()).toISOString();
  const rk = requestKey(email, 'fabric-master', x.requestId);

  let taken: Set<string> | null = null;
  if (isSku) {
    const b = d.builtSkus ? await d.builtSkus() : null;
    if (!b || typeof (b as any)[Symbol.iterator] !== 'function') throw new Error(FM_NO_BUILT);
    taken = new Set([...b].map(v => s(v).toUpperCase()));
  }

  return d.tx(async sql => {
    const t = txKit(sql);

    if (x.op === 'field') {
      const list = x.list!, id = s(x.id), k = x.field!, base = `pt_masters/${list}/${id}`;
      await t.lock('fabric-master:' + list);
      let v = s(x.value);
      if (['gstin', 'pan'].includes(k)) v = v.toUpperCase();
      if (k === 'phone') v = cleanPhone(v);
      const err = fmCheck(k, v); if (err) throw new Error(err);
      if (k === 'name' && !v) throw new Error('A vendor needs a name.');
      const cur: any = await t.get(base);
      if (!cur || typeof cur !== 'object') throw new Error(`That ${list === 'greigeRfd' ? 'fabric' : 'vendor'} is not on the list any more — press Refresh.`);
      const val = NUMERIC.includes(k) && v !== '' ? +v : v;
      await t.save([{ k: 'put', p: `${base}/${k}`, v: val, t: nowIso }], 'server · fabric master detail');
      return { ok: true, repeat: false, list, id, field: k, value: val };
    }

    if (x.op === 'addFabric') {
      const v = x.values!;
      const rfd = s(v.rfd), greige = s(v.greige);
      if (!greige) throw new Error('Enter the greige fabric name.');
      await t.lock('fabric-master:greigeRfd');
      const all: any = await t.get('pt_masters/greigeRfd');
      const have = entriesOf(all).map(([id, r]) => ({ id, ...r }));
      const mine = have.find(f => f.req === rk);
      if (mine) return { ok: true, repeat: true, id: mine.id };
      if (have.some(f => fmKey(f.greige) === fmKey(greige) || (rfd && fmKey(f.rfd) === fmKey(rfd)))) throw new Error('That fabric is already on the list.');
      for (const k of NUMERIC) { const b = fmCheck(k, s(v[k])); if (b) throw new Error(b); }
      const fabrics = (Array.isArray(v.fabrics) ? v.fabrics : String(v.fabrics == null ? '' : v.fabrics).split(',')).map((q: unknown) => s(q)).filter(Boolean);
      const rec: any = { order: have.length + 1, rfd, greige, hsn: s(v.hsn), fabrics, addedBy: email, addedAt: nowIso };
      ['count', 'constr', 'gsm'].forEach(k => { rec[k] = s(v[k]); });
      NUMERIC.forEach(k => { const q = s(v[k]); rec[k] = q === '' ? '' : +q; });
      rec.req = rk;
      let id = nextId(all, 'g'), ok = false;
      for (let i = 0; i < 12 && !ok; i++) {
        if ((await t.cas(`pt_masters/greigeRfd/${id}`, null, rec)) !== CHANGED) ok = true;
        else id = 'g' + String((+id.slice(1) || 0) + 1).padStart(2, '0');
      }
      if (!ok) throw new Error('Could not find a free code for the new fabric — press Refresh and try again.');
      return { ok: true, repeat: false, id };
    }

    if (x.op === 'addVendor') {
      const v = x.values!;
      const rec: any = {};
      ['name', 'type', 'contact', 'phone', 'city', 'state', 'address', 'pincode', 'gstin', 'pan', 'reg', 'tds'].forEach(k => { rec[k] = s(v[k]); });
      if (!rec.name) throw new Error('Enter the vendor name.');
      if (!FM_VTYPES.includes(rec.type)) throw new Error('Choose a vendor type.');
      rec.gstin = rec.gstin.toUpperCase(); rec.pan = rec.pan.toUpperCase() || (rec.gstin ? rec.gstin.slice(2, 12) : '');
      rec.phone = cleanPhone(rec.phone);
      for (const k of ['phone', 'pincode', 'gstin', 'pan']) { const b = fmCheck(k, rec[k]); if (b) throw new Error(b); }
      await t.lock('fabric-master:vendorBook');
      const all: any = await t.get('pt_masters/vendorBook');
      const have = entriesOf(all).map(([id, r]) => ({ id, ...r }));
      const mine = have.find(f => f.req === rk);
      if (mine) return { ok: true, repeat: true, id: mine.id };
      if (have.some(q => fmVKey(q.name) === fmVKey(rec.name) && q.type === rec.type)) throw new Error('That vendor is already on the list for this type.');
      Object.assign(rec, { order: have.length + 1, note: '', addedBy: email, addedAt: nowIso, req: rk });
      let id = nextId(all, 'v'), ok = false;
      for (let i = 0; i < 12 && !ok; i++) {
        if ((await t.cas(`pt_masters/vendorBook/${id}`, null, rec)) !== CHANGED) ok = true;
        else id = 'v' + String((+id.slice(1) || 0) + 1).padStart(2, '0');
      }
      if (!ok) throw new Error('Could not find a free code for the new vendor — press Refresh and try again.');
      return { ok: true, repeat: false, id, type: rec.type };
    }

    /* ---- fabric SKUs ---- */
    const rowOf = (rec: any, was: any) => Object.assign({}, was || {}, rec, { req: rk }, was ? { editedBy: email, editedAt: nowIso } : { addedBy: email, addedAt: nowIso });
    const put = async (key: string, was: any, row: any) => {
      if ((await t.cas('pt_masters/fabricSku/' + key, was ?? null, row)) === CHANGED)
        throw new Error(`Someone else changed fabric SKU ${row.sku} while this was being saved — nothing was saved. Press Refresh and try again.`);
    };

    if (x.op === 'skuAdd' || x.op === 'skuEdit') {
      const edit = x.op === 'skuEdit';
      const r = fsManualCheck(Object.assign({}, x.values, edit ? { sku: x.sku } : {}), taken, null);
      if (r.err) throw new Error(r.err);
      const key = fsManKey(r.rec.sku);
      await t.lock('fabric-sku:' + key);
      const was: any = await t.get('pt_masters/fabricSku/' + key);
      const there = !!(was && was.sku);
      if (there && was.req === rk) return { ok: true, repeat: true, sku: r.rec.sku, key };
      if (!edit && there) throw new Error(`${r.rec.sku} is already added — find it in the list and press Edit.`);
      if (edit && !there) throw new Error(`${r.rec.sku} is not on the list any more — press Refresh.`);
      await put(key, there ? was : null, rowOf(r.rec, there ? was : null));
      return { ok: true, repeat: false, sku: r.rec.sku, key, added: !there };
    }

    // skuSheet
    const list: any = (await t.get('pt_masters/fabricSku')) || {};
    const have = new Set(Object.keys(list));
    const plan = fsManualPlan(x.sheet!, taken!, have);
    if (plan.err) throw new Error(plan.err);
    if (plan.bad.length) throw new Error(`${nf(plan.bad.length)} row(s) need fixing — nothing has been saved.\n` + plan.bad.slice(0, 20).join('\n') + (plan.bad.length > 20 ? `\n… and ${nf(plan.bad.length - 20)} more` : ''));
    const recs = plan.add.concat(plan.upd);
    if (!recs.length) throw new Error('There is nothing to save.');
    if (recs.every(r => list[fsManKey(r.sku)] && list[fsManKey(r.sku)].req === rk)) return { ok: true, repeat: true, added: 0, updated: 0 };
    for (const key of recs.map(r => fsManKey(r.sku)).sort()) await t.lock('fabric-sku:' + key);
    for (const r of recs) { const key = fsManKey(r.sku), was = list[key] && list[key].sku ? list[key] : null; await put(key, was, rowOf(r, was)); }
    return { ok: true, repeat: false, added: plan.add.length, updated: plan.upd.length };
  }, email);
}
