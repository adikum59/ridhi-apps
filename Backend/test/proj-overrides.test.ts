import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projOverrides, checkProjOverrides, PO_NO_RIGHT, PO_MAX_CELLS } from '../src/erp/actions/proj-overrides.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const START = () => ({
  'rp_projOverride/AAA-1|2026-12': { value: 10, by: 'old@x.com', at: '2026-11-01' },
  'rp_projOverride/AAA-2|2026-12': { value: 20, by: 'old@x.com', at: '2026-11-01' },
  'rp_projOverride/AAA-1|2027-01': { value: 30, by: 'old@x.com', at: '2026-11-01' },
  'rp_launchTpl/Tablecloth': { sizes: { '60x60': 5 }, by: 'old@x.com', at: '2026-11-01' },
  'rp_revTarget/SP|TABLECLOTH|2026-12': { value: 1000, by: 'old@x.com', at: '2026-11-01' },
  'rp_revTarget/CPC|TABLECLOTH|2026-12': { value: 2000, by: 'old@x.com', at: '2026-11-01' },
  'rp_revTarget/SP|TABLECLOTH|2027-01': { value: 3000, by: 'old@x.com', at: '2026-11-01' },
  'rp_revTargetTotal/SP|2026-12': { value: 50000, by: 'old@x.com', at: '2026-11-01' },
  'rp_revTargetTotal/ALL|2026-12': { value: 90000, by: 'old@x.com', at: '2026-11-01' },
});
const deps = (db: any, perms: any = { admin: true }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const ME = 'm@x.com';
const run = (db: any, op: string, o: any = {}, perms: any = { admin: true }, id = 'req-12345678') =>
  projOverrides(ME, { requestId: id, op: op as any, ...o }, deps(db, perms));

test('input words', () => {
  assert.match(checkProjOverrides({ requestId: 'short', op: 'set-cell' }), /no id/);
  assert.match(checkProjOverrides({ requestId: 'req-12345678', op: 'zap' }), /Say what to do/);
  assert.match(checkProjOverrides({ requestId: 'req-12345678', op: 'set-cell', sku: 'A/B', month: '2026-12' }), /Which SKU/);
  assert.match(checkProjOverrides({ requestId: 'req-12345678', op: 'set-cell', sku: 'A', month: '2026-13' }), /month/);
  assert.match(checkProjOverrides({ requestId: 'req-12345678', op: 'set-cell', sku: 'A', month: '2026-12', value: 'abc' }), /number of pieces/);
  assert.match(checkProjOverrides({ requestId: 'req-12345678', op: 'target', brand: 'XX', sub: 'a', month: '2026-12' }), /SP or CPC/);
  assert.match(checkProjOverrides({ requestId: 'req-12345678', op: 'target-total', pick: 'ALL', month: '2026-12', value: '12abc' }), /not an amount/);
  assert.equal(checkProjOverrides({ requestId: 'req-12345678', op: 'set-cell', sku: 'A', month: '2026-12', value: '' }), '');
});

test('rights: admin or replProj, never a vendor, nobody else', async () => {
  const db = fakeTxDb(START());
  const o = { sku: 'AAA-9', month: '2026-12', value: 5 };
  for (const p of [null, {}, { prodEdit: true }, { vendor: true, admin: true }, { vendor: true, replProj: true }]) await assert.rejects(run(db, 'set-cell', o, p), new RegExp(PO_NO_RIGHT.slice(0, 25)));
  assert.equal(db.writes(), 0);
  assert.equal((await run(db, 'set-cell', o, { replProj: true })).ok, true);
  assert.equal((await run(db, 'target-total', { pick: 'SP', month: '2027-02', value: 5 }, { replProj: true }, 'req-87654321')).ok, true);
});

test('set-cell: rounds, floors at 0, stamps, repeat writes nothing, empty clears', async () => {
  const db = fakeTxDb(START());
  const r = await run(db, 'set-cell', { sku: ' aaa-9 ', month: '2026-12', value: '12.6' });
  assert.equal(r.repeat, false); assert.equal(r.value, 13);
  assert.deepEqual(db.store['rp_projOverride/AAA-9|2026-12'], { value: 13, by: ME, at: '2026-12-09T06:00:00.000Z' });
  const w = db.writes();
  assert.equal((await run(db, 'set-cell', { sku: 'AAA-9', month: '2026-12', value: 13 }, { admin: true }, 'req-22222222')).repeat, true);
  assert.equal(db.writes(), w);
  await run(db, 'set-cell', { sku: 'AAA-9', month: '2026-12', value: -4 }, { admin: true }, 'req-33333333');
  assert.equal(db.store['rp_projOverride/AAA-9|2026-12'].value, 0);
  const c = await run(db, 'set-cell', { sku: 'AAA-9', month: '2026-12', value: '' }, { admin: true }, 'req-44444444');
  assert.equal(c.repeat, false); assert.equal('rp_projOverride/AAA-9|2026-12' in db.store, false);
  assert.equal((await run(db, 'set-cell', { sku: 'AAA-9', month: '2026-12', value: null }, { admin: true }, 'req-55555555')).repeat, true);
});

test('set-many: all or nothing with a list of bad lines, caps, repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const cells = [{ sku: 'bbb-1', month: '2026-12', value: '1,200' }, { sku: 'AAA-1', month: '2026-12', value: 10 }, { sku: 'CCC-1', month: '2027-01', value: -3 }];
  const r = await run(db, 'set-many', { cells });
  assert.equal(r.repeat, false); assert.equal(r.written, 2);          // AAA-1 already says 10
  assert.equal(db.store['rp_projOverride/BBB-1|2026-12'].value, 1200);
  assert.equal(db.store['rp_projOverride/CCC-1|2027-01'].value, 0);
  const w = db.writes();
  assert.equal((await run(db, 'set-many', { cells }, { admin: true }, 'req-22222222')).repeat, true);
  assert.equal(db.writes(), w);
  const err: any = await run(db, 'set-many', { cells: [{ sku: 'X-1', month: '2026-12', value: 1 }, { sku: 'X-2', month: '2026-12', value: 1.5 }, { sku: 'X-1', month: '2026-12', value: 2 }, { sku: 'X-3', month: 'dec', value: 2 }, { sku: 'X-4', month: '2026-12', value: 'abc' }] }, { admin: true }, 'req-33333333').catch(e => e);
  assert.match(err.message, /4 line\(s\) refused, nothing saved/);
  assert.equal(err.bad.length, 4); assert.equal(err.bad[0].line, 2);
  assert.equal('rp_projOverride/X-1|2026-12' in db.store, false); assert.equal(db.writes(), w);
  await assert.rejects(run(db, 'set-many', { cells: [] }), /No usable/);
  await assert.rejects(run(db, 'set-many', { cells: new Array(PO_MAX_CELLS + 1).fill({ sku: 'A', month: '2026-12', value: 1 }) }), /too many cells/);
});

test('clear-month removes only that month', async () => {
  const db = fakeTxDb(START());
  const r = await run(db, 'clear-month', { month: '2026-12' });
  assert.equal(r.cleared, 2);
  assert.deepEqual(Object.keys(db.store).filter(k => k.startsWith('rp_projOverride/')), ['rp_projOverride/AAA-1|2027-01']);
  assert.equal((await run(db, 'clear-month', { month: '2026-12' }, { admin: true }, 'req-22222222')).repeat, true);
});

test('launch-template: save, same again writes nothing, empty clears, bad quantity refused', async () => {
  const db = fakeTxDb(START());
  const r = await run(db, 'launch-template', { article: 'Cushion', sizes: { '16x16': '4', '18x18': -2.4 } });
  assert.equal(r.repeat, false);
  assert.deepEqual(db.store['rp_launchTpl/Cushion'].sizes, { '16x16': 4, '18x18': 0 }); assert.equal(db.store['rp_launchTpl/Cushion'].by, ME);
  const w = db.writes();
  assert.equal((await run(db, 'launch-template', { article: 'Cushion', sizes: { '18x18': 0, '16x16': 4 } }, { admin: true }, 'req-22222222')).repeat, true);
  assert.equal(db.writes(), w);
  await assert.rejects(run(db, 'launch-template', { article: 'Cushion', sizes: { '16x16': 'lots' } }), /not a number/);
  assert.equal((await run(db, 'launch-template', { article: 'Tablecloth', sizes: null }, { admin: true }, 'req-33333333')).repeat, false);
  assert.equal('rp_launchTpl/Tablecloth' in db.store, false);
});

test('targets: digits only, article key upper case, total per pick, clear leaves the other brand', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(run(db, 'target', { brand: 'SP', sub: 'Cushion', month: '2026-12', value: '1e3' }), /not an amount/);
  const r = await run(db, 'target', { brand: 'SP', sub: ' Cushion ', month: '2026-12', value: '1234.6' });
  assert.equal(r.key, 'SP|CUSHION|2026-12'); assert.equal(db.store['rp_revTarget/SP|CUSHION|2026-12'].value, 1235);
  assert.equal((await run(db, 'target', { brand: 'SP', sub: 'Cushion', month: '2026-12', value: 1235 }, { admin: true }, 'req-22222222')).repeat, true);
  await run(db, 'target-total', { pick: 'CPC', month: '2026-12', value: 7 }, { admin: true }, 'req-33333333');
  assert.equal(db.store['rp_revTargetTotal/CPC|2026-12'].value, 7);
  const c = await run(db, 'target-clear', { pick: 'SP', month: '2026-12' }, { admin: true }, 'req-44444444');
  assert.equal(c.cleared, 2); assert.equal(c.total, true);
  assert.equal('rp_revTarget/SP|TABLECLOTH|2026-12' in db.store, false); assert.equal('rp_revTarget/SP|CUSHION|2026-12' in db.store, false);
  assert.equal('rp_revTargetTotal/SP|2026-12' in db.store, false);
  for (const k of ['rp_revTarget/CPC|TABLECLOTH|2026-12', 'rp_revTarget/SP|TABLECLOTH|2027-01', 'rp_revTargetTotal/ALL|2026-12', 'rp_revTargetTotal/CPC|2026-12']) assert.ok(k in db.store, k);
  await run(db, 'target-clear', { pick: 'ALL', month: '2026-12' }, { admin: true }, 'req-55555555');
  assert.equal('rp_revTarget/CPC|TABLECLOTH|2026-12' in db.store, false); assert.equal('rp_revTargetTotal/ALL|2026-12' in db.store, false);
  const w = db.writes();
  assert.equal((await run(db, 'target', { brand: 'SP', sub: 'Cushion', month: '2026-12', value: null }, { admin: true }, 'req-66666666')).repeat, true);
  assert.equal(db.writes(), w);
});

test('a failure in the work commits nothing', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(run(db, 'launch-template', { article: 'Cushion', sizes: { a: 1, b: 'x' } }));
  assert.equal(db.commits(), 0); assert.equal('rp_launchTpl/Cushion' in db.store, false);
});
