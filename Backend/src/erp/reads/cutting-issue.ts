/* CUTTING DATA: HAS THE CUTTING GONE TO A KARIGAR, AND WHAT IS CUT BUT NOT YET ISSUED, ANSWERED BY THE SERVER (screen key pcut). Read only.
 *
 * The page (Replenish-App/src/app/vendors/printing/fabric-catalogue.js, renderPcut / renderPcutWait / pcutUseMap / pcutUseKind /
 * pcutWaitRows, with obCutQty and obBaseIndex of core/lookups.js and core/look-alike-skus.js) downloads the whole cutting register
 * and the whole Job Work register and works out, in the browser:
 *   - for every cutting entry, how many of its (cut less cut-rejected) pieces went to a karigar: the pieces issued against an order
 *     and SKU fill that order's cutting entries OLDEST FIRST (Used / Partly used / Unused);
 *   - the cards over the filtered entries (entries, pieces, issued, still to issue, SKUs, orders, fabrics, cloth used, waste, waste %);
 *   - the "cut, not yet issued" view: one line per order and SKU with cut, issued, waiting, issued beyond the cut, days since the last cut.
 * Here the server keeps those two registers (registers-cache) and works out the same things, with the page's own filters
 * (pcutFilters / pcutApply / pcPlatOf), sort and dropdown lists (ptFill).
 *
 * EXACTLY THE PAGE'S: the oldest-first fill, the net of a cut entry (pieces less rejected pieces only when `rejected === true`), the
 * Used / Partly / Unused rule (a zero net counts as Used), the waiting figure (obCutQty: whole-register cut less cut rejected, counted
 * with parseInt), the sort of both views, the cards, the 7-day rule. Quirks kept: an entry with neither id nor key shares one slot in
 * the use map; a filter on "Anyone's entry" matches who ENTERED or who CHANGED the row.
 *
 * NOT the page's, written again and said plainly:
 *  - dates are read in India time (UTC+05:30), not the browser's zone (see rules-biz/page-basics.ts); "days since the last cut" counts
 *    24-hour spans from the moment the question is asked, as the page does.
 *  - "with a printer" (the page's atPrinter, from the printers' orders) is NOT served: it needs the Order Console's order lines, which
 *    are page code. It is reported as 0 for every line, which is also what the page shows until the printers' orders have been read,
 *    and `withPrinterServed: false` says so.
 *  - the page's new look (cutting-data-look.js) pages the list 20 at a time and draws it; here a page is offset and limit.
 * Refused rather than guessed: a failed or incomplete register read (never answered from an older copy), a question that is not
 * an object, text or numbers out of range, any answer figure that is not a finite number. */

import type { RegistersCache } from '../registers-cache.ts';
import { mergeBase } from '../order-alerts.ts';
import { type Obj, ptList, ptNum, obUC, obKeyOf, ptCi, ptDtMs, dayStartMs, dayEndMs, fillValues, whoTouched, whoList, boundedText } from '../rules-biz/page-basics.ts';

/** The registers this read needs. pt_baseDone is merged into pt_baseData as the page's ptGet does (job-work-split.js baseReadAll). */
export const cuttingIssuePaths: string[] = ['pt_cuttingData', 'pt_baseData', 'pt_baseDone'];

export const MAX_LIMIT = 2000;
export const DEFAULT_LIMIT = 300;
const MAX_OPTIONS = 5000;
const DAY_MS = 86_400_000;

export type CutView = 'list' | 'wait';
export type UseKind = '' | 'unused' | 'part' | 'used';
export interface CuttingIssueQuery {
  view: CutView; use: UseKind;
  art: string; sub: string; col: string; sz: string; plat: string; ord: string; who: string; q: string; d1: string; d2: string;
  offset: number; limit: number;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkCuttingIssueQuery(x: unknown): { q: CuttingIssueQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Obj;
  try {
    const view = o.view == null || o.view === '' ? 'list' : String(o.view).trim().toLowerCase();
    if (view !== 'list' && view !== 'wait') return { error: 'view must be "list" or "wait".' };
    const use = o.use == null ? '' : String(o.use).trim().toLowerCase();
    if (use !== '' && use !== 'unused' && use !== 'part' && use !== 'used') return { error: 'use must be empty, "unused", "part" or "used".' };
    const d1 = o.d1 == null ? '' : String(o.d1).trim(), d2 = o.d2 == null ? '' : String(o.d2).trim();
    for (const [n, v] of [['d1', d1], ['d2', d2]] as const) {
      if (v && (!ISO_DAY.test(v) || isNaN(dayStartMs(v)))) return { error: `${n} must be a day like 2026-11-05.` };
    }
    const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? DEFAULT_LIMIT);
    if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
    return { q: { view, use, art: boundedText(o, 'art'), sub: boundedText(o, 'sub'), col: boundedText(o, 'col'), sz: boundedText(o, 'sz'),
      plat: boundedText(o, 'plat'), ord: boundedText(o, 'ord'), who: boundedText(o, 'who'), q: boundedText(o, 'q').trim().toLowerCase(), d1, d2, offset, limit } };
  } catch (e: any) { return { error: String(e?.message || e) }; }
}

/* ---- the page's platform rule (fabric-catalogue.js PC_PLAT / pcPlatOf) ---- */
const PC_PLAT: Record<string, string> = { AMZ: 'Amazon', SHP: 'Shopify', SPY: 'Shopify', ONL: 'Online', B2B: 'B2B' };
export const pcPlatOf = (r: Obj | null | undefined): string => {
  const no = String((r && r.orderNo) || '').trim().toUpperCase();
  if (!no) return 'No order number';
  const p = no.split('-')[0]!;
  return Object.prototype.hasOwnProperty.call(PC_PLAT, p) ? PC_PLAT[p]! : p;
};

/* ---- the registers, as the page holds them (PT.cut, PT.base) ---- */
export interface CutRegs { cut: Obj[]; base: Obj[] }
export function cuttingRegisters(data: Record<string, unknown>): CutRegs {
  return { cut: ptList(data.pt_cuttingData), base: ptList(mergeBase(data.pt_baseData, data.pt_baseDone)) };
}

/** pcutApply: the filters, leaving one out (skip) when its own dropdown is being filled. */
export function pcutApply(rows: readonly Obj[], f: Pick<CuttingIssueQuery, 'art' | 'sub' | 'col' | 'sz' | 'plat' | 'ord' | 'who' | 'q' | 'd1' | 'd2'>, skip = ''): Obj[] {
  const lo = f.d1 ? dayStartMs(f.d1) : 0, hi = f.d2 ? dayEndMs(f.d2) : 0;
  return rows.filter(r => {
    if (skip !== 'art' && f.art && !ptCi(r.articleType, f.art)) return false;
    if (skip !== 'sub' && f.sub && !ptCi(r.articleSubtype, f.sub)) return false;
    if (skip !== 'col' && f.col && !ptCi(r.color, f.col)) return false;
    if (skip !== 'sz' && f.sz && !ptCi(r.size, f.sz)) return false;
    if (skip !== 'plat' && f.plat && pcPlatOf(r) !== f.plat) return false;
    if (skip !== 'ord' && f.ord && !ptCi(r.orderNo, f.ord)) return false;
    if (skip !== 'who' && f.who && whoTouched(r).indexOf(String(f.who).toLowerCase()) < 0) return false;
    if (skip !== 'q' && f.q) {
      const hay = [r.sku, r.articleType, r.articleSubtype, r.color, r.size, r.orderNo, r.fabricWidth].join(' ').toLowerCase();
      if (!hay.includes(f.q)) return false;
    }
    if (skip !== 'date' && f.d1) { const d = ptDtMs(r.cutDate); if (!d || d < lo) return false; }
    if (skip !== 'date' && f.d2) { const d = ptDtMs(r.cutDate); if (!d || d > hi) return false; }
    return true;
  });
}

export interface Use { net: number; used: number }
/** pcutUseMap: id (or key) -> { net, used }. The pieces issued against an order and SKU fill that order's cutting entries oldest first. */
export function cutUseMap(cut: readonly Obj[], base: readonly Obj[]): Map<unknown, Use> {
  const issued = new Map<string, number>();
  for (const r of base) { if (!r) continue; const k = obKeyOf(r.orderNo, r.sku); issued.set(k, (issued.get(k) || 0) + ptNum(r.issuePieces)); }
  const groups = new Map<string, Obj[]>();
  for (const r of cut) {
    if (!r) continue;
    const k = obKeyOf(r.orderNo, r.sku);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  const m = new Map<unknown, Use>();
  groups.forEach((list, k) => {
    let left = issued.get(k) || 0;
    list.slice().sort((a, c) => (ptDtMs(a.cutDate) - ptDtMs(c.cutDate)) || String(a.id || '').localeCompare(String(c.id || ''))).forEach(r => {
      const net = Math.max(0, ptNum(r.pieces) - (r.rejected === true ? ptNum(r.rejPieces) : 0));
      const used = Math.min(net, Math.max(0, left));
      left -= used;
      m.set(r.id || r._key, { net, used });
    });
  });
  return m;
}
export const cutUseKind = (u: Use | null | undefined): UseKind => (!u ? '' : u.net <= 0 ? 'used' : u.used >= u.net ? 'used' : u.used > 0 ? 'part' : 'unused');

/** obCutIndex + obCutQty: NET good cut per order and SKU over the whole cutting register. */
function cutQtyIndex(cut: readonly Obj[]): Map<string, number> {
  const m = new Map<string, { gross: number; rej: number }>();
  for (const r of cut) {
    if (!r) continue;
    const k = obKeyOf(r.orderNo, r.sku);
    let e = m.get(k); if (!e) { e = { gross: 0, rej: 0 }; m.set(k, e); }
    e.gross += parseInt(r.pieces, 10) || 0;
    if (r.rejected === true) e.rej += parseInt(r.rejPieces, 10) || 0;
  }
  const out = new Map<string, number>();
  m.forEach((e, k) => out.set(k, Math.max(0, e.gross - e.rej)));
  return out;
}

export interface WaitLine { orderNo: string; sku: string; at: string; sub: string; col: string; size: string; last: number; lastTxt: string;
  cut: number; issued: number; wait: number; over: number; atPrinter: number; days: number | null }
/** pcutWaitRows: one line per order and SKU among these (filtered) entries; the figures are the whole of that line. */
export function cutWaitRows(rows: readonly Obj[], all: CutRegs, nowMs: number): WaitLine[] {
  const by = new Map<string, any>();
  for (const r of rows) {
    const o = obUC(r.orderNo), s = obUC(r.sku);
    if (!s) continue;
    const k = o + '|' + s;
    let e = by.get(k);
    if (!e) { e = { orderNo: o, sku: s, at: r.articleType || '', sub: r.articleSubtype || '', col: r.color || '', size: r.size || '', last: 0, lastTxt: '' }; by.set(k, e); }
    const ms = ptDtMs(r.cutDate);
    if (ms > e.last) { e.last = ms; e.lastTxt = r.cutDate || ''; }
  }
  const cutIx = cutQtyIndex(all.cut);
  const issuedIx = new Map<string, number>();
  for (const r of all.base) { if (!r) continue; const k = obKeyOf(r.orderNo, r.sku); issuedIx.set(k, (issuedIx.get(k) || 0) + ptNum(r.issuePieces)); }
  return [...by.values()].map(e => {
    const k = obKeyOf(e.orderNo, e.sku);
    const cut = cutIx.get(k) || 0, issued = issuedIx.get(k) || 0;
    return Object.assign(e, { cut, issued, wait: Math.max(0, cut - issued), over: Math.max(0, issued - cut), atPrinter: 0,
      days: e.last ? Math.max(0, Math.floor((nowMs - e.last) / DAY_MS)) : null }) as WaitLine;
  });
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const sortCut = (rows: Obj[]): Obj[] => rows.sort((a, b) => {
  const d = ptDtMs(b.cutDate) - ptDtMs(a.cutDate);
  return d || String(b.id || '').localeCompare(String(a.id || ''));
});

/** The cards of the list view (renderPcut), over the entries left after every filter. */
function listTotals(rows: readonly Obj[], useOf: (r: Obj) => Use | null) {
  const pieces = rows.reduce((s, r) => s + ptNum(r.pieces), 0);
  const tot = rows.reduce((a, r) => { const u = useOf(r); if (u) { a.used += u.used; a.left += Math.max(0, u.net - u.used); } return a; }, { used: 0, left: 0 });
  const meas = rows.filter(r => ptNum(r.fabricUsed) > 0);
  const used = meas.reduce((a, r) => a + ptNum(r.fabricUsed), 0);
  const waste = meas.reduce((a, r) => a + ptNum(r.fabricWaste), 0);
  const uniq = (f: (r: Obj) => string) => new Set(rows.map(f).filter(Boolean)).size;
  return { entries: rows.length, pieces, issuedToKarigars: tot.used, stillToIssue: tot.left,
    skus: uniq(r => String(r.sku || '').trim().toUpperCase()), orders: uniq(r => String(r.orderNo || '').trim()),
    fabrics: uniq(r => String(r.fabricWidth || '').trim()),
    fabricUsedM: used, wasteM: waste, wastePct: used > 0 ? (waste / used) * 100 : 0, measured: meas.length };
}

const pick = (r: Obj, use: Use | null) => {
  const u = ptNum(r.fabricUsed), w = ptNum(r.fabricWaste);
  return { id: r.id || r._key || null, cutDate: r.cutDate ?? '', orderNo: r.orderNo ?? '', sku: r.sku ?? '', articleType: r.articleType ?? '',
    articleSubtype: r.articleSubtype ?? '', color: r.color ?? '', size: r.size ?? '', fabricWidth: r.fabricWidth ?? '', pieces: ptNum(r.pieces),
    use: use ? { net: use.net, used: use.used, kind: cutUseKind(use) } : null,
    fabricUsed: u, fabricWaste: w, fabricWasteWidth: ptNum(r.fabricWasteWidth), wastePct: u > 0 && w > 0 ? (w / u) * 100 : null,
    remarks: r.remarks ?? '', addedBy: r.addedBy ?? '', lastEditedBy: r.lastEditedBy ?? '', lastEditedAt: r.lastEditedAt ?? '' };
};

/** The answer for one question from plain registers (renderPcut / renderPcutWait without the DOM). Throws a plain-words Error when a figure is broken. */
export function buildCuttingIssue(regs: CutRegs, q: CuttingIssueQuery, nowMs: number) {
  const all = regs.cut;
  const options = {
    art: fillValues(pcutApply(all, q, 'art').map(r => r.articleType)), sub: fillValues(pcutApply(all, q, 'sub').map(r => r.articleSubtype)),
    col: fillValues(pcutApply(all, q, 'col').map(r => r.color)), sz: fillValues(pcutApply(all, q, 'sz').map(r => r.size)),
    plat: fillValues(pcutApply(all, q, 'plat').map(pcPlatOf)), ord: fillValues(pcutApply(all, q, 'ord').map(r => r.orderNo)),
    who: whoList(pcutApply(all, q, 'who')),
  };
  for (const k of Object.keys(options) as (keyof typeof options)[]) options[k] = options[k].slice(0, MAX_OPTIONS);
  const rows = sortCut(pcutApply(all, q));

  if (q.view === 'wait') {
    const lines = cutWaitRows(rows, regs, nowMs).filter(e => e.wait > 0 || e.over > 0).sort((a, b) => (b.wait - a.wait) || ((b.days || 0) - (a.days || 0)));
    const waiting = lines.filter(e => e.wait > 0), over = lines.filter(e => e.over > 0), old = waiting.filter(e => (e.days || 0) >= 7);
    const totals = { waitingPieces: lines.reduce((a, e) => a + (e.wait || 0), 0), orderLines: waiting.length, orders: new Set(waiting.map(e => e.orderNo)).size,
      waiting7PlusPieces: old.reduce((a, e) => a + e.wait, 0), waiting7PlusLines: old.length,
      withPrinterPieces: waiting.reduce((a, e) => a + Math.min(e.wait, e.atPrinter), 0),
      issuedBeyondCutPieces: lines.reduce((a, e) => a + (e.over || 0), 0), issuedBeyondCutLines: over.length };
    for (const v of Object.values(totals)) if (!finite(v)) throw new Error('a total in the cut-not-issued view is not a number, so nothing is shown');
    for (const e of lines) if (![e.cut, e.issued, e.wait, e.over].every(finite)) throw new Error(`the line ${e.orderNo} / ${e.sku} has a figure that is not a number, so nothing is shown`);
    return { view: 'wait' as const, entriesInFilter: rows.length, entriesTotal: all.length, options, totals, withPrinterServed: false as const,
      total: lines.length, lines: lines.slice(q.offset, q.offset + q.limit).map(({ last, ...e }) => ({ ...e, lastMs: last })) };
  }

  const useMap = cutUseMap(all, regs.base);
  const useOf = (r: Obj): Use | null => useMap.get(r.id || r._key) || null;
  const beforeUse = rows;
  const picked = q.use ? rows.filter(r => cutUseKind(useOf(r)) === q.use) : rows;
  const totals = listTotals(picked, useOf);
  for (const v of Object.values(totals)) if (!finite(v)) throw new Error('a total in the cutting list is not a number, so nothing is shown');
  const counts = { all: beforeUse.length, unused: 0, part: 0, used: 0 };
  for (const r of beforeUse) { const k = cutUseKind(useOf(r)); if (k) counts[k]++; }
  return { view: 'list' as const, entriesInFilter: picked.length, entriesTotal: all.length, options, totals, counts,
    total: picked.length, rows: picked.slice(q.offset, q.offset + q.limit).map(r => pick(r, useOf(r))) };
}

export interface CuttingIssueDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  now?: () => number;
  maxAgeMs?: number;
}

export class CuttingIssueService {
  private d: CuttingIssueDeps;
  private regs: CutRegs | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: CuttingIssueDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.regs = cuttingRegisters({ ...this.d.cache.data });
    this.at = (this.d.now || Date.now)();
  }

  /** The registers, read again when older than maxAgeMs (default 30 s). Two requests at once share one refresh; a failed refresh throws. */
  private async current(): Promise<{ regs: CutRegs; at: number }> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.regs || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); this.regs = null; })
        .finally(() => { this.running = null; });
      await this.running;
      if (this.lastError) throw new Error('The cutting figures could not be worked out because the registers could not be read just now (' + this.lastError + '). Try again in a minute.');
    }
    if (!this.regs) throw new Error('The cutting figures are not ready yet: ' + (this.lastError || 'still reading'));
    return { regs: this.regs, at: this.at };
  }

  /** Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown) {
    try {
      const chk = checkCuttingIssueQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const cur = await this.current();
      const a = buildCuttingIssue(cur.regs, chk.q, (this.d.now || Date.now)());
      return { ok: true as const, at: new Date(cur.at).toISOString(), offset: chk.q.offset, ...a };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
