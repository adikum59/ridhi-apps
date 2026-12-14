import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greigeCut, checkCutInput } from '../src/erp/actions/greige-cut.ts';
import { fabLots, lotThans, ctsMetres } from '../src/erp/greige-rules.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const deps = (db: any, perms: any = { tabs: ['gdesk'] }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
let n = 0;
const R = () => 'req-c' + String(++n).padStart(6, '0');
// LOT-001: 1,000 m greige, 700 m sent, 680 m back (closed) as two thans: A 300, B 380 → 680 m RFD on the shelf
const START = () => ({
  'pt_gdTest/co': { name: 'RIDHI' },
  'pt_gdTest/mst': [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', active: true, rfdWidth: '62' }],
  'pt_gdTest/fab/r1': { id: 'r1', lot: 'LOT-001', fabricType: 'Greige Sheeting 67', txnType: 'RECEIVE_GREIGE', qty: 1000, party: 'M', bill: 'B1', orderNo: 'PO1', date: '2026-12-02' },
  'pt_gdTest/fab/r2': { id: 'r2', lot: 'LOT-001', fabricType: 'Greige Sheeting 67', txnType: 'ISSUE_TO_RFD', qty: 700, party: 'Bright RFD', bill: 'RIDHI/RFD/001', orderNo: 'PO1', date: '2026-12-03' },
  'pt_gdTest/fab/r3': { id: 'r3', lot: 'LOT-001', fabricType: 'Sheeting 62', txnType: 'RECEIVE_RFD', qty: 680, party: 'Bright RFD', bill: 'BR/1', orderNo: 'PO1', final: true, date: '2026-12-06',
    pieces: [{ than: 'A', m: 300 }, { than: 'B', m: 380 }] },
  'pt_flowDemand/L1': { orderNo: 'ORD-1' }, 'pt_flowDemand/L2': { orderNo: 'ORD-2' }, 'pt_flowDemand/L3': { orderNo: 'ORD-3', fabricReady: { challan: 'CH-9' } },
});
const cut = (o: any = {}) => ({ op: 'cut' as const, requestId: R(), lot: 'LOT-001', thans: ['A'], lines: [{ key: 'L1', orderNo: 'ORD-1', metres: 250 }], ...o });
const size = (o: any = {}) => ({ op: 'size' as const, requestId: R(), lot: 'LOT-001', w: 60, l: 90, pcs: 100, ...o });
/** the ledger rows, a field written at the row's own path (…/<id>/approval) shown inside the row */
const fabRows = (db: any) => Object.entries(db.store).filter(([k]) => k.startsWith('pt_gdTest/fab/') && k.split('/').length === 3)
  .map(([k, v]) => ({ ...(v as any), ...(db.store[k + '/approval'] ? { approval: db.store[k + '/approval'] } : {}) }));

test('the page rules: thans left, metres of a cut', () => {
  const rows = Object.entries(START()).filter(([k]) => k.includes('/fab/')).map(([, v]) => v as any);
  assert.deepEqual(lotThans(rows, 'LOT-001').map(t => t.than), ['A', 'B']);
  assert.equal(fabLots(rows)[0].rfdLeft, 680);
  const after = rows.concat([{ lot: 'LOT-001', txnType: 'ISSUE_TO_CUTTING', qty: 300, thans: ['A'] }, { lot: 'LOT-001', txnType: 'DAMAGE', qty: 10, state: 'RFD' }]);
  assert.deepEqual(lotThans(after, 'LOT-001').map(t => t.than), []);   // an old write-off that named only metres takes the first than left, as the page does
  assert.equal(ctsMetres(100, 90), 228.6);
});

test('the right and the input', async () => {
  const db = fakeTxDb(START());
  for (const p of [{}, { vendor: true, admin: true }, null, { tabs: ['gdled'] }]) await assert.rejects(greigeCut('g@x.com', cut(), deps(db, p)), /Greige Desk — open/);
  await assert.rejects(greigeCut('g@x.com', { op: 'size-decide', id: 'x1', approve: true }, deps(db, { tabs: ['gdesk', 'gdpoappr'] })), /production head or accounts head/);
  assert.match(checkCutInput(cut({ lines: [] })), /Tick the products/);
  assert.match(checkCutInput(cut({ lines: [{ key: 'a/b', metres: 1 }] })), /not valid/);
  assert.match(checkCutInput(cut({ lines: [{ key: 'a', metres: 1 }, { key: 'a', metres: 1 }] })), /not valid/);
  assert.match(checkCutInput(size({ pcs: 0 })), /width, the length and the pieces/);
});

test('send to cutting: thans off the shelf, the lines marked ready in the same write', async () => {
  const db = fakeTxDb(START());
  const r = await greigeCut('g@x.com', cut({ to: 'Cutting master', remark: 'rush' }), deps(db));
  const row = db.store['pt_gdTest/fab/' + r.id];
  assert.equal(row.txnType, 'ISSUE_TO_CUTTING'); assert.equal(row.qty, 300); assert.deepEqual(row.thans, ['A']); assert.equal(row.fabricType, 'Sheeting 62'); assert.equal(row.party, 'Cutting master');
  assert.equal(row.date, '2026-12-09'); assert.equal(row.orderNo, 'PO1'); assert.deepEqual(row.lines, ['L1']); assert.deepEqual(row.lineWas, { L1: null }); assert.equal(row.forOrders, 'ORD-1');
  const fr = db.store['pt_flowDemand/L1/fabricReady'];
  assert.equal(fr.cutEntry, r.id); assert.equal(fr.lot, 'LOT-001'); assert.equal(fr.metres, 250); assert.equal(fr.by, 'g@x.com'); assert.equal(fr.note, 'Sent to cutting · LOT-001');
  assert.equal(fabLots(fabRows(db))[0].rfdLeft, 380);
  // than A is gone; the same line already has its cloth
  await assert.rejects(greigeCut('g@x.com', cut(), deps(db)), /not on the shelf/);
  await assert.rejects(greigeCut('g@x.com', cut({ thans: ['B'] }), deps(db)), /already has its cloth \(cutting entry\)/);
});

test('send to cutting: the thans must cover the lines, lines must exist and be free', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(greigeCut('g@x.com', cut({ lines: [{ key: 'L1', orderNo: 'O', metres: 400 }] }), deps(db)), /thans come to 300 m; the ticked products need 400 m/);
  await assert.rejects(greigeCut('g@x.com', cut({ thans: [] }), deps(db)), /Tick the thans/);
  await assert.rejects(greigeCut('g@x.com', cut({ lines: [{ key: 'L9', metres: 1 }] }), deps(db)), /not on the flow any more/);
  await assert.rejects(greigeCut('g@x.com', cut({ lines: [{ key: 'L3', orderNo: 'ORD-3', metres: 1 }] }), deps(db)), /already has its cloth \(RFD challan CH-9\)/);
  await assert.rejects(greigeCut('g@x.com', cut({ lot: 'LOT-077' }), deps(db)), /no RFD on the shelf/);
  assert.equal(db.writes(), 0);
  // a held line (marked ready, not given out) may be cut for: its old mark is kept
  const dbH = fakeTxDb({ ...START(), 'pt_flowDemand/L1': { orderNo: 'ORD-1', fabricReady: { at: 'x', metres: 250, what: 'Sheeting 62' } } });
  const r = await greigeCut('g@x.com', cut(), deps(dbH));
  assert.deepEqual(dbH.store['pt_gdTest/fab/' + r.id].lineWas.L1, { at: 'x', metres: 250, what: 'Sheeting 62' });
});

test('a lot with no thans listed is sent by metres; a repeat writes nothing twice', async () => {
  const s0: any = START(); delete s0['pt_gdTest/fab/r3'];
  s0['pt_gdTest/fab/r3'] = { id: 'r3', lot: 'LOT-001', fabricType: 'Sheeting 62', txnType: 'OPENING_RFD', qty: 500, date: '2026-12-01' };
  const db = fakeTxDb(s0);
  await assert.rejects(greigeCut('g@x.com', cut({ thans: undefined, qty: 600 }), deps(db)), /holds 500 m/);
  const x = cut({ thans: undefined, qty: 300 });
  const r = await greigeCut('g@x.com', x, deps(db));
  assert.equal(db.store['pt_gdTest/fab/' + r.id].qty, 300); assert.equal(db.store['pt_gdTest/fab/' + r.id].thans, undefined);
  const w = db.writes();
  assert.equal((await greigeCut('g@x.com', x, deps(db))).repeat, true); assert.equal(db.writes(), w);
});

test('cut to size: asked, waits, counts nowhere until approved', async () => {
  const db = fakeTxDb(START());
  const r = await greigeCut('g@x.com', size(), deps(db));
  assert.equal(r.metres, 228.6);
  const row = db.store['pt_gdTest/fab/' + r.id];
  assert.equal(row.cutToSize, true); assert.deepEqual(row.size, { w: 60, l: 90 }); assert.equal(row.pcs, 100); assert.equal(row.approval.status, 'pending'); assert.equal(row.approval.by, 'g@x.com');
  assert.match(row.approval.ask, /Cut 100 pcs of 60 × 90 \(228\.6 m\) from RFD Sheeting 62, lot LOT-001/);
  assert.equal(fabLots(fabRows(db))[0].rfdLeft, 680);   // not counted yet
  await assert.rejects(greigeCut('g@x.com', size({ pcs: 2.5 }), deps(db)), /whole numbers/);
  await assert.rejects(greigeCut('g@x.com', size({ w: 70 }), deps(db)), /62" wide — a 70" piece/);
  await assert.rejects(greigeCut('g@x.com', size({ pcs: 400 }), deps(db)), /holds 680 m/);
  const noW = fakeTxDb({ ...START(), 'pt_gdTest/mst': [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', active: true }] });
  await assert.rejects(greigeCut('g@x.com', size(), deps(noW)), /RFD width of Sheeting 62/);
});

test('deciding a cut to size: gdcut only, refusal needs a reason, approval looks at the shelf again', async () => {
  const db = fakeTxDb(START());
  const r = await greigeCut('g@x.com', size(), deps(db));
  const head = { tabs: ['gdcut'] };
  await assert.rejects(greigeCut('h@x.com', { op: 'size-decide', id: r.id, approve: false, reason: ' ' }, deps(db, head)), /why the cut is refused/);
  const ok = await greigeCut('h@x.com', { op: 'size-decide', id: r.id, approve: true }, deps(db, head));
  assert.match(ok.text, /^Approved: Cut 100 pcs.*left the RFD shelf/);
  const row = fabRows(db).find(f => f.id === r.id);
  assert.equal(row.approval.status, 'approved'); assert.equal(row.approval.by, 'h@x.com'); assert.equal(row.pcs, 100);
  assert.equal(fabLots(fabRows(db))[0].rfdLeft, 680 - 228.6);
  await assert.rejects(greigeCut('h@x.com', { op: 'size-decide', id: r.id, approve: true }, deps(db, head)), /not waiting for approval/);
  // refused: nothing moves, the reason is kept
  const r2 = await greigeCut('g@x.com', size({ pcs: 50 }), deps(db));
  await greigeCut('h@x.com', { op: 'size-decide', id: r2.id, approve: false, reason: 'no order for it' }, deps(db, head));
  const row2 = fabRows(db).find(f => f.id === r2.id);
  assert.equal(row2.approval.status, 'refused'); assert.equal(row2.approval.why, 'no order for it');
  // the shelf went since it was asked: approval is refused with the numbers
  const r3 = await greigeCut('g@x.com', size({ pcs: 190 }), deps(db));
  await greigeCut('g@x.com', cut({ thans: ['B'], lines: [{ key: 'L2', orderNo: 'ORD-2', metres: 380 }] }), deps(db));
  await assert.rejects(greigeCut('h@x.com', { op: 'size-decide', id: r3.id, approve: true }, deps(db, head)), /holds 71\.4 m of RFD now, less than the 434\.34 m/);
});
