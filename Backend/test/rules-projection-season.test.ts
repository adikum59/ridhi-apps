import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, seasonBase, seasonOf, forecastRow, overrideOf, seasonClamped, daysInMonth } from '../src/erp/rules-biz/projection-season.ts';
import type { SeasonRow, PlanMonth } from '../src/erp/rules-biz/projection-season.ts';

const TODAY = { y: 2026, m: 11, d: 3 };   // 3 Dec 2026
const ON = { season: true, hand: true };
const lymWith = (m: number, v: number, rest = 10): number[] => { const a: number[] = new Array<number>(12).fill(rest); a[m] = v; return a; };
const at = (plan: PlanMonth[], key: string): number => plan.findIndex(p => p.key === key);

test('plan: current month counts days left, keys and leap Feb', () => {
  const plan = buildPlan(TODAY, 9);
  assert.equal(plan.length, 9);
  assert.deepEqual([plan[0]!.key, plan[0]!.days, plan[0]!.dim, plan[0]!.partial], ['2026-12', 29, 31, true]);
  assert.deepEqual([plan[1]!.key, plan[1]!.days, plan[1]!.label], ['2027-01', 31, "Jan '27"]);
  assert.equal(plan[2]!.days, 28);
  assert.equal(daysInMonth(2028, 1), 29);
  assert.equal(buildPlan(TODAY).length, 9);
  assert.deepEqual(buildPlan({ y: NaN, m: 0, d: 1 }), []);
});

test('G1: window b (last 30 days), Jan 27 -> f 2.27, proj 683, flat 301', () => {
  const r: SeasonRow = { sku: 'A', avgSale: 9.7, last30: 291, last90: 720, lyw30: 240, lym: lymWith(0, 564) };
  const b = seasonBase(r)!;
  assert.equal(b.perDay, 8);
  const plan = buildPlan(TODAY, 9), i = at(plan, '2027-01');
  const s = seasonOf(r, plan[i]!, i, b, true)!;
  assert.equal(s.dimLy, 31); assert.equal(s.f, 2.27);
  const f = forecastRow(r, plan, ON)[i]!;
  assert.equal(f.proj, 683); assert.equal(f.flat, 301);
});

test('G2: clamp high to 2.5, Jun 27 -> 150, flat 60, tooltip clamp note', () => {
  const r: SeasonRow = { sku: 'B', avgSale: 2, last30: 30, last90: 180, lyw90: 90, lym: lymWith(5, 120) };
  assert.equal(seasonBase(r)!.perDay, 1);
  const plan = buildPlan(TODAY, 9), i = at(plan, '2027-06');
  const f = forecastRow(r, plan, ON)[i]!;
  assert.equal(f.sea!.f, 2.5); assert.equal(f.proj, 150); assert.equal(f.flat, 60);
  assert.equal(seasonClamped(f.sea!), true);
});

test('G3: avgHist uses whole year, clamp low 0.5, Feb 27 -> 42, flat 84', () => {
  const lym = lymWith(1, 28, 0); lym[2] = 702;   // year = 730 -> 2 a day
  const r: SeasonRow = { sku: 'C', avgSale: 3, avgHist: true, lym };
  assert.equal(seasonBase(r)!.perDay, 2);
  const plan = buildPlan(TODAY, 9), i = at(plan, '2027-02');
  const f = forecastRow(r, plan, ON)[i]!;
  assert.equal(f.sea!.dimLy, 28); assert.equal(f.sea!.f, 0.5); assert.equal(f.proj, 42); assert.equal(f.flat, 84);
});

test('G4: typed value in running month is pro-rated (316 x 9/30 = 95)', () => {
  const plan = buildPlan({ y: 2026, m: 10, d: 22 }, 3);
  assert.equal(plan[0]!.days, 9);
  const r: SeasonRow = { sku: ' rpc72-2020 ', avgSale: 5, lym: lymWith(10, 300) };
  const f = forecastRow(r, plan, { ...ON, overrides: { 'RPC72-2020|2026-11': 316 } });
  assert.equal(f[0]!.proj, 95); assert.equal(f[0]!.manual, true); assert.equal(f[0]!.typed, 316);
  // a later month uses the whole typed number
  const g = forecastRow(r, plan, { ...ON, overrides: { 'RPC72-2020|2026-12': 316 } });
  assert.equal(g[1]!.proj, 316);
  // hand off -> typed value ignored
  const h = forecastRow(r, plan, { season: true, hand: false, overrides: { 'RPC72-2020|2026-11': 316 } });
  assert.equal(h[0]!.manual, false);
});

test('G5: no history (sum < 12) -> flat, 1.5 x 31 = 47', () => {
  const r: SeasonRow = { sku: 'E', avgSale: 1.5, lym: lymWith(0, 1, 0.8) };
  assert.equal(seasonBase(r), null);
  const plan = buildPlan(TODAY, 9), i = at(plan, '2027-01');
  assert.equal(forecastRow(r, plan, ON)[i]!.proj, 47);
});

test('G6: last year month sold 0 -> flat, never x0', () => {
  const r: SeasonRow = { sku: 'F', avgSale: 2, lyw90: 90, lym: lymWith(0, 0, 50) };
  const plan = buildPlan(TODAY, 9), i = at(plan, '2027-01');
  const f = forecastRow(r, plan, ON)[i]!;
  assert.equal(f.sea, null); assert.equal(f.proj, 62);
});

test('G7: stopped -> proj 0 and excess = on hand; typed still wins', () => {
  const r: SeasonRow = { sku: 'G', avgSale: 5, warehouse: 100, lym: lymWith(0, 500) };
  const plan = buildPlan(TODAY, 3);
  const f = forecastRow(r, plan, { ...ON, stopped: true });
  assert.deepEqual(f.map(x => [x.proj, x.exc]), [[0, 100], [0, 100], [0, 100]]);
  const g = forecastRow(r, plan, { ...ON, stopped: true, overrides: { 'G|2027-01': 40 } });
  assert.equal(g[1]!.proj, 40); assert.equal(g[1]!.exc, 60);
});

test('season off, beyond 12 months -> flat', () => {
  const r: SeasonRow = { sku: 'H', avgSale: 2, lyw90: 90, lym: lymWith(0, 120) };
  const plan = buildPlan(TODAY, 15);
  assert.equal(forecastRow(r, plan, { season: false, hand: true })[1]!.proj, 62);
  const j = plan.findIndex((p, k) => k >= 12 && p.m === 0);
  assert.equal(seasonOf(r, plan[j]!, j, seasonBase(r), true), null);
});

test('rolling stock: carry, receipts, AWD transit, no negative carry', () => {
  const r: SeasonRow = { sku: 'K', avgSale: 1, warehouse: 10, inbReceiving: 5, awdAvail: 2, awdTransit: 7,
    rec: { '2026-12': 3, '2027-01': 4 } };
  const f = forecastRow(r, buildPlan(TODAY, 3), { season: false, hand: false, awdIdx: 1 });
  assert.deepEqual([f[0]!.oh, f[0]!.proj, f[0]!.exc], [20, 29, -9]);
  assert.deepEqual([f[1]!.oh, f[1]!.awd], [11, 7]);
});

test('new launch wins only when bigger and season on', () => {
  const r: SeasonRow = { sku: 'N', avgSale: 1 };
  const plan = buildPlan(TODAY, 2);
  const f = forecastRow(r, plan, { ...ON, nlAuto: () => ({ q: 500, how: 'x' }) });
  assert.equal(f[1]!.proj, 500); assert.equal(f[1]!.nl!.q, 500);
  assert.equal(forecastRow(r, plan, { ...ON, nlAuto: () => ({ q: 1 }) })[1]!.proj, 31);
  assert.equal(forecastRow(r, plan, { season: false, hand: true, nlAuto: () => ({ q: 500 }) })[1]!.proj, 31);
  assert.equal(forecastRow(r, plan, { ...ON, nlAuto: () => { throw new Error('x'); } })[1]!.proj, 31);
});

test('bad input is handled safely', () => {
  assert.equal(seasonBase({ lym: 'nope' }), null);
  assert.equal(overrideOf(null, 'A', '2027-01'), null);
  assert.equal(overrideOf({ 'A|2027-01': '' }, 'a', '2027-01'), null);
  const r: SeasonRow = { sku: 'Z', avgSale: 2 };
  const f = forecastRow(r, buildPlan(TODAY, 2), { ...ON, overrides: { 'Z|2027-01': 'abc' } });
  assert.equal(f[1]!.manual, false); assert.equal(f[1]!.proj, 62);
  assert.deepEqual(forecastRow(r, null as unknown as PlanMonth[], ON), []);
});
