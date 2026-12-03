/* THE ERP PAGE'S OWN CODE, RUN ON THE SERVER (30 Nov). Not a copy of its rules: the production block is cut out of the built page
 * (Replenish-App/public/index.html) and evaluated here, the way the ERP's own tests do (tests/prod-test.js), so the server's
 * figures are the screen's figures, and a rule changed in the ERP changes here too.
 *
 * Anything the block mentions that a browser would have (the DOM, storage, Firebase, network) answers with a harmless stand-in:
 * every read gives "nothing", every call does nothing. The block never writes anywhere from here: fetch refuses. */

import { readFileSync } from 'node:fs';

const START = '/* ================= PRODUCTION TRACKER';
const END = '/* ================= SHOPIFY ORDERS & ADJUSTMENTS';

/** A thing that can be called, read, set and walked without ever failing: what a missing browser object turns into. */
function stub(): any {
  const fn: any = function () { return stub(); };
  return new Proxy(fn, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : k === 'length' ? 0 : k === Symbol.iterator ? function* () {} : stub()),
    set: () => true,
    has: () => true,
    apply: () => stub(),
    construct: () => stub(),
  });
}

export interface PageSettings {
  /** localStorage the page would read (per-device switches). Unknown keys read as not set. */
  storage?: Record<string, string>;
  /** "today" as the page sees it (YYYY-MM-DD, India). */
  today?: () => string;
}

export interface PageApp {
  set(name: 'PTG' | 'PT' | 'QC' | 'SOX' | 'MDBX' | 'FLOW' | 'ORD' | 'FGI' | 'VO' | 'ODR', patch: object): void;
  /** true when the page has this function (an older release may not) */
  has(fn: string): boolean;
  get(name: string): any;
  call<T = any>(fn: string, ...args: unknown[]): T;
  /** ptList as the page writes it: a stored list (object keyed by id) → the page's array */
  list(raw: unknown): any[];
}

const EXPORTS = ['ordLines', 'ordDueIndex', 'ptList', 'oalEntry', 'oalKey', 'mdbYnFix', 'shpInsertProduct', 'ordApply', 'ordSrcOf', 'ordBrandOf',
  // the Order Console's own columns and tiles (Phase C)
  'ordQcOf', 'ordFgAt', 'ordVendorShown', 'ordQtyAdj', 'ordQtyUnseen', 'odrPendingOf', 'odrId', 'ordOrphans', 'spOf',
  // 3 Dec — the fast screen reads (erp/reads/*): each name is undefined in an older release, and its read then says so
  'fgiStock', 'fgiStatus', 'mdbOf', 'fgiMatches', 'lstParse', 'lstOf',    // finished goods
  'qcInboxStatuses',                                                       // quality control
  'resRows', 'resWho',                                                     // reserve
  'soWork', 'soSummary'];                                                  // sales orders
const STATES = ['PTG', 'PT', 'QC', 'SOX', 'MDBX', 'FLOW', 'ORD', 'FGI', 'VO', 'ODR', 'ORD_IX', 'ORD_KPI_FIELDS', 'LST'];

export function loadPage(htmlPath: string, s: PageSettings = {}): PageApp {
  const html = readFileSync(htmlPath, 'utf8').replace(/\r\n/g, '\n');
  const mod = (html.match(/<script type="module">([\s\S]*?)<\/script>/) || [])[1];
  if (!mod) throw new Error('page-code: the page has no module script');
  const a = mod.indexOf(START), b = mod.indexOf(END);
  if (a < 0) throw new Error('page-code: the production block marker moved');
  const block = b > a ? mod.slice(a, b) : mod.slice(a);

  const store = s.storage || {};
  const today = s.today || (() => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10));
  const real: Record<string, unknown> = {
    console, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    localStorage: { getItem: (k: string) => (k in store ? store[k] : null), setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetch: async () => { throw new Error('page-code: no network from the server copy of the page'); },
    dToday: today, AUDIT_OFF: true, ME: { email: 'server@rone' },
    prompt: () => null, confirm: () => false, alert: () => {},
    // the page's own helpers from core/setup.js (outside the loaded block), exactly as written there; used while working rows out
    nf: (v: unknown) => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US')),
    esc: (s: unknown) => String(s == null ? '' : s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' } as Record<string, string>)[c]),
  };
  /* Only names the block uses at load time and does not declare itself become stand-ins. Everything else stays truly absent,
   * so the page's own "typeof X === 'function'" checks for optional features answer exactly as on a page without them. The
   * list is found by loading: each "X is not defined" adds X and loads again. */
  const stubbed = new Set<string>(['document', 'window', 'navigator', 'location', 'history', 'auth', 'db', '$']);
  const G = new Proxy({}, {
    has: (_t, k) => typeof k === 'string' && (k in real || stubbed.has(k)),
    get: (_t, k) => (typeof k !== 'string' ? undefined : k in real ? real[k] : stub()),
    set: (_t, k, v) => { real[k as string] = v; return true; },
  });
  const ret = '{' + EXPORTS.map(n => `${n}: typeof ${n} === 'function' ? ${n} : undefined`).join(', ')
    // a state the page does not declare (an older release) reads as undefined and is never written
    + ', __get: n => ({' + STATES.map(n => `${n}: () => (typeof ${n} === 'undefined' ? undefined : ${n})`).join(', ') + '}[n] || (() => undefined))()'
    + ', __set: (n, v) => { ' + STATES.map(n => `if (n === '${n}' && typeof ${n} !== 'undefined') ${n} = v;`).join(' ') + ' } }';
  // eslint-disable-next-line no-new-func
  const run = new Function('G', `with (G) {\n${block}\n;return ${ret};\n}`);
  let app: any;
  for (let tries = 0; ; tries++) {
    try { app = run(G); break; }
    catch (e: any) {
      const m = /^(\w+) is not defined$/.exec(String(e?.message || ''));
      if (!m || tries > 200) throw e;
      stubbed.add(m[1]);
    }
  }
  // what every use needs; a use that needs more (oalEntry, ordApply) is refused by call() with the missing name
  for (const n of ['ordLines', 'ptList']) if (typeof app[n] !== 'function') throw new Error(`page-code: ${n} is not in the page`);

  return {
    // any change of data clears the page's own order-line cache, so the next ordLines() works the lines out again
    set(name, patch) { app.__set(name, Object.assign({}, app.__get(name) || {}, patch)); app.__set('ORD_IX', {}); },
    get(name) { return app.__get(name); },
    has(fn) { return typeof app[fn] === 'function'; },
    call(fn, ...args) { if (typeof app[fn] !== 'function') throw new Error(`page-code: ${fn} is not in the page`); return app[fn](...args); },
    list(raw) { return app.ptList(raw); },
  };
}
