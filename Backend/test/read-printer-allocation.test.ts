import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrinterAllocation, checkQuery, readRegisters, todayFor, PrinterAllocationService, printerAllocationPaths,
  MAX_GROUPS, MAX_PRINTERS } from '../src/erp/reads/printer-allocation.ts';

/* Fixture, worked out by hand from the page's palRateOf / palRateShared / palCapacity / palPlan (printer-capacity.js).
 * "Today" is 15 Dec 2026 (day 15 of 31, past the first week, so December is scaled up).
 *   Alpha: 2 tables, vendor V1. Nov 1000, Dec 600 -> Dec full = 600 / (15/31) = 1240 (best). perTable 620, own pcs 1240.
 *   Beta : 4 tables, no vendorCode, linked by name to vendor V2. Nov 1200 -> perTable 300, own pcs 1200.
 *   Gamma: no tables, typed 500, no deliveries.
 *   shared = median of [300, 620] = upper middle = 620.
 *   Alpha cap = max(2*620, 1240) = 1240 (from tables); Beta = max(4*620, 1200) = 2480 (tables); Gamma typed 500.
 * Group G1 (3000 pcs, Beta prints it now, Alpha holds 3 blocks of d1): Beta scores 4, Alpha 2 -> Beta takes 2480, Alpha 520.
 * Group G2 (100 pcs): nobody was given it -> unassigned, short 100. */
const NOW = new Date(2026, 11, 15, 10, 0, 0);
const DATA: any = {
  pt_printers: {
    p1: { name: 'Alpha', tables: 2, vendorCode: 'v1', groups: ['G1'] },
    p2: { name: 'Beta', tables: 4, groups: ['G1'] },
    p3: { name: 'Gamma', tables: 0, pcsMonth: 500, groups: [] },
  },
  pt_masters: { vendor: { a: { code: 'V1', name: 'Alpha Prints' }, b: { code: 'V2', name: 'Beta' }, c: { code: 'V9', name: 'Gamma', active: false } } },
  pt_vendorOrders: {
    V1: { o1: { id: 'o1', lines: [{ deliveries: [{ qty: 1000, at: '2026-11-10' }] }, { deliveries: { x: { qty: 600, date: '2026-12-02' } } }] } },
    V2: { o2: { id: 'o2', lines: { a: { deliveries: [{ qty: '1200', on: '10-11-2026' }] } } } },
  },
  pt_blockHave: { p1: { d1: 3 } },
  pt_blockNeed: { map: { d1: 5, d2: 2 } },
};
const clone = () => structuredClone(DATA);
const GROUPS = [
  { name: 'G1', toMake: 3000, now: ['Beta'], designs: ['d1', 'd2'] },
  { name: 'G2', toMake: 100 },
];
const ask = (raw: unknown, data: any = DATA, now = NOW) => {
  const c = checkQuery(raw);
  assert.ok(!('error' in c), 'query should pass');
  return buildPrinterAllocation(readRegisters(data), (c as any).q, now) as any;
};

test('registers list: the five the screen needs', () => {
  assert.deepEqual(printerAllocationPaths, ['pt_printers', 'pt_masters', 'pt_vendorOrders', 'pt_blockHave', 'pt_blockNeed']);
});

test('capacity as the page works it out (hand-checked)', () => {
  const a = ask({});
  assert.equal(a.ok, true);
  assert.equal(a.month, '2026-12');
  assert.equal(a.today, '2026-12-15');
  assert.equal(a.sharedPerTable, 620);
  const [alpha, beta, gamma] = a.printers;
  assert.deepEqual([alpha.name, beta.name, gamma.name], ['Alpha', 'Beta', 'Gamma']);
  assert.equal(alpha.vendorCode, 'V1');
  assert.equal(beta.vendorCode, 'V2');                       // linked by name
  assert.equal(alpha.cap.pcs, 1240); assert.equal(alpha.cap.from, 'tables'); assert.equal(alpha.cap.proven, 1240);
  assert.equal(beta.cap.pcs, 2480); assert.equal(beta.cap.from, 'tables'); assert.equal(beta.cap.proven, 1200);
  assert.equal(gamma.cap.pcs, 500); assert.equal(gamma.cap.from, 'typed');
  assert.equal(alpha.deliveredMonth, 600);
  assert.equal(beta.deliveredMonth, 0);
  assert.equal(a.plan.length, 0);                            // no groups sent: capacity only
  assert.equal(a.totals.capacity, 1240 + 2480 + 500);
});

test('plan over the groups sent (hand-checked)', () => {
  const a = ask({ groups: GROUPS });
  const [g1, g2] = a.plan;
  assert.equal(g1.group, 'G1');
  assert.deepEqual(g1.picks.map((p: any) => [p.name, p.pcs]), [['Beta', 2480], ['Alpha', 520]]);
  assert.equal(g1.short, 0); assert.equal(g1.unassigned, false);
  const alphaPick = g1.picks[1];
  assert.deepEqual([alphaPick.need, alphaPick.have, alphaPick.gap], [7, 3, 4]);
  assert.equal(g2.unassigned, true); assert.equal(g2.short, 100); assert.equal(g2.picks.length, 0);
  const byName = Object.fromEntries(a.printers.map((p: any) => [p.name, p]));
  assert.equal(byName.Alpha.load, 520); assert.equal(byName.Alpha.free, 720); assert.equal(byName.Alpha.loadPct, 42);
  assert.equal(byName.Beta.load, 2480); assert.equal(byName.Beta.loadPct, 100);
  assert.equal(byName.Gamma.load, 0);
  assert.equal(a.totals.short, 100); assert.equal(a.totals.load, 3000);
});

test('an inactive printer is measured but takes no work', () => {
  const d = clone(); d.pt_printers.p2.active = false;
  const a = ask({ groups: GROUPS }, d);
  const beta = a.printers.find((p: any) => p.name === 'Beta');
  assert.equal(beta.active, false); assert.equal(beta.load, null); assert.equal(beta.cap.pcs, 2480);
  assert.equal(a.plan[0].picks[0].name, 'Alpha');
  assert.equal(a.plan[0].short, 3000 - 1240);
  assert.equal(a.totals.active, 2);
});

test('a past month is judged complete; a future month is refused', () => {
  const a = ask({ month: '2026-11' });
  assert.equal(a.today, '2026-11-30');
  const alpha = a.printers[0];
  assert.equal(a.sharedPerTable, 500);                       // Alpha Nov 1000/2 = 500, Beta 1200/4 = 300 -> upper middle 500
  assert.equal(alpha.cap.pcs, 1000);
  assert.equal(alpha.deliveredMonth, 1000);
  const f = buildPrinterAllocation(readRegisters(DATA), (checkQuery({ month: '2027-01' }) as any).q, NOW) as any;
  assert.equal(f.ok, false); assert.match(f.error, /future/);
  assert.equal(typeof todayFor('2026-12', NOW), 'object');
});

test('printer filter and limit', () => {
  const one = ask({ printer: ' BETA ', groups: GROUPS });
  assert.deepEqual(one.printers.map((p: any) => p.name), ['Beta']);
  assert.deepEqual(one.plan.map((r: any) => r.group), ['G1']);   // only groups this printer was given work in
  assert.equal(one.truncated, false);
  const two = ask({ limit: 2 });
  assert.equal(two.printers.length, 2); assert.equal(two.truncated, true); assert.equal(two.totals.printers, 3);
  const none = ask({ printer: 'nobody' });
  assert.equal(none.ok, false); assert.match(none.error, /No printer/);
});

test('checkQuery: good input and refusals in plain words', () => {
  assert.ok(!('error' in checkQuery(undefined)));
  assert.ok(!('error' in checkQuery({})));
  const good = checkQuery({ month: '2026-12', printer: ' Beta ', groups: [{ name: 'G', toMake: 5, now: ['A'], designs: ['d'] }], limit: 10 }) as any;
  assert.equal(good.q.printer, 'beta'); assert.equal(good.q.limit, 10);
  const bad = (x: unknown, re: RegExp) => { const r = checkQuery(x) as any; assert.ok(r.error, JSON.stringify(x)); assert.match(r.error, re); };
  bad('x', /object/); bad([], /object/);
  bad({ month: '2026-13' }, /month/); bad({ month: '12/2026' }, /month/); bad({ month: 202612 }, /month/);
  bad({ printer: 5 }, /printer/); bad({ printer: 'x'.repeat(500) }, /too long/);
  bad({ limit: 0 }, /limit/); bad({ limit: 1.5 }, /limit/); bad({ limit: MAX_PRINTERS + 1 }, /limit/); bad({ limit: 'a' }, /limit/);
  bad({ groups: 'G1' }, /list/);
  bad({ groups: Array.from({ length: MAX_GROUPS + 1 }, (_, i) => ({ name: 'g' + i, toMake: 1 })) }, /Too many/);
  bad({ groups: [5] }, /group 1/); bad({ groups: [{ name: '', toMake: 1 }] }, /name/);
  bad({ groups: [{ name: 'a', toMake: -1 }] }, /toMake/); bad({ groups: [{ name: 'a', toMake: '5' }] }, /toMake/);
  bad({ groups: [{ name: 'a', toMake: NaN }] }, /toMake/); bad({ groups: [{ name: 'a', toMake: 2e9 }] }, /toMake/);
  bad({ groups: [{ name: 'a', toMake: 1 }, { name: 'a', toMake: 2 }] }, /twice/);
  bad({ groups: [{ name: 'a', toMake: 1, now: 'x' }] }, /now/); bad({ groups: [{ name: 'a', toMake: 1, designs: [1] }] }, /designs/);
});

test('bad register shapes are refused in plain words', () => {
  assert.throws(() => readRegisters({ pt_printers: [1, 2] }), /pt_printers cannot be read/);
  assert.throws(() => readRegisters({ pt_printers: { a: 5 } }), /printer a is not a record/);
  assert.throws(() => readRegisters({ pt_masters: 'x' }), /pt_masters/);
  assert.throws(() => readRegisters({ pt_masters: { vendor: 7 } }), /vendor list/);
  assert.throws(() => readRegisters({ pt_vendorOrders: { V1: 3 } }), /pt_vendorOrders/);
  assert.throws(() => readRegisters({ pt_blockHave: [] }), /pt_blockHave/);
  assert.throws(() => readRegisters({ pt_blockNeed: { map: 4 } }), /pt_blockNeed/);
  const empty = readRegisters({});                           // nothing saved yet is empty, not broken
  assert.equal(empty.printers.length, 0);
  const a = buildPrinterAllocation(empty, (checkQuery({}) as any).q, NOW) as any;
  assert.equal(a.ok, true); assert.equal(a.printers.length, 0);
});

test('buildPrinterAllocation never throws, and refuses a bad clock', () => {
  const q = (checkQuery({}) as any).q;
  const r = buildPrinterAllocation(readRegisters(DATA), q, new Date('nope')) as any;
  assert.equal(r.ok, false); assert.match(r.error, /clock/);
  const r2 = buildPrinterAllocation(null as any, q, NOW) as any;
  assert.equal(r2.ok, false); assert.equal(typeof r2.error, 'string');
});

const fakeCache = (data: any, opts: { complete?: boolean; failed?: string[] } = {}) => {
  const c: any = { data, complete: opts.complete ?? true, failed: opts.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};

test('service: answers from the cache, and again only when stale', async () => {
  const cache = fakeCache(clone());
  let t = NOW.getTime();
  const svc = new PrinterAllocationService({ cache, now: () => t });
  const a: any = await svc.query({ groups: GROUPS });
  assert.equal(a.ok, true); assert.equal(a.plan[0].picks[0].pcs, 2480); assert.equal(a.stale, undefined);
  await svc.query({}); assert.equal(cache.calls, 1);
  t += 31_000; await svc.query({}); assert.equal(cache.calls, 2);
});

test('service: registers not read -> plain error, never a half answer', async () => {
  const svc = new PrinterAllocationService({ cache: fakeCache(clone(), { complete: false }), now: () => NOW.getTime() });
  const a: any = await svc.query({});
  assert.equal(a.ok, false); assert.match(a.error, /registers not read: first read incomplete/);
  const svc2 = new PrinterAllocationService({ cache: fakeCache(clone(), { failed: ['pt_printers'] }), now: () => NOW.getTime() });
  const b: any = await svc2.query({});
  assert.equal(b.ok, false); assert.match(b.error, /pt_printers/);
  assert.equal(b.printers, undefined);
});

test('service: a bad register shape is refused; a later failure keeps the last good answer marked stale', async () => {
  const badSvc = new PrinterAllocationService({ cache: fakeCache({ ...clone(), pt_printers: [1] }), now: () => NOW.getTime() });
  const bad: any = await badSvc.query({});
  assert.equal(bad.ok, false); assert.match(bad.error, /pt_printers cannot be read/);

  const cache = fakeCache(clone());
  let t = NOW.getTime();
  const svc = new PrinterAllocationService({ cache, now: () => t });
  assert.equal(((await svc.query({})) as any).ok, true);
  cache.failed = ['pt_vendorOrders']; t += 60_000;
  const stale: any = await svc.query({});
  assert.equal(stale.ok, true); assert.match(stale.stale, /pt_vendorOrders/);
});

test('service: never throws on any input', async () => {
  const svc = new PrinterAllocationService({ cache: fakeCache(clone()), now: () => NOW.getTime() });
  for (const x of [null, undefined, 5, 'x', [], { month: 'x' }, { groups: [null] }, { limit: {} }]) {
    const r: any = await svc.query(x);
    assert.equal(typeof r.ok, 'boolean');
    if (!r.ok) assert.equal(typeof r.error, 'string');
  }
  const boom: any = { data: {}, complete: true, refresh: async () => { throw new Error('db down'); } };
  const r: any = await new PrinterAllocationService({ cache: boom }).query({});
  assert.equal(r.ok, false); assert.match(r.error, /db down|not ready/);
});
