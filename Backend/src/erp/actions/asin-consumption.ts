/* ACTION · MASTER DATABASE, ASIN WRITE + WORKED-OUT CLOTH APPLY + PICTURES (9 Dec, masters phase part 2).
 *
 * Pages: Replenish-App/src/app/masters/asin-from-amazon.js (mdbAsinCheck / mdbAsinWrites / mdbAsinWrite), masters/master-database.js (mdbConsApply),
 * masters/cloth-per-piece.js (ptConsPlan, the "cloth per piece" method), masters/master-database-edit.js + orders/custom-order-skus.js
 * (ptImgSharePut, the shared picture cache pt_skuImages; the "Image link" box, imageUrl). One action, four ops, each ONE transaction as the
 * signed-in person. Every op writes FIELD PATHS only (pt_masterDB/<key>/asin ...), never a whole row, so everything else on the row is untouched
 * and a second press writes nothing new (a field that already holds the value is not written again).
 *
 *   asin-write         The page shows a plan (Amazon's listings report pt_amzListings first, else the Replenishment snapshot; the parent from the
 *                      snapshot only when it is the snapshot's own ASIN, else from Amazon's catalogue) and Write sends it. Here the plan is NOT
 *                      taken from the browser: it is worked out again from the master, the listings report, the snapshot and the catalogue answer,
 *                      exactly as mdbAsinWrites does (blanks are filled; an id that differs from Amazon is changed only when fix is ticked; a
 *                      corrected ASIN that Amazon says stands alone clears the old parent). ASINs must be ten letters/digits. All SKUs or none.
 *                      expectCount (what the person saw on the button) is checked: a plan that moved since is refused, not written.
 *   consumption-apply  mdbConsApply: the SKUs on screen (their keys) get the worked-out cloth in metres, rounded to 2 places, only where it
 *                      differs by more than 0.005 from what is stored. The cloth is worked out on the server from Fabric type (widths) and the
 *                      printing rules, exactly as ptConsPlan (two inches margin, the roll that wastes least, a named roll wins when it fits,
 *                      panels). A SKU that cannot be worked out (no size, nothing wide enough) is left alone and counted. A key that is not in the
 *                      master any more refuses the whole save. `shown` (key -> metres on screen) is optional: a figure that moved is refused.
 *   image-link         the picture by link: imageUrl of a master row (or of a custom-SKU row with custom:true). http/https only; blank clears.
 *   image-cache        the shared picture cache pt_skuImages/<SKU> = a picture address, or "-" for "asked, Amazon has none" (IMG_NONE).
 * Rights: admin or "Can edit the master database" (mdbEdit); consumption-apply and image-cache also "Can edit production" (prodEdit) because the page
 * gates the cloth apply with ptCanEdit (admin or prodEdit). Never a vendor.
 *
 * NOT PORTED: the Amazon lookups themselves. The Replenishment snapshot (Firestore repl / replrows docs) and Amazon's catalogue (Pricing-API
 * ?parents=) are not in this database: they come in as OPTIONAL deps (replRows, askParents). Without askParents the parents that need Amazon
 * are left blank and the answer says so (the page does the same when the backend does not answer); with neither the snapshot nor a listings
 * report the write is refused in the page's words. Also not here: the picture LOOKUP from Amazon (imgsku), the Firestore copy repl_skuimg, the
 * Download of SKUs not on Amazon, and the CSV import (its own action). */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';

export const AC_NO_EDIT = 'Changing the master database needs permission. Ask an admin to switch on "Can edit the master database" for your account.';
export interface AcPerms { admin?: boolean; vendor?: boolean; mdbEdit?: boolean; prodEdit?: boolean }
export interface ReplRow { sku?: string; asin?: string; parent?: string }
export interface ParentAnswer { parents?: Record<string, string>; single?: string[]; notFound?: string[]; err?: string }
export interface AcDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<AcPerms | null>;
  now: () => number;
  /** the saved Replenishment snapshot rows, SP then CPC (the page reads Firestore repl/replrows) */
  replRows?: () => Promise<ReplRow[]>;
  /** Amazon's catalogue: the parent of each ASIN (Pricing-API ?parents=, 20 a call — the dep batches) */
  askParents?: (asins: string[]) => Promise<ParentAnswer>;
}
export type AcOp = 'asin-write' | 'consumption-apply' | 'image-link' | 'image-cache';
export interface AcInput {
  requestId: string; op: AcOp;
  fix?: boolean; expectCount?: number;                       // asin-write
  keys?: string[]; shown?: Record<string, number | string>;  // consumption-apply
  items?: { key: string; url: string; custom?: boolean }[];  // image-link
  entries?: Record<string, string>;                          // image-cache
}

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const ASIN_RE = /^[A-Z0-9]{10}$/;
const IMG_NONE = '-';
const MAX_KEYS = 10000, MAX_ITEMS = 500, MAX_CACHE = 1000, MAX_PUTS = 20000;
const entriesOf = (v: any): [string, any][] => (v && typeof v === 'object' ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object') as [string, any][];
const m2 = (n: number) => Math.round(n * 100) / 100;
const isLink = (u: string) => /^https?:\/\/\S+$/i.test(u) && !/kommodo\.ai\/i\//i.test(u);
const badKey = (k: string) => !k || k.length > 100 || /[.#$\[\]\/\u0000-\u001f]/.test(k);

export function checkAc(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['asin-write', 'consumption-apply', 'image-link', 'image-cache'].includes(x.op)) return 'Say what to save: the ASINs, the worked-out cloth, a picture link or the picture cache.';
  if (x.op === 'asin-write') {
    if (x.fix != null && typeof x.fix !== 'boolean') return 'The "also correct" box must be ticked or not.';
    if (x.expectCount != null && !(Number.isInteger(x.expectCount) && x.expectCount >= 0)) return 'The number of SKUs on the button is not valid.';
  }
  if (x.op === 'consumption-apply') {
    if (!Array.isArray(x.keys) || !x.keys.length) return 'There are no SKUs on screen to write the cloth onto.';
    if (x.keys.length > MAX_KEYS) return `Too many SKUs at once (${nf(x.keys.length)}). Filter the list and apply again.`;
    if (x.keys.some((k: unknown) => typeof k !== 'string' || badKey(k))) return 'A SKU row key is not valid.';
    if (x.shown != null && (typeof x.shown !== 'object' || Array.isArray(x.shown))) return 'The figures shown on screen are not valid.';
  }
  if (x.op === 'image-link') {
    if (!Array.isArray(x.items) || !x.items.length) return 'Which SKU gets the picture link?';
    if (x.items.length > MAX_ITEMS) return `Too many pictures at once (${nf(x.items.length)}).`;
    const seen = new Set<string>();
    for (const it of x.items) {
      if (!it || typeof it !== 'object' || typeof it.key !== 'string' || badKey(it.key)) return 'A SKU row key is not valid.';
      if (typeof it.url !== 'string') return `The picture link for ${it.key} is missing.`;
      const u = s(it.url), id = (it.custom ? 'c:' : 'm:') + it.key;
      if (seen.has(id)) return `${it.key} appears more than once in this save.`;
      seen.add(id);
      if (u.length > 1000) return `The picture link for ${it.key} is too long.`;
      if (u && !isLink(u)) return `The picture link for ${it.key} is not a web address — it must start with http:// or https:// and be a picture, not a Kommodo page.`;
    }
  }
  if (x.op === 'image-cache') {
    if (!x.entries || typeof x.entries !== 'object' || Array.isArray(x.entries) || !Object.keys(x.entries).length) return 'There are no pictures to keep.';
    const ks = Object.keys(x.entries);
    if (ks.length > MAX_CACHE) return `Too many pictures at once (${nf(ks.length)}).`;
    const seen = new Set<string>();
    for (const k of ks) {
      if (badKey(uc(k))) return `"${k.slice(0, 40)}" is not a SKU a picture can be kept under.`;
      if (seen.has(uc(k))) return `${uc(k)} appears more than once in this save.`;
      seen.add(uc(k));
      const v = x.entries[k];
      if (typeof v !== 'string' || (v !== IMG_NONE && (v.length > 1000 || !isLink(s(v))))) return `The picture for ${uc(k)} must be a web address, or "-" for no picture.`;
    }
  }
  return '';
}

/* ------------------------------------------------------------------ ASIN: the plan (page: mdbAsinCheck + mdbAsinWrites) ------------------------------------------------------------------ */

/** SKU -> first ASIN of Amazon's listings report: lines "sku \t status \t channel \t asin" (page: lstParse). */
function listingsMap(idx: any): Map<string, string> {
  const m = new Map<string, string>();
  String((idx && idx.list) || '').split('\n').forEach(line => {
    if (!line) return;
    const [sk, , , asin] = line.split('\t');
    const k = uc(sk); if (!k) return;
    const had = m.get(k);
    if (had === undefined) m.set(k, s(asin)); else if (!had && s(asin)) m.set(k, s(asin));   // the first ASIN a SKU has wins
  });
  return m;
}

/** SKU -> { asin, parent } of the snapshot, the first valid one of each wins (page: mdbAsinRepl). */
function snapshotMap(rows: ReplRow[]): Map<string, { asin?: string; parent?: string }> {
  const m = new Map<string, { asin?: string; parent?: string }>();
  (rows || []).forEach(r => {
    const k = uc(r && r.sku); if (!k) return;
    const e = m.get(k) || {};
    const a = uc(r.asin), p = uc(r.parent);
    if (ASIN_RE.test(a) && !e.asin) e.asin = a;
    if (ASIN_RE.test(p) && !e.parent) e.parent = p;
    m.set(k, e);
  });
  return m;
}

interface PlanRow { key: string; cur: string; curP: string; amz: string; src: 'lst' | 'repl' | '' }
interface AskResult { parents: Map<string, string>; single: Set<string>; notFound: Set<string>; err: string }

function buildPlan(masterRows: [string, any][], L: Map<string, string>, R: Map<string, { asin?: string; parent?: string }>) {
  const replParent = new Map<string, string>();
  R.forEach(e => { if (e.asin && e.parent && !replParent.has(e.asin)) replParent.set(e.asin, e.parent); });
  const plan: PlanRow[] = [];
  masterRows.forEach(([key, r]) => {
    const k = uc(r.sku); if (!k) return;
    const la = uc(L.get(k)), ra = uc((R.get(k) || {}).asin);
    const amz = ASIN_RE.test(la) ? la : ASIN_RE.test(ra) ? ra : '';
    plan.push({ key, cur: uc(r.asin), curP: uc(r.parentAsin), amz, src: amz ? (amz === la ? 'lst' : 'repl') : '' });
  });
  const need = new Set<string>();
  plan.forEach(x => [x.amz, x.cur].forEach(a => { if (ASIN_RE.test(a) && !replParent.has(a)) need.add(a); }));
  return { plan, replParent, need: [...need] };
}

/** What Write would do (page: mdbAsinWrites): [{ key, o: { asin?, parentAsin? } }] */
function planWrites(plan: PlanRow[], replParent: Map<string, string>, A: AskResult, fix: boolean) {
  const parentOf = (a: string) => replParent.get(a) || A.parents.get(a) || '';
  const w: { key: string; o: { asin?: string; parentAsin?: string } }[] = [];
  plan.forEach(x => {
    let asin = x.cur;
    if (x.amz && !x.cur) asin = x.amz;
    else if (x.amz && x.cur !== x.amz && fix) asin = x.amz;
    const par = ASIN_RE.test(asin) ? parentOf(asin) : '';
    const o: { asin?: string; parentAsin?: string } = {};
    if (asin !== x.cur) o.asin = asin;
    if (par && (!x.curP || (fix && x.curP !== par) || o.asin)) { if (par !== x.curP) o.parentAsin = par; }
    if (!par && o.asin && x.curP && A.single.has(asin)) o.parentAsin = '';   // a corrected ASIN that stands alone takes the old parent with it
    if (Object.keys(o).length) w.push({ key: x.key, o });
  });
  return w;
}

const noAnswer = (err = ''): AskResult => ({ parents: new Map(), single: new Set(), notFound: new Set(), err });

async function asinWrite(email: string, x: AcInput, d: AcDeps, nowIso: string): Promise<any> {
  const fix = x.fix === true;
  // 1. read the master and the listings report (no writes), then ask the outside sources OUTSIDE the transaction
  const pre = await d.tx(async sql => {
    const t = txKit(sql);
    return { rows: entriesOf(await t.get('pt_masterDB')).filter(([, r]) => uc(r.sku)), idx: await t.get('pt_amzListings') };
  }, email);
  const L0 = listingsMap(pre.idx);
  let repl: ReplRow[] = [], replErr = '';
  if (d.replRows) { try { repl = (await d.replRows()) || []; } catch (e: any) { replErr = e && e.message ? String(e.message) : String(e); } }
  else replErr = 'the Replenishment snapshot is not available on the server';
  const R = snapshotMap(repl);
  if (!L0.size && !R.size) throw new Error('Neither Amazon\'s listings report nor the Replenishment snapshot could be read' + (replErr ? ' (' + replErr + ')' : '') + '. Nothing was written.');

  const first = buildPlan(pre.rows, L0, R);
  let A: AskResult = noAnswer();
  if (first.need.length) {
    if (!d.askParents) A = noAnswer('this account cannot reach the Amazon backend');
    else {
      try {
        const got = (await d.askParents(first.need)) || {};
        A = noAnswer(s(got.err));
        Object.entries(got.parents || {}).forEach(([a, p]) => { if (ASIN_RE.test(uc(p)) && ASIN_RE.test(uc(a))) A.parents.set(uc(a), uc(p)); });
        (got.single || []).forEach(a => A.single.add(uc(a)));
        (got.notFound || []).forEach(a => A.notFound.add(uc(a)));
      } catch (e: any) { A = noAnswer(e && e.message ? String(e.message) : String(e)); }
    }
  }
  const stillNoParent = () => first.need.filter(a => !A.parents.has(a) && !A.single.has(a) && !A.notFound.has(a)).length;
  if (!planWrites(first.plan, first.replParent, A, fix).length) {
    return { ok: true, repeat: true, written: 0, asins: 0, parents: 0, parentsErr: A.err, message: 'Nothing to write.' };
  }

  // 2. the same plan again inside ONE transaction on what is there now, then every field or none
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('mdb-asin-write');
    const rows = entriesOf(await t.get('pt_masterDB')).filter(([, r]) => uc(r.sku));
    const L = listingsMap(await t.get('pt_amzListings'));
    const p = buildPlan(rows, L, R);
    const w = planWrites(p.plan, p.replParent, A, fix);
    if (!w.length) return { ok: true, repeat: true, written: 0, asins: 0, parents: 0, parentsErr: A.err, message: 'Nothing to write.' };
    if (x.expectCount != null && x.expectCount !== w.length)
      throw new Error(`The plan has changed since you looked: you saw ${nf(x.expectCount)} SKU(s) to write, it is now ${nf(w.length)}. Nothing was written — check again.`);
    const puts: object[] = [];
    w.forEach(r => Object.entries(r.o).forEach(([f, v]) => puts.push({ k: 'put', p: 'pt_masterDB/' + r.key + '/' + f, v, t: nowIso })));
    if (puts.length > MAX_PUTS) throw new Error(`That is ${nf(puts.length)} changes in one go — too many. Nothing was written.`);
    await t.save(puts, 'server · master database ASIN from Amazon');
    return {
      ok: true, repeat: false, written: w.length, asins: w.filter(r => 'asin' in r.o).length, parents: w.filter(r => 'parentAsin' in r.o).length,
      parentsErr: A.err, parentsLeftBlank: stillNoParent(), ref: requestKey(email, 'asin-consumption', x.requestId),
    };
  }, email);
}

/* ------------------------------------------------------------------ CLOTH PER PIECE (page: cloth-per-piece.js ptConsPlan) ------------------------------------------------------------------ */

const PT_MARGIN_IN = 2;
const PRINT_BY_WIDTH = '*';
const listOf = (raw: any): any[] => (Array.isArray(raw) ? raw : valuesOf(raw)).filter(v => v && typeof v === 'object');

export function ptCutOf(size: unknown): { w?: number; l?: number; round?: boolean; why?: string } {
  const raw = s(size);
  if (!raw) return { why: 'no size on the master row' };
  const nums = (raw.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(n => n > 0);
  if (!nums.length) return { why: `size "${raw}" has no measurement in it` };
  if (nums.length === 1) return { w: nums[0] + PT_MARGIN_IN, l: nums[0] + PT_MARGIN_IN, round: true };
  if (nums.length === 2) return { w: nums[0] + PT_MARGIN_IN, l: nums[1] + PT_MARGIN_IN };
  return { why: `size "${raw}" is not a single rectangle — ${nums.length} measurements` };
}

/** The rolls that can be laid on: Fabric type master, active ones, by description; width typed on the master, else the number at the end of the name. */
export function fabricRolls(fabricType: any): { fabric: string; widthIn: number }[] {
  const typed = new Map<string, number>();
  listOf(fabricType).forEach(r => {
    const w = parseFloat(r.widthIn); if (!(w > 0)) return;
    [r.desc, r.code].forEach(v => { const k = s(v).toLowerCase(); if (k) typed.set(k, w); });
  });
  const widthM = (fabric: string) => {
    const fed = typed.get(s(fabric).toLowerCase()) || 0;
    if (fed > 0) return fed * 0.0254;
    const m = s(fabric).match(/(\d{2,3})\s*$/); const inch = m ? +m[1] : 0;
    return inch > 0 ? inch * 0.0254 : 0;
  };
  const seen = new Set<string>(), names: string[] = [];
  listOf(fabricType).forEach(f => {
    if (f.active === false) return;
    const name = s(f.desc || f.code), k = name.toLowerCase();
    if (!name || seen.has(k)) return;
    seen.add(k); names.push(name);
  });
  names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return names.map(name => ({ fabric: name, widthIn: Math.round((widthM(name) / 0.0254) * 100) / 100 })).filter(f => f.widthIn > 0).sort((a, b) => a.widthIn - b.widthIn);
}

const ruleKey = (at: unknown, sub: unknown) => s(at).toLowerCase() + '|' + s(sub).toLowerCase();
/** The printing rule per article|subtype: the FIRST rule for a key wins. */
export function ruleMap(printRule: any): Map<string, any> {
  const m = new Map<string, any>();
  listOf(printRule).forEach(r => { const k = ruleKey(r.articleType, r.subtype); if (!m.has(k)) m.set(k, r); });
  return m;
}

function layOn(cut: { w: number; l: number }, widthIn: number, lay: string) {
  const both: [number, number, boolean][] = [[cut.w, cut.l, false], [cut.l, cut.w, true]];
  const allowed = lay === 'width' ? both.slice(0, 1) : lay === 'length' ? both.slice(1) : both;
  const tries = allowed.map(([cw, cl, turned]) => {
    const across = Math.floor(widthIn / cw);
    if (across < 1) return null;
    return { across, cutAcross: cw, cutAlong: cl, turned, metres: (cl / across) * 0.0254, waste: 1 - (across * cw) / widthIn };
  }).filter(Boolean) as { across: number; cutAcross: number; cutAlong: number; turned: boolean; metres: number; waste: number }[];
  if (!tries.length) return null;
  return tries.sort((a, b) => a.metres - b.metres || (a.turned ? 1 : 0) - (b.turned ? 1 : 0))[0];
}

export interface ConsPlan { why?: string; metres?: number; fabric?: string; widthIn?: number; across?: number; waste?: number; panels?: number }
export function consPlan(m: any, rolls: { fabric: string; widthIn: number }[], rules: Map<string, any>): ConsPlan {
  const cut = ptCutOf(m && m.size);
  if (cut.why) return { why: cut.why };
  if (!rolls.length) return { why: 'no fabric has a width yet — set them under Masters → Fabric type' };
  const r = rules.get(ruleKey(m && m.articleType, m && m.subtype)) || null;
  const lay = r && (s(r.lay) === 'width' || s(r.lay) === 'length') ? s(r.lay) : '';
  const all = rolls.map(f => { const on = layOn(cut as any, f.widthIn, lay); return on ? { fabric: f.fabric, widthIn: f.widthIn, ...on } : null; }).filter(Boolean) as any[];
  if (!all.length) return { why: `nothing is wide enough: the cut is ${cut.w}" × ${cut.l}"` + (lay ? ` laid ${lay} across the cloth` : '') };
  const best = all.slice().sort((a, b) => a.waste - b.waste || a.widthIn - b.widthIn)[0];
  const ruled = s(r && r.fabric);
  const named = ruled === PRINT_BY_WIDTH ? '' : s(ruled || (m && m.fabric));
  const onNamed = named ? all.find(x => uc(x.fabric) === uc(named)) : null;
  const chosen = onNamed || best;
  const panels = Math.max(1, parseFloat(r && r.panels) || 1);
  return { panels, fabric: chosen.fabric, widthIn: chosen.widthIn, across: chosen.across, waste: chosen.waste, metres: Math.round(chosen.metres * panels * 1000) / 1000 };
}

async function consumptionApply(email: string, x: AcInput, d: AcDeps, nowIso: string): Promise<any> {
  const keys = [...new Set(x.keys!)];
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('mdb-consumption-apply');
    const master = new Map(entriesOf(await t.get('pt_masterDB')));
    const gone = keys.filter(k => !master.has(k));
    if (gone.length) throw new Error(`${nf(gone.length)} of these SKU(s) are not in the master database any more (e.g. ${gone.slice(0, 3).join(', ')}) — press Refresh. Nothing was written.`);
    const rolls = fabricRolls(await t.get('pt_masters/fabricType')), rules = ruleMap(await t.get('pt_masters/printRule'));
    let blocked = 0; const change: { key: string; sku: string; stored: number; metres: number; value: number }[] = [], moved: string[] = [];
    for (const key of keys) {
      const row = master.get(key);
      const p = consPlan(row, rolls, rules);
      if (p.why || p.metres == null) { blocked++; continue; }
      const stored = parseFloat(row.consumption) || 0;
      const value = m2(p.metres);
      const sh = x.shown ? (x.shown as any)[key] : undefined;
      if (sh != null && s(sh) !== '' && Math.abs(parseFloat(s(sh)) - p.metres) > 0.005) moved.push(`${uc(row.sku)} ${s(sh)} → ${p.metres}`);
      if (Math.abs(p.metres - stored) > 0.005 && value !== stored) change.push({ key, sku: uc(row.sku), stored, metres: p.metres, value });
    }
    if (moved.length) throw new Error(`The cloth worked out now is not what you saw for ${nf(moved.length)} SKU(s) (${moved.slice(0, 3).join(', ')}) — the fabric widths or the printing rules changed. Nothing was written; work it out again.`);
    const ref = requestKey(email, 'asin-consumption', x.requestId);
    if (!change.length) return { ok: true, repeat: true, changed: 0, blocked, ref, message: 'Nothing to change — every SKU on screen already carries the worked-out figure.' };
    await t.save(change.map(c => ({ k: 'put', p: 'pt_masterDB/' + c.key + '/consumption', v: c.value, t: nowIso })), 'server · master database cloth per piece');
    return {
      ok: true, repeat: false, changed: change.length, blocked, ref,
      blankBefore: change.filter(c => !(c.stored > 0)).length,
      bigMoves: change.filter(c => c.stored > 0 && Math.abs(c.metres - c.stored) > 0.25 * c.stored).length,
    };
  }, email);
}

/* ------------------------------------------------------------------ PICTURES ------------------------------------------------------------------ */

async function imageLink(email: string, x: AcInput, d: AcDeps, nowIso: string): Promise<any> {
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('mdb-image-link');
    const puts: object[] = [];
    for (const it of x.items!) {
      const base = (it.custom ? 'pt_customSkus/' : 'pt_masterDB/') + it.key;
      const row: any = await t.get(base);
      if (!row || typeof row !== 'object' || !s(row.sku)) throw new Error(`${it.key} is not ${it.custom ? 'on the custom SKU list' : 'in the master database'} any more — press Refresh. Nothing was written.`);
      const url = s(it.url);
      if (s(row.imageUrl) === url) continue;
      puts.push({ k: 'put', p: base + '/imageUrl', v: url, t: nowIso });
    }
    const ref = requestKey(email, 'asin-consumption', x.requestId);
    if (!puts.length) return { ok: true, repeat: true, changed: 0, ref };
    await t.save(puts, 'server · master database picture link');
    return { ok: true, repeat: false, changed: puts.length, ref };
  }, email);
}

async function imageCache(email: string, x: AcInput, d: AcDeps, nowIso: string): Promise<any> {
  const want = Object.entries(x.entries!).map(([k, v]) => [uc(k), s(v)] as [string, string]);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('mdb-image-cache');
    const have: any = (await t.get('pt_skuImages')) || {};
    const puts = want.filter(([k, v]) => typeof have[k] !== 'string' || have[k] !== v).map(([k, v]) => ({ k: 'put', p: 'pt_skuImages/' + k, v, t: nowIso }));
    const ref = requestKey(email, 'asin-consumption', x.requestId);
    if (!puts.length) return { ok: true, repeat: true, changed: 0, ref };
    await t.save(puts, 'server · master database picture cache');
    return { ok: true, repeat: false, changed: puts.length, ref };
  }, email);
}

/* ------------------------------------------------------------------ the door ------------------------------------------------------------------ */

export async function asinConsumption(email: string, x: AcInput, d: AcDeps): Promise<any> {
  const bad = checkAc(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  const editor = !!p && !p.vendor && (p.admin === true || p.mdbEdit === true);
  const allowed = editor || (!!p && !p.vendor && p.prodEdit === true && (x.op === 'consumption-apply' || x.op === 'image-cache'));
  if (!allowed) throw new Error(AC_NO_EDIT);
  const nowIso = new Date(d.now()).toISOString();
  if (x.op === 'asin-write') return asinWrite(email, x, d, nowIso);
  if (x.op === 'consumption-apply') return consumptionApply(email, x, d, nowIso);
  if (x.op === 'image-link') return imageLink(email, x, d, nowIso);
  return imageCache(email, x, d, nowIso);
}
