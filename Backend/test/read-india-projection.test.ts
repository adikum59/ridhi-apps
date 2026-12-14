import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import {
  IndiaProjectionService, checkQuery, buildState, answer, indiaProjectionPaths, MAX_LIMIT, type ReplFeed, type IndiaQuery,
} from '../src/erp/reads/india-projection.ts';
import { cascade, inProdArrivalMonth, ordProdRows, ordDueIndex, inProdMap, pdIso, istToday, DEFAULT_LEAD } from '../src/erp/rules-biz/india-projection.ts';
import { XM_CAT, XM_COL, XM_SUB, XM_OLD } from '../src/erp/rules-biz/projection-method-tables.ts';
import { buildFcPlan, replForecast, isStopped, awdArrivalIdx, parseMonthLabel } from '../src/erp/rules-biz/repl-forecast.ts';

/* ---------------- the page's own code, run as written (skipped when the page source is not beside the backend) ---------------- */
const PAGE = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const FILES = ['core/multi-select-filter.js', 'core/setup.js', 'core/gates.js', 'replenishment/replenishment.js', 'replenishment/projection-method.js',
  'replenishment/india-projection.js', 'replenishment/india-stock.js', 'replenishment/in-production.js', 'replenishment/purchase-orders.js',
  'replenishment/top-asin.js', 'replenishment/shared-lookups.js', 'orders/production-to-shipping.js', 'orders/sales-orders.js'];
const havePage = FILES.every(f => existsSync(join(PAGE, f)));
const inIndia = new Date(2026, 5, 1).getTimezoneOffset() === -330 && new Date(2026, 11, 1).getTimezoneOffset() === -330;
const skipWhy = !havePage ? 'page source not beside the backend' : !inIndia ? 'this computer is not on India time; the page runs in India' : false;

const src = (f: string) => readFileSync(join(PAGE, f), 'utf8');
function fn(s: string, head: string): string {
  const i = s.indexOf(head); if (i < 0) throw new Error('page code moved: ' + head);
  let j = s.indexOf('{', i), depth = 0;
  for (; j < s.length; j++) { if (s[j] === '{') depth++; else if (s[j] === '}' && --depth === 0) return s.slice(i, j + 1); }
  throw new Error('page code: no end for ' + head);
}
const line = (s: string, head: string): string => { const i = s.indexOf(head); if (i < 0) throw new Error('page code moved: ' + head); const e = s.indexOf('\n', i); return s.slice(i, e < 0 ? s.length : e); };
const upto = (s: string, head: string, end: string): string => { const i = s.indexOf(head); if (i < 0) throw new Error('page code moved: ' + head); return s.slice(i, s.indexOf(end, i) + end.length); };

/* ---------------- fixtures ---------------- */
type Obj = Record<string, any>;
const NOW = Date.UTC(2026, 11, 12, 4, 30);           // 12 Dec 2026, 10:00 in India
const REC_COLS = ["Dec '26", 'Jan-27', 'February 2027', 'Mar 2027'];
function rng(seed: number) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

interface Fx { data: Obj; feed: ReplFeed; lines: Obj[]; query: Partial<IndiaQuery> }
function fixture(seed: number): Fx {
  const R = rng(seed), pick = <T,>(l: readonly T[]): T => l[Math.floor(R() * l.length)]!, int = (a: number, b: number) => a + Math.floor(R() * (b - a + 1));
  const subs = ['Square Tablecloth', 'Ruffle Pillow Cover', 'Plain Napkin', 'Embroidery Placemat', 'Table Runner', 'King Quilt', 'Weird Thing', '', 'Piping Tissue Box Cover'];
  const cols: Record<string, string[]> = { SP: [...Object.keys(XM_COL.SP!).slice(0, 12), 'No Such Colour', 'sage green'], CPC: [...Object.keys(XM_COL.CPC!).slice(0, 12), 'zz'] };
  const sizes = ['60x60', '70x70', '12', 'Queen', ''];
  const statuses = ['', 'Listed', 'Need Listing', 'Discontinue', 'Use In Mix'];
  const mkLym = (): number[] => {
    const kind = int(0, 4);
    if (kind === 0) return Array(12).fill(0);
    if (kind === 1) return Array.from({ length: 12 }, () => int(5, 60));                             // established
    if (kind === 2) { const f = int(6, 11); return Array.from({ length: 12 }, (_, i) => i < f ? 0 : int(1, 40)); }   // new launch
    if (kind === 3) return Array.from({ length: 12 }, () => (R() < 0.7 ? 0 : int(1, 2)));              // thin
    return Array.from({ length: 12 }, (_, i) => (i === 3 ? int(1, 5) : 0));
  };
  const snap: Obj = { SP: { rows: [] as Obj[], recCols: REC_COLS.slice(0, 3), catalogSkus: [] as string[] }, CPC: { rows: [] as Obj[], recCols: REC_COLS.slice(1), catalogSkus: [] as string[] } };
  const skus: string[] = [];
  for (const b of ['SP', 'CPC']) {
    const n = int(8, 16);
    for (let i = 0; i < n; i++) {
      const sku = (b === 'SP' ? 'R' : 'CPC') + pick(['TC', 'PC', 'N', 'Q']) + int(1, 40) + '-' + int(1, 9);
      const mixed = R() < 0.3 ? sku.toLowerCase() : sku;
      skus.push(sku);
      const rec: Obj = {}; snap[b].recCols.forEach((c: string) => { if (R() < 0.7) rec[c] = R() < 0.1 ? 'x' : int(0, 150); });
      const row: Obj = { sku: mixed, subcat: pick(subs), color: pick(cols[b]!), size: pick(sizes), status: pick(statuses), stopped: R() < 0.12,
        avgSale: R() < 0.2 ? 0 : Math.round(R() * 80) / 10, warehouse: int(0, 300), inbReceiving: int(0, 50), awdAvail: int(0, 80), awdTransit: R() < 0.5 ? 0 : int(1, 120),
        lym: R() < 0.1 ? null : mkLym(), last30: int(0, 90), last90: int(0, 200), rec };
      if (R() < 0.7) row.inflow = { awdDay: pick([null, 0, 3, 12.6, 45, -4, 200, 'x']) };
      if (row.stopped && R() < 0.5) row.stopReason = 'not stocked in India';
      snap[b].rows.push(row);
      if (R() < 0.8) snap[b].catalogSkus.push(R() < 0.5 ? sku.toLowerCase() : sku);
    }
  }
  if (R() < 0.6) { const dup = Object.assign({}, snap.SP.rows[0]); snap.CPC.rows.push(dup); }               // the same SKU in both brands
  const master: Obj = {};
  skus.forEach((s, i) => { if (R() < 0.5) master['m' + i] = { sku: R() < 0.3 ? s.toLowerCase() : s, color: R() < 0.5 ? pick(cols.SP!) : '', size: R() < 0.3 ? '99x99' : '', subtype: R() < 0.5 ? pick(subs) : '',
    listingStatus: pick(statuses), packOf: pick(['', '2', 'Pack of 4', '1']), articleType: pick(['Tablecloth', 'Napkin', '', 'Pillow Cover']) }; });
  const ledger: Obj = {};
  const stockSkus = [...skus.filter(() => R() < 0.6), 'ONLY-IN-INDIA-1', 'ONLY-IN-INDIA-2'];
  stockSkus.forEach((s, i) => { ledger['l' + i] = { sku: s, txnType: 'RECEIVE', qty: int(0, 400), createdAt: '2026-11-' + String(10 + (i % 18)).padStart(2, '0') + 'T05:00:00Z' }; });
  stockSkus.slice(0, 5).forEach((s, i) => { ledger['i' + i] = { sku: s, txnType: 'ISSUE', qty: int(0, 30), createdAt: '2026-12-0' + (1 + i) + 'T05:00:00Z' }; });
  const orders: Obj = {}, lines: Obj[] = [];
  for (let i = 0; i < 6; i++) {
    const oid = 'SO-' + i, ls: Obj[] = [];
    for (let k = 0; k < 3; k++) { const s = pick(skus); ls.push({ sku: R() < 0.3 ? s.toLowerCase() : s, deliveryDate: pick(['', '2026-12-20', '05-01-2027', '2027-02-10', '2026-12-01', '2027-06-30', '2026-08-01', 'soon']) }); }
    orders[R() < 0.5 ? 'k' + i : oid] = { _id: R() < 0.7 ? oid.toLowerCase() : undefined, deliveryDate: pick(['', '2026-12-25', '20/01/2027', '2027-01-15']), lines: R() < 0.5 ? ls : Object.fromEntries(ls.map((l, j) => ['x' + j, l])) };
  }
  for (let i = 0; i < 30; i++) {
    const s = pick(skus).toUpperCase(), oid = 'SO-' + int(0, 7), qty = int(1, 300);
    lines.push({ sku: s, orderNo: oid, orderDate: pick(['2026-11-20', '15-11-2026', '']), open: R() < 0.8, qty, pressed: R() < 0.3 ? qty + 5 : int(0, qty) });
  }
  const so: Obj = {}; Object.keys(orders).forEach(k => { so[k] = orders[k]; });
  const sup: Obj = {}; skus.forEach(s => { if (R() < 0.15) sup[s.toUpperCase()] = pick(statuses); });
  const proj: Obj = {}; skus.forEach(s => { snap.SP.recCols.length; if (R() < 0.3) proj[s.toUpperCase() + '|' + pick(['2026-12', '2027-01', '2027-02', '2027-03'])] = pick([0, 40, 200, '', null, '75']); });
  const disc: Obj = {}; skus.forEach(s => { if (R() < 0.05) disc[s.toUpperCase()] = true; });
  return { data: { pt_fgiLedger: ledger, pt_masterDB: master, pt_salesOrders: so }, feed: { snapshot: snap as any, statusOverride: sup, disc, projOverride: proj }, lines,
    query: { horizon: pick([3, 6, 9, 12]), lead: { ...DEFAULT_LEAD, disp: pick([0, 3, 10]), sea: pick([30, 80]), prod: 45, air: 15 } } };
}

/* ---------------- the page, loaded in a sandbox with a frozen clock ---------------- */
function pageSandbox(fx: Fx, st: ReturnType<typeof buildState>, q: IndiaQuery) {
  class FakeDate extends Date {
    constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(NOW); }
    static override now() { return NOW; }
  }
  const ctx: any = vm.createContext({ console, Date: FakeDate });
  const els: Record<string, any> = {};
  ctx.$ = (id: string) => els[id] || (els[id] = { value: '', innerHTML: '', textContent: '', classList: { toggle() {}, add() {}, remove() {} } });
  const ms = src('core/multi-select-filter.js'), st0 = src('core/setup.js'), rp = src('replenishment/replenishment.js'), ta = src('replenishment/top-asin.js');
  const ip = src('replenishment/in-production.js'), po = src('orders/production-to-shipping.js'), ind = src('replenishment/india-projection.js');
  vm.runInContext([
    line(st0, 'const nf ='), line(st0, 'const esc ='), line(st0, 'const BRAND_NAME ='), line(st0, 'let LEAD ='),
    line(src('core/gates.js'), 'const obUC = s =>'),
    'let INDIA_STOCK = {}, INDIA_LOADED = true, INDIA_ROWS = [], INDIA_AT = null, INDIA_CACHED = false; let REPL = { SP: null, CPC: null }; let PTG = { mdb: [] };',
    'let STATUS_OVR = {}, DISC = {}, PROJ_OVR = {}; let FC_PLAN = [], FC_CACHE = new Map(), PROJ_VER = 0; var FC_SEASON = true, FC_HAND = true, FC_ARTCOL = false;',
    'let SOX = { rows: null }, LINES = [], IN_LAST = [], INPROD_ROWS = []; const ordLines = () => LINES; function ptPeek(k) { return PTG[k]; }',
    'let MDBMAP = new Map(); const mdbOf = sku => MDBMAP.get(obUC(sku)); function nlAutoOf() { throw new Error("nlAutoOf must not be reached"); }',
    line(ta, 'const REPL_STOP_RE'), line(ta, 'const isDisc'), fn(ta, 'function buildIndiaMap()'),
    line(ms, 'const FC_DEFAULT_MONTHS = 9;'), line(ms, 'const fcMonths ='), line(ms, 'const MON_ABBR ='), fn(ms, 'function fcFor(r)'), fn(ms, 'function parseMonthLabel(s)'),
    fn(ms, 'function buildFcPlan(recCols)'), fn(ms, 'function awdArrivalIdx(r, plan)'), fn(ms, 'function projOvrOf(sku, monthKey)'),
    line(ms, 'const FC_SEASON_MIN = 0.5'), fn(ms, 'function fcSeasonBase(r)'), fn(ms, 'function fcSeasonOf(r, p, i, base)'),
    upto(ms, 'const AC_FAMILIES = [', '];'), fn(ms, 'function acFamily(r)'), fn(ms, 'function replForecast(r, plan)'),
    line(rp, 'const fcViewSet = v =>'), line(rp, 'let REPL_MDB_IX'), upto(rp, 'const replMasterRow = sku => {', '\n};'), fn(rp, 'function replMasterSync()'),
    src('replenishment/projection-method.js'), src('replenishment/shared-lookups.js'),
    line(ip, 'const DAY_MS ='), line(ip, 'const midnightMs ='), fn(ip, 'function inProdMap()'), fn(ip, 'function isStopped(x)'),
    upto(src('replenishment/purchase-orders.js'), 'const indiaNum = sku => {', '\n};'),
    line(src('orders/sales-orders.js'), 'const soLines = o =>'), fn(po, 'function pdIso(v)'), fn(po, 'function ordDueIndex()'), fn(po, 'function ordProdRows()'),
    fn(ind, 'function inProdArrivalMonth(readyStr)'), fn(ind, 'function indiaProjRows()'), fn(src('replenishment/india-stock.js'), 'function renderIndia()'),
  ].join('\n'), ctx);
  const J = (x: unknown) => JSON.parse(JSON.stringify(x));
  const call = (code: string, vars: Obj = {}) => { Object.assign(ctx, vars); return vm.runInContext(code, ctx); };
  // the inputs, as the page holds them after it has read everything
  call('REPL.SP = __sp; REPL.CPC = __cpc; PTG.mdb = __mdb; MDBMAP = new Map(); __mdb.forEach(r => { if (r && r.sku) { const k = obUC(r.sku); if (!MDBMAP.has(k)) MDBMAP.set(k, r); } });', {
    __sp: J(fx.feed.snapshot.SP), __cpc: J(fx.feed.snapshot.CPC), __mdb: J(Object.values(fx.data.pt_masterDB)) });
  call('STATUS_OVR = __a; DISC = __b; PROJ_OVR = __c; INDIA_ROWS = __d; buildIndiaMap(); LINES = __l; SOX.rows = __so; Object.assign(LEAD, __lead);', {
    __a: J(fx.feed.statusOverride), __b: J(fx.feed.disc), __c: J(fx.feed.projOverride), __d: J(st.india), __l: J(fx.lines),
    __so: J(Object.keys(fx.data.pt_salesOrders).map(k => Object.assign({ _key: k }, fx.data.pt_salesOrders[k]))), __lead: q.lead });
  call('replMasterSync(); INPROD_ROWS = ordProdRows();');
  els.rHorizon = { value: String(q.horizon) }; els.inBrand = { value: q.brand }; els.inSubcat = { value: q.subcat, innerHTML: '' };
  els.inColor = { value: q.color, innerHTML: '' }; els.inSku = { value: q.sku }; els.inShow = { value: q.show };
  call('fcViewSet(__v); FC_PLAN = buildFcPlan([...new Set(["SP", "CPC"].flatMap(b => (REPL[b] && REPL[b].recCols) || []))]); FC_CACHE = new Map();', { __v: q.proj });
  return { call, J, els, ctx };
}

const QUERIES: Partial<IndiaQuery>[] = [{ proj: 'a' }, { proj: 'f' }, { proj: '0' }, { proj: 'a', brand: 'SP' }, { proj: '0', brand: 'CPC', sku: '1' }];
const fullQuery = (fx: Fx, over: Partial<IndiaQuery>): IndiaQuery => {
  const c = checkQuery({ ...fx.query, view: 'projection', limit: MAX_LIMIT, ...over }) as any;
  assert.ok(c.q, JSON.stringify(c)); return c.q;
};
const stateOf = (fx: Fx) => buildState(fx.data, fx.feed, fx.lines, NOW);

test('paths: the registers this read needs', () => {
  assert.deepEqual([...indiaProjectionPaths].sort(), ['pt_fgiLedger', 'pt_masterDB', 'pt_salesOrders']);
});

test('the projection method tables equal the page\'s own', { skip: skipWhy }, () => {
  const ctx: any = vm.createContext({ console, REPL: {}, acFamily: () => '', nf: String });
  vm.runInContext(src('replenishment/projection-method.js'), ctx);
  const J = (x: unknown) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(J(XM_CAT), J(vm.runInContext('XM_CAT', ctx)));
  assert.deepEqual(J(XM_COL), J(vm.runInContext('XM_COL', ctx)));
  assert.deepEqual(J(XM_SUB), J(vm.runInContext('XM_SUB', ctx)));
  assert.deepEqual([...XM_OLD].sort(), [...vm.runInContext('XM_OLD', ctx)].sort());
});

test('cascade, hand-checked: India stock first, then the batch once it can be sold, then fresh production', () => {
  // need 10, 20, 5, 0 ; India 25 ; 12 in production landing in month 1
  const c = cascade([-10, -20, -5, 30], 25, 12, 1, 4);
  assert.deepEqual(c.usedByMonth, [10, 15, 0, 0]);
  assert.deepEqual(c.shortByMonth, [0, 0, 0, 0]);
  assert.equal(c.usedTotal, 25); assert.equal(c.fromProd, 10); assert.equal(c.india, 0); assert.equal(c.prod, 2); assert.equal(c.fresh, 0);
  const d = cascade([-7, undefined, -3], 0, 0, -1, 3);       // nothing in India, nothing being made: the whole gap is fresh
  assert.equal(d.fresh, 10); assert.deepEqual(d.shortByMonth, [7, 0, 3]);
  const e = cascade([-8], 5, 100, 2, 1);                      // a batch that lands after the horizon covers nothing
  assert.equal(e.fresh, 3); assert.equal(e.fromProd, 0); assert.equal(e.prod, 0);
});

test('inProdArrivalMonth, hand-checked (today 12 Dec 2026, dispatch 3 + sea 80 days)', () => {
  const today = istToday(NOW);
  const plan = buildFcPlan(today, 6, []);
  assert.deepEqual(today, { y: 2026, m: 11, d: 12 });
  assert.equal(inProdArrivalMonth('', plan, DEFAULT_LEAD, today), -1);
  assert.equal(inProdArrivalMonth('garbage', plan, DEFAULT_LEAD, today), -1);
  assert.equal(inProdArrivalMonth('2026-02-31', plan, DEFAULT_LEAD, today), 0);     // page quirk: 31 Feb rolls to 3 Mar, then it is old news
  assert.equal(inProdArrivalMonth('2026-02-32', plan, DEFAULT_LEAD, today), -1);
  assert.equal(inProdArrivalMonth('2026-13-01', plan, DEFAULT_LEAD, today), -1);
  // ready 1 Sep 2026 + 83 days = 23 Nov: before "now"  -> month 0
  assert.equal(inProdArrivalMonth('2026-09-01', plan, DEFAULT_LEAD, today), 0);
  // ready 1 Dec + 83 days = 22 Feb 2027: usable at the start of Mar '27 = plan month 3
  assert.equal(inProdArrivalMonth('2026-12-01', plan, DEFAULT_LEAD, today), 3);
  // after the horizon
  assert.equal(inProdArrivalMonth('2027-06-01', plan, DEFAULT_LEAD, today), plan.length);
  // the first of a month lands exactly when that month starts
  assert.equal(inProdArrivalMonth('2026-12-08', plan, { disp: 3, sea: 80 }, today), 3);   // 8 Dec + 83 = 1 Mar exactly: usable the moment March starts
  assert.equal(inProdArrivalMonth('2026-12-09', plan, { disp: 3, sea: 80 }, today), 4);   // one day later: April
});

test('what is being made: dates promised, ordered minus pressed, summed per SKU (hand-checked)', () => {
  const so = [{ _id: 'so-1', deliveryDate: '2026-12-30', lines: [{ sku: 'a-1', deliveryDate: '05-01-2027' }, { sku: 'A-1', deliveryDate: '2027-01-02' }, { sku: 'B-2' }] },
    { _key: 'SO-2', lines: { x: { sku: 'A-1', deliveryDate: '2026-12-20' } } }, null as any];
  const due = ordDueIndex(so);
  assert.equal(due.get('SO-1|A-1'), '2027-01-02');             // the earlier of the two dates promised
  assert.equal(due.get('SO-1|B-2'), '2026-12-30');             // the order's own date when the line has none
  assert.equal(due.get('SO-2|A-1'), '2026-12-20');
  const rows = ordProdRows([
    { sku: 'A-1', orderNo: 'SO-1', orderDate: '15-11-2026', open: true, qty: 100, pressed: 30 },
    { sku: 'A-1', orderNo: 'SO-2', orderDate: '2026-11-20', open: true, qty: 10, pressed: 10 },    // pressed in full: nothing left
    { sku: 'A-1', orderNo: 'SO-2', orderDate: '2026-11-20', open: false, qty: 50, pressed: 0 },    // closed
    { sku: 'B-2', orderNo: 'SO-1', orderDate: '', open: true, qty: 5, pressed: 9 },                // over-pressed: nothing left
    { sku: 'A-1', orderNo: 'SO-2', orderDate: '2026-11-20', open: true, qty: 40, pressed: 0 },
  ], due);
  assert.deepEqual(rows.map(r => [r.sku, r.qty, r.start, r.ready, r.supplier]), [['A-1', 70, '2026-11-15', '2027-01-02', 'SO-1'], ['A-1', 40, '2026-11-20', '2026-12-20', 'SO-2']]);
  const m = inProdMap(rows);
  assert.equal(m['A-1']!.qty, 110); assert.equal(m['A-1']!.ready, '2027-01-02'); assert.equal(m['A-1']!.start, '2026-11-15'); assert.deepEqual(m['A-1']!.sup, ['SO-1', 'SO-2']);
  assert.equal(pdIso('7/3/2026'), '2026-03-07'); assert.equal(pdIso('x'), '');
});

test('the projection, end to end on a small hand-checked world', () => {
  const data = { pt_fgiLedger: { a: { sku: 'RTC1-1', txnType: 'RECEIVE', qty: 60, createdAt: '2026-11-01T00:00:00Z' }, b: { sku: 'rtc1-1', txnType: 'ISSUE', qty: 10, createdAt: '2026-11-02T00:00:00Z' } },
    pt_masterDB: {}, pt_salesOrders: {} };
  const feed: ReplFeed = { snapshot: { SP: { rows: [{ sku: 'RTC1-1', subcat: 'Square Tablecloth', color: 'White', size: 'x', avgSale: 2, warehouse: 20, lym: null, rec: {} }], recCols: [] } } };
  const st = buildState(data, feed, [], NOW);
  assert.deepEqual(st.india, [{ sku: 'RTC1-1', qty: 50 }]);
  const a = answer(st, fullQuery({ data, feed, lines: [], query: { horizon: 3 } }, { proj: 'f' })) as any;
  assert.equal(a.ok, true, a.error);
  // flat: Dec has 20 days left (12th to 31st) -> 40 sold of 20 on hand = -20; Jan 62 sold, Feb 56: gap 20 + 62 + 56 against 50 India stock
  const r = a.rows[0];
  assert.deepEqual(a.plan.map((p: any) => p.key), ['2026-12', '2027-01', '2027-02']);
  assert.deepEqual(r.usedByMonth, [20, 30, 0]); assert.deepEqual(r.shortByMonth, [0, 32, 56]);
  assert.equal(r.fresh, 88); assert.equal(r.indiaLeft, 0); assert.equal(r.outAt, 1);
  assert.equal(a.totals.fresh, 88); assert.equal(a.totals.india, 50); assert.equal(a.totals.outOfStock, 1);
});

test('the projection equals the page: 40 random worlds x 5 questions (rows, totals, plan, forecast)', { skip: skipWhy }, () => {
  let compared = 0, withFresh = 0, withProd = 0, stoppedRows = 0, arrivals = new Set<number>();
  for (let seed = 1; seed <= 40; seed++) {
    const fx = fixture(seed), st = stateOf(fx);
    for (const over of QUERIES) {
      const q = fullQuery(fx, over), mine = answer(st, q) as any;
      assert.equal(mine.ok, true, `seed ${seed}: ` + mine.error);
      const P = pageSandbox(fx, st, q);
      const pageRows = P.J(P.call('indiaProjRows()'));
      assert.deepEqual(P.J(mine.rows), pageRows, `seed ${seed} ${JSON.stringify(over)}: rows`);
      const plan = P.J(P.call('FC_PLAN'));
      assert.deepEqual(mine.plan, plan.map((p: any) => ({ key: p.key, label: p.label, days: p.days })), `seed ${seed}: plan`);
      const sum = (f: (r: any) => number) => pageRows.reduce((s: number, r: any) => s + f(r), 0);
      assert.equal(mine.totals.fresh, sum(r => r.fresh)); assert.equal(mine.totals.used, sum(r => r.usedTotal));
      assert.equal(mine.totals.left, sum(r => r.indiaLeft)); assert.equal(mine.totals.prod, sum(r => r.prodQty));
      assert.equal(mine.totals.fromProd, sum(r => r.fromProd)); assert.equal(mine.totals.outOfStock, pageRows.filter((r: any) => r.outAt >= 0).length);
      plan.forEach((_: unknown, i: number) => assert.equal(mine.totals.usedByMonth[i], sum(r => r.usedByMonth[i] || 0)));
      compared += pageRows.length; withFresh += pageRows.filter((r: any) => r.fresh > 0).length; withProd += pageRows.filter((r: any) => r.prodQty > 0).length;
      stoppedRows += pageRows.filter((r: any) => r.stopped).length; pageRows.forEach((r: any) => arrivals.add(r.arrival));
    }
  }
  assert.ok(compared > 800 && withFresh > 100 && withProd > 100 && stoppedRows > 10, `fixtures too thin: ${compared} ${withFresh} ${withProd} ${stoppedRows}`);
  assert.ok(arrivals.has(-1) && arrivals.has(0) && [...arrivals].some(a => a > 0), 'arrival months not all exercised: ' + [...arrivals]);
});

test('the forecast of every SKU equals the page (month by month) in the three views', { skip: skipWhy }, () => {
  for (let seed = 101; seed <= 120; seed++) {
    const fx = fixture(seed), st = stateOf(fx);
    for (const proj of ['a', 'f', '0'] as const) {
      const q = fullQuery(fx, { proj }), P = pageSandbox(fx, st, q);
      const plan = buildFcPlan(st.today, q.horizon, st.recCols);
      assert.deepEqual(P.J(P.call('FC_PLAN')).map((p: any) => p.recCol), plan.map(p => p.recCol), 'recCol mapping');
      for (const key of Object.keys(st.rmap)) {
        const m = st.rmap[key]!;
        const stopped = isStopped(m, st.statusOverride, st.disc);
        assert.equal(P.call('isStopped(__m)', { __m: P.J(m) }), stopped, 'stopped ' + key);
        const mine = replForecast(m, { plan, today: st.today, view: proj, stopped, overrides: st.projOverride, method: st.method });
        const page = P.J(P.call('fcFor(REPL_ROW(__k))'.replace('REPL_ROW(__k)', 'replRowMap()[__k]'), { __k: key }));
        assert.equal(page.length, mine.length);
        page.forEach((pm: any, i: number) => {
          const mm = mine[i]!;
          assert.deepEqual([mm.oh, mm.proj, mm.exc, mm.inc, mm.auto, mm.flat, mm.manual, mm.typed, mm.awd], [pm.oh, pm.proj, pm.exc, pm.inc, pm.auto, pm.flat, pm.manual, pm.typed, pm.awd], `seed ${seed} ${proj} ${key} month ${i}`);
        });
      }
    }
  }
});

test('awdArrivalIdx and parseMonthLabel equal the page on awkward values', { skip: skipWhy }, () => {
  const fx = fixture(7), st = stateOf(fx), q = fullQuery(fx, {}), P = pageSandbox(fx, st, q);
  const plan = buildFcPlan(st.today, 9, []);
  for (const awdDay of [null, undefined, 0, 1, 19, 20, 21, 49.9, 110, 400, -3, -40, -400, 'x', '12', NaN]) {
    for (const awdTransit of [0, 5]) {
      const r = { awdTransit, inflow: awdDay === undefined ? undefined : { awdDay } };
      assert.equal(awdArrivalIdx(r, plan, st.today), P.call('awdArrivalIdx(__r, FC_PLAN)', { __r: r }), JSON.stringify(r));
    }
  }
  for (const l of ["Jul '26", 'Jul-26', 'July 2026', 'Rec. Sep', 'nothing', '', null, "Dec '27", 'mar 5']) assert.deepEqual(parseMonthLabel(l), P.J(P.call('parseMonthLabel(__l)', { __l: l })), String(l));
});

test('inProdArrivalMonth equals the page on many dates and lead times', { skip: skipWhy }, () => {
  const fx = fixture(3), st = stateOf(fx), q = fullQuery(fx, { horizon: 12 }), P = pageSandbox(fx, st, q);
  const plan = buildFcPlan(st.today, 12, []);
  for (const lead of [{ disp: 3, sea: 80 }, { disp: 0, sea: 0 }, { disp: 10, sea: 30 }, { disp: 0, sea: 200 }]) {
    P.call('Object.assign(LEAD, __l)', { __l: lead });
    for (const d of ['', '2026-12-12', '2026-12-11', '2026-09-01', '2026-12-01', '2027-01-01', '2027-03-31', '2027-12-31', '2028-01-01', '2026-02-30', '2026-13-01', 'x', '2026-12-12T00:00:00', ' 2026-12-15 ']) {
      assert.equal(inProdArrivalMonth(d, plan, lead, st.today), P.call('inProdArrivalMonth(__d)', { __d: d }), `${d} ${JSON.stringify(lead)}`);
    }
  }
});

test('what is being made equals the page (rows of ordProdRows and the per-SKU map)', { skip: skipWhy }, () => {
  for (let seed = 201; seed <= 220; seed++) {
    const fx = fixture(seed), st = stateOf(fx), P = pageSandbox(fx, st, fullQuery(fx, {}));
    const mine = ordProdRows(fx.lines, ordDueIndex(Object.keys(fx.data.pt_salesOrders).map(k => Object.assign({ _key: k }, fx.data.pt_salesOrders[k]))));
    assert.deepEqual(P.J(mine), P.J(P.call('ordProdRows()')), 'seed ' + seed);
    assert.deepEqual(P.J(inProdMap(mine)), P.J(P.call('(INPROD_ROWS = ordProdRows(), inProdMap())')), 'map seed ' + seed);
  }
});

test('the list view equals the page (rows, KPIs) with every Show bucket', { skip: skipWhy }, () => {
  for (let seed = 301; seed <= 316; seed++) {
    const fx = fixture(seed), st = stateOf(fx);
    for (const show of ['all', 'zero', 'pos', 'unknown', 'known'] as const) {
      // Page quirk (not copied, on purpose): its drop-down is rebuilt from the brand-filtered rows, and a Sub-Category that is no longer
      // among them silently falls back to "All". The server answers the question asked, so the test only asks for one that is there.
      const sub = (answer(st, fullQuery(fx, { view: 'list' } as any)) as any).rows.map((r: any) => r.subcat).find(Boolean) || '';
      for (const over of [{ show }, { show, brand: 'SP' as const }, { show, subcat: sub }, { show, sku: 'r' }]) {
        const q = fullQuery(fx, { ...over, view: 'list' } as any), mine = answer(st, q) as any;
        assert.equal(mine.ok, true, mine.error);
        const P = pageSandbox(fx, st, q);
        P.call('renderIndia()');
        const pageRows = P.J(P.call('IN_LAST'));
        assert.deepEqual(P.J(mine.rows), pageRows, `seed ${seed} ${JSON.stringify(over)}`);
        const nums = [...String(P.els.inKpis.innerHTML).matchAll(/<div class="v"[^>]*>([\d,]+)<\/div>/g)].map(m => Number(m[1]!.replace(/,/g, '')));
        assert.deepEqual(nums, [mine.kpis.skus, mine.kpis.units, mine.kpis.zero, mine.kpis.notOnAmazon], `kpis seed ${seed} ${JSON.stringify(over)}`);
        assert.equal(mine.subtotal, pageRows.reduce((s: number, r: any) => s + r.qty, 0));
      }
    }
  }
});

test('the master is laid over the snapshot the way the page does (colour, size, sub-category, listing status)', { skip: skipWhy }, () => {
  for (let seed = 401; seed <= 415; seed++) {
    const fx = fixture(seed), st = stateOf(fx), P = pageSandbox(fx, st, fullQuery(fx, {}));
    const page = P.J(P.call('({ SP: REPL.SP.rows, CPC: REPL.CPC.rows })'));
    for (const b of ['SP', 'CPC'] as const) {
      page[b].forEach((pr: any, i: number) => {
        const mr = st.rowsByBrand[b][i]!;
        assert.deepEqual([mr.sku, mr.color, mr.size, mr.subcat, mr.status, !!mr.stopped, mr.stopReason || ''], [pr.sku, pr.color, pr.size, pr.subcat, pr.status, !!pr.stopped, pr.stopReason || '']);
      });
    }
  }
});

/* ---------------- the service: the input, the limits, the failures ---------------- */
const cacheOf = (data: Obj, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};
const serviceOf = (fx: Fx, over: Obj = {}) => {
  const cache = cacheOf({ ...fx.data });
  let t = NOW;
  const svc = new IndiaProjectionService({ cache, repl: async () => fx.feed, orderLines: async () => ({ lines: fx.lines }), now: () => t, ...over });
  return { svc, cache, setNow: (n: number) => { t = n; } };
};

test('checkQuery: defaults, limits and plain refusals', () => {
  const ok: any = checkQuery({});
  assert.equal(ok.q.view, 'projection'); assert.equal(ok.q.proj, 'a'); assert.equal(ok.q.horizon, 9); assert.deepEqual(ok.q.lead, DEFAULT_LEAD); assert.equal(ok.q.limit, 300);
  for (const [x, re] of [
    [[], /object/], [{ view: 'x' }, /view must be/], [{ proj: 's' }, /new-SKU model/], [{ proj: '1' }, /new-SKU model/], [{ proj: 'q' }, /proj must be/],
    [{ horizon: 0 }, /horizon/], [{ horizon: 25 }, /horizon/], [{ horizon: 2.5 }, /horizon/], [{ lead: { sea: -1 } }, /lead\.sea/], [{ lead: { sea: 'abc' } }, /lead\.sea/], [{ lead: 3 }, /lead must be/],
    [{ brand: 'X' }, /brand must be/], [{ sku: 5 }, /sku must be text/], [{ color: 'x'.repeat(201) }, /too long/], [{ show: 'maybe' }, /show must be/],
    [{ offset: -1 }, /offset/], [{ limit: 0 }, /limit/], [{ limit: MAX_LIMIT + 1 }, /limit/],
  ] as [unknown, RegExp][]) { const c: any = checkQuery(x); assert.match(String(c.error), re, JSON.stringify(x)); }
  assert.equal((checkQuery({ brand: 'cpc' }) as any).q.brand, 'CPC');
});

test('the service answers, pages, and caches the registers read for 30 seconds', async () => {
  const fx = fixture(5), { svc, cache, setNow } = serviceOf(fx);
  const a: any = await svc.query({ proj: 'f', limit: 5 });
  assert.equal(a.ok, true, a.error); assert.ok(a.total > 5); assert.equal(a.rows.length, 5); assert.equal(a.at, new Date(NOW).toISOString());
  const b: any = await svc.query({ proj: 'f', limit: 5, offset: 5 });
  assert.equal(b.offset, 5); assert.deepEqual(b.rows.map((r: any) => r.key).filter((k: string) => a.rows.some((x: any) => x.key === k)), []);
  assert.equal(cache.calls, 1);
  setNow(NOW + 31_000);
  await svc.query({}); assert.equal(cache.calls, 2);
  const l: any = await svc.query({ view: 'list', show: 'zero' });
  assert.equal(l.ok, true); assert.ok(l.rows.every((r: any) => r.qty <= 0)); assert.ok(l.notes.some((n: string) => /pack/.test(n)));
});

test('refusals: season views, a snapshot with no rows, order lines that are not a list, a ledger that was not read', async () => {
  const fx = fixture(9);
  const season: any = await serviceOf(fx).svc.query({ proj: 's' }); assert.equal(season.ok, false); assert.match(season.error, /new-SKU/);
  const empty = serviceOf(fx, { repl: async () => ({ snapshot: { SP: { rows: [] }, CPC: null } }) });
  const e: any = await empty.svc.query({}); assert.equal(e.ok, false); assert.match(e.error, /no rows/);
  const noLines: any = await serviceOf(fx, { orderLines: async () => ({ nope: 1 }) }).svc.query({}); assert.equal(noLines.ok, false); assert.match(noLines.error, /not a list/);
  const noLedger = serviceOf(fx); delete noLedger.cache.data.pt_fgiLedger;
  const nl: any = await noLedger.svc.query({}); assert.equal(nl.ok, false); assert.match(nl.error, /pt_fgiLedger was not read/);
  const bad: any = await serviceOf(fx, { repl: async () => ({ snapshot: { SP: { rows: 'x' } } }) }).svc.query({}); assert.equal(bad.ok, false); assert.match(bad.error, /not a list of rows/);
  const shape: any = await serviceOf(fx, { repl: async () => ({}) }).svc.query({}); assert.equal(shape.ok, false);
});

test('a failed register read, an incomplete first read, a thrown provider and a slow provider never throw; a good copy is served stale for a while', async () => {
  const fx = fixture(11);
  const failing = serviceOf(fx); failing.cache.failed = ['pt_fgiLedger'];
  const f: any = await failing.svc.query({}); assert.equal(f.ok, false); assert.match(f.error, /pt_fgiLedger/);
  const inc = serviceOf(fx); inc.cache.complete = false;
  const i: any = await inc.svc.query({}); assert.equal(i.ok, false); assert.match(i.error, /incomplete/);
  const thrown: any = await serviceOf(fx, { repl: async () => { throw new Error('firestore down'); } }).svc.query({}); assert.equal(thrown.ok, false); assert.match(thrown.error, /firestore down/);
  const slow: any = await serviceOf(fx, { timeoutMs: 20, orderLines: () => new Promise(() => {}) }).svc.query({}); assert.equal(slow.ok, false); assert.match(slow.error, /did not answer/);
  // good, then the feed breaks: served stale (and says why) inside ten minutes, refused after
  let down = false;
  const s = serviceOf(fx, { repl: async () => { if (down) throw new Error('feed broke'); return fx.feed; } });
  const g: any = await s.svc.query({}); assert.equal(g.ok, true); assert.equal(g.stale, undefined);
  down = true; s.setNow(NOW + 60_000);
  const st: any = await s.svc.query({}); assert.equal(st.ok, true); assert.match(st.stale, /feed broke/);
  s.setNow(NOW + 11 * 60_000);
  const old: any = await s.svc.query({}); assert.equal(old.ok, false); assert.match(old.error, /feed broke/);
  down = false; s.setNow(NOW + 12 * 60_000);
  const back: any = await s.svc.query({}); assert.equal(back.ok, true); assert.equal(back.stale, undefined);
});

test('two questions at the same moment share one read', async () => {
  const fx = fixture(13); let reads = 0;
  const { svc } = serviceOf(fx, { repl: async () => { reads++; await new Promise(r => setTimeout(r, 15)); return fx.feed; } });
  const [a, b]: any[] = await Promise.all([svc.query({}), svc.query({ proj: 'f' })]);
  assert.equal(a.ok && b.ok, true); assert.equal(reads, 1);
});

test('too many rows are refused, not cut off; a figure that is not a number is refused', async () => {
  const fx = fixture(15);
  const big: any = await serviceOf(fx, { orderLines: async () => ({ lines: new Array(400_001).fill({ open: false }) }) }).svc.query({});
  assert.equal(big.ok, false); assert.match(big.error, /too many order lines/);
  const nan = fixture(15); const r0 = nan.feed.snapshot.SP!.rows[0] as any;
  r0.avgSale = Infinity; r0.stopped = false; nan.feed.statusOverride = {}; nan.feed.disc = {}; nan.data.pt_masterDB = {};
  const a: any = await serviceOf(nan).svc.query({ proj: 'f', limit: 600 });
  assert.equal(a.ok, false); assert.match(a.error, /not a number/);
});
