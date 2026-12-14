import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replStatus, checkReplStatus, RPL_NO_RIGHT, RPL_LOG_MAX } from '../src/erp/actions/repl-status.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T20:00:00Z');       // 01:30 on 10 Dec in India
const ME = 'm@x.com';
const deps = (db: any, perms: any = { admin: true }) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const run = (db: any, op: string, o: any = {}, perms: any = { admin: true }, id = 'req-12345678') =>
  replStatus(ME, { requestId: id, op: op as any, ...o }, deps(db, perms));

test('input words', () => {
  assert.match(checkReplStatus({ requestId: 'short', op: 'status' }), /no id/);
  assert.match(checkReplStatus({ requestId: 'req-12345678', op: 'zap' }), /Say what to do/);
  assert.match(checkReplStatus({ requestId: 'req-12345678', op: 'status' }), /Which SKU/);
  assert.match(checkReplStatus({ requestId: 'req-12345678', op: 'status', sku: 'a/b' }), /Which SKU/);
  assert.match(checkReplStatus({ requestId: 'req-12345678', op: 'mom-log', sku: 'A' }), /Write the note/);
  assert.match(checkReplStatus({ requestId: 'req-12345678', op: 'mom-log', sku: 'A', note: '   ' }), /Write the note/);
  assert.match(checkReplStatus({ requestId: 'req-12345678', op: 'hide', skus: [] }), /Nothing pasted/);
  assert.match(checkReplStatus({ requestId: 'req-12345678', op: 'hide', skus: Array(1001).fill('A') }), /Too many/);
  assert.match(checkReplStatus({ requestId: 'req-12345678', op: 'hide', skus: ['x/y'] }), /not valid/);
  assert.match(checkReplStatus({ requestId: 'req-12345678', op: 'remark', sku: 'A', value: { a: 1 } }), /not valid/);
  assert.equal(checkReplStatus({ requestId: 'req-12345678', op: 'unhide-all' }), '');
  assert.equal(checkReplStatus({ requestId: 'req-12345678', op: 'status', sku: 'a1', value: '' }), '');
});

test('rights: admin, or the screen section, or the old whole-ERP switch; never a vendor', async () => {
  const db = fakeTxDb({});
  const st = { sku: 'a1', value: 'Listed' };
  for (const p of [null, {}, { repl: false }, { vendor: true, admin: true }, { vendor: true, repl: true }, { replTabs: ['article'] }, { tabs: ['top'] }, { repl: true, replTabs: ['top'] }])
    await assert.rejects(run(db, 'status', st, p), new RegExp(RPL_NO_RIGHT.slice(0, 25)));
  assert.equal(db.writes(), 0);
  assert.equal((await run(db, 'status', st, { replTabs: ['repl'] })).ok, true);
  assert.equal((await run(db, 'status', { sku: 'a2', value: 'Listed' }, { repl: true }, 'req-aaaaaaaa')).ok, true);
  await assert.rejects(run(db, 'prod-log', { sku: 'a1', note: 'x' }, { replTabs: ['article'] }), new RegExp(RPL_NO_RIGHT.slice(0, 25)));
  assert.equal((await run(db, 'prod-log', { sku: 'a1', note: 'x' }, { tabs: ['top'] }, 'req-bbbbbbbb')).ok, true);
  assert.equal((await run(db, 'remark', { sku: 'a1', value: 'r' }, { replTabs: ['top'] }, 'req-cccccccc')).ok, true);
  assert.equal((await run(db, 'remark', { sku: 'a1', value: 'r2' }, { replTabs: ['article'] }, 'req-dddddddd')).ok, true);
  assert.equal((await run(db, 'mom-log', { sku: 'a1', note: 'm' }, { replTabs: ['article'] }, 'req-eeeeeeee')).ok, true);
  assert.equal((await run(db, 'priority', { sku: 'a1', value: '1' }, { replTabs: ['article'] }, 'req-ffffffff')).ok, true);
  assert.equal((await run(db, 'req-qty', { sku: 'a1', value: '5' }, { replTabs: ['article'] }, 'req-gggggggg')).ok, true);
  assert.equal((await run(db, 'hide', { skus: ['z9'] }, { replTabs: ['repl'] }, 'req-hhhhhhhh')).ok, true);
});

test('status: one row per SKU (upper case), stamped; a repeat and the same value write nothing; blank clears', async () => {
  const db = fakeTxDb({});
  const r = await run(db, 'status', { sku: ' ab-1 ', value: 'need listing' });
  assert.equal(r.repeat, false); assert.equal(r.value, 'Need Listing');
  assert.deepEqual(db.store['rp_statusOverride/AB-1'], { value: 'Need Listing', by: ME, at: '2026-12-09T20:00:00.000Z' });
  const w = db.writes();
  assert.equal((await run(db, 'status', { sku: 'AB-1', value: 'Need Listing' }, { admin: true }, 'req-87654321')).repeat, true);
  assert.equal(db.writes(), w);
  await assert.rejects(run(db, 'status', { sku: 'AB-1', value: 'Maybe' }, { admin: true }, 'req-11111111'), /is not a status/);
  assert.equal(db.writes(), w);
  const c = await run(db, 'status', { sku: 'ab-1', value: '' }, { admin: true }, 'req-22222222');
  assert.equal(c.value, null); assert.equal('rp_statusOverride/AB-1' in db.store, false);
  assert.equal((await run(db, 'status', { sku: 'ab-1', value: null }, { admin: true }, 'req-33333333')).repeat, true);
});

test('two SKUs do not touch each other (no one big map)', async () => {
  const db = fakeTxDb({});
  await run(db, 'status', { sku: 'A', value: 'Listed' });
  await run(db, 'status', { sku: 'B', value: 'Discontinue' }, { admin: true }, 'req-87654321');
  await run(db, 'status', { sku: 'A', value: '' }, { admin: true }, 'req-11111111');
  assert.deepEqual(Object.keys(db.store), ['rp_statusOverride/B']);
});

test('priority: P1-P4 or Excess, "2" and "excess" understood, anything else refused', async () => {
  const db = fakeTxDb({});
  assert.equal((await run(db, 'priority', { sku: 'a', value: '2' })).value, 'P2');
  assert.equal((await run(db, 'priority', { sku: 'a', value: 'p3' }, { admin: true }, 'req-87654321')).value, 'P3');
  assert.equal((await run(db, 'priority', { sku: 'a', value: 'excess' }, { admin: true }, 'req-11111111')).value, 'Excess');
  assert.equal(db.store['rp_prioOverride/A'].value, 'Excess');
  for (const bad of ['P5', '0', 'high']) await assert.rejects(run(db, 'priority', { sku: 'a', value: bad }, { admin: true }, 'req-22222222'), /is not a priority/);
  assert.equal((await run(db, 'priority', { sku: 'a', value: '' }, { admin: true }, 'req-33333333')).value, null);
  assert.equal('rp_prioOverride/A' in db.store, false);
});

test('req-qty: whole units only; 0 is a quantity; blank clears; 12.5, -3, text refused', async () => {
  const db = fakeTxDb({});
  assert.equal((await run(db, 'req-qty', { sku: 'a', value: ' 120 ' })).value, 120);
  assert.equal((await run(db, 'req-qty', { sku: 'a', value: 0 }, { admin: true }, 'req-87654321')).value, 0);
  assert.equal(db.store['rp_reqQty/A'].value, 0);
  for (const bad of ['12.5', '-3', 'ten', '1234567890']) await assert.rejects(run(db, 'req-qty', { sku: 'a', value: bad }, { admin: true }, 'req-11111111'), /is not a quantity/);
  assert.equal(db.store['rp_reqQty/A'].value, 0);
  assert.equal((await run(db, 'req-qty', { sku: 'a', value: '' }, { admin: true }, 'req-22222222')).value, null);
  assert.equal('rp_reqQty/A' in db.store, false);
});

test('remark: trimmed, cut at 400 and says so, blank clears', async () => {
  const db = fakeTxDb({});
  const r = await run(db, 'remark', { sku: 'a', value: '  ' + 'x'.repeat(450) });
  assert.equal(r.cut, true); assert.equal(db.store['rp_remark/A'].value.length, 400); assert.match(r.message, /cut to 400/);
  assert.equal((await run(db, 'remark', { sku: 'a', value: 'short' }, { admin: true }, 'req-87654321')).cut, false);
  assert.equal(db.store['rp_remark/A'].value, 'short');
  await run(db, 'remark', { sku: 'a', value: '   ' }, { admin: true }, 'req-11111111');
  assert.equal('rp_remark/A' in db.store, false);
});

test('prod-log: newest first, dated by the India clock, repeat-safe, never edits an old entry', async () => {
  const db = fakeTxDb({ 'rp_prodlog/A': { log: [{ id: 'old', d: '2026-11-01', note: 'first' }], by: 'o@x.com', at: 'x' } });
  const r = await run(db, 'prod-log', { sku: 'a', note: ' fabric ordered ' });
  assert.equal(r.repeat, false); assert.equal(r.entry.d, '2026-12-10'); assert.equal(r.entry.note, 'fabric ordered'); assert.equal(r.count, 2);
  const log = db.store['rp_prodlog/A'].log;
  assert.deepEqual(log.map((e: any) => e.note), ['fabric ordered', 'first']);
  assert.deepEqual(log[1], { id: 'old', d: '2026-11-01', note: 'first' });
  assert.equal(log[0].by, ME);
  const w = db.writes();
  const again = await run(db, 'prod-log', { sku: 'A', note: 'fabric ordered' });
  assert.equal(again.repeat, true); assert.equal(db.writes(), w); assert.equal(db.store['rp_prodlog/A'].log.length, 2);
  const next = await run(db, 'prod-log', { sku: 'A', note: 'second' }, { admin: true }, 'req-87654321');
  assert.equal(next.repeat, false); assert.equal(db.store['rp_prodlog/A'].log.length, 3);
  const long = await run(db, 'prod-log', { sku: 'B', note: 'y'.repeat(500) }, { admin: true }, 'req-11111111');
  assert.equal(long.entry.note.length, 400); assert.equal(long.cut, true);
});

test('mom-log: date and time and who, 600 characters, append only, capped', async () => {
  const db = fakeTxDb({});
  const r = await run(db, 'mom-log', { sku: 'q1', note: 'agreed to reorder 200' });
  assert.equal(r.entry.d, '2026-12-10 01:30'); assert.equal(r.entry.by, ME);
  assert.deepEqual(Object.keys(db.store), ['rp_momlog/Q1']);
  const long = await run(db, 'mom-log', { sku: 'q1', note: 'z'.repeat(700) }, { admin: true }, 'req-87654321');
  assert.equal(long.entry.note.length, 600); assert.equal(db.store['rp_momlog/Q1'].log.length, 2);
  assert.equal((await run(db, 'mom-log', { sku: 'q1', note: 'agreed to reorder 200' })).repeat, true);
  const full = fakeTxDb({ 'rp_momlog/Q1': { log: Array.from({ length: RPL_LOG_MAX }, (_, i) => ({ id: 'e' + i, d: 'x', note: 'n' })) } });
  await assert.rejects(run(full, 'mom-log', { sku: 'q1', note: 'one more' }), /already has 500 notes/);
  assert.equal(full.writes(), 0);
});

test('hide / unhide: one row each, already-hidden left as it was, repeats counted, unhide-all', async () => {
  const db = fakeTxDb({ 'rp_hidden/OLD': { value: true, by: 'o@x.com', at: 'then' } });
  const r = await run(db, 'hide', { skus: [' a1 ', 'A1', 'b2', 'old', ''] });
  assert.equal(r.changed, 2); assert.equal(r.already, 1); assert.match(r.message, /Hid 2 · 1 repeated in the paste · 1 already hidden/);
  assert.deepEqual(db.store['rp_hidden/OLD'], { value: true, by: 'o@x.com', at: 'then' });
  assert.equal(db.store['rp_hidden/A1'].by, ME);
  const w = db.writes();
  const again = await run(db, 'hide', { skus: ['a1', 'b2'] }, { admin: true }, 'req-87654321');
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
  const un = await run(db, 'unhide', { skus: ['a1', 'zzz'] }, { admin: true }, 'req-11111111');
  assert.equal(un.changed, 1); assert.equal('rp_hidden/A1' in db.store, false); assert.equal('rp_hidden/B2' in db.store, true);
  const all = await run(db, 'unhide-all', {}, { admin: true }, 'req-22222222');
  assert.equal(all.changed, 2); assert.deepEqual(Object.keys(db.store), []);
  assert.equal((await run(db, 'unhide-all', {}, { admin: true }, 'req-33333333')).repeat, true);
});
