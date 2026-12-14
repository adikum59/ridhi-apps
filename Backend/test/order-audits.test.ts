process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import {
  chanOk, dailyAudit, dupCheck, renderDaily, renderDup, renderWeekly, toMs, verdict, weeklyAudit, NIGHTLY_DAILY_DAYS,
} from '../src/jobs/order-audits-checks.ts';
import {
  MAX_DOC_BYTES, alertText, auditDoc, auditsMode, checkArgs, diffDoc, errorDoc, makeOrderAuditsJob, shouldAlert, RENOTIFY_MS,
  type AuditsMode, type OrderAuditsDeps,
} from '../src/jobs/order-audits.ts';
import type { JobCtx } from '../src/lib/tasks.ts';
import type { FsDoc } from '../src/lib/doc-sink.ts';
import { FakeDb } from './fakes.ts';

const NOW = Date.UTC(2026, 10, 18, 6, 30);                  // Wed 18 Nov 2026 12:00 India; 17 Nov 22:30 in Los Angeles

/* ------------------------------------------------------------------ the .gs, run as written in a node:vm */

const GS = join(import.meta.dirname, '..', '..', 'Pricing-API');
const F = { audits: join(GS, 'OrderAudits.gs'), code: join(GS, 'Code.gs'), research: join(GS, 'Research.gs'), weekly: join(GS, 'WeeklyPpc.gs') };
const haveGs = Object.values(F).every(f => existsSync(f));
const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const slice = (src: string, name: string) => { const i = src.indexOf('function ' + name + '('); assert.ok(i >= 0, name); return src.slice(i, src.indexOf('\n}\n', i) + 3); };

const tagged = function (this: any, k: string, v: unknown) { const raw = this[k]; return raw instanceof Date ? { __date: raw.getTime() } : v; };
const real = (rows: any[][]) => rows.map(r => r.map(c => (c && typeof c === 'object' && '__date' in c ? new Date(c.__date) : c)));

function gsWorld(rows: any[][], caches: { daily: unknown; weekly: unknown }) {
  const lines: string[] = [];
  const ctx: any = vm.createContext({ console, __now: NOW, __log: (s: string) => lines.push(s), __rows: JSON.stringify(rows, tagged), __caches: JSON.stringify(caches) });
  vm.runInContext(`const RD = Date; Date = class extends RD { constructor(...a) { if (a.length === 0) super(__now); else super(...a); } static now() { return __now; } };
    const Logger = { log: (s) => __log(String(s)) };
    const Session = { getScriptTimeZone: () => 'Asia/Kolkata' };
    const Utilities = { formatDate: (d, tz, pat) => { if (pat !== 'yyyy-MM-dd') throw new Error('pattern ' + pat);
      return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d); } };
    const ORDERS_DATA_IDS = ['A', 'B']; const ORDERS_PT = 'America/Los_Angeles'; const ORDERS_CHANNELS = ['amazon.com'];
    const NIGHTLY_DAILY_DAYS = 800; const WEEKLY_WEEKS = 26;
    const __data = JSON.parse(__rows, (k, v) => v && typeof v === 'object' && '__date' in v ? new Date(v.__date) : v);
    const __cc = JSON.parse(__caches);
    function cacheRead_(name) { return __cc[name] || null; }
    const SpreadsheetApp = { openById: () => ({ getSheetByName: (n) => n === 'Orders' ? { getLastRow: () => __data.length + 1, getLastColumn: () => 10,
      getRange: (r, c, nr, nc) => ({ getValues: () => __data.slice(r - 2, r - 2 + nr).map(x => x.slice(0, nc)) }) } : null }) };`, ctx);
  const code = read(F.code), research = read(F.research), weekly = read(F.weekly);
  vm.runInContext(slice(code, 'chanOk_'), ctx);
  vm.runInContext(slice(research, 'toMs_'), ctx);
  vm.runInContext(slice(weekly, 'weekKeyOf_'), ctx);
  vm.runInContext(slice(weekly, 'weeklyKeys_'), ctx);
  vm.runInContext(read(F.audits), ctx);
  return {
    ctx,
    run(expr: string): string[] { lines.length = 0; vm.runInContext(expr, ctx); return [...lines]; },
    eval: (expr: string) => JSON.parse(vm.runInContext(`JSON.stringify(${expr})`, ctx) ?? 'null'),
  };
}

const lit = (v: unknown) => (v === undefined ? 'undefined' : JSON.stringify(v));
/** The log's own words use a few characters the file stores badly (✅ — ·); whatever they are, a run of them counts as one. */
const norm = (ls: string[]) => ls.map(l => l.replace(/[^\x00-\x7f]+/g, '~'));

function compareAll(label: string, rowsT: any[][], caches: { daily: unknown; weekly: unknown }) {
  const rows = real(rowsT), w = gsWorld(rowsT, caches);
  for (const ix of [0, 1]) {
    const brand = ix === 0 ? 'SP' : 'CPC';
    for (const days of [undefined, 5, 400, 9999, 0, 'x'])
      assert.deepEqual(norm(renderDup(dupCheck(rows, brand, NOW, days))), norm(w.run(`ordersDupCheck(${ix}, ${lit(days)})`)), `${label} dup ${brand} ${lit(days)}`);
    for (const days of [undefined, 7, 30, 900, 0])
      assert.deepEqual(norm(renderDaily(dailyAudit(rows, caches.daily, brand, NOW, days))), norm(w.run(`dailyAudit(${ix}, ${lit(days)})`)), `${label} daily ${brand} ${lit(days)}`);
    for (const weeks of [undefined, 4, 10, 200, 0])
      assert.deepEqual(norm(renderWeekly(weeklyAudit(rows, caches.weekly, brand, NOW, weeks))), norm(w.run(`weeklyAudit(${ix}, ${lit(weeks)})`)), `${label} weekly ${brand} ${lit(weeks)}`);
  }
}

/* ------------------------------------------------------------------ fixtures */

const FIX: any[][] = [
  ['O1', '', '2026-11-10', '', 'B0AAAAAAA1', 1, 100, 'Shipped', 'Amazon.com', ''],
  ['O1', '', '2026-11-10', '', 'B0AAAAAAA1', 1, 100, 'Shipped', 'Amazon.com', ''],            // the same line again
  ['O2', '', '2026-11-10', '', 'B0AAAAAAA1', 2, 50, 'Shipped', '', ''],                        // no channel: kept
  ['O3', '', '2026-11-10', '', 'B0AAAAAAA2', 1, 70, 'Cancelled', 'Amazon.com', ''],            // cancelled: out
  ['O4', '', '2026-11-10', '', 'B0AAAAAAA2', 1, 80, 'Shipped', 'Amazon.com', 'MCF'],          // MCF: out
  ['O5', '', '2026-11-11', '', 'B0AAAAAAA2', 1, 1000, 'Shipped', 'Amazon.com.mx', ''],         // pesos, not dollars
  ['O6', '', '2026-11-11', '', 'B0AAAAAAA2', 3, 30, 'Shipped', 'amazon.com ', ''],
  ['O7', '', '2026-01-01', '', 'B0AAAAAAA2', 3, 999, 'Shipped', 'Amazon.com', ''],             // long ago: outside every short window
];

function mkRnd(seed: number) { let s = seed; return (n: number) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % n; }; }
const CH = ['', 'Amazon.com', 'amazon.com ', 'Amazon.com.mx', 'amazon.ca', 'AMAZON.COM', null, 'Amazon.com'];
const ST = ['', 'Shipped', 'Cancelled', 'cancelled', 'Pending', 'Shipped'];
const MC = ['', '', '', 'MCF', 'mcf', 'FBA'];
const ASINS = ['B0AAAAAAA1', 'b0aaaaaaa2 ', '1234567890', 'B0AAAAAAA3', '', '  ', 'B0AAAAAAA4'];

function dateCell(rnd: (n: number) => number, back: number): unknown {
  const ms = NOW - rnd(back) * 864e5 - rnd(86400) * 1000, k = rnd(12);
  if (k === 0) return '';
  if (k === 1) return 'x';
  if (k === 2) return { __date: ms };
  if (k === 3) return new Date(ms).toISOString();
  if (k === 4) return 45000 + rnd(100);
  return new Date(ms).toISOString().slice(0, 10);
}
const rowOf = (rnd: (n: number) => number, back: number) => ['O' + rnd(60), '', dateCell(rnd, back), '', ASINS[rnd(ASINS.length)],
  [1, 2, '3', 'x', ''][rnd(5)], [10.5, 25, '40', 'x', '', 0, 100, 7.25, 1234.5][rnd(9)], ST[rnd(ST.length)], CH[rnd(CH.length)], MC[rnd(MC.length)]];

function cachesFor(rnd: (n: number) => number, rowsT: any[][]) {
  const rows = real(rowsT), f = [1, 1, 1, 1.5, 2, 0.5, 'skip'] as const;
  const d: any = {}, wk: any = {};
  for (const brand of ['SP', 'CPC'] as const) {
    d[brand] = {};
    for (const x of dailyAudit(rows, null, brand, NOW, NIGHTLY_DAILY_DAYS).days) {
      const k = f[rnd(f.length)];
      if (k !== 'skip') d[brand][x.day] = [rnd(5) === 0 ? String(x.sheet * k) : x.sheet * k, 1];
    }
    if (rnd(3) === 0) d[brand]['2026-01-01'] = [5, 1];
    wk[brand] = {};
    for (const x of weeklyAudit(rows, null, brand, NOW, 104).rows) {
      const k = f[rnd(f.length)];
      if (k !== 'skip') (wk[brand]['ZZZZZZZZZZ'] = wk[brand]['ZZZZZZZZZZ'] || {})[x.week] = [0, x.sheet * k];
      if (rnd(3) === 0) {
        const a = ASINS[rnd(3)].trim().toUpperCase();
        (wk[brand][a] = wk[brand][a] || {})[x.week] = [1, rnd(500)];
      }
    }
  }
  const at = rnd(4) === 0 ? undefined : '2026-11-17T01:00:00Z';
  const daily = rnd(8) === 0 ? null : rnd(8) === 1 ? { at, d: {} } : { at, d };
  const weekly = rnd(8) === 0 ? null : rnd(8) === 1 ? { at, rows: {} } : { at, rows: wk };
  return { daily, weekly };
}

/* ------------------------------------------------------------------ the checks against the .gs */

test('hand-checked: duplicates, the day split, the weekly total (blank channel kept; cancelled, MCF, pesos and old rows out)', () => {
  const rows = real(FIX);
  const dup = dupCheck(rows, 'SP', NOW);
  assert.deepEqual([dup.back, dup.rows, dup.dupRows], [60, 4, 1]);
  assert.deepEqual(dup.perDay, { '2026-11-10': 3, '2026-11-11': 1 });
  assert.deepEqual(dup.dupDay, { '2026-11-10': 1 });
  const good = { d: { SP: { '2026-11-10': [250, 3], '2026-11-11': [30, 3] } } };
  const day = dailyAudit(rows, good, 'SP', NOW);
  assert.deepEqual(day.days.map(x => [x.day, x.sheet, x.cache, x.off]), [['2026-11-10', 250, 250, false], ['2026-11-11', 30, 30, false]]);
  assert.deepEqual([day.bad, day.offRows, day.offChan], [0, 1, { 'Amazon.com.mx': 1000 }]);
  assert.deepEqual(verdict(day), { status: 'ok', headline: '2 day(s) match the cache' });
  const none = dailyAudit(rows, null, 'SP', NOW);
  assert.deepEqual([none.bad, none.cacheShape, none.cacheAt], [2, 'missing', 'never']);
  const wk = weeklyAudit(rows, { rows: { SP: { B0AAAAAAA1: { '2026-11-08': [3, 200] }, B0AAAAAAA2: { '2026-11-08': [3, 30] } } } }, 'SP', NOW);
  assert.deepEqual(wk.rows.map(x => [x.week, x.sheet, x.cache, x.off]), [['2026-11-08', 280, 230, true]]);
  assert.deepEqual(wk.asins['2026-11-08'].top.map(x => [x.a, x.s, x.k]), [['B0AAAAAAA1', 250, 200]]);
});

test('hand-checked against the .gs on the same rows (every line the editor log printed)', { skip: !haveGs && 'Pricing-API not beside the backend' }, () => {
  const daily = { at: '2026-11-17T01:00:00Z', d: { SP: { '2026-11-10': [250, 3], '2026-11-11': [60, 3] }, CPC: {} } };
  const weekly = { at: '2026-11-17T01:00:00Z', rows: { SP: { B0AAAAAAA1: { '2026-11-08': [3, 200] }, ZZZZZZZZZZ: { '2026-11-01': [0, 5] } }, CPC: {} } };
  compareAll('fixed', FIX, { daily, weekly });
  compareAll('fixed, no caches', FIX, { daily: null, weekly: null });
  compareAll('no rows', [], { daily, weekly });
});

test('equals the .gs on many random workbooks and caches', { skip: !haveGs && 'Pricing-API not beside the backend' }, () => {
  const rnd = mkRnd(20261118);
  for (let round = 0; round < 40; round++) {
    const rows = Array.from({ length: rnd(4) === 0 ? rnd(8) : rnd(250) }, () => rowOf(rnd, round % 3 ? 100 : 500));
    compareAll('round ' + round, rows, cachesFor(rnd, rows));
  }
});

test('the helpers equal the .gs: chanOk_, toMs_ (strings, numbers, real dates in the script zone)', { skip: !haveGs && 'Pricing-API not beside the backend' }, () => {
  const w = gsWorld([], { daily: null, weekly: null });
  const rnd = mkRnd(77);
  const cells: any[] = ['', null, undefined, 'amazon.com', ' Amazon.com ', 'AMAZON.COM.MX', 0, 'x', '2026-11-05', '2026-11-05T23:59:59Z', 'on 2026-1-5', 45000, true, '0000-00-00'];
  for (let i = 0; i < 40; i++) cells.push({ __date: NOW - rnd(400) * 864e5 - rnd(86400) * 1000 });
  for (const c of cells) {
    const isDate = c && typeof c === 'object';
    assert.equal(chanOk(c), w.eval(`chanOk_(${lit(c === undefined ? null : c)})`), 'chan ' + lit(c));
    if (c === undefined) continue;
    const expr = isDate ? `toMs_(new Date(${c.__date}))` : `toMs_(${lit(c)})`;
    assert.equal(toMs(isDate ? new Date(c.__date) : c), w.eval(expr), 'toMs ' + lit(c));
  }
});

test('checks: a row that is not a list is counted, a rows value that is not a list is refused', () => {
  const r = dupCheck([...real(FIX), 'junk', null, 5], 'SP', NOW);
  assert.equal(r.badRows, 3);
  assert.equal(r.rows, 4);
  for (const bad of [null, 'x', {}, 7]) {
    assert.throws(() => dupCheck(bad, 'SP', NOW), /not a list/);
    assert.throws(() => dailyAudit(bad, null, 'SP', NOW), /not a list/);
    assert.throws(() => weeklyAudit(bad, null, 'SP', NOW), /not a list/);
  }
});

test('verdicts: nothing to compare, a missing / unreadable / not-a-number cache are never "ok"', () => {
  const rows = real(FIX);
  assert.equal(verdict(dupCheck([], 'SP', NOW)).status, 'error');
  assert.equal(verdict(dupCheck(rows, 'SP', NOW)).status, 'fail');
  assert.equal(verdict(dailyAudit([], { d: {} }, 'SP', NOW)).status, 'error');
  assert.equal(verdict(dailyAudit(rows, 'junk', 'SP', NOW)).status, 'error');
  assert.equal(verdict(dailyAudit(rows, { d: 'junk' }, 'SP', NOW)).status, 'error');
  assert.equal(verdict(dailyAudit(rows, { d: { SP: { '2026-11-10': ['abc', 0] } } }, 'SP', NOW)).status, 'error');
  assert.match(verdict(dailyAudit(rows, null, 'SP', NOW)).headline, /never written/);
  assert.equal(verdict(weeklyAudit([], { rows: {} }, 'SP', NOW)).status, 'error');
  assert.equal(verdict(weeklyAudit(rows, [], 'SP', NOW)).status, 'error');
  assert.match(verdict(weeklyAudit(rows, null, 'SP', NOW)).headline, /never written/);
  assert.match(verdict(dailyAudit(rows, { d: { SP: { '2026-11-10': [999, 0], '2026-11-11': [30, 0] } } }, 'SP', NOW)).headline, /1 day\(s\) differ.*worst 2026-11-10 \(sheet 250, cache 999\)/);
});

/* ------------------------------------------------------------------ the job */

const OK_ROWS: any[][] = [
  ['A1', '', '2026-11-10', '', 'B0AAAAAAA1', 1, 100, 'Shipped', 'Amazon.com', ''],
  ['A2', '', '2026-11-10', '', 'B0AAAAAAA1', 1, 50, 'Shipped', 'Amazon.com', ''],
  ['A3', '', '2026-11-10', '', 'B0AAAAAAA1', 1, 25, 'Shipped', 'Amazon.com', ''],
  ['A4', '', '2026-11-11', '', 'B0AAAAAAA1', 1, 30, 'Shipped', 'Amazon.com', ''],
  ['A5', '', '2026-11-11', '', 'B0AAAAAAA1', 1, 20, 'Shipped', 'Amazon.com', ''],
];
const GOOD_DAILY = { at: '2026-11-17T01:00:00Z', d: { SP: { '2026-11-10': [175, 3], '2026-11-11': [50, 2] }, CPC: { '2026-11-10': [175, 3], '2026-11-11': [50, 2] } } };
const BAD_DAILY = { at: '2026-11-17T01:00:00Z', d: { SP: { '2026-11-10': [350, 3], '2026-11-11': [50, 2] }, CPC: GOOD_DAILY.d.CPC } };
const GOOD_WEEKLY = { at: '2026-11-17T01:00:00Z', rows: { SP: { B0AAAAAAA1: { '2026-11-08': [5, 225] } }, CPC: { B0AAAAAAA1: { '2026-11-08': [5, 225] } } } };

interface World {
  deps?: Partial<OrderAuditsDeps>;
  orders?: (brand: any) => Promise<unknown[][]>;
  daily?: unknown; weekly?: unknown;
  stored?: Record<string, any>;
  mode?: AuditsMode; envMode?: string;
}
function world(o: World = {}) {
  const clock = { t: NOW };
  const puts: FsDoc[][] = [], alerts: string[] = [], reads: string[] = [];
  const deps: OrderAuditsDeps = {
    orders: { rows: o.orders ?? (async () => OK_ROWS.map(r => [...r])) },
    caches: { read: async n => { reads.push(n); return n === 'daily' ? (o.daily === undefined ? GOOD_DAILY : o.daily) : (o.weekly === undefined ? GOOD_WEEKLY : o.weekly); } },
    sink: { put: async d => { puts.push(d); } },
    stored: { get: async p => (o.stored ?? {})[p] ?? null },
    alert: async t => { alerts.push(t); },
    mode: o.mode, sourceTimeoutMs: 1000,
    ...o.deps,
  };
  const ctx: JobCtx = { env: n => (n === 'ORDER_AUDITS_JOB' ? (o.envMode ?? '') : ''), db: new FakeDb(), now: () => clock.t, gateway: async () => { throw new Error('no amazon'); } };
  const job = makeOrderAuditsJob(deps);
  return { puts, alerts, reads, clock, ctx, job, run: (task: any = { job: 'order-audits' }) => job.run(task, ctx) as Promise<any> };
}
const byPath = (docs: FsDoc[]) => Object.fromEntries(docs.map(d => [d.p, d.v as any]));

test('mode: only the exact words dry and write switch it on; anything else is off', () => {
  assert.deepEqual([undefined, '', 'off', 'on', 'true', '1', 'writes', 'dry', 'write', ' Write ', 'DRY'].map(auditsMode), ['off', 'off', 'off', 'off', 'off', 'off', 'off', 'dry', 'write', 'write', 'dry']);
});

test('off (the default): nothing is read, written or told', async () => {
  const w = world({ envMode: '' });
  const r = await w.run();
  assert.equal(r.rows, 0); assert.match(r.details.skipped, /off/);
  assert.deepEqual([w.reads, w.puts, w.alerts], [[], [], []]);
  const typo = world({ envMode: 'yes' });
  assert.match((await typo.run()).details.skipped, /off/);
});

test('dry: works everything out, compares, writes NOTHING and tells NOBODY', async () => {
  const w = world({ mode: 'dry', daily: BAD_DAILY });
  const r = await w.run();
  assert.equal(r.rows, 0);
  assert.equal(r.details.wouldWrite, 6);
  assert.deepEqual(r.details.docs.map((d: any) => d.path).sort(), ['orderAudits/CPC_daily', 'orderAudits/CPC_dup', 'orderAudits/CPC_weekly', 'orderAudits/SP_daily', 'orderAudits/SP_dup', 'orderAudits/SP_weekly']);
  assert.ok(r.details.docs.every((d: any) => d.change === 'new'));
  assert.equal(r.details.failing, 1);
  assert.deepEqual(r.details.wouldAlert, ['orderAudits/SP_daily']);
  assert.deepEqual([w.puts, w.alerts], [[], []]);
});

test('dry: reports what differs from the stored documents, and "same" for what does not', async () => {
  const first = world({ mode: 'write' });
  await first.run();
  const stored = byPath(first.puts[0]);
  const same = await world({ mode: 'dry', stored }).run();
  assert.ok(same.details.docs.every((d: any) => d.change === 'same'), JSON.stringify(same.details.docs));
  const edited = { ...stored, 'orderAudits/SP_daily': { ...stored['orderAudits/SP_daily'], status: 'fail', summary: { ...stored['orderAudits/SP_daily'].summary, totS: 1 } } };
  const diff = await world({ mode: 'dry', stored: edited }).run();
  const sp = diff.details.docs.find((d: any) => d.path === 'orderAudits/SP_daily');
  assert.equal(sp.change, 'changed');
  assert.deepEqual(sp.fields, ['status', 'summary.totS']);
});

test('write: one put of six documents, ok, nobody told; documents are plain and carry the report lines', async () => {
  const w = world({ mode: 'write' });
  const r = await w.run();
  assert.equal(r.rows, 6);
  assert.equal(w.puts.length, 1);
  assert.ok(w.puts[0].every(d => d.k === 'put' && d.t === new Date(NOW).toISOString()));
  const docs = byPath(w.puts[0]);
  assert.deepEqual(Object.values(docs).map((d: any) => d.status), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
  assert.equal(docs['orderAudits/SP_daily'].summary.totS, 225);
  assert.ok(docs['orderAudits/SP_daily'].report[0].startsWith('workbook #0 (Ridhi)'));
  assert.equal(w.alerts.length, 0);
  for (const d of Object.values(docs)) assert.deepEqual(JSON.parse(JSON.stringify(d)), d);       // no NaN, no undefined
});

test('write: a failing check is written and told once; told again only after 24 h; a recovered one is not told', async () => {
  const stored: Record<string, any> = {};
  const w = world({ mode: 'write', daily: BAD_DAILY, stored });
  await w.run();
  assert.equal(w.alerts.length, 1);
  assert.match(w.alerts[0], /Ridhi daily: FAIL - 1 day\(s\) differ from the cache; worst 2026-11-10 \(sheet 175, cache 350\)/);
  assert.ok(!/CPC/.test(w.alerts[0]));
  const doc = byPath(w.puts[0])['orderAudits/SP_daily'];
  assert.equal(doc.status, 'fail'); assert.equal(doc.alertedAt, new Date(NOW).toISOString());
  Object.assign(stored, byPath(w.puts[0]));
  w.clock.t += 3_600_000;
  await w.run();
  assert.equal(w.alerts.length, 1);                                                      // an hour later: the same news, not repeated
  assert.equal(byPath(w.puts[1])['orderAudits/SP_daily'].alertedAt, new Date(NOW).toISOString());   // and the first time is remembered
  Object.assign(stored, byPath(w.puts[1]));
  w.clock.t += RENOTIFY_MS;
  await w.run();
  assert.equal(w.alerts.length, 2);                                                      // a day on: told again
  const fixed = world({ mode: 'write', stored: byPath(w.puts[2]) });
  await fixed.run();
  assert.equal(fixed.alerts.length, 0);
  assert.equal(byPath(fixed.puts[0])['orderAudits/SP_daily'].alertedAt, undefined);
});

test('shouldAlert / alertText / diffDoc as plain rules', () => {
  const doc = (status: string, extra: object = {}) => ({ v: 1, brand: 'SP', kind: 'daily', status, headline: 'h', at: 'x', summary: { a: 1 }, bad: [], report: [], ...extra }) as any;
  const t = Date.parse('2026-11-18T00:00:00Z');
  assert.equal(shouldAlert(doc('ok'), null, t), false);
  assert.equal(shouldAlert(doc('fail'), null, t), true);
  assert.equal(shouldAlert(doc('fail'), { status: 'ok' }, t), true);
  assert.equal(shouldAlert(doc('fail'), { status: 'fail' }, t), true);                    // never told: no alertedAt
  assert.equal(shouldAlert(doc('fail'), { status: 'fail', alertedAt: new Date(t - 1000).toISOString() }, t), false);
  assert.equal(shouldAlert(doc('error'), { status: 'fail', alertedAt: new Date(t - RENOTIFY_MS).toISOString() }, t), true);
  assert.equal(shouldAlert(doc('fail'), { status: 'fail', alertedAt: 'garbage' }, t), true);
  const text = alertText([doc('fail', { headline: 'one' }), doc('error', { kind: 'dup', error: 'it broke' })]);
  assert.match(text, /Ridhi daily: FAIL - one\nRidhi dup: ERROR - it broke/);
  assert.ok(alertText(Array.from({ length: 500 }, () => doc('fail', { headline: 'x'.repeat(100) }))).length <= 3000);
  assert.deepEqual(diffDoc(null, doc('ok')), { change: 'new', fields: [] });
  assert.deepEqual(diffDoc(doc('ok', { at: 'older', report: ['a'] }), doc('ok')), { change: 'same', fields: [] });
  assert.deepEqual(diffDoc(doc('ok'), doc('fail', { summary: { a: 2, b: 1 }, bad: [1], error: 'e' })).fields, ['status', 'summary.a', 'summary.b', 'bad', 'error']);
});

test('a source that fails: that brand\'s checks are errors, the other brand still runs, the documents are still written, the job fails and says so', async () => {
  const w = world({ mode: 'write', orders: async b => { if (b === 'CPC') throw new Error('Sheets 503: no'); return OK_ROWS; } });
  await assert.rejects(w.run(), /3 check\(s\) could not be made: CPC dup \(Sheets 503: no\)/);
  const docs = byPath(w.puts[0]);
  assert.deepEqual(Object.keys(docs).filter(k => docs[k].status === 'error').sort(), ['orderAudits/CPC_daily', 'orderAudits/CPC_dup', 'orderAudits/CPC_weekly']);
  assert.equal(docs['orderAudits/SP_dup'].status, 'ok');
  assert.match(w.alerts[0], /CPC dup: ERROR - Sheets 503: no/);
});

test('a source that never answers is given up on; an empty or oversized one is refused, not read as "clean"', async () => {
  const hang = world({ mode: 'write', orders: () => new Promise(() => undefined), deps: { sourceTimeoutMs: 20 } });
  await assert.rejects(hang.run(), /6 check\(s\) could not be made/);
  assert.match(byPath(hang.puts[0])['orderAudits/SP_dup'].error, /took longer than/);
  const empty = world({ mode: 'write', orders: async () => [] });
  await assert.rejects(empty.run(), /could not be made/);
  assert.match(byPath(empty.puts[0])['orderAudits/SP_dup'].error, /no rows/);
  const notList = world({ mode: 'write', orders: async () => ({}) as any });
  await assert.rejects(notList.run(), /could not be made/);
  const slowCache = world({ mode: 'write', deps: { caches: { read: () => new Promise(() => undefined) }, sourceTimeoutMs: 20 } });
  await assert.rejects(slowCache.run(), /4 check\(s\) could not be made/);
  const docs = byPath(slowCache.puts[0]);
  assert.equal(docs['orderAudits/SP_dup'].status, 'ok');                                    // the duplicate check needs no cache
  assert.match(docs['orderAudits/SP_daily'].error, /reading the daily cache took longer/);
});

test('an error never wipes a good stored result: the old numbers stay, only status / reason / time change', async () => {
  const old = { v: 1, brand: 'SP', kind: 'daily', status: 'ok', headline: 'fine', at: 'old', summary: { bad: 0, days: 2 }, bad: [], report: ['kept line'] };
  const w = world({ mode: 'write', orders: async () => { throw new Error('down'); }, stored: { 'orderAudits/SP_daily': old } });
  await assert.rejects(w.run(), /could not be made/);
  const d = byPath(w.puts[0])['orderAudits/SP_daily'];
  assert.deepEqual([d.status, d.error, d.summary, d.report], ['error', 'down', { bad: 0, days: 2 }, ['kept line']]);
  assert.equal(d.at, new Date(NOW).toISOString());
  assert.deepEqual(errorDoc('SP', 'dup', 't', 'x', null).summary, null);
  assert.equal(errorDoc('SP', 'dup', 't', 'x'.repeat(900), null).error!.length, 300);
});

test('documents that cannot be written fail the job (and the news is still sent); an alert that cannot be sent does not', async () => {
  const w = world({ mode: 'write', daily: BAD_DAILY, deps: { sink: { put: async () => { throw new Error('ERP data fs_docs_put took 3 of 6 documents'); } } } });
  await assert.rejects(w.run(), /not written: ERP data fs_docs_put took 3 of 6/);
  assert.equal(w.alerts.length, 1);
  const ok = await world({ mode: 'write', daily: BAD_DAILY, deps: { alert: async () => { throw new Error('telegram down'); } } }).run();
  assert.equal(ok.rows, 6); assert.equal(ok.details.alerted, 0);
  const noAlerter = await world({ mode: 'write', daily: BAD_DAILY, deps: { alert: undefined } }).run();
  assert.equal(noAlerter.rows, 6);
  const noStored = await world({ mode: 'write', daily: BAD_DAILY, deps: { stored: undefined } }).run();
  assert.equal(noStored.rows, 6);
});

test('a stored-document read that fails is reported and the run carries on as if nothing was stored', async () => {
  const w = world({ mode: 'dry', deps: { stored: { get: async () => { throw new Error('fs_get 500'); } } } });
  const r = await w.run();
  assert.equal(r.details.problems.length, 6);
  assert.match(r.details.problems[0], /fs_get 500/);
  assert.ok(r.details.docs.every((d: any) => d.change === 'new'));
});

test('one run at a time; the next run works after a failure', async () => {
  let release: (v: unknown[][]) => void = () => undefined;
  let calls = 0;
  const w = world({ mode: 'dry', orders: () => (calls++ === 0 ? new Promise(res => { release = res as any; }) : Promise.resolve(OK_ROWS)) });
  const first = w.run();
  const second = await w.run();
  assert.match(second.details.skipped, /still going/);
  release(OK_ROWS);
  await first;
  const again = world({ mode: 'write', orders: async () => { throw new Error('x'); } });
  await assert.rejects(again.run(), /could not be made/);
  await assert.rejects(again.run(), /could not be made/);                                  // not "still going"
});

test('a run over its time budget leaves the rest as errors instead of running on', async () => {
  const w = world({ mode: 'write', deps: { budgetMs: 1000 }, orders: async b => { w.clock.t += 600_000; return OK_ROWS; } });
  await assert.rejects(w.run(), /could not be made/);
  const docs = byPath(w.puts[0]);
  assert.equal(docs['orderAudits/SP_dup'].status, 'ok');
  assert.match(docs['orderAudits/CPC_dup'].error, /out of time/);
});

test('task: one brand, chosen kinds, a window; a typo or an out-of-range value is refused', async () => {
  const w = world({ mode: 'write' });
  await w.run({ job: 'order-audits', brand: 'CPC', args: { kinds: ['daily', 'dup'], days: 10 } });
  const docs = byPath(w.puts[0]);
  assert.deepEqual(Object.keys(docs).sort(), ['orderAudits/CPC_daily', 'orderAudits/CPC_dup']);
  assert.equal(docs['orderAudits/CPC_dup'].summary.back, 10);
  assert.deepEqual(w.reads, ['daily']);
  assert.deepEqual(checkArgs(undefined), { kinds: ['dup', 'daily', 'weekly'] });
  assert.deepEqual(checkArgs({ days: 7.9, weeks: 4 }), { kinds: ['dup', 'daily', 'weekly'], days: 7, weeks: 4 });
  for (const bad of [[], 'x', { dayz: 3 }, { days: 0 }, { days: '5' }, { days: NaN }, { days: 801 }, { weeks: 105 }, { kinds: [] }, { kinds: ['nope'] }, { kinds: 'dup' }])
    assert.throws(() => checkArgs(bad), undefined, JSON.stringify(bad));
  const refused = world({ mode: 'write' });
  await assert.rejects(refused.run({ job: 'order-audits', args: { dayz: 3 } }), /unknown arg/);
  assert.deepEqual(refused.puts, []);
});

test('a document is cut to a known size: long reports are cut, one too big is refused', () => {
  const rows = real(Array.from({ length: 400 }, (_, i) => ['O' + i, '', new Date(NOW - i * 864e5).toISOString().slice(0, 10), '', 'B0AAAAAAA1', 1, 10, 'Shipped', 'Amazon.com', '']));
  const doc = auditDoc(dailyAudit(rows, { d: {} }, 'SP', NOW, 400), '2026-11-18T00:00:00.000Z');
  assert.equal(doc.report.length, 151);
  assert.match(doc.report[150], /more line\(s\)/);
  assert.equal(doc.bad.length, 60);
  assert.ok(JSON.stringify(doc).length < MAX_DOC_BYTES);
  assert.throws(() => auditDoc({ ...dailyAudit(rows, null, 'SP', NOW), cacheAt: 'x'.repeat(MAX_DOC_BYTES) }, 't'), /larger than/);
});
