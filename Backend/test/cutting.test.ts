import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutting, checkCutting, cutDateErr, cutIso, cutStamp, wasteWhy, CUT_NO_SCREEN, CUT_NO_EDIT, CUT_NO_DELETE } from '../src/erp/actions/cutting.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');      // 09-12-2026 11:30 in India
const START = () => ({
  'pt_masterDB/m1': { sku: 'RTC-6060', articleType: 'Tablecloth', subtype: 'Square', color: 'Blue', size: '60x60', fabric: 'Own Cloth' },
  'pt_customSkus/c1': { sku: 'CUST-1', articleType: 'Cushion', subtype: 'Sq', color: 'Red', size: '16x16' },
  'pt_masters/fabricType/f1': { code: 'S82', desc: 'Sheeting 82' },
  'pt_masters/fabricType/f2': { code: 'OLD', desc: 'Old Cloth', active: false },
  'pt_cuttingData/cut_old': { id: 'cut_old', sku: 'RTC-6060', orderNo: 'ORD-1', pieces: 10, fabricWidth: 'Sheeting 82', fabricUsed: 20, fabricWaste: 1, remarks: 'r', cutDate: '05/12/2026, 09:15', addedBy: 'a@x.com', extra: 'keep me', _key: 'cut_old' },
  'pt_cuttingData/cut_nov': { id: 'cut_nov', sku: 'RTC-6060', orderNo: 'ORD-1', pieces: 4, fabricWidth: 'Sheeting 82', cutDate: '20/11/2026, 10:00' },
  'pt_cuttingFreezes/2026-11': true,
});
const calls: any[] = [];
const deps = (db: any, perms: any = { prodEdit: true, tabs: ['pcut'] }, o: any = {}) => ({
  tx: db.tx, perms: async () => perms, now: () => NOW,
  cutGuard: async (_s: any, orderNo: string, sku: string, pcs: number, ex: string) => { calls.push(['guard', orderNo, sku, pcs, ex]); return o.guard || ''; },
  belowIssued: async (_s: any, orderNo: string, sku: string, ex: string, pcs: number) => { calls.push(['below', orderNo, sku, ex, pcs]); return o.below || ''; },
  ...(o.extra || {}),
});
const ADD = (o: any = {}) => ({ requestId: 'req-12345678', op: 'add' as const, sku: 'rtc-6060', orderNo: 'ORD-1', pieces: 5, fabric: 'Sheeting 82', cutDate: '2026-12-08', ...o });
const EDIT = (o: any = {}) => ({ requestId: 'req-87654321', op: 'edit' as const, id: 'cut_old', pieces: 8, fabric: 'Sheeting 82', ...o });
const DEL = (o: any = {}) => ({ requestId: 'req-11111111', op: 'delete' as const, id: 'cut_old', ...o });
const ADMIN = { admin: true };

test('helpers: dates, stamps, waste', () => {
  assert.equal(cutDateErr('2026-12-09', NOW, false), '');
  assert.match(cutDateErr('2026-12-10', NOW, false), /in the future/);
  assert.match(cutDateErr('2026-02-31', NOW, false), /not a date/);
  assert.match(cutDateErr('', NOW, false), /Enter the cutting date/);
  assert.match(cutDateErr('2026-09-01', NOW, false), /more than 60 days back/);
  assert.equal(cutDateErr('2026-09-01', NOW, true), '');
  assert.equal(cutStamp('2026-12-08', '09:05'), '08/12/2026, 09:05');
  assert.equal(cutIso('05/12/2026, 09:15'), '2026-12-05');
  assert.match(wasteWhy(undefined, 2), /Type the cloth used/);
  assert.match(wasteWhy(3, 4), /cannot be more/);
  assert.equal(wasteWhy(5, 4), '');
});

test('input words', () => {
  assert.match(checkCutting({ requestId: 'short', op: 'add' }), /no id/);
  assert.match(checkCutting({ requestId: 'req-12345678', op: 'zap' }), /add, edit or delete/);
  assert.match(checkCutting({ requestId: 'req-12345678', op: 'edit' }), /Which cutting entry/);
  assert.match(checkCutting({ requestId: 'req-12345678', op: 'delete', id: 'a/b' }), /Which cutting entry/);
  assert.match(checkCutting({ requestId: 'req-12345678', op: 'add' }), /Enter the SKU/);
  assert.match(checkCutting({ requestId: 'req-12345678', op: 'add', sku: 'A', clothFrom: 'x' }), /rejected/);
  assert.match(checkCutting(null), /Nothing was sent/);
});

test('rights: no screen, no right, vendor, delete is admin only', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }, { prodEdit: true }, { tabs: ['pbase'] }]) await assert.rejects(cutting('m@x.com', ADD(), deps(db, p)), new RegExp(CUT_NO_SCREEN.slice(0, 25)));
  await assert.rejects(cutting('m@x.com', EDIT(), deps(db, { tabs: ['pcut'] })), new RegExp(CUT_NO_EDIT.slice(0, 25)));
  await assert.rejects(cutting('m@x.com', EDIT(), deps(db, { vendor: true, prodEdit: true })), /not open to your account/);
  await assert.rejects(cutting('m@x.com', DEL(), deps(db, { prodEdit: true, tabs: ['pcut'] })), new RegExp(CUT_NO_DELETE.slice(0, 20)));
  assert.equal(db.writes(), 0);
});

test('add: the entry is written with the master row, stamps and a request id; a repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await cutting('m@x.com', ADD({ fabricUsed: '12.5', fabricWaste: 1, remarks: ' hello ' }), deps(db));
  assert.equal(r.repeat, false); assert.equal(r.sku, 'RTC-6060');
  const rec = db.store['pt_cuttingData/' + r.id];
  assert.equal(rec.id, r.id); assert.equal(rec.articleType, 'Tablecloth'); assert.equal(rec.articleSubtype, 'Square'); assert.equal(rec.size, '60x60');
  assert.equal(rec.pieces, 5); assert.equal(rec.cutDate, '08/12/2026, 11:30'); assert.equal(rec.fabricWidth, 'Sheeting 82');
  assert.equal(rec.fabricUsed, 12.5); assert.equal(rec.fabricWaste, 1); assert.equal(rec.fabricWasteWidth, undefined);
  assert.equal(rec.remarks, 'hello'); assert.equal(rec.addedBy, 'm@x.com'); assert.equal(rec.addedAt, '2026-12-09T06:00:00.000Z');
  assert.ok(calls.some(c => c[0] === 'guard' && c[1] === 'ORD-1' && c[2] === 'RTC-6060' && c[3] === 5 && c[4] === ''));
  const w = db.writes();
  const again = await cutting('m@x.com', ADD(), deps(db));
  assert.equal(again.repeat, true); assert.equal(again.id, r.id); assert.equal(db.writes(), w);
  const second = await cutting('m@x.com', ADD({ requestId: 'req-99999999' }), deps(db));      // a new request is a new entry
  assert.notEqual(second.id, r.id);
});

test('add: a Custom SKU, the SKU\'s own cloth, other cloth, qcDirect from the page lookup', async () => {
  const db = fakeTxDb(START());
  const c = await cutting('m@x.com', ADD({ requestId: 'req-00000001', sku: 'CUST-1' }), deps(db));
  assert.equal(db.store['pt_cuttingData/' + c.id].articleType, 'Cushion');
  const own = await cutting('m@x.com', ADD({ requestId: 'req-00000002', fabric: 'Own Cloth' }), deps(db));
  assert.equal(db.store['pt_cuttingData/' + own.id].fabricWidth, 'Own Cloth');
  const oc = await cutting('m@x.com', ADD({ requestId: 'req-00000003', fabric: '', clothFrom: 'waste' }), deps(db));
  assert.equal(db.store['pt_cuttingData/' + oc.id].fabricWidth, 'Wastage fabric'); assert.equal(db.store['pt_cuttingData/' + oc.id].clothFrom, 'waste');
  const q = await cutting('m@x.com', ADD({ requestId: 'req-00000004' }), deps(db, undefined, { extra: { qcDirect: async () => true } }));
  assert.equal(db.store['pt_cuttingData/' + q.id].qcDirect, true);
});

test('add: bad input is refused and nothing is written', async () => {
  const db = fakeTxDb(START());
  const bad = async (o: any, re: RegExp, dep: any = undefined) => assert.rejects(cutting('m@x.com', ADD({ requestId: 'req-' + Math.random().toString(36).slice(2, 12), ...o }), deps(db, undefined, dep)), re);
  await bad({ sku: 'NOPE-1' }, /not in the master database/);
  await bad({ pieces: 0 }, /whole pieces|between 1/);
  await bad({ pieces: 2.5 }, /whole pieces/);
  await bad({ pieces: '' }, /how many pieces/);
  await bad({ fabric: '' }, /Pick the fabric/);
  await bad({ fabric: 'Made-up Cloth' }, /not in the Fabric Type master/);
  await bad({ fabric: 'Old Cloth' }, /not in the Fabric Type master/);       // inactive
  await bad({ fabricUsed: -1 }, /cannot be below 0/);
  await bad({ fabricUsed: 'abc' }, /not a number/);
  await bad({ fabricWaste: 2 }, /Type the cloth used/);
  await bad({ fabricUsed: 1, fabricWaste: 2 }, /cannot be more than the cloth used/);
  await bad({ cutDate: '' }, /Enter the cutting date/);
  await bad({ cutDate: '2026-12-10' }, /in the future/);
  await bad({ cutDate: '2026-08-01' }, /days back/);
  await bad({ orderNo: '' }, /Select an Order ID/);
  await bad({ orderNo: 'LEG-17102026-01' }, /legacy order/);
  await bad({}, /Not saved — Order ORD-1 has no room/, { guard: 'Order ORD-1 has no room' });
  assert.equal(db.writes(), 0);
  const noGuard = { tx: db.tx, perms: async () => ({ prodEdit: true, tabs: ['pcut'] }), now: () => NOW };
  await assert.rejects(cutting('m@x.com', ADD(), noGuard), /cannot be checked on this server yet/);
  assert.equal(db.writes(), 0);
});

test('add: a frozen month is locked; an admin may go back further than 60 days', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(cutting('m@x.com', ADD({ cutDate: '2026-11-20' }), deps(db)), /2026-11 is frozen/);
  assert.equal(db.writes(), 0);
  const r = await cutting('adm@x.com', ADD({ requestId: 'req-00000005', cutDate: '2026-10-01' }), deps(db, ADMIN));
  assert.equal(db.store['pt_cuttingData/' + r.id].cutDate, '01/10/2026, 11:30');
});

test('edit: fields change, unknown fields kept, order change stamped, cloth box emptied clears it', async () => {
  const db = fakeTxDb(START());
  const r = await cutting('m@x.com', EDIT({ remarks: ' new ', fabricWaste: '', fabricUsed: 22.5 }), deps(db));
  assert.equal(r.pieces, 8);
  const rec = db.store['pt_cuttingData/cut_old'];
  assert.equal(rec.pieces, 8); assert.equal(rec.remarks, 'new'); assert.equal(rec.fabricUsed, 22.5); assert.equal('fabricWaste' in rec, false);
  assert.equal(rec.extra, 'keep me'); assert.equal('_key' in rec, false); assert.equal(rec.editedBy, 'm@x.com'); assert.equal(rec.cutDate, '05/12/2026, 09:15'); assert.equal(rec.addedBy, 'a@x.com');
  assert.equal('orderWas' in rec, false);
  assert.ok(calls.some(c => c[0] === 'guard' && c[1] === 'ORD-1' && c[3] === 8 && c[4] === 'cut_old'));       // its own room, with itself left out
  await cutting('m@x.com', EDIT({ orderNo: 'ORD-2' }), deps(db));
  const moved = db.store['pt_cuttingData/cut_old'];
  assert.equal(moved.orderNo, 'ORD-2'); assert.equal(moved.orderWas, 'ORD-1'); assert.equal(moved.orderSetBy, 'm@x.com');
  assert.ok(calls.some(c => c[0] === 'guard' && c[1] === 'ORD-2' && c[4] === ''));                            // a new order checks its own room
  assert.ok(calls.some(c => c[0] === 'below' && c[1] === 'ORD-1' && c[4] === 0));                             // and leaves the old one: 0 pieces stay
});

test('edit: refusals — missing entry, pieces, order, guard, issued, waste, frozen, cut date for non-admin', async () => {
  const db = fakeTxDb(START());
  const bad = (o: any, re: RegExp, dep: any = undefined, perms: any = undefined) => assert.rejects(cutting('m@x.com', EDIT(o), deps(db, perms, dep)), re);
  await bad({ id: 'nope' }, /not on the list any more/);
  await bad({ pieces: 0 }, /between 1|whole pieces/);
  await bad({ fabric: ' ' }, /Enter the fabric/);
  await bad({ orderNo: '' }, /Pick the Order ID/);
  await bad({ orderNo: 'LEG-17102026-01' }, /legacy order/);
  await bad({}, /Not saved — no room/, { guard: 'no room' });
  await bad({}, /Not saved — 10 piece\(s\) are already issued/, { below: '10 piece(s) are already issued' });
  await bad({ fabricUsed: 1, fabricWaste: 5 }, /cannot be more than the cloth used/);
  await bad({ fabricUsed: -3 }, /cannot be below 0/);
  await bad({ cutDate: '2026-12-01' }, /Only an admin/);
  await bad({ id: 'cut_nov' }, /2026-11 is frozen/);
  await bad({ cutDate: '2026-11-25' }, /Only an admin|frozen/, undefined, ADMIN);                      // into a frozen month
  assert.equal(db.writes(), 0);
  await cutting('adm@x.com', EDIT({ cutDate: '2026-12-01' }), deps(db, ADMIN));
  assert.equal(db.store['pt_cuttingData/cut_old'].cutDate, '01/12/2026, 09:15');                        // the admin's date keeps the entry's time
  await assert.rejects(cutting('adm@x.com', EDIT({ id: 'cut_nov', cutDate: '2026-12-01' }), deps(db, ADMIN)), /2026-11 is frozen/);   // not OUT of a frozen month either
});

test('delete: admin only, refused below issued or when frozen, twice is fine', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(cutting('adm@x.com', DEL(), deps(db, ADMIN, { below: 'issued 9' })), /Not deleted — issued 9/);
  await assert.rejects(cutting('adm@x.com', DEL({ id: 'cut_nov' }), deps(db, ADMIN)), /Not deleted — 2026-11 is frozen/);
  assert.equal(db.writes(), 0);
  const r = await cutting('adm@x.com', DEL(), deps(db, ADMIN));
  assert.equal(r.removed, 1); assert.equal(r.pieces, 10); assert.equal(db.store['pt_cuttingData/cut_old'], undefined); assert.ok(db.store['pt_cuttingData/cut_nov']);
  assert.ok(calls.some(c => c[0] === 'below' && c[3] === 'cut_old' && c[4] === 0));
  const again = await cutting('adm@x.com', DEL({ requestId: 'req-22222222' }), deps(db, ADMIN));
  assert.equal(again.repeat, true); assert.equal(again.removed, 0);
  const noBelow = { tx: db.tx, perms: async () => ADMIN, now: () => NOW };
  await assert.rejects(cutting('adm@x.com', DEL({ id: 'cut_nov' }), noBelow), /cannot be checked on this server yet/);
});
