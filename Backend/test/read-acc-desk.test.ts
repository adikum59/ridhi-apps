import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { AccDeskService, accDeskPaths, buildAccDesk, checkAccQuery, accRegisters, ptList, inRange, MAX_LIMIT } from '../src/erp/reads/acc-desk.ts';
import { accBalances, accOutWith, accKnown, accMove, accLow, accCode } from '../src/erp/rules-biz/accessories-stock.ts';

process.env.TZ = 'Asia/Kolkata';       // the page runs in India; its dates are the browser's local time

/* ---------------- the page's own code, run as written (skipped when the page source is not beside the backend) ---------------- */
const PAGE = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const FILES = ['inventory/accessories.js', 'core/database-read.js'];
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

interface PageFx { items: any; ledger: any }
interface Ui { view: string; q: string; cat: string; d1: string; d2: string }
function page(fx: PageFx, ui: Ui) {
  const a = src('inventory/accessories.js'), d = src('core/database-read.js');
  const el = (value = '') => ({ value, innerHTML: '', textContent: '', className: '', title: '', classList: { toggle() {} } });
  const els: Record<string, any> = { acView: el(ui.view), acQ: el(ui.q), acCat: el(ui.cat), acD1: el(ui.d1), acD2: el(ui.d2), acDLab: el(), acMsg: el(), acTable: el(), acKpis: el() };
  const ctx: any = vm.createContext({ console, $: (id: string) => els[id] || null, ptEmpty() {}, esc: (s: unknown) => String(s), nf: (v: unknown) => String(v) });
  vm.runInContext([upto(a, 'const ACC_SIGN = {', '};'), line(a, 'const accCat = it'), line(a, 'const accUnit = it'), line(a, 'const accReturnable = it'),
    line(a, 'const accWho = r'), line(a, 'const accSign = tt'), line(a, 'const accKnown = tt'), line(a, 'const accQty = r'), line(a, 'const accMove = r'),
    line(a, 'const accCode = c'), fn(a, 'function accBalances()'), line(a, 'const accLow = it'), fn(a, 'function accOutWith()'), fn(a, 'function renderAcc()'),
    fn(d, 'function ptList(raw)'), fn(d, 'function ptDtMs(s)'), line(d, 'const ptDate = s'), fn(d, 'function ptInRange(when, d1, d2)'), line(d, 'const ptRangeOf = (a, b)'),
    'let ACC = { items: null, ledger: null, err: "", busy: false, at: "", shown: [] };'].join('\n'), ctx);
  ctx.__i = JSON.parse(JSON.stringify(fx.items ?? null)); ctx.__l = JSON.parse(JSON.stringify(fx.ledger ?? null));
  vm.runInContext('ACC.items = ptList(__i); ACC.ledger = ptList(__l); renderAcc();', ctx);
  const kpis: Record<string, string> = {};
  for (const m of String(els.acKpis.innerHTML).matchAll(/<div class="v"[^>]*>([^<]*)<\/div><div class="l">([^<]*)<\/div>/g)) kpis[m[2]!] = m[1]!;
  return { shown: JSON.parse(JSON.stringify(vm.runInContext('ACC.shown', ctx))) as any[], kpis,
    low: (b: any) => vm.runInContext(`accLow(${JSON.stringify(b)})`, ctx) as number,
    outWith: () => JSON.parse(JSON.stringify(vm.runInContext('accOutWith()', ctx))) as any[],
    balances: () => JSON.parse(JSON.stringify(vm.runInContext('accBalances()', ctx))) as any[] };
}

/* ---------------- fixtures ---------------- */
const ITEMS = () => ({
  a: { code: '12', name: 'Zip 12 inch', category: 'Zipper', unit: 'pcs', reorderLevel: 500 },
  b: { code: 'T-WHITE', name: 'Thread White', category: 'Thread', unit: 'reel', reorderLevel: '50' },
  c: { code: 'CUTTER-01', name: 'Rotary cutter', category: 'Tool', unit: 'pcs', reorderLevel: 2 },
  d: { code: 'L-CARE', name: 'Care label', category: 'Label', reorderLevel: null },
  e: { code: 'SCISSOR', name: 'Scissors', category: 'Other', returnable: true },
});
const LEDGER = () => ({
  l1: { _id: 'l1', txnType: 'OPENING', itemCode: '12', qty: 1000, date: '2026-10-01' },
  l2: { _id: 'l2', txnType: 'OUT', itemCode: '12', qty: 400, date: '2026-10-05', issuedTo: 'Ramesh' },
  l3: { _id: 'l3', txnType: 'OUT', itemCode: '12 ', qty: '150', date: '05/10/2026, 11:30', issuedTo: 'ramesh' },
  l4: { _id: 'l4', txnType: 'RETURN', itemCode: '12', qty: 20, date: '2026-10-07', issuedTo: 'Ramesh' },
  l5: { _id: 'l5', txnType: 'OPENING', itemCode: 'T-WHITE', qty: 200, date: '2026-10-01' },
  l6: { _id: 'l6', txnType: 'OUT', itemCode: 't-white', qty: 180, date: '2026-10-09', issuedTo: 'Packing' },
  l7: { _id: 'l7', txnType: 'OUT', itemCode: 'CUTTER-01', qty: 1, date: '2026-10-09', issuedTo: 'Sita' },
  l8: { _id: 'l8', txnType: 'ADJUST', itemCode: 'L-CARE', qty: -20, date: '2026-10-10' },
  l9: { _id: 'l9', txnType: 'IN', itemCode: 'L-CARE', qty: 5000, date: '2026-10-02' },
  m1: { _id: 'm1', txnType: 'IN', itemCode: 'GHOST', qty: 7, date: '2026-10-03' },                       // a code nobody entered: orphan
  m2: { _id: 'm2', txnType: 'FOO', itemCode: 'SCISSOR', qty: 9, date: '2026-10-03' },                    // unknown type: counted as a movement, moves nothing
  m3: { _id: 'm3', txnType: 'OUT', itemCode: 'SCISSOR', qty: 'abc', date: 'garbage', issuedTo: '' },     // no number, no name, no date
  m4: { _id: 'm4', txnType: 'OUT', itemCode: 'SCISSOR', qty: 2, issuedTo: 'Sita', auto: true },
});

/* ---------------- a small seeded generator for the random fixtures ---------------- */
function rng(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; }
function randomFx(seed: number): { fx: PageFx; ui: Ui } {
  const R = rng(seed), pick = <T,>(a: readonly T[]): T => a[Math.floor(R() * a.length)]!, n = (m: number) => Math.floor(R() * m);
  const codes = ['12', '14', '7', 'T-RED', 'T-red', 'Cutter', 'cutter ', 'Label A', 'ZZ', '', 'a b', '3.5'];
  const cats = ['Zipper', 'Thread', 'Label', 'Tool', 'Packing', 'Other', '', ' Tool ', undefined];
  const items: any[] = Array.from({ length: n(9) }, () => {
    const it: any = { code: pick(codes), name: pick(['', 'Zip', 'Thread red', 'Cutter', undefined]), category: pick(cats), unit: pick(['pcs', 'reel', '', undefined]),
      reorderLevel: pick([undefined, null, 0, -3, 5, '40', 'x', 1200]) };
    if (R() < 0.3) it.returnable = pick([true, false, 'yes']);
    return it;
  });
  const types = ['OPENING', 'IN', 'OUT', 'RETURN', 'ADJUST', 'FOO', 'out', '', undefined];
  const dates = ['2026-10-01', '2026-10-15', '2026-11-03', '05/10/2026, 11:30', '9/11/2026', '2026-10-15T20:00:00Z', '2026-10-15T10:00', 'garbage', '', undefined, '2026-11-30T23:59:59'];
  const who = ['Ramesh', 'ramesh', 'Sita ', 'Packing', '', undefined, 'Ra|mesh'];
  const ledger: any[] = Array.from({ length: n(60) }, (_, i) => {
    const r: any = { _id: pick(['', 'id' + (i % 17), 'id' + i]), txnType: pick(types), itemCode: pick(codes), qty: pick([1, 5, 12, 100, '7', '2.5', -4, 0, 'x', undefined, 1e3]),
      date: pick(dates), issuedTo: pick(who), ref: pick(['', 'PO-1', 'AUTO · S1']), remarks: pick(['', 'for the week', 'given']) };
    if (R() < 0.15) r.auto = true;
    if (R() < 0.1) r.createdBy = 'a.b@x.com';
    return r;
  });
  const shape = (l: any[]) => (R() < 0.5 ? l : Object.fromEntries(l.map((x, i) => ['k' + i, x])));
  const fx = { items: R() < 0.1 ? null : shape(items), ledger: R() < 0.1 ? null : shape(ledger) };
  const ui: Ui = { view: pick(['stock', 'who', 'ledger']), q: pick(['', '', 'ram', 'zip', 't-red', 'week', 'po-1']), cat: pick(['', '', 'Zipper', 'Tool', 'Other', 'Thread']),
    d1: pick(['', '', '2026-10-05', '2026-10-15']), d2: pick(['', '', '2026-10-15', '2026-11-30']) };
  return { fx, ui };
}

/** the server's answer for a fixture and a screen state */
function server(fx: PageFx, ui: Ui) {
  const regs = accRegisters({ pt_accLedger: fx.ledger ?? null, pt_masters: { accessories: fx.items ?? null } });
  const c = checkAccQuery({ view: ui.view, q: ui.q, cat: ui.cat, d1: ui.d1, d2: ui.d2, limit: MAX_LIMIT });
  assert.ok('q' in c, JSON.stringify(c));
  return buildAccDesk(regs, c.q);
}

/** every figure the page shows for this state, against the server's */
function compare(fx: PageFx, ui: Ui, what: string) {
  const P = page(fx, ui), S = server(fx, ui);
  assert.equal(S.kpis.items, +P.kpis['Items']!, what + ' items');
  assert.equal(S.kpis.movements, +P.kpis['Movements']!, what + ' movements');
  assert.equal(S.kpis.inStock, +P.kpis['In stock']!, what + ' in stock');
  assert.equal(S.kpis.lowCount, +P.kpis['At or below re-order level']!, what + ' low');
  assert.equal(S.kpis.orphanCount, +P.kpis['Codes not in the master']!, what + ' orphans');
  assert.equal(S.kpis.outWithPeople, +P.kpis['Out with people']!, what + ' out with people');
  assert.equal(S.kpis.peopleHolding, +P.kpis['People holding something']!, what + ' people');
  assert.equal(S.total, P.shown.length, what + ' row count');
  if (ui.view === 'stock') {
    const held = P.outWith().filter(e => !ui.cat || e.cat === ui.cat);
    S.rows.forEach((r: any, i) => {
      const b = P.shown[i];
      assert.equal(String(r.code), String(b.code), what + ' code ' + i);
      assert.equal(r.name, b.name); assert.equal(r.inQty, b.inQty); assert.equal(r.outQty, b.outQty); assert.equal(r.balance, b.qty);
      assert.equal(r.movements, b.n); assert.equal(r.orphan, !!b.orphan);
      assert.equal(r.reorderAt, b.orphan ? null : P.low(b), what + ' reorder');
      assert.equal(r.low, !b.orphan && b.qty <= P.low(b), what + ' low flag');
      const heldHere = held.filter(e => String(e.code).trim().toUpperCase() === String(b.code).trim().toUpperCase() && e.held > 0)
        .reduce((t, e) => t + e.held, 0);
      assert.equal(r.outWithPeople, heldHere, what + ' held ' + b.code);
    });
  } else if (ui.view === 'who') {
    S.rows.forEach((r: any, i) => {
      const e = P.shown[i];
      assert.deepEqual([r.who, r.code, r.name, r.kind, r.unit, r.returnable, r.issued, r.returned, r.held, r.movements, r.last],
        [e.who, e.code, e.name, e.cat, e.unit, e.returnable, e.out, e.back, e.held, e.n, e.last], what + ' who ' + i);
    });
  } else {
    S.rows.forEach((r: any, i) => {
      const e = P.shown[i];
      assert.equal(String(r.id ?? ''), String(e._id ?? e._key ?? ''), what + ' ledger id order ' + i);
      assert.deepEqual([r.date, r.txnType, r.itemCode, r.effect], [String(e.date ?? ''), e.txnType ?? '', e.itemCode ?? '', accMoveOf(P, e)], what + ' ledger ' + i);
    });
  }
}
const accMoveOf = (_P: unknown, e: any) => accMove(e);

const FIXED: Ui[] = [
  { view: 'stock', q: '', cat: '', d1: '', d2: '' }, { view: 'stock', q: 'zip', cat: '', d1: '', d2: '' }, { view: 'who', q: '', cat: '', d1: '', d2: '' },
  { view: 'who', q: 'sita', cat: '', d1: '', d2: '' }, { view: 'ledger', q: '', cat: '', d1: '', d2: '' }, { view: 'ledger', q: '', cat: '', d1: '2026-10-05', d2: '2026-10-09' },
  { view: 'ledger', q: 'sita', cat: '', d1: '', d2: '2026-10-09' }, { view: 'ledger', q: '', cat: '', d1: '2026-10-10', d2: '' },
];

/* the category filter reads each row's item; compare it through the page's own numbers, so no category-by-category helper is needed */
test('paths: the ledger and the masters', () => {
  assert.deepEqual([...accDeskPaths].sort(), ['pt_accLedger', 'pt_masters']);
});

test('hand-checked numbers (the fixed fixture)', () => {
  const S = server({ items: ITEMS(), ledger: LEDGER() }, { view: 'stock', q: '', cat: '', d1: '', d2: '' });
  const by = Object.fromEntries(S.rows.map((r: any) => [String(r.code), r]));
  assert.equal(by['12'].balance, 1000 - 400 - 150 + 20); assert.equal(by['12'].outWithPeople, 400 + 150 - 20);   // Ramesh and ramesh are one person
  assert.equal(by['12'].low, true);                                                                               // 470 is at or below its level of 500
  assert.equal(by['T-WHITE'].balance, 20); assert.equal(by['T-WHITE'].low, true);                                 // 20 <= its level of 50
  assert.equal(by['L-CARE'].balance, 4980);
  assert.equal(by['GHOST'].orphan, true); assert.equal(by['GHOST'].reorderAt, null);
  assert.equal(by['SCISSOR'].movements, 3);                                                                       // the unknown type counts as a movement
  assert.equal(by['SCISSOR'].balance, -2);                                                                        // OUT 2 (the OUT with no number is 0)
  assert.equal(S.kpis.orphanCount, 1);
  const W = server({ items: ITEMS(), ledger: LEDGER() }, { view: 'who', q: '', cat: '', d1: '', d2: '' });
  const ram = W.rows.find((r: any) => r.who === 'Ramesh' && r.code === '12') as any;
  assert.deepEqual([ram.issued, ram.returned, ram.held, ram.movements, ram.canTakeBack], [550, 20, 530, 3, true]);
  const nobody = W.rows.find((r: any) => r.who === '(nobody named)') as any;
  assert.equal(nobody.canTakeBack, false);
  assert.equal((W.rows.find((r: any) => r.code === 'SCISSOR' && r.who === 'Sita') as any).returnable, true);
});

test('server equals the page on the fixed fixture, every view', { skip: skipWhy }, () => {
  for (const ui of FIXED) compare({ items: ITEMS(), ledger: LEDGER() }, ui, JSON.stringify(ui));
  for (const cat of ['Zipper', 'Tool', 'Other']) compare({ items: ITEMS(), ledger: LEDGER() }, { view: 'stock', q: '', cat, d1: '', d2: '' }, 'cat ' + cat);
});

test('server equals the page on 40 random fixtures (stock, who, ledger, searches, kinds, dates)', { skip: skipWhy }, () => {
  const seen = { stock: 0, who: 0, ledger: 0 };
  for (let seed = 1; seed <= 40; seed++) {
    const { fx, ui } = randomFx(seed * 7919);
    seen[ui.view as keyof typeof seen]++;
    try { compare(fx, ui, 'seed ' + seed + ' ' + JSON.stringify(ui)); }
    catch (e: any) { e.message = `seed ${seed} ${JSON.stringify(ui)}: ` + e.message; throw e; }
  }
  assert.ok(seen.stock > 3 && seen.who > 3 && seen.ledger > 3, JSON.stringify(seen));
});

test('the page functions themselves: balances and who-has-what equal the ported ones', { skip: skipWhy }, () => {
  for (let seed = 100; seed < 140; seed++) {
    const { fx } = randomFx(seed);
    const P = page(fx, { view: 'stock', q: '', cat: '', d1: '', d2: '' });
    const items = ptList(fx.items), ledger = ptList(fx.ledger);
    assert.deepEqual(JSON.parse(JSON.stringify(accBalances(items, ledger))), P.balances(), 'balances seed ' + seed);
    assert.deepEqual(JSON.parse(JSON.stringify(accOutWith(items, ledger))), P.outWith(), 'outWith seed ' + seed);
  }
});

test('small rules: unknown types, codes, reorder level, date range', () => {
  assert.equal(accKnown('OUT'), true); assert.equal(accKnown('constructor'), false); assert.equal(accKnown(undefined), false);
  assert.equal(accCode(' ab '), 'AB'); assert.equal(accLow({ reorderLevel: '0' }), 1000); assert.equal(accLow({ reorderLevel: '7' }), 7);
  assert.equal(inRange('2026-10-05', '', ''), true); assert.equal(inRange('', '2026-10-01', ''), false);
  assert.equal(inRange('05/10/2026, 11:30', '2026-10-05', '2026-10-05'), true); assert.equal(inRange('06/10/2026, 00:00', '2026-10-05', '2026-10-05'), false);
  assert.equal(inRange('2026-10-05T23:59:59', '', '2026-10-05'), true);
  assert.deepEqual(ptList(null), []); assert.deepEqual(ptList([null, 1]), [1]); assert.deepEqual(ptList({ a: { x: 1 }, b: 5 }), [{ _key: 'a', x: 1 }, { _key: 'b', value: 5 }]);
  assert.throws(() => ptList('abc'), /not a list/);
});

test('query is checked in plain words', () => {
  const bad = (x: unknown, re: RegExp) => { const r: any = checkAccQuery(x); assert.match(String(r.error), re, JSON.stringify(x)); };
  bad([], /object/); bad({ view: 'x' }, /view must be/); bad({ d1: '2026-13-45' }, /d1 must look like/); bad({ d2: 'tomorrow' }, /d2 must look like/);
  bad({ limit: 0 }, /limit must be/); bad({ limit: MAX_LIMIT + 1 }, /limit must be/); bad({ offset: -1 }, /offset must be/); bad({ offset: 1.5 }, /offset must be/);
  bad({ q: 'x'.repeat(201) }, /too long/); bad({ cat: {} }, /must be text/);
  const ok: any = checkAccQuery(undefined); assert.equal(ok.q.view, 'stock'); assert.equal(ok.q.limit, 600);
  const ok2: any = checkAccQuery({ view: 'LEDGER', q: ' Ram ', d1: '2026-10-01' }); assert.deepEqual([ok2.q.view, ok2.q.q, ok2.q.d1], ['ledger', 'ram', '2026-10-01']);
});

test('registers: not read, wrong shape, too big are refused', () => {
  assert.throws(() => accRegisters({ pt_masters: {} }), /pt_accLedger/);
  assert.throws(() => accRegisters({ pt_accLedger: {} }), /pt_masters/);
  assert.throws(() => accRegisters({ pt_accLedger: 'x', pt_masters: {} }), /not a list/);
  assert.throws(() => accRegisters({ pt_accLedger: {}, pt_masters: [1] }), /not a record/);
  assert.throws(() => accRegisters({ pt_accLedger: Array.from({ length: 300_001 }, () => ({})), pt_masters: {} }), /more than/);
  const r = accRegisters({ pt_accLedger: null, pt_masters: null }); assert.deepEqual(r, { items: [], ledger: [] });
  const none = buildAccDesk(r, (checkAccQuery({}) as any).q); assert.equal(none.noMaster, true); assert.equal(none.total, 0);
});

test('a figure that is not a number is refused, not shown', () => {
  const regs = { items: [{ code: 'A' }], ledger: [{ txnType: 'IN', itemCode: 'A', qty: 1e308 }, { txnType: 'IN', itemCode: 'A', qty: 1e308 }] };   // the sum overflows
  assert.throws(() => buildAccDesk(regs, (checkAccQuery({}) as any).q), /not a number/);
});

/* ---------------- the service ---------------- */
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean; delay?: number; hang?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; if (o.hang) await new Promise(() => {}); if (o.delay) await new Promise(r => setTimeout(r, o.delay)); return c.failed; };
  return c;
};
const REGS = () => ({ pt_accLedger: LEDGER(), pt_masters: { accessories: ITEMS() } });

test('service: answers, pages, never throws, caches 30 s, shares one refresh', async () => {
  let t = 1_000_000;
  const cache = cacheOf(REGS(), { delay: 5 });
  const svc = new AccDeskService({ cache, now: () => t });
  const [a, b]: any[] = await Promise.all([svc.query({ view: 'ledger', limit: 5 }), svc.query({ view: 'who' }, 'x@y.com')]);
  assert.equal(cache.calls, 1);
  assert.equal(a.ok, true); assert.equal(a.rows.length, 5); assert.equal(a.total, 13); assert.equal(a.kpis.movements, 13); assert.equal(b.ok, true);
  const p2: any = await svc.query({ view: 'ledger', limit: 5, offset: 10 }); assert.equal(p2.rows.length, 3); assert.equal(p2.offset, 10);
  t += 29_000; await svc.query({}); assert.equal(cache.calls, 1);
  t += 2_000; await svc.query({}); assert.equal(cache.calls, 2);
  assert.equal(((await svc.query('nonsense')) as any).ok, false);
  assert.equal(((await svc.query({ view: 'bad' })) as any).ok, false);
});

test('service: a failed or incomplete read is refused, and an older copy is not served', async () => {
  let t = 1; const cache = cacheOf(REGS());
  const svc = new AccDeskService({ cache, now: () => t });
  assert.equal(((await svc.query({})) as any).ok, true);
  t += 60_000; cache.failed = ['pt_accLedger'];
  const r: any = await svc.query({}); assert.equal(r.ok, false); assert.match(r.error, /could not be read just now/);
  cache.failed = []; const again: any = await svc.query({}); assert.equal(again.ok, true);
  const inc = new AccDeskService({ cache: cacheOf(REGS(), { complete: false }) }); assert.equal(((await inc.query({})) as any).ok, false);
  const miss = new AccDeskService({ cache: cacheOf({ pt_masters: {} }) }); const m: any = await miss.query({}); assert.equal(m.ok, false); assert.match(m.error, /pt_accLedger/);
});

test('service: a read that hangs is cut off', async () => {
  const svc = new AccDeskService({ cache: cacheOf(REGS(), { hang: true }), refreshTimeoutMs: 30 });
  const r: any = await svc.query({}); assert.equal(r.ok, false); assert.match(r.error, /timed out/);
});

test('service: an answer that is too large is refused', async () => {
  const big = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => ['k' + i, { _id: 'k' + i, txnType: 'IN', itemCode: 'A', qty: 1, date: '2026-10-01', remarks: 'x'.repeat(1500) }]));
  const svc = new AccDeskService({ cache: cacheOf({ pt_accLedger: big, pt_masters: {} }) });
  const r: any = await svc.query({ view: 'ledger', limit: 2000 }); assert.equal(r.ok, false); assert.match(r.error, /too large/);
  const small: any = await svc.query({ view: 'ledger', limit: 50 }); assert.equal(small.ok, true);
});
