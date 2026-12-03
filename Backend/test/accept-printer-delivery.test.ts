import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptPrinterDelivery, checkAcceptInput, planAccept, VLOG_NO_ACCEPT, FLOW_REFUSED } from '../src/erp/actions/accept-printer-delivery.ts';

const NOW = '2026-12-03T06:00:00.000Z';
const P = 'pt_vendorOrders/V1/vpo_1';
const order = (extra: object = {}) => ({
  id: 'vpo_1', orderNo: 'VPO-261201-001', vendorCode: 'V1', status: 'Placed', vRej: { keep: 1 }, vendorSent: true,
  lines: [{ sku: 'S1', qty: 10, kind: 'cut', shopOrderNo: 'shp-9', deliveries: [{ qty: 6, at: 'x' }, { qty: 5, at: 'y' }] }],
  ...extra,
});

/** A fake database inside one transaction: rt_get / rt_cas, with writes kept apart until commit. */
function fakeDb(start: Record<string, any>, o: { changedBy?: string } = {}) {
  const store: Record<string, any> = JSON.parse(JSON.stringify(start));
  let commits = 0;
  const queries: string[] = [];
  const tx = async <T>(work: (sql: any) => Promise<T>, email: string) => {
    assert.equal(email, 'staff@x.com');
    const pending: Record<string, any> = {};
    const read = (p: string) => (p in pending ? pending[p] : store[p] ?? null);
    const sql = { query: async (t: string, p: any[]) => {
      queries.push(t);
      if (t.includes('rt_get')) return [{ v: JSON.parse(JSON.stringify(read(p[0]))) }];
      if (t.includes('rt_cas')) {
        if (o.changedBy === p[0]) return [{ r: 'changed' }];
        if (JSON.stringify(read(p[0])) !== p[1]) return [{ r: 'changed' }];
        pending[p[0]] = JSON.parse(p[2]); return [{ r: '' }];
      }
      throw new Error('unexpected ' + t);
    } };
    const out = await work(sql);
    Object.assign(store, pending); commits++;
    return out;
  };
  return { tx, store, queries, commits: () => commits };
}
const deps = (db: ReturnType<typeof fakeDb>, perms: any = { vlogAccept: true }) => ({ tx: db.tx as any, perms: async () => perms, now: () => Date.parse(NOW) });
const base = { requestId: 'req-12345678' };

test('good input: d.ok is built as the page builds it, the line recounted, every other field kept', async () => {
  const db = fakeDb({ [P]: order() });
  const out = await acceptPrinterDelivery('staff@x.com', { ...base, items: [{ vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 0, kept: 6 }] }, deps(db));
  assert.deepEqual([out.orders, out.accepted], [['V1/vpo_1'], 1]);
  const o = db.store[P];
  assert.equal(typeof o.lines[0].deliveries[0].ok.requestKey, 'string');     // ties the acceptance to its request (repeat-safe)
  delete o.lines[0].deliveries[0].ok.requestKey;
  assert.deepEqual(o.lines[0].deliveries[0], { qty: 6, at: 'x', ok: { qty: 6, by: 'staff@x.com', at: NOW, orders: [{ orderNo: 'SHP-9', qty: 6 }] } });
  assert.equal(o.lines[0].vendorQty, 11); assert.equal(o.lines[0].dispatchedQty, 11);
  assert.deepEqual([o.staffUpdatedAt, o.staffUpdatedBy, o.vendorCode, o.vRej, o.vendorSent], [NOW, 'staff@x.com', undefined, { keep: 1 }, true]);
  assert.equal(db.queries.some(q => q.includes('next_no')), false);           // no number is taken
});

test('clipped to room on the line: beyond rounded, over unrounded, rej, note, was kept on a change', () => {
  const o = order({ lines: [{ sku: 'S1', qty: 10, kind: 'cut', deliveries: [{ qty: 4, ok: { qty: 4, by: 'a', at: 't0' } }, { qty: 5 }] }] });
  const r: any = planAccept(o, [{ vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 1, kept: 7.333, returned: 1, orders: [{ orderNo: 'amz-1', qty: 4 }, { orderNo: 'amz-2', qty: 9 }] }], 'challan 55', 'b', NOW);
  const ok = r.next.lines[0].deliveries[1].ok;
  assert.equal(ok.qty, 6); assert.equal(ok.beyond, 1.33); assert.equal(ok.rej, 1); assert.equal(ok.over, 2);
  assert.deepEqual(ok.orders, [{ orderNo: 'AMZ-1', qty: 4 }, { orderNo: 'AMZ-2', qty: 2 }]);
  const again: any = planAccept(r.next, [{ vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 0, kept: 3 }], '', 'c', NOW);
  assert.deepEqual(again.next.lines[0].deliveries[0].ok.was, [{ qty: 4, rej: 0, by: 'a', at: 't0' }]);
});

test('bad input is refused in plain words', () => {
  const it = { vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 0 };
  assert.match(checkAcceptInput({ items: [it] }), /requestId/);
  assert.match(checkAcceptInput({ ...base, items: [] }), /at least one/);
  assert.match(checkAcceptInput({ ...base, items: [{ ...it, kept: -1 }] }), /how many you kept/);
  assert.match(checkAcceptInput({ ...base, items: [{ ...it, returned: 'x' }] }), /Returned must be a number/);
  assert.match(checkAcceptInput({ ...base, items: [it, it] }), /twice/);
  assert.match((planAccept(order(), [{ ...it, kept: 9 }], '', 'b', NOW) as any).error, /write the challan number or the reason in the note/);
  assert.match((planAccept(order(), [{ ...it, li: 4 }], '', 'b', NOW) as any).error, /no longer there/);
  assert.equal((planAccept(order({ demandSource: 'ppc' }), [it], '', 'b', NOW) as any).error, FLOW_REFUSED);
});

test('changed by someone else: nothing at all is saved, the other order included', async () => {
  const P2 = 'pt_vendorOrders/V2/vpo_2';
  const db = fakeDb({ [P]: order(), [P2]: order({ id: 'vpo_2' }) }, { changedBy: P2 });
  await assert.rejects(acceptPrinterDelivery('staff@x.com', { ...base, items: [
    { vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 0 }, { vendorCode: 'V2', orderId: 'vpo_2', li: 0, di: 0 }] }, deps(db)), /changed by someone else( just now)? — nothing was saved/);
  assert.equal(db.commits(), 0);
  assert.equal(db.store[P].lines[0].deliveries[0].ok, undefined);
});

test('a repeat of the same accept does not double: was is not pushed again, nothing written', async () => {
  const db = fakeDb({ [P]: order() });
  const x = { ...base, items: [{ vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 0, kept: 6 }] };
  await acceptPrinterDelivery('staff@x.com', x, deps(db));
  const first = JSON.stringify(db.store[P]);
  const out = await acceptPrinterDelivery('staff@x.com', x, deps(db));
  assert.deepEqual([out.orders, out.accepted, out.alreadyAccepted], [[], 0, 1]);
  assert.equal(JSON.stringify(db.store[P]), first);
});

test('the same request twice with no memory writes once (found by its request key, not by equal figures)', async () => {
  const db = fakeDb({ [P]: order() });
  const x = { ...base, items: [{ vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 0, kept: 6 }] };
  await acceptPrinterDelivery('staff@x.com', x, deps(db));
  const first = JSON.stringify(db.store[P]);
  // same requestId, different figure: it is still that one request, so nothing is re-applied
  const again = await acceptPrinterDelivery('staff@x.com', { ...x, items: [{ ...x.items[0], kept: 4 }] }, deps(db));
  assert.deepEqual([again.orders, again.accepted, again.alreadyAccepted], [[], 0, 1]);
  assert.equal(JSON.stringify(db.store[P]), first);
});

test('a cancelled order or line is refused, nothing saved', async () => {
  const it = { vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 0 };
  assert.match((planAccept(order({ status: 'Cancelled' }), [it], '', 'b', NOW) as any).error, /cancelled/);
  const o = order(); (o.lines[0] as any).cancelled = true;
  assert.match((planAccept(o, [it], '', 'b', NOW) as any).error, /cancelled/);
});

test('rights: refused where the page refuses (no right, or a vendor sign-in even with the right)', async () => {
  const x = { ...base, items: [{ vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 0 }] };
  for (const perms of [null, {}, { vlogAccept: false }, { vendor: true, admin: true }, { vendor: true, vlogAccept: true }]) {
    const db = fakeDb({ [P]: order() });
    await assert.rejects(acceptPrinterDelivery('staff@x.com', x, deps(db, perms)), (e: any) => e.message === VLOG_NO_ACCEPT);
    assert.equal(db.commits(), 0);
  }
  const db = fakeDb({ [P]: order() });
  await acceptPrinterDelivery('staff@x.com', x, deps(db, { admin: true }));
  assert.equal(db.commits(), 1);
});
