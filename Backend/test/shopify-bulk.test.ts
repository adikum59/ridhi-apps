import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shopifyBulk, checkBulk, bulkDate, BULK_MAX_ENTRIES } from '../src/erp/actions/shopify-bulk.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const EDIT = { prodEdit: true };
const START = (more: Record<string, any> = {}) => ({
  'pt_orderBook/ob1': { id: 'ob1', orderNo: 'SHP-1001', sku: 'Q-1', qty: 10, src: 'SHP', orderDate: '2026-12-01', articleType: 'Quilt', shopOrderNo: '1001' },
  'pt_orderBook/ob2': { id: 'ob2', orderNo: 'SHP-1002', sku: 'Q-1', qty: 5, src: 'SHP', orderDate: '2026-12-02', articleType: 'Quilt', shopOrderNo: '1002' },
  'pt_masterDB/m1': { sku: 'Q-1', articleType: 'Quilt', subtype: 'Quilt' },
  'pt_masterDB/m3': { sku: 'READY-1', manufacturer: 'Acme Ltd' },
  'pt_masterDB/m4': { sku: 'INS-1', articleType: 'Pillow insert' },
  'pt_empList/e1': ['Stitching', 'Ram'],
  ...more,
});
let cutSeen = 0;
const guards = (more: any = {}) => ({
  cutGuard: async () => '', issueGuard: async () => '',
  lineState: async (_s: any, no: string) => ({ ordered: no === 'SHP-1001' ? 10 : 5, cut: cutSeen, scrap: 0, used: 0, cutUsed: 0, pressed: 0, received: 0 }),
  ...more,
});
const deps = (db: any, perms: any = EDIT, more: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, ...guards(), ...more });
const one = (op: string, o: any = {}, id = 'req-' + op + '-0001') => ({ requestId: id, op: op as any, orderNo: 'SHP-1001', sku: 'Q-1', ...o });
const ids = (db: any, re: RegExp) => Object.keys(db.store).filter(k => re.test(k));

test('input words and dates', () => {
  assert.match(checkBulk({ op: 'cut' }), /no id/);
  assert.match(checkBulk({ requestId: 'req-00001', op: 'bulk', entries: [] }), /Nothing typed/);
  assert.match(checkBulk({ requestId: 'req-00001', op: 'bulk', entries: new Array(BULK_MAX_ENTRIES + 1).fill({ sku: 'A' }) }), /at most/);
  assert.match(checkBulk({ requestId: 'req-00001', op: 'open', orders: [] }), /Tick at least one/);
  assert.match(checkBulk({ ...one('cut'), date: '9/12' }), /not a date/);
  assert.equal(bulkDate('09-12-2026', ''), '2026-12-09'); assert.equal(bulkDate('46000', ''), '2025-12-09'); assert.equal(bulkDate('', '2026-12-01'), '2026-12-01'); assert.equal(bulkDate('soon', 'x'), '');
});

test('no right: nothing is written', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, prodEdit: true, admin: true }])
    for (const op of ['cut', 'issue', 'receive']) await assert.rejects(shopifyBulk('u@x.com', one(op, { pieces: 1 }), deps(db, p)), /Can edit production entries/);
  await assert.rejects(shopifyBulk('u@x.com', { requestId: 'req-bulk-0001', op: 'bulk', entries: [{ sku: 'Q-1', cut: 1 }] }, deps(db, {})), /Can edit production entries/);
  await assert.rejects(shopifyBulk('u@x.com', { requestId: 'req-open-0001', op: 'open', orders: [{ shopOrderId: '1', shopOrderNo: '1', orderNo: 'SHP-1', lines: [{ sku: 'Q-1', qty: 1 }] }] }, deps(db, { vendor: true, admin: true })), /Shopify screens/);
  assert.equal(db.writes(), 0);
});

test('cut: saved once, repeat, guards and frozen month in words', async () => {
  const db = fakeTxDb(START());
  const x = one('cut', { pieces: 4, fabric: '' });
  const r = await shopifyBulk('u@x.com', x, deps(db));
  assert.equal(r.repeat, false);
  const rows = ids(db, /^pt_cuttingData\/cut_/);
  assert.equal(rows.length, 1); assert.equal(db.store[rows[0]].pieces, 4); assert.equal(db.store[rows[0]].orderNo, 'SHP-1001'); assert.equal(db.store[rows[0]].addedBy, 'u@x.com');
  const w = db.writes();
  assert.equal((await shopifyBulk('u@x.com', x, deps(db))).repeat, true);
  assert.equal(db.writes(), w);
  await assert.rejects(shopifyBulk('u@x.com', one('cut', { pieces: '2.5' }, 'req-cut-0002'), deps(db)), /whole pieces/);
  await assert.rejects(shopifyBulk('u@x.com', one('cut', { pieces: 3, orderNo: 'SHP-9' }, 'req-cut-0003'), deps(db)), /no longer on the order/);
  await assert.rejects(shopifyBulk('u@x.com', one('cut', { pieces: 3 }, 'req-cut-0004'), deps(db, EDIT, { cutGuard: async () => 'only 2 piece(s) may still be cut' })), /Not saved — only 2/);
  await assert.rejects(shopifyBulk('u@x.com', one('cut', { pieces: 3 }, 'req-cut-0005'), deps(db, EDIT, { cutGuard: undefined })), /not be saved here/);
  const frozen = fakeTxDb(START({ 'pt_cuttingFreezes/2026-12': { at: 'x' } }));
  await assert.rejects(shopifyBulk('u@x.com', one('cut', { pieces: 3 }), deps(frozen)), /2026-12 is frozen/);
});

test('issue and receive: the karigar, oldest first, closing a row', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(shopifyBulk('u@x.com', one('issue', { pieces: 4, empType: 'Stitching', empName: 'Nobody' }), deps(db)), /not on the Stitching list/);
  await assert.rejects(shopifyBulk('u@x.com', one('issue', { pieces: 4, empType: 'Stitching', empName: 'Ram' }, 'req-issue-0002'), deps(db, EDIT, { issueGuard: async () => 'ordered 10, already issued 8' })), /Not saved — ordered 10/);
  const r = await shopifyBulk('u@x.com', one('issue', { pieces: 4, empType: 'Stitching', empName: 'Ram', date: '2026-12-08' }, 'req-issue-0003'), deps(db));
  assert.equal(r.repeat, false);
  const bd = ids(db, /^pt_baseData\/bd_/); assert.equal(bd.length, 1);
  const row = db.store[bd[0]];
  assert.equal(row.issuePieces, 4); assert.equal(row.pendingPieces, 4); assert.equal(row.src, 'SHP'); assert.equal(row.empName, 'Ram'); assert.match(row.issueDate, /^08\/12\/2026/);
  const w = db.writes();
  assert.equal((await shopifyBulk('u@x.com', one('issue', { pieces: 4, empType: 'Stitching', empName: 'Ram', date: '2026-12-08' }, 'req-issue-0003'), deps(db))).repeat, true);
  assert.equal(db.writes(), w);
  /* receive */
  await assert.rejects(shopifyBulk('u@x.com', one('receive', { pieces: 5 }, 'req-recv-0001'), deps(db)), /Only 4 piece\(s\) are out/);
  await assert.rejects(shopifyBulk('u@x.com', one('receive', { pieces: 1, from: 'Sita' }, 'req-recv-0002'), deps(db)), /Nothing is out with Sita/);
  await shopifyBulk('u@x.com', one('receive', { pieces: 3, from: 'ram' }, 'req-recv-0003'), deps(db));
  assert.equal(db.store[bd[0]].receivedPieces, 3); assert.equal(db.store[bd[0]].pendingPieces, 1); assert.equal(db.store[bd[0]].frozen, false);
  const w2 = db.writes();
  assert.equal((await shopifyBulk('u@x.com', one('receive', { pieces: 3, from: 'ram' }, 'req-recv-0003'), deps(db))).repeat, true);
  assert.equal(db.writes(), w2); assert.equal(db.store[bd[0]].receivedPieces, 3);
  await shopifyBulk('u@x.com', one('receive', { pieces: 1 }, 'req-recv-0004'), deps(db));
  assert.equal(db.store[bd[0]].frozen, true); assert.equal(db.store[bd[0]].pendingPieces, 0); assert.ok(db.store[bd[0]].receivingDate);
  await assert.rejects(shopifyBulk('u@x.com', one('receive', { pieces: 1 }, 'req-recv-0005'), deps(db)), /Nothing is out/);
});

test('issue of a zip or ruffle SKU needs the materials check', async () => {
  const db = fakeTxDb(START({ 'pt_masterDB/m1': { sku: 'Q-1', articleType: 'Quilt', subtype: 'Quilt', isZip: true } }));
  await assert.rejects(shopifyBulk('u@x.com', one('issue', { pieces: 2, empType: 'Stitching', empName: 'Ram' }), deps(db)), /zipper and ruffle stock cannot be checked/);
  const ok = await shopifyBulk('u@x.com', one('issue', { pieces: 2, empType: 'Stitching', empName: 'Ram' }, 'req-issue-0002'), deps(db, EDIT, { materials: async () => ({ writes: [{ p: 'pt_zipLedger/z1', v: { n: 2 } }] }) }));
  assert.equal(ok.repeat, false); assert.deepEqual(db.store['pt_zipLedger/z1'], { n: 2 });
  await assert.rejects(shopifyBulk('u@x.com', one('issue', { pieces: 2, empType: 'Stitching', empName: 'Ram' }, 'req-issue-0003'), deps(db, EDIT, { materials: async () => ({ error: 'No zippers in stock.', writes: [] }) })), /No zippers in stock/);
});

test('bulk: one figure shared over the open orders, oldest first', async () => {
  const db = fakeTxDb(START());
  const x = { requestId: 'req-bulk-0001', op: 'bulk' as const, entries: [{ sku: 'q-1', cut: '12' }] };
  const r = await shopifyBulk('u@x.com', x, deps(db));
  assert.equal(r.ops, 2); assert.equal(r.totals.cut, 12); assert.equal(r.orders, 2);
  const cuts = ids(db, /^pt_cuttingData\//).map(k => db.store[k]).sort((a, b) => a.orderNo.localeCompare(b.orderNo));
  assert.deepEqual(cuts.map(c => [c.orderNo, c.pieces]), [['SHP-1001', 10], ['SHP-1002', 2]]);
  const w = db.writes();
  assert.equal((await shopifyBulk('u@x.com', x, deps(db))).repeat, true);
  assert.equal(db.writes(), w);
});

test('bulk: more than the orders need says why, and the extra goes on the newest', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(shopifyBulk('u@x.com', { requestId: 'req-bulk-0001', op: 'bulk', entries: [{ sku: 'Q-1', cut: 20 }] }, deps(db)), /5 more than the open orders need to cut — give an extra reason/);
  assert.equal(db.writes(), 0);
  await shopifyBulk('u@x.com', { requestId: 'req-bulk-0002', op: 'bulk', entries: [{ sku: 'Q-1', cut: 20, reason: 'sample set' }] }, deps(db));
  const cuts = ids(db, /^pt_cuttingData\//).map(k => db.store[k]);
  const extra = cuts.filter(c => c.extraReason === 'sample set');
  assert.equal(extra.length, 1); assert.equal(extra[0].orderNo, 'SHP-1002'); assert.equal(extra[0].pieces, 5);
});

test('bulk: issue needs room from cutting and a karigar on the list', async () => {
  cutSeen = 0;
  const db = fakeTxDb(START());
  await assert.rejects(shopifyBulk('u@x.com', { requestId: 'req-bulk-0001', op: 'bulk', entries: [{ sku: 'Q-1', issue: 3, karigar: 'Ram · Stitching' }] }, deps(db)), /could not be placed — not enough cut pieces/);
  cutSeen = 10;
  await assert.rejects(shopifyBulk('u@x.com', { requestId: 'req-bulk-0002', op: 'bulk', entries: [{ sku: 'Q-1', issue: 3, karigar: 'Zed · Stitching' }] }, deps(db)), /"Zed · Stitching" is not on the employee list/);
  await assert.rejects(shopifyBulk('u@x.com', { requestId: 'req-bulk-0003', op: 'bulk', entries: [{ sku: 'Q-1', issue: 3 }] }, deps(db)), /which karigar/);
  const r = await shopifyBulk('u@x.com', { requestId: 'req-bulk-0004', op: 'bulk', entries: [{ sku: 'Q-1', issue: 3, karigar: 'Ram · Stitching' }] }, deps(db));
  assert.equal(r.totals.issue, 3); assert.equal(ids(db, /^pt_baseData\/bd_/).length, 1);
  cutSeen = 0;
});

test('bulk: ALL OR NOTHING — one bad line and none is saved; every bad line is named', async () => {
  const db = fakeTxDb(START());
  const entries = [{ sku: 'Q-1', cut: 3 }, { sku: 'Q-1', cut: 'abc' }, { sku: 'NONE-1', cut: 2 }, { sku: 'Q-1', press: 4 }, { sku: 'Q-1', cut: 1, date: 'whenever' }];
  const err: any = await shopifyBulk('u@x.com', { requestId: 'req-bulk-0001', op: 'bulk', entries }, deps(db)).catch(e => e);
  assert.match(err.message, /^4 line\(s\) need fixing — nothing was saved/);
  assert.match(err.message, /"abc" is not a whole number/); assert.match(err.message, /NONE-1: no open Shopify order/); assert.match(err.message, /no longer recorded/); assert.match(err.message, /"whenever" is not a date/);
  assert.equal(db.writes(), 0);
  /* a guard that refuses the second order's piece takes the first order's piece back too */
  let n = 0;
  const g = { cutGuard: async () => (++n === 2 ? 'order SHP-1002 is closed' : '') };
  const e2: any = await shopifyBulk('u@x.com', { requestId: 'req-bulk-0002', op: 'bulk', entries: [{ sku: 'Q-1', cut: 12 }] }, deps(db, EDIT, g)).catch(e => e);
  assert.match(e2.message, /1 entry could not be saved — nothing was saved.*order SHP-1002 is closed/);
  assert.equal(ids(db, /^pt_cuttingData\//).length, 0); assert.equal(ids(db, /^pt_shopBulkRuns\//).length, 0);
  /* without the page's room figures the server refuses in words rather than guess */
  await assert.rejects(shopifyBulk('u@x.com', { requestId: 'req-bulk-0003', op: 'bulk', entries: [{ sku: 'Q-1', cut: 1 }] }, deps(db, EDIT, { lineState: undefined })), /cannot be worked out on this server yet/);
  /* nothing typed */
  await assert.rejects(shopifyBulk('u@x.com', { requestId: 'req-bulk-0004', op: 'bulk', entries: [{ sku: 'Q-1' }] }, deps(db)), /Nothing typed to save/);
});

const ORDER = (o: any = {}) => ({ shopOrderId: '900', shopOrderNo: '#1003', orderNo: 'SHP-1003', lines: [{ sku: 'Q-1', qty: 3, pcs: 3, shopQty: 3 }, { sku: 'NEW-9', qty: 2, name: 'New thing' }], ...o });
test('open: order-book rows, sales order and Custom SKU; repeat does nothing; opened lines stay as they are', async () => {
  const db = fakeTxDb(START());
  const x = { requestId: 'req-open-0001', op: 'open' as const, orders: [ORDER()] };
  const r = await shopifyBulk('u@x.com', x, deps(db));
  assert.equal(r.lines, 2);
  const ob = db.store['pt_orderBook/ob_shp_SHP-1003_Q-1'];
  assert.equal(ob.src, 'SHP'); assert.equal(ob.qty, 3); assert.equal(ob.openedBy, 'u@x.com'); assert.equal(ob.openedFrom, 'bucket'); assert.equal(ob.articleType, 'Quilt');
  assert.equal(db.store['pt_orderBook/ob_shp_SHP-1003_NEW-9'].needsSku, true);
  assert.equal(db.store['pt_customSkus/NEW-9'].fromShopify, true); assert.equal(db.store['pt_customSkus/NEW-9'].cuttingRequired, true);
  const so = db.store['pt_salesOrders/SHP-1003'];
  assert.equal(so.status, 'approved'); assert.equal(so.lines.length, 2); assert.equal(so.legacyOrderId, '#1003');
  const w = db.writes();
  const again = await shopifyBulk('u@x.com', { ...x, requestId: 'req-open-0002' }, deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
  assert.equal(again.report[0].already.length, 2);
});

test('open: refusals in words, nothing opened', async () => {
  const db = fakeTxDb(START());
  const go = (o: any, id: string) => shopifyBulk('u@x.com', { requestId: id, op: 'open', orders: [ORDER(o)] }, deps(db));
  await assert.rejects(go({ lines: [{ sku: 'READY-1', qty: 1 }] }, 'req-open-0001'), /not made by Ridhi \(the Master Database names Acme Ltd\)/);
  await assert.rejects(go({ lines: [{ sku: 'INS-1', qty: 1 }] }, 'req-open-0002'), /pillow insert/);
  await assert.rejects(go({ lines: [{ sku: 'Q-1', qty: 1, kind: 'covered' }] }, 'req-open-0003'), /say why a line stock could fill/);
  await assert.rejects(go({ lines: [{ sku: 'Q-1', qty: 0 }] }, 'req-open-0004'), /whole number, 1 or more/);
  await assert.rejects(go({ lines: [{ sku: 'Q-1', qty: 1 }, { sku: 'q-1', qty: 1 }] }, 'req-open-0005'), /twice/);
  await assert.rejects(go({ orderNo: 'SHP-9999' }, 'req-open-0006'), /not a production number for Shopify order #1003/);
  await assert.rejects(go({ shopOrderNo: '' }, 'req-open-0007'), /no Shopify order id or number/);
  const skip = await go({ lines: [{ sku: 'A/B', qty: 1 }] }, 'req-open-0008');      // an unsafe code is skipped and named, nothing written
  assert.equal(skip.report[0].skipped.length, 1); assert.equal(skip.lines, 0);
  assert.equal(ids(db, /^pt_orderBook\/ob_shp_/).length, 0);
  /* a forced line says why */
  await go({ lines: [{ sku: 'Q-1', qty: 1, kind: 'covered', forcedWhy: 'customer wants a fresh one' }] }, 'req-open-0009');
  assert.match(db.store['pt_orderBook/ob_shp_SHP-1003_Q-1'].forcedWhy, /customer wants a fresh one/);
  /* the same order number cannot belong to a different Shopify order */
  await assert.rejects(go({ shopOrderId: '555' }, 'req-open-0010'), /already belongs to another Shopify order/);
});

test('open (sync): a row production has worked on is kept, the idle one is removed', async () => {
  const db = fakeTxDb(START({
    'pt_orderBook/ob_shp_SHP-1003_Q-1': { id: 'ob_shp_SHP-1003_Q-1', orderNo: 'SHP-1003', sku: 'Q-1', qty: 3, src: 'SHP', shopOrderId: '900', shopOrderNo: '#1003' },
    'pt_orderBook/ob_shp_SHP-1003_P-1': { id: 'ob_shp_SHP-1003_P-1', orderNo: 'SHP-1003', sku: 'P-1', qty: 1, src: 'SHP', shopOrderId: '900', shopOrderNo: '#1003' },
    'pt_orderBook/ob_shp_SHP-1003_Z-1': { id: 'ob_shp_SHP-1003_Z-1', orderNo: 'SHP-1003', sku: 'Z-1', qty: 1, src: 'SHP', shopOrderId: '900', shopOrderNo: '#1003' },
    'pt_cuttingData/c1': { orderNo: 'SHP-1003', sku: 'P-1', pieces: 1 },
  }));
  const r = await shopifyBulk('u@x.com', { requestId: 'req-sync-0001', op: 'open', mode: 'sync', orders: [ORDER({ full: true, lines: [{ sku: 'Q-1', qty: 3 }] })] }, deps(db));
  assert.deepEqual(r.report[0].kept, ['P-1']); assert.equal(r.report[0].removed, 1);
  assert.equal(db.store['pt_orderBook/ob_shp_SHP-1003_Z-1'], undefined); assert.ok(db.store['pt_orderBook/ob_shp_SHP-1003_P-1']);
});
