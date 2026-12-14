import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markAttendance, attId, attNameKey, ATT_NO_MARK } from '../src/erp/actions/mark-attendance.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const deps = (db: ReturnType<typeof fakeTxDb>, perms: any = { attendMark: true }) => ({ tx: db.tx as any, perms: async () => perms, now: () => NOW });
const EMP = { pt_empList: [['Company Contractor', 'Rinku Koli', 'Stitching', '1'], ['External Contractor', 'Ravi', 'Cutting', '']] };
const rid = 'req-12345678';
const ID = '2026-12-09__RINKU_KOLI';

test('the key is the page\'s: day__NAME with anything odd turned to an underscore', () => {
  assert.equal(attNameKey(' Rinku  Koli '), 'RINKU_KOLI');
  assert.equal(attId('2026-12-09', 'rinku.koli'), ID);
});

test('punch in then out: the person is taken from the employee list, the stamps are the server\'s', async () => {
  const db = fakeTxDb(EMP);
  const a = await markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'rinku koli', punch: 'in', inAt: '09:05' }, deps(db));
  assert.deepEqual([a.row.empName, a.row.empType, a.row.dept, a.row.status, a.row.inAt, a.row.markedBy, a.row.updatedAt], ['Rinku Koli', 'Company Contractor', 'Stitching', 'P', '09:05', 'm@x.com', '2026-12-09T06:00:00.000Z']);
  const b = await markAttendance('n@x.com', { requestId: 'req-87654321', day: '2026-12-09', name: 'Rinku Koli', punch: 'out', outAt: '18:00' }, deps(db));
  assert.deepEqual([b.row.inAt, b.row.outAt, b.row.markedBy, b.row.updatedBy], ['09:05', '18:00', 'm@x.com', 'n@x.com']);
});

test('punch refusals: second in, out before in, second out', async () => {
  const db = fakeTxDb(EMP);
  await assert.rejects(markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'Ravi', punch: 'out', outAt: '18:00' }, deps(db)), /has not been punched in yet/);
  await markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'Ravi', punch: 'in', inAt: '09:00' }, deps(db));
  await assert.rejects(markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'Ravi', punch: 'in', inAt: '09:30' }, deps(db)), /already punched in at 09:00/);
  await markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'Ravi', punch: 'out', outAt: '17:00' }, deps(db));
  await assert.rejects(markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'Ravi', punch: 'out', outAt: '18:00' }, deps(db)), /already punched out at 17:00/);
});

test('typed times: out needs an in, out must be after in; absent clears both times; present again keeps them empty', async () => {
  const db = fakeTxDb(EMP);
  await assert.rejects(markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'Ravi', outAt: '17:00' }, deps(db)), /Punch in first/);
  await assert.rejects(markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'Ravi', inAt: '10:00', outAt: '10:00' }, deps(db)), /after the in time/);
  await markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'Ravi', inAt: '09:00', outAt: '17:30', remarks: ' late bus ' }, deps(db));
  assert.equal(db.store['pt_attend/2026-12-09__RAVI'].remarks, 'late bus');
  const ab = await markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'Ravi', status: 'A' }, deps(db));
  assert.deepEqual([ab.row.status, ab.row.inAt, ab.row.outAt], ['A', '', '']);
  const back = await markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'Ravi', status: 'P' }, deps(db));
  assert.deepEqual([back.row.status, back.row.inAt], ['P', '']);
});

test('rights: admin or "Can mark attendance"; never a vendor; the person must be on the list; bad input in plain words', async () => {
  const db = fakeTxDb(EMP);
  const ok = { requestId: rid, day: '2026-12-09', name: 'Ravi', punch: 'in' as const, inAt: '09:00' };
  for (const bad of [{ tabs: ['hr'] }, {}, { vendor: true, attendMark: true }, { vendor: true, admin: true }, null]) await assert.rejects(markAttendance('h@x.com', ok, deps(db, bad)), new RegExp(ATT_NO_MARK.slice(0, 25)));
  await assert.rejects(markAttendance('m@x.com', { ...ok, name: 'Nobody' }, deps(db)), /not on the employee list/);
  await assert.rejects(markAttendance('m@x.com', { ...ok, day: '09-12-2026' }, deps(db)), /Pick the day/);
  await assert.rejects(markAttendance('m@x.com', { ...ok, inAt: '9am' }, deps(db)), /time is wrong/);
  assert.equal(db.writes(), 0);
  await markAttendance('a@x.com', ok, deps(db, { admin: true }));
  assert.equal(db.writes(), 1);
});

test('a change in between saves nothing', async () => {
  const raced = fakeTxDb(EMP, { casChanged: true });
  await assert.rejects(markAttendance('m@x.com', { requestId: rid, day: '2026-12-09', name: 'Ravi', punch: 'in', inAt: '09:00' }, deps(raced)), /changed by someone else/);
  assert.equal(raced.writes(), 0);
});
