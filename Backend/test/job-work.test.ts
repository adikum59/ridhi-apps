import { test } from 'node:test';
import assert from 'node:assert/strict';
import { receiveJobWork, editJobWork, deleteJobWork, issueJobWork, NO_SCREEN, NO_DELETE } from '../src/erp/actions/job-work.ts';
import { jobWorkDeps } from '../src/erp/actions/job-work-deps.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');           // 09/12/2026 11:30 in India
const rid = 'req-12345678';
const row = (o: any = {}) => ({ id: 'bd_1', empType: 'Company Contractor', empName: 'Asha', sku: 'BS-K-RED', orderNo: 'ORD1', articleType: 'Bedsheet', articleSubtype: 'Flat', color: 'Red', size: 'K',
  issuePieces: 10, receivedPieces: 0, rejectionPieces: 0, pendingPieces: 10, issueDate: '01/12/2026, 10:15', receivingDate: '', frozen: false, ...o });
const EMP = [['Company Contractor', 'Asha', 'Stitching', ''], ['External Contractor', 'Ravi', 'Cutting', '']];
const base = (extra: any = {}) => ({ pt_empList: EMP, 'pt_baseData/bd_1': row(), ...extra });
const deps = (db: ReturnType<typeof fakeTxDb>, perms: any = { tabs: ['pbase'] }, more: any = {}) =>
  ({ tx: db.tx as any, perms: async () => perms, now: () => NOW, ...jobWorkDeps('x@x.com', () => NOW), ...more });
const adm = { admin: true };

test('receive: a receipt is dated and carries the request; pending falls; the row freezes with a receiving date when nothing is left', async () => {
  const db = fakeTxDb(base());
  const a = await receiveJobWork('m@x.com', { requestId: rid, id: 'bd_1', op: 'receive', pieces: 4 }, deps(db));
  assert.deepEqual([a.row.receivedPieces, a.row.pendingPieces, a.row.frozen, a.row.receipts[0].at, a.row.receipts[0].qty], [4, 6, false, '09/12/2026, 11:30', 4]);
  const b = await receiveJobWork('m@x.com', { requestId: 'req-87654321', id: 'bd_1', op: 'receive', pieces: 6 }, deps(db));
  assert.deepEqual([b.row.pendingPieces, b.row.frozen, b.row.receivingDate, b.row.receipts.length], [0, true, '09/12/2026, 11:30', 2]);
  await assert.rejects(receiveJobWork('m@x.com', { requestId: 'req-00000003', id: 'bd_1', op: 'receive', pieces: 1 }, deps(db)), /more than the 10 issued/);
});

test('receive: the same request twice adds once', async () => {
  const db = fakeTxDb(base());
  await receiveJobWork('m@x.com', { requestId: rid, id: 'bd_1', op: 'receive', pieces: 3 }, deps(db));
  const again = await receiveJobWork('m@x.com', { requestId: rid, id: 'bd_1', op: 'receive', pieces: 3 }, deps(db));
  assert.deepEqual([again.repeat, db.store['pt_baseData/bd_1'].receivedPieces], [true, 3]);
});

test('reject: needs a reason for new pieces, logs it, stays within issued; the same figure again is a repeat', async () => {
  const db = fakeTxDb(base());
  await assert.rejects(receiveJobWork('m@x.com', { requestId: rid, id: 'bd_1', op: 'reject', pieces: 2 }, deps(db)), /Pick why the 2 piece/);
  await assert.rejects(receiveJobWork('m@x.com', { requestId: rid, id: 'bd_1', op: 'reject', pieces: 2, rejWhy: 'Other' }, deps(db)), /"Other" needs one/);
  const ok = await receiveJobWork('m@x.com', { requestId: rid, id: 'bd_1', op: 'reject', pieces: 2, rejWhy: 'Stain' }, deps(db));
  assert.deepEqual([ok.row.rejectionPieces, ok.row.pendingPieces, Object.values<any>(ok.row.rejections)[0].why, Object.values<any>(ok.row.rejections)[0].by], [2, 8, 'Stain', 'm@x.com']);
  await assert.rejects(receiveJobWork('m@x.com', { requestId: 'req-00000009', id: 'bd_1', op: 'reject', pieces: 11, rejWhy: 'Stain' }, deps(db)), /more than the 10 issued/);
  assert.equal((await receiveJobWork('m@x.com', { requestId: 'req-0000000a', id: 'bd_1', op: 'reject', pieces: 2 }, deps(db))).repeat, true);
});

test('receive: the Job Work screen or an admin; never a vendor; a gone or completed entry is said so', async () => {
  const db = fakeTxDb(base());
  for (const bad of [{ tabs: ['hr'] }, {}, { vendor: true, tabs: ['pbase'] }, null]) await assert.rejects(receiveJobWork('h@x.com', { requestId: rid, id: 'bd_1', op: 'receive', pieces: 1 }, deps(db, bad)), new RegExp(NO_SCREEN));
  await assert.rejects(receiveJobWork('a@x.com', { requestId: rid, id: 'bd_gone', op: 'receive', pieces: 1 }, deps(db, adm)), /not open any more/);
  await assert.rejects(receiveJobWork('a@x.com', { requestId: rid, id: 'bd_1', op: 'receive', pieces: 1.5 }, deps(db, adm)), /whole pieces/);
  assert.equal(db.writes(), 0);
});

test('edit: the page\'s checks; QC\'s pieces stay; more received through edit is a receipt; the SKU and dates are an admin\'s', async () => {
  const db = fakeTxDb(base({ 'pt_qcChecks/q1': { baseId: 'bd_1', checked: 3 } }));
  const ed = { tabs: ['pbase'], prodEdit: true };
  await assert.rejects(editJobWork('e@x.com', { requestId: rid, id: 'bd_1', change: { receivedPieces: 2 } }, deps(db, ed)), /QC has already taken 3 piece/);
  const ok = await editJobWork('e@x.com', { requestId: rid, id: 'bd_1', change: { receivedPieces: 5, remarks: ' ok ' } }, deps(db, ed));
  assert.deepEqual([ok.row.receivedPieces, ok.row.pendingPieces, ok.row.remarks, ok.row.editedBy, ok.row.receipts[0].via, ok.row.receipts[0].qty], [5, 5, 'ok', 'e@x.com', 'edit', 5]);
  await assert.rejects(editJobWork('e@x.com', { requestId: rid, id: 'bd_1', change: { issueDate: '2026-12-01' } }, deps(db, ed)), /admin only/);
  await assert.rejects(editJobWork('a@x.com', { requestId: rid, id: 'bd_1', change: { receivedPieces: 8, rejectionPieces: 3, rejWhy: 'Stain' } }, deps(db, adm)), /more than the 10 issued/);
  await assert.rejects(editJobWork('a@x.com', { requestId: rid, id: 'bd_1', change: { empName: 'Nobody' } }, deps(db, adm)), /not on the Company Contractor list/);
  await assert.rejects(editJobWork('x@x.com', { requestId: rid, id: 'bd_1', change: { remarks: 'x' } }, deps(db, { tabs: ['pbase'] })), /Can edit production entries/);
});

test('edit: raising issued on an order line, or changing the SKU, is refused until the lookups exist; lowering issued is fine', async () => {
  const db = fakeTxDb(base());
  await assert.rejects(editJobWork('a@x.com', { requestId: rid, id: 'bd_1', change: { issuePieces: 12 } }, deps(db, adm)), /cap cannot be checked on this server yet/);
  await assert.rejects(editJobWork('a@x.com', { requestId: rid, id: 'bd_1', change: { sku: 'BS-K-BLUE' } }, deps(db, adm)), /changed SKU cannot be checked/);
  const low = await editJobWork('a@x.com', { requestId: rid, id: 'bd_1', change: { issuePieces: 8 } }, deps(db, adm));
  assert.deepEqual([low.row.issuePieces, low.row.pendingPieces], [8, 8]);
  await assert.rejects(editJobWork('a@x.com', { requestId: 'req-00000005', id: 'bd_1', change: { issuePieces: 9 } },
    deps(db, adm, { orderCapErr: async () => 'Order ORD1 · BS-K-RED: at most 0 more allowed.' })), /at most 0 more allowed/);
  const okCap = await editJobWork('a@x.com', { requestId: 'req-00000006', id: 'bd_1', change: { issuePieces: 9 } }, deps(db, adm, { orderCapErr: async () => '' }));
  assert.equal(okCap.row.issuePieces, 9);
});

test('delete: admin only; QC\'s pieces block it; a recycle copy is kept; the zipper and ruffle lines go with it', async () => {
  const db = fakeTxDb(base({ 'pt_accLedger/acc_auto_bd_1': { qty: 5 }, 'pt_fabInvLedger/fab_ruf_bd_1': { qty: 2 }, 'pt_accLedger/other': { qty: 1 } }));
  await assert.rejects(deleteJobWork('e@x.com', { requestId: rid, id: 'bd_1' }, deps(db, { prodEdit: true })), new RegExp(NO_DELETE));
  const qc = fakeTxDb(base({ 'pt_qcChecks/q1': { baseId: 'bd_1', checked: 1 } }));
  await assert.rejects(deleteJobWork('a@x.com', { requestId: rid, id: 'bd_1' }, deps(qc, adm)), /QC has already taken 1 piece/);
  await deleteJobWork('a@x.com', { requestId: rid, id: 'bd_1' }, deps(db, adm));
  assert.deepEqual(['pt_baseData/bd_1', 'pt_accLedger/acc_auto_bd_1', 'pt_fabInvLedger/fab_ruf_bd_1'].map(k => k in db.store), [false, false, false]);
  assert.equal('pt_accLedger/other' in db.store, true);
  const bin = Object.entries(db.store).filter(([k]) => k.startsWith('pt_trash/'));
  assert.deepEqual([bin.length, (bin[0][1] as any).path, (bin[0][1] as any).value.id], [1, 'pt_baseData/bd_1', 'bd_1']);
});

const MASTER = { articleType: 'Bedsheet', subtype: 'Flat', color: 'Red', size: 'K' };
const issueIn = (o: any = {}) => ({ requestId: rid, empType: 'Company Contractor', empName: 'asha', sku: 'bs-k-red', orderNo: 'ORD1', pieces: 5, ...o });
const ready = { skuOf: async () => ({ ...MASTER }), orderCapErr: async () => '' };

test('issue: refused until the master and the order cap can be read on the server', async () => {
  const db = fakeTxDb({ pt_empList: EMP });
  await assert.rejects(issueJobWork('m@x.com', issueIn(), deps(db)), /master database cannot be read/);
  await assert.rejects(issueJobWork('m@x.com', issueIn(), deps(db, undefined, { skuOf: ready.skuOf })), /order's limits cannot be checked/);
  assert.equal(db.writes(), 0);
});

test('issue: the row is the page\'s, taken from the master and the employee list; the same request twice makes one entry', async () => {
  const db = fakeTxDb({ pt_empList: EMP });
  const a = await issueJobWork('m@x.com', issueIn({ remarks: ' hi ' }), deps(db, undefined, ready));
  const r = a.row;
  assert.deepEqual([r.empName, r.sku, r.articleSubtype, r.issuePieces, r.pendingPieces, r.issueDate, r.remarks, r.frozen, r.addedBy], ['Asha', 'BS-K-RED', 'Flat', 5, 5, '09/12/2026, 11:30', 'hi', false, 'm@x.com']);
  const b = await issueJobWork('m@x.com', issueIn(), deps(db, undefined, ready));
  assert.deepEqual([b.repeat, Object.keys(db.store).filter(k => k.startsWith('pt_baseData/')).length], [true, 1]);
});

test('issue: employee, date window, pieces, order cap and a twin within two minutes', async () => {
  const db = fakeTxDb({ pt_empList: EMP });
  await assert.rejects(issueJobWork('m@x.com', issueIn({ empName: 'Nobody' }), deps(db, undefined, ready)), /not on the Company Contractor list/);
  await assert.rejects(issueJobWork('m@x.com', issueIn({ date: '2026-12-10' }), deps(db, undefined, ready)), /in the future/);
  await assert.rejects(issueJobWork('m@x.com', issueIn({ date: '2026-09-01' }), deps(db, undefined, ready)), /more than 60 days back/);
  await assert.rejects(issueJobWork('m@x.com', issueIn({ pieces: 2.5 }), deps(db, undefined, ready)), /whole pieces/);
  await assert.rejects(issueJobWork('m@x.com', issueIn(), deps(db, undefined, { ...ready, orderCapErr: async () => 'Order ORD1 · BS-K-RED: ordered 5 pcs, already issued 5 pcs — at most 0 more allowed. Entry blocked.' })), /^Error: Not saved — Order ORD1/);
  await issueJobWork('m@x.com', issueIn(), deps(db, undefined, ready));
  await assert.rejects(issueJobWork('m@x.com', issueIn({ requestId: 'req-87654321' }), deps(db, undefined, ready)), /SECOND, identical issue/);
  const second = await issueJobWork('m@x.com', issueIn({ requestId: 'req-87654321', again: true }), deps(db, undefined, ready));
  assert.equal(second.repeat, false);
  await assert.rejects(issueJobWork('x@x.com', issueIn(), deps(db, { tabs: ['hr'] }, ready)), new RegExp(NO_SCREEN));
});

test('issue: a zip or ruffle SKU posts its stock lines in the same transaction, or is refused', async () => {
  const zip = { ...ready, skuOf: async () => ({ ...MASTER, isZip: true }) };
  const db = fakeTxDb({ pt_empList: EMP });
  await assert.rejects(issueJobWork('m@x.com', issueIn(), deps(db, undefined, zip)), /zipper and ruffle stock cannot be checked/);
  const short = { ...zip, materials: async () => ({ error: 'Cannot issue 5 zipper(s) — "30" has 2 in stock.', writes: [] }) };
  await assert.rejects(issueJobWork('m@x.com', issueIn(), deps(db, undefined, short)), /has 2 in stock/);
  assert.equal(db.writes(), 0);
  const ok = { ...zip, materials: async (_s: any, e: any) => ({ writes: [{ p: 'pt_accLedger/acc_auto_' + e.id, v: { qty: 5 } }] }) };
  const a = await issueJobWork('m@x.com', issueIn(), deps(db, undefined, ok));
  assert.deepEqual([a.id in {}, 'pt_baseData/' + a.id in db.store, 'pt_accLedger/acc_auto_' + a.id in db.store], [false, true, true]);
});
