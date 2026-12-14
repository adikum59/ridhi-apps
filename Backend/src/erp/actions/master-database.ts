/* ACTION · MASTER DATABASE, ADD / EDIT / DELETE A SKU, EDIT A CUSTOM SKU (9 Dec, masters phase part 1).
 *
 * Page: Replenish-App/src/app/masters/master-database-edit.js (mdbAddNew, mdbEdit, mdbEditCustom). The master is the table every other screen is
 * measured against, so a wrong row here is wrong everywhere. Today the page checks and writes by itself (ptPut / ptDelete); here, as the signed-in
 * person, in ONE transaction each, under a lock on the SKU:
 *   add     the same checks as the form (mdbValidate), the SKU not already in the master, the RECIPE for article + subtype + size fills only the
 *           BLANKS (what was typed wins; yes/no come from the recipe), the key comes from the request so a repeat writes nothing twice
 *   edit    the same checks; the row is found by its key; a SKU is never renamed while any live row uses it (that is the rename's job — it must
 *           rewrite every register together); fields the page does not show are kept (the page's whole-row write used to wipe them)
 *   delete  refused when the SKU is in Job Work, Cutting, Press, the Order Book or QC — said by name and count; otherwise EVERY row of that SKU goes
 *   custom  the same form onto pt_customSkus/<key>; the SKU code stays; everything the list holds and the form does not show is kept
 * Rights: admin or "Can edit the master database" (mdbEdit); custom edit also "Can edit production" (prodEdit). Never a vendor. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey } from './tx-kit.ts';

export const MDB_NO_EDIT = 'Changing the master database needs permission. Ask an admin to switch on "Can edit the master database" for your account.';
export interface MdbPerms { admin?: boolean; vendor?: boolean; mdbEdit?: boolean; prodEdit?: boolean }
export interface MdbDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<MdbPerms | null>;
  now: () => number;
}
export interface MdbInput { requestId: string; op: 'add' | 'edit' | 'delete' | 'custom'; key?: string; values?: Record<string, any>; sku?: string }

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const ASIN_RE = /^[A-Z0-9]{10}$/;
const num = (v: unknown): number | null => { const t = s(v); if (t === '') return null; const n = parseFloat(t); return isFinite(n) ? n : null; };
const m2 = (v: unknown): number | null => { const n = num(v); return n == null ? null : Math.round(n * 100) / 100; };
const isReady = (r: any) => { const m = s(r && r.manufacturer); return !!m && !/^ridhi\b/i.test(m); };
const packType = (v: unknown) => { const t = s(v).toLowerCase(); return !t ? '' : /^box|carton/.test(t) ? 'Box' : /^poly|bag/.test(t) ? 'Polythene' : ''; };
export const listing = (v: unknown) => { const t = s(v).toLowerCase().replace(/\s+/g, ' ');
  if (!t) return ''; if (/discontinu/.test(t)) return 'Discontinue'; if (/use ?in ?mix/.test(t)) return 'Use In Mix';
  if (/need/.test(t)) return 'Need Listing'; if (/list/.test(t)) return 'Listed'; return ''; };
const entriesOf = (v: any): [string, any][] => (v && typeof v === 'object' ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object') as [string, any][];

/* the recipe fields: [field, kind] (store.js RECIPE_FIELDS) */
const RECIPE_FIELDS: [string, string][] = [['fabric', 'fab'], ['consumption', 'num'], ['packOf', 'txt'], ['cuttingRequired', 'yn'], ['isZip', 'yn'], ['zipQty', 'num'],
  ['chainLength', 'num'], ['isRuffle', 'yn'], ['ruffleMeters', 'num'], ['ruffleFabric', 'fab'], ['isPiping', 'yn'], ['pipingMeters', 'num'],
  ['fillerFabricRequired', 'yn'], ['standardFillingQty', 'num'], ['packType', 'pack'], ['packMaterial', 'txt']];
const recNorm = (v: unknown) => s(v).toLowerCase().replace(/\s+/g, ' ').replace(/\s*[x×]\s*/g, 'x');
const recKey = (m: any) => [recNorm(m && m.articleType), recNorm(m && m.subtype), recNorm(m && m.size)].join('|');
const said = (v: unknown) => v !== undefined && v !== null && s(v) !== '';

/** The stored shape from the form's values (page: mdbRecord). Not recipe-filled: an edit's blank is somebody clearing a value. */
export function mdbRecord(v: any, isCustom: boolean): any {
  const yes = (k: string) => v[k] === 'yes' || v[k] === true;
  const ready = isReady(v);
  return {
    sku: uc(v.sku), articleType: s(v.articleType), subtype: s(v.subtype), color: s(v.color), size: s(v.size), brand: s(v.brand), packOf: s(v.packOf),
    fabric: s(v.fabric), manufacturer: s(v.manufacturer),
    cuttingRequired: ready ? false : !(v.cuttingRequired === 'no' || v.cuttingRequired === false),
    consumption: m2(v.consumption),
    isZip: yes('isZip'), chainLength: yes('isZip') ? num(v.chainLength) : null, zipQty: yes('isZip') ? (num(v.zipQty) || 1) : null,
    isRuffle: yes('isRuffle'), ruffleMeters: yes('isRuffle') ? m2(v.ruffleMeters) : null, ruffleFabric: yes('isRuffle') ? s(v.ruffleFabric) : '',
    isPiping: yes('isPiping'), pipingMeters: yes('isPiping') ? m2(v.pipingMeters) : null, pipingFabric: s(v.pipingFabric),
    packType: packType(v.packType), packMaterial: s(v.packMaterial),
    fillerFabricRequired: yes('fillerFabricRequired'), standardFillingQty: yes('fillerFabricRequired') ? num(v.standardFillingQty) : null,
    inventoryValuationPrice: num(v.inventoryValuationPrice), imageUrl: s(v.imageUrl),
    asin: uc(v.asin), parentAsin: uc(v.parentAsin), listingStatus: listing(v.listingStatus), isCustom,
  };
}

/** The form's checks in the page's order (page: mdbValidate). recipe = the recipe of this article/subtype/size, or null. */
export function mdbValidate(v: any, recipe: any): string {
  if (!uc(v.sku)) return 'SKU is required.';
  if (!s(v.articleType)) return 'Article type is required.';
  if (!s(v.subtype)) return 'Article subtype is required.';
  if (!s(v.color)) return 'Colour is required.';
  if (!s(v.size)) return 'Size is required.';
  if (s(v.asin) && !ASIN_RE.test(uc(v.asin))) return `ASIN "${s(v.asin)}" is not an ASIN — ten letters and digits, like B0CHW5KTPB.`;
  if (s(v.parentAsin) && !ASIN_RE.test(uc(v.parentAsin))) return `Parent ASIN "${s(v.parentAsin)}" is not an ASIN — ten letters and digits.`;
  if (s(v.packType) && !packType(v.packType)) return `Packing type "${s(v.packType)}" — pick Polythene or Box.`;
  const ready = isReady(v), yes = (k: string) => v[k] === 'yes' || v[k] === true;
  if (!ready && yes('isZip') && !((num(v.chainLength) ?? 0) > 0)) return 'Zip size (chain length) is required when zip is Yes.';
  if (!ready && yes('isZip') && s(v.zipQty) !== '' && !((num(v.zipQty) ?? 0) > 0)) return 'Zip quantity must be a number greater than zero.';
  if (!ready && yes('isRuffle') && !((num(v.ruffleMeters) ?? 0) > 0) && !((num(recipe && recipe.ruffleMeters) ?? 0) > 0))
    return 'Ruffle metres are required when ruffle is Yes (or fill them in the recipe for this product and size).';
  if (!ready && yes('isPiping') && !((num(v.pipingMeters) ?? 0) > 0)) return 'Piping dori metres are required when piping dori is Yes.';
  if (!ready && yes('fillerFabricRequired') && !((num(v.standardFillingQty) ?? 0) > 0)) return 'Standard filling quantity is required when filler fabric is Yes.';
  const p = num(v.inventoryValuationPrice);
  if (s(v.inventoryValuationPrice) !== '' && (p == null || p < 0)) return 'Inventory valuation price must be a number that is not negative.';
  return '';
}

/** A brand-new SKU filled from its recipe, blanks only (page: recipeFill). */
export function recipeFill(rec: any, r: any): { rec: any; from: string[] } {
  if (!r) return { rec, from: [] };
  const out = { ...rec }, from: string[] = [];
  for (const [f, kind] of RECIPE_FIELDS) {
    if (!said(r[f])) continue;
    if (kind === 'yn') { const want = recNorm(r[f]) === 'yes'; if (out[f] !== want) { out[f] = want; from.push(f); } continue; }
    if (said(out[f])) continue;
    out[f] = kind === 'num' ? num(r[f]) : kind === 'pack' ? packType(r[f]) : s(r[f]);
    from.push(f);
  }
  if (out.isZip !== true) { out.chainLength = null; out.zipQty = null; } else if (!((num(out.zipQty) ?? 0) > 0)) out.zipQty = 1;
  if (out.isRuffle !== true) { out.ruffleMeters = null; out.ruffleFabric = ''; }
  if (out.isPiping !== true) out.pipingMeters = null;
  if (out.fillerFabricRequired !== true) out.standardFillingQty = null;
  return { rec: out, from };
}

export function checkMdb(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['add', 'edit', 'delete', 'custom'].includes(x.op)) return 'Say whether to add, edit, delete or edit a custom SKU.';
  if (x.op === 'delete') { if (!uc(x.sku)) return 'Which SKU?'; return ''; }
  if (!x.values || typeof x.values !== 'object' || Array.isArray(x.values)) return 'The form values are missing.';
  if ((x.op === 'edit' || x.op === 'custom') && !s(x.key)) return 'Which row? (key)';
  if (s(x.key).includes('/') || s(x.key).length > 100) return 'That row key is not valid.';
  if (Object.values(x.values).some(f => typeof f === 'string' && f.length > 500)) return 'A box is too long.';
  return '';
}

const REGISTERS: [string, string][] = [['pt_baseData', 'Job Work Register'], ['pt_baseDone', 'Job Work Register'], ['pt_cuttingData', 'Cutting'],
  ['pt_pressInventory', 'Press'], ['pt_orderBook', 'Order Book'], ['pt_qcChecks', 'Quality Control'], ['pt_qcIssuance', 'Quality Control']];

async function usageOf(t: ReturnType<typeof txKit>, sku: string) {
  const breakdown: Record<string, number> = {}; let total = 0;
  for (const [path, label] of REGISTERS) {
    const n = entriesOf(await t.get(path, 'sku', sku)).filter(([, r]) => uc(r.sku) === sku).length;
    if (n) { breakdown[label] = (breakdown[label] || 0) + n; total += n; }
  }
  return { total, breakdown };
}
const usageText = (b: Record<string, number>) => Object.entries(b).map(([k, n]) => `${k}: ${n}`).join(', ');

export async function masterDatabase(email: string, x: MdbInput, d: MdbDeps): Promise<any> {
  const bad = checkMdb(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  const allowed = !!p && !p.vendor && (p.admin === true || p.mdbEdit === true || (x.op === 'custom' && p.prodEdit === true));
  if (!allowed) throw new Error(MDB_NO_EDIT);
  const nowIso = new Date(d.now()).toISOString();

  return d.tx(async sql => {
    const t = txKit(sql);
    const recipes = entriesOf(await t.get('pt_masters/recipe')).map(([, r]) => r);
    const recipeOf = (m: any) => recipes.find(r => recKey(r) === recKey(m)) || null;
    const find = async (sku: string) => entriesOf(await t.get('pt_masterDB', 'sku', sku)).filter(([, r]) => uc(r.sku) === sku);

    if (x.op === 'delete') {
      const sku = uc(x.sku);
      await t.lock('mdb-sku:' + sku);
      const rows = await find(sku);
      if (!rows.length) return { ok: true, repeat: true, sku, removed: 0 };   // already gone: a second press is not an error
      const u = await usageOf(t, sku);
      if (u.total > 0) throw new Error(`${sku} cannot be deleted — it is used in ${usageText(u.breakdown)}. Remove or reassign those ${nf(u.total)} row(s) first.`);
      await t.save(rows.map(([k]) => ({ k: 'put', p: 'pt_masterDB/' + k, v: null, t: nowIso })), 'server · master database delete');
      return { ok: true, repeat: false, sku, removed: rows.length };
    }

    const v = x.values!;
    if (x.op === 'custom') {
      const key = s(x.key), cur: any = await t.get('pt_customSkus/' + key);
      if (!cur || !cur.sku) throw new Error('That custom SKU is not on the list any more — press Refresh.');
      const form = { ...v, sku: cur.sku };      // the SKU code stays as it is — orders already point at it
      const err = mdbValidate(form, recipeOf(form));
      if (err) throw new Error(err);
      await t.lock('mdb-sku:' + uc(cur.sku));
      const rec = { ...cur, ...mdbRecord(form, true), isCustom: true, updatedAt: nowIso, updatedBy: email };
      await t.save([{ k: 'put', p: 'pt_customSkus/' + key, v: rec, t: nowIso }], 'server · custom SKU edit');
      return { ok: true, repeat: false, sku: uc(rec.sku), key };
    }

    const sku = uc(v.sku);
    const err = mdbValidate(v, recipeOf(v));
    if (err) throw new Error(err);
    if (x.op === 'add') {
      const key = 'mdb_' + requestKey(email, 'master-database', x.requestId);
      await t.lock('mdb-sku:' + sku);
      const had: any = await t.get('pt_masterDB/' + key);
      if (had && had.sku) return { ok: true, repeat: true, key, sku: uc(had.sku), from: [] };
      if ((await find(sku)).length) throw new Error(`SKU "${sku}" is already in the master database.`);
      const filled = recipeFill(mdbRecord(v, false), recipeOf(v));
      await t.save([{ k: 'put', p: 'pt_masterDB/' + key, v: filled.rec, t: nowIso }], 'server · master database add');
      return { ok: true, repeat: false, key, sku, from: filled.from };
    }

    // edit
    const key = s(x.key), cur: any = await t.get('pt_masterDB/' + key);
    if (!cur || !cur.sku) throw new Error('That SKU is not in the master database any more — press Refresh.');
    const was = uc(cur.sku);
    await t.lock('mdb-sku:' + was); if (sku !== was) await t.lock('mdb-sku:' + sku);
    if (sku !== was) {
      if ((await find(sku)).length) throw new Error(`SKU "${sku}" is already in the master database.`);
      const u = await usageOf(t, was);
      if (u.total > 0) throw new Error(`${was} is used in ${usageText(u.breakdown)}, so its code cannot be changed here — those rows would point at a SKU that no longer exists. Use Rename SKU, which changes them all together.`);
    }
    const rec = { ...cur, ...mdbRecord(v, cur.isCustom === true) };     // fields the page does not show are kept
    await t.save([{ k: 'put', p: 'pt_masterDB/' + key, v: rec, t: nowIso }], 'server · master database edit');
    return { ok: true, repeat: false, key, sku };
  }, email);
}
