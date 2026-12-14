import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VendorOrderRequestsService, vendorOrderRequestsPaths, checkVrqQuery, buildVrq, buildVrqView, STAGES, MAX_LIMIT } from '../src/erp/reads/vendor-order-requests.ts';
import { havePage, extract, pageContext, run, plain, rng, genRegisters, fakeCache, PREAMBLE, TODAY } from './support-vendor-page.ts';

const NOW = new Date('2026-12-15T06:00:00Z').getTime();
const STAFF = 'ravi@thefabricrush.com';
const ORDER_A = { id: 'oA', orderNo: 'A1', status: 'In Production', orderDate: '10/12/2026', lines: [{ lineId: 'l1', sku: 'S1', qty: 100, deliveries: [{ qty: 30, ok: { qty: 28 } }] }, { lineId: 'l2', sku: 'S2', qty: 50, vendorQty: 50 }] };
const REGS = (): any => ({
  pt_vendorOrders: { VND001: { oA: ORDER_A, oR: { id: 'oR', orderNo: 'R1', status: 'Received', lines: [{ lineId: 'l1', sku: 'S1', qty: 10 }] },
    oF: { id: 'oF', orderNo: 'F1', status: 'Placed', lines: [{ lineId: 'l1', sku: 'S1', qty: 10, vendorQty: 10 }] } } },
  pt_vendorMap: { VND001: { name: 'Alpha Old', email: 'alpha@v.com' } },
  pt_masters: { vendor: { a: { code: 'VND001', desc: 'Alpha Prints' }, b: { code: 'VND002', name: 'Beta' } } },
  pt_vendorByEmail: { 'alpha@v,com': { code: 'VND001' } },
  pt_vendorOrderReqs: {
    r1: { id: 'r1', reqNo: 'VRQ-1', status: 'pending', vendorCode: 'VND002', vendorName: 'Beta', service: 'Cutting', requestedBy: 'sam@x.com', requestedAt: '2026-12-10T10:00:00Z', why: 'urgent', lines: [{ lineId: 'a', sku: 'S5', qty: 20, deliveryDate: '2026-12-20' }, { lineId: 'b', sku: 'S5', qty: 5, deliveryDate: '2026-12-18' }] },
    r2: { id: 'r2', reqNo: 'VRQ-2', status: 'approved', vendorCode: 'VND002', sentTo: 'VND001', sentToName: 'Alpha Prints', vendorName: 'Beta', vendorOrderId: 'oA', vendorOrderNo: 'A1', requestedBy: 'ravi@thefabricrush.com', requestedAt: '2026-12-11T10:00:00Z', lines: [{ lineId: 'l1', sku: 'S1', qty: 100 }, { lineId: 'l2', sku: 'S2', qty: 50 }] },
    r3: { id: 'r3', reqNo: 'VRQ-3', status: 'approved', vendorCode: 'VND001', vendorOrderId: 'oR', requestedAt: '2026-12-09T10:00:00Z', lines: [{ lineId: 'l1', sku: 'S1', qty: 10 }] },
    r4: { id: 'r4', reqNo: 'VRQ-4', status: 'rejected', vendorCode: 'VND001', rejectReason: 'too many', requestedAt: '2026-12-08T10:00:00Z', lines: [{ sku: 'S1', qty: 99 }] },
    r5: { id: 'r5', reqNo: 'VRQ-5', status: 'withdrawn', vendorCode: 'VND001', requestedAt: '2026-12-07T10:00:00Z', lines: [] },
    r6: { id: 'r6', reqNo: 'VRQ-6', status: 'approved', vendorCode: 'VND001', vendorOrderId: 'gone', vendorOrderNo: 'G1', requestedAt: '2026-12-06T10:00:00Z', lines: [{ sku: 'S1', qty: 1 }] },
    r7: { id: 'r7', reqNo: 'VRQ-7', status: 'approved', vendorCode: 'VND001', vendorOrderId: 'oF', requestedAt: '2026-12-05T10:00:00Z', lines: [{ lineId: 'l1', sku: 'S1', qty: 10 }] },
    junk: { reqNo: 'no id' },
  },
});
const make = (o: { regs?: any; failed?: string[]; t?: () => number } = {}) => {
  const cache = fakeCache(o.regs ?? REGS(), { failed: o.failed });
  return { cache, svc: new VendorOrderRequestsService({ cache, now: o.t || (() => NOW) }) };
};

test('paths: requests, orders, names and the vendor register (to refuse vendors)', () => {
  for (const p of ['pt_vendorOrderReqs', 'pt_vendorOrders', 'pt_vendorMap', 'pt_masters', 'pt_vendorByEmail']) assert.ok(vendorOrderRequestsPaths.includes(p), p);
  assert.equal(new Set(vendorOrderRequestsPaths).size, vendorOrderRequestsPaths.length);
});

test('worked by hand: stages, tiles, progress, who it was sent to', async () => {
  const a: any = await make().svc.query({}, STAFF);
  assert.equal(a.ok, true); assert.equal(a.all, 7);
  // pending first, then newest first
  assert.deepEqual(a.rows.map((r: any) => r.reqNo), ['VRQ-1', 'VRQ-2', 'VRQ-3', 'VRQ-4', 'VRQ-5', 'VRQ-6', 'VRQ-7']);
  const st = Object.fromEntries(a.rows.map((r: any) => [r.reqNo, r.stage]));
  // r2 -> order A1 still owes 92 -> open; r3 -> a Received order -> done; r6 -> order not found -> open; r7 -> order owes 0 -> done
  assert.deepEqual(st, { 'VRQ-1': 'pending', 'VRQ-2': 'open', 'VRQ-3': 'done', 'VRQ-4': 'rejected', 'VRQ-5': 'rejected', 'VRQ-6': 'open', 'VRQ-7': 'done' });
  assert.deepEqual(a.counts, { pending: 1, open: 2, done: 2, rejected: 2 });
  assert.equal(a.pendingWaiting, 1);
  const r2 = a.rows.find((r: any) => r.reqNo === 'VRQ-2');
  assert.deepEqual(r2.progress, { found: true, orderNo: 'A1', orderStatus: 'In Production', unit: 'pcs', ordered: 150, done: 78, owed: 72, pct: 52 });
  assert.equal(r2.vendorShown, 'Alpha Prints'); assert.equal(r2.askedOf, 'Beta'); assert.equal(r2.total, 150);
  assert.deepEqual(a.rows.find((r: any) => r.reqNo === 'VRQ-6').progress, { found: false, orderNo: 'G1' });
  const r1 = a.rows.find((r: any) => r.reqNo === 'VRQ-1');
  assert.deepEqual([r1.total, r1.wanted, r1.lines, r1.progress, r1.service], [25, '2026-12-18', 2, null, 'Cutting']);
  assert.equal(a.rows.find((r: any) => r.reqNo === 'VRQ-5').stageLabel, 'Withdrawn');
});

test('filters: stage, tile, work, vendor, mine, search; paging', async () => {
  const { svc } = make();
  const names = async (q: any, who = STAFF) => ((await svc.query(q, who)) as any).rows.map((r: any) => r.reqNo);
  assert.deepEqual(await names({ status: 'rejected' }), ['VRQ-4', 'VRQ-5']);
  assert.deepEqual(await names({ kpi: 'done' }), ['VRQ-3', 'VRQ-7']);
  assert.deepEqual(await names({ work: 'Cutting' }), ['VRQ-1']);
  assert.deepEqual(await names({ vendor: 'VND001' }), ['VRQ-2', 'VRQ-3', 'VRQ-4', 'VRQ-5', 'VRQ-6', 'VRQ-7']);   // r2 was SENT to VND001
  assert.deepEqual(await names({ who: 'me' }, 'Ravi@TheFabricRush.com'), ['VRQ-2']);
  assert.deepEqual(await names({ q: 'urgent' }), ['VRQ-1']);
  assert.deepEqual(await names({ q: 's2' }), ['VRQ-2']);                                  // a line's SKU
  assert.deepEqual(await names({ q: 'alpha prints' }), ['VRQ-2', 'VRQ-3', 'VRQ-4', 'VRQ-5', 'VRQ-6', 'VRQ-7']);   // vendor name by code
  const counted: any = await svc.query({ status: 'done' }, STAFF);
  assert.deepEqual(counted.counts, { pending: 1, open: 2, done: 2, rejected: 2 });       // tiles ignore the stage filter, as the page's do
  const p: any = await svc.query({ limit: 2, offset: 2 }, STAFF);
  assert.deepEqual([p.total, p.rows.map((r: any) => r.reqNo)], [7, ['VRQ-3', 'VRQ-4']]);
});

test('SKU totals: given / came back / balance per work + SKU; pending asked apart; rejected and cancelled left out', async () => {
  const a: any = await make().svc.query({ skuTotals: true }, STAFF);
  const t = (sku: string, work = 'Block print') => a.skuTotals.find((x: any) => x.sku === sku && x.work === work);
  assert.deepEqual([t('S5', 'Cutting').asked, t('S5', 'Cutting').given], [25, 0]);        // pending: asked only
  // S1: r2 (order A1 line l1: ordered 100, came back 28 -> bal 72) + r3 (closed order -> bal 0) + r6 (order not found: 1, nothing sent) + r7 (10 sent, bal 0)
  assert.deepEqual([t('S1').given, t('S1').sent, t('S1').bal], [100 + 10 + 1 + 10, 28 + 0 + 0 + 10, 72 + 0 + 1 + 0]);
  assert.deepEqual(t('S1').requests, ['VRQ-2', 'VRQ-3', 'VRQ-6', 'VRQ-7']);
  assert.equal(t('S2').bal, 0);
});

test('a vendor is refused; bad questions and junk registers never throw', async () => {
  const { svc } = make();
  assert.match(((await svc.query({}, 'alpha@v.com')) as any).error, /for the office/);
  assert.match(((await svc.query({})) as any).error, /Sign in again/);
  for (const x of [[], 'x', { status: 'late' }, { kpi: 5 }, { who: 'bob' }, { skuTotals: 'yes' }, { limit: MAX_LIMIT + 1 }, { q: 'x'.repeat(300) }]) assert.ok('error' in checkVrqQuery(x), JSON.stringify(x));
  for (const regs of [{}, { pt_vendorOrderReqs: 'x' }, { pt_vendorOrderReqs: { a: { id: 'a', lines: 5, status: 'approved', vendorOrderId: 7 }, b: { id: 'b', lines: [null, 4] } }, pt_vendorOrders: { A: 3 } }]) {
    const a: any = await make({ regs }).svc.query({ skuTotals: true }, STAFF);
    assert.equal(typeof a.ok, 'boolean');
  }
  const f = make({ failed: ['pt_vendorOrderReqs'] });
  assert.match(((await f.svc.query({}, STAFF)) as any).error, /pt_vendorOrderReqs/);
  assert.deepEqual([...STAGES], ['pending', 'open', 'done', 'rejected']);
});

/* ---- against the page ---- */
const skip = !havePage('dbread', 'gates', 'vo', 'accept', 'place', 'change', 'vrq') && 'page source not beside the backend';
function pageFns() {
  return pageContext(PREAMBLE,
    extract('dbread', ['ptList', 'ptDtMs']), extract('gates', ['obUC']),
    extract('place', ['voKind', 'voServiceOf', 'voIsPrinting', 'voCatOf']),
    extract('accept', ['vlOk', 'vlNo', 'vlQtyOf']),
    extract('vo', ['voMasterRow', 'voName', 'voLines', 'voRunning', 'voUnit', 'voQty', 'voDels', 'voDone', 'voWant', 'voProm', 'voPromFirst', 'voDue', 'voDays', 'voSlip', 'voLateBy',
      'VO_SOON', 'VO_DUE_CTX', 'voFlowCtx', 'voParts', 'voDueOf', 'voStale', 'voSummary']),
    extract('vrq', ['vrqUnit', 'vrqTotal', 'vrqItem', 'vrqWanted', 'vrqOrder', 'vrqStage', 'VRQ_STAGE', 'vrqSkuLines', 'vrqSkuTotals', 'vrqFiltered']));
}
const BODY = `
  VO.map = D.map; PTG.masters = D.masters; ME.email = D.me; VRQ_KPI = D.kpi;
  VO.rows = []; Object.entries(D.v || {}).forEach(([code, orders]) => Object.values(orders || {}).forEach(o => { if (o) VO.rows.push(Object.assign({ vendorCode: code }, o)); }));
  VRQ.rows = ptList(D.reqs).filter(r => r && r.id);
  const { all, base, rows } = vrqFiltered();
  const count = k => base.filter(r => vrqStage(r) === k).length;
  return { ids: rows.map(r => r.id), stages: rows.map(vrqStage), totals: rows.map(vrqTotal), wanted: rows.map(vrqWanted), all: all.length,
    counts: { pending: count('pending'), open: count('open'), done: count('done'), rejected: count('rejected') },
    sku: vrqSkuTotals(vrqSkuLines(rows)).map(t => ({ work: t.work, sku: t.sku, item: t.item, article: t.l.articleType || t.l.fabricType || '', subtype: t.l.articleSubtype || '', colour: t.l.color || '',
      size: t.l.size || '', unit: t.unit, given: t.given, sent: t.sent, bal: t.bal, asked: t.asked, requests: [...t.reqs], vendors: [...t.vend] })) };`;

function genReqs(r: ReturnType<typeof rng>, vendorOrders: any) {
  const reqs: any = {};
  const codes = ['VND001', 'VND002', 'VND003', 'VND404'];
  const links: [string, string][] = Object.entries(vendorOrders).flatMap(([c, os]: any) => (Array.isArray(os) ? [] : Object.values(os).map((o: any): [string, string] => [c, o.id])));
  links.push(['VND001', 'nope']);
  for (let i = 0; i < 12; i++) {
    const link = r.pick(links);
    const lines = Array.from({ length: r.n(4) }, (_, j) => ({ lineId: r.pick([undefined, 'ln0', 'ln1', 'ln' + j]), sku: r.pick(['S1', 's1', 'S2', 'S3', '']), qty: r.pick([10, 20, '5', 0, 'x']), meters: r.pick([5, 40, undefined]),
      kind: r.pick([undefined, undefined, 'running']), fabricType: r.pick(['Cambric', 'Sheeting 62']), color: r.pick(['Red', 'Green']), articleType: r.pick(['Tablecloth', '']), size: r.pick(['', '60x90']),
      deliveryDate: r.pick(['2026-12-20', '2026-12-17', '', undefined]), cancelled: r.chance(8) ? true : undefined, printDirection: r.pick(['', 'Length']) }));
    reqs['q' + i] = { id: r.chance(12) ? undefined : 'q' + i, reqNo: 'VRQ-' + i, status: r.pick(['pending', 'approved', 'approved', 'rejected', 'withdrawn']), vendorCode: r.pick(codes), vendorName: r.pick(['Alpha', '', undefined]),
      ...(r.chance(3) ? { sentTo: r.pick(codes), sentToName: r.pick(['Sent Name', undefined]) } : {}), ...(r.chance(2) ? { vendorCode: link[0], sentTo: link[0], vendorOrderId: link[1], vendorOrderNo: 'X' + i } : {}),
      service: r.pick(['Block print', 'Cutting', undefined, 'Digital print', ' Filling ']), orderType: r.pick(['cut', 'running', undefined]), requestedBy: r.pick(['Ravi@x.com', 'sam@x.com', undefined]),
      requestedAt: r.pick(['2026-12-10T10:00:00Z', '2026-12-11T10:00:00Z', '', undefined]), why: r.pick(['', 'urgent']), notes: r.pick(['', 'rush']), lines };
  }
  return reqs;
}

test('equals the page\'s vrqFiltered / vrqStage / vrqSkuTotals on many random requests and orders', { skip }, () => {
  let stages = new Set<string>(), skuRows = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const r = rng(seed * 104729), g = genRegisters(r, 12);
    const reqs = genReqs(r, g.vendorOrders);
    const filters = { vrqStatus: r.pick(['', '', 'open', 'pending', 'done']), vrqWork: r.pick(['', '', 'Cutting', 'Block print']), vrqVendor: r.pick(['', '', 'VND001', 'VND002']), vrqWho: r.pick(['', 'me']), vrqQ: r.pick(['', '', 's1', 'alpha', 'urgent', 'ravi']) };
    const kpi = r.pick(['', '', 'open', 'done', 'pending', 'rejected']), me = 'ravi@x.com';
    const ctx = pageFns(); (ctx as any).__F = filters;
    const page = run(ctx, { v: g.vendorOrders, masters: g.masters, map: g.vendorMap, reqs, me, kpi }, BODY);
    const view = buildVrqView({ pt_vendorOrders: g.vendorOrders, pt_masters: g.masters, pt_vendorMap: g.vendorMap, pt_vendorOrderReqs: reqs });
    const a = buildVrq(view, { status: filters.vrqStatus as any, kpi: kpi as any, work: filters.vrqWork, vendor: filters.vrqVendor, who: filters.vrqWho as any, q: filters.vrqQ, skuTotals: true, offset: 0, limit: 5000 }, me, TODAY);
    assert.deepEqual(a.rows.map(x => x.id), page.ids, 'rows, seed ' + seed);
    assert.deepEqual(a.rows.map(x => x.stage), page.stages, 'stages, seed ' + seed);
    assert.deepEqual(plain(a.rows.map(x => x.total)), page.totals, 'totals, seed ' + seed);
    assert.deepEqual(a.rows.map(x => x.wanted), page.wanted, 'wanted, seed ' + seed);
    assert.equal(a.all, page.all);
    assert.deepEqual(a.counts, page.counts, 'tiles, seed ' + seed);
    assert.deepEqual(plain(a.skuTotals), page.sku, 'sku totals, seed ' + seed);
    for (const k of Object.keys(page.counts)) if (page.counts[k] > 0) stages.add(k);
    skuRows += page.sku.length;
  }
  assert.ok(stages.size >= 3 && skuRows > 10, `random data must reach the interesting cases (${[...stages]}, ${skuRows} sku rows)`);
});

test('equals the page on the hand-made registers (with the filter boxes empty)', { skip }, () => {
  const R = REGS(), ctx = pageFns(); (ctx as any).__F = {};
  const page = run(ctx, { v: R.pt_vendorOrders, masters: R.pt_masters, map: R.pt_vendorMap, reqs: R.pt_vendorOrderReqs, me: STAFF, kpi: '' }, BODY);
  const a = buildVrq(buildVrqView(R), { status: '', kpi: '', work: '', vendor: '', who: '', q: '', skuTotals: true, offset: 0, limit: 5000 }, STAFF, TODAY);
  assert.deepEqual(a.rows.map(x => x.id), page.ids);
  assert.deepEqual(a.rows.map(x => x.stage), page.stages);
  assert.deepEqual(plain(a.skuTotals), page.sku);
  assert.deepEqual(a.counts, page.counts);
});
