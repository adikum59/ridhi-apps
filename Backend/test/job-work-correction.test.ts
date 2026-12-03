import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobWorkCorrection, checkJwcInput, planJwc, jwcDiff, jwcMoney, ptStampFrom, ptIsoDate, PT_NO_EDIT } from '../src/erp/actions/job-work-correction.ts';

const NOW = Date.parse('2026-12-03T06:00:00Z');            // 11:30 in India
const row = (extra: object = {}) => ({ id: 'b1', empName: 'Ramesh', empType: 'Karigar', sku: 'SKU-A', articleType: 'Cushion', articleSubtype: 'Plain',
  color: 'Red', size: 'M', issuePieces: 10, receivedPieces: 4, rejectionPieces: 0, pendingPieces: 6, frozen: false, remarks: '',
  issueDate: '01/12/2026, 09:15', receivingDate: '', orderNo: '', ...extra });
const PERMS: Record<string, any> = {
  'staff@x.com': { tabs: ['pbase'] },
  'boss@x.com': { prodEdit: true, tabs: ['pbase'] },
  'admin@x.com': { admin: true },
  'none@x.com': { tabs: ['qc'] },
};

/** A fake database inside one transaction: rt_get (a path or a whole collection) / rt_cas, writes kept apart until commit. */
function fakeDb(start: Record<string, any>, o: { changedBy?: string } = {}) {
  const store: Record<string, any> = JSON.parse(JSON.stringify(start));
  let commits = 0;
  const writes: string[] = [];
  const tx = async <T>(work: (sql: any) => Promise<T>, _email: string) => {
    const pending: Record<string, any> = {};
    const read = (p: string) => {
      if (p in pending) return pending[p];
      if (p in store) return store[p];
      const kids = Object.keys({ ...store, ...pending }).filter(k => k.startsWith(p + '/'));
      if (!kids.length) return null;
      const out: Record<string, any> = {};
      for (const k of kids) { const v = k in pending ? pending[k] : store[k]; if (v != null) out[k.slice(p.length + 1)] = v; }
      return out;
    };
    const sql = { query: async (t: string, p: any[]) => {
      if (t.includes('pg_advisory_xact_lock')) return [{}];
      if (t.includes('rt_get')) return [{ v: JSON.parse(JSON.stringify(read(p[0]))) }];
      if (t.includes('rt_cas')) {
        if (o.changedBy === p[0]) return [{ r: 'changed' }];
        if (JSON.stringify(read(p[0])) !== p[1]) return [{ r: 'changed' }];
        pending[p[0]] = JSON.parse(p[2]); return [{ r: '' }];
      }
      throw new Error('unexpected ' + t);
    } };
    const out = await work(sql);           // a throw here = rollback: pending is dropped
    for (const [k, v] of Object.entries(pending)) { writes.push(k); if (v === null) delete store[k]; else store[k] = v; }
    commits++;
    return out;
  };
  return { tx, store, writes, commits: () => commits };
}
const deps = (db: ReturnType<typeof fakeDb>, extra: object = {}) => ({
  tx: db.tx as any, perms: async (e: string) => PERMS[e] ?? null, now: () => NOW,
  newId: (() => { let i = 0; return () => 'id' + (++i); })(),
  skuOf: async (_s: any, sku: string) => (sku === 'SKU-B' ? { articleType: 'Cushion', subtype: 'Frill', color: 'Blue', size: 'L' } : null),
  orderCapErr: async () => '', qcTook: async () => 0, recycle: async () => {},
  ...extra,
});
const RID = 'req-12345678';
const pend = (extra: object = {}) => ({ id: 'jwc_q1', rowId: 'b1', sku: 'SKU-A', empName: 'Ramesh', orderNo: '', snapshot: row(), change: { receivedPieces: '6' },
  why: 'counted wrong', by: 'staff@x.com', at: '2026-12-02T05:00:00.000Z', status: 'pending', ...extra });

test('input is checked in plain words', () => {
  assert.match(checkJwcInput({ requestId: 'x', op: 'ask' }), /requestId/);
  assert.match(checkJwcInput({ requestId: RID, op: 'zap' }), /ask, approve/);
  assert.match(checkJwcInput({ requestId: RID, op: 'ask', rowId: 'a/b', why: 'w' }), /Which entry/);
  assert.match(checkJwcInput({ requestId: RID, op: 'ask', rowId: 'b1', why: 'w', change: { rate: 5 } }), /cannot be changed/);
  assert.match(checkJwcInput({ requestId: RID, op: 'approve', id: 'other' }), /Which request/);
  assert.equal(checkJwcInput({ requestId: RID, op: 'ask', rowId: 'b1', why: 'w', change: { receivedPieces: 6 } }), '');
});

test('the plan: same rules as the Edit box, stamps keep the time of day', () => {
  const o = { lineHold: true, today: '2026-12-03', nowMs: NOW, nowIso: new Date(NOW).toISOString(), rejId: 'rej_x' };
  assert.match((planJwc(row(), { receivedPieces: '8', rejectionPieces: '3' }, o) as any).err, /more than the 10 issued/);
  assert.match((planJwc(row(), { issuePieces: '2.5' }, o) as any).err, /whole pieces/);
  assert.match((planJwc(row(), { issueDate: '2026-12-09' }, o) as any).err, /in the future/);
  assert.match((planJwc(row(), { rejectionPieces: '2' }, o) as any).err, /Pick why/);
  assert.match((planJwc(row(), { sku: 'SKU-Z' }, { ...o, skuMaster: null }) as any).err, /not in the master/);
  const ok: any = planJwc(row(), { receivedPieces: '7', rejectionPieces: '3', rejWhy: 'Stain', issueDate: '2026-11-30' }, { ...o, by: 'staff@x.com' });
  assert.deepEqual([ok.next.pendingPieces, ok.next.frozen, ok.next.issueDate, ok.next.receivingDate], [0, true, '30/11/2026, 09:15', '03/12/2026, 11:30']);
  assert.deepEqual(ok.next.rejections.rej_x, { at: o.nowIso, pcs: 3, why: 'Stain', by: 'staff@x.com' });
  assert.equal(ptStampFrom('', '2026-11-30', NOW), '30/11/2026, 11:30');
  assert.equal(ptIsoDate('01/12/2026, 09:15'), '2026-12-01');
  assert.deepEqual(jwcDiff(row(), { empName: ' Ramesh ', receivedPieces: '4', sku: 'sku-a', remarks: 'x' }), [['remarks', '', 'x']]);
});

test('ASK: good input saves the request in the page\'s shape', async () => {
  const db = fakeDb({ 'pt_baseData/b1': { ...row(), _key: 'b1' } });
  const out = await jobWorkCorrection('staff@x.com', { requestId: RID, op: 'ask', rowId: 'b1', why: ' counted wrong ',
    change: { empName: 'Ramesh', issuePieces: 10, receivedPieces: 6, rejectionPieces: 0, sku: 'SKU-A', issueDate: '2026-12-01', receivingDate: '', remarks: '', rejWhy: '', rejNote: '' } }, deps(db));
  assert.deepEqual(out, { ok: true, op: 'ask', id: 'jwc_id1', repeat: false });
  assert.deepEqual(db.store['pt_jwCorrReqs/jwc_id1'], { id: 'jwc_id1', rowId: 'b1', sku: 'SKU-A', empName: 'Ramesh', orderNo: '', snapshot: row(),
    change: { receivedPieces: '6' }, why: 'counted wrong', by: 'staff@x.com', at: new Date(NOW).toISOString(), status: 'pending' });
});

test('ASK refused in plain words: nothing different, no reason, already waiting, screen not open', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row(), 'pt_jwCorrReqs/jwc_q1': pend({ by: 'other@x.com' }) });
  const ask = (e: string, extra: object) => jobWorkCorrection(e, { requestId: RID, op: 'ask', rowId: 'b1', why: 'w', change: {}, ...extra }, deps(db));
  await assert.rejects(ask('staff@x.com', { why: '  ' }), /Say what is wrong/);
  await assert.rejects(ask('staff@x.com', { change: { receivedPieces: 6 } }), /already waiting/);
  await assert.rejects(ask('none@x.com', {}), /not open to your account/);
  const db2 = fakeDb({ 'pt_baseData/b1': row() });
  await assert.rejects(jobWorkCorrection('staff@x.com', { requestId: RID, op: 'ask', rowId: 'b1', why: 'w', change: { receivedPieces: 4 } }, deps(db2)), /Nothing is different/);
  assert.equal(db2.commits(), 0);
});

test('ASK twice (a retry) does not make a second request', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row() });
  const x = { requestId: RID, op: 'ask' as const, rowId: 'b1', why: 'counted wrong', change: { receivedPieces: 6 } };
  const a = await jobWorkCorrection('staff@x.com', x, deps(db));
  const b = await jobWorkCorrection('staff@x.com', x, deps(db));
  assert.deepEqual([a.id, b.id, b.repeat], ['jwc_id1', 'jwc_id1', true]);
  assert.equal(Object.keys(db.store).filter(k => k.startsWith('pt_jwCorrReqs/')).length, 1);
});

test('the same request twice with no memory writes once — even after the request was answered in between', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row() });
  const d = { ...deps(db), newId: undefined };                     // the real ids: from the request, no counter, no random
  const x = { requestId: RID, op: 'ask' as const, rowId: 'b1', why: 'counted wrong', change: { receivedPieces: 6 } };
  const a = await jobWorkCorrection('staff@x.com', x, d);
  assert.match(a.id, /^jwc_[0-9a-z]+$/);
  await jobWorkCorrection('boss@x.com', { requestId: 'req-approve1', op: 'approve', id: a.id }, d);
  const before = JSON.stringify(db.store);
  const b = await jobWorkCorrection('staff@x.com', x, d);         // the lost answer's retry, after the approve
  assert.deepEqual([b.id, b.repeat], [a.id, true]);
  assert.equal(JSON.stringify(db.store), before);
  assert.equal(Object.keys(db.store).filter(k => k.startsWith('pt_jwCorrReqs/')).length, 1);
});

test('APPROVE: the entry and the request change together, read fresh', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row(), 'pt_jwCorrReqs/jwc_q1': pend() });
  await jobWorkCorrection('boss@x.com', { requestId: RID, op: 'approve', id: 'jwc_q1' }, deps(db));
  const r = db.store['pt_baseData/b1'], q = db.store['pt_jwCorrReqs/jwc_q1'];
  assert.deepEqual([r.receivedPieces, r.pendingPieces, r.editedBy, r.correctedBy, r.correctionId], [6, 4, 'boss@x.com', 'staff@x.com', 'jwc_q1']);
  assert.equal(r.receipts, undefined);                                    // approve adds no receipt, as on the page
  assert.deepEqual([q.status, q.answeredBy, q.answeredAt], ['approved', 'boss@x.com', new Date(NOW).toISOString()]);
  // the same approve again: already done, nothing written twice
  const again = await jobWorkCorrection('boss@x.com', { requestId: RID, op: 'approve', id: 'jwc_q1' }, deps(db));
  assert.equal(again.repeat, true);
  assert.deepEqual(db.writes.sort(), ['pt_baseData/b1', 'pt_jwCorrReqs/jwc_q1']);
});

test('APPROVE: somebody changed the request in between — nothing is saved, the entry neither', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row(), 'pt_jwCorrReqs/jwc_q1': pend() }, { changedBy: 'pt_jwCorrReqs/jwc_q1' });
  await assert.rejects(jobWorkCorrection('boss@x.com', { requestId: RID, op: 'approve', id: 'jwc_q1' }, deps(db)), /changed by someone else( just now)? — nothing was saved/);
  assert.equal(db.store['pt_baseData/b1'].receivedPieces, 4);
  assert.equal(db.commits(), 0);
});

test('APPROVE rights: no prodEdit, own request, admin-only keys, delete by a non-admin, QC took more', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row(), 'pt_jwCorrReqs/jwc_q1': pend(), 'pt_jwCorrReqs/jwc_q2': pend({ id: 'jwc_q2', change: { sku: 'SKU-B' } }),
    'pt_jwCorrReqs/jwc_q3': pend({ id: 'jwc_q3', change: {}, kind: 'delete' }), 'pt_jwCorrReqs/jwc_q4': pend({ id: 'jwc_q4', by: 'boss@x.com' }) });
  const ap = (e: string, id: string, extra: object = {}) => jobWorkCorrection(e, { requestId: RID, op: 'approve', id }, deps(db, extra));
  await assert.rejects(ap('staff@x.com', 'jwc_q1'), (e: Error) => e.message === PT_NO_EDIT);
  await assert.rejects(ap('boss@x.com', 'jwc_q4'), /somebody else has to approve/);
  await assert.rejects(ap('boss@x.com', 'jwc_q2'), /only an admin may change/);
  await assert.rejects(ap('boss@x.com', 'jwc_q3'), /admin's to approve/);
  await assert.rejects(ap('boss@x.com', 'jwc_q1', { qcTook: async () => 8 }), /received cannot be less than that/);
  await assert.rejects(ap('admin@x.com', 'jwc_q3', { qcTook: async () => 2 }), /cannot be deleted/);
  assert.equal(db.commits(), 0);
});

test('APPROVE a delete (admin): the entry, its ledger lines and the request in one save', async () => {
  const seen: string[] = [];
  const db = fakeDb({ 'pt_baseData/b1': row(), 'pt_accLedger/acc_auto_b1': { qty: 1 }, 'pt_jwCorrReqs/jwc_q3': pend({ id: 'jwc_q3', change: {}, kind: 'delete' }) });
  await jobWorkCorrection('admin@x.com', { requestId: RID, op: 'approve', id: 'jwc_q3' }, deps(db, { recycle: async (_s: any, p: string) => { seen.push(p); } }));
  assert.deepEqual(seen, ['pt_baseData/b1']);
  assert.equal(db.store['pt_baseData/b1'], undefined);
  assert.equal(db.store['pt_accLedger/acc_auto_b1'], undefined);
  assert.equal(db.store['pt_jwCorrReqs/jwc_q3'].status, 'approved');
});

test('REJECT needs a note; CLOSE records the pay difference on the request only', async () => {
  const db = fakeDb({ 'pt_baseData/b1': row(), 'pt_jwCorrReqs/jwc_q1': pend(), 'pt_jwCorrReqs/jwc_q5': pend({ id: 'jwc_q5', change: { receivedPieces: '2' } }),
    'pt_rateList': [['Cushion', 'Plain', 'M', 'Karigar', '12.5']] });
  await assert.rejects(jobWorkCorrection('boss@x.com', { requestId: RID, op: 'reject', id: 'jwc_q1', note: ' ' }, deps(db)), /Say why it is refused/);
  await assert.rejects(jobWorkCorrection('staff@x.com', { requestId: RID, op: 'reject', id: 'jwc_q1', note: 'x' }, deps(db)), (e: Error) => e.message === PT_NO_EDIT);
  await jobWorkCorrection('boss@x.com', { requestId: RID, op: 'reject', id: 'jwc_q1', note: ' wrong row ' }, deps(db));
  assert.deepEqual([db.store['pt_jwCorrReqs/jwc_q1'].status, db.store['pt_jwCorrReqs/jwc_q1'].answerNote], ['rejected', 'wrong row']);
  const out = await jobWorkCorrection('boss@x.com', { requestId: RID, op: 'close', id: 'jwc_q5' }, deps(db));
  const q = db.store['pt_jwCorrReqs/jwc_q5'];
  assert.deepEqual(q.debit, { empName: 'Ramesh', empType: 'Karigar', sku: 'SKU-A', articleType: 'Cushion', subtype: 'Plain', size: 'M',
    pcs: -2, rate: 12.5, amount: -25, oldRecv: 4, newRecv: 2, rowRecvDate: '' });
  assert.deepEqual([q.status, q.closedAt, out.debit !== undefined], ['closed', new Date(NOW).toISOString(), true]);
  assert.match(q.answerNote, /pay difference goes on the next bill/);
  assert.equal(db.store['pt_baseData/b1'].receivedPieces, 4);            // the entry is left as it is
  assert.deepEqual(jwcMoney({ kind: 'delete' }, row(), []), { pcs: -4, rate: 0, amount: -0, oldRecv: 4, newRecv: 0 });
});
