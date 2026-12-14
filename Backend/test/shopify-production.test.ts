import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shopifyProduction, checkShop } from '../src/erp/actions/shopify-production.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const EDIT = { prodEdit: true };
const START = (more: Record<string, any> = {}) => ({
  'pt_orderBook/ob1': { id: 'ob1', orderNo: 'SHP-1001', sku: 'Q-1', qty: 10, src: 'SHP', articleType: 'Quilt', shopOrderNo: '1001' },
  'pt_orderBook/ob2': { id: 'ob2', orderNo: 'SHP-1001', sku: 'P-1', qty: 4, src: 'SHP', articleType: 'Pillow cover' },
  'pt_orderBook/ob3': { id: 'ob3', orderNo: 'B2B-7', sku: 'Q-1', qty: 6 },
  'pt_masterDB/m1': { sku: 'Q-1', articleType: 'Quilt', subtype: 'Quilt' },
  'pt_masterDB/m2': { sku: 'P-1', articleType: 'Pillow cover', subtype: 'Cover' },
  'pt_masters/vendor/v1': { code: 'V1', desc: 'Print House', category: 'Printing', active: true },
  'pt_masters/vendor/v2': { code: 'V2', desc: 'Embro Works', category: 'Embroidery', active: true },
  'pt_vendorByEmail/p@x,com': { code: 'V1', name: 'Print House' },
  ...more,
});
const deps = (db: any, perms: any = EDIT, more: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, ...more });
const base = (op: string, o: any = {}, id = 'req-' + op + '-0001') => ({ requestId: id, op: op as any, orderNo: 'SHP-1001', sku: 'Q-1', ...o });
const KEY = 'pt_shopProd/SHP-1001__Q-1';

test('input words', () => {
  assert.match(checkShop({ op: 'progress' }), /no id/);
  assert.match(checkShop({ requestId: 'req-00001', op: 'zap' }), /Say what to do/);
  assert.match(checkShop({ requestId: 'req-00001', op: 'assign', lines: [] }), /Tick the line/);
  assert.match(checkShop({ requestId: 'req-00001', op: 'accept', items: [] }), /how many arrived/);
  assert.match(checkShop({ requestId: 'req-00001', op: 'printed', orderNo: '', sku: 'A' }), /Which line/);
  assert.equal(checkShop(base('progress')), '');
});

test('progress: saved, repeat writes nothing, refusals are in words', async () => {
  const db = fakeTxDb(START());
  const x = base('progress', { cut: 5, issued: 5, received: 5, pressed: 3, remarks: 'ok' });
  const r = await shopifyProduction('u@x.com', x, deps(db));
  assert.equal(r.repeat, false);
  assert.equal(db.store[KEY].cut, 5); assert.equal(db.store[KEY].by, 'u@x.com');
  const w = db.writes();
  assert.equal((await shopifyProduction('u@x.com', x, deps(db))).repeat, true);
  assert.equal(db.writes(), w);
  await assert.rejects(shopifyProduction('u@x.com', base('progress', { cut: 5, issued: 5, received: 5, pressed: 6 }, 'req-progress-0002'), deps(db)), /Pressed \(6\) is more than received/);
  await assert.rejects(shopifyProduction('u@x.com', base('progress', { cut: '2.5' }, 'req-progress-0003'), deps(db)), /whole pieces/);
  await assert.rejects(shopifyProduction('u@x.com', base('progress', { cut: 3, issued: 4 }, 'req-progress-0004'), deps(db)), /Issued \(4\) is more than cut/);
  await assert.rejects(shopifyProduction('u@x.com', base('progress', { cut: 40, issued: 40, received: 40 }, 'req-progress-0005'), deps(db)), /two goes/);
  await assert.rejects(shopifyProduction('u@x.com', base('progress', { orderNo: 'SHP-9', cut: 1 }, 'req-progress-0006'), deps(db)), /no longer in the order book/);
});

test('progress: cut is held to what the printer printed', async () => {
  const db = fakeTxDb(START({ [KEY]: { orderNo: 'SHP-1001', sku: 'Q-1', printer: 'V1', printed: 2 } }));
  await assert.rejects(shopifyProduction('u@x.com', base('progress', { cut: 5 }), deps(db)), /5 cut, but only 2 printed. Print House has to record/);
  await shopifyProduction('u@x.com', base('progress', { cut: 2 }, 'req-progress-0009'), deps(db));
  assert.equal(db.store[KEY].printer, 'V1'); assert.equal(db.store[KEY].printed, 2);
});

test('no right, no vendor, no perms', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true, prodEdit: true }])
    for (const op of ['progress', 'handover', 'quilt']) await assert.rejects(shopifyProduction('u@x.com', base(op, { cut: 1 }), deps(db, p)), /Can edit production entries/);
  for (const p of [null, {}, { prodEdit: true }, { vendor: true, shopAssign: true }])
    await assert.rejects(shopifyProduction('u@x.com', base('assign', { printer: 'V1', lines: [{ orderNo: 'SHP-1001', sku: 'Q-1' }] }), deps(db, p)), /Can assign printers/);
  for (const p of [null, {}, { vendor: true, tabs: ['shopify'] }])
    await assert.rejects(shopifyProduction('u@x.com', base('accept', { items: [{ orderNo: 'SHP-1001', sku: 'Q-1', qty: 1 }] }), deps(db, p)), /needs the Shopify tab/);
  await assert.rejects(shopifyProduction('u@x.com', base('printed', { printed: 1 }), deps(db, EDIT)), /Only the printer/);
  assert.equal(db.writes(), 0);
});

test('assign: to a printer, mirrored, same again, off again', async () => {
  const db = fakeTxDb(START());
  const x = base('assign', { printer: 'V1', lines: [{ orderNo: 'SHP-1001', sku: 'Q-1' }, { orderNo: 'SHP-1001', sku: 'P-1' }] });
  const r = await shopifyProduction('u@x.com', x, deps(db, { shopAssign: true }));
  assert.equal(r.done, 2);
  assert.equal(db.store[KEY].printer, 'V1'); assert.equal(db.store[KEY].assignedBy, 'u@x.com');
  const vo = db.store['pt_vendorOrders/V1/vpo_shop_V1'];
  assert.equal(vo.lines.length, 2); assert.equal(vo.lines[0].qty, 10); assert.equal(vo.orderNo, 'VPO-SHOP-V1'); assert.equal(vo.orderDate, '09-12-2026');
  const w = db.writes();
  const again = await shopifyProduction('u@x.com', base('assign', { printer: 'V1', lines: [{ orderNo: 'SHP-1001', sku: 'Q-1' }] }, 'req-assign-0002'), deps(db, { shopAssign: true }));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
  /* a move to another printer takes the line out of the first printer's copy */
  await shopifyProduction('u@x.com', base('assign', { printer: 'V1', lines: [{ orderNo: 'SHP-1001', sku: 'P-1' }] }, 'req-assign-0003'), deps(db, { admin: true }));
  await shopifyProduction('u@x.com', base('assign', { printer: '', lines: [{ orderNo: 'SHP-1001', sku: 'Q-1' }] }, 'req-assign-0004'), deps(db, { shopAssign: true }));
  assert.equal(db.store[KEY].printer, ''); assert.equal(db.store['pt_vendorOrders/V1/vpo_shop_V1'].lines.length, 1);
  await shopifyProduction('u@x.com', base('assign', { printer: '', lines: [{ orderNo: 'SHP-1001', sku: 'P-1' }] }, 'req-assign-0005'), deps(db, { shopAssign: true }));
  assert.equal(db.store['pt_vendorOrders/V1/vpo_shop_V1'], undefined);      // an empty standing order is deleted
});

test('assign: refusals', async () => {
  const db = fakeTxDb(START());
  const L = [{ orderNo: 'SHP-1001', sku: 'Q-1' }];
  await assert.rejects(shopifyProduction('u@x.com', base('assign', { printer: 'NOPE', lines: L }), deps(db, EDIT && { admin: true })), /not in the vendor master/);
  await assert.rejects(shopifyProduction('u@x.com', base('assign', { printer: 'V2', lines: L }, 'req-assign-0002'), deps(db, { admin: true })), /Embro Works is a embroidery, not a printer/);
  await assert.rejects(shopifyProduction('u@x.com', base('assign', { printer: 'V1', lines: [{ orderNo: 'SHP-77', sku: 'Q-1' }] }, 'req-assign-0003'), deps(db, { admin: true })), /not in the order book/);
  await assert.rejects(shopifyProduction('u@x.com', base('assign', { printer: 'V1', lines: L }, 'req-assign-0004'), deps(db, { admin: true }, { flowOwns: async () => true })), /Production flow order/);
  /* an order-book (non-SHP) line needs the order-book right, not the Shopify one */
  const B = [{ orderNo: 'B2B-7', sku: 'Q-1' }];
  await assert.rejects(shopifyProduction('u@x.com', base('assign', { printer: 'V1', lines: B }, 'req-assign-0005'), deps(db, { shopAssign: true })), /order book/);
  await shopifyProduction('u@x.com', base('assign', { printer: 'V1', lines: B }, 'req-assign-0006'), deps(db, { b2bAssign: true }));
  assert.equal(db.store['pt_shopProd/B2B-7__Q-1'].printer, 'V1');
  /* some good, some bad: the good are saved and the rest named */
  const mix = await shopifyProduction('u@x.com', base('assign', { printer: 'V1', lines: [...L, { orderNo: 'SHP-77', sku: 'Q-1' }] }, 'req-assign-0007'), deps(db, { shopAssign: true }));
  assert.equal(mix.done, 1); assert.match(mix.left[0], /SHP-77/);
  /* a printer cannot be taken off a line that has printed pieces */
  db.store[KEY].printed = 3;
  await assert.rejects(shopifyProduction('u@x.com', base('assign', { printer: '', lines: L }, 'req-assign-0008'), deps(db, { shopAssign: true })), /3 piece\(s\) are already recorded as printed by Print House/);
});

test('printed: only that printer or an admin; figures held; repeat', async () => {
  const db = fakeTxDb(START({ [KEY]: { orderNo: 'SHP-1001', sku: 'Q-1', printer: 'V1', cut: 4 } }));
  const mine = { vendor: true };
  await assert.rejects(shopifyProduction('o@x.com', base('printed', { printed: 8 }), deps(db, mine)), /Only Print House records the printing/);
  await assert.rejects(shopifyProduction('p@x.com', base('printed', { printed: 3 }, 'req-printed-0002'), deps(db, mine)), /already been cut/);
  await assert.rejects(shopifyProduction('p@x.com', base('printed', { printed: 31 }, 'req-printed-0003'), deps(db, mine)), /two goes/);
  await assert.rejects(shopifyProduction('p@x.com', base('printed', { printed: '7.5' }, 'req-printed-0004'), deps(db, mine)), /whole pieces/);
  const r = await shopifyProduction('p@x.com', base('printed', { printed: 8 }, 'req-printed-0005'), deps(db, mine));
  assert.equal(r.repeat, false); assert.equal(db.store[KEY].printed, 8); assert.equal(db.store[KEY].printedBy, 'p@x.com'); assert.equal(db.store[KEY].cut, 4);
  const w = db.writes();
  assert.equal((await shopifyProduction('p@x.com', base('printed', { printed: 8 }, 'req-printed-0006'), deps(db, mine))).repeat, true);
  assert.equal(db.writes(), w);
  await shopifyProduction('a@x.com', base('printed', { printed: 9 }, 'req-printed-0007'), deps(db, { admin: true }));
  assert.equal(db.store[KEY].printed, 9);
  const none = fakeTxDb(START());
  await assert.rejects(shopifyProduction('a@x.com', base('printed', { printed: 1 }), deps(none, { admin: true })), /Nobody has been given this line/);
});

const MADE = (recv: number, ok: number) => ({
  'pt_baseData/b1': { id: 'b1', orderNo: 'SHP-1001', sku: 'Q-1', receivedPieces: recv },
  'pt_qcChecks/q1': { id: 'q1', orderNo: 'SHP-1001', sku: 'Q-1', ok },
});
test('handover: needs received and QC; on, again, off', async () => {
  const none = fakeTxDb(START());
  await assert.rejects(shopifyProduction('u@x.com', base('handover'), deps(none)), /Nothing has been received/);
  const part = fakeTxDb(START(MADE(10, 6)));
  await assert.rejects(shopifyProduction('u@x.com', base('handover'), deps(part)), /4 piece\(s\) have not passed QC/);
  const db = fakeTxDb(START(MADE(10, 10)));
  const r = await shopifyProduction('u@x.com', base('handover'), deps(db));
  assert.equal(r.repeat, false); assert.equal(db.store[KEY].handedBy, 'u@x.com');
  const was = db.store[KEY].handedAt, w = db.writes();
  assert.equal((await shopifyProduction('x@x.com', base('handover', {}, 'req-handover-0002'), deps(db))).repeat, true);
  assert.equal(db.store[KEY].handedAt, was); assert.equal(db.writes(), w);
  await shopifyProduction('u@x.com', base('handover', { on: false }, 'req-handover-0003'), deps(db));
  assert.equal(db.store[KEY].handedAt, '');
  assert.equal((await shopifyProduction('u@x.com', base('handover', { on: false }, 'req-handover-0004'), deps(db))).repeat, true);
});

test('handover: closing short is for an admin, with a reason', async () => {
  const db = fakeTxDb(START(MADE(6, 6)));
  await assert.rejects(shopifyProduction('u@x.com', base('handover'), deps(db)), /only 6 of 10 piece\(s\) are done.*ask an admin/);
  await assert.rejects(shopifyProduction('a@x.com', base('handover', {}, 'req-handover-0002'), deps(db, { admin: true })), /no reason was given/);
  const r = await shopifyProduction('a@x.com', base('handover', { shortWhy: 'customer cancelled the rest' }, 'req-handover-0003'), deps(db, { admin: true }));
  assert.equal(r.shortClose.done, 6); assert.equal(db.store[KEY].shortClose.why, 'customer cancelled the rest');
  await shopifyProduction('a@x.com', base('handover', { on: false }, 'req-handover-0004'), deps(db, { admin: true }));
  assert.equal(db.store[KEY].shortClose, undefined);        // an undo clears the old note
});

test('quilt: only a quilt, on and off, not twice', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(shopifyProduction('u@x.com', base('quilt', { sku: 'P-1' }), deps(db)), /Only a quilt goes to the quilt team/);
  await assert.rejects(shopifyProduction('u@x.com', base('quilt', { on: false }, 'req-quilt-0002'), deps(db)), /never handed/);
  await shopifyProduction('u@x.com', base('quilt', {}, 'req-quilt-0003'), deps(db));
  assert.equal(db.store[KEY].quiltBy, 'u@x.com');
  await assert.rejects(shopifyProduction('u@x.com', base('quilt', {}, 'req-quilt-0004'), deps(db)), /already with the quilt team/);
  await shopifyProduction('u@x.com', base('quilt', { on: false }, 'req-quilt-0005'), deps(db));
  assert.equal(db.store[KEY].quiltAt, '');
});

test('accept: a receipt at a time, whole pieces, never more than is owed, repeat safe', async () => {
  const db = fakeTxDb(START());
  const SHIP = { tabs: ['shopify'] };
  const item = (q: any) => [{ orderNo: 'SHP-1001', sku: 'Q-1', qty: q }];
  const r = await shopifyProduction('s@x.com', base('accept', { items: item(4) }, 'req-accept-0001'), deps(db, SHIP));
  assert.equal(r.pieces, 4); assert.equal(db.store[KEY].handedQty, 4); assert.equal(db.store[KEY].handedAt, undefined);
  const w = db.writes();
  assert.equal((await shopifyProduction('s@x.com', base('accept', { items: item(4) }, 'req-accept-0001'), deps(db, SHIP))).repeat, true);
  assert.equal(db.writes(), w); assert.equal(db.store[KEY].handedQty, 4);
  await assert.rejects(shopifyProduction('s@x.com', base('accept', { items: item(7) }, 'req-accept-0002'), deps(db, SHIP)), /7 typed, 6 still to come.*Nothing was saved/);
  await assert.rejects(shopifyProduction('s@x.com', base('accept', { items: item('2.5') }, 'req-accept-0003'), deps(db, SHIP)), /whole pieces/);
  await assert.rejects(shopifyProduction('s@x.com', base('accept', { items: [...item(1), ...item(1)] }, 'req-accept-0004'), deps(db, SHIP)), /twice/);
  await assert.rejects(shopifyProduction('s@x.com', base('accept', { items: [{ orderNo: 'SHP-5', sku: 'Q-1', qty: 1 }] }, 'req-accept-0005'), deps(db, SHIP)), /not on the order book/);
  await shopifyProduction('s@x.com', base('accept', { items: item(6) }, 'req-accept-0006'), deps(db, { admin: true }));
  assert.equal(db.store[KEY].handedQty, 10); assert.equal(db.store[KEY].handedBy, 's@x.com'); assert.equal(db.store[KEY].handLog.length, 2);
  await assert.rejects(shopifyProduction('s@x.com', base('accept', { items: item(1) }, 'req-accept-0007'), deps(db, SHIP)), /already handed over/);
});

test('accept: one bad line stops the whole receipt', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(shopifyProduction('s@x.com', base('accept', { items: [{ orderNo: 'SHP-1001', sku: 'Q-1', qty: 2 }, { orderNo: 'SHP-1001', sku: 'P-1', qty: 9 }] }), deps(db, { tabs: ['shpacc'] })), /9 typed, 4 still to come/);
  assert.equal(db.writes(), 0);
});

test('a changed-by-someone-else error from the database leaves nothing saved', async () => {
  const db = fakeTxDb(START());
  const bad = { ...deps(db), tx: async (w: any, e: string) => db.tx(async (sql: any) => { const r = await w(sql); throw new Error('boom'); void r; }, e) };
  await assert.rejects(shopifyProduction('u@x.com', base('progress', { cut: 1 }), bad), /boom/);
  assert.equal(db.store[KEY], undefined);
});
