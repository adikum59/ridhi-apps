import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportReads, checkReport, ptDtMs, ptList, mergeBase, roster, rateRows, rateLookup, rangeOf, REP_NO_SCREEN, REP_MAX_DAYS } from '../src/erp/actions/report-reads.ts';
import { fakeTxDb } from './fake-tx-db.ts';

/* 7-9 December 2026 (Mon-Wed); "now" is Wed 9 Dec, 14:30 India time */
const NOW = Date.parse('2026-12-09T09:00:00Z');
const Q = { from: '2026-12-07', to: '2026-12-09' };
const CC = 'Company Contractor', EC = 'External Contractor';

const EMP = [
  [CC, 'Asha', 'Stitching', '1'], [EC, 'Pradeep', 'Stitching'], ['Company Role', 'Meena', 'Stitching'],
  [CC, 'Ravi', 'Cutting'], [CC, 'Vikas', 'Store'], [CC, 'Vikas', 'Stitching'], [CC, 'Zed', 'Stitching'],
  ['x', CC, 'Stitching'],   // a name that is an employment type: skipped, as the page skips it
];
const RATES = [['Cushion', 'Plain', '16x16', CC, '5', '0'], ['Cushion', 'Plain', '18x18', CC, '6', '0'], ['Table', 'Runner', '', EC, '2.5', '0']];
const cush = { articleType: 'Cushion', articleSubtype: 'Plain', size: '16x16' };
const BASE: Record<string, any> = {
  // Asha: issued 100 on 7 Dec, 60 back on 8 Dec, 2 rejected: 60 x 5 = 300
  'pt_baseData/b1': { empName: 'Asha', empType: CC, ...cush, issueDate: '07/12/2026, 10:00', issuePieces: 100, receivedPieces: 60, receivingDate: '08/12/2026, 15:30', rejectionPieces: 2 },
  // a completed row (kept by the day it came back): issued before the range; a Bolster has no rate of its own, the rate without the article is used: 50 x 5
  'pt_baseDone/2026-12-09/b2': { empName: 'Asha', empType: CC, articleType: 'Bolster', articleSubtype: 'Plain', size: '16x16', issueDate: '05/12/2026, 09:00', issuePieces: 50, receivedPieces: 50, receivingDate: '09/12/2026, 09:00', rejectionPieces: 1 },
  // Pradeep (external): 200 issued 8 Dec, 20 back 9 Dec, size blank: 20 x 2.5
  'pt_baseData/b3': { empName: 'Pradeep', empType: EC, articleType: 'Table', articleSubtype: 'Runner', size: '', issueDate: '08/12/2026, 11:00', issuePieces: 200, receivedPieces: 20, receivingDate: '09/12/2026, 12:00' },
  // received but the row has no receiving date yet: not made, counted as undated
  'pt_baseData/b4': { empName: 'Pradeep', empType: EC, articleType: 'Table', articleSubtype: 'Runner', size: '', issueDate: '09/12/2026, 08:00', issuePieces: 40, receivedPieces: 30 },
  // nobody's name: counted in the factory's issued, not in any karigar's row
  'pt_baseData/b5': { issueDate: '08/12/2026, 10:00', issuePieces: 7 },
  // not on the list: dept "(not on the list)", no rate for an empty type; received at the very first minute of the range
  'pt_baseData/b6': { empName: 'Ghost', empType: '', ...cush, issueDate: '01/12/2026', issuePieces: 10, receivedPieces: 10, receivingDate: '07/12/2026, 00:00' },
  // back at midnight after the last day: out of the range (the end is exclusive); issued 2 Dec: out too
  'pt_baseData/b7': { empName: 'Asha', empType: CC, ...cush, issueDate: '02/12/2026, 09:00', issuePieces: 30, receivedPieces: 30, receivingDate: '10/12/2026, 00:00' },
  // in both parts: the open part's fields win (received 8, not 5)
  'pt_baseDone/2026-12-08/b9': { empName: 'Asha', empType: CC, ...cush, issueDate: '08/12/2026, 09:00', issuePieces: 20, receivedPieces: 5, receivingDate: '08/12/2026, 18:00' },
  'pt_baseData/b9': { receivedPieces: 8 },
};
const CUT = {
  'pt_cuttingData/c1': { pieces: 300, cutDate: '08/12/2026, 10:00' }, 'pt_cuttingData/c2': { pieces: 100, cutDate: '10/12/2026, 09:00' },
  'pt_cuttingData/c3': { pieces: '40', cutDate: '07/12/2026, 00:00' },
};
const PRESS = { 'pt_pressInventory/p1': { pieces: '55', entryDate: '09/12/2026, 10:00' }, 'pt_pressInventory/p2': { pieces: 99, entryDate: '06/12/2026, 10:00' } };
const STORE = { pt_empList: EMP, pt_rateList: RATES, ...BASE, ...CUT, ...PRESS };

const mk = (store: Record<string, any> = STORE, perms: any = { admin: true }) => {
  const db = fakeTxDb(store);
  return { db, deps: { tx: db.tx as any, perms: async () => perms, now: () => NOW } };
};
const ask = (x: any, store?: Record<string, any>, perms?: any) => { const m = mk(store, perms); return reportReads('a@x.com', x, m.deps).then(r => ({ r, m })); };

test('the page\'s date reading: day first, India time, a date alone is midnight, nothing readable is 0', () => {
  assert.equal(ptDtMs('09/12/2026, 08:00'), Date.parse('2026-12-09T02:30:00Z'));
  assert.equal(ptDtMs('09/12/2026'), Date.parse('2026-12-08T18:30:00Z'));
  assert.equal(ptDtMs('2026-12-09T08:00'), Date.parse('2026-12-09T02:30:00Z'));
  assert.equal(ptDtMs('2026-12-09T08:00:00Z'), Date.parse('2026-12-09T08:00:00Z'));
  assert.equal(ptDtMs(''), 0); assert.equal(ptDtMs('soon'), 0);
  const r = rangeOf('2026-12-07', '2026-12-09');
  assert.equal(r.days, 3); assert.equal(r.fromMs, Date.parse('2026-12-06T18:30:00Z')); assert.equal(r.toMs, Date.parse('2026-12-09T18:30:00Z'));
});

test('the page\'s list, roster and rate rules', () => {
  assert.deepEqual(ptList({ a: { x: 1 }, b: [1], c: 5 }), [{ _key: 'a', x: 1 }, { _key: 'b', value: [1] }, { _key: 'c', value: 5 }]);
  assert.deepEqual(ptList([null, { y: 2 }]), [{ y: 2 }]);
  const m = roster(EMP);
  assert.equal(m.has('company contractor'), false, 'a name that is an employment type is skipped');
  assert.deepEqual([m.get('vikas')!.dept, m.get('vikas')!.also], ['Stitching', ['Store']], 'a stitching line wins, the other role is kept');
  const rate = rateLookup(rateRows(RATES));
  assert.equal(rate('Cushion', 'Plain', '16x16', CC), 5);
  assert.equal(rate('Bolster', 'Plain', '16x16', CC), 5, 'without the article');
  assert.equal(rate('Bolster', 'Plain', '99x99', CC), 5, 'without the size');
  assert.equal(rate('Cushion', 'Plain', '16x16', ''), 0, 'no rate for another type');
  assert.deepEqual(Object.keys(mergeBase({ a: { n: 2 } }, { '2026-12-01': { a: { n: 1, m: 1 } }, _ver: { x: 1 } })), ['a']);
});

test('the question: op, real days, last not before first, at most 93 days, short text, row limit', () => {
  assert.equal(checkReport({ op: 'karigar', ...Q }), '');
  assert.match(checkReport(null), /Nothing/);
  assert.match(checkReport({ op: 'x', ...Q }), /Say which report/);
  assert.match(checkReport({ op: 'karigar', from: '2026-12-01' }), /first and last day/);
  assert.match(checkReport({ op: 'karigar', from: '2026-02-30', to: '2026-03-01' }), /real dates/);
  assert.match(checkReport({ op: 'karigar', from: '2026-12-09', to: '2026-12-01' }), /before/);
  assert.equal(checkReport({ op: 'karigar', from: '2026-09-01', to: '2026-12-02' }), '');                   // 93 days: ok
  assert.match(checkReport({ op: 'karigar', from: '2026-09-01', to: '2026-12-03' }), new RegExp(String(REP_MAX_DAYS)));   // 94: no
  assert.match(checkReport({ op: 'karigar', ...Q, q: 'x'.repeat(101) }), /short text/);
  assert.match(checkReport({ op: 'karigar', ...Q, limit: 501 }), /limit/);
});

test('karigar: pieces issued and made, rejected, pay at the rate list, per person, with the page\'s edges', async () => {
  const { r, m } = await ask({ op: 'karigar', ...Q });
  assert.equal(r.ok, true);
  const by = Object.fromEntries(r.rows.map((x: any) => [x.key, x]));
  // Asha: b1 + b2 + b9 (open part wins: 8, not 5); b7 is out (back at midnight after the last day)
  assert.deepEqual([by.asha.issued, by.asha.received, by.asha.rejected, by.asha.value, by.asha.receiptDays, by.asha.rejectionPct], [120, 118, 3, 590, 2, 2.5]);
  assert.deepEqual([by.pradeep.issued, by.pradeep.received, by.pradeep.value], [240, 20, 50]);
  assert.deepEqual([by.ghost.dept, by.ghost.received, by.ghost.value, by.ghost.noRatePcs], ['(not on the list)', 10, 0, 10]);
  // everybody on the list who is a piece-rate stitcher is there even with nothing; the salaried and the cutter are not
  assert.deepEqual(r.rows.map((x: any) => x.key), ['asha', 'pradeep', 'ghost', 'vikas', 'zed']);
  assert.deepEqual([by.zed.issued, by.zed.received, by.zed.value], [0, 0, 0]);
  assert.deepEqual(r.totals, { karigars: 5, issued: 360, received: 148, rejected: 3, value: 640, noRatePcs: 10 });
  assert.deepEqual(r.byDept.find((d: any) => d.dept === 'Stitching'), { dept: 'Stitching', karigars: 4, issued: 360, received: 138, rejected: 3, value: 640 });
  assert.equal(m.db.writes(), 0); assert.equal(m.db.commits(), 1);
});

test('karigar: the department and search boxes narrow the rows as the page does; the totals follow the rows', async () => {
  const a = (await ask({ op: 'karigar', ...Q, dept: 'stitching', q: 'ASH' })).r;
  assert.deepEqual(a.rows.map((x: any) => x.key), ['asha']);
  assert.equal(a.totals.received, 118);
  const b = (await ask({ op: 'karigar', ...Q, q: 'external' })).r;
  assert.deepEqual(b.rows.map((x: any) => x.key), ['pradeep']);
});

test('karigar: a row cap says so and keeps the totals over every row', async () => {
  const r = (await ask({ op: 'karigar', ...Q, limit: 2 })).r;
  assert.equal(r.rows.length, 2); assert.equal(r.truncated, true); assert.equal(r.rowsTotal, 5); assert.equal(r.totals.received, 148);
});

test('production: the factory\'s totals, by article and by day, undated and what is still out', async () => {
  const { r, m } = await ask({ op: 'production', ...Q });
  assert.equal(r.ok, true);
  assert.deepEqual([r.cut, r.issued, r.received, r.rejected, r.pressed], [340, 367, 148, 3, 55]);
  assert.deepEqual([r.value, r.noRate, r.undated, r.workDays, r.partial], [640, 10, 30, 3, true]);   // partial: the 9th is not over at 14:30
  assert.equal(r.rejectionPct, 2);
  assert.deepEqual(r.byArticle, [{ article: 'Cushion', pieces: 78 }, { article: 'Bolster', pieces: 50 }, { article: 'Table', pieces: 20 }]);
  assert.deepEqual(r.days, [
    { day: '2026-12-07', cut: 40, issued: 100, received: 10, pressed: 0 },
    { day: '2026-12-08', cut: 300, issued: 227, received: 68, pressed: 0 },
    { day: '2026-12-09', cut: 0, issued: 40, received: 70, pressed: 55 }]);
  // still out at 14:30 on the 9th: b4 (40), b5 (7) and b7 (30, back "tomorrow"); only b7 is over 3 days old
  assert.deepEqual([r.wip, r.wipOld], [77, 30]);
  assert.equal(Math.round(r.turnMedian * 100) / 100, 1.23);
  assert.equal(r.days.reduce((a: number, d: any) => a + d.received, 0), r.received);
  assert.equal(m.db.writes(), 0); assert.equal(m.db.commits(), 1);
});

test('production: a range that is not over yet is marked so', async () => {
  const r = (await ask({ op: 'production', from: '2026-12-07', to: '2026-12-13' })).r;
  assert.equal(r.partial, true); assert.equal(r.days.length, 7); assert.equal(r.workDays, 3);
});

test('who may ask: the screen\'s section or admin; "rep" alone gets pieces and no rupees; never a vendor', async () => {
  const no = (x: any, perms: any) => assert.rejects(ask(x, STORE, perms), (e: Error) => e.message === REP_NO_SCREEN);
  await no({ op: 'karigar', ...Q }, null);
  await no({ op: 'karigar', ...Q }, { vendor: true, admin: true });
  await no({ op: 'karigar', ...Q }, { tabs: ['pcut', 'hr'] });
  await no({ op: 'karigar', ...Q }, { tabs: ['rep'] });
  await no({ op: 'production', ...Q }, { tabs: ['pbase'] });
  for (const perms of [{ tabs: ['ka'] }, { tabs: ['pa'] }, { replTabs: ['ka'] }, { admin: true }]) {
    const r = (await ask({ op: 'karigar', ...Q }, STORE, perms)).r;
    assert.equal(r.totals.value, 640, JSON.stringify(perms));
  }
  const rep = (await ask({ op: 'production', ...Q }, STORE, { tabs: ['rep'] })).r;
  assert.equal(rep.received, 148);
  assert.equal('value' in rep, false); assert.equal('noRate' in rep, false);
  const pa = (await ask({ op: 'production', ...Q }, STORE, { tabs: ['pa'] })).r;
  assert.equal(pa.value, 640);
});

test('it never writes: not one save, cas or lock reaches the database', async () => {
  const seen: string[] = [];
  const db = fakeTxDb(STORE);
  const tx = (work: any, e: string) => db.tx(async (sql: any) => work({ query: async (t: string, p: any[]) => { seen.push(t); return sql.query(t, p); } }), e);
  await reportReads('a@x.com', { op: 'production', ...Q }, { tx: tx as any, perms: async () => ({ admin: true }), now: () => NOW });
  assert.ok(seen.length >= 6);
  assert.ok(seen.every(t => t.includes('rt_get')), seen.join(' | '));
  assert.equal(db.writes(), 0);
});

test('a bad question is refused before the database is opened', async () => {
  const m = mk();
  let opened = 0;
  const deps = { ...m.deps, tx: ((w: any, e: string) => { opened++; return m.db.tx(w, e); }) as any };
  await assert.rejects(reportReads('a@x.com', { op: 'karigar', from: '2026-01-01', to: '2026-12-31' }, deps), /at most 93 days/);
  await assert.rejects(reportReads('a@x.com', { op: 'nope' } as any, deps), /Say which report/);
  assert.equal(opened, 0);
});

test('an empty register is refused in words, never answered as zeros', async () => {
  await assert.rejects(ask({ op: 'karigar', ...Q }, { pt_empList: EMP, pt_rateList: RATES }), /Job Work Register came back empty/);
  await assert.rejects(ask({ op: 'karigar', ...Q }, { ...BASE, pt_rateList: RATES }), /employee list came back empty/);
  await assert.rejects(ask({ op: 'karigar', ...Q }, { ...BASE, pt_empList: EMP }), /rate list came back empty/);
  // somebody with no pay right does not need the rate list
  const r = (await ask({ op: 'production', ...Q }, { ...BASE, pt_empList: EMP }, { tabs: ['rep'] })).r;
  assert.equal(r.received, 148);
});
