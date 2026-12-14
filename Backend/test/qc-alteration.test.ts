import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qcAlteration, checkQca, QCA_NO_ISSUE, QCA_NO_EDIT, QCA_NO_DELETE } from '../src/erp/actions/qc-alteration.ts';
import { requestKey } from '../src/erp/actions/tx-kit.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');           // 11:30 in India
const ME = 'qc@x.com';
const START = () => ({
  // QC flagged 4 pieces for alteration on CUSH-RED-S (one check, 1 rejected with its reason); 20 received on Job Work, 10 checked
  'pt_qcChecks/qc_a': { id: 'qc_a', sku: 'CUSH-RED-S', checked: 10, ok: 5, forAlteration: 4, rejected: 1, rejWhy: 'Stain', checkedBy: 'Anil', brand: 'Ridhi',
    articleType: 'Cushion', subtype: 'Sq', color: 'Red', size: 'S', date: '01/12/2026, 10:20', orderNo: 'AMZ-1' },
  'pt_qcChecks/qc_old': { id: 'qc_old', sku: 'CUSH-RED-S', checked: 0, ok: 0, forAlteration: 0, rejected: 0, dept: 'spotting', date: '01/12/2026, 10:30' },
  'pt_qcChecks/qc_other': { id: 'qc_other', sku: 'OTHER-1', checked: 5, ok: 5, forAlteration: 0, rejected: 0, date: '01/12/2026, 10:30' },
  'pt_baseData/b1': { id: 'b1', sku: 'CUSH-RED-S', receivedPieces: 20, orderNo: 'AMZ-1' },
});
const deps = (db: any, perms: any = { prodEdit: true }, more: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, ...more });
const X = (op: string, o: any = {}) => ({ requestId: 'req-12345678', op: op as any, ...o });
const ISS = (o: any = {}) => X('issue', { sku: 'cush-red-s', employmentType: 'Karigar', employee: 'Pradeep', pieces: 3, ...o });
const withIssue = (extra: any = {}) => ({ ...START(), 'pt_qcIssuance/qci_1': { id: 'qci_1', sku: 'CUSH-RED-S', employee: 'Pradeep', employmentType: 'Karigar', pieces: 3,
  articleType: 'Cushion', subtype: 'Sq', color: 'Red', size: 'S', brand: 'Ridhi', date: '05/12/2026, 09:15', addedBy: 'a@x.com', ...extra } });

test('input words', () => {
  assert.match(checkQca({ requestId: 'short', op: 'issue' }), /no id/);
  assert.match(checkQca(X('zap')), /issue, edit, delete or receive/);
  assert.match(checkQca(X('edit', { id: 'qci_1' })), /alteration issue or a QC check/);
  assert.match(checkQca(X('edit', { target: 'issue', id: 'a/b' })), /Which entry/);
  assert.match(checkQca(X('receive')), /what is coming back/);
  assert.match(checkQca(X('issue', { date: '9-12-2026' })), /date must look like/);
  assert.equal(checkQca(ISS()), '');
});

test('issue: writes the page record, under the request id, and a repeat writes nothing twice', async () => {
  const db = fakeTxDb(START());
  const r = await qcAlteration(ME, ISS(), deps(db));
  const id = 'qci_' + requestKey(ME, 'qc-alteration', 'req-12345678');
  assert.equal(r.ok, true); assert.equal(r.repeat, false); assert.equal(r.id, id); assert.equal(r.left, 1);
  assert.deepEqual(db.store['pt_qcIssuance/' + id], { id, date: '09/12/2026, 11:30', employee: 'Pradeep', employmentType: 'Karigar', brand: 'Ridhi', articleType: 'Cushion',
    subtype: 'Sq', color: 'Red', size: 'S', sku: 'CUSH-RED-S', pieces: 3, remarks: '', addedBy: ME, addedAt: new Date(NOW).toISOString() });
  const w = db.writes();
  const again = await qcAlteration(ME, ISS(), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
  // a different request is a new issue, and now only 1 is left
  await assert.rejects(qcAlteration(ME, ISS({ requestId: 'req-87654321', pieces: 2 }), deps(db)), /Only 1 piece\(s\) available to issue for CUSH-RED-S — identified 4, already issued 3/);
});

test('issue: refused in words, nothing written', async () => {
  const db = fakeTxDb(START()), w = () => db.writes();
  const no = (o: any, re: RegExp, more: any = {}) => assert.rejects(qcAlteration(ME, ISS(o), deps(db, { prodEdit: true }, more)), re);
  await no({ employmentType: '' }, /employment type/);
  await no({ employee: ' ' }, /Select the employee/);
  await no({ sku: '' }, /QC-flagged article/);
  await no({ pieces: '' }, /type a number/);
  await no({ pieces: 0 }, /more than 0/);
  await no({ pieces: -2 }, /below 0/);
  await no({ pieces: 2.5 }, /whole pieces/);
  await no({ pieces: 'abc' }, /not a number/);
  await no({ pieces: 5 }, /Only 4 piece\(s\)/);
  await no({ sku: 'OTHER-1' }, /Nothing has been flagged for alteration on OTHER-1/);
  await no({}, /"Pradeep" is not on the Karigar list/, { employeeOf: async () => null });
  assert.equal(w(), 0);
  // the list's own spelling wins
  const r = await qcAlteration(ME, ISS(), deps(db, { prodEdit: true }, { employeeOf: async () => 'PRADEEP K' }));
  assert.equal(r.employee, 'PRADEEP K');
});

test('rights: issue = admin / prodEdit / tab qcalt; edit + receive = admin / prodEdit; delete = admin; never a vendor', async () => {
  const db = fakeTxDb(withIssue());
  for (const p of [null, {}, { vendor: true, admin: true }, { tabs: ['qc'] }]) await assert.rejects(qcAlteration(ME, ISS(), deps(db, p)), new RegExp(QCA_NO_ISSUE.slice(0, 30)));
  assert.equal((await qcAlteration(ME, ISS({ pieces: 1 }), deps(db, { tabs: ['qcalt'] }))).ok, true);
  const edit = X('edit', { target: 'issue', id: 'qci_1', employee: 'Pradeep', pieces: 3 });
  for (const p of [null, {}, { tabs: ['qcalt', 'qcret'] }, { vendor: true, prodEdit: true }]) await assert.rejects(qcAlteration(ME, edit, deps(db, p)), new RegExp(QCA_NO_EDIT.slice(0, 30)));
  await assert.rejects(qcAlteration(ME, X('receive', { issuanceId: 'qci_1', receivedBy: 'A', received: 1 }), deps(db, { tabs: ['qcret'] })), new RegExp(QCA_NO_EDIT.slice(0, 30)));
  await assert.rejects(qcAlteration(ME, X('delete', { target: 'issue', id: 'qci_1' }), deps(db, { prodEdit: true })), new RegExp(QCA_NO_DELETE));
  await assert.rejects(qcAlteration(ME, X('edit', { ...edit, date: '2026-12-01' }), deps(db, { prodEdit: true })), /Only an admin can change the date/);
});

test('edit an issue: inside flagged minus issued elsewhere, never below what is back; the date keeps its time', async () => {
  const db = fakeTxDb(withIssue());
  const E = (o: any = {}) => X('edit', { target: 'issue', id: 'qci_1', employee: 'Pradeep', pieces: 3, remarks: '', ...o });
  const r = await qcAlteration(ME, E({ pieces: 4, employee: ' Mohan ', remarks: ' redo seam ' }), deps(db));
  assert.equal(r.pieces, 4);
  const row = db.store['pt_qcIssuance/qci_1'];
  assert.equal(row.pieces, 4); assert.equal(row.employee, 'Mohan'); assert.equal(row.remarks, 'redo seam'); assert.equal(row.editedBy, ME);
  assert.equal(row.date, '05/12/2026, 09:15'); assert.equal(row.addedBy, 'a@x.com');      // untouched fields kept
  await assert.rejects(qcAlteration(ME, E({ pieces: 5 }), deps(db)), /Only 4 piece\(s\) available to issue for CUSH-RED-S — identified 4, already issued elsewhere 0/);
  await assert.rejects(qcAlteration(ME, E({ employee: ' ' }), deps(db)), /Enter the employee/);
  await assert.rejects(qcAlteration(ME, E({ pieces: 1.5 }), deps(db)), /whole pieces/);
  const a = await qcAlteration(ME, E({ date: '2026-12-01' }), deps(db, { admin: true }));
  assert.equal(a.ok, true); assert.equal(db.store['pt_qcIssuance/qci_1'].date, '01/12/2026, 09:15');
  await assert.rejects(qcAlteration(ME, X('edit', { target: 'issue', id: 'nope_1', pieces: 1, employee: 'A' }), deps(db)), /not on the list any more/);
  // pieces already back
  const db2 = fakeTxDb({ ...withIssue(), 'pt_qcReturns/qcr_1': { id: 'qcr_1', issuanceId: 'qci_1', received: 2, sku: 'CUSH-RED-S' } });
  await assert.rejects(qcAlteration(ME, E({ pieces: 1 }), deps(db2)), /2 piece\(s\) have already come back/);
  assert.equal((await qcAlteration(ME, E({ pieces: 2 }), deps(db2))).ok, true);
});

test('delete an issue: admin only, safe to press twice, refused once pieces came back', async () => {
  const db = fakeTxDb(withIssue());
  const D = X('delete', { target: 'issue', id: 'qci_1' });
  const r = await qcAlteration(ME, D, deps(db, { admin: true }));
  assert.equal(r.removed, 1); assert.equal(db.store['pt_qcIssuance/qci_1'], undefined);
  const again = await qcAlteration(ME, D, deps(db, { admin: true }));
  assert.equal(again.repeat, true); assert.equal(again.removed, 0);
  const db2 = fakeTxDb({ ...withIssue(), 'pt_qcReturns/qcr_1': { id: 'qcr_1', issuanceId: 'qci_1', received: 1 } });
  await assert.rejects(qcAlteration(ME, D, deps(db2, { admin: true })), /1 piece\(s\) have already come back/);
  assert.ok(db2.store['pt_qcIssuance/qci_1']);
});

test('edit a QC check: the page ceilings, the reason, spotting rows and scrap rows refused', async () => {
  const db = fakeTxDb(START());
  const E = (o: any = {}) => X('edit', { target: 'check', id: 'qc_a', checkedBy: 'Anil', checked: 10, forAlteration: 4, rejected: 1, rejWhy: 'Stain', remarks: '', ...o });
  const r = await qcAlteration(ME, E({ checked: 20, forAlteration: 6, rejected: 2, remarks: 'recount' }), deps(db));     // 20 received - 10 checked + its own 10
  assert.equal(r.checked, 20);
  const row = db.store['pt_qcChecks/qc_a'];
  assert.equal(row.checked, 20); assert.equal(row.ok, 12); assert.equal(row.forAlteration, 6); assert.equal(row.rejected, 2); assert.equal(row.rejWhy, 'Stain');
  assert.equal(row.orderNo, 'AMZ-1'); assert.equal(row.date, '01/12/2026, 10:20'); assert.equal(row.editedBy, ME);
  await assert.rejects(qcAlteration(ME, E({ checked: 21 }), deps(db)), /Only 20 piece\(s\) available to check for CUSH-RED-S/);
  await assert.rejects(qcAlteration(ME, E({ checked: 0 }), deps(db)), /more than 0/);
  await assert.rejects(qcAlteration(ME, E({ checked: 5, forAlteration: 4, rejected: 2 }), deps(db)), /For alteration \+ rejected \(6\) is more than the 5 checked/);
  await assert.rejects(qcAlteration(ME, E({ rejected: 3, rejWhy: '' }), deps(db)), /Pick why the 3 piece\(s\) were rejected/);
  await assert.rejects(qcAlteration(ME, E({ rejected: 3, rejWhy: 'Other' }), deps(db)), /"Other" needs one/);
  assert.equal((await qcAlteration(ME, E({ rejected: 0, rejWhy: '' }), deps(db))).ok, true);
  assert.equal(db.store['pt_qcChecks/qc_a'].rejWhy, undefined);                  // nothing rejected: no reason kept
  await assert.rejects(qcAlteration(ME, X('edit', { target: 'check', id: 'qc_old', checked: 1 }), deps(db)), /Spotting & touching/);
  const db2 = fakeTxDb({ ...START(), 'pt_qcChecks/qc_s': { id: 'qc_s', sku: 'CUSH-RED-S', altReturnId: 'qcr_1', rejected: 1, checked: 0, forAlteration: 0 } });
  await assert.rejects(qcAlteration(ME, X('edit', { target: 'check', id: 'qc_s', checked: 1 }), deps(db2)), /scrapped when they came back/);
  // an old rejection (no reason) may stay, but may not grow or be given a reason
  const db3 = fakeTxDb({ ...START(), 'pt_qcChecks/qc_a': { ...START()['pt_qcChecks/qc_a'], rejWhy: undefined } });
  assert.equal((await qcAlteration(ME, E({ rejWhy: '' }), deps(db3))).ok, true);
  await assert.rejects(qcAlteration(ME, E({ rejected: 2, rejWhy: 'Stain' }), deps(db3)), /recorded before a reason was asked/);
});

test('edit / delete a check cannot leave issued pieces standing on nothing', async () => {
  const db = fakeTxDb(withIssue());
  const E = (o: any = {}) => X('edit', { target: 'check', id: 'qc_a', checkedBy: 'Anil', checked: 10, forAlteration: 4, rejected: 1, rejWhy: 'Stain', ...o });
  await assert.rejects(qcAlteration(ME, E({ forAlteration: 2 }), deps(db)), /3 piece\(s\) of CUSH-RED-S have already been issued for alteration — for-alteration cannot drop to 2/);
  assert.equal((await qcAlteration(ME, E({ forAlteration: 3 }), deps(db))).ok, true);
  await assert.rejects(qcAlteration(ME, X('delete', { target: 'check', id: 'qc_a' }), deps(db, { admin: true })), /would leave that standing on nothing/);
  assert.ok(db.store['pt_qcChecks/qc_a']);
  const free = fakeTxDb(START());
  const d = await qcAlteration(ME, X('delete', { target: 'check', id: 'qc_a' }), deps(free, { admin: true }));
  assert.equal(d.removed, 1); assert.equal(free.store['pt_qcChecks/qc_a'], undefined);
});

test('receive back: against one issue, mended + still wrong = back, scrap with its reason, all or none, repeat safe', async () => {
  const db = fakeTxDb(withIssue());
  const R = (o: any = {}) => X('receive', { issuanceId: 'qci_1', receivedBy: 'Anil', received: 2, reworkedOk: 1, stillRejected: 1, rejWhy: 'Stitching fault', ...o });
  const dp = deps(db, { prodEdit: true }, { scrapOrderOf: async (_s: any, sku: string) => (sku === 'CUSH-RED-S' ? 'amz-1' : '') });
  const r = await qcAlteration(ME, R(), dp);
  const id = 'qcr_' + requestKey(ME, 'qc-alteration', 'req-12345678');
  assert.equal(r.id, id); assert.equal(r.stillOut, 1); assert.equal(r.scrappedOn, 'AMZ-1');
  assert.deepEqual(db.store['pt_qcReturns/' + id], { id, date: '09/12/2026, 11:30', issuanceId: 'qci_1', receivedBy: 'Anil', employee: 'Pradeep', employmentType: 'Karigar', brand: 'Ridhi',
    articleType: 'Cushion', subtype: 'Sq', color: 'Red', size: 'S', sku: 'CUSH-RED-S', received: 2, reworkedOk: 1, stillRejected: 1, remarks: '', addedBy: ME, addedAt: new Date(NOW).toISOString() });
  const scrap = db.store['pt_qcChecks/qc_' + id];
  assert.equal(scrap.checked, 0); assert.equal(scrap.ok, 0); assert.equal(scrap.forAlteration, 0); assert.equal(scrap.rejected, 1); assert.equal(scrap.orderNo, 'AMZ-1');
  assert.equal(scrap.altReturnId, id); assert.equal(scrap.from, 'alteration'); assert.equal(scrap.rejWhy, 'Stitching fault'); assert.equal(scrap.checkedBy, 'Anil');
  const w = db.writes();
  assert.equal((await qcAlteration(ME, R(), dp)).repeat, true); assert.equal(db.writes(), w);
  // 1 still out: more is refused, and a different request id is a new return
  await assert.rejects(qcAlteration(ME, R({ requestId: 'req-22222222', received: 2, reworkedOk: 2, stillRejected: 0 }), dp), /Only 1 piece\(s\) are still out with Pradeep/);
  assert.equal((await qcAlteration(ME, R({ requestId: 'req-22222222', received: 1, reworkedOk: 1, stillRejected: 0 }), dp)).stillOut, 0);
  await assert.rejects(qcAlteration(ME, R({ requestId: 'req-33333333', received: 1 }), dp), /Only 0 piece\(s\) are still out/);
});

test('receive back: refused in words, nothing written', async () => {
  const db = fakeTxDb(withIssue());
  const R = (o: any = {}) => X('receive', { issuanceId: 'qci_1', receivedBy: 'Anil', received: 2, reworkedOk: 2, stillRejected: 0, ...o });
  const dp = deps(db, { prodEdit: true }, { scrapOrderOf: async () => 'AMZ-1' });
  const no = (o: any, re: RegExp, d2: any = dp) => assert.rejects(qcAlteration(ME, R(o), d2), re);
  await no({ issuanceId: 'qci_zzz' }, /not on the list any more/);
  await no({ receivedBy: ' ' }, /who received them/);
  await no({ received: 0 }, /more than 0/);
  await no({ received: 1.5 }, /whole pieces/);
  await no({ reworkedOk: -1 }, /below 0/);
  await no({ received: 4, reworkedOk: 4 }, /Only 3 piece\(s\) are still out/);
  await no({ reworkedOk: 1, stillRejected: 0 }, /Mended \+ still wrong \(1\) must equal what came back \(2\)/);
  await no({ reworkedOk: 1, stillRejected: 1 }, /Pick why the 1 piece\(s\) were rejected/);
  await no({ reworkedOk: 1, stillRejected: 1, rejWhy: 'Other' }, /"Other" needs one/);
  await no({ reworkedOk: 1, stillRejected: 1, rejWhy: 'Stain' }, /cannot be worked out on this server yet/, deps(db));
  assert.equal(db.writes(), 0);
  // nothing said about the split: allowed (as the page does), no scrap
  const r = await qcAlteration(ME, R({ reworkedOk: '', stillRejected: '' }), deps(db));
  assert.equal(r.scrappedOn, ''); assert.equal(Object.keys(db.store).filter(k => k.startsWith('pt_qcChecks/qc_qcr')).length, 0);
  // still wrong, but no order of the SKU is unfinished: the return is kept, nothing is scrapped
  const r2 = await qcAlteration(ME, R({ requestId: 'req-44444444', received: 1, reworkedOk: 0, stillRejected: 1, rejWhy: 'Stain' }), deps(db, { prodEdit: true }, { scrapOrderOf: async () => '' }));
  assert.equal(r2.scrappedOn, ''); assert.equal(r2.stillWrong, 1);
});

test('a failure inside the work commits nothing', async () => {
  const db = fakeTxDb(START());
  const dp = deps(db, { prodEdit: true }, { employeeOf: async () => { throw new Error('employee list unreadable'); } });
  await assert.rejects(qcAlteration(ME, ISS(), dp), /employee list unreadable/);
  assert.equal(db.writes(), 0);
});
