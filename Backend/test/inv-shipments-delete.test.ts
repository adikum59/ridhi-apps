process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SupabaseInventoryStore, type ShipmentRow } from '../src/lib/inventory-store.ts';
import { makeInvShipmentsJob, type InvMode } from '../src/jobs/inv-shipments.ts';
import { MemInventoryStore } from './support-inventory.ts';
import { FakeGw, jobCtx, shipHandler, type ShipWorld } from './support-inv-amazon.ts';

const world = (o: Partial<ShipWorld> = {}): ShipWorld => ({ classic: [], awd: [], page: 2, itemPage: 2, ...o });
const one = (o: Partial<ShipWorld['classic'][0]> = {}) => ({ id: 'FBA1', name: 'Ocean (11/5/2026)', status: 'IN_TRANSIT', items: [{ SellerSKU: 'KUR-RED-M', QuantityShipped: 10 }], ...o });
const mkJob = (store: MemInventoryStore, mode: InvMode = 'write') => makeInvShipmentsJob({ store, mode });
const run = (job: ReturnType<typeof mkJob>, w: ShipWorld) => job.run({ job: 'inv-shipments', brand: 'SP' }, jobCtx(new FakeGw(shipHandler({ SP: w, CPC: world() }))));
const stored = (id: string, sku: string): ShipmentRow => ({ fba_id: id, sku, ship_date: null, eta: null, selling_month: null, qty: 1, mode: null, status: 'In Transit', transit_days: null, shipment_name: null, date_from: null });
const idsOf = (s: MemInventoryStore) => [...s.shipments.values()].map(r => r.fba_id).sort();

test('write: a stored line that Amazon no longer lists is deleted; the listed ones stay', async () => {
  const store = new MemInventoryStore();
  await store.upsertShipments('SP', [stored('GONE1', 'A'), stored('GONE2', 'B'), stored('FBA1', 'KUR-RED-M')]);
  const out: any = await run(mkJob(store), world({ classic: [one(), one({ id: 'FBA2', name: 'Air (12/1/2026)' })] }));
  const rep = out.details.brands[0];
  assert.equal(rep.deleted, 2); assert.equal(rep.deleteRefused, undefined);
  assert.deepEqual(idsOf(store), ['FBA1', 'FBA2']);
});

test('dry: the same stale lines are only counted, never deleted', async () => {
  const store = new MemInventoryStore();
  await store.upsertShipments('SP', [stored('GONE1', 'A')]);
  store.calls.length = 0;
  const out: any = await run(mkJob(store, 'dry'), world({ classic: [one()] }));
  assert.equal(out.details.brands[0].compare.onlyInStore, 1);
  assert.ok(!store.calls.includes('deleteShipments') && !store.calls.includes('upsertShipments'));
  assert.deepEqual(idsOf(store), ['GONE1']);
});

test('write: a delete that would remove most of a big store is refused (looks like a cut list); the rest is still written', async () => {
  const store = new MemInventoryStore();
  await store.upsertShipments('SP', Array.from({ length: 30 }, (_, i) => stored('OLD' + i, 'S')));
  const out: any = await run(mkJob(store), world({ classic: [one()] }));
  const rep = out.details.brands[0];
  assert.match(rep.deleteRefused, /30 of 30/); assert.equal(rep.deleted, undefined);
  assert.equal(store.shipments.size, 31); assert.ok([...store.shipments.values()].some(r => r.fba_id === 'FBA1'));
});

test('write: a small store may lose all its old lines (under the minimum), and a failing delete shows as the brand error', async () => {
  const store = new MemInventoryStore();
  await store.upsertShipments('SP', [stored('OLD1', 'A'), stored('OLD2', 'B')]);
  store.failNext.add('deleteShipments');
  await assert.rejects(run(mkJob(store), world({ classic: [one()] })), /store deleteShipments failed/);   // a failing brand makes the run fail, so it is seen
  const out2: any = await run(mkJob(store), world({ classic: [one()] }));
  assert.equal(out2.details.brands[0].deleted, 2); assert.deepEqual(idsOf(store), ['FBA1']);
});

test('store: deleteShipments checks its input and the database answer', async () => {
  const calls: any[] = [];
  const db = { async upsert() { return 0; }, async select() { return []; }, async logRun() {}, async rpc(fn: string, a: any) { calls.push([fn, a]); return a.p_keys.length; } } as any;
  const s = new SupabaseInventoryStore(db);
  assert.equal(await s.deleteShipments('SP', []), 0); assert.equal(calls.length, 0);
  await assert.rejects(s.deleteShipments('XX' as any, [{ fba_id: 'a', sku: 'b' }]), /unknown brand/);
  await assert.rejects(s.deleteShipments('SP', [{ fba_id: '', sku: 'b' }]), /no FBA ID/);
  assert.equal(await s.deleteShipments('SP', [{ fba_id: 'a', sku: 'b' }, { fba_id: 'c', sku: 'd' }]), 2);
  assert.equal(calls[0][0], 'delete_shipments'); assert.deepEqual(Object.keys(calls[0][1]), ['p_brand', 'p_keys']);
  const short = new SupabaseInventoryStore({ ...db, async rpc() { return 1; } } as any);
  await assert.rejects(short.deleteShipments('SP', [{ fba_id: 'a', sku: 'b' }, { fba_id: 'c', sku: 'd' }]), /removed 1 of 2/);
  await assert.rejects(s.deleteShipments('SP', Array.from({ length: 5001 }, (_, i) => ({ fba_id: 'a' + i, sku: 's' }))), /5000/);
});

test('memory store: a delete of a line it does not hold fails and changes nothing (as the database function does)', async () => {
  const m = new MemInventoryStore();
  await m.upsertShipments('SP', [stored('A1', 'S')]);
  await assert.rejects(m.deleteShipments('SP', [{ fba_id: 'A1', sku: 'S' }, { fba_id: 'NO', sku: 'S' }]), /fewer rows/);
  assert.equal(m.shipments.size, 1);
});
