import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fgExcel, checkExcel, xlDate } from '../src/erp/actions/fg-excel.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const MAKER = { fgiEntry: true };
const START = () => ({
  'pt_masterDB/m1': { sku: 'AA-1' }, 'pt_masterDB/m2': { sku: 'BB-2' },
  'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 10 },
});
/** order ORD-1 asks 5 of AA-1; earlier rows (already in skuRows) count */
const recvOrderCheck = async (rows: any[], v: any) => {
  if (v.orderNo !== 'ORD-1') return { err: `${v.orderNo} is not in the Order Console.` };
  const got = rows.filter(r => r.txnType === 'RECEIVE' && r.orderNo === 'ORD-1').reduce((a, r) => a + r.qty, 0);
  const over = Math.max(0, got + v.qty - 5);
  if (over && !String(v.over || '').trim()) return { err: `${over} piece(s) more than ORD-1 ordered — say why.` };
  return { orderNo: 'ORD-1', orderSource: 'console', ...(over ? { overQty: over, overReason: v.over, overOrdered: 5 } : {}) };
};
const outOrderCheck = async (_r: any[], v: any) => (!v.order && !v.why ? { fields: { orders: [{ orderNo: 'ORD-9', qty: v.qty }] } } : { fields: { noOrderWhy: v.why } });
const deps = (db: any, perms: any = MAKER, more: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, recvOrderCheck, outOrderCheck, shareRefusal: async () => '', ...more });
const recvX = (rows: any[], o: any = {}) => ({ requestId: 'sheet-0001', type: 'RECEIVE' as const, fileName: 'in.xlsx', rows, ...o });
const issX = (rows: any[], o: any = {}) => ({ requestId: 'sheet-0002', type: 'ISSUE' as const, rows, ...o });
const ledger = (db: any) => Object.keys(db.store).filter(k => /^pt_fgiLedger\/(RCP|ISS)-/.test(k)).map(k => db.store[k]);

test('dates and input words', () => {
  assert.equal(xlDate('46000'), '09/12/2025'); assert.equal(xlDate('5-3-2026'), '05/03/2026'); assert.equal(xlDate('2026-12-09'), '09/12/2026'); assert.equal(xlDate('soon'), '');
  assert.match(checkExcel(recvX([])), /no rows to receive/); assert.match(checkExcel(issX([])), /no rows to issue/);
  assert.match(checkExcel({ ...recvX([{}]), type: 'X' }), /receives or issues/);
  assert.equal(checkExcel(recvX([{ sku: 'A' }])), '');
});

test('rights and missing checks are said in words', async () => {
  const db = fakeTxDb(START());
  const rows = [{ line: 2, sku: 'AA-1', qty: 1, who: 'Press', orderNo: 'ORD-1' }];
  for (const p of [null, {}, { vendor: true, admin: true }]) await assert.rejects(fgExcel('m@x.com', recvX(rows), deps(db, p)), /Can add stock entries/);
  await assert.rejects(fgExcel('m@x.com', recvX(rows), deps(db, MAKER, { recvOrderCheck: undefined })), /not on this server yet/);
  await assert.rejects(fgExcel('m@x.com', issX(rows), deps(db, MAKER, { shareRefusal: undefined })), /not on this server yet/);
  assert.equal(db.writes(), 0);
});

test('receive: every row checked, earlier rows count for later ones, written together, same sheet twice once', async () => {
  const db = fakeTxDb(START());
  const rows = [
    { line: 2, date: '08-12-2026', sku: 'aa-1', qty: '3', who: 'Press A', orderNo: 'ord-1', pick: 'Order Console' },
    { line: 3, sku: 'AA-1', qty: 4, who: 'Press A', orderNo: 'ORD-1', over: 'press sent extra' },
  ];
  const r = await fgExcel('m@x.com', recvX(rows), deps(db));
  assert.equal(r.count, 2); assert.equal(r.pieces, 7); assert.equal(r.over, 1);
  const out = ledger(db); assert.equal(out.length, 2);
  assert.equal(out[0].date, '08/12/2026'); assert.equal(out[1].date, '09/12/2026');
  assert.equal(out[1].overQty, 2); assert.equal(out[1].overStatus, 'open'); assert.equal(out[0].source, 'excel: in.xlsx'); assert.equal(out[0].createdBy, 'm@x.com');
  const w = db.writes();
  const again = await fgExcel('m@x.com', recvX(rows), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
});

test('one bad row writes nothing and names every bad line', async () => {
  const db = fakeTxDb(START());
  const rows = [
    { line: 2, sku: 'AA-1', qty: 1, who: 'P', orderNo: 'ORD-1' },
    { line: 3, sku: 'ZZ-9', qty: 1, who: 'P', orderNo: 'ORD-1' },
    { line: 4, sku: 'AA-1', qty: 'x', who: 'P', orderNo: 'ORD-1' },
    { line: 5, sku: 'AA-1', qty: 1, who: '', orderNo: 'ORD-1' },
    { line: 6, sku: 'AA-1', qty: 1, who: 'P', orderNo: 'ORD-1', date: 'soon' },
    { line: 7, sku: 'AA-1', qty: 9, who: 'P', orderNo: 'ORD-1' },
  ];
  await assert.rejects(fgExcel('m@x.com', recvX(rows), deps(db)), (e: any) => /5 row\(s\) need fixing/.test(e.message) && /Line 3 \(ZZ-9\)/.test(e.message) && /Line 7 \(AA-1\): 5 piece\(s\) more/.test(e.message));
  assert.equal(db.writes(), 0);
});

test('issue: the shelf goes down row by row; order Auto or "no order — why"; the share check covers the sheet', async () => {
  const db = fakeTxDb(START());   // AA-1 has 10
  await assert.rejects(fgExcel('m@x.com', issX([{ line: 2, sku: 'AA-1', qty: 6, who: 'Shop' }, { line: 3, sku: 'AA-1', qty: 6, who: 'Shop2' }]), deps(db)), /Line 3 \(AA-1\): You don't have enough stock — AA-1 has 4/);
  assert.equal(db.writes(), 0);
  const r = await fgExcel('m@x.com', issX([{ line: 2, sku: 'AA-1', qty: 6, who: 'Shop' }, { line: 3, sku: 'AA-1', qty: 4, who: 'Shop2', noOrderWhy: 'sample' }]), deps(db));
  assert.equal(r.pieces, 10);
  const out = ledger(db); assert.deepEqual(out[0].orders, [{ orderNo: 'ORD-9', qty: 6 }]); assert.equal(out[1].noOrderWhy, 'sample'); assert.equal(out[0].issuedFor, 'Shop');
  const kept = fakeTxDb(START());
  await assert.rejects(fgExcel('m@x.com', issX([{ line: 2, sku: 'AA-1', qty: 2, who: 'Shop' }]), deps(kept, MAKER, { shareRefusal: async () => 'AA-1 is kept for Custom orders.' })), /kept for Custom orders. Nothing has been saved/);
  assert.equal(kept.writes(), 0);
});

test('same-day warnings are returned, not refusals', async () => {
  const db = fakeTxDb({ ...START(), 'pt_fgiLedger/r0': { _id: 'r0', txnType: 'RECEIVE', sku: 'AA-1', qty: 1, date: '09/12/2026', receivedFrom: 'Press A', orderNo: 'ORD-1' } });
  const r = await fgExcel('m@x.com', recvX([{ line: 2, sku: 'AA-1', qty: 1, who: 'press a', orderNo: 'ORD-1' }]), deps(db));
  assert.equal(r.warnings.length, 1); assert.match(r.warnings[0].text, /already received from "press a" on 09\/12\/2026/);
});
