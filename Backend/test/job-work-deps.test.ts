import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qcTookFrom, trashLine, trashId, jobWorkDeps } from '../src/erp/actions/job-work-deps.ts';

test('qcTookFrom: sums checked for this baseId, skips refId rows and other entries (qcTookOf)', () => {
  const checks = {
    a: { baseId: 'B1', checked: 5 },
    b: { baseId: 'B1', checked: '3' },
    c: { baseId: 'B1', checked: 4, refId: 'a' },   // a re-check: not a new take
    d: { baseId: 'B2', checked: 9 },
    e: { baseId: 'B1', checked: 'x' },             // not a number counts 0
    f: null,
  };
  assert.equal(qcTookFrom(checks, 'B1'), 8);
  assert.equal(qcTookFrom(Object.values(checks), 'B1'), 8);
  assert.equal(qcTookFrom(checks, 'B9'), 0);
  assert.equal(qcTookFrom(null, 'B1'), 0);
  assert.equal(qcTookFrom({ a: { baseId: 7, checked: 2 } }, '7'), 2);
});

test('trashLine: the auditTrash shape; nothing for empty values or audit/trash/non-pt paths', () => {
  assert.deepEqual(trashLine('pt_baseData/r1', { id: 'r1' }, 'T', 'a@b', 'tab'),
    { path: 'pt_baseData/r1', value: { id: 'r1' }, at: 'T', by: 'a@b', tab: 'tab', why: 'patch' });
  assert.equal(trashLine('pt_baseData/r1', null, 'T', 'a', ''), null);
  assert.equal(trashLine('pt_baseData/r1', {}, 'T', 'a', ''), null);
  assert.equal(trashLine('pt_trash/x', { a: 1 }, 'T', 'a', ''), null);
  assert.equal(trashLine('other/x', { a: 1 }, 'T', 'a', ''), null);
});

test('trashId: stable for the same path and time, valid key', () => {
  assert.equal(trashId('pt_baseData/r1', 1000), trashId('pt_baseData/r1', 1000));
  assert.notEqual(trashId('pt_baseData/r1', 1000), trashId('pt_baseData/r2', 1000));
  assert.match(trashId('pt_baseData/r1', 1000), /^[0-9a-z]+_[0-9a-z]{1,6}$/);
});

function fakeSql(store: Record<string, unknown>) {
  const writes: [string, unknown, unknown][] = [];
  return { writes, sql: { query: async (q: string, args: any[]) => {
    if (q.includes('rt_get')) return [{ v: store[args[0]] ?? null }];
    if (q.includes('rt_cas')) { const exp = JSON.parse(args[1]), next = JSON.parse(args[2]); writes.push([args[0], exp, next]);
      if (JSON.stringify(store[args[0]] ?? null) !== JSON.stringify(exp)) return [{ r: 'changed' }]; store[args[0]] = next; return [{ r: '' }]; }
    throw new Error('unexpected ' + q);
  } } as any };
}

test('jobWorkDeps: qcTook reads pt_qcChecks; recycle copies the fresh record (no _key) to pt_trash', async () => {
  const store: Record<string, unknown> = { pt_qcChecks: { x: { baseId: 'r1', checked: 2 } }, 'pt_baseData/r1': { _key: 'r1', id: 'r1', sku: 'S' } };
  const { sql, writes } = fakeSql(store);
  const d = jobWorkDeps('me@x.com', () => 1000);
  assert.equal(await d.qcTook(sql, 'r1'), 2);
  await d.recycle(sql, 'pt_baseData/r1', {});
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], 'pt_trash/' + trashId('pt_baseData/r1', 1000));
  assert.deepEqual(writes[0][2], { path: 'pt_baseData/r1', value: { id: 'r1', sku: 'S' }, at: new Date(1000).toISOString(),
    by: 'me@x.com', tab: 'server · job-work-correction', why: 'patch' });
  await d.recycle(sql, 'pt_baseData/none', {});   // nothing there: nothing kept
  assert.equal(writes.length, 1);
  assert.equal('skuOf' in d, false);
  assert.equal('orderCapErr' in d, false);
});
