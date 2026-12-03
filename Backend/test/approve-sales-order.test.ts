import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approveSalesOrder, planApproval, checkApproveInput, NO_RIGHT } from '../src/erp/actions/approve-sales-order.ts';
import { fakeTx } from './fake-tx.ts';

const NOW = Date.parse('2026-11-28T10:00:00Z');
const order = () => ({
  _id: 'SO-101', channel: 'ONL', buyerName: 'Meera', orderDate: '2026-11-20', status: 'pending',
  lines: [
    { sku: 'rpc1', qty: 10, deliveryDate: '2026-12-10' },
    { sku: 'RPC1', qty: 5, deliveryDate: '2026-12-12' },     // the same SKU twice: one book row of 15
    { sku: 'RPC2', qty: 4 },                                  // no date of its own
  ],
});
const master = new Map([['RPC1', { sku: 'RPC1', articleType: 'Cushion', subtype: 'Square', color: 'Blue', size: '16x16' }]]);
const input = (extra: object = {}) => ({ requestId: 'req-so-0001', orderId: 'SO-101', mode: 'complete' as const, date: '2026-12-15', remarks: ' ok ', ...extra });

test('input checks', () => {
  assert.equal(checkApproveInput(input()), '');
  assert.match(checkApproveInput(input({ mode: 'complete', date: '' })), /delivery date/);
  assert.match(checkApproveInput(input({ mode: 'other' })), /how delivery is dated/);
  assert.match(checkApproveInput(input({ orderId: 'a/b' })), /Which order/);
});

test('one date for the whole order: every line gets it; one book row per SKU with the summed quantity', () => {
  const p = planApproval(order(), new Set(), master, input(), 'boss@x.com', '2026-11-28T10:00:00.000Z') as any;
  assert.equal(p.order.status, 'approved');
  assert.equal(p.order.approvedBy, 'boss@x.com');
  assert.equal(p.order.saRemarks, 'ok');
  assert.ok(p.order.lines.every((l: any) => l.deliveryDate === '2026-12-15'));
  assert.deepEqual(p.rows.map((r: any) => [r.id, r.qty]), [['ob_so_SO-101_RPC1', 15], ['ob_so_SO-101_RPC2', 4]]);
  assert.equal(p.rows[0].articleType, 'Cushion');
  assert.equal(p.rows[0].remarks, 'From approved Sales Order · Meera');
});

test('date on each line: refused while a line has none', () => {
  const p = planApproval(order(), new Set(), master, input({ mode: 'lines' }), 'b', 'T') as any;
  assert.match(p.error, /1 line\(s\) have no delivery date/);
});

test('approving again adds only what is missing, and the FIRST approval\'s name and time stay (3 Dec)', () => {
  const first = { ...order(), status: 'approved', approvedAt: '2026-11-20T09:00:00.000Z', approvedBy: 'first@x.com' };
  const p = planApproval(first, new Set(['RPC1']), master, input(), 'second@x.com', '2026-11-28T10:00:00.000Z') as any;
  assert.deepEqual(p.rows.map((r: any) => r.sku), ['RPC2']);
  assert.deepEqual([p.order.approvedBy, p.order.approvedAt, p.order.reapprovedBy], ['first@x.com', '2026-11-20T09:00:00.000Z', 'second@x.com']);
});

test('a cancelled, deleted or rejected order cannot be approved (3 Dec)', () => {
  for (const extra of [{ status: 'cancelled' }, { status: 'rejected' }, { status: 'deleted' }, { deleted: true }]) {
    assert.match((planApproval({ ...order(), ...extra }, new Set(), master, input(), 'b', 'T') as any).error, /cannot be approved/);
  }
});

test('B2B: the line describes the row, and a SKU the master lacks is flagged', () => {
  const o = { ...order(), channel: 'B2B', lines: [{ sku: 'NEW9', qty: 3, brand: 'Acme', itemName: 'Throw', label: 'No', material: 'Linen', color: 'Red', size: 'L' }] };
  const p = planApproval(o, new Set(), master, input(), 'b', '2026-11-28T10:00:00.000Z') as any;
  assert.equal(p.rows[0].needsSku, true);
  assert.equal(p.rows[0].color, 'Red');
  assert.equal(p.rows[0].remarks, 'From approved Sales Order · Meera · Acme · Throw · Material: Linen');
});

const start = (o: any, book: Record<string, any> = {}) => ({
  ...(o ? { 'pt_salesOrders/SO-101': o } : {}),
  ...Object.fromEntries(Object.entries(book).map(([k, v]) => ['pt_orderBook/' + k, v])),
  'pt_masterDB/a': { sku: 'RPC1', articleType: 'Cushion' },
});
const may = async () => ({ soApprove: true });
const depsOf = (db: ReturnType<typeof fakeTx>, perms: any = may) => ({ tx: db.tx, perms, now: () => NOW });

test('the right is checked by the server: no right, a vendor, or rights unknown → refused, nothing read or written', async () => {
  for (const perms of [async () => ({}), async () => ({ admin: true, vendor: true }), async () => null]) {
    const db = fakeTx(start(order()));
    await assert.rejects(approveSalesOrder('x@x.com', input(), depsOf(db, perms)), new RegExp(NO_RIGHT.slice(0, 30)));
    assert.deepEqual(db.calls, []);
  }
});

test('approval and every book row in ONE transaction', async () => {
  const db = fakeTx(start(order()));
  const r = await approveSalesOrder('boss@x.com', input(), depsOf(db));
  assert.deepEqual(r, { ok: true, orderId: 'SO-101', added: 2, alreadyInBook: 0 });
  assert.equal(db.commits(), 1);
  assert.equal(db.store['pt_salesOrders/SO-101'].status, 'approved');
  assert.ok(db.store['pt_orderBook/ob_so_SO-101_RPC1'] && db.store['pt_orderBook/ob_so_SO-101_RPC2']);
});

test('the book is read fresh: rows already there (from any key) are not written again; a repeat adds nothing', async () => {
  const db = fakeTx(start(order(), { old1: { orderNo: 'SO-101', sku: 'rpc1' } }));
  const r = await approveSalesOrder('boss@x.com', input(), depsOf(db));
  assert.equal(r.added, 1);
  assert.equal(db.store['pt_orderBook/ob_so_SO-101_RPC1'], undefined);
  const again = await approveSalesOrder('boss@x.com', input(), depsOf(db));
  assert.equal(again.added, 0);
});

test('an edit made by someone else in between is never lost: nothing saved, told to refresh (3 Dec)', async () => {
  const db = fakeTx(start(order()), { changed: ['pt_salesOrders/SO-101'] });
  await assert.rejects(approveSalesOrder('boss@x.com', input(), depsOf(db)), /changed by someone else/);
  assert.equal(db.commits(), 0);
  assert.equal(db.store['pt_orderBook/ob_so_SO-101_RPC1'], undefined);
});

test('all or nothing: a refused book save leaves the order not approved', async () => {
  const db = fakeTx(start(order()), { failSave: 'rt_save: at most 8 MB at once' });
  await assert.rejects(approveSalesOrder('boss@x.com', input(), depsOf(db)), /8 MB/);
  assert.equal(db.store['pt_salesOrders/SO-101'].status, 'pending');
});

test('an order that is gone is said plainly', async () => {
  const db = fakeTx(start(null));
  await assert.rejects(approveSalesOrder('boss@x.com', input(), depsOf(db)), /That order is gone/);
});
