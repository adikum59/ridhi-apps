import { test } from 'node:test';
import assert from 'node:assert/strict';
import { releaseHeld, checkRelease, REL_NOT_ADMIN } from '../src/erp/actions/fg-release.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const deps = (db: any, perms: any = { admin: true }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const START = () => ({ 'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 10 } });
const form = (o: any = {}) => ({ requestId: 'req-12345678', sku: 'aa-1', pieces: 4, reason: 'wholesale buyer waiting', ...o });

test('input words', () => {
  assert.match(checkRelease(form({ sku: ' ' })), /Pick the SKU/);
  assert.match(checkRelease(form({ pieces: 2.5 })), /whole number/);
  assert.match(checkRelease(form({ pieces: 0 })), /whole number/);
  assert.match(checkRelease(form({ reason: ' ' })), /Say why/);
  assert.match(checkRelease(form({ requestId: 'x' })), /no id/);
  assert.equal(checkRelease(form()), '');
});

test('admin only; never a vendor', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { fgiEdit: true }, { admin: true, vendor: true }]) await assert.rejects(releaseHeld('a@x.com', form(), deps(db, p)), new RegExp(REL_NOT_ADMIN.slice(0, 25)));
  assert.equal(db.writes(), 0);
});

test('a release is saved with who and when; the same request twice is one release', async () => {
  const db = fakeTxDb(START());
  const r = await releaseHeld('a@x.com', form(), deps(db));
  assert.equal(r.repeat, false); assert.equal(r.sku, 'AA-1');
  const rec = db.store['pt_fgiSettings/_shopHold/releases/' + r.id];
  assert.deepEqual({ sku: rec.sku, pcs: rec.pcs, left: rec.left, by: rec.by, at: rec.at, reason: rec.reason }, { sku: 'AA-1', pcs: 4, left: 4, by: 'a@x.com', at: '2026-12-09T06:00:00.000Z', reason: 'wholesale buyer waiting' });
  const again = await releaseHeld('a@x.com', form(), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), 1);
  const other = await releaseHeld('a@x.com', form({ requestId: 'req-87654321' }), deps(db));
  assert.notEqual(other.id, r.id);
});

test('a SKU the store has never moved is refused', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(releaseHeld('a@x.com', form({ sku: 'ZZ-9' }), deps(db)), /no movements/);
  assert.equal(db.writes(), 0);
});
