import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VendorDeliveriesService, vendorDeliveriesPaths, checkVdQuery, buildVd, buildVdView, MAX_LIMIT } from '../src/erp/reads/vendor-deliveries.ts';
import { voDayOf, voDayKey, voSizeSqm, fabWidthMap, voFabWidthM } from '../src/erp/rules-biz/vendor-deliveries.ts';
import { havePage, extract, pageContext, run, plain, rng, genRegisters, fakeCache, PREAMBLE } from './support-vendor-page.ts';

const NOW = new Date('2026-12-15T06:00:00Z').getTime();
const STAFF = 'ravi@thefabricrush.com';
const REGS = (): any => ({
  pt_vendorOrders: {
    VND001: {
      oA: { id: 'oA', orderNo: 'A1', orderType: 'cut', status: 'In Production', lines: [
        { sku: 'S1', color: 'Red', size: '60x90', articleType: 'Tablecloth', qty: 100, deliveries: [
          { qty: 30, date: '10/12/2026', at: '2026-12-10T10:00:00Z', by: 'p@v.com', ok: { qty: 28, rej: 2, by: 'x', at: '2026-12-11T10:00:00Z' } },
          { qty: 20, date: '2026-12-12', at: '2026-12-12T09:00:00Z' },
          { qty: 5, date: '12/12/2026', at: '2026-12-12T08:00:00Z', no: { by: 'x', note: 'never came' } },
          { qty: 7, date: 'junk' }, { qty: 0, date: '10/12/2026' }] },
      ] },
    },
    VND002: { oB: { id: 'oB', orderNo: 'B1', orderType: 'running', status: 'Placed', lines: [{ fabricType: 'Sheeting 62', color: 'Green', meters: 120, deliveries: [{ qty: 50, date: '11/12/2026', ok: { qty: 50 } }] }] } },
  },
  pt_vendorMap: { VND001: { name: 'Alpha Old', email: 'alpha@v.com' } },
  pt_masters: { vendor: { a: { code: 'VND001', desc: 'Alpha Prints', category: 'Printer' }, b: { code: 'VND002', name: 'Beta', category: 'Printer' } }, fabricType: {} },
  pt_masterDB: { m1: { sku: 'S1', articleType: 'Tablecloth', size: '60x90' } },
  pt_vendorByEmail: { 'alpha@v,com': { code: 'VND001', name: 'Alpha' } },
});
const make = (o: { regs?: any; failed?: string[]; t?: () => number } = {}) => {
  const cache = fakeCache(o.regs ?? REGS(), { failed: o.failed });
  return { cache, svc: new VendorDeliveriesService({ cache, now: o.t || (() => NOW) }) };
};

test('paths: no duplicates, includes the master database and the vendor register', () => {
  for (const p of ['pt_vendorOrders', 'pt_vendorMap', 'pt_masters', 'pt_masterDB', 'pt_vendorByEmail']) assert.ok(vendorDeliveriesPaths.includes(p), p);
  assert.equal(new Set(vendorDeliveriesPaths).size, vendorDeliveriesPaths.length);
});

test('day helpers: day-first dates, ISO, junk', () => {
  assert.equal(voDayKey('10/12/2026'), '20261210');
  assert.equal(voDayKey('x'), '');
  assert.equal(typeof voDayOf('2026-12-12'), 'string');
  assert.equal(voSizeSqm({ articleType: 'Tablecloth', size: '60x90' }), 60 * 90 * 0.00064516);
  assert.equal(voSizeSqm({ articleType: 'Cushion', size: '60x90' }), null);
  assert.equal(voFabWidthM({ fab: fabWidthMap({ fabricType: { x: { desc: 'Cambric', widthIn: '58' } } }), mdbOf: () => undefined }, 'cambric'), 58 * 0.0254);
});

test('worked by hand: tiles, days, rows', async () => {
  const a: any = await make().svc.query({}, STAFF);
  assert.equal(a.ok, true);
  assert.equal(a.all, 5);                                   // the zero-quantity delivery is not a delivery
  assert.deepEqual([a.tiles.deliveries, a.tiles.printers, a.tiles.orders, a.tiles.waiting, a.tiles.never, a.tiles.pcs, a.tiles.m, a.tiles.returned, a.tiles.undated],
    [5, 2, 2, 2, 1, 62, 50, 2, 1]);
  assert.equal(a.tiles.waitingAll, 3);
  const states = Object.fromEntries(a.rows.map((r: any) => [r.key + '|' + r.qty, r.state]));
  assert.ok(Object.values(states).includes('never') && Object.values(states).includes('accepted') && Object.values(states).includes('waiting'));
  assert.equal(a.rows[0].day, '');                           // an unreadable date comes first, as on the page
  const acc = a.rows.find((r: any) => r.state === 'accepted' && r.qty === 30);
  assert.equal(acc.shortBy, 0); assert.equal(acc.accepted.returned, 2); assert.equal(acc.vendor, 'Alpha Prints');
  assert.deepEqual(a.vendors.map((v: any) => v.code), ['VND001', 'VND002']);
});

test('filters: vendor, type, state, date window (undated rows drop out), search, paging', async () => {
  const { svc } = make();
  const q = async (x: any) => ((await svc.query(x, STAFF)) as any);
  assert.equal((await q({ vendor: 'VND002' })).total, 1);
  assert.equal((await q({ type: 'running' })).total, 1);
  assert.equal((await q({ state: 'never' })).total, 1);
  assert.equal((await q({ state: 'pending' })).total, 2);   // never-arrived is not "waiting"
  assert.equal((await q({ from: '2026-12-11', to: '2026-12-12' })).rows.some((r: any) => r.day === ''), false);
  assert.equal((await q({ q: 'beta' })).total, 1);
  const p = await q({ limit: 2, offset: 1 });
  assert.deepEqual([p.total, p.rows.length, p.offset], [5, 2, 1]);
});

test('vendor refused; bad question refused; junk and failed registers never throw', async () => {
  const { svc } = make();
  assert.match(((await svc.query({}, 'alpha@v.com')) as any).error, /for the office/);
  assert.match(((await svc.query({})) as any).error, /Sign in again/);
  for (const x of [[], 'x', { type: 'x' }, { state: 'late' }, { from: '12/12/2026' }, { limit: MAX_LIMIT + 1 }, { offset: -3 }]) assert.ok('error' in checkVdQuery(x), JSON.stringify(x));
  for (const regs of [{}, { pt_vendorOrders: { A: { o: { lines: [{ deliveries: 'x' }, { deliveries: [null, 5, { qty: 'a' }] }] } } }, pt_masters: 7, pt_masterDB: 'x' }]) {
    assert.equal(typeof ((await make({ regs }).svc.query({}, STAFF)) as any).ok, 'boolean');
  }
  assert.match(((await make({ failed: ['pt_masterDB'] }).svc.query({}, STAFF)) as any).error, /pt_masterDB/);
});

/* ---- against the page ---- */
const skip = !havePage('dbread', 'gates', 'lookups', 'vo', 'accept', 'place', 'day') && 'page source not beside the backend';
function pageFns() {
  return pageContext(PREAMBLE,
    extract('dbread', ['ptList', 'ptDtMs']), extract('gates', ['obUC']), extract('lookups', ['MDB_IX', 'mdbIndex', 'mdbOf']),
    extract('place', ['voKind', 'voServiceOf', 'voIsPrinting', 'voCatOf']),
    extract('accept', ['vlOk', 'vlNo', 'vlOver', 'vlInHand', 'vlogApply']),
    extract('vo', ['voMasterRow', 'voName', 'voLines', 'voRunning', 'voDels']),
    extract('day', ['voDayOf', 'voDayKey', 'FABW_IX', 'fabWidthMap', 'fabWidthIn', 'voFabWidthM', 'voSqm', 'voSizeSqm', 'voLogRows']));
}
const BODY = `
  VO.map = D.map; PTG.masters = D.masters; PTG.mdb = ptList(D.mdb); const F = D.f;
  VO.rows = []; Object.entries(D.v || {}).forEach(([code, orders]) => Object.values(orders || {}).forEach(o => { if (o) VO.rows.push(Object.assign({ vendorCode: code }, o)); }));
  const all = voLogRows(), rows = vlogApply(all, F);
  const by = new Map(); rows.forEach(r => { const k = r.key || 'zzz'; if (!by.has(k)) by.set(k, []); by.get(k).push(r); });
  const days = [...by.keys()].sort().reverse();
  const sqm = r => { const v = voSqm(r, vlInHand(r)); return v == null ? null : v; };
  const sum = (l, run) => l.filter(r => r.run === run).reduce((n, r) => n + r.qty, 0);
  const vals = rows.map(sqm);
  const order = []; days.forEach(k => by.get(k).slice().sort((a, b) => String(a.at || '').localeCompare(String(b.at || ''))).forEach(r => order.push(r)));
  return { all: all.length, days, keys: order.map(r => r.key2), sqm: order.map(r => { const v = sqm(r); return v == null ? null : Math.round(v * 100) / 100; }),
    printing: order.map(r => r.printing), what: order.map(r => r.what), vendor: order.map(r => r.vendor),
    tiles: { deliveries: rows.length, printers: new Set(rows.map(r => r.vendorCode)).size, orders: new Set(rows.map(r => r.orderNo)).size,
      waiting: rows.filter(r => !r.ok && !(r.del && r.del.no)).length, never: rows.filter(r => r.del && r.del.no && !r.ok).length, pcs: sum(rows, false), m: sum(rows, true),
      returned: rows.reduce((n, r) => n + (r.ok ? (parseFloat(r.ok.rej) || 0) : 0), 0), overCount: rows.filter(r => vlOver(r.del) > 0).length,
      overQty: rows.reduce((n, r) => n + vlOver(r.del), 0), sqm: vals.filter(x => x != null).reduce((a, b) => a + b, 0), sqmUnknown: vals.filter(x => x == null).length,
      undated: rows.filter(r => !r.day).length, waitingAll: rows.filter(r => !r.ok).length } };`;

function compare(g: any, f: any, label: string) {
  const page = run(pageFns(), { v: g.vendorOrders, masters: g.masters, map: g.vendorMap, mdb: g.masterDB, f }, BODY);
  const a = buildVd(buildVdView({ pt_vendorOrders: g.vendorOrders, pt_masters: g.masters, pt_vendorMap: g.vendorMap, pt_masterDB: g.masterDB }), { ...f, offset: 0, limit: 5000 });
  assert.equal(a.all, page.all, label);
  assert.deepEqual(a.rows.map(r => r.key), page.keys, 'row order ' + label);
  assert.deepEqual(a.days.map(d => d.key === '' ? 'zzz' : d.key), page.days, 'days ' + label);
  assert.deepEqual(plain(a.rows.map(r => r.sqm)), page.sqm, 'sqm ' + label);
  assert.deepEqual(a.rows.map(r => r.printing), page.printing, 'printing ' + label);
  assert.deepEqual(a.rows.map(r => r.what), page.what, 'what ' + label);
  assert.deepEqual(a.rows.map(r => r.vendor), page.vendor, 'vendor ' + label);
  const t: any = plain(a.tiles); delete t.days;
  assert.deepEqual(t, page.tiles, 'tiles ' + label);
  return page;
}
const NOF = { vendor: '', type: '', from: '', to: '', state: '', q: '' };

test('equals the page on the hand-made registers', { skip }, () => {
  const R = REGS();
  const p = compare({ vendorOrders: R.pt_vendorOrders, masters: R.pt_masters, vendorMap: R.pt_vendorMap, masterDB: R.pt_masterDB }, NOF, 'hand');
  assert.equal(p.all, 5);
});

test('equals the page on many random registers and random filters', { skip }, () => {
  let withSqm = 0, unknown = 0, never = 0, undated = 0;
  for (let seed = 1; seed <= 45; seed++) {
    const r = rng(seed * 2741), g = genRegisters(r, 12);
    const f = { vendor: r.pick(['', '', 'VND001', 'VND002']), type: r.pick(['', '', 'cut', 'running']), from: r.pick(['', '', '2026-12-05', '2026-12-10']),
      to: r.pick(['', '', '2026-12-12', '2026-12-31']), state: r.pick(['', '', 'pending', 'accepted', 'short', 'returned', 'never']), q: r.pick(['', '', 's1', 'alpha', 'red', 'a@x.com']) };
    const p = compare(g, f, 'seed ' + seed);
    withSqm += p.sqm.filter((x: any) => x != null).length; unknown += p.tiles.sqmUnknown; never += p.tiles.never; undated += p.tiles.undated;
  }
  assert.ok(withSqm > 10 && unknown > 5 && never > 0 && undated > 0, `random data must reach the cases (${withSqm}, ${unknown}, ${never}, ${undated})`);
});
