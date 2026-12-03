import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeBase, diffEntries, diffSamples, changedFields, fingerprint, safeToWrite } from '../src/erp/order-alerts.ts';

test('a result that looks broken is refused before any write, with the reason', () => {
  const mk = (n: number) => new Map(Array.from({ length: n }, (_, i) => [`O${i}__S`, { id: `O${i}__S`, no: `O${i}`, sku: 'S' }]));
  const stored = Object.fromEntries([...mk(200)].map(([k, e]) => [k, e]));
  const none = { add: [], change: [], remove: [] };
  assert.equal(safeToWrite(mk(200), stored, none), '');
  assert.match(safeToWrite(new Map(), stored, none), /no lines at all/);
  assert.match(safeToWrite(mk(100), stored, none), /only 100 lines against 200/);
  assert.match(safeToWrite(mk(200), stored, { add: [], change: Array(150).fill('x'), remove: [] }), /150 of 200 lines would change/);
  const odd = mk(200); odd.set('BAD', { id: 'OTHER' } as any);
  assert.match(safeToWrite(odd, stored, none), /BAD is not a proper entry/);
  assert.equal(safeToWrite(mk(5), {}, none), '');   // a first list (nothing stored yet) is not held to the old size
});
import { patchRecord } from '../src/erp/registers-cache.ts';

test('a changed record from the feed lands at its key; null takes it out; a day/id key goes one level down', () => {
  const list: any = { a: { q: 1 }, '2026-11-01': { x: { q: 2 } } };
  patchRecord(list, 'a', { q: 9 });
  patchRecord(list, 'b', { q: 3 });
  patchRecord(list, '2026-11-01/x', null);
  patchRecord(list, '2026-11-02/y', { q: 4 });
  assert.deepEqual(list, { a: { q: 9 }, b: { q: 3 }, '2026-11-01': {}, '2026-11-02': { y: { q: 4 } } });
});

test('Job Work is the open entries plus every completed day, the open part winning', () => {
  const done = { '2026-11-01': { a: { receivedPieces: 5, x: 1 } }, '_ver': { '2026-11-01': 3 }, '2026-11-02': { b: { receivedPieces: 2 } } };
  const open = { a: { receivedPieces: 7 }, c: { receivedPieces: 1 } };
  const m = mergeBase(open, done) as any;
  assert.deepEqual(Object.keys(m).sort(), ['a', 'b', 'c']);
  assert.equal(m.a.receivedPieces, 7);   // open wins
  assert.equal(m.a.x, 1);                 // fields from both
  assert.equal(m._ver, undefined);        // bookkeeping keys are not entries
});

test('the difference names what to add, change and remove; time and writer do not count', () => {
  const e = (no: string, st: string) => ({ no, sku: 'S', ch: 'AMZ', what: 'w', qty: 1, pr: 0, fs: 0, due: '', dh: '', st, tab: 'ord', id: no + '__S' });
  const next = new Map([['A__S', e('A', 'make')], ['B__S', e('B', 'cut')], ['N__S', e('N', 'cut')]]);
  const stored = { 'A__S': { ...e('A', 'make'), at: 1, w: 'c' }, 'B__S': e('B', 'press'), 'GONE__S': e('GONE', 'cut') };
  assert.deepEqual(diffEntries(next, stored), { add: ['N__S'], change: ['B__S'], remove: ['GONE__S'] });
  assert.equal(fingerprint(null), '');
  assert.deepEqual(diffSamples(next, stored, diffEntries(next, stored)),
    { add: ['N__S'], change: [{ key: 'B__S', fields: 'st' }], remove: ['GONE__S'] });
});

test('diff samples: at most 5 of each, long keys capped, every differing field named', () => {
  const keys = Array.from({ length: 9 }, (_, i) => 'K' + i);
  const d = { add: keys, change: [], remove: ['X'.repeat(500)] };
  const s = diffSamples(new Map(), {}, d);
  assert.equal(s.add.length, 5);
  assert.ok(s.remove[0].length <= 200);
  assert.deepEqual(changedFields({ qty: 1, st: 'a', due: undefined }, { qty: 2, st: 'b', due: '' }), ['qty', 'st']);
});
