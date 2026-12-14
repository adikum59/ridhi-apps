import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rfdCover, rfdStock, rfdChallanOut, rfdChallanMoves, istDay, rfdLedgerAfter, lineNeed, clothOrder, coverPct, coverTone,
  greigeToOrder, lineReady, R2, fabKey, type CoverRow, type LineState, type Challan, type StockResult,
} from '../src/erp/rules-biz/rfd-cover.ts';

const SHEET = 'SHEETING 72';
const plan = (name: string, metres: number, qty: number, extra: object = {}) => ({ qty, fabric: { name, metres, ...extra } });
const waiting = (key: string, orderNo: string, orderDate: string, s: Partial<LineState>, cpActive = false): CoverRow =>
  ({ r: { orderNo, orderDate, qty: 999 }, s: { key, bucket: 'demand', needFab: true, route: 'stitch', ...s }, cpActive });
const heldRow = (key: string, name: string, metres: number, s: Partial<LineState> = {}): CoverRow =>
  ({ r: { orderNo: 'H-' + key, orderDate: '2026-01-01' }, s: { key, bucket: 'cut', route: 'stitch', plan: plan(name, metres, 10), demand: { fabricReady: { what: name, metres } }, ...s } });
const fixed = (m: Record<string, number>) => (name: string): StockResult => ({ stock: m[fabKey(name)] ?? 0, known: true });

const g1Challans: Challan[] = [{ no: 'C1', date: '2026-11-05', lines: [{ fabric: 'sheeting 72 ', metres: 120 }] }];
const g1Stock = (name: string) => rfdStock({ name, deskRead: true, deskShelf: 0, openedDay: '', ledgerRfd: 620, ledgerStartDay: '2026-10-01', challans: g1Challans });
const g1Rows = (cut0460 = 0): CoverRow[] => [
  heldRow('H1', SHEET, 80),
  waiting('L460', 'ORD-0460', '2026-11-15', { plan: plan(SHEET, 150, 50), cut: cut0460 }),
  waiting('L450', 'ORD-0450', '2026-11-10', { route: 'inhouse', plan: plan(SHEET, 300, 100), fabSent: 100 }),
  waiting('L1001', 'SHP-1001', '2026-11-28', { plan: plan(SHEET, 96, 40) }),
];

test('G1: SHP first, then oldest; third line short 26', () => {
  assert.deepEqual(g1Stock(SHEET), { stock: 500, known: true });
  const c = rfdCover(g1Rows(), g1Stock);
  assert.deepEqual(c.line.L1001, { name: SHEET, need: 96, avail: 420, short: 0 });
  assert.deepEqual(c.line.L450, { name: SHEET, need: 200, avail: 324, short: 0 });
  assert.deepEqual(c.line.L460, { name: SHEET, need: 150, avail: 124, short: 26 });
  const f = c.fab[SHEET];
  assert.equal(f.stock, 500); assert.equal(f.held, 80); assert.equal(f.need, 446);
  assert.equal(f.free, 420); assert.equal(f.short, 26); assert.equal(f.lines, 3);
  const d = greigeToOrder(f, 0)!;
  assert.equal(coverPct(d), 94); assert.equal(coverTone(94), 'warn');
  assert.equal(d.greigeM, 28);
  assert.equal(lineReady(c.line.L450), true); assert.equal(lineReady(c.line.L460), false);
});

test('G2: ORD-0460 cut 10 of 50 needs 120 and is covered', () => {
  const c = rfdCover(g1Rows(10), g1Stock);
  assert.deepEqual(c.line.L460, { name: SHEET, need: 120, avail: 124, short: 0 });
  assert.equal(c.fab[SHEET].need, 416); assert.equal(c.fab[SHEET].short, 0);
  const d = greigeToOrder(c.fab[SHEET], 0)!;
  assert.equal(coverPct(d), 100); assert.equal(coverTone(100), 'ok'); assert.equal(d.greigeM, 0);
});

test('G3: held more than stock', () => {
  const rows = [heldRow('H', 'VOIL 92', 80), waiting('W', 'ORD-1', '2026-11-01', { plan: plan('voil 92', 40, 10) })];
  const c = rfdCover(rows, fixed({ 'VOIL 92': 50 }));
  assert.deepEqual(c.line.W, { name: 'VOIL 92', need: 40, avail: 0, short: 40 });
  const f = c.fab['VOIL 92'];
  assert.equal(f.free, -30); assert.equal(f.short, 40); assert.equal(f.name, 'VOIL 92');
  const d = greigeToOrder(f, 15)!;
  assert.equal(d.free, 0); assert.equal(coverPct(d), 0); assert.equal(coverTone(0), 'bad');
  assert.equal(d.toOrder, 25); assert.equal(d.greigeM, 27);
});

test('G4: printed in pcs mode', () => {
  const s: LineState = { key: 'P', bucket: 'demand', needFab: true, route: 'inhouse', fabUnit: 'pcs', fabSent: 30, issued: 10,
    plan: plan('CAMBRIC', 250, 100, { printedUnit: 'pcs', fromPrinted: 20 }) };
  assert.equal(lineNeed(s), 125);
  const c = rfdCover([{ r: { orderNo: 'X' }, s }], fixed({ CAMBRIC: 100 }));
  assert.deepEqual(c.line.P, { name: 'CAMBRIC', need: 125, avail: 100, short: 25 });
});

test('G5: no fabric name: line short, no fabric totals', () => {
  const c = rfdCover([waiting('N', 'ORD-9', '2026-11-01', { plan: { qty: 10, fabric: { metres: 60 } } })], () => { throw new Error('must not ask'); });
  assert.deepEqual(c.line.N, { name: '', need: 60, short: 60, avail: 0 });
  assert.deepEqual(c.fab, {});
});

test('held is skipped for challan, cutEntry, outsource, cut, issued, given; falls back to plan metres', () => {
  const base = (s: Partial<LineState>, fr: { what?: string; metres?: number; challan?: string; cutEntry?: string } = { what: 'A' }) => heldRow('k' + Math.random(), 'A', 10, { ...s, demand: { fabricReady: fr } });
  const rows = [
    base({}, { what: 'A', challan: 'C1' }), base({}, { what: 'A', cutEntry: 'E' }), base({ route: 'outsource' }),
    base({ cut: 1 }), base({ issued: 1 }), base({ given: 1 }), base({}, {}), base({}, { metres: 7 }),
  ];
  const c = rfdCover(rows, fixed({ A: 100 }));
  assert.equal(c.fab.A.held, 17); assert.equal(c.fab.A.free, 83); assert.equal(c.fab.A.lines, 0);
});

test('Cut to size and non-waiting lines are skipped; TEST-SHP is not first', () => {
  const rows = [
    waiting('cp', 'SHP-1', '2026-01-01', { plan: plan('A', 50, 1) }, true),
    waiting('t', 'TEST-SHP-2', '2026-01-01', { plan: plan('A', 10, 1) }),
    waiting('o', 'ORD-1', '2025-12-01', { plan: plan('A', 10, 1) }),
    { r: { orderNo: 'Z' }, s: { key: 'z', bucket: 'demand', needFab: false, plan: plan('A', 10, 1) } },
  ];
  const c = rfdCover(rows, fixed({ A: 15 }));
  assert.equal(c.line.cp, undefined); assert.equal(c.line.z, undefined);
  assert.deepEqual(c.line.o, { name: 'A', need: 10, avail: 15, short: 0 });
  assert.deepEqual(c.line.t, { name: 'A', need: 10, avail: 5, short: 5 });
  assert.ok(clothOrder({ orderNo: 'shp-9', orderDate: '2027' }, { orderNo: 'A', orderDate: '2020' }) < 0);
});

test('stock: opened desk path, ledger after the day, store returns, skipped challans', () => {
  const challans: Challan[] = [
    { no: 'a', date: '2026-11-10', lines: [{ fabric: 'A', metres: 30 }] },
    { no: 'b', date: '2026-11-01', lines: [{ fabric: 'A', metres: 99 }] },            // before the day
    { no: 'c', date: '2026-11-10', cancelled: true, lines: [{ fabric: 'A', metres: 99 }] },
    { no: 'd', date: '2026-11-11', standing: true, lines: [{ fabric: 'A', metres: 99 }] },
    { no: 'e', date: '2026-11-11', fromCut: true, lines: [{ fabric: 'A', metres: 99 }] },
    { no: 'f', date: '2026-11-11', recordOnly: true, lines: [{ fabric: 'A', metres: 99 }] },
    { no: 'g', date: '2026-11-12', recordOnly: true, deduct: true, lines: [{ fabric: 'a', metres: 5 }] },
    { no: 'h', date: '2026-11-12', standing: true, moved: { m: { fabric: 'A', settles: { x: { how: 'store', as: 'rfd', metres: 4 } } } } },
  ];
  assert.equal(rfdChallanOut('A', '2026-11-05', challans), 31);
  assert.deepEqual(rfdChallanMoves('A', '2026-11-05', challans).map(m => m.metres), [30, 5, -4]);
  assert.equal(rfdLedgerAfter([{ date: '2026-11-05', metres: 50 }, { date: '2026-11-06', metres: 20 }, { date: '2026-11-07', metres: -5 }], '2026-11-05'), 15);
  const st = rfdStock({ name: 'A', deskRead: true, deskShelf: 100, openedDay: '2026-11-05', challans,
    ledgerMoves: [{ date: '2026-11-06', metres: 20 }] });
  assert.deepEqual(st, { stock: 89, known: true });
  assert.deepEqual(rfdStock({ name: 'A', deskRead: true, deskShelf: 10, openedDay: '2026-11-05', challans: [{ date: '2026-11-06', lines: [{ fabric: 'A', metres: 50 }] }] }), { stock: 0, known: true });
});

test('challan with no date of its own is dated by its time stamp (page: c.date || ptIsoDate(c.at))', () => {
  const L = [{ fabric: 'A', metres: 10 }];
  const moves = (cs: Challan[]) => rfdChallanMoves('A', '2026-11-05', cs).map(m => `${m.no}:${m.date}:${m.metres}`);
  // 2026-11-05T20:00Z is 6 Nov 01:30 in India
  assert.deepEqual(moves([{ no: 'a', at: '2026-11-05T20:00:00.000Z', lines: L }]), ['a:2026-11-06:10']);
  assert.deepEqual(moves([{ no: 'b', at: '2026-11-05T10:00:00.000Z', lines: L }]), ['b:2026-11-05:10']);
  assert.deepEqual(moves([{ no: 'c', at: '2026-11-04T10:00:00.000Z', lines: L }]), []);           // before the day: still left out
  assert.deepEqual(moves([{ no: 'd', date: '2026-11-07', at: '2026-11-01T10:00:00.000Z', lines: L }]), ['d:2026-11-07:10']); // date wins
  assert.deepEqual(moves([{ no: 'e', date: '', at: '2026-11-08T05:00:00Z', lines: L }]), ['e:2026-11-08:10']);
  // no date and no readable time stamp: day is '' -> before any from-day (as the page), but counted when there is no from-day
  assert.deepEqual(moves([{ no: 'f', at: 'garbage', lines: L }]), []);
  assert.equal(rfdChallanOut('A', '', [{ no: 'f', at: 'garbage', lines: L }]), 10);
  assert.equal(rfdChallanOut('A', '2026-11-05', [{ no: 'a', at: '2026-11-05T20:00:00.000Z', lines: L }]), 10);
});

test('istDay: ISO, date-only, dd/mm/yyyy, no-zone, number, rubbish', () => {
  assert.equal(istDay('2026-11-05T18:29:59Z'), '2026-11-05');
  assert.equal(istDay('2026-11-05T18:30:00Z'), '2026-11-06');
  assert.equal(istDay('2026-11-05'), '2026-11-05');
  assert.equal(istDay('2026-11-05T23:30:00'), '2026-11-05');         // no zone = India time
  assert.equal(istDay('5/11/2026, 10:30'), '2026-11-05');
  assert.equal(istDay('40/01/2026'), '');
  assert.equal(istDay(Date.UTC(2026, 10, 5, 20, 0, 0)), '2026-11-06');
  for (const bad of ['', '   ', 'garbage', null, undefined, {}, [], NaN, 0, '2026-13-45']) assert.equal(istDay(bad as any), '');
});

test('stock: desk not read is not known; not-opened path adds the shelf after the floor', () => {
  assert.deepEqual(rfdStock({ name: 'A', deskRead: false, deskShelf: 999, openedDay: '2026-01-01', ledgerRfd: 40 }), { stock: 40, known: false });
  assert.deepEqual(rfdStock({ name: 'A', deskRead: true, deskShelf: 12.345, ledgerRfd: 10, challans: [{ date: '2026-01-01', lines: [{ fabric: 'A', metres: 30 }] }] }), { stock: 12.345, known: true });
  const c = rfdCover([waiting('w', 'O', '2026', { plan: plan('A', 10, 1) })], () => ({ stock: 0, known: false }));
  assert.equal(c.fab.A.known, false);
});

test('rounding to 2 decimals at each step', () => {
  assert.equal(R2(1.005 * 1000 / 1000), 1); assert.equal(R2('x'), 0); assert.equal(R2(2.346), 2.35);
  const c = rfdCover([waiting('w', 'O', '2026', { plan: plan('A', 10.006, 3), cut: 1 })], fixed({ A: 5.5 }));
  assert.equal(c.line.w.need, R2(10.01 * (2 / 3)));
  assert.equal(c.line.w.short, R2(c.line.w.need - 5.5));
});

test('bad input is handled safely', () => {
  assert.deepEqual(rfdCover(null, fixed({})), { fab: {}, line: {} });
  assert.deepEqual(rfdCover([null, 3, { r: {} }, { s: null }] as unknown, fixed({})), { fab: {}, line: {} });
  const c = rfdCover([waiting('w', 'O', '2026', { plan: plan('A', 10, 1) })], () => { throw new Error('boom'); });
  assert.deepEqual(c.fab.A.known, false); assert.equal(c.line.w.short, 10);
  const d = rfdCover([waiting('w', 'O', '2026', { plan: null })], fixed({}));
  assert.deepEqual(d.line.w, { name: '', need: 0, short: 0, avail: 0 });
  assert.deepEqual(rfdStock(null as any), { stock: 0, known: false });
  assert.equal(rfdChallanOut('A', '', 'junk'), 0);
  assert.equal(greigeToOrder({ need: 0.05, free: 0, short: 0 }, 0), null);
  assert.equal(greigeToOrder(null, 0), null);
  assert.equal(coverPct(null), 0); assert.equal(lineReady(undefined), false);
});
