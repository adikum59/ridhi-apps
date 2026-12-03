import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSoQuery, soRows, soWork, slimOrder, soBrandOf, SalesOrdersService, SO_MAX_LIMIT, salesOrdersSources } from '../src/erp/reads/sales-orders.ts';

/* A tiny built page: ptList keeps the key as _id, ordLines gives each book line its pressed figure. */
const PAGE = `<script type="module">
/* ================= PRODUCTION TRACKER */
let PTG = {}, PT = {}, QC = {}, SOX = {}, MDBX = {}, FLOW = {}, ORD = {}, ORD_IX = {};
function ptList(raw) { return raw ? Object.entries(raw).map(([k, v]) => Object.assign({ _id: k }, v)) : []; }
function ordLines() { return (PTG.ob || []).map(r => ({ orderNo: r.orderNo, sku: r.sku, qty: r.qty, pressed: r.pressed || 0 })); }
/* ================= SHOPIFY ORDERS & ADJUSTMENTS */
</script>`;
const pagePath = () => {
  let d: string;
  try { d = mkdtempSync(join(tmpdir(), 'so-')); }
  catch { const base = join(import.meta.dirname, '.tmp'); mkdirSync(base, { recursive: true }); d = mkdtempSync(join(base, 'so-')); }
  const p = join(d, 'index.html'); writeFileSync(p, PAGE); return p;
};

const SO = {
  'AMZ-0101-1-AIR': { status: 'approved', channel: 'AMZ', orderDate: '2026-11-02', buyerName: 'Asha',
    lines: [{ sku: 's1', qty: 6 }, { sku: 'S1', qty: 4 }, { sku: 'S2', qty: 5 }] },
  'B2B-0102-1': { status: 'submitted', channel: 'B2B', orderDate: '2026-11-20', saleMonth: '2026-12',
    lines: [{ sku: 'S3', qty: 2, brand: 'Acme' }, { sku: 'S4', qty: 1, brand: 'Zen' }, { sku: 'S5', qty: 1, brand: 'Kio' }] },
  'ONL-0103-1': { channel: 'ONL', orderDate: '1/10/2026', lines: { a: { sku: 'S9', qty: 3 } } },
};
const OB = { a: { orderNo: 'AMZ-0101-1-AIR', sku: 'S1', qty: 10, pressed: 7 } };
const CUT = { c1: { orderNo: 'amz-0101-1-air', sku: 's1', pieces: '12', rejected: true, rejPieces: '1' }, c2: { orderNo: 'AMZ-0101-1-AIR', sku: 'S2', pieces: 2 } };

const service = () => {
  const cache = { data: { pt_salesOrders: SO, pt_orderBook: OB, pt_cuttingData: CUT } as any, complete: true, refresh: async () => [] as string[] };
  return new SalesOrdersService({ cache, page: () => ({ path: pagePath(), sha: 'abcdef1234567890' }) });
};
const F = { ch: '', st: '', md: '', smo: '', d1: '', d2: '', q: '' };

test('bad input is refused in plain words', () => {
  assert.match((checkSoQuery({ filters: { st: 'weird' } }) as any).error, /status/);
  assert.match((checkSoQuery({ filters: { md: 'RAIL' } }) as any).error, /AIR or SEA/);
  assert.match((checkSoQuery({ filters: { d1: '02-11-2026' } }) as any).error, /Dates/);
  assert.match((checkSoQuery({ limit: SO_MAX_LIMIT + 1 }) as any).error, /limit/);
  assert.match((checkSoQuery({ offset: 1.5 }) as any).error, /offset/);
  assert.match((checkSoQuery('x') as any).error, /object/);
  const ok: any = checkSoQuery({ filters: { q: '  ACME ', ch: 'b2b', md: 'air' } });
  assert.deepEqual([ok.q.filters.q, ok.q.filters.ch, ok.q.filters.md, ok.q.limit], ['acme', 'B2B', 'AIR', SO_MAX_LIMIT]);
});

test('the page\'s sums: SKUs merged, cut net of rejects and capped, made from ordLines, missing from the book', () => {
  const orders = Object.entries(SO).map(([k, v]) => ({ _id: k, ...v }));
  const lines = Object.values(OB);
  const rows = soRows(orders, F, soWork(Object.values(CUT), lines), lines);
  assert.deepEqual(rows.map(r => r.o._id), ['B2B-0102-1', 'AMZ-0101-1-AIR', 'ONL-0103-1']);
  const amz = rows[1].s;
  assert.deepEqual([amz.skus, amz.lines, amz.qty, amz.cut, amz.press, amz.missing, amz.cutPct, amz.mfgPct], [2, 3, 15, 12, 7, 1, 80, 47]);
});

test('the server answers the same rows, filters and pages', async () => {
  const s = service();
  const all: any = await s.query({});
  assert.equal(all.ok, true); assert.equal(all.total, 3); assert.equal(all.all, 3); assert.equal(all.release, 'abcdef123456');
  assert.deepEqual(all.rows.map((r: any) => r.o._id), ['B2B-0102-1', 'AMZ-0101-1-AIR', 'ONL-0103-1']);
  assert.equal(all.rows[1].s.groups, undefined);                       // groups stay on the server
  assert.deepEqual(all.tiles, { pieces: 22, missing: 1 });
  assert.equal(soBrandOf(all.rows[0].o), 'Acme / Zen +1');              // slim order still names its brands
  const air: any = await s.query({ filters: { md: 'AIR' } });
  assert.deepEqual(air.rows.map((r: any) => r.o._id), ['AMZ-0101-1-AIR']);
  const b2b: any = await s.query({ filters: { ch: 'b2b', smo: '2026-12' } });
  assert.deepEqual(b2b.rows.map((r: any) => r.o._id), ['B2B-0102-1']);
  const draft: any = await s.query({ filters: { st: 'draft' } });
  assert.deepEqual(draft.rows.map((r: any) => r.o._id), ['ONL-0103-1']);
  const nov: any = await s.query({ filters: { d1: '2026-11-01', d2: '2026-11-10' } });
  assert.deepEqual(nov.rows.map((r: any) => r.o._id), ['AMZ-0101-1-AIR']);
  const bySku: any = await s.query({ filters: { q: 's9' } });
  assert.deepEqual(bySku.rows.map((r: any) => r.o._id), ['ONL-0103-1']);
  const p2: any = await s.query({ offset: 1, limit: 1 });
  assert.deepEqual([p2.total, p2.rows.length, p2.rows[0].o._id], [3, 1, 'AMZ-0101-1-AIR']);
  const bad: any = await s.query({ filters: { st: 'nope' } });
  assert.equal(bad.ok, false);
});

test('registers not read: an error answer, never a throw and never an empty list', async () => {
  const cache = { data: {} as any, complete: true, refresh: async () => ['pt_salesOrders'] };
  const s = new SalesOrdersService({ cache, page: () => ({ path: pagePath() }) });
  const out: any = await s.query({});
  assert.equal(out.ok, false); assert.match(out.error, /pt_salesOrders/);
});

test('sources and slim order', () => {
  assert.ok(salesOrdersSources.includes('pt_salesOrders') && salesOrdersSources.includes('pt_orderBook'));
  assert.deepEqual(slimOrder({ _id: 'X', lines: [{ sku: 'A', brand: 'B' }, { sku: 'C', brand: 'B' }] }), { _id: 'X', lines: [{ brand: 'B' }] });
});
