import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { CustomerOrdersService, buildCustomerOrders, checkCxQuery, amazonHave, customerOrdersPaths, MAX_LIMIT, MAX_LINES } from '../src/erp/reads/customer-orders.ts';

const Q = (o: any = {}) => { const c: any = checkCxQuery(o); assert.ok(c.q, JSON.stringify(c)); return c.q; };

/* Hand-checked: S1 India 6 (10 in, 4 out), Amazon 10 less 4 taken = 6; S2 India 3, Amazon 1 (fba, no totalStock); S3 nowhere; S9 is a 0-piece line. */
const ORDERS = () => ({
  a: { id: 'a', orderNo: 'O1', orderDate: '2026-12-01', channel: 'Shopify', sku: 's1', qty: '5', status: 'Open' },
  b: { id: 'b', orderNo: 'O2', orderDate: '2026-12-02', channel: 'Amazon', sku: 'S2', qty: 3 },
  c: { id: 'c', orderNo: 'O3', orderDate: '2026-12-03', channel: 'Shopify', sku: 'S3', qty: 2, status: 'Open' },
  d: { id: 'd', orderNo: 'O4', orderDate: '2026-11-30', channel: 'Amazon', sku: ' S1 ', qty: 4, status: 'Fulfilled-Amazon' },
  e: { id: 'e', orderNo: 'O5', orderDate: '2026-11-29', channel: 'Shopify', sku: 'S2', qty: 1, status: 'Fulfilled-India' },
  f: { id: 'f', orderNo: 'O6', orderDate: '2026-11-28', channel: '', sku: 'S9', qty: 0 },
});
const LEDGER = () => ({
  l1: { sku: 'S1', txnType: 'OPENING', qty: 10, createdAt: '2026-01-01' }, l2: { sku: 'S1', txnType: 'ISSUE', qty: 4, createdAt: '2026-02-01' },
  l3: { sku: 'S2', txnType: 'RECEIVE', qty: '3', createdAt: '2026-01-02' },
});
const AMZ = [{ sku: 'S1', totalStock: 10, fba: 99 }, { sku: 's2', fba: 1 }, { sku: 'S1', totalStock: 500 }];
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};
const REGS = () => ({ pt_cxOrders: ORDERS(), pt_fgiLedger: LEDGER() });

test('paths: the two registers', () => {
  assert.deepEqual([...customerOrdersPaths].sort(), ['pt_cxOrders', 'pt_fgiLedger']);
});

test('checkCxQuery: plain reasons', () => {
  assert.equal(Q().limit, MAX_LIMIT);
  assert.equal(Q({ q: '  AbC ' }).q, 'abc');
  for (const x of ['x', [1], { limit: 0 }, { limit: MAX_LIMIT + 1 }, { offset: -1 }, { offset: 1.5 }, { q: 'x'.repeat(201) }, { status: 'x'.repeat(201) }])
    assert.ok((checkCxQuery(x) as any).error, JSON.stringify(x));
});

test('hand-checked waterfall, with and without the Amazon snapshot', () => {
  const withA = buildCustomerOrders({ orders: ORDERS(), ledger: LEDGER(), amazon: amazonHave(AMZ) }, Q());
  assert.deepEqual(withA.kpis, { lines: 6, open: 4, fulfilled: 2, indiaCoversOpen: 3, fromAmz: 2, fromIndia: 1, nowhere: 1 });
  const byNo = Object.fromEntries(withA.rows.map(r => [r.orderNo, r]));
  assert.deepEqual([byNo.O1!.amazon, byNo.O1!.india, byNo.O2!.amazon, byNo.O2!.india, byNo.O3!.amazon, byNo.O3!.india], [6, 6, 1, 3, null, 0]);
  assert.deepEqual(withA.rows.map(r => r.orderNo), ['O3', 'O2', 'O1', 'O4', 'O5', 'O6']);           // newest first
  assert.deepEqual(withA.channels, ['Amazon', 'Shopify']);
  const none = buildCustomerOrders({ orders: ORDERS(), ledger: LEDGER(), amazon: null }, Q());
  assert.deepEqual(none.kpis, { lines: 6, open: 4, fulfilled: 2, indiaCoversOpen: 3, fromAmz: null, fromIndia: null, nowhere: null });
  assert.equal('amazon' in none.rows[0]!, false);
});

test('filters and paging', () => {
  const inp = { orders: ORDERS(), ledger: LEDGER(), amazon: amazonHave(AMZ) };
  assert.deepEqual(buildCustomerOrders(inp, Q({ status: 'Open' })).rows.map(r => r.orderNo), ['O3', 'O2', 'O1', 'O6']);
  assert.deepEqual(buildCustomerOrders(inp, Q({ channel: 'Amazon' })).rows.map(r => r.orderNo), ['O2', 'O4']);
  assert.deepEqual(buildCustomerOrders(inp, Q({ q: 'o5' })).rows.map(r => r.orderNo), ['O5']);
  const pg = buildCustomerOrders(inp, Q({ offset: 1, limit: 2 }));
  assert.equal(pg.total, 6); assert.deepEqual(pg.rows.map(r => r.orderNo), ['O2', 'O1']);
  // the tiles describe every line, not the filtered view (as on the page)
  assert.equal(buildCustomerOrders(inp, Q({ status: 'Cancelled' })).kpis.lines, 6);
});

test('refuses what it cannot read, in plain words', () => {
  const ok = { orders: ORDERS(), ledger: LEDGER(), amazon: null };
  assert.throws(() => buildCustomerOrders({ ...ok, orders: 'abc' }, Q()), /pt_cxOrders cannot be read/);
  assert.throws(() => buildCustomerOrders({ ...ok, ledger: 5 }, Q()), /pt_fgiLedger cannot be read/);
  assert.throws(() => buildCustomerOrders({ ...ok, orders: Array.from({ length: MAX_LINES + 1 }, () => ({})) }, Q()), /more than/);
  assert.throws(() => amazonHave([{ sku: 'A', totalStock: 'Infinity' }]), /not a number/);
  assert.deepEqual(buildCustomerOrders({ orders: null, ledger: null, amazon: null }, Q()).rows, []);
});

/* ---- against the page's own renderCx, fgiStock, replRowMap and ptList, run as written ---- */
const APP = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const CXJS = join(APP, 'orders/customer-orders.js'), FGJS = join(APP, 'inventory/finished-goods.js'), SHJS = join(APP, 'replenishment/shared-lookups.js');
const DBJS = join(APP, 'core/database-read.js'), GATES = join(APP, 'core/gates.js'), SETUP = join(APP, 'core/setup.js');
const havePage = [CXJS, FGJS, SHJS, DBJS, GATES, SETUP].every(f => existsSync(f));
const cut = (src: string, from: string, to: string) => { const a = src.indexOf(from); const b = src.indexOf(to, a); if (a < 0 || b < 0) throw new Error('page source moved: ' + from); return src.slice(a, b); };
const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

interface Fx { orders: any; ledger: any; repl: any[]; status: string; channel: string; q: string }
function pageCx(fx: Fx) {
  const cx = read(CXJS), fg = read(FGJS), sh = read(SHJS), db = read(DBJS), gates = read(GATES), setup = read(SETUP);
  const ctx: any = vm.createContext({ console });
  const els: Record<string, any> = {};
  ctx.$ = (id: string) => els[id] || (els[id] = { value: '', innerHTML: '', textContent: '', className: '' });
  ctx.$('cxStat').value = fx.status; ctx.$('cxChan').value = fx.channel; ctx.$('cxQ').value = fx.q;
  ctx.ptFillSelect = () => {}; ctx.ptEmpty = () => {}; ctx.ptImgCell = () => ''; ctx.ptImgFill = () => {}; ctx.ptImgPatch = () => {}; ctx.ME = { admin: false };
  vm.runInContext(setup.slice(setup.indexOf('const nf ='), setup.indexOf('\n', setup.indexOf('const esc =')) + 1), ctx);
  vm.runInContext(gates.slice(gates.indexOf('const obUC ='), gates.indexOf('\n', gates.indexOf('const obUC ='))), ctx);
  vm.runInContext(cut(db, 'function ptList(raw) {', '\n}\n') + '\n}', ctx);
  vm.runInContext(cut(fg, 'const fgiNum =', '\n') + '\n' + cut(fg, 'function fgiStock() {', 'const fgiOf'), ctx);
  vm.runInContext(cut(sh, 'function replRowMap() {', '\n}\n') + '\n}', ctx);
  vm.runInContext(cut(cx, 'const CX_STATUS =', '\n};\n') + '\n};', ctx);
  vm.runInContext(cut(cx, 'function renderCx() {', '/* ---- the decision ---- */'), ctx);
  ctx.__orders = JSON.stringify(fx.orders ?? null); ctx.__ledger = JSON.stringify(fx.ledger ?? null); ctx.__repl = JSON.stringify(fx.repl);
  vm.runInContext(`var CX = { rows: ptList(JSON.parse(__orders)), err: '', busy: false, at: '', shown: [] };
    var FGI = { rows: ptList(JSON.parse(__ledger)) }; var REPL = { SP: { rows: JSON.parse(__repl).filter(r => r.__b === 'SP') }, CPC: { rows: JSON.parse(__repl).filter(r => r.__b === 'CPC') } };
    renderCx();`, ctx);
  const kp = els.cxKpis.innerHTML as string, kpis: Record<string, number> = {};
  for (const m of kp.matchAll(/<div class="v"[^>]*>(.*?)<\/div><div class="l">(.*?)<\/div>/g)) kpis[m[2]!] = Number(m[1]!.replace(/,/g, ''));
  const body = (els.cxTable.innerHTML as string).split('<tbody>')[1] || '';
  const rows = body.split('<tr').filter(t => /<td class="frz"/.test(t)).map(t => {
    const no = /<td class="frz"[^>]*>(.*?)<\/td>/.exec(t)![1]!;
    const nums = [...t.matchAll(/<td class="num">(.*?)<\/td>/g)].map(m => m[1]!);
    const cell = (s: string) => (/not listed/.test(s) ? null : Number(s.replace(/<[^>]*>/g, '').replace(/,/g, '')));
    const qty = Number(/<td class="num" style="font-weight:700">(.*?)<\/td>/.exec(t)![1]!.replace(/,/g, ''));
    const pills = [...t.matchAll(/<span class="pill [^"]*">(.*?)<\/span>/g)].map(m => m[1]!);
    return [no, qty, cell(nums[0]!), cell(nums[1]!), pills[pills.length - 1]];
  });
  return { kpis, rows };
}
function mine(fx: Fx) {
  const have = amazonHave(fx.repl);
  const a = buildCustomerOrders({ orders: fx.orders, ledger: fx.ledger, amazon: have }, Q({ status: fx.status, channel: fx.channel, q: fx.q }));
  return { kpis: { Lines: a.kpis.lines, 'Still open': a.kpis.open, 'Amazon can cover': a.kpis.fromAmz, 'India can cover': a.kpis.fromIndia, 'Neither — needs making': a.kpis.nowhere, Fulfilled: a.kpis.fulfilled },
    rows: a.rows.map(r => [r.orderNo, r.qty, r.amazon, r.india, r.status]) };
}

test('equals the page\'s renderCx on a fixed fixture', { skip: !havePage && 'page source not beside the backend' }, () => {
  const fx: Fx = { orders: ORDERS(), ledger: LEDGER(), repl: AMZ.map(r => ({ ...r, __b: 'SP' })), status: '', channel: '', q: '' };
  const page = pageCx(fx);
  assert.deepEqual(mine(fx), page);
  assert.equal(page.kpis['Amazon can cover'], 2);               // incl. the 0-piece line (the page's quirk)
  assert.equal(page.rows.length, 6);
  const f2 = { ...fx, status: 'Open', channel: 'Shopify', q: 'o1' };
  assert.deepEqual(mine(f2), pageCx(f2));
});

test('equals the page on many random fixtures', { skip: !havePage && 'page source not beside the backend' }, () => {
  let seed = 4242;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const pick = <T>(a: T[]): T => a[rnd(a.length)]!;
  const skus = ['A1', 'a1', ' A2 ', 'B1', 'B2', 'C1', 'D1', '', 'E1'], statuses = ['Open', '', undefined, 'Fulfilled-Amazon', 'Fulfilled-India', 'Adjustment Raised', 'Cancelled', 'Production Raised'];
  const qtys: any[] = [1, 2, 5, '7', 'abc', 0, undefined, '3.9', -2, 100, '1,000'], chans = ['Shopify', 'Amazon', 'Myntra', '', undefined, ' Shopify '];
  const dates = ['2026-12-01', '2026-12-02', '2026-11-30', '', undefined, '2026-12-01'], ups = ['2026-12-05T10:00', '2026-12-05T11:00', undefined];
  for (let round = 0; round < 40; round++) {
    const list = Array.from({ length: rnd(25) }, (_, i) => ({ id: rnd(3) ? 'id' + i : undefined, orderNo: 'N' + rnd(30), orderDate: pick(dates), uploadedAt: pick(ups), channel: pick(chans), sku: pick(skus),
      qty: pick(qtys), status: pick(statuses), articleType: pick(['Cushion', 'Quilt', undefined]), color: pick(['Red', 'Blue', undefined]), size: pick(['S', 'M', undefined]), remarks: pick(['', 'rush', undefined]) }));
    const orders = rnd(2) ? list : Object.fromEntries(list.map((r, i) => ['k' + i, r]));
    const types = ['OPENING', 'RECEIVE', 'ISSUE', 'FBA', 'FBA_RETURN', 'TRANSFER_IN', 'RECEIPT_CONFIRM', 'WHAT'];
    const ledger = Array.from({ length: rnd(30) }, () => ({ sku: pick(skus), txnType: pick(types), qty: pick<any>([1, 5, '4', 'x', 12.5, undefined]), createdAt: pick(['2026-01-01', '2026-01-02', '2026-01-02', undefined]),
      confirmed: rnd(2) === 0, reversed: rnd(5) === 0 }));
    const repl = Array.from({ length: rnd(12) }, () => ({ sku: pick(skus), totalStock: pick<any>([undefined, 0, 4, '9', 'x', null, 1500]), fba: pick<any>([undefined, 2, '3', 'y']), __b: pick(['SP', 'CPC', 'SP']) }));
    // the page keeps the SP rows first, then CPC (replRowMap walks SP then CPC); give mine the rows in that same order
    const ordered = [...repl.filter(r => r.__b === 'SP'), ...repl.filter(r => r.__b === 'CPC')];
    const chan = rnd(3) ? '' : (list.find(r => r.channel && String(r.channel).trim())?.channel ?? '');
    const fx: Fx = { orders, ledger, repl: ordered, status: rnd(3) ? '' : pick(['Open', 'Cancelled', 'Fulfilled-Amazon']), channel: String(chan).trim(), q: rnd(3) ? '' : pick(['n1', 'rush', 'a1', 'red']) };
    assert.deepEqual(mine(fx), pageCx(fx), 'round ' + round + ' ' + JSON.stringify(fx).slice(0, 200));
  }
});

/* ---- the whole read ---- */
const NOW = new Date(2026, 11, 15, 10, 0, 0).getTime();
test('service: answers with the snapshot, and without when none is given or it fails', async () => {
  const a: any = await new CustomerOrdersService({ cache: cacheOf(REGS()), amazon: async () => AMZ, now: () => NOW }).query({});
  assert.equal(a.ok, true); assert.equal(a.amazonFrom, 'snapshot'); assert.equal(a.kpis.nowhere, 1); assert.equal(a.total, 6);
  const b: any = await new CustomerOrdersService({ cache: cacheOf(REGS()), now: () => NOW }).query({});
  assert.equal(b.ok, true); assert.equal(b.amazonFrom, 'none'); assert.equal(b.kpis.nowhere, null); assert.equal(b.kpis.indiaCoversOpen, 3);
  const c: any = await new CustomerOrdersService({ cache: cacheOf(REGS()), amazon: async () => { throw new Error('snapshot down'); }, now: () => NOW }).query({});
  assert.equal(c.ok, true); assert.equal(c.amazonFrom, 'none'); assert.match(c.amazonError, /snapshot down/);
  const d: any = await new CustomerOrdersService({ cache: cacheOf(REGS()), amazon: async () => [{ sku: 'A', totalStock: 'Infinity' }], now: () => NOW }).query({});
  assert.equal(d.amazonFrom, 'none'); assert.match(d.amazonError, /not a number/);
});

test('service: bad question, broken register and failed read are plain errors, never a throw', async () => {
  const svc = new CustomerOrdersService({ cache: cacheOf(REGS()), now: () => NOW });
  assert.equal(((await svc.query('x')) as any).ok, false);
  assert.equal(((await svc.query({ limit: 0 })) as any).ok, false);
  const broken: any = await new CustomerOrdersService({ cache: cacheOf({ pt_cxOrders: 'abc', pt_fgiLedger: {} }), now: () => NOW }).query({});
  assert.equal(broken.ok, false); assert.match(broken.error, /pt_cxOrders cannot be read/);
  const failed: any = await new CustomerOrdersService({ cache: cacheOf(REGS(), { failed: ['pt_cxOrders'] }), now: () => NOW }).query({});
  assert.equal(failed.ok, false); assert.match(failed.error, /pt_cxOrders/);
  const incomplete: any = await new CustomerOrdersService({ cache: cacheOf(REGS(), { complete: false }), now: () => NOW }).query({});
  assert.equal(incomplete.ok, false);
  const slow: any = await new CustomerOrdersService({ cache: { data: {}, complete: true, refresh: () => new Promise<string[]>(() => {}) } as any, refreshTimeoutMs: 20, now: () => NOW }).query({});
  assert.equal(slow.ok, false); assert.match(slow.error, /took longer/);
});

test('service: registers are read again only after 30 s; a failed refresh is refused, not served stale', async () => {
  let t = NOW;
  const cache = cacheOf(REGS());
  const svc = new CustomerOrdersService({ cache, now: () => t });
  await svc.query({}); await svc.query({});
  assert.equal(cache.calls, 1);
  t += 31_000; await svc.query({});
  assert.equal(cache.calls, 2);
  cache.failed = ['pt_fgiLedger']; t += 31_000;
  const a: any = await svc.query({});
  assert.equal(a.ok, false); assert.match(a.error, /pt_fgiLedger/);
  // two callers at once share one refresh
  const c2 = cacheOf(REGS()); const s2 = new CustomerOrdersService({ cache: c2, now: () => NOW });
  await Promise.all([s2.query({}), s2.query({}), s2.query({})]);
  assert.equal(c2.calls, 1);
});
