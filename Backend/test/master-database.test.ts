import { test } from 'node:test';
import assert from 'node:assert/strict';
import { masterDatabase, mdbValidate, mdbRecord, recipeFill, checkMdb, MDB_NO_EDIT } from '../src/erp/actions/master-database.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const START = () => ({
  'pt_masterDB/mdb_1': { sku: 'RTC-6060', articleType: 'Tablecloth', subtype: 'Square', color: 'Blue', size: '60x60', extra: 'keep me', isCustom: false },
  'pt_masterDB/mdb_2': { sku: 'DUP-1', articleType: 'T', subtype: 'S', color: 'C', size: '1x1' },
  'pt_masterDB/mdb_3': { sku: 'DUP-1', articleType: 'T', subtype: 'S', color: 'C', size: '1x1' },
  'pt_masters/recipe/tablecloth|square|60x60': { articleType: 'Tablecloth', subtype: 'Square', size: '60 X 60', fabric: 'Sheeting 82', consumption: '2.456', isZip: 'no', cuttingRequired: 'yes', packType: 'box' },
  'pt_customSkus/c1': { sku: 'CUST-1', shopName: 'Shop name', articleType: 'Cushion', subtype: 'Sq', color: 'Red', size: '16x16', addedBy: 'x' },
});
const deps = (db: any, perms: any = { mdbEdit: true }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const form = (o: any = {}) => ({ sku: 'rtc-9090', articleType: 'Tablecloth', subtype: 'Square', color: 'Green', size: '60x60', brand: 'Ridhi', ...o });
const X = (op: string, o: any = {}) => ({ requestId: 'req-12345678', op: op as any, ...o });

test('the form checks, in the page order', () => {
  assert.equal(mdbValidate(form(), null), '');
  assert.match(mdbValidate(form({ sku: '' }), null), /SKU is required/);
  assert.match(mdbValidate(form({ color: ' ' }), null), /Colour is required/);
  assert.match(mdbValidate(form({ asin: 'abc' }), null), /not an ASIN/);
  assert.match(mdbValidate(form({ isZip: 'yes' }), null), /Zip size/);
  assert.match(mdbValidate(form({ isRuffle: 'yes' }), null), /Ruffle metres/);
  assert.equal(mdbValidate(form({ isRuffle: 'yes' }), { ruffleMeters: '1.5' }), '');
  assert.equal(mdbValidate(form({ isZip: 'yes', manufacturer: 'Other Co' }), null), '');   // a ready product needs no making details
  assert.match(mdbValidate(form({ inventoryValuationPrice: '-1' }), null), /not negative/);
  assert.match(mdbValidate(form({ packType: 'sack' }), null), /Polythene or Box/);
});

test('the stored shape: metres to 2 places, off means empty, ready product is not cut', () => {
  const r = mdbRecord(form({ consumption: '1.2953999', isZip: 'yes', chainLength: '18', isRuffle: 'no', ruffleMeters: '9', manufacturer: 'Other', cuttingRequired: 'yes', listingStatus: 'discontinued' }), false);
  assert.equal(r.sku, 'RTC-9090'); assert.equal(r.consumption, 1.3); assert.equal(r.zipQty, 1); assert.equal(r.ruffleMeters, null);
  assert.equal(r.cuttingRequired, false); assert.equal(r.listingStatus, 'Discontinue');
});

test('the recipe fills only blanks; yes/no come from it', () => {
  const rec = mdbRecord(form({ fabric: 'Typed Cloth' }), false);
  const f = recipeFill(rec, { fabric: 'Sheeting 82', consumption: '2.456', isZip: 'no', packType: 'box' });
  assert.equal(f.rec.fabric, 'Typed Cloth'); assert.equal(f.rec.consumption, 2.456); assert.equal(f.rec.packType, 'Box'); assert.ok(!f.from.includes('fabric'));
  assert.deepEqual(recipeFill(rec, null).from, []);
});

test('input words and rights', async () => {
  assert.match(checkMdb({ requestId: 'short', op: 'add' }), /no id/);
  assert.match(checkMdb(X('zap')), /add, edit, delete/);
  assert.match(checkMdb(X('edit', { values: {} })), /Which row/);
  assert.match(checkMdb(X('delete')), /Which SKU/);
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }, { prodEdit: true }]) await assert.rejects(masterDatabase('m@x.com', X('add', { values: form() }), deps(db, p)), new RegExp(MDB_NO_EDIT.slice(0, 30)));
  assert.equal(db.writes(), 0);
});

test('add: recipe fills the blanks, repeat writes nothing, a duplicate SKU is refused', async () => {
  const db = fakeTxDb(START());
  const r = await masterDatabase('m@x.com', X('add', { values: form() }), deps(db));
  assert.equal(r.sku, 'RTC-9090'); assert.ok(r.from.includes('fabric'));
  const rec = db.store['pt_masterDB/' + r.key]; assert.equal(rec.fabric, 'Sheeting 82'); assert.equal(rec.consumption, 2.456);   // the page's recipeFill copies the recipe's figure as it stands (no rounding there) assert.equal(rec.packType, 'Box');
  const w = db.writes();
  const again = await masterDatabase('m@x.com', X('add', { values: form() }), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
  await assert.rejects(masterDatabase('m@x.com', X('add', { requestId: 'req-22222222', values: form({ sku: 'RTC-6060' }) }), deps(db)), /already in the master database/);
  await assert.rejects(masterDatabase('m@x.com', X('add', { requestId: 'req-33333333', values: form({ size: '' }) }), deps(db)), /Size is required/);
});

test('edit: whole row, unknown fields kept; the code is not renamed while in use', async () => {
  const db = fakeTxDb(START());
  await masterDatabase('m@x.com', X('edit', { key: 'mdb_1', values: form({ sku: 'RTC-6060', color: 'Navy' }) }), deps(db));
  const rec = db.store['pt_masterDB/mdb_1']; assert.equal(rec.color, 'Navy'); assert.equal(rec.extra, 'keep me');
  const used = fakeTxDb({ ...START(), 'pt_cuttingData/c1': { sku: 'RTC-6060' } });
  await assert.rejects(masterDatabase('m@x.com', X('edit', { key: 'mdb_1', values: form({ sku: 'RTC-NEW' }) }), deps(used)), /cannot be changed here/);
  await masterDatabase('m@x.com', X('edit', { key: 'mdb_1', values: form({ sku: 'RTC-NEW' }) }), deps(db));   // unused: allowed, as the page does
  assert.equal(db.store['pt_masterDB/mdb_1'].sku, 'RTC-NEW');
  await assert.rejects(masterDatabase('m@x.com', X('edit', { key: 'mdb_1', values: form({ sku: 'DUP-1' }) }), deps(db)), /already in the master/);
  await assert.rejects(masterDatabase('m@x.com', X('edit', { key: 'zzz', values: form() }), deps(db)), /not in the master database any more/);
});

test('delete: refused where used, otherwise every row of the SKU goes; twice is fine', async () => {
  const used = fakeTxDb({ ...START(), 'pt_orderBook/o1': { sku: 'dup-1' }, 'pt_qcChecks/q1': { sku: 'DUP-1' }, 'pt_baseDone/b1': { sku: 'DUP-1' } });
  await assert.rejects(masterDatabase('m@x.com', X('delete', { sku: 'dup-1' }), deps(used)), (e: any) => /DUP-1 cannot be deleted/.test(e.message) && /Order Book: 1/.test(e.message) && /Quality Control: 1/.test(e.message) && /Job Work Register: 1/.test(e.message));
  assert.equal(used.writes(), 0);
  const db = fakeTxDb(START());
  const r = await masterDatabase('m@x.com', X('delete', { sku: 'DUP-1' }), deps(db));
  assert.equal(r.removed, 2); assert.equal(db.store['pt_masterDB/mdb_2'], undefined); assert.equal(db.store['pt_masterDB/mdb_3'], undefined); assert.ok(db.store['pt_masterDB/mdb_1']);
  assert.equal((await masterDatabase('m@x.com', X('delete', { requestId: 'req-44444444', sku: 'DUP-1' }), deps(db))).repeat, true);
});

test('custom SKU: the code stays, hidden fields kept, prodEdit is enough', async () => {
  const db = fakeTxDb(START());
  await masterDatabase('m@x.com', X('custom', { key: 'c1', values: form({ sku: 'HACKED', color: 'Maroon' }) }), deps(db, { prodEdit: true }));
  const rec = db.store['pt_customSkus/c1'];
  assert.equal(rec.sku, 'CUST-1'); assert.equal(rec.color, 'Maroon'); assert.equal(rec.shopName, 'Shop name'); assert.equal(rec.isCustom, true); assert.equal(rec.updatedBy, 'm@x.com');
  await assert.rejects(masterDatabase('m@x.com', X('custom', { key: 'nope', values: form() }), deps(db)), /not on the list any more/);
  assert.equal(db.store['pt_masterDB/mdb_1'].color, 'Blue');   // never the master
});
