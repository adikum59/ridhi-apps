/* ACTION · SKU CODES, BASE CODES AND A NEW COLOUR'S SKUs (9 Dec, masters phase part 3).
 *
 * Page: Replenish-App/src/app/masters/sku-codes.js (skcSaveRow, the Delete button, skcUploadRun, skcCreate / skcPlanNew), with validateAgainstMasters
 * (core/look-alike-skus.js) and mstNextKey (masters/masters.js). A base code (RTC-6060, R-BB-, RTME--8) + a colour code (327) = a SKU
 * (RTC327-6060). Today the page checks and writes by itself (ptPut / ptPatch); here, as the signed-in person, in ONE transaction each:
 *   save    add or change ONE base code (pt_masters/skuCode/<id>): the base is needed, article and subtype both, a base that looks like a full SKU is
 *           refused, a base already on another row is refused (said with that row's article/subtype/size); a brand other than Ridhi is written on
 *           the row, Ridhi's rows carry none. A change keeps what the page does not show (the page's whole-row write dropped the brand). The id of a
 *           new row comes from the request, so a repeat writes nothing twice; a change of a row that is gone is refused (the page would have made it again)
 *   delete  the base code row only — SKUs already made with it stay. Already gone = fine, not an error
 *   upload  a sheet of base codes (entries read from the file by the page): the plan (add / change / skip with the row number) is made again HERE
 *           against the base codes as they are now, and every add and change is written in one save — all or nothing
 *   create  a colour's SKUs: the base rows of the brand (its own saved rows; Ridhi's = rows with no brand; a brand with none = worked out of its own
 *           SKUs in the master, as skcDerived), + the colour code. Only SKUs still free are made; a full code already in the master (another colour's:
 *           left as it is) or on the Custom SKUs list is skipped and named. Each new SKU copies everything but the picture and listing from the same
 *           article, subtype and size in another colour (the "sibling"), takes the brand typed, then the Recipe fills what is still blank (recipeFill
 *           from master-database.ts). A colour not on the Colour master joins it in the SAME save (Title Case, key r<N> claimed by compare-and-set so
 *           two people never overwrite one row). Nothing to make = refused in words. Ids come from the request, so a repeat writes nothing twice
 * Rights: admin or "Can edit the master database" (mdbEdit). Never a vendor. No section: the page checks only mdbCanEdit().
 * NOT ported: the code-free hint (skcCodeCheck) and the table / export drawing — they only show; the server decides again from the data. The page's
 *   master copy (PTG.mdb) is read here from pt_masterDB itself (rows merged into another are left out, as the page's loader does); where several
 *   SKUs could be the sibling the one with the smallest row key is taken, so the choice is the same on every run. The page's colour row lost its
 *   active / createdAt / createdBy to a stray comment on the same line; the server writes the master's full row shape (masters.js mstSave). */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, CHANGED } from './tx-kit.ts';
import { recipeFill, MDB_NO_EDIT } from './master-database.ts';
import type { MdbDeps } from './master-database.ts';

export type SkcDeps = MdbDeps;
export interface SkcEntry { row?: number; article?: string; subtype?: string; size?: string; base?: string }
export interface SkcInput {
  requestId: string; op: 'save' | 'delete' | 'upload' | 'create';
  key?: string; values?: { article?: string; subtype?: string; size?: string; base?: string }; brand?: string;
  entries?: SkcEntry[]; colour?: string; code?: string;
}

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const ci = (a: unknown, b: unknown) => s(a).toLowerCase() === s(b).toLowerCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const entriesOf = (v: any): [string, any][] => (v && typeof v === 'object' ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object' && !Array.isArray(r)) as [string, any][];
const byKey = (a: [string, any], b: [string, any]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
const MAX_ENTRIES = 2000, MAX_SKUS = 1000;

/** Ridhi's own rows carry no brand (page: skcIsRidhi). */
export const skcIsRidhi = (b: unknown) => !s(b) || /^ridhi\b/i.test(s(b));

/** A colour's SKU out of a base code. '' when either is missing (page: skcFull). */
export function skcFull(base: unknown, code: unknown): string {
  const b = uc(base), c = uc(code);
  if (!b || !c) return '';
  if (b.indexOf('--') >= 0) return b.replace('--', '-' + c + '-');
  if (b.endsWith('-')) return b + c;
  const i = b.indexOf('-');
  return i < 0 ? b + c : b.slice(0, i) + c + b.slice(i);
}

const skcSort = (list: any[]) => list.sort((a, b) => String(a.base).localeCompare(String(b.base)) || String(a.size || '').localeCompare(String(b.size || '')));

/** Base rows worked out of a brand's own SKUs in the master (page: skcDerived). Only a base that gives the SKU back exactly is kept. */
function skcDerived(brand: string, mdb: any[]): any[] {
  const br = s(brand).toLowerCase(), by = new Map<string, any>();
  mdb.forEach(m => {
    if (!m || !m.sku || m.isCustom || s(m.brand).toLowerCase() !== br) return;
    const sku = uc(m.sku), x = sku.match(/^([A-Z]+(?:-[A-Z]+)*-?)(\d{1,5})(.*)$/);
    if (!x) return;
    const pre = x[1], rest = x[3], base = rest ? pre + rest : pre;
    if (skcFull(base, x[2]) !== sku) return;
    const e = by.get(base) || { base, n: 0, what: new Map<string, number>() };
    e.n++;
    const w = [m.articleType || '', m.subtype || '', m.size || ''].join('|');
    e.what.set(w, (e.what.get(w) || 0) + 1);
    by.set(base, e);
  });
  const rows = [...by.values()].map(e => {
    const [article, subtype, size] = ([...e.what.entries()].sort((a: any, b: any) => b[1] - a[1])[0] as [string, number])[0].split('|');
    return { base: e.base, article, subtype, size, brand, derived: true, n: e.n } as any;
  });
  /* ONE BASE PER ARTICLE + SUBTYPE + SIZE: the one most of that product's SKUs follow; the others are named on it, never used to make SKUs */
  const best = new Map<string, any>();
  rows.forEach(r => {
    const k = [r.article, r.subtype, r.size].map(x => s(x).toLowerCase()).join('|'), b = best.get(k);
    if (!b) { best.set(k, Object.assign(r, { alt: [] })); return; }
    const win = r.n > b.n || (r.n === b.n && r.base.length < b.base.length) ? r : b, lose = win === r ? b : r;
    win.alt = (win.alt || []).concat([lose.base], lose.alt || []); best.set(k, win);
  });
  return skcSort([...best.values()]);
}

/** The base rows for the brand typed: its own saved rows; Ridhi = rows with no brand; another brand with none saved = worked out of its SKUs (page: skcRows). */
function skcRows(brand: string, stored: any[], mdb: any[]): any[] {
  const b = s(brand), all = stored.filter(r => s(r.base));
  if (skcIsRidhi(b)) return skcSort(all.filter(r => skcIsRidhi(r.brand)));
  const own = all.filter(r => s(r.brand).toLowerCase() === b.toLowerCase());
  return own.length ? skcSort(own) : skcDerived(b, mdb);
}

/** Article / subtype / colour / size must be known to the attribute masters or to the master database; a master that holds nothing is skipped
 *  (page: validateAgainstMasters). */
export function validateAgainstMasters(at: string, sub: string, col: string, sz: string, masters: any, mdb: any[]): string[] {
  const errors: string[] = [];
  const listOf = (k: string) => entriesOf(masters && masters[k]).map(([, r]) => r);
  const check = (masterKey: string, field: string, val: string, label: string) => {
    const list = listOf(masterKey);
    if (list.length && val && !list.some(x => ci(x.code, val) || ci(x.desc, val)) && !mdb.some(r => ci(r[field], val))) errors.push(`${label} "${val}" is not in the masters`);
  };
  check('articleType', 'articleType', at, 'Article type');
  check('articleSubtype', 'subtype', sub, 'Article subtype');
  check('colour', 'color', col, 'Colour');
  check('size', 'size', sz, 'Size');
  return errors;
}

/** The colours on the Colour master, by their description, active ones only (page: skcColours). */
const skcColours = (masters: any): string[] => {
  const seen = new Map<string, string>();
  entriesOf(masters && masters.colour).forEach(([, c]) => {
    if (c.active === false) return;
    const n = s(c.desc || c.code);
    if (n && !seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n);
  });
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
};

/** The next free colour key: r<N> one past the highest; m_<time> when the list has other keys (page: mstNextKey). */
function nextColourKey(keys: string[], at: number): string {
  const ns = keys.map(k => (/^r(\d+)$/.test(k) ? +k.slice(1) : -1));
  if (keys.length && ns.every(n => n >= 0)) return 'r' + (Math.max(...ns) + 1);
  if (!keys.length) return 'r0';
  return 'm_' + at.toString(36);
}

/** The sibling: the SKU of the same article, subtype and size in another colour (page: skcSibling). mdb = rows in key order. */
function skcSibling(r: any, mdb: any[]): any {
  const rows = mdb.filter(m => m && !m.isCustom);
  const byBase = rows.find(m => (s(m.sku).match(/\d+/g) || []).some(d => skcFull(r.base, d) === uc(m.sku)));
  return byBase || rows.find(m => ci(m.articleType, r.article) && ci(m.subtype, r.subtype) && ci(m.size, r.size)) || null;
}

/** What "Create the new ones" would write and what it would not, with the reason (page: skcPlanNew). Pure: reads only what it is handed. */
export function skcPlanNew(colour: string, code: string, brand: string, d: { masters: any; stored: any[]; mdb: any[]; custom: any[]; recipes: any[] }) {
  const col = s(colour), brd = s(brand), out: any[] = [], skip: { full: string; label: string; why: string }[] = [];
  if (!brd) return { out, skip, err: 'Type the brand.' };
  if (!col) return { out, skip, err: 'Pick the colour.' };
  if (!s(code)) return { out, skip, err: 'Type the colour code.' };
  const known = skcColours(d.masters);
  const newColour = !known.some(c => c.toLowerCase() === col.toLowerCase());
  /* the master's own format: a new colour is written Title Case; one already on the list keeps its spelling */
  const colT = newColour ? col.toLowerCase().replace(/\s+/g, ' ').replace(/(^|[\s\-\/(])([a-z])/g, (_m, a, b) => a + b.toUpperCase()) : (known.find(c => c.toLowerCase() === col.toLowerCase()) || col);
  const index = new Map<string, any>();
  d.mdb.forEach(m => { if (m && m.sku) { const k = uc(m.sku); if (!index.has(k)) index.set(k, m); } });
  const custom = new Map(d.custom.filter(m => m && m.sku).map(m => [uc(m.sku), m] as [string, any]));
  const recipeMap = new Map<string, any>();
  d.recipes.forEach(r => recipeMap.set(recKey(r), r));
  const seen = new Set<string>();
  for (const r of skcRows(brd, d.stored, d.mdb)) {
    const full = skcFull(r.base, code), m = full ? index.get(full) : null;
    const state = !full ? '' : !m ? 'new' : ci(m.color, col) ? 'have' : 'taken';
    const label = [r.article, r.subtype, r.size].filter(Boolean).join(' · ');
    if (state === 'taken') { skip.push({ full, label, why: 'already ' + (s(m && m.color) || 'another colour') + ' — its SKU, left as it is' }); continue; }
    if (state !== 'new') continue;
    if (custom.has(full)) { skip.push({ full, label, why: 'already on the Custom SKUs list (' + (s(custom.get(full).color) || 'no colour') + ')' }); continue; }
    if (seen.has(full)) { skip.push({ full, label, why: 'two base rows give this same code' }); continue; }
    seen.add(full);
    if (!s(r.article) || !s(r.subtype)) { skip.push({ full, label, why: 'the base row has no article or subtype' }); continue; }
    if (!s(r.size)) { skip.push({ full, label, why: 'the base row has no size — the master needs one' }); continue; }
    const bad = validateAgainstMasters(r.article, r.subtype, col, r.size, d.masters, d.mdb).filter(e => !(newColour && /^Colou?r\b/i.test(e)));
    if (bad.length) { skip.push({ full, label, why: bad[0] }); continue; }
    const sib = skcSibling(r, d.mdb);
    const base: any = sib ? Object.assign({}, sib) : { brand: '', cuttingRequired: true };
    delete base._key; delete base.asin; delete base.parentAsin;       // the sibling's listing is not this SKU's
    const rec = Object.assign(base, { sku: full, articleType: s(r.article), subtype: s(r.subtype), color: colT, size: s(r.size), brand: brd, imageUrl: '', isCustom: false });
    const filled = recipeFill(rec, recipeMap.get(recKey(rec)) || null);
    out.push({ rec: filled.rec, label, from: sib ? s(sib.sku) : '', recipe: filled.from.length });
  }
  return { out, skip, err: '', newColour, colour: colT };
}

/** What an upload would add and change, by base code; rows it cannot take are named (page: skcUploadPlan). */
export function skcUploadPlan(entries: SkcEntry[], stored: [string, any][]) {
  const have = new Map(stored.map(([k, r]) => [uc(r.base), { _key: k, ...r }] as [string, any]));
  const add: any[] = [], change: any[] = [], skip: { row: number | undefined; why: string }[] = [], seen = new Set<string>();
  for (const e of entries) {
    const base = uc(e.base), article = s(e.article), subtype = s(e.subtype), size = s(e.size);
    if (!base) { skip.push({ row: e.row, why: 'no base code' }); continue; }
    if (!article || !subtype) { skip.push({ row: e.row, why: 'no article or subtype' }); continue; }
    if (seen.has(base)) { skip.push({ row: e.row, why: base + ' is on the sheet twice' }); continue; }
    seen.add(base);
    const cur = have.get(base), rec = { article, subtype, size, base };
    if (!cur) add.push(rec);
    else if (['article', 'subtype', 'size'].some(k => s(cur[k]) !== (rec as any)[k])) change.push({ _key: cur._key, ...rec });
  }
  return { add, change, skip };
}

const recNorm = (v: unknown) => s(v).toLowerCase().replace(/\s+/g, ' ').replace(/\s*[x×]\s*/g, 'x');
const recKey = (m: any) => [recNorm(m && m.articleType), recNorm(m && m.subtype), recNorm(m && m.size)].join('|');

export function checkSkc(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['save', 'delete', 'upload', 'create'].includes(x.op)) return 'Say whether to save a base code, delete one, upload a sheet or create a colour\'s SKUs.';
  const long = (v: unknown, n: number) => typeof v === 'string' && v.length > n;
  if (x.key != null && (typeof x.key !== 'string' || x.key.includes('/') || x.key.length > 100)) return 'That row key is not valid.';
  if (long(x.brand, 100)) return 'The brand is too long.';
  if (x.op === 'delete') return s(x.key) ? '' : 'Which base code? (key)';
  if (x.op === 'save') {
    if (!x.values || typeof x.values !== 'object' || Array.isArray(x.values)) return 'The form values are missing.';
    if (Object.values(x.values).some(f => typeof f !== 'string' && f != null) || Object.values(x.values).some(f => long(f, 200))) return 'A box is too long.';
    return '';
  }
  if (x.op === 'upload') {
    if (!Array.isArray(x.entries) || !x.entries.length) return 'The sheet has no base codes.';
    if (x.entries.length > MAX_ENTRIES) return `The sheet has more than ${nf(MAX_ENTRIES)} rows — split it.`;
    if (x.entries.some((e: any) => !e || typeof e !== 'object' || ['article', 'subtype', 'size', 'base'].some(k => e[k] != null && (typeof e[k] !== 'string' || e[k].length > 200)))) return 'A row of the sheet is not valid.';
    return '';
  }
  // create
  if (typeof x.colour !== 'string' && x.colour != null) return 'The colour is not valid.';
  if (long(x.colour, 100) || long(x.code, 20)) return 'The colour or its code is too long.';
  if (s(x.code) && !/^[A-Za-z0-9-]+$/.test(s(x.code))) return 'The colour code is letters, digits and dashes only (e.g. 327).';
  return '';
}

const looksFull = (base: string) => /\d{3}/.test(base.split('-')[0]) && !base.includes('--');

export async function skuCodes(email: string, x: SkcInput, d: SkcDeps): Promise<any> {
  const bad = checkSkc(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!(!!p && !p.vendor && (p.admin === true || p.mdbEdit === true))) throw new Error(MDB_NO_EDIT);
  const nowIso = new Date(d.now()).toISOString();

  return d.tx(async (sql: Sql) => {
    const t = txKit(sql);
    const rk = requestKey(email, 'sku-codes', x.requestId);
    const readStored = async () => entriesOf(await t.get('pt_masters/skuCode')).sort(byKey);

    if (x.op === 'delete') {
      await t.lock('skc-base');
      const key = s(x.key), cur = (await readStored()).find(([k]) => k === key);
      if (!cur) return { ok: true, repeat: true, key, removed: 0 };       // already gone: a second press is not an error
      await t.save([{ k: 'put', p: 'pt_masters/skuCode/' + key, v: null, t: nowIso }], 'server · sku codes delete');
      return { ok: true, repeat: false, key, removed: 1, base: s(cur[1].base) };
    }

    if (x.op === 'save') {
      const v = x.values!, rec: any = { article: s(v.article), subtype: s(v.subtype), size: s(v.size), base: uc(v.base) };
      if (!rec.base) throw new Error('Type the base code.');
      if (!rec.article || !rec.subtype) throw new Error('Article and subtype are both needed.');
      if (looksFull(rec.base)) throw new Error('That looks like a full SKU — the base code has no colour code in it (e.g. RTC-6060, not RTC327-6060).');
      await t.lock('skc-base');
      const stored = await readStored(), id = s(x.key);
      const key = id || 'skc_' + rk, cur = stored.find(([k]) => k === key);
      if (!id && cur) return { ok: true, repeat: true, key, base: rec.base };      // the same request again: it is already there
      if (id && !cur) throw new Error('That base code is not on the list any more — press Refresh.');
      const dup = stored.find(([k, r]) => k !== key && uc(r.base) === rec.base);
      if (dup) throw new Error(`${rec.base} is already the base code of ${[dup[1].article, dup[1].subtype, dup[1].size].filter(Boolean).join(' · ')}.`);
      const brd = s(x.brand);
      if (!skcIsRidhi(brd)) rec.brand = brd;             // a brand's own base code; Ridhi's rows stay without one
      rec.by = email; rec.at = nowIso;
      const row = { ...(cur ? cur[1] : {}), ...rec };     // what the page does not show is kept (brand included)
      await t.save([{ k: 'put', p: 'pt_masters/skuCode/' + key, v: row, t: nowIso }], 'server · sku codes save');
      return { ok: true, repeat: false, key, base: rec.base };
    }

    if (x.op === 'upload') {
      await t.lock('skc-base');
      const stored = await readStored();
      const plan = skcUploadPlan(x.entries!, stored.filter(([, r]) => s(r.base)));
      const first = plan.add.length ? 'skc_' + rk + '_0' : '';
      if (first && stored.some(([k]) => k === first)) return { ok: true, repeat: true, added: 0, changed: 0, skipped: plan.skip };
      const changes: object[] = [];
      plan.add.forEach((r, i) => changes.push({ k: 'put', p: 'pt_masters/skuCode/skc_' + rk + '_' + i, v: { ...r, by: email, at: nowIso }, t: nowIso }));
      plan.change.forEach(r => {
        const cur = stored.find(([k]) => k === r._key)![1], { _key, ...rest } = r;
        changes.push({ k: 'put', p: 'pt_masters/skuCode/' + _key, v: { ...cur, ...rest, by: email, at: nowIso }, t: nowIso });   // brand and anything else on the row stays
      });
      await t.save(changes, 'server · sku codes upload');
      return { ok: true, repeat: !changes.length && !plan.skip.length, added: plan.add.length, changed: plan.change.length, skipped: plan.skip };
    }

    // create
    const masterList = async (k: string) => entriesOf(await t.get('pt_masters/' + k));
    await t.lock('masters-colour');
    const first: any = await t.get('pt_masterDB/mdb_' + rk + '_000');
    if (first && first.sku) return { ok: true, repeat: true, created: 0, skus: [], skipped: [] };
    const masters: any = {};
    for (const k of ['articleType', 'articleSubtype', 'colour', 'size']) masters[k] = Object.fromEntries(await masterList(k));
    const stored = (await readStored()).map(([k, r]) => ({ _key: k, ...r }));
    const mdb = entriesOf(await t.get('pt_masterDB')).sort(byKey).map(([k, r]) => ({ _key: k, ...r })).filter(r => r.sku && !r.mergedInto);
    const custom = entriesOf(await t.get('pt_customSkus')).map(([, r]) => r);
    const recipes = (await masterList('recipe')).sort(byKey).map(([, r]) => r);
    const plan = skcPlanNew(s(x.colour), s(x.code), s(x.brand), { masters, stored, mdb, custom, recipes });
    if (plan.err) throw new Error(plan.err);
    if (!plan.out.length) throw new Error('Nothing to create — every SKU of this colour is already in the master.');
    if (plan.out.length > MAX_SKUS) throw new Error(`That would make ${nf(plan.out.length)} SKUs at once — more than ${nf(MAX_SKUS)}. Check the brand and the base codes.`);

    /* one at a time per SKU (the same lock an add in the master takes), then the master asked once more for each: a SKU another person made meanwhile is left out */
    const skipped = plan.skip.slice(), made: any[] = [];
    for (const o of plan.out.slice().sort((a, b) => (a.rec.sku < b.rec.sku ? -1 : 1))) await t.lock('mdb-sku:' + o.rec.sku);
    for (const o of plan.out) {
      const rows = entriesOf(await t.get('pt_masterDB', 'sku', o.rec.sku)).filter(([, r]) => uc(r.sku) === o.rec.sku && !r.mergedInto);
      if (rows.length) skipped.push({ full: o.rec.sku, label: o.label, why: 'already in the master (just now)' }); else made.push(o);
    }
    if (!made.length) throw new Error('Nothing to create — every SKU of this colour is already in the master.');
    for (const o of made) if (!uc(o.rec.sku) || !s(o.rec.articleType) || !s(o.rec.subtype) || !s(o.rec.color) || !s(o.rec.size)) throw new Error(`The SKU ${o.rec.sku || '(blank)'} came out incomplete — nothing was saved.`);

    let colKey = '';
    if (plan.newColour) {
      const col = plan.colour as string, list = await masterList('colour');
      const taken = list.some(([, c]) => s(c.code).toLowerCase() === col.toLowerCase());
      const row = { code: (taken ? col + ' ' + s(x.code) : col).toUpperCase(), desc: col, active: true, createdAt: nowIso, createdBy: email,
        modifiedAt: nowIso, modifiedBy: email, addedFrom: 'SKU codes — colour code ' + s(x.code) };
      const keys = list.map(([k]) => k);
      let k = nextColourKey(keys, d.now()), got = false;
      for (let i = 0; i < 12 && !got; i++) {
        if ((await t.cas('pt_masters/colour/' + k, null, row)) === CHANGED) { k = /^r\d+$/.test(k) ? 'r' + (+k.slice(1) + 1) : 'm_' + d.now().toString(36) + i; continue; }
        got = true;
      }
      if (!got) throw new Error('Could not find a free place for the new colour — press Refresh and try again.');
      colKey = k;
    }
    await t.save(made.map((o, i) => ({ k: 'put', p: 'pt_masterDB/mdb_' + rk + '_' + String(i).padStart(3, '0'), v: o.rec, t: nowIso })), 'server · sku codes create');
    return { ok: true, repeat: false, created: made.length, skus: made.map(o => ({ sku: o.rec.sku, from: o.from, recipe: o.recipe })), skipped,
      newColour: !!plan.newColour, colour: plan.colour, colourKey: colKey };
  }, email);
}
