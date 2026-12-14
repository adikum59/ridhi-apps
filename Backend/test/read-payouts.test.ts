import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { checkQuery, buildPayouts, payoutRegisters, payRows, PayoutsService, payoutsPaths, MAX_LIMIT, type PayoutQuery } from '../src/erp/reads/payouts.ts';

const CC = 'Company Contractor', EC = 'External Contractor';
const q = (o: Partial<PayoutQuery> = {}): PayoutQuery => ({ month: '2026-11', kind: 'cc', period: 3, employee: '', q: '', offset: 0, limit: MAX_LIMIT, ...o });

/* ---- fixture registers (raw, as the cache holds them) ---- */
const RATES = [
  ['Shirt', 'Cotton', 'M', CC, '10.5', '5'],          // exact
  ['', 'Cotton', 'L', CC, '9', 'NA'],                  // step 2: subtype + size
  ['', 'Linen', '', CC, '7.25', ''],                   // step 3: subtype only
  ['Shirt', 'Silk', 'L', EC, '20', ''],
  ['Shirt', 'Cotton', 'M', EC, '12', ''],
  ['Kurta', 'Bad', 'S', CC, 'abc', ''],                // text rate counts 0
  ['Kurta', '', 'S', CC, '99', ''],                    // no subtype: dropped on load
];
const OPEN = {
  b1: { id: 'b1', empType: CC, empName: 'Pradeep', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: 10, receivingDate: '05/11/2026, 10:30' },
  b2: { id: 'b2', empType: CC, empName: 'Pradeep', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: '7', receivingDate: '20/11/2026' },
  b3: { id: 'b3', empType: CC, empName: 'Sunita', articleType: 'Pillow', articleSubtype: 'Satin', size: 'S', receivedPieces: 5, receivingDate: '16/11/2026, 09:00' },   // no matching rate
  b4: { id: 'b4', empType: CC, empName: 'Sunita', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'L', receivedPieces: 3, receivingDate: '15/11/2026, 23:59' },    // step 2
  b5: { id: 'b5', empType: CC, empName: 'Ravi', articleType: 'Top', articleSubtype: 'Linen', size: 'XL', receivedPieces: 4, receivingDate: '2026-11-30' },              // step 3, ISO date
  b6: { id: 'b6', empType: CC, empName: 'Ravi', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: 0, receivingDate: '05/11/2026' },           // 0 pieces: skipped
  b7: { id: 'b7', empType: CC, empName: 'Ravi', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: 8, receivingDate: '' },                      // not received: skipped
  b8: { id: 'b8', empType: CC, empName: 'Ravi', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: 8, receivingDate: '30/10/2026' },            // other month
  b9: { id: 'b9', empType: EC, empName: 'Vendor X', articleType: 'Shirt', articleSubtype: 'Silk', size: 'L', receivedPieces: 6, receivingDate: '03/11/2026' },
  b10: { id: 'b10', empType: EC, empName: 'Vendor Y', articleType: 'Shirt', articleSubtype: 'Silk', size: 'L', receivedPieces: 4, receivingDate: '18/11/2026' },        // same EC line, other half
  b11: { id: 'b11', empType: 'Other', empName: 'Zed', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: 9, receivingDate: '05/11/2026' },
  b12: { id: 'b12', empType: CC, empName: 'Meera', articleType: 'Kurta', articleSubtype: 'Bad', size: 'S', receivedPieces: 2, receivingDate: '07/11/2026' },               // text rate
  b13: { id: 'b13', empType: CC, empName: 'Pradeep', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: 3, receivingDate: '31/12/2026' },        // other month
};
const DONE = { '2026-11-02': { d1: { id: 'd1', empType: CC, empName: 'Pradeep', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: 4, receivingDate: '02/11/2026' } } };
const ADV = [{ empName: 'Pradeep', ym: '2026-11', amount: '100.50' }, { empName: ' pradeep ', ym: '2026-11', amount: 50 }, { empName: 'Sunita', ym: '2026-11', amount: 25 }, { empName: 'Sunita', ym: '2026-10', amount: 999 }];
const JC = {
  c1: { id: 'c1', status: 'closed', closedAt: '2026-11-20T06:30:00Z', debit: { empType: CC, empName: 'Pradeep', amount: -52.5, pcs: -5, rate: 10.5, sku: 'SK1', oldRecv: 15, newRecv: 10, size: 'M', subtype: 'Cotton', articleType: 'Shirt' } },
  c2: { id: 'c2', status: 'open', closedAt: '2026-11-20T06:30:00Z', debit: { empType: CC, empName: 'Pradeep', amount: -9, pcs: -1, rate: 9, sku: 'SK2', oldRecv: 2, newRecv: 1 } },
  c3: { id: 'c3', status: 'closed', closedAt: '2026-12-01T06:30:00Z', debit: { empType: CC, empName: 'Pradeep', amount: 10, pcs: 1, rate: 10, sku: 'SK3', oldRecv: 1, newRecv: 2 } },
};
const RAW = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  pt_baseData: OPEN, pt_baseDone: DONE, pt_rateList: RATES, pt_advances: ADV, pt_payoutFreezes: {}, pt_jwCorrReqs: JC, ...extra,
});
const answer = (o: Partial<PayoutQuery> = {}, raw = RAW()) => buildPayouts(payoutRegisters(raw), q(o));

/* ---- the page's own functions, run as they are written (skipped when the page source is not beside the backend) ---- */
const PAGE = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const havePage = ['core/database-read.js', 'people-pay/finance-hr.js', 'people-pay/payouts.js'].every(f => existsSync(join(PAGE, f)));
function pageEngine(raw: Record<string, any>, merged: any) {
  const ctx: any = vm.createContext({ console });
  const dr = readFileSync(join(PAGE, 'core/database-read.js'), 'utf8');
  vm.runInContext(dr.slice(dr.indexOf('function ptList(raw)'), dr.indexOf('/** Fill a <select>')), ctx);
  vm.runInContext(readFileSync(join(PAGE, 'people-pay/finance-hr.js'), 'utf8'), ctx);
  vm.runInContext(readFileSync(join(PAGE, 'people-pay/payouts.js'), 'utf8'), ctx);
  ctx.__raw = raw; ctx.__base = merged;
  // ensureHr, lines 81-94, with what the cache holds
  vm.runInContext(`var PT = { base: ptList(__base) };
    HR.jwAdj = Object.values(__raw.pt_jwCorrReqs || {}).filter(q => q && q.status === 'closed' && q.debit && q.debit.amount);
    HR.rate = ptList(__raw.pt_rateList).map(hrRow).filter(x => x.length && x[1]);
    HR.freezes = __raw.pt_payoutFreezes || {}; HR.adv = ptList(__raw.pt_advances);`, ctx);
  return (kind: 'cc' | 'ec', per: number, ym: string, who = '', search = '') => {
    ctx.__a = [kind, per, ym, who, search];
    return JSON.parse(vm.runInContext(`(() => { const [kind, per, ym, who, search] = __a; const [yr, mo] = ym.split('-').map(Number);
      const empType = PAY_TYPES[kind];
      const all = payRows(empType, per, yr, mo);
      const rows = all.filter(r => !who || r.empName === who)
        .filter(r => !search || [r.empName, r.articleType, r.subtype, r.size].join(' ').toLowerCase().includes(search))
        .sort((a, b) => String(a.empName || '').localeCompare(String(b.empName || '')) || String(a.articleType || '').localeCompare(String(b.articleType || '')));
      return JSON.stringify({ rows: rows.map(r => ({ empName: r.empName, articleType: r.articleType, subtype: r.subtype, size: r.size,
          recvPcs: r.recvPcs, rate: r.rate == null ? null : r.rate, amount: r.amount, ...(r.adj ? { adj: String(r.adj), note: r.note } : {}) })),
        pcs: rows.reduce((s, r) => s + r.recvPcs, 0), amt: rows.reduce((s, r) => s + r.amount, 0),
        frozen: payFrozen(empType, yr, mo, per), noRate: rows.filter(r => r.rate === 0).length, adv: payAdvanceTotal(ym), one: who ? payAdvance(who, ym) : null }); })()`, ctx));
  };
}
import { mergeBase } from '../src/erp/order-alerts.ts';
const FREEZE_RAW = (): Record<string, unknown> => RAW({
  pt_payoutFreezes: {
    [CC + '|2026-11']: { frozen: { 1: true, 2: false }, periods: {
      1: [{ empName: 'Pradeep', articleType: 'Shirt', subtype: 'Cotton', size: 'M', recvPcs: 14, rate: 9, amount: 126 },     // settled at an older rate 9
          { empName: 'Gone', articleType: 'Shirt', subtype: 'Cotton', size: 'M', recvPcs: 2, rate: 9, amount: 18 }],
      2: [{ empName: 'Never', articleType: 'x', subtype: 'y', size: 'z', recvPcs: 1, rate: 1, amount: 1 }] } },                // half 2 not frozen: not used
    [EC + '|2026-11']: { periods: { 1: [{ articleType: 'Shirt', subtype: 'Silk', size: 'L', recvPcs: 6, rate: 20, amount: 120 }] } },   // legacy: no frozen map = frozen
  },
});

/* ---- the question ---- */
test('the question is checked; bad input is refused in plain words', () => {
  assert.match((checkQuery(null) as any).error, /object/);
  assert.match((checkQuery('2026-11') as any).error, /object/);
  assert.match((checkQuery([]) as any).error, /object/);
  assert.match((checkQuery({}) as any).error, /month is needed/);
  assert.match((checkQuery({ month: '2026-13' }) as any).error, /2026-11/);
  assert.match((checkQuery({ month: '2026-1' }) as any).error, /2026-11/);
  assert.match((checkQuery({ month: '26-11' }) as any).error, /2026-11/);
  assert.match((checkQuery({ month: '1999-11' }) as any).error, /year/);
  assert.match((checkQuery({ month: '2026-11', kind: 'vendor' }) as any).error, /kind/);
  assert.match((checkQuery({ month: '2026-11', period: 4 }) as any).error, /period/);
  assert.match((checkQuery({ month: '2026-11', period: 'x' }) as any).error, /period/);
  assert.match((checkQuery({ month: '2026-11', employee: 'x'.repeat(201) }) as any).error, /too long/);
  assert.match((checkQuery({ month: '2026-11', kind: 'ec', employee: 'Ravi' }) as any).error, /Company Contractor/);
  assert.match((checkQuery({ month: '2026-11', q: 'x'.repeat(201) }) as any).error, /search/);
  assert.match((checkQuery({ month: '2026-11', limit: MAX_LIMIT + 1 }) as any).error, /limit/);
  assert.match((checkQuery({ month: '2026-11', limit: 0 }) as any).error, /limit/);
  assert.match((checkQuery({ month: '2026-11', offset: 1.5 }) as any).error, /offset/);
  assert.match((checkQuery({ month: '2026-11', offset: -1 }) as any).error, /offset/);
  const ok: any = checkQuery({ month: ' 2026-11 ', q: '  Shirt ', employee: 'Pradeep', period: '1', kind: 'CC' });
  assert.deepEqual([ok.q.month, ok.q.q, ok.q.employee, ok.q.period, ok.q.kind, ok.q.limit, ok.q.offset], ['2026-11', 'shirt', 'Pradeep', 1, 'cc', MAX_LIMIT, 0]);
  assert.deepEqual([(checkQuery({ month: '2026-02' }) as any).q.period, (checkQuery({ month: '2026-02' }) as any).q.kind], [3, 'cc']);
});

test('the registers the read needs: the payout ones, none of the employee-list ones', () => {
  assert.deepEqual([...payoutsPaths].sort(), ['pt_advances', 'pt_baseData', 'pt_baseDone', 'pt_jwCorrReqs', 'pt_payoutFreezes', 'pt_rateList']);
  assert.ok(!payoutsPaths.includes('pt_empList'));
});

/* ---- the lines, worked by hand ---- */
test('full month CC by hand: received pieces dated by receiving date, rate by the port, amount = pieces * rate, no rounding', () => {
  const a = answer();
  const by = (n: string, art: string) => a.rows.find(r => r.empName === n && r.articleType === art)!;
  // Pradeep Shirt/Cotton/M: 10 (5 Nov) + 7 (20 Nov, text "7") + 4 (done, 2 Nov) = 21 at 10.5; the 0-piece, undated, October, December rows are out
  assert.deepEqual([by('Pradeep', 'Shirt').recvPcs, by('Pradeep', 'Shirt').rate, by('Pradeep', 'Shirt').amount], [21, 10.5, 220.5]);
  // Sunita Shirt/Cotton/L: 15 Nov 23:59 is first half, rate from step 2 (9) -> 27
  assert.deepEqual([by('Sunita', 'Shirt').recvPcs, by('Sunita', 'Shirt').rate, by('Sunita', 'Shirt').amount], [3, 9, 27]);
  // Sunita Pillow/Satin/S: no rate row -> rate 0, amount 0, still a line, counted in noRate
  assert.deepEqual([by('Sunita', 'Pillow').recvPcs, by('Sunita', 'Pillow').rate, by('Sunita', 'Pillow').amount], [5, 0, 0]);
  // Ravi Top/Linen/XL: step 3 (subtype only, 7.25) on 30 Nov (ISO date) -> 29
  assert.deepEqual([by('Ravi', 'Top').recvPcs, by('Ravi', 'Top').rate, by('Ravi', 'Top').amount], [4, 7.25, 29]);
  // Meera: rate text "abc" -> 0
  assert.deepEqual([by('Meera', 'Kurta').rate, by('Meera', 'Kurta').amount], [0, 0]);
  assert.equal(a.rows.some(r => r.empName === 'Zed' || r.empName === 'Vendor X'), false);
  // the correction (closed 20 Nov): its own line, key apart; the open one (c2) and the December one (c3) are not here
  const adj = a.rows.filter(r => r.adj);
  assert.equal(adj.length, 1);
  assert.deepEqual([adj[0]!.adj, adj[0]!.articleType, adj[0]!.recvPcs, adj[0]!.amount, adj[0]!.rate], ['c1', 'Debit — paid more earlier', -5, -52.5, 10.5]);
  assert.match(adj[0]!.note!, /SK1 \(Cotton M\) was entered as 15 received but 10 was right — paid 5 piece\(s\) more earlier, so Rs\.52\.50 is taken off\./);
  assert.equal(a.summary.lines, 6);
  assert.equal(a.summary.pieces, 21 + 3 + 5 + 4 + 2 - 5);
  assert.equal(a.summary.payout, 220.5 + 27 + 0 + 29 + 0 - 52.5);
  assert.equal(a.noRate, 2);
  assert.equal(a.frozen, false);
  // sorted by name then article (the page's order)
  assert.deepEqual(a.rows.map(r => r.empName + '/' + r.articleType), ['Meera/Kurta', 'Pradeep/Debit — paid more earlier', 'Pradeep/Shirt', 'Ravi/Top', 'Sunita/Pillow', 'Sunita/Shirt']);
  assert.deepEqual(a.employees, ['Meera', 'Pradeep', 'Ravi', 'Sunita']);
});

test('fortnights: 1st-15th and 16th-end split on the receiving day; 15 Nov 23:59 is the first half', () => {
  const h1 = answer({ period: 1 }), h2 = answer({ period: 2 });
  assert.deepEqual(h1.rows.filter(r => !r.adj).map(r => r.empName + ':' + r.recvPcs).sort(), ['Meera:2', 'Pradeep:14', 'Sunita:3']);
  assert.deepEqual(h2.rows.filter(r => !r.adj).map(r => r.empName + ':' + r.recvPcs).sort(), ['Pradeep:7', 'Ravi:4', 'Sunita:5']);
  assert.deepEqual(h2.rows.filter(r => r.adj).map(r => r.adj), ['c1']);   // closed 20 Nov: second half
  assert.equal(h1.advance, null);                                          // advances come off the full month only
});

test('EC is pooled by article, not by person', () => {
  const a = answer({ kind: 'ec' });
  assert.equal(a.rows.length, 1);
  assert.deepEqual([a.rows[0]!.articleType, a.rows[0]!.recvPcs, a.rows[0]!.rate, a.rows[0]!.amount], ['Shirt', 10, 20, 200]);
  assert.deepEqual(a.employees, []);
  assert.equal(a.advance, null);
});

test('advances: the whole month only, whole-month total (not by person), net payable; one person on request', () => {
  const a = answer();
  assert.equal(a.advance, 100.5 + 50 + 25);
  assert.equal(a.net, a.summary.payout - 175.5);
  const p = answer({ employee: 'Pradeep' });
  assert.equal(p.advance, 175.5);                 // as the page: the total of the month, whatever the person filter
  assert.equal(p.employeeAdvance, 150.5);         // the page's payAdvance(name): names compared trimmed, lower case
  assert.equal(answer({ month: '2026-10' }).advance, 999);
});

test('employee and search filters; paging works over the filtered lines; totals cover every filtered line', async () => {
  const p = answer({ employee: 'Pradeep' });
  assert.deepEqual(p.rows.map(r => r.empName), ['Pradeep', 'Pradeep']);
  assert.equal(p.summary.pieces, 21 - 5);
  const s = answer({ q: 'pillow' });
  assert.deepEqual(s.rows.map(r => r.articleType), ['Pillow']);
  assert.equal(answer({ employee: 'Nobody' }).rows.length, 0);
  const svc = new PayoutsService({ cache: { data: RAW() as any, complete: true, refresh: async () => [] } });
  const r: any = await svc.query({ month: '2026-11', limit: 2, offset: 1 });
  assert.equal(r.ok, true);
  assert.deepEqual([r.total, r.rows.length, r.offset, r.summary.lines], [6, 2, 1, 6]);
  assert.deepEqual(r.rows.map((x: any) => x.empName), ['Pradeep', 'Pradeep']);
  assert.equal(r.summary.payout, answer().summary.payout);
});

/* ---- frozen payouts ---- */
test('a frozen half returns its settled rows, whatever the rate list says now', () => {
  const raw = FREEZE_RAW();
  const a = answer({ period: 1 }, raw);
  assert.equal(a.frozen, true);
  assert.deepEqual(a.rows.map(r => [r.empName, r.recvPcs, r.rate, r.amount]), [['Gone', 2, 9, 18], ['Pradeep', 14, 9, 126]]);
  assert.equal(a.summary.payout, 144);
  // half 2 is NOT frozen (frozen map says false) although rows exist: worked out live
  const h2 = answer({ period: 2 }, raw);
  assert.equal(h2.frozen, false);
  assert.equal(h2.rows.some(r => r.empName === 'Never'), false);
  assert.equal(h2.rows.some(r => r.empName === 'Pradeep'), true);
  // legacy record with no frozen map and a periods entry: frozen
  const ec = answer({ kind: 'ec', period: 1 }, raw);
  assert.deepEqual([ec.frozen, ec.rows[0]!.amount], [true, 120]);
  assert.equal(answer({ kind: 'ec', period: 2 }, raw).frozen, false);
});

test('full month with one half frozen: frozen amount kept, live half added; the same line at two rates is "mixed" (null)', () => {
  const a = answer({ period: 3 }, FREEZE_RAW());
  assert.equal(a.frozen, false);   // frozen only when BOTH halves are
  const pr = a.rows.find(r => r.empName === 'Pradeep' && r.articleType === 'Shirt')!;
  // frozen half 14 pcs / Rs.126 (rate 9) + live half 7 pcs at 10.5 = 73.5 -> 21 pcs, 199.5, rates differ -> null
  assert.deepEqual([pr.recvPcs, pr.amount, pr.rate], [21, 199.5, null]);
  assert.equal(a.rows.find(r => r.empName === 'Gone')!.rate, 9);       // only in the frozen half: its own rate
  assert.equal(a.noRate, 1);                                            // only Sunita's Pillow (second half); mixed (null) is not a missing rate
  const bothFrozen = RAW({ pt_payoutFreezes: { [CC + '|2026-11']: { frozen: { 1: true, 2: true }, periods: { 1: [], 2: [] } } } });
  assert.equal(answer({ period: 3 }, bothFrozen).frozen, true);
  assert.deepEqual(answer({ period: 3 }, bothFrozen).rows, []);
});

/* ---- equal to the page's own functions ---- */
for (const [label, kind, per, who, search] of [
  ['CC full month', 'cc', 3, '', ''], ['CC first half', 'cc', 1, '', ''], ['CC second half', 'cc', 2, '', ''],
  ['EC full month', 'ec', 3, '', ''], ['CC one employee', 'cc', 3, 'Sunita', ''], ['CC search', 'cc', 3, '', 'cotton'],
] as const) {
  for (const [what, raw] of [['live', RAW()], ['frozen', FREEZE_RAW()]] as const) {
    test(`same as the page's own payRows/renderPayout (${what}): ${label}`, { skip: !havePage && 'page source not beside the backend' }, () => {
      const merged = mergeBase(raw.pt_baseData, raw.pt_baseDone);
      const page = pageEngine(raw as any, merged)(kind, per, '2026-11', who, search);
      const mine = buildPayouts(payoutRegisters(raw), q({ kind, period: per, employee: who, q: search }));
      assert.deepEqual(JSON.parse(JSON.stringify(mine.rows)), page.rows);
      assert.equal(mine.summary.pieces, page.pcs);
      assert.equal(mine.summary.payout, page.amt);
      assert.equal(mine.frozen, page.frozen);
      assert.equal(mine.noRate, page.noRate);
      if (kind === 'cc' && per === 3) {
        const net = page.adv > 0 ? [page.adv, page.amt - page.adv] : [null, null];
        assert.deepEqual([mine.advance, mine.net], net);
      }
      if (who) assert.equal(mine.employeeAdvance, page.one);
    });
  }
}

test('the page\'s floating-point result is kept (3 * 10.1 is not rounded to 30.3)', () => {
  const raw = RAW({ pt_baseData: { x: { id: 'x', empType: CC, empName: 'A', articleType: 'T', articleSubtype: 'S', size: 'M', receivedPieces: 3, receivingDate: '04/11/2026' } }, pt_baseDone: null,
    pt_rateList: [['T', 'S', 'M', CC, '10.1', '']], pt_jwCorrReqs: {} });
  assert.equal(answer({}, raw).rows[0]!.amount, 3 * 10.1);
  assert.notEqual(answer({}, raw).rows[0]!.amount, 30.3);
});

test('dates are read in India time: a no-zone date-time, a day-first text and an ISO date give the India day', () => {
  const mk = (d: string) => ({ pt_baseData: { x: { id: 'x', empType: CC, empName: 'A', articleType: 'T', articleSubtype: 'S', size: 'M', receivedPieces: 1, receivingDate: d } }, pt_baseDone: null,
    pt_rateList: [['T', 'S', 'M', CC, '1', '']], pt_jwCorrReqs: {}, pt_advances: [], pt_payoutFreezes: {} });
  const days = (d: string, per: 1 | 2) => buildPayouts(payoutRegisters(mk(d)), q({ period: per })).rows.length;
  assert.equal(days('2026-11-15T23:59', 1), 1);                      // 15 Nov 23:59 India: first half
  assert.equal(days('2026-11-16T00:00', 2), 1);
  assert.equal(days('2026-11-15T20:00:00Z', 2), 1);                  // 16 Nov 01:30 India
  assert.equal(days('30/11/2026, 23:59', 2), 1);
  assert.equal(days('31/11/2026', 2), 0);                            // 31 Nov is 1 Dec: another month (as the page's Date does)
  assert.equal(days('not a date', 1) + days('not a date', 2), 0);
});

/* ---- the service: failures never throw, never a half answer ---- */
test('registers that could not be read: a plain-words answer, never a half one', async () => {
  const failed = new PayoutsService({ cache: { data: RAW() as any, complete: true, refresh: async () => ['pt_rateList'] } });
  const r: any = await failed.query({ month: '2026-11' });
  assert.equal(r.ok, false); assert.match(r.error, /registers could not be read.*pt_rateList/);
  const incomplete = new PayoutsService({ cache: { data: {} as any, complete: false, refresh: async () => [] } });
  const r2: any = await incomplete.query({ month: '2026-11' });
  assert.equal(r2.ok, false); assert.match(r2.error, /first read incomplete/);
  const boom = new PayoutsService({ cache: { data: {} as any, complete: true, refresh: async () => { throw new Error('db down'); } } });
  const r3: any = await boom.query({ month: '2026-11' });
  assert.equal(r3.ok, false); assert.match(r3.error, /db down/);
  const bad: any = await boom.query({ month: 'nope' });
  assert.equal(bad.ok, false); assert.match(bad.error, /month/);
  assert.equal(((await boom.query(undefined)) as any).ok, false);
});

test('a refresh that fails after a good one is refused, not answered from the older copy', async () => {
  let t = 0, fail = false, reads = 0;
  const svc = new PayoutsService({ now: () => t, maxAgeMs: 30_000,
    cache: { data: RAW() as any, complete: true, refresh: async () => { reads++; return fail ? ['pt_baseData'] : []; } } });
  assert.equal(((await svc.query({ month: '2026-11' })) as any).ok, true);
  t = 10_000; assert.equal(((await svc.query({ month: '2026-11' })) as any).ok, true);
  assert.equal(reads, 1);                       // fresh enough: no new read
  t = 40_000; fail = true;
  const r: any = await svc.query({ month: '2026-11' });
  assert.equal(r.ok, false); assert.equal(reads, 2);
  fail = false; t = 41_000;
  assert.equal(((await svc.query({ month: '2026-11' })) as any).ok, true);   // recovers
});

test('two requests at once share one refresh', async () => {
  let reads = 0;
  const svc = new PayoutsService({ cache: { data: RAW() as any, complete: true, refresh: async () => { reads++; await new Promise(r => setTimeout(r, 10)); return []; } } });
  const [a, b]: any[] = await Promise.all([svc.query({ month: '2026-11' }), svc.query({ month: '2026-11', kind: 'ec' })]);
  assert.deepEqual([a.ok, b.ok, reads], [true, true, 1]);
});

test('a broken figure refuses the whole answer', async () => {
  // an infinite rate text, a frozen line with a text amount, a frozen half that is not a list
  const inf = RAW({ pt_rateList: [['Shirt', 'Cotton', 'M', CC, 'Infinity', '']] });
  const frozenBad = RAW({ pt_payoutFreezes: { [CC + '|2026-11']: { frozen: { 1: true }, periods: { 1: [{ empName: 'A', recvPcs: 1, rate: 1, amount: 'abc' }] } } } });
  const notList = RAW({ pt_payoutFreezes: { [CC + '|2026-11']: { frozen: { 1: true }, periods: { 1: { oops: 1 } } } } });
  for (const [raw, re] of [[inf, /not a number/], [frozenBad, /not a number/], [notList, /not a list/]] as const) {
    const svc = new PayoutsService({ cache: { data: raw as any, complete: true, refresh: async () => [] } });
    const r: any = await svc.query({ month: '2026-11' });
    assert.equal(r.ok, false); assert.match(r.error, re); assert.equal(r.rows, undefined);
  }
});

test('empty and odd registers give an empty, valid payout (not an error)', async () => {
  const svc = new PayoutsService({ cache: { data: { pt_baseData: null, pt_baseDone: null, pt_rateList: null, pt_advances: null, pt_payoutFreezes: null, pt_jwCorrReqs: null } as any, complete: true, refresh: async () => [] } });
  const r: any = await svc.query({ month: '2026-11' });
  assert.equal(r.ok, true); assert.deepEqual([r.total, r.summary.payout, r.advance, r.frozen], [0, 0, null, false]);
  assert.deepEqual(payRows(payoutRegisters({ pt_payoutFreezes: [1, 2], pt_jwCorrReqs: 'x', pt_rateList: 'x' }), CC, 3, 2026, 11), []);
});
