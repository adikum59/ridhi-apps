/* MASTER DATA RULES, AS THE PAGE WRITES THEM, for the masters and master database reads. Pure; no page, no database.
 * Sources (all under Replenish-App/src/app):
 *   masters/asin-from-amazon.js        mdbYes, mdbYnFix (the master row as every screen reads it)
 *   masters/master-database-edit.js    mdbIsReady
 *   core/look-alike-skus.js            cutFabrics
 *   vendors/orders/day-by-day.js       fabWidthMap / fabWidthIn / voFabWidthM
 *   vendors/printing/printed-on-what.js  ptPrintKey / ptPrintRuleOf (the FIRST rule for a key wins), PRINT_BY_WIDTH
 *   masters/cloth-per-piece.js         ptCutOf, ptFabricWidths, ptLayOf, ptLayOn, ptConsPlan
 *   inventory/accessories.js           ptIsRuffle, ptRufKey */

import { type Obj, ptList, obUC } from './page-basics.ts';

export const PT_MARGIN_IN = 2;
export const PRINT_BY_WIDTH = '*';

/* ---- the master row as the page reads it ---- */
const MDB_YN = ['cuttingRequired', 'isZip', 'isRuffle', 'isPiping', 'fillerFabricRequired', 'isCustom'];
export const mdbYes = (v: unknown): boolean => { const s = String(v == null ? '' : v).trim().toLowerCase(); return s === 'yes' || s === 'y' || s === 'true' || s === '1'; };
const mdbEmbNoCut = (r: Obj): boolean => /embroid/i.test(String((r && r.articleType) || '') + ' ' + String((r && r.subtype) || ''));
/** mdbYnFix: yes/no texts read as true/false once; an embroidery article is never cut. Returns the row itself when nothing changes. */
export function mdbYnFix(r: any): any {
  if (!r) return r;
  let o = r;
  if (MDB_YN.some(f => typeof r[f] === 'string')) {
    o = Object.assign({}, r);
    MDB_YN.forEach(f => { if (typeof o[f] === 'string') o[f] = mdbYes(o[f]); });
  }
  if (o.cuttingRequired !== false && mdbEmbNoCut(o)) { if (o === r) o = Object.assign({}, r); o.cuttingRequired = false; }
  return o;
}
/** PTG.mdb: the master rows as the page holds them (ptList, then mdbYnFix). */
export const masterRows = (raw: unknown): Obj[] => ptList(raw).map(mdbYnFix);
export const mdbIsReady = (r: Obj | null | undefined): boolean => { const m = String((r && r.manufacturer) || '').trim(); return !!m && !/^ridhi\b/i.test(m); };

export const ptIsRuffle = (m: Obj | null | undefined): boolean => !!(m && (m.isRuffle === true || /ruffle/i.test(String(m.subtype || ''))));
export const ptRufKey = (sub: unknown, size: unknown): string => String(sub || '').trim().toLowerCase() + '|' + String(size || '').trim().toLowerCase().replace(/\s+/g, '');

/* ---- fabrics ---- */
/** The fabrics a cutting entry may name: the Fabric Type master, active entries only, by description, one spelling per name. */
export function cutFabrics(masters: unknown): string[] {
  const seen = new Set<string>(), out: string[] = [];
  ptList(masters && (masters as Obj).fabricType).forEach((f: Obj) => {
    if (!f || f.active === false) return;
    const name = String(f.desc || f.code || '').trim();
    const k = name.toLowerCase();
    if (!name || seen.has(k)) return;
    seen.add(k); out.push(name);
  });
  return out.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
/** The width somebody typed on the Fabric type master (inches), by description or code; 0 when nobody has. */
export function fabWidthMap(masters: unknown): Map<string, number> {
  const m = new Map<string, number>();
  ptList(masters && (masters as Obj).fabricType).forEach((r: Obj) => {
    const w = parseFloat(r && r.widthIn);
    if (!(w > 0)) return;
    [r.desc, r.code].forEach(x => { const k = String(x || '').trim().toLowerCase(); if (k) m.set(k, w); });
  });
  return m;
}
/** voFabWidthM: a cloth's width in metres - the master's figure, else the 2 or 3 digits at the end of its name. 0 when neither. */
export function voFabWidthM(fabric: unknown, widths: Map<string, number>): number {
  const fed = widths.get(String(fabric || '').trim().toLowerCase()) || 0;
  if (fed > 0) return fed * 0.0254;
  const m = String(fabric || '').match(/(\d{2,3})\s*$/);
  const inch = m ? +m[1]! : 0;
  return inch > 0 ? inch * 0.0254 : 0;
}
/** ptFabricWidths: every fabric on offer with its width in inches, narrowest first; one without a width is left out. */
export function fabricWidths(masters: unknown): { fabric: string; widthIn: number }[] {
  const w = fabWidthMap(masters);
  return cutFabrics(masters)
    .map(name => ({ fabric: name, widthIn: Math.round((voFabWidthM(name, w) / 0.0254) * 100) / 100 }))
    .filter(f => f.widthIn > 0)
    .sort((a, b) => a.widthIn - b.widthIn);
}

/* ---- printing rules ---- */
export const ptPrintKey = (at: unknown, sub: unknown): string => String(at || '').trim().toLowerCase() + '|' + String(sub || '').trim().toLowerCase();
/** The rules keyed by article and subtype; the FIRST rule for a key wins (as .find() did). */
export function printRuleMap(masters: unknown): Map<string, Obj> {
  const map = new Map<string, Obj>();
  ptList(masters && (masters as Obj).printRule).filter(Boolean).forEach((r: Obj) => { const k = ptPrintKey(r.articleType, r.subtype); if (!map.has(k)) map.set(k, r); });
  return map;
}
export const printRuleOf = (map: Map<string, Obj>, m: Obj | null | undefined): Obj | null => (!m ? null : map.get(ptPrintKey(m.articleType, m.subtype)) || null);

/* ---- how much cloth one piece takes ---- */
export type Cut = { w: number; l: number; round?: boolean; why?: undefined } | { why: string; w?: undefined; l?: undefined; round?: undefined };
/** ptCutOf: the raw cut in inches, or the reason the size is not one rectangle. */
export function ptCutOf(size: unknown): Cut {
  const raw = String(size || '').trim();
  if (!raw) return { why: 'no size on the master row' };
  const nums = (raw.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(n => n > 0);
  if (!nums.length) return { why: `size "${raw}" has no measurement in it` };
  if (nums.length === 1) return { w: nums[0]! + PT_MARGIN_IN, l: nums[0]! + PT_MARGIN_IN, round: true };
  if (nums.length === 2) return { w: nums[0]! + PT_MARGIN_IN, l: nums[1]! + PT_MARGIN_IN };
  return { why: `size "${raw}" is not a single rectangle — ${nums.length} measurements` };
}
export const ptLayOf = (rule: Obj | null): '' | 'width' | 'length' => {
  const v = String((rule && rule.lay) || '').trim();
  return (v === 'width' || v === 'length') ? v : '';
};
export interface Lay { across: number; cutAcross: number; cutAlong: number; turned: boolean; metres: number; waste: number }
/** ptLayOn: how a cut lies on one roll (least cloth wins, a tie goes to the piece not turned), null when it will not fit across. */
export function ptLayOn(cut: { w: number; l: number }, widthIn: number, lay: string): Lay | null {
  const both: [number, number, boolean][] = [[cut.w, cut.l, false], [cut.l, cut.w, true]];
  const allowed = lay === 'width' ? both.slice(0, 1) : lay === 'length' ? both.slice(1) : both;
  const tries = allowed.map(([cw, cl, turned]) => {
    const across = Math.floor(widthIn / cw);
    if (across < 1) return null;
    return { across, cutAcross: cw, cutAlong: cl, turned, metres: (cl / across) * 0.0254, waste: 1 - (across * cw) / widthIn } as Lay;
  }).filter((x): x is Lay => !!x);
  if (!tries.length) return null;
  return tries.sort((a, b) => a.metres - b.metres || (a.turned ? 1 : 0) - (b.turned ? 1 : 0))[0]!;
}

export interface ConsPlan {
  why?: string; cut?: Cut; panels?: number; lay?: string; fabric?: string; widthIn?: number; across?: number; waste?: number; turned?: boolean;
  cutAcross?: number; cutAlong?: number; metres?: number; fromRule?: boolean; best?: { fabric: string; widthIn: number; across: number; waste: number; metres: number };
  namedUnfit?: boolean; options?: { fabric: string; metres: number }[]; named?: string;
}
/** ptConsPlan: the plan for one master row: which roll, how many across, how much cloth a piece. A printing rule that names a fabric decides the cloth. */
export function consPlan(m: Obj, widths: { fabric: string; widthIn: number }[], rules: Map<string, Obj>): ConsPlan {
  const cut = ptCutOf(m && m.size);
  if (cut.why) return { why: cut.why };
  const c = cut as { w: number; l: number };
  if (!widths.length) return { why: 'no fabric has a width yet — set them under Masters → Fabric type' };
  const r = printRuleOf(rules, m);
  const lay = ptLayOf(r);
  const all = widths.map(f => { const on = ptLayOn(c, f.widthIn, lay); return on ? Object.assign({ fabric: f.fabric, widthIn: f.widthIn }, on) : null; })
    .filter((x): x is Lay & { fabric: string; widthIn: number } => !!x);
  if (!all.length) return { why: `nothing is wide enough: the cut is ${c.w}" × ${c.l}"` + (lay ? ` laid ${lay} across the cloth` : ''), cut };
  const best = all.slice().sort((a, b) => a.waste - b.waste || a.widthIn - b.widthIn)[0]!;
  const ruled = String((r && r.fabric) || '').trim();
  const named = ruled === PRINT_BY_WIDTH ? '' : String(ruled || (m && m.fabric) || '').trim();
  const onNamed = named ? all.find(x => obUC(x.fabric) === obUC(named)) : null;
  const chosen = onNamed || best;
  const panels = Math.max(1, parseFloat(r && r.panels) || 1);
  const r3 = (v: number) => Math.round(v * panels * 1000) / 1000;
  return { cut, panels, lay, fabric: chosen.fabric, widthIn: chosen.widthIn, across: chosen.across, waste: chosen.waste, turned: chosen.turned,
    cutAcross: chosen.cutAcross, cutAlong: chosen.cutAlong, metres: Math.round(chosen.metres * panels * 1000) / 1000, fromRule: !!onNamed,
    best: { fabric: best.fabric, widthIn: best.widthIn, across: best.across, waste: best.waste, metres: r3(best.metres) },
    namedUnfit: !!(named && !onNamed), options: all.map(x => ({ fabric: x.fabric, metres: r3(x.metres) })), named };
}
