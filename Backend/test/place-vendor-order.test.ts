import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeVendorOrder, checkPlaceInput, capProblems, planOrder, NO_PLACE_RIGHT } from '../src/erp/actions/place-vendor-order.ts';

const NOW = Date.parse('2026-12-03T06:00:00Z');
const clone = (v: any) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

/** A fake database as a tree: rt_get / rt_cas / next_no on paths, writes kept apart until commit. */
function fakeDb(start: any, o: { changedAt?: string; counter?: number } = {}) {
  let tree = clone(start); let counter = o.counter ?? 0, commits = 0;
  const at = (t: any, p: string) => p.split('/').reduce((n, k) => (n && typeof n === 'object' ? n[k] : undefined), t);
  const put = (t: any, p: string, v: any) => { const ks = p.split('/'); let n = t; for (const k of ks.slice(0, -1)) n = n[k] ??= {}; n[ks[ks.length - 1]] = v; };
  const tx = async <T>(work: (sql: any) => Promise<T>, email: string) => {
    assert.equal(email, 'boss@x.com');
    const draft = clone(tree), queries: string[] = [];
    const sql = { query: async (t: string, p: any[]) => {
      queries.push(t);
      if (t.includes('pg_advisory_xact_lock')) return [{}];
      if (t.includes('rt_get')) return [{ v: clone(at(draft, p[0])) }];
      if (t.includes('rt_cas')) {
        if (o.changedAt === p[0] || JSON.stringify(clone(at(draft, p[0]))) !== p[1]) return [{ r: 'changed' }];
        put(draft, p[0], JSON.parse(p[2])); return [{ r: '' }];
      }
      if (t.includes('next_no')) { assert.deepEqual(p, ['VPO', '202612']); return [{ n: ++counter }]; }
      throw new Error('unexpected ' + t);
    } };
    const out = await work(sql);            // a throw = rollback: draft dropped
    tree = draft; commits++;
    return out;
  };
  return { tx, tree: () => tree, at: (p: string) => at(tree, p), commits: () => commits };
}

const vendors = [{ code: 'V1', name: 'Shree Prints', desc: 'Shree Prints Jaipur', email: 'Shree@Mail.com', active: true }, { code: 'V9', name: 'Old', active: false }];
const START = {
  pt_masters: { vendor: vendors },
  pt_salesOrders: { so1: { status: 'approved', lines: [{ sku: 'CUS-1', qty: 10 }] }, so2: { status: 'pending', lines: [{ sku: 'CUS-1', qty: 50 }] } },
  pt_vendorOrders: { V2: { vpo_old: { id: 'vpo_old', orderNo: 'VPO-261201-001', vendorName: 'Other', service: 'Block print', orderType: 'cut', status: 'Placed',
    lines: [{ kind: 'cut', sku: 'CUS-1', qty: 4 }, { kind: 'cut', sku: 'CUS-1', qty: 99, cancelled: true }] } } },
};
const ADMIN = async () => ({ admin: true });
const deps = (db: ReturnType<typeof fakeDb>, perms: any = ADMIN) => ({ tx: db.tx as any, perms, now: () => NOW, rand: () => 'abcde' });
const cut = (sku: string, qty: number, extra: object = {}) => ({ lineId: 'ln_1_' + sku, kind: 'cut', sku, articleType: 'Cushion', articleSubtype: '', color: 'Red', size: '16x16', brand: 'R', qty, deliveryDate: '2026-12-20', priority: 'P2', notes: '', dispatchedQty: 0, ...extra });
const run = (color: string, meters: number) => ({ lineId: 'ln_2_' + color, kind: 'running', fabricType: 'Cotton', color, printDirection: 'Straight', meters, deliveryDate: '', priority: '', notes: '', dispatchedQty: 0 });
const base = { requestId: 'req-12345678', vendorCode: 'V1', channel: 'Amazon', service: 'Block print', kind: 'cut' as const, notes: ' rush ' };

test('good input: one order in the page\'s shape, numbered from the counter, vendor login saved, custom SKU added', async () => {
  const db = fakeDb(START);
  const out = await placeVendorOrder('boss@x.com', { ...base, service: 'Stitching', lines: [cut('cus-1', 6, { forOrders: [{ orderNo: 'AMZ-1', qty: 6 }] }), cut('NEW-9', 1, { customNew: true })] } as any, deps(db));
  assert.deepEqual([out.orderNo, out.id, out.lines, out.repeat], ['VPO-261203-001', 'vpo_' + NOW + '_abcde', 2, false]);
  assert.equal(out.message, 'VPO-261203-001 placed with Shree Prints Jaipur · 2 lines');
  const o = db.at('pt_vendorOrders/V1/' + out.id);
  assert.deepEqual([o.vendorCode, o.vendorName, o.service, o.channel, o.orderType, o.orderDate, o.status, o.notes, o.createdBy, o.demandSource, 'filler' in o],
    ['V1', 'Shree Prints Jaipur', 'Stitching', 'Amazon', 'cut', '03/12/2026', 'Placed', 'rush', 'boss@x.com', 'bulk', false]);
  assert.deepEqual([o.lines[0].sku, o.lines[0].forOrders, o.lines[1].forOrders], ['CUS-1', [{ orderNo: 'AMZ-1', qty: 6 }], undefined]);
  assert.deepEqual(db.at('pt_vendorMap/V1'), { email: 'shree@mail.com', name: 'Shree Prints' });
  assert.equal(db.at('pt_customSkus/NEW-9').fromVendorOrder, true);
});

test('running order leaves out channel-free fields as the page does: no demandSource, no filler', () => {
  const o = planOrder({ ...base, kind: 'running', lines: [run('Blue', 12)] } as any, vendors[0], 'vpo_1_x', 'VPO-261203-001', 'b', 't', '03/12/2026');
  assert.deepEqual(['demandSource' in o, 'filler' in o, o.lines[0].meters], [false, false, 12]);
});

test('bad input is refused in plain words', () => {
  assert.match(checkPlaceInput({ ...base, vendorCode: '', lines: [cut('A', 1)] }), /Pick the vendor/);
  assert.match(checkPlaceInput({ ...base, lines: [] }), /at least one line/);
  assert.match(checkPlaceInput({ ...base, channel: 'Myntra', lines: [cut('A', 1)] }), /Shopify, CPC Shopify, Amazon or B2B/);
  assert.match(checkPlaceInput({ ...base, fillService: true, lines: [cut('A', 1)] }), /which filler/);
  assert.match(checkPlaceInput({ ...base, lines: [cut('A', 1), run('Red', 2)] }), /one kind only/);
  assert.match(checkPlaceInput({ ...base, lines: [cut('A', 1.5)] }), /whole/);
});

test('inactive vendor, the printer cap and the same colour are refused, and nothing is saved', async () => {
  const db = fakeDb(START);
  await assert.rejects(placeVendorOrder('boss@x.com', { ...base, vendorCode: 'V9', lines: [cut('A', 1)] } as any, deps(db)), /not active/);
  await assert.rejects(placeVendorOrder('boss@x.com', { ...base, lines: [cut('CUS-1', 8)] } as any, deps(db)), /Over the cap: CUS-1/);   // 4 + 8 > 10 × 1.1
  assert.equal(capProblems([cut('CUS-1', 7)], [START.pt_salesOrders.so1], [{ code: 'V2', name: 'Other', o: START.pt_vendorOrders.V2.vpo_old }]).length, 0);
  const db2 = fakeDb({ ...START, pt_vendorOrders: { V3: { a: { orderNo: 'VPO-1', status: 'Placed', orderType: 'running', lines: [run('Blue', 5)] } } } });
  await assert.rejects(placeVendorOrder('boss@x.com', { ...base, kind: 'running', lines: [run('blue', 3)] } as any, deps(db2)), /already given for printing/);
  const ok = await placeVendorOrder('boss@x.com', { ...base, kind: 'running', confirmDuplicate: true, lines: [run('blue', 3)] } as any, deps(db2));
  assert.equal(ok.repeat, false);
  assert.equal(db.at('pt_vendorOrders/V1'), undefined);
});

test('a changed record half-way (compare-and-set) undoes everything — the custom SKU is not left behind', async () => {
  const db = fakeDb(START, { changedAt: 'pt_vendorMap/V1' });
  // Stitching, as in the good-input test: the printer cap applies to printing only, so this run reaches the saves
  await assert.rejects(placeVendorOrder('boss@x.com', { ...base, service: 'Stitching', lines: [cut('NEW-9', 1, { customNew: true })] } as any, deps(db)), /changed by someone else — nothing was saved|changed by someone else just now — nothing was saved/);
  assert.equal(db.commits(), 0);
  assert.equal(db.at('pt_customSkus/NEW-9'), undefined);
  assert.equal(db.at('pt_vendorOrders/V1'), undefined);
});

test('the same request again does not make a second order', async () => {
  const db = fakeDb(START);
  const x = { ...base, lines: [cut('CUS-1', 2)] } as any;
  const a = await placeVendorOrder('boss@x.com', x, deps(db));
  const b = await placeVendorOrder('boss@x.com', x, deps(db));
  assert.deepEqual([b.repeat, b.orderNo, b.id], [true, a.orderNo, a.id]);
  assert.equal(Object.keys(db.at('pt_vendorOrders/V1')).length, 1);
});

test('rights: a vendor login, or staff without the right, is refused like the page (VRQ_NO_APPROVE)', async () => {
  const db = fakeDb(START);
  const x = { ...base, lines: [cut('CUS-1', 1)] } as any;
  await assert.rejects(placeVendorOrder('boss@x.com', x, deps(db, async () => ({ vreqApprove: true, vendor: true }))), { message: NO_PLACE_RIGHT });
  await assert.rejects(placeVendorOrder('boss@x.com', x, deps(db, async () => ({}))), { message: NO_PLACE_RIGHT });
  await assert.rejects(placeVendorOrder('boss@x.com', x, deps(db, async () => null)), { message: NO_PLACE_RIGHT });
  assert.equal(db.commits(), 0);
  const ok = await placeVendorOrder('boss@x.com', x, deps(db, async () => ({ vreqApprove: true })));
  assert.equal(ok.repeat, false);
});

test('the same request twice with no memory writes once (id from the request, not random)', async () => {
  const db = fakeDb(START);
  const d = { tx: db.tx as any, perms: ADMIN, now: () => NOW };
  const x = { ...base, lines: [cut('CUS-1', 2)] } as any;
  const a = await placeVendorOrder('boss@x.com', x, d);
  const before = JSON.stringify(db.tree());
  const b = await placeVendorOrder('boss@x.com', x, d);
  assert.equal(a.repeat, false);
  assert.deepEqual([b.repeat, b.id, b.orderNo], [true, a.id, a.orderNo]);
  assert.equal(JSON.stringify(db.tree()), before);
  assert.match(a.id, /^vpo_\d+_[0-9a-z]{5}$/);
});

test('a counter number already on an order is skipped', async () => {
  const start = clone(START);
  start.pt_vendorOrders.V2.vpo_x = { id: 'vpo_x', orderNo: 'VPO-261203-001', status: 'Cancelled', lines: [] };
  const db = fakeDb(start);
  const out = await placeVendorOrder('boss@x.com', { ...base, lines: [cut('CUS-1', 2)] } as any, deps(db));
  assert.equal(out.orderNo, 'VPO-261203-002');
});
