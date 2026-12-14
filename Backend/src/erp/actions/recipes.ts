/* ACTION · RECIPES, SAVE / SEED / UPLOAD A SHEET / APPLY TO THE SKUs (9 Dec, masters phase).
 *
 * Page: Replenish-App/src/app/inventory/store.js (RECIPE_FIELDS, recipeSave, recipeFillBlanks, recipeSeedPlan / recipeSeedRun, recipeApplyPlan /
 * recipeApplyRun), vendors/printing/printed-on-what.js (recipeSheetEntries, recipeUploadPlan, recipeUploadRun, the "Seed" and "Apply recipes"
 * buttons). A recipe is what one article + subtype + size is made of; it lives at pt_masters/recipe/<recPath(key)> and fills the blanks of every SKU
 * of that combination. Today the page works the plan out in the browser from whatever list it has loaded and writes it by itself; here the plan is
 * WORKED OUT AGAIN ON THE SERVER from the live master and recipes, as the signed-in person, in ONE transaction, under one lock ("recipes"):
 *   save    one recipe: needs article + subtype + size; every box checked (yes/no, a Fabric Type from the master, Polythene or Box, a number that is not
 *           negative); metres to 2 places; an empty box means "say nothing" and is removed; then the BLANKS of that combination's SKUs are filled
 *   seed    for every combination, each field the recipe has not been told yet, where every SKU that has said anything says the SAME thing
 *           (a disagreement is left, counted, never decided); a recipe that already says something is never overwritten; all in ONE write
 *   upload  a filled sheet (rows read by the page): per row the combination must exist in the master, per cell the same checks as save; a blank cell
 *           says nothing; a cell equal to the recipe is not a change; "set" (was empty) and "change" (was something else) counted apart; rows that
 *           break a rule are refused one by one with the page's words and the rest are written; then the blanks of those SKUs are filled
 *   apply   recipes onto the SKUs: "fill" = a blank on the SKU gets the recipe's value, "change" = a value the SKU already has is replaced (yes/no
 *           are always a change when they differ); written as field paths pt_masterDB/<key>/<field>, only the fields that differ; optional
 *           blanksOnly (no change), keys (only these combinations) and expect {fill, change} (what the person saw: if the live plan is different
 *           nothing is written)
 * The sizes "16x16", "16 X 16" and "16 × 16" are one size (recNorm); a recipe is found by article | subtype | size.
 * SAFE TO REPEAT: save / seed / upload stamp reqKey (from the requestId) on the recipes they write, a repeat finds it and writes nothing; apply
 * is state-based, a repeat finds nothing left to do.
 * Rights: admin or "Can edit the master database" (mdbEdit), never a vendor — as the page's mdbCanEdit.
 *
 * KEPT FROM THE PAGE: ready products (manufacturer not Ridhi) are treated like any SKU; the recipe stays the default and a SKU's own value wins
 * unless apply is asked to change it; the page's refused upload rows do not stop the other rows.
 * DIFFERENT FROM THE PAGE, ON PURPOSE: (1) the page's apply wrote the yes/no as the TEXT "yes"/"no" onto the SKU, which then counted as "not true"
 * and wiped its zip/ruffle details — here they are written as true / false; (2) the page tidied (zip off = no size, ruffle off = no metres ...) only
 * in memory — here the tidied fields are written too, where they differ; (3) upload kept "2.5abc" as typed and did not round metres — here a number
 * must be a number and metres are 2 places; (4) a recipe is written to the path it already has (never a second copy under a different spelling);
 * (5) a recipe field the page does not know is refused.
 * NOT PORTED: the sheet's reading (recipeSheetEntries, the page reads the file), the sheet / template downloads, the "what the SKUs say" display,
 * the screen refresh. */

import { txKit, requestKey, type Tx } from './tx-kit.ts';
import { MDB_NO_EDIT } from './master-database.ts';
import type { MdbDeps } from './master-database.ts';

export type RecipesDeps = MdbDeps;
export interface RecipesInput {
  requestId: string; op: 'save' | 'seed' | 'upload' | 'apply';
  rec?: Record<string, any>;                                   // save: { articleType, subtype, size, ...recipe fields }
  entries?: { articleType?: string; subtype?: string; size?: string; row?: number; vals?: Record<string, any> }[];   // upload: the sheet's rows
  blanksOnly?: boolean; keys?: string[];                       // apply
  expect?: { fill?: number; change?: number; set?: number; combos?: number; fields?: number };   // what the person saw
}

type Kind = 'fab' | 'num' | 'txt' | 'yn' | 'pack';
const FIELDS: [string, string, Kind][] = [
  ['fabric', 'Fabric', 'fab'], ['consumption', 'Consumption (m)', 'num'], ['packOf', 'Pack of', 'txt'], ['cuttingRequired', 'Cutting required', 'yn'],
  ['isZip', 'Zip', 'yn'], ['zipQty', 'Zips per piece', 'num'], ['chainLength', 'Zip size', 'num'], ['isRuffle', 'Ruffle', 'yn'],
  ['ruffleMeters', 'Ruffle metres', 'num'], ['ruffleFabric', 'Ruffle fabric', 'fab'], ['isPiping', 'Piping dori', 'yn'],
  ['pipingMeters', 'Piping dori metres', 'num'], ['fillerFabricRequired', 'Filler fabric', 'yn'], ['standardFillingQty', 'Filling qty', 'num'],
  ['packType', 'Packing', 'pack'], ['packMaterial', 'Polythene / box used', 'txt'],
];
const SPEC: Record<string, [string, Kind]> = Object.fromEntries(FIELDS.map(([f, l, k]) => [f, [l, k]]));
const M2 = ['consumption', 'ruffleMeters', 'pipingMeters'];
const MAX_ENTRIES = 3000;

const s = (v: unknown) => String(v == null ? '' : v).trim();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const said = (v: unknown) => v !== undefined && v !== null && s(v) !== '';
const recNorm = (v: unknown) => s(v).toLowerCase().replace(/\s+/g, ' ').replace(/\s*[x×]\s*/g, 'x');
const recKey = (m: any) => [recNorm(m && m.articleType), recNorm(m && m.subtype), recNorm(m && m.size)].join('|');
const recPath = (k: string) => String(k).replace(/[.#$\[\]/]/g, '_');
const num = (v: unknown): number | null => { const t = s(v); if (t === '') return null; const n = parseFloat(t); return isFinite(n) ? n : null; };
const m2 = (v: unknown): number | null => { const n = num(v); return n == null ? null : Math.round(n * 100) / 100; };
const packType = (v: unknown) => { const t = s(v).toLowerCase(); return !t ? '' : /^box|carton/.test(t) ? 'Box' : /^poly|bag/.test(t) ? 'Polythene' : ''; };
const entriesOf = (v: any): [string, any][] => (v && typeof v === 'object' ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object') as [string, any][];

export function checkRecipes(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['save', 'seed', 'upload', 'apply'].includes(x.op)) return 'Say whether to save a recipe, seed, upload a sheet or apply the recipes.';
  if (x.op === 'save') {
    if (!x.rec || typeof x.rec !== 'object' || Array.isArray(x.rec)) return 'The recipe is missing.';
    if (Object.values(x.rec).some(f => typeof f === 'string' && f.length > 300)) return 'A box is too long.';
  }
  if (x.op === 'upload') {
    if (!Array.isArray(x.entries) || !x.entries.length) return 'The sheet has no rows.';
    if (x.entries.length > MAX_ENTRIES) return `That sheet has more than ${nf(MAX_ENTRIES)} rows. Upload it in parts.`;
    if (x.entries.some((e: any) => !e || typeof e !== 'object' || Array.isArray(e) || (e.vals != null && (typeof e.vals !== 'object' || Array.isArray(e.vals))))) return 'A row of the sheet is not in the right shape.';
  }
  if (x.op === 'apply' && x.keys != null && (!Array.isArray(x.keys) || x.keys.some((k: any) => typeof k !== 'string'))) return 'The list of combinations is not valid.';
  if (x.expect != null && (typeof x.expect !== 'object' || Array.isArray(x.expect))) return 'What was shown is not valid.';
  return '';
}

/** One box checked and put in its stored spelling: { v } or { err }. `keep` = a fabric the recipe already has (the page's fabListOr). */
function cleanValue(f: string, raw: unknown, fabrics: string[], keep = ''): { v: string } | { err: string } {
  const [label, kind] = SPEC[f];
  if (raw !== null && typeof raw === 'object') return { err: `${label} is not valid.` };
  if (kind === 'yn') {
    const k = raw === true ? 'yes' : raw === false ? 'no' : recNorm(raw);
    return k === 'yes' || k === 'no' ? { v: k } : { err: `${label} must be yes or no, not "${s(raw)}".` };
  }
  if (kind === 'fab') {
    const hit = fabrics.find(x => recNorm(x) === recNorm(raw)) || (keep && recNorm(keep) === recNorm(raw) ? keep : '');
    return hit ? { v: hit } : { err: `"${s(raw)}" is not in the Fabric Type master. Add it there first, or fix the spelling.` };
  }
  if (kind === 'pack') { const t = packType(raw); return t ? { v: t } : { err: `${label} must be Polythene or Box, not "${s(raw)}".` }; }
  if (kind === 'num') {
    const n = Number(s(raw));
    if (s(raw) === '' || !isFinite(n)) return { err: `${label} must be a number, not "${s(raw)}".` };
    if (n < 0) return { err: `${label} must not be negative.` };
    return { v: String(M2.includes(f) ? Math.round(n * 100) / 100 : n) };
  }
  return s(raw).length > 200 ? { err: `${label} is too long.` } : { v: s(raw) };
}

/** The Fabric Type master's names (page: cutFabrics): active ones, description or code, once each. */
function fabricNames(v: any): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const [, f] of entriesOf(v)) {
    if (f.active === false) continue;
    const name = s(f.desc || f.code); if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase()); out.push(name);
  }
  return out;
}

/** A recipe as it is stored: an unsaid field goes, yes/no as words, metres to 2 places (page: the loops in recipeSave / recipeSeedRun). */
function tidyRecipe(next: any): any {
  for (const [f, , kind] of FIELDS) {
    if (!said(next[f])) { delete next[f]; continue; }
    next[f] = kind === 'yn' ? (recNorm(next[f]) === 'yes' ? 'yes' : 'no') : (M2.includes(f) && m2(next[f]) != null ? String(m2(next[f])) : s(next[f]));
  }
  return next;
}

interface Row { key: string; r: any }
interface Book { recipes: Map<string, { path: string; rec: any }>; rows: Row[]; fabrics: string[] }
async function load(t: Tx): Promise<Book> {
  const recipes = new Map<string, { path: string; rec: any }>();
  for (const [path, rec] of entriesOf(await t.get('pt_masters/recipe'))) { const k = recKey(rec); if (k !== '||') recipes.set(k, { path, rec }); }
  const rows = entriesOf(await t.get('pt_masterDB')).map(([key, r]) => ({ key, r })).filter(x => s(x.r.sku));
  return { recipes, rows, fabrics: fabricNames(await t.get('pt_masters/fabricType')) };
}

/** Every combination in the master, with its SKUs (page: recipeCombos), and what they say about each field (recipeSays). */
function combosOf(b: Book) {
  const by = new Map<string, { key: string; articleType: string; subtype: string; size: string; rows: Row[] }>();
  for (const x of b.rows) {
    const k = recKey(x.r);
    if (!by.has(k)) by.set(k, { key: k, articleType: s(x.r.articleType), subtype: s(x.r.subtype), size: s(x.r.size), rows: [] });
    by.get(k)!.rows.push(x);
  }
  return [...by.values()].sort((a, c) => a.key < c.key ? -1 : a.key > c.key ? 1 : 0);
}
function saysOf(rows: Row[], f: string) {
  const by = new Map<string, number>(); let n = 0;
  const yn = SPEC[f][1] === 'yn';
  for (const { r } of rows) {
    const v = r[f];
    if (yn) { const k = v === true ? 'yes' : 'no'; by.set(k, (by.get(k) || 0) + 1); n++; continue; }
    if (!said(v)) continue;
    n++; const k = M2.includes(f) && m2(v) != null ? String(m2(v)) : s(v);
    by.set(k, (by.get(k) || 0) + 1);
  }
  const values = [...by.keys()];
  return { said: n, agreed: values.length === 1 ? values[0] : null, conflict: values.length > 1 };
}

/** What applying the recipes would do, SKU by SKU (page: recipeApplyPlan). `val` is what is stored; `to` is what is shown. */
interface Item { key: string; sku: string; field: string; label: string; from: string; to: string; val: any }
function applyPlan(rows: Row[], b: Book) {
  const fill: Item[] = [], change: Item[] = [];
  for (const { key, r: m } of rows) {
    const rc = b.recipes.get(recKey(m)); if (!rc) continue;
    const rec = rc.rec;
    for (const [f, label, kind] of FIELDS) {
      if (!said(rec[f])) continue;
      const had = m[f];
      if (kind === 'yn') {
        const want = recNorm(rec[f]) === 'yes';
        if (had === want) continue;
        change.push({ key, sku: s(m.sku), field: f, label, from: had === true ? 'yes' : 'no', to: want ? 'yes' : 'no', val: want });
        continue;
      }
      const want = kind === 'num' ? num(rec[f]) : kind === 'pack' ? (packType(rec[f]) || null) : s(rec[f]);
      if (want === null || want === '') continue;          // a recipe figure that is not a figure says nothing
      if (!said(had)) { fill.push({ key, sku: s(m.sku), field: f, label, from: '', to: String(want), val: want }); continue; }
      if (s(had) === s(want)) continue;
      change.push({ key, sku: s(m.sku), field: f, label, from: s(had), to: String(want), val: want });
    }
  }
  return { fill, change };
}

/** The field-path writes of a plan (page: recipeApplyRun), with the same tidying — written, not only kept in memory. */
function applyWrites(items: Item[], rows: Row[], nowIso: string): object[] {
  const byRow = new Map<string, Record<string, any>>();
  for (const x of items) { if (!byRow.has(x.key)) byRow.set(x.key, {}); byRow.get(x.key)![x.field] = x.val; }
  const out: object[] = [];
  for (const { key, r: m } of rows) {
    const ch = byRow.get(key); if (!ch) continue;
    const row: any = { ...m, ...ch };
    for (const f of M2) if (f in ch && ch[f] != null && ch[f] !== '') row[f] = m2(ch[f]);
    if (row.isZip !== true) { row.chainLength = null; row.zipQty = null; } else if (!((num(row.zipQty) ?? 0) > 0)) row.zipQty = 1;
    if (row.isRuffle !== true) { row.ruffleMeters = null; row.ruffleFabric = ''; }
    if (row.isPiping !== true) row.pipingMeters = null;
    if (row.fillerFabricRequired !== true) row.standardFillingQty = null;
    const fields = new Set<string>([...Object.keys(ch), 'chainLength', 'zipQty', 'ruffleMeters', 'ruffleFabric', 'pipingMeters', 'standardFillingQty']);
    for (const f of fields) {
      if (!(f in ch) && (row[f] ?? null) === (m[f] ?? null)) continue;      // a tidied field that is already so is not written again
      out.push({ k: 'put', p: `pt_masterDB/${key}/${f}`, v: row[f] === undefined ? null : row[f], t: nowIso });
    }
  }
  return out;
}

const stale = (what: string) => `${what} changed since you looked at it, so nothing was written. Open the screen again and read what is there now.`;

export async function recipes(email: string, x: RecipesInput, d: RecipesDeps): Promise<any> {
  const bad = checkRecipes(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!(p && !p.vendor && (p.admin === true || p.mdbEdit === true))) throw new Error(MDB_NO_EDIT);
  const nowIso = new Date(d.now()).toISOString();
  const rk = requestKey(email, 'recipes', x.requestId);

  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('recipes');
    const b = await load(t);
    const mine = () => [...b.recipes.values()].some(v => v.rec.reqKey === rk);
    const put = (key: string, rec: any) => { const at = b.recipes.get(key); const path = at ? at.path : recPath(key); b.recipes.set(key, { path, rec }); return { k: 'put', p: 'pt_masters/recipe/' + path, v: rec, t: nowIso }; };
    /** the blanks of these combinations' SKUs, from the recipes as they now stand (page: recipeFillBlanks) */
    const fillBlanks = (keys: Set<string>) => {
      const rows = b.rows.filter(r => keys.has(recKey(r.r)));
      const plan = applyPlan(rows, b);
      return { writes: applyWrites(plan.fill, rows, nowIso), skus: new Set(plan.fill.map(i => i.key)).size, fields: plan.fill.length };
    };

    if (x.op === 'save') {
      const src = x.rec!, k = recKey(src);
      if (k.split('|').some(part => !part)) throw new Error('A recipe needs an article, a subtype and a size.');
      const had = b.recipes.get(k);
      if (had && had.rec.reqKey === rk) return { ok: true, repeat: true, key: k, path: had.path, filled: { skus: 0, fields: 0 } };
      const next: any = { ...(had ? had.rec : {}) };
      for (const [f] of FIELDS) delete next[f];                       // the form shows every field: what it leaves empty is unsaid
      for (const [f] of FIELDS) {
        if (!said(src[f])) continue;
        const c = cleanValue(f, src[f], b.fabrics, had ? s(had.rec[f]) : '');
        if ('err' in c) throw new Error(c.err);
        next[f] = c.v;
      }
      Object.assign(next, { articleType: s(src.articleType), subtype: s(src.subtype), size: s(src.size), editedBy: email, editedAt: nowIso, reqKey: rk });
      const w = put(k, next);
      const f = fillBlanks(new Set([k]));
      await t.save([w, ...f.writes], 'server · recipe save');
      return { ok: true, repeat: false, key: k, path: b.recipes.get(k)!.path, filled: { skus: f.skus, fields: f.fields } };
    }

    if (x.op === 'seed') {
      const out: { key: string; rec: any; filled: number }[] = []; let skipped = 0;
      for (const c of combosOf(b)) {
        const rec: any = { ...(b.recipes.get(c.key)?.rec || {}), articleType: c.articleType, subtype: c.subtype, size: c.size };
        let filled = 0;
        for (const [f, , kind] of FIELDS) {
          if (said(rec[f])) continue;                                  // the recipe has already been told
          const sy = saysOf(c.rows, f);
          if (sy.conflict) { skipped++; continue; }
          if (sy.agreed == null) continue;                             // nobody has said anything
          rec[f] = kind === 'yn' ? sy.agreed : String(sy.agreed); filled++;
        }
        if (filled) out.push({ key: c.key, rec, filled });
      }
      if (!out.length) {
        if (mine()) return { ok: true, repeat: true, combos: 0, fields: 0, skipped };
        throw new Error('There is nothing to seed — every combination where the SKUs agree already has its recipe.' + (skipped ? ` ${nf(skipped)} field(s) are left because the SKUs contradict each other.` : ''));
      }
      const fields = out.reduce((a, r) => a + r.filled, 0);
      if (x.expect && ((x.expect.combos != null && x.expect.combos !== out.length) || (x.expect.fields != null && x.expect.fields !== fields))) throw new Error(stale('The SKUs or recipes'));
      const writes = out.map(r => put(r.key, tidyRecipe({ ...r.rec, seededBy: email, seededAt: nowIso, reqKey: rk })));
      await t.save(writes, 'server · recipe seed');
      return { ok: true, repeat: false, combos: out.length, fields, skipped };
    }

    if (x.op === 'upload') {
      const known = new Map(combosOf(b).map(c => [c.key, c]));
      const set: any[] = [], change: any[] = [], skip: { row: number | undefined; key: string; why: string }[] = [];
      for (const e of x.entries!) {
        const key = recKey(e), c = known.get(key);
        if (!c) { skip.push({ row: e.row, key, why: 'no SKU in the catalogue has that article, subtype and size.' }); continue; }
        const rc = b.recipes.get(key)?.rec || null;
        for (const [f, raw] of Object.entries(e.vals || {})) {
          if (!SPEC[f]) { skip.push({ row: e.row, key, why: `"${f}" is not a recipe field.` }); continue; }
          if (!said(raw)) continue;                                    // a blank cell says nothing
          const cv = cleanValue(f, raw, b.fabrics);
          if ('err' in cv) { skip.push({ row: e.row, key, why: cv.err }); continue; }
          const had = rc ? rc[f] : undefined;
          if (said(had) && (SPEC[f][1] === 'yn' ? recNorm(had) : s(had)) === cv.v) continue;     // already says exactly that
          (said(had) ? change : set).push({ row: e.row, key, field: f, label: SPEC[f][0], from: said(had) ? s(had) : '', to: cv.v,
            rec: { articleType: c.articleType, subtype: c.subtype, size: c.size, ...(rc || {}) } });
        }
      }
      const all = set.concat(change);
      if (!all.length) {
        if (mine()) return { ok: true, repeat: true, set: 0, change: 0, skipped: skip, filled: { skus: 0, fields: 0 } };
        if (skip.length) throw new Error(`Nothing written. ${nf(skip.length)} row(s) refused: ` + skip.slice(0, 3).map(r => 'row ' + r.row + ': ' + r.why).join(' · ') + (skip.length > 3 ? ` and ${nf(skip.length - 3)} more.` : ''));
        return { ok: true, repeat: false, nothing: true, set: 0, change: 0, skipped: skip, filled: { skus: 0, fields: 0 } };   // every recipe already says exactly that
      }
      if (x.expect && ((x.expect.set != null && x.expect.set !== set.length) || (x.expect.change != null && x.expect.change !== change.length))) throw new Error(stale('The recipes'));
      const byKey = new Map<string, any>();
      for (const i of all) { if (!byKey.has(i.key)) byKey.set(i.key, { ...i.rec }); byKey.get(i.key)[i.field] = i.to; }
      const writes: object[] = [];
      for (const [key, rec] of byKey) writes.push(put(key, tidyRecipe({ ...rec, uploadedBy: email, uploadedAt: nowIso, reqKey: rk })));
      const f = fillBlanks(new Set(byKey.keys()));
      await t.save([...writes, ...f.writes], 'server · recipe upload');
      return { ok: true, repeat: false, set: set.length, change: change.length, combos: byKey.size, skipped: skip, filled: { skus: f.skus, fields: f.fields } };
    }

    // apply
    const only = x.keys ? new Set(x.keys.map(k => recKey({ articleType: k.split('|')[0], subtype: k.split('|')[1], size: k.split('|')[2] }))) : null;
    const rows = only ? b.rows.filter(r => only.has(recKey(r.r))) : b.rows;
    const plan = applyPlan(rows, b);
    const change = x.blanksOnly ? [] : plan.change;
    if (!plan.fill.length && !change.length) return { ok: true, repeat: true, nothing: true, fill: 0, change: 0, skus: 0 };      // every SKU already matches (a repeat finds this)
    if (x.expect && ((x.expect.fill != null && x.expect.fill !== plan.fill.length) || (x.expect.change != null && !x.blanksOnly && x.expect.change !== change.length))) throw new Error(stale('The SKUs or recipes'));
    await t.save(applyWrites(plan.fill.concat(change), rows, nowIso), 'server · recipes applied');
    return { ok: true, repeat: false, fill: plan.fill.length, change: change.length, skus: new Set(plan.fill.concat(change).map(i => i.key)).size };
  }, email);
}
