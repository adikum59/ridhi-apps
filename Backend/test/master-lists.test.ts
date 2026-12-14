import { test } from 'node:test';
import assert from 'node:assert/strict';
import { masterLists, checkMasterLists, mstSheetPlan, MST_NOT_ADMIN, MST_NO_EDIT } from '../src/erp/actions/master-lists.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const START = () => ({
  'pt_masters/articleType/r0': { code: 'TC', desc: 'Tablecloth', active: true, createdAt: '2026-01-01', createdBy: 'old@x.com', extra: 'keep me' },
  'pt_masters/articleType/r1': { code: 'PC', desc: 'Pillow Cover', active: true },
  'pt_masters/articleSubtype/r0': { code: 'SQ', desc: 'Square', parentCode: 'TC', active: true },
  'pt_masters/articleSubtype/r1': { code: 'RD', desc: 'Round', parentCode: 'TC', active: true },
  'pt_masters/colour/r0': { code: 'BL', desc: 'Blue', active: true },
  'pt_masters/colour/r1': { code: 'WH', desc: 'White', active: true },
  'pt_masters/fabricType/r0': { code: 'S82', desc: 'Sheeting 82', active: true, widthIn: 82 },
  'pt_masters/fabricType/r1': { code: 'S70', desc: 'Sheeting 70', active: true, greige: 'Greige Sheeting 70' },
  'pt_masters/fabricType/r2': { code: 'OLD', desc: 'Old Cloth', active: false },
  'pt_masterDB/m1': { sku: 'TC-1', articleType: 'Tablecloth', subtype: 'Square', size: '60x60' },
  'pt_masterDB/m2': { sku: 'RF-1', articleType: 'Cushion', subtype: 'Ruffle Cushion', size: '16 x 16', isRuffle: true },
  'pt_masterDB/m3': { sku: 'RF-2', articleType: 'Cushion', subtype: 'Plain', size: '16x16', isRuffle: true },
});
const deps = (db: any, perms: any = { admin: true }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const X = (op: string, o: any = {}) => ({ requestId: 'req-12345678', op: op as any, ...o });
const ME = 'm@x.com';
const run = (db: any, op: string, o: any = {}, perms: any = { admin: true }, id = 'req-12345678') =>
  masterLists(ME, { ...X(op, o), requestId: id }, deps(db, perms));

test('input words', () => {
  assert.match(checkMasterLists({ requestId: 'short', op: 'save' }), /no id/);
  assert.match(checkMasterLists(X('zap')), /Say what to do/);
  assert.match(checkMasterLists(X('save', { list: 'ruffleRule', values: {} })), /not a code-and-name/);
  assert.match(checkMasterLists(X('save', { list: 'colour' })), /form values/);
  assert.match(checkMasterLists(X('fabric-width', {})), /Which row/);
  assert.match(checkMasterLists(X('colour-print', { key: 'r0' })), /yes or no/);
  assert.match(checkMasterLists(X('ruffle', { subtype: 'A' })), /subtype and size/);
  assert.match(checkMasterLists(X('print-rule', { key: 'a|b', patch: { colour: 'x' } })), /no field "colour"/);
  assert.match(checkMasterLists(X('import', { list: 'colour', rows: [['Code']] })), /no rows/);
  assert.equal(checkMasterLists(X('save', { list: 'colour', values: { code: 'A', desc: 'B' } })), '');
});

test('rights: lists are admin only, the two rule lists also prodEdit, never a vendor', async () => {
  const db = fakeTxDb(START());
  const save = { list: 'colour', values: { code: 'RD', desc: 'Red' } };
  for (const p of [null, {}, { prodEdit: true }, { vendor: true, admin: true }]) await assert.rejects(run(db, 'save', save, p), new RegExp(MST_NOT_ADMIN.slice(0, 25)));
  const rule = { subtype: 'Ruffle Cushion', size: '16x16', fabric: 'Sheeting 82', meters: '0.5' };
  for (const p of [null, {}, { vendor: true, prodEdit: true }, { vendor: true, admin: true }]) await assert.rejects(run(db, 'ruffle', rule, p), new RegExp(MST_NO_EDIT.slice(0, 25)));
  assert.equal(db.writes(), 0);
  assert.equal((await run(db, 'ruffle', rule, { prodEdit: true })).ok, true);
  assert.equal((await run(db, 'ruffle', { ...rule, meters: '0.6' }, { admin: true }, 'req-87654321')).ok, true);
});

test('save: a new row is stamped, its key comes from the request, a repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await run(db, 'save', { list: 'colour', values: { code: ' RD ', desc: 'Red', active: 'in use' } });
  assert.equal(r.repeat, false); assert.match(r.key, /^m_/);
  const row = db.store['pt_masters/colour/' + r.key];
  assert.equal(row.code, 'RD'); assert.equal(row.active, true); assert.equal(row.createdBy, ME); assert.equal(row.modifiedBy, ME);
  assert.equal(row.createdAt, '2026-12-09T06:00:00.000Z');
  assert.match(r.message, /added to colour/);
  const w = db.writes();
  const again = await run(db, 'save', { list: 'colour', values: { code: 'RD', desc: 'Red' } });
  assert.equal(again.repeat, true); assert.equal(again.key, r.key); assert.equal(db.writes(), w);
});

test('save: the page refusals, in the page words', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(run(db, 'save', { list: 'colour', values: { code: '', desc: 'x' } }), /Give it a code\./);
  await assert.rejects(run(db, 'save', { list: 'colour', values: { code: 'x', desc: ' ' } }), /Give it a name\./);
  await assert.rejects(run(db, 'save', { list: 'colour', values: { code: 'bl', desc: 'Other' } }), /The code "bl" is already used by "Blue"\./);
  await assert.rejects(run(db, 'save', { list: 'articleSubtype', values: { code: 'OV', desc: 'Oval' } }), /Pick which article type this belongs to\./);
  await assert.rejects(run(db, 'save', { list: 'articleSubtype', values: { code: 'OV', desc: 'Oval', parentCode: 'ZZ' } }), /not on the article type list/);
  await assert.rejects(run(db, 'save', { list: 'colour', key: 'r9', values: { code: 'ZZ', desc: 'Zed' } }), /not on the list any more/);
  await assert.rejects(run(db, 'save', { list: 'fabricType', values: { code: 'F9', desc: 'Nine', widthIn: '300' } }), /between 1 and 200/);
  await assert.rejects(run(db, 'save', { list: 'colour', values: { code: 'Q', desc: 'Q', active: 'maybe' } }), /in use" or "retired/);
  assert.equal(db.writes(), 0);
});

test('save: an edit keeps createdBy and fields the page does not show; a code may keep itself', async () => {
  const db = fakeTxDb(START());
  const r = await run(db, 'save', { list: 'articleType', key: 'r0', values: { code: 'TC', desc: 'Table Cloth' } });
  const row = db.store['pt_masters/articleType/r0'];
  assert.equal(row.desc, 'Table Cloth'); assert.equal(row.extra, 'keep me'); assert.equal(row.createdBy, 'old@x.com'); assert.equal(row.modifiedBy, ME); assert.equal(row.active, true);
  assert.match(r.message, /saved/);
  // a child's parent is kept when the form does not send it
  await run(db, 'save', { list: 'articleSubtype', key: 'r0', values: { code: 'SQ', desc: 'Squares' } }, { admin: true }, 'req-aaaaaaaa');
  assert.equal(db.store['pt_masters/articleSubtype/r0'].parentCode, 'TC');
});

test('save: a parent is not retired while children in use belong to it', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(run(db, 'save', { list: 'articleType', key: 'r0', values: { code: 'TC', desc: 'Tablecloth', active: 'retired' } }),
    /2 article subtype\(s\) still belong to "Tablecloth": Square, Round\. Retire those first\./);
  for (const k of ['r0', 'r1']) await run(db, 'save', { list: 'articleSubtype', key: k, values: { code: db.store['pt_masters/articleSubtype/' + k].code, desc: db.store['pt_masters/articleSubtype/' + k].desc, active: 'retired' } }, { admin: true }, 'req-kid-' + k + '-1');
  const r = await run(db, 'save', { list: 'articleType', key: 'r0', values: { code: 'TC', desc: 'Tablecloth', active: 'retired' } }, { admin: true }, 'req-parent-1');
  assert.equal(db.store['pt_masters/articleType/r0'].active, false); assert.match(r.message, /It is retired/);
  // a retired parent cannot be picked for a new child
  await assert.rejects(run(db, 'save', { list: 'articleSubtype', values: { code: 'OV', desc: 'Oval', parentCode: 'TC' } }, { admin: true }, 'req-oval-001'), /is retired/);
});

test('save: fabric width is 1 to 200 inches; empty removes it; absent keeps it', async () => {
  const db = fakeTxDb(START());
  await run(db, 'save', { list: 'fabricType', key: 'r0', values: { code: 'S82', desc: 'Sheeting 82', widthIn: '' } });
  assert.ok(!('widthIn' in db.store['pt_masters/fabricType/r0']));
  await run(db, 'save', { list: 'fabricType', key: 'r0', values: { code: 'S82', desc: 'Sheeting 82', widthIn: '82.5' } }, { admin: true }, 'req-bbbbbbbb');
  assert.equal(db.store['pt_masters/fabricType/r0'].widthIn, 82.5);
  await run(db, 'save', { list: 'fabricType', key: 'r0', values: { code: 'S82', desc: 'Sheeting 82 W' } }, { admin: true }, 'req-cccccccc');
  assert.equal(db.store['pt_masters/fabricType/r0'].widthIn, 82.5);
});

test('save: somebody else changed the row meanwhile = nothing is written', async () => {
  const db = fakeTxDb(START(), { casChanged: true });
  await assert.rejects(run(db, 'save', { list: 'colour', key: 'r0', values: { code: 'BL', desc: 'Blue 2' } }), /changed by someone else/);
  assert.equal(db.store['pt_masters/colour/r0'].desc, 'Blue'); assert.equal(db.writes(), 0);
});

test('fabric width, greige name and colour print', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(run(db, 'fabric-width', { key: 'r0', value: '0' }), /between 1 and 200, or empty for none/);
  await assert.rejects(run(db, 'fabric-width', { key: 'r0', value: '12abc' }), /between 1 and 200/);
  await assert.rejects(run(db, 'fabric-width', { key: 'r9', value: '5' }), /That fabric is not on the list any more\./);
  const w = await run(db, 'fabric-width', { key: 'r1', value: '70' });
  assert.equal(db.store['pt_masters/fabricType/r1'].widthIn, 70); assert.equal(db.store['pt_masters/fabricType/r1'].greige, 'Greige Sheeting 70'); assert.match(w.message, /70 inches wide/);
  assert.equal(db.store['pt_masters/fabricType/r1'].modifiedBy, ME);

  await assert.rejects(run(db, 'fabric-greige', { key: 'r0', value: '  greige   sheeting 70 ' }), /already the greige of Sheeting 70\. One greige name, one fabric\./);
  const g = await run(db, 'fabric-greige', { key: 'r0', value: ' Greige  Sheeting 82 ' });
  assert.equal(db.store['pt_masters/fabricType/r0'].greige, 'Greige Sheeting 82'); assert.match(g.message, /bought as Greige Sheeting 82/);
  await run(db, 'fabric-greige', { key: 'r0', value: '' });
  assert.ok(!('greige' in db.store['pt_masters/fabricType/r0']));

  await assert.rejects(run(db, 'colour-print', { key: 'r9', prints: false }), /That colour is not on the list any more\./);
  const c = await run(db, 'colour-print', { key: 'r1', prints: false });
  assert.equal(db.store['pt_masters/colour/r1'].noPrint, true); assert.match(c.message, /never printed/);
  const w0 = db.writes();
  assert.equal((await run(db, 'colour-print', { key: 'r1', prints: false }, { admin: true }, 'req-again-001')).repeat, true); assert.equal(db.writes(), w0);
  await run(db, 'colour-print', { key: 'r1', prints: true }, { admin: true }, 'req-again-002');
  assert.ok(!('noPrint' in db.store['pt_masters/colour/r1']));
});

test('ruffle rule: fabric from the master, metres over nothing, a real ruffle size, empty removes, repeat is quiet', async () => {
  const db = fakeTxDb(START());
  const base = { subtype: 'Ruffle Cushion', size: '16x16' };
  await assert.rejects(run(db, 'ruffle', { ...base, fabric: 'Nope', meters: '1' }), /"Nope" is not in the Fabric Type master\./);
  await assert.rejects(run(db, 'ruffle', { ...base, fabric: 'Old Cloth', meters: '1' }), /not in the Fabric Type master/);   // retired
  await assert.rejects(run(db, 'ruffle', { ...base, fabric: 'Sheeting 82', meters: '0' }), /more than nothing/);
  await assert.rejects(run(db, 'ruffle', { subtype: 'Square', size: '60x60', fabric: 'Sheeting 82', meters: '1' }), /no ruffle product/);
  assert.equal(db.writes(), 0);
  const r = await run(db, 'ruffle', { ...base, fabric: 'Sheeting 82', meters: '0.12345' });
  const list = db.store['pt_masters/ruffleRule'];
  assert.equal(list.length, 1); assert.equal(list[0].meters, 0.123); assert.equal(list[0].by, ME); assert.match(r.message, /0\.123 m a piece/);
  const w = db.writes();
  assert.equal((await run(db, 'ruffle', { ...base, fabric: 'Sheeting 82', meters: '0.123' }, { admin: true }, 'req-same-0001')).repeat, true); assert.equal(db.writes(), w);
  await run(db, 'ruffle', { subtype: 'Plain', size: '16x16', fabric: 'Sheeting 70' }, { admin: true }, 'req-second-01');   // fabric alone is a rule too
  assert.equal(db.store['pt_masters/ruffleRule'].length, 2);
  await run(db, 'ruffle', { ...base, fabric: '', meters: '' }, { admin: true }, 'req-clear-001');
  assert.deepEqual(db.store['pt_masters/ruffleRule'].map((x: any) => x.subtype), ['Plain']);
  // the whole list is only replaced if it is still what was read
  const bad = fakeTxDb(START(), { casChanged: true });
  await assert.rejects(run(bad, 'ruffle', { ...base, fabric: 'Sheeting 82', meters: '1' }), /ruffle rule list was changed by someone else/);
});

test('print rule: only the changed field moves, blanks mean nothing said, nothing said removes the rule', async () => {
  const db = fakeTxDb(START());
  const key = 'tablecloth|square';
  await assert.rejects(run(db, 'print-rule', { key: 'zz|zz', patch: { print: true } }), /not in the master database any more/);
  await assert.rejects(run(db, 'print-rule', { key, patch: { fabric: 'Nope' } }), /"Nope" is not in the Fabric Type master\./);
  await assert.rejects(run(db, 'print-rule', { key, patch: { panels: '25' } }), /Panels a piece/);
  await assert.rejects(run(db, 'print-rule', { key, patch: { dir: 'Sideways' } }), /Horizontal or Vertical/);
  await assert.rejects(run(db, 'print-rule', { key, patch: { print: 'maybe' } }), /Printed has to be/);
  assert.equal(db.writes(), 0);
  await run(db, 'print-rule', { key, patch: { print: true } }, { prodEdit: true });
  await run(db, 'print-rule', { key, patch: { fabric: '*' } }, { prodEdit: true }, 'req-pr-000002');
  await run(db, 'print-rule', { key, patch: { panels: '2', dir: 'Vertical', lay: 'width', issueAs: 'cut' } }, { prodEdit: true }, 'req-pr-000003');
  let rule = db.store['pt_masters/printRule'][0];
  assert.deepEqual({ ...rule, by: 0, at: 0 }, { articleType: 'Tablecloth', subtype: 'Square', print: true, fabric: '*', panels: 2, dir: 'Vertical', lay: 'width', issueAs: 'cut', by: 0, at: 0 });
  assert.equal(rule.by, ME);
  const w = db.writes();
  assert.equal((await run(db, 'print-rule', { key, patch: { dir: 'Vertical' } }, { admin: true }, 'req-pr-000004')).repeat, true); assert.equal(db.writes(), w);
  await run(db, 'print-rule', { key, patch: { fabric: 'Sheeting 82', dir: '', lay: '', issueAs: '', panels: '' } }, { admin: true }, 'req-pr-000005');
  rule = db.store['pt_masters/printRule'][0];
  assert.equal(rule.fabric, 'Sheeting 82'); assert.ok(!('dir' in rule) && !('lay' in rule) && !('issueAs' in rule) && !('panels' in rule)); assert.equal(rule.print, true);
  await run(db, 'print-rule', { key, patch: { print: '', fabric: '' } }, { admin: true }, 'req-pr-000006');
  assert.ok(!('pt_masters/printRule' in db.store));                         // nothing said: the rule is gone
});

const SHEET = [['Code', 'Name', 'Belongs to', 'State'],
  ['TC', 'Tablecloth', '', ''],
  ['OV', 'Oval', 'tc', ''],                // new, parent found without regard to case
  ['SQ', 'Square Cloth', 'TC', 'retired'], // changed: name + retired
  ['XX', 'Lost', 'ZZ', ''],                // parent is not there: refused
  ['RD', 'Round', 'TC', 'in use'],         // already says that
  ['ov', 'Again', 'TC', ''],               // same code twice
  ['', 'No code', 'TC', '']];

test('import: the plan is the page plan (new, changed, refused, same code twice)', () => {
  const rows = (o: any, p: string) => Object.entries(o).filter(([k]) => k.startsWith(p)).map(([k, v]) => [k.slice(p.length), v] as [string, any]);
  const st = START();
  const plan = mstSheetPlan('articleSubtype', SHEET, rows(st, 'pt_masters/articleSubtype/'), rows(st, 'pt_masters/articleType/'), () => 0, ME, 'T', n => 'k' + n);
  assert.deepEqual(plan.set!.map(i => [i.k, i.isNew, i.changes]), [['k0', true, ['new']], ['r0', false, ['name Square → Square Cloth', 'retired']]]);
  assert.equal(plan.set![0].row.parentCode, 'TC'); assert.equal(plan.set![0].row.active, true); assert.equal(plan.set![0].row.createdBy, ME);
  assert.deepEqual(plan.skip!.map(x => x.row), [2, 5, 7, 8]);                 // row 2: TC is a type, with no parent named it is not a subtype
  assert.match(plan.skip![0].why, /"nothing" is not a article type in use/);
  assert.match(plan.skip![1].why, /"ZZ" is not a article type in use/);
  assert.match(plan.skip![2].why, /also on row 3/);
  assert.equal(plan.skip![3].why, 'no code.');
  assert.match(mstSheetPlan('colour', [['x', 'y'], ['a', 'b']], [], null, () => 0, ME, 'T', () => 'k').err!, /Code and Name columns/);
});

test('import: written together, refused rows left alone, a repeat writes nothing, a CAS clash writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await run(db, 'import', { list: 'articleSubtype', rows: SHEET });
  assert.equal(r.written, 2); assert.equal(r.added, 1); assert.equal(r.changed, 1); assert.equal(r.skippedCount, 4);
  assert.equal(db.store['pt_masters/articleSubtype/r0'].active, false); assert.equal(db.store['pt_masters/articleSubtype/r0'].desc, 'Square Cloth');
  const added = Object.keys(db.store).filter(k => k.startsWith('pt_masters/articleSubtype/m_'));
  assert.equal(added.length, 1); assert.equal(db.store[added[0]].desc, 'Oval');
  assert.match(r.message, /2 row\(s\) written to article subtype\. 4 refused and left alone\./);
  const w = db.writes();
  const clean = [['Code', 'Name', 'Belongs to', 'State'], ['OV', 'Oval', 'TC', '']];
  const again = await run(db, 'import', { list: 'articleSubtype', rows: clean }, { admin: true }, 'req-import-02');
  assert.equal(again.repeat, true); assert.equal(again.written, 0); assert.equal(db.writes(), w);
  const clash = fakeTxDb(START(), { casChanged: true });
  await assert.rejects(run(clash, 'import', { list: 'colour', rows: [['Code', 'Name'], ['RD', 'Red'], ['BL', 'Blue 2']] }), /changed by someone else/);
  assert.equal(clash.writes(), 0);
});

test('import: all rows refused = nothing written and says why; a parent with children in use is not retired by a file', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(run(db, 'import', { list: 'colour', rows: [['Code', 'Name', 'State'], ['', 'x', ''], ['Q', 'Q', 'maybe']] }), /2 row\(s\) refused, nothing written: row 2: no code\. · row 3: Q: State has to be "in use" or "retired", not "maybe"\./);
  await assert.rejects(run(db, 'import', { list: 'articleType', rows: [['Code', 'Name', 'State'], ['TC', 'Tablecloth', 'retired']] }), /2 row\(s\) still belong to it — retire those first/);
  await assert.rejects(run(db, 'import', { list: 'fabricType', rows: [['Code', 'Name', 'Width', 'Greige'], ['S82', 'Sheeting 82', '500', ''], ['S70', 'Sheeting 70', '', 'Greige Sheeting 70']] }), /width "500" is not inches/);
  const ok = await run(db, 'import', { list: 'fabricType', rows: [['Code', 'Name', 'Width (inches)', 'Greige name'], ['S82', 'Sheeting 82', '', 'greige sheeting 70'], ['NEW', 'New Cloth', '60', 'Greige 60']] });
  assert.equal(ok.written, 1); assert.equal(ok.skippedCount, 1);
  const n = Object.entries(db.store).find(([k]) => k.startsWith('pt_masters/fabricType/m_'))![1];
  assert.equal(n.widthIn, 60); assert.equal(n.greige, 'Greige 60');
  assert.equal(db.writes(), 1);
});
