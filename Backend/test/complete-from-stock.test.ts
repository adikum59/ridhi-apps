import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completeFromStock, checkCompleteFromStock, workStarted, isMto, SO_STOCK_REASON, FGC_REASON_IN_PRODUCTION, NO_CONSOLE, NO_BOARD } from '../src/erp/actions/complete-from-stock.ts';
import { FGC_REASON } from '../src/erp/actions/fg-custom-issue.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T20:00:00Z');   // India 10 Dec
const SO = { orderNo: 'SO-100', sku: 'AA-1', qty: 5, made: 0, pressed: 0, fromStock: 0, open: true };
const SHP = { orderNo: 'SHP-8123', sku: 'AA-1', qty: 4, made: 0, pressed: 0, fromStock: 0, open: true, shopOrderNo: '8123' };
const START = () => ({
  'pt_masterDB/m1': { sku: 'AA-1' }, 'pt_masterDB/m2': { sku: 'BB-2' },
  'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 10 }, 'pt_fgiLedger/o2': { _id: 'o2', txnType: 'OPENING', sku: 'BB-2', qty: 3 },
  'pt_orderBook/ob1': { orderNo: 'SO-100', sku: 'AA-1', qty: 5 },
});
const book = (...ls: any[]) => { const m: any = {}; ls.forEach(l => { m[l.orderNo + '|' + l.sku] = l; }); return async (o: string, s: string) => m[o + '|' + s] ?? null; };
const deps = (db: any, perms: any = { tabs: ['ord'] }, more: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, shareRefusal: async () => '', lineOf: book(SO, SHP), ...more });
const con = (o: any = {}) => ({ requestId: 'req-12345678', op: 'console' as const, orderNo: 'so-100', sku: 'aa-1', pcs: 3, note: 'ready', ...o });
const brd = (o: any = {}) => ({ requestId: 'req-87654321', op: 'shpboard' as const, orderNo: 'shp-8123', sku: 'aa-1', pcs: 2, note: '', ...o });
const BOARD_PERMS = { prodEdit: true, tabs: ['fgi'] };
const ledgerRows = (db: any) => Object.keys(db.store).filter(k => k.startsWith('pt_fgiLedger/ISS-'));

test('input words', () => {
  assert.match(checkCompleteFromStock(null), /Nothing was sent/);
  assert.match(checkCompleteFromStock(con({ requestId: 'x' })), /no id/);
  assert.match(checkCompleteFromStock(con({ op: 'zzz' })), /which screen/);
  assert.match(checkCompleteFromStock(con({ orderNo: '' })), /Which order/);
  assert.match(checkCompleteFromStock(con({ pcs: 0 })), /how many pieces/);
  assert.match(checkCompleteFromStock(con({ pcs: 1.5 })), /how many pieces/);
  assert.match(checkCompleteFromStock(con({ orderNo: 'SHP-8123' })), /SHP board or by shipping/);
  assert.match(checkCompleteFromStock(brd({ orderNo: 'SO-100' })), /not a Shopify or Online order/);
  assert.match(checkCompleteFromStock({ requestId: 'req-12345678', op: 'approve', orderNo: 'SO-1', items: [{ sku: 'a', pcs: 1 }, { sku: 'A', pcs: 1 }] }), /twice/);
  assert.match(checkCompleteFromStock({ requestId: 'req-12345678', op: 'approve', orderNo: 'SO-1', items: [{ sku: 'a', pcs: 0 }] }), /how many pieces/);
  assert.match(checkCompleteFromStock({ requestId: 'req-12345678', op: 'approve', orderNo: 'SO-1', items: [{ sku: 'a', pcs: -1 }] }), /whole pieces/);
  assert.equal(checkCompleteFromStock(con()), '');
  assert.equal(checkCompleteFromStock(brd()), '');
  assert.equal(isMto('onl-5'), true); assert.equal(isMto('SO-5'), false);
});

test('rights: console = Order Console section, board = prodEdit + Finished Goods section, fg box = finished-goods right; never a vendor', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }, { tabs: ['fgi'] }, { fgiEntry: true }]) await assert.rejects(completeFromStock('m@x.com', con(), deps(db, p)), new RegExp(NO_CONSOLE.slice(0, 20) + '|Can add stock entries'));
  for (const p of [{ prodEdit: true }, { tabs: ['fgi'] }, { prodEdit: true, tabs: ['ord'] }, { fgiEdit: true }]) await assert.rejects(completeFromStock('m@x.com', brd(), deps(db, p)), /SHP board/);
  await assert.rejects(completeFromStock('m@x.com', con({ from: 'fg' }), deps(db, { tabs: ['ord'] })), /Can add stock entries/);
  await assert.rejects(completeFromStock('m@x.com', { requestId: 'req-12345678', op: 'approve', orderNo: 'SO-100', items: [{ sku: 'AA-1', pcs: 1 }] }, deps(db, { prodEdit: true })), /Can add stock entries/);
  assert.equal(NO_BOARD.includes('SHP board'), true);
  assert.equal(db.writes(), 0);
});

test('the order lines and the share check must be on the server', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(completeFromStock('m@x.com', con(), deps(db, undefined, { lineOf: undefined })), /order lines are not on this server/);
  await assert.rejects(completeFromStock('m@x.com', con(), deps(db, undefined, { shareRefusal: undefined })), /store-share check is not on this server/);
  assert.equal(db.writes(), 0);
});

test('Order Console: issue row naming the order + the line credited, ONE write; a repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await completeFromStock('m@x.com', con(), deps(db));
  assert.equal(r.stockNow, 7); assert.equal(r.repeat, false);
  const row = db.store['pt_fgiLedger/' + r.id];
  assert.deepEqual({ t: row.txnType, s: row.sku, q: row.qty, d: row.date, f: row.issuedFor, o: row.stockForOrder, re: row.reason, n: row.remarks, b: row.createdBy },
    { t: 'ISSUE', s: 'AA-1', q: 3, d: '10/12/2026', f: 'Order SO-100', o: 'SO-100', re: 'Order Console — completed from ready stock', n: 'ready', b: 'm@x.com' });
  assert.equal(db.store['pt_orderBook/ob1/stockDone'], 3);
  assert.deepEqual(db.store['pt_orderBook/ob1/stockLog'].map((l: any) => [l.qty, l.by, l.fgi, l.note]), [[3, 'm@x.com', r.id, 'ready']]);
  assert.equal(db.writes(), 3);
  const again = await completeFromStock('m@x.com', con(), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), 3); assert.equal(ledgerRows(db).length, 1);
});

test('Order Console: a second press with a new request id cannot credit twice (the line the server was given is stale)', async () => {
  const db = fakeTxDb(START());
  await completeFromStock('m@x.com', con(), deps(db));
  // the cached line still says nothing came from stock; the order book now says 3
  await assert.rejects(completeFromStock('m@x.com', con({ requestId: 'req-22222222', pcs: 3 }), deps(db)), /Only 2 piece\(s\) of this line are still owed/);
  const ok = await completeFromStock('m@x.com', con({ requestId: 'req-33333333', pcs: 2 }), deps(db));
  assert.equal(ok.stockNow, 5); assert.equal(db.store['pt_orderBook/ob1/stockDone'], 5);
  assert.equal(db.store['pt_orderBook/ob1/stockLog'].length, 2);
});

test('Order Console: the line, the shelf, the share check, the master, a line already complete, a made line', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(completeFromStock('m@x.com', con({ pcs: 6 }), deps(db)), /Only 5 piece\(s\) of this line are still owed/);
  await assert.rejects(completeFromStock('m@x.com', con(), deps(db, undefined, { lineOf: book(), })), /has no line for AA-1/);
  await assert.rejects(completeFromStock('m@x.com', con({ sku: 'ZZ-9' }), deps(db)), /not in the master database/);
  await assert.rejects(completeFromStock('m@x.com', con(), deps(db, undefined, { lineOf: book({ ...SO, open: false }) })), /complete already/);
  await assert.rejects(completeFromStock('m@x.com', con(), deps(db, undefined, { shareRefusal: async () => 'Only 2 piece(s) are kept for SO-100.' })), /Only 2 piece\(s\) are kept/);
  // a line the floor has already made 4 of: only 1 is still owed
  await assert.rejects(completeFromStock('m@x.com', con({ pcs: 2 }), deps(db, undefined, { lineOf: book({ ...SO, made: 4, received: 4 }) })), /Only 1 piece/);
  const few = fakeTxDb({ ...START(), 'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 2 } });
  await assert.rejects(completeFromStock('m@x.com', con(), deps(few)), /has 2 piece\(s\) in the India Store and this issue asks for 3/);
  const gone = fakeTxDb({ 'pt_masterDB/m1': { sku: 'AA-1' }, 'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 10 } });
  await assert.rejects(completeFromStock('m@x.com', con(), deps(gone)), /order-book row is gone/);
  for (const d of [db, few, gone]) assert.equal(d.writes(), 0);
});

test('SHP board: issue row + board record + hand-over in one write; the second half completes the hand-over', async () => {
  const db = fakeTxDb(START());
  const r = await completeFromStock('m@x.com', brd(), deps(db, BOARD_PERMS));
  const row = db.store['pt_fgiLedger/' + r.id];
  assert.deepEqual({ t: row.txnType, q: row.qty, f: row.issuedFor, o: row.shpOrderNo, re: row.reason }, { t: 'ISSUE', q: 2, f: 'Shopify order 8123', o: 'SHP-8123', re: 'SHP board — completed from ready stock' });
  assert.equal(r.stockNow, 8);
  assert.equal(db.store['pt_shpBoardTest/SHP-8123__AA-1'].stockQty, 2);
  const sp = db.store['pt_shopProd/SHP-8123__AA-1'];
  assert.equal(sp.handedQty, 2); assert.equal(sp.handedAt, undefined); assert.equal(sp.handLog.length, 1);
  assert.equal(db.writes(), 3);
  assert.equal((await completeFromStock('m@x.com', brd(), deps(db, BOARD_PERMS))).repeat, true); assert.equal(db.writes(), 3);
  await completeFromStock('m@x.com', brd({ requestId: 'req-99999999' }), deps(db, BOARD_PERMS));
  assert.equal(db.store['pt_shpBoardTest/SHP-8123__AA-1'].stockQty, 4);
  const sp2 = db.store['pt_shopProd/SHP-8123__AA-1'];
  assert.equal(sp2.handedQty, 4); assert.equal(sp2.handLog.length, 2); assert.equal(sp2.handedBy, 'm@x.com'); assert.ok(sp2.handedAt);
  await assert.rejects(completeFromStock('m@x.com', brd({ requestId: 'req-00000001', pcs: 1 }), deps(db, BOARD_PERMS)), /Only 0 piece\(s\) of this line still need to be made/);
});

test('SHP board: admin may; pressed pieces are not made twice; shipping owed; handed over; shelf; share check', async () => {
  const press = fakeTxDb({ ...START(), 'pt_shpBoardPress/p1': { orderNo: 'SHP-8123', sku: 'AA-1', pieces: 3 } });
  await assert.rejects(completeFromStock('m@x.com', brd(), deps(press, BOARD_PERMS, { lineOf: book({ ...SHP, pressed: 3 }) })), /Only 1 piece\(s\) of this line still need to be made/);
  const sent = fakeTxDb({ ...START(), 'pt_shopProd/SHP-8123__AA-1': { orderNo: 'SHP-8123', sku: 'AA-1', handedQty: 3 } });
  await assert.rejects(completeFromStock('m@x.com', brd(), deps(sent, BOARD_PERMS)), /Only 1 piece\(s\) of this line are still to go to shipping/);
  const done = fakeTxDb({ ...START(), 'pt_shopProd/SHP-8123__AA-1': { handedAt: '2026-12-01T00:00:00Z', handedQty: 4 } });
  await assert.rejects(completeFromStock('m@x.com', brd(), deps(done, BOARD_PERMS)), /handed over to shipping already/);
  const db = fakeTxDb(START());
  await assert.rejects(completeFromStock('m@x.com', brd({ pcs: 5 }), deps(db, BOARD_PERMS)), /Only 4 piece\(s\) of this line still need to be made/);
  await assert.rejects(completeFromStock('m@x.com', brd(), deps(db, BOARD_PERMS, { shareRefusal: async () => 'Only 1 piece(s) are kept for SHP-8123.' })), /Only 1 piece\(s\) are kept/);
  const few = fakeTxDb({ ...START(), 'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 1 } });
  await assert.rejects(completeFromStock('m@x.com', brd(), deps(few, BOARD_PERMS)), /has 1 piece\(s\) in the India Store/);
  for (const d of [press, sent, done, db, few]) assert.equal(d.writes(), 0);
  const ok = await completeFromStock('m@x.com', brd(), deps(db, { admin: true }));
  assert.equal(ok.stockNow, 8);
});

test('SHP board: a quilt is "made" when it is back filled, not pressed', async () => {
  const q = { ...SHP, articleType: 'Quilt', pressed: 4 };
  const db = fakeTxDb({ ...START(), 'pt_shpBoardTest/SHP-8123__AA-1': { orderNo: 'SHP-8123', sku: 'AA-1', fill: { rec: { a: { qty: 3 } } } } });
  await assert.rejects(completeFromStock('m@x.com', brd({ pcs: 2 }), deps(db, BOARD_PERMS, { lineOf: book(q) })), /Only 1 piece\(s\) of this line still need to be made/);
  const ok = await completeFromStock('m@x.com', brd({ pcs: 1 }), deps(db, BOARD_PERMS, { lineOf: book(q) }));
  assert.equal(db.store['pt_shpBoardTest/SHP-8123__AA-1'].stockQty, 1);
  assert.deepEqual(db.store['pt_shpBoardTest/SHP-8123__AA-1'].fill, { rec: { a: { qty: 3 } } });   // the filler's own record is kept
  assert.equal(ok.results[0].handedOver, 1);
});

test('approve: every SKU goes the way its order goes, with the approval reason; all or nothing; a repeat writes nothing', async () => {
  const L2 = { orderNo: 'SO-200', sku: 'AA-1', qty: 4, made: 0, pressed: 0, fromStock: 0, open: true }, L3 = { orderNo: 'SO-200', sku: 'BB-2', qty: 2, made: 0, pressed: 0, fromStock: 0, open: true };
  const start = { ...START(), 'pt_orderBook/ob2': { orderNo: 'SO-200', sku: 'AA-1', qty: 4 }, 'pt_orderBook/ob3': { orderNo: 'SO-200', sku: 'BB-2', qty: 2 } };
  const a = { requestId: 'req-12345678', op: 'approve' as const, orderNo: 'so-200', items: [{ sku: 'aa-1', pcs: 4 }, { sku: 'bb-2', pcs: 0 }, { sku: 'BB-2', pcs: 2 }].filter((_, i) => i !== 1) };
  const db = fakeTxDb(start);
  const r = await completeFromStock('m@x.com', a, deps(db, { fgiEntry: true }, { lineOf: book(L2, L3) }));
  assert.equal(r.results.length, 2);
  const rows = ledgerRows(db).map(k => db.store[k]);
  assert.deepEqual(rows.map(x => [x.sku, x.qty, x.reason, x.stockForOrder]).sort(), [['AA-1', 4, SO_STOCK_REASON, 'SO-200'], ['BB-2', 2, SO_STOCK_REASON, 'SO-200']]);
  assert.equal(db.store['pt_orderBook/ob2/stockDone'], 4); assert.equal(db.store['pt_orderBook/ob3/stockDone'], 2);
  const w = db.writes();
  assert.equal((await completeFromStock('m@x.com', a, deps(db, { fgiEntry: true }, { lineOf: book(L2, L3) }))).repeat, true); assert.equal(db.writes(), w);
  // BB-2 has 3 on the shelf; asking 4 for the second SKU stops the whole thing — the first SKU is not issued either
  const db2 = fakeTxDb({ ...start, 'pt_fgiLedger/o2': { _id: 'o2', txnType: 'OPENING', sku: 'BB-2', qty: 1 } });
  await assert.rejects(completeFromStock('m@x.com', a, deps(db2, { tabs: ['ord'] }, { lineOf: book(L2, L3) })), /BB-2 has 1 piece\(s\)/);
  assert.equal(db2.writes(), 0); assert.equal(ledgerRows(db2).length, 0);
  await assert.rejects(completeFromStock('m@x.com', a, deps(db2, { tabs: ['ord'] }, { lineOf: book(L2) })), /has no line for BB-2/);
  // a Shopify order approved: its SKU goes the SHP-board way (hand-over to shipping)
  const s = await completeFromStock('m@x.com', { requestId: 'req-12345678', op: 'approve', orderNo: 'SHP-8123', items: [{ sku: 'AA-1', pcs: 2 }] }, deps(fakeTxDb(START()), { fgiEdit: true }));
  assert.equal(s.results[0].handedOver, 2);
});

test('Finished Goods box: an order the floor has started is refused; only an admin may go on, and the row says so', async () => {
  const started = { ...SO, cut: 2, pendingMake: 3 };
  const db = fakeTxDb(START());
  await assert.rejects(completeFromStock('m@x.com', con({ from: 'fg' }), deps(db, { fgiEntry: true }, { lineOf: book(started) })), /in production.*Only an admin.*2 cut/);
  await assert.rejects(completeFromStock('m@x.com', con({ from: 'fg' }), deps(db, { admin: true }, { lineOf: book(started) })), /in production.*2 cut.*goOn/);
  assert.equal(db.writes(), 0);
  const ok = await completeFromStock('m@x.com', con({ from: 'fg', goOn: true }), deps(db, { admin: true }, { lineOf: book(started) }));
  assert.equal(db.store['pt_fgiLedger/' + ok.id].reason, FGC_REASON_IN_PRODUCTION);
  // cloth given out counts as started; a line not started gets the plain Custom reason
  const cloth = fakeTxDb({ ...START(), 'pt_flowDemand/SO-100__AA-1/fabricReady': { vendor: 'Printer X' } });
  await assert.rejects(completeFromStock('m@x.com', con({ from: 'fg' }), deps(cloth, { fgiEdit: true }, { lineOf: book({ ...SO, pendingMake: 5 }) })), /cloth given out to Printer X/);
  const fresh = fakeTxDb(START());
  const plain = await completeFromStock('m@x.com', con({ from: 'fg', pcs: 7 }), deps(fresh, { fgiEntry: true }, { lineOf: book({ ...SO, pendingMake: 5 }) }));   // may issue more than the line owed: credited only what it owed
  assert.equal(fresh.store['pt_fgiLedger/' + plain.id].reason, FGC_REASON);
  assert.equal(fresh.store['pt_orderBook/ob1/stockDone'], 5); assert.equal(plain.results[0].credited, 5);
  assert.deepEqual(workStarted({ ...SO, pendingMake: 0, cut: 5 }, null), []);   // made in full: not in production
  assert.deepEqual(workStarted({ ...SO, pendingMake: 3, pressed: 4, fromStock: 3 }, null), ['1 pressed']);   // stock pieces count as pressed, not as work
});
