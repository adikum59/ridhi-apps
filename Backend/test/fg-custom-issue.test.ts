import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueForWebOrder, checkCustomIssue, FGC_REASON } from '../src/erp/actions/fg-custom-issue.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T20:00:00Z');   // India 10 Dec
const START = () => ({ 'pt_masterDB/m1': { sku: 'AA-1' }, 'pt_fgiLedger/o1': { _id: 'o1', txnType: 'OPENING', sku: 'AA-1', qty: 10 } });
const deps = (db: any, perms: any = { fgiEntry: true }, more: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, shareRefusal: async () => '', ...more });
const form = (o: any = {}) => ({ requestId: 'req-12345678', orderNo: 'shp-8123', sku: 'aa-1', pcs: 3, note: 'wholesale', ...o });

test('input words', () => {
  assert.match(checkCustomIssue(form({ orderNo: '' })), /Which order/);
  assert.match(checkCustomIssue(form({ pcs: 0 })), /how many pieces/);
  assert.match(checkCustomIssue(form({ pcs: 1.5 })), /how many pieces/);
  assert.equal(checkCustomIssue(form()), '');
});

test('rights and the missing share check', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }]) await assert.rejects(issueForWebOrder('m@x.com', form(), deps(db, p)), /Can add stock entries/);
  await assert.rejects(issueForWebOrder('m@x.com', form(), deps(db, undefined, { shareRefusal: undefined })), /not on this server yet/);
  assert.equal(db.writes(), 0);
});

test('one issue row naming the order, dated today in India; a repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await issueForWebOrder('m@x.com', form(), deps(db));
  assert.equal(r.stockNow, 7);
  const row = db.store['pt_fgiLedger/' + r.id];
  assert.deepEqual({ t: row.txnType, s: row.sku, q: row.qty, d: row.date, f: row.issuedFor, o: row.shpOrderNo, re: row.reason, b: row.createdBy }, { t: 'ISSUE', s: 'AA-1', q: 3, d: '10/12/2026', f: 'Shopify order SHP-8123', o: 'SHP-8123', re: FGC_REASON, b: 'm@x.com' });
  const again = await issueForWebOrder('m@x.com', form(), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), 1);
});

test('the shelf, the share check, an unknown SKU, an order that has a line', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(issueForWebOrder('m@x.com', form({ pcs: 11 }), deps(db)), /has 10 piece\(s\) in the India Store/);
  await assert.rejects(issueForWebOrder('m@x.com', form(), deps(db, undefined, { shareRefusal: async () => 'Only 2 piece(s) are kept for SHP-8123.' })), /Only 2 piece/);
  await assert.rejects(issueForWebOrder('m@x.com', form({ sku: 'ZZ-9' }), deps(db)), /not in the master database/);
  await assert.rejects(issueForWebOrder('m@x.com', form(), deps(db, undefined, { lineOf: async () => true })), /open line for AA-1/);
  assert.equal(db.writes(), 0);
});
