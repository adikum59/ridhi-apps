import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skuCodes, skcFull, checkSkc, skcUploadPlan, validateAgainstMasters } from '../src/erp/actions/sku-codes.ts';
import { MDB_NO_EDIT } from '../src/erp/actions/master-database.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const START = () => ({
  'pt_masters/skuCode/s1': { article: 'Tablecloth', subtype: 'Square', size: '60x60', base: 'RTC-6060', by: 'old@x.com' },
  'pt_masters/skuCode/s2': { article: 'Cushion Cover', subtype: 'Square', size: '16x16', base: 'R-BB-' },
  'pt_masters/skuCode/s3': { article: 'Table Runner', subtype: 'Plain', size: '8 ft', base: 'RTME--8' },
  'pt_masters/skuCode/s4': { article: 'Tablecloth', subtype: 'Round', size: '72 Round', base: 'CPC-72R', brand: 'CPC' },
  'pt_masters/articleType/r0': { code: 'TABLECLOTH', desc: 'Tablecloth', active: true },
  'pt_masters/articleType/r1': { code: 'CUSHION COVER', desc: 'Cushion Cover', active: true },
  'pt_masters/articleType/r2': { code: 'TABLE RUNNER', desc: 'Table Runner', active: true },
  'pt_masters/colour/r0': { code: 'BLUE', desc: 'Blue', active: true },
  'pt_masters/colour/r1': { code: 'RED', desc: 'Red', active: true },
  'pt_masters/recipe/tablecloth|square|60x60': { articleType: 'Tablecloth', subtype: 'Square', size: '60 X 60', fabric: 'Recipe Cloth', consumption: '2.456', packType: 'box', isZip: 'no' },
  'pt_masterDB/m1': { sku: 'RTC111-6060', articleType: 'Tablecloth', subtype: 'Square', color: 'Blue', size: '60x60', brand: 'Ridhi', fabric: 'Sheeting',
    consumption: 2.1, cuttingRequired: true, isZip: false, asin: 'B0AAAAAAAA', parentAsin: 'B0BBBBBBBB', imageUrl: 'blue.jpg', isCustom: false },
  'pt_masterDB/m2': { sku: 'R-BB-111', articleType: 'Cushion Cover', subtype: 'Square', color: 'Blue', size: '16x16', brand: 'Ridhi', fabric: 'Poplin', consumption: 0.5, isCustom: false },
  'pt_masterDB/m3': { sku: 'RTME-327-8', articleType: 'Table Runner', subtype: 'Plain', color: 'Red', size: '8 ft', brand: 'Ridhi', isCustom: false },
  'pt_masterDB/m4': { sku: 'CPC038-60120', articleType: 'Tablecloth', subtype: 'Rectangle', color: 'Blue', size: '60x120', brand: 'CPC', fabric: 'CPC Cloth', consumption: 3, isCustom: false },
  'pt_customSkus/c1': { sku: 'R-BB-327', color: 'Mauve', articleType: 'Cushion Cover' },
});
const deps = (db: any, perms: any = { mdbEdit: true }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const X = (op: string, o: any = {}) => ({ requestId: 'req-12345678', op: op as any, ...o });
const ME = 'm@x.com';
const baseRows = (db: any) => Object.entries<any>(db.store).filter(([k]) => k.startsWith('pt_masters/skuCode/'));
const newSkus = (db: any) => Object.entries<any>(db.store).filter(([k]) => /^pt_masterDB\/mdb_/.test(k));

test('a colour code goes into a base code the four ways', () => {
  assert.equal(skcFull('RTC-6060', '327'), 'RTC327-6060');
  assert.equal(skcFull('R-BB-', '327'), 'R-BB-327');
  assert.equal(skcFull('RTME--8', '327'), 'RTME-327-8');
  assert.equal(skcFull('rcnb', '327'), 'RCNB327');
  assert.equal(skcFull('', '327'), ''); assert.equal(skcFull('RTC-6060', ' '), '');
});

test('input words', () => {
  assert.match(checkSkc({ requestId: 'short', op: 'save' }), /no id/);
  assert.match(checkSkc(X('zap')), /save a base code/);
  assert.match(checkSkc(X('delete')), /Which base code/);
  assert.match(checkSkc(X('delete', { key: 'a/b' })), /not valid/);
  assert.match(checkSkc(X('save')), /values are missing/);
  assert.match(checkSkc(X('upload', { entries: [] })), /no base codes/);
  assert.match(checkSkc(X('upload', { entries: Array.from({ length: 2001 }, () => ({ base: 'A' })) })), /split it/);
  assert.match(checkSkc(X('create', { code: '3 2/7' })), /digits and dashes/);
  assert.equal(checkSkc(X('create', { colour: 'Blue', code: '327', brand: 'Ridhi' })), '');
});

test('rights: admin or mdbEdit, never a vendor, nobody else', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }, { vendor: true, mdbEdit: true }, { prodEdit: true }])
    await assert.rejects(skuCodes(ME, X('save', { values: { article: 'A', subtype: 'B', base: 'ABC-1' } }), deps(db, p)), new RegExp(MDB_NO_EDIT.slice(0, 30)));
  assert.equal(db.writes(), 0);
  await skuCodes(ME, X('save', { values: { article: 'A', subtype: 'B', base: 'ABC-1' } }), deps(db, { admin: true }));
  assert.equal(db.writes(), 1);
});

test('save: add, repeat writes nothing, the page checks in its order', async () => {
  const db = fakeTxDb(START());
  const v = { article: ' Tablecloth ', subtype: 'Hexagon', size: '70x70', base: 'rtx-7070' };
  const r = await skuCodes(ME, X('save', { values: v }), deps(db));
  assert.equal(r.base, 'RTX-7070'); assert.equal(r.repeat, false);
  const rec = db.store['pt_masters/skuCode/' + r.key];
  assert.deepEqual({ ...rec, at: 0 }, { article: 'Tablecloth', subtype: 'Hexagon', size: '70x70', base: 'RTX-7070', by: ME, at: 0 });
  assert.ok(!('brand' in rec));                       // Ridhi's rows carry no brand
  const w = db.writes();
  const again = await skuCodes(ME, X('save', { values: v }), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
  await assert.rejects(skuCodes(ME, X('save', { requestId: 'req-2-aaaaaa', values: { ...v, base: '' } }), deps(db)), /Type the base code\./);
  await assert.rejects(skuCodes(ME, X('save', { requestId: 'req-2-aaaaaa', values: { ...v, subtype: ' ' } }), deps(db)), /Article and subtype are both needed\./);
  await assert.rejects(skuCodes(ME, X('save', { requestId: 'req-2-aaaaaa', values: { ...v, base: 'RTC327-6060' } }), deps(db)), /looks like a full SKU/);
  assert.equal((await skuCodes(ME, X('save', { requestId: 'req-3-aaaaaa', values: { ...v, base: 'RTME--8x' } }), deps(db))).repeat, false);   // a double dash is a base, whatever digits come after
  await assert.rejects(skuCodes(ME, X('save', { requestId: 'req-2-aaaaaa', values: { ...v, base: 'rtc-6060' } }), deps(db)), /RTC-6060 is already the base code of Tablecloth · Square · 60x60\./);
});

test('save: a brand other than Ridhi is written; a change keeps the brand and what is not shown', async () => {
  const db = fakeTxDb(START());
  const c = await skuCodes(ME, X('save', { brand: 'CPC', values: { article: 'Tablecloth', subtype: 'Square', size: '60x120', base: 'CPC-60120' } }), deps(db));
  assert.equal(db.store['pt_masters/skuCode/' + c.key].brand, 'CPC');
  const r = await skuCodes(ME, X('save', { requestId: 'req-9-aaaaaa', key: 's4', values: { article: 'Tablecloth', subtype: 'Round', size: '72 Round x', base: 'CPC-72R' } }), deps(db));
  assert.equal(r.key, 's4'); const rec = db.store['pt_masters/skuCode/s4'];
  assert.equal(rec.brand, 'CPC'); assert.equal(rec.size, '72 Round x'); assert.equal(rec.by, ME);
  // editing s1 with its own base is not a duplicate of itself; a row that is gone is refused, not made again
  await skuCodes(ME, X('save', { requestId: 'req-8-aaaaaa', key: 's1', values: { article: 'Tablecloth', subtype: 'Square', size: '60 x 60', base: 'RTC-6060' } }), deps(db));
  assert.equal(db.store['pt_masters/skuCode/s1'].size, '60 x 60');
  await assert.rejects(skuCodes(ME, X('save', { requestId: 'req-7-aaaaaa', key: 'zzz', values: { article: 'A', subtype: 'B', base: 'NEW-1' } }), deps(db)), /not on the list any more/);
  assert.ok(!('pt_masters/skuCode/zzz' in db.store));
  // moving s1 onto another row's base is refused
  await assert.rejects(skuCodes(ME, X('save', { requestId: 'req-6-aaaaaa', key: 's1', values: { article: 'A', subtype: 'B', base: 'R-BB-' } }), deps(db)), /R-BB- is already the base code of Cushion Cover/);
});

test('delete: the row only; gone already is fine', async () => {
  const db = fakeTxDb(START());
  const r = await skuCodes(ME, X('delete', { key: 's2' }), deps(db));
  assert.equal(r.removed, 1); assert.ok(!('pt_masters/skuCode/s2' in db.store));
  assert.equal(db.store['pt_masterDB/m2'].sku, 'R-BB-111');           // SKUs already made stay
  const w = db.writes();
  const again = await skuCodes(ME, X('delete', { key: 's2' }), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
});

test('upload plan: add, change, and the rows it cannot take are named', () => {
  const stored: [string, any][] = [['s1', { article: 'Tablecloth', subtype: 'Square', size: '60x60', base: 'RTC-6060', brand: 'CPC' }]];
  const p = skcUploadPlan([
    { row: 3, article: 'A', subtype: 'B', size: '1', base: 'new-1' }, { row: 4, article: 'A', subtype: 'B', size: '1', base: 'NEW-1' },
    { row: 5, article: '', subtype: 'B', base: 'X-1' }, { row: 6, article: 'A', subtype: 'B', base: '' },
    { row: 7, article: 'Tablecloth', subtype: 'Square', size: '60x61', base: 'rtc-6060' }, { row: 8, article: 'Tablecloth', subtype: 'Square', size: '60x60', base: 'RTC-6060' },
  ], stored);
  assert.deepEqual(p.add, [{ article: 'A', subtype: 'B', size: '1', base: 'NEW-1' }]);
  assert.deepEqual(p.change, [{ _key: 's1', article: 'Tablecloth', subtype: 'Square', size: '60x61', base: 'RTC-6060' }]);
  assert.deepEqual(p.skip.map(x => x.row + ':' + x.why), ['4:NEW-1 is on the sheet twice', '5:no article or subtype', '6:no base code', '8:RTC-6060 is on the sheet twice']);
});

test('upload: the plan is made again on the server, written together, a repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const entries = [
    { row: 3, article: 'Pillow', subtype: 'Sq', size: '16x16', base: 'rpl-16' },
    { row: 4, article: 'Pillow', subtype: 'Sq', size: '18x18', base: 'RPL-18' },
    { row: 5, article: 'Tablecloth', subtype: 'Round', size: '72 Round', base: 'CPC-72R' },       // changes nothing
    { row: 6, article: 'Tablecloth', subtype: 'Round', size: '72 Round new', base: 'cpc-72r' },   // duplicate on the sheet: refused
    { row: 7, article: '', subtype: 'Sq', size: '1', base: 'BAD-1' },
    { row: 8, article: 'Table Runner', subtype: 'Plain', size: '9 ft', base: 'RTME--8' },       // change; keeps nothing else to keep
  ];
  const r = await skuCodes(ME, X('upload', { entries }), deps(db));
  assert.equal(r.added, 2); assert.equal(r.changed, 1); assert.deepEqual(r.skipped.map((x: any) => x.row), [6, 7]);
  assert.equal(db.writes(), 3); assert.equal(db.commits(), 1);
  assert.equal(db.store['pt_masters/skuCode/s3'].size, '9 ft'); assert.equal(db.store['pt_masters/skuCode/s3'].by, ME);
  assert.equal(baseRows(db).length, 6);
  const w = db.writes();
  const again = await skuCodes(ME, X('upload', { entries }), deps(db));
  assert.equal(again.added, 0); assert.equal(again.changed, 0); assert.equal(db.writes(), w);
});

test('upload: a change keeps the brand on the row', async () => {
  const db = fakeTxDb(START());
  await skuCodes(ME, X('upload', { entries: [{ row: 2, article: 'Tablecloth', subtype: 'Round', size: '72 Round X', base: 'CPC-72R' }] }), deps(db));
  assert.equal(db.store['pt_masters/skuCode/s4'].brand, 'CPC'); assert.equal(db.store['pt_masters/skuCode/s4'].size, '72 Round X');
});

test('masters check: a master that is empty is skipped; a value in the master database counts', () => {
  const masters = { colour: { r0: { code: 'BLUE', desc: 'Blue' } } };
  assert.deepEqual(validateAgainstMasters('Anything', 'Sub', 'Blue', '1x1', masters, []), []);
  assert.deepEqual(validateAgainstMasters('A', 'S', 'Pink', '1x1', masters, []), ['Colour "Pink" is not in the masters']);
  assert.deepEqual(validateAgainstMasters('A', 'S', 'pink', '1x1', masters, [{ color: 'Pink' }]), []);
});

test('create: a new colour makes the free SKUs, skips the taken and the custom ones, joins the Colour master in the same save', async () => {
  const db = fakeTxDb(START());
  const r = await skuCodes(ME, X('create', { colour: 'sage  leaf green', code: '327', brand: 'Ridhi' }), deps(db));
  assert.equal(r.created, 1); assert.equal(r.skus[0].sku, 'RTC327-6060'); assert.equal(r.skus[0].from, 'RTC111-6060');
  assert.equal(r.newColour, true); assert.equal(r.colour, 'Sage Leaf Green'); assert.equal(r.colourKey, 'r2');
  assert.deepEqual(r.skipped.map((x: any) => x.full).sort(), ['R-BB-327', 'RTME-327-8']);
  assert.match(r.skipped.find((x: any) => x.full === 'RTME-327-8').why, /already Red — its SKU, left as it is/);
  assert.match(r.skipped.find((x: any) => x.full === 'R-BB-327').why, /Custom SKUs list \(Mauve\)/);
  const rec = db.store['pt_masterDB/mdb_' + Object.keys(db.store).find(k => k.startsWith('pt_masterDB/mdb_'))!.split('mdb_')[1]];
  assert.equal(rec.sku, 'RTC327-6060'); assert.equal(rec.color, 'Sage Leaf Green'); assert.equal(rec.brand, 'Ridhi'); assert.equal(rec.isCustom, false);
  assert.equal(rec.fabric, 'Sheeting');            // copied from the sibling, the recipe only fills blanks
  assert.equal(rec.consumption, 2.1);
  assert.equal(rec.packType, 'Box');               // blank in the sibling: the recipe fills it
  assert.equal(rec.imageUrl, ''); assert.ok(!('asin' in rec) && !('parentAsin' in rec) && !('_key' in rec));
  const col = db.store['pt_masters/colour/r2'];
  assert.equal(col.desc, 'Sage Leaf Green'); assert.equal(col.code, 'SAGE LEAF GREEN'); assert.equal(col.active, true); assert.equal(col.createdBy, ME);
  assert.match(col.addedFrom, /colour code 327/);
  assert.equal(db.commits(), 1);
  // the same request again writes nothing; a new request finds nothing left to make
  const w = db.writes();
  assert.equal((await skuCodes(ME, X('create', { colour: 'sage  leaf green', code: '327', brand: 'Ridhi' }), deps(db))).repeat, true);
  assert.equal(db.writes(), w);
  await assert.rejects(skuCodes(ME, X('create', { requestId: 'req-2-aaaaaa', colour: 'Sage Leaf Green', code: '327', brand: 'Ridhi' }), deps(db)), /Nothing to create/);
  assert.equal(db.writes(), w);
});

test('create: an existing colour keeps its spelling and is not added again; every base row makes a SKU', async () => {
  const db = fakeTxDb(START());
  const r = await skuCodes(ME, X('create', { colour: 'BLUE', code: '555', brand: 'Ridhi' }), deps(db));
  assert.equal(r.newColour, false); assert.equal(r.colour, 'Blue'); assert.equal(r.created, 3);
  assert.deepEqual(r.skus.map((x: any) => x.sku).sort(), ['R-BB-555', 'RTC555-6060', 'RTME-555-8']);
  assert.ok(!('pt_masters/colour/r2' in db.store));
  assert.ok(newSkus(db).every(([, v]) => v.color === 'Blue'));
  const tr = newSkus(db).find(([, v]) => v.sku === 'RTME-555-8')![1];
  assert.equal(tr.size, '8 ft'); assert.equal(tr.brand, 'Ridhi');
});

test('create: a brand with no saved base rows gets them from its own SKUs in the master', async () => {
  const st = START(); delete (st as any)['pt_masters/skuCode/s4'];     // CPC has no saved base rows now
  const db = fakeTxDb(st);
  const r = await skuCodes(ME, X('create', { colour: 'Red', code: '500', brand: 'cpc' }), deps(db));
  assert.equal(r.created, 1); assert.equal(r.skus[0].sku, 'CPC500-60120'); assert.equal(r.skus[0].from, 'CPC038-60120');
  const rec = newSkus(db)[0][1];
  assert.equal(rec.brand, 'cpc'); assert.equal(rec.fabric, 'CPC Cloth'); assert.equal(rec.size, '60x120'); assert.equal(rec.subtype, 'Rectangle');
});

test('create: a brand with its own saved rows uses only those', async () => {
  const db = fakeTxDb(START());
  const r = await skuCodes(ME, X('create', { colour: 'Red', code: '88', brand: 'CPC' }), deps(db));
  assert.equal(r.created, 1); assert.equal(r.skus[0].sku, 'CPC88-72R');
  assert.equal(newSkus(db)[0][1].size, '72 Round');          // no sibling for it: made from the base row alone, cutting required by default
  assert.equal(newSkus(db)[0][1].cuttingRequired, true);
});

test('create: words for what is missing, and a base row that cannot make a SKU is named', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(skuCodes(ME, X('create', { colour: 'Blue', code: '1' }), deps(db)), /Type the brand\./);
  await assert.rejects(skuCodes(ME, X('create', { code: '1', brand: 'Ridhi' }), deps(db)), /Pick the colour\./);
  await assert.rejects(skuCodes(ME, X('create', { colour: 'Blue', brand: 'Ridhi' }), deps(db)), /Type the colour code\./);
  assert.equal(db.writes(), 0);
  const st = START(); (st as any)['pt_masters/skuCode/s5'] = { article: 'Tablecloth', subtype: 'Square', size: '', base: 'RNS-1' };
  (st as any)['pt_masters/skuCode/s6'] = { article: 'Unknown Thing', subtype: 'Square', size: '1x1', base: 'RUN-1' };
  const db2 = fakeTxDb(st);
  const r = await skuCodes(ME, X('create', { colour: 'Blue', code: '555', brand: 'Ridhi' }), deps(db2));
  const why = (f: string) => r.skipped.find((x: any) => x.full === f).why;
  assert.match(why('RNS555-1'.replace('RNS555-1', 'RNS555-1')) || '', /no size/);
  assert.match(why('RUN555-1'), /Article type "Unknown Thing" is not in the masters/);
});

test('create: a repeat after a failed save writes nothing, and one failed check saves nothing', async () => {
  const db = fakeTxDb(START(), { casChanged: true });
  await assert.rejects(skuCodes(ME, X('create', { colour: 'Brand New', code: '9', brand: 'Ridhi' }), deps(db)), /free place for the new colour/);
  assert.equal(db.writes(), 0);                         // the SKUs were not written either
  assert.ok(!newSkus(db).length);
});
