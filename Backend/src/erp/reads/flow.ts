/* PRODUCTION FLOW / PPC, ANSWERED BY THE SERVER (copy of the Order Console pattern, order-lines.ts). The screen reads the order
 * book and ~20 registers (several MB) and works out every line's state in the browser (flowRows → { r, s, recent }), then
 * keeps the lines of one bucket that pass its filters and sorts them (renderFlow). Here the server runs THE LIVE PAGE'S OWN
 * flowRows / flowInView / flowFiltPass / flowSrcOf / flowFacet / flowCounts / flowClothOrder over the registers it keeps in
 * memory and answers one page. Read only. Never throws from query(): a bad request or a failed read is said in plain words.
 *
 * WHAT IS NOT PURE (said, not hidden): the page also reads the Store stock (ensureStore), Printer Allocation (palLoad), the
 * printers' cloth copies (flowClothLoad) and the Greige Desk. Those are not register lists the cache keeps today; flowRows
 * reads only STORE.rows of them (a line waiting for cloth for a scrapped piece). Lines that depend on it may differ: that is
 * what the page's compare mode is for. The tables' HTML, buttons and dialogs stay in the browser. */

import { readFileSync, statSync } from 'node:fs';
import type { PageApp } from '../page-code.ts';
import { SOURCES, CONSOLE_SOURCES, mergeBase } from '../order-alerts.ts';
import type { RegistersCache } from '../registers-cache.ts';

type Put = { path: string; put: (app: PageApp, raw: any) => void };

/** The registers the flow lines are worked out from, beyond the order book's (flowLoad, flowFabLoad, fgiLoad). */
export const FLOW_OWN_SOURCES: Put[] = [
  { path: 'pt_flowDemand', put: (a, v) => a.set('FLOW', { dem: v || {} }) },
  { path: 'pt_accReserve', put: (a, v) => a.set('FLOW', { res: v || {} }) },
  { path: 'pt_flowChallans', put: (a, v) => a.set('FLOW', { ch: v || {} }) },
  { path: 'pt_flowTest', put: (a, v) => a.set('FLOW', { test: v || {} }) },
  { path: 'pt_flowPrintOrders', put: (a, v) => a.set('FLOW', { po: v || {} }) },
  { path: 'pt_flowFgSend', put: (a, v) => a.set('FLOW', { fg: v || {} }) },
  { path: 'pt_fabInvLedger', put: (a, v) => a.set('FAB' as any, { rows: a.list(v) }) },
];
/** Every register path this read needs in the cache. */
export const flowSources: string[] = [...new Set([...SOURCES, ...CONSOLE_SOURCES, ...FLOW_OWN_SOURCES].map(s => s.path).concat('pt_baseDone'))];

/* ---- the page's own code, with the flow functions reachable (page-code.ts exports the Order Console's only; it is shared,
 * so the same cut-and-evaluate is done here with a wider list) ---- */
const START = '/* ================= PRODUCTION TRACKER';
const END = '/* ================= SHOPIFY ORDERS & ADJUSTMENTS';
function stub(): any {
  const fn: any = function () { return stub(); };
  return new Proxy(fn, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : k === 'length' ? 0 : k === Symbol.iterator ? function* () {} : stub()),
    set: () => true, has: () => true, apply: () => stub(), construct: () => stub(),
  });
}
const EXPORTS = ['ordLines', 'ptList', 'mdbYnFix', 'flowRows', 'flowInView', 'flowFiltPass', 'flowSrcOf', 'flowFacet', 'flowCounts',
  'flowClothOrder', 'flowTestOnly', 'flowTestsOn', 'flowEmbSplit', 'flowDropTests', 'flowDropReal',
  'p1Board', 'p1DoneRead',                                // the PPC board (ppc-one.js)
  // 9 Dec: the Job Work issue's own checks (erp/job-work-page.ts): the order cap, the master row, the zipper and ruffle stock
  'cutGuard', 'cutBelowIssued', 'flowPlanQcDirect',          // 9 Dec step 2b: the cutting entry's own checks
  'obOrderedQty', 'obCutQty', 'flowRejOf', 'obIssueOfOrder', 'obIssueOfCut', 'obPressQty', 'stPrinterSku', 'qcScrapOrderOf',   // step 2c
  'soGuessOf',                                               // step 2d: what a new online SKU probably is
  'fgiOf', 'fgiOutOrders', 'fgiHoldCap', 'shpHoldOn',        // step 2g: the packing list's order lines (page: packOrderLines)
  'fsBuiltSkus',                                           // step 2f: the fabric SKUs the catalogue builds from the master database
  'bdGuard', 'cutSkuOf', 'ptZipCheck', 'mdbZipQty', 'accListNow', 'ptRuffleOf', 'ptIsRuffle', 'mdbOf',
  // 9 Dec: the Finished Goods entry's order checks (erp/fg-entry-page.ts)
  'fgiRecvOrderCheck', 'fgiOutOrderCheck', 'fgiOutTxt', 'fgaIssueRefusal', 'fgaOn',
  // 9 Dec: the FBA lists' own limits (erp/fba-list-page.ts)
  'shpHoldKey', 'fgiOf', 'fapRecent', 'fgiFbaAgeWhy', 'fgaBook', 'fblCapWhy', 'fblShare', 'fgiReleasePlan', 'fgiHoldRefusal', 'fgiHoldNode',
  'fgiReleaseReturned', 'fblStockWhy', 'fblListingShipWhy', 'fgiOutAlloc', 'fblReleaseSplit', 'lstParse'];
const FILE_MARK = '/* ============================== FILE: ';
const EXTRA_FILES = ['src/app/core/ppc-one.js'];
const STATES = ['PTG', 'PT', 'QC', 'SOX', 'MDBX', 'FLOW', 'ORD', 'FGI', 'VO', 'ODR', 'ORD_IX', 'FAB', 'STORE', 'FLOW_C', 'FLOW_TC',
  'FLOW_REAL', 'FLOW_BUCKETS', 'PTE', 'ST_ACC', 'FGA_SALES', 'LST'];

export function loadFlowPage(htmlPath: string, storage: Record<string, string> = {}): PageApp {
  const html = readFileSync(htmlPath, 'utf8').replace(/\r\n/g, '\n');
  const mod = (html.match(/<script type="module">([\s\S]*?)<\/script>/) || [])[1];
  if (!mod) throw new Error('flow read: the page has no module script');
  const a = mod.indexOf(START), b = mod.indexOf(END);
  if (a < 0) throw new Error('flow read: the production block marker moved');
  let block = b > a ? mod.slice(a, b) : mod.slice(a);
  /* PPC ONE (3 Dec): the PPC board people see today (ppc-one.js, p1Board) is drawn from these same flow lines but sits further
   * down the page, outside the production block. Its own file is cut out by the assembler's file marker and added after. */
  for (const f of EXTRA_FILES) {
    const at = mod.indexOf(FILE_MARK + f + ' ');
    if (at < 0) continue;                                   // an older release without it: its read then says so
    const next = mod.indexOf(FILE_MARK, at + 1);
    if (at >= a && (b < 0 || at < b)) continue;             // already inside the block
    block += '\n' + (next > at ? mod.slice(at, next) : mod.slice(at));
  }
  const real: Record<string, unknown> = {
    console, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    localStorage: { getItem: (k: string) => (k in storage ? storage[k] : null), setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetch: async () => { throw new Error('flow read: no network from the server copy of the page'); },
    dToday: () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10), AUDIT_OFF: true, ME: { email: 'server@rone', admin: true },
    prompt: () => null, confirm: () => false, alert: () => {},
    /* the page asks "is this the test website?" with window.__TEST_ERP; a stub would answer yes to everything. The server copy is
     * never the test site, so that one name is nothing and every other name stays a harmless stub. */
    window: new Proxy({}, { get: (_t, k) => (k === '__TEST_ERP' ? undefined : stub()), set: () => true, has: () => true }),
    // the page's own helpers from core/setup.js (outside the loaded block), exactly as written there; used while working rows out
    // the page's date helpers (core/setup.js), as written there; the FBA repeat rule counts back 7 days with dAdd
    dAdd: (ds: string, n: number) => { const d = new Date(ds + 'T00:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); },
    dDiff: (a: string, b: string) => Math.round((new Date(b + 'T00:00:00').getTime() - new Date(a + 'T00:00:00').getTime()) / 86400000),
    dTodayIndia: () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10),
    nf: (v: unknown) => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US')),
    esc: (s: unknown) => String(s == null ? '' : s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' } as Record<string, string>)[c]),
  };
  const stubbed = new Set<string>(['document', 'window', 'navigator', 'location', 'history', 'auth', 'db', '$']);
  const G = new Proxy({}, {
    has: (_t, k) => typeof k === 'string' && (k in real || stubbed.has(k)),
    get: (_t, k) => (typeof k !== 'string' ? undefined : k in real ? real[k] : stub()),
    set: (_t, k, v) => { real[k as string] = v; return true; },
  });
  const ret = '{' + EXPORTS.map(n => `${n}: typeof ${n} === 'function' ? ${n} : undefined`).join(', ')
    + ', __get: n => ({' + STATES.map(n => `${n}: () => (typeof ${n} === 'undefined' ? undefined : ${n})`).join(', ') + '}[n] || (() => undefined))()'
    + ', __set: (n, v) => { ' + STATES.map(n => `if (n === '${n}' && typeof ${n} !== 'undefined') try { ${n} = v; } catch (e) {}`).join(' ') + ' } }';
  // eslint-disable-next-line no-new-func
  const run = new Function('G', `with (G) {\n${block}\n;return ${ret};\n}`);
  let app: any;
  for (let tries = 0; ; tries++) {
    try { app = run(G); break; } catch (e: any) {
      const m = /^(\w+) is not defined$/.exec(String(e?.message || ''));
      if (!m || tries > 200) throw e;
      stubbed.add(m[1]);
    }
  }
  for (const n of ['ordLines', 'ptList', 'flowRows', 'flowInView']) if (typeof app[n] !== 'function') throw new Error(`flow read: ${n} is not in the page`);
  return {
    set(name: string, patch: object) { app.__set(name, Object.assign({}, app.__get(name) || {}, patch)); app.__set('ORD_IX', {}); },
    get(name: string) { return app.__get(name); },
    has(fn: string) { return typeof app[fn] === 'function'; },
    call(fn: string, ...args: unknown[]) { if (typeof app[fn] !== 'function') throw new Error(`flow read: ${fn} is not in the page`); return app[fn](...args); },
    list(raw: unknown) { return app.ptList(raw); },
  } as PageApp;
}

/* ---- the query ---- */
export const FLOW_MAX_LIMIT = 600;
const FILTER_KEYS = ['src', 'po', 'art', 'sub', 'col', 'size', 'fab', 'prn', 'age'] as const;
export interface FlowQuery { view: string; q: string; filters: Record<string, string>; testOnly: boolean | null; offset: number; limit: number }

export function checkFlowQuery(x: any): { q: FlowQuery } | { error: string } {
  if (x != null && typeof x !== 'object') return { error: 'The request must be an object.' };
  const view = String(x?.view ?? 'ppc');
  if (!/^[a-z]{1,20}$/.test(view)) return { error: 'Unknown bucket (view).' };
  const q = String(x?.q ?? '');
  if (q.length > 200) return { error: 'The search is too long.' };
  const f = (x && typeof x.filters === 'object' && x.filters) || {};
  const filters: Record<string, string> = {};
  for (const k of FILTER_KEYS) {
    const v = f[k] == null ? '' : String(f[k]);
    if (v.length > 200) return { error: `The ${k} filter is too long.` };
    filters[k] = v;
  }
  if (filters.age && !/^\d{1,4}$/.test(filters.age)) return { error: 'age must be a whole number of days.' };
  const offset = Number(x?.offset ?? 0), limit = Number(x?.limit ?? FLOW_MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > FLOW_MAX_LIMIT) return { error: `limit must be 1 to ${FLOW_MAX_LIMIT}.` };
  const testOnly = x?.testOnly == null ? null : !!x.testOnly;
  return { q: { view, q: q.trim().toLowerCase(), filters, testOnly, offset, limit } };
}

/** renderFlow's own selection, with the page's functions: the lines that pass, the bucket counts, the bucket's lines sorted. */
export function flowSelect(app: PageApp, all: any[], q: FlowQuery) {
  const only = q.testOnly != null ? q.testOnly : (app.has('flowTestOnly') ? !!app.call('flowTestOnly') : false);
  const ff = q.filters, src = ff.src;
  const facet = (x: any) => app.call<any>('flowFacet', x) || {};
  const pass = (x: any) => (!only || x.r.__t) && (!src || app.call('flowSrcOf', x) === src) && app.call('flowFiltPass', x, ff)
    && (!q.q || [x.r.orderNo, x.r.sku, x.r.color, x.r.size, x.r.articleSubtype, x.r.articleType, x.r.shopOrderNo, facet(x).fab, facet(x).prn]
      .join(' ').toLowerCase().includes(q.q));
  const shown = all.filter(pass);
  const counts = app.has('flowCounts') ? app.call<Record<string, number>>('flowCounts', shown) : {};
  const rows = q.view === 'new' ? shown.filter(x => x.recent) : shown.filter(x => app.call('flowInView', q.view, x.s));
  rows.sort((a, b) => (q.view === 'drfd' && app.has('flowClothOrder') ? app.call<number>('flowClothOrder', a.r, b.r)
    : String(a.r.orderDate || '').localeCompare(String(b.r.orderDate || '')) || String(a.r.orderNo).localeCompare(String(b.r.orderNo))));
  return { counts, rows };
}

export interface FlowDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  page: () => { path: string; sha?: string };
  storage?: Record<string, string>;
  maxAgeMs?: number;
  now?: () => number;
  /** tests: a ready page instead of loading the built one */
  load?: (path: string, storage: Record<string, string>) => PageApp;
}

export class FlowReadService {
  private d: FlowDeps;
  private app: { app: PageApp; key: string; sha: string } | null = null;
  private rows: any[] | null = null;
  private at = 0;
  private release = '';
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: FlowDeps) { this.d = d; }

  private pageNow() {
    const src = this.d.page();
    let key = src.path;
    try { key += '|' + statSync(src.path).mtimeMs; } catch { /* a test page */ }
    if (!this.app || this.app.key !== key) {
      const load = this.d.load || loadFlowPage;
      this.app = { app: load(src.path, this.d.storage || {}), key, sha: src.sha || '' };
    }
    return this.app;
  }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    const p = this.pageNow(), app = p.app;
    const data: Record<string, unknown> = { ...this.d.cache.data };
    data.pt_baseData = mergeBase(data.pt_baseData, data.pt_baseDone);
    for (const s of SOURCES) s.put(app, data[s.path] ?? null);
    for (const s of CONSOLE_SOURCES) if (s.path in data) s.put(app, data[s.path] ?? null);
    for (const s of FLOW_OWN_SOURCES) s.put(app, data[s.path] ?? null);
    // as flowLoad does after reading
    if (app.has('flowEmbSplit')) app.call('flowEmbSplit');
    if (app.has('flowTestsOn') && !app.call('flowTestsOn') && app.has('flowDropTests')) app.call('flowDropTests');
    if (app.get('FLOW_REAL') === false && app.has('flowDropReal')) app.call('flowDropReal');
    app.set('FLOW_C' as any, { rows: null });
    const rows = app.call<any[]>('flowRows');
    if (!Array.isArray(rows)) throw new Error('the page code gave no flow lines');
    this.rows = rows; this.at = (this.d.now || Date.now)(); this.release = p.sha;
  }

  async current() {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.rows || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.rows) throw new Error('The production flow is not ready yet: ' + (this.lastError || 'still reading'));
    return { rows: this.rows, at: this.at, release: this.release, stale: this.lastError };
  }

  /** One page of the chosen bucket's lines, as renderFlow picks and orders them. Never throws. */
  async query(raw: unknown) {
    const chk = checkFlowQuery(raw);
    if ('error' in chk) return { ok: false as const, error: chk.error };
    try {
      const cur = await this.current();
      const app = this.app!.app;
      const { counts, rows } = flowSelect(app, cur.rows, chk.q);
      return { ok: true as const, release: cur.release.slice(0, 12), at: new Date(cur.at).toISOString(), stale: cur.stale || undefined,
        view: chk.q.view, counts, total: rows.length, offset: chk.q.offset,
        rows: rows.slice(chk.q.offset, chk.q.offset + chk.q.limit).map(x => ({ r: x.r, s: x.s, recent: !!x.recent })) };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
