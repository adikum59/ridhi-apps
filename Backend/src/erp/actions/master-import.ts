/* ACTION · MASTER DATABASE, IMPORT A CSV / EXCEL OF SKUs (9 Dec, masters phase part 2).
 *
 * Page: Replenish-App/src/app/masters/asin-from-amazon.js (the Import handler: $('ptmFile').onchange previews, $('ptmImpGo').onclick writes;
 * mdbFromCsv, mdbMerge, mdbFormOf, mdbYnFix, MDB_IMPORT_COLS from master-database-edit.js). Today the BROWSER reads the file, makes the plan, then
 * loops ptPut row by row with no rollback (a stop at row 400 leaves 399 written). Here the browser sends the ROWS it read (first row = header) and the
 * server does the rest, as the signed-in person, in ONE transaction:
 *   header      the same column names as the page (colIdx lists); no SKU column = refused with the header it saw; no rows under the header = refused.
 *               A column the file does not have SAYS NOTHING (undefined): a new SKU takes it from its recipe, an existing SKU keeps it.
 *   each row    sheet row number = position in the file + 1 (the page's). A blank row is skipped. No SKU, the same SKU twice in the file (the second is
 *               refused), or the form's checks failing on the row AS IT WOULD BE WRITTEN (what the file says over what the SKU already says) = the row is refused
 *               by its sheet row number, in the page's words ("row 7 (RTC-1): Size is required.").
 *   plan        RECOMPUTED here from the rows sent; nothing the browser worked out is trusted. A SKU not in the master = ADD; a SKU in it = UPDATE.
 *   add         mdbRecord, then the recipe for article + subtype + size fills the BLANKS (recipeFill; yes/no come from the recipe); the key comes from
 *               the request + the SKU, so a repeat of the same request writes nothing twice.
 *   update      mdbRecord on the merged form, written over the stored row so fields the page does not show are kept; the image link stays when the file
 *               has none; a row that already says exactly this is not written; compare-and-set (no screen name on those writes), so a row somebody
 *               changed meanwhile stops the import.
 *   ALL OR NOTHING  any refused row refuses the whole import (nothing is saved) unless the person says skipBad: true — the page's "apply the rest" —
 *               and then the good rows go in together or not at all. preview: true returns the plan and writes nothing.
 * Guards: at most 1500 rows, 80 columns, 500 characters a cell; a SKU found twice in the master is refused (which one would be updated?).
 * Rights: admin or "Can edit the master database" (mdbEdit). Never a vendor.
 * NOT PORTED: reading the .xlsx / .csv itself (the browser still does, and sends rows); the recipe, base-code, fabric and ASIN-from-Amazon imports (other
 *   saves); the on-screen counts and refresh. The page's looser duplicate check in the form (SKU already in the master) is not needed here: add vs update is decided by the master. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, CHANGED } from './tx-kit.ts';
import { mdbRecord, mdbValidate, recipeFill, MDB_NO_EDIT } from './master-database.ts';

export interface MimPerms { admin?: boolean; vendor?: boolean; mdbEdit?: boolean }
export interface MimDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<MimPerms | null>;
  now: () => number;
}
export interface MimInput { requestId: string; rows: unknown[][]; fileName?: string; skipBad?: boolean; preview?: boolean }

export const MIM_MAX_ROWS = 1500;
const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const yes = (v: unknown) => { const t = s(v).toLowerCase(); return t === 'yes' || t === 'y' || t === 'true' || t === '1'; };
const entriesOf = (v: any): [string, any][] => (v && typeof v === 'object' ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object') as [string, any][];
const recNorm = (v: unknown) => s(v).toLowerCase().replace(/\s+/g, ' ').replace(/\s*[x×]\s*/g, 'x');
const recKey = (m: any) => [recNorm(m && m.articleType), recNorm(m && m.subtype), recNorm(m && m.size)].join('|');

/** The page's colIdx: the first of the names that is in the header. */
const colIdx = (head: string[], names: string[]) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };

/** Header names, exactly the page's lists (asin-from-amazon.js $('ptmFile').onchange). */
const COLS: Record<string, string[]> = {
  sku: ['sku'], brand: ['brand'], article: ['article', 'article type', 'articletype'], subtype: ['subtype', 'article subtype'],
  color: ['color', 'colour'], size: ['size'], fabric: ['fabric'], consumption: ['consumption'], pack: ['pack of', 'packof', 'pack'],
  cutting: ['cutting required', 'cutting', 'cut required'], zip: ['zip'], zipqty: ['zips per piece', 'zip qty', 'zipqty'],
  zipsize: ['zip size', 'chain length', 'chainlength'], ruffle: ['ruffle'], rufflem: ['ruffle metres', 'ruffle meters', 'ruffle m'],
  rufflefab: ['ruffle fabric'], piping: ['piping dori', 'piping'], pipingm: ['piping dori metres', 'piping metres', 'piping dori per piece (m)'],
  filler: ['filler fabric', 'filler'], fillqty: ['filling qty', 'standard filling qty'], valprice: ['valuation price', 'inventory valuation price'],
  image: ['image', 'image url', 'picture'], asin: ['asin', 'child asin'], parent: ['parent asin', 'parentasin', 'parent'],
  maker: ['manufacturer', 'manufacturer name', 'maker'], pipingfab: ['piping fabric'], packtype: ['packing type', 'packing', 'pack type'],
  packmat: ['packing material', 'polythene / box used', 'polythene', 'box', 'packing item'], listing: ['listing status', 'india status', 'status'],
};
export const MIM_IMPORT_COLS = ['SKU', 'Brand', 'Article', 'Subtype', 'Color', 'Size', 'Fabric', 'Consumption', 'Pack of', 'Cutting required', 'Zip', 'Zips per piece',
  'Zip size', 'Ruffle', 'Ruffle metres', 'Ruffle fabric', 'Piping dori', 'Piping dori metres', 'Filler fabric', 'Filling qty', 'Valuation price', 'Image', 'ASIN',
  'Parent ASIN', 'Manufacturer', 'Piping fabric', 'Packing type', 'Packing material', 'Listing status'];

/** One row of the file in the form's shape; a column the file does not have comes back undefined (page: mdbFromCsv). */
function fromCsv(row: unknown[], ix: Record<string, number>): Record<string, any> {
  const has = (n: string) => ix[n] >= 0;
  const g = (n: string) => (has(n) ? s(row[ix[n]]) : undefined);
  const yn = (n: string, blank?: string) => (has(n) ? (g(n) === '' ? (blank || 'no') : (yes(g(n)) ? 'yes' : 'no')) : undefined);
  return {
    sku: g('sku'), brand: g('brand'), articleType: g('article'), subtype: g('subtype'), color: g('color'), size: g('size'), fabric: g('fabric'),
    consumption: g('consumption'), packOf: g('pack'),
    cuttingRequired: yn('cutting', 'yes'),     // blank has always meant yes on a new SKU; an absent COLUMN changes nothing on an existing one
    isZip: yn('zip'), zipQty: g('zipqty'), chainLength: g('zipsize'),
    isRuffle: yn('ruffle'), ruffleMeters: g('rufflem'), ruffleFabric: g('rufflefab'),
    isPiping: yn('piping'), pipingMeters: g('pipingm'),
    fillerFabricRequired: yn('filler'), standardFillingQty: g('fillqty'),
    inventoryValuationPrice: g('valprice'), imageUrl: g('image'),
    asin: g('asin'), parentAsin: g('parent'),
    manufacturer: g('maker'), pipingFabric: g('pipingfab'), packType: g('packtype'), packMaterial: g('packmat'), listingStatus: g('listing'),
  };
}

/** A master row as the page reads it: text yes/no become true/false, an embroidery article is not cut (page: mdbYnFix). */
const YN_FIELDS = ['cuttingRequired', 'isZip', 'isRuffle', 'isPiping', 'fillerFabricRequired', 'isCustom'];
function ynFix(r: any): any {
  const o = { ...r };
  for (const f of YN_FIELDS) if (typeof o[f] === 'string') o[f] = yes(o[f]);
  if (o.cuttingRequired !== false && /embroid/i.test(s(o.articleType) + ' ' + s(o.subtype))) o.cuttingRequired = false;
  return o;
}
/** A master row as the form would hold it (page: mdbFormOf). */
function formOf(r: any): Record<string, any> {
  const yn = (b: unknown) => (b ? 'yes' : 'no'), t = (v: unknown) => (v == null ? '' : String(v));
  return { sku: t(r.sku), brand: t(r.brand), articleType: t(r.articleType), subtype: t(r.subtype), color: t(r.color), size: t(r.size), fabric: t(r.fabric),
    consumption: t(r.consumption), packOf: t(r.packOf), cuttingRequired: yn(r.cuttingRequired !== false), isZip: yn(r.isZip), zipQty: t(r.zipQty),
    chainLength: t(r.chainLength), isRuffle: yn(r.isRuffle), ruffleMeters: t(r.ruffleMeters), ruffleFabric: t(r.ruffleFabric), isPiping: yn(r.isPiping),
    pipingMeters: t(r.pipingMeters), fillerFabricRequired: yn(r.fillerFabricRequired), standardFillingQty: t(r.standardFillingQty),
    inventoryValuationPrice: t(r.inventoryValuationPrice), imageUrl: t(r.imageUrl), asin: t(r.asin), parentAsin: t(r.parentAsin),
    manufacturer: t(r.manufacturer), pipingFabric: t(r.pipingFabric), packType: t(r.packType), packMaterial: t(r.packMaterial), listingStatus: t(r.listingStatus) };
}
/** What the file says, over what the SKU already says (page: mdbMerge). */
function merge(v: Record<string, any>, existing: any): Record<string, any> {
  const out: Record<string, any> = existing ? formOf(ynFix(existing)) : {};
  for (const k of Object.keys(v)) if (v[k] !== undefined) out[k] = v[k];
  return out;
}
/** Same content whatever the order of the keys. */
function same(a: any, b: any): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => k in b && same(a[k], b[k]));
}

export function checkMim(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!Array.isArray(x.rows)) return 'The file rows are missing.';
  if (x.rows.length < 2) return 'That file has no rows under the header.';
  if (x.rows.length - 1 > MIM_MAX_ROWS) return `That file has ${nf(x.rows.length - 1)} rows — import at most ${nf(MIM_MAX_ROWS)} at a time. Split the file and import it in parts.`;
  for (let i = 0; i < x.rows.length; i++) {
    const r = x.rows[i];
    if (!Array.isArray(r)) return `Row ${i + 1} of the file is not a row of cells.`;
    if (r.length > 80) return `Row ${i + 1} has ${nf(r.length)} columns — too many for this sheet.`;
    for (const c of r) {
      if (c != null && typeof c === 'object') return `Row ${i + 1} holds something that is not a plain cell.`;
      if (typeof c === 'string' && c.length > 500) return `Row ${i + 1} has a cell that is too long.`;
    }
  }
  if (x.fileName != null && (typeof x.fileName !== 'string' || x.fileName.length > 200)) return 'The file name is not valid.';
  return '';
}

export async function masterImport(email: string, x: MimInput, d: MimDeps): Promise<any> {
  const bad0 = checkMim(x);
  if (bad0) throw new Error(bad0);
  const p = await d.perms(email);
  if (!(!!p && !p.vendor && (p.admin === true || p.mdbEdit === true))) throw new Error(MDB_NO_EDIT);

  /* the header, as the page reads it */
  const head = x.rows[0].map(h => s(h).toLowerCase());
  const ix: Record<string, number> = {}; for (const k of Object.keys(COLS)) ix[k] = colIdx(head, COLS[k]);
  if (ix.sku < 0) throw new Error('No SKU column in that file (its first row reads: ' + x.rows[0].slice(0, 6).map(h => s(h).slice(0, 20)).join(' | ')
    + '). The header must carry: ' + MIM_IMPORT_COLS.join(', '));

  const nowIso = new Date(d.now()).toISOString();
  const file = s(x.fileName) || 'The file';

  return d.tx(async sql => {
    const t = txKit(sql);
    const recipeBy = new Map<string, any>();                         // the page's recipeMap: the last one of a key wins
    for (const [, r] of entriesOf(await t.get('pt_masters/recipe'))) recipeBy.set(recKey(r), r);
    const recipeOf = (m: any) => recipeBy.get(recKey(m)) || null;
    const bySku = new Map<string, [string, any][]>();
    for (const [k, r] of entriesOf(await t.get('pt_masterDB'))) { const u = uc(r.sku); if (u) bySku.set(u, (bySku.get(u) || []).concat([[k, r]])); }

    type Add = { key: string; sku: string; v: any; row: number };
    type Upd = { key: string; sku: string; v: any; cur: any; row: number };
    const add: Add[] = [], upd: Upd[] = [], bad: string[] = [], seen = new Set<string>(); let repeated = 0;
    for (let i = 1; i < x.rows.length; i++) {
      const row = x.rows[i];
      if (!row.length || row.every(c => s(c) === '')) continue;
      const v = fromCsv(row, ix), sku = uc(v.sku);
      if (!sku) { bad.push(`row ${i + 1}: no SKU`); continue; }
      if (seen.has(sku)) { bad.push(`row ${i + 1}: ${sku} appears more than once in this file`); continue; }   // one of them would be silently lost
      seen.add(sku);
      const hits = bySku.get(sku) || [];
      if (hits.length > 1) { bad.push(`row ${i + 1} (${sku}): ${sku} is in the master database ${nf(hits.length)} times — fix that first, so it is clear which row to update`); continue; }
      const merged = merge(v, hits.length ? hits[0][1] : null);
      const err = mdbValidate(merged, recipeOf(merged));
      if (err) { bad.push(`row ${i + 1} (${sku}): ${err}`); continue; }
      const key = 'mdb_' + requestKey(email, 'master-import', x.requestId + '|' + sku);
      if (!hits.length) add.push({ key, sku, v: merged, row: i + 1 });
      else if (hits[0][0] === key) repeated++;                       // this very request wrote it before: a repeat writes nothing
      else upd.push({ key: hits[0][0], sku, v: merged, cur: hits[0][1], row: i + 1 });
    }

    /* what each new row would take from its recipe */
    const planned = add.map(a => { const rec = recipeFill(mdbRecord(a.v, false), recipeOf(a.v)); if (a.v.imageUrl) rec.rec.imageUrl = a.v.imageUrl; return { ...a, rec: rec.rec, from: rec.from }; });
    const noRecipe = [...new Set(add.filter(a => !recipeOf(a.v)).map(a => [a.v.articleType, a.v.subtype, a.v.size].filter(Boolean).join(' · ')))];
    const updPlanned = upd.map(u => {
      const was = ynFix(u.cur);
      const rec = { ...u.cur, ...mdbRecord(u.v, was.isCustom === true) };
      rec.imageUrl = u.v.imageUrl || u.cur.imageUrl || '';
      return { ...u, rec };
    });
    const changed = updPlanned.filter(u => !same(u.rec, u.cur));
    const base = { added: planned.length, updated: changed.length, unchanged: updPlanned.length - changed.length, repeated, noRecipe,
      refused: bad.slice(0, 20), refusedCount: bad.length, noCloth: planned.filter(a => !s(a.rec.fabric)).length };

    if (x.preview === true) return { ok: true, preview: true, ...base };
    const lines = (n: number) => bad.slice(0, n).join(' · ') + (bad.length > n ? ` and ${nf(bad.length - n)} more` : '');
    if (bad.length && x.skipBad !== true) throw new Error(`${file}: nothing was saved — ${nf(bad.length)} row(s) refused: ${lines(5)}. Fix them and import again, or import only the rest.`);
    if (!planned.length && !changed.length) {
      if (repeated) return { ok: true, repeat: true, ...base };
      if (bad.length) throw new Error(`${file}: nothing was saved — ${nf(bad.length)} row(s) refused: ${lines(5)}.`);
      return { ok: true, repeat: false, ...base };                     // every row already says exactly what it says here
    }

    for (const a of [...planned, ...changed].map(a => a.sku).sort()) await t.lock('mdb-sku:' + a);
    /* an update only if the row is still what was read (a row somebody changed meanwhile stops the whole import); an add only if the key is still free */
    for (const u of changed) {
      if (await t.cas('pt_masterDB/' + u.key, u.cur, u.rec) === CHANGED)
        throw new Error(`Row ${u.row} (${u.sku}) was changed by someone else just now — nothing was saved. Press Refresh and import again.`);
    }
    /* new rows: the key comes from the request + the SKU and the SKU lock is held, so nothing else can be writing the same row */
    await t.save(planned.map(a => ({ k: 'put', p: 'pt_masterDB/' + a.key, v: a.rec, t: nowIso })), 'server · master import');
    return { ok: true, repeat: false, ...base };
  }, email);
}
