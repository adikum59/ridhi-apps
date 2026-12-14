import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveEmployee, savePayRate, setAdvance, NO_HR, NO_PAY, NO_DELETE } from '../src/erp/actions/hr-lists.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const deps = (db: ReturnType<typeof fakeTxDb>, perms: any = { tabs: ['hr'] }) => ({ tx: db.tx as any, perms: async () => perms, now: () => NOW });
const rid = 'req-12345678';
const EMP = [['Company Contractor', 'Asha', 'Stitching', '111'], ['External Contractor', 'Ravi', 'Cutting', ''], ['Company Contractor', 'Asha', 'Press', '']];

test('employee add: a new row at the END (the list is positional), trimmed; same name in another department is fine, in the same one is not', async () => {
  const db = fakeTxDb({ pt_empList: EMP });
  const out = await saveEmployee('h@x.com', { requestId: rid, op: 'add', name: ' Meera ', type: 'Company Contractor', dept: 'Stitching', phone: ' 99 ' }, deps(db));
  assert.equal(out.count, 4);
  assert.deepEqual(db.store.pt_empList[3], ['Company Contractor', 'Meera', 'Stitching', '99']);
  assert.deepEqual(db.store.pt_empList.slice(0, 3), EMP);
  await saveEmployee('h@x.com', { requestId: rid, op: 'add', name: 'Ravi', type: 'External Contractor', dept: 'Press' }, deps(db));
  await assert.rejects(saveEmployee('h@x.com', { requestId: rid, op: 'add', name: 'asha', type: 'Company Contractor', dept: 'stitching' }, deps(db)), /already listed under stitching/);
});

test('employee edit: found by who they are, kept in place; renaming onto another person is refused', async () => {
  const db = fakeTxDb({ pt_empList: EMP });
  await saveEmployee('h@x.com', { requestId: rid, op: 'edit', was: { name: 'ravi', dept: 'cutting' }, name: 'Ravi K', type: 'External Contractor', dept: 'Cutting', phone: '5' }, deps(db));
  assert.deepEqual(db.store.pt_empList[1], ['External Contractor', 'Ravi K', 'Cutting', '5']);
  await assert.rejects(saveEmployee('h@x.com', { requestId: rid, op: 'edit', was: { name: 'Asha', dept: 'Press' }, name: 'Asha', type: 'x', dept: 'Stitching' }, deps(db)), /already listed under Stitching/);
  await assert.rejects(saveEmployee('h@x.com', { requestId: rid, op: 'edit', was: { name: 'Nobody', dept: 'Press' }, name: 'N', type: 'x', dept: 'Press' }, deps(db)), /no longer in the list/);
});

test('employee delete: admin or "Can add and delete employees" only; refused while their work names them', async () => {
  const db = fakeTxDb({ pt_empList: EMP, 'pt_baseData/b1': { empName: 'Ravi' }, 'pt_extraHours/e1': { empName: 'ravi' }, 'pt_qcIssuance/q1': { employee: 'Ravi' } });
  await assert.rejects(saveEmployee('h@x.com', { requestId: rid, op: 'delete', was: { name: 'Asha', dept: 'Press' } }, deps(db)), new RegExp(NO_DELETE.slice(0, 20)));
  await assert.rejects(saveEmployee('a@x.com', { requestId: rid, op: 'delete', was: { name: 'Ravi', dept: 'Cutting' } }, deps(db, { admin: true })), /named in 1 Job Work Register row\(s\), 1 extra-hours entry and 1 QC alteration\(s\)/);
  assert.equal(db.writes(), 0);
  const out = await saveEmployee('k@x.com', { requestId: rid, op: 'delete', was: { name: 'Asha', dept: 'Press' } }, deps(db, { empEdit: true }));
  assert.deepEqual([out.count, db.store.pt_empList.map((e: any) => e[2])], [2, ['Stitching', 'Cutting']]);
});

test('employee rights: add and edit need the HR screen, empEdit or admin; never a vendor', async () => {
  const db = fakeTxDb({ pt_empList: EMP });
  const add = { requestId: rid, op: 'add' as const, name: 'Z', type: 'T', dept: 'D' };
  for (const bad of [{ tabs: ['qc'] }, {}, { vendor: true, tabs: ['hr'] }, { vendor: true, admin: true }, null]) await assert.rejects(saveEmployee('h@x.com', add, deps(db, bad)), new RegExp(NO_HR.slice(0, 20)));
  assert.equal(db.writes(), 0);
});

test('employee: two changes one after the other both stand (nothing overwritten); a change in between saves nothing', async () => {
  const db = fakeTxDb({ pt_empList: EMP });
  await saveEmployee('h@x.com', { requestId: rid, op: 'add', name: 'A1', type: 'T', dept: 'D' }, deps(db));
  await saveEmployee('h@x.com', { requestId: rid, op: 'add', name: 'A2', type: 'T', dept: 'D' }, deps(db));
  assert.deepEqual(db.store.pt_empList.slice(3).map((e: any) => e[1]), ['A1', 'A2']);
  const raced = fakeTxDb({ pt_empList: EMP }, { casChanged: true });
  await assert.rejects(saveEmployee('h@x.com', { requestId: rid, op: 'add', name: 'B', type: 'T', dept: 'D' }, deps(raced)), /changed by someone else/);
});

const RATES = [['Bedsheet', 'Fitted', 'K', 'Company Contractor', 8, 'NA'], ['Bedsheet', 'Flat', 'K', 'Company Contractor', 6, '5%']];
test('pay rate add / edit / delete: the page\'s record shape and checks, admin only', async () => {
  const db = fakeTxDb({ pt_rateList: RATES });
  const adm = { admin: true };
  await savePayRate('a@x.com', { requestId: rid, op: 'add', at: 'Pillow', sub: 'Cover', size: 'S', for: 'External Contractor', rate: '2.5', comm: '' }, deps(db, adm));
  assert.deepEqual(db.store.pt_rateList[2], ['Pillow', 'Cover', 'S', 'External Contractor', 2.5, 'NA']);
  await assert.rejects(savePayRate('a@x.com', { requestId: rid, op: 'add', at: 'bedsheet', sub: 'FITTED', size: 'k', for: 'Company Contractor', rate: 9 }, deps(db, adm)), /A rate already exists for bedsheet \/ FITTED \/ k/);
  await assert.rejects(savePayRate('a@x.com', { requestId: rid, op: 'add', at: 'X', sub: 'Y', size: 'Z', for: 'Company Contractor', rate: 0 }, deps(db, adm)), /more than zero/);
  await assert.rejects(savePayRate('a@x.com', { requestId: rid, op: 'add', at: 'X', sub: 'Y', size: 'Z', for: 'Somebody', rate: 3 }, deps(db, adm)), /Company Contractor or External/);
  await savePayRate('a@x.com', { requestId: rid, op: 'edit', was: { at: 'Bedsheet', sub: 'Flat', size: 'K', for: 'Company Contractor' }, at: 'Bedsheet', sub: 'Flat', size: 'K', for: 'Company Contractor', rate: 7, comm: '4%' }, deps(db, adm));
  assert.deepEqual(db.store.pt_rateList[1], ['Bedsheet', 'Flat', 'K', 'Company Contractor', 7, '4%']);
  await savePayRate('a@x.com', { requestId: rid, op: 'delete', was: { at: 'Bedsheet', sub: 'Fitted', size: 'K', for: 'Company Contractor' } }, deps(db, adm));
  assert.deepEqual(db.store.pt_rateList.map((r: any) => r[1]), ['Flat', 'Cover']);
  await assert.rejects(savePayRate('a@x.com', { requestId: rid, op: 'delete', was: { at: 'No', sub: 'No', size: 'No', for: 'Company Contractor' } }, deps(db, adm)), /no longer in the list/);
});

test('pay rate: not for the HR screen alone, not for a vendor', async () => {
  const db = fakeTxDb({ pt_rateList: RATES });
  for (const bad of [{ tabs: ['hr'] }, { empEdit: true }, { vendor: true, admin: true }, null]) await assert.rejects(savePayRate('h@x.com', { requestId: rid, op: 'delete', was: { at: 'Bedsheet', sub: 'Flat', size: 'K', for: 'Company Contractor' } }, deps(db, bad)), new RegExp(NO_PAY));
  assert.equal(db.writes(), 0);
});

test('advance: one row per person per month — the old goes, zero removes, the list empties to null', async () => {
  const db = fakeTxDb({ pt_advances: [{ id: 'adv_old', empName: 'Asha', ym: '2026-11', amount: 100 }, { id: 'adv_b', empName: 'Ravi', ym: '2026-12', amount: 50 }] });
  const adm = { admin: true };
  const a = await setAdvance('a@x.com', { requestId: rid, name: 'asha', ym: '2026-12', amount: '250.5', remarks: ' x ' }, deps(db, adm));
  assert.equal(a.replaced, false);
  assert.deepEqual(db.store.pt_advances.map((r: any) => [r.empName, r.ym, r.amount]), [['Asha', '2026-11', 100], ['Ravi', '2026-12', 50], ['asha', '2026-12', 250.5]]);
  const again = await setAdvance('a@x.com', { requestId: 'req-87654321', name: 'ASHA', ym: '2026-12', amount: 300 }, deps(db, adm));
  assert.deepEqual([again.replaced, db.store.pt_advances.filter((r: any) => r.empName.toLowerCase() === 'asha' && r.ym === '2026-12').length], [true, 1]);
  await setAdvance('a@x.com', { requestId: 'req-00000001', name: 'Asha', ym: '2026-12', amount: 0 }, deps(db, adm));
  await setAdvance('a@x.com', { requestId: 'req-00000002', name: 'Asha', ym: '2026-11', amount: 0 }, deps(db, adm));
  await setAdvance('a@x.com', { requestId: 'req-00000003', name: 'Ravi', ym: '2026-12', amount: 0 }, deps(db, adm));
  assert.equal('pt_advances' in db.store, false);
});

test('advance: admin only; refusals in the page\'s words', async () => {
  const db = fakeTxDb({});
  await assert.rejects(setAdvance('h@x.com', { requestId: rid, name: 'A', ym: '2026-12', amount: 5 }, deps(db)), new RegExp(NO_PAY));
  await assert.rejects(setAdvance('a@x.com', { requestId: rid, name: 'A', ym: '2026-12', amount: -1 }, deps(db, { admin: true })), /cannot be negative/);
  await assert.rejects(setAdvance('a@x.com', { requestId: rid, name: 'A', ym: '2026-13', amount: 1 }, deps(db, { admin: true })), /month is wrong/);
  assert.equal(db.writes(), 0);
});
