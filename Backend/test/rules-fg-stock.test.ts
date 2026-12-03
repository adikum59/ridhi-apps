import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fgStock, fgOf, fgIndia, fgPending, fgNum, fgKey, fgRecordedPack } from '../src/erp/rules-biz/fg-stock.ts';

type R = Record<string, unknown>;
let t = 0;
const row = (sku: string, txnType: string, qty: unknown, extra: R = {}): R =>
  ({ sku, txnType, qty, createdAt: '2026-11-' + String(10 + (t++ % 20)).padStart(2, '0'), ...extra });

test('golden 1: RH-101 full mix', () => {
  const rows: R[] = [
    row('rh-101 ', 'OPENING', 50), row('RH-101', 'RECEIVE', 20),
    row('RH-101', 'TRANSFER_IN', 30, { confirmed: true }), row('RH-101', 'TRANSFER_IN', 15),
    row('RH-101', 'TRANSFER_IN', 10, { reversed: true, confirmed: true }),
    row('RH-101', 'ISSUE', 12), row('RH-101', 'FBA', 24), row('RH-101', 'FBA_RETURN', 4), row('RH-101', 'RECEIPT_CONFIRM', 30),
  ];
  const s = fgStock(rows);
  const b = s.get('RH-101')!;
  assert.equal(b.opening, 50); assert.equal(b.received, 50); assert.equal(b.pending, 15);
  assert.equal(b.issued, 32); assert.equal(b.fba, 20); assert.equal(b.moves, 9); assert.equal(b.current, 68);
  assert.deepEqual(fgIndia(s, () => '2 pcs')['RH-101'], [34, 68, 2, '']);
  assert.equal(fgPending(rows).length, 1);
});

test('golden 2: RH-202 text quantities, pack from fallback rule', () => {
  const s = fgStock([row('RH-202', 'OPENING', '10.4'), row('RH-202', 'RECEIVE', 'abc'), row('RH-202', 'ISSUE', 3)]);
  const b = s.get('RH-202')!;
  assert.ok(Math.abs(b.current - 7.4) < 1e-9); assert.equal(b.moves, 3);
  assert.deepEqual(fgIndia(s, () => undefined, () => 3)['RH-202'], [2, 7, 0, '']);
});

test('golden 3: RH-303 goes negative, clamped for India', () => {
  const s = fgStock([row('RH-303', 'RECEIVE', 5), row('RH-303', 'ISSUE', 8), row('RH-303', 'FBA', 4), row('RH-303', 'FBA_RETURN', 1)]);
  const b = s.get('RH-303')!;
  assert.equal(b.issued, 11); assert.equal(b.fba, 3); assert.equal(b.current, -6);
  assert.deepEqual(fgIndia(s)['RH-303'], [0, 0, 0, '']);
});

test('golden 4: RH-404 only unconfirmed transfer', () => {
  const b = fgStock([row('RH-404', 'TRANSFER_IN', 40)]).get('RH-404')!;
  assert.equal(b.current, 0); assert.equal(b.pending, 40); assert.equal(b.moves, 1);
});

test('golden 5: SKU with no rows gives zeros', () => {
  assert.deepEqual(fgOf(fgStock([]), 'nope'), { current: 0, pending: 0, opening: 0, received: 0, issued: 0, fba: 0 });
  assert.equal(fgOf(fgStock([row('A1', 'OPENING', 2)]), ' a1 ').current, 2);
});

test('golden 6: 2.5 rounds up to 3, pack 2 gives 1', () => {
  const s = fgStock([row('R6', 'OPENING', 2.5)]);
  assert.deepEqual(fgIndia(s, () => 2)['R6'], [1, 3, 2, '']);
});

test('edges: -0.5 gives pieces 0, blank SKU skipped, marker and unknown types count as moves only', () => {
  const s = fgStock([row('N', 'OPENING', -0.5), row('  ', 'OPENING', 99), { qty: 5, txnType: 'OPENING' },
    row('M', 'RETURN_TO_PRESS', 7), row('M', 'WHATEVER', 7)]);
  assert.equal(s.size, 2);
  assert.ok(Object.is(fgIndia(s)['N']![1], 0));
  assert.equal(s.get('M')!.moves, 2); assert.equal(s.get('M')!.current, 0);
});

test('edges: last follows createdAt order, totals do not depend on order', () => {
  const rows: R[] = [{ sku: 'X', txnType: 'OPENING', qty: 1, createdAt: '2026-02' }, { sku: 'X', txnType: 'ISSUE', qty: 1, createdAt: '2026-01' }, { sku: 'X', txnType: 'RECEIVE', qty: 4 }];
  const b = fgStock(rows).get('X')!;
  assert.equal(b.last, '2026-02'); assert.equal(b.current, 4);
  assert.equal(fgStock(rows.slice().reverse()).get('X')!.current, 4);
});

test('helpers', () => {
  assert.equal(fgNum('12abc'), 12); assert.equal(fgNum(''), 0); assert.equal(fgNum(null), 0); assert.equal(fgNum('-3'), -3); assert.equal(fgNum('Infinity'), 0);
  assert.equal(fgKey(null), ''); assert.equal(fgKey(' ab '), 'AB');
  assert.equal(fgRecordedPack('pack of 6'), 6); assert.equal(fgRecordedPack(null), 0);
});

test('bad input is handled safely', () => {
  assert.equal(fgStock(null).size, 0); assert.equal(fgStock('junk').size, 0);
  assert.equal(fgStock([null, 5, 'x', row('Z', 'OPENING', 1)]).size, 1);
  assert.equal(fgStock({ a: row('Z', 'OPENING', 3) }).get('Z')!.current, 3);
  const s = fgStock([row('P', 'OPENING', 10)]);
  assert.deepEqual(fgIndia(s, () => { throw new Error('x'); }, () => NaN)['P'], [10, 10, 0, '']);
  assert.deepEqual(fgPending(undefined), []);
});
