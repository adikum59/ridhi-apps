import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { JobWorkPage } from '../src/erp/job-work-page.ts';
import { fakeTxDb } from './fake-tx-db.ts';

/* Step 2b (9 Dec): the Cutting entry's own checks from the page's code: cutGuard (ordered cap), cutBelowIssued, the Shopify bulk
 * "extra" way past the cap, and flowPlanQcDirect. They run over the real built page, with this SKU's rows read fresh in the transaction. */
const PAGE = resolve(import.meta.dirname, '../../Replenish-App/public/index.html');
const NOW = Date.parse('2026-12-09T06:00:00Z');
const skip = existsSync(PAGE) ? false : 'the built page is not here';

const master = (o: any = {}) => ({ sku: 'BS-K-RED', articleType: 'Bedsheet', subtype: 'Flat', color: 'Red', size: 'K', cuttingRequired: true, ...o });
const cacheOf = (extra: Record<string, unknown> = {}) => ({
  refresh: async () => [] as string[], complete: true,
  data: {
    pt_orderBook: { a: { orderNo: 'ORD1', sku: 'BS-K-RED', qty: 10, orderDate: '2026-12-01' } },
    pt_masterDB: { m: master() },
    pt_masters: {}, pt_pressInventory: null, pt_cuttingFreezes: null, pt_shopProd: null, pt_qcChecks: null, pt_cuttingData: null,
    pt_baseData: null, pt_baseDone: null, pt_customSkus: null, pt_salesOrders: null, pt_ppc: null, pt_cutRequired: null, pt_storeAccept: {},
    ...extra,
  } as any,
});
const mk = (extra?: Record<string, unknown>) => new JobWorkPage({ cache: cacheOf(extra), page: () => ({ path: PAGE }), now: () => NOW });
const cut = (id: string, pieces: number) => ({ id, orderNo: 'ORD1', sku: 'BS-K-RED', pieces, addedAt: '2026-12-02T05:00:00.000Z' });

test('orderLines: a typed plan and the listed orders become the packing lines; unlisted orders add none; stock read fresh caps the store figure', { skip }, async () => {
  const led = (id: string, o: any) => ({ id, sku: 'BS-K-RED', txnType: 'RECEIVE', qty: 4, orderNo: 'ORD1', orderSource: 'console', date: '26-Dec-2026', ...o });
  const p = mk({ pt_fgiLedger: { r1: led('r1', {}) } }), db = fakeTxDb({ 'pt_fgiLedger/r1': led('r1', {}) });
  await db.tx(async sql => {
    const none: any[] = await p.orderLines(sql, { orders: ['ORD9'], plan: [] });
    assert.deepEqual(none, []);
    const lines: any[] = await p.orderLines(sql, { orders: ['ord1'], plan: [{ sku: 'bs-k-red', qty: 3 }], planNo: 'FBA-PLAN-X' });
    const plan = lines.find(l => l.plan), ord = lines.find(l => !l.plan);
    assert.deepEqual([plan.sku, plan.orderNo, plan.qty], ['BS-K-RED', 'FBA-PLAN-X', 3]);
    assert.deepEqual([ord.sku, ord.orderNo, ord.qty], ['BS-K-RED', 'ORD1', 10]);
    assert.ok(Number.isFinite(plan.store) && Number.isFinite(ord.store) && ord.store >= 0 && ord.store <= 4);
  }, 'x@x.com');
});

test('cutGuard: room under the ordered quantity, what was cut (read fresh), a missing line, the legacy order, an entry not counted against itself', { skip }, async () => {
  const p = mk();
  const db = fakeTxDb({ 'pt_cuttingData/c_old': cut('c_old', 7) });
  await db.tx(async sql => {
    assert.equal(await p.cutGuard(sql, 'ORD1', 'BS-K-RED', 3, ''), '');
    assert.match(await p.cutGuard(sql, 'ORD1', 'BS-K-RED', 4, ''), /ordered 10 pcs, already cut 7 pcs.*at most 3 more allowed/);
    assert.match(await p.cutGuard(sql, 'ORD9', 'BS-K-RED', 1, ''), /has no line for SKU BS-K-RED/);
    assert.match(await p.cutGuard(sql, 'LEG-1', 'BS-K-RED', 1, ''), /legacy order/);
    assert.equal(await p.cutGuard(sql, 'ORD1', 'BS-K-RED', 10, 'c_old'), '');
  }, 'x@x.com');
});

test('a cut made after the cache was read still counts (this SKU\'s rows are read in the transaction)', { skip }, async () => {
  const p = mk({ pt_cuttingData: { c1: cut('c1', 2) } });
  const db = fakeTxDb({ 'pt_cuttingData/c1': cut('c1', 2), 'pt_cuttingData/c2': cut('c2', 6) });
  await db.tx(async sql => { assert.match(await p.cutGuard(sql, 'ORD1', 'BS-K-RED', 3, ''), /already cut 8 pcs.*at most 2 more/); }, 'x@x.com');
});

test('shopify bulk: "extra" passes the ordered cap, a plain cut does not', { skip }, async () => {
  const p = mk(), db = fakeTxDb({ 'pt_cuttingData/c1': cut('c1', 10) });
  await db.tx(async sql => {
    assert.match(await p.cutGuardExtra(sql, 'ORD1', 'BS-K-RED', 1, false), /at most 0 more/);
    assert.equal(await p.cutGuardExtra(sql, 'ORD1', 'BS-K-RED', 1, true), '');
  }, 'x@x.com');
});

test('shopify bulk issue: the Job Work order cap with the same "extra" way past it', { skip }, async () => {
  const p = mk({ pt_masterDB: { m: master({ cuttingRequired: false }) } });
  const db = fakeTxDb({ 'pt_baseData/b1': { id: 'b1', sku: 'BS-K-RED', orderNo: 'ORD1', issuePieces: 10, receivedPieces: 0, rejectionPieces: 0 } });
  await db.tx(async sql => {
    assert.match(await p.issueGuard(sql, 'ORD1', 'BS-K-RED', 1, false), /at most 0 more allowed/);
    assert.equal(await p.issueGuard(sql, 'ORD1', 'BS-K-RED', 1, true), '');
  }, 'x@x.com');
});

test('belowIssued: the cut cannot drop under what was issued; a SKU that needs no cutting is not asked', { skip }, async () => {
  const issued = { id: 'b1', sku: 'BS-K-RED', orderNo: 'ORD1', issuePieces: 6, receivedPieces: 0, rejectionPieces: 0 };
  const p = mk(), db = fakeTxDb({ 'pt_cuttingData/c1': cut('c1', 8), 'pt_baseData/b1': issued });
  await db.tx(async sql => {
    assert.match(await p.belowIssued(sql, 'ORD1', 'BS-K-RED', 'c1', 4), /6 piece\(s\) are already issued.*cannot go down to 4/);
    assert.equal(await p.belowIssued(sql, 'ORD1', 'BS-K-RED', 'c1', 8), '');
    assert.equal(await p.belowIssued(sql, '', 'BS-K-RED', 'c1', 0), '');
  }, 'x@x.com');
  const free = mk({ pt_masterDB: { m: master({ cuttingRequired: false }) } });
  await db.tx(async sql => { assert.equal(await free.belowIssued(sql, 'ORD1', 'BS-K-RED', 'c1', 0), ''); }, 'x@x.com');
});

test('lineState: the page\'s own counters for one line, this SKU\'s rows read fresh, received from the Shopify record', { skip }, async () => {
  const p = mk({ pt_cuttingData: { c1: cut('c1', 2) } });
  const db = fakeTxDb({
    'pt_cuttingData/c1': cut('c1', 2), 'pt_cuttingData/c2': cut('c2', 4),
    'pt_baseData/b1': { id: 'b1', sku: 'BS-K-RED', orderNo: 'ORD1', issuePieces: 3, receivedPieces: 0, rejectionPieces: 0 },
    'pt_shopProd/ORD1__BS-K-RED': { received: 2 },
  });
  await db.tx(async sql => {
    const s = await p.lineState(sql, 'ord1', 'bs-k-red');
    assert.deepEqual([s.ordered, s.cut, s.used, s.received, s.scrap, s.pressed], [10, 6, 3, 2, 0, 0]);
    const none = await p.lineState(sql, 'ORD9', 'BS-K-RED');
    assert.deepEqual([none.ordered, none.cut, none.received], [0, 0, 0]);
  }, 'x@x.com');
});

test('employeeOf: the name as the list spells it, only on that type\'s list; printerSku and scrapOrderOf run the page\'s own code', { skip }, async () => {
  const p = mk({ pt_cuttingData: { c1: cut('c1', 6) } }), db = fakeTxDb({ pt_empList: [['Company Contractor', 'Asha Devi', 'Stitching', ''], ['Karigar', 'Ravi', 'Stitching', '']] });
  await db.tx(async sql => {
    assert.equal(await p.employeeOf(sql, 'Company Contractor', ' asha devi '), 'Asha Devi');
    assert.equal(await p.employeeOf(sql, 'Company Contractor', 'Ravi'), null);
    assert.equal(await p.employeeOf(sql, 'Karigar', 'Nobody'), null);
    assert.equal(await p.printerSku(sql, 'BS-K-RED'), false);
    assert.equal(await p.scrapOrderOf(sql, 'BS-K-RED'), 'ORD1');
    assert.equal(await p.scrapOrderOf(sql, 'NOPE-1'), '');
  }, 'x@x.com');
});

test('orderLine / lineOpen: the Order Console\'s line from the page\'s ordLines; none for an unknown order; guessOf runs soGuessOf', { skip }, async () => {
  const p = mk(), db = fakeTxDb({});
  await db.tx(async sql => {
    const l: any = await p.orderLine('ord1', 'bs-k-red');
    assert.deepEqual([l.orderNo, l.sku, l.qty, l.open], ['ORD1', 'BS-K-RED', 10, true]);
    assert.equal(await p.lineOpen(sql, 'ORD1', 'BS-K-RED'), true);
    assert.equal(await p.lineOpen(sql, 'ORD9', 'BS-K-RED'), false);
    assert.equal(await p.orderLine('ORD9', 'BS-K-RED'), null);
    const g: any = await p.guessOf(sql, 'ZZZ-UNKNOWN-1');
    assert.deepEqual(Object.keys(g).sort(), ['articleType', 'color', 'size', 'subtype']);
  }, 'x@x.com');
});

test('qcDirect is false with no PPC plan for the line', { skip }, async () => {
  const p = mk(), db = fakeTxDb({});
  await db.tx(async sql => { assert.equal(await p.qcDirect(sql, 'ORD1', 'BS-K-RED'), false); }, 'x@x.com');
});
