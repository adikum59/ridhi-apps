import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportSavesB, checkReportSavesB, RSB_NO_RIGHT, RSB_MAX_PICKS, RSB_MAX_FREIGHT_ROWS, levelKey, dayOf } from '../src/erp/actions/report-saves-b.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const START = () => ({
  'pt_articleLevel/tablecloth__rect': { articleType: 'Tablecloth', subtype: 'Rect', level: 'hard', by: 'old@x.com', at: '2026-11-01' },
  'pt_articleLevel/cushion__plain': 'easy',
  'pt_meeting/2026-12-06/notes/prod': 'old note',
  'pt_meeting/_groups/g_1': { name: 'A + B', members: ['A', 'B'] },
  'pt_freight/fr_2026_12_01_FBA1': { id: 'fr_2026_12_01_FBA1', date: '2026-12-01', no: 'FBA1', mode: 'Air', carrier: 'DHL', cartons: 4, kg: 62, pcs: 180, amount: 31500, cur: 'INR', notes: '', by: 'old@x.com', at: '2026-11-01' },
});
const deps = (db: any, perms: any = { admin: true }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const ME = 'm@x.com';
const run = (db: any, op: string, o: any = {}, perms: any = { admin: true }, id = 'req-12345678') =>
  reportSavesB(ME, { requestId: id, op: op as any, ...o }, deps(db, perms));
const HEAD = ['Date', 'Order / Shipment No', 'Mode', 'Carrier', 'Cartons', 'Weight kg', 'Pieces', 'Freight', 'Currency', 'Notes'];

test('input words', () => {
  assert.match(checkReportSavesB({ requestId: 'short', op: 'meeting-note' }), /no id/);
  assert.match(checkReportSavesB({ requestId: 'req-12345678', op: 'zap' }), /Say what to do/);
  assert.match(checkReportSavesB({ requestId: 'req-12345678', op: 'article-levels', picks: [] }), /No article levels/);
  assert.match(checkReportSavesB({ requestId: 'req-12345678', op: 'article-levels', picks: new Array(RSB_MAX_PICKS + 1).fill({}) }), /too many/);
  assert.match(checkReportSavesB({ requestId: 'req-12345678', op: 'meeting-note', week: 'last week', key: 'prod' }), /first day of the week/);
  assert.match(checkReportSavesB({ requestId: 'req-12345678', op: 'meeting-note', week: '2026-12-06', key: '../x' }), /Which note box/);
  assert.match(checkReportSavesB({ requestId: 'req-12345678', op: 'meeting-note', week: '2026-12-06', key: 'prod', text: 'x'.repeat(4001) }), /too long/);
  assert.match(checkReportSavesB({ requestId: 'req-12345678', op: 'freight-sheet', rows: [HEAD] }), /no rows/);
  assert.match(checkReportSavesB({ requestId: 'req-12345678', op: 'freight-sheet', rows: new Array(RSB_MAX_FREIGHT_ROWS + 2).fill(HEAD) }), /too many lines/);
  assert.equal(checkReportSavesB({ requestId: 'req-12345678', op: 'meeting-note', week: '2026-12-06', key: 'prod', text: '' }), '');
  assert.equal(levelKey(' Table.cloth ', 'A/B'), 'table_cloth__a_b'); assert.equal(levelKey('', ''), '__');
  assert.equal(dayOf('06-10-2026'), '2026-10-06'); assert.equal(dayOf('31-02-2026'), null); assert.equal(dayOf('2026-10-06T10:00:00Z'), '2026-10-06'); assert.equal(dayOf('x'), null);
});

test('rights: admin or prodEdit, never a vendor, nobody else', async () => {
  const db = fakeTxDb(START());
  const o = { week: '2026-12-06', key: 'prod', text: 'hi' };
  for (const p of [null, {}, { replProj: true }, { vendor: true, admin: true }, { vendor: true, prodEdit: true }]) await assert.rejects(run(db, 'meeting-note', o, p), new RegExp(RSB_NO_RIGHT.slice(0, 25)));
  assert.equal(db.writes(), 0);
  assert.equal((await run(db, 'meeting-note', o, { prodEdit: true })).ok, true);
});

test('article levels: only changes written, old plain-word row understood, take off, repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const picks = [
    { articleType: 'Tablecloth', subtype: 'Rect', level: 'hard' },     // same: nothing
    { articleType: 'Cushion', subtype: 'Plain', level: 'easy' },       // same as the old plain-word row: nothing
    { articleType: 'Runner', subtype: 'Long', level: 'MID' },          // new
    { articleType: 'Napkin', subtype: '', level: '' },                 // not set, stays not set
  ];
  const r = await run(db, 'article-levels', { picks });
  assert.equal(r.written, 1); assert.equal(r.changed, 1);
  assert.deepEqual(db.store['pt_articleLevel/runner__long'], { articleType: 'Runner', subtype: 'Long', level: 'mid', by: ME, at: '2026-12-09T06:00:00.000Z' });
  const w = db.writes();
  assert.equal((await run(db, 'article-levels', { picks }, { admin: true }, 'req-22222222')).repeat, true); assert.equal(db.writes(), w);
  const off = await run(db, 'article-levels', { picks: [{ articleType: 'Tablecloth', subtype: 'Rect', level: '' }] }, { prodEdit: true }, 'req-33333333');
  assert.equal(off.written, 1); assert.equal('pt_articleLevel/tablecloth__rect' in db.store, false);
});

test('article levels: bad lines refuse everything with a list', async () => {
  const db = fakeTxDb(START());
  const err: any = await run(db, 'article-levels', { picks: [{ articleType: 'A', subtype: 'b', level: 'easy' }, { articleType: '', subtype: '', level: 'easy' }, { articleType: 'C', subtype: '', level: 'tough' }, { articleType: 'a', subtype: 'B', level: 'hard' }, null] }).catch(e => e);
  assert.match(err.message, /4 line\(s\) refused, nothing saved/); assert.equal(err.bad.length, 4); assert.equal(err.bad[0].line, 2);
  assert.equal(db.writes(), 0); assert.equal(db.commits(), 0);
});

test('meeting note: save, same again writes nothing, empty removes, groups store untouched', async () => {
  const db = fakeTxDb(START());
  const o = { week: '2026-12-06', key: 'supply', text: 'Fabric late' };
  const r = await run(db, 'meeting-note', o);
  assert.equal(r.repeat, false); assert.equal(db.store['pt_meeting/2026-12-06/notes/supply'], 'Fabric late');
  const w = db.writes();
  assert.equal((await run(db, 'meeting-note', o, { admin: true }, 'req-22222222')).repeat, true); assert.equal(db.writes(), w);
  await run(db, 'meeting-note', { ...o, text: 'Fabric came' }, { admin: true }, 'req-33333333');
  assert.equal(db.store['pt_meeting/2026-12-06/notes/supply'], 'Fabric came');
  const c = await run(db, 'meeting-note', { ...o, text: '   ' }, { admin: true }, 'req-44444444');
  assert.equal(c.repeat, false); assert.equal('pt_meeting/2026-12-06/notes/supply' in db.store, false);
  assert.equal((await run(db, 'meeting-note', { ...o, text: '' }, { admin: true }, 'req-55555555')).repeat, true);
  assert.ok('pt_meeting/_groups/g_1' in db.store); assert.equal(db.store['pt_meeting/2026-12-06/notes/prod'], 'old note');
});

test('freight sheet: saves lines, same date + number replaces, repeat writes nothing, columns by name', async () => {
  const db = fakeTxDb(START());
  const rows = [HEAD,
    ['06-10-2026', 'FBA2', 'air', 'DHL', 4, '62', '180', '31,500', 'inr', 'first'],
    ['2026-10-07', 'SO/77', 'Shopify', '', '', '', '', 1200.5, '', ''],
    ['', '', '', '', '', '', '', '', '', ''],                        // an empty line is skipped
    ['01-12-2026', 'FBA1', 'Air', 'DHL', 4, 62, 180, 40000, 'INR', 'dearer now']];   // replaces the stored line
  const r = await run(db, 'freight-sheet', { rows });
  assert.equal(r.lines, 3); assert.equal(r.changed, 3); assert.equal(r.repeat, false);
  assert.deepEqual(db.store['pt_freight/fr_2026_10_06_FBA2'], { id: 'fr_2026_10_06_FBA2', date: '2026-10-06', no: 'FBA2', mode: 'Air', carrier: 'DHL', cartons: 4, kg: 62, pcs: 180, amount: 31500, cur: 'INR', notes: 'first', by: ME, at: '2026-12-09T06:00:00.000Z' });
  assert.equal(db.store['pt_freight/fr_2026_10_07_SO_77'].mode, 'Shop'); assert.equal(db.store['pt_freight/fr_2026_10_07_SO_77'].amount, 1200.5);
  assert.equal(db.store['pt_freight/fr_2026_12_01_FBA1'].amount, 40000);
  const w = db.writes();
  assert.equal((await run(db, 'freight-sheet', { rows }, { prodEdit: true }, 'req-22222222')).repeat, true); assert.equal(db.writes(), w);
  // a sheet with the columns in another order and the page's other names
  const r2 = await run(db, 'freight-sheet', { rows: [['Amount', 'Mode', 'Order', 'Date'], [10, 'sea', 'X9', '2026-12-02']] }, { admin: true }, 'req-33333333');
  assert.equal(r2.changed, 1); assert.equal(db.store['pt_freight/fr_2026_12_02_X9'].mode, 'Sea');
});

test('freight sheet: all or nothing, list of bad lines, missing columns, clash with a stored line', async () => {
  const db = fakeTxDb(START());
  const rows = [HEAD,
    ['06-10-2026', 'A1', 'Air', '', '', '', '', 100, 'INR', ''],
    ['31-02-2026', 'A2', 'Air', '', '', '', '', 100, 'INR', ''],          // not a day
    ['06-10-2026', 'A3', 'Rail', '', '', '', '', 100, 'INR', ''],         // mode
    ['06-10-2026', 'A4', 'Air', '', '', '', '', '12abc', 'INR', ''],      // not a plain number (page saved 12)
    ['06-10-2026', 'A5', 'Air', '', 'x', '', '', 5, 'INR', ''],           // cartons text
    ['06-10-2026', 'A1', 'Air', '', '', '', '', 100, 'INR', ''],          // same date + number twice
    ['06-10-2026', 'A6', 'Air', '', '', '', '', 5, 'RUPEES', ''],         // currency
    ['06-10-2026', '', 'Air', '', '', '', '', 5, 'INR', '']];             // no number
  const err: any = await run(db, 'freight-sheet', { rows }).catch(e => e);
  assert.match(err.message, /7 line\(s\) refused, nothing saved/); assert.equal(err.bad.length, 7); assert.equal(err.bad[0].line, 3);
  assert.equal(db.writes(), 0); assert.equal(db.commits(), 0);
  await assert.rejects(run(db, 'freight-sheet', { rows: [['Date', 'Mode'], ['06-10-2026', 'Air']] }), /needs Date, Order \/ Shipment No, Mode and Freight/);
  await assert.rejects(run(db, 'freight-sheet', { rows: [HEAD, ['', '', '', '', '', '', '', '', '', '']] }), /no freight rows/);
  // "FBA/1" and "FBA-1" become the same id as a stored "FBA1"? no - they differ; but stored "FBA 1" vs sheet "FBA-1" do clash
  const db2 = fakeTxDb({ 'pt_freight/fr_2026_12_01_FBA_1': { id: 'fr_2026_12_01_FBA_1', date: '2026-12-01', no: 'FBA 1', mode: 'Air', amount: 1, kg: 0, pcs: 0, cartons: 0, cur: 'INR', carrier: '', notes: '' } });
  await assert.rejects(run(db2, 'freight-sheet', { rows: [HEAD, ['01-12-2026', 'FBA-1', 'Air', '', '', '', '', 5, 'INR', '']] }), /would replace the stored line/);
  assert.equal(db2.writes(), 0);
});

test('a failure in the work commits nothing', async () => {
  const db = fakeTxDb(START());
  const bad = { ...db, tx: async (work: any, e: string) => db.tx(async (sql: any) => { await work(sql); throw new Error('boom'); }, e) };
  await assert.rejects(reportSavesB(ME, { requestId: 'req-12345678', op: 'meeting-note', week: '2026-12-06', key: 'x', text: 'y' }, deps(bad)), /boom/);
  assert.equal(db.commits(), 0); assert.equal('pt_meeting/2026-12-06/notes/x' in db.store, false);
});
