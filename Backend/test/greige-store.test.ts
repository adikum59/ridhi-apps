import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greigeStore, checkStoreInput } from '../src/erp/actions/greige-store.ts';
import { greigePo } from '../src/erp/actions/greige-po.ts';
import { fabLots, lotBales, rfdChNewNo, rrShrink, rrLotCloses } from '../src/erp/greige-rules.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const deps = (db: any, perms: any = { tabs: ['gdesk'] }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
let n = 0;
const R = () => 'req-s' + String(++n).padStart(6, '0');
const PO = 'RIDHI/PO/GREIG/001';
// LOT-001: 1,000 m greige in 3 bales (400 + 400 + 200) against PO 001, nothing sent yet
const START = () => ({
  'pt_gdTest/co': { name: 'RIDHI', poPrefix: 'RIDHI/PO/GREIG/', poNext: 1, rfdPrefix: 'RIDHI/RFD/' },
  'pt_gdTest/mst': [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', active: true }],
  'pt_gdTest/ven': [{ name: 'Shri Balaji Mills', kind: 'Supplier', active: true }, { name: 'Bright RFD', kind: 'RFD Processor', active: true }, { name: 'Closed RFD', kind: 'RFD Processor', active: false }],
  'pt_gdTest/gpo/p1': { id: 'p1', poNo: PO, date: '2026-12-01', mill: 'Shri Balaji Mills', lines: [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', due: '2026-12-20', metres: 1000, rate: 50 }] },
  'pt_gdTest/fab/r1': { id: 'r1', lot: 'LOT-001', fabricType: 'Greige Sheeting 67', txnType: 'RECEIVE_GREIGE', qty: 1000, party: 'Shri Balaji Mills', bill: 'SBM/1', orderNo: PO, date: '2026-12-02',
    pieces: [{ than: '001', m: 400 }, { than: '002', m: 400 }, { than: '003', m: 200 }] },
});
const issue = (o: any = {}) => ({ op: 'issue' as const, requestId: R(), poNo: PO, processor: 'bright rfd', lots: [{ lot: 'LOT-001', bales: [{ than: '001' }, { than: '002', m: 300 }] }], ...o });
const back = (o: any = {}) => ({ op: 'rfd-receive' as const, requestId: R(), poNo: PO, no: 'BR/55', date: '2026-12-09', lots: [{ lot: 'LOT-001', thans: [{ than: 'A', m: 300 }, { than: 'B', m: 300 }] }], ...o });

test('the lot sums and the bale rules are the page\'s', () => {
  const fab = Object.entries(START()).filter(([k]) => k.includes('/fab/')).map(([, v]) => v as any);
  const g = fabLots(fab)[0];
  assert.equal(g.greigeLeft, 1000); assert.equal(g.withProcessor, 0);
  const sent = fab.concat([{ lot: 'LOT-001', txnType: 'ISSUE_TO_RFD', qty: 700, party: 'P', baleM: { '001': 400, '002': 300 }, bales: ['001', '002'], date: '2026-12-09' }]);
  assert.deepEqual(lotBales(sent, 'LOT-001').map(b => [b.than, b.m]), [['002', 100], ['003', 200]]);
  assert.equal(fabLots(sent)[0].withProcessor, 700);
  assert.equal(rfdChNewNo({}, [{ txnType: 'ISSUE_TO_RFD', bill: 'RIDHI/RFD/007' }]), 'RIDHI/RFD/008');
  assert.equal(rrShrink({ toRfd: 700, rfdIn: 0 } as any, 640, true).pct, 8.6);
  assert.equal(rrShrink({ toRfd: 700, rfdIn: 0 } as any, 640, false).pct, null);
  assert.equal(rrLotCloses({ toRfd: 700, rfdIn: 0 } as any, 665, false), true);
  assert.equal(rrLotCloses({ toRfd: 700, rfdIn: 0 } as any, 664, false), false);
});

test('the right and the input', async () => {
  const db = fakeTxDb(START());
  for (const p of [{}, { vendor: true, admin: true }, null, { tabs: ['gdled'] }]) await assert.rejects(greigeStore('g@x.com', issue(), deps(db, p)), /Greige Desk — open/);
  await assert.rejects(greigeStore('g@x.com', { op: 'rfd-decide', id: 'r1', approve: true }, deps(db, { tabs: ['gdesk'] })), /approve shrinkage/);
  await assert.rejects(greigeStore('g@x.com', { op: 'date-decide', id: 'r1', approve: true }, deps(db, { tabs: ['gdesk'] })), /accounts head/);
  assert.match(checkStoreInput(issue({ processor: '' })), /Choose the RFD processor/);
  assert.match(checkStoreInput(issue({ rate: 'x' })), /processing rate/);
  assert.match(checkStoreInput(back({ no: '' })), /challan number/);
  assert.match(checkStoreInput(back({ date: '09-12-2026' })), /date it came/);
  assert.match(checkStoreInput({ op: 'issue', processor: 'P', poNo: PO, lots: [] }), /requestId/);
});

test('issue to RFD: bale by bale, part of a bale, our challan number, today', async () => {
  const db = fakeTxDb(START());
  const r = await greigeStore('g@x.com', issue({ lr: 'LR9', rate: 6.5, remark: 'rush' }), deps(db));
  assert.equal(r.challan, 'RIDHI/RFD/001'); assert.equal(r.metres, 700);
  const row = db.store['pt_gdTest/fab/' + r.rows[0]];
  assert.equal(row.txnType, 'ISSUE_TO_RFD'); assert.equal(row.party, 'Bright RFD'); assert.equal(row.date, '2026-12-09'); assert.equal(row.qty, 700);
  assert.deepEqual(row.baleM, { '001': 400, '002': 300 }); assert.deepEqual(row.bales, ['001', '002']); assert.equal(row.lr, 'LR9'); assert.equal(row.rate, 6.5); assert.equal(row.orderNo, PO);
  // the rest of bale 002 is offered again, and the next challan gets the next number
  const r2 = await greigeStore('g@x.com', issue({ lots: [{ lot: 'LOT-001', bales: [{ than: '002' }, { than: '003' }] }] }), deps(db));
  assert.equal(r2.challan, 'RIDHI/RFD/002'); assert.equal(r2.metres, 300);
  await assert.rejects(greigeStore('g@x.com', issue(), deps(db)), /no greige of .* in the store/);
});

test('issue to RFD: refusals', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(greigeStore('g@x.com', issue({ processor: 'Closed RFD' }), deps(db)), /not an RFD processor/);
  await assert.rejects(greigeStore('g@x.com', issue({ processor: 'Shri Balaji Mills' }), deps(db)), /not an RFD processor/);
  await assert.rejects(greigeStore('g@x.com', issue({ lots: [{ lot: 'LOT-001', bales: [{ than: '003', m: 250 }] }] }), deps(db)), /has only 200 m/);
  await assert.rejects(greigeStore('g@x.com', issue({ lots: [{ lot: 'LOT-001', bales: [{ than: '009' }] }] }), deps(db)), /not in the store/);
  await assert.rejects(greigeStore('g@x.com', issue({ lots: [{ lot: 'LOT-001', bales: [{ than: '001' }, { than: '001' }] }] }), deps(db)), /ticked twice/);
  await assert.rejects(greigeStore('g@x.com', issue({ lots: [{ lot: 'LOT-077', bales: [{ than: '001' }] }] }), deps(db)), /no greige of/);
  await assert.rejects(greigeStore('g@x.com', issue({ lots: [{ lot: 'LOT-001', bales: [] }] }), deps(db)), /Tick the bales/);
  await assert.rejects(greigeStore('g@x.com', issue({ poNo: 'nope' }), deps(db)), /not on the desk/);
  assert.equal(db.writes(), 0);
});

test('a lot that came without bales is sent by metres, never more than is in store', async () => {
  const db = fakeTxDb({ ...START(), 'pt_gdTest/fab/r1': { ...START()['pt_gdTest/fab/r1'], pieces: undefined } });
  await assert.rejects(greigeStore('g@x.com', issue({ lots: [{ lot: 'LOT-001', qty: 1200 }] }), deps(db)), /Only 1,000 m is left/);
  const r = await greigeStore('g@x.com', issue({ lots: [{ lot: 'LOT-001', qty: 400.04 }] }), deps(db));
  assert.equal(r.metres, 400); assert.equal(db.store['pt_gdTest/fab/' + r.rows[0]].bales, undefined);
});

test('a repeat of an issue writes nothing twice', async () => {
  const db = fakeTxDb(START());
  const x = issue();
  await greigeStore('g@x.com', x, deps(db));
  const w = db.writes();
  assert.equal((await greigeStore('g@x.com', x, deps(db))).repeat, true); assert.equal(db.writes(), w);
});

const sent700 = async () => { const db = fakeTxDb(START()); await greigeStore('g@x.com', issue(), deps(db)); return db; };

test('RFD back: part now, part later; the lot closes at 95% of the metres sent', async () => {
  const db = await sent700();
  const r = await greigeStore('g@x.com', back(), deps(db));
  assert.equal(r.metres, 600); assert.deepEqual(r.waiting, []);
  const row = db.store['pt_gdTest/fab/' + r.rows[0]];
  assert.equal(row.txnType, 'RECEIVE_RFD'); assert.equal(row.fabricType, 'Sheeting 62'); assert.equal(row.party, 'Bright RFD'); assert.equal(row.final, false); assert.equal(row.approval, undefined); assert.equal(row.date, '2026-12-09');
  assert.equal(fabLots(Object.entries(db.store).filter(([k]) => k.includes('/fab/')).map(([, v]) => v as any))[0].withProcessor, 100);
  // 70 more is 640 of 700: still not closed (91%), and 'nothing more to come' closes it with 8.6% shrinkage → waits
  const r2 = await greigeStore('g@x.com', back({ no: 'BR/56', lots: [{ lot: 'LOT-001', last: true, thans: [{ m: 40 }] }] }), deps(db));
  const row2 = db.store['pt_gdTest/fab/' + r2.rows[0]];
  assert.equal(row2.final, true); assert.deepEqual(row2.approval, { status: 'pending', pct: 8.6, askedBy: 'g@x.com', at: '2026-12-09' });
  assert.match(r2.text, /Waiting for approval: LOT-001 \(8\.6%\)/);
  // nothing more can come on the lot until it is decided
  await assert.rejects(greigeStore('g@x.com', back({ no: 'BR/57', lots: [{ lot: 'LOT-001', thans: [{ m: 5 }] }] }), deps(db)), /waiting for approval/);
});

test('RFD back inside 5% goes straight in; more than is out, the date and a than typed twice are refused', async () => {
  const db = await sent700();
  const r = await greigeStore('g@x.com', back({ lots: [{ lot: 'LOT-001', last: true, thans: [{ than: 'A', m: 680 }] }] }), deps(db));
  assert.equal(db.store['pt_gdTest/fab/' + r.rows[0]].approval, undefined); assert.deepEqual(r.waiting, []);
  const db2 = await sent700();
  await assert.rejects(greigeStore('g@x.com', back({ lots: [{ lot: 'LOT-001', thans: [{ m: 701 }] }] }), deps(db2)), /Only 700 m of lot LOT-001 is out/);
  await assert.rejects(greigeStore('g@x.com', back({ date: '2026-12-10' }), deps(db2)), /after today/);
  await assert.rejects(greigeStore('g@x.com', back({ date: '2026-12-08' }), deps(db2)), /before 09-Dec-26, when the greige was sent/);
  await assert.rejects(greigeStore('g@x.com', back({ lots: [{ lot: 'LOT-001', thans: [{ than: 'A', m: 5 }, { than: 'A', m: 5 }] }] }), deps(db2)), /typed twice/);
  await assert.rejects(greigeStore('g@x.com', back({ lots: [{ lot: 'LOT-001', thans: [{ m: 0 }] }] }), deps(db2)), /at least one than/);
});

test('approving or rejecting a shrinkage receipt', async () => {
  const db = await sent700();
  const r = await greigeStore('g@x.com', back({ lots: [{ lot: 'LOT-001', last: true, thans: [{ m: 600 }] }] }), deps(db));
  const id = r.rows[0];
  const lotsNow = () => fabLots(Object.entries(db.store).filter(([k]) => k.includes('/fab/')).map(([, v]) => v as any))[0];
  assert.equal(lotsNow().rfdIn, 0);   // waiting: not counted
  const head = { tabs: ['gdappr'] };
  const ok = await greigeStore('h@x.com', { op: 'rfd-decide', id, approve: true }, deps(db, head));
  assert.match(ok.text, /Approved: 600 m of RFD on LOT-001 is in stock \(14\.3% shrinkage\)/);
  assert.equal(db.store['pt_gdTest/fab/' + id].approval.status, 'approved'); assert.equal(db.store['pt_gdTest/fab/' + id].approval.by, 'h@x.com');
  assert.equal(lotsNow().rfdIn, 600);
  await assert.rejects(greigeStore('h@x.com', { op: 'rfd-decide', id, approve: true }, deps(db, head)), /Already decided/);
  await assert.rejects(greigeStore('h@x.com', { op: 'rfd-decide', id: 'zzz', approve: true }, deps(db, head)), /not waiting/);
  const dbR = await sent700();
  const r2 = await greigeStore('g@x.com', back({ lots: [{ lot: 'LOT-001', last: true, thans: [{ m: 600 }] }] }), deps(dbR));
  await greigeStore('h@x.com', { op: 'rfd-decide', id: r2.rows[0], approve: false }, deps(dbR, head));
  assert.equal(dbR.store['pt_gdTest/fab/' + r2.rows[0]].approval.status, 'rejected');
});

test('a changed receive date waits for accounts; a challan\'s receipts are decided together', async () => {
  const db = fakeTxDb({ ...START(), 'pt_gdTest/fab/r1': undefined as any });
  delete (db.store as any)['pt_gdTest/fab/r1'];
  const rec = await greigePo('g@x.com', { op: 'receive', requestId: R(), poNo: PO, no: 'SBM/7', date: '2026-12-05', lines: [{ li: 0, pieces: [{ than: '1', m: 100 }] }] }, deps(db));
  const id = rec.rows[0];
  const acc = { tabs: ['gdpoappr'] };
  await assert.rejects(greigeStore('a@x.com', { op: 'date-decide', id, approve: false, reason: ' ' }, deps(db, acc)), /why the date is refused/);
  const no = await greigeStore('a@x.com', { op: 'date-decide', id, approve: false, reason: 'too old' }, deps(db, acc));
  assert.match(no.text, /stays on today/);
  let row = db.store['pt_gdTest/fab/' + id];
  assert.equal(row.date, '2026-12-09'); assert.equal(row.dateAsk.status, 'refused'); assert.equal(row.dateAsk.why, 'too old'); assert.equal(row.dateAsk.decidedBy, 'a@x.com');
  await assert.rejects(greigeStore('a@x.com', { op: 'date-decide', id, approve: true }, deps(db, acc)), /Already decided/);
  const rec2 = await greigePo('g@x.com', { op: 'receive', requestId: R(), poNo: PO, no: 'SBM/8', date: '2026-12-04', lines: [{ li: 0, pieces: [{ than: '1', m: 100 }] }] }, deps(db));
  const yes = await greigeStore('a@x.com', { op: 'date-decide', id: rec2.rows[0], approve: true }, deps(db, acc));
  row = db.store['pt_gdTest/fab/' + rec2.rows[0]];
  assert.equal(row.date, '2026-12-04'); assert.equal(row.dateAsk.status, 'approved'); assert.match(yes.text, /carries the date asked/);
});
