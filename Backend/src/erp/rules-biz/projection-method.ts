/**
 * Ravi's Amazon projection method — the server copy of Replenish-App/src/app/replenishment/projection-method.js
 * (xmKey, xmCategory, xmIdx, xmClock, xmClassify, xmMedian, xmIndex, xmProj) and acFamily (core/multi-select-filter.js), which
 * xmCategory falls back on. This is the page's DEFAULT Proj view ('a').
 *
 * Pure functions. Everything the page reads from globals is passed in: the two brands' snapshot rows (REPL.SP.rows / REPL.CPC.rows,
 * after the master's details were merged in), the master lookup (mdbOf), and "now" as calendar parts (the page's own clock; the
 * caller gives the India date). The data tables are in projection-method-tables.ts (generated from the page).
 *
 * Differences from the page, on purpose (said, not hidden):
 *  - table look-ups use own keys only (the page's `tab[name]` would answer a name like "constructor" from the object's prototype);
 *  - the explanatory sentence (`how`) of the tooltip is not built; every figure is.
 */

import { XM_CAT, XM_COL, XM_SUB, XM_OLD } from './projection-method-tables.ts';

export type Brand = 'SP' | 'CPC';
type Row = Record<string, any>;

export interface MethodParams { trend: number; spring: number; fade: number; nosale: number; status: boolean }
export const XM_PARAMS: Readonly<Record<Brand, MethodParams>> = {
  SP: { trend: 0.0052537849196010455, spring: 1.1812178768986494, fade: 0.9350711136351659, nosale: 0.35, status: true },
  CPC: { trend: 0.12734267267142774, spring: 1.0262200637773327, fade: 0.8038569110170891, nosale: 0.30, status: false },
};
export const XM_MIN_PEERS = 3;
const XM_BASE = [9, 10, 11];
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const xmU = (s: unknown): string => String(s || '').trim().toUpperCase();

const AC_FAMILIES: ReadonlyArray<readonly [string, string]> = [['tablecloth', 'Tablecloth'], ['table cloth', 'Tablecloth'], ['pillow cover', 'Pillow Cover'],
  ['pipping pillow', 'Pillow Cover'], ['sham', 'Pillow Cover'], ['cushion cover', 'Pillow Cover'], ['pillow insert', 'Pillow Insert'], ['napkin', 'Napkin'],
  ['placemat', 'Placemat'], ['place mat', 'Placemat'], ['runner', 'Table Runner'], ['tissue box', 'Tissue Box Cover'], ['quilt', 'Quilt'], ['curtain', 'Curtain'],
  ['tree skirt', 'Tree Skirt'], ['lampshade', 'Lampshade'], ['lamp shade', 'Lampshade'], ['towel', 'Towel'], ['seat pad', 'Seat Pad'], ['apron', 'Apron'],
  ['stocking', 'Christmas Stocking'], ['coaster', 'Coaster']];

export type MdbOf = (sku: unknown) => Row | null | undefined;

/** acFamily: the article family the app knows from the master's article type / subtype and the row's sub-category ('' = none). */
export function acFamily(r: Row, mdbOf: MdbOf): string {
  const m = mdbOf(r.sku);
  const hay = [m && (m.articleType || m.article_type), m && m.subtype, r.subcat].filter(Boolean).join(' ').toLowerCase();
  const hit = AC_FAMILIES.find(([k]) => hay.indexOf(k) >= 0);
  return hit ? hit[1] : '';
}

const low: Record<string, Record<string, string>> = {};
/** a key of a table, exactly or ignoring case; '' when the table has no such key */
export function xmKey(tab: Record<string, unknown>, name: unknown, id: string): string {
  const s = String(name || '').trim(); if (!s) return '';
  if (has(tab, s)) return s;
  let m = low[id];
  if (!m) { m = low[id] = Object.create(null) as Record<string, string>; Object.keys(tab).forEach(k => { m![k.toLowerCase()] = k; }); }
  return m[s.toLowerCase()] || '';
}

/** the workbook's category of a SKU: from its sub-category, else the article family the app already knows, else '' */
export function xmCategory(r: Row, mdbOf: MdbOf): string {
  const sub = xmKey(XM_SUB, r.subcat, 'sub');
  const c = sub ? XM_SUB[sub] : undefined; if (c) return c;
  const f = acFamily(r, mdbOf);
  return xmKey(XM_CAT, f, 'cat') || f || '';
}

/** the season of a month (0..11) for a brand + category + colour = category index x colour index; a missing index counts x1 */
export function xmIdx(br: Brand, cat: string, col: string, m: number): number {
  const c = has(XM_CAT, cat) ? XM_CAT[cat] : undefined;
  const k = col ? (XM_COL[br] || {})[col] : undefined;
  return ((c && c[m]) || 1) * ((k && k[m]) || 1);
}

/** the last 12 complete months, oldest first, as { y, m }; [9..11] are the base months and [10] the middle one */
export function xmClock(now: { y: number; m: number }): { y: number; m: number }[] {
  const t0 = now.y * 12 + now.m, pos: { y: number; m: number }[] = [];
  for (let k = 12; k >= 1; k--) { const t = t0 - k; pos.push({ y: Math.floor(t / 12), m: t % 12 }); }
  return pos;
}

export interface Classified {
  br: Brand; cat: string; col: string; size: string; type: 'stop' | 'nosale' | 'est' | 'new';
  own?: number; use?: number[]; units?: number; season?: number; first?: { y: number; m: number }; w?: number;
  base: number; peer?: { v: number; lab: string; n: number } | null;
}

/** what kind of SKU this is and its own figures (before peers) */
export function xmClassify(r: Row, br: Brand, pos: { y: number; m: number }[], mdbOf: MdbOf): Omit<Classified, 'base'> {
  const P = XM_PARAMS[br], lym: unknown[] = Array.isArray(r.lym) ? r.lym : [];
  const u = (i: number): number => Number(lym[pos[i]!.m]) || 0;
  const cat = xmCategory(r, mdbOf), col = xmKey(XM_COL[br] || {}, r.color, 'col' + br), size = String(r.size || '').trim();
  const x = { br, cat, col, size };
  if (P.status && /discontinu|need ?listing/i.test(String(r.status || ''))) return { ...x, type: 'stop' };
  let f = -1; for (let i = 0; i < 12; i++) if (u(i) > 0) { f = i; break; }
  const rate = (ix: number[]) => { let n = 0, s = 0; ix.forEach(i => { n += u(i); s += xmIdx(br, cat, col, pos[i]!.m); }); return { n, s, v: s ? n / s : 0 }; };
  if (f < 0 && !XM_OLD.has(xmU(r.sku))) return { ...x, type: 'nosale' };
  /* sold before the 12 months (XM_OLD, from the workbooks' first-sale dates) = established, whatever the last 12 months show */
  if (f < 6 || XM_OLD.has(xmU(r.sku))) { const q = rate(XM_BASE); return { ...x, type: 'est', own: q.v, use: XM_BASE, units: q.n, season: q.s }; }
  const after = XM_BASE.filter(i => i > f), use = after.length ? after : XM_BASE.filter(i => i >= f), q = rate(use);
  return { ...x, type: 'new', own: q.v, use, units: q.n, season: q.s, first: pos[f]!, w: 12 - f >= 4 ? 0.7 : 0.5 };
}

export const xmMedian = (l: number[]): number => {
  const s = l.slice().sort((a, b) => a - b), n = s.length;
  return n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
};

export interface MethodIndex { info: Map<string, Classified>; pos: { y: number; m: number }[] }

/** every SKU of both brands classified, the peer groups, and each SKU's base a month (xmIndex). Rows: SP first, then CPC. */
export function xmIndex(rows: { SP?: readonly Row[] | null; CPC?: readonly Row[] | null }, now: { y: number; m: number }, mdbOf: MdbOf): MethodIndex {
  const pos = xmClock(now), info = new Map<string, Classified>();
  (['SP', 'CPC'] as const).forEach(br => {
    const groups = new Map<string, number[]>();
    const add = (k: string, v: number) => { const l = groups.get(k); if (l) l.push(v); else groups.set(k, [v]); };
    const mine: Classified[] = [];
    (rows[br] || []).forEach(r => {
      if (!r || !r.sku || info.has(xmU(r.sku))) return;
      const x = xmClassify(r, br, pos, mdbOf) as Classified; x.base = 0; info.set(xmU(r.sku), x); mine.push(x);
      if (x.type === 'est') { add('c|' + x.cat + '|' + x.col, x.own!); add('s|' + x.cat + '|' + x.size, x.own!); add('k|' + x.cat, x.own!); }
    });
    const P = XM_PARAMS[br];
    const peer = (x: Classified) => {
      for (const [lab, k] of [['same category & colour', 'c|' + x.cat + '|' + x.col], ['same category & size', 's|' + x.cat + '|' + x.size], ['same category', 'k|' + x.cat]] as const) {
        const l = groups.get(k); if (l && l.length >= XM_MIN_PEERS) return { v: xmMedian(l), lab, n: l.length };
      }
      return null;
    };
    mine.forEach(x => {
      if (x.type === 'est') x.base = x.own!;
      else if (x.type === 'new') { x.peer = peer(x); x.base = (x.peer ? x.w! * x.own! + (1 - x.w!) * x.peer.v : x.own!) * P.fade; }
      else if (x.type === 'nosale') { x.peer = peer(x); x.base = P.nosale * (x.peer ? x.peer.v : 0); }
      else x.base = 0;
    });
  });
  return { info, pos };
}

export interface PlanMonthLike { y: number; m: number; days: number; dim: number; partial: boolean }
export interface MethodAnswer { q: number; whole: number; base: number; type: Classified['type']; cat: string; colour: string; ci: number; ki: number; tf: number; sp: number; n: number; part: boolean }

/** the Proj of one SKU in plan month p by the workbook method, or null when the SKU is in neither brand's list (xmProj) */
export function xmProj(ix: MethodIndex, r: Row, p: PlanMonthLike): MethodAnswer | null {
  const x = ix.info.get(xmU(r.sku)); if (!x) return null;
  const P = XM_PARAMS[x.br], m = p.m, mid = ix.pos[10]!;
  const n = (p.y * 12 + m) - (mid.y * 12 + mid.m);
  const ci = (has(XM_CAT, x.cat) ? XM_CAT[x.cat]! : [])[m] || 1;
  const ki = x.col ? ((XM_COL[x.br] || {})[x.col] || [])[m] || 1 : 1;
  const tf = Math.pow(1 + P.trend, n / 12), sp = m >= 2 && m <= 4 ? P.spring : 1;
  const whole = Math.round(x.base * ci * ki * tf * sp);
  const part = !!(p.partial && p.dim && p.days < p.dim), q = part ? Math.round(whole * p.days / p.dim) : whole;
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return { q, whole, base: r2(x.base), type: x.type, cat: x.cat || 'no category', colour: x.col || 'no colour index', ci: r2(ci), ki: r2(ki), tf: r2(tf), sp: r2(sp), n, part };
}
