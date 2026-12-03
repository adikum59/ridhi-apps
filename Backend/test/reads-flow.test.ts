import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFlowQuery, flowSelect, loadFlowPage, FlowReadService, flowSources, FLOW_MAX_LIMIT } from '../src/erp/reads/flow.ts';

/* A tiny built page with the flow functions shaped as the real ones (flow-core.js / flow-view.js). */
const PAGE = `<script type="module">
/* ================= PRODUCTION TRACKER */
let PTG = {}, PT = {}, QC = {}, SOX = {}, MDBX = {}, FLOW = {}, ORD = {}, ORD_IX = {}, FAB = {}, FGI = {}, VO = {}, ODR = {};
const FLOW_REAL = true;
const FLOW_BUCKETS = [['ppc'], ['cut'], ['done'], ['new']];
let FLOW_C = { rows: null };
function ptList(raw) { return raw ? Object.values(raw) : []; }
function ordLines() { return (PTG.ob || []).map(r => ({ orderNo: r.orderNo, sku: r.sku, qty: r.qty, orderDate: r.d || '', src: r.src || '', color: r.color || '' })); }
function flowTestLines() { return []; }
function flowState(r) { const p = (FLOW.ppc || {})[r.orderNo + '__' + r.sku]; return { key: r.orderNo + '__' + r.sku, plan: p || null, bucket: p ? (p.cut ? 'done' : 'cut') : 'ppc' }; }
function flowRows() { if (FLOW_C.rows) return FLOW_C.rows; const rows = ordLines().map(r => ({ r, s: flowState(r), recent: r.d >= '2099' })).filter(x => x.s.bucket !== 'done'); FLOW_C = { rows }; return rows; }
const flowInView = (view, s) => s.bucket === view;
const flowSrcOf = x => { const s = String(x.r.src || '').trim(), pre = String(x.r.orderNo || '').split('-')[0]; return s && s.toUpperCase() !== 'SO' ? s : (pre || s); };
function flowFacet(x) { return { fab: '', prn: '' }; }
const flowFiltPass = (x, f) => (!f.po || x.r.orderNo === f.po) && (!f.col || x.r.color === f.col);
function flowCounts(rows) { const n = {}; FLOW_BUCKETS.forEach(b => { n[b[0]] = 0; }); rows.forEach(({ s }) => { if (n[s.bucket] != null) n[s.bucket]++; }); return n; }
function flowTestOnly() { return false; }
function flowTestsOn() { return true; }
function flowEmbSplit() {}
/* ================= SHOPIFY ORDERS & ADJUSTMENTS */
</script>`;
const pagePath = () => {
  let d: string;
  try { d = mkdtempSync(join(tmpdir(), 'fl-')); }
  catch { const base = join(import.meta.dirname, '.tmp'); mkdirSync(base, { recursive: true }); d = mkdtempSync(join(base, 'fl-')); }
  const p = join(d, 'index.html'); writeFileSync(p, PAGE); return p;
};
const OB = {
  a: { orderNo: 'AMZ-1', sku: 'S1', qty: 5, d: '2026-11-02', color: 'Red' },
  b: { orderNo: 'SHP-2', sku: 'S2', qty: 1, d: '2026-11-01', color: 'Blue' },
  c: { orderNo: 'AMZ-3', sku: 'S3', qty: 2, d: '2026-11-03' },
  e: { orderNo: 'AMZ-4', sku: 'S4', qty: 2, d: '2026-11-04' },
};
const PPC = { 'AMZ-3__S3': { fabric: { name: 'F' } }, 'AMZ-4__S4': { cut: true } };
const service = (failed: string[] = []) => {
  const cache = { data: { pt_orderBook: OB, pt_ppc: PPC } as any, complete: true, refresh: async () => failed };
  return new FlowReadService({ cache, page: () => ({ path: pagePath(), sha: 'abcdef1234567890' }) });
};

test('the register list holds the order book and the flow registers', () => {
  for (const p of ['pt_orderBook', 'pt_ppc', 'pt_flowDemand', 'pt_flowChallans', 'pt_flowTest', 'pt_flowPrintOrders', 'pt_flowFgSend', 'pt_accReserve', 'pt_fabInvLedger', 'pt_baseDone'])
    assert.ok(flowSources.includes(p), p);
});

test('bad input is refused in plain words', () => {
  assert.match((checkFlowQuery({ limit: FLOW_MAX_LIMIT + 1 }) as any).error, /limit/);
  assert.match((checkFlowQuery({ offset: -2 }) as any).error, /offset/);
  assert.match((checkFlowQuery({ view: 'PPC; drop' }) as any).error, /bucket/);
  assert.match((checkFlowQuery({ filters: { age: 'x' } }) as any).error, /age/);
  assert.match((checkFlowQuery('nope') as any).error, /object/);
  const ok: any = checkFlowQuery({ q: '  AMZ ' });
  assert.equal(ok.q.view, 'ppc'); assert.equal(ok.q.q, 'amz'); assert.equal(ok.q.limit, FLOW_MAX_LIMIT);
});

test('the server gives the page\'s own rows for the same data', async () => {
  const s = service();
  const res: any = await s.query({ view: 'ppc' });
  assert.equal(res.ok, true); assert.equal(res.release, 'abcdef123456');
  // what renderFlow would draw: the page's flowRows on the same registers, bucket ppc, oldest order first
  const app = loadFlowPage(pagePath());
  app.set('PTG', { ob: app.list(OB) }); app.set('FLOW', { ppc: PPC });
  const own = app.call<any[]>('flowRows').filter(x => x.s.bucket === 'ppc').sort((a, b) => a.r.orderDate.localeCompare(b.r.orderDate));
  assert.deepEqual(res.rows.map((x: any) => x.r.orderNo), own.map(x => x.r.orderNo));
  assert.deepEqual(res.rows.map((x: any) => x.r.orderNo), ['SHP-2', 'AMZ-1']);
  assert.deepEqual(res.counts, { ppc: 2, cut: 1, done: 0, new: 0 });
  const cut: any = await s.query({ view: 'cut' });
  assert.deepEqual(cut.rows.map((x: any) => x.r.orderNo), ['AMZ-3']);
});

test('filters, search and paging', async () => {
  const s = service();
  assert.deepEqual(((await s.query({ filters: { src: 'SHP' } })) as any).rows.map((x: any) => x.r.orderNo), ['SHP-2']);
  assert.deepEqual(((await s.query({ filters: { col: 'Red' } })) as any).rows.map((x: any) => x.r.orderNo), ['AMZ-1']);
  assert.deepEqual(((await s.query({ q: 's1' })) as any).rows.map((x: any) => x.r.orderNo), ['AMZ-1']);
  const p: any = await s.query({ offset: 1, limit: 1 });
  assert.equal(p.total, 2); assert.equal(p.offset, 1); assert.deepEqual(p.rows.map((x: any) => x.r.orderNo), ['AMZ-1']);
});

test('a failed register read is said, never thrown', async () => {
  const res: any = await service(['pt_ppc']).query({});
  assert.equal(res.ok, false); assert.match(res.error, /not ready|pt_ppc/);
});

test('flowSelect keeps the "new" bucket to recent lines', () => {
  const app = loadFlowPage(pagePath());
  const all = [{ r: { orderNo: 'A', sku: 'x' }, s: { bucket: 'ppc' }, recent: true }, { r: { orderNo: 'B', sku: 'y' }, s: { bucket: 'ppc' }, recent: false }];
  const out = flowSelect(app, all, (checkFlowQuery({ view: 'new' }) as any).q);
  assert.deepEqual(out.rows.map((x: any) => x.r.orderNo), ['A']);
});
