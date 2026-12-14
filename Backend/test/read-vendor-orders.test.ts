import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VendorOrdersService, vendorOrdersPaths, checkVendorOrdersQuery, buildVendorOrders, buildVendorOrdersView, MAX_LIMIT } from '../src/erp/reads/vendor-orders.ts';
import { voSummary, voDueOf, voDueTone, voSortMs, voOrderPri, voIsStanding, voQty, voDone, voStale, voGap, voSlip, voMoves, voLines, VendorNames, flattenVendorOrders,
  vendorOfEmail, mustBeFinite, todayIst } from '../src/erp/rules-biz/vendor-orders.ts';
import { FreshRegs } from '../src/erp/reads/vendor-read-kit.ts';
import { havePage, extract, pageContext, run, plain, rng, genRegisters, fakeCache, PREAMBLE, TODAY } from './support-vendor-page.ts';

const NOW = new Date('2026-12-15T06:00:00Z').getTime();   // 15 Dec 2026, 11:30 in India
const REGS = (): any => ({
  pt_vendorOrders: {
    VND001: {
      oA: { id: 'oA', orderNo: 'A1', orderType: 'cut', status: 'In Production', orderDate: '10/12/2026', notes: 'rush', lines: [
        { sku: 'S1', color: 'Red', qty: 100, deliveryDate: '2026-12-10', vendorDate: '2026-12-12', deliveries: [{ qty: 30, ok: { qty: 28 } }, { qty: 20 }] },
        { sku: 'S2', qty: 50, vendorQty: 50 },
        { sku: 'S3', qty: 10, cancelled: true },
        { sku: 'S4', qty: 40, deliveries: [{ qty: 5, no: { by: 'x' } }] },
      ] },
      oC: { id: 'oC', orderNo: 'A2', status: 'Placed', orderDate: '11/12/2026', lines: [{ sku: 'S9', qty: 10, forOrders: [{ orderNo: 'AMZ-1' }] }] },
    },
    VND002: { oB: { id: 'oB', orderNo: 'B1', orderType: 'running', status: 'Cancelled', lines: [{ fabricType: 'Cambric', meters: 120 }] },
      oD: { id: 'oD', orderNo: 'B2', orderType: 'running', status: 'Received', orderDate: '01/12/2026', lines: [{ fabricType: 'Cambric', meters: 120, deliveries: [{ qty: 120 }] }] } },
    VND404: { oE: { id: 'oE', orderNo: 'E1', status: 'Placed', orderDate: '12/12/2026', lines: [{ sku: 'S1', qty: 5 }] } },
  },
  pt_vendorMap: { VND001: { name: 'Alpha Old', email: 'alpha@v.com' } },
  pt_masters: { vendor: { a: { code: 'VND001', desc: 'Alpha Prints', category: 'Printer' }, b: { code: 'VND002', name: 'Beta' } } },
  pt_vendorByEmail: { 'alpha@v,com': { code: 'VND001', name: 'Alpha' } },
});
const make = (o: { regs?: any; failed?: string[]; t?: () => number; access?: any } = {}) => {
  const cache = fakeCache(o.regs ?? REGS(), { failed: o.failed });
  return { cache, svc: new VendorOrdersService({ cache, now: o.t || (() => NOW), ...(o.access ? { access: o.access } : {}) }) };
};
const STAFF = 'ravi@thefabricrush.com';

test('paths: the registers this read needs, no duplicates', () => {
  for (const p of ['pt_vendorOrders', 'pt_vendorMap', 'pt_masters', 'pt_vendorByEmail']) assert.ok(vendorOrdersPaths.includes(p), p);
  assert.equal(new Set(vendorOrdersPaths).size, vendorOrdersPaths.length);
});

test('one order, worked by hand: ordered, delivered (accepted beats claimed, never-arrived counts nothing), owed, late, no date, %', () => {
  const o = flattenVendorOrders(REGS().pt_vendorOrders).find(x => x.id === 'oA')!;
  assert.deepEqual(voSummary(o, TODAY), { lines: 4, live: 3, cancelled: 1, cancelledQty: 10, ordered: 190, done: 98, owed: 92, stale: 0, unpromised: 1, late: 1, slipped: 0, pct: 52 });
  const d = voDueOf(o, voLines(o)[0]!, TODAY)!;
  assert.deepEqual([d.st, d.days, d.left, d.due], ['late', 3, 52, '2026-12-12']);
  assert.equal(voDueOf(o, voLines(o)[1]!, TODAY), null);            // nothing left
  assert.equal(voDueOf(o, voLines(o)[2]!, TODAY), null);            // cancelled
  assert.equal(voDueOf(o, voLines(o)[3]!, TODAY)!.st, '');          // owed but no date
});

test('service: the whole answer for the hand-made registers (cancelled orders are left out unless asked for)', async () => {
  const a: any = await make().svc.query({}, STAFF);
  assert.equal(a.ok, true);
  assert.equal(a.all, 5);
  assert.deepEqual(a.rows.map((r: any) => r.orderNo), ['E1', 'A2', 'A1', 'B2']);           // newest raised first; cancelled B1 hidden
  const A1 = a.rows.find((r: any) => r.orderNo === 'A1');
  assert.equal(A1.vendorName, 'Alpha Prints'); assert.equal(A1.known, true); assert.equal(A1.pill, 'low'); assert.equal(A1.unit, 'pcs');
  assert.equal(A1.summary.owed, 92);
  const E1 = a.rows.find((r: any) => r.orderNo === 'E1');
  assert.equal(E1.vendorName, 'VND404'); assert.equal(E1.known, false);
  assert.deepEqual(a.totals.unknownCodes, ['VND404']);
  assert.deepEqual([a.totals.pcs.ordered, a.totals.pcs.delivered, a.totals.pcs.owed], [190 + 10 + 5, 98, 92 + 10 + 5]);
  assert.deepEqual([a.totals.m.ordered, a.totals.m.delivered, a.totals.m.owed], [120, 120, 0]);
  assert.equal(a.totals.lines, 4 + 1 + 1 + 1);
  assert.deepEqual(a.vendors.map((v: any) => v.code), ['VND001', 'VND002', 'VND404']);
  assert.ok(a.statuses.includes('Cancelled'));
  const c: any = await make().svc.query({ status: 'Cancelled' }, STAFF);
  assert.deepEqual(c.rows.map((r: any) => r.orderNo), ['B1']);
  assert.equal(c.rows[0].summary.owed, 0);                                                  // a cancelled order owes nothing
});

test('service: vendor, type and search filters; paging', async () => {
  const { svc } = make();
  assert.deepEqual(((await svc.query({ vendor: 'VND001' }, STAFF)) as any).rows.map((r: any) => r.orderNo), ['A2', 'A1']);
  assert.deepEqual(((await svc.query({ type: 'running' }, STAFF)) as any).rows.map((r: any) => r.orderNo), ['B2']);
  assert.deepEqual(((await svc.query({ q: 'AMZ-1' }, STAFF)) as any).rows.map((r: any) => r.orderNo), ['A2']);        // a line's forOrders
  assert.deepEqual(((await svc.query({ q: ' ALPHA PRINTS ' }, STAFF)) as any).rows.map((r: any) => r.orderNo), ['A2', 'A1']);   // the vendor's name
  assert.deepEqual(((await svc.query({ q: 'rush' }, STAFF)) as any).rows.map((r: any) => r.orderNo), ['A1']);
  const p: any = await svc.query({ limit: 2, offset: 1 }, STAFF);
  assert.deepEqual([p.total, p.offset, p.rows.map((r: any) => r.orderNo)], [4, 1, ['A2', 'A1']]);
});

test('service: a vendor, an unknown person and a refused person get nothing', async () => {
  const { svc } = make();
  for (const who of ['alpha@v.com', 'ALPHA@V.COM']) assert.match(((await svc.query({}, who)) as any).error, /for the office/);
  assert.match(((await svc.query({})) as any).error, /Sign in again/);
  assert.match(((await svc.query({}, '  ')) as any).error, /Sign in again/);
  const denied = make({ access: async () => ({ ok: false, why: 'No vord screen for you.' }) });
  assert.equal(((await denied.svc.query({}, STAFF)) as any).error, 'No vord screen for you.');
  const boom = make({ access: async () => { throw new Error('x'); } });
  assert.match(((await boom.svc.query({}, STAFF)) as any).error, /could not be checked/);
});

test('checkVendorOrdersQuery: refuses what it cannot use, in plain words', () => {
  assert.ok('q' in checkVendorOrdersQuery({}) && 'q' in checkVendorOrdersQuery(null));
  for (const x of [[], 'x', { type: 'both' }, { limit: 0 }, { limit: MAX_LIMIT + 1 }, { offset: -1 }, { offset: 1.5 }, { q: 'x'.repeat(201) }, { vendor: {} }]) assert.ok('error' in checkVendorOrdersQuery(x), JSON.stringify(x));
});

test('service: registers not read -> a plain refusal, never an old copy; refreshed only after 30 s', async () => {
  let t = NOW;
  const { svc, cache } = make({ t: () => t });
  await svc.query({}, STAFF); await svc.query({}, STAFF);
  assert.equal(cache.calls, 1);
  t += 31_000; await svc.query({}, STAFF);
  assert.equal(cache.calls, 2);
  cache.failed = ['pt_vendorOrders']; t += 31_000;
  const a: any = await svc.query({}, STAFF);
  assert.equal(a.ok, false); assert.match(a.error, /pt_vendorOrders/);
  const half = make({ failed: [] }); (half.cache as any).complete = false;
  assert.match(((await half.svc.query({}, STAFF)) as any).error, /incomplete/);
});

test('service: junk in the registers never throws', async () => {
  for (const regs of [{}, { pt_vendorOrders: 'x' }, { pt_vendorOrders: { A: 5, B: { o: null, p: { lines: 7 }, q: { lines: [null, 3, 'x'] } } }, pt_masters: 5, pt_vendorMap: [] }]) {
    const a: any = await make({ regs }).svc.query({}, STAFF);
    assert.equal(typeof a.ok, 'boolean');
  }
});

test('a broken figure refuses the whole answer; FreshRegs shares one refresh', async () => {
  assert.throws(() => mustBeFinite('x', 1, NaN), /not a number/);
  assert.throws(() => mustBeFinite('x', '1' as any), /not a number/);
  const cache = fakeCache({}); let n = 0;
  const f = new FreshRegs({ cache, now: () => NOW }, () => ++n);
  await Promise.all([f.current(), f.current(), f.current()]);
  assert.equal(cache.calls, 1);
  assert.equal(todayIst(Date.UTC(2026, 11, 14, 19, 0)), '2026-12-15');
});

test('vendorOfEmail: the vendor comes from the register, by email then cellphone; nothing else', () => {
  const by = { 'a@v,com': { code: 'V1', name: 'A' } }, map = { V2: { name: 'Two', email: 'two@v.com' }, V3: { name: 'Three', phone: '+91 98765-43210' } };
  assert.deepEqual(vendorOfEmail(' A@V.com ', by, map), { code: 'V1', name: 'A' });
  assert.deepEqual(vendorOfEmail('two@v.com', by, map), { code: 'V2', name: 'Two' });
  assert.deepEqual(vendorOfEmail('9876543210@vendors-tfr.app', by, map), { code: 'V3', name: 'Three' });
  for (const x of [null, '', 'nobody@v.com', 'x', 5, '12345@vendors-tfr.app']) assert.equal(vendorOfEmail(x, by, map), null, String(x));
  assert.equal(vendorOfEmail('a@v.com', null, null), null);
});

/* ---- against the page's own functions, run as written ---- */
function pageFns() {
  const chunks = [
    extract('dbread', ['ptList', 'ptDtMs']), extract('gates', ['obUC']),
    extract('place', ['voKind', 'voServiceOf', 'voIsPrinting', 'voCatOf']),
    extract('accept', ['vlOk', 'vlNo', 'vlQtyOf', 'voIsStanding', 'voSortMs']),
    extract('change', ['voOrderPri']),
    extract('vo', ['voMasterRow', 'voName', 'voKnown', 'voLines', 'voRunning', 'voUnit', 'voQty', 'voDels', 'voDone', 'voWant', 'voProm', 'voPromFirst', 'voDue', 'voDays',
      'voGap', 'voSlip', 'voMoves', 'voLateBy', 'VO_SOON', 'VO_DUE_CTX', 'voFlowCtx', 'voParts', 'voDueOf', 'voDueTone', 'voStale', 'voSummary']),
  ];
  return pageContext(PREAMBLE, ...chunks);
}
const PAGE_BODY = `
  VO.map = D.map; PTG.masters = D.masters;
  const rows = []; Object.entries(D.v || {}).forEach(([code, orders]) => Object.values(orders || {}).forEach(o => { if (o) rows.push(Object.assign({ vendorCode: code }, o)); }));
  return rows.map(o => ({ s: voSummary(o), name: voName(o.vendorCode), known: voKnown(o.vendorCode), sort: voSortMs(o), pri: voOrderPri(o), standing: voIsStanding(o),
    lines: voLines(o).map(l => { const x = voDueOf(o, l); return { due: x, tone: voDueTone(x), gap: voGap(l), slip: voSlip(l), moves: voMoves(l), qty: voQty(o, l), done: voDone(l), stale: voStale(l) }; }) }));`;
function mine(regs: any) {
  const names = new VendorNames(regs.masters, regs.vendorMap);
  return flattenVendorOrders(regs.vendorOrders).map(o => ({ s: voSummary(o, TODAY), name: names.name(o.vendorCode), known: names.known(o.vendorCode), sort: voSortMs(o), pri: voOrderPri(o), standing: voIsStanding(o),
    lines: voLines(o).map(l => { const x = voDueOf(o, l, TODAY); return { due: x, tone: voDueTone(x, TODAY), gap: voGap(l), slip: voSlip(l), moves: voMoves(l), qty: voQty(o, l), done: voDone(l), stale: voStale(l) }; }) }));
}
const skip = !havePage('dbread', 'gates', 'vo', 'accept', 'place', 'change') && 'page source not beside the backend';

test('equals the page\'s voSummary / voDueOf / voDone / voName / voSortMs on the hand-made registers', { skip }, () => {
  const regs = { vendorOrders: REGS().pt_vendorOrders, masters: REGS().pt_masters, vendorMap: REGS().pt_vendorMap };
  const page = run(pageFns(), { v: regs.vendorOrders, masters: regs.masters, map: regs.vendorMap }, PAGE_BODY);
  assert.deepEqual(plain(mine(regs)), page);
  assert.ok(page.length >= 5);
});

test('equals the page on many random registers (odd shapes: strings for numbers, object lists, flow progress, bad dates)', { skip }, () => {
  let late = 0, wait = 0, soon = 0, tones = 0;
  for (let seed = 1; seed <= 45; seed++) {
    const r = rng(seed * 7919), g = genRegisters(r, 10);
    const page = run(pageFns(), { v: g.vendorOrders, masters: g.masters, map: g.vendorMap }, PAGE_BODY);
    assert.deepEqual(plain(mine(g)), page, 'seed ' + seed);
    for (const o of page) for (const l of o.lines) { if (l.due?.st === 'late') late++; if (l.due?.st === 'wait') wait++; if (l.due?.st === 'soon') soon++; if (l.tone) tones++; }
  }
  assert.ok(late > 5 && wait > 0 && soon > 0 && tones > 5, `the random data must reach the interesting cases (late ${late}, wait ${wait}, soon ${soon}, tones ${tones})`);
});

test('the totals line equals the page\'s own sums (renderVo) on random registers', { skip }, () => {
  for (let seed = 100; seed < 125; seed++) {
    const g = genRegisters(rng(seed * 31), 12);
    const body = PAGE_BODY.replace(/return rows\.map[\s\S]*$/, `
      const shown = rows.filter(o => o.status !== 'Cancelled').map(o => ({ o, s: voSummary(o) }));
      const tot = run => shown.filter(({ o }) => voRunning(o) === run).reduce((a, { s }) => ({ o: a.o + s.ordered, d: a.d + s.done, w: a.w + s.owed }), { o: 0, d: 0, w: 0 });
      return { pcs: tot(false), m: tot(true), stale: shown.reduce((n, { s }) => n + s.stale, 0), lines: shown.reduce((n, x) => n + x.s.lines, 0),
        unknown: [...new Set(shown.map(x => x.o.vendorCode).filter(c => !voKnown(c)))] };`);
    const page = run(pageFns(), { v: g.vendorOrders, masters: g.masters, map: g.vendorMap }, body);
    const a = buildVendorOrders(buildVendorOrdersView({ pt_vendorOrders: g.vendorOrders, pt_masters: g.masters, pt_vendorMap: g.vendorMap }),
      { vendor: '', status: '', type: '', q: '', offset: 0, limit: 10 }, TODAY);
    assert.deepEqual(plain({ pcs: { o: a.totals.pcs.ordered, d: a.totals.pcs.delivered, w: a.totals.pcs.owed }, m: { o: a.totals.m.ordered, d: a.totals.m.delivered, w: a.totals.m.owed },
      stale: a.totals.stale, lines: a.totals.lines, unknown: a.totals.unknownCodes }), page, 'seed ' + seed);
  }
});
