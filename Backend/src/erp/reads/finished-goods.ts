/* FINISHED GOODS (India Store) STOCK LIST, ANSWERED BY THE SERVER (3 Dec). Copies order-lines.ts: the server keeps the registers
 * (registers-cache), loads the LIVE page's own code (page-code.ts) and works the stock out with the page's own fgiStock(),
 * fgiStatus(), mdbOf(), lstOf() and fgiMatches(). It answers one page of rows (max 600) instead of the master database download.
 * Read only. Never throws from query(): a problem is { ok: false, error } in plain words.
 *
 * What is NOT pure on the page and so not here: the "shared stock" list (switch storeAlloc, fg-store-alloc.js: fgaWithDispatched /
 * fgaListRows read the FBA lists and sales), the Shopify-held column (shpHold), ticks, buttons, the other views (ledger, pending,
 * alerts, corrections). The page asks the server only for the plain stock list (switch storeAlloc off).
 *
 * The map/filter/sort below is the body of fgiRenderStock (finished-goods.js), which reads its filters from the DOM and so cannot
 * be called; every figure in it comes from the page's functions. Keep the two in step (the page's compare mode shows a drift). */

import { statSync } from 'node:fs';
import { loadPage, type PageApp } from '../page-code.ts';
import { SOURCES } from '../order-alerts.ts';
import type { RegistersCache } from '../registers-cache.ts';

export const MAX_LIMIT = 600;          // the page draws 600 at a time
const PAGE_FNS = ['fgiStock', 'fgiStatus', 'mdbOf', 'fgiMatches'] as const;

const masterPut = SOURCES.find(s => s.path === 'pt_masterDB')!.put;
/** The registers this screen's stock list reads (what the parent adds to the registers cache). */
export const finishedGoodsSources: { path: string; put: (app: PageApp, raw: any) => void }[] = [
  { path: 'pt_fgiLedger', put: (a, v) => a.set('FGI', { rows: a.list(v) }) },
  { path: 'pt_fgiSettings', put: (a, v) => a.set('FGI', { set: v && typeof v === 'object' ? v : {} }) },
  { path: 'pt_masterDB', put: masterPut },
  /* the Amazon listing column/filter: LST is set only when page-code knows the LST state and lstParse (see the report) */
  { path: 'pt_amzListings', put: (a, v) => { if (a.has('lstParse')) a.set('LST' as any, { map: a.call('lstParse', v) }); } },
];

export interface FgFilters { zero?: boolean; brand?: string; stat?: string; tag?: string; amz?: string; q?: string }
const STAT_OK = new Set(['', 'ok', 'low', 'out']);
const AMZ_OK = new Set(['', 'listed', 'inactive', 'not', 'unknown']);

export function checkFgQuery(x: any): { q: { f: Required<FgFilters>; offset: number; limit: number } } | { error: string } {
  if (x != null && typeof x !== 'object') return { error: 'The question must be an object.' };
  const src = (x && typeof x.filters === 'object' && x.filters) || {};
  const s = (k: string) => (src[k] == null ? '' : String(src[k]));
  for (const k of ['brand', 'stat', 'tag', 'amz', 'q']) if (s(k).length > 200) return { error: `The ${k} filter is too long.` };
  const f = { zero: src.zero === true || src.zero === '1' || src.zero === 'true', brand: s('brand'), stat: s('stat'), tag: s('tag'),
    amz: s('amz'), q: s('q').trim().toLowerCase() };
  if (!STAT_OK.has(f.stat)) return { error: 'Unknown status filter (ok, low or out).' };
  if (!AMZ_OK.has(f.amz)) return { error: 'Unknown Amazon filter.' };
  const offset = Number(x?.offset ?? 0), limit = Number(x?.limit ?? MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { f, offset, limit } };
}

/** fgiRenderStock's list (switch storeAlloc off), with the page's own functions. Also the brand dropdown, as the page fills it. */
export function stockRows(app: PageApp, f: Required<FgFilters>): { rows: any[]; brands: string[] } {
  const stock: Map<string, any> = app.call('fgiStock');
  const set: Record<string, any> = (app.get('FGI') || {}).set || {};
  const lst = (sku: string) => (app.has('lstOf') ? app.call<{ st: string }>('lstOf', sku) : { st: 'unknown' });
  const master = (sku: string) => app.call<any>('mdbOf', sku) || {};
  const rows = [...stock.values()].map(b => {
    const m = master(b.sku);
    const st = app.call('fgiStatus', b.sku, b.current);
    const s = set[b.sku] || {};
    const price = parseFloat(m.inventoryValuationPrice);
    return Object.assign({
      brand: String(m.brand || '').trim(), articleType: m.articleType || '', subtype: m.subtype || '',
      color: m.color || '', size: m.size || '', status: st, remark: s.remark || '',
      reorder: s.reorder == null ? '' : s.reorder,
      price: isFinite(price) ? price : null, value: isFinite(price) ? b.current * price : null,
    }, b, { amazon: lst(b.sku).st });
  })
    .filter(r => !f.zero || r.current !== 0 || r.pending > 0)
    .filter(r => !f.brand || r.brand === f.brand)
    .filter(r => !f.stat || r.status.txt === f.stat)
    .filter(r => !f.tag || (f.tag === '_none' ? !r.remark : r.remark === f.tag))
    .filter(r => !f.amz || r.amazon === f.amz)
    .filter(r => !f.q || app.call('fgiMatches', r, f.q))
    .sort((a, b) => b.current - a.current || a.sku.localeCompare(b.sku));
  const brands = [...new Set([...stock.values()].map(b => String(master(b.sku).brand || '').trim()).filter(Boolean))].sort();
  return { rows, brands };
}

export interface FgDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  page: () => { path: string; sha?: string };
  storage?: Record<string, string>;
  maxAgeMs?: number;
  now?: () => number;
}

export class FinishedGoodsService {
  private d: FgDeps;
  private app: { app: PageApp; key: string; sha: string } | null = null;
  private ready = false;
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: FgDeps) { this.d = d; }

  private pageNow() {
    const src = this.d.page();
    const key = src.path + '|' + statSync(src.path).mtimeMs;
    if (!this.app || this.app.key !== key) {
      const app = loadPage(src.path, { storage: this.d.storage || {} });
      const missing = PAGE_FNS.filter(n => !app.has(n));
      if (missing.length) throw new Error(`the page code does not give the server ${missing.join(', ')} (page-code.ts EXPORTS)`);
      this.app = { app, key, sha: src.sha || '' };
    }
    return this.app;
  }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    const p = this.pageNow();
    const data: Record<string, unknown> = this.d.cache.data;
    for (const s of finishedGoodsSources) s.put(p.app, data[s.path] ?? null);
    this.ready = true; this.at = (this.d.now || Date.now)();
  }

  private async current() {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.ready || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.ready || !this.app) throw new Error('Finished goods are not ready yet: ' + (this.lastError || 'still reading'));
    return { app: this.app.app, at: this.at, release: this.app.sha, stale: this.lastError };
  }

  /** One page of the stock list. Never throws. */
  async query(raw: unknown) {
    try {
      const chk = checkFgQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.current();
      if (q.f.amz && !(cur.app.get('LST' as any) || {}).map) return { ok: false as const, error: 'The Amazon filter is not available from the server yet.' };
      const { rows, brands } = stockRows(cur.app, q.f);
      return { ok: true as const, release: cur.release.slice(0, 12), at: new Date(cur.at).toISOString(), stale: cur.stale || undefined,
        total: rows.length, offset: q.offset, brands, rows: rows.slice(q.offset, q.offset + q.limit) };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
