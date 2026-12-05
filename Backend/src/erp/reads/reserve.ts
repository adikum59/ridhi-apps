/* RESERVE, ANSWERED BY THE SERVER (3 Dec). The Reserve dialog (Replenish-App/src/app/orders/reserve.js) downloads the
 * registers (ptNeed PTG_ALL, the vendor orders, the sales orders) and works out in the browser which SKUs the approved
 * sales orders still need that no printer has been given (resRows). Here the server keeps those registers
 * (registers-cache) and runs the LIVE page's own resRows() over them, so its answer is the page's answer. Read only.
 *
 * Needs the page-code export list (page-code.ts EXPORTS) to include 'resRows' (and, for the "who has it" column,
 * 'resWho'); a release without them is refused in plain words, never guessed at.
 *
 * Fresh enough: worked out again when older than maxAgeMs (default 30 s); two requests at once share one refresh; a failed
 * refresh keeps answering the last good rows and says why (stale). */

import { statSync } from 'node:fs';
import { loadPage, type PageApp } from '../page-code.ts';
import { SOURCES, CONSOLE_SOURCES, mergeBase } from '../order-alerts.ts';
import type { RegistersCache } from '../registers-cache.ts';

/** Every register resRows reads: masters + custom SKUs (mdbOf, voCutAllowed, soChannels), sales orders (SOX), the flow
 *  switch (flowOwnsOrder reads FLOW.ppc), vendor orders + vendor names (VO: voExistingMap, resWho) — AND the order-lines book.
 *  flowOwnsOrder (the page decides which orders the flow owns, so Reserve leaves them out) calls flowMtoLines(), which reads
 *  ordLines(): the order book, base/cut/press/QC/shop records. Without them the server counted every flow-owned order again
 *  (4 Dec test: page 129 SKUs / server 257; Amazon 738 vs 1,226, Shopify 614 vs 1,070). So it loads what the Order
 *  Console read loads (order-lines.ts), plus the finished-day base entries (pt_baseDone, merged as the page merges them). */
export const reserveSources: string[] = [...new Set([...SOURCES.map(s => s.path), 'pt_baseDone', 'pt_vendorOrders', 'pt_vendorMap'])];

export const MAX_LIMIT = 600;
const GROUPS = new Set(['', 'ready', 'metres', 'unknown']);

export interface ReserveQuery { group: string; q: string; offset: number; limit: number }

/** The query as the screen asks it, or a plain reason it cannot be used. */
export function checkReserveQuery(x: any): { q: ReserveQuery } | { error: string } {
  if (x != null && typeof x !== 'object') return { error: 'The question must be a JSON object.' };
  const group = x?.group == null ? '' : String(x.group);
  if (!GROUPS.has(group)) return { error: 'group must be ready, metres or unknown (or left out for all).' };
  const q = x?.q == null ? '' : String(x.q);
  if (q.length > 200) return { error: 'The search is too long.' };
  const offset = Number(x?.offset ?? 0), limit = Number(x?.limit ?? MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { group, q: q.trim().toLowerCase(), offset, limit } };
}

/** A Map (the page's src per channel) as a plain object, so it travels as JSON. */
const plain = (m: any): Record<string, number> | null => {
  if (!m || typeof m.forEach !== 'function') return m && typeof m === 'object' ? m : null;
  const o: Record<string, number> = {}; m.forEach((v: number, k: string) => { o[k] = v; }); return o;
};
/** One row as JSON: the page's own fields, src as an object. */
export const rowOut = (r: any) => ({ sku: r.sku, need: r.need, on: r.on, left: r.left, m: r.m || null, group: r.group, src: plain(r.src) });

/** The header's per-channel split, exactly as the page's resTotals: apportioned by what is still to place, rounded. */
export function srcTotals(rows: { need: number; left: number; src: Record<string, number> | null }[]): Record<string, number> {
  const t: Record<string, number> = {};
  for (const r of rows) {
    if (!r.src) continue;
    const need = r.need || 0;
    for (const [k, q] of Object.entries(r.src)) t[k] = (t[k] || 0) + (need ? r.left * (q / need) : 0);
  }
  for (const k of Object.keys(t)) t[k] = Math.round(t[k]);
  return t;
}

export interface ReserveDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  page: () => { path: string; sha?: string };
  storage?: Record<string, string>;
  maxAgeMs?: number;
  now?: () => number;
}

export class ReserveService {
  private d: ReserveDeps;
  private app: { app: PageApp; key: string; sha: string } | null = null;
  private rows: any[] | null = null;
  private at = 0;
  private release = '';
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: ReserveDeps) { this.d = d; }

  private pageNow() {
    const src = this.d.page();
    const key = src.path + '|' + statSync(src.path).mtimeMs;
    if (!this.app || this.app.key !== key) this.app = { app: loadPage(src.path, { storage: this.d.storage || {} }), key, sha: src.sha || '' };
    return this.app;
  }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    const p = this.pageNow();
    if (!p.app.has('resRows')) throw new Error('this page release cannot work out Reserve on the server (resRows is not exported)');
    const data: Record<string, unknown> = { ...this.d.cache.data };
    data.pt_baseData = mergeBase(data.pt_baseData, data.pt_baseDone);   // as the Order Console read does (order-lines.ts)
    for (const s of SOURCES) s.put(p.app, data[s.path] ?? null);
    for (const s of CONSOLE_SOURCES) if (s.path in data) s.put(p.app, data[s.path] ?? null);
    const raw = p.app.call<any[]>('resRows');
    if (!Array.isArray(raw)) throw new Error('the page code gave no Reserve rows');
    const who = (sku: string): string[] | null => { try { return p.app.has('resWho') ? p.app.call<string[]>('resWho', sku) : null; } catch { return null; } };
    this.rows = raw.map(r => ({ ...rowOut(r), who: r.group === 'ready' ? who(r.sku) : null }));
    this.at = (this.d.now || Date.now)(); this.release = p.sha;
  }

  async current(): Promise<{ rows: any[]; at: number; release: string; stale: string }> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.rows || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.rows) throw new Error('Reserve is not ready yet: ' + (this.lastError || 'still reading'));
    return { rows: this.rows, at: this.at, release: this.release, stale: this.lastError };
  }

  /** One page of Reserve rows (the page's order: most still to place first), plus the three piles' counts and the header's
   *  per-channel split over ALL rows (what the screen's header says). Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown) {
    const chk = checkReserveQuery(raw);
    if ('error' in chk) return { ok: false as const, error: chk.error };
    const { q } = chk;
    let cur;
    try { cur = await this.current(); } catch (e) { return { ok: false as const, error: String((e as Error)?.message || e).slice(0, 300) }; }
    const all = cur.rows;
    const pile = (g: string) => { const l = all.filter(r => r.group === g); return { skus: l.length, pcs: l.reduce((s, r) => s + r.left, 0) }; };
    const summary = { skus: all.length, pcs: all.reduce((s, r) => s + r.left, 0), ready: pile('ready'), metres: pile('metres'),
      unknown: pile('unknown'), src: srcTotals(all) };
    const shown = all.filter(r => (!q.group || r.group === q.group) && (!q.q || String(r.sku).toLowerCase().includes(q.q)));
    return { ok: true as const, release: cur.release.slice(0, 12), at: new Date(cur.at).toISOString(), stale: cur.stale || undefined,
      summary, total: shown.length, offset: q.offset, rows: shown.slice(q.offset, q.offset + q.limit) };
  }
}
