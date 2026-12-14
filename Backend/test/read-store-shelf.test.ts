import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { StoreShelfService, storeShelfPaths, buildShelf, checkShelfQuery, storeRegisters, checkFlowMoves, ptList, MAX_LIMIT } from '../src/erp/reads/store-shelf.ts';
import { allMoves, stBalances, stAllRow, typedMoves, wasteMoves, stIssueOrder, type Move } from '../src/erp/rules-biz/store-shelf.ts';
import { ptIsoDate } from '../src/erp/reads/rfd-cover-feed.ts';

process.env.TZ = 'Asia/Kolkata';       // the page runs in India; its dates are the browser's local time

/* ---------------- the page's own code, run as written (skipped when the page source is not beside the backend) ---------------- */
const PAGE = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const FILES = ['inventory/store.js', 'core/database-read.js', 'core/gates.js', 'production/whatsapp.js', 'vendors/rfd/rfd-stock-auto.js'];
const havePage = FILES.every(f => existsSync(join(PAGE, f)));
const india = new Date(2026, 5, 1).getTimezoneOffset() === -330;
const skipWhy = !havePage ? 'page source not beside the backend' : !india ? 'this computer is not on India time; the page runs in India' : false;

const src = (f: string) => readFileSync(join(PAGE, f), 'utf8');
function fn(s: string, head: string): string {
  const i = s.indexOf(head); if (i < 0) throw new Error('page code moved: ' + head);
  let j = s.indexOf('{', i), depth = 0;
  for (; j < s.length; j++) { if (s[j] === '{') depth++; else if (s[j] === '}' && --depth === 0) return s.slice(i, j + 1); }
  throw new Error('page code: no end for ' + head);
}
const line = (s: string, head: string): string => { const i = s.indexOf(head); if (i < 0) throw new Error('page code moved: ' + head); const e = s.indexOf('\n', i); return s.slice(i, e < 0 ? s.length : e); };
const upto = (s: string, head: string, end: string): string => { const i = s.indexOf(head); if (i < 0) throw new Error('page code moved: ' + head); return s.slice(i, s.indexOf(end, i) + end.length); };
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

interface Ui { pick: string; q: string; d1: string; d2: string }
/** the page with a store book (and optional PPC plans), a stubbed screen, and renderStoreHand run as written */
function page(rows: any, ppc: any, ui: Ui) {
  const st = src('inventory/store.js'), d = src('core/database-read.js'), g = src('core/gates.js'), w = src('production/whatsapp.js'), a = src('vendors/rfd/rfd-stock-auto.js');
  const el = (value = '') => ({ value, innerHTML: '', textContent: '', className: '', title: '', classList: { toggle() {} } });
  const els: Record<string, any> = { fbQ: el(ui.q), fbD1: el(ui.d1), fbD2: el(ui.d2) };
  const ctx: any = vm.createContext({ console, $: (id: string) => (els[id] ||= el()), ptEmpty() {}, esc: (s: unknown) => String(s), nf: (v: unknown) => String(v),
    ptImgSpan: () => '', ptImgFill() {}, ptIfTab: () => null, ptImgPatch() {}, ptCanEdit: () => false });
  vm.runInContext([line(g, 'const obUC ='), line(a, 'const fabKey = v'), fn(a, 'function fabFilters()'), fn(d, 'function ptList(raw)'), fn(d, 'function ptDtMs(s)'),
    line(d, 'const ptCi ='), upto(w, 'const ptIsoDate = v => {', '\n};'),
    line(st, 'const stNum = v'), line(st, 'const stKey = r'), line(st, 'const stName = r'), line(st, 'const ST_ORD_RE'), fn(st, 'function stIssueOrder(r)'),
    line(st, 'const ST_AUTO_FROM'), line(st, 'const ST_CUTOVER_DAY'), line(st, 'const ST_MANUAL_ONLY'), line(st, 'const stPlanTookOut'), fn(st, 'function stStart()'),
    fn(st, 'function stFlowMoves()'), fn(st, 'function stMoves()'), fn(st, 'function stBalances(moves)'), fn(st, 'function stAllRow(b)'),
    line(st, 'const ST_PICKS'), line(st, 'const stPickHas'), fn(st, 'function stMarkNoOrder(all)'), fn(st, 'function renderStoreHand()'),
    'let STORE = { rows: null, checks: null, err: "", busy: false, at: "" }; let FAB = { shown: [] }; var FLOW_ON = true; var FLOW = { ppc: null }; var PT = { base: [], cut: [] };',
  ].join('\n'), ctx);
  ctx.__r = plain(rows ?? null); ctx.__p = plain(ppc ?? null);
  vm.runInContext(`STORE.rows = ptList(__r); STORE.pick = ${JSON.stringify(ui.pick)}; FLOW.ppc = __p;`, ctx);
  const call = (code: string, args: Record<string, unknown> = {}) => { Object.assign(ctx, args); return vm.runInContext(code, ctx); };
  const moves = plain(call('stMoves()')) as Move[];
  call('renderStoreHand()');
  const kpis: Record<string, string> = {};
  for (const m of String(els.fbKpis.innerHTML).matchAll(/<div class="v"[^>]*>([^<]*)<\/div><div class="l">([^<]*)<\/div>/g)) kpis[m[2]!] = m[1]!;
  const picks: Record<string, number> = {};
  for (const m of String(els.fbKpis.innerHTML).matchAll(/data-st-pick="(\w+)">[^<]*<span class="muted">(\d+)<\/span>/g)) picks[m[1]!] = +m[2]!;
  return { moves, shown: plain(call('FAB.shown')) as any[], kpis, picks, allRow: (b: unknown) => plain(call('stAllRow(__b)', { __b: b })),
    balances: (list: unknown) => plain(call('stBalances(__l)', { __l: list })) as any[] };
}

/* ---------------- fixtures ---------------- */
const BOOK = () => ({
  s1: { id: 's1', kind: 'OPENING', unit: 'm', fabric: 'Cotton 60', colour: 'Red', qty: 500, date: '2026-12-01', at: '2026-12-01T05:00:00.000Z', by: 'a@x.com' },
  s2: { id: 's2', kind: 'IN', unit: 'm', fabric: 'cotton 60 ', colour: 'RED', qty: 40.25, date: '2026-12-03', at: '2026-12-03T05:00:00.000Z' },
  s3: { id: 's3', kind: 'OUT', unit: 'm', fabric: 'Cotton 60', colour: 'Red', qty: 120, date: '2026-12-04', at: '2026-12-04T05:00:00.000Z', orderNo: 'AMZ-25082026-01', forSku: 'S1', issuedTo: 'Ramesh' },
  s4: { id: 's4', kind: 'RETURN', unit: 'm', fabric: 'Cotton 60', colour: 'Red', qty: 10, printer: 'Alpha', challan: 'C1', reason: 'wrong colour', date: '2026-12-05', at: '2026-12-05T05:00:00.000Z', ref: 'x' },
  s5: { id: 's5', kind: 'OPENING', unit: 'pcs', sku: 'sku-1', qty: 30, date: '2026-12-01', at: '2026-12-01T05:00:00.000Z' },
  s6: { id: 's6', kind: 'ADJUST', unit: 'pcs', sku: 'SKU-1', qty: -35, date: '2026-12-06', at: '2026-12-06T05:00:00.000Z' },
  s7: { id: 's7', kind: 'IN', unit: 'pcs', sku: 'SKU-2', qty: 0, date: '2026-12-06', at: '2026-12-06T05:00:00.000Z' },                  // nothing moved: not counted
  s8: { id: 's8', kind: 'OUT', unit: 'm', fabric: 'Cotton 60', colour: 'Red', qty: 30, cutDone: true, wasteSend: true, wasteM: 6.5, cutAt: '2026-12-07T05:00:00.000Z',
    cutBy: 'c@x.com', remark: 'Fabric issue · for Cover · AMZ-25082026-02 · to Sita', date: '2026-12-07', at: '2026-12-07T04:00:00.000Z' },   // its waste comes back IN, order read from the remark
});
const NOON = '2026-12-02T10:00:00.000Z';
function randomBook(seed: number) {
  let s = seed >>> 0; const R = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(R() * a.length)]!;
  const ats = [NOON, NOON, '2026-10-05T08:00:00.000Z', undefined, '2026-12-03T00:00:00.000Z', '05/10/2026, 11:30', '2026-12-09T09:30:00Z', 'garbage'];
  const rows = Array.from({ length: Math.floor(R() * 40) }, (_, i) => {
    const r: any = { id: pick(['', 'st' + i, 'st' + (i % 5)]), kind: pick(['OPENING', 'IN', 'OUT', 'ADJUST', 'RETURN', 'FOO', undefined, 'IN', 'OUT']), unit: pick(['m', 'pcs', 'pcs', 'x', undefined]),
      sku: pick(['', 'A-1', 'a-1', ' B-2 ', undefined]), fabric: pick(['', 'Cotton 60', 'cotton 60', ' Voil ', undefined]), colour: pick(['', 'Red', 'red', 'Blue', undefined]),
      qty: pick([5, 12.5, -3, 0, '7', 'x', undefined, 100, 1000]), date: pick(['2026-10-05', '2026-12-02', '2026-12-09', '', undefined]), at: pick(ats) };
    if (R() < 0.2) Object.assign(r, { printer: pick(['Alpha', '']), challan: pick(['C1', '']), reason: 'bad', orderNo: pick(['', 'AMZ-25082026-01']) });
    if (R() < 0.25) Object.assign(r, { cutDone: true, wasteSend: pick([true, true, false]), wasteM: pick([2, 6.5, 0, '3', 'x']), cutAt: pick(ats), cutBy: 'c@x.com',
      remark: pick(['Fabric issue · for Cover · AMZ-25082026-02 · to Sita', 'Fabric issue', 'plain']), fabric: pick(['Cotton 60', '', 'Voil']) });
    return r;
  });
  return R() < 0.5 ? rows : Object.fromEntries(rows.map((r, i) => ['k' + i, r]));
}
const PPC = () => ({
  'O1|S1': { at: '2026-12-05T10:00:00.000Z', orderNo: 'AMZ-1', sku: 'S1', route: 'inhouse', fabric: { name: 'Cotton 60', fromPrinted: 12 }, by: 'p@x.com' },
  'O2|S2': { at: NOON, orderNo: 'AMZ-2', sku: 'S2', route: 'emb', fabric: { name: 'Cotton 60', fromPrinted: 7.5 }, extra: [{ what: 'Ruffle — Voil', fromPrinted: 3 }, { what: 'Zip', fromPrinted: 9 }] },
  'O3|S3': { at: '2026-11-01T10:00:00.000Z', orderNo: 'AMZ-3', route: 'inhouse', fabric: { name: 'Cotton 60', fromPrinted: 99 } },        // before the flow's count restarted: not taken
  'O4|S4': { at: '2026-12-05T10:00:00.000Z', orderNo: 'TEST-1', route: 'inhouse', fabric: { name: 'Cotton 60', fromPrinted: 99 } },        // a test order
  'O5|S5': { at: '2026-12-05T10:00:00.000Z', orderNo: 'AMZ-5', route: 'cutting', fabric: { name: 'Cotton 60', fromPrinted: 99 } },        // sent to cutting: from RFD
});
const NO_UI: Ui = { pick: 'all', q: '', d1: '', d2: '' };

function server(rows: any, flow: Move[] | null, ui: Ui) {
  const c = checkShelfQuery({ pick: ui.pick, q: ui.q, d1: ui.d1, d2: ui.d2, limit: MAX_LIMIT, typedOnly: true });
  assert.ok('q' in c, JSON.stringify(c));
  return buildShelf({ rows: storeRegisters({ pt_storeLedger: rows ?? null }), flow }, c.q);
}

/** the page's shelf for the same state, against the server's: every row and every KPI */
function compare(rows: any, ppc: any, ui: Ui, what: string) {
  const P = page(rows, ppc, ui);
  const flowFromPage = P.moves.filter(m => m.src === 'plan');
  const S = server(rows, flowFromPage, ui);
  assert.equal(S.kpis.entries, +P.kpis['Entries']!, what + ' entries');
  assert.equal(S.kpis.clothInStockM + 0, +P.kpis['Printed cloth in store (m)']!, what + ' cloth');       // + 0: minus zero and zero are the same figure
  assert.equal(S.kpis.piecesInStock + 0, +P.kpis['Printed pieces in store']!, what + ' pieces');
  const back = [S.kpis.returnedM ? S.kpis.returnedM + ' m' : '', S.kpis.returnedPcs ? S.kpis.returnedPcs + ' pcs' : ''].filter(Boolean).join(' · ');
  assert.equal(back || '—', P.kpis['Returned to printers'], what + ' returned');
  for (const k of ['all', 'm', 'pcs', 'neg', 'ret']) assert.equal((S.picks as any)[k], P.picks[k], what + ' pick ' + k);
  assert.equal(S.total, P.shown.length, what + ' count');
  S.rows.forEach((r: any, i) => {
    const b = P.shown[i], e = P.allRow(b);
    assert.deepEqual([r.key, r.unit, r.sku, r.item, r.last, r.inStock, r.received, r.issued, r.returned],
      [e.key, e.unit, e.sku, e.item, e.last, e.inStock, e.received, e.issued, e.returned], what + ' row ' + i);
    assert.equal(r.entries, b.n); assert.equal(r.cutOut, b.cutOut); assert.equal(r.planOut, b.planOut || 0);
  });
  return { P, S };
}

test('paths: the store book', () => { assert.deepEqual(storeShelfPaths, ['pt_storeLedger']); });

test('hand-checked numbers (typed rows + the waste, no flow)', () => {
  const S = server(BOOK(), null, NO_UI);
  const by = Object.fromEntries(S.rows.map((r: any) => [r.key, r]));
  const cloth = by['M|COTTON 60|RED'];
  // opening 500 + in 40.25 - out 120 - returned 10 - out 30 + waste 6.5 back = 386.75, rounded to two places
  assert.equal(cloth.inStock, 386.75); assert.equal(cloth.received, 546.75); assert.equal(cloth.returned, 10); assert.equal(cloth.issued, 150);
  assert.equal(cloth.entries, 6);                                                             // five typed rows plus the waste, which is its own entry
  const pcs = by['P|SKU-1'];
  assert.deepEqual([pcs.inStock, pcs.received, pcs.issued, pcs.below], [-5, 30, 35, true]);   // a typed correction can take it below zero: shown, not hidden
  assert.equal(by['P|SKU-2'], undefined);                                                     // qty 0 moves nothing
  assert.equal(S.kpis.clothInStockM, 386.8); assert.equal(S.kpis.returnedM, 10); assert.equal(S.picks.neg, 1); assert.equal(S.picks.ret, 1); assert.equal(S.picks.all, 2);
  assert.equal(S.kpis.entries, 8);                                                            // 7 typed that move + 1 waste
  assert.equal(stIssueOrder({ remark: 'Fabric issue · for Cover · AMZ-25082026-02 · to Sita' }), 'AMZ-25082026-02');
  assert.equal(stIssueOrder({ orderNo: ' amz-1 ' }), 'AMZ-1'); assert.equal(stIssueOrder({ remark: 'other' }), ''); assert.equal(stIssueOrder(null), '');
});

test('the moves the server builds equal the page stMoves (typed rows and waste; fixed and 40 random books)', { skip: skipWhy }, () => {
  const books: any[] = [BOOK(), ...Array.from({ length: 40 }, (_, i) => randomBook((i + 1) * 104729))];
  books.forEach((b, i) => {
    const P = page(b, null, NO_UI);
    const mine = allMoves(storeRegisters({ pt_storeLedger: b }), [], at => { try { return ptIsoDate(at) || String(at || '').slice(0, 10); } catch { return String(at || '').slice(0, 10); } });
    assert.deepEqual(plain(mine), P.moves, 'book ' + i);
  });
});

test('stBalances and stAllRow equal the page on the same moves (with printer / karigar / cutting / plan moves mixed in)', { skip: skipWhy }, () => {
  const P = page(BOOK(), null, NO_UI);
  const mk = (src: string, unit: 'm' | 'pcs', qty: number, at: string, over: Partial<Move> = {}): Move => ({ src, id: src + at + qty, unit, sku: unit === 'pcs' ? 'SKU-1' : '', fabric: unit === 'm' ? 'Cotton 60' : '',
    colour: unit === 'm' ? 'Red' : '', qty, what: src, date: at.slice(0, 10), at, who: '', remark: '', printer: src === 'printer' ? 'Alpha' : '', ...over });
  for (let seed = 1; seed <= 40; seed++) {
    let s = seed * 31337 >>> 0; const R = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
    const flow: Move[] = Array.from({ length: 1 + Math.floor(R() * 14) }, (_, i) => {
      const src = ['printer', 'jobwork', 'cut', 'plan', 'waste'][Math.floor(R() * 5)]!, unit = (src === 'jobwork' ? 'pcs' : R() < 0.5 ? 'm' : 'pcs') as 'm' | 'pcs';
      const q = Math.round(R() * 400) / 4, neg = src === 'jobwork' || src === 'plan' || (src === 'cut' && R() < 0.7);
      return mk(src, unit, neg ? -q : q, '2026-12-' + String(2 + (i % 8)).padStart(2, '0') + 'T10:00:00.000Z');
    });
    const moves = allMoves(storeRegisters({ pt_storeLedger: BOOK() }), flow, d => String(d || '').slice(0, 10));
    const mine = stBalances(moves), theirs = P.balances(plain(moves));
    assert.deepEqual(plain(mine), theirs, 'balances seed ' + seed);
    mine.forEach((b, i) => assert.deepEqual(stAllRow(b), P.allRow(theirs[i]), 'row seed ' + seed + ' ' + i));
  }
});

test('server equals the page screen (KPIs, picks, rows) with PPC plan moves: fixed and 40 random books, every filter', { skip: skipWhy }, () => {
  const uis: Ui[] = [NO_UI, { pick: 'm', q: '', d1: '', d2: '' }, { pick: 'pcs', q: '', d1: '', d2: '' }, { pick: 'neg', q: '', d1: '', d2: '' }, { pick: 'ret', q: '', d1: '', d2: '' },
    { pick: 'all', q: 'cotton', d1: '', d2: '' }, { pick: 'all', q: '', d1: '2026-12-03', d2: '2026-12-06' }, { pick: 'all', q: 'sita', d1: '', d2: '' }];
  for (const ui of uis) compare(BOOK(), PPC(), ui, 'fixed ' + JSON.stringify(ui));
  const plan = compare(BOOK(), PPC(), NO_UI, 'plan');
  assert.equal(plan.P.moves.filter(m => m.src === 'plan').length, 3);                           // O1, O2 and O2's ruffle (the zip is not cloth); not the old, test or cutting-route plans
  const taken = plan.S.rows.find((r: any) => r.key === 'M|COTTON 60|') as any;                  // a plan names no colour here (the page finds it from the SKU's master row), so it is a line of its own
  assert.deepEqual([taken.planOut, taken.inStock], [19.5, -19.5]);
  assert.equal((plan.S.rows.find((r: any) => r.key === 'M|VOIL|') as any).inStock, -3);
  for (let i = 0; i < 40; i++) {
    const book = randomBook((i + 1) * 7001);
    const ui = uis[i % uis.length]!;
    try { compare(book, i % 2 ? PPC() : null, ui, 'random ' + i + ' ' + JSON.stringify(ui)); }
    catch (e: any) { e.message = `book ${i} ${JSON.stringify(ui)}: ` + e.message; throw e; }
  }
});

test('query is checked in plain words', () => {
  const bad = (x: unknown, re: RegExp) => { const r: any = checkShelfQuery(x); assert.match(String(r.error), re, JSON.stringify(x)); };
  bad([], /object/); bad({ pick: 'noord' }, /order book/); bad({ pick: 'zzz' }, /pick must be/); bad({ d1: '2026-13-45' }, /d1 must look like/); bad({ limit: 0 }, /limit must be/);
  bad({ limit: MAX_LIMIT + 1 }, /limit must be/); bad({ offset: -1 }, /offset must be/); bad({ q: 'x'.repeat(201) }, /too long/); bad({ q: {} }, /must be text/); bad({ typedOnly: 'yes' }, /typedOnly/);
  const ok: any = checkShelfQuery(undefined); assert.equal(ok.q.pick, 'all'); assert.equal(ok.q.limit, 600); assert.equal(ok.q.typedOnly, false);
  const ok2: any = checkShelfQuery({ pick: 'NEG', q: ' Cot ' }); assert.deepEqual([ok2.q.pick, ok2.q.q], ['neg', 'cot']);
});

test('registers and flow moves: not read, wrong shape, too big are refused', () => {
  assert.throws(() => storeRegisters({}), /pt_storeLedger/);
  assert.throws(() => storeRegisters({ pt_storeLedger: 'x' }), /not a list/);
  assert.throws(() => storeRegisters({ pt_storeLedger: Array.from({ length: 300_001 }, () => ({})) }), /more than/);
  assert.deepEqual(storeRegisters({ pt_storeLedger: null }), []);
  assert.deepEqual(ptList({ a: { x: 1 }, b: 5 }), [{ _key: 'a', x: 1 }, { _key: 'b', value: 5 }]);
  assert.throws(() => checkFlowMoves('x'), /no list/);
  assert.throws(() => checkFlowMoves([{ src: 'plan', id: 'a', unit: 'kg', qty: 1, at: 'x' }]), /not in the page's shape/);
  assert.throws(() => checkFlowMoves([{ src: 'plan', id: 'a', unit: 'm', qty: NaN, at: 'x' }]), /not in the page's shape/);
  assert.throws(() => checkFlowMoves([null]), /not in the page's shape/);
  assert.equal(checkFlowMoves([]).length, 0);
  assert.deepEqual(wasteMoves([{ cutDone: true, wasteSend: true, wasteM: 2, fabric: 'A', id: 'w' }], () => '2026-01-01').map(m => m.id), ['waste-w']);
  assert.equal(typedMoves([null as any, { qty: 'x' }, { qty: 3, kind: 'OUT', unit: 'weird' }], () => '').length, 1);
});

test('a figure that is not a number is refused, not shown', () => {
  const rows = [{ id: 'a', kind: 'IN', unit: 'm', fabric: 'A', qty: 1e308 }, { id: 'b', kind: 'IN', unit: 'm', fabric: 'A', qty: 1e308 }];
  assert.throws(() => server(rows, null, NO_UI), /not a number/);
});

test('a date that cannot be told for certain is counted, never changes a quantity', () => {
  const a = server([{ id: 'a', kind: 'IN', unit: 'm', fabric: 'A', qty: 5, at: 'Oct 1 2026' }], null, NO_UI);
  assert.equal(a.dateGuesses, 1); assert.equal((a.rows[0] as any).inStock, 5);
});

/* ---------------- the service ---------------- */
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean; delay?: number; hang?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; if (o.hang) await new Promise(() => {}); if (o.delay) await new Promise(r => setTimeout(r, o.delay)); return c.failed; };
  return c;
};

test('service: without the flow moves it refuses (unless typedOnly), with them it answers, pages, never throws, caches 30 s, shares one refresh', async () => {
  let t = 1_000_000; const cache = cacheOf({ pt_storeLedger: BOOK() }, { delay: 5 });
  const bare = new StoreShelfService({ cache, now: () => t });
  const no: any = await bare.query({}); assert.equal(no.ok, false); assert.match(no.error, /typedOnly/);
  const typed: any = await bare.query({ typedOnly: true }); assert.equal(typed.ok, true); assert.equal(typed.flowIncluded, false); assert.equal(typed.rows.length, 2);
  const withFlow = new StoreShelfService({ cache, now: () => t, flowMoves: async () => [] });
  const [a, b]: any[] = await Promise.all([withFlow.query({ limit: 1 }), withFlow.query({ pick: 'neg' }, 'x@y.com')]);
  assert.equal(a.ok, true); assert.equal(a.flowIncluded, true); assert.equal(a.rows.length, 1); assert.equal(a.total, 2); assert.equal(b.rows.length, 1);
  const p2: any = await withFlow.query({ limit: 1, offset: 1 }); assert.equal(p2.rows.length, 1); assert.equal(p2.offset, 1);
  const calls = cache.calls; t += 29_000; await withFlow.query({}); assert.equal(cache.calls, calls);
  t += 2_000; await withFlow.query({}); assert.equal(cache.calls, calls + 1);
  assert.equal(((await withFlow.query('nonsense')) as any).ok, false);
  assert.equal(((await withFlow.query({ pick: 'noord' })) as any).ok, false);
});

test('service: moves from the flow join the shelf; a broken or failing flow is refused, not guessed', async () => {
  const mv: Move = { src: 'printer', id: 'c1', unit: 'm', sku: '', fabric: 'Cotton 60', colour: 'Red', qty: 100, what: 'Store receive', date: '2026-12-08', at: '2026-12-08T05:00:00.000Z', who: '', remark: '', printer: 'Alpha' };
  const svc = new StoreShelfService({ cache: cacheOf({ pt_storeLedger: BOOK() }), flowMoves: async () => [mv] });
  const r: any = await svc.query({ pick: 'm' }); assert.equal(r.ok, true);
  assert.equal(r.rows[0].inStock, 486.75); assert.equal(r.rows[0].received, 646.75); assert.equal(r.rows[0].fromPrinter, 100);
  const broken = new StoreShelfService({ cache: cacheOf({ pt_storeLedger: BOOK() }), flowMoves: async () => [{ nonsense: 1 }] as any });
  const b: any = await broken.query({}); assert.equal(b.ok, false); assert.match(b.error, /would not match the screen/);
  const failing = new StoreShelfService({ cache: cacheOf({ pt_storeLedger: BOOK() }), flowMoves: async () => { throw new Error('flow down'); } });
  const f: any = await failing.query({}); assert.equal(f.ok, false); assert.match(f.error, /flow down/);
});

test('service: a failed or incomplete read is refused, and an older copy is not served', async () => {
  let t = 1; const cache = cacheOf({ pt_storeLedger: BOOK() });
  const svc = new StoreShelfService({ cache, now: () => t });
  assert.equal(((await svc.query({ typedOnly: true })) as any).ok, true);
  t += 60_000; cache.failed = ['pt_storeLedger'];
  const r: any = await svc.query({ typedOnly: true }); assert.equal(r.ok, false); assert.match(r.error, /could not be read just now/);
  cache.failed = []; assert.equal(((await svc.query({ typedOnly: true })) as any).ok, true);
  const inc = new StoreShelfService({ cache: cacheOf({ pt_storeLedger: BOOK() }, { complete: false }) }); assert.equal(((await inc.query({ typedOnly: true })) as any).ok, false);
  const miss = new StoreShelfService({ cache: cacheOf({}) }); const m: any = await miss.query({ typedOnly: true }); assert.equal(m.ok, false); assert.match(m.error, /pt_storeLedger/);
});

test('service: a read that hangs is cut off', async () => {
  const svc = new StoreShelfService({ cache: cacheOf({ pt_storeLedger: BOOK() }, { hang: true }), refreshTimeoutMs: 30 });
  const r: any = await svc.query({ typedOnly: true }); assert.equal(r.ok, false); assert.match(r.error, /timed out/);
});

test('service: an answer that is too large is refused', async () => {
  const big = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => ['k' + i, { id: 'k' + i, kind: 'IN', unit: 'pcs', sku: 'SKU-' + i + 'x'.repeat(1200), qty: 1, date: '2026-12-01', at: '2026-12-01T00:00:00Z' }]));
  const svc = new StoreShelfService({ cache: cacheOf({ pt_storeLedger: big }) });
  const r: any = await svc.query({ typedOnly: true, limit: 2000 }); assert.equal(r.ok, false); assert.match(r.error, /too large/);
  const small: any = await svc.query({ typedOnly: true, limit: 20 }); assert.equal(small.ok, true);
});
