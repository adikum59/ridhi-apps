import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueCustomJobWork, checkCustomInput, custChannel, custPrefix } from '../src/erp/actions/job-work-custom.ts';
import { NO_SCREEN } from '../src/erp/actions/job-work.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const rid = 'req-12345678';
const base = (more: any = {}) => ({
  'pt_empList/e1': ['Karigar', 'Ramesh'],
  'pt_masterDB/m1': { sku: 'TC-A', articleType: 'Tablecloth', subtype: 'Round', color: 'Blue', size: '60 in' },
  ...more,
});
const deps = (db: any, perms: any = { tabs: ['pbase'] }, more: any = {}) => ({ tx: db.tx as any, perms: async () => perms, now: () => NOW, ...more });
const form = (o: any = {}) => ({ requestId: rid, empType: 'Karigar', empName: 'ramesh', custOrder: 'ETSY 1234', articleType: 'tablecloth', subtype: 'round', color: 'Green', size: '40*40 cm', pieces: 5, ...o });

test('input words', () => {
  assert.match(checkCustomInput(form({ custOrder: ' ' })), /Order ID/);
  assert.match(checkCustomInput(form({ color: '' })), /colour/);
  assert.match(checkCustomInput(form({ pieces: 2.5 })), /whole pieces/);
  assert.match(checkCustomInput(form({ pieces: 0 })), /more than 0/);
  assert.match(checkCustomInput(form({ date: '9-12-2026' })), /not a date/);
  assert.equal(checkCustomInput(form()), '');
  assert.equal(custChannel('etsy 99'), 'ETSY'); assert.equal(custChannel('SHP-12'), 'SHOPIFY'); assert.equal(custChannel('xyz'), '');
  assert.equal(custPrefix('Tablecloth'), 'TC'); assert.equal(custPrefix('Silk Scarf Big'), 'SSB');
});

test('who may issue', async () => {
  const db = fakeTxDb(base());
  for (const p of [null, {}, { tabs: ['hr'] }, { vendor: true, admin: true }]) await assert.rejects(issueCustomJobWork('e@x.com', form(), deps(db, p)), new RegExp(NO_SCREEN));
  await issueCustomJobWork('e@x.com', form(), deps(db, { admin: true }));
});

test('a new item: code minted, master spelling taken, issue and Custom SKUs record written together; a repeat is one entry', async () => {
  const db = fakeTxDb(base());
  const r = await issueCustomJobWork('e@x.com', form(), deps(db));
  assert.equal(r.sku, 'TC-CUST-261209-01'); assert.equal(r.newSku, true);
  const row = db.store['pt_baseData/' + r.id];
  assert.equal(row.articleType, 'Tablecloth'); assert.equal(row.articleSubtype, 'Round'); assert.equal(row.orderNo, ''); assert.equal(row.custOrder, 'ETSY 1234'); assert.equal(row.custChannel, 'ETSY');
  assert.equal(row.isCustom, true); assert.equal(row.pendingPieces, 5); assert.equal(row.empName, 'Ramesh'); assert.equal(row.addedBy, 'e@x.com');
  assert.equal(db.store['pt_customSkus/TC-CUST-261209-01'].source, 'Custom Order (Job Work)');
  const again = await issueCustomJobWork('e@x.com', form(), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), 2);
});

test('the same item again reuses the code; a different item takes the next number', async () => {
  const db = fakeTxDb(base());
  const a = await issueCustomJobWork('e@x.com', form(), deps(db));
  const b = await issueCustomJobWork('e@x.com', form({ requestId: 'req-87654321', pieces: 9 }), deps(db));
  assert.equal(b.sku, a.sku); assert.equal(b.newSku, false);
  const c = await issueCustomJobWork('e@x.com', form({ requestId: 'req-11111111', color: 'Red' }), deps(db));
  assert.equal(c.sku, 'TC-CUST-261209-02');
  assert.ok(db.store['pt_customSkus/TC-CUST-261209-02']);
});

test('a master item is reused only with the lookups; a printer SKU is refused', async () => {
  const db = fakeTxDb(base());
  const f = form({ color: 'Blue', size: '60 in' });
  await assert.rejects(issueCustomJobWork('e@x.com', f, deps(db)), /master database cannot be read/);
  const skuOf = async () => ({ articleType: 'Tablecloth', subtype: 'Round', color: 'Blue', size: '60 in' });
  await assert.rejects(issueCustomJobWork('e@x.com', f, deps(db, undefined, { skuOf })), /printer check/);
  await assert.rejects(issueCustomJobWork('e@x.com', f, deps(db, undefined, { skuOf, printerSku: async () => true })), /comes from a printer/);
  const r = await issueCustomJobWork('e@x.com', f, deps(db, undefined, { skuOf, printerSku: async () => false }));
  assert.equal(r.sku, 'TC-A'); assert.equal(r.newSku, false); assert.equal(db.store['pt_customSkus/TC-A'], undefined);
});

test('employee on the list, date window, a big count, a twin within two minutes', async () => {
  const db = fakeTxDb(base());
  await assert.rejects(issueCustomJobWork('e@x.com', form({ empName: 'Nobody' }), deps(db)), /not on the Karigar list/);
  await assert.rejects(issueCustomJobWork('e@x.com', form({ date: '2026-12-10' }), deps(db)), /in the future/);
  await assert.rejects(issueCustomJobWork('e@x.com', form({ date: '2026-09-01' }), deps(db)), /60 days back/);
  await assert.rejects(issueCustomJobWork('e@x.com', form({ pieces: 2000 }), deps(db)), /bigOk/);
  assert.equal(db.writes(), 0);
  await issueCustomJobWork('e@x.com', form({ pieces: 2000, bigOk: true }), deps(db));
  const t = fakeTxDb(base());
  await issueCustomJobWork('e@x.com', form(), deps(t));
  await assert.rejects(issueCustomJobWork('e@x.com', form({ requestId: 'req-22222222' }), deps(t)), /SECOND, identical issue/);
  await issueCustomJobWork('e@x.com', form({ requestId: 'req-22222222', again: true }), deps(t));
});

test('a ruffle item needs the material check; with it the lines go in the same save', async () => {
  const db = fakeTxDb(base());
  const f = form({ subtype: 'Ruffle Round', articleType: 'Tablecloth' });
  await assert.rejects(issueCustomJobWork('e@x.com', f, deps(db)), /ruffle stock cannot be checked/);
  const materials = async () => ({ writes: [{ p: 'pt_ruffleLedger/x1', v: { m: 3 } }], note: 'ruffle posted' });
  const r = await issueCustomJobWork('e@x.com', f, deps(db, undefined, { materials }));
  assert.equal(r.note, 'ruffle posted'); assert.deepEqual(db.store['pt_ruffleLedger/x1'], { m: 3 });
  const bad = fakeTxDb(base());
  await assert.rejects(issueCustomJobWork('e@x.com', f, deps(bad, undefined, { materials: async () => ({ error: 'not enough ruffle fabric', writes: [] }) })), /not enough ruffle fabric/);
  assert.equal(bad.writes(), 0);
});
