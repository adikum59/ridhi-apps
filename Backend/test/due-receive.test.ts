import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueReceive, checkDueInput, addReceipt } from '../src/erp/actions/due-receive.ts';

const TODAY = '2026-11-30';
const ch = (no: string, lines: any[], extra: object = {}) => ({ no, date: '2026-11-20', vendor: { code: 'P1', name: 'Printer' }, lines, ...extra });
const cloth = (key: string, metres: number) => ({ key, sku: key, metres, pcs: 10 });
const pcs = (key: string, n: number) => ({ key, sku: key, pcs: n, metres: 0, print: { kind: 'sku' } });

/** A fake database inside one transaction: rt_get / rt_cas / next_no, with writes kept apart until commit. */
function fakeDb(start: Record<string, any>, o: { changedBy?: string; counter?: number } = {}) {
  const store: Record<string, any> = JSON.parse(JSON.stringify(start));
  let counter = o.counter ?? 0, commits = 0;
  const tx = async <T>(work: (sql: any) => Promise<T>, email: string) => {
    assert.equal(email, 'staff@x.com');
    const pending: Record<string, any> = {};
    const read = (p: string) => (p in pending ? pending[p] : store[p] ?? null);
    const sql = { query: async (t: string, p: any[]) => {
      if (t.includes('pg_advisory_xact_lock')) return [{}];
      if (t.includes('rt_get') && p[1]) {            // a list filtered by one field (the request's key)
        const eq = JSON.parse(p[2]);
        return [{ v: Object.fromEntries(Object.entries({ ...store, ...pending }).filter(([k, v]) => k.startsWith(p[0] + '/') && v && v[p[1]] === eq)) }];
      }
      if (t.includes('rt_get')) return [{ v: JSON.parse(JSON.stringify(read(p[0]))) }];
      if (t.includes('rt_cas')) {
        if (o.changedBy === p[0]) return [{ r: 'changed' }];
        if (JSON.stringify(read(p[0])) !== p[1]) return [{ r: 'changed' }];
        pending[p[0]] = JSON.parse(p[2]); return [{ r: '' }];
      }
      if (t.includes('next_no')) return [{ n: ++counter }];
      throw new Error('unexpected ' + t);
    } };
    const out = await work(sql);           // a throw here = rollback: pending is dropped
    Object.assign(store, pending); commits++;
    return out;
  };
  return { tx, store, commits: () => commits };
}
const deps = (db: ReturnType<typeof fakeDb>) => ({ tx: db.tx as any, now: () => Date.parse('2026-11-30T06:00:00Z'), today: () => TODAY, newId: (() => { let i = 0; return () => 'r' + (++i); })() });
const base = { requestId: 'req-12345678', typedDate: TODAY };

test('input is checked in plain words: date after today, bad numbers, nothing to receive, duplicates', () => {
  assert.match(checkDueInput({ ...base, typedDate: '2026-12-01', receipts: [] }, TODAY), /after today/);
  assert.match(checkDueInput({ ...base, receipts: [{ no: 'X-1', items: { a: 1 } }] }, TODAY), /number looks wrong/);
  assert.match(checkDueInput({ ...base, receipts: [{ no: 'RFD-202611-001', items: { a: 0 } }] }, TODAY), /nothing to receive/);
  assert.match(checkDueInput({ ...base, receipts: [{ no: 'RFD-202611-001', items: { a: 1 } }, { no: 'RFD-202611-001', items: { a: 1 } }] }, TODAY), /twice/);
  assert.match(checkDueInput({ ...base, receipts: [] }, TODAY), /at least one line/);
});

test('one challan: pieces whole and never over; a moved line takes nothing; a closed challan takes nothing', () => {
  const c = ch('RFD-202611-001', [pcs('A', 10)]);
  assert.match((addReceipt(c, c.no, { A: 2.5 }, {}, 'r', 'x', 't') as any).error, /whole/);
  assert.match((addReceipt(c, c.no, { A: 11 }, {}, 'r', 'x', 't') as any).error, /more pieces/);
  assert.match((addReceipt({ ...c, moved: { A: {} } }, c.no, { A: 1 }, {}, 'r', 'x', 't') as any).error, /moved/);
  assert.match((addReceipt({ ...c, closed: { at: 'x' } }, c.no, { A: 1 }, {}, 'r', 'x', 't') as any).error, /already closed/);
  const ok: any = addReceipt(c, c.no, { A: 10 }, { by: 'x' }, 'r', 'x', 't');
  assert.equal(ok.next.closed.why, 'all received');
});

test('several challans in one save: every receipt written, a full one closes', async () => {
  const db = fakeDb({ 'pt_flowChallans/RFD-202611-001': ch('RFD-202611-001', [cloth('A', 10)]), 'pt_flowChallans/RFD-202611-002': ch('RFD-202611-002', [cloth('A', 5), cloth('B', 4)]) });
  const out = await dueReceive('staff@x.com', { ...base, note: 'van 3', receipts: [{ no: 'RFD-202611-001', items: { A: 10 } }, { no: 'RFD-202611-002', items: { A: 2 } }] }, deps(db));
  assert.deepEqual([out.received, out.closed, out.record], [['RFD-202611-001', 'RFD-202611-002'], ['RFD-202611-001'], null]);
  const r1 = db.store['pt_flowChallans/RFD-202611-001'].receipts.r1;
  assert.deepEqual([r1.items, r1.by, r1.note, r1.date, r1.via], [{ A: 10 }, 'staff@x.com', 'van 3', TODAY, 'printed fabric in']);
});

test('ALL OR NOTHING: the second challan refuses, so the first one is not saved either', async () => {
  const db = fakeDb({ 'pt_flowChallans/RFD-202611-001': ch('RFD-202611-001', [cloth('A', 10)]), 'pt_flowChallans/RFD-202611-002': ch('RFD-202611-002', [pcs('P', 3)]) });
  await assert.rejects(dueReceive('staff@x.com', { ...base, receipts: [{ no: 'RFD-202611-001', items: { A: 10 } }, { no: 'RFD-202611-002', items: { P: 9 } }] }, deps(db)), /more pieces/);
  assert.equal(db.store['pt_flowChallans/RFD-202611-001'].receipts, undefined);
  assert.equal(db.commits(), 0);
});

test('somebody else changed a challan in between: nothing is saved, and the person is told to try again', async () => {
  const db = fakeDb({ 'pt_flowChallans/RFD-202611-001': ch('RFD-202611-001', [cloth('A', 10)]) }, { changedBy: 'pt_flowChallans/RFD-202611-001' });
  await assert.rejects(dueReceive('staff@x.com', { ...base, receipts: [{ no: 'RFD-202611-001', items: { A: 1 } }] }, deps(db)), /changed by someone else/);
  assert.equal(db.commits(), 0);
});

test('a changed day is saved as today with the typed day waiting for accounts', async () => {
  const db = fakeDb({ 'pt_flowChallans/RFD-202611-001': ch('RFD-202611-001', [cloth('A', 10)]) });
  await dueReceive('staff@x.com', { ...base, typedDate: '2026-11-28', receipts: [{ no: 'RFD-202611-001', items: { A: 1 } }] }, deps(db));
  const r = db.store['pt_flowChallans/RFD-202611-001'].receipts.r1;
  assert.deepEqual([r.date, r.dateAsk.date, r.dateAsk.status], [TODAY, '2026-11-28', 'waiting']);
});

test('cloth with no challan: a record under the next free number, closed, in the same save; a taken number is skipped', async () => {
  const db = fakeDb({ 'pt_flowChallans/RFD-202611-001': ch('RFD-202611-001', []) });
  const out = await dueReceive('staff@x.com', { ...base, receipts: [], record: { orders: ['AMZ-1'], vendor: { code: 'P1', name: 'Printer' }, lines: [{ key: 'L1', sku: 'S1', metres: 3 }], items: { L1: 3 } } }, deps(db));
  assert.equal(out.record, 'RFD-202611-002');                                     // 001 exists, so the next one
  const rec = db.store['pt_flowChallans/RFD-202611-002'];
  assert.deepEqual([rec.recordOnly, rec.noChallan, rec.closed.why.startsWith('received with no RFD'), rec.receipts.r0.items], [true, true, true, { L1: 3 }]);
});

test('SAFE TO REPEAT FOR GOOD (3 Dec): the same request again — as after a server restart — saves nothing the second time', async () => {
  const db = fakeDb({ 'pt_flowChallans/RFD-202611-001': ch('RFD-202611-001', [cloth('A', 10)]) });
  const noMemory = { tx: db.tx as any, now: () => Date.parse('2026-11-30T06:00:00Z'), today: () => TODAY };   // ids from the request, as live
  const req = { ...base, receipts: [{ no: 'RFD-202611-001', items: { A: 4 } }],
    record: { orders: ['AMZ-1'], vendor: { code: 'P1', name: 'Printer' }, lines: [{ key: 'L1', sku: 'S1', metres: 3 }], items: { L1: 3 } } };
  const a = await dueReceive('staff@x.com', req, noMemory);
  const b = await dueReceive('staff@x.com', req, noMemory);
  assert.deepEqual([b.received, b.record], [a.received, a.record]);
  assert.equal(Object.keys(db.store['pt_flowChallans/RFD-202611-001'].receipts).length, 1);            // one receipt, not two
  assert.equal(Object.keys(db.store).filter(k => db.store[k]?.recordOnly).length, 1);                   // one no-challan record
  const c = await dueReceive('staff@x.com', { ...req, requestId: 'req-other-999' }, noMemory);         // a NEW request does save
  assert.equal(Object.keys(db.store['pt_flowChallans/RFD-202611-001'].receipts).length, 2);
  assert.notEqual(c.record, a.record);
});
