import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { JobWorkPage } from '../src/erp/job-work-page.ts';
import { FgEntryPage } from '../src/erp/fg-entry-page.ts';
import { stockEntry, FGI_NO_ENTRY } from '../src/erp/actions/fg-entry.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const PAGE = resolve(import.meta.dirname, '../../Replenish-App/public/index.html');
const NOW = Date.parse('2026-12-09T06:00:00Z');
const skip = existsSync(PAGE) ? false : 'the built page is not here';
const master = { sku: 'BS-K-RED', articleType: 'Bedsheet', subtype: 'Flat', color: 'Red', size: 'K' };
const cache = {
  refresh: async () => [] as string[], complete: true,
  data: { pt_orderBook: { a: { orderNo: 'ORD1', sku: 'BS-K-RED', qty: 10, orderDate: '2026-09-01' }, b: { orderNo: 'ORD2', sku: 'BS-K-RED', qty: 3, orderDate: '2026-12-01' } }, pt_masterDB: { m1: master },
    pt_masters: {}, pt_pressInventory: null, pt_cuttingFreezes: null, pt_shopProd: null, pt_qcChecks: null, pt_cuttingData: null,
    pt_baseData: null, pt_baseDone: null, pt_customSkus: null, pt_salesOrders: null, pt_ppc: null, pt_cutRequired: null, pt_storeAccept: {} } as any,
};
const base = new JobWorkPage({ cache, page: () => ({ path: PAGE }), now: () => NOW });
const checks = new FgEntryPage(base, () => cache.data);
const deps = (db: any, perms: any = { fgiEntry: true }, more: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, ...checks, shareRefusal: async () => '', ...more });
let n = 0;
const E = (o: any) => ({ requestId: 'req-e' + String(++n).padStart(6, '0'), type: 'RECEIVE', sku: 'bs-k-red', qty: 4, date: '2026-12-09', who: 'Press', orderNo: 'ORD1', orderPick: 'console', ...o });
const START = { 'pt_masterDB/m1': master };

test('receive against a console order: the page\'s order check, the row as the page writes it, a repeat writes nothing', { skip }, async () => {
  const db = fakeTxDb(START);
  const q = E({});
  const a = await stockEntry('s@x.com', q, deps(db));
  assert.deepEqual([a.row.txnType, a.row.sku, a.row.qty, a.row.date, a.row.orderNo, a.row.orderSource, a.row.receivedFrom, a.row.createdBy, a.stockNow], ['RECEIVE', 'BS-K-RED', 4, '09/12/2026', 'ORD1', 'console', 'Press', 's@x.com', 4]);
  const w = db.writes();
  assert.equal((await stockEntry('s@x.com', q, deps(db))).repeat, true);
  assert.equal(db.writes(), w);
});

test('receive: unknown order, wrong kind, more than ordered needs a reason and is flagged, external order', { skip }, async () => {
  const db = fakeTxDb(START);
  await assert.rejects(stockEntry('s@x.com', E({ orderNo: 'ORD9' }), deps(db)), /ORD9 is not in the Order Console/);
  await assert.rejects(stockEntry('s@x.com', E({ orderNo: '' }), deps(db)), /Pick the Order Console order/);
  // an order dated from the flow's start (10 Oct) comes in through From QC, not here — the page's own rule
  await assert.rejects(stockEntry('s@x.com', E({ orderNo: 'ORD2' }), deps(db)), /ORD2 is a Production flow order/);
  await assert.rejects(stockEntry('s@x.com', E({ qty: 11, who: 'Press' }), deps(db)), /extra — say why/);
  const over = await stockEntry('s@x.com', E({ qty: 11, over: 'press made extra' }), deps(db));
  assert.deepEqual([over.row.overQty, over.row.overStatus, over.row.overReason, over.row.overOrdered], [1, 'open', 'press made extra', 10]);
  assert.match(over.warning!, /1 piece\(s\) more than the order/);
  const ext = await stockEntry('s@x.com', E({ orderNo: 'EXT-1', orderPick: 'external', extFrom: 'Amazon seller', extQty: 5, who: 'Return', again: true }), deps(db));
  assert.deepEqual([ext.row.orderSource, ext.row.extOrderFrom, ext.row.extOrderQty], ['external', 'Amazon seller', 5]);
  await assert.rejects(stockEntry('s@x.com', E({ orderNo: 'EXT-2', orderPick: 'external', again: true }), deps(db)), /Say who placed the external order/);
});

test('the basics: right, master, whole pieces, who, FBA not here, checks not given', { skip }, async () => {
  const db = fakeTxDb(START);
  for (const p of [{}, { vendor: true, admin: true }, null]) await assert.rejects(stockEntry('s@x.com', E({}), deps(db, p)), new RegExp(FGI_NO_ENTRY.slice(0, 25)));
  await stockEntry('s@x.com', E({}), deps(db, { admin: true }));
  await assert.rejects(stockEntry('s@x.com', E({ sku: 'NOPE', again: true }), deps(db)), /NOPE is not in the master database/);
  await assert.rejects(stockEntry('s@x.com', E({ qty: 0 }), deps(db)), /how many pieces/);
  await assert.rejects(stockEntry('s@x.com', E({ who: ' ' }), deps(db)), /Say where these came from/);
  await assert.rejects(stockEntry('s@x.com', E({ type: 'FBA' }), deps(db)), /FBA lists/);
  await assert.rejects(stockEntry('s@x.com', E({ type: 'ISSUE', who: 'X' }), { ...deps(db), shareRefusal: undefined } as any), /not on this server yet/);
  await assert.rejects(stockEntry('s@x.com', E({}), { tx: db.tx, perms: async () => ({ admin: true }), now: () => NOW } as any), /not on this server yet/);
});

const STOCKED = { ...START, 'pt_fgiLedger/r1': { _id: 'r1', txnType: 'RECEIVE', sku: 'BS-K-RED', qty: 6, orderNo: 'ORD1', orderSource: 'console', date: '01/12/2026' } };
const I = (o: any) => E({ type: 'ISSUE', who: 'Customer A', order: '', qty: 2, ...o });

test('issue: the shelf counted fresh, the page\'s order allocation, the row; the next issue sees the one before', { skip }, async () => {
  const db = fakeTxDb(STOCKED);
  const a = await stockEntry('s@x.com', I({ inv: 'INV-1', trans: 'VRL', lr: 'LR9' }), deps(db));
  assert.deepEqual([a.row.txnType, a.row.issuedFor, a.row.orders, a.row.invoiceNo, a.row.transporter, a.row.lrNo, a.stockNow], ['ISSUE', 'Customer A', [{ orderNo: 'ORD1', qty: 2 }], 'INV-1', 'VRL', 'LR9', 4]);
  await assert.rejects(stockEntry('s@x.com', I({ qty: 5 }), deps(db)), /You don't have enough stock — BS-K-RED has 4 piece\(s\) in the India Store and this issue asks for 5/);
  assert.equal((await stockEntry('s@x.com', I({ qty: 4, who: 'Customer B' }), deps(db))).stockNow, 0);
  await assert.rejects(stockEntry('s@x.com', I({ qty: 1, who: 'Customer C' }), deps(db)), /has 0 piece/);
});

test('issue: not for an order needs a reason; a named order with no pieces is refused; the share refusal stops it', { skip }, async () => {
  const db = fakeTxDb(STOCKED);
  await assert.rejects(stockEntry('s@x.com', I({ order: '__none' }), deps(db)), /Say why these pieces are not for an order/);
  const n1 = await stockEntry('s@x.com', I({ order: '__none', why: 'sample' }), deps(db));
  assert.deepEqual([n1.row.noOrderWhy, n1.row.orders], ['sample', undefined]);
  await assert.rejects(stockEntry('s@x.com', I({ order: 'ORD7', again: true }), deps(db)), /ORD7 has no pieces of BS-K-RED in the India Store/);
  await assert.rejects(stockEntry('s@x.com', I({ again: true }), deps(db, { fgiEntry: true }, { shareRefusal: async () => 'BS-K-RED has 0 piece(s) free for this issue.' })), /free for this issue/);
});

const FIGURES = () => ({ _shopHold: { SP: { at: Date.now(), skus: {} }, CPC: { at: Date.now(), skus: {} } },
  _fbaNeed: { SP: { snapAt: Date.now(), skus: {} }, CPC: { snapAt: Date.now(), skus: {} } } });
const real = { shareRefusal: checks.shareRefusal };

test('the store shares, the page\'s own: with the website-hold figure missing an issue may take only its named order\'s pieces', { skip }, async () => {
  const db = fakeTxDb(STOCKED);
  const named = await stockEntry('s@x.com', I({ qty: 2 }), deps(db, { fgiEntry: true }, real));
  assert.deepEqual(named.row.orders, [{ orderNo: 'ORD1', qty: 2 }]);
  await assert.rejects(stockEntry('s@x.com', I({ qty: 1, order: '__none', why: 'sample', who: 'Studio' }), deps(db, { fgiEntry: true }, real)),
    /BS-K-RED: only 0 piece\(s\) can be issued for the order\(s\) named\. The pieces held for website orders are not known yet/);
});

test('the store shares, with the figures noted: Custom keeps the order\'s pieces, only Excess is free for "not for an order"', { skip }, async () => {
  const opening = { _id: 'o1', txnType: 'OPENING', sku: 'BS-K-RED', qty: 8, date: '01/11/2026' };
  // 14 in store; the book still waits for 13 (ORD1 10, ORD2 3), so 1 is Excess
  const db = fakeTxDb({ ...STOCKED, 'pt_fgiLedger/o1': opening, pt_fgiSettings: FIGURES() });
  const none = (qty: number, who: string) => I({ qty, order: '__none', why: 'sample', who });
  assert.equal((await stockEntry('s@x.com', none(1, 'Studio'), deps(db, { fgiEntry: true }, real))).stockNow, 13);
  await assert.rejects(stockEntry('s@x.com', none(1, 'Shoot'), deps(db, { fgiEntry: true }, real)),
    /BS-K-RED has 0 piece\(s\) free for this issue, not 1 \(0 kept for the order\(s\) named, 0 Excess\)/);
  // for its own order it still goes, up to what the order waits for
  assert.equal((await stockEntry('s@x.com', I({ qty: 4, who: 'Customer Z' }), deps(db, { fgiEntry: true }, real))).stockNow, 9);
});

test('the two warnings refuse once; "again" goes ahead; a change in between is the database\'s lock, nothing half-written on a refusal', { skip }, async () => {
  const db = fakeTxDb(STOCKED);
  await stockEntry('s@x.com', I({ qty: 1 }), deps(db));
  const w = db.writes();
  await assert.rejects(stockEntry('s@x.com', I({ qty: 1 }), deps(db)), /was already sent to "Customer A" today/);
  assert.equal(db.writes(), w);
  await stockEntry('s@x.com', I({ qty: 1, again: true }), deps(db));
  const back = fakeTxDb({ ...STOCKED });
  await stockEntry('s@x.com', I({ qty: 1, date: '2026-12-09' }), deps(back));
  await assert.rejects(stockEntry('s@x.com', E({ qty: 1, orderNo: 'ORD1', who: 'Return' }), deps(back)), /already sent out today/);
});
