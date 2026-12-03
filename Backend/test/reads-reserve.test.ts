import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPage } from '../src/erp/page-code.ts';
import { checkReserveQuery, srcTotals, ReserveService, reserveSources, MAX_LIMIT } from '../src/erp/reads/reserve.ts';

/* A tiny built page with Reserve's shape: demand from approved sales orders, minus cut lines already with printers. */
const PAGE = `<script type="module">
/* ================= PRODUCTION TRACKER */
let PTG = {}, PT = {}, QC = {}, SOX = {}, MDBX = {}, FLOW = {}, ORD = {}, VO = {}, ODR = {}, FGI = {};
function ptList(raw) { return raw ? Object.values(raw) : []; }
const obUC = s => String(s || '').trim().toUpperCase();
function mdbOf(sku) { return (PTG.mdb || []).find(r => obUC(r.sku) === obUC(sku)) || null; }
function voCutAllowed(t) { return t === 'Tablecloth' || t === 'Table Runner'; }
function resRows() {
  const demand = new Map(), on = new Map(), src = new Map();
  (SOX.rows || []).filter(o => o.status === 'approved').forEach(o => (o.lines || []).forEach(l => {
    const s = obUC(l.sku); demand.set(s, (demand.get(s) || 0) + l.qty);
    const c = String(o._id).slice(0, 3); let e = src.get(s); if (!e) { e = new Map(); src.set(s, e); } e.set(c, (e.get(c) || 0) + l.qty); }));
  (VO.rows || []).forEach(o => (o.lines || []).forEach(l => on.set(obUC(l.sku), (on.get(obUC(l.sku)) || 0) + l.qty)));
  const out = [];
  demand.forEach((need, sku) => { const o = on.get(sku) || 0, left = need - o; if (left <= 1e-9) return;
    const m = mdbOf(sku); out.push({ sku, need, on: o, left, m, group: !m ? 'unknown' : voCutAllowed(m.articleType) ? 'ready' : 'metres', src: src.get(sku) || null }); });
  return out.sort((a, b) => b.left - a.left || a.sku.localeCompare(b.sku));
}
function resWho(sku) { return (VO.rows || []).filter(o => (o.lines || []).some(l => obUC(l.sku) === sku)).map(o => o.vendorCode); }
/* ================= SHOPIFY ORDERS & ADJUSTMENTS */
</script>`;
const pagePath = () => {
  let d: string;
  try { d = mkdtempSync(join(tmpdir(), 'res-')); }
  catch { const base = join(import.meta.dirname, '.tmp'); mkdirSync(base, { recursive: true }); d = mkdtempSync(join(base, 'res-')); }
  const p = join(d, 'index.html'); writeFileSync(p, PAGE); return p;
};
const DATA: any = {
  pt_masterDB: { a: { sku: 'TC1', articleType: 'Tablecloth' }, b: { sku: 'CU1', articleType: 'Cushion' } },
  pt_salesOrders: {
    x: { _id: 'AMZ-1', status: 'approved', lines: [{ sku: 'TC1', qty: 10 }, { sku: 'CU1', qty: 4 }, { sku: 'ZZ9', qty: 1 }] },
    y: { _id: 'SHP-2', status: 'approved', lines: [{ sku: 'TC1', qty: 2 }] },
    z: { _id: 'AMZ-3', status: 'draft', lines: [{ sku: 'TC1', qty: 99 }] } },
  pt_vendorOrders: { V01: { o1: { lines: [{ sku: 'TC1', qty: 3 }] } } },
};
const path = pagePath();
// page-code.ts must export resRows / resWho for the server to call them; until the parent adds them these tests skip
const EXPORTED = (() => { try { return loadPage(path).has('resRows'); } catch { return false; } })();
const service = (failed: string[] = []) => new ReserveService({
  cache: { data: DATA, complete: true, refresh: async () => failed }, page: () => ({ path, sha: 'abcdef1234567890' }) });

test('the query is checked in plain words', () => {
  assert.match((checkReserveQuery({ group: 'odd' }) as any).error, /group/);
  assert.match((checkReserveQuery({ limit: MAX_LIMIT + 1 }) as any).error, /limit/);
  assert.match((checkReserveQuery({ offset: -1 }) as any).error, /offset/);
  assert.match((checkReserveQuery('x') as any).error, /JSON object/);
  const ok: any = checkReserveQuery({ q: ' Tc ' });
  assert.deepEqual(ok.q, { group: '', q: 'tc', offset: 0, limit: MAX_LIMIT });
});

test('the header split is the page\'s resTotals: by what is still to place, rounded', () => {
  assert.deepEqual(srcTotals([{ need: 12, left: 9, src: { AMZ: 10, SHP: 2 } }, { need: 1, left: 1, src: null }]), { AMZ: 8, SHP: 2 });
});

test('the needed registers include sales orders, vendor orders and the master DB', () => {
  for (const p of ['pt_salesOrders', 'pt_vendorOrders', 'pt_masterDB']) assert.ok(reserveSources.includes(p));
});

test('same rows as the page\'s own resRows for the same data; piles, filters, paging', { skip: !EXPORTED && 'page-code.ts does not export resRows yet' }, async () => {
  const s = service();
  const all: any = await s.query({});
  assert.equal(all.ok, true); assert.equal(all.release, 'abcdef123456');
  // the page itself, fed the same registers
  const app = loadPage(path);
  app.set('PTG', { mdb: app.list(DATA.pt_masterDB) }); app.set('SOX', { rows: app.list(DATA.pt_salesOrders) });
  app.set('VO', { rows: [{ vendorCode: 'V01', lines: [{ sku: 'TC1', qty: 3 }] }] });
  const mine = app.call<any[]>('resRows');
  assert.deepEqual(all.rows.map((r: any) => [r.sku, r.need, r.on, r.left, r.group]), mine.map(r => [r.sku, r.need, r.on, r.left, r.group]));
  assert.deepEqual(all.rows[0], { sku: 'TC1', need: 12, on: 3, left: 9, m: { sku: 'TC1', articleType: 'Tablecloth' }, group: 'ready',
    src: { AMZ: 10, SHP: 2 }, who: ['V01'] });
  assert.deepEqual([all.summary.skus, all.summary.ready.skus, all.summary.metres.skus, all.summary.unknown.skus], [3, 1, 1, 1]);
  assert.deepEqual((await s.query({ group: 'metres' }) as any).rows.map((r: any) => r.sku), ['CU1']);
  assert.deepEqual((await s.query({ q: 'zz' }) as any).rows.map((r: any) => r.sku), ['ZZ9']);
  const p2: any = await s.query({ offset: 1, limit: 1 });
  assert.deepEqual([p2.total, p2.rows.length, p2.rows[0].sku], [3, 1, 'CU1']);
});

test('bad input and unread registers come back as { ok: false }, never a throw', async () => {
  assert.equal((await service().query({ group: 'x' }) as any).ok, false);
  const r: any = await service(['pt_salesOrders']).query({});
  assert.equal(r.ok, false); assert.match(r.error, /not ready yet/);
});
