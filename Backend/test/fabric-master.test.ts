import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fabricMaster, fmCheck, fsManualCheck, fsManualPlan, checkFm, FM_NO_ADMIN, FM_NO_BUILT } from '../src/erp/actions/fabric-master.ts';
import { MDB_NO_EDIT } from '../src/erp/actions/master-database.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const START = () => ({
  'pt_masters/greigeRfd/g01': { order: 1, rfd: 'Sheeting 82 RFD', greige: 'Greige 82', gw: 90, gr: 30, fabrics: ['Sheeting 82'] },
  'pt_masters/greigeRfd/g02': { order: 2, rfd: '', greige: 'Greige Cambric', fabrics: ['Cambric'] },
  'pt_masters/greigeRfd/_others': ['Voil'],
  'pt_masters/vendorBook/v01': { order: 1, name: 'Alisha Garments', type: 'cut', phone: '9876543210', city: 'Jaipur' },
  'pt_masters/fabricSku/HAND-1': { sku: 'HAND-1', brand: 'CPC', colour: 'Red', fabric: 'Sheeting 62', dir: 'Vertical', addedBy: 'a@x.com', addedAt: '2026-10-01T00:00:00.000Z' },
});
const BUILT = ['RBP004', 'cpcsf100-v-82'];
const deps = (db: any, perms: any = { admin: true }, built: any = async () => BUILT) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, builtSkus: built });
const X = (op: string, o: any = {}) => ({ requestId: 'req-12345678', op: op as any, ...o });
const sku = (o: any = {}) => ({ sku: 'new-1', brand: 'ridhi', code: '77', colour: 'Blue', fabric: 'Sheeting 82', dir: 'v', side: '', ...o });

test('the page checks: GSTIN, PAN, phone, pincode, numbers', () => {
  assert.equal(fmCheck('gstin', '08ACMPJ6106C1ZV'), '');
  assert.match(fmCheck('gstin', '08ACMPJ6106C1'), /15 characters/);
  assert.match(fmCheck('pan', 'ACMPJ6106'), /PAN is 10/);
  assert.match(fmCheck('phone', '1234567890'), /10 digits/);
  assert.match(fmCheck('pincode', '3020'), /6 digits/);
  assert.match(fmCheck('gw', '-2'), /A number/);
  assert.equal(fmCheck('gw', ''), '');
});

test('input words', () => {
  assert.match(checkFm({ requestId: 'x', op: 'field' }), /no id/);
  assert.match(checkFm(X('zap')), /Say what to save/);
  assert.match(checkFm(X('field', { list: 'recipe' })), /Which list/);
  assert.match(checkFm(X('field', { list: 'greigeRfd', id: 'g01', field: 'rfd' })), /cannot be changed here/);
  assert.match(checkFm(X('field', { list: 'greigeRfd', id: '_others', field: 'gw' })), /not valid/);
  assert.match(checkFm(X('skuEdit', { values: {} })), /Which fabric SKU/);
  assert.match(checkFm(X('skuSheet')), /rows are missing/);
  assert.match(checkFm(X('addVendor', { values: { name: 'x'.repeat(501) } })), /too long/);
});

test('rights: lists are admin only, fabric SKUs admin or mdbEdit, never a vendor; no catalogue lookup = refused in words', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { mdbEdit: true }, { admin: true, vendor: true }])
    await assert.rejects(fabricMaster('m@x.com', X('addFabric', { values: { greige: 'G' } }), deps(db, p)), new RegExp(FM_NO_ADMIN.slice(0, 25)));
  for (const p of [null, {}, { prodEdit: true }, { admin: true, vendor: true }])
    await assert.rejects(fabricMaster('m@x.com', X('skuAdd', { values: sku() }), deps(db, p)), new RegExp(MDB_NO_EDIT.slice(0, 30)));
  await assert.rejects(fabricMaster('m@x.com', X('skuAdd', { values: sku() }), deps(db, { mdbEdit: true }, async () => null)), new RegExp(FM_NO_BUILT.slice(0, 30)));
  await assert.rejects(fabricMaster('m@x.com', X('skuAdd', { values: sku() }), { tx: db.tx, perms: async () => ({ mdbEdit: true }), now: () => NOW }), /cannot yet tell/);
  assert.equal(db.writes(), 0);
  await fabricMaster('m@x.com', X('skuAdd', { values: sku() }), deps(db, { mdbEdit: true }));
  assert.equal(db.writes(), 1);
});

test('field: cleaned, checked, written as one detail; the row must exist', async () => {
  const db = fakeTxDb(START());
  const r = await fabricMaster('a@x.com', X('field', { list: 'vendorBook', id: 'v01', field: 'phone', value: '+91 98765-43211' }), deps(db));
  assert.equal(r.value, '9876543211'); assert.equal(db.store['pt_masters/vendorBook/v01/phone'], '9876543211');
  await fabricMaster('a@x.com', X('field', { list: 'vendorBook', id: 'v01', field: 'gstin', value: ' 08acmpj6106c1zv ' }), deps(db));
  assert.equal(db.store['pt_masters/vendorBook/v01/gstin'], '08ACMPJ6106C1ZV');
  await fabricMaster('a@x.com', X('field', { list: 'greigeRfd', id: 'g01', field: 'gw', value: '44.5' }), deps(db));
  assert.strictEqual(db.store['pt_masters/greigeRfd/g01/gw'], 44.5);
  await fabricMaster('a@x.com', X('field', { list: 'greigeRfd', id: 'g01', field: 'gr', value: '' }), deps(db));
  assert.strictEqual(db.store['pt_masters/greigeRfd/g01/gr'], '');   // a blank stays blank
  await assert.rejects(fabricMaster('a@x.com', X('field', { list: 'greigeRfd', id: 'g01', field: 'rw', value: 'abc' }), deps(db)), /A number, please/);
  await assert.rejects(fabricMaster('a@x.com', X('field', { list: 'vendorBook', id: 'v01', field: 'pincode', value: '123' }), deps(db)), /6 digits/);
  await assert.rejects(fabricMaster('a@x.com', X('field', { list: 'vendorBook', id: 'v01', field: 'name', value: '  ' }), deps(db)), /needs a name/);
  await assert.rejects(fabricMaster('a@x.com', X('field', { list: 'vendorBook', id: 'v99', field: 'city', value: 'Agra' }), deps(db)), /not on the list any more/);
  assert.equal(db.store['pt_masters/vendorBook/v01'].city, 'Jaipur');
});

test('addFabric: next code, numbers, duplicate refused, repeat writes nothing, a taken code moves on', async () => {
  const db = fakeTxDb(START());
  const v = { rfd: 'Cambric RFD', greige: 'Greige 60', gw: '58', rr: '', count: '40x40', hsn: '520812', fabrics: 'Cambric, Cambric 60 ,' };
  const r = await fabricMaster('a@x.com', X('addFabric', { values: v }), deps(db));
  assert.equal(r.id, 'g03');
  const rec = db.store['pt_masters/greigeRfd/g03'];
  assert.equal(rec.order, 3); assert.strictEqual(rec.gw, 58); assert.strictEqual(rec.rr, ''); assert.deepEqual(rec.fabrics, ['Cambric', 'Cambric 60']); assert.equal(rec.addedBy, 'a@x.com');
  const w = db.writes();
  const again = await fabricMaster('a@x.com', X('addFabric', { values: v }), deps(db));
  assert.equal(again.repeat, true); assert.equal(again.id, 'g03'); assert.equal(db.writes(), w);
  await assert.rejects(fabricMaster('a@x.com', { requestId: 'req-other-1', op: 'addFabric', values: { greige: 'greige 82' } }, deps(db)), /already on the list/);
  await assert.rejects(fabricMaster('a@x.com', { requestId: 'req-other-2', op: 'addFabric', values: { greige: 'New', rfd: 'SHEETING 82 rfd' } }, deps(db)), /already on the list/);
  await assert.rejects(fabricMaster('a@x.com', { requestId: 'req-other-3', op: 'addFabric', values: { greige: 'New', gr: '-1' } }, deps(db)), /A number/);
  await assert.rejects(fabricMaster('a@x.com', { requestId: 'req-other-4', op: 'addFabric', values: { greige: '  ' } }, deps(db)), /greige fabric name/);
  const second = await fabricMaster('a@x.com', { requestId: 'req-other-5', op: 'addFabric', values: { greige: 'Brand new' } }, deps(db));
  assert.equal(second.id, 'g04');
  const stuck = fakeTxDb(START(), { casChanged: true });
  await assert.rejects(fabricMaster('a@x.com', X('addFabric', { values: { greige: 'Z' } }), deps(stuck)), /free code/);
});

test('addVendor: required, GSTIN fills PAN, same name on the same type refused, repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const v = { name: ' Star Prints ', type: 'greige', phone: '+91 9876543210', gstin: '08acmpj6106c1zv', city: 'Jaipur', state: 'Rajasthan', pincode: '302001' };
  const r = await fabricMaster('a@x.com', X('addVendor', { values: v }), deps(db));
  assert.equal(r.id, 'v02');
  const rec = db.store['pt_masters/vendorBook/v02'];
  assert.equal(rec.name, 'Star Prints'); assert.equal(rec.pan, 'ACMPJ6106C'); assert.equal(rec.phone, '9876543210'); assert.equal(rec.order, 2); assert.equal(rec.note, '');
  const w = db.writes();
  assert.equal((await fabricMaster('a@x.com', X('addVendor', { values: v }), deps(db))).repeat, true); assert.equal(db.writes(), w);
  const o = (values: any) => ({ requestId: 'req-vend-' + Math.random().toString(36).slice(2, 8), op: 'addVendor' as const, values });
  await assert.rejects(fabricMaster('a@x.com', o({ name: 'star-prints', type: 'greige' }), deps(db)), /already on the list for this type/);
  assert.equal((await fabricMaster('a@x.com', o({ name: 'star-prints', type: 'rfd' }), deps(db))).id, 'v03');   // another type is fine
  await assert.rejects(fabricMaster('a@x.com', o({ name: '', type: 'rfd' }), deps(db)), /Enter the vendor name/);
  await assert.rejects(fabricMaster('a@x.com', o({ name: 'N', type: 'nope' }), deps(db)), /Choose a vendor type/);
  await assert.rejects(fabricMaster('a@x.com', o({ name: 'N', type: 'run', phone: '123' }), deps(db)), /10 digits/);
  await assert.rejects(fabricMaster('a@x.com', o({ name: 'N', type: 'run', gstin: 'BAD' }), deps(db)), /GSTIN is 15/);
});

test('fabric SKU rows: the page checks, in order', () => {
  const taken = new Set(['RBP004']);
  assert.equal(fsManualCheck(sku(), taken, null).rec.brand, 'RBP');
  assert.equal(fsManualCheck(sku(), taken, null).rec.dir, 'Vertical');
  assert.match(fsManualCheck(sku({ sku: '' }), taken, null).err!, /Put in the fabric SKU/);
  assert.match(fsManualCheck(sku({ sku: 'a b' }), taken, null).err!, /letters, digits and dashes/);
  assert.match(fsManualCheck(sku({ sku: 'rbp004' }), taken, null).err!, /already in the catalogue/);
  assert.match(fsManualCheck(sku({ brand: 'xyz' }), taken, null).err!, /brand is CPC or Ridhi/);
  assert.match(fsManualCheck(sku({ colour: '' }), taken, null).err!, /put in the colour/);
  assert.match(fsManualCheck(sku({ fabric: '' }), taken, null).err!, /put in the fabric/);
  assert.match(fsManualCheck(sku({ dir: 'x' }), taken, null).err!, /Vertical or Horizontal/);
  assert.match(fsManualCheck(sku({ side: 'top' }), taken, null).err!, /Front or Back/);
  assert.equal(fsManualCheck(sku({ side: 'BACK' }), taken, null).rec.side, 'Back');
  assert.match(fsManualCheck(sku(), taken, new Set(['NEW-1'])).err!, /in the sheet twice/);
});

test('skuAdd / skuEdit: add, repeat, already added, built refused, edit keeps who added it', async () => {
  const db = fakeTxDb(START());
  const r = await fabricMaster('m@x.com', X('skuAdd', { values: sku() }), deps(db));
  assert.equal(r.sku, 'NEW-1'); assert.equal(r.added, true);
  const row = db.store['pt_masters/fabricSku/NEW-1'];
  assert.equal(row.colour, 'Blue'); assert.equal(row.addedBy, 'm@x.com'); assert.equal(row.editedBy, undefined);
  const w = db.writes();
  assert.equal((await fabricMaster('m@x.com', X('skuAdd', { values: sku() }), deps(db))).repeat, true); assert.equal(db.writes(), w);
  const o = (op: string, values: any, extra: any = {}) => ({ requestId: 'req-' + Math.random().toString(36).slice(2, 10), op: op as any, values, ...extra });
  await assert.rejects(fabricMaster('m@x.com', o('skuAdd', sku({ sku: 'hand-1' })), deps(db)), /already added — find it in the list and press Edit/);
  await assert.rejects(fabricMaster('m@x.com', o('skuAdd', sku({ sku: 'CPCSF100-V-82' })), deps(db)), /built from the master database/);
  const e = await fabricMaster('m@x.com', o('skuEdit', sku({ sku: 'ignored', colour: 'Green', fabric: 'Sheeting 62' }), { sku: 'hand-1' }), deps(db));
  assert.equal(e.added, false);
  const h = db.store['pt_masters/fabricSku/HAND-1'];
  assert.equal(h.colour, 'Green'); assert.equal(h.addedBy, 'a@x.com'); assert.equal(h.editedBy, 'm@x.com'); assert.equal(h.sku, 'HAND-1');
  await assert.rejects(fabricMaster('m@x.com', o('skuEdit', sku(), { sku: 'GONE-1' }), deps(db)), /not on the list any more/);
  await assert.rejects(fabricMaster('m@x.com', o('skuEdit', sku({ colour: '' }), { sku: 'HAND-1' }), deps(db)), /put in the colour/);
  await assert.rejects(fabricMaster('m@x.com', o('skuEdit', sku(), { sku: 'RBP004' }), deps(db)), /already in the catalogue/);
});

const HEAD = ['SKU', 'Brand', 'Colour code', 'Colour', 'Fabric', 'Print direction', 'Side', 'Picture URL', 'Note'];

test('skuSheet: header found, new added, existing updated, all or nothing, repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const sheet = [['Fabric SKUs for printing'], HEAD, ['CPCSF999-V-62', 'CPC', '999', 'Blue', 'Sheeting 62', 'Vertical', '', '', ''], [], ['hand-1', 'CPC', '', 'Pink', 'Sheeting 62', 'Vertical', '', '', 'n']];
  const r = await fabricMaster('m@x.com', X('skuSheet', { sheet }), deps(db));
  assert.deepEqual([r.added, r.updated], [1, 1]);
  assert.equal(db.store['pt_masters/fabricSku/CPCSF999-V-62'].colour, 'Blue');
  assert.equal(db.store['pt_masters/fabricSku/HAND-1'].colour, 'Pink'); assert.equal(db.store['pt_masters/fabricSku/HAND-1'].addedBy, 'a@x.com');
  const w = db.writes();
  assert.equal((await fabricMaster('m@x.com', X('skuSheet', { sheet }), deps(db))).repeat, true); assert.equal(db.writes(), w);

  const db2 = fakeTxDb(START());
  const bad = [HEAD, ['OK-1', '', '', 'Blue', 'Cambric', '', '', '', ''], ['OK-1', '', '', 'Blue', 'Cambric', '', '', '', ''], ['RBP004', '', '', 'Blue', 'Cambric', '', '', '', ''], ['X-2', 'zzz', '', 'Blue', 'Cambric', '', '', '', '']];
  await assert.rejects(fabricMaster('m@x.com', X('skuSheet', { sheet: bad }), deps(db2)), (e: any) =>
    /3 row\(s\) need fixing — nothing has been saved/.test(e.message) && /row 3: OK-1 is in the sheet twice/.test(e.message) && /row 4: RBP004 is already in the catalogue/.test(e.message));
  assert.equal(db2.writes(), 0); assert.equal(db2.store['pt_masters/fabricSku/OK-1'], undefined);
  await assert.rejects(fabricMaster('m@x.com', X('skuSheet', { sheet: [['a', 'b'], ['c', 'd']] }), deps(db2)), /No header row with SKU and Fabric/);
  await assert.rejects(fabricMaster('m@x.com', X('skuSheet', { sheet: [HEAD, []] }), deps(db2)), /nothing to save/);
  assert.equal(fsManualPlan([['Fabric SKU', 'Fabric Type', 'Color', 'Remarks'], ['Q-1', 'Cambric', 'Red', 'hi']], new Set(), new Set()).add[0].note, 'hi');
});

test('a changed row stops the save and nothing is written', async () => {
  const db = fakeTxDb(START(), { casChanged: true });
  await assert.rejects(fabricMaster('m@x.com', X('skuSheet', { sheet: [HEAD, ['N-1', '', '', 'Blue', 'Cambric', '', '', '', '']] }), deps(db)), /Someone else changed fabric SKU N-1/);
  assert.equal(db.store['pt_masters/fabricSku/N-1'], undefined);
});
