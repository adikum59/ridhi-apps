process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SupabaseInventoryStore, type OrderRow } from '../src/lib/inventory-store.ts';
import { MemInventoryStore } from './support-inventory.ts';

const ord = (id: string, sku: string, date: string): OrderRow => ({ order_id: id, sku, asin: null, purchased_at: null, order_date: date, units: 1, revenue: 10, status: 'Shipped', channel: 'Amazon.com', mcf: false });

function fakeDb(o: { select?: (t: string, q: string) => any[]; rpc?: (fn: string, a: any) => any } = {}) {
  const calls: { op: string; a: any[] }[] = [];
  return { calls,
    async upsert(t: string, rows: object[], on: string) { calls.push({ op: 'upsert', a: [t, rows, on] }); return rows.length; },
    async select(t: string, q: string) { calls.push({ op: 'select', a: [t, q] }); return o.select ? o.select(t, q) : []; },
    async rpc(fn: string, a: any) { calls.push({ op: 'rpc', a: [fn, a] }); return o.rpc ? o.rpc(fn, a) : 1; },
    async logRun() {} } as any;
}

test('store: refuses a bad brand, a bad date, an empty list or a row with no key before sending anything', async () => {
  const db = fakeDb(), s = new SupabaseInventoryStore(db);
  await assert.rejects(s.replaceOrders('XX' as any, '2026-12-01', [ord('1', 'a', '2026-12-02')]), /unknown brand/);
  await assert.rejects(s.replaceOrders('SP', '12/01/2026', [ord('1', 'a', '2026-12-02')]), /date/);
  await assert.rejects(s.replaceOrders('SP', '2026-12-01', []), /empty/);
  await assert.rejects(s.upsertOrders('SP', [ord('', 'a', '2026-12-02')]), /no Order ID/);
  await assert.rejects(s.upsertOrders('SP', [ord('1', 'a', 'yesterday')]), /date/);
  await assert.rejects(s.upsertShipments('SP', [{ fba_id: '', sku: 'a' } as any]), /no FBA ID/);
  await assert.rejects(s.upsertCatalog('SP', [{ sku: '' } as any]), /no SKU/);
  await assert.rejects(s.setStock('SP', [], '2026-12-12T00:00:00Z'), /empty/);
  await assert.rejects(s.setStock('SP', [{ SKU: 'a' }], 'never'), /not a time/);
  await assert.rejects(s.getMeta('bad key!'), /not valid/);
  assert.equal(db.calls.length, 0);
});

test('store: writes call the database functions / tables as sql/inventory_*.sql define them; a short answer is a failure', async () => {
  const db = fakeDb(), s = new SupabaseInventoryStore(db);
  assert.equal(await s.replaceOrders('SP', '2026-12-01', [ord('1', 'a', '2026-12-02')]), 1);
  assert.deepEqual(db.calls[0].a[0], 'replace_orders');
  assert.deepEqual(Object.keys(db.calls[0].a[1]), ['p_brand', 'p_from', 'p_rows']);
  await s.setStock('CPC', [{ SKU: 'a' }], '2026-12-12T00:00:00Z');
  assert.deepEqual(db.calls[1].a[0], 'set_stock');
  await s.upsertOrders('SP', [ord('1', 'a', '2026-12-02')]);
  assert.equal(db.calls[2].a[0], 'orders'); assert.equal(db.calls[2].a[2], 'brand,order_id,sku'); assert.equal(db.calls[2].a[1][0].brand, 'SP');
  await assert.rejects(new SupabaseInventoryStore(fakeDb({ rpc: () => 0 })).replaceOrders('SP', '2026-12-01', [ord('1', 'a', '2026-12-02')]), /took 0/);
  await assert.rejects(new SupabaseInventoryStore(fakeDb({ rpc: () => null })).setStock('SP', [{ SKU: 'a' }], '2026-12-12T00:00:00Z'), /took/);
  assert.equal(await s.upsertCatalog('SP', []), 0);
});

test('store: reads are paged in key order and never cut; a set past the limit is refused', async () => {
  const rows = Array.from({ length: 2500 }, (_, i) => ({ sku: 's' + String(i).padStart(5, '0') }));
  const db = fakeDb({ select: (_t, q) => { const off = Number(/offset=(\d+)/.exec(q)![1]); return rows.slice(off, off + 1000); } });
  const got = await new SupabaseInventoryStore(db).getCatalog('SP');
  assert.equal(got.length, 2500);
  assert.ok(db.calls.every((c: any) => /order=sku\.asc/.test(c.a[1]) && /brand=eq\.SP/.test(c.a[1])));
  await assert.rejects(new SupabaseInventoryStore(fakeDb({ select: () => rows.slice(0, 1000) }), { readLimit: 3000 }).getCatalog('SP'), /cut set/);
});

test('store: stock comes back as the rows and the time of the snapshot; meta round-trips', async () => {
  const db = fakeDb({ select: (t) => (t === 'stock' ? [{ data: { SKU: 'a' }, snapshot_at: '2026-12-12T00:00:00Z' }, { data: { SKU: 'b' }, snapshot_at: '2026-12-12T00:00:00Z' }] : t === 'meta' ? [{ value: { x: 1 } }] : []) });
  const s = new SupabaseInventoryStore(db);
  assert.deepEqual(await s.getStock('SP'), { rows: [{ SKU: 'a' }, { SKU: 'b' }], at: '2026-12-12T00:00:00Z' });
  assert.deepEqual(await s.getStock('CPC').then(r => r.rows.length), 2);
  assert.deepEqual(await s.getMeta('status'), { x: 1 });
  await s.setMeta('status', { y: 2 });
  assert.equal(db.calls.at(-1).a[0], 'meta');
  assert.equal(await new SupabaseInventoryStore(fakeDb()).getMeta('none'), null);
  await assert.rejects(s.setMeta('k', undefined), /missing/);
});

test('memory store: the same rules as the database functions (replace window, last duplicate wins, empty refused)', async () => {
  const m = new MemInventoryStore();
  await m.upsertOrders('SP', [ord('1', 'a', '2026-11-01'), ord('2', 'a', '2026-12-02'), ord('3', 'a', '2026-12-03')]);
  await m.upsertOrders('CPC', [ord('9', 'z', '2026-12-02')]);
  assert.equal(await m.replaceOrders('SP', '2026-12-01', [{ ...ord('2', 'a', '2026-12-02'), units: 1 }, { ...ord('2', 'a', '2026-12-02'), units: 5 }, ord('4', 'b', '2026-12-04')]), 2);
  const sp = await m.getOrders('SP', '2026-01-01', '2026-12-31');
  assert.deepEqual(sp.map(r => r.order_id), ['1', '2', '4']);            // 3 was in the window and is gone; 1 is before it and stays
  assert.equal(sp[1].units, 5);                                           // the last duplicate won
  assert.equal((await m.getOrders('CPC', '2026-01-01', '2026-12-31')).length, 1);   // the other brand is untouched
  await assert.rejects(m.replaceOrders('SP', '2026-12-01', []), /empty/);
  await assert.rejects(m.replaceOrders('SP', '2026-12-01', [ord('5', 'a', '2026-11-30')]), /older/);
  assert.equal((await m.getOrders('SP', '2026-01-01', '2026-12-31')).length, 3);     // a refused replace changed nothing
  await assert.rejects(m.setStock('SP', [], '2026-12-12T00:00:00Z'), /empty/);
});
