import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transferToStore, countOrReturnTransfer, addOpeningStock, fgStock, FGI_NO_EDIT, FGI_NO_SEND } from '../src/erp/actions/fg-store.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const deps = (db: ReturnType<typeof fakeTxDb>, perms: any = { admin: true }) => ({ tx: db.tx as any, perms: async () => perms, now: () => NOW });
const PRESS = { 'pt_pressInventory/p1': { id: 'p1', sku: 'rpc165-2020', pieces: 100, transferredQty: 10, orderNo: 'ORD1' } };
const MASTER = { 'pt_masterDB/m1': { sku: 'RPC165-2020' }, 'pt_masterDB/m2': { sku: 'RTC627-6060' } };
let n = 0;
const rid = () => 'req-f' + String(++n).padStart(6, '0');

test('stock: opening + counted-in + received − issued; pending and sent-back are not stock; FBA returns come off what went out', () => {
  const rows = [
    { sku: 'A', txnType: 'OPENING', qty: 10 }, { sku: 'A', txnType: 'RECEIVE', qty: 5 }, { sku: 'A', txnType: 'TRANSFER_IN', qty: 20, confirmed: true },
    { sku: 'A', txnType: 'TRANSFER_IN', qty: 7 }, { sku: 'A', txnType: 'TRANSFER_IN', qty: 9, reversed: true }, { sku: 'A', txnType: 'RECEIPT_CONFIRM', qty: 20 },
    { sku: 'a', txnType: 'ISSUE', qty: 4 }, { sku: 'A', txnType: 'FBA', qty: 6 }, { sku: 'A', txnType: 'FBA_RETURN', qty: 2 }, { sku: 'B', txnType: 'OPENING', qty: 99 },
  ];
  const b = fgStock(rows, 'a');
  assert.deepEqual([b.current, b.pending, b.issued, b.fba], [27, 7, 8, 4]);
});

test('send from press: admin only; fresh left-over; the press row remembers; a repeat writes nothing; more than left is refused', async () => {
  const db = fakeTxDb(PRESS);
  await assert.rejects(transferToStore('s@x.com', { requestId: rid(), picks: [{ id: 'p1', qty: 5 }] }, deps(db, { fgiEdit: true })), new RegExp(FGI_NO_SEND.slice(0, 25)));
  await assert.rejects(transferToStore('s@x.com', { requestId: rid(), picks: [{ id: 'p1', qty: 91 }] }, deps(db)), /RPC165-2020 has only 90 piece\(s\) left/);
  await assert.rejects(transferToStore('s@x.com', { requestId: rid(), picks: [{ id: 'gone', qty: 1 }] }, deps(db)), /no longer there/);
  const same = { requestId: rid(), picks: [{ id: 'p1', qty: 40 }], remarks: ' first ' };
  const a = await transferToStore('s@x.com', same, deps(db));
  assert.deepEqual([a.repeat, a.sent[0].sku, a.sent[0].qty, db.store['pt_pressInventory/p1'].transferredQty], [false, 'RPC165-2020', 40, 50]);
  const row = db.store['pt_fgiLedger/' + a.sent[0].id];
  assert.deepEqual([row.txnType, row.confirmed, row.fromPress, row.orderNo, row.remarks, row.createdBy], ['TRANSFER_IN', false, 'p1', 'ORD1', 'first', 's@x.com']);
  const w = db.writes();
  assert.equal((await transferToStore('s@x.com', same, deps(db))).repeat, true);
  assert.equal(db.writes(), w);
  await assert.rejects(transferToStore('s@x.com', { requestId: rid(), picks: [{ id: 'p1', qty: 51 }] }, deps(db)), /only 50 piece/);
  await assert.rejects(transferToStore('s@x.com', { requestId: rid(), picks: [{ id: 'p1', qty: 0 }] }, deps(db)), /whole number/);
  const raced = fakeTxDb(PRESS, { casChanged: true });
  await assert.rejects(transferToStore('s@x.com', { requestId: rid(), picks: [{ id: 'p1', qty: 1 }] }, deps(raced)), /changed by someone else/);
});

const SENT = { ...PRESS, 'pt_fgiLedger/T1': { _id: 'T1', txnType: 'TRANSFER_IN', sku: 'RPC165-2020', qty: 12, fromPress: 'p1', confirmed: false } };

test('count in: the count must match; once only; marker and confirmation together; needs fgiEdit or admin', async () => {
  const db = fakeTxDb(SENT);
  await assert.rejects(countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'count', id: 'T1', counted: 12 }, deps(db, { vendor: true, fgiEdit: true })), new RegExp(FGI_NO_EDIT.slice(0, 25)));
  await assert.rejects(countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'count', id: 'T1', counted: 11 }, deps(db, { fgiEdit: true })), /12 were sent and 11 were counted/);
  assert.equal(db.writes(), 0);
  const q = { requestId: rid(), op: 'count' as const, id: 'T1', counted: 12, remarks: 'ok' };
  const a = await countOrReturnTransfer('s@x.com', q, deps(db, { fgiEdit: true }));
  assert.deepEqual([a.qty, db.store['pt_fgiLedger/T1'].confirmed, db.store['pt_fgiLedger/T1'].receivedQty, db.store['pt_fgiLedger/T1'].receivedBy], [12, true, 12, 's@x.com']);
  const markers = Object.values(db.store).filter((v: any) => v?.txnType === 'RECEIPT_CONFIRM') as any[];
  assert.deepEqual([markers.length, markers[0].linkedTransferId], [1, 'T1']);
  const w = db.writes();
  assert.equal((await countOrReturnTransfer('s@x.com', q, deps(db))).repeat, true);
  assert.equal(db.writes(), w);
  await assert.rejects(countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'count', id: 'T1', counted: 12 }, deps(db)), /already counted in/);
  await assert.rejects(countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'back', id: 'T1', remarks: 'x' }, deps(db)), /already counted in/);
  await assert.rejects(countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'count', id: 'NOPE', counted: 1 }, deps(db)), /gone/);
});

test('From QC, to accept (fgacc): may count in and send back, and nothing else in the store', async () => {
  const acc = { replTabs: ['fgacc'] };
  const db = fakeTxDb({ ...SENT, ...MASTER });
  const a = await countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'count', id: 'T1', counted: 12 }, deps(db, acc));
  assert.deepEqual([a.qty, db.store['pt_fgiLedger/T1'].confirmed], [12, true]);
  const back = fakeTxDb({ ...SENT, 'pt_pressInventory/p1': { ...PRESS['pt_pressInventory/p1'], transferredQty: 22 } });
  assert.equal((await countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'back', id: 'T1', remarks: 'wrong colour' }, deps(back, acc))).gaveBack, true);
  // not send from press, not opening stock, and a vendor login with the box is still refused
  await assert.rejects(transferToStore('s@x.com', { requestId: rid(), picks: [{ id: 'p1', qty: 5 }] }, deps(fakeTxDb(PRESS), acc)), new RegExp(FGI_NO_SEND.slice(0, 25)));
  await assert.rejects(addOpeningStock('s@x.com', { requestId: rid(), lines: [{ sku: 'RPC165-2020', qty: 5 }] }, deps(db, acc)), new RegExp(FGI_NO_EDIT.slice(0, 25)));
  await assert.rejects(countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'count', id: 'T1', counted: 12 }, deps(fakeTxDb(SENT), { ...acc, vendor: true })), new RegExp(FGI_NO_EDIT.slice(0, 25)));
  // another section is not the box
  await assert.rejects(countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'count', id: 'T1', counted: 12 }, deps(fakeTxDb(SENT), { replTabs: ['fgi'] })), new RegExp(FGI_NO_EDIT.slice(0, 25)));
});

test('send back: a reason is needed; the pieces go back to the press row; then it cannot be counted in', async () => {
  const db = fakeTxDb({ ...SENT, 'pt_pressInventory/p1': { ...PRESS['pt_pressInventory/p1'], transferredQty: 22 } });
  await assert.rejects(countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'back', id: 'T1', remarks: ' ' }, deps(db)), /Say why/);
  const r = await countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'back', id: 'T1', remarks: 'wrong colour' }, deps(db));
  assert.deepEqual([r.gaveBack, db.store['pt_pressInventory/p1'].transferredQty, db.store['pt_fgiLedger/T1'].reversed], [true, 10, true]);
  assert.equal((Object.values(db.store).filter((v: any) => v?.txnType === 'RETURN_TO_PRESS')[0] as any).remarks, 'wrong colour');
  await assert.rejects(countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'count', id: 'T1', counted: 12 }, deps(db)), /already sent back/);
  // the press row gone: still sent back, said so
  const lone = fakeTxDb({ 'pt_fgiLedger/T1': SENT['pt_fgiLedger/T1'] });
  assert.equal((await countOrReturnTransfer('s@x.com', { requestId: rid(), op: 'back', id: 'T1', remarks: 'x' }, deps(lone))).gaveBack, false);
});

test('opening stock: every SKU must be in the master; a correction below zero is refused; a repeat writes nothing', async () => {
  const db = fakeTxDb({ ...MASTER, 'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'RPC165-2020', qty: 10 } });
  await assert.rejects(addOpeningStock('s@x.com', { requestId: rid(), lines: [{ sku: 'nope', qty: 5 }] }, deps(db)), /Not in the master database: NOPE/);
  await assert.rejects(addOpeningStock('s@x.com', { requestId: rid(), lines: [{ sku: 'RPC165-2020', qty: -11 }] }, deps(db)), /would be left at -1 pieces/);
  await assert.rejects(addOpeningStock('s@x.com', { requestId: rid(), lines: [{ sku: 'RPC165-2020', qty: 0 }] }, deps(db, { fgiEdit: true })), /not a quantity/);
  await assert.rejects(addOpeningStock('s@x.com', { requestId: rid(), lines: [{ sku: 'RPC165-2020', qty: 5 }] }, deps(db, {})), new RegExp(FGI_NO_EDIT.slice(0, 25)));
  assert.equal(db.writes(), 0);
  const q = { requestId: rid(), lines: [{ sku: 'rtc627-6060', qty: 45 }, { sku: 'RPC165-2020', qty: -4 }], remarks: ' count ' };
  const a = await addOpeningStock('s@x.com', q, deps(db, { fgiEdit: true }));
  assert.deepEqual([a.lines, a.pieces, a.repeat], [2, 41, false]);
  const rows = Object.values(db.store).filter((v: any) => v?._id) as any[];
  assert.deepEqual([fgStock(rows, 'RPC165-2020').current, fgStock(rows, 'RTC627-6060').current, rows.find(r => r.sku === 'RTC627-6060').remarks], [6, 45, 'count']);
  const w = db.writes();
  assert.equal((await addOpeningStock('s@x.com', q, deps(db))).repeat, true);
  assert.equal(db.writes(), w);
});
