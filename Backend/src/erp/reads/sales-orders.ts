/* THE SALES ORDERS SCREEN, ANSWERED BY THE SERVER (copy of the Order Console's E2 read, 3 Dec). The page today downloads every
 * register (ptNeed(PTG_ALL, why 'sales-orders')) only to work out, per order, how many of its SKUs were cut, made and reached
 * the order book. Here the server keeps the registers (registers-cache), loads them into the LIVE page code exactly as the
 * Order Console read does, and answers the rows renderSox would draw: one { o, s } per order, filtered and sorted as the page
 * does it, one page at a time. Read only. Never throws from query(): bad input is refused in plain words.
 *
 * WHOSE CODE. ordLines(), ptList() and the registers come from the page (page-code.ts). soWork / soSummary / soStatus /
 * soShipMode / soBrandOf / ptInRange are used from the page when page-code exports them (add them to its EXPORTS); until
 * then the faithful copies below are used (same lines as sales-orders.js 83-144, ptInRange/ptDtMs). The compare switch on
 * the page proves the two agree.
 *
 * What is NOT here: the table's buttons (Edit / Review depend on who is signed in), the channel names (soChannels reads
 * the masters in the browser) and the "sent back by PPC" card. The page keeps doing those. */

import { statSync } from 'node:fs';
import { loadPage, type PageApp } from '../page-code.ts';
import { SOURCES, CONSOLE_SOURCES, mergeBase } from '../order-alerts.ts';
import { ptDtMs } from '../rules-biz/vendor-holdings.ts';
import type { RegistersCache } from '../registers-cache.ts';

/** The registers this screen needs: the order book, cutting, base data, press, QC, masters ... (what ordLines reads) and
 *  pt_salesOrders itself. All of them are already in the Order Console's SOURCES list. */
export const salesOrdersSources: string[] = [...new Set(SOURCES.map(s => s.path).concat('pt_baseDone', 'pt_salesOrders'))];

export const SO_MAX_LIMIT = 600;
const ST_OK = new Set(['', 'draft', 'submitted', 'returned', 'approved']);
const MODE_OK = new Set(['', 'AIR', 'SEA']);
const DATE_OK = /^(\d{4}-\d{2}-\d{2})?$/;

export interface SoFilters { ch: string; st: string; md: string; smo: string; d1: string; d2: string; q: string }
export interface SoQuery { filters: SoFilters; offset: number; limit: number }

/** The screen's filters as renderSox uses them, or a plain reason they cannot be used. */
export function checkSoQuery(x: any): { q: SoQuery } | { error: string } {
  if (x != null && typeof x !== 'object') return { error: 'The question must be an object.' };
  const f = (x && typeof x.filters === 'object' && x.filters) || {};
  const s = (k: string, max: number): string | null => { const v = f[k] == null ? '' : String(f[k]); return v.length > max ? null : v; };
  const ch = s('ch', 40), st = s('st', 20), md = s('md', 10), smo = s('smo', 20), d1 = s('d1', 10), d2 = s('d2', 10), q = s('q', 200);
  if (ch == null || st == null || md == null || smo == null || d1 == null || d2 == null || q == null) return { error: 'A filter is too long.' };
  if (!ST_OK.has(st)) return { error: 'Unknown status filter.' };
  const mode = md.toUpperCase();
  if (!MODE_OK.has(mode)) return { error: 'Ship mode must be AIR or SEA.' };
  if (!DATE_OK.test(d1) || !DATE_OK.test(d2)) return { error: 'Dates must look like 2026-11-30.' };
  const offset = Number(x?.offset ?? 0), limit = Number(x?.limit ?? SO_MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > SO_MAX_LIMIT) return { error: `limit must be 1 to ${SO_MAX_LIMIT}.` };
  return { q: { filters: { ch: ch.trim().toUpperCase(), st, md: mode, smo, d1, d2, q: q.trim().toLowerCase() }, offset, limit } };
}

/* ---- the page's own helpers (sales-orders.js), used when page-code does not export them ---- */
const obUC = (s: unknown) => String(s == null ? '' : s).trim().toUpperCase();
export const soLines = (o: any): any[] => (Array.isArray(o?.lines) ? o.lines : Object.values(o?.lines || {})).filter(Boolean);
export const soStatus = (o: any): string => o?.status || 'draft';
const soModeOf = (id: unknown) => { const m = String(id || '').toUpperCase().match(/-(AIR|SEA)$/); return m ? m[1] : ''; };
export const soShipMode = (o: any): string => String(soModeOf(o && o._id) || (o && o.shipMode) || '').toUpperCase();
export function soBrandOf(o: any): string {
  const seen: string[] = [];
  soLines(o).forEach(l => { const b = String((l && l.brand) || '').trim(); if (b && !seen.includes(b)) seen.push(b); });
  return seen.slice(0, 2).join(' / ') + (seen.length > 2 ? ' +' + (seen.length - 2) : '');
}
export function ptInRange(when: unknown, d1: string, d2: string): boolean {
  if (!d1 && !d2) return true;
  const ms = ptDtMs(when);
  if (!ms) return false;
  if (d1 && ms < new Date(d1 + 'T00:00:00').getTime()) return false;
  if (d2 && ms > new Date(d2 + 'T23:59:59').getTime()) return false;
  return true;
}
export interface SoWork { cut: Map<string, number>; press: Map<string, number> }
export function soWork(cutRows: any[], lines: any[]): SoWork {
  const cut = new Map<string, number>(), press = new Map<string, number>();
  (cutRows || []).forEach(r => {
    if (!r || !r.orderNo) return;
    const k = obUC(r.orderNo) + '|' + obUC(r.sku);
    const net = (parseInt(r.pieces, 10) || 0) - (r.rejected === true ? (parseInt(r.rejPieces, 10) || 0) : 0);
    cut.set(k, (cut.get(k) || 0) + net);
  });
  (lines || []).forEach(l => press.set(obUC(l.orderNo) + '|' + obUC(l.sku), +l.pressed || 0));
  return { cut, press };
}
export function soSummary(o: any, w: SoWork, ob: any[]) {
  const by = new Map<string, any>();
  soLines(o).forEach(l => {
    const k = obUC(l.sku); if (!k) return;
    const cur = by.get(k) || { sku: k, qty: 0, lines: 0, delivery: l.deliveryDate, priority: l.priority, adjusted: 0 };
    cur.qty += parseInt(l.qty, 10) || 0;
    cur.lines++;
    if (l.previousQty != null) cur.adjusted++;
    by.set(k, cur);
  });
  const id = obUC(o._id);
  const inBook = new Set((ob || []).filter(r => r && obUC(r.orderNo) === id).map(r => obUC(r.sku)));
  const gs = [...by.values()].map(g => {
    const key = id + '|' + g.sku;
    g.cut = Math.min(g.qty, Math.max(0, w.cut.get(key) || 0));
    g.press = Math.min(g.qty, Math.max(0, w.press.get(key) || 0));
    g.inBook = inBook.has(g.sku);
    return g;
  }).sort((a, b) => a.sku.localeCompare(b.sku));
  const sum = (f: (g: any) => number) => gs.reduce((s, g) => s + f(g), 0);
  const qty = sum(g => g.qty), cut = sum(g => g.cut), press = sum(g => g.press);
  const missing = gs.filter(g => !g.inBook).length;
  return { groups: gs, skus: gs.length, lines: soLines(o).length, qty, cut, press, missing,
    cutPct: qty ? Math.round(cut / qty * 100) : 0, mfgPct: qty ? Math.round(press / qty * 100) : 0 };
}

/** renderSox's rows for these filters: { o, s } newest order date first. Pure: the same orders and work give the same rows. */
export function soRows(all: any[], f: SoFilters, w: SoWork, ob: any[], fns: { summary?: (o: any) => any } = {}) {
  const chOf = (o: any) => String((o && o.channel) || '').trim().toUpperCase();
  const base = f.ch ? all.filter(o => chOf(o) === f.ch) : all;
  const summary = fns.summary || ((o: any) => soSummary(o, w, ob));
  return base
    .filter(o => !f.st || soStatus(o) === f.st)
    .filter(o => !f.md || soShipMode(o) === f.md)
    .filter(o => !f.smo || o.saleMonth === f.smo)
    .filter(o => ptInRange(o && o.orderDate, f.d1, f.d2))
    .map(o => ({ o, s: summary(o) }))
    .filter(({ o, s }) => !f.q || [o._id, o.buyerName, o.buyerEmail, o.channel, soStatus(o), soBrandOf(o)].join(' ').toLowerCase().includes(f.q)
      || s.groups.some((g: any) => g.sku.toLowerCase().includes(f.q)))
    .sort((a, b) => String(b.o.orderDate || '').localeCompare(String(a.o.orderDate || ''))
      || String(b.o._id || '').localeCompare(String(a.o._id || '')));
}

/** The order as the table needs it, without its lines (one order carries 1,216): the brands stay as one line each so the
 *  page's soBrandOf answers the same. */
export function slimOrder(o: any) {
  const { lines: _l, ...rest } = o || {};
  const brands: string[] = [];
  soLines(o).forEach(l => { const b = String((l && l.brand) || '').trim(); if (b && !brands.includes(b)) brands.push(b); });
  return { ...rest, lines: brands.map(brand => ({ brand })) };
}

export interface SoDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  page: () => { path: string; sha?: string };
  storage?: Record<string, string>;
  maxAgeMs?: number;
  now?: () => number;
}

export class SalesOrdersService {
  private d: SoDeps;
  private app: { app: PageApp; key: string; sha: string } | null = null;
  private state: { orders: any[]; w: SoWork; ob: any[]; sums: WeakMap<object, any> } | null = null;
  private at = 0;
  private release = '';
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: SoDeps) { this.d = d; }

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
    const data: Record<string, unknown> = { ...this.d.cache.data };
    data.pt_baseData = mergeBase(data.pt_baseData, data.pt_baseDone);
    for (const s of SOURCES) s.put(p.app, data[s.path] ?? null);
    for (const s of CONSOLE_SOURCES) if (s.path in data) s.put(p.app, data[s.path] ?? null);
    const lines = p.app.call<any[]>('ordLines');
    if (!Array.isArray(lines)) throw new Error('the page code gave no order lines');
    const orders = ((p.app.get('SOX') || {}).rows || []) as any[];
    const ob = ((p.app.get('PTG') || {}).ob || []) as any[];
    const cutRows = ((p.app.get('PT') || {}).cut || []) as any[];
    // the page's own soWork when page-code exports it, else the copy (same lines)
    let w: SoWork;
    try { w = p.app.has('soWork') ? p.app.call<SoWork>('soWork') : soWork(cutRows, lines); }
    catch { w = soWork(cutRows, lines); }
    this.state = { orders: Array.isArray(orders) ? orders : [], w, ob, sums: new WeakMap() };   // summaries kept until the next refresh
    this.at = (this.d.now || Date.now)(); this.release = p.sha;
  }

  async current() {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.state || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.state) throw new Error('Sales orders are not ready yet: ' + (this.lastError || 'still reading'));
    return { ...this.state, at: this.at, release: this.release, stale: this.lastError };
  }

  /** One page of the Sales orders table. Never throws: { ok:false, error } in plain words. */
  async query(raw: unknown) {
    try {
      const chk = checkSoQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.current();
      const app = this.app?.app;
      const one = app && app.has('soSummary') ? (o: any) => app.call('soSummary', o, cur.w) : (o: any) => soSummary(o, cur.w, cur.ob);
      // an order's summary depends only on this refresh's data, so it is worked out once and kept (was ~1.5 s on every ask)
      const summary = (o: any) => {
        if (!o || typeof o !== 'object') return one(o);
        let s = cur.sums.get(o);
        if (!s) { s = one(o); cur.sums.set(o, s); }
        return s;
      };
      const rows = soRows(cur.orders, q.filters, cur.w, cur.ob, { summary });
      const page = rows.slice(q.offset, q.offset + q.limit).map(({ o, s }) => {
        const { groups: _g, ...sum } = s;
        return { o: slimOrder(o), s: sum };
      });
      // the screen's tiles over ALL filtered rows, so a paged answer still shows the right totals
      const missing = rows.reduce((n, x) => n + (soStatus(x.o) === 'approved' ? x.s.missing : 0), 0);
      const pieces = rows.reduce((n, x) => n + x.s.qty, 0);
      return { ok: true as const, release: cur.release.slice(0, 12), at: new Date(cur.at).toISOString(), stale: cur.stale || undefined,
        total: rows.length, all: cur.orders.length, tiles: { pieces, missing }, offset: q.offset, rows: page };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
