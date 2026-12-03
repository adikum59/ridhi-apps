/* QUALITY CONTROL'S LISTS, ANSWERED BY THE SERVER (copy of the Order Console's order-lines read, 3 Dec).
 *
 * The screen downloads the whole order book, Job Work (pt_baseData + pt_baseDone), cutting and the three QC registers, then
 * works out "Waiting for QC" / "QC passed" row by row (qcInboxStatuses). Here the server keeps those registers
 * (registers-cache), runs the LIVE page's own qcInboxStatuses() over them, and answers one page of rows. Read only.
 *
 * What is NOT the page's code: qcListRows() reads the search box and the date boxes from the DOM, so its three lines (the
 * list's keep rule, the search, the date window, newest first on QC passed) are written again below — kept word for word.
 * The other views (dept, ledger, issue, ret) are not served: they are small lists the page already has.
 *
 * Needs: 'qcInboxStatuses' in page-code.ts EXPORTS (a page without it is refused in plain words), and the server's clock in
 * India time (TZ=Asia/Kolkata): the page dates receipts with new Date('…T00:00:00'), i.e. local time. */

import { statSync } from 'node:fs';
import { loadPage, type PageApp } from '../page-code.ts';
import { mergeBase } from '../order-alerts.ts';
import type { RegistersCache } from '../registers-cache.ts';

export const MAX_LIMIT = 600;          // the page draws 600 at a time

/** The registers this read needs, and where each goes in the page. */
export const qualityControlSources: { path: string; put: (app: PageApp, raw: any) => void }[] = [
  { path: 'pt_baseData', put: (a, v) => a.set('PT', { base: a.list(v) }) },
  { path: 'pt_cuttingData', put: (a, v) => a.set('PT', { cut: a.list(v) }) },
  { path: 'pt_qcChecks', put: (a, v) => { const l = a.list(v); a.set('PTG', { qc: l }); a.set('QC', { checks: l }); } },
  { path: 'pt_qcIssuance', put: (a, v) => a.set('QC', { issue: a.list(v) }) },
  { path: 'pt_qcReturns', put: (a, v) => a.set('QC', { ret: a.list(v) }) },
];
/** Read too, but not put directly: pt_baseDone is merged into pt_baseData first (as the Order Console does). */
export const qualityControlPaths = [...qualityControlSources.map(s => s.path), 'pt_baseDone'];

export interface QcQuery { view: 'inbox' | 'passed'; q: string; d1: string; d2: string; offset: number; limit: number }

const DATE_OK = /^(\d{4}-\d{2}-\d{2})?$/;

/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkQcQuery(x: any): { q: QcQuery } | { error: string } {
  if (x != null && typeof x !== 'object') return { error: 'The question must be an object.' };
  const view = x?.view == null || x.view === '' ? 'inbox' : String(x.view);
  if (view !== 'inbox' && view !== 'passed') return { error: 'view must be "inbox" (Waiting for QC) or "passed" (QC passed).' };
  const q = x?.q == null ? '' : String(x.q);
  if (q.length > 200) return { error: 'The search is too long.' };
  const d1 = x?.d1 == null ? '' : String(x.d1), d2 = x?.d2 == null ? '' : String(x.d2);
  if (!DATE_OK.test(d1) || !DATE_OK.test(d2)) return { error: 'Dates must look like 2026-11-30.' };
  const offset = Number(x?.offset ?? 0), limit = Number(x?.limit ?? MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { view, q: q.trim().toLowerCase(), d1, d2, offset, limit } };
}

/* qcListRows, without the DOM. QC_LISTS: inbox keeps !done dated by last (oldest first, as qcInboxStatuses gives them);
 * passed keeps done dated by ms || last, newest first. qcRangeMs: d1 from 00:00:00, d2 to 23:59:59, India time. */
const IST = '+05:30';
export function qcListFilter(statuses: any[], q: Pick<QcQuery, 'view' | 'q' | 'd1' | 'd2'>): any[] {
  const passed = q.view === 'passed';
  const dated = (x: any) => (passed ? (x.ms || x.last) : x.last);
  const r0 = q.d1 ? new Date(q.d1 + 'T00:00:00' + IST).getTime() : null, r1 = q.d2 ? new Date(q.d2 + 'T23:59:59' + IST).getTime() : null;
  const inRange = (ms: number) => (r0 == null || ms >= r0) && (r1 == null || ms <= r1);
  const rows = statuses.filter(x => x && x.r && (passed ? !!x.done : !x.done) && inRange(dated(x))
    && (!q.q || [x.r.sku, x.r.articleType, x.r.articleSubtype, x.r.color, x.r.size, x.r.empName, x.r.orderNo].join(' ').toLowerCase().includes(q.q)));
  return passed ? rows.sort((a, b) => dated(b) - dated(a)) : rows;
}

/** The sums the screen's cards show (qcWaitingKpis / qcPassedKpis), over every filtered row, not only one page. */
function tilesOf(rows: any[]) {
  const sum = (f: (x: any) => number) => rows.reduce((a, x) => a + (Number(f(x)) || 0), 0);
  const waiting = rows.filter(x => x.wait > 0);
  return { rows: rows.length, since: sum(x => x.since), wait: sum(x => x.wait), waitingRows: waiting.length,
    passed: sum(x => x.passed), alteration: sum(x => x.alteration), spotting: sum(x => x.spotting), touching: sum(x => x.touching),
    rejected: sum(x => x.rejected), oldestWaitingMs: waiting.length ? Math.min(...waiting.map(x => x.last)) : 0 };
}

export interface QcDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  page: () => { path: string; sha?: string };
  storage?: Record<string, string>;
  maxAgeMs?: number;
  now?: () => number;
  /** for tests: how the page is loaded (default: loadPage on the built page) */
  load?: (path: string) => PageApp;
}

export class QualityControlService {
  private d: QcDeps;
  private app: { app: PageApp; key: string; sha: string } | null = null;
  private statuses: any[] | null = null;
  private at = 0;
  private release = '';
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: QcDeps) { this.d = d; }

  private pageNow() {
    const src = this.d.page();
    let mt = 0; try { mt = statSync(src.path).mtimeMs; } catch { /* a test page or a page being replaced: load by path */ }
    const key = src.path + '|' + mt;
    if (!this.app || this.app.key !== key) {
      const app = this.d.load ? this.d.load(src.path) : loadPage(src.path, { storage: this.d.storage || {} });
      this.app = { app, key, sha: src.sha || '' };
    }
    return this.app;
  }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    const p = this.pageNow();
    if (!p.app.has('qcInboxStatuses')) throw new Error('this release of the page has no qcInboxStatuses (add it to page-code EXPORTS)');
    const data: Record<string, unknown> = { ...this.d.cache.data };
    data.pt_baseData = mergeBase(data.pt_baseData, data.pt_baseDone);
    for (const s of qualityControlSources) s.put(p.app, data[s.path] ?? null);
    const st = p.app.call<any[]>('qcInboxStatuses');
    if (!Array.isArray(st)) throw new Error('the page code gave no QC rows');
    this.statuses = st; this.at = (this.d.now || Date.now)(); this.release = p.sha;
  }

  /** The rows, worked out again when older than maxAgeMs (30 s). Throws only when there are no good rows at all. */
  private async current() {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.statuses || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.statuses) throw new Error('Quality Control rows are not ready yet: ' + (this.lastError || 'still reading'));
    return { statuses: this.statuses, at: this.at, release: this.release, stale: this.lastError };
  }

  /** One page of "Waiting for QC" or "QC passed". Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown) {
    try {
      const chk = checkQcQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.current();
      const rows = qcListFilter(cur.statuses, q);
      return { ok: true as const, view: q.view, release: cur.release.slice(0, 12), at: new Date(cur.at).toISOString(),
        stale: cur.stale || undefined, tiles: tilesOf(rows), total: rows.length, offset: q.offset, rows: rows.slice(q.offset, q.offset + q.limit) };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
