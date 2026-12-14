import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { checkCuttingIssueQuery, buildCuttingIssue, cuttingRegisters, cutUseMap, cutUseKind, cutWaitRows, pcutApply, pcPlatOf,
  CuttingIssueService, cuttingIssuePaths, MAX_LIMIT, type CuttingIssueQuery } from '../src/erp/reads/cutting-issue.ts';

const Q = (o: Partial<CuttingIssueQuery> = {}): CuttingIssueQuery => ({ view: 'list', use: '', art: '', sub: '', col: '', sz: '', plat: '', ord: '', who: '', q: '', d1: '', d2: '', offset: 0, limit: 300, ...o });

/* ---- hand-checked fixture ----
 * AMZ-1 / S1: c1 10 pcs (01/11), c3 8 pcs (03/11), c2 20 pcs of which 5 rejected (05/11) -> nets 10, 8, 15. Issued 12 + 3 = 15 pieces.
 * Oldest first: c1 used 10 (Used), c3 used 5 (Partly), c2 used 0 (Unused). Cut by the whole register = 38 - 5 = 33; issued 15; waiting 18.
 * SHP-2 / S2: one cut of 6, issued 9 -> waiting 0, issued beyond the cut 3. ONL-3 / S3: cut 4, nothing issued -> waiting 4. */
const CUT = {
  c1: { id: 'c1', orderNo: 'AMZ-1', sku: 's1', pieces: 10, cutDate: '01/11/2026, 02:00', articleType: 'Quilt', color: 'Red', size: '60x90', fabricWidth: 'Voil 92', fabricUsed: 20, fabricWaste: 3, addedBy: 'ravi@x.in' },
  c2: { id: 'c2', orderNo: 'AMZ-1', sku: 'S1', pieces: '20', cutDate: '05/11/2026, 02:00', rejected: true, rejPieces: 5, articleType: 'Quilt', color: 'Red', size: '60x90', fabricWidth: 'Voil 92' },
  c3: { id: 'c3', orderNo: ' amz-1', sku: 'S1', pieces: 8, cutDate: '03/11/2026', articleType: 'Quilt', color: 'Red', size: '60x90', fabricWidth: 'Voil 92', fabricUsed: 10, fabricWaste: 2 },
  c4: { id: 'c4', orderNo: 'SHP-2', sku: 'S2', pieces: 6, cutDate: '02/11/2026', articleType: 'Pillow', color: 'Blue', size: '16x16' },
  c5: { id: 'c5', orderNo: 'ONL-3', sku: 'S3', pieces: 4, cutDate: '08/11/2026', articleType: 'Pillow', color: 'Blue', size: '16x16', lastEditedBy: 'Meera@x.in' },
};
const BASE = {
  b1: { id: 'b1', orderNo: 'AMZ-1', sku: 'S1', issuePieces: 12 }, b2: { id: 'b2', orderNo: 'amz-1', sku: 's1', issuePieces: '3' },
  b3: { id: 'b3', orderNo: 'SHP-2', sku: 'S2', issuePieces: 9 },
};
const REGS = () => ({ pt_cuttingData: structuredClone(CUT), pt_baseData: structuredClone(BASE), pt_baseDone: {} });
const NOW = Date.UTC(2026, 10, 15, 6, 30);   // 15 Nov 2026, 12:00 India time

test('paths: the cutting register, the Job Work register and its completed days', () => {
  assert.deepEqual([...cuttingIssuePaths].sort(), ['pt_baseData', 'pt_baseDone', 'pt_cuttingData']);
});

test('checkCuttingIssueQuery: plain reasons for what cannot be answered', () => {
  assert.ok('q' in checkCuttingIssueQuery(undefined));
  assert.ok('q' in checkCuttingIssueQuery({ view: 'WAIT', use: 'Part', d1: '2026-11-05', limit: 5 }));
  for (const bad of [[1], 'x', { view: 'pie' }, { use: 'half' }, { d1: '05/11/2026' }, { d2: '2026-13-45' }, { offset: -1 }, { offset: 1.5 }, { limit: 0 }, { limit: MAX_LIMIT + 1 }, { q: 'x'.repeat(201) }])
    assert.ok('error' in checkCuttingIssueQuery(bad), JSON.stringify(bad));
});

test('use map: the issued pieces fill the order\'s cutting oldest first; a cut-rejected piece comes off first', () => {
  const regs = cuttingRegisters(REGS());
  const m = cutUseMap(regs.cut, regs.base);
  assert.deepEqual(m.get('c1'), { net: 10, used: 10 });
  assert.deepEqual(m.get('c3'), { net: 8, used: 5 });
  assert.deepEqual(m.get('c2'), { net: 15, used: 0 });
  assert.deepEqual(m.get('c4'), { net: 6, used: 6 });          // 9 issued, only 6 cut
  assert.deepEqual(m.get('c5'), { net: 4, used: 0 });
  assert.deepEqual(['c1', 'c3', 'c2', 'c5'].map(k => cutUseKind(m.get(k))), ['used', 'part', 'unused', 'unused']);
  assert.equal(cutUseKind({ net: 0, used: 0 }), 'used');       // nothing to issue counts as used
  assert.equal(cutUseKind(null), '');
});

test('list view: cards over the filtered entries, counts, newest first (hand-checked)', () => {
  const a = buildCuttingIssue(cuttingRegisters(REGS()), Q(), NOW);
  assert.equal(a.view, 'list');
  assert.deepEqual(a.rows!.map(r => r.id), ['c5', 'c2', 'c3', 'c4', 'c1']);
  const t = a.totals;
  assert.equal(t.entries, 5); assert.equal(t.pieces, 48); assert.equal(t.skus, 3); assert.equal(t.orders, 4); assert.equal(t.fabrics, 1);   // orders are counted as typed: AMZ-1, amz-1 (c3), SHP-2, ONL-3
  assert.equal(t.issuedToKarigars, 10 + 5 + 0 + 6 + 0); assert.equal(t.stillToIssue, 0 + 3 + 15 + 0 + 4);
  assert.equal(t.fabricUsedM, 30); assert.equal(t.wasteM, 5); assert.ok(Math.abs(t.wastePct - 16.6667) < 0.001); assert.equal(t.measured, 2);
  assert.deepEqual(a.counts, { all: 5, unused: 2, part: 1, used: 2 });
  const part = buildCuttingIssue(cuttingRegisters(REGS()), Q({ use: 'part' }), NOW);
  assert.deepEqual(part.rows!.map(r => r.id), ['c3']); assert.equal(part.totals.pieces, 8); assert.equal(part.counts!.all, 5);
  const one = a.rows!.find(r => r.id === 'c1')!;
  assert.deepEqual(one.use, { net: 10, used: 10, kind: 'used' }); assert.ok(Math.abs(one.wastePct! - 15) < 1e-9);
});

test('filters: platform, who entered or changed it, search, dates, cascading dropdown lists', () => {
  const rows = cuttingRegisters(REGS()).cut;
  assert.equal(pcPlatOf({ orderNo: ' shp-2' }), 'Shopify'); assert.equal(pcPlatOf({}), 'No order number'); assert.equal(pcPlatOf({ orderNo: 'zzz-1' }), 'ZZZ');
  const ids = (f: Partial<CuttingIssueQuery>) => pcutApply(rows, Q(f)).map(r => r.id).sort();
  assert.deepEqual(ids({ plat: 'Amazon' }), ['c1', 'c2', 'c3']);
  assert.deepEqual(ids({ who: 'MEERA@x.in' }), ['c5']); assert.deepEqual(ids({ who: 'ravi@x.in' }), ['c1']);
  assert.deepEqual(ids({ q: 'voil' }), ['c1', 'c2', 'c3']);
  assert.deepEqual(ids({ d1: '2026-11-03', d2: '2026-11-05' }), ['c2', 'c3']);
  assert.deepEqual(ids({ art: ' pillow ' }), ['c4', 'c5']);
  const a = buildCuttingIssue(cuttingRegisters(REGS()), Q({ art: 'Pillow' }), NOW);
  assert.deepEqual(a.options.art, ['Pillow', 'Quilt']);            // its own filter is left out of its own list
  assert.deepEqual(a.options.ord, ['ONL-3', 'SHP-2']);
});

test('wait view: one line per order and SKU, waiting and issued beyond the cut, days since the last cut (hand-checked)', () => {
  const a = buildCuttingIssue(cuttingRegisters(REGS()), Q({ view: 'wait' }), NOW);
  assert.equal(a.view, 'wait');
  const l = a.lines!;
  assert.deepEqual(l.map(x => [x.orderNo, x.sku, x.cut, x.issued, x.wait, x.over, x.days]), [['AMZ-1', 'S1', 33, 15, 18, 0, 10], ['ONL-3', 'S3', 4, 0, 4, 0, 7], ['SHP-2', 'S2', 6, 9, 0, 3, 13]]);
  assert.deepEqual(a.totals, { waitingPieces: 22, orderLines: 2, orders: 2, waiting7PlusPieces: 22, waiting7PlusLines: 2, withPrinterPieces: 0, issuedBeyondCutPieces: 3, issuedBeyondCutLines: 1 });
  assert.equal(a.withPrinterServed, false);
  // the filters choose WHICH lines; the figures are the whole line (Nov 5th cut only -> the line still shows all 33 cut)
  const f = buildCuttingIssue(cuttingRegisters(REGS()), Q({ view: 'wait', d1: '2026-11-05', d2: '2026-11-05' }), NOW);
  assert.deepEqual(f.lines!.map(x => [x.orderNo, x.cut, x.wait]), [['AMZ-1', 33, 18]]);
  assert.deepEqual(cutWaitRows([], cuttingRegisters(REGS()), NOW), []);
});

test('paging and broken registers', () => {
  const a = buildCuttingIssue(cuttingRegisters(REGS()), Q({ offset: 1, limit: 2 }), NOW);
  assert.deepEqual(a.rows!.map(r => r.id), ['c2', 'c3']); assert.equal(a.total, 5);
  const none = buildCuttingIssue(cuttingRegisters({}), Q(), NOW);
  assert.equal(none.totals.entries, 0); assert.deepEqual(none.rows, []);
  // junk rows (null, text, arrays) neither crash nor count
  const junk = cuttingRegisters({ pt_cuttingData: [null, 'x', { id: 'z', orderNo: 'AMZ-9', sku: 'S9', pieces: 'abc' }], pt_baseData: [null, { orderNo: 'AMZ-9', sku: 'S9', issuePieces: 'n/a' }] });
  const j = buildCuttingIssue(junk, Q(), NOW);
  assert.equal(j.totals.pieces, 0); assert.ok(Number.isFinite(j.totals.wastePct));
});

/* ---- the page's own functions, run as they are written ---- */
const APP = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const FILES = ['core/database-read.js', 'core/gates.js', 'core/lookups.js', 'core/look-alike-skus.js', 'vendors/printing/fabric-catalogue.js', 'production/job-work.js'];
const havePage = FILES.every(f => existsSync(join(APP, f)));
const src = (f: string) => readFileSync(join(APP, f), 'utf8');
const between = (s: string, a: string, b: string) => { const i = s.indexOf(a), j = s.indexOf(b, i + a.length); if (i < 0 || j < 0) throw new Error(`page markers moved: ${a} .. ${b}`); return s.slice(i, j); };
const line = (s: string, a: string) => { const i = s.indexOf(a); if (i < 0) throw new Error('page marker moved: ' + a); return s.slice(i, s.indexOf('\n', i)); };

function pageEngine(raw: ReturnType<typeof REGS>, nowMs: number) {
  const ctx: any = vm.createContext({ console, Date: class extends Date { static override now() { return nowMs; } } });
  const dr = src('core/database-read.js');
  vm.runInContext(between(dr, 'function ptList(raw)', '/** Fill a <select>'), ctx);
  vm.runInContext(line(src('core/gates.js'), 'const obUC ='), ctx);
  const lk = src('core/lookups.js');
  vm.runInContext(line(lk, 'const obKeyOf ='), ctx);
  vm.runInContext(between(lk, 'let CUT_IX', '/* MADE, per order and SKU'), ctx);
  vm.runInContext(between(lk, 'let BASE_IX', '/** Rejected and scrapped at QC'), ctx);
  vm.runInContext(between(src('core/look-alike-skus.js'), '/** NET good cut against an order line', '/** Cut pieces that still count'), ctx);
  vm.runInContext(between(src('production/job-work.js'), 'const whoTouched =', 'function whoCell'), ctx);
  const fc = src('vendors/printing/fabric-catalogue.js');
  vm.runInContext(between(fc, 'const PC_PLAT', 'function pcutUsePill'), ctx);
  vm.runInContext(between(fc, 'let PC_USE', '/* ---------------- wiring'), ctx);
  // the register as the page holds it after ptLoad: ptList of the keyed object, base merged by the same rule the server uses
  const regs = cuttingRegisters(raw);
  ctx.__cut = regs.cut; ctx.__base = regs.base;
  vm.runInContext('var PT = { cut: __cut, base: __base };', ctx);
  return (q: CuttingIssueQuery) => {
    ctx.__f = JSON.stringify(q);
    return JSON.parse(vm.runInContext(`(() => { const f = JSON.parse(__f);
      let rows = pcutApply(PT.cut, f).sort((a, b) => { const d = ptDtMs(b.cutDate) - ptDtMs(a.cutDate); return d || String(b.id || '').localeCompare(String(a.id || '')); });
      const wait = pcutWaitRows(rows).filter(e => e.wait > 0 || e.over > 0).sort((a, b) => (b.wait - a.wait) || ((b.days || 0) - (a.days || 0)));
      const useMap = pcutUseMap();
      const before = rows;
      if (f.use && useMap) rows = rows.filter(r => pcutUseKind(pcutUseOf(r)) === f.use);
      const pieces = rows.reduce((s, r) => s + ptNum(r.pieces), 0);
      const useTot = rows.reduce((a, r) => { const u = pcutUseOf(r); if (u) { a.used += u.used; a.left += Math.max(0, u.net - u.used); } return a; }, { used: 0, left: 0 });
      const meas = rows.filter(r => ptNum(r.fabricUsed) > 0);
      const used = meas.reduce((a, r) => a + ptNum(r.fabricUsed), 0), waste = meas.reduce((a, r) => a + ptNum(r.fabricWaste), 0);
      const kinds = {}; before.forEach(r => { const k = pcutUseKind(pcutUseOf(r)); kinds[k] = (kinds[k] || 0) + 1; });
      return JSON.stringify({ ids: rows.map(r => r.id || r._key), use: rows.map(r => pcutUseOf(r)), kinds, pieces, issued: useTot.used, left: useTot.left, used, waste, measured: meas.length,
        skus: new Set(rows.map(r => String(r.sku || '').trim().toUpperCase()).filter(Boolean)).size, orders: new Set(rows.map(r => String(r.orderNo || '').trim()).filter(Boolean)).size,
        fabrics: new Set(rows.map(r => String(r.fabricWidth || '').trim()).filter(Boolean)).size,
        wait: wait.map(e => ({ orderNo: e.orderNo, sku: e.sku, cut: e.cut, issued: e.issued, wait: e.wait, over: e.over, days: e.days, lastTxt: e.lastTxt })),
        waitSum: wait.reduce((a, e) => a + e.wait, 0), overSum: wait.reduce((a, e) => a + e.over, 0) }); })()`, ctx));
  };
}

function compare(raw: ReturnType<typeof REGS>, q: CuttingIssueQuery, now: number, label: string) {
  const page = pageEngine(raw, now)(q);
  const regs = cuttingRegisters(raw);
  const list = buildCuttingIssue(regs, { ...q, view: 'list', limit: MAX_LIMIT }, now);
  assert.deepEqual(list.rows!.map(r => r.id), page.ids.map((x: unknown) => x ?? null), label + ' ids');
  assert.deepEqual(list.rows!.map(r => r.use && { net: r.use.net, used: r.use.used }), page.use, label + ' use');
  const t = list.totals;
  assert.deepEqual([t.pieces, t.issuedToKarigars, t.stillToIssue, t.fabricUsedM, t.wasteM, t.measured, t.skus, t.orders, t.fabrics],
    [page.pieces, page.issued, page.left, page.used, page.waste, page.measured, page.skus, page.orders, page.fabrics], label + ' totals');
  const k = list.counts!;
  assert.deepEqual([k.unused, k.part, k.used], [page.kinds.unused || 0, page.kinds.part || 0, page.kinds.used || 0], label + ' kinds');
  const w = buildCuttingIssue(regs, { ...q, view: 'wait', use: '', limit: MAX_LIMIT }, now);
  assert.deepEqual(w.lines!.map(e => ({ orderNo: e.orderNo, sku: e.sku, cut: e.cut, issued: e.issued, wait: e.wait, over: e.over, days: e.days, lastTxt: e.lastTxt })), page.wait, label + ' wait');
  assert.deepEqual([w.totals.waitingPieces, w.totals.issuedBeyondCutPieces], [page.waitSum, page.overSum], label + ' wait sums');
}

test('equals the page\'s pcutApply, pcutUseMap, pcutWaitRows on a fixed fixture', { skip: !havePage && 'page source not beside the backend' }, () => {
  const now = new Date(2026, 10, 15, 12, 0, 0).getTime();
  compare(REGS(), Q(), now, 'plain');
  compare(REGS(), Q({ use: 'part' }), now, 'part');
  compare(REGS(), Q({ plat: 'Amazon', q: 'voil' }), now, 'plat');
  compare(REGS(), Q({ d1: '2026-11-02', d2: '2026-11-06' }), now, 'dates');
});

test('equals the page on many random fixtures', { skip: !havePage && 'page source not beside the backend' }, () => {
  let seed = 4242;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const orders = ['AMZ-1', 'amz-1', ' SHP-2', 'SPY-3', 'ONL-4', 'B2B-5', 'ZED-6', '', undefined], skus = ['S1', 's1', 'S2', 'S3', '', undefined];
  const pcs = [10, 5, 0, '7', 'abc', 3.5, undefined, -2], arts = ['Quilt', 'Pillow', ' pillow', ''], whos = ['a@x.in', 'B@x.in', '', undefined];
  const now = new Date(2026, 11, 15, 12, 0, 0).getTime();
  for (let round = 0; round < 40; round++) {
    const cut: any = {}, base: any = {};
    const n = rnd(22);
    for (let i = 0; i < n; i++) {
      const id = rnd(9) ? 'c' + i : undefined;
      const row: any = { orderNo: orders[rnd(orders.length)], sku: skus[rnd(skus.length)], pieces: pcs[rnd(pcs.length)],
        cutDate: [`0${1 + rnd(9)}/1${rnd(2)}/2026, 0${rnd(6)}:30`, `${10 + rnd(18)}/11/2026`, '', undefined, 'junk'][rnd(5)], articleType: arts[rnd(arts.length)], color: ['Red', 'Blue'][rnd(2)], size: ['S', 'M'][rnd(2)],
        fabricWidth: ['Voil 92', 'Cotton 62', ''][rnd(3)], fabricUsed: [0, 10, '12', 'x', undefined][rnd(5)], fabricWaste: [0, 1, 2.5, undefined][rnd(4)],
        addedBy: whos[rnd(whos.length)], lastEditedBy: whos[rnd(whos.length)] };
      if (id) row.id = id;
      if (rnd(3) === 0) { row.rejected = [true, true, 'true', false][rnd(4)]; row.rejPieces = [1, 2, '3', 'q'][rnd(4)]; }
      cut['k' + i] = row;
    }
    for (let i = 0; i < rnd(14); i++) base['b' + i] = { id: 'b' + i, orderNo: orders[rnd(orders.length)], sku: skus[rnd(skus.length)], issuePieces: pcs[rnd(pcs.length)] };
    const q = Q({ use: ['', '', 'unused', 'part', 'used'][rnd(5)] as any, plat: ['', '', 'Amazon', 'Shopify', 'No order number', 'ZED'][rnd(6)], art: ['', '', 'Quilt', 'pillow'][rnd(4)],
      who: ['', '', 'a@x.in', 'b@x.in'][rnd(4)], q: ['', '', 'voil', 's1'][rnd(4)], d1: ['', '', '2026-11-03'][rnd(3)], d2: ['', '', '2026-11-20'][rnd(3)] });
    compare({ pt_cuttingData: cut, pt_baseData: base, pt_baseDone: {} } as any, q, now, 'round ' + round);
  }
});

/* ---- the service ---- */
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};

test('service: answers, keeps the registers 30 s, never throws', async () => {
  let t = NOW;
  const cache = cacheOf(REGS());
  const svc = new CuttingIssueService({ cache, now: () => t });
  const a: any = await svc.query({});
  assert.equal(a.ok, true); assert.equal(a.total, 5); assert.equal(a.totals.pieces, 48);
  const w: any = await svc.query({ view: 'wait' });
  assert.equal(w.ok, true); assert.equal(w.lines.length, 3);
  assert.equal(cache.calls, 1);
  t += 31_000; await svc.query({});
  assert.equal(cache.calls, 2);
  for (const bad of [5, [1], { limit: 0 }, { view: 'x' }]) { const r: any = await svc.query(bad); assert.equal(r.ok, false); assert.equal(typeof r.error, 'string'); }
});

test('service: a failed or incomplete read is refused, never served from an older copy', async () => {
  let t = NOW;
  const cache = cacheOf(REGS());
  const svc = new CuttingIssueService({ cache, now: () => t });
  assert.equal(((await svc.query({})) as any).ok, true);
  cache.failed = ['pt_baseData']; t += 31_000;
  const r: any = await svc.query({});
  assert.equal(r.ok, false); assert.match(r.error, /pt_baseData/);
  const first = new CuttingIssueService({ cache: cacheOf({}, { complete: false }), now: () => t });
  const r2: any = await first.query({});
  assert.equal(r2.ok, false); assert.match(r2.error, /incomplete/);
  cache.failed = []; t += 31_000;
  assert.equal(((await svc.query({})) as any).ok, true);          // recovers on the next good read
});
