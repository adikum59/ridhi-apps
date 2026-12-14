import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VendorPortalService, vendorPortalPaths, checkPortalQuery, buildPortal, buildPortalView, ownOrders, MAX_LIMIT } from '../src/erp/reads/vendor-portal.ts';
import { vpVisible, vpPortalRows, vpLineIsDone, vpLineIsVs, vpLineIsHist, vpPartOk, vpOrderMatches, vpRecvOf, vpSentKept, vpOrdOf, vpHistRows, vpIsCustom, searchHits, vpQOk,
  type Part } from '../src/erp/rules-biz/vendor-portal.ts';
import { voLines, ptList } from '../src/erp/rules-biz/vendor-orders.ts';
import { havePage, extract, pageContext, run, plain, rng, genRegisters, fakeCache, PREAMBLE, TODAY } from './support-vendor-page.ts';

const NOW = new Date('2026-12-15T06:00:00Z').getTime();
const REGS = (): any => ({
  pt_vendorByEmail: { 'alpha@v,com': { code: 'VND001', name: 'Alpha' } },
  pt_vendorMap: { VND001: { name: 'Alpha', email: 'alpha@v.com' }, VND002: { name: 'Beta', email: 'beta@v.com' } },
  pt_vendorOrders: {
    VND001: {
      a1: { id: 'a1', orderNo: 'A1', orderType: 'cut', status: 'In Production', createdAt: '2026-12-01T10:00:00Z', orderDate: '01/12/2026', lines: [
        { lineId: 'l1', sku: 'S1', qty: 100, deliveryDate: '2026-12-10', vendorDate: '2026-12-12', deliveries: [{ qty: 30, ok: { qty: 30 } }] },
        { lineId: 'l2', sku: 'S2', qty: 50, deliveries: [{ qty: 50, ok: { qty: 50 } }] },
        { lineId: 'l3', sku: 'S3', qty: 10, cancelled: true }] },
      a1b: { id: 'a1b', orderNo: 'a1', orderType: 'cut', status: 'Placed', createdAt: '2026-11-20T10:00:00Z', lines: [{ sku: 'S9', qty: 1 }] },    // same number: the newer (a1) wins
      a2: { id: 'a2', orderNo: 'A2', status: 'Cancelled', lines: [{ sku: 'S1', qty: 5 }] },
      a3: { id: 'a3', orderNo: 'A3', status: 'Pending Approval', lines: [{ sku: 'S1', qty: 5 }] },
      a4: { id: 'a4', orderNo: 'A4', status: 'Placed', portalHidden: true, lines: [{ sku: 'S1', qty: 5 }] },
      a5: { id: 'a5', orderNo: 'A5', status: 'Placed', demandSource: 'shopify', createdAt: '2026-12-02T10:00:00Z', lines: [{ lineId: 'k1', sku: 'S7', qty: 20, vSent: undefined }],
        vSent: { b1: { qty: 20, at: '2026-12-03', lineId: 'k1', sku: 'S7' } } },
      // custom work the printer sent in full AND the office has taken in on its challan: history
      a6: { id: 'a6', orderNo: 'A6', status: 'Placed', demandSource: 'shopify', createdAt: '2026-12-03T10:00:00Z', lines: [{ lineId: 'h1', sku: 'S8', qty: 20, flowKey: 'k9' }],
        flowProg: { items: { k9: { back: 20 } } }, vSent: { b1: { qty: 20, at: '2026-12-04', lineId: 'h1', sku: 'S8' } } },
    },
    VND002: { b1: { id: 'b1', orderNo: 'SECRET-B', status: 'Placed', lines: [{ sku: 'S1', qty: 999 }] } },
  },
});
const make = (o: { regs?: any; failed?: string[] } = {}) => {
  const cache = fakeCache(o.regs ?? REGS(), { failed: o.failed });
  return { cache, svc: new VendorPortalService({ cache, now: () => NOW }) };
};
const ME = 'Alpha@V.com';

test('paths: the vendor register, the vendor map and the orders', () => {
  for (const p of ['pt_vendorByEmail', 'pt_vendorMap', 'pt_vendorOrders']) assert.ok(vendorPortalPaths.includes(p), p);
});

test('a vendor sees its own orders only: no other vendor\'s order number appears anywhere in the answer', async () => {
  for (const tab of ['bulk', 'shop', 'vsent', 'done', 'hist']) {
    const a: any = await make().svc.query({ tab }, ME);
    assert.equal(a.ok, true, tab);
    assert.equal(a.vendor.code, 'VND001');
    assert.ok(!JSON.stringify(a).includes('SECRET-B'), tab);
  }
  const beta: any = await make().svc.query({}, 'beta@v.com');
  assert.equal(beta.vendor.code, 'VND002');
  assert.deepEqual(beta.orders.map((o: any) => o.orderNo), ['SECRET-B']);
});

test('the vendor cannot be named in the question; strangers and the office get nothing', async () => {
  const { svc } = make();
  for (const k of ['vendor', 'vendorCode', 'code', 'email', 'who']) assert.match(((await svc.query({ [k]: 'VND002' }, ME)) as any).error, /your own orders/, k);
  assert.match(((await svc.query({}, 'ravi@thefabricrush.com')) as any).error, /not linked to a vendor/);
  assert.match(((await svc.query({})) as any).error, /Sign in again/);
  assert.match(((await svc.query({}, '   ')) as any).error, /Sign in again/);
  assert.equal('error' in ownOrders({ byEmail: {}, vendorMap: {}, orders: {} }, 'ravi@x.com'), true);
});

test('worked by hand: visible orders, tabs and counts', async () => {
  const { svc } = make();
  const bulk: any = await svc.query({ tab: 'bulk' }, ME);
  // hidden, cancelled and pending-approval orders are gone; A1 old copy lost to the newer "a1"
  assert.equal(bulk.visible, 3);                                                          // a1, a5 and a6 only
  assert.deepEqual(bulk.orders.map((o: any) => o.id), ['a1']);                            // a5 is custom work; the older duplicate a1b lost to a1
  assert.equal(bulk.orders[0].lines.open, 1);
  const done: any = await svc.query({ tab: 'done' }, ME);
  assert.equal(done.counts.done, 2);                                                      // line l2 (all in) and the cancelled l3
  const vsent: any = await svc.query({ tab: 'vsent' }, ME);
  assert.deepEqual(vsent.orders.map((o: any) => o.id), ['a5']);                           // sent by the printer, not yet received
  const shop: any = await svc.query({ tab: 'shop' }, ME);
  assert.equal(shop.orders.length, 0); assert.ok(shop.cust);
  assert.equal(shop.counts.histOrders, 1);
  const shopHist: any = await svc.query({ tab: 'shop', shopHist: true }, ME);
  assert.deepEqual(shopHist.orders.map((o: any) => o.id), ['a6']);                        // received in full: history
  const hist: any = await svc.query({ tab: 'hist' }, ME);
  assert.equal(hist.kpi.deliveries, 2);
  assert.equal(hist.hist.length, 2);
});

test('bad questions refused in words; junk registers and failed reads never throw', async () => {
  for (const x of [[], 'x', { tab: 'late' }, { shopHist: 'yes' }, { type: 'both' }, { from: '1/1/2026' }, { limit: 0 }, { limit: MAX_LIMIT + 1 }, { q: 'x'.repeat(201) }]) assert.ok('error' in checkPortalQuery(x), JSON.stringify(x));
  assert.ok('q' in checkPortalQuery({}) && 'q' in checkPortalQuery(null));
  for (const regs of [{}, { pt_vendorOrders: 'x', pt_vendorByEmail: { 'alpha@v,com': { code: 'VND001' } } }, { pt_vendorOrders: { VND001: { x: null, y: { lines: 5 }, z: { lines: [null, 1] } } }, pt_vendorByEmail: { 'alpha@v,com': { code: 'VND001' } } }]) {
    assert.equal(typeof ((await make({ regs }).svc.query({}, ME)) as any).ok, 'boolean');
  }
  assert.match(((await make({ failed: ['pt_vendorOrders'] }).svc.query({}, ME)) as any).error, /pt_vendorOrders/);
  const prototypeCode = make({ regs: { pt_vendorByEmail: { 'alpha@v,com': { code: 'constructor' } }, pt_vendorOrders: {} } });
  assert.equal(((await prototypeCode.svc.query({}, ME)) as any).orders.length, 0);
});

/* ---- against the page ---- */
const skip = !havePage('dbread', 'gates', 'vo', 'accept', 'place', 'change', 'portal', 'day') && 'page source not beside the backend';
function pageFns() {
  return pageContext(PREAMBLE + `const FLOW_RUF = '~ruffle';`,
    extract('dbread', ['ptList', 'ptDtMs', 'ptCi']), extract('gates', ['obUC']),
    extract('place', ['voKind', 'voServiceOf', 'voIsPrinting', 'voCatOf']),
    extract('accept', ['vlOk', 'vlNo', 'vlQtyOf']),
    extract('change', ['voLineMatches']),
    extract('day', ['voDayOf', 'voDayKey']),
    extract('vo', ['voMasterRow', 'voName', 'voLines', 'voRunning', 'voDels', 'voDone', 'voParts']),
    'const fabKey = v => String(v || \'\').trim().toUpperCase();',
    extract('portal', ['vpHistRows', 'vpIsShop', 'vpIsPpcShop', 'vpIsCustom', 'vpLineIsDone', 'vpFullOf', 'vpPendingRecv', 'vpLineIsVs', 'vpStillToSend', 'vpLineIsOpen', 'vpPartOk', 'vpPortalRows', 'vpQty', 'vpDone',
      'voWhenMs', 'vpVisible', 'vpOrderIso', 'vpLineOn', 'vpLineHay', 'vpForOrders', 'VP_QX', 'vpQOk', 'vpOrderMatches', 'VP_RECV_CNT', 'vpRecvKey', 'vpRecvCnt', 'vpRecvOf', 'vpRecvAll',
      'vpLineIsHist', 'vpVsKey', 'vpVsAll', 'vpVsOf', 'vpVsRound', 'vpVsCounts', 'vpVsWaits', 'vpVsSum', 'vpVsWait', 'vpVsApproved', 'vpOrdOf', 'vpRejAll', 'vpRejOf', 'vpRejSum', 'vpSentKept']));
}
const BODY = `
  VP.rows = []; VP.tab = 'bulk'; VP.dueOnly = '';
  const code = D.code;
  VP.rows = vpPortalRows(ptList(D.v[code]).map(o => Object.assign({ vendorCode: code }, o)));
  const f = D.f, vis = vpVisible(VP.rows);
  const out = { ids: vis.map(o => o.id), matched: vis.filter(o => vpOrderMatches(o, f)).map(o => o.id), hist: vpHistRows(), lines: [] };
  vis.forEach(o => voLines(o).forEach(l => { if (!l) return; const r = {};
    r.done = vpLineIsDone(o, l); r.vs = vpLineIsVs(o, l); r.hist = vpLineIsHist(o, l);
    r.recv = vpRecvOf(l, o).qty; r.kept = vpSentKept(o, l); r.ord = vpOrdOf(o, l); r.q = vpQOk(o, l, f, true);
    r.part = {}; ['', 'open', 'done', 'vsent', 'hist'].forEach(p => { VP_PART = p; r.part[p] = vpPartOk(o, l); });
    out.lines.push(r); }));
  return out;`;

function compare(g: any, code: string, f: any, label: string) {
  const page = run(pageFns(), { v: g.vendorOrders, code, f }, BODY);
  const view = buildPortalView({ pt_vendorOrders: g.vendorOrders, pt_vendorByEmail: {}, pt_vendorMap: {} });
  const rows = vpPortalRows(ptList(view.orders[code]).map(o => Object.assign({ vendorCode: code }, o)));
  const vis = vpVisible(rows), flt = { status: '', type: '', q: '', from: '', to: '', at: '', sub: '', col: '', sz: '', pri: '', ...f };
  assert.deepEqual(vis.map(o => o.id), page.ids, 'visible ' + label);
  assert.deepEqual(vis.filter(o => vpOrderMatches(o, flt)).map(o => o.id), page.matched, 'matched ' + label);
  assert.deepEqual(plain(vpHistRows(rows)), page.hist, 'ledger ' + label);
  const hitsOf = searchHits(flt.q), mine: any[] = [];
  vis.forEach(o => voLines(o).forEach(l => { if (!l) return;
    const part: any = {}; (['', 'open', 'done', 'vsent', 'hist'] as Part[]).forEach(p => { part[p] = vpPartOk(p, o, l); });
    mine.push({ done: vpLineIsDone(o, l), vs: vpLineIsVs(o, l), hist: vpLineIsHist(o, l), recv: vpRecvOf(l, o).qty, kept: vpSentKept(o, l), ord: vpOrdOf(o, l), q: vpQOk(o, l, flt.q, hitsOf), part }); }));
  assert.deepEqual(plain(mine), page.lines, 'lines ' + label);
  return { page, vis };
}

test('equals the page on the hand-made registers', { skip }, () => {
  const R = REGS();
  const { page } = compare({ vendorOrders: R.pt_vendorOrders }, 'VND001', {}, 'hand');
  assert.equal(page.ids.length, 3);
  assert.equal(page.lines.filter((l: any) => l.hist).length, 1);
});

test('equals the page on many random vendors: visibility, tabs, received / sent / ordered, filters, search, ledger', { skip }, () => {
  let done = 0, vs = 0, hist = 0, custom = 0, kept = 0, recv = 0, matched = 0, ledger = 0;
  for (let seed = 1; seed <= 45; seed++) {
    const r = rng(seed * 6007), g = genRegisters(r, 14);
    const f = { status: r.pick(['', '', 'Placed', 'Received']), type: r.pick(['', '', 'cut', 'running']), q: r.pick(['', '', 's1', 'red', 'amz-17102026-02', 'rush']), from: r.pick(['', '', '2026-12-01']),
      to: r.pick(['', '', '2026-12-31']), at: r.pick(['', '', 'tablecloth']), sub: r.pick(['', '', 'plain']), col: r.pick(['', '', 'RED']), sz: r.pick(['', '', '60x90']), pri: r.pick(['', '', 'P1']) };
    for (const code of ['VND001', 'VND002', 'VND003']) {
      const { page, vis } = compare(g, code, f, `seed ${seed} ${code}`);
      for (const l of page.lines) { if (l.done) done++; if (l.vs) vs++; if (l.hist) hist++; if (l.kept > 0) kept++; if (l.recv > 0) recv++; }
      custom += vis.filter(vpIsCustom).length; matched += page.matched.length; ledger += page.hist.length;
    }
  }
  assert.ok(done > 20 && vs >= 1 && kept >= 1 && recv > 20 && custom > 3 && matched > 20 && ledger > 10, `random data must reach the cases (${done} done, ${vs} vsent, ${hist} hist, ${kept} kept, ${recv} recv, ${custom} custom, ${matched} matched, ${ledger} ledger)`);
});

test('the strip counts add up: the tab counts and strip agree with the lines', () => {
  const R = REGS(), view = buildPortalView({ pt_vendorOrders: R.pt_vendorOrders, pt_vendorByEmail: R.pt_vendorByEmail, pt_vendorMap: R.pt_vendorMap });
  const own: any = ownOrders(view, ME);
  const q = { tab: 'bulk', shopHist: false, status: '', type: '', q: '', from: '', to: '', at: '', sub: '', col: '', sz: '', pri: '', offset: 0, limit: 50 } as any;
  const a: any = buildPortal(own.rows, q, TODAY);
  const lines = vpVisible(own.rows).flatMap(o => voLines(o).map(l => ({ o, l })));
  assert.equal(a.counts.done, lines.filter(x => x.l && vpLineIsDone(x.o, x.l)).length);
  assert.equal(a.counts.vsent, lines.filter(x => x.l && vpLineIsVs(x.o, x.l)).length);
  assert.equal(a.strip.of, a.orders.length);
  assert.equal(a.strip.open + a.strip.done, a.strip.of);
});
