/* REPORTS SCREEN (rep): THE PAGE'S PRODUCTION VIEWS, PORTED. Pure; no page, no database, no clock (the moment is given).
 * Sources (all under Replenish-App/src/app/reports): reports.js (repPack, repAt, repBrand, repIsInsert, repInhouse, repManpower,
 * repGap, repWeekly, repNeedsCutting, repHeadKey), last-week.js (repWk*, repRecvDated, repQcUnits, repByWeek, repByWindow,
 * repQcByWindow, repLive, repWow), charts.js (qaApart), core/lookups.js (mdbOf), core/gates.js (obUC).
 *
 * DAYS ARE INDIA DAYS (UTC+05:30): the page cuts days and weeks in the browser's zone (setHours / getDay); here the same cuts are made
 * in India time, which is what a browser in India does. A week is Sunday to Saturday. Everything else is line by line, quirks included
 * (see the list in reads/reports-weekly.ts). */

import { ptList, ptNum, obUC, ptDtMs, type Obj } from './page-basics.ts';
import { mdbYnFix } from './master-data.ts';
import { mergeBase } from '../order-alerts.ts';
import { DAY, istMidnight, istDow, dayIso, isoToMs } from './production-facts.ts';

export interface RepRegs {
  mdb: Obj[];            // PTG.mdb (ptList + mdbYnFix)
  base: Obj[];           // PT.base (open + completed job work)
  cut: Obj[];            // PT.cut
  press: Obj[];          // PTG.press
  qc: Obj[];             // QC.checks (pt_qcChecks)
  heads: Obj;            // REP_HEADS (pt_contractorHeads)
  ix: Map<string, Obj>;  // mdbIndex(): obUC(sku) -> first master row
  units?: RepUnit[];     // repQcUnits(), worked out once
  tick?: () => void;     // time-budget check
}

/** The page's lists from the raw registers. Throws a plain-words Error on a register that cannot be a list. */
export function repRegisters(data: Record<string, unknown>): RepRegs {
  for (const p of ['pt_pressInventory', 'pt_baseData', 'pt_masterDB', 'pt_qcChecks', 'pt_cuttingData']) {
    const v = data[p];
    if (v != null && typeof v !== 'object') throw new Error(`${p} cannot be read: expected a list`);
  }
  const h = data.pt_contractorHeads;
  if (h != null && h !== '' && typeof h !== 'object') throw new Error('pt_contractorHeads cannot be read: expected a keyed list');
  const mdb = ptList(data.pt_masterDB).map(mdbYnFix);
  const ix = new Map<string, Obj>();
  mdb.forEach(r => { if (r && r.sku) { const k = obUC(r.sku); if (!ix.has(k)) ix.set(k, r); } });
  return { mdb, ix, base: ptList(mergeBase(data.pt_baseData, data.pt_baseDone)), cut: ptList(data.pt_cuttingData), press: ptList(data.pt_pressInventory),
    qc: ptList(data.pt_qcChecks), heads: h && typeof h === 'object' ? h as Obj : {} };
}

/* ---- the master row, as the page's one-liners read it ---- */
export const mdbOf = (R: RepRegs, sku: unknown): Obj | undefined => R.ix.get(obUC(sku));
export const repPack = (R: RepRegs, sku: unknown): number => { const m = mdbOf(R, sku);
  const n = parseInt(String((m && m.packOf) || '').replace(/[^0-9]/g, ''), 10); return n > 0 ? n : 1; };
export const repAt = (R: RepRegs, sku: unknown, fallback?: unknown): string => { const m = mdbOf(R, sku);
  return (m && String(m.articleType || '').trim()) || String(fallback || '').trim() || '(unknown)'; };
export const repBrand = (R: RepRegs, sku: unknown): string => { const m = mdbOf(R, sku);
  return m ? String(m.brand || '').trim() : ''; };
export const repBrands = (R: RepRegs): string[] => [...new Set(R.mdb.map(r => String((r && r.brand) || '').trim()).filter(Boolean))].sort();
export const repIsInsert = (R: RepRegs, r: Obj | null | undefined): boolean => /pillow insert/i.test(repAt(R, r && r.sku, r && r.articleType));
export function repInhouse(R: RepRegs, sku: unknown): boolean {
  const m = mdbOf(R, sku);
  if (!m) return true;
  const at = String(m.articleType || '').trim().toLowerCase();
  return m.cuttingRequired !== false || m.isCustom === true || at === 'tablecloth' || at === 'table runner';
}
/** qaApart (charts.js): pillow insert and embroidery napkin are kept apart. */
export function qaApart(R: RepRegs, r: Obj): string {
  const m = mdbOf(R, r && r.sku) || {};
  if (repIsInsert(R, r)) return 'Pillow insert';
  const t = [r && r.articleType, r && r.subtype, (m as Obj).articleType, (m as Obj).subtype].join(' ');
  return /embroider/i.test(t) && /napkin/i.test(t) ? 'Embroidery napkin' : '';
}
export function repNeedsCutting(R: RepRegs, r: Obj | null | undefined): boolean {
  const m = mdbOf(R, r && r.sku);
  const at = String((m && m.articleType) || (r && r.articleType) || ''), st = String((m && m.subtype) || (r && r.articleSubtype) || '');
  const t = at + ' ' + st;
  if (/table\s*runner/i.test(t)) return false;
  if (/border\s*napkin/i.test(t)) return false;
  if (/tablecloth/i.test(t)) return /ruffle|piping|scallop/i.test(st);
  return true;
}

/* ---- weeks (Sunday to Saturday, India days) ---- */
export const repWeekStart = (ms: number): number => istMidnight(ms) - istDow(ms) * DAY;
export const repWkIso = (ms: number): string => dayIso(ms);
export const repWkShift = (iso: string, weeks: number): string => {
  const p = iso.split('-').map(Number);
  const d = new Date(Date.UTC(p[0]!, p[1]! - 1, p[2]! + weeks * 7));
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
};
export const repHeadKey = (n: unknown): string => String(n || '').trim().toLowerCase().replace(/[.#$\[\]\/]/g, '').replace(/\s+/g, '_');
export const REP_CONTRACTOR_RE = /pradeep/i;
export const REP_DAYS = 6;
export const REP_PER_DAY = 50;
export const REP_WOW_SPAN = 4;

/** A plain keyed map with no inherited keys: the page's {} breaks (and would write into Object itself) for an article named 'constructor' or 'toString'. */
const NIL = (): Obj => Object.create(null);
export type Src = 'qc' | 'recv';
export interface Cell { cust: number; prod: number }

/* ---- what came back, receipt by receipt ---- */
export function repRecvDated(r: Obj): { ms: number; pcs: number; at: any }[] {
  const got = ptNum(r && r.receivedPieces);
  if (!(got > 0)) return [];
  const list = (Array.isArray(r.receipts) ? r.receipts : Object.values(r.receipts || {}))
    .map((x: any) => ({ ms: x && x.at ? ptDtMs(x.at) : 0, pcs: ptNum(x && x.qty), at: x && x.at })).filter((x: any) => x.ms && x.pcs > 0)
    .sort((a: any, b: any) => a.ms - b.ms);
  const out: { ms: number; pcs: number; at: any }[] = [];
  let left = got;
  for (const x of list as any[]) { if (left <= 0) break; const p = Math.min(x.pcs, left); out.push({ ms: x.ms, pcs: p, at: x.at }); left -= p; }
  if (left > 0) out.push({ ms: r.receivingDate ? ptDtMs(r.receivingDate) : 0, pcs: left, at: r.receivingDate || '' });
  return out;
}
const repRecvParts = (r: Obj) => repRecvDated(r).map(({ ms, pcs }) => ({ ms, pcs }));

/* ---- QC passed, per karigar ---- */
export interface RepUnit { ms: number; sku: any; art: string; pcs: number; who: string; apart: string; shared?: boolean }
export function repQcUnits(R: RepRegs): RepUnit[] {
  if (R.units) return R.units;
  const byId = new Map<any, Obj>(), byOS = new Map<string, Obj[]>();
  R.base.forEach(b => { if (!b) return; if (b.id) byId.set(b.id, b);
    if (ptNum(b.receivedPieces) > 0 && String(b.empName || '').trim()) { const k = obUC(b.orderNo) + '|' + obUC(b.sku); (byOS.get(k) || byOS.set(k, []).get(k)!).push(b); } });
  const list: RepUnit[] = [];
  R.qc.forEach((r, i) => {
    if ((i & 1023) === 0 && R.tick) R.tick();
    if (!r || !ptNum(r.ok)) return;
    const b = r.baseId ? byId.get(r.baseId) : null;
    const u: RepUnit = { ms: ptDtMs(r.date), sku: r.sku, art: repAt(R, r.sku, r.articleType), pcs: ptNum(r.ok), who: String(r.karigar || (b && b.empName) || '').trim(), apart: qaApart(R, r) };
    const rows = !u.who && u.pcs > 0 && r.orderNo ? (byOS.get(obUC(r.orderNo) + '|' + obUC(r.sku)) || []) : [];
    if (!rows.length) { list.push(u); return; }
    const w = new Map<string, number>(); rows.forEach(x => { const k = String(x.empName).trim(); w.set(k, (w.get(k) || 0) + ptNum(x.receivedPieces)); });
    const W = [...w.values()].reduce((a, v) => a + v, 0);
    const parts: any[] = [...w.entries()].map(([k, v]) => ({ k, exact: u.pcs * v / W })).map(x => Object.assign(x, { n: Math.floor(x.exact) }));
    let left = u.pcs - parts.reduce((a, x) => a + x.n, 0);
    parts.slice().sort((a, b2) => (b2.exact - b2.n) - (a.exact - a.n)).forEach(x => { if (left > 0) { x.n++; left--; } });
    parts.forEach(x => { if (x.n) list.push(Object.assign({}, u, { pcs: x.n, who: x.k, shared: true })); });
  });
  R.units = list;
  return list;
}

/* ---- by week / by window ---- */
export function repByWeek(R: RepRegs, brand: string, inhouseOnly: boolean, src: Src = 'qc'): { byWeek: Obj; undated: number } {
  const byWeek: Obj = NIL();
  if (src === 'qc') {
    repQcUnits(R).forEach(u => {
      if (!u.ms || u.apart) return;
      if (brand && repBrand(R, u.sku) !== brand) return;
      if (inhouseOnly && !repInhouse(R, u.sku)) return;
      const wk = repWkIso(repWeekStart(u.ms));
      byWeek[wk] = byWeek[wk] || NIL();
      byWeek[wk][u.art] = byWeek[wk][u.art] || { cust: 0, prod: 0 };
      byWeek[wk][u.art].prod += u.pcs;
      byWeek[wk][u.art].cust += u.pcs / repPack(R, u.sku);
    });
    return { byWeek, undated: 0 };
  }
  let undated = 0;
  R.base.forEach((r, i) => {
    if ((i & 1023) === 0 && R.tick) R.tick();
    if (!r) return;
    const pcs = ptNum(r.receivedPieces);
    if (pcs <= 0) return;
    if (brand && repBrand(R, r.sku) !== brand) return;
    if (inhouseOnly && !repInhouse(R, r.sku)) return;
    if (repIsInsert(R, r)) return;
    const at = repAt(R, r.sku, r.articleType);
    repRecvParts(r).forEach(({ ms, pcs: p }) => {
      if (!ms) { undated += p; return; }
      const wk = repWkIso(repWeekStart(ms));
      byWeek[wk] = byWeek[wk] || NIL();
      byWeek[wk][at] = byWeek[wk][at] || { cust: 0, prod: 0 };
      byWeek[wk][at].prod += p;
      byWeek[wk][at].cust += p / repPack(R, r.sku);
    });
  });
  return { byWeek, undated };
}

export function repByWindow(R: RepRegs, brand: string, inhouseOnly: boolean, from: number, to: number, src: Src = 'qc'): Obj {
  const out: Obj = NIL();
  if (src === 'qc') {
    repQcUnits(R).forEach(u => {
      if (!u.ms || u.ms < from || u.ms >= to || u.apart) return;
      if (brand && repBrand(R, u.sku) !== brand) return;
      if (inhouseOnly && !repInhouse(R, u.sku)) return;
      out[u.art] = out[u.art] || { cust: 0, prod: 0 };
      out[u.art].prod += u.pcs;
      out[u.art].cust += u.pcs / repPack(R, u.sku);
    });
    return out;
  }
  R.base.forEach((r, i) => {
    if ((i & 1023) === 0 && R.tick) R.tick();
    if (!r) return;
    const pcs = ptNum(r.receivedPieces);
    if (pcs <= 0) return;
    if (brand && repBrand(R, r.sku) !== brand) return;
    if (inhouseOnly && !repInhouse(R, r.sku)) return;
    if (repIsInsert(R, r)) return;
    const at = repAt(R, r.sku, r.articleType);
    repRecvParts(r).forEach(({ ms, pcs: p }) => {
      if (!ms || ms < from || ms >= to) return;
      out[at] = out[at] || { cust: 0, prod: 0 };
      out[at].prod += p;
      out[at].cust += p / repPack(R, r.sku);
    });
  });
  return out;
}

export function repQcByWindow(R: RepRegs, brand: string, from: number, to: number) {
  const out: { byArt: Obj; ok: number; chk: number; rej: number; alt: number; apart: Record<string, number> } =
    { byArt: NIL(), ok: 0, chk: 0, rej: 0, alt: 0, apart: { 'Pillow insert': 0, 'Embroidery napkin': 0 } };
  R.qc.forEach((r, i) => {
    if ((i & 1023) === 0 && R.tick) R.tick();
    if (!r) return;
    const ms = ptDtMs(r.date);
    if (!ms || ms < from || ms >= to) return;
    if (brand && repBrand(R, r.sku) !== brand) return;
    const ap = qaApart(R, r);
    if (ap) { out.apart[ap]! += ptNum(r.ok); return; }
    const at = repAt(R, r.sku, r.articleType);
    out.byArt[at] = (out.byArt[at] || 0) + ptNum(r.ok);
    out.ok += ptNum(r.ok); out.chk += ptNum(r.checked); out.rej += ptNum(r.rejected); out.alt += ptNum(r.forAlteration);
  });
  return out;
}

export function repLive(R: RepRegs, brand: string, inhouseOnly: boolean, now: number) {
  const start = repWeekStart(now);
  const elapsed = now - start;
  const prevStart = start - 7 * DAY;
  const cur = repByWindow(R, brand, inhouseOnly, start, now);
  const prev = repByWindow(R, brand, inhouseOnly, prevStart, prevStart + elapsed);
  const qc = repQcByWindow(R, brand, start, now), qcPrev = repQcByWindow(R, brand, prevStart, prevStart + elapsed);
  const arts = [...new Set(Object.keys(cur).concat(Object.keys(prev), Object.keys(qc.byArt), Object.keys(qcPrev.byArt)))]
    .filter(a => (cur[a] && cur[a].prod) || (prev[a] && prev[a].prod) || qc.byArt[a] || qcPrev.byArt[a]);
  const rows = arts.map(a => {
    const c: Cell = cur[a] || { cust: 0, prod: 0 }, p: Cell = prev[a] || { cust: 0, prod: 0 };
    const delta = c.prod - p.prod;
    return { art: a, cust: c.cust, prod: c.prod, prevProd: p.prod, prevCust: p.cust, delta,
      pct: p.prod > 0 ? (delta / p.prod) * 100 : null, qc: qc.byArt[a] || 0, prevQc: qcPrev.byArt[a] || 0 };
  }).sort((x, y) => y.prod - x.prod || y.qc - x.qc || x.art.localeCompare(y.art));
  const fullPrev = repByWindow(R, brand, inhouseOnly, prevStart, start);
  const fullPrevProd = Object.values(fullPrev).reduce((s: number, d: any) => s + d.prod, 0);
  return { start, prevStart, days: Math.floor((now - start) / 86400000) + 1, rows, fullPrevProd, qc, qcPrev };
}

export function repWow(R: RepRegs, week: string, brand: string, inhouseOnly: boolean, span?: number, src: Src = 'qc') {
  const n = span || REP_WOW_SPAN;
  const { byWeek, undated } = repByWeek(R, brand, inhouseOnly, src);
  const weeks: string[] = [];
  for (let i = n - 1; i >= 0; i--) weeks.push(repWkShift(week, -i));
  const prevWeek = repWkShift(week, -1);
  const cur = byWeek[week] || NIL(), prev = byWeek[prevWeek] || NIL();
  const arts = [...new Set(weeks.flatMap(w => Object.keys(byWeek[w] || NIL())))]
    .filter(a => weeks.some(w => (byWeek[w] || NIL())[a] && (byWeek[w] || NIL())[a].prod));
  const rows = arts.map(a => {
    const c: Cell = cur[a] || { cust: 0, prod: 0 }, p: Cell = prev[a] || { cust: 0, prod: 0 };
    const delta = c.prod - p.prod;
    return { art: a, cust: c.cust, prod: c.prod, prevProd: p.prod, prevCust: p.cust, delta,
      pct: p.prod > 0 ? (delta / p.prod) * 100 : null,
      hist: weeks.map(w => ((byWeek[w] || NIL())[a] || { prod: 0 }).prod) };
  }).sort((x, y) => y.prod - x.prod || x.art.localeCompare(y.art));
  return { week, prevWeek, weeks, rows, undated };
}

/* ---- manpower and the gap ---- */
export function repManpower(R: RepRegs, week: string, brand: string, src: Src = 'qc') {
  const from = isoToMs(week), to = from + 7 * DAY;
  const kar = new Map<string, number>(), con = new Map<string, number>();
  let insert = 0, unknown = 0, shared = 0;
  if (src === 'qc') repQcUnits(R).forEach(u => {
    if (!u.ms || u.ms < from || u.ms >= to) return;
    if (brand && repBrand(R, u.sku) !== brand) return;
    if (u.apart) { if (u.apart === 'Pillow insert') insert += u.pcs; return; }
    if (!u.who) { unknown += u.pcs; return; }
    if (u.shared) shared += u.pcs;
    const m = REP_CONTRACTOR_RE.test(u.who) ? con : kar;
    m.set(u.who, (m.get(u.who) || 0) + u.pcs);
  });
  else R.base.forEach((r, i) => {
    if ((i & 1023) === 0 && R.tick) R.tick();
    if (!r) return;
    const pcs = ptNum(r.receivedPieces);
    if (!(pcs > 0)) return;
    if (brand && repBrand(R, r.sku) !== brand) return;
    const inWeek = repRecvParts(r).filter(x => x.ms && x.ms >= from && x.ms < to).reduce((a, x) => a + x.pcs, 0);
    if (!(inWeek > 0)) return;
    if (repIsInsert(R, r)) { insert += inWeek; return; }
    const who = String(r.empName || '').trim() || '(no name)';
    const m = REP_CONTRACTOR_RE.test(who) ? con : kar;
    m.set(who, (m.get(who) || 0) + inWeek);
  });
  const inPcs = [...kar.values()].reduce((a, b) => a + b, 0);
  const heads: any = R.heads[week] || {};
  const days = Number(heads._days) || REP_DAYS;
  const avg = kar.size ? inPcs / kar.size : 0;
  return { week, insert, unknown, shared, days, people: kar.size, inPcs, avg, avgDay: avg / days,
    karigars: [...kar.entries()].sort((a, b) => b[1] - a[1]),
    contractors: [...con.entries()].map(([name, pcs]) => {
      const h = Number(heads[repHeadKey(name)]) || 0;
      return { name, pcs, heads: h, perDayPeople: h ? h / days : null, per: h ? pcs * days / h : null, perDay: h ? pcs / h : null };
    }) };
}

export const repPerDay = (R: RepRegs): number => Number(((R.heads || {})._settings || {}).perday) || REP_PER_DAY;

export function repGap(R: RepRegs, week: string, brand: string, now: number, src: Src = 'qc') {
  const from = isoToMs(week), to = from + 7 * DAY;
  const heads: any = R.heads[week] || {}, nDays = Number(heads._days) || REP_DAYS, T = repPerDay(R);
  const mine = (r: Obj | null) => r && !repIsInsert(R, r) && !REP_CONTRACTOR_RE.test(String(r.empName || '')) && (!brand || repBrand(R, r.sku) === brand);
  const rows = R.base.filter(mine);
  const byWho = new Map<string, Obj[]>(), made = new Map<string, number>();
  let issued = 0, held = 0, issuedCut = 0;
  rows.forEach((r, i) => {
    if ((i & 1023) === 0 && R.tick) R.tick();
    const k = String(r.empName || '').trim() || '(no name)';
    (byWho.get(k) || byWho.set(k, []).get(k)!).push(r);
    const im = ptDtMs(r.issueDate), rm = r.receivingDate ? ptDtMs(r.receivingDate) : 0;
    if (src !== 'qc' && rm && rm >= from && rm < to && ptNum(r.receivedPieces) > 0) made.set(k, (made.get(k) || 0) + ptNum(r.receivedPieces));
    if (im && im >= from && im < to) { issued += ptNum(r.issuePieces); if (repNeedsCutting(R, r)) issuedCut += ptNum(r.issuePieces); }
    if (im && im < from && (!rm || rm >= from)) held += ptNum(r.issuePieces);
  });
  if (src === 'qc') repQcUnits(R).forEach(u => {
    if (!u.ms || u.ms < from || u.ms >= to || u.apart || !u.who || REP_CONTRACTOR_RE.test(u.who)) return;
    if (brand && repBrand(R, u.sku) !== brand) return;
    made.set(u.who, (made.get(u.who) || 0) + u.pcs);
  });
  const days: number[] = [];
  for (let i = 0; i < 7 && days.length < nDays; i++) { const d = from + i * DAY; if (istDow(d) !== 0 && d <= now) days.push(d); }
  const K = made.size, madeTot = [...made.values()].reduce((a, b) => a + b, 0);
  const empty: { name: string; days: number; made: number }[] = [], dayCounts = days.map(() => 0);
  made.forEach((_, k) => {
    R.tick && R.tick();
    const rs = byWho.get(k) || [];
    let n = 0;
    days.forEach((d, i) => {
      const busy = rs.some(r => { const im = ptDtMs(r.issueDate), rm = r.receivingDate ? ptDtMs(r.receivingDate) : 0; return im && im < d + DAY && (!rm || rm >= d); });
      if (busy) dayCounts[i]!++; else n++;
    });
    if (n) empty.push({ name: k, days: n, made: made.get(k) || 0 });
  });
  const emptyDays = empty.reduce((a, e) => a + e.days, 0);
  let cut = 0;
  R.cut.forEach(r => { const ms = r && ptDtMs(r.cutDate); if (ms && ms >= from && ms < to && !repIsInsert(R, r) && repNeedsCutting(R, r) && (!brand || repBrand(R, r.sku) === brand)) cut += ptNum(r.pieces); });
  const possible = K * T * days.length, short = Math.max(0, possible - madeTot);
  const noWork = Math.min(short, emptyDays * T), speed = Math.max(0, short - noWork);
  const personDays = dayCounts.reduce((a, b) => a + b, 0);
  return { week, perDay: T, days: days.length, karigars: K, made: madeTot, possible, short, noWork, speed,
    dayCounts, dayMs: days, personDays, perDayPeople: days.length ? personDays / days.length : 0, perPersonDay: personDays ? madeTot / personDays : 0,
    emptyDays, karigarDays: K * days.length, held, issued, issuedCut, issuedReady: issued - issuedCut, cut, available: held + issued,
    empty: empty.sort((a, b) => b.days - a.days || a.made - b.made) };
}

/* ---- weekly production off the press ---- */
export function repWeekly(R: RepRegs, yr: number, mo: number, brand: string, inhouseOnly: boolean) {
  const byWeek: Obj = NIL();
  R.press.forEach((r, i) => {
    if ((i & 1023) === 0 && R.tick) R.tick();
    if (!r || !r.entryDate || r.legacy === true) return;
    const ms = ptDtMs(r.entryDate); if (!ms) return;
    if (brand && repBrand(R, r.sku) !== brand) return;
    if (inhouseOnly && !repInhouse(R, r.sku)) return;
    if (repIsInsert(R, r)) return;
    const d = new Date(ms + 5.5 * 3600_000);                                  // the India calendar day
    const ws = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - d.getUTCDay()));   // the Sunday this week starts on
    if (ws.getUTCFullYear() !== yr || ws.getUTCMonth() + 1 !== mo) return;
    const wk = ws.getUTCFullYear() + '-' + String(ws.getUTCMonth() + 1).padStart(2, '0') + '-' + String(ws.getUTCDate()).padStart(2, '0');
    const at = repAt(R, r.sku, r.articleType);
    byWeek[wk] = byWeek[wk] || NIL();
    byWeek[wk][at] = byWeek[wk][at] || { cust: 0, prod: 0 };
    const pcs = parseInt(r.pieces, 10) || 0;
    byWeek[wk][at].prod += pcs;
    byWeek[wk][at].cust += pcs / repPack(R, r.sku);
  });
  const weeks = Object.keys(byWeek).sort();
  const arts = [...new Set(weeks.flatMap(w => Object.keys(byWeek[w])))].sort((a, b) => a.localeCompare(b));
  return { weeks, byWeek, arts };
}

/** The totals repRenderWeekly works out inline (cell, rowTot, colTot, grand), in the same order of addition. */
export function repWeeklyTotals(w: { weeks: string[]; byWeek: Obj; arts: string[] }) {
  const cell = (wk: string, a: string, f: 'cust' | 'prod'): number => ((w.byWeek[wk] && w.byWeek[wk][a]) || { cust: 0, prod: 0 })[f];
  const rowTot = (a: string, f: 'cust' | 'prod') => w.weeks.reduce((s, wk) => s + cell(wk, a, f), 0);
  const colTot = (wk: string, f: 'cust' | 'prod') => w.arts.reduce((s, a) => s + cell(wk, a, f), 0);
  const grand = (f: 'cust' | 'prod') => w.arts.reduce((s, a) => s + rowTot(a, f), 0);
  return {
    byArt: w.arts.map(a => ({ art: a, cust: rowTot(a, 'cust'), prod: rowTot(a, 'prod') })),
    byWeek: w.weeks.map(wk => ({ week: wk, cust: colTot(wk, 'cust'), prod: colTot(wk, 'prod') })),
    grand: { cust: grand('cust'), prod: grand('prod') },
  };
}
