import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFgQuery, FinishedGoodsService, MAX_LIMIT, finishedGoodsSources } from '../src/erp/reads/finished-goods.ts';

/* A tiny built page with the real fgiStock / fgiStatus / mdbOf / fgiMatches / lstParse / lstOf rules (copied from the screen).
 * Needs page-code.ts EXPORTS to carry those names and STATES to carry 'LST' (see the report). */
const PAGE = `<script type="module">
/* ================= PRODUCTION TRACKER */
let PTG = {}, PT = {}, QC = {}, SOX = {}, MDBX = {}, FLOW = {}, ORD = {}, ORD_IX = {};
let FGI = { rows: null, set: {} }, LST = { map: null };
const obUC = s => String(s == null ? '' : s).trim().toUpperCase();
function ptList(raw) { return raw ? Object.values(raw) : []; }
function ordLines() { return []; }
const mdbOf = sku => (PTG.mdb || []).find(r => obUC(r.sku) === obUC(sku));
const fgiNum = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
function fgiStock() {
  const by = new Map();
  const get = sku => { if (!by.has(sku)) by.set(sku, { sku, opening: 0, pending: 0, received: 0, issued: 0, fba: 0, moves: 0, last: '' }); return by.get(sku); };
  (FGI.rows || []).slice().sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))).forEach(r => {
    const sku = obUC(r.sku); if (!sku) return;
    const b = get(sku); b.moves++; b.last = r.createdAt || b.last; const q = fgiNum(r.qty);
    if (r.txnType === 'OPENING') b.opening += q;
    else if (r.txnType === 'RECEIVE') b.received += q;
    else if (r.txnType === 'TRANSFER_IN') { if (r.reversed === true) return; if (r.confirmed === true) b.received += q; else b.pending += q; }
    else if (r.txnType === 'ISSUE') b.issued += q;
    else if (r.txnType === 'FBA') { b.issued += q; b.fba += q; }
  });
  by.forEach(b => { b.current = b.opening + b.received - b.issued; });
  return by;
}
function fgiStatus(sku, current) {
  const r = parseFloat(((FGI.set || {})[obUC(sku)] || {}).reorder);
  if (current <= 0) return { cls: 'pill-out', txt: 'out' };
  if (isFinite(r) && r > 0 && current <= r) return { cls: 'pill-low', txt: 'low' };
  return { cls: 'pill-ok', txt: 'ok' };
}
const fgiMatches = (r, q) => [r.sku, r.articleType, r.subtype, r.color, r.size, r.remark].join(' ').toLowerCase().includes(q);
function lstParse(idx) { const m = new Map(); String((idx && idx.list) || '').split('\\n').forEach(l => { const [s, st] = l.split('\\t'); if (s) m.set(obUC(s), { active: st === 'Active', asin: '' }); }); return m; }
function lstOf(sku) { if (!LST.map || !LST.map.size) return { st: 'unknown', asin: '' }; const e = LST.map.get(obUC(sku)); if (!e) return { st: 'not', asin: '' }; return { st: e.active ? 'listed' : 'inactive', asin: '' }; }
/* ================= SHOPIFY ORDERS & ADJUSTMENTS */
</script>`;
const pagePath = () => {
  let d: string;
  try { d = mkdtempSync(join(tmpdir(), 'fg-')); }
  catch { const base = join(import.meta.dirname, '.tmp'); mkdirSync(base, { recursive: true }); d = mkdtempSync(join(base, 'fg-')); }
  const p = join(d, 'index.html'); writeFileSync(p, PAGE); return p;
};

const LEDGER = {
  a: { sku: 's1', txnType: 'OPENING', qty: 10, createdAt: '2026-11-01' },
  b: { sku: 'S1', txnType: 'ISSUE', qty: 3, createdAt: '2026-11-02' },
  c: { sku: 'S2', txnType: 'OPENING', qty: 4, createdAt: '2026-11-01' },
  d: { sku: 'S3', txnType: 'TRANSFER_IN', qty: 6, createdAt: '2026-11-03' },          // pending, not stock
  e: { sku: 'S4', txnType: 'RECEIVE', qty: 2, createdAt: '2026-11-01' },
  f: { sku: 'S4', txnType: 'FBA', qty: 2, createdAt: '2026-11-02' },                  // came in and went out: zero
};
const MDB = { m1: { sku: 'S1', brand: 'Ridhi', subtype: 'Quilt', color: 'Blue', inventoryValuationPrice: '100' },
  m2: { sku: 'S2', brand: 'Home', subtype: 'Sheet', color: 'Red' } };
const DATA = { pt_fgiLedger: LEDGER, pt_fgiSettings: { S2: { reorder: 5, remark: 'promo' } }, pt_masterDB: MDB,
  pt_amzListings: { list: 'S1\tActive\nS2\tInactive' } };

const service = (o: { failed?: string[] } = {}) => new FinishedGoodsService({
  cache: { data: DATA as any, complete: true, refresh: async () => o.failed || [] },
  page: () => ({ path: pagePath(), sha: 'abcdef1234567890' }),
});

test('sources name the four registers the screen reads', () => {
  assert.deepEqual(finishedGoodsSources.map(s => s.path).sort(), ['pt_amzListings', 'pt_fgiLedger', 'pt_fgiSettings', 'pt_masterDB']);
});

test('bad questions are refused in plain words', () => {
  assert.match((checkFgQuery({ filters: { stat: 'weird' } }) as any).error, /status/);
  assert.match((checkFgQuery({ filters: { amz: 'x' } }) as any).error, /Amazon/);
  assert.match((checkFgQuery({ limit: MAX_LIMIT + 1 }) as any).error, /limit/);
  assert.match((checkFgQuery({ offset: 1.5 }) as any).error, /offset/);
  assert.match((checkFgQuery('x') as any).error, /object/);
});

test('the same rows as the page: every SKU on record, most in stock first, with master, status and figures', async () => {
  const r: any = await service().query({});
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.rows.map((x: any) => [x.sku, x.current, x.pending, x.status.txt]),
    [['S1', 7, 0, 'ok'], ['S2', 4, 0, 'low'], ['S3', 0, 6, 'out'], ['S4', 0, 0, 'out']]);
  assert.equal(r.rows[0].value, 700); assert.equal(r.rows[1].price, null); assert.equal(r.rows[1].remark, 'promo');
  assert.deepEqual([r.rows[0].amazon, r.rows[1].amazon, r.rows[2].amazon], ['listed', 'inactive', 'not']);
  assert.deepEqual(r.brands, ['Home', 'Ridhi']);
});

test('filters as the page applies them, and paging', async () => {
  const s = service();
  const sk = async (f: any) => ((await s.query({ filters: f })) as any).rows.map((x: any) => x.sku);
  assert.deepEqual(await sk({ zero: true }), ['S1', 'S2', 'S3']);       // S4 is zero with nothing pending
  assert.deepEqual(await sk({ brand: 'Ridhi' }), ['S1']);
  assert.deepEqual(await sk({ stat: 'low' }), ['S2']);
  assert.deepEqual(await sk({ tag: '_none' }), ['S1', 'S3', 'S4']);
  assert.deepEqual(await sk({ amz: 'listed' }), ['S1']);
  assert.deepEqual(await sk({ q: ' QUILT ' }), ['S1']);
  const p: any = await s.query({ offset: 1, limit: 2 });
  assert.deepEqual([p.total, p.offset, p.rows.map((x: any) => x.sku)], [4, 1, ['S2', 'S3']]);
});

test('registers that cannot be read: a plain answer, never a throw', async () => {
  const r: any = await service({ failed: ['pt_fgiLedger'] }).query({});
  assert.equal(r.ok, false); assert.match(r.error, /pt_fgiLedger/);
});
