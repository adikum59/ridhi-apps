import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qcPass, checkQcInput, qcRefusal, planQcRecords, inboxEntries, istStamp, idFromRequest, NO_RIGHT } from '../src/erp/actions/qc-pass.ts';

const NOW = Date.parse('2026-12-03T06:30:00Z');            // 12:00 IST
const row = (id: string, extra: object = {}) => ({ id, sku: 'cush-red-s', orderNo: 'amz-1', empName: 'Ramesh', articleType: 'Cushion', color: 'Red', size: 'S',
  receivedPieces: 10, receipts: { a: { at: '01/12/2026, 10:00', qty: 10 } }, ...extra });

/** A fake database inside one transaction: rt_get (whole path, or a list filtered by a field), rt_cas, the SKU lock. */
function fakeDb(start: Record<string, any>, o: { changedBy?: string } = {}) {
  const store: Record<string, any> = JSON.parse(JSON.stringify(start));
  let commits = 0; const seen: string[] = [];
  const tx = async <T>(work: (sql: any) => Promise<T>, email: string) => {
    assert.equal(email, 'qc@x.com');
    const pending: Record<string, any> = {};
    const read = (p: string) => (p in pending ? pending[p] : store[p] ?? null);
    const sql = { query: async (t: string, p: any[]) => {
      seen.push(t);
      if (t.includes('advisory')) return [{}];
      if (t.includes('rt_get')) {
        if (!p[1]) return [{ v: JSON.parse(JSON.stringify(read(p[0]))) }];
        const eq = JSON.parse(p[2]), out: Record<string, any> = {};
        for (const k of new Set([...Object.keys(store), ...Object.keys(pending)])) {
          if (!k.startsWith(p[0] + '/')) continue;
          const v = read(k); if (v && v[p[1]] === eq) out[k.slice(p[0].length + 1)] = v;
        }
        return [{ v: Object.keys(out).length ? out : null }];
      }
      if (t.includes('rt_cas')) {
        if (o.changedBy === p[0]) return [{ r: 'changed' }];
        if (JSON.stringify(read(p[0])) !== p[1]) return [{ r: 'changed' }];
        pending[p[0]] = JSON.parse(p[2]); return [{ r: '' }];
      }
      throw new Error('unexpected ' + t);
    } };
    const out = await work(sql);            // a throw here = rollback
    Object.assign(store, pending); commits++;
    return out;
  };
  return { tx, store, seen, commits: () => commits };
}
const staff = { tabs: ['qc'] };
const deps = (db: ReturnType<typeof fakeDb>, perms: any = staff) => ({ tx: db.tx as any, now: () => NOW, perms: async () => perms });
const base = { requestId: 'req-12345678', baseId: 'b1', id: 'qc_abcd1234' };
const keys = (db: ReturnType<typeof fakeDb>) => Object.keys(db.store).filter(k => k.startsWith('pt_qcChecks/')).sort();

test('good input: the check and a spotting send are saved, in the page\'s shape', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row('b1') });
  const out = await qcPass('qc@x.com', { ...base, passed: 5, forAlteration: '1', rejected: 1, rejWhy: 'Stain', spotting: 2, remarks: '  ' }, deps(db));
  assert.deepEqual(out, { ok: true, ids: ['qc_abcd1234', 'qc_abcd1234s'], repeat: false });
  const c = db.store['pt_qcChecks/qc_abcd1234'];
  assert.deepEqual([c.checked, c.ok, c.forAlteration, c.rejected, c.rejWhy, c.rejNote], [7, 5, 1, 1, 'Stain', undefined]);
  assert.deepEqual([c.sku, c.orderNo, c.baseId, c.karigar, c.from, c.checkedBy, c.addedBy, c.remarks, c.date, c.brand],
    ['CUSH-RED-S', 'AMZ-1', 'b1', 'Ramesh', 'waiting', 'qc', 'qc@x.com', 'Accepted from Waiting for QC', '03/12/2026, 12:00', '']);
  const s = db.store['pt_qcChecks/qc_abcd1234s'];
  assert.deepEqual([s.checked, s.ok, s.dept, s.spotting, s.remarks], [2, 0, 'spotting', 2, 'Sent to spotting from Waiting for QC']);
  assert.ok(db.seen.some(t => t.includes('advisory')));
});

test('bad input is refused in plain words', async () => {
  assert.match(checkQcInput({ baseId: 'b1' }), /requestId/);
  assert.match(checkQcInput({ ...base, baseId: 'a/b' }), /Which entry/);
  assert.match(checkQcInput({ ...base, passed: 'abc' }), /whole numbers/);
  const e = { r: {}, since: 10, accepted: 0, wait: 4, last: 0 };
  assert.match(qcRefusal(e, { ...base, passed: -1, spotting: 2 }), /cannot be negative/);
  assert.match(qcRefusal(e, { ...base }), /Type how many/);
  assert.match(qcRefusal(e, { ...base, passed: 5 }), /is 5 — only 4 piece/);
  assert.match(qcRefusal(e, { ...base, rejected: 1 }), /Pick why/);
  assert.match(qcRefusal(e, { ...base, rejected: 1, rejWhy: 'Other' }), /needs one/);
  assert.match(qcRefusal(undefined, { ...base, passed: 1 }), /no longer waiting/);
  const db = fakeDb({ 'pt_baseData/b1': row('b1'), 'pt_qcChecks/old': { id: 'old', baseId: 'b1', sku: 'CUSH-RED-S', checked: 8 } });
  await assert.rejects(qcPass('qc@x.com', { ...base, passed: 3 }, deps(db)), /only 2 piece/);
  assert.equal(db.commits(), 0);
});

test('waiting is the page\'s: before 05/10 not counted (LEG- is), old-form checks come off oldest first', () => {
  const b = { b1: row('b1', { receipts: { a: { at: '01/10/2026, 10:00', qty: 4 }, b: { at: '06/10/2026, 10:00', qty: 6 } } }),
    b2: row('b2', { receipts: { a: { at: '07/10/2026, 10:00', qty: 10 } } }), b3: row('b3', { orderNo: 'LEG-1', receipts: { a: { at: '01/10/2026, 10:00', qty: 10 } } }) };
  const old = [{ orderNo: 'AMZ-1', sku: 'CUSH-RED-S', checked: 8, date: '08/10/2026, 10:00' }];
  const w = Object.fromEntries(inboxEntries(b, {}, old, NOW).map(e => [e.r.id, e.wait]));
  assert.deepEqual(w, { b3: 10, b1: 0, b2: 8 });
  assert.equal(istStamp(NOW, '2026-11-30'), '30/11/2026, 12:00');
});

test('a changed compare-and-set undoes everything: nothing saved', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row('b1') }, { changedBy: 'pt_qcChecks/qc_abcd1234t' });
  await assert.rejects(qcPass('qc@x.com', { ...base, passed: 2, touching: 1 }, deps(db)), /changed by someone else — nothing was saved/);
  assert.deepEqual(keys(db), []);
  assert.equal(db.commits(), 0);
});

test('the same request again writes nothing twice', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row('b1') });
  const x = { requestId: 'req-abcdefgh', baseId: 'b1', passed: 4 };
  const a = await qcPass('qc@x.com', x, deps(db));
  const b = await qcPass('qc@x.com', x, deps(db));
  assert.equal(a.ids[0], idFromRequest('req-abcdefgh'));
  assert.deepEqual([b.repeat, b.ids, keys(db).length], [true, a.ids, 1]);
});

test('the same request twice with no memory writes once — spotting only, and after the entry\'s SKU changed', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row('b1') });
  const x = { requestId: 'req-zyxwvuts', baseId: 'b1', spotting: 2 };
  const a = await qcPass('qc@x.com', x, deps(db));
  assert.deepEqual(a.ids, [idFromRequest('req-zyxwvuts') + 's']);
  db.store['pt_baseData/b1'] = row('b1', { sku: 'cush-blue-s' });
  const before = JSON.stringify(db.store);
  const b = await qcPass('qc@x.com', x, deps(db));
  assert.deepEqual([b.repeat, b.ids], [true, a.ids]);
  assert.equal(JSON.stringify(db.store), before);
});

test('rights refused where the page refuses; a cut row straight to QC works', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row('b1') });
  await assert.rejects(qcPass('qc@x.com', { ...base, passed: 1 }, deps(db, { tabs: ['jobwork'] })), new RegExp(NO_RIGHT.slice(0, 20)));
  await assert.rejects(qcPass('qc@x.com', { ...base, passed: 1 }, deps(db, null)), /needs permission/);
  await assert.rejects(qcPass('qc@x.com', { ...base, passed: 1 }, deps(db, { admin: true, vendor: true })), /needs permission/);
  await assert.rejects(qcPass('qc@x.com', { ...base, passed: 1, date: '2026-12-01' }, deps(db)), /Only an admin/);
  await qcPass('qc@x.com', { ...base, passed: 1 }, deps(db, { prodEdit: true }));
  const cdb = fakeDb({ 'pt_cuttingData/c1': { id: 'c1', sku: 'CUSH-RED-S', orderNo: 'AMZ-2', qcDirect: true, pieces: 6, cutDate: '02/12/2026, 09:00' } });
  const out = await qcPass('qc@x.com', { ...base, baseId: 'c1', fromCut: true, passed: 6, date: '2026-12-02' }, deps(cdb, { admin: true }));
  const c = cdb.store['pt_qcChecks/' + out.ids[0]];
  assert.deepEqual([c.karigar, c.date, c.checked], ['Cut after embroidery', '02/12/2026, 12:00', 6]);
});

test('plan: no check record when only spotting/touching; send ids are the check id + s / t', () => {
  const recs = planQcRecords({ id: 'b1', sku: 'x' }, { requestId: 'r', baseId: 'b1', spotting: 1, touching: 2 }, 'qc_zz11', 'd', 'a@b.c', 'n', null);
  assert.deepEqual(recs.map(r => r.id), ['qc_zz11s', 'qc_zz11t']);
});
