/* THE PPC BOARD, ANSWERED BY THE SERVER (3 Dec). The "PPC · Production flow" menu now opens PPC One (ppc-one.js): one line per
 * lot, where its pieces are (At RFD store … To hand to shipping), the stage tiles, Pending / Late / Stuck / Complete. The page
 * reads the order book and ~25 registers and works that out in the browser (p1Board). Here the server runs THE LIVE PAGE'S OWN
 * p1Board over the registers it keeps in memory, filters it the way p1DrawInv does, and answers one page of lots with the tiles.
 * Read only. Never throws from query(): a bad request or a failed read is said in plain words.
 *
 * Vendor orders (VO) are read here too: the page reads them right behind the board and draws again with them.
 * The tables' HTML, buttons, history card and dialogs stay in the browser. */

import { statSync } from 'node:fs';
import type { PageApp } from '../page-code.ts';
import { SOURCES, CONSOLE_SOURCES, mergeBase } from '../order-alerts.ts';
import type { RegistersCache } from '../registers-cache.ts';
import { loadFlowPage, FLOW_OWN_SOURCES, flowSources } from './flow.ts';
import { finishedGoodsSources } from './finished-goods.ts';
import { qualityControlSources } from './quality-control.ts';

/** VENDOR ORDERS (3 Dec): the page reads them right behind the board (flowEnsureData → ensureVo) and draws again; the board's
 *  "At printer" uses what each printer has entered as sent. Without them 2 of 1,368 lots differed. Flattened as ensureVo does. */
export const VO_SOURCES: { path: string; put: (app: PageApp, raw: any) => void }[] = [
  { path: 'pt_vendorOrders', put: (a, v) => {
    const rows: any[] = [];
    Object.entries(v && typeof v === 'object' ? v : {}).forEach(([code, orders]) => Object.values((orders as object) || {})
      .forEach((o: any) => { if (o) rows.push(Object.assign({ vendorCode: code }, o)); }));
    a.set('VO', { rows, err: '' });
  } },
  { path: 'pt_vendorMap', put: (a, v) => a.set('VO', { map: v && typeof v === 'object' ? v : {} }) },
];
/** Every register path this read needs in the cache. */
export const ppcSources: string[] = [...new Set([...flowSources, ...finishedGoodsSources.map(s => s.path), ...qualityControlSources.map(s => s.path),
  ...VO_SOURCES.map(s => s.path)])];

export const PPC_MAX_LIMIT = 600;
const STAGES = ['plan', 'rfd', 'prn', 'cut', 'iss', 'kar', 'qc', 'alt', 'rdy', 'ship'] as const;
const TABS = new Set(['', 'late', 'stuck', 'done']);
const DUES = new Set(['', 'over', 'week', '2w', 'none']);
const STUCK = 7;   // P1_STUCK

export interface PpcQuery { q: string; ch: string; prn: string; kar: string; due: string; tab: string; stage: string; offset: number; limit: number }

export function checkPpcQuery(x: any): { q: PpcQuery } | { error: string } {
  if (x != null && typeof x !== 'object') return { error: 'The request must be an object.' };
  const s = (k: string, max: number) => { const v = x?.[k] == null ? '' : String(x[k]); return v.length > max ? null : v; };
  const q = s('q', 200), ch = s('ch', 40), prn = s('prn', 120), kar = s('kar', 120), due = s('due', 10), tab = s('tab', 10), stage = s('stage', 10);
  if (q == null || ch == null || prn == null || kar == null || due == null || tab == null || stage == null) return { error: 'A filter is too long.' };
  if (!TABS.has(tab)) return { error: 'tab must be pending (empty), late, stuck or done.' };
  if (!DUES.has(due)) return { error: 'Unknown due filter.' };
  if (stage && !(STAGES as readonly string[]).includes(stage)) return { error: 'Unknown stage.' };
  const offset = Number(x?.offset ?? 0), limit = Number(x?.limit ?? PPC_MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > PPC_MAX_LIMIT) return { error: `limit must be 1 to ${PPC_MAX_LIMIT}.` };
  return { q: { q: q.trim().toUpperCase(), ch, prn, kar, due, tab, stage, offset, limit } };
}

const localDay = (ms: number) => { const d = new Date(ms + 5.5 * 3600_000); return d.toISOString().slice(0, 10); };   // India, as p1Local on a phone there
const waiting = (r: any, k: string) => !!(r.stg && r.stg[k] && (r.stg[k].w > 0 || r.stg[k].m > 0));
const urgent = (r: any) => r.over > 0 || r.stuck > STUCK;
/** p1PendingOrder */
function pendingOrder(a: any, b: any) {
  const ua = urgent(a), ub = urgent(b);
  if (ua !== ub) return ua ? -1 : 1;
  if (ua) return b.over - a.over || b.stuck - a.stuck;
  return Number(!!a.lot) - Number(!!b.lot) || String(a.lot ? a.lot.id : '').localeCompare(String(b.lot ? b.lot.id : '')) || a.sku.localeCompare(b.sku);
}

/** p1DrawInv's own selection: the lots that pass the filters, the tab's lots sorted, the stage tiles and the tab counts. */
export function ppcSelect(all: any[], done: any[], q: PpcQuery, now: number) {
  const today = localDay(now), wk = (n: number) => localDay(now + n * 864e5);
  const keep = (r: any) => (!q.q || String(r.find || '').includes(q.q)) && (!q.ch || (r.chans || []).includes(q.ch))
    && (!q.prn || (r.printers || []).includes(q.prn)) && (!q.kar || (r.kars || []).includes(q.kar))
    && (!q.due || (q.due === 'over' ? r.over > 0 : q.due === 'none' ? !r.due : !!r.due && r.due >= today && r.due <= wk(q.due === 'week' ? 7 : 15)));
  const base = all.filter(keep), late = base.filter(r => r.over > 0), stuck = base.filter(r => r.stuck > STUCK);
  const tabRows = q.tab === 'late' ? late : q.tab === 'stuck' ? stuck : base;
  const rows = q.tab === 'done' ? [] : tabRows.filter(r => !q.stage || waiting(r, q.stage))
    .sort((a, b) => q.tab === 'late' ? b.over - a.over : q.tab === 'stuck' ? b.stuck - a.stuck : pendingOrder(a, b));
  const doneRows = done.filter(r => (!q.q || (r.sku + ' ' + (r.lot ? r.lot.no : '') + ' ' + [...(r.orders || [])].join(' ')).toUpperCase().includes(q.q))
    && (!q.ch || (r.chans instanceof Set ? r.chans.has(q.ch) : (r.chans || []).includes(q.ch))) && (!q.prn || r.printer === q.prn));
  const tiles: Record<string, { pcs: number; m: number; lots: number; late: number }> = {};
  for (const k of STAGES) {
    const ls = tabRows.filter(r => waiting(r, k));
    tiles[k] = { pcs: ls.reduce((s, r) => s + r.stg[k].w, 0), m: ls.reduce((s, r) => s + r.stg[k].m, 0), lots: ls.length, late: ls.filter(r => r.over > 0).length };
  }
  return { rows, doneRows, tiles, tabs: { pending: base.length, late: late.length, stuck: stuck.length, done: doneRows.length } };
}

/** A lot as the list needs it: no order lines or page objects, only what the row draws. */
export function slimLot(r: any) {
  const stg: Record<string, unknown> = {}, D: Record<string, unknown> = {};
  for (const k of STAGES) { if (r.stg && r.stg[k]) stg[k] = r.stg[k]; if (r.D && r.D[k]) D[k] = r.D[k]; }
  return { gk: r.gk, lot: r.lot ? { id: r.lot.id, no: r.lot.no, mon: r.lot.mon, month: r.lot.month, end: r.lot.end } : null,
    sku: r.sku, what: r.what, ordered: r.ordered, notPlanned: r.notPlanned, isNew: !!r.isNew, orders: [...(r.orders || [])],
    lines: (r.lines || []).length, stg, D, at: r.at || '', due: r.due || '', over: r.over || 0, stuck: r.stuck || 0,
    chans: r.chans || [], printers: r.printers || [], kars: r.kars || [] };
}
export const slimDone = (r: any) => ({ gk: r.gk, lot: r.lot ? { id: r.lot.id, no: r.lot.no } : null, sku: r.sku, what: r.what, ordered: r.ordered,
  orders: [...(r.orders || [])], day: r.day || '', printer: r.printer || '', chans: [...(r.chans || [])] });

export interface PpcDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  page: () => { path: string; sha?: string };
  storage?: Record<string, string>;
  maxAgeMs?: number;
  now?: () => number;
  load?: (path: string, storage: Record<string, string>) => PageApp;
}

export class PpcBoardService {
  private d: PpcDeps;
  private app: { app: PageApp; key: string; sha: string } | null = null;
  private state: { all: any[]; done: any[] } | null = null;
  private at = 0;
  private release = '';
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: PpcDeps) { this.d = d; }

  private pageNow() {
    const src = this.d.page();
    let key = src.path;
    try { key += '|' + statSync(src.path).mtimeMs; } catch { /* a test page */ }
    if (!this.app || this.app.key !== key) this.app = { app: (this.d.load || loadFlowPage)(src.path, this.d.storage || {}), key, sha: src.sha || '' };
    return this.app;
  }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    const p = this.pageNow(), app = p.app;
    if (!app.has('p1Board')) throw new Error('this release of the page has no PPC board (p1Board)');
    const data: Record<string, unknown> = { ...this.d.cache.data };
    data.pt_baseData = mergeBase(data.pt_baseData, data.pt_baseDone);
    for (const s of SOURCES) s.put(app, data[s.path] ?? null);
    for (const s of CONSOLE_SOURCES) if (s.path in data) s.put(app, data[s.path] ?? null);
    for (const s of FLOW_OWN_SOURCES) s.put(app, data[s.path] ?? null);
    for (const s of finishedGoodsSources) s.put(app, data[s.path] ?? null);
    for (const s of qualityControlSources) if (s.path !== 'pt_baseData') s.put(app, data[s.path] ?? null);
    for (const s of VO_SOURCES) s.put(app, data[s.path] ?? null);
    // as flowLoad does after reading
    if (app.has('flowEmbSplit')) app.call('flowEmbSplit');
    if (app.has('flowTestsOn') && !app.call('flowTestsOn') && app.has('flowDropTests')) app.call('flowDropTests');
    if (app.get('FLOW_REAL') === false && app.has('flowDropReal')) app.call('flowDropReal');
    app.set('FLOW_C' as any, { rows: null });
    const all = app.call<any[]>('p1Board');
    if (!Array.isArray(all)) throw new Error('the page code gave no PPC lots');
    const done = app.has('p1DoneRead') ? app.call<any[]>('p1DoneRead') : [];
    this.state = { all, done: Array.isArray(done) ? done : [] };
    this.at = (this.d.now || Date.now)(); this.release = p.sha;
  }

  async current() {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.state || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.state) throw new Error('The PPC board is not ready yet: ' + (this.lastError || 'still reading'));
    return { ...this.state, at: this.at, release: this.release, stale: this.lastError };
  }

  /** One page of the board's lots, as p1DrawInv picks and orders them, with the tiles and tab counts. Never throws. */
  async query(raw: unknown) {
    const chk = checkPpcQuery(raw);
    if ('error' in chk) return { ok: false as const, error: chk.error };
    try {
      const cur = await this.current();
      const q = chk.q, sel = ppcSelect(cur.all, cur.done, q, (this.d.now || Date.now)());
      const list = q.tab === 'done' ? sel.doneRows.map(slimDone) : sel.rows.map(slimLot);
      return { ok: true as const, release: cur.release.slice(0, 12), at: new Date(cur.at).toISOString(), stale: cur.stale || undefined,
        tiles: sel.tiles, tabs: sel.tabs, total: list.length, offset: q.offset, rows: list.slice(q.offset, q.offset + q.limit) };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
