import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freezePayout, checkFreezeInput, planFreeze, NO_RIGHT } from '../src/erp/actions/freeze-payout.ts';

const KEY = 'pt_payoutFreezes/Company Contractor|2026-11';
const VKEY = 'pt_payoutFreezes/Vendor|2026-11';

/** A fake database inside one transaction: rt_get / rt_cas, writes kept apart until commit; null = delete. */
function fakeDb(start: Record<string, any>, o: { changedBy?: string } = {}) {
  const store: Record<string, any> = JSON.parse(JSON.stringify(start));
  let commits = 0, writes = 0;
  const tx = async <T>(work: (sql: any) => Promise<T>, email: string) => {
    assert.equal(email, 'admin@x.com');
    const pending: Record<string, any> = {};
    const read = (p: string) => (p in pending ? pending[p] : store[p] ?? null);
    const sql = { query: async (t: string, p: any[]) => {
      if (t.includes('rt_get')) return [{ v: JSON.parse(JSON.stringify(read(p[0]))) }];
      if (t.includes('rt_cas')) {
        if (o.changedBy === p[0]) return [{ r: 'changed' }];
        if (JSON.stringify(read(p[0])) !== p[1]) return [{ r: 'changed' }];
        pending[p[0]] = JSON.parse(p[2]); writes++; return [{ r: '' }];
      }
      throw new Error('unexpected ' + t);
    } };
    const out = await work(sql);
    for (const [k, v] of Object.entries(pending)) { if (v == null) delete store[k]; else store[k] = v; }
    commits++;
    return out;
  };
  return { tx, store, commits: () => commits, writes: () => writes };
}
const deps = (db: ReturnType<typeof fakeDb>, perms: any = { admin: true }) => ({ tx: db.tx as any, perms: async () => perms, now: () => Date.parse('2026-12-03T06:00:00Z') });
const ccRow = (n: string, pcs: number, rate: number) => ({ empName: n, articleType: 'Bedsheet', subtype: 'Fitted', size: 'K', recvPcs: pcs, rate, amount: pcs * rate, extra: 'dropped' });
const vRow = (rate: number | null) => ({ key: 'k1', vendorCode: 'V1', vendor: 'Vend', run: 'R1', unit: 'pcs', what: 'Stitch', service: 's', rate, rateNote: '', qty: 10, over: 0, rej: 0, gone: 0, amount: rate == null ? 0 : 10 * rate, dels: [] });
const base = { requestId: 'req-12345678', yr: 2026, mo: 11 };

test('the same request twice with no memory writes once (freeze and re-open)', async () => {
  const db = fakeDb({});
  const x = { ...base, kind: 'cc' as const, per: 1 as const, on: true, rows: [ccRow('A', 2, 5)] };
  await freezePayout('admin@x.com', x, deps(db));
  const snap = JSON.stringify(db.store);
  const again = await freezePayout('admin@x.com', { ...x, rows: [ccRow('A', 9, 5)] }, deps(db));   // later figures: still the first snapshot
  assert.deepEqual([again.already, db.writes(), JSON.stringify(db.store)], [true, 1, snap]);
  const off = { ...base, requestId: 'req-87654321', kind: 'cc' as const, per: 1 as const, on: false };
  await freezePayout('admin@x.com', off, deps(db));
  const off2 = await freezePayout('admin@x.com', off, deps(db));
  assert.deepEqual([off2.already, db.writes(), KEY in db.store], [true, 2, false]);
});

test('good input: CC half frozen with the page\'s exact row and meta shape; other half kept', async () => {
  const other = { frozen: { '2': true }, periods: { '2': [ccRow('Z', 1, 1)] }, meta: { '2': { by: 'o', at: 't', lines: 1, pieces: 1, amount: 1 } } };
  const db = fakeDb({ [KEY]: other });
  const out = await freezePayout('admin@x.com', { ...base, kind: 'cc', per: 1, on: true, rows: [ccRow('A', 3, 10), ccRow('B', 2, 5.5)] }, deps(db));
  assert.equal(out.key, 'Company Contractor|2026-11');
  const rec = db.store[KEY];
  assert.deepEqual(rec.frozen, { '1': true, '2': true });
  assert.deepEqual(rec.periods['1'][0], { empName: 'A', articleType: 'Bedsheet', subtype: 'Fitted', size: 'K', recvPcs: 3, rate: 10, amount: 30 });
  assert.deepEqual(rec.meta['1'], { by: 'admin@x.com', at: '2026-12-03T06:00:00.000Z', lines: 2, pieces: 5, amount: 41 });
  assert.deepEqual(rec.periods['2'], other.periods['2']);
});

test('vendor freeze: vendor row shape, meta without pieces', async () => {
  const db = fakeDb({});
  await freezePayout('admin@x.com', { ...base, kind: 'vpay', per: 2, on: true, rows: [vRow(4)] }, deps(db));
  const rec = db.store[VKEY];
  assert.deepEqual(Object.keys(rec.periods['2'][0]), ['key', 'vendorCode', 'vendor', 'run', 'unit', 'what', 'service', 'rate', 'rateNote', 'qty', 'over', 'rej', 'gone', 'amount', 'dels']);
  assert.deepEqual(rec.meta['2'], { by: 'admin@x.com', at: '2026-12-03T06:00:00.000Z', lines: 1, amount: 40 });
});

test('re-open the last frozen half deletes the document; legacy record keeps its other half', async () => {
  const db = fakeDb({ [KEY]: { frozen: { '1': true }, periods: { '1': [] }, meta: { '1': {} } } });
  await freezePayout('admin@x.com', { ...base, kind: 'cc', per: 1, on: false }, deps(db));
  assert.equal(KEY in db.store, false);
  const legacy = planFreeze({ periods: { '1': [1], '2': [2] } }, { ...base, kind: 'cc', per: 1, on: false } as any, 'a', 't');
  assert.deepEqual(legacy.next, { frozen: { '2': true }, periods: { '2': [2] }, meta: {} });
});

test('bad input refused in plain words', () => {
  assert.match(checkFreezeInput({ ...base, kind: 'cc', per: 3, on: true, rows: [ccRow('A', 1, 1)] }), /fortnight/);
  assert.match(checkFreezeInput({ ...base, kind: 'cc', per: 1, on: true, rows: [] }), /Nothing to freeze/);
  assert.match(checkFreezeInput({ ...base, kind: 'xx', per: 1, on: true }), /Pick contractors/);
  assert.match(checkFreezeInput({ ...base, kind: 'vpay', per: 1, on: true, rows: [vRow(null)] }), /1 line\(s\) in this period have NO approved rate — Vend · Stitch\. .*Price them first/);
  assert.match(checkFreezeInput({ ...base, requestId: 'x', kind: 'cc', per: 1, on: false }), /requestId/);
});

test('changed by someone else: nothing is saved', async () => {
  const db = fakeDb({}, { changedBy: KEY });
  await assert.rejects(freezePayout('admin@x.com', { ...base, kind: 'cc', per: 1, on: true, rows: [ccRow('A', 1, 1)] }, deps(db)), /changed by someone else — nothing was saved/);
  assert.equal(db.commits(), 0);
  assert.equal(KEY in db.store, false);
});

test('repeat of the same freeze writes nothing and keeps the first snapshot', async () => {
  const db = fakeDb({});
  const x = { ...base, kind: 'cc' as const, per: 1 as const, on: true, rows: [ccRow('A', 1, 1)] };
  await freezePayout('admin@x.com', x, deps(db));
  const first = JSON.stringify(db.store[KEY]);
  const again = await freezePayout('admin@x.com', { ...x, rows: [ccRow('A', 9, 9)] }, deps(db));
  assert.equal(again.already, true);
  assert.equal(db.writes(), 1);
  assert.equal(JSON.stringify(db.store[KEY]), first);
});

test('rights: not admin (or a vendor) is refused, nothing read or saved', async () => {
  for (const p of [null, {}, { admin: false }, { admin: true, vendor: true }]) {
    const db = fakeDb({});
    await assert.rejects(freezePayout('admin@x.com', { ...base, kind: 'cc', per: 1, on: true, rows: [ccRow('A', 1, 1)] }, deps(db, p)), (e: Error) => e.message === NO_RIGHT);
    assert.equal(db.commits(), 0);
  }
});
