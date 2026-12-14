import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { reportSavesA, checkReportSavesA, RSA_NO_EDIT, RSA_NOT_ADMIN } from '../src/erp/actions/report-saves-a.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const AT = '2026-12-09T06:00:00.000Z';
const START = () => ({
  'pt_contractorHeads/2026-12-07/pradeep_contractor': 20,
  'pt_contractorHeads/_settings/target': 25000,
  'pt_teamSize/pradeep contractor': { name: 'Pradeep Contractor', sizes: [{ n: 20, from: '2026-09-01', by: 'old@x.com', at: '2026-09-01T00:00:00.000Z' }] },
  'pt_kaTargets': { perPerson: 30000, by: { 'pradeep contractor': 600000 }, at: '2026-11-01T00:00:00.000Z', setBy: 'old@x.com' },
});
const deps = (db: any, perms: any = { admin: true }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const ME = 'm@x.com';
const run = (db: any, op: string, o: any = {}, perms: any = { admin: true }, id = 'req-12345678') =>
  reportSavesA(ME, { requestId: id, op: op as any, ...o }, deps(db, perms));

test('input words', () => {
  const ok = { requestId: 'req-12345678' };
  assert.match(checkReportSavesA({ requestId: 'short', op: 'heads' }), /no id/);
  assert.match(checkReportSavesA({ ...ok, op: 'zap' }), /Say what to do/);
  assert.match(checkReportSavesA({ ...ok, op: 'heads', week: 'last week', name: 'x', value: 1 }), /Which week/);
  assert.match(checkReportSavesA({ ...ok, op: 'heads', week: '2026-02-30', name: 'x', value: 1 }), /Which week/);
  assert.match(checkReportSavesA({ ...ok, op: 'heads', week: '2026-12-07', name: ' / ', value: 1 }), /Which name/);
  assert.match(checkReportSavesA({ ...ok, op: 'heads', week: '2026-12-07', name: 'x', value: 'abc' }), /not a number/);
  assert.match(checkReportSavesA({ ...ok, op: 'heads', week: '_settings', name: 'foo', value: 1 }), /settings/);
  assert.equal(checkReportSavesA({ ...ok, op: 'heads', week: '_settings', name: 'perDay', value: '' }), '');
  assert.match(checkReportSavesA({ ...ok, op: 'team-size', name: 'x', n: '2.5', from: '2026-12-07' }), /whole number/);
  assert.match(checkReportSavesA({ ...ok, op: 'team-size', name: 'x', n: 501, from: '2026-12-07' }), /whole number/);
  assert.match(checkReportSavesA({ ...ok, op: 'team-size', name: 'x', n: 5, from: '2026-13-45' }), /From which date/);
  assert.match(checkReportSavesA({ ...ok, op: 'team-size', name: '', n: 5, from: '2026-12-07' }), /Which name/);
  assert.match(checkReportSavesA({ ...ok, op: 'ka-targets', perPerson: 'Infinity' }), /rupees a month/);
  assert.match(checkReportSavesA({ ...ok, op: 'ka-targets', perPerson: '1e9' }), /rupees a month/);
  assert.match(checkReportSavesA({ ...ok, op: 'ka-targets', perPerson: 1, by: { a: 'x' } }), /not an amount/);
  assert.match(checkReportSavesA({ ...ok, op: 'ka-targets', by: { 'a/b': 5 } }), /not a name/);
  assert.equal(checkReportSavesA({ ...ok, op: 'ka-targets', perPerson: '', by: { a: '' } }), '');
});

test('rights: headcount and team size = admin or prodEdit; targets = admin only; never a vendor', async () => {
  const db = fakeTxDb(START());
  const h = { week: '2026-12-07', name: 'Pradeep Contractor', value: 22 };
  const t = { name: 'Pradeep Contractor', n: 25, from: '2026-12-07' };
  for (const p of [null, {}, { replProj: true }, { vendor: true, admin: true }, { vendor: true, prodEdit: true }]) {
    await assert.rejects(run(db, 'heads', h, p), new RegExp(RSA_NO_EDIT.slice(0, 25)));
    await assert.rejects(run(db, 'team-size', t, p), new RegExp(RSA_NO_EDIT.slice(0, 25)));
  }
  for (const p of [null, {}, { prodEdit: true }, { vendor: true, admin: true }]) await assert.rejects(run(db, 'ka-targets', { perPerson: 1 }, p), new RegExp(RSA_NOT_ADMIN));
  assert.equal(db.writes(), 0);
  assert.equal((await run(db, 'heads', h, { prodEdit: true })).ok, true);
  assert.equal((await run(db, 'team-size', t, { prodEdit: true }, 'req-87654321')).ok, true);
  assert.equal((await run(db, 'ka-targets', { perPerson: 1 }, { admin: true }, 'req-11111111')).ok, true);
});

test('heads: whole numbers, floors, caps, defaults, keys, repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await run(db, 'heads', { week: '2026-12-07', name: ' Manish Khuswaha. ', value: '12.6' });
  assert.equal(r.repeat, false); assert.equal(r.value, 13);
  assert.equal(db.store['pt_contractorHeads/2026-12-07/manish_khuswaha'], 13);          // a plain number, key cleaned like the page
  const w = db.writes();
  assert.equal((await run(db, 'heads', { week: '2026-12-07', name: 'manish khuswaha', value: 13 }, { admin: true }, 'req-22222222')).repeat, true);
  assert.equal(db.writes(), w);
  await run(db, 'heads', { week: '2026-12-07', name: 'manish khuswaha', value: -4 }, { admin: true }, 'req-33333333');
  assert.equal(db.store['pt_contractorHeads/2026-12-07/manish_khuswaha'], 0);            // below 0 = 0, stored as the page stores it
  await run(db, 'heads', { week: '2026-12-07', name: 'manish khuswaha', value: '' }, { admin: true }, 'req-44444444');
  assert.equal(db.store['pt_contractorHeads/2026-12-07/manish_khuswaha'], 0);
  /* _days: at most 7, empty / 0 = the default 6 */
  await run(db, 'heads', { week: '2026-12-07', name: '_days', value: 9 }, { admin: true }, 'req-55555555');
  assert.equal(db.store['pt_contractorHeads/2026-12-07/_days'], 7);
  await run(db, 'heads', { week: '2026-12-07', name: '_days', value: 0 }, { admin: true }, 'req-66666666');
  assert.equal(db.store['pt_contractorHeads/2026-12-07/_days'], 6);
  /* settings: perDay is stored under "perday"; 0 = default */
  await run(db, 'heads', { week: '_settings', name: 'perDay', value: 0 }, { admin: true }, 'req-77777777');
  assert.equal(db.store['pt_contractorHeads/_settings/perday'], 50);
  await run(db, 'heads', { week: '_settings', name: 'target', value: 30000 }, { admin: true }, 'req-88888888');
  assert.equal(db.store['pt_contractorHeads/_settings/target'], 30000);
  await run(db, 'heads', { week: '_settings', name: 'target', value: '' }, { admin: true }, 'req-99999999');
  assert.equal(db.store['pt_contractorHeads/_settings/target'], 20000);
  /* the old week is untouched */
  assert.equal(db.store['pt_contractorHeads/2026-12-07/pradeep_contractor'], 20);
  await assert.rejects(run(db, 'heads', { week: '2026-12-07', name: 'x', value: 'abc' }), /not a number/);
});

test('team-size: adds a dated size, same date replaces, other dates kept in order, repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await run(db, 'team-size', { name: ' Pradeep Contractor ', n: '25', from: '2026-12-07' });
  assert.equal(r.repeat, false);
  const rec = db.store['pt_teamSize/pradeep contractor'];
  assert.equal(rec.name, 'Pradeep Contractor');
  assert.deepEqual(rec.sizes.map((e: any) => [e.n, e.from]), [[20, '2026-09-01'], [25, '2026-12-07']]);
  assert.deepEqual(rec.sizes[1], { n: 25, from: '2026-12-07', by: ME, at: AT });
  assert.deepEqual(rec.sizes[0], { n: 20, from: '2026-09-01', by: 'old@x.com', at: '2026-09-01T00:00:00.000Z' });   // the older size is left as it was
  const w = db.writes();
  assert.equal((await run(db, 'team-size', { name: 'pradeep contractor', n: 25, from: '2026-12-07' }, { admin: true }, 'req-22222222')).repeat, true);
  assert.equal(db.writes(), w);
  await run(db, 'team-size', { name: 'Pradeep Contractor', n: 18, from: '2026-12-07' }, { admin: true }, 'req-33333333');   // same date replaces
  assert.deepEqual(db.store['pt_teamSize/pradeep contractor'].sizes.map((e: any) => [e.n, e.from]), [[20, '2026-09-01'], [18, '2026-12-07']]);
  await run(db, 'team-size', { name: 'Pradeep Contractor', n: 22, from: '2026-10-15' }, { admin: true }, 'req-44444444');   // an earlier date goes in order
  assert.deepEqual(db.store['pt_teamSize/pradeep contractor'].sizes.map((e: any) => e.from), ['2026-09-01', '2026-10-15', '2026-12-07']);
  /* a new name, and a key the page cleans */
  await run(db, 'team-size', { name: 'A.B/C', n: 2, from: '2026-12-01' }, { admin: true }, 'req-55555555');
  assert.equal(db.store['pt_teamSize/a_b_c'].name, 'A.B/C');
  await assert.rejects(run(db, 'team-size', { name: 'x', n: 0, from: '2026-12-01' }), /whole number/);
});

test('ka-targets: rupees rounded, empty boxes left out, saved whole, repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await run(db, 'ka-targets', { perPerson: '32000.4', by: { 'Pradeep Contractor': '650000', 'someone else': '', 'Ravi K': 15000.6 } });
  assert.equal(r.repeat, false);
  assert.deepEqual(db.store['pt_kaTargets'], { perPerson: 32000, by: { 'pradeep contractor': 650000, 'ravi k': 15001 }, at: AT, setBy: ME });
  const w = db.writes();
  const again = await run(db, 'ka-targets', { perPerson: 32000, by: { 'ravi k': 15001, 'pradeep contractor': 650000 } }, { admin: true }, 'req-22222222');
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
  /* a name not sent loses its own target: the dialog sends every box */
  await run(db, 'ka-targets', { perPerson: 32000, by: { 'ravi k': 15001 } }, { admin: true }, 'req-33333333');
  assert.deepEqual(db.store['pt_kaTargets'].by, { 'ravi k': 15001 });
  /* everything empty still writes the record, as the page does (perPerson 0) */
  await run(db, 'ka-targets', { perPerson: '', by: {} }, { admin: true }, 'req-44444444');
  assert.deepEqual(db.store['pt_kaTargets'], { perPerson: 0, by: {}, at: AT, setBy: ME });
  await assert.rejects(run(db, 'ka-targets', { perPerson: 'abc' }), /rupees a month/);
  await assert.rejects(run(db, 'ka-targets', { perPerson: 1, by: { a: '-5' } }), /not an amount/);
});

test('a refused request writes nothing and the first save of a fresh store works', async () => {
  const db = fakeTxDb({});
  await assert.rejects(run(db, 'heads', { week: 'x', name: 'a', value: 1 }), /Which week/);
  assert.equal(db.writes(), 0);
  assert.equal((await run(db, 'ka-targets', { perPerson: 5 })).written, 1);
  assert.equal((await run(db, 'team-size', { name: 'New Name', n: 1, from: '2026-12-01' }, { admin: true }, 'req-22222222')).written, 1);
  assert.equal((await run(db, 'heads', { week: '2026-12-07', name: 'New Name', value: 0 }, { admin: true }, 'req-33333333')).written, 1);
});

test('the source asks for the page\'s right and the page has it', () => {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(join(HERE, '..', 'src', 'erp', 'actions', 'report-saves-a.ts'), 'utf8');
  const page = readFileSync(join(HERE, '..', '..', 'Replenish-App', 'src', 'app', 'core', 'access-design.js'), 'utf8');
  assert.match(src, /\bprodEdit\b/);
  assert.ok(new RegExp(`\\['prodEdit',`).test(page.slice(page.indexOf('const RIGHTS = ['))), 'the page has no right prodEdit');
});
