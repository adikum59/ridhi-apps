import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  palNum, palYm, palMonthPart, palVendorOf, palDelivered, palRateOf, palRateShared, palCapacity,
  palPlan, palPrinterSaveCheck,
  type Printer, type VendorOrder, type CapacityContext,
} from '../src/erp/rules-biz/printer-capacity.ts';

const DAY3 = new Date(2026, 11, 3);
const del = (qty: unknown, date: string) => ({ qty, date });
const order = (code: string, dels: object[]): VendorOrder => ({ vendorCode: code, lines: [{ deliveries: dels }] });

const PRINTERS: Printer[] = [
  { key: 'a', name: 'A', tables: 4, vendorCode: 'pra', groups: ['Red'] },
  { key: 'b', name: 'B', tables: 5, vendorCode: 'PRB', groups: ['Red'] },
  { key: 'c', name: 'C', tables: 2, vendorCode: 'PRC' },
  { key: 'd', name: 'D', tables: 3 },
  { key: 'e', name: 'E', tables: 0, pcsMonth: 280, vendorCode: 'PRE' },
];
const ORDERS: VendorOrder[] = [
  order('PRA', [del(1745, '2026-10-10'), del(1200, '2026-11-02'), del(300, '2026-12-02')]),
  order('prb', [del(1500, '2026-11-15')]),
  order('PRC', [del(900, '2026-09-01')]),
  order('PRE', [del(5000, '2026-10-01')]),
];
const ctx = (today: Date, printers: Printer[] = PRINTERS, orders: VendorOrder[] = ORDERS): CapacityContext =>
  ({ printers, delivered: palDelivered(orders), today });

test('own rates and shared median on 2026-12-03', () => {
  const c = ctx(DAY3);
  const a = palRateOf(PRINTERS[0], c);
  assert.deepEqual(a, { perTable: 436.25, pcs: 1745, month: '2026-10', partMonth: false, months: 3 });
  assert.equal(palRateOf(PRINTERS[1], c)?.perTable, 300);
  assert.equal(palRateOf(PRINTERS[2], c)?.perTable, 450);
  assert.equal(palRateOf(PRINTERS[3], c), null);
  assert.equal(palRateOf(PRINTERS[4], c), null);
  assert.equal(palRateShared(c), 436.25);
});

test('golden capacities', () => {
  const c = ctx(DAY3);
  const [a, b, cc, d, e] = PRINTERS.map(p => palCapacity(p, c));
  assert.equal(a.pcs, 1745); assert.equal(a.from, 'tables'); assert.equal(a.proven, 1745);
  assert.equal(b.pcs, 2181); assert.equal(b.from, 'tables'); assert.equal(b.proven, 1500);
  assert.equal(cc.pcs, 900); assert.equal(cc.from, 'own'); assert.equal(cc.month, '2026-09'); assert.equal(cc.partMonth, false);
  assert.equal(d.pcs, 1309); assert.equal(d.from, 'tables'); assert.equal(d.months, 0);
  assert.deepEqual(e, { pcs: 280, from: 'typed', perTable: 0, proven: 0, tables: 0, months: 0 });
});

test('stretch from day 7, not before', () => {
  const p: Printer[] = [{ name: 'S', tables: 2, vendorCode: 'S1' }];
  const o = [order('S1', [del(1000, '2026-12-01')])];
  const late = palRateOf(p[0], ctx(new Date(2026, 11, 20), p, o));
  assert.equal(late?.pcs, 1550); assert.equal(late?.perTable, 775); assert.equal(late?.partMonth, true);
  const early = palRateOf(p[0], ctx(new Date(2026, 11, 5), p, o));
  assert.equal(early?.pcs, 1000); assert.equal(early?.partMonth, true);
  assert.equal(palMonthPart('2026-11', DAY3), 1);
  assert.equal(palMonthPart('2026-12', DAY3), 3 / 31);
});

test('even count takes the upper middle; inactive printers still count', () => {
  const p: Printer[] = [
    { name: 'X', tables: 5, vendorCode: 'X' },
    { name: 'Y', tables: 2, vendorCode: 'Y', active: false },
  ];
  const o = [order('X', [del(1500, '2026-11-01')]), order('Y', [del(900, '2026-11-01')])];
  assert.equal(palRateShared(ctx(DAY3, p, o)), 450);
});

test('no history anywhere: everyone typed', () => {
  const p: Printer[] = [{ name: 'Q', tables: 3, pcsMonth: '120.5' }, { name: 'R', tables: 1 }];
  const c = ctx(DAY3, p, []);
  assert.equal(palRateShared(c), 0);
  assert.deepEqual(palCapacity(p[0], c), { pcs: 121, from: 'typed', perTable: 0, proven: 0, tables: 3, months: 0 });
  assert.equal(palCapacity(p[1], c).pcs, 0);
});

test('dates, quantities and shapes', () => {
  assert.equal(palYm('5/11/2026'), '2026-11');
  assert.equal(palYm('2026-11-30T10:00'), '2026-11');
  assert.equal(palYm('Nov'), ''); assert.equal(palYm(null), '');
  assert.equal(palNum('12abc'), 12); assert.equal(palNum('x'), 0); assert.equal(palNum(Infinity), 0);
  const m = palDelivered([
    { vendorCode: 'v', lines: { l1: { deliveries: { d1: { qty: '120', date: '5/11/2026' }, d2: { qty: 0, date: '2026-11-01' }, d3: { qty: 5, date: 'Nov' } } } } },
    { vendorCode: 'V', lines: [{ deliveries: [{ qty: 3, at: '2026-11-04', date: '1/1/2020' }, { qty: -4, on: '2026-11-01' }, null] }, null] },
    { vendorCode: '', lines: [{ deliveries: [del(99, '2026-11-01')] }] },
    null as unknown as VendorOrder,
  ]);
  assert.deepEqual([...m.entries()].map(([k, v]) => [k, [...v.entries()]]), [['V', [['2026-11', 123]]]]);
  assert.equal(palDelivered(undefined).size, 0);
});

test('vendor by name', () => {
  const vendors = [{ name: 'Other', code: 'o1' }, { name: 'Shiv Prints', code: 'sp1' }];
  assert.equal(palVendorOf({ name: 'shiv-prints' }, vendors), 'SP1');
  assert.equal(palVendorOf({ name: 'nobody' }, vendors), '');
  assert.equal(palVendorOf({ name: 'x', vendorCode: ' ab ' }, vendors), 'AB');
  assert.equal(palVendorOf(null), '');
});

test('tie in months keeps the first one found', () => {
  const p: Printer[] = [{ name: 'T', tables: 1, vendorCode: 'T' }];
  const r = palRateOf(p[0], ctx(DAY3, p, [order('T', [del(500, '2026-08-01'), del(500, '2026-07-01')])]));
  assert.equal(r?.month, '2026-08');
});

test('bad today is refused in plain words', () => {
  assert.throws(() => palRateOf(PRINTERS[0], ctx(new Date('nope'))), /valid "today"/);
});

test('plan: load never above capacity, short reported', () => {
  const c = ctx(DAY3);
  const plan = palPlan([{ name: 'Red', toMake: 5000, now: ['A'] }, { name: 'Blue', toMake: 10 }], c);
  const red = plan.rows[0];
  assert.deepEqual(red.picks.map(p => [p.key, p.pcs]), [['a', 1745], ['b', 2181]]);
  assert.equal(red.short, 5000 - 1745 - 2181);
  assert.equal(plan.load.get('a'), 1745); assert.equal(plan.free.get('a'), 0); assert.equal(plan.free.get('b'), 0);
  assert.equal(plan.rows[1].unassigned, true); assert.equal(plan.rows[1].short, 10);
  const small = palPlan([{ name: 'Red', toMake: 100 }], c, (k) => (k === 'a' ? 1 : 0));
  assert.deepEqual(small.rows[0].picks.map(p => [p.key, p.pcs]), [['a', 100]]);
});

test('save guard', () => {
  assert.deepEqual(palPrinterSaveCheck('3.6', -5), { ok: true, tables: 4, pcsMonth: 0 });
  assert.equal(palPrinterSaveCheck(0, '0.4').ok, false);
  assert.equal(palPrinterSaveCheck(undefined, null).ok, false);
});
