import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decidePrinterRate, approveAllPrinterRates, deletePrinterRate, prStatus, NO_APPROVE } from '../src/erp/actions/printer-rates.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const deps = (db: ReturnType<typeof fakeTxDb>, perms: any = { rateApprove: true }) => ({ tx: db.tx as any, perms: async () => perms, now: () => NOW });
const rate = (o: any = {}) => ({ vendor: 'VND001', service: 'Stitching', rate: 12, status: 'Pending', addedAt: 't', ...o });
const R = (n: number) => 'pt_printerRates/' + n;
const rid = 'req-12345678';

test('a row with no status is approved, as on the page; rejected counts as refused', () => {
  assert.deepEqual([prStatus({}), prStatus({ status: 'pending' }), prStatus({ status: 'Rejected' }), prStatus({ status: 'Approved' })], ['Approved', 'Pending', 'Refused', 'Approved']);
});

test('approve: the page\'s stamp, the refusal fields cleared', async () => {
  const db = fakeTxDb({ [R(1)]: rate({ refusedBy: 'x', refusedWhy: 'old' }) });
  const out = await decidePrinterRate('a@x.com', { requestId: rid, key: '1', ok: true }, deps(db));
  assert.equal(out.status, 'Approved');
  assert.deepEqual(db.store[R(1)], { vendor: 'VND001', service: 'Stitching', rate: 12, status: 'Approved', addedAt: 't',
    approvedBy: 'a@x.com', approvedAt: '2026-12-09T06:00:00.000Z', refusedBy: '', refusedAt: '', refusedWhy: '' });
});

test('refuse: the reason is trimmed and kept, the approval fields cleared', async () => {
  const db = fakeTxDb({ [R(2)]: rate() });
  await decidePrinterRate('a@x.com', { requestId: rid, key: '2', ok: false, why: '  too high ' }, deps(db));
  const r = db.store[R(2)];
  assert.deepEqual([r.status, r.refusedBy, r.refusedWhy, r.approvedBy, r.approvedAt], ['Refused', 'a@x.com', 'too high', '', '']);
});

test('only a pending rate can be decided; a gone one is said so; a change in between saves nothing', async () => {
  const db = fakeTxDb({ [R(3)]: rate({ status: 'Approved' }), [R(4)]: rate({ status: 'Refused' }), [R(5)]: rate({ status: undefined }) });
  await assert.rejects(decidePrinterRate('a@x.com', { requestId: rid, key: '3', ok: true }, deps(db)), /already approved/);
  await assert.rejects(decidePrinterRate('a@x.com', { requestId: rid, key: '4', ok: true }, deps(db)), /already refused/);
  await assert.rejects(decidePrinterRate('a@x.com', { requestId: rid, key: '5', ok: false }, deps(db)), /already approved/);   // no status = approved
  await assert.rejects(decidePrinterRate('a@x.com', { requestId: rid, key: '99', ok: true }, deps(db)), /no longer in the list/);
  const raced = fakeTxDb({ [R(6)]: rate() }, { casChanged: true });
  await assert.rejects(decidePrinterRate('a@x.com', { requestId: rid, key: '6', ok: true }, deps(raced)), /changed by someone else/);
  assert.equal(db.writes() + raced.writes(), 0);
});

test('rights: admin or rateApprove; never a vendor; a person with only the HR screen cannot approve', async () => {
  const db = fakeTxDb({ [R(1)]: rate() });
  for (const bad of [{ tabs: ['hr'] }, {}, { vendor: true, rateApprove: true }, { vendor: true, admin: true }, null]) {
    await assert.rejects(decidePrinterRate('h@x.com', { requestId: rid, key: '1', ok: true }, deps(db, bad)), new RegExp(NO_APPROVE.slice(0, 25)));
    await assert.rejects(approveAllPrinterRates('h@x.com', { requestId: rid, keys: ['1'] }, deps(db, bad)), new RegExp(NO_APPROVE.slice(0, 25)));
    await assert.rejects(deletePrinterRate('h@x.com', { requestId: rid, key: '1' }, deps(db, bad)), new RegExp(NO_APPROVE.slice(0, 25)));
  }
  assert.equal(db.writes(), 0);
  await decidePrinterRate('a@x.com', { requestId: rid, key: '1', ok: true }, deps(db, { admin: true }));
  assert.equal(db.writes(), 1);
});

test('approve many: pending ones approved together, decided and gone ones skipped and counted, duplicates once', async () => {
  const db = fakeTxDb({ [R(1)]: rate({ vendor: 'V1' }), [R(2)]: rate({ vendor: 'V1' }), [R(3)]: rate({ vendor: 'V2' }), [R(4)]: rate({ status: 'Approved' }) });
  const out = await approveAllPrinterRates('a@x.com', { requestId: rid, keys: ['1', '2', '3', '4', '77', '1'] }, deps(db));
  assert.deepEqual([out.approved, out.skipped, out.vendors], [3, 2, 2]);
  assert.deepEqual([1, 2, 3].map(n => db.store[R(n)].status), ['Approved', 'Approved', 'Approved']);
  assert.equal(db.commits(), 1);
});

test('delete: an approver removes the row; a missing row is said so; the input is checked', async () => {
  const db = fakeTxDb({ [R(1)]: rate() });
  await deletePrinterRate('a@x.com', { requestId: rid, key: '1' }, deps(db));
  assert.equal(R(1) in db.store, false);
  await assert.rejects(deletePrinterRate('a@x.com', { requestId: rid, key: '1' }, deps(db)), /no longer in the list/);
  await assert.rejects(deletePrinterRate('a@x.com', { requestId: rid, key: '../x' }, deps(db)), /Which rate/);
  await assert.rejects(approveAllPrinterRates('a@x.com', { requestId: rid, keys: [] }, deps(db)), /waiting for approval/);
  await assert.rejects(decidePrinterRate('a@x.com', { requestId: 'x', key: '1', ok: true }, deps(db)), /no id/);
});
