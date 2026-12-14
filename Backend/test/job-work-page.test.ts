import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { JobWorkPage } from '../src/erp/job-work-page.ts';
import { issueJobWork } from '../src/erp/actions/job-work.ts';
import { jobWorkDeps } from '../src/erp/actions/job-work-deps.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const PAGE = resolve(import.meta.dirname, '../../Replenish-App/public/index.html');
const NOW = Date.parse('2026-12-09T06:00:00Z');
const skip = existsSync(PAGE) ? false : 'the built page is not here';

const master = (o: any) => ({ sku: 'BS-K-RED', articleType: 'Bedsheet', subtype: 'Flat', color: 'Red', size: 'K', cuttingRequired: false, ...o });
const cacheOf = (extra: Record<string, unknown> = {}, rows: any[] = [master({})]) => ({
  refresh: async () => [] as string[], complete: true,
  data: {
    pt_orderBook: { a: { orderNo: 'ORD1', sku: 'BS-K-RED', qty: 10, orderDate: '2026-12-01' } },
    pt_masterDB: Object.fromEntries(rows.map(r => ['mdb_' + r.sku, r])),
    pt_masters: {}, pt_pressInventory: null, pt_cuttingFreezes: null, pt_shopProd: null, pt_qcChecks: null, pt_cuttingData: null,
    pt_baseData: null, pt_baseDone: null, pt_customSkus: null, pt_salesOrders: null, pt_ppc: null, pt_cutRequired: null, pt_storeAccept: {},
    ...extra,
  } as any,
});
const mk = (extra?: Record<string, unknown>, rows?: any[]) => new JobWorkPage({ cache: cacheOf(extra, rows), page: () => ({ path: PAGE }), now: () => NOW });
const EMP = [['Company Contractor', 'Asha', 'Stitching', '']];
test('the master row comes from the page\'s own cutSkuOf; an unknown SKU is null', { skip }, async () => {
  const p = mk(), db = fakeTxDb({});
  await db.tx(async sql => {
    const m = await p.skuOf(sql, 'bs-k-red');
    assert.deepEqual([m.articleType, m.subtype, m.color, m.size], ['Bedsheet', 'Flat', 'Red', 'K']);
    assert.equal(await p.skuOf(sql, 'NOPE-1'), null);
  }, 'x@x.com');
});

test('the order cap is the page\'s bdGuard: ordered quantity, what was issued (read fresh in the transaction), the legacy order, a missing line', { skip }, async () => {
  const p = mk();
  const db = fakeTxDb({ 'pt_baseData/bd_old': { id: 'bd_old', sku: 'BS-K-RED', orderNo: 'ORD1', issuePieces: 7, receivedPieces: 0, rejectionPieces: 0 } });
  await db.tx(async sql => {
    assert.equal(await p.orderCapErr(sql, 'ORD1', 'BS-K-RED', 3, ''), '');
    assert.match(await p.orderCapErr(sql, 'ORD1', 'BS-K-RED', 4, ''), /ordered 10 pcs, already issued 7 pcs.*at most 3 more allowed/);
    assert.match(await p.orderCapErr(sql, 'ORD9', 'BS-K-RED', 1, ''), /has no line for SKU BS-K-RED/);
    assert.match(await p.orderCapErr(sql, 'LEG-1', 'BS-K-RED', 1, ''), /legacy order/);
    // an entry being edited does not count against itself
    assert.equal(await p.orderCapErr(sql, 'ORD1', 'BS-K-RED', 10, 'bd_old'), '');
  }, 'x@x.com');
});

test('a line that must be cut is held down by what has been cut and accepted by the store', { skip }, async () => {
  const cut = { c1: { id: 'c1', orderNo: 'ORD1', sku: 'BS-K-RED', pieces: 6, addedAt: '2026-12-02T05:00:00.000Z' } };
  const rows = [master({ cuttingRequired: true })];
  const held = mk({ pt_cuttingData: cut }, rows), accepted = mk({ pt_cuttingData: cut, pt_storeAccept: { cut_c1: { accepted: 6 } } }, rows);
  const db = fakeTxDb({});
  await db.tx(async sql => {
    assert.match(await held.orderCapErr(sql, 'ORD1', 'BS-K-RED', 1, ''), /only 0 cut piece\(s\) available/);
    assert.equal(await accepted.orderCapErr(sql, 'ORD1', 'BS-K-RED', 6, ''), '');
    assert.match(await accepted.orderCapErr(sql, 'ORD1', 'BS-K-RED', 7, ''), /only 6 cut piece\(s\) available/);
  }, 'x@x.com');
});

test('a zip SKU: refused when the shelf is short, and the stock line posted with the issue when it is not', { skip }, async () => {
  const zipRow = master({ isZip: true, chainLength: '30', zipQty: 1 });
  const p = mk({ pt_masters: { accessories: { a: { code: '30', name: 'Zipper 30' } } } }, [zipRow]);
  const short = fakeTxDb({ pt_empList: EMP, 'pt_accLedger/l1': { _id: 'l1', itemCode: '30', txnType: 'OPENING', qty: 2 } });
  const d = (db: any) => ({ tx: db.tx as any, perms: async () => ({ tabs: ['pbase'] }), now: () => NOW, ...jobWorkDeps('x@x.com', () => NOW), skuOf: p.skuOf, orderCapErr: p.orderCapErr, materials: p.materials });
  const input = { requestId: 'req-12345678', empType: 'Company Contractor', empName: 'Asha', sku: 'BS-K-RED', orderNo: 'ORD1', pieces: 5 };
  await assert.rejects(issueJobWork('m@x.com', input, d(short)), /has 2 in stock/);
  assert.equal(short.writes(), 0);
  const stocked = fakeTxDb({ pt_empList: EMP, 'pt_accLedger/l1': { _id: 'l1', itemCode: '30', txnType: 'OPENING', qty: 50 } });
  const a = await issueJobWork('m@x.com', input, d(stocked));
  const line = stocked.store['pt_accLedger/acc_auto_' + a.id];
  assert.deepEqual([line.txnType, line.itemCode, line.qty, line.issuedTo, line.srcEntryId, 'pt_baseData/' + a.id in stocked.store], ['OUT', '30', 5, 'Asha', a.id, true]);
  // the next issue sees the one before it: 50 - 5 leaves 45, so 46 more is short
  await assert.rejects(issueJobWork('m@x.com', { ...input, requestId: 'req-87654321', pieces: 5, zipsIssued: 46, again: true }, d(stocked)), /Cannot issue 46 zipper/);
});

test('a ruffle SKU with no rule and nothing typed is issued with a plain note; typed metres post the fabric line', { skip }, async () => {
  const p = mk({}, [master({ subtype: 'Ruffle Flat', isRuffle: true })]);
  const d = (db: any) => ({ tx: db.tx as any, perms: async () => ({ tabs: ['pbase'] }), now: () => NOW, ...jobWorkDeps('x@x.com', () => NOW), skuOf: p.skuOf, orderCapErr: p.orderCapErr, materials: p.materials });
  const input = { requestId: 'req-12345678', empType: 'Company Contractor', empName: 'Asha', sku: 'BS-K-RED', orderNo: 'ORD1', pieces: 2 };
  const db = fakeTxDb({ pt_empList: EMP });
  const a: any = await issueJobWork('m@x.com', input, d(db));
  assert.match(a.note, /Ruffle fabric was NOT deducted/);
  const b: any = await issueJobWork('m@x.com', { ...input, requestId: 'req-87654321', again: true, ruffleMetres: 3.456, ruffleFabricUsed: 'Cotton White' }, d(db));
  const line = db.store['pt_fabInvLedger/fab_ruf_' + b.id];
  assert.deepEqual([line.txnType, line.fabricType, line.qty, line.counterpartyName, line.orderNo], ['ISSUE_TO_STITCHERS', 'Cotton White', 3.46, 'Asha', 'ORD1']);
});
