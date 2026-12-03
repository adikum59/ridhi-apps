import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vendorAlloc, vendorOf, holding, vendorShown, vlOk, voKind } from '../src/erp/rules-biz/vendor-holdings.ts';

const vo = (lines: any[], extra: object = {}) => ({ status: 'Open', vendorCode: 'P1', orderNo: 'VPO-1', orderDate: '01/08/2026', lines, ...extra });
const cut = (qty: number, extra: object = {}) => ({ sku: 'x', qty, ...extra });
const del = (qty: unknown, orders?: any[]) => ({ ok: orders ? { qty, orders } : { qty } });
const ol = (orderNo: string, qty: number, open: boolean, orderDate: string, sku = 'X') => ({ orderNo, sku, qty, open, orderDate });
const pick = (m: Map<string, any>, no: string, sku = 'X') => {
  const v = vendorOf(m, no, sku);
  return v && { given: v.given, back: v.back, holds: holding(v), shared: v.shared };
};

test('G1: one open order takes the whole line', () => {
  const m = vendorAlloc([vo([cut(25, { deliveries: [del(10)] })])], [ol('A', 30, true, '01/09/2026')]);
  assert.deepEqual(pick(m, 'A'), { given: 25, back: 10, holds: 15, shared: false });
});

test('G2: two open orders, oldest first', () => {
  const m = vendorAlloc([vo([cut(25, { deliveries: [del(12)] })])],
    [ol('B', 20, true, '05/09/2026'), ol('A', 20, true, '01/09/2026')]);
  assert.deepEqual(pick(m, 'A'), { given: 20, back: 12, holds: 8, shared: true });
  assert.deepEqual(pick(m, 'B'), { given: 5, back: 0, holds: 5, shared: true });
});

test('G3: a delivery naming an order is honoured first', () => {
  const m = vendorAlloc([vo([cut(30, { deliveries: [del(10, [{ orderNo: 'b', qty: 10 }]), del(8)] })])],
    [ol('A', 20, true, '01/09/2026'), ol('B', 20, true, '05/09/2026')]);
  assert.deepEqual(pick(m, 'A'), { given: 20, back: 8, holds: 12, shared: true });
  assert.deepEqual(pick(m, 'B'), { given: 10, back: 10, holds: 0, shared: false });
});

test('G4: forOrders stamp comes before sharing', () => {
  const m = vendorAlloc([vo([cut(20, { forOrders: [{ orderNo: 'B', qty: 15 }] })])],
    [ol('A', 10, true, '01/09/2026'), ol('B', 15, true, '05/09/2026')]);
  assert.deepEqual(pick(m, 'B'), { given: 15, back: 0, holds: 15, shared: false });
  assert.deepEqual(pick(m, 'A'), { given: 5, back: 0, holds: 5, shared: true });
});

test('G5: only closed orders, newest first', () => {
  const m = vendorAlloc([vo([cut(10, { deliveries: [del(4)] })])],
    [ol('C1', 10, false, '10/01/2026'), ol('C2', 10, false, '10/03/2026')]);
  assert.deepEqual(pick(m, 'C2'), { given: 10, back: 4, holds: 6, shared: true });
  assert.equal(vendorOf(m, 'C1', 'X'), null);
  assert.equal(holding(vendorOf(m, 'C1', 'X')), 0);
});

test('back is capped at line qty; named qty cut down to fit', () => {
  const m = vendorAlloc([vo([cut(10, { deliveries: [del(8, [{ orderNo: 'A', qty: 50 }]), del(9)] })])],
    [ol('A', 30, true, '01/09/2026')]);
  assert.deepEqual(pick(m, 'A'), { given: 10, back: 10, holds: 0, shared: false });
});

test('named order not in the book goes back to the unnamed pile', () => {
  const m = vendorAlloc([vo([cut(10, { deliveries: [del(6, [{ orderNo: 'GONE', qty: 6 }])] })])],
    [ol('A', 10, true, '01/09/2026')]);
  assert.deepEqual(pick(m, 'A'), { given: 10, back: 6, holds: 4, shared: false });
});

test('stamp for a missing order is skipped and pieces stay to share', () => {
  const m = vendorAlloc([vo([cut(10, { forOrders: [{ orderNo: 'GONE', qty: 10 }] })])],
    [ol('A', 4, true, '01/09/2026')]);
  assert.deepEqual(pick(m, 'A'), { given: 4, back: 0, holds: 4, shared: false });
});

test('skipped lines and orders', () => {
  const m = vendorAlloc([
    vo([cut(5)], { status: 'Cancelled' }),
    vo([cut(5, { cancelled: true }), cut(5, { kind: 'running' }), cut(5, { kind: 'custom' }), cut(5, { shopKey: 'k' }),
      cut(5, { shopOrderNo: 'A' }), cut(0), cut(-2), { qty: 5 }, cut('abc' as any)]),
  ], [ol('A', 10, true, '01/09/2026')]);
  assert.equal(m.size, 0);
});

test('unaccepted deliveries do not count; fractions pass through', () => {
  const m = vendorAlloc([vo([cut('2.5' as any, { deliveries: [{ claimed: 2 }, { ok: { qty: 'x' } }, del('1.25')] })])],
    [ol('A', 10, true, '01/09/2026')]);
  assert.deepEqual(pick(m, 'A'), { given: 2.5, back: 1.25, holds: 1.25, shared: false });
});

test('older vendor order is used first; leftovers go to no order', () => {
  const m = vendorAlloc([
    vo([cut(5)], { orderNo: 'NEW', orderDate: '01/09/2026' }),
    vo([cut(5, { deliveries: [del(5)] })], { orderNo: 'OLD', orderDate: '01/07/2026' }),
  ], [ol('A', 7, true, '01/09/2026')]);
  const v = vendorOf(m, 'A', 'X')!;
  assert.deepEqual(v.parts.map(p => [p.vpo, p.qty, p.back]), [['OLD', 5, 5], ['NEW', 2, 0]]);
  assert.equal(v.given, 7);
});

test('lines and deliveries as objects (Firestore maps) are read', () => {
  const m = vendorAlloc([vo({ a: cut(4, { deliveries: { d1: del(1) } }) } as any)], [ol('A', 4, true, '01/09/2026')]);
  assert.deepEqual(pick(m, 'A'), { given: 4, back: 1, holds: 3, shared: false });
});

test('bad input gives an empty answer, not a crash', () => {
  for (const [a, b] of [[null, null], [undefined, []], ['x', 5], [[null, 1, 'x', { lines: null }], [null, 3]]] as any[]) {
    assert.equal(vendorAlloc(a, b).size, 0);
  }
});

test('helpers match the page', () => {
  assert.equal(vlOk({ ok: { qty: '3' } })!.qty, '3');
  assert.equal(vlOk({ ok: { qty: null } }), null);
  assert.equal(voKind({ kind: 'other' }), 'cut');
});

test('vendorShown: challan figure wins only when higher, display only', () => {
  const v = { given: 10, back: 2, parts: [], shared: false };
  const s = { printed: true, po: 'PO1', given: 11, back: 11 };
  assert.deepEqual(vendorShown(v, s, 'P9'), { given: 11, back: 11, parts: [], shared: false, onChallan: true });
  assert.equal(vendorShown(v, { ...s, back: 1 }), v);
  assert.equal(vendorShown(v, { ...s, fromStock: true }), v);
  assert.equal(vendorShown(null, null), null);
  const n = vendorShown(null, s, 'P9')!;
  assert.equal(n.parts[0]!.vpo, 'RFD challan');
  assert.equal(n.given, 11);
});
