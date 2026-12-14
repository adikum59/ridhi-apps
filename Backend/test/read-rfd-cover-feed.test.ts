import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { stockFromRegisters, linesFromRegisters, rfdCoverProviders, ptIsoDate, rfdFeedPaths } from '../src/erp/reads/rfd-cover-feed.ts';
import { buildRfdCover, checkQuery, RfdCoverService, rfdCoverPaths } from '../src/erp/reads/rfd-cover.ts';

/* ---------------- fixtures: the registers as the cache keeps them ---------------- */
const SHEET = 'Sheeting 72', GREIGE = 'Sheeting 80';
const gdRow = (id: string, o: object) => [id, { id, lot: 'L-' + id, ...o }] as const;
const desk = () => ({
  mst: [{ rfd: SHEET, greige: GREIGE, active: true }, { rfd: 'Old', greige: 'Old G', active: false }, { rfd: 'Cambric', greige: 'Cambric G' }, { rfd: '', greige: 'Blank G' }],
  fab: Object.fromEntries([
    gdRow('a1', { txnType: 'OPENING_RFD', fabricType: SHEET, qty: 1000, date: '01-10-2026' }),
    gdRow('a2', { txnType: 'OPENING_RFD', fabricType: 'sheeting 72 ', qty: 50, date: '15-10-2026' }),                // the newest opening wins
    gdRow('a3', { txnType: 'PURCHASE_RFD', fabricType: SHEET, qty: '200.5', date: '2026-10-20' }),
    gdRow('a4', { txnType: 'RECEIVE_RFD', fabricType: GREIGE, qty: 300, date: '2026-10-21' }),                      // typed under the greige name
    gdRow('a5', { txnType: 'ISSUE_TO_CUTTING', fabricType: SHEET, qty: 120, date: '2026-10-22' }),
    gdRow('a6', { txnType: 'DAMAGE', fabricType: SHEET, qty: 5, state: 'RFD', date: '2026-10-23' }),
    gdRow('a7', { txnType: 'DAMAGE', fabricType: GREIGE, qty: 7, state: 'GREIGE', date: '2026-10-23' }),            // greige damage: not RFD
    gdRow('a8', { txnType: 'RECEIVE_RFD', fabricType: SHEET, qty: 999, approval: { status: 'pending' }, date: '2026-10-24' }),   // waiting for approval
    gdRow('a9', { txnType: 'RECEIVE_GREIGE', fabricType: GREIGE, qty: 5000, date: '2026-10-01' }),
    gdRow('b1', { txnType: 'RECEIVE_RFD', fabricType: 'Cambric G', qty: 80.25, date: '2026-10-05' }),               // Cambric: never opened here
    gdRow('b2', { txnType: 'ISSUE_TO_CUTTING', fabricType: 'Cambric', qty: 30.1, date: '2026-10-06' }),
    gdRow('b3', { txnType: 'RECEIVE_RFD', fabricType: 'Voil 92', qty: 40, date: '2026-10-06' }),
    gdRow('b4', { txnType: 'ISSUE_TO_CUTTING', fabricType: 'Voil 92', qty: 90, date: '2026-10-07' }),               // more out than in: shelf 0
    gdRow('b5', { txnType: 'OPENING_RFD', fabricType: 'Rayon 44', qty: 10, date: '2026-09-30' }),
    gdRow('b6', { txnType: 'RECEIVE_RFD', fabricType: 'RAYON 44', qty: 25, date: '2026-10-09' }),
    gdRow('b7', { txnType: 'RECEIVE_RFD', fabricType: 'Blank G', qty: 11, date: '2026-10-09' }),                    // pair with a blank rfd: stays under its own name
    gdRow('b8', { txnType: 'DAMAGE', fabricType: 'Rayon 44', qty: 2, date: '2026-10-10' }),                          // no state: PRINTED, so taken as not-greige
  ]),
});
const ledger = () => ({
  l1: { txnType: 'OPENING_RFD', fabricType: SHEET, qty: 620, createdAt: '2026-09-22T05:00:00Z', date: '2026-09-22' },
  l2: { txnType: 'OPENING_RFD', fabricType: SHEET, qty: 5, createdAt: '2026-09-21T09:00:00Z', date: '2026-09-21' },    // earlier: the start day
  l3: { txnType: 'RECEIVE_RFD', fabricType: 'SHEETING 72', qty: '100', createdAt: '2026-10-05T10:00:00Z', date: '2026-10-05' },
  l4: { txnType: 'ISSUE_TO_CUTTING', fabricType: SHEET, state: 'RFD', qty: 40, createdAt: '2026-10-06T10:00:00Z' },
  l5: { txnType: 'ISSUE_TO_CUTTING', fabricType: SHEET, qty: 999, createdAt: '2026-10-06T10:00:00Z' },                     // PRINTED cloth: not RFD
  l6: { txnType: 'FOO_UNKNOWN', fabricType: SHEET, state: 'RFD', qty: 77, createdAt: '2026-10-06T10:00:00Z' },            // unknown type: moves nothing
  l7: { txnType: 'ADJUST', fabricType: SHEET, state: 'RFD', qty: -3, date: '08/10/2026, 11:30' },
  l8: { txnType: 'RECEIVE_RFD', fabricType: 'Voil 92', qty: 60, createdAt: '08/10/2026, 11:30', date: '2026-10-08' },
  l9: { txnType: 'OPENING_RFD', fabricType: 'Voil 92', qty: 15, createdAt: '2026-10-01', date: '2026-10-01' },            // opening, not on the desk
  m1: { txnType: 'RECEIVE_RFD', fabricType: 'Mill X', qty: 'abc', createdAt: '2026-10-08T10:00:00Z' },                   // qty not a number: 0
  m2: { txnType: 'RFD_TO_PRINTER', fabricType: 'Cambric', qty: 12, createdAt: '2026-10-09T10:00:00Z' },
});
const decisions = () => ({
  d1: { fabric: SHEET, sends: [{ at: '2026-11-05T08:00:00Z', qty: '30' }, { at: '2026-09-01T08:00:00Z', qty: 10 }, { at: '2026-11-06T08:00:00Z', qty: 0 }, null] },
  d2: { fabric: SHEET, unit: 'pcs', sends: [{ at: '2026-11-05T08:00:00Z', qty: 99 }] },
  d3: { fabric: ' Voil 92 ', sends: { s1: { at: '2026-10-20T10:00:00Z', qty: 4.5 }, s2: { at: '2026-09-25T10:00:00Z', qty: 8 } } },
  d4: { fabric: '', sends: [{ at: '2026-11-05T08:00:00Z', qty: 5 }] },
  d5: null,
});
const challans = () => ({
  c1: { no: 'C1', date: '2026-11-05', lines: [{ fabric: 'sheeting 72 ', metres: 120 }, { fabric: 'Voil 92', metres: 3 }] },
  c2: { no: 'C2', date: '2026-10-10', lines: [{ fabric: SHEET, metres: 11 }] },
  c3: { no: 'C3', date: '2026-10-30', cancelled: true, lines: [{ fabric: SHEET, metres: 500 }] },
  c4: { no: 'C4', date: '2026-10-18', lines: [{ fabric: 'Cambric', metres: 9.5 }, { fabric: 'Rayon 44', metres: 4 }] },
  c5: { no: 'C5', date: '2026-10-25', standing: true, moved: { m1: { fabric: SHEET, settles: { x: { how: 'store', as: 'rfd', metres: 6 } } } } },
});
const regs = (over: Record<string, unknown> = {}) => ({ pt_gdTest: desk(), pt_fabInvLedger: ledger(), pt_rfdDecisions: decisions(), pt_flowChallans: challans(), pt_flowDemand: {}, ...over });
const NAMES = [SHEET, 'SHEETING 72', GREIGE, 'Cambric', 'Cambric G', 'Voil 92', 'Rayon 44', 'Blank G', 'Mill X', 'Nothing Here', 'Old'];

/* ---------------- the page's own functions, run as written (skipped when the page source is not beside the backend) ---------------- */
const PAGE = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const FILES = ['core/database-read.js', 'production/whatsapp.js', 'inventory/fabric.js', 'vendors/rfd/rfd-stock-auto.js', 'vendors/rfd/ask-for-now.js',
  'vendors/greige/fabric-flow.js', 'flow/flow-demand.js', 'flow/flow-ppc.js', 'flow/greige-desk.js'];
const havePage = FILES.every(f => existsSync(join(PAGE, f)));
const west = new Date(2026, 5, 1).getTimezoneOffset() > 0;       // a computer west of Greenwich reads date-only text a day early: the page runs in India
const skipWhy = !havePage ? 'page source not beside the backend' : west ? 'this computer is west of UTC; the page runs in India time' : false;

const src = (f: string) => readFileSync(join(PAGE, f), 'utf8');
function fn(s: string, head: string): string {
  const i = s.indexOf(head); if (i < 0) throw new Error('page code moved: ' + head);
  let j = s.indexOf('{', i), depth = 0;
  for (; j < s.length; j++) { if (s[j] === '{') depth++; else if (s[j] === '}' && --depth === 0) return s.slice(i, j + 1); }
  throw new Error('page code: no end for ' + head);
}
const line = (s: string, head: string): string => { const i = s.indexOf(head); if (i < 0) throw new Error('page code moved: ' + head); const e = s.indexOf('\n', i); return s.slice(i, e < 0 ? s.length : e); };
const upto = (s: string, head: string, end: string): string => { const i = s.indexOf(head); if (i < 0) throw new Error('page code moved: ' + head); return s.slice(i, s.indexOf(end, i) + end.length); };

function pageSandbox(regsIn: Record<string, any>) {
  const gdSrc = src('flow/greige-desk.js'), fabSrc = src('inventory/fabric.js'), autoSrc = src('vendors/rfd/rfd-stock-auto.js'), dr = src('core/database-read.js');
  const dem = src('flow/flow-demand.js');
  /* the Greige Desk's own functions (inside GD) */
  const G: any = vm.createContext({ console });
  vm.runInContext([upto(gdSrc, 'var FAB_TXN_STATE = {', '};'), fn(gdSrc, 'function fabCounts(r)'), fn(gdSrc, 'function fabQty(r)'), fn(gdSrc, 'function fabState(r)'),
    fn(gdSrc, 'function fabRfdOfGreige(greige)'), fn(gdSrc, 'function fabLineOf(r)'), fn(gdSrc, 'function fabFlowRows(rows)'), fn(gdSrc, 'function fabLots(rows)'),
    fn(gdSrc, 'function gdRfdShelf(name)'), fn(gdSrc, 'function gdRfdOpened(name)'), fn(gdSrc, 'function gdFromStore(v)'),
    'function lmList(a) { return a.join(", "); } var FAB_SKIP = null; var DB = null; function fabRows() { return DB.fab; }'].join('\n'), G);
  G.__v = JSON.parse(JSON.stringify(regsIn.pt_gdTest));
  vm.runInContext('DB = gdFromStore(__v);', G);
  /* the page level */
  const P: any = vm.createContext({ console });
  vm.runInContext([fn(dr, 'function ptList(raw)'), fn(dr, 'function ptDtMs(s)'), upto(src('production/whatsapp.js'), 'const ptIsoDate = v => {', '\n};'),
    upto(fabSrc, 'const FAB_SIGN = {', '\n};'), upto(fabSrc, 'const FAB_TXN_STATE = {', '};'), line(fabSrc, 'const fabState = r'), line(fabSrc, 'const fabSign = tt'),
    line(fabSrc, 'const fabKnown = tt'), line(fabSrc, 'const fabQty = r'),
    line(autoSrc, 'const fabKey = v'), fn(autoSrc, 'function fabRfdStart(ledger)'), fn(autoSrc, 'function fabAutoRows(ledger, decisions)'),
    line(autoSrc, 'const fabAll = () =>'), line(autoSrc, 'const fabMove = r'), line(src('vendors/rfd/ask-for-now.js'), 'const rfdSends = d'),
    fn(src('vendors/greige/fabric-flow.js'), 'function fabStockOf(fabricType, state)'),
    line(src('flow/flow-ppc.js'), 'const flowR2 = n'), line(dem, 'const flowFabKey = n'), fn(dem, 'function flowGdState()'), fn(dem, 'function flowLedgerStart(name)'),
    fn(dem, 'function flowRfdChallanOut(name, fromDay)'), fn(dem, 'function flowRfdChallanMoves(name, fromDay)'), fn(dem, 'function flowRfdStock(name)'),
    fn(dem, 'function flowLedgerAfter(name, day)'), line(src('flow/flow-challan.js'), 'const flowChFromShelf = c'),
    'var FLOW_ON = true; var FAB = { rows: null }; var FAB_AUTO = { err: "", start: "" }; var RFD = { decisions: null }; var FLOW = { ch: null };'].join('\n'), P);
  P.__l = JSON.parse(JSON.stringify(regsIn.pt_fabInvLedger)); P.__d = JSON.parse(JSON.stringify(regsIn.pt_rfdDecisions)); P.__c = JSON.parse(JSON.stringify(regsIn.pt_flowChallans));
  vm.runInContext('FAB.rows = ptList(__l); RFD.decisions = __d; FLOW.ch = __c;', P);
  P.GD = {
    state: () => 'ok',
    rfdShelf: (n: string) => { G.__n = n; return vm.runInContext('gdRfdShelf(__n)', G); },
    rfdOpened: (n: string) => { G.__n = n; return vm.runInContext('gdRfdOpened(__n)', G); },
  };
  const call = (code: string, args: Record<string, unknown>) => { Object.assign(P, args); return vm.runInContext(code, P); };
  return {
    rfdStock: (name: string) => call('flowRfdStock(__n)', { __n: name }) as number,
    shelf: (name: string) => P.GD.rfdShelf(name) as number, opened: (name: string) => P.GD.rfdOpened(name) as string,
    ledgerRfd: (name: string) => call("fabStockOf(__n, 'RFD')", { __n: name }) as number,
    start: (name: string) => call('flowLedgerStart(__n)', { __n: name }) as string,
    after: (name: string, day: string) => call('flowLedgerAfter(__n, __day)', { __n: name, __day: day }) as number,
    iso: (v: unknown) => call('ptIsoDate(__v)', { __v: v }) as string,
  };
}

const look = <T,>(m: Record<string, T> | undefined, name: string): T | undefined => { if (!m) return undefined; const k = name.trim().toUpperCase(); for (const [x, v] of Object.entries(m)) if (x.trim().toUpperCase() === k) return v; return undefined; };

/** every name's stock as the server works it out (through the real cover builder), against the page's flowRfdStock */
function serverStocks(r: Record<string, any>, names: string[]) {
  const rows = names.map((n, i) => ({ r: { orderNo: 'O-' + i, orderDate: '2026-01-01', sku: 'S' + i },
    s: { key: 'K' + i, bucket: 'demand', needFab: true, route: 'stitch', plan: { qty: 1, fabric: { name: n, metres: 1 } } } }));
  const a: any = buildRfdCover({ rows, challans: r.pt_flowChallans, demand: {}, stock: stockFromRegisters(r) }, (checkQuery({}) as any).q);
  assert.equal(a.ok, true, a.error);
  const out: Record<string, number> = {};
  for (const f of a.fabrics) out[f.name.toUpperCase()] = f.stock;
  return { out, answer: a };
}

test('registers named for the cache', () => {
  for (const p of ['pt_gdTest', 'pt_fabInvLedger', 'pt_rfdDecisions']) { assert.ok(rfdFeedPaths.includes(p), p); assert.ok(rfdCoverPaths.includes(p), p); }
});

test('ptIsoDate: Indian day, only forms that can be read with certainty', () => {
  assert.equal(ptIsoDate(''), ''); assert.equal(ptIsoDate(null), ''); assert.throws(() => ptIsoDate('garbage 12/13'), /for certain/);
  assert.equal(ptIsoDate('26/08/2026, 15:20'), '2026-08-26'); assert.equal(ptIsoDate('05/11/2026'), '2026-11-05');
  assert.equal(ptIsoDate('2026-10-01'), '2026-10-01');
  assert.equal(ptIsoDate('2026-10-01T22:00:00Z'), '2026-10-02');           // 3:30 in the morning in India
  assert.equal(ptIsoDate('2026-10-01T10:00:00.000Z'), '2026-10-01');
  assert.equal(ptIsoDate('2026-10-01T23:00:00+05:30'), '2026-10-01');
  assert.equal(ptIsoDate('2026-10-01T23:30:00'), '2026-10-01');            // no zone: Indian time, as on the page
  assert.throws(() => ptIsoDate('Oct 1 2026'), /cannot be told for certain/);
  assert.throws(() => ptIsoDate('2026/10/01'), /cannot be told for certain/);
});

test('ptIsoDate equals the page on the forms both can read', { skip: skipWhy }, () => {
  const P = pageSandbox(regs());
  for (const v of ['26/08/2026, 15:20', '05/11/2026', '5/1/2026 9:05', '2026-10-01', '2026-10-01T10:00:00Z', '2026-12-31T08:15:00.250Z', '2026-12-31T08:15:00+05:30', 'garbage', '', 'x/1/2026']) {
    if (/^x\/|^garbage/.test(v)) continue;
    assert.equal(ptIsoDate(v), P.iso(v), v);
  }
});

test('feed equals the page, fabric by fabric: shelf, opened day, ledger, start day, after-day sums', { skip: skipWhy }, () => {
  const r = regs(), P = pageSandbox(r), f = stockFromRegisters(r);
  assert.equal(f.deskRead, true, f.note);
  for (const n of NAMES) {
    assert.equal(look(f.deskShelf, n) ?? 0, P.shelf(n), 'shelf ' + n);
    assert.equal(look(f.openedDay, n) ?? '', P.opened(n), 'opened ' + n);
    assert.equal(look(f.ledgerRfd, n) ?? 0, P.ledgerRfd(n), 'ledger RFD ' + n);
    assert.equal(look(f.ledgerStartDay, n) ?? f.ledgerFirstDay ?? '', P.start(n), 'start ' + n);
    for (const day of ['', '2026-09-21', '2026-09-22', '2026-10-05', '2026-10-06', '2026-10-09', '2026-10-20', '2026-11-30']) {
      const mine = (look(f.ledgerMoves, n) ?? []).reduce((a, m) => (m.date > day ? a + m.metres : a), 0);
      assert.equal(mine, P.after(n, day), `after ${day} ${n}`);
    }
  }
});

test('stock through the cover builder equals the page flowRfdStock', { skip: skipWhy }, () => {
  const r = regs(), P = pageSandbox(r), { out } = serverStocks(r, NAMES);
  let opened = 0, floor = 0;
  for (const n of NAMES) {
    assert.equal(out[n.trim().toUpperCase()], P.rfdStock(n), 'stock ' + n);
    if (P.opened(n)) opened++; else floor++;
  }
  assert.ok(opened >= 3 && floor >= 3, 'both paths exercised');
  // worked numbers, so the fixture is not just comparing two zeros: Sheeting 72, desk opened 15 Oct: shelf 1000 + 50 + 200.5 + 300 - 120 - 5 = 1425.5,
  // + old ledger after 15 Oct (the RFD office's 30 m on 5 Nov: -30) - challans from 15 Oct (C1 120, C5 gave 6 back as RFD: 114; C3 cancelled) = 1281.5
  assert.equal(P.rfdStock(SHEET), 1281.5); assert.equal(out['SHEETING 72'], 1281.5);
});

test('same with the register in other shapes (ledger as a list, no openings, no decisions, empty ledger)', { skip: skipWhy }, () => {
  const lg = Object.values(ledger());
  const variants: Record<string, any>[] = [
    regs({ pt_fabInvLedger: lg }),
    regs({ pt_fabInvLedger: lg.filter((x: any) => x.txnType !== 'OPENING_RFD') }),
    regs({ pt_rfdDecisions: null }), regs({ pt_fabInvLedger: null }), regs({ pt_fabInvLedger: [null, 5, 'x', ...lg] }),
    regs({ pt_gdTest: { ...desk(), mst: null } }),
    regs({ pt_gdTest: { mst: [], fab: [{ id: 'z', txnType: 'OPENING_RFD', fabricType: 'Voil 92', qty: 70, date: '2026-10-02' }] } }),
  ];
  variants.forEach((r, i) => {
    const P = pageSandbox(r), { out } = serverStocks(r, NAMES);
    for (const n of NAMES) assert.equal(out[n.trim().toUpperCase()], P.rfdStock(n), `variant ${i}: ${n}`);
  });
});

test('desk not read or a register missing: stock is not known, with the reason', () => {
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['gd missing', { pt_gdTest: undefined }, /pt_gdTest/], ['gd empty', { pt_gdTest: null }, /empty/], ['gd not a record', { pt_gdTest: [1] }, /not a desk record/],
    ['ledger missing', { pt_fabInvLedger: undefined }, /pt_fabInvLedger/], ['decisions missing', { pt_rfdDecisions: undefined }, /pt_rfdDecisions/],
  ];
  for (const [what, over, re] of cases) {
    const f = stockFromRegisters(regs(over));
    assert.equal(f.deskRead, false, what); assert.match(String(f.note), re, what);
  }
  assert.equal(stockFromRegisters(null as any).deskRead, false);
  // a date that depends on the computer's time zone: refused, not guessed
  const bad = stockFromRegisters(regs({ pt_fabInvLedger: { x: { txnType: 'OPENING_RFD', fabricType: 'A', qty: 1, createdAt: 'Oct 1 2026' } } }));
  assert.equal(bad.deskRead, false); assert.match(String(bad.note), /for certain/);
  // and the cover says so in plain words, with no 0 / short shown as known
  const rows = [{ r: { orderNo: 'O', orderDate: '2026-01-01' }, s: { key: 'K', bucket: 'demand', needFab: true, route: 'stitch', plan: { qty: 1, fabric: { name: 'A', metres: 5 } } } }];
  const a: any = buildRfdCover({ rows, challans: {}, demand: {}, stock: bad }, (checkQuery({}) as any).q);
  assert.equal(a.ok, true); assert.equal(a.stockKnown, false); assert.match(a.stockNote, /for certain/); assert.equal(a.fabrics[0].known, false);
});

test('lines are not ported: refuse in words; the service takes the page-code lines when given', async () => {
  assert.throws(() => linesFromRegisters(regs()), /not worked out from registers alone/);
  const cache: any = { refresh: async () => [] as string[], data: regs(), complete: true };
  const none = new RfdCoverService({ cache, ...rfdCoverProviders(cache) });
  const a: any = await none.query({});
  assert.equal(a.ok, false); assert.match(a.error, /not worked out from registers alone/);
  const flowRows = [{ r: { orderNo: 'SHP-1', orderDate: '2026-11-28', sku: 'A' }, s: { key: 'L1', bucket: 'demand', needFab: true, route: 'stitch', plan: { qty: 40, fabric: { name: SHEET, metres: 96 } } } }];
  const withLines = new RfdCoverService({ cache, ...rfdCoverProviders(cache, { flowLines: async () => ({ rows: flowRows }) }) });
  const b: any = await withLines.query({});
  assert.equal(b.ok, true, b.error); assert.equal(b.stockKnown, true); assert.equal(b.total, 1);
  assert.equal(b.fabrics[0].stock, serverStocks(cache.data, [SHEET]).out['SHEETING 72']);
  assert.equal(b.lines[0].need, 96);
});

test('the providers read the cache as it is now', async () => {
  const cache: any = { data: regs(), refresh: async () => [], complete: true };
  const p = rfdCoverProviders(cache);
  assert.equal((await p.stock()).deskRead, true);
  cache.data = regs({ pt_gdTest: null });
  assert.equal((await p.stock()).deskRead, false);
  cache.data = undefined;
  assert.equal((await p.stock()).deskRead, false);
});
