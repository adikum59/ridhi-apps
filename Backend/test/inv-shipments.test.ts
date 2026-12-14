process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OPS } from '../src/lib/amazon-limits.ts';
import { ThrottledError } from '../src/lib/gateway.ts';
import type { ShipmentRow } from '../src/lib/inventory-store.ts';
import { makeInvShipmentsJob, invMode, trimSeen, type InvMode } from '../src/jobs/inv-shipments.ts';
import {
  DEFAULT_SETTINGS, checkSeen, compareShipments, dateFromName, linesToRows, modeFromName, parseSettings, sellMonth, transitDays,
  type ShipLine,
} from '../src/jobs/inv-ship-rules.ts';
import { MAX_LIST_PAGES } from '../src/jobs/inv-ship-fetch.ts';
import { haveGs, plainJson } from './support-shopify.ts';
import { MemInventoryStore } from './support-inventory.ts';
import {
  DAY, FakeGw, NOW, httpErr, jobCtx, loadInvSync, randomSettings, randomShipWorld, rng, shipHandler, shipSpRetry,
  type ShipWorld,
} from './support-inv-amazon.ts';

const GS = haveGs('InvSync.gs');
const iso = (ms: number) => new Date(ms).toISOString();
const world = (o: Partial<ShipWorld> = {}): ShipWorld => ({ classic: [], awd: [], page: 2, itemPage: 2, ...o });
const mkJob = (store: MemInventoryStore, mode: InvMode = 'write', extra: any = {}) => makeInvShipmentsJob({ store, mode, ...extra });
const run = (job: ReturnType<typeof mkJob>, gw: FakeGw, brand?: 'SP' | 'CPC', o: any = {}) => job.run({ job: 'inv-shipments', ...(brand ? { brand } : {}) }, jobCtx(gw, o));
const gwFor = (sp: ShipWorld, cpc: ShipWorld = world()) => new FakeGw(shipHandler({ SP: sp, CPC: cpc }));
const rowsOf = (s: MemInventoryStore, b = 'SP') => [...s.shipments].filter(([k]) => k.startsWith(b + '\u0001')).map(([, r]) => r);
const stripSeen = (rs: ShipmentRow[]) => rs.map(({ first_seen_at: _f, ...r }) => r);

const one = (o: Partial<ShipWorld['classic'][0]> = {}) => ({ id: 'FBA1', name: 'Ocean (11/5/2026)', status: 'IN_TRANSIT', items: [{ SellerSKU: 'KUR-RED-M', QuantityShipped: 10 }], ...o });

/* ---------- rules against the real .gs ---------- */

test('the date, mode, transit and month rules give the .gs answers (hand-checked, then 300 random)', () => {
  assert.equal(dateFromName('Ocean (11/5/2026)'), Date.UTC(2026, 10, 4, 18, 30));              // 5 Nov 2026 00:00 IST
  assert.equal(dateFromName('Air (12/1/2026 14:30)'), Date.UTC(2026, 11, 1, 9, 0));
  assert.equal(dateFromName('no date'), 0);
  assert.equal(modeFromName('Ocean x'), 'Sea'); assert.equal(modeFromName('my SEA lot'), 'Sea'); assert.equal(modeFromName('Air express'), 'Air');
  assert.equal(modeFromName('Seaside'), 'AWD'); assert.equal(modeFromName('AIRBUS'), 'AWD'); assert.equal(modeFromName(null), 'AWD');
  assert.equal(transitDays('Air', DEFAULT_SETTINGS), 15); assert.equal(transitDays('AWD', DEFAULT_SETTINGS), 7); assert.equal(transitDays('Sea', DEFAULT_SETTINGS), 80);
  assert.equal(sellMonth(Date.UTC(2026, 10, 20, 6), 20), '2026-11'); assert.equal(sellMonth(Date.UTC(2026, 10, 21, 6), 20), '2026-12');   // the 20th is still this month, the 21st is next
  assert.equal(sellMonth(Date.UTC(2026, 11, 25, 6), 20), '2027-01');
  assert.throws(() => sellMonth(NaN, 20), /real time/);
  if (!GS) return;
  const g = loadInvSync();
  const r = rng(5);
  const names = ['Ocean (1/2/2026)', 'Air (12/31/2026 23:59)', '(2/30/2026 10:5)', 'sea (13/45/2026)', 'x (9/9/2026 9:09) air', 'none', '', 'Air ocean', 'a(1/1/0050)', '(0/0/2026)', 'AIR sea'];
  for (let i = 0; i < 300; i++) {
    const name = i < names.length ? names[i] : r.pick(names) + (r.chance(0.5) ? ` (${1 + r.int(12)}/${1 + r.int(31)}/${2024 + r.int(4)}${r.chance(0.4) ? ` ${r.int(24)}:${String(r.int(60)).padStart(2, '0')}` : ''})` : '');
    g.w.ctx.N = name;
    assert.equal(dateFromName(name), g.w.run('invShipDateFromName_(N)'), name);
    assert.equal(modeFromName(name), g.w.run('invModeFromName_(N)'), name);
    const ms = NOW + (r.int(900) - 300) * DAY + r.int(86400) * 1000, cutoff = 1 + r.int(31), mode = r.pick(['Air', 'Sea', 'AWD']);
    g.w.ctx.MS = ms; g.w.ctx.CO = cutoff; g.w.ctx.MO = mode; g.w.ctx.S = { air: 11, sea: 77, awd: 5 };
    assert.equal(sellMonth(ms, cutoff), g.w.run('invSellMonth_(MS, CO)'));
    assert.equal(transitDays(mode, { air: 11, sea: 77, awd: 5, cutoff: 1 }), g.w.run('invTransit_(MO, S)'));
  }
});

test('settings: defaults, stored values, junk takes the default, an absurd number is refused (the .gs rule for the first three)', () => {
  assert.deepEqual(parseSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(parseSettings({ air: 10, sea: '60', awd: '', cutoff: null }), { air: 10, sea: 60, awd: 7, cutoff: 20 });
  assert.deepEqual(parseSettings({ air: 'abc' }), DEFAULT_SETTINGS);
  assert.throws(() => parseSettings({ sea: 8000 }), /outside 0\.\.400/);
  assert.throws(() => parseSettings({ air: -1 }), /outside/);
  assert.throws(() => parseSettings({ cutoff: 0 }), /cutoff/);
  assert.throws(() => parseSettings([1]), /not an object/);
  if (!GS) return;
  const g = loadInvSync();
  const r = rng(8);
  for (let i = 0; i < 60; i++) {
    const raw: any = {};
    for (const k of ['air', 'sea', 'awd', 'cutoff']) if (r.chance(0.8)) raw[k] = r.pick([5, 30, '12', '', null, 'abc', 25, 1, 31]);
    g.w.ctx.RAW = raw;
    g.w.run('invGet_ = function () { return RAW; }');
    const a: any = plainJson(g.w.run('invSettings_()'));
    assert.deepEqual(parseSettings(raw), { air: a.air, sea: a.sea, awd: a.awd, cutoff: a.cutoff });
  }
});

/* ---------- the whole step against the real .gs, on random shipments ---------- */

interface GsOut { rows: ShipmentRow[]; seen: Record<string, number> }
function gsShip(w: ShipWorld, set: any, seen0: Record<string, number>): GsOut {
  const g = loadInvSync();
  Object.assign(g.w.ctx, { SPR: shipSpRetry(w), SET: { ...set, safety: 30, growth: 0 }, SEEN: { ...seen0 }, OUT: [] });
  g.w.run('spRetry_ = function (p) { return SPR(p); }; invSettings_ = function () { return SET; }; invGet_ = function () { return SEEN; }; invPut_ = function () {}; invWriteSet_ = function (c, b, i, rows) { OUT = rows; };');
  const res: any = g.w.run('INV_STEPS.ship("SP", {}, Date.now() + 1e9)');
  assert.equal(res.done, true);
  const lines: ShipLine[] = (plainJson(g.w.ctx.OUT) as any[]).map(a => ({ shipMs: a[0], eta: a[1], ym: a[2], id: a[3], sku: a[4], qty: a[5], mode: a[6], status: a[7], days: a[8], name: a[9], from: a[10] }));
  return { rows: linesToRows(lines), seen: plainJson(g.w.ctx.SEEN) };
}

async function tsShip(w: ShipWorld, set: any, seen0: Record<string, number>) {
  const store = new MemInventoryStore();
  store.meta.set('inv-settings', set);
  store.meta.set('inv-shipseen-SP', seen0);
  const gw = gwFor(w);
  await run(mkJob(store), gw, 'SP');
  return { rows: rowsOf(store), seen: (store.meta.get('inv-shipseen-SP') ?? {}) as Record<string, number>, gw };
}

test('the job gives the .gs rows and first-seen map: fixed fixture and 40 random ones', async () => {
  const fixed = world({
    classic: [one(), one({ id: 'FBA2', name: 'Air express', status: 'CHECKED_IN', items: [{ SellerSKU: 'A1', QuantityShipped: '12' }, { SellerSKU: 'A1', QuantityShipped: 3 }] }), one({ id: 'FBA3', status: 'DELIVERED' })],
    awd: [{ id: 'STAR-1', status: 'CREATED', createdAt: '2026-11-30T10:00:00Z', detail: { shipmentSkuQuantities: [{ sku: 'B2', expectedQuantity: { quantity: 40 } }] } }],
    page: 2, itemPage: 1,
  });
  if (GS) {
    const exp = gsShip(fixed, DEFAULT_SETTINGS, {}), got = await tsShip(fixed, DEFAULT_SETTINGS, {});
    assert.deepEqual(stripSeen(got.rows), exp.rows);
    assert.equal(exp.rows.length, 3);                                            // FBA1, FBA2 A1 (12+3 added up), STAR-1
  }
  const t = await tsShip(fixed, DEFAULT_SETTINGS, {});
  const f1 = t.rows.find(r => r.fba_id === 'FBA1')!;
  assert.deepEqual(stripSeen([f1])[0], { fba_id: 'FBA1', sku: 'KUR-RED-M', ship_date: '2026-11-04T18:30:00.000Z', eta: iso(Date.UTC(2026, 10, 4, 18, 30) + 80 * DAY), selling_month: '2027-02', qty: 10, mode: 'Sea', status: 'In Transit', transit_days: 80, shipment_name: 'Ocean (11/5/2026)', date_from: 'name' });
  const a1 = t.rows.find(r => r.fba_id === 'FBA2')!;
  assert.equal(a1.qty, 15); assert.equal(a1.mode, 'Air'); assert.equal(a1.status, 'Checked In'); assert.equal(a1.date_from, 'first seen'); assert.equal(a1.ship_date, iso(NOW));
  const awd = t.rows.find(r => r.fba_id === 'STAR-1')!;
  assert.deepEqual([awd.mode, awd.transit_days, awd.date_from, awd.qty, awd.shipment_name], ['AWD', 80, 'created', 40, 'STAR-1']);   // AWD uses the SEA days (kept quirk)
  assert.equal(t.rows.some(r => r.fba_id === 'FBA3'), false);                    // Delivered is not kept
  if (!GS) return;
  for (let seed = 1; seed <= 40; seed++) {
    const r = rng(seed * 7919), w = randomShipWorld(r), set = randomSettings(r);
    const seen0: Record<string, number> = {};
    for (const c of w.classic) if (r.chance(0.3)) seen0[c.id] = NOW - r.int(60) * DAY;
    for (const a of w.awd) if (r.chance(0.3)) seen0[a.id] = NOW - r.int(60) * DAY;
    const exp = gsShip(w, set, seen0), got = await tsShip(w, set, seen0);
    assert.deepEqual(stripSeen(got.rows), exp.rows, `rows, seed ${seed}`);
    assert.deepEqual(got.seen, exp.seen, `seen, seed ${seed}`);
  }
});

/* ---------- modes ---------- */

test('modes: only the exact words turn the job on', () => {
  for (const v of [undefined, '', 'off', 'on', 'true', '1', 'writ', 'drywrite', 'yes']) assert.equal(invMode(v), 'off', String(v));
  assert.equal(invMode('dry'), 'dry'); assert.equal(invMode(' WRITE '), 'write'); assert.equal(invMode('Dry'), 'dry');
});

test('off (the default): nothing is called, nothing is read, nothing is written', async () => {
  const store = new MemInventoryStore(), gw = gwFor(world({ classic: [one()] }));
  const out: any = await makeInvShipmentsJob({ store }).run({ job: 'inv-shipments' }, jobCtx(gw));          // INV_SHIPMENTS_JOB not set
  assert.equal(out.rows, 0); assert.match(out.details.skipped, /off/);
  const out2: any = await makeInvShipmentsJob({ store }).run({ job: 'inv-shipments' }, jobCtx(gw, { env: { INV_SHIPMENTS_JOB: 'maybe' } }));
  assert.match(out2.details.skipped, /off/);
  assert.equal(gw.calls.length, 0); assert.deepEqual(store.calls, []);
  const out3: any = await makeInvShipmentsJob({ store }).run({ job: 'inv-shipments', brand: 'SP' }, jobCtx(gw, { env: { INV_SHIPMENTS_JOB: 'dry' } }));   // read from the env
  assert.equal(out3.details.mode, 'dry');
});

test('dry: compares and writes NOTHING (no rows, no first-seen map)', async () => {
  const store = new MemInventoryStore();
  await store.upsertShipments('SP', [
    { fba_id: 'FBA1', sku: 'KUR-RED-M', ship_date: '2026-11-04T18:30:00+00:00', eta: iso(Date.UTC(2026, 10, 4, 18, 30) + 80 * DAY), selling_month: '2027-02', qty: 10, mode: 'Sea', status: 'In Transit', transit_days: 80, shipment_name: 'Ocean (11/5/2026)', date_from: 'name' },   // same (other time notation)
    { fba_id: 'FBA2', sku: 'A1', ship_date: iso(NOW), eta: iso(NOW), selling_month: '2026-12', qty: 99, mode: 'Air', status: 'Working', transit_days: 15, shipment_name: 'Air express', date_from: 'first seen' },                           // changed
    { fba_id: 'OLD9', sku: 'Z', ship_date: null, eta: null, selling_month: null, qty: 1, mode: null, status: null, transit_days: null, shipment_name: null, date_from: null },                                                              // only in store
  ]);
  const w = world({ classic: [one(), one({ id: 'FBA2', name: 'Air express', items: [{ SellerSKU: 'A1', QuantityShipped: 4 }] }), one({ id: 'FBA4', name: 'Sea (12/1/2026)' })] });
  store.calls.length = 0;
  const gw = gwFor(w);
  const out: any = await run(mkJob(store, 'dry'), gw, 'SP');
  const rep = out.details.brands[0];
  assert.equal(out.rows, 0);
  assert.deepEqual([rep.compare.same, rep.compare.fresh, rep.compare.changed, rep.compare.onlyInStore], [1, 1, 1, 1]);
  assert.deepEqual(rep.compare.samples.onlyInStore, ['OLD9 / Z']); assert.equal(rep.compare.samples.changed[0].diff.qty[0], 99);
  assert.equal(rep.compare.samples.new[0].fba_id, 'FBA4');
  assert.ok(store.calls.every(c => c.startsWith('get')), 'only reads: ' + store.calls.join());
  assert.equal(store.meta.has('inv-shipseen-SP'), false); assert.equal(rowsOf(store).length, 3);
  assert.ok(gw.calls.length > 0);
});

/* ---------- write ---------- */

test('write: new and changed rows only; a known row keeps its first_seen_at; the second run writes nothing', async () => {
  const store = new MemInventoryStore(), w = world({ classic: [one(), one({ id: 'FBA2', name: 'Air (12/1/2026)' })] });
  const job = mkJob(store);
  const o1: any = await run(job, gwFor(w), 'SP');
  assert.equal(o1.rows, 2); assert.equal(rowsOf(store).length, 2);
  // the store knows an earlier first_seen_at for FBA1
  const k = ['SP', 'FBA1', 'KUR-RED-M'].join('\u0001');
  store.shipments.set(k, { ...store.shipments.get(k)!, first_seen_at: '2026-10-01T00:00:00.000Z' });
  store.calls.length = 0;
  const o2: any = await run(job, gwFor(w), 'SP');
  assert.equal(o2.rows, 0); assert.ok(!store.calls.includes('upsertShipments') || o2.details.brands[0].wrote === 0);
  // now FBA1 changes status: the write carries the stored first_seen_at
  w.classic[0].status = 'CHECKED_IN';
  const spy: any[] = [];
  const orig = store.upsertShipments.bind(store);
  store.upsertShipments = async (b, rows) => { spy.push(...rows); return orig(b, rows); };
  const o3: any = await run(job, gwFor(w), 'SP');
  assert.equal(o3.rows, 1); assert.equal(spy.length, 1); assert.equal(spy[0].first_seen_at, '2026-10-01T00:00:00.000Z'); assert.equal(spy[0].status, 'Checked In');
  // a brand-new row is sent WITHOUT first_seen_at
  w.classic.push(one({ id: 'FBA7' })); spy.length = 0;
  await run(job, gwFor(w), 'SP');
  assert.equal(spy.length, 1); assert.equal('first_seen_at' in spy[0], false);
});

test('a shipment with no date in its name keeps the first day we saw it, even after the map is lost; AWD with no created date too', async () => {
  const store = new MemInventoryStore();
  const w = world({ classic: [one({ id: 'FBA5', name: 'Air express' })], awd: [{ id: 'STAR-9', status: 'SHIPPED', createdAt: '', detail: { shipmentSkuQuantities: [{ sku: 'A1', expectedQuantity: { quantity: 5 } }] } }] });
  const job = mkJob(store);
  await run(job, gwFor(w), 'SP', { now: () => NOW });
  assert.deepEqual(rowsOf(store).map(r => [r.fba_id, r.ship_date, r.date_from]), [['FBA5', iso(NOW), 'first seen'], ['STAR-9', iso(NOW), 'first seen']]);
  assert.deepEqual(store.meta.get('inv-shipseen-SP'), { FBA5: NOW, 'STAR-9': NOW });
  await run(job, gwFor(w), 'SP', { now: () => NOW + 9 * DAY });                         // 9 days later: same date, nothing changes
  assert.equal(rowsOf(store)[0].ship_date, iso(NOW)); assert.equal(rowsOf(store)[0].eta, iso(NOW + 15 * DAY));
  store.meta.delete('inv-shipseen-SP');                                                  // the map is lost: the store's own row says it
  const o: any = await run(job, gwFor(w), 'SP', { now: () => NOW + 20 * DAY });
  assert.equal(rowsOf(store)[0].ship_date, iso(NOW)); assert.equal(o.rows, 0);
  assert.deepEqual(store.meta.get('inv-shipseen-SP'), { FBA5: NOW, 'STAR-9': NOW });      // and the map is rebuilt
});

test('the same shipment twice in the list is counted once; the same SKU twice inside it is added up; junk lines are skipped', async () => {
  const store = new MemInventoryStore();
  const w = world({ classic: [one({ items: [{ SellerSKU: 'A1', QuantityShipped: 5 }, { SellerSKU: 'A1', QuantityShipped: 7 }, { SellerSKU: '', QuantityShipped: 9 }, { SellerSKU: 'B2', QuantityShipped: 0 }, { SellerSKU: 'C-3', QuantityShipped: '4x' }] })], page: 5 });
  w.classic.push({ ...w.classic[0] });
  await run(mkJob(store), gwFor(w), 'SP');
  assert.deepEqual(rowsOf(store).map(r => [r.sku, r.qty]).sort(), [['A1', 12], ['C-3', 4]]);
});

test('a name date that cannot be real (year 0050) is treated as no date; the shipment takes its first-seen day', async () => {
  const store = new MemInventoryStore();
  await run(mkJob(store), gwFor(world({ classic: [one({ name: 'Ocean (1/1/0050)' })] })), 'SP');
  assert.deepEqual([rowsOf(store)[0].date_from, rowsOf(store)[0].ship_date], ['first seen', iso(NOW)]);
});

test('settings come from the store (meta inv-settings); without them the defaults; a bad one refuses the brand', async () => {
  const store = new MemInventoryStore();
  store.meta.set('inv-settings', { sea: 50, cutoff: 10 });
  const o: any = await run(mkJob(store), gwFor(world({ classic: [one()] })), 'SP');
  assert.equal(rowsOf(store)[0].transit_days, 50); assert.equal(o.details.brands[0].settingsFrom, 'stored');
  const s2 = new MemInventoryStore();
  const o2: any = await run(mkJob(s2), gwFor(world({ classic: [one()] })), 'SP');
  assert.equal(o2.details.brands[0].settingsFrom, 'defaults');
  const s3 = new MemInventoryStore(); s3.meta.set('inv-settings', { sea: 9000 });
  await assert.rejects(run(mkJob(s3), gwFor(world({ classic: [one()] })), 'SP'), /SP: .*outside 0\.\.400/);
  assert.equal(rowsOf(s3).length, 0);
});

/* ---------- refusals: a failed or partial answer writes nothing and keeps the old rows ---------- */

async function seeded(): Promise<{ store: MemInventoryStore; before: string }> {
  const store = new MemInventoryStore();
  await run(mkJob(store), gwFor(world({ classic: [one(), one({ id: 'FBA2', name: 'Air (12/1/2026)' })] })), 'SP');
  store.calls.length = 0;
  return { store, before: JSON.stringify([...store.shipments]) + JSON.stringify([...store.meta]) };
}
const wasUntouched = (s: MemInventoryStore, before: string) => {
  assert.equal(JSON.stringify([...s.shipments]) + JSON.stringify([...s.meta]), before);
  assert.ok(!s.calls.includes('upsertShipments') && !s.calls.includes('setMeta'), 'no write call: ' + s.calls.join());
};
const newer = () => world({ classic: [one({ items: [{ SellerSKU: 'KUR-RED-M', QuantityShipped: 77 }] }), one({ id: 'FBA2', name: 'Air (12/1/2026)' }), one({ id: 'FBA8' })], awd: [{ id: 'STAR-1', status: 'CREATED', createdAt: iso(NOW), detail: { shipmentSkuQuantities: [{ sku: 'B2', expectedQuantity: { quantity: 8 } }] } }], page: 1 });

test('refusals: an items call failing, the list failing on a later page, a bad token, a missing payload, a cut list: nothing written, old rows stay', async () => {
  const cases: [string, (gw: FakeGw) => void, RegExp][] = [
    ['an items call answers 500', gw => { gw.fail = (op, req) => (op === 'inboundV0.getShipmentItems' && String(req.path).includes('FBA2') ? httpErr(op, 500) : undefined); }, /500/],
    ['an items call answers 400', gw => { gw.fail = (op, req) => (op === 'inboundV0.getShipmentItems' && String(req.path).includes('FBA8') ? httpErr(op, 400) : undefined); }, /400/],
    ['page 2 of the list fails', gw => { let n = 0; gw.fail = op => (op === 'inboundV0.getShipments' && ++n === 2 ? httpErr(op, 503) : undefined); }, /503/],
    ['the AWD list fails (not a 403)', gw => { gw.fail = op => (op === 'awd.listInboundShipments' ? httpErr(op, 500) : undefined); }, /500/],
    ['an AWD detail fails', gw => { gw.fail = op => (op === 'awd.getInboundShipment' ? httpErr(op, 500) : undefined); }, /500/],
    ['the list has no payload', gw => { const h = gw.handle; gw.handle = (op, b, r) => (op === 'inboundV0.getShipments' ? {} : h(op, b, r)); }, /no payload/],
    ['the items have no payload', gw => { const h = gw.handle; gw.handle = (op, b, r) => (op === 'inboundV0.getShipmentItems' ? null : h(op, b, r)); }, /no payload/],
    ['a repeated page token', gw => { const h = gw.handle; gw.handle = (op, b, r) => (op === 'inboundV0.getShipments' ? { payload: { ShipmentData: [], NextToken: 'same' } } : h(op, b, r)); }, /repeated a page token/],
    ['a list that never ends', gw => { let n = 0; gw.handle = (op, b, r) => (op === 'inboundV0.getShipments' ? { payload: { ShipmentData: [], NextToken: 'n' + ++n } } : {}); }, new RegExp(`past ${MAX_LIST_PAGES} pages`)],
    ['a call that never answers', gw => { gw.handle = () => new Promise(() => {}); }, /took longer/],
  ];
  for (const [what, brk, re] of cases) {
    const { store, before } = await seeded();
    const gw = gwFor(newer()); brk(gw);
    await assert.rejects(run(mkJob(store, 'write', { callTimeoutMs: 30 }), gw, 'SP'), re, what);
    wasUntouched(store, before);
  }
});

test('refusal: the time budget used up in the middle writes nothing', async () => {
  const { store, before } = await seeded();
  let t = NOW; const gw = gwFor(newer());
  const h = gw.handle; gw.handle = (op, b, r) => { t += 40_000; return h(op, b, r); };          // every call takes 40 s
  await assert.rejects(run(mkJob(store, 'write', { budgetMs: 100_000 }), gw, 'SP', { now: () => t }), /out of time/);
  wasUntouched(store, before);
});

test('refusal: no lines at all while the store holds rows (a page of zeros); but an empty answer on an empty store is fine', async () => {
  const { store, before } = await seeded();
  await assert.rejects(run(mkJob(store), gwFor(world()), 'SP'), /no shipment lines at all/);
  wasUntouched(store, before);
  const empty = new MemInventoryStore();
  const o: any = await run(mkJob(empty), gwFor(world()), 'SP');
  assert.equal(o.rows, 0); assert.deepEqual(empty.calls.filter(c => c.startsWith('upsert') || c === 'setMeta'), []);
  // shipments that all have empty items are the same thing
  const s3 = (await seeded()).store;
  await assert.rejects(run(mkJob(s3), gwFor(world({ classic: [one({ items: [] })] })), 'SP'), /no shipment lines/);
});

test('a store that fails on write: the error shows, and the first-seen map is not saved', async () => {
  const store = new MemInventoryStore();
  store.failNext.add('upsertShipments');
  await assert.rejects(run(mkJob(store), gwFor(world({ classic: [one({ name: 'Air express' })] })), 'SP'), /store upsertShipments failed/);
  assert.equal(store.meta.has('inv-shipseen-SP'), false);
  const s2 = new MemInventoryStore(); s2.meta.set('inv-shipseen-SP', [1, 2]);
  await assert.rejects(run(mkJob(s2), gwFor(world({ classic: [one()] })), 'SP'), /first-seen map is not an object/);
  const s3 = new MemInventoryStore(); s3.meta.set('inv-shipseen-SP', { A: 'x' });
  await assert.rejects(run(mkJob(s3), gwFor(world({ classic: [one()] })), 'SP'), /bad time/);
});

test('two answers that are not faults: items 404 (a warning, the rest is written) and the AWD role not granted (403: classic only)', async () => {
  const store = new MemInventoryStore();
  const gw = gwFor(world({ classic: [one(), one({ id: 'FBA2', name: 'Air (12/1/2026)' })] }));
  gw.fail = (op, req) => (op === 'inboundV0.getShipmentItems' && String(req.path).includes('FBA2') ? httpErr(op, 404) : op === 'awd.listInboundShipments' ? httpErr(op, 403) : undefined);
  const o: any = await run(mkJob(store), gw, 'SP');
  assert.deepEqual(rowsOf(store).map(r => r.fba_id), ['FBA1']);
  assert.equal(o.details.brands[0].warnings.length, 2); assert.match(o.details.brands[0].warnings.join(), /404[\s\S]*403|403[\s\S]*404/);
  // an AWD detail that is gone (404) is skipped the same way
  const s2 = new MemInventoryStore();
  const g2 = gwFor(world({ awd: [{ id: 'STAR-1', status: 'CREATED', createdAt: iso(NOW), detail: {} }, { id: 'STAR-2', status: 'CREATED', createdAt: iso(NOW), detail: { shipmentSkuQuantities: [{ sku: 'A1', expectedQuantity: { quantity: 3 } }] } }] }));
  g2.fail = (op, req) => (op === 'awd.getInboundShipment' && String(req.path).includes('STAR-1') ? httpErr(op, 404) : undefined);
  await run(mkJob(s2), g2, 'SP');
  assert.deepEqual(rowsOf(s2).map(r => r.fba_id), ['STAR-2']);
});

/* ---------- the way it talks to Amazon, and to the queue ---------- */

test('every Amazon call: a known operation, the right dataset and job, the brand\'s marketplace, ids encoded', async () => {
  const store = new MemInventoryStore();
  const gw = gwFor(world({ classic: [one({ id: 'FBA/odd id' })], awd: [{ id: 'STAR-1', status: 'CREATED', createdAt: iso(NOW), detail: {} }], page: 1 }), world({ classic: [one({ id: 'C1' })] }));
  await run(mkJob(store), gw);                                                           // both brands
  assert.ok(gw.calls.length >= 6);
  for (const c of gw.calls) {
    assert.ok(Object.hasOwn(OPS, c.op), c.op);
    assert.deepEqual(c.ctx, { dataset: 'inbound-shipments', job: 'inv-shipments' });
  }
  const mp = (b: string) => gw.calls.filter(c => c.brand === b && c.req.query?.MarketplaceId).map(c => c.req.query.MarketplaceId);
  assert.ok(mp('SP').length && mp('SP').every(m => m === 'ATVPDKIKX0DER')); assert.ok(mp('CPC').length && mp('CPC').every(m => m === 'CPCMARKET'));
  const first = gw.calls.find(c => c.op === 'inboundV0.getShipments')!.req.query;
  assert.equal(first.QueryType, 'DATE_RANGE'); assert.match(first.ShipmentStatusList, /CHECKED_IN/);
  assert.ok(Date.parse(first.LastUpdatedBefore) - Date.parse(first.LastUpdatedAfter) === 150 * DAY);
  assert.ok(gw.calls.some(c => c.req.path === '/fba/inbound/v0/shipments/FBA%2Fodd%20id/items'));
  assert.deepEqual(rowsOf(store, 'CPC').map(r => r.fba_id), ['C1']);                      // rows are kept per brand
  const sp = rowsOf(store, 'SP').map(r => r.fba_id).sort();
  assert.deepEqual(sp, ['FBA/odd id']);
});

test('queue behaviour: one brand failing does not stop the other; speed-limit "come back later" is passed on as such', async () => {
  const store = new MemInventoryStore();
  const gw = gwFor(world({ classic: [one()] }), world({ classic: [one({ id: 'C1' })] }));
  gw.fail = (op, req, brand) => (brand === 'SP' && op === 'inboundV0.getShipments' ? httpErr(op, 500) : undefined);
  await assert.rejects(run(mkJob(store), gw), /SP: .*500/);
  assert.deepEqual(rowsOf(store, 'CPC').map(r => r.fba_id), ['C1']); assert.equal(rowsOf(store, 'SP').length, 0);
  const g2 = gwFor(world({ classic: [one()] }));
  g2.fail = () => new ThrottledError('x', 12_000, 'limit');
  await assert.rejects(run(mkJob(new MemInventoryStore()), g2, 'SP'), (e: any) => e instanceof ThrottledError && e.retryAfterMs === 12_000);
  await assert.rejects(run(mkJob(new MemInventoryStore()), g2), (e: any) => e instanceof ThrottledError);            // both brands throttled: still "come back later"
});

test('task checks: unknown brand, unknown args; one run at a time', async () => {
  const store = new MemInventoryStore(), gw = gwFor(world({ classic: [one()] }));
  const job = mkJob(store);
  await assert.rejects(job.run({ job: 'inv-shipments', brand: 'XX' as any }, jobCtx(gw)), /not SP or CPC/);
  await assert.rejects(job.run({ job: 'inv-shipments', args: { force: true } }, jobCtx(gw)), /unknown arg "force"/);
  await assert.rejects(job.run({ job: 'inv-shipments', args: [] as any }, jobCtx(gw)), /args must be an object/);
  assert.equal(gw.calls.length, 0);
  await job.run({ job: 'inv-shipments', brand: 'SP', args: {} }, jobCtx(gw));                // {} is fine
  let release!: () => void;
  let held = false;
  const slow = new FakeGw((op) => {
    if (op === 'inboundV0.getShipments' && !held) { held = true; return new Promise(r => { release = () => r({ payload: { ShipmentData: [] } }); }); }
    return op === 'awd.listInboundShipments' ? { shipments: [] } : { payload: { ShipmentData: [] } };
  });
  const j2 = mkJob(new MemInventoryStore(), 'dry');
  const first = run(j2, slow, 'SP');
  await new Promise(r => setTimeout(r, 20));
  const second: any = await run(j2, slow, 'SP');
  assert.match(second.details.skipped, /still going/);
  release(); await first;
  const third: any = await run(j2, new FakeGw(() => ({ payload: { ShipmentData: [] } })), 'SP');   // the guard is released again
  assert.equal(third.details.mode, 'dry');
});

/* ---------- small rules ---------- */

test('rule helpers: seen map is trimmed to the newest, checkSeen, and compare treats time notations as equal', () => {
  const seen: Record<string, number> = {};
  for (let i = 1; i <= 10; i++) seen['id' + i] = i * 1000;
  assert.deepEqual(Object.keys(trimSeen(seen, 3)).sort(), ['id10', 'id8', 'id9']);
  assert.deepEqual(checkSeen(null), {}); assert.throws(() => checkSeen({ a: 0 }), /bad time/);
  const row: ShipmentRow = { fba_id: 'F', sku: 'S', ship_date: '2026-11-04T18:30:00.000Z', eta: null, selling_month: '2026-12', qty: 1, mode: 'Sea', status: 'Working', transit_days: 80, shipment_name: 'n', date_from: 'name' };
  const c = compareShipments([row], [{ ...row, ship_date: '2026-11-04T18:30:00+00:00', first_seen_at: 'x' }]);
  assert.equal(c.same, 1); assert.equal(c.toWrite.length, 0);
  const c2 = compareShipments([row], [{ ...row, eta: iso(NOW), first_seen_at: 'x' }]);
  assert.equal(c2.changed, 1); assert.equal(c2.toWrite[0].first_seen_at, 'x');
});
