import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { JobWorkPage } from '../src/erp/job-work-page.ts';
import { FbaListPage } from '../src/erp/fba-list-page.ts';
import { fbaDispatch, dispatchState } from '../src/erp/actions/fba-dispatch.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const PAGE = resolve(import.meta.dirname, '../../Replenish-App/public/index.html');
const NOW = Date.parse('2026-12-09T06:00:00Z');
const skip = existsSync(PAGE) ? false : 'the built page is not here';
const cache = {
  refresh: async () => [] as string[], complete: true,
  data: { pt_orderBook: {}, pt_masterDB: {}, pt_masters: {}, pt_pressInventory: null, pt_cuttingFreezes: null, pt_shopProd: null, pt_qcChecks: null,
    pt_cuttingData: null, pt_baseData: null, pt_baseDone: null, pt_customSkus: null, pt_salesOrders: null, pt_ppc: null, pt_cutRequired: null, pt_storeAccept: {}, pt_fgiLedger: null } as any,
};
const base = new JobWorkPage({ cache, page: () => ({ path: PAGE }), now: () => NOW });
const checks = new FbaListPage(base, () => cache.data);
const deps = (db: any, perms: any = { tabs: ['fba'] }, more: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, ...checks, ...more });
let n = 0;
const R = () => 'req-d' + String(++n).padStart(6, '0');
// 20 pieces came in, 10 went to FBA (waiting), 5 more were accepted already
const START = () => ({
  'pt_fgiLedger/o1': { txnType: 'OPENING', sku: 'BS-K-RED', qty: 30, date: '01/11/2026' },
  'pt_fgiLedger/f1': { txnType: 'FBA', sku: 'BS-K-RED', qty: 10, date: '05/12/2026', issuedFor: 'Ridhi FBA', createdAt: '2026-12-05T05:00:00Z' },
  'pt_fgiLedger/f2': { txnType: 'FBA', sku: 'BS-K-RED', qty: 5, date: '05/12/2026', issuedFor: 'Ridhi FBA', fbaAcceptedAt: '2026-12-06T05:00:00Z', fbaAcceptedBy: 'a@x.com' },
});

test('the state of a dispatch is the page\'s fbaState', () => {
  assert.equal(dispatchState({ qty: 10 }).st, 'waiting');
  assert.equal(dispatchState({ qty: 10, fbaAcceptedAt: 'x' }).st, 'accepted');
  assert.equal(dispatchState({ qty: 10, fbaAcceptedAt: 'x', fbaShippedAt: 'y' }).st, 'shipped');
  assert.deepEqual(dispatchState({ qty: 10, fbaShippedAt: 'y', fbaReturned: 4 }), { st: 'shipped', qty: 10, returned: 4, open: 6 });
  assert.equal(dispatchState({ qty: 10, fbaReturned: 10 }).st, 'returned');
  assert.equal(dispatchState({ qty: 10, source: 'sheet: old' }).st, 'sheet');
});

test('the right and the input', { skip }, async () => {
  const db = fakeTxDb(START());
  for (const p of [{}, { vendor: true, admin: true }, null]) await assert.rejects(fbaDispatch('f@x.com', { op: 'accept', ids: ['f1'] }, deps(db, p)), /Only the FBA team/);
  await assert.rejects(fbaDispatch('f@x.com', { op: 'accept', ids: [] }, deps(db)), /Tick at least one/);
  await assert.rejects(fbaDispatch('f@x.com', { op: 'ship', requestId: R(), items: [{ id: 'f1', shipment: ' ' }] }, deps(db)), /shipment id/);
  await assert.rejects(fbaDispatch('f@x.com', { op: 'return', requestId: R(), ids: ['f1'], reason: '' }, deps(db)), /Say why/);
});

test('accept: waiting only; the rest are left alone and said; nothing accepted is refused', { skip }, async () => {
  const db = fakeTxDb(START());
  const a = await fbaDispatch('f@x.com', { op: 'accept', ids: ['f1', 'f2', 'zz'] }, deps(db));
  assert.deepEqual(a.done, ['f1']);
  assert.deepEqual(a.skipped.map((k: any) => k.why), ['already accepted', 'deleted from the store']);
  assert.match(a.text, /1 dispatch\(es\) accepted · 10 piece\(s\) · left alone: 1 already accepted, 1 deleted from the store/);
  assert.equal(db.store['pt_fgiLedger/f1'].fbaAcceptedBy, 'f@x.com');
  await assert.rejects(fbaDispatch('f@x.com', { op: 'accept', ids: ['f1'] }, deps(db)), /Nothing was accepted · left alone: 1 already accepted\./);
});

test('ship: shipment id and date on the dispatch; accepted-by filled when it was waiting; dates checked; Excel mark', { skip }, async () => {
  const db = fakeTxDb(START());
  await assert.rejects(fbaDispatch('f@x.com', { op: 'ship', requestId: R(), items: [{ id: 'f1', shipment: 'SH1', date: '2026-12-31' }] }, deps(db)), /in the future/);
  await assert.rejects(fbaDispatch('f@x.com', { op: 'ship', requestId: R(), items: [{ id: 'f1', shipment: 'SH1', date: '2026-01-01' }] }, deps(db)), /more than 60 days back/);
  const s = await fbaDispatch('f@x.com', { op: 'ship', requestId: R(), via: 'excel', items: [{ id: 'f1', shipment: 'SH1', date: '2026-12-08' }, { id: 'f2', shipment: 'SH2' }], note: 'box 3' }, deps(db));
  assert.deepEqual([s.done, s.pieces, s.back], [['f1', 'f2'], 15, 0]);
  const f1 = db.store['pt_fgiLedger/f1'];
  assert.deepEqual([f1.fbaShipment, f1.fbaShipDate, f1.fbaAcceptedBy, f1.fbaShipVia, f1.fbaNote], ['SH1', '08/12/2026', 'f@x.com', 'excel', 'box 3']);
  assert.equal(db.store['pt_fgiLedger/f2'].fbaAcceptedBy, 'a@x.com', 'an acceptance already there is kept');
  await assert.rejects(fbaDispatch('f@x.com', { op: 'ship', requestId: R(), items: [{ id: 'f1', shipment: 'SH9' }] }, deps(db)), /already shipped/);
  // an admin may enter an old day
  const db2 = fakeTxDb(START());
  assert.equal((await fbaDispatch('f@x.com', { op: 'ship', requestId: R(), items: [{ id: 'f1', shipment: 'SH1', date: '2026-01-01' }] }, deps(db2, { admin: true }))).done.length, 1);
});

test('ship fewer: the rest come back to the store (reason needed), tagged with the shipment; a repeat writes nothing', { skip }, async () => {
  const db = fakeTxDb(START());
  const q = { op: 'ship' as const, requestId: R(), items: [{ id: 'f1', shipment: 'SH1', qty: 7, reason: 'damaged' }] };
  await assert.rejects(fbaDispatch('f@x.com', { ...q, items: [{ id: 'f1', shipment: 'SH1', qty: 7 }] }, deps(db)), /3 piece\(s\) would come back to the store — say why/);
  await assert.rejects(fbaDispatch('f@x.com', { ...q, items: [{ id: 'f1', shipment: 'SH1', qty: 11, reason: 'x' }] }, deps(db)), /Only 10 piece\(s\) of this dispatch are open/);
  const a = await fbaDispatch('f@x.com', q, deps(db));
  assert.equal(a.back, 3);
  const ret = Object.entries<any>(db.store).find(([, v]) => v.txnType === 'FBA_RETURN')![1];
  assert.deepEqual([ret.qty, ret.linkedFbaId, ret.fbaShipBack, ret.reason, ret.remarks], [3, 'f1', 'SH1', 'damaged', 'not shipped in SH1']);
  assert.equal(db.store['pt_fgiLedger/f1'].fbaReturned, 3);
  const w = db.writes();
  await assert.rejects(fbaDispatch('f@x.com', q, deps(db)), /already shipped/);
  assert.equal(db.writes(), w);
});

test('return: pieces go back to the store as a movement naming the dispatch; partial leaves the rest; a repeat writes nothing', { skip }, async () => {
  const db = fakeTxDb(START());
  const q = { op: 'return' as const, requestId: R(), ids: ['f1'], reason: 'not in plan', qty: 4 };
  await assert.rejects(fbaDispatch('f@x.com', { ...q, qty: 11 }, deps(db)), /Only 10 piece\(s\)/);
  const a = await fbaDispatch('f@x.com', q, deps(db));
  assert.equal(a.pieces, 4);
  const f1 = db.store['pt_fgiLedger/f1'];
  assert.deepEqual([f1.fbaReturned, f1.fbaReturnedBy], [4, 'f@x.com']);
  const ret = db.store['pt_fgiLedger/' + a.returnRows[0]];
  assert.deepEqual([ret.txnType, ret.qty, ret.linkedFbaId, ret.receivedFrom, ret.date], ['FBA_RETURN', 4, 'f1', 'FBA team', '09/12/2026']);
  const w = db.writes();
  await assert.rejects(fbaDispatch('f@x.com', q, deps(db)), /already returned by this request/);
  assert.equal(db.writes(), w);
  // a shipped dispatch cannot be returned from here
  await fbaDispatch('f@x.com', { op: 'ship', requestId: R(), items: [{ id: 'f2', shipment: 'S2' }] }, deps(db));
  await assert.rejects(fbaDispatch('f@x.com', { op: 'return', requestId: R(), ids: ['f2'], reason: 'x' }, deps(db)), /already shipped/);
});

test('undo: accepted → waiting; shipped → accepted taking its leftover return with it; refused when the store no longer has them; a list\'s shipment goes with its list', { skip }, async () => {
  const db = fakeTxDb(START());
  assert.match((await fbaDispatch('f@x.com', { op: 'undo', id: 'f2' }, deps(db))).text, /back to waiting/);
  assert.equal(db.store['pt_fgiLedger/f2'].fbaAcceptedAt, undefined);
  await assert.rejects(fbaDispatch('f@x.com', { op: 'undo', id: 'f2' }, deps(db)), /dispatch is waiting; there is no step to undo/);
  // ship 7 of 10 (3 come back), then undo the shipment
  await fbaDispatch('f@x.com', { op: 'ship', requestId: R(), items: [{ id: 'f1', shipment: 'SH1', qty: 7, reason: 'damaged' }] }, deps(db));
  const retKey = Object.keys(db.store).find(k => db.store[k].txnType === 'FBA_RETURN')!;
  // with no release rules on this server the undo of a part shipment is refused, not guessed
  await assert.rejects(fbaDispatch('f@x.com', { op: 'undo', id: 'f1' }, { ...deps(db), backCheck: undefined } as any), /release rules .* not on this server yet/);
  // somebody sent the 3 pieces away again: only 30-15(f1 open 7 + f2 5?)… make the store short on purpose
  db.store['pt_fgiLedger/big'] = { txnType: 'ISSUE', sku: 'BS-K-RED', qty: 40, date: '08/12/2026' };
  await assert.rejects(fbaDispatch('f@x.com', { op: 'undo', id: 'f1' }, deps(db)), /have left the store since/);
  delete db.store['pt_fgiLedger/big'];
  // the page's own rule: pieces go back to FBA only when the website-hold and Replenishment figures are known
  await assert.rejects(fbaDispatch('f@x.com', { op: 'undo', id: 'f1' }, deps(db)), /pieces held for website orders are not known yet/);
  const at = Date.now();
  db.store['pt_fgiSettings/_shopHold'] = { SP: { at, skus: {} }, CPC: { at, skus: {} } };
  db.store['pt_fgiSettings/_fbaNeed'] = { SP: { snapAt: at, skus: {} }, CPC: { snapAt: at, skus: {} } };
  // and only within what Replenishment asks: with no need for the SKU, the 3 pieces may not go back to FBA's share
  await assert.rejects(fbaDispatch('f@x.com', { op: 'undo', id: 'f1' }, deps(db)), /has 0 piece\(s\) free for FBA, not 3/);
  db.store['pt_fgiSettings/_fbaNeed'].SP.skus = { 'BS-K-RED': [10, 0, 0] };
  const u = await fbaDispatch('f@x.com', { op: 'undo', id: 'f1' }, deps(db, undefined, {}));
  assert.match(u.text, /no longer shipped — back to accepted, and the 3 piece\(s\) it left behind are with the FBA team again/);
  assert.equal(db.store[retKey], undefined);
  const f1 = db.store['pt_fgiLedger/f1'];
  assert.deepEqual([f1.fbaShipment, f1.fbaShippedAt, f1.fbaReturned], [undefined, undefined, undefined]);
  // a shipment an FBA list made
  db.store['pt_fgiLedger/L1'] = { txnType: 'FBA', sku: 'BS-K-RED', qty: 2, fbaShippedAt: 'x', fbaShipment: 'S', fbaListId: 'FBL-abc' };
  await assert.rejects(fbaDispatch('f@x.com', { op: 'undo', id: 'L1' }, deps(db)), /made by FBA list FBL-abc/);
});
