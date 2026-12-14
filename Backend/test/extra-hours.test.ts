import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logExtraHours, editExtraHours, authoriseExtraHours, ehHours, checkLogInput, NO_HR, NO_AUTH } from '../src/erp/actions/extra-hours.ts';

/** A fake database inside one transaction: rt_get (a record, or a record's children), rt_cas, rt_save, the lock. null = delete. */
function fakeDb(start: Record<string, any>, o: { casChanged?: boolean } = {}) {
  const store: Record<string, any> = JSON.parse(JSON.stringify(start));
  let commits = 0, writes = 0;
  const tx = async <T>(work: (sql: any) => Promise<T>, _email: string) => {
    const pending: Record<string, any> = {};
    const has = (p: string) => p in pending || p in store;
    const read = (p: string) => (p in pending ? pending[p] : store[p] ?? null);
    const kids = (p: string) => {
      const out: Record<string, any> = {};
      for (const k of new Set([...Object.keys(store), ...Object.keys(pending)])) if (k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')) { const v = read(k); if (v != null) out[k.slice(p.length + 1)] = v; }
      return Object.keys(out).length ? out : null;
    };
    const sql = { query: async (t: string, p: any[]) => {
      if (t.includes('rt_get')) return [{ v: JSON.parse(JSON.stringify(has(p[0]) ? read(p[0]) : kids(p[0]))) }];
      if (t.includes('rt_cas')) {
        if (o.casChanged) return [{ r: 'changed' }];
        if (JSON.stringify(read(p[0])) !== p[1]) return [{ r: 'changed' }];
        pending[p[0]] = JSON.parse(p[2]); writes++; return [{ r: '' }];
      }
      if (t.includes('rt_save')) { for (const c of JSON.parse(p[0])) { pending[c.p] = c.v; writes++; } return [{}]; }
      if (t.includes('advisory')) return [{}];
      throw new Error('unexpected ' + t);
    } };
    const out = await work(sql);
    for (const [k, v] of Object.entries(pending)) { if (v == null) delete store[k]; else store[k] = v; }
    commits++;
    return out;
  };
  return { tx, store, commits: () => commits, writes: () => writes };
}
const NOW = Date.parse('2026-12-08T06:00:00Z');
const deps = (db: ReturnType<typeof fakeDb>, perms: any = { tabs: ['hr'] }) => ({ tx: db.tx as any, perms: async () => perms, now: () => NOW });
const EMP = { pt_empList: [[1, 'Asha', 'Stitching'], [2, 'Ravi', 'Cutting'], [3, 'Asha', 'Press']] };
const log = { requestId: 'req-12345678', date: '2026-12-02', dept: 'Stitching', name: 'asha', from: '18:00', to: '20:30', remarks: ' late order ' };
const row = (id: string, o: any = {}) => ({ id, date: '2026-12-01', empName: 'Ravi', department: 'Cutting', hours: 2, fromTime: '18:00', toTime: '20:00', remarks: '', status: 'pending',
  enteredBy: 'h@x.com', enteredByName: 'h@x.com', enteredAt: 't', authorizedBy: '', authorizedByName: '', authorizedAt: '', ...o });

test('the hours sum is the page\'s: past midnight counts, two decimals', () => {
  assert.equal(ehHours('18:00', '20:30'), 2.5);
  assert.equal(ehHours('22:00', '01:00'), 3);
  assert.equal(ehHours('9:00', 'x'), null);
  assert.match(checkLogInput({ ...log, from: '18:00', to: '' }), /HH:MM/);
});

test('log: the entry is the page\'s shape, found by name AND department, pending, with the server\'s own id', async () => {
  const db = fakeDb(EMP);
  const out = await logExtraHours('h@x.com', log, deps(db));
  const r = db.store['pt_extraHours/' + out.id];
  assert.match(out.id, /^eh_/);
  assert.deepEqual([r.empName, r.department, r.hours, r.status, r.fromTime, r.remarks, r.enteredBy, r.authorizedBy], ['Asha', 'Stitching', 2.5, 'pending', '18:00', 'late order', 'h@x.com', '']);
});

test('log: the same request twice writes once', async () => {
  const db = fakeDb(EMP);
  const a = await logExtraHours('h@x.com', log, deps(db));
  const b = await logExtraHours('h@x.com', log, deps(db));
  assert.deepEqual([a.repeat, b.repeat, b.id === a.id, db.writes()], [false, true, true, 1]);
});

test('log: refusals in the page\'s words (unknown person, wrong department, second entry that day, frozen month)', async () => {
  const db = fakeDb({ ...EMP, 'pt_extraHours/eh_old1': row('eh_old1', { date: '2026-12-02', empName: 'Asha' }), 'pt_ehFreezes/2026-11': true });
  await assert.rejects(logExtraHours('h@x.com', { ...log, requestId: 'req-aaaaaaa1', name: 'Zed' }, deps(db)), /not in the employee list/);
  await assert.rejects(logExtraHours('h@x.com', { ...log, requestId: 'req-aaaaaaa2', name: 'Ravi' }, deps(db)), /not listed under Stitching/);
  await assert.rejects(logExtraHours('h@x.com', { ...log, requestId: 'req-aaaaaaa3' }, deps(db)), /already has an entry on 2026-12-02/);
  await assert.rejects(logExtraHours('h@x.com', { ...log, requestId: 'req-aaaaaaa4', date: '2026-11-20' }, deps(db)), /2026-11 is frozen/);
  assert.equal(db.writes(), 0);
});

test('log and edit need the Finance & HR screen (or admin); a vendor never', async () => {
  const db = fakeDb(EMP);
  for (const bad of [{ tabs: ['qc'] }, {}, { vendor: true, tabs: ['hr'] }, { vendor: true, admin: true }, null]) await assert.rejects(logExtraHours('h@x.com', log, deps(db, bad)), new RegExp(NO_HR.slice(0, 20)));
  assert.equal(db.writes(), 0);
  await logExtraHours('a@x.com', { ...log, requestId: 'req-bbbbbbb1' }, deps(db, { admin: true }));
  assert.equal(db.writes(), 1);
});

test('edit: a non-admin changing the times of an authorised entry sends it back to pending; the date is not theirs to move', async () => {
  const id = 'eh_auth1';
  const db = fakeDb({ ['pt_extraHours/' + id]: row(id, { status: 'authorized', authorizedBy: 'a@x.com', authorizedByName: 'a@x.com', authorizedAt: 't' }) });
  const out = await editExtraHours('h@x.com', { requestId: 'req-12345678', id, from: '18:00', to: '21:00', remarks: 'x', status: 'authorized', date: '2026-12-09' }, deps(db));
  assert.deepEqual([out.row.status, out.row.hours, out.row.date, out.row.authorizedBy, out.row.editedBy], ['pending', 3, '2026-12-01', '', 'h@x.com']);
});

test('edit: an admin may authorise and move the date; the stamp is theirs', async () => {
  const id = 'eh_adm1';
  const db = fakeDb({ ['pt_extraHours/' + id]: row(id) });
  const out = await editExtraHours('a@x.com', { requestId: 'req-12345678', id, from: '18:00', to: '20:00', status: 'authorized', date: '2026-12-03' }, deps(db, { admin: true }));
  assert.deepEqual([out.row.status, out.row.date, out.row.authorizedBy, out.row.authorizedAt], ['authorized', '2026-12-03', 'a@x.com', '2026-12-08T06:00:00.000Z']);
});

test('edit and delete: a frozen month is refused (old date or new date); a change in between saves nothing', async () => {
  const id = 'eh_fr1';
  const db = fakeDb({ ['pt_extraHours/' + id]: row(id, { date: '2026-11-10' }), 'pt_ehFreezes/2026-11': true, ['pt_extraHours/eh_ok1']: row('eh_ok1') });
  await assert.rejects(editExtraHours('h@x.com', { requestId: 'req-12345678', id, from: '18:00', to: '20:00' }, deps(db)), /2026-11 is frozen/);
  await assert.rejects(editExtraHours('h@x.com', { requestId: 'req-12345678', id, remove: true }, deps(db)), /2026-11 is frozen/);
  await assert.rejects(editExtraHours('a@x.com', { requestId: 'req-12345678', id: 'eh_ok1', from: '18:00', to: '20:00', date: '2026-11-05' }, deps(db, { admin: true })), /frozen/);
  const raced = fakeDb({ ['pt_extraHours/eh_ok1']: row('eh_ok1') }, { casChanged: true });
  await assert.rejects(editExtraHours('h@x.com', { requestId: 'req-12345678', id: 'eh_ok1', from: '18:00', to: '20:00' }, deps(raced)), /changed by someone else/);
  assert.equal(db.writes() + raced.writes(), 0);
});

test('delete removes the entry', async () => {
  const id = 'eh_del1';
  const db = fakeDb({ ['pt_extraHours/' + id]: row(id) });
  const out = await editExtraHours('h@x.com', { requestId: 'req-12345678', id, remove: true }, deps(db));
  assert.deepEqual([out.removed, 'pt_extraHours/' + id in db.store], [true, false]);
});

test('authorise: admin only', async () => {
  const db = fakeDb({ 'pt_extraHours/eh_a1': row('eh_a1') });
  for (const bad of [{ tabs: ['hr'] }, { vendor: true, admin: true }, null]) await assert.rejects(authoriseExtraHours('h@x.com', { requestId: 'req-12345678', ids: ['eh_a1'], on: true }, deps(db, bad)), new RegExp(NO_AUTH));
  assert.equal(db.writes(), 0);
});

test('authorise many: one stamp each, frozen months left alone and counted, already-authorised skipped', async () => {
  const db = fakeDb({
    'pt_extraHours/eh_a1': row('eh_a1', { hours: 2 }), 'pt_extraHours/eh_a2': row('eh_a2', { hours: 3.5 }),
    'pt_extraHours/eh_a3': row('eh_a3', { date: '2026-11-10' }), 'pt_extraHours/eh_a4': row('eh_a4', { status: 'authorized' }), 'pt_ehFreezes/2026-11': true,
  });
  const out = await authoriseExtraHours('a@x.com', { requestId: 'req-12345678', ids: ['eh_a1', 'eh_a2', 'eh_a3', 'eh_a4', 'eh_a1'], on: true }, deps(db, { admin: true }));
  assert.deepEqual([out.changed, out.frozen, out.already, out.hours], [2, 1, 1, 5.5]);
  assert.deepEqual([db.store['pt_extraHours/eh_a1'].status, db.store['pt_extraHours/eh_a1'].authorizedBy, db.store['pt_extraHours/eh_a3'].status], ['authorized', 'a@x.com', 'pending']);
});

test('authorise: one gone = nothing changes; only frozen ones = the frozen sentence; back to pending clears the stamp', async () => {
  const db = fakeDb({ 'pt_extraHours/eh_a1': row('eh_a1'), 'pt_extraHours/eh_f1': row('eh_f1', { date: '2026-11-10' }), 'pt_ehFreezes/2026-11': true });
  await assert.rejects(authoriseExtraHours('a@x.com', { requestId: 'req-12345678', ids: ['eh_a1', 'eh_gone'], on: true }, deps(db, { admin: true })), /gone/);
  await assert.rejects(authoriseExtraHours('a@x.com', { requestId: 'req-12345678', ids: ['eh_f1'], on: true }, deps(db, { admin: true })), /2026-11 is frozen/);
  assert.equal(db.writes(), 0);
  await authoriseExtraHours('a@x.com', { requestId: 'req-12345678', ids: ['eh_a1'], on: true }, deps(db, { admin: true }));
  await authoriseExtraHours('a@x.com', { requestId: 'req-87654321', ids: ['eh_a1'], on: false }, deps(db, { admin: true }));
  assert.deepEqual([db.store['pt_extraHours/eh_a1'].status, db.store['pt_extraHours/eh_a1'].authorizedBy, db.store['pt_extraHours/eh_a1'].authorizedAt], ['pending', '', '']);
});
