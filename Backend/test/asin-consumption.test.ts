import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asinConsumption, checkAc, consPlan, ptCutOf, fabricRolls, ruleMap, AC_NO_EDIT } from '../src/erp/actions/asin-consumption.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const ME = 'm@x.com';
const deps = (db: any, perms: any = { mdbEdit: true }, extra: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, ...extra });
const X = (op: string, o: any = {}) => ({ requestId: 'req-12345678', op: op as any, ...o });

/* ---- the cloth: fabrics, rules, rows ---- */
const FAB = {
  'pt_masters/fabricType/f1': { desc: 'Sheeting 62', code: 'SH62' },          // width from the name
  'pt_masters/fabricType/f2': { desc: 'Voil 92', code: 'V92' },
  'pt_masters/fabricType/f3': { desc: 'Cambric', code: 'CAM', widthIn: '44' },  // width typed on the master
  'pt_masters/fabricType/f4': { desc: 'Old 100', code: 'O100', active: false }, // retired: never offered
  'pt_masters/fabricType/f5': { desc: 'Canvas', code: 'CNV' },                  // no width anywhere: cannot be cut from
};
const CONS = () => ({
  ...FAB,
  'pt_masterDB/c1': { sku: 'CUSH-18', articleType: 'Cushion', subtype: 'Plain', size: '18x18', consumption: '0.5' },                 // best roll: Sheeting 62 -> 0.169 -> 0.17
  'pt_masterDB/c2': { sku: 'CUSH-18V', articleType: 'Cushion', subtype: 'Plain', size: '18x18', fabric: 'Voil 92', consumption: '' },  // named roll wins: 0.127 -> 0.13
  'pt_masterDB/c3': { sku: 'CUSH-2P', articleType: 'Cushion', subtype: 'Panelled', size: '18x18', consumption: 0.1 },                  // rule: any roll, 2 panels: 0.339 -> 0.34
  'pt_masterDB/c4': { sku: 'FREE-1', articleType: 'Apron', subtype: 'Plain', size: 'Free', consumption: 0.7 },                         // no measurement: left alone
  'pt_masterDB/c5': { sku: 'BOX-1', articleType: 'Box', subtype: 'Plain', size: '1x2x3', consumption: 0.7 },                           // three numbers: left alone
  'pt_masterDB/c6': { sku: 'SAME-1', articleType: 'Cushion', subtype: 'Plain', size: '18x18', consumption: '0.17' },                   // already carries it
  'pt_masterDB/c7': { sku: 'KEEP-1', articleType: 'Cushion', subtype: 'Plain', size: '18x18', consumption: '0.5', color: 'Red', asin: 'B0KEEPKEEP' },
  'pt_masters/printRule/r1': { articleType: 'Cushion', subtype: 'Panelled', fabric: '*', panels: 2 },
});

test('the cut: two inches margin; one number is a round; three numbers are refused', () => {
  assert.deepEqual(ptCutOf('18x18'), { w: 20, l: 20 });
  assert.deepEqual(ptCutOf('60 X 90'), { w: 62, l: 92 });
  assert.deepEqual(ptCutOf('90'), { w: 92, l: 92, round: true });
  assert.match(String(ptCutOf('').why), /no size/);
  assert.match(String(ptCutOf('Free').why), /no measurement/);
  assert.match(String(ptCutOf('1x2x3').why), /3 measurements/);
});

test('the rolls: retired and widthless ones are left out, typed width wins, narrowest first', () => {
  const rolls = fabricRolls({ a: FAB['pt_masters/fabricType/f1'], b: FAB['pt_masters/fabricType/f2'], c: FAB['pt_masters/fabricType/f3'], d: FAB['pt_masters/fabricType/f4'], e: FAB['pt_masters/fabricType/f5'] });
  assert.deepEqual(rolls.map(r => [r.fabric, r.widthIn]), [['Cambric', 44], ['Sheeting 62', 62], ['Voil 92', 92]]);
});

test('the cloth: least waste, a named roll wins, a rule with panels, nothing wide enough', () => {
  const rolls = fabricRolls({ a: FAB['pt_masters/fabricType/f1'], b: FAB['pt_masters/fabricType/f2'], c: FAB['pt_masters/fabricType/f3'] });
  const rules = ruleMap({ r1: { articleType: 'Cushion', subtype: 'Panelled', fabric: '*', panels: 2 }, r2: { articleType: 'Cushion', subtype: 'Panelled', panels: 9 } });
  const best = consPlan({ articleType: 'Cushion', subtype: 'Plain', size: '18x18' }, rolls, rules);
  assert.equal(best.fabric, 'Sheeting 62'); assert.equal(best.metres, 0.169);
  assert.equal(consPlan({ articleType: 'Cushion', subtype: 'Plain', size: '18x18', fabric: 'Voil 92' }, rolls, rules).metres, 0.127);
  assert.equal(consPlan({ articleType: 'Cushion', subtype: 'Panelled', size: '18x18' }, rolls, rules).metres, 0.339);   // the first rule for a key wins: 2 panels, not 9
  assert.match(String(consPlan({ size: '200x200' }, rolls, rules).why), /nothing is wide enough/);
  assert.match(String(consPlan({ size: '18x18' }, [], rules).why), /no fabric has a width/);
});

test('input words and rights', async () => {
  assert.match(checkAc({ requestId: 'short', op: 'asin-write' }), /no id/);
  assert.match(checkAc(X('zap')), /Say what to save/);
  assert.match(checkAc(X('asin-write', { expectCount: -1 })), /number of SKUs/);
  assert.match(checkAc(X('consumption-apply', { keys: [] })), /no SKUs on screen/);
  assert.match(checkAc(X('consumption-apply', { keys: ['a/b'] })), /not valid/);
  assert.match(checkAc(X('image-link', { items: [{ key: 'm1', url: 'javascript:alert(1)' }] })), /not a web address/);
  assert.match(checkAc(X('image-link', { items: [{ key: 'm1', url: 'https://kommodo.ai/i/abc' }] })), /not a web address/);
  assert.match(checkAc(X('image-cache', { entries: { 'A/B': 'https://x.com/a.jpg' } })), /not a SKU/);
  assert.match(checkAc(X('image-cache', { entries: { A: 'nope' } })), /web address, or "-"/);
  const db = fakeTxDb(CONS());
  for (const p of [null, {}, { vendor: true, admin: true }, { vendor: true, mdbEdit: true }, { prodEdit: true }]) {
    await assert.rejects(asinConsumption(ME, X('asin-write'), deps(db, p)), new RegExp(AC_NO_EDIT.slice(0, 30)));
  }
  await assert.rejects(asinConsumption(ME, X('image-link', { items: [{ key: 'c1', url: 'https://x.com/a.jpg' }] }), deps(db, { prodEdit: true })), new RegExp(AC_NO_EDIT.slice(0, 30)));
  await assert.rejects(asinConsumption(ME, X('consumption-apply', { keys: ['c1'] }), deps(db, { vendor: true, prodEdit: true })), new RegExp(AC_NO_EDIT.slice(0, 30)));
  assert.equal(db.writes(), 0);
});

test('consumption: only the cloth field is written, rounded to 2 places; the rest of the row is kept', async () => {
  const db = fakeTxDb(CONS());
  const r = await asinConsumption(ME, X('consumption-apply', { keys: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'] }), deps(db));
  assert.equal(r.changed, 4); assert.equal(r.blocked, 2); assert.equal(r.repeat, false);
  assert.equal(db.store['pt_masterDB/c1/consumption'], 0.17);
  assert.equal(db.store['pt_masterDB/c2/consumption'], 0.13);
  assert.equal(db.store['pt_masterDB/c3/consumption'], 0.34);
  assert.equal(db.store['pt_masterDB/c7/consumption'], 0.17);
  assert.equal(db.store['pt_masterDB/c4/consumption'], undefined);          // cannot be worked out: left alone
  assert.equal(db.store['pt_masterDB/c6/consumption'], undefined);          // already there
  assert.equal(db.store['pt_masterDB/c7'].color, 'Red'); assert.equal(db.store['pt_masterDB/c7'].asin, 'B0KEEPKEEP');
  assert.equal(r.blankBefore, 1);                                           // c2 had no figure at all
  assert.equal(r.bigMoves, 3);                                              // 0.5 -> 0.17, 0.5 -> 0.17 and 0.1 -> 0.34 move by more than a quarter
  const w = db.writes();
  const again = await asinConsumption(ME, X('consumption-apply', { keys: ['c1', 'c2', 'c3', 'c7'] }), deps(db));
  assert.equal(again.repeat, true); assert.equal(again.changed, 0); assert.equal(db.writes(), w);
});

test('consumption: a vanished key or a moved figure refuses everything; prodEdit is enough', async () => {
  const db = fakeTxDb(CONS());
  await assert.rejects(asinConsumption(ME, X('consumption-apply', { keys: ['c1', 'zzz'] }), deps(db)), /not in the master database any more/);
  await assert.rejects(asinConsumption(ME, X('consumption-apply', { keys: ['c1', 'c2'], shown: { c1: 0.5, c2: 0.13 } }), deps(db)), /not what you saw for 1 SKU/);
  assert.equal(db.writes(), 0);
  const r = await asinConsumption(ME, X('consumption-apply', { keys: ['c1', 'c2'], shown: { c1: 0.169, c2: '0.127' } }), deps(db, { prodEdit: true }));
  assert.equal(r.changed, 2);
  const none = fakeTxDb({ 'pt_masterDB/c1': { sku: 'A', size: '18x18' } });   // no fabric master at all
  const e = await asinConsumption(ME, X('consumption-apply', { keys: ['c1'] }), deps(none));
  assert.equal(e.changed, 0); assert.equal(e.blocked, 1); assert.equal(none.writes(), 0);
});

/* ---- the ASIN plan ---- */
const ASIN = () => ({
  'pt_masterDB/m1': { sku: 'S1', color: 'Blue', asin: '', parentAsin: '' },                         // blank: fill ASIN from the listings report, parent from the snapshot
  'pt_masterDB/m2': { sku: 'S2', asin: 'B0OLDOLD01', parentAsin: 'B0OLDPAR01' },                    // differs from Amazon: only with the box ticked
  'pt_masterDB/m3': { sku: 'S3', asin: '', parentAsin: '' },                                        // on neither list: nothing to give
  'pt_masterDB/m4': { sku: 'S4', asin: '', parentAsin: '' },                                        // listings report has junk, the snapshot has the ASIN, Amazon the parent
  'pt_masterDB/m5': { sku: 'S5', asin: 'B0EEEEEEE5', parentAsin: '' },                              // same as Amazon, a stand-alone listing: stays blank
  'pt_amzListings': { at: '2026-12-09T01:00:00Z', list: ['S1\tActive\tIN\tB0AAAAAAA1', 'S2\tActive\tIN\tB0BBBBBBB2', 'S4\tActive\tIN\tbad', 'S5\tActive\tIN\tB0EEEEEEE5', ''].join('\n') },
});
const REPL = [{ sku: 's1', asin: 'b0aaaaaaa1', parent: 'B0PARENT01' }, { sku: 'S4', asin: 'B0DDDDDDD4' }, { sku: 'S4', asin: 'B0ZZZZZZZZ' }];
const ask = (log: string[][] = []) => async (asins: string[]) => {
  log.push([...asins].sort());
  return { parents: { B0DDDDDDD4: 'B0PARENT04', B0OLDOLD01: 'B0OLDPAR01', B0BBBBBBB2: 'junk' } as Record<string, string>, single: ['B0EEEEEEE5', 'B0BBBBBBB2'], notFound: [] as string[] };
};

test('ASIN write: blanks are filled from Amazon, ids that differ are left, only those two fields are written', async () => {
  const db = fakeTxDb(ASIN()); const log: string[][] = [];
  const r = await asinConsumption(ME, X('asin-write', { expectCount: 2 }), deps(db, { mdbEdit: true }, { replRows: async () => REPL, askParents: ask(log) }));
  assert.equal(r.written, 2); assert.equal(r.asins, 2); assert.equal(r.parents, 2);
  assert.equal(db.store['pt_masterDB/m1/asin'], 'B0AAAAAAA1'); assert.equal(db.store['pt_masterDB/m1/parentAsin'], 'B0PARENT01');
  assert.equal(db.store['pt_masterDB/m4/asin'], 'B0DDDDDDD4'); assert.equal(db.store['pt_masterDB/m4/parentAsin'], 'B0PARENT04');   // the snapshot's first valid ASIN; its parent is asked, never taken from another ASIN
  assert.equal(db.store['pt_masterDB/m1'].color, 'Blue');
  for (const k of ['m2', 'm3', 'm5']) assert.equal(db.store[`pt_masterDB/${k}/asin`], undefined);
  assert.equal(db.store['pt_masterDB/m2/parentAsin'], undefined);
  assert.deepEqual(log[0], ['B0BBBBBBB2', 'B0DDDDDDD4', 'B0EEEEEEE5', 'B0OLDOLD01']);   // only ASINs the snapshot has no parent for are asked
  assert.equal(r.parentsErr, '');
  const w = db.writes();
  const again = await asinConsumption(ME, X('asin-write'), deps(db, { mdbEdit: true }, { replRows: async () => REPL, askParents: ask() }));
  assert.equal(again.repeat, true); assert.equal(again.written, 0); assert.equal(db.writes(), w);
});

test('ASIN write: ticking the box corrects a differing ASIN; a corrected ASIN that stands alone takes the old parent', async () => {
  const db = fakeTxDb(ASIN());
  const r = await asinConsumption(ME, X('asin-write', { fix: true }), deps(db, { admin: true }, { replRows: async () => REPL, askParents: ask() }));
  assert.equal(db.store['pt_masterDB/m2/asin'], 'B0BBBBBBB2');
  assert.equal(db.store['pt_masterDB/m2/parentAsin'], '');      // "junk" is not an ASIN, Amazon says stand-alone: the old parent goes
  assert.equal(r.written, 3);
});

test('ASIN write: a plan that moved since the button was read is refused; so is a save with no source', async () => {
  const db = fakeTxDb(ASIN());
  await assert.rejects(asinConsumption(ME, X('asin-write', { expectCount: 5 }), deps(db, { mdbEdit: true }, { replRows: async () => REPL, askParents: ask() })), /plan has changed.*saw 5.*now 2/);
  assert.equal(db.writes(), 0);
  const empty = fakeTxDb({ 'pt_masterDB/m1': { sku: 'S1' } });
  await assert.rejects(asinConsumption(ME, X('asin-write'), deps(empty, { mdbEdit: true })), /Neither Amazon's listings report nor the Replenishment snapshot could be read/);
  await assert.rejects(asinConsumption(ME, X('asin-write'), deps(empty, { mdbEdit: true }, { replRows: async () => { throw new Error('denied'); } })), /\(denied\)/);
  assert.equal(empty.writes(), 0);
});

test('ASIN write: without Amazon\'s catalogue the ASINs still go and the parents are left blank, and it says so', async () => {
  const db = fakeTxDb(ASIN());
  const r = await asinConsumption(ME, X('asin-write'), deps(db, { mdbEdit: true }, { replRows: async () => REPL }));
  assert.equal(db.store['pt_masterDB/m1/asin'], 'B0AAAAAAA1'); assert.equal(db.store['pt_masterDB/m1/parentAsin'], 'B0PARENT01');
  assert.equal(db.store['pt_masterDB/m4/asin'], 'B0DDDDDDD4'); assert.equal(db.store['pt_masterDB/m4/parentAsin'], undefined);
  assert.match(r.parentsErr, /cannot reach the Amazon backend/); assert.ok(r.parentsLeftBlank >= 1);
  const broke = fakeTxDb(ASIN());
  const r2 = await asinConsumption(ME, X('asin-write'), deps(broke, { mdbEdit: true }, { replRows: async () => REPL, askParents: async () => { throw new Error('the backend does not know this request yet'); } }));
  assert.match(r2.parentsErr, /does not know this request/); assert.equal(broke.store['pt_masterDB/m4/asin'], 'B0DDDDDDD4');
});

test('ASIN write: the listings report alone is enough, and a junk answer from the catalogue is never written', async () => {
  const db = fakeTxDb(ASIN());
  await asinConsumption(ME, X('asin-write'), deps(db, { mdbEdit: true }, { askParents: async () => ({ parents: { B0AAAAAAA1: 'bad!' } }) }));
  assert.equal(db.store['pt_masterDB/m1/asin'], 'B0AAAAAAA1'); assert.equal(db.store['pt_masterDB/m1/parentAsin'], undefined);
  assert.equal(db.store['pt_masterDB/m4/asin'], undefined);       // junk in the report and no snapshot: nothing to give
});

/* ---- pictures ---- */
test('picture by link: only imageUrl is written; blank clears; a missing row refuses everything', async () => {
  const db = fakeTxDb({ 'pt_masterDB/m1': { sku: 'S1', color: 'Blue', imageUrl: '' }, 'pt_customSkus/k1': { sku: 'CUST-1', imageUrl: 'https://old.example/a.jpg' } });
  const r = await asinConsumption(ME, X('image-link', { items: [{ key: 'm1', url: ' https://m.media-amazon.com/images/I/51abc.jpg ' }, { key: 'k1', url: '', custom: true }] }), deps(db));
  assert.equal(r.changed, 2);
  assert.equal(db.store['pt_masterDB/m1/imageUrl'], 'https://m.media-amazon.com/images/I/51abc.jpg'); assert.equal(db.store['pt_masterDB/m1'].color, 'Blue');
  assert.equal(db.store['pt_customSkus/k1/imageUrl'], '');
  const w = db.writes();
  const again = await asinConsumption(ME, X('image-link', { items: [{ key: 'm1', url: 'https://m.media-amazon.com/images/I/51abc.jpg' }] }), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
  await assert.rejects(asinConsumption(ME, X('image-link', { items: [{ key: 'm1', url: 'https://x.com/b.jpg' }, { key: 'nope', url: 'https://x.com/c.jpg' }] }), deps(db)), /not in the master database any more/);
  await assert.rejects(asinConsumption(ME, X('image-link', { items: [{ key: 'm1', url: 'https://x.com/b.jpg' }, { key: 'm1', url: 'https://x.com/c.jpg' }] }), deps(db)), /more than once/);
  assert.equal(db.writes(), w);
});

test('picture cache: a picture or "-" (asked, none) per SKU, capitals, nothing written twice', async () => {
  const db = fakeTxDb({ 'pt_skuImages/S1': 'https://x.com/s1.jpg' });
  const r = await asinConsumption(ME, X('image-cache', { entries: { s1: 'https://x.com/s1.jpg', s2: 'https://x.com/s2.jpg', S3: '-' } }), deps(db, { prodEdit: true }));
  assert.equal(r.changed, 2);
  assert.equal(db.store['pt_skuImages/S2'], 'https://x.com/s2.jpg'); assert.equal(db.store['pt_skuImages/S3'], '-');
  const w = db.writes();
  assert.equal((await asinConsumption(ME, X('image-cache', { entries: { S3: '-' } }), deps(db))).repeat, true);
  assert.equal(db.writes(), w);
  await assert.rejects(asinConsumption(ME, X('image-cache', { entries: { S4: 'https://x.com/s4.jpg', S5: '' } }), deps(db)), /web address, or "-"/);
  assert.equal(db.store['pt_skuImages/S4'], undefined);
});
