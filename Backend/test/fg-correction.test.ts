import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fgCorrection, checkCorrection } from '../src/erp/actions/fg-correction.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const MAKER = { fgiEntry: true }, HEAD = { fgiEdit: true };
const deps = (db: any, perms: any) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const START = () => ({
  'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 100, createdBy: 'a@x.com' },
  'pt_fgiLedger/r1': { _id: 'r1', txnType: 'RECEIVE', sku: 'AA-1', qty: 50, date: '05/12/2026', receivedFrom: 'Press A', orderNo: 'ORD-1', createdAt: '2026-12-05T00:00:00Z', createdBy: 'maker@x.com' },
  'pt_fgiLedger/i1': { _id: 'i1', txnType: 'ISSUE', sku: 'AA-1', qty: 120, date: '06/12/2026', issuedFor: 'Shop', createdBy: 'maker@x.com' },
  'pt_masterDB/m1': { sku: 'AA-1' },
});
/** a record as the database shows it: fields written at its own path are inside it */
const rec = (db: any, path: string) => {
  const o: any = { ...db.store[path] };
  for (const [k, v] of Object.entries<any>(db.store)) if (k.startsWith(path + '/')) o[k.slice(path.length + 1)] = v;
  return o;
};
const ask = (o: any = {}) => ({ op: 'ask' as const, id: 'r1', kind: 'edit' as const, why: 'typed 50 instead of 5', change: { qty: 5 }, ...o });

test('input words', () => {
  assert.match(checkCorrection({ op: 'ask', id: 'r1', kind: 'edit', why: ' ', change: { qty: 1 } }), /Say why it is wrong/);
  assert.match(checkCorrection(ask({ change: {} })), /Nothing is different/);
  assert.match(checkCorrection(ask({ change: { qty: 0 } })), /1 or more/);
  assert.match(checkCorrection(ask({ change: { colour: 'red' } })), /not valid/);
  assert.match(checkCorrection({ op: 'reject', id: 'r1', note: '' }), /Say why/);
  assert.match(checkCorrection({ op: 'x', id: 'r1' }), /Pick what to do/);
});

test('who may ask and who may answer', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(fgCorrection('maker@x.com', ask(), deps(db, HEAD)), /person who made the entry/);   // an editor edits directly
  await assert.rejects(fgCorrection('maker@x.com', ask(), deps(db, {})), /person who made the entry/);
  await assert.rejects(fgCorrection('maker@x.com', ask(), deps(db, { ...MAKER, vendor: true })), /person who made the entry/);
  await assert.rejects(fgCorrection('other@x.com', ask(), deps(db, MAKER)), /only on an entry you made yourself/);
  await assert.rejects(fgCorrection('maker@x.com', ask({ id: 'o1' }), deps(db, MAKER)), /only on an entry you made yourself/);
  await fgCorrection('maker@x.com', ask(), deps(db, MAKER));
  await assert.rejects(fgCorrection('maker@x.com', { op: 'approve', id: 'r1' }, deps(db, MAKER)), /Can edit finished goods/);
  await assert.rejects(fgCorrection('maker@x.com', { op: 'reject', id: 'r1', note: 'no' }, deps(db, MAKER)), /Can edit finished goods/);
});

test('ask: what differs is stored with a snapshot; one waiting at a time; nothing different is refused', async () => {
  const db = fakeTxDb(START());
  const r = await fgCorrection('maker@x.com', ask({ change: { qty: 5, sku: 'aa-1', who: 'Press A', date: '2026-12-05', orderNo: 'ord-1' } }), deps(db, MAKER));
  assert.match(r.text, /waiting for approval/);
  const q = rec(db, 'pt_fgiCorrReqs/r1');
  assert.equal(q.status, 'pending'); assert.deepEqual(q.change, { qty: '5' }); assert.equal(q.snapshot.qty, 50); assert.equal(q.by, 'maker@x.com'); assert.equal(q.why, 'typed 50 instead of 5');
  await assert.rejects(fgCorrection('maker@x.com', ask(), deps(db, MAKER)), /already waiting/);
  await assert.rejects(fgCorrection('maker@x.com', ask({ id: 'i1', change: { who: 'Shop' } }), deps(db, MAKER)), /Nothing is different/);
  assert.equal(db.store['pt_fgiLedger/r1'].qty, 50);   // the entry stays as it is until answered
});

test('reject keeps the entry and says why; asking again keeps the earlier answer', async () => {
  const db = fakeTxDb(START());
  await fgCorrection('maker@x.com', ask(), deps(db, MAKER));
  await fgCorrection('head@x.com', { op: 'reject', id: 'r1', note: 'count was right' }, deps(db, HEAD));
  const q = rec(db, 'pt_fgiCorrReqs/r1');
  assert.equal(q.status, 'rejected'); assert.equal(q.note, 'count was right'); assert.equal(q.answeredBy, 'head@x.com');
  await assert.rejects(fgCorrection('head@x.com', { op: 'reject', id: 'r1', note: 'again' }, deps(db, HEAD)), /no longer waiting/);
  await assert.rejects(fgCorrection('head@x.com', { op: 'approve', id: 'r1' }, deps(db, HEAD)), /no longer waiting/);
  await fgCorrection('maker@x.com', ask({ why: 'second try', change: { qty: 8 } }), deps(db, MAKER));
  const q2 = rec(db, 'pt_fgiCorrReqs/r1');
  assert.equal(q2.status, 'pending'); assert.equal(q2.previous.length, 1); assert.equal(q2.previous[0].status, 'rejected'); assert.equal(q2.previous[0].note, 'count was right');
});

test('approve an edit: exactly what was asked, through the edit rules, answer in the same save', async () => {
  const db = fakeTxDb(START());
  await fgCorrection('maker@x.com', ask({ change: { qty: 45, reason: 'typo' } }), deps(db, MAKER));
  const r = await fgCorrection('head@x.com', { op: 'approve', id: 'r1' }, deps(db, HEAD));
  assert.deepEqual(r.changed.sort(), ['qty', 'reason']);
  const row = rec(db, 'pt_fgiLedger/r1');
  assert.equal(row.qty, 45); assert.equal(row.reason, 'typo'); assert.equal(row.edits[0].requestedBy, 'maker@x.com'); assert.equal(row.edits[0].by, 'head@x.com');
  const q = rec(db, 'pt_fgiCorrReqs/r1');
  assert.equal(q.status, 'approved'); assert.equal(q.answeredBy, 'head@x.com');
});

test('approve is refused by the edit rules (below zero) and leaves the request waiting', async () => {
  const db = fakeTxDb(START());   // AA-1: 100 + 50 - 120 = 30
  await fgCorrection('maker@x.com', ask({ change: { qty: 5 } }), deps(db, MAKER));   // 50 → 5 would leave -15
  await assert.rejects(fgCorrection('head@x.com', { op: 'approve', id: 'r1' }, deps(db, HEAD)), /below zero/);
  assert.equal(rec(db, 'pt_fgiCorrReqs/r1').status, 'pending'); assert.equal(rec(db, 'pt_fgiLedger/r1').qty, 50);
});

test('a row changed since it was asked needs a second press', async () => {
  const db = fakeTxDb(START());
  await fgCorrection('maker@x.com', ask({ change: { reason: 'x', qty: 40 } }), deps(db, MAKER));
  db.store['pt_fgiLedger/r1'] = { ...db.store['pt_fgiLedger/r1'], qty: 45 };
  await assert.rejects(fgCorrection('head@x.com', { op: 'approve', id: 'r1' }, deps(db, HEAD)), /changed since the request was made/);
  await fgCorrection('head@x.com', { op: 'approve', id: 'r1', again: true }, deps(db, HEAD));
  assert.equal(rec(db, 'pt_fgiLedger/r1').qty, 40);
});

test('approve a removal: the entry goes with the answer; below zero is refused; a gone entry closes the request', async () => {
  const db = fakeTxDb(START());
  await fgCorrection('maker@x.com', { op: 'ask', id: 'i1', kind: 'delete', why: 'issued twice' }, deps(db, MAKER));
  const r = await fgCorrection('head@x.com', { op: 'approve', id: 'i1' }, deps(db, HEAD));
  assert.deepEqual(r.removed, ['i1']); assert.equal(db.store['pt_fgiLedger/i1'], undefined); assert.equal(rec(db, 'pt_fgiCorrReqs/i1').status, 'approved');
  // removing the receipt now would leave AA-1 at 100 - ... fine; but removing opening stock is not allowed to sink it
  const db2 = fakeTxDb({ ...START(), 'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 100, createdBy: 'maker@x.com' } });
  await fgCorrection('maker@x.com', { op: 'ask', id: 'r1', kind: 'delete', why: 'wrong' }, deps(db2, MAKER));
  await assert.rejects(fgCorrection('head@x.com', { op: 'approve', id: 'r1' }, deps(db2, HEAD)), /below zero/);
  // entry gone before the answer
  const db3 = fakeTxDb(START());
  await fgCorrection('maker@x.com', ask(), deps(db3, MAKER));
  delete db3.store['pt_fgiLedger/r1'];
  const c = await fgCorrection('head@x.com', { op: 'approve', id: 'r1' }, deps(db3, HEAD));
  assert.equal(c.closed, true); assert.equal(rec(db3, 'pt_fgiCorrReqs/r1').status, 'closed'); assert.equal(rec(db3, 'pt_fgiCorrReqs/r1').note, 'the entry was already gone');
});
