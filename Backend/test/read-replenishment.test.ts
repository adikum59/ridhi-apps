import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import {
  ReplenishmentService, checkReplQuery, buildReplState, answer, replenishmentPaths, MAX_LIMIT, type ReplScreenFeed, type ReplQuery,
} from '../src/erp/reads/replenishment.ts';
import { supplyPlan, fcLanes, buildLaneCtx, inProdReadyMap, markTopSellers, coverBucket, stockState, replIndiaAlloc, applyStatus } from '../src/erp/rules-biz/supply-plan.ts';
import { DEFAULT_LEAD, DAY_MS, istToday } from '../src/erp/rules-biz/india-projection.ts';
import { XM_COL } from '../src/erp/rules-biz/projection-method-tables.ts';

/* ---------------- the page's own code, run as written (skipped when the page source is not beside the backend) ---------------- */
const PAGE = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const FILES = ['core/multi-select-filter.js', 'core/setup.js', 'core/gates.js', 'replenishment/replenishment.js', 'replenishment/projection-method.js',
  'replenishment/india-projection.js', 'replenishment/in-production.js', 'replenishment/purchase-orders.js', 'replenishment/top-asin.js',
  'replenishment/shared-lookups.js', 'replenishment/priority.js', 'replenishment/revenue-target.js', 'orders/production-to-shipping.js', 'orders/sales-orders.js'];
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

interface Fx { data: Obj; feed: ReplScreenFeed; lines: Obj[]; R: () => number }
function fixture(seed: number): Fx {
  const R = rng(seed), pick = <T,>(l: readonly T[]): T => l[Math.floor(R() * l.length)]!, int = (a: number, b: number) => a + Math.floor(R() * (b - a + 1));
  const subs = ['Square Tablecloth', 'Ruffle Pillow Cover', 'Plain Napkin', 'Embroidery Placemat', 'Table Runner', 'King Quilt', 'Weird Thing', '', 'Piping Tissue Box Cover'];
  const cols: Record<string, string[]> = { SP: [...Object.keys(XM_COL.SP!).slice(0, 12), 'No Such Colour', 'sage green'], CPC: [...Object.keys(XM_COL.CPC!).slice(0, 12), 'zz'] };
  const sizes = ['60x60', '70x70', '12', 'Queen', ''];
  const statuses = ['', 'Listed', 'Need Listing', 'Discontinue', 'Use In Mix'];
  const mkLym = (): number[] => {
    const kind = int(0, 4);
    if (kind === 0) return Array(12).fill(0);
    if (kind === 1) return Array.from({ length: 12 }, () => int(5, 60));
    if (kind === 2) { const f = int(6, 11); return Array.from({ length: 12 }, (_, i) => i < f ? 0 : int(1, 40)); }
    if (kind === 3) return Array.from({ length: 12 }, () => (R() < 0.7 ? 0 : int(1, 2)));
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
      const totalStock = R() < 0.25 ? 0 : int(0, 400), fulfillable = R() < 0.3 ? 0 : int(0, totalStock + 5);
      const row: Obj = { sku: mixed, subcat: pick(subs), color: pick(cols[b]!), size: pick(sizes), status: pick(statuses), stopped: R() < 0.12,
        avgSale: R() < 0.2 ? 0 : Math.round(R() * 80) / 10, warehouse: int(0, 300), inbReceiving: int(0, 50), awdAvail: R() < 0.4 ? 0 : int(0, 80), awdTransit: R() < 0.5 ? 0 : int(1, 120),
        lym: R() < 0.1 ? null : mkLym(), last30: int(0, 90), last90: R() < 0.2 ? 0 : int(0, 200), rec,
        asin: 'B0' + int(1000, 9999), parent: R() < 0.5 ? 'P' + int(1, 9) : '', image: R() < 0.5 ? 'https://x/images/I/a.jpg' : '', category: pick(['A', 'B', 'C', 'D', '']),
        monthlyAmt: R() < 0.15 ? 0 : (R() < 0.05 ? undefined : int(0, 6000)), decision: pick(['', 'Air', 'Sea', 'Air+Sea', 'AWD', 'OK']),
        coverDos: pick([null, 0, 12, 15, 16, 29, 30, 44, 59, 60, 70, 200, 400]), totalStock, fulfillable, last7: int(0, 30), last14: int(0, 50), l90amt: int(0, 9000),
        airQty: R() < 0.4 ? 0 : int(1, 60), seaQty: R() < 0.4 ? 0 : int(1, 60), airDos: pick([0, 10, 29, 31, 80, undefined]), seaDos: pick([0, 25, 30, 31, 90, undefined]),
        airReq: R() < 0.4 ? 0 : (R() < 0.1 ? undefined : int(1, 90)), seaReq: R() < 0.4 ? 0 : int(1, 90), awdReq: R() < 0.7 ? 0 : int(1, 70), airExcluded: R() < 0.2, awdTransfer: R() < 0.2 };
      if (R() < 0.7) row.inflow = { awdDay: pick([null, 0, 3, 12.6, 45, -4, 200, 'x']), m: pick([0, 14]), awd: pick([0, 33]), fut: R() < 0.4 ? [{ q: 40, l: "Feb '27" }] : [] };
      if (R() < 0.2) Object.assign(row, { totalStock: 0, fulfillable: 0, awdAvail: 0, awdTransit: 0, inbReceiving: 0, last30: 0, last90: 0 });   // nothing vouches for it in the US
      if (row.stopped && R() < 0.5) row.stopReason = 'not stocked in India';
      snap[b].rows.push(row);
      if (R() < 0.8) snap[b].catalogSkus.push(R() < 0.5 ? sku.toLowerCase() : sku);
    }
  }
  if (R() < 0.6) { const dup = Object.assign({}, snap.SP.rows[0]); dup.warehouse = 7; snap.CPC.rows.push(dup); }            // the same SKU in both brands
  const master: Obj = {};
  skus.forEach((s, i) => { if (R() < 0.5) master['m' + i] = { sku: R() < 0.3 ? s.toLowerCase() : s, color: R() < 0.5 ? pick(cols.SP!) : '', size: R() < 0.3 ? '99x99' : '', subtype: R() < 0.5 ? pick(subs) : '',
    listingStatus: pick(statuses), packOf: pick(['', '2', 'Pack of 4', '1']), articleType: pick(['Tablecloth', 'Napkin', '', 'Pillow Cover']) }; });
  const ledger: Obj = {};
  const stockSkus = [...skus.filter(() => R() < 0.6), 'ONLY-IN-INDIA-1'];
  stockSkus.forEach((s, i) => { ledger['l' + i] = { sku: s, txnType: 'RECEIVE', qty: int(0, 400), createdAt: '2026-11-' + String(10 + (i % 18)).padStart(2, '0') + 'T05:00:00Z' }; });
  stockSkus.slice(0, 5).forEach((s, i) => { ledger['i' + i] = { sku: s, txnType: 'ISSUE', qty: int(0, 30), createdAt: '2026-12-0' + (1 + i) + 'T05:00:00Z' }; });
  const orders: Obj = {}, lines: Obj[] = [];
  const dates = ['', '2026-12-20', '05-01-2027', '2027-02-10', '2026-12-01', '2027-06-30', '2026-08-01', 'soon', '2027-02-30', '2026-11-15', '2027-01-20', '2027-03-05'];
  for (let i = 0; i < 6; i++) {
    const oid = 'SO-' + i, ls: Obj[] = [];
    for (let k = 0; k < 3; k++) { const s = pick(skus); ls.push({ sku: R() < 0.3 ? s.toLowerCase() : s, deliveryDate: pick(dates) }); }
    orders[R() < 0.5 ? 'k' + i : oid] = { _id: R() < 0.7 ? oid.toLowerCase() : undefined, deliveryDate: pick(['', '2026-12-25', '20/01/2027', '2027-01-15']), lines: R() < 0.5 ? ls : Object.fromEntries(ls.map((l, j) => ['x' + j, l])) };
  }
  for (let i = 0; i < 40; i++) {
    const s = pick(skus).toUpperCase(), oid = 'SO-' + int(0, 7), qty = int(1, 300);
    lines.push({ sku: s, orderNo: oid, orderDate: pick(['2026-11-20', '15-11-2026', '']), open: R() < 0.8, qty, pressed: R() < 0.3 ? qty + 5 : int(0, qty) });
  }
  const sup: Obj = {}; skus.forEach(s => { if (R() < 0.15) sup[s.toUpperCase()] = pick(statuses); });
  const proj: Obj = {}; skus.forEach(s => { if (R() < 0.3) proj[s.toUpperCase() + '|' + pick(['2026-12', '2027-01', '2027-02', '2027-03'])] = pick([0, 40, 200, '', null, '75']); });
  const disc: Obj = {}; skus.forEach(s => { if (R() < 0.05) disc[s.toUpperCase()] = true; });
  const hidden: Obj = {}; skus.forEach(s => { if (R() < 0.08) hidden[s.toUpperCase()] = 1; });
  const usSkus = R() < 0.25 ? [] : skus.filter(() => R() < 0.7).map(s => (R() < 0.3 ? s.toLowerCase() : s));
  return { data: { pt_fgiLedger: ledger, pt_masterDB: master, pt_salesOrders: orders }, lines, R,
    feed: { snapshot: snap as any, statusOverride: sup, disc, projOverride: proj, hidden, usSkus } };
}

function randomQuery(fx: Fx, seedPick: number): Partial<ReplQuery> & Obj {
  const R = fx.R, pick = <T,>(l: readonly T[]): T => l[Math.floor(R() * l.length)]!;
  const rows: Obj[] = [...fx.feed.snapshot.SP!.rows, ...fx.feed.snapshot.CPC!.rows];
  const some = (k: string, n: number): string[] => [...new Set(Array.from({ length: n }, () => String(pick(rows)[k] ?? '')).filter(Boolean))];
  const q: Obj = { proj: pick(['a', 'f', '0']), horizon: pick([3, 6, 9, 12]), brand: pick(['ALL', 'ALL', 'SP', 'CPC']), lead: { ...DEFAULT_LEAD, disp: pick([0, 3, 10]), sea: pick([30, 80]), prod: pick([0, 45]), air: 15 },
    market: pick(['us', 'all']), supply: R() < 0.5, limit: MAX_LIMIT };
  const n = seedPick % 12;
  if (n === 1) q.cover = pick(['outsell', 'outdead', '15', '30', '45', '60', 'ok']);
  if (n === 2) q.topOnly = true;
  if (n === 3) q.need = pick(['air', 'sea', 'any', 'out', 'awdmove', 'projman']);
  if (n === 4) { q.cat = [pick(['A', 'B', 'C', 'D'])]; q.send = [pick(['Air+Sea', 'Air', 'Sea', 'AWD', 'OK', 'Stopped'])]; }
  if (n === 5) { q.subcat = some('subcat', 2); q.color = some('color', 3); }
  if (n === 6) { q.q = pick(['r', 'tc', 'b0', 'p', '60x']); q.status = ['Listed', ...some('status', 1)]; }
  if (n === 7) q.showHidden = true;
  if (n === 8) { q.cover = pick(['outsell', '30', 'ok']); q.topOnly = true; q.need = 'any'; }
  const sorts = ['avgSale', 'sku', 'coverDos', 'totalStock', 'reqAir', 'reqSea', 'airIndia', 'seaIndia', 'indiaStock', 'inProd', 'fc0exc', 'fc1proj', 'fc0oh', 'fc1ind', 'fc2prd', 'fc1new',
    'fcLate', 'remark', 'category', 'decision', 'brand', 'last90', 'status', 'rec:' + REC_COLS[1], 'subcat', 'l90amt', 'warehouse', 'fulfillable', 'asin'];
  q.sort = pick(sorts); q.dir = pick(['asc', 'desc']);
  return q;
}

/* ---------------- the page, loaded in a sandbox with a frozen clock ---------------- */
const COVER_BTN = ['', 'outsell', 'outdead', '15', '30', '45', '60', 'ok'];
function pageSandbox(fx: Fx, st: ReturnType<typeof buildReplState>, q: ReplQuery) {
  class FakeDate extends Date {
    constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(NOW); }
    static override now() { return NOW; }
  }
  const noise = { log() {}, warn() {}, error: console.error };
  const ctx: any = vm.createContext({ console: noise, Date: FakeDate, performance: { now: () => 0 }, requestAnimationFrame: () => 0 });
  const els: Record<string, any> = {};
  const mkEl = (value: any = ''): any => ({ value, innerHTML: '', textContent: '', title: '', style: {}, dataset: {}, querySelectorAll: () => [], querySelector: () => null,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false } });
  const buttons = COVER_BTN.map(c => Object.assign(mkEl(), { dataset: { cover: c } }));
  ctx.$ = (id: string) => els[id] || (els[id] = id === 'rCoverSeg' ? Object.assign(mkEl(), { querySelectorAll: () => buttons }) : mkEl());
  const ms = src('core/multi-select-filter.js'), st0 = src('core/setup.js'), rp = src('replenishment/replenishment.js'), ta = src('replenishment/top-asin.js');
  const ip = src('replenishment/in-production.js'), po = src('orders/production-to-shipping.js'), ind = src('replenishment/india-projection.js'), pr = src('replenishment/priority.js');
  const rt = src('replenishment/revenue-target.js');
  vm.runInContext([
    line(st0, 'const nf ='), line(st0, 'const esc ='), line(st0, 'const BRAND_NAME ='), line(st0, 'let LEAD ='),
    line(src('core/gates.js'), 'const obUC = s =>'),
    'let INDIA_STOCK = {}, INDIA_LOADED = true, INDIA_ROWS = [], INDIA_AT = null, INDIA_CACHED = false; let REPL = { SP: null, CPC: null }; let PTG = { mdb: [] };',
    'let STATUS_OVR = {}, DISC = {}, PROJ_OVR = {}; let FC_PLAN = [], FC_CACHE = new Map(), FC_CACHE_SIG = "", PROJ_VER = 0; var FC_SEASON = true, FC_HAND = true, FC_ARTCOL = false;',
    'let SOX = { rows: null }, LINES = [], IN_LAST = [], INPROD_ROWS = []; const ordLines = () => LINES; function ptPeek(k) { return PTG[k]; }',
    'let MDBMAP = new Map(); const mdbOf = sku => MDBMAP.get(obUC(sku)); function nlAutoOf() { throw new Error("nlAutoOf must not be reached"); }',
    'var ME = {}; let ACCESS_ERR = ""; let HIDDEN = {}, REPL_SHOW_HIDDEN = false, US_SKUS = new Set(), US_ONLY = true, US_HIDDEN = 0, US_LOADED = true, US_AT = null;',
    'let R_COVER = "", R_TOP_ONLY = false, R_VER = 0, R_ROWS_CACHE = { sig: "", rows: null, usHidden: 0 }, R_ALL_ROWS = [], R_SORT = { k: "avgSale", dir: -1 }, R_RENDER = { rows: [], defs: [] };',
    'let PROD_LOADED = true, INPROD_LOADED = true, INPROD_READY = {}, INPROD_GUESSED = {}, LANE_CTX = null;',
    'const MS = { rCat: { sel: new Set(), sig: "", opts: [] }, rSubcat: { sel: new Set(), sig: "", opts: [] }, rColor: { sel: new Set(), sig: "", opts: [] }, rStatus: { sel: new Set(), sig: "", opts: [] }, rSend: { sel: new Set(), sig: "", opts: [] } };',
    'function msPaint() {} function fillReplFilters() {} const replMaster = () => true; function replFillFromMaster() { return 0; } function replMasterLoad() {}',
    'const fcSeasonTip = () => ""; const thumbUrl = u => u; const rMsg = () => {};',
    line(ta, 'const REPL_STOP_RE'), line(ta, 'const isDisc'), fn(ta, 'function buildIndiaMap()'),
    line(ms, 'const FC_DEFAULT_MONTHS = 9;'), line(ms, 'const fcMonths ='), line(ms, 'const MON_ABBR ='), fn(ms, 'function fcFor(r)'), fn(ms, 'function parseMonthLabel(s)'),
    fn(ms, 'function buildFcPlan(recCols)'), fn(ms, 'function awdArrivalIdx(r, plan)'), fn(ms, 'function projOvrOf(sku, monthKey)'),
    line(ms, 'const FC_SEASON_MIN = 0.5'), fn(ms, 'function fcSeasonBase(r)'), fn(ms, 'function fcSeasonOf(r, p, i, base)'),
    upto(ms, 'const AC_FAMILIES = [', '];'), fn(ms, 'function acFamily(r)'), fn(ms, 'function replForecast(r, plan)'),
    line(ms, 'const msHas ='), fn(ms, 'function msRefine(id, vals)'), line(ms, 'let R_PMAP = {};'), line(ms, 'let SUPPLY_COLS = true;'), fn(ms, 'function supplyPlan(r)'),
    line(rp, 'const fcViewSet = v =>'), line(rp, 'let REPL_MDB_IX'), upto(rp, 'const replMasterRow = sku => {', '\n};'), fn(rp, 'function replMasterSync()'),
    fn(rp, 'function replMode(r)'), fn(rp, 'function stockState(r)'), fn(rp, 'function applyStatus(r)'), fn(rp, 'function replReq(r)'), line(rp, 'const MIN_SHIP'),
    fn(rp, 'function replIndiaAlloc(r)'), fn(rp, 'function replRemark(r)'),
    src('replenishment/projection-method.js'), src('replenishment/shared-lookups.js'),
    line(ip, 'const DAY_MS ='), line(ip, 'const midnightMs ='), line(ip, 'const MON_CAP ='), fn(ip, 'function dShort(ms)'), fn(ip, 'function inProdMap()'), fn(ip, 'function inProdReadyMap()'),
    fn(ip, 'function buildLaneCtx()'), fn(ip, 'function shipFromMs(key, C)'), fn(ip, 'function fcLanes(r, fc)'), fn(ip, 'function isStopped(x)'),
    upto(src('replenishment/purchase-orders.js'), 'const indiaNum = sku => {', '\n};'),
    line(pr, 'const skuKey = v =>'), fn(pr, 'function isHiddenSku(sku)'), upto(pr, 'const usHasProof = r =>', ';'), fn(pr, 'function isNonUsSku(r)'), fn(pr, 'function skuOutOfScope(r)'),
    fn(pr, 'function dropOutOfScope(rows)'), fn(pr, 'function markTopSellers(rows)'), fn(pr, 'function coverBucket(r, sold90)'),
    line(src('orders/sales-orders.js'), 'const soLines = o =>'), fn(po, 'function pdIso(v)'), fn(po, 'function ordDueIndex()'), fn(po, 'function ordProdRows()'),
    fn(ind, 'function inProdArrivalMonth(readyStr)'), 'let REPL_DIRTY = false;', fn(rt, 'function renderRepl()'),
  ].join('\n'), ctx);
  const J = (x: unknown) => JSON.parse(JSON.stringify(x));
  const call = (code: string, vars: Obj = {}) => { Object.assign(ctx, vars); return vm.runInContext(code, ctx); };
  const snap = fx.feed.snapshot as Obj, base = st.base;
  call('REPL.SP = __sp; REPL.CPC = __cpc; PTG.mdb = __mdb; MDBMAP = new Map(); __mdb.forEach(r => { if (r && r.sku) { const k = obUC(r.sku); if (!MDBMAP.has(k)) MDBMAP.set(k, r); } });', {
    __sp: J(snap.SP), __cpc: J(snap.CPC), __mdb: J(Object.values(fx.data.pt_masterDB)) });
  call('STATUS_OVR = __a; DISC = __b; PROJ_OVR = __c; INDIA_ROWS = __d; buildIndiaMap(); LINES = __l; SOX.rows = __so; Object.assign(LEAD, __lead); HIDDEN = __h; US_SKUS = new Set(__us);', {
    __a: J(fx.feed.statusOverride), __b: J(fx.feed.disc), __c: J(fx.feed.projOverride), __d: J(base.india), __l: J(fx.lines),
    __so: J(Object.keys(fx.data.pt_salesOrders).map(k => Object.assign({ _key: k }, fx.data.pt_salesOrders[k]))), __lead: q.lead, __h: J(fx.feed.hidden || {}),
    __us: [...(fx.feed.usSkus || [])].map(s => String(s).trim().toUpperCase()) });
  call('replMasterSync(); INPROD_ROWS = ordProdRows();');
  els.rHorizon = Object.assign(mkEl(String(q.horizon))); els.rBrand = mkEl(q.brand); els.rMarket = mkEl(q.market === 'us' ? '1' : '0'); els.rSupply = mkEl(q.supply ? '1' : '');
  els.rNeed = mkEl(q.need); els.rFilter = mkEl(q.q);
  call('fcViewSet(__v); FC_CACHE = new Map(); FC_CACHE_SIG = ""; US_ONLY = __uo; R_COVER = __cv; R_TOP_ONLY = __to; REPL_SHOW_HIDDEN = __sh; R_SORT = { k: __sk, dir: __sd };'
    + ' R_ROWS_CACHE = { sig: "", rows: null, usHidden: 0 };'
    + ' MS.rCat.sel = new Set(__cat); MS.rSubcat.sel = new Set(__sub); MS.rColor.sel = new Set(__col); MS.rStatus.sel = new Set(__sta); MS.rSend.sel = new Set(__sen);', {
    __v: q.proj, __uo: q.market === 'us', __cv: q.cover, __to: q.topOnly, __sh: q.showHidden, __sk: q.sort, __sd: q.dir === 'desc' ? -1 : 1,
    __cat: q.cat, __sub: q.subcat, __col: q.color, __sta: q.status, __sen: q.send });
  return { call, J, els, buttons, ctx };
}

const moneyK = (n: number): string => n >= 10000 ? '$' + Math.round(n / 1000).toLocaleString('en-US') + 'k' : n >= 1000 ? '$' + (n / 1000).toFixed(1) + 'k' : '$' + Math.round(n).toLocaleString('en-US');
const num = (s: string): number => Number(s.replace(/,/g, ''));

const fullQuery = (over: Obj): ReplQuery => { const c = checkReplQuery({ limit: MAX_LIMIT, ...over }) as any; assert.ok(c.q, JSON.stringify(c)); return c.q; };
const stateOf = (fx: Fx) => buildReplState(fx.data, fx.feed, fx.lines, NOW);

test('paths: the registers this read needs', () => {
  assert.deepEqual([...replenishmentPaths].sort(), ['pt_fgiLedger', 'pt_masterDB', 'pt_salesOrders']);
});

test('supplyPlan, hand-checked: India first, then the batch once it lands, a batch still to land makes the shortfall LATE not fresh', () => {
  // need 10, 20, 5, 30 ; India 15 ; 12 in production landing in month 2
  const s = supplyPlan([{ exc: -10 }, { exc: -20 }, { exc: -5 }, { exc: -30 }], 4, 15, { qty: 12, ready: '2027-01-01' }, 2);
  assert.deepEqual(s.m, [
    { india: 10, needProd: 0, prod: 0, late: 0, fresh: 0 },
    { india: 5, needProd: 15, prod: 0, late: 12, fresh: 3 },      // India is gone; 12 coming later -> late, only 3 is fresh
    { india: 0, needProd: 5, prod: 5, late: 0, fresh: 0 },        // the batch has landed: 5 of its 12
    { india: 0, needProd: 30, prod: 7, late: 0, fresh: 23 },
  ]);
  assert.equal(s.indiaLeft, 0); assert.equal(s.prodLeft, 0); assert.equal(s.prodQty, 12);
  // no usable date (-1): the whole batch counts as "coming later" for every short month
  // (page quirk kept: the batch is never used up by "late", so it is counted in full against EVERY short month)
  const u = supplyPlan([{ exc: -10 }, { exc: -10 }], 2, 0, { qty: 15, ready: '' }, -1);
  assert.deepEqual(u.m.map(m => [m.late, m.fresh]), [[10, 0], [10, 0]]);
  // after the horizon (arrival = months): same
  const a = supplyPlan([{ exc: -4 }], 1, 0, { qty: 3, ready: 'x' }, 1);
  assert.deepEqual([a.m[0]!.late, a.m[0]!.fresh, a.m[0]!.prod], [3, 1, 0]);
});

test('fcLanes, hand-checked: sea if it can still land, else air, else late; air-excluded can never fly', () => {
  const D = DAY_MS;
  const C = { today: 0, ready0: 0, readyNew: 45 * D, disp: 3 * D, air: 15 * D, sea: 80 * D, needBy: [0, 100 * D, 200 * D] };
  const fc = [{ exc: -5 }, { exc: -6 }, { exc: -7 }];
  const none = fcLanes({ sku: 'X' }, fc, C, () => 0, new Map());              // nothing anywhere: leaves at 48 days
  assert.deepEqual([none.by, none.sea, none.air, none.late, none.from], [['late', 'air', 'sea'], 7, 6, 5, 48 * D]);
  assert.deepEqual(none.byDate, [-15 * D, 85 * D, 120 * D]);
  const ex = fcLanes({ sku: 'X', airExcluded: true }, fc, C, () => 0, new Map());
  assert.deepEqual([ex.by, ex.late, ex.air], [['late', 'late', 'sea'], 11, 0]);
  assert.deepEqual(ex.byDate, [-80 * D, 20 * D, 120 * D]);                    // the deadline that has gone is the sea one
  const stock = fcLanes({ sku: ' x ' }, fc, C, k => (k === 'X' ? 9 : 0), new Map());   // India stock: leaves at 3 days
  assert.deepEqual(stock.by, ['late', 'sea', 'sea']);
  const made = fcLanes({ sku: 'x' }, fc, C, () => 0, new Map([['X', 10 * D]]));     // ready in 10 days: leaves at 13
  assert.equal(made.from, 13 * D);
});

test('small rules: stockState, India share (nothing under 5 ships), status override, cover buckets, top sellers', () => {
  assert.equal(stockState({ totalStock: 0, awdAvail: 0 }), 'out'); assert.equal(stockState({ totalStock: 5, airQty: 1 }), 'low');
  assert.equal(stockState({ totalStock: 5, airDos: 0, seaDos: 30 }), 'low'); assert.equal(stockState({ totalStock: 5, airDos: 0, seaDos: 31 }), 'ok');
  const req = { air: 10, sea: 20, awd: 0 };
  assert.deepEqual(replIndiaAlloc({ sku: 'a' }, req, k => (k === 'A' ? 12 : 0)), { india: 12, airInd: 10, seaInd: 0 });   // sea would get the 2 left: under 5 -> 0
  assert.deepEqual(replIndiaAlloc({ sku: 'a', airExcluded: true }, req, () => 12), { india: 12, airInd: 0, seaInd: 12 });
  assert.deepEqual(replIndiaAlloc({ sku: 'a' }, { air: 4, sea: 0, awd: 0 }, () => 100), { india: 100, airInd: 0, seaInd: 0 });
  const r: Obj = { sku: ' abc ', status: ' Listed ', stopped: false };
  applyStatus(r, { ABC: 'Discontinue' }, {}); assert.deepEqual([r.status, r.stopped, r._statusManual, r.stopReason], ['Discontinue', true, true, 'Manually set to "Discontinue"']);
  const r2: Obj = { sku: 'q', status: 'Listed', stopped: true }; applyStatus(r2, { Q: 'Listed' }, {}); assert.equal(r2.stopped, false);   // an override to Listed clears a stop
  const r3: Obj = { sku: 'q', status: 'x' }; applyStatus(r3, {}, { Q: true }); assert.deepEqual([r3.stopped, r3.stopReason], [true, 'Manually discontinued']);
  const sold = (x: Obj) => x.last90 > 0;
  assert.deepEqual([{ _state: 'out', last90: 1 }, { _state: 'out', last90: 0 }, { coverDos: null }, { coverDos: 15 }, { coverDos: 16 }, { coverDos: 46 }, { coverDos: 61 }].map(x => coverBucket(x, sold)),
    ['outsell', 'outdead', 'ok', '15', '30', '60', 'ok']);
  const rows: Obj[] = [{ brand: 'SP', monthlyAmt: 50 }, { brand: 'SP', monthlyAmt: 30 }, { brand: 'SP', monthlyAmt: 20 }, { brand: 'CPC', monthlyAmt: 0 }];
  markTopSellers(rows); assert.deepEqual(rows.map(x => x._top), [true, true, false, false]);       // 50 is under 60% of 100, 50+30 reaches it; a brand with no revenue has none
  const rows2: Obj[] = [{ brand: 'SP', monthlyAmt: 70 }, { brand: 'SP', monthlyAmt: 30 }];
  markTopSellers(rows2); assert.deepEqual(rows2.map(x => x._top), [true, false]);
});

test('inProdReadyMap: the earliest date wins; no usable date is ASSUMED to take a production cycle and is marked', () => {
  const today = istToday(NOW);
  const m = inProdReadyMap([{ sku: 'a', qty: 5, ready: '2027-01-10' }, { sku: 'A', qty: 5, ready: '2027-01-05' }, { sku: 'b', qty: 5, ready: '' }, { sku: 'c', qty: 0, ready: '2027-01-01' },
    { sku: 'd', qty: 3, ready: '2027-13-01' }], 45, today);
  assert.equal(m.ready.get('A'), Date.UTC(2027, 0, 5) - 5.5 * 3600_000);
  assert.deepEqual([...m.guessed].sort(), ['B', 'D']); assert.equal(m.ready.has('C'), false);
  assert.equal(m.ready.get('B'), Date.UTC(2026, 11, 12) - 5.5 * 3600_000 + 45 * DAY_MS);
});

test('the screen equals the page: 40 random worlds x 8 questions (rows, order, totals, summary, buckets, filters, options)', { skip: skipWhy }, () => {
  let refused = 0, compared = 0, withLate = 0, withFresh = 0, withProd = 0, filtered = 0, tops = 0, hiddenShown = 0, usHid = 0, lanesSeen = new Set<string>();
  for (let seed = 1; seed <= 40; seed++) {
    const fx = fixture(seed), st = stateOf(fx);
    for (let k = 0; k < 8; k++) {
      const over = randomQuery(fx, seed * 3 + k * 5);
      const q = fullQuery(over), mine = answer(st, q) as any;
      const P = pageSandbox(fx, st, q);
      P.call('renderRepl()');
      const defs: string[] = P.call('R_RENDER.defs.map(d => d.k)');
      const pageRows: Obj[] = P.J(P.call('R_RENDER.rows'));
      if (!mine.ok) {                            // the page falls back to Avg/day for a column that is not in this view; the server refuses it
        assert.match(mine.error, /sort column/, `seed ${seed}: ${mine.error}`); assert.ok(!defs.includes(q.sort), `seed ${seed}: page has ${q.sort} but the server refused it`); refused++;
        continue;
      }
      assert.ok(defs.includes(q.sort), `seed ${seed}: server accepted ${q.sort}, the page has no such column`);
      assert.deepEqual(mine.rows.map((r: Obj) => r.sku), pageRows.map(r => r.sku), `seed ${seed} ${JSON.stringify(over)}: order`);
      assert.equal(mine.total, pageRows.length); assert.equal(mine.allRows, P.call('R_ALL_ROWS.length')); assert.equal(mine.usHidden, P.call('US_HIDDEN'));
      mine.rows.forEach((m: Obj, i: number) => {
        const p = pageRows[i]!;
        assert.equal(m.brand, p.brand);
        assert.deepEqual(P.J({ s: m.state, m: m.mode, t: m.top, sm: m.statusManual, st: !!m.stopped, sr: m.stopReason, status: m.status, req: m.req, ind: m.india, sup: m.supply }),
          P.J({ s: p._state, m: p._mode, t: p._top, sm: !!p._statusManual, st: !!p.stopped, sr: p.stopReason, status: p.status, req: p._req, ind: p._ind, sup: p._sup }), `seed ${seed} ${p.sku}: row`);
        assert.deepEqual(P.J(m.forecast), P.J(p._fc.map((f: Obj) => ({ oh: f.oh, proj: f.proj, exc: f.exc, manual: !!f.manual, typed: f.typed, auto: f.auto }))), `seed ${seed} ${p.sku}: forecast`);
        const L = p._lanes; assert.deepEqual(P.J(m.lanes), P.J({ air: L.air, sea: L.sea, late: L.late, by: L.by, byDate: L.byDate, from: L.from }), `seed ${seed} ${p.sku}: lanes`);
        assert.equal(m.remark, P.call('replRemark(__r).s', { __r: p }), `seed ${seed} ${p.sku}: remark`);
        assert.equal(m.indiaStock, P.call('INDIA_STOCK[String(__r.sku).toUpperCase()]', { __r: p }) ?? null);
        assert.equal(m.inProdGuessed, !!P.call('INPROD_GUESSED[skuKey(__r.sku)]', { __r: p }) && m.supply.prodQty > 0);
        for (const b of L.by) lanesSeen.add(b);
        if (L.late > 0) withLate++;
        if (p._sup.m.some((x: Obj) => x.fresh > 0)) withFresh++;
        if (p._sup.m.some((x: Obj) => x.late > 0 || x.prod > 0)) withProd++;
      });
      // subtotals: the page's own totals row (its columns that count, summed over every filtered row)
      const pageSub = P.J(P.call('Object.fromEntries(R_RENDER.defs.filter(d => d.num && !d.noTotal).map(d => [d.k, R_RENDER.rows.reduce((s, r) => s + (Number(d.map ? d.map(r) : r[d.k]) || 0), 0)]))'));
      assert.deepEqual(mine.subtotals, pageSub, `seed ${seed}: subtotals`);
      // buckets on the buttons
      COVER_BTN.forEach((c, i) => {
        const m = /· (\d+)$/.exec(String(P.buttons[i].textContent)); assert.ok(m, 'button text ' + P.buttons[i].textContent);
        assert.equal(mine.cover[c], Number(m![1]), `seed ${seed}: bucket "${c}"`);
      });
      // the top-seller note
      const tip = String(P.els.rTopNote.title), tm = /^(\S+) SKUs earn 60% of revenue · (\S+) empty · (\S+) under 60 days/.exec(tip);
      if (mine.top.n) { assert.ok(tm, tip); assert.deepEqual([mine.top.n, mine.top.out, mine.top.soon], [num(tm![1]!), num(tm![2]!), num(tm![3]!)]); } else assert.equal(tip, '');
      // the reorder summary: one row per brand
      const html = String(P.els.rKpis.innerHTML);
      const trs = [...html.matchAll(/<tr><td class="sc-bn">(.*?)<\/td>(.*?)<\/tr>/g)];
      assert.equal(trs.length, mine.kpis.length);
      trs.forEach((t, i) => {
        const kp = mine.kpis[i], body = t[2]!;
        const modes = [...body.matchAll(/<td class="sc-mode">([\d,]+)<\/td>/g)].map(x => num(x[1]!));
        assert.deepEqual(modes, [kp.air, kp.sea, kp.awd], `seed ${seed}: summary modes`);
        const cats = [...body.matchAll(/<td class="sc-cat">(.*?)<\/td>/g)].map(x => x[1]);
        assert.deepEqual(cats, ['A', 'B', 'C', 'D'].map(c => (kp.cats[c].n ? `${kp.cats[c].oos.toLocaleString('en-US')}/${kp.cats[c].n.toLocaleString('en-US')}` : '—')), `seed ${seed}: summary cats`);
        const topHtml = /<td class="sc-top">(.*?)<\/td>/.exec(body)![1];
        assert.equal(topHtml, kp.top.n ? `${kp.top.oos.toLocaleString('en-US')}/${kp.top.n.toLocaleString('en-US')}<div class="sc-sub">${moneyK(kp.top.rev)} of ${moneyK(kp.top.totalRev)}</div>` : '—', `seed ${seed}: summary top`);
        assert.equal(t[1], kp.name);
      });
      // what the pickers still offer
      assert.deepEqual(mine.options.subcat, P.J(P.call('MS.rSubcat.opts')), `seed ${seed}: subcat options`);
      assert.deepEqual(mine.options.color, P.J(P.call('MS.rColor.opts')), `seed ${seed}: color options`);
      assert.deepEqual(mine.options.status, P.J(P.call('MS.rStatus.opts')), `seed ${seed}: status options`);
      compared += pageRows.length; if (mine.total < mine.allRows) filtered++; tops += mine.top.n; if (q.showHidden) hiddenShown += pageRows.length; usHid += mine.usHidden;
    }
  }
  assert.ok(compared > 800 && withLate > 30 && withFresh > 100 && withProd > 100 && filtered > 40 && tops > 100 && hiddenShown > 5 && usHid > 5, `fixtures too thin: ${[compared, withLate, withFresh, withProd, filtered, tops, hiddenShown, usHid]}`);
  assert.ok(['sea', 'air', 'late', ''].every(x => lanesSeen.has(x)), 'lanes not all exercised: ' + [...lanesSeen]);
  assert.ok(refused < 60, 'too many questions refused for their sort column: ' + refused);
});

test('every sort column of the page gives the same order as the page (both directions)', { skip: skipWhy }, () => {
  for (const seed of [3, 8, 21]) {
    const fx = fixture(seed), st = stateOf(fx);
    for (const supply of [false, true]) {
      const q0 = fullQuery({ brand: 'ALL', horizon: 6, supply, market: 'all' });
      const keys: string[] = pageSandbox(fx, st, q0).call('(renderRepl(), R_RENDER.defs.map(d => d.k).filter(k => k !== "img"))');
      for (const sort of keys) for (const dir of ['asc', 'desc']) {
        const q = fullQuery({ brand: 'ALL', horizon: 6, supply, market: 'all', sort, dir }), mine = answer(st, q) as any;
        assert.equal(mine.ok, true, mine.error);
        const P = pageSandbox(fx, st, q); P.call('renderRepl()');
        assert.deepEqual(mine.rows.map((r: Obj) => r.sku + '|' + r.brand), P.J(P.call('R_RENDER.rows')).map((r: Obj) => r.sku + '|' + r.brand), `seed ${seed} sort ${sort} ${dir} supply ${supply}`);
      }
      if (!supply) assert.ok(!keys.includes('fc0ind'));
    }
  }
});

test('the master, the typed status, the forecast cache (second brand of a SKU reads the first one) agree with the page on a SKU in both brands', { skip: skipWhy }, () => {
  let dupSeen = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const fx = fixture(seed), st = stateOf(fx);
    const q = fullQuery({ brand: 'ALL', market: 'all', horizon: 6 }), mine = answer(st, q) as any;
    const P = pageSandbox(fx, st, q); P.call('renderRepl()');
    const pageRows: Obj[] = P.J(P.call('R_RENDER.rows'));
    const key = (r: Obj) => String(r.sku).trim().toUpperCase();
    const seen = new Map<string, Obj>();
    for (const m of mine.rows) { if (seen.has(key(m))) { dupSeen++; assert.deepEqual(m.forecast, seen.get(key(m))!.forecast, 'dup forecast'); } else seen.set(key(m), m); }
    assert.equal(pageRows.length, mine.rows.length);
  }
  assert.ok(dupSeen > 3, 'no SKU in both brands in the fixtures');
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
  const svc = new ReplenishmentService({ cache, repl: async () => fx.feed, orderLines: async () => ({ lines: fx.lines }), now: () => t, ...over });
  return { svc, cache, setNow: (n: number) => { t = n; } };
};

test('checkReplQuery: defaults, limits and plain refusals', () => {
  const ok: any = checkReplQuery({});
  assert.equal(ok.q.proj, 'a'); assert.equal(ok.q.horizon, 9); assert.deepEqual(ok.q.lead, DEFAULT_LEAD); assert.equal(ok.q.limit, 200); assert.equal(ok.q.sort, 'avgSale'); assert.equal(ok.q.dir, 'desc');
  assert.equal(ok.q.market, 'us'); assert.equal(ok.q.supply, false);
  for (const [x, re] of [
    [[], /object/], [{ proj: 's' }, /new-SKU model/], [{ proj: '1' }, /new-SKU model/], [{ proj: 'q' }, /proj must be/], [{ horizon: 0 }, /horizon/], [{ horizon: 25 }, /horizon/],
    [{ lead: { sea: -1 } }, /lead\.sea/], [{ lead: 3 }, /lead must be/], [{ brand: 'X' }, /brand must be/], [{ market: 'eu' }, /market must be/], [{ supply: 'yes' }, /supply must be/],
    [{ cover: '7' }, /cover must be/], [{ need: 'lots' }, /need must be/], [{ q: 5 }, /q must be text/], [{ q: 'x'.repeat(201) }, /too long/], [{ cat: 'A' }, /cat must be a list/],
    [{ subcat: [5] }, /subcat must be a list/], [{ color: new Array(101).fill('a') }, /too many/], [{ dir: 'up' }, /dir must be/], [{ offset: -1 }, /offset/], [{ limit: 0 }, /limit/], [{ limit: MAX_LIMIT + 1 }, /limit/],
  ] as [unknown, RegExp][]) { const c: any = checkReplQuery(x); assert.match(String(c.error), re, JSON.stringify(x)); }
  assert.equal((checkReplQuery({ brand: 'cpc' }) as any).q.brand, 'CPC');
});

test('the service answers, pages, and caches the registers read for 30 seconds; an unknown sort column is refused', async () => {
  const fx = fixture(5), { svc, cache, setNow } = serviceOf(fx);
  const a: any = await svc.query({ market: 'all', limit: 5 });
  assert.equal(a.ok, true, a.error); assert.ok(a.total > 5); assert.equal(a.rows.length, 5); assert.equal(a.at, new Date(NOW).toISOString());
  assert.equal(a.cover[''], a.allRows); assert.equal(Object.values(a.cover).reduce((s: number, n: any) => s + n, 0), a.allRows * 2);
  const b: any = await svc.query({ market: 'all', limit: 5, offset: 5 });
  assert.equal(b.offset, 5); assert.deepEqual(b.rows.map((r: any) => r.sku + r.brand).filter((k: string) => a.rows.some((x: any) => x.sku + x.brand === k)), []);
  assert.equal(cache.calls, 1);
  const bad: any = await svc.query({ sort: 'nope' }); assert.equal(bad.ok, false); assert.match(bad.error, /sort column/);
  const noSupply: any = await svc.query({ sort: 'fc0ind' }); assert.equal(noSupply.ok, false);
  const withSupply: any = await svc.query({ sort: 'fc0ind', supply: true }); assert.equal(withSupply.ok, true, withSupply.error); assert.ok('fc0ind' in withSupply.subtotals);
  setNow(NOW + 31_000);
  await svc.query({}); assert.equal(cache.calls, 2);
});

test('refusals: season views, no rows, no snapshot for the brand, hidden list not given, order lines that are not a list, a ledger that was not read', async () => {
  const fx = fixture(9);
  const season: any = await serviceOf(fx).svc.query({ proj: 's' }); assert.equal(season.ok, false); assert.match(season.error, /new-SKU/);
  const empty: any = await serviceOf(fx, { repl: async () => ({ snapshot: { SP: { rows: [] }, CPC: null } }) }).svc.query({}); assert.equal(empty.ok, false); assert.match(empty.error, /no rows/);
  const noCpc = { ...fx.feed, snapshot: { SP: fx.feed.snapshot.SP, CPC: null } } as ReplScreenFeed;
  const nb: any = await serviceOf(fx, { repl: async () => noCpc }).svc.query({ brand: 'CPC' }); assert.equal(nb.ok, false); assert.match(nb.error, /no Replenishment snapshot for CPC/);
  const onlySp: any = await serviceOf(fx, { repl: async () => noCpc }).svc.query({ market: 'all' }); assert.equal(onlySp.ok, true); assert.equal(onlySp.kpis.length, 1);
  const noHidden = { ...fx.feed, hidden: null, usSkus: null } as ReplScreenFeed;
  const sh: any = await serviceOf(fx, { repl: async () => noHidden }).svc.query({ showHidden: true }); assert.equal(sh.ok, false); assert.match(sh.error, /hidden-SKU list was not given/);
  const plain: any = await serviceOf(fx, { repl: async () => noHidden }).svc.query({}); assert.equal(plain.ok, true);
  assert.ok(plain.notes.some((n: string) => /hidden-SKU list was not given/.test(n)) && plain.notes.some((n: string) => /US listing snapshot was not given/.test(n)));
  const noLines: any = await serviceOf(fx, { orderLines: async () => ({ nope: 1 }) }).svc.query({}); assert.equal(noLines.ok, false); assert.match(noLines.error, /not a list/);
  const noLedger = serviceOf(fx); delete noLedger.cache.data.pt_fgiLedger;
  const nl: any = await noLedger.svc.query({}); assert.equal(nl.ok, false); assert.match(nl.error, /pt_fgiLedger was not read/);
  const badHidden: any = await serviceOf(fx, { repl: async () => ({ ...fx.feed, hidden: [] }) }).svc.query({}); assert.equal(badHidden.ok, false);
});

test('a failed register read, an incomplete first read, a thrown provider and a slow provider never throw; a good copy is served stale for a while', async () => {
  const fx = fixture(11);
  const failing = serviceOf(fx); failing.cache.failed = ['pt_fgiLedger'];
  const f: any = await failing.svc.query({}); assert.equal(f.ok, false); assert.match(f.error, /pt_fgiLedger/);
  const inc = serviceOf(fx); inc.cache.complete = false;
  const i: any = await inc.svc.query({}); assert.equal(i.ok, false); assert.match(i.error, /incomplete/);
  const thrown: any = await serviceOf(fx, { repl: async () => { throw new Error('firestore down'); } }).svc.query({}); assert.equal(thrown.ok, false); assert.match(thrown.error, /firestore down/);
  const slow: any = await serviceOf(fx, { timeoutMs: 20, orderLines: () => new Promise(() => {}) }).svc.query({}); assert.equal(slow.ok, false); assert.match(slow.error, /did not answer/);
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

test('two questions at the same moment share one read; too many rows are refused; a figure that is not a number is refused', async () => {
  const fx = fixture(13); let reads = 0;
  const { svc } = serviceOf(fx, { repl: async () => { reads++; await new Promise(r => setTimeout(r, 15)); return fx.feed; } });
  const [a, b]: any[] = await Promise.all([svc.query({}), svc.query({ proj: 'f' })]);
  assert.equal(a.ok && b.ok, true); assert.equal(reads, 1);
  const big: any = await serviceOf(fx, { orderLines: async () => ({ lines: new Array(400_001).fill({ open: false }) }) }).svc.query({});
  assert.equal(big.ok, false); assert.match(big.error, /too many order lines/);
  const nan = fixture(15); const r0 = nan.feed.snapshot.SP!.rows[0] as any;
  r0.totalStock = Infinity; nan.data.pt_masterDB = {};
  const n: any = await serviceOf(nan).svc.query({ market: 'all', limit: 600 });
  assert.equal(n.ok, false); assert.match(n.error, /not a number/);
});
