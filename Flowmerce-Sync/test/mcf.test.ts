import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runMcf, mapDetail, mapTracking, mapHeader, cleanTracking, MCF_FROM } from '../src/mcf.ts';
import { HttpError } from '../src/http.ts';

const LIST = '/fba/outbound/2020-07-01/fulfillmentOrders';

function fakeDb(cursor: Record<string, any> = {}) {
  const orders = new Map<string, { detail: boolean }>();
  const pkgs: { o: string; n: number; delivered: boolean; checked: boolean }[] = [];
  const finished: any[] = [], updates: any[] = [];
  return {
    orders, pkgs, finished, updates,
    jobStart: async () => ({ ok: true, job_id: 'job', run_id: 'run', cursor }),
    jobFinish: async (_j: string, _r: string, _o: string, status: string, cur: any, read: number, written: number, calls: number, err: string | null) => {
      finished.push({ status, cursor: cur, read, written, calls, err });
    },
    mcfIngest: async (_s: string, rows: any[]) => {
      for (const r of rows) {
        const o = orders.get(r.seller_fulfillment_order_id) || { detail: false };
        if ('items' in r) o.detail = true;
        orders.set(r.seller_fulfillment_order_id, o);
        for (const p of r.packages || []) pkgs.push({ o: r.seller_fulfillment_order_id, n: p.package_number, delivered: false, checked: false });
      }
      return { orders: rows.length, items: 0, packages: 0 };
    },
    mcfNeedDetail: async () => [...orders].filter(([, o]) => !o.detail).map(([id]) => id).slice(0, 20),
    mcfMarkDetail: async (_s: string, ids: string[]) => { ids.forEach(i => { orders.get(i)!.detail = true; }); return ids.length; },
    mcfNeedTracking: async () => pkgs.filter(p => !p.delivered && !p.checked).slice(0, 20).map(p => ({ o: p.o, n: p.n })),
    mcfPackageUpdate: async (_s: string, rows: any[]) => {
      for (const r of rows) {
        const p = pkgs.find(x => x.o === r.seller_fulfillment_order_id && x.n === r.package_number)!;
        p.checked = true; if (r.delivered_at) p.delivered = true; updates.push(r);
      }
      return rows.length;
    },
  } as any;
}

function fakeAmazon(script: (path: string, q: Record<string, string>) => any) {
  const seen: { path: string; q: Record<string, string> }[] = [];
  return { seen, calls: 0, get: async (_w: string, path: string, q: Record<string, string> = {}) => { seen.push({ path, q }); (this as any); return script(path, q); } } as any;
}
const order = (id: string, status = 'COMPLETE') => ({ sellerFulfillmentOrderId: id, fulfillmentOrderStatus: status, shippingSpeedCategory: 'Standard', statusUpdatedDate: '2026-10-01T00:00:00Z', receivedDate: '2026-09-29T00:00:00Z' });

test('first run: lists from 1 Jun, reads detail and tracking, remembers where it got to', async () => {
  const db = fakeDb();
  const amazon = fakeAmazon((path, q) => {
    if (path === LIST && !q.nextToken) return { payload: { nextToken: 'T1', fulfillmentOrders: [order('SHOP-1'), order('SHOP-2')] } };
    if (path === LIST && q.nextToken === 'T1') return { payload: { fulfillmentOrders: [order('GONE-3')] } };
    if (path.endsWith('/SHOP-1')) return { payload: { fulfillmentOrder: order('SHOP-1'), fulfillmentOrderItems: [{ sellerSku: 'A', quantity: 2 }],
      fulfillmentShipments: [{ amazonShipmentId: 'S1', shippingDate: '2026-09-30T00:00:00Z', fulfillmentShipmentStatus: 'SHIPPED',
        fulfillmentShipmentPackage: [{ packageNumber: 11, carrierCode: 'UPS', trackingNumber: ' 1z 99 ' }] }] } };
    if (path.endsWith('/SHOP-2')) return { payload: { fulfillmentOrder: order('SHOP-2'), fulfillmentOrderItems: [],
      fulfillmentShipments: [{ fulfillmentShipmentPackage: [{ packageNumber: 22, carrierCode: 'USPS', trackingNumber: '9400' }] }] } };
    if (path.endsWith('/GONE-3')) throw new HttpError('Amazon MCF order', 404, 'not found');
    if (path.endsWith('/tracking') && q.packageNumber === '11') return { payload: { currentStatus: 'DELIVERED', trackingNumber: '1ZAA',
      shipToAddress: { addressLine1: 'SECRET STREET' }, trackingEvents: [
        { eventDate: '2026-10-01T10:00:00Z', eventDescription: 'Delivered', eventAddress: { city: 'San Diego', state: 'CA', country: 'US' } },
        { eventDate: '2026-09-30T10:00:00Z', eventDescription: 'Picked up', eventAddress: { city: 'Reno', state: 'NV' } }] } };
    if (path.endsWith('/tracking')) throw new HttpError('Amazon MCF tracking', 404, 'no data');
    throw new Error('unexpected ' + path);
  });
  const r = await runMcf(db, amazon, 'RBP', 'owner', 60_000);
  assert.equal(r.ok, true);
  assert.equal(amazon.seen[0].q.queryStartDate, MCF_FROM);
  assert.equal(r.listed, 3);
  assert.equal(r.detailed, 2);                       // GONE-3 was missing at Amazon: marked, not counted
  assert.equal(db.orders.get('GONE-3').detail, true);
  assert.equal(r.tracked, 1);                        // package 22 had no answer: only marked as checked
  assert.equal(db.pkgs.find((p: any) => p.n === 22).checked, true);
  const row = db.updates.find((u: any) => u.package_number === 11);
  assert.equal(row.delivered_at, '2026-10-01T10:00:00.000Z');
  assert.equal(row.last_scan_place, 'San Diego, CA');
  assert.ok(!JSON.stringify(db.updates).includes('SECRET'), 'the delivery address is never kept');
  const f = db.finished[0];
  assert.equal(f.status, 'ok');
  assert.ok(f.cursor.updated_at, 'cursor moved after the whole list was read');
});

test('later runs list only what changed since the cursor (minus a 10 minute overlap)', async () => {
  const db = fakeDb({ updated_at: '2026-11-30T10:00:00.000Z' });
  const amazon = fakeAmazon(() => ({ payload: { fulfillmentOrders: [] } }));
  const r = await runMcf(db, amazon, 'CPC', 'owner', 60_000);
  assert.equal(amazon.seen[0].q.queryStartDate, '2026-11-30T09:50:00.000Z');
  assert.equal(r.ok, true);
  assert.equal(db.finished[0].status, 'ok');
});

test('Amazon refusing the login stops the run with a clear error and leaves the cursor alone', async () => {
  const db = fakeDb({ updated_at: '2026-11-30T10:00:00.000Z' });
  const amazon = fakeAmazon(() => { throw new HttpError('Amazon MCF list', 403, '{"errors":[{"code":"Unauthorized"}]}'); });
  const r = await runMcf(db, amazon, 'RBP', 'owner', 60_000);
  assert.equal(r.ok, false);
  assert.match(r.error!, /403/);
  assert.equal(db.finished[0].status, 'failed');
  assert.equal(db.finished[0].cursor.updated_at, '2026-11-30T10:00:00.000Z');
});

test('detail and tracking share the time: with a long queue of orders, parcels are still tracked in the same run', async () => {
  let clock = Date.parse('2026-11-30T09:00:00Z');                 // every Amazon call takes one second
  const db = fakeDb();
  for (let i = 1; i <= 100; i++) db.orders.set('SHOP-' + i, { detail: false });
  const amazon = fakeAmazon((path) => {
    clock += 1000;
    if (path === LIST) return { payload: { fulfillmentOrders: [] } };
    if (path.endsWith('/tracking')) return { payload: { currentStatus: 'IN_TRANSIT', trackingEvents: [] } };
    const id = decodeURIComponent(path.split('/').pop()!);
    return { payload: { fulfillmentOrder: order(id), fulfillmentOrderItems: [],
      fulfillmentShipments: [{ fulfillmentShipmentPackage: [{ packageNumber: Number(id.slice(5)), trackingNumber: 'T' + id }] }] } };
  });
  const r = await runMcf(db, amazon, 'RBP', 'owner', 60_000, 'schedule', () => clock);
  assert.ok(r.detailed >= 20, `detailed ${r.detailed}`);
  assert.ok(r.tracked >= 20, `tracked ${r.tracked}`);
  assert.ok(r.detailed < 100, 'the queue was not finished: time ran out first');
  assert.equal(r.queueEmpty, false);
  assert.equal(db.finished[0].status, 'partial');
});

test('with nothing to track, all the time goes to reading detail', async () => {
  let clock = Date.parse('2026-11-30T09:00:00Z');
  const db = fakeDb();
  for (let i = 1; i <= 100; i++) db.orders.set('X-' + i, { detail: false });     // not SHOP-ids, no parcels in the answer
  const amazon = fakeAmazon((path) => {
    clock += 1000;
    if (path === LIST) return { payload: { fulfillmentOrders: [] } };
    const id = decodeURIComponent(path.split('/').pop()!);
    return { payload: { fulfillmentOrder: order(id), fulfillmentOrderItems: [], fulfillmentShipments: [] } };
  });
  const r = await runMcf(db, amazon, 'RBP', 'owner', 60_000, 'schedule', () => clock);
  assert.equal(r.tracked, 0);
  assert.ok(r.detailed >= 45, `detailed ${r.detailed}`);              // about 53 seconds of the 54 usable
});

test('a job that is switched off does nothing', async () => {
  const db = fakeDb(); db.jobStart = async () => ({ ok: false, reason: 'job is switched off' });
  const amazon = fakeAmazon(() => { throw new Error('should not be called'); });
  const r = await runMcf(db, amazon, 'RBP', 'owner');
  assert.equal(r.skipped, 'job is switched off');
  assert.equal(amazon.seen.length, 0);
});

test('mapping: tracking is upper case without spaces, speed outside the list is dropped, place is city and state only', () => {
  assert.equal(cleanTracking(' 1z ab 12 '), '1ZAB12');
  assert.equal(cleanTracking('   '), null);
  assert.equal(mapHeader({ sellerFulfillmentOrderId: 'X', shippingSpeedCategory: 'Weird' }).shipping_speed, null);
  const t = mapTracking('X', 5, { currentStatus: 'IN_TRANSIT', trackingEvents: [{ eventDate: '2026-10-01T10:00:00Z', eventAddress: { city: 'Reno', state: 'NV', addressLine1: 'x' } }] });
  assert.equal(t.last_scan_place, 'Reno, NV');
  assert.equal(t.delivered_at, null);
  const d = mapDetail({ fulfillmentOrder: order('X'), fulfillmentOrderItems: [{ sellerSku: '', quantity: 1 }, { sellerSku: 'S', quantity: 3, cancelledQuantity: 1 }], fulfillmentShipments: [] });
  assert.equal(d.items.length, 1);
  assert.equal(d.items[0].cancelled_quantity, 1);
});
