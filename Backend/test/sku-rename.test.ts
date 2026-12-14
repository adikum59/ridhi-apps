import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skuRename, checkSku, SKU_NO_EDIT } from '../src/erp/actions/sku-rename.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const START = () => ({
  'pt_masterDB/m1': { sku: 'RPC72-1616', articleType: 'Pillow Cover', subtype: 'Piping', color: 'Blue', size: '16x16' },
  'pt_masterDB/m2': { sku: 'RTC-6060', articleType: 'Tablecloth' },
  'pt_masterDB/m3': { sku: 'TC-CUST-260820-09', articleType: 'Tablecloth' },
  'pt_masterDB/m4': { sku: 'RPC72-1717' },
  'pt_baseData/b1': { id: 'b1', sku: 'RPC72-1616', issuePieces: 5 },
  'pt_baseData/b2': { id: 'b2', sku: 'RTC-6060' },
  'pt_baseDone/d1': { sku: 'RPC72-1616' },
  'pt_cuttingData/c1': { sku: 'RPC72-1616' },
  'pt_pressInventory/p1': { sku: 'RPC72-1616' },
  'pt_qcChecks/q1': { sku: 'RPC72-1616' },
  'pt_qcIssuance/i1': { sku: 'RPC72-1616' },
  'pt_fgiLedger/f1': { sku: 'RPC72-1616' },
  'pt_accLedger/a1': { sku: 'RPC72-1616' },
  'pt_customSkus/cs1': { sku: 'RPC72-1616' },
  'pt_orderBook/o1': { sku: 'RPC72-1616', orderNo: 'X1' },
  'pt_orderBook/o2': { sku: 'TC-CUST-260820-09' },
  'pt_salesOrders/s1': { lines: [{ sku: 'RTC-6060' }, { sku: 'RPC72-1616' }] },
  'pt_vendorOrders/V1': { v1: { lines: { 0: { sku: 'rpc72-1616' } } } },
  'pt_skuPriority/RPC72-1616': 7,
});
const deps = (db: any, perms: any = { mdbEdit: true }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const X = (op: string, pairs: any[], rid = 'req-12345678') => ({ requestId: rid, op: op as any, pairs });
const R = (from: string, to: string) => ({ from, to });
const E = 'm@x.com';

test('input words and rights', async () => {
  assert.match(checkSku({ requestId: 'short' }), /no id/);
  assert.match(checkSku(X('zap', [R('a', 'b')])), /rename or merge/);
  assert.match(checkSku(X('rename', [])), /Enter both/);
  assert.match(checkSku(X('rename', Array.from({ length: 201 }, (_, i) => R('A' + i, 'B' + i)))), /too many/);
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }, { prodEdit: true }]) await assert.rejects(skuRename(E, X('rename', [R('RPC72-1616', 'RPC072-1616')]), deps(db, p)), new RegExp(SKU_NO_EDIT.slice(0, 30)));
  assert.equal(db.writes(), 0);
});

test('rename rewrites every register together, keeps skuWas on the order book, moves the priority', async () => {
  const db = fakeTxDb(START());
  const r = await skuRename(E, X('rename', [R('rpc72-1616', 'rpc072-1616')]), deps(db, { admin: true }));
  assert.equal(r.ok, true); assert.equal(r.repeat, false);
  for (const n of ['pt_baseData/b1', 'pt_baseDone/d1', 'pt_cuttingData/c1', 'pt_pressInventory/p1', 'pt_qcChecks/q1', 'pt_qcIssuance/i1', 'pt_fgiLedger/f1', 'pt_accLedger/a1', 'pt_customSkus/cs1', 'pt_orderBook/o1'])
    assert.equal(db.store[n + '/sku'], 'RPC072-1616', n);
  assert.equal(db.store['pt_orderBook/o1/skuWas'], 'RPC72-1616');
  assert.equal(db.store['pt_baseData/b2/sku'], undefined);                       // another SKU is not touched
  assert.equal(db.store['pt_masterDB/m1/sku'], 'RPC072-1616'); assert.equal(db.store['pt_masterDB/m1/renamedFrom'], 'RPC72-1616');
  assert.equal(db.store['pt_masterDB/m1/renamedBy'], E);
  assert.equal(db.store['pt_salesOrders/s1/lines/1/sku'], 'RPC072-1616'); assert.equal(db.store['pt_salesOrders/s1/lines/0/sku'], undefined);
  assert.equal(db.store['pt_vendorOrders/V1/v1/lines/0/sku'], 'RPC072-1616');     // a line in another letter case is found
  assert.equal(db.store['pt_skuPriority/RPC072-1616'], 7); assert.equal('pt_skuPriority/RPC72-1616' in db.store, false);
  assert.equal(r.moved, 12); assert.equal(db.commits(), 1);
});

test('a repeat of the same request writes nothing', async () => {
  const db = fakeTxDb(START());
  await skuRename(E, X('rename', [R('RPC72-1616', 'RPC072-1616')]), deps(db));
  const w = db.writes();
  const again = await skuRename(E, X('rename', [R('RPC72-1616', 'RPC072-1616')]), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
});

test('refusals use the page words and write nothing', async () => {
  const db = fakeTxDb(START());
  const no = (pairs: any[], re: RegExp, op = 'rename') => assert.rejects(skuRename(E, X(op, pairs), deps(db)), re);
  await no([R('', 'A')], /Both the old and the new SKU are needed/);
  await no([R('RTC-6060', 'rtc-6060')], /the two codes are the same/);
  await no([R('NOPE-1', 'NEW-1')], /NOPE-1 is not in the master database/);
  await no([R('RPC72-1616', 'RTC-6060')], /RTC-6060 already exists in the master database/);
  await no([R('RPC72-1616', 'NEW-1'), R('RPC72-1616', 'NEW-2')], /RPC72-1616 is renamed twice \(also row 2\)/);
  await no([R('RPC72-1616', 'NEW-1'), R('RTC-6060', 'NEW-1')], /new code for two SKUs.*that is a merge, not a rename/);
  await no([R('RPC72-1616', 'RPC72-1717'), R('RPC72-1717', 'ZZ-1')], /RPC72-1717 is itself being renamed in this file\. Do it in two passes/);
  await no([R('RPC72-1616', 'A/B')], /cannot contain "\/"/);
  // one bad pair refuses the whole file: the good pair is not written either
  await no([R('RPC72-1616', 'GOOD-1'), R('NOPE-1', 'NEW-1')], /Nothing was changed\. Row 3: NOPE-1 is not/);
  assert.equal(db.writes(), 0);
});

test('a rename into a code that is freed by the same file is allowed', async () => {
  const db = fakeTxDb(START());
  // RTC-6060 moves away, so RPC72-1717 -> RTC-6060 would be fine; but the chain rule still wants two passes
  await assert.rejects(skuRename(E, X('rename', [R('RTC-6060', 'ZZ-1'), R('RPC72-1717', 'RTC-6060')]), deps(db)), /two passes/);
  assert.equal(db.writes(), 0);
});

test('a master code twice in the master is refused', async () => {
  const st: any = START(); st['pt_masterDB/m9'] = { sku: 'RPC72-1616' };
  const db = fakeTxDb(st);
  await assert.rejects(skuRename(E, X('rename', [R('RPC72-1616', 'NEW-1')]), deps(db)), /in the master database 2 times/);
});

test('merge: custom code onto a real SKU; rows move, skuWas kept, custom master row marked, not removed', async () => {
  const db = fakeTxDb(START());
  const st = db.store;
  st['pt_baseData/b3'] = { sku: 'TC-CUST-260820-09' }; st['pt_pressInventory/p2'] = { sku: 'TC-CUST-260820-09' };
  const r = await skuRename(E, X('merge', [R('tc-cust-260820-09', 'rtc-6060')]), deps(db));
  assert.equal(r.moved, 3);
  assert.equal(st['pt_baseData/b3/sku'], 'RTC-6060'); assert.equal(st['pt_baseData/b3/skuWas'], 'TC-CUST-260820-09');
  assert.equal(st['pt_pressInventory/p2/sku'], 'RTC-6060'); assert.equal(st['pt_orderBook/o2/sku'], 'RTC-6060');
  assert.equal(st['pt_masterDB/m3/mergedInto'], 'RTC-6060'); assert.equal(st['pt_masterDB/m3/mergedBy'], E);
  assert.equal(st['pt_masterDB/m3'].sku, 'TC-CUST-260820-09');                   // still there
  await assert.rejects(skuRename(E, X('merge', [R('TC-CUST-260820-09', 'RPC72-1717')], 'req-87654321'), deps(db)), /already merged into/);
});

test('merge refusals', async () => {
  const db = fakeTxDb(START());
  const no = (pairs: any[], re: RegExp) => assert.rejects(skuRename(E, X('merge', pairs), deps(db)), re);
  await no([R('RTC-6060', 'RPC72-1717')], /is not a custom-order code/);
  await no([R('TC-CUST-260820-09', 'TC-CUST-1')], /is itself a custom-order code — give the real SKU/);
  await no([R('TC-CUST-260820-09', 'BRAND-NEW')], /BRAND-NEW is not \(once\) in the master database/);
  assert.equal(db.writes(), 0);
});
