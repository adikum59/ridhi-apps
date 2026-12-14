import { test } from 'node:test';
import assert from 'node:assert/strict';
import { printerRateEdit, checkRateEditInput, prFromRows, prPlan, prCheck, prRec, PR_COLS, NO_RATE_EDIT, NO_IMPORT } from '../src/erp/actions/printer-rate-edit.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const NOW_ISO = new Date(NOW).toISOString();
const START = () => ({
  'pt_masters/vendor/a': { code: 'VND001', desc: 'RBP-Bagru', category: 'Printer' },
  'pt_masters/vendor/b': { code: 'VND002', desc: 'Choudhary Hand Block', category: 'Printer' },
  'pt_masters/vendor/c': { code: 'VND003', desc: 'Alisha Garmnets', category: 'Filling' },
  'pt_masters/vendor/d': { code: 'VND004', desc: 'Jatin Singh', category: 'Fabricator' },
  'pt_masters/vendor/e': { code: 'VND005', desc: 'Old Firm', category: 'Printer', active: false },
  'pt_printerRates/r1': { vendor: 'VND001', service: 'Block print', kind: 'running', fabric: 'Voil 92', print: 'Vertical', articleType: '', subtype: '', size: '',
    filler: '', weight: '', colours: '', rate: 14, notes: '', at: '2026-11-01T00:00:00.000Z', by: 'a@x.com', status: 'Approved', approvedBy: 'boss@x.com', approvedAt: '2026-11-02T00:00:00.000Z' },
  'pt_printerRates/r2': { vendor: 'VND002', service: 'Block print', kind: 'cut', fabric: '', print: '', articleType: 'Tablecloth', subtype: 'Square Tablecloth', size: '60X60',
    filler: '', weight: '', colours: '1-4', rate: 22, notes: '', at: '2026-11-01T00:00:00.000Z', by: 'a@x.com', status: 'Pending', approvedBy: '', approvedAt: '' },
  'pt_printerRates/r3': { vendor: 'VND002', service: 'Block print', kind: 'cut', fabric: '', print: '', articleType: 'Tablecloth', subtype: 'Round Tablecloth', size: '72 Round',
    filler: '', weight: '', colours: '', rate: 30, notes: '', status: 'Refused', refusedBy: 'boss@x.com', refusedWhy: 'too high' },
  'pt_printerRates/r4': { vendor: 'VND001', service: 'Block print', kind: 'cut', articleType: 'Cushion', subtype: 'Square', size: '16x16', colours: '', rate: 9, at: '2026-10-01T00:00:00.000Z' },   // no status = approved
});
const deps = (db: any, perms: any = { tabs: ['hr'] }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const ADMIN = { admin: true };
const APPROVER = { tabs: ['hr'], rateApprove: true };
const HR = { tabs: ['hr'] };
const X = (op: string, o: any = {}) => ({ requestId: 'req-12345678', op: op as any, ...o });
const cloth = (o: any = {}) => ({ vendor: ['VND001'], service: 'Block print', kind: 'cut', at: 'Tablecloth', sub: 'Square Tablecloth', size: '70X108', rate: '25', ...o });
const refuse = (p: Promise<any>, re: RegExp) => assert.rejects(p, re);

test('input words', () => {
  assert.match(checkRateEditInput(null), /Nothing was sent/);
  assert.match(checkRateEditInput({ requestId: 'x', op: 'add' }), /no id/);
  assert.match(checkRateEditInput(X('zap')), /add, edit or import/);
  assert.match(checkRateEditInput(X('add')), /form values are missing/);
  assert.match(checkRateEditInput(X('edit', { values: cloth({ vendor: 'VND001' }) })), /Which rate/);
  assert.match(checkRateEditInput(X('edit', { key: 'a/b', values: cloth({ vendor: 'VND001' }) })), /Which rate/);
  assert.match(checkRateEditInput(X('edit', { key: 'r2', values: cloth() })), /Pick the vendor/);   // a list of printers is for a NEW rate only
  assert.match(checkRateEditInput(X('add', { values: cloth({ notes: 'x'.repeat(501) }) })), /too long/);
  assert.match(checkRateEditInput(X('add', { values: cloth({ notes: { a: 1 } }) })), /not text/);
  assert.match(checkRateEditInput(X('import')), /no rows/);
  assert.match(checkRateEditInput(X('import', { sheet: [['a'], 'b'] })), /not readable/);
  assert.equal(checkRateEditInput(X('add', { values: cloth() })), '');
});

test('rights: a vendor, nobody, a person without the screen are refused; import is admin only', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }, { tabs: ['att'] }, { vendor: true, tabs: ['hr'] }])
    await refuse(printerRateEdit('m@x.com', X('add', { values: cloth() }), deps(db, p)), new RegExp(NO_RATE_EDIT.slice(0, 30)));
  for (const p of [null, HR, APPROVER, { vendor: true, admin: true }])
    await refuse(printerRateEdit('m@x.com', X('import', { sheet: [PR_COLS] }), deps(db, p)), new RegExp(NO_IMPORT));
  assert.equal(db.writes(), 0);
});

test('add by a person on the screen: proposed (Pending), stamped, and a repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await printerRateEdit('m@x.com', X('add', { values: cloth({ colours: '1 - 4' }) }), deps(db, HR));
  assert.equal(r.status, 'Pending'); assert.equal(r.count, 1); assert.match(r.message, /Rate proposed for RBP-Bagru\. It prices nothing until/);
  const rec = db.store['pt_printerRates/' + r.keys[0]];
  assert.equal(rec.status, 'Pending'); assert.equal(rec.by, 'm@x.com'); assert.equal(rec.at, NOW_ISO); assert.equal(rec.approvedBy, '');
  assert.equal(rec.articleType, 'Tablecloth'); assert.equal(rec.size, '70X108'); assert.equal(rec.rate, 25); assert.equal(rec.colours, '1-4');
  assert.equal(rec.fabric, ''); assert.equal(rec.filler, '');                   // only what the work needs is kept
  const w = db.writes();
  const again = await printerRateEdit('m@x.com', X('add', { values: cloth({ colours: '1 - 4' }) }), deps(db, HR));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
});

test('add by an approver or admin: Approved in their name; several printers at once, the same printer twice once', async () => {
  const db = fakeTxDb(START());
  const r = await printerRateEdit('boss@x.com', X('add', { values: cloth({ vendor: ['VND001', 'VND002', 'VND001'] }) }), deps(db, APPROVER));
  assert.equal(r.count, 2); assert.equal(r.status, 'Approved'); assert.match(r.message, /The same rate added for 2 vendors: RBP-Bagru, Choudhary Hand Block\./);
  assert.doesNotMatch(r.message, /prices nothing/);
  for (const k of r.keys) { const rec = db.store['pt_printerRates/' + k]; assert.equal(rec.status, 'Approved'); assert.equal(rec.approvedBy, 'boss@x.com'); assert.equal(rec.approvedAt, NOW_ISO); }
  const a = await printerRateEdit('adm@x.com', X('add', { requestId: 'req-87654321', values: cloth({ vendor: 'VND004', service: 'Stitching', size: '20x20' }) }), deps(db, ADMIN));
  assert.equal(a.status, 'Approved');
});

test('add refusals use the page words; one refusal among several printers saves none of them', async () => {
  const db = fakeTxDb(START());
  const go = (v: any, p: any = HR) => printerRateEdit('m@x.com', X('add', { values: v }), deps(db, p));
  await refuse(go(cloth({ vendor: [] })), /Tick at least one printer/);
  await refuse(go(cloth({ vendor: ['VND009'] })), /"VND009" is not in the vendor master/);
  await refuse(go(cloth({ vendor: ['VND005'] })), /not in the vendor master/);                  // switched off
  await refuse(go(cloth({ service: 'Welding' })), /Pick what the work is — Block print, Digital print/);
  await refuse(go(cloth({ at: ' ' })), /Block print is priced by article type — name it/);
  await refuse(go(cloth({ sub: '' })), /Name the subtype/);
  await refuse(go(cloth({ size: '' })), /Name the size — a 60X60 rate is not a 70X108 rate/);
  await refuse(go(cloth({ kind: 'running', fabric: '' })), /priced by fabric — name it/);
  await refuse(go(cloth({ kind: 'running', fabric: 'Voil 92', print: '' })), /Name the print direction/);
  await refuse(go(cloth({ service: 'Filling', filler: '' })), /name the filler material/);
  await refuse(go(cloth({ service: 'Filling', filler: 'Cotton', weight: '0' })), /Name the weight in kg/);
  await refuse(go(cloth({ colours: '3 colors' })), /"3 colors" is not a number of colours/);
  await refuse(go(cloth({ colours: '4-1' })), /is not a number of colours/);
  await refuse(go(cloth({ rate: '0' })), /The rate must be more than zero/);
  await refuse(go(cloth({ rate: '1e999' })), /The rate must be more than zero/);
  await refuse(go(cloth({ rate: 'abc' })), /The rate must be more than zero/);
  // VND001 already has Voil 92 / Vertical approved; VND002 does not: all refused, nothing written
  await refuse(go({ vendor: ['VND002', 'VND001'], service: 'Block print', kind: 'running', fabric: 'voil 92', print: 'VERTICAL', rate: 15 }),
    /RBP-Bagru: RBP-Bagru already has an approved rate for voil 92 · VERTICAL\./);   // the words as typed, as the page says them
  assert.equal(db.writes(), 0);
  // no status = approved, and the sizes 16x16 / 16X16 are one size
  await refuse(go({ vendor: ['VND001'], service: 'Block print', kind: 'cut', at: 'cushion', sub: 'SQUARE', size: '16 X 16', rate: 10 }), /already has an approved rate for cushion · SQUARE · 16 X 16/);
  // a proposed one says so, and an overlapping colour range is the same rate
  await refuse(go(cloth({ vendor: ['VND002'], size: '60x60', sub: 'square tablecloth', colours: '3-6' })), /Choudhary Hand Block already has a proposed rate for Tablecloth · square tablecloth · 60x60 · 3-6 colours/);
  assert.equal(db.writes(), 0);
});

test('a refused row is not a duplicate; separate colour ranges and labels are separate rates', async () => {
  const db = fakeTxDb(START());
  const r = await printerRateEdit('m@x.com', X('add', { values: { vendor: ['VND002'], service: 'Block print', kind: 'cut', at: 'Tablecloth', sub: 'Round Tablecloth', size: '72', rate: 31 } }), deps(db, HR));
  assert.equal(r.count, 1);                                                       // r3 (72 Round) is Refused
  const r5 = await printerRateEdit('m@x.com', X('add', { requestId: 'req-aaaaaaaa', values: cloth({ vendor: ['VND002'], size: '60x60', sub: 'Square Tablecloth', colours: '5+' }) }), deps(db, HR));
  assert.equal(r5.count, 1);                                                      // 5+ does not overlap 1-4
  const r6 = await printerRateEdit('m@x.com', X('add', { requestId: 'req-bbbbbbbb', values: cloth({ vendor: ['VND002'], size: '60x60', sub: 'Square Tablecloth', colours: 'Gadd' }) }), deps(db, HR));
  assert.equal(db.store['pt_printerRates/' + r6.keys[0]].colours, 'Gadd');       // a label is kept as written
  await refuse(printerRateEdit('m@x.com', X('add', { requestId: 'req-cccccccc', values: cloth({ vendor: ['VND002'], size: '60x60', sub: 'Square Tablecloth', colours: 'gadd' }) }), deps(db, HR)), /already has a/);
});

test('printing is by the metre; non-printing work ignores the unit and carries the filler only for filling', async () => {
  const db = fakeTxDb(START());
  const r = await printerRateEdit('a@x.com', X('add', { values: { vendor: ['VND003'], service: 'Filling', kind: 'running', fabric: 'ignored', at: 'Quilt', sub: 'Twin Quilt', size: '60x90', filler: 'Cotton', weight: '1', colours: '3', rate: '450' } }), deps(db, ADMIN));
  const rec = db.store['pt_printerRates/' + r.keys[0]];
  assert.equal(rec.kind, 'cut'); assert.equal(rec.fabric, ''); assert.equal(rec.filler, 'Cotton'); assert.equal(rec.weight, '1'); assert.equal(rec.colours, '');   // not printing: no colour count
  // the same quilt on surgical cotton is a different rate; on cotton again it is a duplicate
  const s = await printerRateEdit('a@x.com', X('add', { requestId: 'req-dddddddd', values: { vendor: ['VND003'], service: 'Filling', at: 'Quilt', sub: 'Twin Quilt', size: '60x90', filler: 'Surgical Cotton', weight: '1', rate: '550' } }), deps(db, ADMIN));
  assert.equal(s.count, 1);
  await refuse(printerRateEdit('a@x.com', X('add', { requestId: 'req-eeeeeeee', values: { vendor: ['VND003'], service: 'Filling', at: 'Quilt', sub: 'Twin Quilt', size: '60X90', filler: 'cotton', weight: '1', rate: '460' } }), deps(db, ADMIN)), /already has an approved rate for Quilt · Twin Quilt · 60X90 · cotton · 1 kg/);
});

test('edit: a proposer changes their pending rate; the whole row is re-stamped, addedAt kept, fields rewritten', async () => {
  const db = fakeTxDb(START());
  const r = await printerRateEdit('m@x.com', X('edit', { key: 'r2', values: { vendor: 'VND002', service: 'Block print', kind: 'cut', at: 'Tablecloth', sub: 'Square Tablecloth', size: '60X60', colours: '1-4', rate: '24' } }), deps(db, HR));
  assert.equal(r.count, 1); assert.equal(r.status, 'Pending');
  const rec = db.store['pt_printerRates/r2'];
  assert.equal(rec.rate, 24); assert.equal(rec.by, 'm@x.com'); assert.equal(rec.at, NOW_ISO); assert.equal(rec.addedAt, '2026-11-01T00:00:00.000Z'); assert.equal(rec.status, 'Pending');
  const w = db.writes();
  const again = await printerRateEdit('m@x.com', X('edit', { key: 'r2', values: { vendor: 'VND002', service: 'Block print', kind: 'cut', at: 'Tablecloth', sub: 'Square Tablecloth', size: '60X60', colours: '1-4', rate: '24' } }), deps(db, HR));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
});

test('edit: a non-approver cannot change an approved, refused or status-less rate; an approver edits and it is approved in their name', async () => {
  const db = fakeTxDb(START());
  const v = (o: any = {}) => ({ vendor: 'VND001', service: 'Block print', kind: 'running', fabric: 'Voil 92', print: 'Vertical', rate: '15', ...o });
  for (const k of ['r1', 'r3', 'r4']) await refuse(printerRateEdit('m@x.com', X('edit', { key: k, values: v() }), deps(db, HR)), /Only a rate still waiting for approval can be changed by you/);
  assert.equal(db.writes(), 0);
  const r = await printerRateEdit('boss@x.com', X('edit', { key: 'r1', values: v() }), deps(db, APPROVER));
  assert.equal(r.status, 'Approved');
  const rec = db.store['pt_printerRates/r1'];
  assert.equal(rec.rate, 15); assert.equal(rec.approvedBy, 'boss@x.com'); assert.equal(rec.addedAt, '2026-11-01T00:00:00.000Z');
  // a refused rate edited by an approver comes back approved, with the refusal gone
  const q = await printerRateEdit('boss@x.com', X('edit', { requestId: 'req-ffffffff', key: 'r3', values: { vendor: 'VND002', service: 'Block print', kind: 'cut', at: 'Tablecloth', sub: 'Round Tablecloth', size: '72 Round', rate: '28' } }), deps(db, APPROVER));
  assert.equal(q.status, 'Approved'); assert.equal(db.store['pt_printerRates/r3'].refusedBy, undefined);
});

test('edit: its own row is not a duplicate of itself, another row is; a gone row; a changed row', async () => {
  const db = fakeTxDb(START());
  const same = { vendor: 'VND001', service: 'Block print', kind: 'running', fabric: 'Voil 92', print: 'Vertical', rate: '16' };
  await printerRateEdit('boss@x.com', X('edit', { key: 'r1', values: same }), deps(db, APPROVER));
  // r4 turned into r1's work is a clash with r1
  await refuse(printerRateEdit('boss@x.com', X('edit', { requestId: 'req-gggggggg', key: 'r4', values: same }), deps(db, APPROVER)), /RBP-Bagru already has an approved rate for Voil 92 · Vertical\./);
  await refuse(printerRateEdit('boss@x.com', X('edit', { key: 'zzz', values: same }), deps(db, APPROVER)), /no longer in the list/);
  const cdb = fakeTxDb(START(), { casChanged: true });
  await refuse(printerRateEdit('boss@x.com', X('edit', { key: 'r1', values: same }), deps(cdb, APPROVER)), /changed by someone else — nothing was saved/);
  await refuse(printerRateEdit('boss@x.com', X('add', { values: cloth() }), deps(cdb, APPROVER)), /changed by someone else/);
  assert.equal(cdb.writes(), 0);
});

test('edit keeps a firm that was switched off since; but a NEW rate for it is refused', async () => {
  const s = START(); (s as any)['pt_printerRates/r9'] = { ...s['pt_printerRates/r2'], vendor: 'VND005', status: 'Pending' };
  const db = fakeTxDb(s);
  const r = await printerRateEdit('m@x.com', X('edit', { key: 'r9', values: { vendor: 'VND005', service: 'Block print', kind: 'cut', at: 'Tablecloth', sub: 'Square Tablecloth', size: '60X60', colours: '1-4', rate: '23' } }), deps(db, HR));
  assert.equal(r.count, 1);
  await refuse(printerRateEdit('m@x.com', X('edit', { requestId: 'req-hhhhhhhh', key: 'r9', values: { vendor: 'VND009', service: 'Cutting', kind: 'cut', at: 'Napkin', sub: 'Border', size: '20x20', rate: '3' } }), deps(db, HR)), /"VND009" is not in the vendor master/);
});

/* ---------------- the file ---------------- */
const SHEET = () => [PR_COLS,
  ['RBP-Bagru', 'Block print', 'Voil 92', 'Vertical', '', '', '', '', '', '', 14],
  ['Choudhary Hand Block', 'Block print', '', '', 'Tablecloth', 'Square Tablecloth', '60X60', '', '', '', 22],
  ['Alisha Garmnets', 'Filling', '', '', 'Quilt', 'Twin Quilt', '60x90', '', 'Surgical Cotton', 1, 550],
  ['Alisha Garmnets', 'Filling', '', '', 'Quilt', 'Twin Quilt', '60x90', '', 'Cotton', 1, 450],
  ['Jatin Singh', 'Cutting', '', '', 'Napkin', 'Border Napkin', '20x20', '', '', '', 3],
  ['Jatin Singh', 'Stitching', '', '', 'Napkin', 'Border Napkin', '20x20', '', '', '', 6]];

test('import: the template shape is read on the server; vendors by name or code; all rows added in the admin name', async () => {
  const db = fakeTxDb({ ...START() });
  for (const k of ['r1', 'r2', 'r3', 'r4']) delete (db.store as any)['pt_printerRates/' + k];
  const r = await printerRateEdit('adm@x.com', X('import', { sheet: SHEET() }), deps(db, ADMIN));
  assert.equal(r.count, 6); assert.equal(r.printers, 4); assert.equal(r.status, 'Approved'); assert.match(r.message, /6 rate\(s\) added\./);
  const recs = r.keys.map((k: string) => db.store['pt_printerRates/' + k]);
  assert.equal(recs.length, 6);
  assert.ok(recs.every((x: any) => x.status === 'Approved' && x.approvedBy === 'adm@x.com' && x.by === 'adm@x.com' && x.at === NOW_ISO));
  assert.equal(recs[0].kind, 'running'); assert.equal(recs[0].fabric, 'Voil 92'); assert.equal(recs[0].vendor, 'VND001');
  assert.equal(recs[1].kind, 'cut'); assert.equal(recs[2].filler, 'Surgical Cotton'); assert.equal(recs[5].service, 'Stitching');
  const w = db.writes();
  const again = await printerRateEdit('adm@x.com', X('import', { sheet: SHEET() }), deps(db, ADMIN));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
});

test('import: ONE bad row refuses the whole file and lists the problems (first 5 said)', async () => {
  const db = fakeTxDb(START());
  const sheet = [PR_COLS,
    ['Nobody Ltd', 'Block print', 'Voil 92', 'Vertical', '', '', '', '', '', '', 14],
    ['Jatin Singh', 'Fabricator', '', '', 'Napkin', 'Border', '20x20', '', '', '', 3],
    ['Jatin Singh', 'Welding', '', '', 'Napkin', 'Border', '20x20', '', '', '', 3],
    ['RBP-Bagru', 'Block print', 'Voil 92', 'Vertical', '', '', '', '', '', '', 14],        // already approved in the list
    ['Alisha Garmnets', 'Filling', '', '', 'Quilt', 'Twin Quilt', '60x90', '', '', '', 450],  // no filler
    ['', 'Block print', '', '', '', '', '', '', '', '', 7],                                    // no vendor
    ['RBP-Bagru', 'Block print', 'Voil 100', 'Vertical', '', '', '', '', '', '', 0]];
  await assert.rejects(printerRateEdit('adm@x.com', X('import', { sheet }), deps(db, ADMIN)), (e: any) => {
    assert.match(e.message, /^Nothing was loaded\. Row 2: "Nobody Ltd" is not in the vendor master\./);
    assert.match(e.message, /Row 3: "Fabricator" is what the FIRM is, not what the work is — they both cutting and stitching, at different rates\. Write Cutting or Stitching in the Work column, one row each\./);
    assert.match(e.message, /Row 4: "Welding" is not a kind of work — use one of: Block print/);
    assert.match(e.message, /Row 5: RBP-Bagru already has an approved rate for Voil 92 · Vertical\./);
    assert.match(e.message, /Row 6: Alisha Garmnets: |Row 6: Filling is priced by what goes inside/);
    assert.match(e.message, /…and 2 more\.$/);
    return true;
  });
  assert.equal(db.writes(), 0);
});

test('import: the same row twice is taken once and said; two prices for one rate refuse; overlapping colour ranges refuse; headings and blanks are skipped', async () => {
  const db = fakeTxDb({});
  Object.assign(db.store, { 'pt_masters/vendor/a': { code: 'VND001', desc: 'RBP-Bagru', category: 'Printer' } });
  const row = (fab: string, rate: any, cols = '') => ['RBP-Bagru', 'Printer', fab, 'Vertical', '', '', '', cols, '', '', rate];
  const ok = await printerRateEdit('adm@x.com', X('import', { sheet: [['Rate card'], PR_COLS, ['RBP-Bagru'], [], row('Voil 92', 14), row('voil 92', '14'), row('Sheeting 72', 12, '1-4'), row('Sheeting 72', 13, '5 or more')] }), deps(db, ADMIN));
  assert.equal(ok.count, 3); assert.equal(ok.warns!.length, 1); assert.match(ok.warns![0], /Row 6 repeats row 5 — same rate, 14\. Taken once\./); assert.match(ok.message, /1 repeated row\(s\) were taken once/);
  const db2 = fakeTxDb({ 'pt_masters/vendor/a': { code: 'VND001', desc: 'RBP-Bagru', category: 'Printer' } });
  await refuse(printerRateEdit('adm@x.com', X('import', { sheet: [PR_COLS, row('Voil 92', 14), row('Voil 92', 15)] }), deps(db2, ADMIN)), /Row 3: this is the same rate as row 2, but for 14 there and 15 here\. Which one is right\? Leave one of the two in the file\./);
  await refuse(printerRateEdit('adm@x.com', X('import', { sheet: [PR_COLS, row('Voil 92', 14, '1-4'), row('Voil 92', 15, '3-6')] }), deps(db2, ADMIN)), /Row 3: its colour range overlaps row 2/);
  assert.equal(db2.writes(), 0);
});

test('import: header and column problems, the old unit words, and an unreadable file', async () => {
  const c = { rows: [], vendors: [{ code: 'V1', desc: 'One' }], allowed: new Set(['V1']) };
  assert.match(prFromRows([['a', 'b']], c).err!, /no "Vendor" column/);
  assert.match(prFromRows([['Vendor', 'Fabric']], c).err!, /no "Rate" column/);
  const old = prFromRows([['Printer', 'Priced by', 'Fabric', 'Rs'], ['One', 'running', 'Voil', '9'], ['One', 'cut', '', '8']], c).rows!;
  assert.equal(old[0].service, 'Block print'); assert.equal(old[0].kind, 'running'); assert.equal(old[0].vendor, 'V1');
  assert.equal(old[1].kind, 'cut'); assert.equal(old[1].row, 3);
  assert.equal(prFromRows([['Vendor', 'Work', 'Rate'], ['One', 'Screen Printer', 5]], c).rows![0].service, 'Screen print');
  const db = fakeTxDb({ 'pt_masters/vendor/a': { code: 'V1', desc: 'One' } });
  await refuse(printerRateEdit('adm@x.com', X('import', { sheet: [PR_COLS] }), deps(db, ADMIN)), /no rows under the header/);
  await refuse(printerRateEdit('adm@x.com', X('import', { sheet: [['x']] }), deps(db, ADMIN)), /no "Vendor" column/);
});

test('the page helpers: the stamp, the duplicate reading across layouts, the legacy list stored whole', async () => {
  const rec = prRec({ vendor: ' V1 ', service: 'Marble print', kind: 'running', fabric: 'F', print: 'P', at: 'ignored', rate: '3.5', colours: 'All' }, 'a@x.com', NOW_ISO, false);
  assert.equal(rec.vendor, 'V1'); assert.equal(rec.kind, 'running'); assert.equal(rec.articleType, ''); assert.equal(rec.colours, ''); assert.equal(rec.status, 'Pending');
  // a list stored as one array (the old layout) still blocks a duplicate
  const db = fakeTxDb({ 'pt_masters/vendor/a': { code: 'VND001', desc: 'RBP-Bagru' }, 'pt_printerRates': [{ vendor: 'VND001', service: 'Block print', kind: 'running', fabric: 'Voil 92', print: 'Vertical', rate: 14 }] });
  await refuse(printerRateEdit('m@x.com', X('add', { values: { vendor: ['VND001'], service: 'Block print', kind: 'running', fabric: 'Voil 92', print: 'Vertical', rate: 15 } }), deps(db, HR)), /already has an approved rate/);
  assert.equal(prCheck({ vendor: [] }, null, { rows: [], vendors: [], allowed: new Set() }), 'Tick at least one vendor.');
  assert.equal(prPlan([], { rows: [], vendors: [], allowed: new Set() }).rows.length, 0);
});
