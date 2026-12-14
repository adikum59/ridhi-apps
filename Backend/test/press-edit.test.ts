import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pressEdit, checkPress, isoDay, stampDay, restamp, PRESS_NO_EDIT, PRESS_NO_DELETE } from '../src/erp/actions/press-edit.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const START = () => ({
  'pt_pressInventory/p1': { id: 'p1', sku: 'RTC-6060', orderNo: 'ORD-1', pieces: 10, remarks: 'old', entryDate: '05/12/2026, 14:30', addedBy: 'a@x.com', extra: 'keep me' },
  'pt_pressInventory/p2': { id: 'p2', sku: 'RTC-6060', orderNo: 'ORD-1', pieces: 20, entryDate: '06/12/2026, 10:00' },
  'pt_pressInventory/p3': { id: 'p3', sku: 'RTC-6060', orderNo: 'ORD-9', pieces: 5, entryDate: '05/12/2026, 09:00' },          // order line is not in the book
  'pt_pressInventory/p4': { id: 'p4', sku: 'RTC-6060', orderNo: '', pieces: 7, entryDate: '03/11/2026, 09:00' },             // frozen month, no order
  'pt_pressInventory/p5': { id: 'p5', sku: 'SHP-X', orderNo: 'SHP-77', pieces: 2, entryDate: '05/12/2026, 09:00' },
  'pt_orderBook/o1': { orderNo: 'ORD-1', sku: 'RTC-6060', qty: 50 },
  'pt_orderBook/o2': { orderNo: 'ORD-1', sku: 'OTHER', qty: 5 },
  'pt_orderBook/o3': { orderNo: 'SHP-77', sku: 'SHP-X', qty: 3, src: 'SHP' },
  'pt_pressFreezes': { '2026-11': true },
});
const deps = (db: any, perms: any = { prodEdit: true }, extra: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, ...extra });
const X = (op: string, o: any = {}) => ({ requestId: 'req-12345678', op: op as any, id: 'p1', ...o });
const E = (values: any = {}) => X('edit', { values: { pieces: 15, remarks: '  new  ', ...values } });

test('input words', () => {
  assert.match(checkPress({ requestId: 'short', op: 'edit' }), /no id/);
  assert.match(checkPress(X('zap')), /edit or delete/);
  assert.match(checkPress(X('edit', { id: 'a/b', values: {} })), /Which press entry/);
  assert.match(checkPress(X('edit')), /values are missing/);
  assert.match(checkPress(E({ pieces: 0 })), /at least 1/);
  assert.match(checkPress(E({ pieces: '2.5' })), /at least 1/);
  assert.match(checkPress(E({ pieces: 'x' })), /at least 1/);
  assert.match(checkPress(E({ remarks: 'x'.repeat(501) })), /too long/);
  assert.match(checkPress(E({ entryDate: '31-02-2026' })), /not a date/);
  assert.match(checkPress(E({ entryDate: '2026-02-30' })), /not a date/);
  assert.equal(checkPress(E({ entryDate: '2026-12-01' })), '');
  assert.equal(checkPress(X('delete')), '');
});

test('date helpers', () => {
  assert.equal(isoDay('2026-12-09'), '2026-12-09'); assert.equal(isoDay('2026-13-09'), '');
  assert.equal(stampDay('05/12/2026, 14:30'), '2026-12-05'); assert.equal(stampDay('2026-12-05T10:00:00Z'), '2026-12-05'); assert.equal(stampDay('junk'), '');
  assert.equal(restamp('05/12/2026, 14:30', '2026-11-02', NOW), '02/11/2026, 14:30');
  assert.equal(restamp('', '2026-11-02', NOW), '02/11/2026, 11:30');   // 06:00 UTC = 11:30 in India
});

test('edit: pieces, remarks, stamps; unseen fields kept; others untouched', async () => {
  const db = fakeTxDb(START());
  const r = await pressEdit('m@x.com', E(), deps(db));
  assert.equal(r.ok, true); assert.equal(r.repeat, false); assert.equal(r.pieces, 15);
  const row = db.store['pt_pressInventory/p1'];
  assert.equal(row.pieces, 15); assert.equal(row.remarks, 'new'); assert.equal(row.editedBy, 'm@x.com'); assert.equal(row.editedAt, new Date(NOW).toISOString());
  assert.equal(row.extra, 'keep me'); assert.equal(row.sku, 'RTC-6060'); assert.equal(row.orderNo, 'ORD-1'); assert.equal(row.entryDate, '05/12/2026, 14:30');
  assert.equal(db.store['pt_pressInventory/p2'].pieces, 20);
});

test('edit: the cap is the order line, the entry does not count against itself', async () => {
  const db = fakeTxDb(START());
  await pressEdit('m@x.com', E({ pieces: 30 }), deps(db));                       // 50 ordered, p2 has 20: 30 is the most
  assert.equal(db.store['pt_pressInventory/p1'].pieces, 30);
  const db2 = fakeTxDb(START());
  await assert.rejects(pressEdit('m@x.com', E({ pieces: 31 }), deps(db2)), /ordered 50 pcs, already pressed 20 pcs — at most 30 more allowed/);
  assert.equal(db2.store['pt_pressInventory/p1'].pieces, 10);
  await assert.rejects(pressEdit('m@x.com', X('edit', { id: 'p3', values: { pieces: 1 } }), deps(db2)), /has no line for SKU RTC-6060/);
});

test('edit: an entry with no order has no cap; a shop line needs its pieces', async () => {
  const db = fakeTxDb(START());
  await pressEdit('m@x.com', X('edit', { id: 'p4', values: { pieces: 999 } }), deps(db)).catch(e => assert.match(e.message, /frozen/));   // p4 is in frozen 2026-11
  await assert.rejects(pressEdit('m@x.com', X('edit', { id: 'p5', values: { pieces: 3 } }), deps(db)), /pieces per pack are not known/);
  await pressEdit('m@x.com', X('edit', { id: 'p5', values: { pieces: 6 } }), deps(db, { prodEdit: true }, { pcsPerPack: () => 2 }));   // 3 packs x 2 = 6 ordered
  assert.equal(db.store['pt_pressInventory/p5'].pieces, 6);
  await assert.rejects(pressEdit('m@x.com', X('edit', { id: 'p5', values: { pieces: 7 } }), deps(db, { prodEdit: true }, { pcsPerPack: () => 2 })), /ordered 6 pcs/);
});

test('edit: the date is admin only; the day moves, the time stays; frozen months refused both ways', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(pressEdit('m@x.com', E({ entryDate: '2026-12-01' }), deps(db)), /Only an admin can change the entry date/);
  await pressEdit('m@x.com', E({ entryDate: '2026-12-05' }), deps(db));          // the same day sent back by a non-admin is fine
  const r = await pressEdit('a@x.com', E({ pieces: 16, entryDate: '2026-12-01' }), deps(db, { admin: true }));
  assert.equal(r.repeat, false); assert.equal(db.store['pt_pressInventory/p1'].entryDate, '01/12/2026, 14:30');
  await assert.rejects(pressEdit('a@x.com', E({ pieces: 17, entryDate: '2026-11-20' }), deps(db, { admin: true })), /2026-11 is frozen/);   // landing in a frozen month
  assert.equal(db.store['pt_pressInventory/p1'].entryDate, '01/12/2026, 14:30');
  await assert.rejects(pressEdit('m@x.com', X('edit', { id: 'p4', values: { pieces: 8 } }), deps(db)), /2026-11 is frozen — press entries for that month are locked/);   // leaving one
  assert.equal(db.store['pt_pressInventory/p4'].pieces, 7);
});

test('delete: admin only, gone for good, twice is fine, a frozen month is refused', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(pressEdit('m@x.com', X('delete'), deps(db)), new RegExp(PRESS_NO_DELETE.slice(0, 25)));
  assert.ok(db.store['pt_pressInventory/p1']);
  const r = await pressEdit('a@x.com', X('delete'), deps(db, { admin: true }));
  assert.deepEqual([r.ok, r.repeat, r.removed], [true, false, 1]);
  assert.equal(db.store['pt_pressInventory/p1'], undefined); assert.ok(db.store['pt_pressInventory/p2']);
  const again = await pressEdit('a@x.com', X('delete'), deps(db, { admin: true }));
  assert.deepEqual([again.ok, again.repeat, again.removed], [true, true, 0]);
  await assert.rejects(pressEdit('a@x.com', X('delete', { id: 'p4' }), deps(db, { admin: true })), /2026-11 is frozen/);
  assert.ok(db.store['pt_pressInventory/p4']);
});

test('bad input writes nothing; an entry that is not there is said so', async () => {
  const db = fakeTxDb(START());
  for (const bad of [null, {}, X('edit', { values: { pieces: 0 } }), X('edit', { values: { pieces: 5, entryDate: 'x' } }), { ...E(), requestId: 'abc' }])
    await assert.rejects(pressEdit('m@x.com', bad as any, deps(db)));
  await assert.rejects(pressEdit('m@x.com', E() && X('edit', { id: 'nope', values: { pieces: 3 } }), deps(db)), /not on the list any more/);
  assert.equal(db.writes(), 0);
});

test('no right, no write', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }, { vendor: true, prodEdit: true }])
    await assert.rejects(pressEdit('m@x.com', E(), deps(db, p)), new RegExp(PRESS_NO_EDIT.slice(0, 30)));
  assert.equal(db.writes(), 0);
});

test('the same request again writes nothing twice', async () => {
  const db = fakeTxDb(START());
  const a = await pressEdit('m@x.com', E(), deps(db));
  const w = db.writes(), stamp = db.store['pt_pressInventory/p1'].editedAt;
  const b = await pressEdit('m@x.com', E(), { ...deps(db), now: () => NOW + 60000 });
  assert.equal(a.repeat, false); assert.equal(b.repeat, true);
  assert.equal(db.writes(), w); assert.equal(db.store['pt_pressInventory/p1'].editedAt, stamp);
});
