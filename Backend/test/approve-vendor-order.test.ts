import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approveVendorOrder, planVoApproval, checkVoInput, pickLines, istDay, NO_VO_RIGHT } from '../src/erp/actions/approve-vendor-order.ts';
import { fakeTx } from './fake-tx.ts';

const NOW = Date.parse('2026-11-28T20:00:00Z');   // 29 Nov, 1:30 AM in India
const req = () => ({
  id: 'vrq1', reqNo: 'VRQ-12', status: 'pending', vendorCode: 'V1', vendorName: 'Asha Prints', service: 'Block print',
  orderType: 'cut', requestedBy: 'buyer@x.com', notes: 'rush',
  lines: [{ sku: 'RPC1', qty: 10 }, { sku: 'RPC2', qty: 5, cancelled: true }, { sku: 'RPC3', qty: 7 }],
});
const vendors = [{ code: 'V1', name: 'Asha', desc: 'Asha Prints', email: 'ASHA@X.COM' }, { code: 'V2', name: 'Om', active: false }, { code: 'V3', name: 'Ravi Emb' }];
const input = (extra: object = {}) => ({ requestId: 'req-vo-0001', reqId: 'vrq1', ...extra });

test('input checks', () => {
  assert.equal(checkVoInput(input()), '');
  assert.match(checkVoInput(input({ reqId: 'a/b' })), /Which request/);
  assert.match(checkVoInput(input({ stampedLines: 'x' })), /not a list/);
});

test('the day is India time: the number and the order date follow it', () => {
  assert.deepEqual(istDay(NOW), { dmy: '29/11/2026', yymmdd: '261129', yyyymm: '202611' });
});

test('cancelled lines are left out; the page\'s stamped lines are taken only when they are the same lines', () => {
  const mine = req().lines;
  assert.deepEqual(pickLines(mine, undefined).map(l => l.sku), ['RPC1', 'RPC3']);
  const stamped = [{ sku: 'RPC1', qty: 10, orders: ['SO-1'] }, { sku: 'RPC3', qty: 7, orders: ['SO-2'] }];
  assert.deepEqual(pickLines(mine, stamped)[0].orders, ['SO-1']);
  const changed = [{ sku: 'RPC1', qty: 99, orders: ['SO-1'] }, { sku: 'RPC3', qty: 7 }];
  assert.equal(pickLines(mine, changed)[0].qty, 10);   // quantity changed by the page: the request's own lines are used
});

test('the order, the vendor login and the approved request, as the page writes them', () => {
  const p = planVoApproval(req(), vendors, null, input({ note: ' ok ' }), 'boss@x.com', 'T', '29/11/2026', 'VPO-261129-004') as any;
  assert.equal(p.order.id, 'vpo_vrq1');
  assert.equal(p.order.orderNo, 'VPO-261129-004');
  assert.equal(p.order.status, 'Placed');
  assert.equal(p.order.vendorName, 'Asha Prints');
  assert.equal(p.order.createdBy, 'buyer@x.com');
  assert.equal(p.order.demandSource, 'bulk');
  assert.deepEqual(p.map, { email: 'asha@x.com', name: 'Asha' });
  assert.equal(p.request.status, 'approved');
  assert.equal(p.request.vendorOrderNo, 'VPO-261129-004');
  assert.match(p.request.log.at(-1).what, /Approved and sent to Asha Prints as VPO-261129-004 — ok/);
});

test('sent to another vendor: the log says who was asked for', () => {
  const p = planVoApproval(req(), vendors, null, input({ vendor: 'V3' }), 'b', 'T', 'd', 'VPO-1') as any;
  assert.equal(p.order.vendorCode, 'V3');
  assert.match(p.request.log.at(-1).what, /\(asked for Asha Prints\)/);
  assert.equal(p.map, null);   // V3 has no email: no login to map
});

test('refused: request gone or not pending, vendor inactive or unknown, no lines', () => {
  assert.match((planVoApproval(null, vendors, null, input(), 'b', 'T', 'd', 'n') as any).error, /gone/);
  assert.match((planVoApproval({ ...req(), status: 'approved' }, vendors, null, input(), 'b', 'T', 'd', 'n') as any).error, /not waiting/);
  assert.match((planVoApproval(req(), vendors, null, input({ vendor: 'V2' }), 'b', 'T', 'd', 'n') as any).error, /not active/);
  assert.match((planVoApproval(req(), vendors, null, input({ vendor: 'V9' }), 'b', 'T', 'd', 'n') as any).error, /not active/);
  assert.match((planVoApproval({ ...req(), lines: [{ sku: 'X', qty: 1, cancelled: true }] }, vendors, null, input(), 'b', 'T', 'd', 'n') as any).error, /no lines/);
});

test('the order was already sent (an earlier try): it is not written again and keeps its number', () => {
  const p = planVoApproval(req(), vendors, { orderNo: 'VPO-261120-ABC' }, input(), 'b', 'T', 'd', '') as any;
  assert.equal(p.order, null);
  assert.equal(p.map, null);
  assert.equal(p.request.vendorOrderNo, 'VPO-261120-ABC');
});

function fakeDb(o: { request?: any; existing?: any; failSave?: boolean; changed?: string[] } = {}) {
  return fakeTx({
    ...(('request' in o ? o.request : req()) ? { 'pt_vendorOrderReqs/vrq1': 'request' in o ? o.request : req() } : {}),
    'pt_masters/vendor/a': vendors[0], 'pt_masters/vendor/b': vendors[1], 'pt_masters/vendor/c': vendors[2],
    ...(o.existing ? { 'pt_vendorOrders/V1/vpo_vrq1': o.existing } : {}),
  }, { failSave: o.failSave ? 'rt_save: refused' : undefined, changed: o.changed });
}
const may = async () => ({ vreqApprove: true });
const depsOf = (db: ReturnType<typeof fakeTx>, perms: any = may) => ({ tx: db.tx, perms, now: () => NOW });
const ours = (db: ReturnType<typeof fakeTx>) => Object.keys(db.store).filter(k => !k.startsWith('pt_masters/')).sort();

test('the right is checked by the server first: nothing read or written without it', async () => {
  for (const perms of [async () => ({ soApprove: true }), async () => ({ admin: true, vendor: true }), async () => null]) {
    const db = fakeDb();
    await assert.rejects(approveVendorOrder('x@x.com', input(), depsOf(db, perms)), new RegExp(NO_VO_RIGHT.slice(0, 30)));
    assert.deepEqual(db.calls, []);
  }
});

test('order + vendor login + request in ONE transaction, with a number from the counter', async () => {
  const db = fakeDb();
  const r = await approveVendorOrder('boss@x.com', input(), depsOf(db));
  assert.deepEqual(r, { ok: true, orderNo: 'VPO-261129-001', vendor: 'Asha Prints', sentBefore: false });
  assert.equal(db.commits(), 1);
  assert.deepEqual(ours(db), ['pt_vendorMap/V1', 'pt_vendorOrderReqs/vrq1', 'pt_vendorOrders/V1/vpo_vrq1']);
});

test('approving after an earlier half-finished try: the order is not sent twice and no new number is used', async () => {
  const db = fakeDb({ existing: { orderNo: 'VPO-261120-ABC' } });
  const r = await approveVendorOrder('boss@x.com', input(), depsOf(db));
  assert.equal(r.sentBefore, true);
  assert.equal(r.orderNo, 'VPO-261120-ABC');
  assert.ok(!db.calls.includes('next_no'));
  assert.equal(db.store['pt_vendorMap/V1'], undefined);
});

test('SAFE TO REPEAT (3 Dec): approving the same request again answers what was saved — no error, nothing written', async () => {
  const db = fakeDb();
  const a = await approveVendorOrder('boss@x.com', input(), depsOf(db));
  const before = JSON.stringify(db.store);
  const b = await approveVendorOrder('boss@x.com', input(), depsOf(db));
  assert.deepEqual([b.orderNo, b.repeat], [a.orderNo, true]);
  assert.equal(JSON.stringify(db.store), before);
});

test('two approvers at once: the request changed in between → nothing saved, told to refresh (3 Dec)', async () => {
  const db = fakeDb({ changed: ['pt_vendorOrderReqs/vrq1'] });
  await assert.rejects(approveVendorOrder('boss@x.com', input(), depsOf(db)), /changed by someone else/);
  assert.equal(db.commits(), 0);
  assert.deepEqual(ours(db), ['pt_vendorOrderReqs/vrq1']);
});

test('all or nothing: a refused save writes none of the three', async () => {
  const db = fakeDb({ failSave: true });
  await assert.rejects(approveVendorOrder('boss@x.com', input(), depsOf(db)), /refused/);
  assert.equal(db.store['pt_vendorOrderReqs/vrq1'].status, 'pending');
  assert.equal(db.store['pt_vendorOrders/V1/vpo_vrq1'], undefined);
});
