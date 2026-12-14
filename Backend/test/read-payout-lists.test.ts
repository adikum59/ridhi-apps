import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { checkListsQuery, buildRateList, buildExtraHours, buildSlip, employeeList, extraHoursList, extraHoursFreezes, PayoutListsService, payoutListsPaths, MAX_LIMIT, type ListsQuery } from '../src/erp/reads/payout-lists.ts';
import { payoutRegisters } from '../src/erp/reads/payouts.ts';
import { mergeBase } from '../src/erp/order-alerts.ts';

const CC = 'Company Contractor', EC = 'External Contractor';
const lq = (o: Partial<ListsQuery> = {}): ListsQuery => ({ view: 'rate', month: '', status: '', employee: '', q: '', offset: 0, limit: MAX_LIMIT, ...o });

/* ---- fixture registers (raw, as the cache holds them) ---- */
const RATES = [
  ['Shirt', 'Cotton', 'M', CC, '10.5', '5'],
  ['', 'Cotton', 'L', CC, '9', 'NA'],
  ['', 'Linen', '', CC, '7.25', ''],
  ['Shirt', 'Silk', 'L', EC, '20', ''],
  ['Shirt', 'Cotton', 'M', EC, '12', ''],
  ['Top', 'Satin', 'S', CC, '', ''],                    // no rate typed: 0
  ['Kurta', '', 'S', CC, '99', ''],                     // no subtype: dropped on load
];
const OPEN = {
  b1: { id: 'b1', empType: CC, empName: 'Pradeep', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: 10, receivingDate: '05/11/2026, 10:30' },
  b2: { id: 'b2', empType: CC, empName: 'Pradeep', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: '7', receivingDate: '20/11/2026' },
  b3: { id: 'b3', empType: CC, empName: 'Sunita', articleType: 'Pillow', articleSubtype: 'Satin', size: 'S', receivedPieces: 5, receivingDate: '16/11/2026, 09:00' },
  b4: { id: 'b4', empType: CC, empName: 'Sunita', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'L', receivedPieces: 3, receivingDate: '15/11/2026, 23:59' },
  b5: { id: 'b5', empType: CC, empName: 'Ravi', articleType: 'Top', articleSubtype: 'Linen', size: 'XL', receivedPieces: 4, receivingDate: '2026-11-30' },
  b6: { id: 'b6', empType: CC, empName: 'Ravi', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: 0, receivingDate: '05/11/2026' },
  b9: { id: 'b9', empType: EC, empName: 'Vendor X', articleType: 'Shirt', articleSubtype: 'Silk', size: 'L', receivedPieces: 6, receivingDate: '03/11/2026' },
  b12: { id: 'b12', empType: CC, empName: 'Meera', articleType: 'Kurta', articleSubtype: 'Bad', size: 'S', receivedPieces: 2, receivingDate: '07/11/2026' },
};
const DONE = { '2026-11-02': { d1: { id: 'd1', empType: CC, empName: 'Pradeep', articleType: 'Shirt', articleSubtype: 'Cotton', size: 'M', receivedPieces: 4, receivingDate: '02/11/2026' } } };
const ADV = [{ empName: 'Pradeep', ym: '2026-11', amount: '100.50' }, { empName: ' pradeep ', ym: '2026-11', amount: 50 }, { empName: 'Sunita', ym: '2026-11', amount: 25 },
  { empName: 'Ravi', ym: '2026-11', amount: 100 }, { empName: 'Sunita', ym: '2026-10', amount: 999 }];
const JC = {
  c1: { id: 'c1', status: 'closed', closedAt: '2026-11-20T06:30:00Z', debit: { empType: CC, empName: 'Pradeep', amount: -52.5, pcs: -5, rate: 10.5, sku: 'SK1', oldRecv: 15, newRecv: 10, size: 'M', subtype: 'Cotton', articleType: 'Shirt' } },
  c2: { id: 'c2', status: 'open', closedAt: '2026-11-20T06:30:00Z', debit: { empType: CC, empName: 'Pradeep', amount: -9, pcs: -1, rate: 9, sku: 'SK2', oldRecv: 2, newRecv: 1 } },
};
const EMP = [[CC, 'Pradeep', 'Stitching', '98000 11111'], [CC, 'Sunita', 'Finishing', ''], [EC, 'Vendor X', 'Outside', ''], ['x'], [CC, '', 'NoName', '']];
const EH = [
  { id: 'e1', date: '2026-11-05', empName: 'Pradeep', department: 'Stitching', fromTime: '18:00', toTime: '20:30', hours: 2.5, status: 'authorized', enteredBy: 'hr@x.com', remarks: 'rush' },
  { id: 'e2', date: '2026-11-12', empName: ' pradeep', department: 'Stitching', fromTime: '18:00', toTime: '19:30', hours: '1.5', enteredByName: 'Anil@x.com' },
  { id: 'e3', date: '2026-11-12', empName: 'Sunita', department: 'Finishing', hours: 3, status: 'authorized' },
  { id: 'e4', date: '2026-10-30', empName: 'Pradeep', hours: 4, status: 'authorized' },
  { id: 'e5', date: '2026-11-20', empName: 'Meera', department: 'Cutting', hours: 1, status: 'rejected', remarks: 'Late' },
];
const RAW = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  pt_baseData: OPEN, pt_baseDone: DONE, pt_rateList: RATES, pt_advances: ADV, pt_payoutFreezes: {}, pt_jwCorrReqs: JC,
  pt_empList: EMP, pt_extraHours: EH, pt_ehFreezes: { '2026-10': true }, ...extra,
});
const FREEZE_RAW = (): Record<string, unknown> => RAW({
  pt_payoutFreezes: { [CC + '|2026-11']: { frozen: { 1: true, 2: false }, periods: {
    1: [{ empName: 'Pradeep', articleType: 'Shirt', subtype: 'Cotton', size: 'M', recvPcs: 14, rate: 9, amount: 126 }], 2: [] } } },
});
const rate = (raw = RAW(), o: Partial<ListsQuery> = {}) => buildRateList(payoutRegisters(raw).rate, lq({ view: 'rate', ...o }));
const hours = (raw = RAW(), o: Partial<ListsQuery> = {}) => buildExtraHours(extraHoursList(raw.pt_extraHours), extraHoursFreezes(raw.pt_ehFreezes), lq({ view: 'eh', month: '2026-11', ...o }));
const slip = (who: string, raw = RAW(), month = '2026-11') =>
  buildSlip(payoutRegisters(raw), employeeList(raw.pt_empList), extraHoursList(raw.pt_extraHours), lq({ view: 'slip', month, employee: who }));
const svc = (raw: Record<string, unknown>) => new PayoutListsService({ cache: { data: raw as any, complete: true, refresh: async () => [] } });

/* ---- the page's own functions, run as they are written (skipped when the page source is not beside the backend) ---- */
const PAGE = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const havePage = ['core/database-read.js', 'people-pay/finance-hr.js', 'people-pay/payouts.js', 'people-pay/vendor-payout.js'].every(f => existsSync(join(PAGE, f)));
const nf = (v: unknown) => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US'));          // core/setup.js
const esc = (s: unknown) => String(s == null ? '' : s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]!));
function pageEngine(raw: Record<string, any>, ehMonth: string) {
  const ctx: any = vm.createContext({ console });
  const mk = () => ({ value: '', innerHTML: '', textContent: '', className: '', classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {}, onclick: null });
  const els: any = new Proxy({}, { get(t: any, k: string) { return (t[k] ??= mk()); } });
  // the <select> of the slip: a value that is not among its options becomes ''
  let opts: string[] = [''], val = '';
  els.hrSlipEmp = { classList: els.hrView.classList, get innerHTML() { return ''; }, set innerHTML(h: string) { opts = [''].concat([...h.matchAll(/<option value="([^"]*)"/g)].map(m => m[1]!)); },
    get value() { return val; }, set value(x: string) { val = opts.includes(x) ? x : ''; }, _force(x: string) { val = x; } };
  ctx.__els = els; ctx.__raw = raw; ctx.__nf = nf; ctx.__esc = esc;
  const dr = readFileSync(join(PAGE, 'core/database-read.js'), 'utf8');
  vm.runInContext(dr.slice(dr.indexOf('function ptList(raw)'), dr.indexOf('/** Fill a <select>')), ctx);
  vm.runInContext('function $(id) { return __els[id]; } const nf = __nf, esc = __esc; function ptEmpty() {} var ME = { admin: true }; function spIsVendor() { return false; }', ctx);
  vm.runInContext(readFileSync(join(PAGE, 'people-pay/finance-hr.js'), 'utf8'), ctx);
  vm.runInContext(readFileSync(join(PAGE, 'people-pay/payouts.js'), 'utf8'), ctx);
  const vp = readFileSync(join(PAGE, 'people-pay/vendor-payout.js'), 'utf8');
  vm.runInContext(vp.slice(vp.indexOf('function renderSlip()'), vp.indexOf("$('hrSlipPrint').onclick")), ctx);
  // ensureHr, lines 81-94, with what the cache holds (extra hours of one month, as the server's month filter)
  vm.runInContext(`var PT = { base: ptList(${JSON.stringify(mergeBase(raw.pt_baseData, raw.pt_baseDone))}) };
    HR.jwAdj = Object.values(__raw.pt_jwCorrReqs || {}).filter(q => q && q.status === 'closed' && q.debit && q.debit.amount);
    HR.rate = ptList(__raw.pt_rateList).map(hrRow).filter(x => x.length && x[1]);
    HR.emp = ptList(__raw.pt_empList).map(hrRow).filter(x => x.length && x[1]);
    HR.freezes = __raw.pt_payoutFreezes || {}; HR.adv = ptList(__raw.pt_advances);
    HR.freeze = __raw.pt_ehFreezes || {}; HR.eh = ptList(__raw.pt_extraHours).filter(r => String(r.date || '').slice(0, 7) === ${JSON.stringify(ehMonth)});
    HR.busy = false; HR.err = '';`, ctx);
  const metrics = (html: string) => Object.fromEntries([...html.matchAll(/<div class="v"[^>]*>([^<]*)<\/div><div class="l">([^<]*)<\/div>/g)].map(m => [m[2]!, m[1]!]));
  return {
    list(view: 'rate' | 'eh', search: string, status: string) {
      els.hrView.value = view; els.hrQ.value = search; els.hrEhStatus.value = status;
      vm.runInContext('renderHr()', ctx);
      return { rows: JSON.parse(vm.runInContext('JSON.stringify(HR.rows)', ctx)), tiles: metrics(els.hrKpis.innerHTML) };
    },
    slip(name: string, ym: string) {
      els.hrView.value = 'slip'; els.hrMonth.value = ym; els.hrSlipEmp._force(name);
      vm.runInContext('HR.rows = []; renderSlip()', ctx);
      const h: string = els.hrSlip.innerHTML;
      const pick = (re: RegExp) => (re.exec(h) || [])[1];
      const hrsNote = /Extra hours this month: (\S+) authorised(?:, (\S+) still awaiting authorisation)?\./.exec(h) || [];
      return { rows: JSON.parse(vm.runInContext('JSON.stringify(HR.rows)', ctx)), html: h,
        gross: pick(/Gross payout<\/span><b>([^<]*)<\/b>/), adv: pick(/Advance deducted<\/span><b[^>]*>([^<]*)<\/b>/), net: pick(/Net payable<\/span><b>([^<]*)<\/b>/),
        pcs: pick(/Total pieces<\/span><b>([^<]*)<\/b>/), dept: pick(/Department<\/span><b>([^<]*)<\/b>/), type: pick(/Employment type<\/span><b>([^<]*)<\/b>/),
        phone: pick(/Phone<\/span><b>([^<]*)<\/b>/), notes: pick(/<div class="slipnote" style="color:#9A3412">([^]*?)<\/div>/), hAuth: hrsNote[1], hPend: hrsNote[2] };
    },
  };
}

/* ---- the question ---- */
test('the question is checked; bad input is refused in plain words', () => {
  const err = (x: unknown) => (checkListsQuery(x) as any).error as string;
  assert.match(err(null), /object/); assert.match(err('rate'), /object/); assert.match(err([]), /object/);
  assert.match(err({}), /view must be/); assert.match(err({ view: 'cc' }), /view must be/);
  assert.match(err({ view: 'rate', month: '2026-11' }), /not by month/);
  assert.match(err({ view: 'eh' }), /month is needed/); assert.match(err({ view: 'slip', month: '2026-13', employee: 'A' }), /2026-11/);
  assert.match(err({ view: 'eh', month: '1999-11' }), /year/);
  assert.match(err({ view: 'eh', month: '2026-11', status: 'done' }), /status/);
  assert.match(err({ view: 'rate', status: 'pending' }), /extra-hours list only/);
  assert.match(err({ view: 'eh', month: '2026-11', employee: 'A' }), /salary slip only/);
  assert.match(err({ view: 'slip', month: '2026-11' }), /employee is needed/);
  assert.match(err({ view: 'slip', month: '2026-11', employee: '  ' }), /employee is needed/);
  assert.match(err({ view: 'slip', month: '2026-11', employee: 'x'.repeat(201) }), /too long/);
  assert.match(err({ view: 'slip', month: '2026-11', employee: 'A', q: 'x' }), /no search/);
  assert.match(err({ view: 'rate', q: 'x'.repeat(201) }), /search/);
  assert.match(err({ view: 'rate', limit: MAX_LIMIT + 1 }), /limit/); assert.match(err({ view: 'rate', limit: 0 }), /limit/);
  assert.match(err({ view: 'rate', offset: -1 }), /offset/); assert.match(err({ view: 'rate', offset: 1.5 }), /offset/);
  const ok: any = checkListsQuery({ view: ' EH ', month: ' 2026-11 ', status: 'Pending', q: '  Rush ' });
  assert.deepEqual([ok.q.view, ok.q.month, ok.q.status, ok.q.q, ok.q.limit, ok.q.offset], ['eh', '2026-11', 'pending', 'rush', MAX_LIMIT, 0]);
  assert.equal((checkListsQuery({ view: 'slip', month: '2026-11', employee: 'Pradeep' }) as any).q.employee, 'Pradeep');
});

test('the registers the read needs: the payout ones plus employees, extra hours and their freezes', () => {
  assert.deepEqual([...payoutListsPaths].sort(), ['pt_advances', 'pt_baseData', 'pt_baseDone', 'pt_ehFreezes', 'pt_empList', 'pt_extraHours', 'pt_jwCorrReqs', 'pt_payoutFreezes', 'pt_rateList']);
});

/* ---- the pay-rate list, worked by hand ---- */
test('rate list by hand: rows with a subtype, position kept, "NA" commission is nothing, no rate typed is 0, tiles', () => {
  const a = rate();
  assert.equal(a.all, 6);
  assert.deepEqual(a.rows.map(r => [r.index, r.articleType, r.subtype, r.size, r.applicableFor, r.rate, r.commission]), [
    [0, 'Shirt', 'Cotton', 'M', CC, 10.5, '5'], [1, '', 'Cotton', 'L', CC, 9, null], [2, '', 'Linen', '', CC, 7.25, null],
    [3, 'Shirt', 'Silk', 'L', EC, 20, null], [4, 'Shirt', 'Cotton', 'M', EC, 12, null], [5, 'Top', 'Satin', 'S', CC, 0, null]]);
  assert.deepEqual(a.summary, { rates: 6, subtypes: 4, lowest: 0, highest: 20 });
  const c = rate(RAW(), { q: 'COTTON'.toLowerCase() });
  assert.deepEqual(c.rows.map(r => r.index), [0, 1, 4]);
  assert.deepEqual(c.summary, { rates: 3, subtypes: 1, lowest: 9, highest: 12 });
  assert.deepEqual(rate(RAW(), { q: 'nothing' }).summary, { rates: 0, subtypes: 0, lowest: 0, highest: 0 });
  // a keyed list (a sparse array) is read as the page reads it
  const keyed = rate(RAW({ pt_rateList: { a: { value: ['Shirt', 'Cotton', 'M', CC, '10.5', ''] }, b: ['Top', 'Linen', 'S', CC, 3, ''] } }));
  assert.deepEqual(keyed.rows.map(r => [r.articleType, r.rate]), [['Shirt', 10.5], ['Top', 3]]);
});

/* ---- extra hours, worked by hand ---- */
test('extra hours by hand: one month, status defaults to pending, latest first, tiles over every filtered row, frozen months flagged', () => {
  const a = hours();
  assert.deepEqual(a.rows.map(r => [r.id, r.status, r.hours]), [['e5', 'rejected', 1], ['e3', 'authorized', 3], ['e2', 'pending', 1.5], ['e1', 'authorized', 2.5]]);
  assert.deepEqual(a.summary, { entries: 4, hours: 8, pendingHours: 1.5, authorisedHours: 5.5, people: 4 });   // ' pradeep' is another text from 'Pradeep', as the page's Set
  assert.deepEqual(a.rows.map(r => r.enteredBy), ['', '', 'Anil', 'hr']);
  assert.equal(a.rows.some(r => r.frozen), false);
  assert.equal(a.all, 5);
  assert.deepEqual(hours(RAW(), { status: 'pending' }).rows.map(r => r.id), ['e2']);
  assert.deepEqual(hours(RAW(), { status: 'authorized' }).rows.map(r => r.id), ['e3', 'e1']);
  assert.deepEqual(hours(RAW(), { q: 'late' }).rows.map(r => r.id), ['e5']);
  assert.deepEqual(hours(RAW(), { q: 'finishing' }).rows.map(r => r.id), ['e3']);
  const oct = hours(RAW(), { month: '2026-10' });
  assert.deepEqual([oct.rows.length, oct.rows[0]!.frozen, oct.summary.authorisedHours], [1, true, 4]);
  assert.deepEqual(hours(RAW(), { month: '2026-09' }).summary, { entries: 0, hours: 0, pendingHours: 0, authorisedHours: 0, people: 0 });
});

/* ---- the salary slip, worked by hand ---- */
test('salary slip by hand: halves worked apart, merged by article type, advance off the gross, net never below 0, hours shown not added', () => {
  const s = slip('Pradeep');
  // Pradeep: Shirt 14 (first half, 10 + 4 done) + 7 (second half) = 21 at 10.5 = 220.5; the correction closed 20 Nov is a line of its own (-5 / -52.5)
  assert.deepEqual(s.lines, [{ articleType: 'Debit — paid more earlier', recvPcs: -5, amount: -52.5 }, { articleType: 'Shirt', recvPcs: 21, amount: 220.5 }]);
  assert.deepEqual([s.pieces, s.gross, s.advance, s.net, s.advanceCapped], [16, 168, 150.5, 17.5, false]);
  assert.deepEqual(s.display, { gross: 'Rs.168.00', advance: '− Rs.150.50', net: 'Rs.17.50' });
  assert.equal(s.notes.length, 1); assert.match(s.notes[0]!, /SK1 \(Cotton M\) was entered as 15 received but 10 was right/);
  assert.deepEqual([s.department, s.employmentType, s.phone], ['Stitching', CC, '98000 11111']);
  assert.deepEqual(s.extraHours, { authorised: 2.5, waiting: 1.5 });      // ' pradeep' matches (trimmed, lower case); October is out; not added to the gross
  // Ravi: not on the employee list (page's dashes), advance bigger than the gross: net 0, capped
  const r = slip('Ravi');
  assert.deepEqual([r.department, r.employmentType, r.phone, r.gross, r.advance, r.net, r.advanceCapped], ['—', CC, '—', 29, 100, 0, true]);
  assert.deepEqual(r.display, { gross: 'Rs.29.00', advance: '− Rs.100.00', net: 'Rs.0.00' });
  // Sunita: Pillow has no rate -> 0 amount but still a line; no advance in October counted
  const su = slip('Sunita');
  assert.deepEqual(su.lines, [{ articleType: 'Pillow', recvPcs: 5, amount: 0 }, { articleType: 'Shirt', recvPcs: 3, amount: 27 }]);
  assert.deepEqual([su.gross, su.advance, su.net, su.extraHours], [27, 25, 2, { authorised: 3, waiting: 0 }]);
  assert.equal(slip('Sunita', RAW(), '2026-11').display.advance, '− Rs.25.00');
  // Meera: a rejected extra-hours entry is "still waiting" on the slip (status !== authorized)
  assert.deepEqual(slip('Meera').extraHours, { authorised: 0, waiting: 1 });
  assert.equal(slip('Meera').display.advance, 'Rs.0.00');
  // a frozen first half is used as settled
  const f = slip('Pradeep', FREEZE_RAW());
  assert.deepEqual(f.lines.find(l => l.articleType === 'Shirt'), { articleType: 'Shirt', recvPcs: 21, amount: 126 + 73.5 });
  // nobody / a name with no payout is refused
  assert.throws(() => slip('Nobody'), /no Company Contractor payout in 2026-11/);
  assert.throws(() => slip('Vendor X'), /no Company Contractor payout/);
  assert.throws(() => slip('Pradeep', RAW(), '2026-09'), /Nobody has a Company Contractor payout in 2026-09/);
});

test('the page\'s floating-point result is kept on the slip (3 * 10.1 is not rounded to 30.3)', () => {
  const raw = RAW({ pt_baseData: { x: { id: 'x', empType: CC, empName: 'A', articleType: 'T', articleSubtype: 'S', size: 'M', receivedPieces: 3, receivingDate: '04/11/2026' } }, pt_baseDone: null,
    pt_rateList: [['T', 'S', 'M', CC, '10.1', '']], pt_jwCorrReqs: {}, pt_advances: [] });
  const s = slip('A', raw);
  assert.equal(s.gross, 3 * 10.1); assert.notEqual(s.gross, 30.3); assert.equal(s.net, 3 * 10.1);
  assert.equal(s.display.gross, 'Rs.30.30');
});

/* ---- equal to the page's own functions ---- */
for (const [what, mkRaw] of [['live', RAW], ['frozen', FREEZE_RAW]] as const) {
  for (const search of ['', 'cotton', 'shirt']) {
    test(`same as the page's own renderHr, rate list (${what}), search "${search}"`, { skip: !havePage && 'page source not beside the backend' }, () => {
      const raw = mkRaw();
      const page = pageEngine(raw as any, '2026-11').list('rate', search, '');
      const mine = rate(raw, { q: search });
      assert.deepEqual(mine.rows.map(r => r.index), page.rows.map((x: any) => x.i));
      assert.deepEqual(mine.rows.map(r => [r.articleType, r.subtype, r.size, r.applicableFor]), page.rows.map((x: any) => x.r.slice(0, 4).map(String)));
      assert.deepEqual(mine.rows.map(r => r.rate), page.rows.map((x: any) => parseFloat(x.r[4]) || 0));
      assert.deepEqual(mine.rows.map(r => r.commission), page.rows.map((x: any) => (String(x.r[5]) === 'NA' || !x.r[5] ? null : String(x.r[5]))));
      assert.deepEqual([page.tiles['Rates'], page.tiles['Subtypes'], page.tiles['Lowest'], page.tiles['Highest']],
        [nf(mine.summary.rates), nf(mine.summary.subtypes), 'Rs.' + nf(mine.summary.lowest), 'Rs.' + nf(mine.summary.highest)]);
    });
  }
  for (const [status, search] of [['', ''], ['pending', ''], ['authorized', ''], ['', 'pradeep'], ['', 'rush']] as const) {
    test(`same as the page's own renderHr, extra hours (${what}), status "${status}" search "${search}"`, { skip: !havePage && 'page source not beside the backend' }, () => {
      const raw = mkRaw();
      const page = pageEngine(raw as any, '2026-11').list('eh', search, status);
      const mine = hours(raw, { status, q: search });
      assert.deepEqual(mine.rows.map(r => r.id), page.rows.map((r: any) => String(r.id)));
      assert.deepEqual(mine.rows.map(r => r.status), page.rows.map((r: any) => r.status || 'pending'));
      assert.deepEqual(mine.rows.map(r => r.hours), page.rows.map((r: any) => Number(r.hours) || 0));
      assert.deepEqual(mine.rows.map(r => r.frozen), page.rows.map((r: any) => !!JSON.parse(JSON.stringify(raw.pt_ehFreezes))[String(r.date).slice(0, 7)]));
      assert.deepEqual([page.tiles['Entries'], page.tiles['Hours'], page.tiles['Hours awaiting authorisation'], page.tiles['Hours authorised'], page.tiles['People']],
        [nf(mine.summary.entries), nf(mine.summary.hours), nf(mine.summary.pendingHours), nf(mine.summary.authorisedHours), nf(mine.summary.people)]);
    });
  }
  // in the frozen fixture the frozen first half holds Pradeep only, so Meera (first-half work) has no payout line there
  for (const who of what === 'live' ? ['Pradeep', 'Sunita', 'Ravi', 'Meera'] : ['Pradeep', 'Sunita', 'Ravi']) {
    test(`same as the page's own renderSlip (${what}): ${who}`, { skip: !havePage && 'page source not beside the backend' }, () => {
      const raw = mkRaw();
      const page = pageEngine(raw as any, '2026-11').slip(who, '2026-11');
      const mine = slip(who, raw);
      assert.deepEqual(mine.lines, page.rows.map((r: any) => ({ articleType: r.articleType, recvPcs: r.recvPcs, amount: r.amount })));
      assert.ok(page.rows.every((r: any) => r.name === who));
      assert.deepEqual([page.gross, page.adv, page.net, page.pcs], [mine.display.gross, mine.display.advance, mine.display.net, nf(mine.pieces)]);
      assert.deepEqual([page.dept, page.type, page.phone], [esc(mine.department), esc(mine.employmentType), esc(mine.phone)]);
      assert.equal(page.notes, mine.notes.length ? mine.notes.map(esc).join('<br>') : undefined);
      assert.deepEqual([page.hAuth, page.hPend], [nf(mine.extraHours.authorised), mine.extraHours.waiting ? nf(mine.extraHours.waiting) : undefined]);
      // the page's own figures, not rounded: the same numbers the server returns
      assert.equal(mine.net, Math.max(0, mine.gross - mine.advance));
    });
  }
}

/* ---- paging ---- */
test('paging works over the filtered lines; the tiles cover every filtered line', async () => {
  const s = svc(RAW());
  const r: any = await s.query({ view: 'rate', limit: 2, offset: 1 });
  assert.equal(r.ok, true); assert.deepEqual([r.total, r.all, r.rows.length, r.offset, r.summary.rates], [6, 6, 2, 1, 6]);
  assert.deepEqual(r.rows.map((x: any) => x.index), [1, 2]);
  const h: any = await s.query({ view: 'eh', month: '2026-11', limit: 1, offset: 2 });
  assert.deepEqual([h.ok, h.total, h.rows.map((x: any) => x.id), h.summary.entries, h.summary.hours], [true, 4, ['e2'], 4, 8]);
  const sl: any = await s.query({ view: 'slip', month: '2026-11', employee: 'Pradeep' });
  assert.equal(sl.ok, true); assert.equal(sl.slip.net, 17.5);
});

/* ---- broken figures refuse the whole answer ---- */
test('a broken figure refuses the whole answer, with plain words', async () => {
  const bad = async (raw: Record<string, unknown>, query: Record<string, unknown>, re: RegExp) => {
    const r: any = await svc(raw).query(query);
    assert.equal(r.ok, false, JSON.stringify(query)); assert.match(r.error, re); assert.equal(r.rows, undefined); assert.equal(r.slip, undefined);
  };
  await bad(RAW({ pt_rateList: [['Shirt', 'Cotton', 'M', CC, 'abc', '']] }), { view: 'rate' }, /rate is not a number/);
  await bad(RAW({ pt_rateList: [['Shirt', 'Cotton', 'M', CC, 'Infinity', '']] }), { view: 'rate' }, /rate is not a number/);
  await bad(RAW({ pt_extraHours: [{ id: 'x', date: '2026-11-01', empName: 'A', hours: 'abc' }] }), { view: 'eh', month: '2026-11' }, /not a number/);
  await bad(RAW({ pt_extraHours: [{ id: 'x', date: '2026-11-01', empName: 'Pradeep', hours: { a: 1 } }] }), { view: 'slip', month: '2026-11', employee: 'Pradeep' }, /not a number/);
  await bad(RAW({ pt_extraHours: ['x'] }), { view: 'eh', month: '2026-11' }, /not a record/);
  await bad(RAW({ pt_ehFreezes: [1] }), { view: 'eh', month: '2026-11' }, /freezes are not a map/);
  await bad(RAW({ pt_payoutFreezes: { [CC + '|2026-11']: { frozen: { 1: true }, periods: { 1: { oops: 1 } } } } }), { view: 'slip', month: '2026-11', employee: 'Pradeep' }, /not a list/);
  await bad(RAW({ pt_payoutFreezes: { [CC + '|2026-11']: { frozen: { 1: true }, periods: { 1: [{ empName: 'Pradeep', articleType: 'Shirt', recvPcs: 1, rate: 1, amount: 'abc' }] } } } }), { view: 'slip', month: '2026-11', employee: 'Pradeep' }, /not a number/);
  await bad(RAW(), { view: 'slip', month: '2026-11', employee: 'Nobody' }, /no Company Contractor payout/);
  // a broken extra-hours register does not stop the rate list
  assert.equal(((await svc(RAW({ pt_extraHours: ['x'] })).query({ view: 'rate' })) as any).ok, true);
});

test('empty and odd registers give an empty, valid list (not an error)', async () => {
  const empty = svc({ pt_baseData: null, pt_baseDone: null, pt_rateList: null, pt_advances: null, pt_payoutFreezes: null, pt_jwCorrReqs: null, pt_empList: null, pt_extraHours: null, pt_ehFreezes: null });
  const r: any = await empty.query({ view: 'rate' }); assert.deepEqual([r.ok, r.total], [true, 0]);
  const h: any = await empty.query({ view: 'eh', month: '2026-11' }); assert.deepEqual([h.ok, h.total, h.summary.hours], [true, 0, 0]);
  const s: any = await empty.query({ view: 'slip', month: '2026-11', employee: 'A' }); assert.equal(s.ok, false); assert.match(s.error, /Nobody has/);
});

/* ---- the service: failures never throw, never a half answer ---- */
test('registers that could not be read: a plain-words answer, never a half one', async () => {
  const failed = new PayoutListsService({ cache: { data: RAW() as any, complete: true, refresh: async () => ['pt_extraHours'] } });
  const r: any = await failed.query({ view: 'eh', month: '2026-11' });
  assert.equal(r.ok, false); assert.match(r.error, /registers could not be read.*pt_extraHours/);
  const incomplete = new PayoutListsService({ cache: { data: {} as any, complete: false, refresh: async () => [] } });
  const r2: any = await incomplete.query({ view: 'rate' });
  assert.equal(r2.ok, false); assert.match(r2.error, /first read incomplete/);
  const boom = new PayoutListsService({ cache: { data: {} as any, complete: true, refresh: async () => { throw new Error('db down'); } } });
  const r3: any = await boom.query({ view: 'rate' });
  assert.equal(r3.ok, false); assert.match(r3.error, /db down/);
  assert.match(((await boom.query({ view: 'nope' })) as any).error, /view/);
  assert.equal(((await boom.query(undefined)) as any).ok, false);
});

test('a refresh that fails after a good one is refused, not answered from the older copy', async () => {
  let t = 0, fail = false, reads = 0;
  const s = new PayoutListsService({ now: () => t, maxAgeMs: 30_000,
    cache: { data: RAW() as any, complete: true, refresh: async () => { reads++; return fail ? ['pt_rateList'] : []; } } });
  assert.equal(((await s.query({ view: 'rate' })) as any).ok, true);
  t = 10_000; assert.equal(((await s.query({ view: 'eh', month: '2026-11' })) as any).ok, true);
  assert.equal(reads, 1);                       // fresh enough: no new read
  t = 40_000; fail = true;
  const r: any = await s.query({ view: 'rate' });
  assert.equal(r.ok, false); assert.equal(reads, 2); assert.equal(r.rows, undefined);
  fail = false; t = 41_000;
  assert.equal(((await s.query({ view: 'slip', month: '2026-11', employee: 'Pradeep' })) as any).ok, true);   // recovers
});

test('two requests at once share one refresh', async () => {
  let reads = 0;
  const s = new PayoutListsService({ cache: { data: RAW() as any, complete: true, refresh: async () => { reads++; await new Promise(r => setTimeout(r, 10)); return []; } } });
  const [a, b]: any[] = await Promise.all([s.query({ view: 'rate' }), s.query({ view: 'eh', month: '2026-11' })]);
  assert.deepEqual([a.ok, b.ok, reads], [true, true, 1]);
});
