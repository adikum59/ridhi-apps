import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greigePo, checkPoInput } from '../src/erp/actions/greige-po.ts';
import { gpoStatus, gpoProgress, gpoNewNo, supNoFor, nextLotNo, fmtD } from '../src/erp/greige-rules.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');   // 9 Dec, 11:30 in India
const deps = (db: any, perms: any = { tabs: ['gdesk'] }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
let n = 0;
const R = () => 'req-g' + String(++n).padStart(6, '0');
const START = () => ({
  'pt_gdTest/co': { name: 'RIDHI', poPrefix: 'RIDHI/PO/GREIG/', poNext: 1, rfdPrefix: 'RIDHI/RFD/' },
  'pt_gdTest/mst': [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', active: true }, { rfd: 'Poplin 44', greige: 'Greige Poplin 48', active: true }],
  'pt_gdTest/ven': [{ name: 'Shri Balaji Mills', kind: 'Supplier', active: true }, { name: 'Old Mill', kind: 'Supplier', active: false }, { name: 'Bright RFD', kind: 'RFD Processor', active: true }],
  'pt_gdTest/gpo/p1': { id: 'p1', poNo: 'RIDHI/PO/GREIG/001', date: '2026-12-01', mill: 'Shri Balaji Mills', sent: { at: '2026-12-01' },
    lines: [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', desc: 'x', due: '2026-12-20', metres: 1000, rate: 50 }] },
});
const line = (o: any = {}) => ({ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', due: '2026-12-25', metres: 500, rate: 48, ...o });
const poIn = (o: any = {}) => ({ op: 'save' as const, requestId: R(), mill: 'shri balaji mills', lines: [line()], ...o });
const recIn = (o: any = {}) => ({ op: 'receive' as const, requestId: R(), poNo: 'RIDHI/PO/GREIG/001', no: 'SBM/1', date: '2026-12-09',
  lines: [{ li: 0, pieces: [{ than: '001', m: 300 }, { than: '002', m: 250.04 }] }], ...o });

test('the page rules: status, progress, numbers', () => {
  const po = { poNo: 'A/1', lines: [{ greige: 'G', metres: 100 }] };
  const fab = [{ txnType: 'RECEIVE_GREIGE', orderNo: 'a/1', fabricType: 'g', qty: 40 }];
  assert.equal(gpoStatus(po, []), 'sent');
  assert.equal(gpoStatus(po, fab), 'part');
  assert.equal(gpoStatus(po, fab.concat([{ txnType: 'RECEIVE_GREIGE', orderNo: 'A/1', fabricType: 'G', qty: 60 }])), 'received');
  assert.equal(gpoStatus({ ...po, closed: {} }, []), 'received');
  assert.equal(gpoProgress(po, fab).pending, 60);
  assert.equal(gpoNewNo({ poPrefix: 'P/', poNext: 5 }, [{ poNo: 'P/003' }, { poNo: 'X/009' }]), 'P/005');
  assert.equal(gpoNewNo({}, [{ poNo: 'RIDHI/PO/GREIG/009' }]), 'RIDHI/PO/GREIG/010');
  assert.equal(supNoFor({ poNo: 'P/1' }, [{ supplementOf: 'P/1' }]), 'P/1-S2');
  assert.equal(nextLotNo([{ lot: 'LOT-009' }, { lot: 'x' }]), 10);
  assert.equal(fmtD('2026-12-09'), '09-Dec-26');
});

test('the right and the input', async () => {
  const db = fakeTxDb(START());
  for (const p of [{}, { vendor: true, admin: true }, null, { tabs: ['gdled'] }]) await assert.rejects(greigePo('g@x.com', poIn(), deps(db, p)), /Greige Desk — open/);
  assert.match(checkPoInput({ op: 'save', requestId: R(), mill: '', lines: [line()] }), /Which supplier/);
  assert.match(checkPoInput({ op: 'save', requestId: R(), mill: 'M', lines: [] }), /no line/);
  assert.match(checkPoInput(poIn({ lines: [line({ rate: 0 })] })), /What rate/);
  assert.match(checkPoInput(poIn({ lines: [line({ due: '' })] })), /due date/);
  assert.match(checkPoInput(poIn({ lines: [line({ disc: 120 })] })), /between 0 and 100/);
  assert.match(checkPoInput({ op: 'save', mill: 'M', lines: [line()] }), /requestId/);
  assert.match(checkPoInput({ op: 'receive', requestId: R(), poNo: 'P', no: ' ', date: '2026-12-09', lines: [] }), /challan number/);
  await assert.rejects(greigePo('g@x.com', poIn(), deps(fakeTxDb({}))), /Open the Greige Desk once first/);
});

test('a new PO: the number and date are the server\'s, the supplier and fabric are Master data\'s', async () => {
  const db = fakeTxDb(START());
  const r = await greigePo('g@x.com', poIn({ lines: [line({ disc: 10 })] }), deps(db));
  assert.equal(r.poNo, 'RIDHI/PO/GREIG/002');
  const po = db.store['pt_gdTest/gpo/' + r.id];
  assert.equal(po.date, '2026-12-09'); assert.equal(po.mill, 'Shri Balaji Mills'); assert.deepEqual(po.sent, { at: '2026-12-09' }); assert.equal(po.lines[0].disc, 10);
  await assert.rejects(greigePo('g@x.com', poIn({ mill: 'Old Mill' }), deps(db)), /not a supplier in Master data/);
  await assert.rejects(greigePo('g@x.com', poIn({ mill: 'Bright RFD' }), deps(db)), /not a supplier/);
  await assert.rejects(greigePo('g@x.com', poIn({ lines: [line({ greige: 'Greige Unknown' })] }), deps(db)), /Master data has no fabric/);
});

test('a repeat of a PO writes nothing twice', async () => {
  const db = fakeTxDb(START());
  const x = poIn();
  const a = await greigePo('g@x.com', x, deps(db)), w = db.writes();
  const b = await greigePo('g@x.com', x, deps(db));
  assert.equal(b.repeat, true); assert.equal(b.id, a.id); assert.equal(db.writes(), w);
  assert.equal(Object.keys(db.store).filter(k => k.startsWith('pt_gdTest/gpo/')).length, 2);
});

test('editing a PO: open only, never below what came, supplier stays once greige came', async () => {
  const db = fakeTxDb(START());
  const r = await greigePo('g@x.com', poIn({ id: 'p1', lines: [line({ metres: 800 })], pay: '30 days' }), deps(db));
  const po = db.store['pt_gdTest/gpo/p1'];
  assert.equal(r.poNo, 'RIDHI/PO/GREIG/001'); assert.equal(po.date, '2026-12-01'); assert.equal(po.pay, '30 days'); assert.equal(po.lines[0].metres, 800); assert.deepEqual(po.edited, { at: '2026-12-09' });
  await greigePo('g@x.com', recIn(), deps(db));       // 550.0 m came
  await assert.rejects(greigePo('g@x.com', poIn({ id: 'p1', lines: [line({ metres: 500 })] }), deps(db)), /already come in/);
  await assert.rejects(greigePo('g@x.com', poIn({ id: 'p1', lines: [line({ rfd: 'Poplin 44', greige: 'Greige Poplin 48', metres: 900 })] }), deps(db)), /already come in/);
  await greigePo('g@x.com', poIn({ id: 'p1', lines: [line({ metres: 600 })] }), deps(db));
  const db2 = fakeTxDb({ ...START(), 'pt_gdTest/ven': [...START()['pt_gdTest/ven'], { name: 'Other Mill', kind: 'Supplier', active: true }] });
  await greigePo('g@x.com', recIn(), deps(db2));
  await assert.rejects(greigePo('g@x.com', poIn({ id: 'p1', mill: 'Other Mill' }), deps(db2)), /the supplier stays/);
  await assert.rejects(greigePo('g@x.com', poIn({ id: 'zz' }), deps(db)), /not on the desk/);
});

test('receiving: a ledger row per fabric, its own lot, the date today', async () => {
  const db = fakeTxDb({ ...START(), 'pt_gdTest/fab/old': { id: 'old', lot: 'LOT-004', txnType: 'RECEIVE_GREIGE', orderNo: 'X', qty: 5, fabricType: 'z' } });
  const r = await greigePo('g@x.com', recIn({ invoice: 'INV9', lr: 'LR1', transporter: 'VRL' }), deps(db));
  assert.deepEqual(r.lots, ['LOT-005']);
  const row = db.store['pt_gdTest/fab/' + r.rows[0]];
  assert.equal(row.txnType, 'RECEIVE_GREIGE'); assert.equal(row.qty, 550); assert.equal(row.party, 'Shri Balaji Mills'); assert.equal(row.bill, 'SBM/1');
  assert.equal(row.orderNo, 'RIDHI/PO/GREIG/001'); assert.equal(row.date, '2026-12-09'); assert.equal(row.dateAsk, undefined);
  assert.equal(row.pieces.length, 2); assert.equal(row.invoice, 'INV9'); assert.equal(row.fabricType, 'Greige Sheeting 67'); assert.equal(row.chId, r.chId);
  // the same supplier's challan number cannot come twice
  await assert.rejects(greigePo('g@x.com', recIn(), deps(db)), /already in/);
  // the next one takes the next lot
  const r2 = await greigePo('g@x.com', recIn({ no: 'SBM/2', lines: [{ li: 0, pieces: [{ m: 100 }] }] }), deps(db));
  assert.deepEqual(r2.lots, ['LOT-006']);
  assert.equal(db.store['pt_gdTest/fab/' + r2.rows[0]].pieces[0].than, '—');
});

test('a repeat of a receipt writes nothing twice', async () => {
  const db = fakeTxDb(START());
  const x = recIn();
  await greigePo('g@x.com', x, deps(db));
  const w = db.writes();
  const b = await greigePo('g@x.com', x, deps(db));
  assert.equal(b.repeat, true); assert.equal(db.writes(), w);
});

test('receiving: dates, the 10% allowance, a supplement PO, a bale typed twice', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(greigePo('g@x.com', recIn({ date: '2026-12-10' }), deps(db)), /after today/);
  await assert.rejects(greigePo('g@x.com', recIn({ date: '2026-11-30' }), deps(db)), /before 01-Dec-26/);
  await assert.rejects(greigePo('g@x.com', recIn({ lines: [{ li: 0, pieces: [{ than: '1', m: 100 }, { than: '1', m: 100 }] }] }), deps(db)), /typed twice/);
  await assert.rejects(greigePo('g@x.com', recIn({ lines: [{ li: 5, pieces: [{ m: 100 }] }] }), deps(db)), /not on the PO/);
  await assert.rejects(greigePo('g@x.com', recIn({ lines: [{ li: 0, pieces: [{ m: 1200 }] }] }), deps(db)), /over the 10% allowance \(1,100 m/);
  // 1,200 m with a supplement: the PO takes the 1,000 still due, the supplement PO the 200
  const r = await greigePo('g@x.com', recIn({ lines: [{ li: 0, supplement: true, pieces: [{ than: '1', m: 700 }, { than: '2', m: 500 }] }] }), deps(db));
  assert.equal(r.supplement, 'RIDHI/PO/GREIG/001-S1');
  const rows = r.rows.map((id: string) => db.store['pt_gdTest/fab/' + id]);
  assert.equal(rows[0].qty, 1000); assert.equal(rows[0].orderNo, 'RIDHI/PO/GREIG/001');
  assert.equal(rows[1].qty, 200); assert.equal(rows[1].orderNo, 'RIDHI/PO/GREIG/001-S1'); assert.equal(rows[1].supplementOf, 'RIDHI/PO/GREIG/001'); assert.equal(rows[1].lot, rows[0].lot);
  const sup = Object.entries(db.store).find(([k, v]: any) => k.startsWith('pt_gdTest/gpo/') && v.supplementOf)![1] as any;
  assert.equal(sup.lines[0].metres, 200); assert.equal(sup.lines[0].rate, 50);
  // the PO is complete now: nothing more is expected
  await assert.rejects(greigePo('g@x.com', recIn({ no: 'SBM/9' }), deps(db)), /Nothing more is expected/);
});

test('a date other than today is saved on today, with the typed day as a request for accounts', async () => {
  const db = fakeTxDb(START());
  const r = await greigePo('g@x.com', recIn({ date: '2026-12-05' }), deps(db));
  const row = db.store['pt_gdTest/fab/' + r.rows[0]];
  assert.equal(row.date, '2026-12-09'); assert.deepEqual(row.dateAsk, { at: new Date(NOW).toISOString(), by: 'g@x.com', date: '2026-12-05', status: 'waiting' });
});

test('the last challan: accounts close the PO at once, the store only asks', async () => {
  const dbA = fakeTxDb(START());
  const a = await greigePo('acc@x.com', recIn({ close: true }), deps(dbA, { tabs: ['gdesk', 'gdpo'] }));
  const poA = dbA.store['pt_gdTest/gpo/p1'];
  assert.equal(a.closed, true); assert.equal(poA.closed.how, 'on challan SBM/1'); assert.equal(poA.closed.short, 450);   // 250.04 is kept as 250.0, as the page rounds a bale assert.equal(poA.log.at(-1).what, 'closed');
  const dbS = fakeTxDb(START());
  const s = await greigePo('store@x.com', recIn({ close: true }), deps(dbS));
  const poS = dbS.store['pt_gdTest/gpo/p1'];
  assert.equal(s.asked, true); assert.equal(poS.closed, undefined); assert.equal(poS.closeAsk.challan, 'SBM/1'); assert.equal(poS.closeAsk.by, 'store@x.com');
  // a request still waiting is cleared when everything then comes
  await greigePo('store@x.com', recIn({ no: 'SBM/2', lines: [{ li: 0, pieces: [{ m: 460 }] }] }), deps(dbS));
  assert.equal(dbS.store['pt_gdTest/gpo/p1'].closeAsk, undefined);
  assert.equal(dbS.store['pt_gdTest/gpo/p1'].log.at(-1).what, 'close request cleared');
});

test('close, reopen, cancel, undo cancel: accounts only, the page\'s words', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(greigePo('g@x.com', { op: 'close', poNo: 'RIDHI/PO/GREIG/001' }, deps(db)), /accounts department/);
  const acc = { tabs: ['gdesk', 'gdpo'] };
  const c = await greigePo('a@x.com', { op: 'close', poNo: 'RIDHI/PO/GREIG/001' }, deps(db, acc));
  assert.match(c.text, /closed\. 1,000 m was not supplied/);
  await assert.rejects(greigePo('a@x.com', { op: 'close', poNo: 'RIDHI/PO/GREIG/001' }, deps(db, acc)), /already closed/);
  const o = await greigePo('a@x.com', { op: 'reopen', poNo: 'RIDHI/PO/GREIG/001' }, deps(db, acc));
  assert.match(o.text, /open again: 1,000 m due/);
  await assert.rejects(greigePo('a@x.com', { op: 'reopen', poNo: 'RIDHI/PO/GREIG/001' }, deps(db, acc)), /not closed/);
  await greigePo('a@x.com', { op: 'cancel', poNo: 'RIDHI/PO/GREIG/001' }, deps(db, acc));
  assert.equal(db.store['pt_gdTest/gpo/p1'].status, 'cancelled');
  await assert.rejects(greigePo('g@x.com', recIn(), deps(db)), /cancelled/);
  await greigePo('a@x.com', { op: 'uncancel', poNo: 'RIDHI/PO/GREIG/001' }, deps(db, acc));
  assert.equal(db.store['pt_gdTest/gpo/p1'].status, undefined);
  assert.deepEqual(db.store['pt_gdTest/gpo/p1'].log.map((l: any) => l.what), ['closed', 'reopened', 'cancelled', 'cancel undone']);
  // greige in already: cancelling is refused
  await greigePo('g@x.com', recIn(), deps(db));
  await assert.rejects(greigePo('a@x.com', { op: 'cancel', poNo: 'RIDHI/PO/GREIG/001' }, deps(db, acc)), /greige in already/);
});

test('the accounts head decides the store\'s request', async () => {
  const db = fakeTxDb(START());
  await greigePo('store@x.com', recIn({ close: true }), deps(db));
  const x = { op: 'decide' as const, poNo: 'RIDHI/PO/GREIG/001', approve: false, reason: '' };
  await assert.rejects(greigePo('a@x.com', x, deps(db, { tabs: ['gdesk', 'gdpo'] })), /Only the accounts head/);
  const head = { tabs: ['gdesk', 'gdpoappr'] };
  await assert.rejects(greigePo('h@x.com', x, deps(db, head)), /why the close is turned down/);
  const down = await greigePo('h@x.com', { ...x, reason: 'two more bales are coming' }, deps(db, head));
  assert.match(down.text, /Turned down/);
  const po = db.store['pt_gdTest/gpo/p1'];
  assert.equal(po.closeAsk, undefined); assert.equal(po.closeDown.reason, 'two more bales are coming'); assert.equal(po.closeDown.askedBy, 'store@x.com');
  await assert.rejects(greigePo('h@x.com', { ...x, reason: 'again' }, deps(db, head)), /No close request is waiting/);
  await greigePo('store@x.com', recIn({ no: 'SBM/2', close: true, lines: [{ li: 0, pieces: [{ m: 10 }] }] }), deps(db));
  const ok = await greigePo('h@x.com', { op: 'decide', poNo: 'RIDHI/PO/GREIG/001', approve: true }, deps(db, head));
  assert.match(ok.text, /closed\./);
  const closed = db.store['pt_gdTest/gpo/p1'];
  assert.match(closed.closed.how, /asked by store@x.com on challan SBM\/2, approved/); assert.equal(closed.closeAsk, undefined); assert.equal(closed.closeDown, undefined);
});

test('an old account with every section (repl, no list) may use the desk', async () => {
  const db = fakeTxDb(START());
  await greigePo('o@x.com', poIn(), deps(db, { tabs: ['qc', 'gdesk', 'gdpo'] }));
});
