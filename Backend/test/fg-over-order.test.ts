import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fgOverReview } from '../src/erp/actions/fg-over-order.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const deps = (db: any, perms: any = { fgiEdit: true }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const START = () => ({
  'pt_fgiLedger/a1': { _id: 'a1', txnType: 'RECEIVE', sku: 'aa-1', qty: 60, overQty: 10, overOrdered: 50, overReason: 'press sent extra', overStatus: 'open', createdBy: 'm@x.com' },
  'pt_fgiLedger/b1': { _id: 'b1', txnType: 'RECEIVE', sku: 'aa-1', qty: 5 },
  'pt_fgiLedger/c1': { _id: 'c1', txnType: 'ISSUE', sku: 'aa-1', qty: 5, overQty: 3, overStatus: 'open' },
});

test('who may review', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { fgiEntry: true }, { vendor: true, admin: true }]) await assert.rejects(fgOverReview('e@x.com', { id: 'a1' }, deps(db, p)), /Can edit finished goods/);
  assert.equal(db.writes(), 0);
  await fgOverReview('e@x.com', { id: 'a1' }, deps(db, { admin: true }));
});

test('review writes only the three review fields, once', async () => {
  const db = fakeTxDb(START());
  const r = await fgOverReview('e@x.com', { id: 'a1' }, deps(db));
  assert.deepEqual({ sku: r.sku, overQty: r.overQty }, { sku: 'AA-1', overQty: 10 });
  assert.equal(db.store['pt_fgiLedger/a1/overStatus'], 'reviewed'); assert.equal(db.store['pt_fgiLedger/a1/overReviewedBy'], 'e@x.com');
  assert.equal(db.store['pt_fgiLedger/a1/overReviewedAt'], '2026-12-09T06:00:00.000Z');
  assert.equal(db.store['pt_fgiLedger/a1'].qty, 60);   // the pieces stay in stock, the row is not rewritten
  assert.equal(db.writes(), 3);
  await assert.rejects(fgOverReview('e@x.com', { id: 'a1' }, deps(db)), /already reviewed/);
  assert.equal(db.writes(), 3);
});

test('a gone receipt, one that was not above its order, a movement of another kind, a bad id', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(fgOverReview('e@x.com', { id: 'zz9' }, deps(db)), /gone/);
  await assert.rejects(fgOverReview('e@x.com', { id: 'b1' }, deps(db)), /did not come in above its order/);
  await assert.rejects(fgOverReview('e@x.com', { id: 'c1' }, deps(db)), /did not come in above its order/);
  await assert.rejects(fgOverReview('e@x.com', { id: 'a b' }, deps(db)), /Which receipt/);
  assert.equal(db.writes(), 0);
});
