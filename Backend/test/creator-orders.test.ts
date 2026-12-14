import { test } from 'node:test';
import assert from 'node:assert/strict';
import { creatorOrders, checkCro, croCheckNew, croEditable, croAcct, CRO_NO_SHOP } from '../src/erp/actions/creator-orders.ts';
import { txKit } from '../src/erp/actions/tx-kit.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const ME = 'u@x.com';
const START = () => ({
  'pt_masterDB/m1': { sku: 'RTC-6060', articleType: 'Tablecloth', color: 'Ruby Red', size: '60x60' },
  'pt_masterDB/m2': { sku: 'CUSH-1616', articleType: 'Cushion Cover', color: 'Blue', size: '16x16' },
  'creator_orders/CGE-AAA': { reference: 'CGE-AAA', brand: 'ridhi', status: 'New', source: 'creator-setu', createdAt: '2026-12-01T00:00:00Z', notes: 'hello',
    creator: { name: 'Ann' }, shipTo: { name: 'Ann', city: 'Austin' }, setu: { status: 'x' }, reportedStatus: 'sent_to_amazon',
    lines: [{ sku: 'RTC-6060', quantity: 2, title: 'Tablecloth' }], log: [] },
  'creator_orders/CGE-BBB': { reference: 'CGE-BBB', brand: 'cotton-print-club', status: 'Checked', lines: [{ sku: 'CUSH-1616', quantity: 1 }], log: [] },
  'creator_orders/CGE-SENT': { reference: 'CGE-SENT', status: 'Sent to Amazon', amazon: { orderId: 'SHOP-CGESENT' }, lines: [{ sku: 'RTC-6060', quantity: 1 }] },
  'creator_orders/ERP-CC-0007': { reference: 'ERP-CC-0007', status: 'New', lines: [{ sku: 'RTC-6060', quantity: 1 }] },
});
const deps = (db: any, perms: any = { tabs: ['shop'] }, extra: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, ...extra });
const view = (db: any, path: string): Promise<any> => db.tx(async (sql: any) => txKit(sql).get(path), 'x@x.com');
const NEWO = { name: 'Bo Creator', line1: '1 Main St', city: 'Austin', state: 'tx', zip: '78701', country: 'us', sku: 'rtc-6060', qty: 2, instagram: '@bo' };
const CREATE = (o: any = {}, r = 'req-create-1') => ({ requestId: r, op: 'create' as const, order: { ...NEWO, ...o } });
const EDIT = (o: any = {}) => ({ requestId: 'req-edit-001', op: 'edit' as const, reference: 'CGE-AAA', ...o });
const SENT = (o: any = {}) => ({ requestId: 'req-sent-001', op: 'markSent' as const, reference: 'CGE-BBB', mcfId: 'SHOP-CGEBBB', speed: 'Priority', ...o });
const DEL = (o: any = {}) => ({ requestId: 'req-del-0001', op: 'delete' as const, reference: 'CGE-AAA', ...o });

test('small rules', () => {
  assert.equal(croEditable('New'), true); assert.equal(croEditable('Problem'), true); assert.equal(croEditable('Shipped'), false);
  assert.equal(croAcct({ brand: 'cotton-print-club' }), 'CPC'); assert.equal(croAcct({}), 'SP');
  assert.match(croCheckNew({ ...NEWO, qty: 2, country: 'US', state: 'TX', sku: 'x', zip: '1' } as any), /5 digits/);
  assert.match(croCheckNew({ ...NEWO, qty: 21, country: 'US', state: 'TX', sku: 'x' } as any), /1 to 20/);
  assert.match(croCheckNew({ ...NEWO, qty: 1, country: 'USA', sku: 'x' } as any), /two letters/);
  assert.equal(croCheckNew({ ...NEWO, qty: 1, country: 'US', state: 'TX', sku: 'x' } as any), '');
});

test('input words', () => {
  assert.match(checkCro(null), /Nothing was sent/);
  assert.match(checkCro({ requestId: 'short', op: 'delete' }), /no id/);
  assert.match(checkCro({ requestId: 'req-12345678', op: 'zap' }), /Say what to do/);
  assert.match(checkCro({ requestId: 'req-12345678', op: 'create' }), /no order/);
  assert.match(checkCro({ requestId: 'req-12345678', op: 'edit' }), /Which order/);
  assert.match(checkCro({ requestId: 'req-12345678', op: 'edit', reference: 'a/b' }), /not valid/);
  assert.match(checkCro({ requestId: 'req-12345678', op: 'markSent', reference: 'A' }), /mcfId/);
  assert.match(checkCro({ requestId: 'req-12345678', op: 'edit', reference: 'A', status: 'Lost' }), /not one of/);
  assert.match(checkCro({ requestId: 'req-12345678', op: 'edit', reference: 'A', lines: [{ index: 0 }, { index: 0 }] }), /twice/);
  assert.equal(checkCro({ requestId: 'req-12345678', op: 'delete', reference: 'A' }), '');
});

test('rights: admin or the Shopify Orders screen; never a vendor', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { tabs: [] }, { tabs: ['so'] }, { vendor: true, admin: true }, { vendor: true, tabs: ['shop'] }])
    await assert.rejects(creatorOrders(ME, DEL(), deps(db, p)), new RegExp(CRO_NO_SHOP.slice(0, 30)));
  assert.equal(db.writes(), 0);
  for (const p of [{ admin: true }, { tabs: ['shop'] }, { replTabs: ['shop'] }]) await creatorOrders(ME, SENT({ reference: 'GONE' }) as any, deps(db, p)).catch(e => assert.match(e.message, /gone/));
});

test('create: ERP-CC-nnnn after the highest, master facts on the line, status New, source team; a repeat gives the same order', async () => {
  const db = fakeTxDb(START());
  const r = await creatorOrders(ME, CREATE(), deps(db));
  assert.equal(r.reference, 'ERP-CC-0008'); assert.equal(r.repeat, false);
  const o = await view(db, 'creator_orders/ERP-CC-0008');
  assert.equal(o.status, 'New'); assert.equal(o.source, 'team'); assert.equal(o.createdBy, ME); assert.equal(o.brand, 'ridhi');
  assert.equal(o.lines[0].sku, 'RTC-6060'); assert.equal(o.lines[0].title, 'Tablecloth'); assert.equal(o.lines[0].color, 'Ruby Red'); assert.equal(o.lines[0].quantity, 2);
  assert.equal(o.shipTo.state, 'TX'); assert.equal(o.shipTo.country, 'US'); assert.equal(o.shipTo.line2, null); assert.equal(o.creator.instagram, 'bo');
  const w = db.writes();
  const again = await creatorOrders(ME, CREATE(), deps(db));
  assert.equal(again.repeat, true); assert.equal(again.reference, 'ERP-CC-0008'); assert.equal(db.writes(), w);
  const next = await creatorOrders(ME, CREATE({}, 'req-create-2'), deps(db));
  assert.equal(next.reference, 'ERP-CC-0009');
});

test('create: refuses what the page refuses, an unknown SKU, and takes an FBA-only SKU only when the dep says so', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(creatorOrders(ME, CREATE({ name: '' }), deps(db)), /creator's name/);
  await assert.rejects(creatorOrders(ME, CREATE({ zip: '12' }), deps(db)), /5 digits/);
  await assert.rejects(creatorOrders(ME, CREATE({ qty: 0 }), deps(db)), /1 to 20/);
  await assert.rejects(creatorOrders(ME, CREATE({ sku: 'NOPE-1' }), deps(db)), /not in the master database or in FBA/);
  await assert.rejects(creatorOrders(ME, CREATE({ sku: 'A/B' }), deps(db)), /cannot use in a key/);
  assert.equal(db.writes(), 0);
  const r = await creatorOrders(ME, CREATE({ sku: 'FBAONLY-1', brand: 'cotton-print-club' }), deps(db, undefined, { fbaHas: async (_s: any, k: string) => k === 'FBAONLY-1' }));
  const o = await view(db, 'creator_orders/' + r.reference);
  assert.equal(o.brand, 'cotton-print-club'); assert.equal(o.lines[0].title, '');
});

test('edit: only changed fields written; the creator, address, setu and report fields stay; log + updAt + updBy', async () => {
  const db = fakeTxDb(START());
  const r = await creatorOrders(ME, EDIT({ notes: 'call her', lines: [{ index: 0, quantity: 3 }] }), deps(db));
  assert.equal(r.repeat, false);
  const o = await view(db, 'creator_orders/CGE-AAA');
  assert.equal(o.notes, 'call her'); assert.equal(o.lines[0].quantity, 3); assert.equal(o.lines[0].ordered, 2);
  assert.deepEqual(o.setu, { status: 'x' }); assert.equal(o.reportedStatus, 'sent_to_amazon'); assert.equal(o.shipTo.city, 'Austin'); assert.equal(o.creator.name, 'Ann');
  assert.equal(o.updBy, ME); assert.equal(o.updAt, '2026-12-09T06:00:00.000Z');
  assert.equal(o.log.length, 1); assert.match(o.log[0].what, /qty 2 → 3/);
  const w = db.writes();
  const same = await creatorOrders(ME, EDIT({ notes: 'call her', lines: [{ index: 0, quantity: 3 }] }), deps(db));   // a repeat changes nothing
  assert.equal(same.repeat, true); assert.equal(db.writes(), w);
});

test('edit: a changed SKU takes the master facts and keeps skuWas; an unknown SKU, qty outside 1-20 and a blank SKU refuse', async () => {
  const db = fakeTxDb(START());
  await creatorOrders(ME, EDIT({ lines: [{ index: 0, sku: 'cush-1616' }] }), deps(db));
  const l = (await view(db, 'creator_orders/CGE-AAA')).lines[0];
  assert.equal(l.sku, 'CUSH-1616'); assert.equal(l.title, 'Cushion Cover'); assert.equal(l.size, '16x16'); assert.equal(l.skuWas, 'RTC-6060'); assert.equal(l.asin, '');
  await assert.rejects(creatorOrders(ME, EDIT({ lines: [{ index: 0, sku: 'NOPE' }] }), deps(db)), /not in the product list/);
  await assert.rejects(creatorOrders(ME, EDIT({ lines: [{ index: 0, quantity: 21 }] }), deps(db)), /1 to 20/);
  await assert.rejects(creatorOrders(ME, EDIT({ lines: [{ index: 0, sku: '' }] }), deps(db)), /needs a SKU/);
  await assert.rejects(creatorOrders(ME, EDIT({ lines: [{ index: 4, quantity: 1 }] }), deps(db)), /no line 5/);
  await assert.rejects(creatorOrders(ME, EDIT({ reference: 'CGE-SENT', lines: [{ index: 0, quantity: 2 }] }), deps(db)), /can no longer be changed/);
});

test('edit: the Checked button, the status rules, Delivered stamp, and the stale-status guard', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(creatorOrders(ME, EDIT({ checked: true, fromStatus: 'Checked' }), deps(db)), /someone else changed it/);
  await creatorOrders(ME, EDIT({ checked: true, fromStatus: 'New' }), deps(db));
  let o = await view(db, 'creator_orders/CGE-AAA');
  assert.equal(o.status, 'Checked'); assert.equal(o.checkedBy, ME); assert.equal(o.checkedAt, '2026-12-09T06:00:00.000Z');
  await assert.rejects(creatorOrders(ME, EDIT({ checked: true }), deps(db)), /Only a New order is checked/);
  await assert.rejects(creatorOrders(ME, EDIT({ status: 'Sent to Amazon' }), deps(db)), /Use Send to Amazon/);
  await assert.rejects(creatorOrders(ME, EDIT({ status: 'Shipped' }), deps(db)), /Use Send to Amazon/);
  await assert.rejects(creatorOrders(ME, EDIT({ status: 'Lost' }), deps(db)), /not one of/);
  await creatorOrders(ME, EDIT({ status: 'Problem', notes: 'bad address' }), deps(db));
  // with Amazon: cannot go back to New / Checked, but Problem and Delivered are fine
  await assert.rejects(creatorOrders(ME, EDIT({ reference: 'CGE-SENT', status: 'Checked' }), deps(db)), /already with Amazon as SHOP-CGESENT/);
  await creatorOrders(ME, EDIT({ reference: 'CGE-SENT', status: 'Delivered' }), deps(db));
  o = await view(db, 'creator_orders/CGE-SENT');
  assert.equal(o.status, 'Delivered'); assert.equal(o.amazon.orderId, 'SHOP-CGESENT'); assert.equal(o.amazon.deliveredAt, '2026-12-09T06:00:00.000Z');
  await assert.rejects(creatorOrders(ME, EDIT({ reference: 'NONE-1', notes: 'x' }), deps(db)), /gone/);
});

test('markSent: only a Checked order, once; the same Amazon id again is a repeat; another id is refused', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(creatorOrders(ME, SENT({ reference: 'CGE-AAA' }), deps(db)), /only a Checked order is sent/);   // New
  const r = await creatorOrders(ME, SENT(), deps(db));
  assert.equal(r.repeat, false); assert.equal(r.status, 'Sent to Amazon');
  const o = await view(db, 'creator_orders/CGE-BBB');
  assert.equal(o.status, 'Sent to Amazon'); assert.equal(o.amazon.orderId, 'SHOP-CGEBBB'); assert.equal(o.amazon.sentBy, ME); assert.equal(o.amazon.speed, 'Priority');
  assert.equal(o.amazon.brand, 'CPC'); assert.equal(o.amazon.sentAt, '2026-12-09T06:00:00.000Z'); assert.match(o.log[0].what, /sent to Amazon as SHOP-CGEBBB \(Priority\)/);
  const w = db.writes();
  const again = await creatorOrders(ME, SENT(), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
  await assert.rejects(creatorOrders(ME, SENT({ mcfId: 'SHOP-OTHER' }), deps(db)), /never marked sent a second time/);
  await assert.rejects(creatorOrders(ME, SENT({ reference: 'CGE-SENT', mcfId: 'SHOP-X' }), deps(db)), /already with Amazon as SHOP-CGESENT/);
  await assert.rejects(creatorOrders(ME, SENT({ mcfId: '' }), deps(db)), /mcfId/);
  const d2 = await creatorOrders(ME, SENT({ reference: 'ERP-CC-0007', mcfId: 'SHOP-NEW' }), deps(db)).catch(e => e);
  assert.match(String(d2.message), /only a Checked order/);
});

test('markSent: speed defaults to Standard; the order is read inside the transaction (an error commits nothing)', async () => {
  const db = fakeTxDb(START());
  await creatorOrders(ME, SENT({ speed: undefined }), deps(db));
  assert.equal((await view(db, 'creator_orders/CGE-BBB')).amazon.speed, 'Standard');
  const db2 = fakeTxDb(START());
  await assert.rejects(creatorOrders(ME, SENT({ reference: 'CGE-AAA' }), deps(db2)));
  assert.equal(db2.writes(), 0);
});

test('delete: removes the order; never one Amazon has; twice is fine', async () => {
  const db = fakeTxDb(START());
  const r = await creatorOrders(ME, DEL(), deps(db));
  assert.equal(r.repeat, false);
  assert.equal(await view(db, 'creator_orders/CGE-AAA'), null);
  assert.equal((await creatorOrders(ME, DEL(), deps(db))).repeat, true);
  await assert.rejects(creatorOrders(ME, DEL({ reference: 'CGE-SENT' }), deps(db)), /cannot be deleted/);
  assert.ok(await view(db, 'creator_orders/CGE-SENT'));
});
