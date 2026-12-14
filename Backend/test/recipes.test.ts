import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recipes, checkRecipes } from '../src/erp/actions/recipes.ts';
import { MDB_NO_EDIT } from '../src/erp/actions/master-database.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const TREC = 'pt_masters/recipe/tablecloth|square|60x60';
const START = () => ({
  'pt_masterDB/mdb_1': { sku: 'A-1', articleType: 'Tablecloth', subtype: 'Square', color: 'Blue', size: '60x60', fabric: '', consumption: null, isZip: false, cuttingRequired: true },
  'pt_masterDB/mdb_2': { sku: 'A-2', articleType: 'Tablecloth', subtype: 'Square', color: 'Red', size: '60 X 60', fabric: 'Old Cloth', consumption: 2.7, isZip: true, chainLength: 18, zipQty: 1, cuttingRequired: true },
  'pt_masterDB/mdb_3': { sku: 'B-1', articleType: 'Cushion', subtype: 'Sq', size: '16x16', consumption: 1.2, isZip: false },
  'pt_masterDB/mdb_4': { sku: 'B-2', articleType: 'Cushion', subtype: 'Sq', size: '16x16', consumption: 1.2, isZip: false },
  'pt_masterDB/mdb_5': { sku: 'C-1', articleType: 'Runner', subtype: 'Plain', size: '10x10', consumption: 1.0 },
  'pt_masterDB/mdb_6': { sku: 'C-2', articleType: 'Runner', subtype: 'Plain', size: '10x10', consumption: 2.0 },
  [TREC]: { articleType: 'Tablecloth', subtype: 'Square', size: '60 X 60', fabric: 'Sheeting 82', consumption: '2.8', isZip: 'no', cuttingRequired: 'yes' },
  'pt_masters/fabricType/f1': { desc: 'Sheeting 82', active: true },
  'pt_masters/fabricType/f2': { desc: 'Poplin' },
  'pt_masters/fabricType/f3': { desc: 'Old', active: false },
});
const deps = (db: any, perms: any = { mdbEdit: true }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const X = (op: string, o: any = {}) => ({ requestId: 'req-12345678', op: op as any, ...o });
const TREC_IN = (o: any = {}) => ({ articleType: 'Tablecloth', subtype: 'Square', size: '60x60', ...o });

test('input words and rights', async () => {
  assert.match(checkRecipes({ requestId: 'short', op: 'save' }), /no id/);
  assert.match(checkRecipes(X('zap')), /save a recipe, seed/);
  assert.match(checkRecipes(X('save')), /recipe is missing/);
  assert.match(checkRecipes(X('upload', { entries: [] })), /no rows/);
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }, { prodEdit: true }]) await assert.rejects(recipes('m@x.com', X('seed'), deps(db, p)), new RegExp(MDB_NO_EDIT.slice(0, 30)));
  assert.equal(db.writes(), 0);
  await assert.rejects(recipes('m@x.com', X('save', { rec: { articleType: 'T' } }), deps(db)), /needs an article, a subtype and a size/);
});

test('save: every box checked, metres to 2 places, blanks of the SKUs filled, a repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const bad = (o: any, re: RegExp) => assert.rejects(recipes('m@x.com', X('save', { rec: TREC_IN(o) }), deps(db)), re);
  await bad({ fabric: 'Nope' }, /not in the Fabric Type master/);
  await bad({ consumption: '-1' }, /must not be negative/);
  await bad({ consumption: 'lots' }, /must be a number/);
  await bad({ packType: 'sack' }, /Polythene or Box/);
  await bad({ isZip: 'maybe' }, /must be yes or no/);
  assert.equal(db.writes(), 0);
  const r = await recipes('m@x.com', X('save', { rec: TREC_IN({ fabric: 'poplin', consumption: '2.456', isZip: 'no', cuttingRequired: 'yes', packType: 'box', packOf: '' }) }), deps(db));
  assert.equal(r.key, 'tablecloth|square|60x60'); assert.deepEqual(r.filled, { skus: 2, fields: 4 });   // A-1 fabric + consumption + packType, A-2 packType
  const rec = db.store[TREC];                                   // the path it already had, not a second copy
  assert.equal(rec.fabric, 'Poplin'); assert.equal(rec.consumption, '2.46'); assert.equal(rec.packType, 'Box'); assert.equal(rec.editedBy, 'm@x.com'); assert.ok(!('packOf' in rec));
  assert.equal(db.store['pt_masterDB/mdb_1/fabric'], 'Poplin'); assert.equal(db.store['pt_masterDB/mdb_1/consumption'], 2.46);
  assert.equal(db.store['pt_masterDB/mdb_2/fabric'], undefined);   // a SKU that says something keeps it
  assert.equal(db.store['pt_masterDB/mdb_2/consumption'], undefined);
  const w = db.writes();
  assert.equal((await recipes('m@x.com', X('save', { rec: TREC_IN({ fabric: 'poplin' }) }), deps(db))).repeat, true); assert.equal(db.writes(), w);
});

test('seed: only where the SKUs agree, one write, a recipe that says something is kept, a repeat is fine', async () => {
  const db = fakeTxDb(START());
  const c0 = db.commits();
  const r = await recipes('m@x.com', X('seed'), deps(db));
  assert.equal(db.commits() - c0, 1); assert.ok(r.combos >= 3); assert.ok(r.skipped >= 1);
  const cush = db.store['pt_masters/recipe/cushion|sq|16x16'];
  assert.equal(cush.consumption, '1.2'); assert.equal(cush.isZip, 'no'); assert.equal(cush.seededBy, 'm@x.com');
  assert.ok(!('consumption' in db.store['pt_masters/recipe/runner|plain|10x10']));        // 1.0 against 2.0 is a question, not decided here
  assert.equal(db.store[TREC].fabric, 'Sheeting 82'); assert.equal(db.store[TREC].consumption, '2.8');
  const w = db.writes();
  assert.equal((await recipes('m@x.com', X('seed'), deps(db))).repeat, true); assert.equal(db.writes(), w);
  await assert.rejects(recipes('m@x.com', X('seed', { requestId: 'req-22222222' }), deps(db)), /nothing to seed/);
  const stale = fakeTxDb(START());
  await assert.rejects(recipes('m@x.com', X('seed', { expect: { combos: 99 } }), deps(stale)), /nothing was written/);
  assert.equal(stale.writes(), 0);
});

test('upload: plan worked out again, set and change apart, refused rows named, blanks filled after', async () => {
  const db = fakeTxDb(START());
  const entries = [
    { articleType: 'Cushion', subtype: 'Sq', size: '16 × 16', row: 2, vals: { consumption: '1.2345', fabric: 'poplin', isZip: 'maybe' } },
    { articleType: 'Tablecloth', subtype: 'Square', size: '60x60', row: 3, vals: { fabric: 'Poplin', consumption: '2.8', packType: 'Box', ruffleMeters: '' } },
    { articleType: 'Nothing', subtype: 'X', size: '1x1', row: 4, vals: { fabric: 'Poplin' } },
    { articleType: 'Cushion', subtype: 'Sq', size: '16x16', row: 5, vals: { fabric: 'Zzz' } },
  ];
  await assert.rejects(recipes('m@x.com', X('upload', { entries, expect: { set: 99 } }), deps(db)), /nothing was written/);
  assert.equal(db.writes(), 0);
  const r = await recipes('m@x.com', X('upload', { entries, expect: { set: 3, change: 1 } }), deps(db));
  assert.equal(r.set, 3); assert.equal(r.change, 1); assert.equal(r.combos, 2); assert.equal(r.skipped.length, 3);
  assert.match(r.skipped.map((x: any) => x.why).join('|'), /yes or no.*no SKU in the catalogue|no SKU in the catalogue.*yes or no/);
  const cush = db.store['pt_masters/recipe/cushion|sq|16x16'];
  assert.equal(cush.consumption, '1.23'); assert.equal(cush.fabric, 'Poplin'); assert.equal(cush.uploadedBy, 'm@x.com'); assert.ok(!('isZip' in cush));
  assert.equal(db.store[TREC].fabric, 'Poplin'); assert.equal(db.store[TREC].packType, 'Box');
  assert.deepEqual(r.filled, { skus: 4, fields: 6 });
  assert.equal(db.store['pt_masterDB/mdb_3/fabric'], 'Poplin'); assert.equal(db.store['pt_masterDB/mdb_3/consumption'], undefined);   // 1.2 stays: Apply changes those
  assert.equal(db.store['pt_masterDB/mdb_2/packType'], 'Box');
  const w = db.writes();
  assert.equal((await recipes('m@x.com', X('upload', { entries }), deps(db))).repeat, true); assert.equal(db.writes(), w);
  const refused = fakeTxDb(START());
  await assert.rejects(recipes('m@x.com', X('upload', { entries: [entries[2]] }), deps(refused)), /Nothing written\. 1 row\(s\) refused: row 4/);
  assert.equal(refused.writes(), 0);
  const same = await recipes('m@x.com', X('upload', { requestId: 'req-33333333', entries: [{ articleType: 'Tablecloth', subtype: 'Square', size: '60x60', vals: { fabric: 'sheeting 82' } }] }), deps(fakeTxDb(START())));
  assert.equal(same.nothing, true);
});

test('apply: blanks filled, values changed, yes/no stored as true/false, fill-only and expect, a repeat finds nothing', async () => {
  const db = fakeTxDb(START());
  const only = await recipes('m@x.com', X('apply', { blanksOnly: true, expect: { fill: 2 } }), deps(db));
  assert.deepEqual([only.fill, only.change], [2, 0]);
  assert.equal(db.store['pt_masterDB/mdb_1/fabric'], 'Sheeting 82'); assert.equal(db.store['pt_masterDB/mdb_1/consumption'], 2.8);
  assert.equal(db.store['pt_masterDB/mdb_2/fabric'], undefined);
  const w1 = db.writes();
  await assert.rejects(recipes('m@x.com', X('apply', { requestId: 'req-22222222', expect: { fill: 0, change: 1 } }), deps(db)), /nothing was written/);
  assert.equal(db.writes(), w1);
  const all = await recipes('m@x.com', X('apply', { requestId: 'req-33333333', expect: { fill: 0, change: 3 } }), deps(db));
  assert.deepEqual([all.fill, all.change, all.skus], [0, 3, 1]);
  assert.equal(db.store['pt_masterDB/mdb_2/fabric'], 'Sheeting 82'); assert.equal(db.store['pt_masterDB/mdb_2/consumption'], 2.8);
  assert.strictEqual(db.store['pt_masterDB/mdb_2/isZip'], false);           // the page wrote the word "no"; here a real false
  assert.ok(db.writes() > w1);
  const w2 = db.writes();
  const again = await recipes('m@x.com', X('apply', { requestId: 'req-44444444' }), deps(db));
  assert.equal(again.nothing, true); assert.equal(db.writes(), w2);
  const keyed = fakeTxDb(START());
  const k = await recipes('m@x.com', X('apply', { keys: ['cushion|sq|16x16'] }), deps(keyed));
  assert.equal(k.nothing, true); assert.equal(keyed.writes(), 0);
});
