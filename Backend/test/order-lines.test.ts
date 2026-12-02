import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkQuery, sortLines, OrderLinesService, MAX_LIMIT } from '../src/erp/order-lines.ts';
import { orderLinesRead } from '../src/lib/http-server.ts';

/* A tiny built page: ordLines from the order book, ordApply filtering by status and search, as the real one does. */
const PAGE = `<script type="module">
/* ================= PRODUCTION TRACKER */
let PTG = {}, PT = {}, QC = {}, SOX = {}, MDBX = {}, FLOW = {}, ORD = {}, ORD_IX = {};
function ptList(raw) { return raw ? Object.values(raw) : []; }
function ordLines() { return (PTG.ob || []).map(r => ({ orderNo: r.orderNo, sku: r.sku, qty: r.qty, open: !r.done, addedMs: r.ms || 0, orderDate: r.d || '' })); }
function ordApply(rows, f) { return rows.filter(r => (f.st !== 'open' || r.open) && (!f.q || (r.orderNo + ' ' + r.sku).toLowerCase().includes(f.q))); }
/* ================= SHOPIFY ORDERS & ADJUSTMENTS */
</script>`;
const pagePath = () => {
  let d: string;
  try { d = mkdtempSync(join(tmpdir(), 'ol-')); }
  catch { const base = join(import.meta.dirname, '.tmp'); mkdirSync(base, { recursive: true }); d = mkdtempSync(join(base, 'ol-')); }
  const p = join(d, 'index.html'); writeFileSync(p, PAGE); return p;
};
const OB = { a: { orderNo: 'AMZ-1', sku: 'S1', qty: 5, ms: 1 }, b: { orderNo: 'SHP-2', sku: 'S2', qty: 1, ms: 3 }, c: { orderNo: 'AMZ-3', sku: 'S3', qty: 2, done: true, ms: 2 } };
const service = (o: { now?: () => number; failed?: string[] } = {}) => {
  let refreshes = 0;
  const cache = { data: { pt_orderBook: OB } as any, complete: true, refresh: async () => { refreshes++; return o.failed || []; } };
  const s = new OrderLinesService({ cache, page: () => ({ path: pagePath(), sha: 'abcdef1234567890' }), now: o.now });
  return { s, refreshes: () => refreshes };
};

test('the query is checked: unknown status, bad dates, too many rows are refused in plain words', () => {
  assert.match((checkQuery({ filters: { st: 'weird' } }) as any).error, /status/);
  assert.match((checkQuery({ filters: { d1: '30-11-2026' } }) as any).error, /Dates/);
  assert.match((checkQuery({ limit: MAX_LIMIT + 1 }) as any).error, /limit/);
  assert.match((checkQuery({ offset: -1 }) as any).error, /offset/);
  const ok: any = checkQuery({ filters: { q: '  AMZ ' } });
  assert.equal(ok.q.filters.q, 'amz'); assert.equal(ok.q.limit, MAX_LIMIT); assert.equal(ok.q.sort, 'new');
});

test('newest first, as the page sorts it; "old" keeps the book order', () => {
  const rows = [{ addedMs: 1 }, { addedMs: 3 }, { addedMs: 2 }];
  assert.deepEqual(sortLines(rows, 'new').map(r => r.addedMs), [3, 2, 1]);
  assert.deepEqual(sortLines(rows, 'old').map(r => r.addedMs), [1, 3, 2]);
});

test('lines are worked out with the page code, filtered with the page\'s own rule, and paged', async () => {
  const { s } = service();
  const all: any = await s.query({});
  assert.equal(all.ok, true); assert.equal(all.total, 3); assert.equal(all.release, 'abcdef123456');
  assert.deepEqual(all.rows.map((r: any) => r.orderNo), ['SHP-2', 'AMZ-3', 'AMZ-1']);
  const open: any = await s.query({ filters: { st: 'open', q: 'amz' } });
  assert.deepEqual(open.rows.map((r: any) => r.orderNo), ['AMZ-1']);
  const page2: any = await s.query({ offset: 1, limit: 1 });
  assert.deepEqual([page2.total, page2.rows.length, page2.rows[0].orderNo], [3, 1, 'AMZ-3']);
});

test('fresh enough: worked out again only after 30 s; requests in between share the last answer', async () => {
  let t = 0;
  const { s, refreshes } = service({ now: () => t });
  await s.query({}); await s.query({}); assert.equal(refreshes(), 1);
  t = 31_000; await s.query({}); assert.equal(refreshes(), 2);
});

test('book view: pending vs complete, dropdowns, tiles, the picked tile, and per-row columns that never throw', async () => {
  const { s } = service();
  const b: any = await s.book({ book: true });
  assert.equal(b.ok, true); assert.equal(b.view, 'book'); assert.equal(b.total, 2);               // AMZ-3 is done: not pending
  assert.deepEqual(b.options.ord, ['AMZ-1', 'SHP-2']);
  assert.deepEqual([b.tiles.orders, b.tiles.lines, b.tiles.ordered], [2, 2, 6]);
  assert.deepEqual(Object.keys(b.rows[0].cols).sort(), ['fg', 'odrPending', 'odrRow', 'qc', 'qtyAdj', 'qtyUnseen', 'sp', 'vendor']);
  assert.equal(b.rows[0].cols.qc, null);                                                          // the tiny page has no ordQcOf: null, not a crash
  const done: any = await s.book({ book: true, view: 'bookdone' });
  assert.deepEqual(done.rows.map((r: any) => r.orderNo), ['AMZ-3']);
  const bad: any = await s.book({ book: true, filters: { st: 'nope' } });
  assert.equal(bad.ok, false);
});

test('registers that could not be read: no lines at all is an error, never an empty list', async () => {
  const { s } = service({ failed: ['pt_baseData'] });
  await assert.rejects(s.query({}), /not ready yet: registers not read: pt_baseData/);
});

test('the route: no sign-in, a vendor, or GET is refused; a signed-in office person gets the lines', async () => {
  const { s } = service();
  const d: any = { orderLines: s, verifyIdToken: async (t: string) => (t === 'good' ? 'staff@x.com' : t === 'ven' ? 'v@x.com' : null),
    erpRules: { isVendor: async (e: string) => e === 'v@x.com' } };
  assert.match((await orderLinesRead(d, 'GET', '') as any).error, /POST only/);
  assert.match((await orderLinesRead(d, 'POST', '{"idToken":"bad"}') as any).error, /Sign in again/);
  assert.match((await orderLinesRead(d, 'POST', '{"idToken":"ven"}') as any).error, /not open to vendor/);
  assert.match((await orderLinesRead({ ...d, orderLines: undefined }, 'POST', '{"idToken":"good"}') as any).error, /not switched on/);
  const ok: any = await orderLinesRead(d, 'POST', '{"idToken":"good","filters":{"st":"open"}}');
  assert.equal(ok.ok, true); assert.equal(ok.total, 2);
});
