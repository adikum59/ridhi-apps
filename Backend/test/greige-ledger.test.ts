import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greigeLedger, checkLedgerInput } from '../src/erp/actions/greige-ledger.ts';
import { fabLots } from '../src/erp/greige-rules.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const deps = (db: any, perms: any = { tabs: ['gdledit'] }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
let n = 0;
const R = () => 'req-l' + String(++n).padStart(6, '0');
// LOT-001: 1,000 m greige, 700 sent, 680 back closed (two thans); 680 m RFD on the shelf, 300 m greige left
const START = () => ({
  'pt_gdTest/co': { name: 'RIDHI', rfdPrefix: 'RIDHI/RFD/' },
  'pt_gdTest/mst': [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', active: true, rfdWidth: '62' }],
  'pt_gdTest/fab/r1': { id: 'r1', lot: 'LOT-001', fabricType: 'Greige Sheeting 67', txnType: 'RECEIVE_GREIGE', qty: 1000, party: 'M', bill: 'B1', orderNo: 'PO1', date: '2026-12-02' },
  'pt_gdTest/fab/r2': { id: 'r2', lot: 'LOT-001', fabricType: 'Greige Sheeting 67', txnType: 'ISSUE_TO_RFD', qty: 700, party: 'Bright RFD', bill: 'RIDHI/RFD/001', orderNo: 'PO1', date: '2026-12-03' },
  'pt_gdTest/fab/r3': { id: 'r3', lot: 'LOT-001', fabricType: 'Sheeting 62', txnType: 'RECEIVE_RFD', qty: 680, party: 'Bright RFD', bill: 'BR/1', orderNo: 'PO1', final: true, date: '2026-12-06',
    pieces: [{ than: 'A', m: 300 }, { than: 'B', m: 380 }] },
  'pt_gdTest/fab/r4': { id: 'r4', lot: 'LOT-001', fabricType: 'Sheeting 62', txnType: 'ISSUE_TO_CUTTING', qty: 300, party: 'Cutting', thans: ['A'], lines: ['L1'], lineWas: { L1: null }, date: '2026-12-07' },
  'pt_flowDemand/L1': { orderNo: 'ORD-1', fabricReady: { cutEntry: 'r4', lot: 'LOT-001', metres: 300 } },
});
const rows = (db: any) => Object.entries(db.store).filter(([k]) => k.startsWith('pt_gdTest/fab/') && k.split('/').length === 3).map(([, v]) => v as any);
const dmg = (o: any = {}) => ({ op: 'add' as const, requestId: R(), kind: 'DAMAGE', date: '2026-12-09', lot: 'LOT-001', fabric: 'Sheeting 62', qty: 20, remark: 'stain', ...o });

test('the right and the input', async () => {
  const db = fakeTxDb(START());
  for (const p of [{}, { vendor: true, admin: true }, null, { tabs: ['gdesk'] }]) await assert.rejects(greigeLedger('l@x.com', dmg(), deps(db, p)), /correct the ledger/);
  assert.match(checkLedgerInput(dmg({ kind: 'RECEIVE_GREIGE' })), /Pick what kind/);
  assert.match(checkLedgerInput(dmg({ date: '9-12' })), /date/);
  assert.match(checkLedgerInput(dmg({ qty: 0 })), /more than nothing/);
  assert.match(checkLedgerInput({ op: 'delete', id: 'a b' }), /Which entry/);
  assert.equal(db.writes(), 0);
});

test('write-off: needs a reason, reads the shelf fresh, takes it off RFD or greige by the name', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(greigeLedger('l@x.com', dmg({ remark: ' ' }), deps(db)), /needs a reason/);
  await assert.rejects(greigeLedger('l@x.com', dmg({ qty: 400 }), deps(db)), /holds 380 m of RFD/);
  await assert.rejects(greigeLedger('l@x.com', dmg({ fabric: 'Plain Voile' }), deps(db)), /not a fabric in Master data/);
  await assert.rejects(greigeLedger('l@x.com', dmg({ date: '2026-12-10' }), deps(db)), /future/);
  const r = await greigeLedger('l@x.com', dmg(), deps(db));
  const row = db.store['pt_gdTest/fab/' + r.id];
  assert.equal(row.txnType, 'DAMAGE'); assert.equal(row.state, 'RFD'); assert.equal(row.note, 'stain'); assert.equal(row.by, 'l@x.com');
  assert.equal(fabLots(rows(db))[0].rfdLeft, 360);
  const g = await greigeLedger('l@x.com', dmg({ fabric: 'Greige Sheeting 67', qty: 50, remark: 'hole' }), deps(db));
  assert.equal(db.store['pt_gdTest/fab/' + g.id].state, 'GREIGE'); assert.equal(fabLots(rows(db))[0].greigeLeft, 250);
  await assert.rejects(greigeLedger('l@x.com', dmg({ fabric: 'Greige Sheeting 67', qty: 251 }), deps(db)), /holds 250 m of greige/);
});

test('opening stock and RFD bought ready; a repeat writes nothing twice', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(greigeLedger('l@x.com', { op: 'add', requestId: R(), kind: 'PURCHASE_RFD', date: '2026-12-09', lot: 'LOT-009', fabric: 'Sheeting 62', qty: 100, bill: '' }, deps(db)), /bill no\. is required/);
  const x = { op: 'add' as const, requestId: R(), kind: 'PURCHASE_RFD', date: '2026-12-09', lot: 'LOT-009', fabric: 'Sheeting 62', qty: 100, party: 'Shop', bill: 'S/5', returned: 10 };
  const r = await greigeLedger('l@x.com', x, deps(db));
  const row = db.store['pt_gdTest/fab/' + r.id];
  assert.equal(row.qty, 90); assert.equal(row.gross, 100); assert.equal(row.returned, 10);
  const w = db.writes();
  assert.equal((await greigeLedger('l@x.com', x, deps(db))).repeat, true); assert.equal(db.writes(), w);
  await assert.rejects(greigeLedger('l@x.com', { ...x, requestId: R(), returned: 100 }, deps(db)), /nothing was received/);
  const o = await greigeLedger('l@x.com', { op: 'add', requestId: R(), kind: 'OPENING_RFD', date: '2026-12-01', lot: 'LOT-010', fabric: 'Sheeting 62', qty: 500 }, deps(db));
  assert.equal(fabLots(rows(db)).find(l => l.lot === 'LOT-010')!.rfdLeft, 500); assert.ok(o.id);
});

test('edit keeps the id, the challan and the products; refuses locked and product cutting rows', async () => {
  const db = fakeTxDb(START());
  const r = await greigeLedger('l@x.com', { op: 'edit', id: 'r3', date: '2026-12-06', lot: 'LOT-001', fabric: 'Sheeting 62', qty: 690, party: 'Bright RFD', bill: 'BR/1b', final: true }, deps(db));
  assert.match(r.text, /680 m → 690 m/);
  const row = db.store['pt_gdTest/fab/r3'];
  assert.equal(row.qty, 690); assert.equal(row.bill, 'BR/1b'); assert.equal(row.pieces.length, 2); assert.equal(row.id, 'r3');
  await assert.rejects(greigeLedger('l@x.com', { op: 'edit', id: 'r4', date: '2026-12-07', lot: 'LOT-001', fabric: 'Sheeting 62', qty: 100 }, deps(db)), /Remove it and send to cutting again/);
  const dbL = fakeTxDb({ ...START(), 'pt_gdTest/fab/c1': { id: 'c1', lot: 'LOT-001', txnType: 'ISSUE_TO_CUTTING', cutToSize: true, qty: 10, approval: { status: 'pending' } } });
  await assert.rejects(greigeLedger('l@x.com', { op: 'edit', id: 'c1', date: '2026-12-07', lot: 'LOT-001', fabric: 'Sheeting 62', qty: 5 }, deps(dbL)), /decided from the Inventory/);
  await assert.rejects(greigeLedger('l@x.com', { op: 'edit', id: 'nope1', date: '2026-12-07', lot: 'LOT-001', fabric: 'Sheeting 62', qty: 5 }, deps(db)), /not in the ledger any more/);
});

test('edit and delete that would leave a lot below nothing are refused; others are fine', async () => {
  const db = fakeTxDb(START());
  // shrinking the greige received to less than was sent on
  await assert.rejects(greigeLedger('l@x.com', { op: 'edit', id: 'r1', date: '2026-12-02', lot: 'LOT-001', fabric: 'Greige Sheeting 67', qty: 600, bill: 'B1' }, deps(db)), /less than nothing/);
  // removing the RFD receipt would leave 300 m already cut with no RFD
  await assert.rejects(greigeLedger('l@x.com', { op: 'delete', id: 'r3' }, deps(db)), /less than nothing/);
  assert.ok(db.store['pt_gdTest/fab/r3']);
  // a correction that keeps it whole goes through
  await greigeLedger('l@x.com', { op: 'edit', id: 'r1', date: '2026-12-02', lot: 'LOT-001', fabric: 'Greige Sheeting 67', qty: 1100, bill: 'B1' }, deps(db));
  assert.equal(db.store['pt_gdTest/fab/r1'].qty, 1100);
  // a second greige receipt into a lot that has one is refused (the row itself is left out of the check)
  await assert.rejects(greigeLedger('l@x.com', { op: 'edit', id: 'r4', date: '2026-12-07', lot: 'LOT-001', fabric: 'Sheeting 62', qty: 1 }, deps(db)), /Remove it/);
});

test('removing a cutting entry puts the products back; a line given other cloth since is left alone', async () => {
  const db = fakeTxDb({ ...START(), 'pt_flowDemand/L2': { fabricReady: { cutEntry: 'other', lot: 'LOT-009' } } });
  db.store['pt_gdTest/fab/r4'].lines = ['L1', 'L2']; db.store['pt_gdTest/fab/r4'].lineWas = { L1: { at: 'x', metres: 5 }, L2: null };
  const r = await greigeLedger('l@x.com', { op: 'delete', id: 'r4' }, deps(db));
  assert.match(r.text, /RFD to cutting of 300 m taken off lot LOT-001/);
  assert.equal(db.store['pt_gdTest/fab/r4'], undefined);
  assert.deepEqual(db.store['pt_flowDemand/L1/fabricReady'], { at: 'x', metres: 5 });
  assert.equal(db.store['pt_flowDemand/L2/fabricReady'] === undefined || db.store['pt_flowDemand/L2/fabricReady'].cutEntry === 'other', true);
  assert.equal(fabLots(rows(db))[0].rfdLeft, 680);
});

test('fulfilled tick keeps who and when, and untick clears them', async () => {
  const db = fakeTxDb(START());
  await greigeLedger('l@x.com', { op: 'done', id: 'r2', done: true }, deps(db));
  const row = db.store['pt_gdTest/fab/r2'];
  assert.equal(row.done, true); assert.equal(row.doneBy, 'l@x.com'); assert.equal(row.doneAt, '2026-12-09T06:00:00.000Z');
  await greigeLedger('l@x.com', { op: 'done', id: 'r2', done: false }, deps(db));
  const back = db.store['pt_gdTest/fab/r2'];
  assert.equal(back.done, false); assert.equal(back.doneBy, undefined);
});
