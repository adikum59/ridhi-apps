import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { AttendanceService, attendancePaths, buildAttendance, attendanceRegisters, checkAttendanceQuery, ehHours, MAX_LIMIT, type AttendanceQuery } from '../src/erp/reads/attendance.ts';

const NOW = Date.UTC(2026, 10, 18, 6, 30);               // 18 Nov 2026, 12:00 India time
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};
const REGS = (): any => ({
  pt_empList: [['Company Contractor', 'Rinku Koli', 'Stitching', '9811'], ['Company Role', 'Asha Devi', 'Stitching', ''], ['Company Role', 'Bina Shah', 'Press', '9822'],
    ['Company Role', 'Chitra', 'Press', ''], ['x', 'Company Contractor', 'bad', '']],
  pt_attend: {
    a: { id: 'a', day: '2026-11-18', empName: 'Rinku Koli', inAt: '09:00', outAt: '17:30', status: 'P', remarks: 'ok', updatedBy: 'u@x' },
    b: { id: 'b', day: '2026-11-18', empName: 'Asha Devi', inAt: '09:15', outAt: '', status: 'P' },
    c: { id: 'c', day: '2026-11-18', empName: 'Bina Shah', status: 'A', inAt: '08:00', outAt: '09:00' },
    d: { id: 'd', day: '2026-11-17', empName: 'Rinku Koli', inAt: '09:00', outAt: '13:00', status: 'P' },
    e: { id: 'e', day: '2026-11-17', empName: 'Asha Devi', inAt: '09:00', outAt: '', status: 'P' },
    f: { id: 'f', day: '2026-11-17', empName: 'Bina Shah', status: 'A' },
    g: { id: 'g', day: '2026-10-31', empName: 'Rinku Koli', inAt: '09:00', outAt: '10:00', status: 'P' },
  },
});

test('paths: the attendance register and the employee list', () => {
  assert.deepEqual([...attendancePaths].sort(), ['pt_attend', 'pt_empList']);
});

test('day: one line per person, the six figures, hand-checked', () => {
  const regs = attendanceRegisters(REGS());
  const a = buildAttendance(regs, (checkAttendanceQuery({ day: '2026-11-18' }, NOW) as any).q);
  assert.equal(a.view, 'day');
  // page quirk, replicated: an absent row that still carries both times shows (and sums) its hours (Bina: 08:00 to 09:00)
  assert.deepEqual(a.rows.map((r: any) => [r.name, r.state, r.hours]), [['Asha Devi', 'in', null], ['Bina Shah', 'absent', 1], ['Chitra', 'none', null], ['Rinku Koli', 'out', 8.5]]);
  assert.deepEqual((a as any).summary, { listed: 4, present: 2, stillIn: 1, absent: 1, notMarked: 1, hours: 9.5 });
  assert.equal(a.onTheList, 4);
  const filtered: any = buildAttendance(regs, (checkAttendanceQuery({ day: '2026-11-18', dept: 'Press', state: 'absent' }, NOW) as any).q);
  assert.deepEqual(filtered.rows.map((r: any) => r.name), ['Bina Shah']);
  assert.equal(filtered.summary.listed, 1);
  assert.deepEqual(filtered.departments, ['Press', 'Stitching']);
});

test('month: days present, absent, hours, no punch out (hand-checked)', () => {
  const m: any = buildAttendance(attendanceRegisters(REGS()), (checkAttendanceQuery({ view: 'month', month: '2026-11' }, NOW) as any).q);
  assert.deepEqual(m.rows.map((r: any) => [r.name, r.daysPresent, r.daysAbsent, r.hours, r.noPunchOut]),
    [['Asha Devi', 2, 0, 0, 2], ['Rinku Koli', 2, 0, 12.5, 0], ['Bina Shah', 0, 2, 0, 0]]);
  assert.deepEqual(m.summary, { peopleMarked: 3, daysPresent: 4, daysAbsent: 2, hours: 12.5 });
});

test('ehHours is the page\'s (overnight wraps, equal times are 24, bad text is none)', () => {
  assert.equal(ehHours('22:00', '06:00'), 8); assert.equal(ehHours('10:00', '10:00'), 24); assert.equal(ehHours('9:5', '10:00'), null); assert.equal(ehHours('', '10:00'), null);
});

test('check: bad questions are refused in plain words', () => {
  for (const x of [[], 'x', { view: 'year' }, { day: '2026-02-30' }, { day: 'today' }, { month: '2026-13' }, { state: 'late' }, { offset: -1 }, { limit: 0 }, { limit: MAX_LIMIT + 1 }, { dept: 'x'.repeat(201) }])
    assert.ok('error' in checkAttendanceQuery(x, NOW), JSON.stringify(x));
  const ok: any = checkAttendanceQuery(null, NOW);
  assert.equal(ok.q.view, 'day'); assert.equal(ok.q.day, '2026-11-18'); assert.equal(ok.q.month, '2026-11');
});

/* ---- against the page's own renderAtt / renderAttMonth, run as written with a fake page ---- */
const APP = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const ATTJS = join(APP, 'production/attendance.js'), HRJS = join(APP, 'people-pay/finance-hr.js');
const havePage = existsSync(ATTJS) && existsSync(HRJS);

function pageAnswer(fx: { emp: any[]; att: any[] }, q: AttendanceQuery) {
  const els: Record<string, any> = {};
  const el = (id: string) => els[id] || (els[id] = { value: '', innerHTML: '', textContent: '', className: '', addEventListener() {}, set onclick(_f: unknown) {} });
  const ctx: any = vm.createContext({ console, $: el, ME: { admin: false, attendMark: false, email: 'x' }, PTE: { emp: fx.emp }, ptFill() {}, ptEmpty() {}, ptDebounce() {},
    nf: (v: unknown) => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US')), esc: (s: unknown) => String(s == null ? '' : s).replace(/[<>&"]/g, '_'), dShow: (d: string) => d,
    ptStamp: () => '', csvCell: String, ptDownload() {}, ptGet: async () => null, ptLoadEmp: async () => {}, ptList: (r: any) => r });
  const hr = readFileSync(HRJS, 'utf8').replace(/\r\n/g, '\n');
  const i = hr.indexOf('function ehHours(');
  vm.runInContext(hr.slice(i, hr.indexOf('\n}\n', i) + 3), ctx);
  vm.runInContext(readFileSync(ATTJS, 'utf8'), ctx);
  vm.runInContext('ATT.rows = JSON.parse(__att); ATT.busy = false; ATT.err = "";', Object.assign(ctx, { __att: JSON.stringify(fx.att) }));
  el('attDay').value = q.day; el('attMonth').value = q.month; el('attView').value = q.view; el('attDept').value = q.dept; el('attType').value = q.type;
  el('attQ').value = q.q; el('attState').value = q.state;
  vm.runInContext('renderAtt()', ctx);
  const strip = (s: string) => s.replace(/<[^>]*>/g, '').replace(/,/g, '');
  const kpis = [...els.attKpis.innerHTML.matchAll(/<div class="v"[^>]*>(.*?)<\/div><div class="l">([^<]*)</g)].map(m => [m[2], strip(m[1]!)]);
  const body = /<tbody>([\s\S]*)<\/tbody>/.exec(els.attTable.innerHTML)?.[1] || '';
  const rows = body.split('<tr>').slice(1).map(tr => [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => strip(m[1]!)));
  return { kpis: Object.fromEntries(kpis), rows };
}
const dash = (v: unknown) => (v === '' || v == null || v === 0 ? '—' : String(v));

function mineAsPage(regsIn: any, q: AttendanceQuery) {
  const a: any = buildAttendance(attendanceRegisters(regsIn), q);
  if (a.view === 'month') {
    const s = a.summary;
    return { kpis: { 'People marked': String(s.peopleMarked), 'Days present': String(s.daysPresent), 'Days absent': String(s.daysAbsent), Hours: String(s.hours) },
      rows: a.rows.map((r: any) => [r.name, r.dept, r.type, String(r.daysPresent), dash(r.daysAbsent), String(r.hours), dash(r.noPunchOut)]) };
  }
  const s = a.summary;
  return { kpis: { 'On the list': String(s.listed), Present: String(s.present), 'Still in': String(s.stillIn), Absent: String(s.absent), 'Not marked': String(s.notMarked), Hours: String(s.hours) },
    rows: a.rows.map((r: any) => [r.name + r.phone, r.dept, r.type, dash(r.inAt), dash(r.outAt), r.hours == null ? '—' : String(r.hours),
      r.state === 'absent' ? 'absent' : r.state === 'out' ? 'done' : r.state === 'in' ? 'in' : '—', dash(r.remarks)]) };
}
const base = (o: Partial<AttendanceQuery>): AttendanceQuery => ({ view: 'day', day: '2026-11-18', month: '2026-11', dept: '', type: '', q: '', state: '', offset: 0, limit: 2000, ...o });

test('equals the page\'s renderAtt on a fixed day and month', { skip: !havePage && 'page source not beside the backend' }, () => {
  const regs = REGS(), fx = { emp: attendanceRegisters(regs).emp, att: Object.values(regs.pt_attend) };
  for (const q of [base({}), base({ day: '2026-11-17' }), base({ dept: 'Press' }), base({ state: 'in' }), base({ q: 'a' }), base({ view: 'month' }), base({ view: 'month', month: '2026-10' }), base({ view: 'month', type: 'Company Role' })]) {
    const p = pageAnswer(fx, q), m = mineAsPage(regs, q);
    assert.deepEqual(m, p, JSON.stringify(q));
  }
});

test('equals the page on many random registers', { skip: !havePage && 'page source not beside the backend' }, () => {
  let seed = 4242;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const names = ['Rinku Koli', 'RINKU  KOLI', 'rinku-koli', 'Asha Devi', 'Bina Shah', 'Chitra', 'Dev Raj', 'Eshan', 'Farid Ali'], depts = ['Stitching', 'Press', 'Cutting', ''], types = ['Company Role', 'Company Contractor', 'Staff', ''];
  const days = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-10-30', '2026-12-01'], times = ['09:00', '10:30', '08:15', '22:00', '06:00', '09:00', 'x', '', '9:5', '17:45'];
  for (let round = 0; round < 40; round++) {
    const emp = Array.from({ length: 2 + rnd(9) }, () => [types[rnd(types.length)], names[rnd(names.length)], depts[rnd(depts.length)], rnd(3) ? '98' + rnd(100) : '']);
    const att = Array.from({ length: rnd(30) }, (_, i) => ({ id: 'r' + i, day: days[rnd(days.length)], empName: names[rnd(names.length)], inAt: times[rnd(times.length)], outAt: times[rnd(times.length)],
      status: ['P', 'A', 'P', ''][rnd(4)], remarks: rnd(3) ? 'ok' : '', updatedBy: 'u' + rnd(3) }));
    const regs = { pt_empList: emp, pt_attend: att };
    const fx = { emp: attendanceRegisters(regs).emp, att: attendanceRegisters(regs).att };
    const q = base({ view: rnd(2) ? 'day' : 'month', day: days[rnd(3)]!, month: ['2026-11', '2026-10', '2026-12'][rnd(3)]!, dept: rnd(3) ? '' : depts[rnd(3)]!,
      type: rnd(4) ? '' : types[rnd(3)]!, q: rnd(4) ? '' : 'a', state: (['', '', 'none', 'in', 'out', 'absent'] as const)[rnd(6)]! });
    assert.deepEqual(mineAsPage(regs, q), pageAnswer(fx, q), 'round ' + round + ' ' + JSON.stringify(q));
  }
});

/* ---- the whole read ---- */
const make = (o: { regs?: any; failed?: string[]; t?: () => number } = {}) => {
  const cache = cacheOf(o.regs ?? REGS(), { failed: o.failed });
  return { cache, svc: new AttendanceService({ cache, now: o.t || (() => NOW) }) };
};

test('service: answers a day, pages the rows, never throws', async () => {
  const { svc } = make();
  const a: any = await svc.query({});
  assert.equal(a.ok, true); assert.equal(a.day, '2026-11-18'); assert.equal(a.total, 4); assert.equal(a.summary.present, 2);
  const p: any = await svc.query({ limit: 1, offset: 1 });
  assert.deepEqual(p.rows.map((r: any) => r.name), ['Bina Shah']); assert.equal(p.total, 4);
  assert.equal(((await svc.query('nope')) as any).ok, false);
  assert.match(((await svc.query({ day: 'bad' })) as any).error, /day must look like/);
});

test('service: a failed or incomplete read is refused, a copy under 30 s is reused, an older one read again', async () => {
  let t = NOW;
  const { svc, cache } = make({ t: () => t });
  await svc.query({}); await svc.query({});
  assert.equal(cache.calls, 1);
  t += 31_000; await svc.query({});
  assert.equal(cache.calls, 2);
  cache.failed = ['pt_attend']; t += 31_000;
  const bad: any = await svc.query({});
  assert.equal(bad.ok, false); assert.match(bad.error, /pt_attend/);
  assert.equal(((await make({ failed: ['pt_empList'] }).svc.query({})) as any).ok, false);
  const inc = new AttendanceService({ cache: cacheOf(REGS(), { complete: false }), now: () => NOW });
  assert.equal(((await inc.query({})) as any).ok, false);
});

test('service: a register that is not a list is refused in plain words', async () => {
  const { svc } = make({ regs: { pt_attend: 'oops', pt_empList: [] } });
  const a: any = await svc.query({});
  assert.equal(a.ok, false); assert.match(a.error, /pt_attend cannot be read/);
});
