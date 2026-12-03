import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickSalesOrder, pickVendorRequest, pickPpcLine, pickActiveVendor, pickDelivery, pickQcRow, pickJwcRow, entriesOf } from '../tools/rollback-pick.ts';

test('entriesOf: object and array registers, junk dropped', () => {
  assert.deepEqual(entriesOf({ a: { x: 1 }, b: null, c: 5 }), [['a', { x: 1 }]]);
  assert.deepEqual(entriesOf([{ x: 1 }, null]), [['0', { x: 1 }]]);
  assert.deepEqual(entriesOf(null), []);
});

test('pickSalesOrder: skips gone/empty orders, prefers submitted or draft', () => {
  const so = {
    a: { status: 'cancelled', lines: [{ sku: 'X' }] },
    b: { deleted: true, lines: [{ sku: 'X' }] },
    c: { status: 'approved', lines: [{ sku: 'X' }] },
    d: { status: 'submitted', lines: [] },
    e: { lines: { k: { sku: 'X' } } },          // no status = draft
  };
  assert.deepEqual(pickSalesOrder(so), { orderId: 'e', status: 'draft' });
  assert.deepEqual(pickSalesOrder({ c: so.c }), { orderId: 'c', status: 'approved' });
  assert.equal(pickSalesOrder({ a: so.a, d: so.d }), null);
});

test('pickVendorRequest: pending, live line, active vendor', () => {
  const vendors = [{ code: 'V1', active: true }, { code: 'V2', active: false }];
  const reqs = {
    r1: { status: 'approved', vendorCode: 'V1', lines: [{ sku: 'A' }] },
    r2: { status: 'pending', vendorCode: 'V2', lines: [{ sku: 'A' }] },
    r3: { status: 'pending', vendorCode: 'V1', lines: [{ sku: 'A', cancelled: true }] },
    r4: { status: 'pending', vendorCode: 'V1', lines: [{ sku: 'A' }] },
  };
  assert.deepEqual(pickVendorRequest(reqs, vendors), { reqId: 'r4', vendorCode: 'V1' });
  assert.equal(pickVendorRequest({ r2: reqs.r2 }, vendors), null);
});

test('pickPpcLine: first line with order and SKU, key as the page makes it', () => {
  assert.deepEqual(pickPpcLine({ a: { orderNo: '', sku: 'X' }, b: { orderNo: 'so-1', sku: 'ab.c' } }), { orderNo: 'so-1', sku: 'ab.c', key: 'SO-1__AB_C' });
  assert.equal(pickPpcLine({}), null);
});

test('pickActiveVendor', () => {
  assert.deepEqual(pickActiveVendor({ x: { code: 'V0', active: false }, y: { code: 'V9' } }), { vendorCode: 'V9' });
  assert.equal(pickActiveVendor([]), null);
});

test('pickDelivery: no flow / cancelled orders, no accepted or refused deliveries', () => {
  const vo = {
    V1: {
      vpo_flow_1: { id: 'vpo_flow_1', status: 'Placed', lines: [{ deliveries: [{ qty: 5 }] }] },
      o2: { id: 'o2', status: 'Cancelled', lines: [{ deliveries: [{ qty: 5 }] }] },
      o3: { id: 'o3', demandSource: 'ppc', lines: [{ deliveries: [{ qty: 5 }] }] },
      o4: { id: 'o4', status: 'Placed', lines: [
        { cancelled: true, deliveries: [{ qty: 5 }] },
        { deliveries: [{ qty: 3, ok: { qty: 3 } }, { qty: 2, no: { by: 'x' } }, { qty: 4 }] },
      ] },
    },
  };
  assert.deepEqual(pickDelivery(vo), { vendorCode: 'V1', orderId: 'o4', li: 1, di: 2 });
  assert.equal(pickDelivery({ V1: { o2: vo.V1.o2 } }), null);
});

test('pickQcRow: received after the inbox start, still waiting after checks', () => {
  const base = {
    old: { sku: 'A', orderNo: 'SO1', receivedPieces: 5, receivingDate: '01/09/2026, 10:00' },
    done: { sku: 'B', orderNo: 'SO1', receivedPieces: 2, receivingDate: '10/10/2026, 10:00' },
    live: { sku: 'C', orderNo: 'SO1', receivedPieces: 4, receivingDate: '10/10/2026, 10:00' },
  };
  const checks = { q1: { baseId: 'done', checked: 2 }, q2: { baseId: 'live', checked: 1 } };
  assert.deepEqual(pickQcRow(base, checks, Date.parse('2026-12-03T00:00:00Z')), { baseId: 'live', wait: 3 });
  assert.equal(pickQcRow({ old: base.old }, {}, Date.parse('2026-12-03T00:00:00Z')), null);
});

test('pickJwcRow: karigar, issued ≥ 1, figures add up, no pending ask, remarks would change', () => {
  const base = {
    a: { empName: '', issuePieces: 5 },
    b: { empName: 'K', issuePieces: 0 },
    c: { empName: 'K', issuePieces: 2, receivedPieces: 3 },
    d: { empName: 'K', issuePieces: 5 },
    e: { empName: 'K', issuePieces: 5, remarks: 'rollback test' },
    f: { empName: 'K', issuePieces: 5, receivedPieces: 2 },
  };
  const reqs = { j1: { status: 'pending', rowId: 'd' }, j2: { status: 'approved', rowId: 'f' } };
  assert.deepEqual(pickJwcRow(base, reqs, 'rollback test'), { rowId: 'f' });
  assert.equal(pickJwcRow({ a: base.a }, {}, 'rollback test'), null);
});
