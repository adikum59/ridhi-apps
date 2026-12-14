import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fbaRepeat, checkFap, FAP_NOT_APPROVER, FAP_BY_LIST } from '../src/erp/actions/fg-fba-repeat.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T20:00:00Z');   // India: 10 Dec 01:30
const APPROVER = { fbaRepeatApprove: true };
const deps = (db: any, perms: any = APPROVER, more: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, fbaListsOn: async () => false, shareRefusal: async () => '', ...more });
const START = (status = 'waiting', extra: any = {}) => ({
  'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 100 },
  'pt_fgiSettings/_fbaRepeat/FBAR-X': { sku: 'AA-1', qty: 40, status, askedBy: 'maker@x.com', askedAt: '2026-12-08T05:00:00Z',
    row: { txnType: 'FBA', sku: 'AA-1', qty: 40, issuedFor: 'FBA-SP', createdBy: 'maker@x.com', date: '08/12/2026' }, ...extra },
});
const rec = (db: any, path: string) => {
  const o: any = { ...db.store[path] };
  for (const [k, v] of Object.entries<any>(db.store)) if (k.startsWith(path + '/')) o[k.slice(path.length + 1)] = v;
  return o;
};

test('input words', () => {
  assert.match(checkFap({ op: 'approve', id: 'a b' }), /Which request/);
  assert.match(checkFap({ op: 'reject', id: 'X', reason: ' ' }), /Say why/);
  assert.match(checkFap({ op: 'zap', id: 'X' }), /Pick what to do/);
  assert.equal(checkFap({ op: 'approve', id: 'X' }), '');
});

test('only the approver or an admin; never a vendor', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { fgiEdit: true }, { admin: true, vendor: true }]) await assert.rejects(fbaRepeat('e@x.com', { op: 'approve', id: 'FBAR-X' }, deps(db, p)), new RegExp(FAP_NOT_APPROVER.slice(0, 30)));
  assert.equal(db.writes(), 0);
});

test('approve: the movement and the answer in one save, dated today in India, in the requester\'s name', async () => {
  const db = fakeTxDb(START());
  const r = await fbaRepeat('head@x.com', { op: 'approve', id: 'FBAR-X' }, deps(db, { admin: true }));
  assert.equal(r.qty, 40);
  const m = db.store['pt_fgiLedger/FBAR-X'];
  assert.equal(m.txnType, 'FBA'); assert.equal(m.date, '10/12/2026'); assert.equal(m.createdBy, 'maker@x.com'); assert.equal(m.fbaRepeatBy, 'head@x.com'); assert.equal(m._id, 'FBAR-X');
  const q = rec(db, 'pt_fgiSettings/_fbaRepeat/FBAR-X');
  assert.equal(q.status, 'approved'); assert.equal(q.decidedBy, 'head@x.com');
  await assert.rejects(fbaRepeat('head@x.com', { op: 'approve', id: 'FBAR-X' }, deps(db)), /Already approved/);
});

test('approve refused: lists on (or not told), no pieces, share check says no, check missing', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(fbaRepeat('h@x.com', { op: 'approve', id: 'FBAR-X' }, deps(db, APPROVER, { fbaListsOn: async () => true })), new RegExp(FAP_BY_LIST.slice(0, 30)));
  await assert.rejects(fbaRepeat('h@x.com', { op: 'approve', id: 'FBAR-X' }, deps(db, APPROVER, { fbaListsOn: undefined })), /FBA list/);
  await assert.rejects(fbaRepeat('h@x.com', { op: 'approve', id: 'FBAR-X' }, deps(db, APPROVER, { shareRefusal: undefined })), /store-share check/);
  await assert.rejects(fbaRepeat('h@x.com', { op: 'approve', id: 'FBAR-X' }, deps(db, APPROVER, { shareRefusal: async () => 'AA-1 is held for Shopify.' })), /Not approved — AA-1 is held/);
  const short = fakeTxDb({ ...START(), 'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 30 } });
  await assert.rejects(fbaRepeat('h@x.com', { op: 'approve', id: 'FBAR-X' }, deps(short)), /has 30 piece\(s\) in the India Store, not 40/);
  assert.equal(db.writes(), 0); assert.equal(short.writes(), 0);
});

test('reject: reason kept, once; a gone, decided or in-progress request is told in words', async () => {
  const db = fakeTxDb(START());
  await fbaRepeat('h@x.com', { op: 'reject', id: 'FBAR-X', reason: 'too soon' }, deps(db));
  const q = rec(db, 'pt_fgiSettings/_fbaRepeat/FBAR-X');
  assert.equal(q.status, 'rejected'); assert.equal(q.reason, 'too soon');
  assert.equal(db.store['pt_fgiLedger/FBAR-X'], undefined);
  await assert.rejects(fbaRepeat('h@x.com', { op: 'reject', id: 'FBAR-X', reason: 'x' }, deps(db)), /Already rejected/);
  await assert.rejects(fbaRepeat('h@x.com', { op: 'reject', id: 'NOPE', reason: 'x' }, deps(db)), /gone/);
  const busy = fakeTxDb(START('approving', { decidedBy: 'o@x.com', decidedAt: '2026-12-09T19:59:00Z' }));
  await assert.rejects(fbaRepeat('h@x.com', { op: 'reject', id: 'FBAR-X', reason: 'x' }, deps(busy)), /approving it just now/);
  const stale = fakeTxDb(START('approving', { decidedBy: 'o@x.com', decidedAt: '2026-12-09T19:50:00Z' }));
  await fbaRepeat('h@x.com', { op: 'reject', id: 'FBAR-X', reason: 'x' }, deps(stale));   // an approval stuck for over 2 minutes can be decided again
  assert.equal(rec(stale, 'pt_fgiSettings/_fbaRepeat/FBAR-X').status, 'rejected');
});
