import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fgScan, checkScan } from '../src/erp/actions/fg-scan.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const MAKER = { fgiEntry: true };
const START = () => ({
  'pt_masterDB/m1': { sku: 'AA-1' }, 'pt_masterDB/m2': { sku: 'BB-2' },
  'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 10 },
  'pt_fnskuMap': { n: 2, list: 'X001AAA\tAA-1\nX001BBB\tBB-2' },
});
const recvOrderCheck = async (_rows: any[], v: any) => {
  if (v.orderNo !== 'ORD-1') return { err: `${v.orderNo} is not in the Order Console.` };
  const over = v.qty > 5 ? v.qty - 5 : 0;
  if (over && !String(v.over || '').trim()) return { err: `${over} piece(s) more than ORD-1 ordered — say why.` };
  return { orderNo: 'ORD-1', orderSource: 'console', ...(over ? { overQty: over, overReason: v.over, overOrdered: 5 } : {}) };
};
const outOrderCheck = async (_rows: any[], v: any) => ({ fields: { orders: [{ orderNo: 'ORD-9', qty: v.qty }] } });
const deps = (db: any, perms: any = MAKER, more: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, recvOrderCheck, outOrderCheck, shareRefusal: async () => '', ...more });
const issue = (o: any = {}) => ({ op: 'scan' as const, batchId: 'batch-0001', type: 'ISSUE' as const, date: '2026-12-09', who: 'Shop', lines: [{ code: 'X001AAA', qty: 3 }], ...o });
const recv = (o: any = {}) => ({ op: 'scan' as const, batchId: 'batch-0002', type: 'RECEIVE' as const, date: '2026-12-09', orderNo: 'ORD-1', orderPick: 'console' as const, lines: [{ code: 'AA-1', qty: 2 }], ...o });
const rec = (db: any, path: string) => { const o: any = { ...db.store[path] }; for (const [k, v] of Object.entries<any>(db.store)) if (k.startsWith(path + '/')) o[k.slice(path.length + 1)] = v; return o; };
const ledgerIds = (db: any) => Object.keys(db.store).filter(k => /^pt_fgiLedger\/[A-Z]{3}-[^/]+$/.test(k));

test('input words', () => {
  assert.match(checkScan(issue({ type: 'FBA' })), /FBA lists/);
  assert.match(checkScan(issue({ lines: [] })), /Nothing is scanned/);
  assert.match(checkScan(issue({ lines: [{ code: 'A', qty: 0 }] })), /how many pieces/);
  assert.match(checkScan(issue({ who: '' })), /who or what/);
  assert.match(checkScan(recv({ orderNo: '' })), /Order Console order/);
  assert.match(checkScan(recv({ orderPick: 'external', extFrom: '' })), /who placed/);
  assert.match(checkScan({ op: 'zap' }), /Pick what to do/);
  assert.equal(checkScan(issue()), '');
});

test('rights', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }]) await assert.rejects(fgScan('m@x.com', issue(), deps(db, p)), /Can add stock entries/);
  await fgScan('m@x.com', issue(), deps(db, { admin: true }));
});

test('an FNSKU label resolves to its SKU; one row per SKU; the same batch again writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await fgScan('m@x.com', issue(), deps(db));
  assert.equal(r.pieces, 3); assert.equal(r.results[0].sku, 'AA-1');
  const [id] = ledgerIds(db); const row = rec(db, id);
  assert.deepEqual({ t: row.txnType, s: row.sku, q: row.qty, d: row.date, w: row.issuedFor, sc: row.scanned }, { t: 'ISSUE', s: 'AA-1', q: 3, d: '09/12/2026', w: 'Shop', sc: true });
  assert.deepEqual(row.orders, [{ orderNo: 'ORD-9', qty: 3 }]);
  const writes = db.writes();
  const again = await fgScan('m@x.com', issue(), deps(db));
  assert.equal(again.results[0].repeat, true); assert.equal(db.writes(), writes);
});

test('more scans of the same SKU grow the same row, only the new pieces checked', async () => {
  const db = fakeTxDb(START());
  await fgScan('m@x.com', issue(), deps(db));
  const [id] = ledgerIds(db);
  const r = await fgScan('m@x.com', issue({ lines: [{ code: 'X001AAA', qty: 2 }, { code: 'AA-1', qty: 2 }] }), deps(db));   // 4 in all
  assert.equal(r.results[0].added, 1); assert.equal(ledgerIds(db).length, 1);
  const row = rec(db, id);
  assert.equal(row.qty, 4); assert.deepEqual(row.orders, [{ orderNo: 'ORD-9', qty: 4 }]);
});

test('an issue cannot take more than the shelf; the share check can refuse; all SKUs or none', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(fgScan('m@x.com', issue({ lines: [{ code: 'AA-1', qty: 11 }] }), deps(db)), /AA-1: You don't have enough stock — it has 10/);
  await assert.rejects(fgScan('m@x.com', issue(), deps(db, MAKER, { shareRefusal: async () => 'AA-1 is kept for Custom orders.' })), /AA-1: AA-1 is kept/);
  await assert.rejects(fgScan('m@x.com', issue({ lines: [{ code: 'AA-1', qty: 2 }, { code: 'BB-2', qty: 2 }] }), deps(db)), /BB-2: You don't have enough stock/);
  assert.equal(ledgerIds(db).length, 0);
});

test('an unknown code stops the batch and says which; checks missing are said in words', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(fgScan('m@x.com', issue({ lines: [{ code: 'AA-1', qty: 1 }, { code: 'X999ZZZ', qty: 1 }] }), deps(db)), /not known \(X999ZZZ\)/);
  await assert.rejects(fgScan('m@x.com', issue(), deps(db, MAKER, { shareRefusal: undefined })), /not on this server yet/);
  await assert.rejects(fgScan('m@x.com', recv(), deps(db, MAKER, { recvOrderCheck: undefined })), /not on this server yet/);
  assert.equal(db.writes(), 0);
});

test('receive: the order check, and more than ordered needs a reason and is flagged open', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(fgScan('m@x.com', recv({ orderNo: 'ORD-2' }), deps(db)), /not in the Order Console/);
  await assert.rejects(fgScan('m@x.com', recv({ lines: [{ code: 'AA-1', qty: 8 }] }), deps(db)), /say why/);
  const r = await fgScan('m@x.com', recv({ lines: [{ code: 'AA-1', qty: 8, over: 'press sent extra' }] }), deps(db));
  assert.equal(r.over, 1);
  const row = rec(db, ledgerIds(db)[0]);
  assert.deepEqual({ t: row.txnType, o: row.orderNo, oq: row.overQty, os: row.overStatus, f: row.receivedFrom }, { t: 'RECEIVE', o: 'ORD-1', oq: 3, os: 'open', f: 'Scanned in' });
});

test('the FNSKU list: replaced whole, never empty, a big shrink needs shrinkOk', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(fgScan('m@x.com', { op: 'fnsku', lines: [] }, deps(db)), /no codes/);
  await assert.rejects(fgScan('m@x.com', { op: 'fnsku', lines: [{ fnsku: '', sku: 'A' }] }, deps(db)), /No row carried both/);
  const r = await fgScan('m@x.com', { op: 'fnsku', lines: [{ fnsku: 'x1', sku: 'a' }, { fnsku: 'X1', sku: 'AA-1' }, { fnsku: 'X2', sku: 'BB-2' }], src: 'pasted' }, deps(db));
  assert.equal(r.n, 2); assert.equal(db.store['pt_fnskuMap'].list, 'X1\tAA-1\nX2\tBB-2'); assert.equal(db.store['pt_fnskuMap'].by, 'm@x.com');
  const big = fakeTxDb({ ...START(), 'pt_fnskuMap': { n: 1000, list: 'X1\tA' } });
  await assert.rejects(fgScan('m@x.com', { op: 'fnsku', lines: [{ fnsku: 'X1', sku: 'A' }] }, deps(big)), /shrinkOk/);
  await fgScan('m@x.com', { op: 'fnsku', lines: [{ fnsku: 'X1', sku: 'A' }], shrinkOk: true }, deps(big));
});
