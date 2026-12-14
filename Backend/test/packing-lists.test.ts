import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packingLists, checkPacking, PACK_NO_RIGHT } from '../src/erp/actions/packing-lists.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const MAKER = { fgiEntry: true };
const START = () => ({
  'pt_masterDB/m1': { sku: 'AA-1', size: '16x16', subtype: 'Cushion' }, 'pt_masterDB/m2': { sku: 'BB-2' },
  'pt_fnskuMap': { n: 2, list: 'X001AAA\tAA-1\nX001BBB\tBB-2' },
});
const deps = (db: any, perms: any = MAKER, more: any = {}) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, ...more });
let seq = 0;
const rid = () => 'req-' + String(++seq).padStart(6, '0');
const list = (o: any = {}) => ({ requestId: rid(), op: 'import' as const, list: { date: '2026-12-08', invoice: 'INV-1', title: 'Dec box list', account: 'Ridhi', source: 'file.xlsx',
  boxes: [{ n: 1, L: 56, W: 43, H: 28, items: [{ sku: 'AA-1', qty: 5, perPcsWt: 0.2 }] }] }, ...o });
const scanOf = (id: string, lines: any[], o: any = {}) => ({ requestId: rid(), op: 'scan' as const, id, box: 1, lines, ...o });
const one = (db: any, id: string) => db.store['rp_packlist/' + id];
const mk = async (db: any, o: any = {}, more: any = {}) => (await packingLists('m@x.com', list(o), deps(db, MAKER, more))).id as string;

test('input words', () => {
  assert.match(checkPacking({ op: 'scan' }), /no id/);
  assert.match(checkPacking({ requestId: 'short', op: 'scan' }), /no id/);
  assert.match(checkPacking({ requestId: 'req-000001', op: 'zap' }), /Say whether/);
  assert.match(checkPacking({ requestId: 'req-000001', op: 'scan', id: 'P1', box: 0, lines: [{ code: 'A', n: 1 }] }), /Which box/);
  assert.match(checkPacking({ requestId: 'req-000001', op: 'scan', id: 'P1', box: 1, lines: [{ code: 'A', n: 0 }] }), /how many pieces/);
  assert.match(checkPacking({ requestId: 'req-000001', op: 'scan', id: 'P1', box: 1, lines: [{ code: 'A', n: 1.5 }] }), /how many pieces/);
  assert.match(checkPacking({ requestId: 'req-000001', op: 'status', id: 'P1', status: 'shipped' }), /Draft, In progress or Completed/);
  assert.match(checkPacking({ requestId: 'req-000001', op: 'delete', id: 'a/b' }), /Which packing list/);
  assert.equal(checkPacking({ requestId: 'req-000001', op: 'delete', id: 'P1' }), '');
});

test('rights: admin, fgiEdit, fgiEntry or the Replenishment section; never a vendor', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }, { tabs: ['fgi'] }, { replTabs: ['target'] }]) await assert.rejects(packingLists('m@x.com', list(), deps(db, p)), new RegExp(PACK_NO_RIGHT.slice(0, 30)));
  for (const p of [{ admin: true }, { fgiEdit: true }, { fgiEntry: true }, { repl: true }, { replTabs: ['repl'] }, { replTabs: ['pack'] }]) await packingLists('m@x.com', list({ duplicateOk: true }), deps(db, p));
});

test('import: a list from a file; the same request again writes nothing; the same file twice asks; weights learned only where the master has none', async () => {
  const db = fakeTxDb(START());
  db.store['rp_packwt/BB-2'] = { sku: 'BB-2', wt: 0.5 };
  const x = list({ learn: { 'AA-1': 0.2, 'BB-2': 0.9 } });
  const r = await packingLists('m@x.com', x, deps(db));
  assert.equal(r.pieces, 5); assert.equal(r.learned, 1);
  const p = one(db, r.id);
  assert.deepEqual({ s: p.status, b: p.boxes.length, by: p.by, d: p.date, pk: p.pkgWt, vd: p.volDiv }, { s: 'progress', b: 1, by: 'm@x.com', d: '2026-12-08', pk: 1.5, vd: 5000 });
  assert.equal(db.store['rp_packwt/AA-1'].wt, 0.2); assert.equal(db.store['rp_packwt/BB-2'].wt, 0.5);
  const w = db.writes();
  const again = await packingLists('m@x.com', x, deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
  await assert.rejects(packingLists('m@x.com', list(), deps(db)), /already saved as the list "Dec box list"/);
  const second = await packingLists('m@x.com', list({ duplicateOk: true }), deps(db));
  assert.notEqual(second.id, r.id);
});

test('import refuses broken boxes in words, saving nothing', async () => {
  const db = fakeTxDb(START());
  const box = (o: any) => ({ n: 1, items: [{ sku: 'AA-1', qty: 2, ...o.item }], ...o.box });
  const bad = async (b: any[], re: RegExp) => { await assert.rejects(packingLists('m@x.com', list({ list: { boxes: b } }), deps(db)), re); };
  await bad([box({ item: { qty: 1.5 } })], /not whole pieces/);
  await bad([box({ item: { qty: 0 } })], /not whole pieces/);
  await bad([box({ item: { perPcsWt: -1 } })], /weight must be a number/);
  await bad([box({ box: { L: -5 } })], /below 0/);
  await bad([box({ box: { n: 0 } })], /no box number/);
  await bad([box({}), box({})], /in the list twice/);
  await bad([{ n: 1, items: [{ sku: 'A', qty: 1 }, { sku: 'a', qty: 1 }] }], /on two lines/);
  await assert.rejects(packingLists('m@x.com', list({ list: { date: '9 Dec', boxes: [] } }), deps(db)), /real date/);
  assert.equal(Object.keys(db.store).filter(k => k.startsWith('rp_packlist/')).length, 0);
});

test('a free list counts every known label; an FNSKU becomes its SKU; the same scan request again writes nothing', async () => {
  const db = fakeTxDb(START());
  const id = await mk(db, { list: { boxes: [] } });
  const x = scanOf(id, [{ code: 'X001BBB', n: 2 }, { code: 'AA-1', n: 3 }], { box: 2 });
  const r = await packingLists('m@x.com', x, deps(db));
  assert.equal(r.pieces, 5);
  const p = one(db, id);
  assert.deepEqual(p.boxes.map((b: any) => [b.n, b.items.map((i: any) => [i.sku, i.qty])]), [[2, [['BB-2', 2], ['AA-1', 3]]]]);
  const it = p.boxes[0].items[1];
  assert.deepEqual({ d: it.desc, sz: it.size, m: it.material }, { d: 'Cotton Cushion 16x16', sz: '16x16', m: '100% COTTON' });
  const w = db.writes();
  const again = await packingLists('m@x.com', x, deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w); assert.equal(one(db, id).boxes[0].items[1].qty, 3);
  await assert.rejects(packingLists('m@x.com', scanOf(id, [{ code: 'NOPE', n: 1 }]), deps(db)), /not in the FNSKU list/);
});

test('two scanners do not overwrite each other: every scan is a change on the list as stored now', async () => {
  const db = fakeTxDb(START());
  const id = await mk(db);
  // scanner A and B both read the list at 5 pieces; each sends only its own pieces
  await packingLists('a@x.com', scanOf(id, [{ code: 'AA-1', n: 2 }]), deps(db));
  await packingLists('b@x.com', scanOf(id, [{ code: 'AA-1', n: 3 }, { code: 'BB-2', n: 1 }]), deps(db));
  const p = one(db, id);
  assert.deepEqual(p.boxes[0].items.map((i: any) => [i.sku, i.qty]), [['AA-1', 10], ['BB-2', 1]]);
});

test('taking pieces out: not more than the box holds; an emptied line goes', async () => {
  const db = fakeTxDb(START());
  const id = await mk(db);
  await assert.rejects(packingLists('m@x.com', scanOf(id, [{ code: 'AA-1', n: -6 }]), deps(db)), /holds 5 piece\(s\), so 6 cannot/);
  await assert.rejects(packingLists('m@x.com', scanOf(id, [{ code: 'BB-2', n: -1 }]), deps(db)), /not in box 1/);
  await packingLists('m@x.com', scanOf(id, [{ code: 'AA-1', n: -5 }]), deps(db));
  assert.deepEqual(one(db, id).boxes[0].items, []);
});

test('packed against an FBA list: only its SKUs, never past its quantity; all lines or none; minus gives back', async () => {
  const db = fakeTxDb(START());
  const calls: any[] = [];
  const more = { fbaPlan: async () => ({ account: 'Ridhi', lines: [{ sku: 'AA-1', qty: 4 }] }), boxesChanged: async (_s: any, id: string, t: any) => { calls.push([id, t]); } };
  const r = await packingLists('m@x.com', { requestId: rid(), op: 'import', list: { title: 'F' }, fbaListId: 'FL1' }, deps(db, MAKER, more));
  assert.equal(r.id, 'PK-FL1');
  assert.equal(one(db, 'PK-FL1').account, 'Ridhi');
  await assert.rejects(packingLists('m@x.com', scanOf('PK-FL1', [{ code: 'BB-2', n: 1 }]), deps(db, MAKER, more)), /BB-2 is not on this FBA list/);
  await assert.rejects(packingLists('m@x.com', scanOf('PK-FL1', [{ code: 'AA-1', n: 5 }]), deps(db, MAKER, more)), /only 4 more can be packed.*asks for 5/);
  await assert.rejects(packingLists('m@x.com', scanOf('PK-FL1', [{ code: 'AA-1', n: 3 }, { code: 'BB-2', n: 1 }]), deps(db, MAKER, more)), /not on this FBA list/);
  assert.deepEqual(one(db, 'PK-FL1').boxes, []);
  await packingLists('m@x.com', scanOf('PK-FL1', [{ code: 'X001AAA', n: 3 }]), deps(db, MAKER, more));
  assert.deepEqual(calls.at(-1), ['FL1', { 'AA-1': 3 }]);
  await assert.rejects(packingLists('m@x.com', scanOf('PK-FL1', [{ code: 'AA-1', n: 2 }]), deps(db, MAKER, more)), /only 1 more/);
  await packingLists('m@x.com', scanOf('PK-FL1', [{ code: 'AA-1', n: 1 }]), deps(db, MAKER, more));
  await assert.rejects(packingLists('m@x.com', scanOf('PK-FL1', [{ code: 'AA-1', n: 1 }]), deps(db, MAKER, more)), /already packed/);
  const back = await packingLists('m@x.com', scanOf('PK-FL1', [{ code: 'AA-1', n: -2 }]), deps(db, MAKER, more));
  assert.equal(back.left, 2); assert.deepEqual(one(db, 'PK-FL1').scan.packed, { 'AA-1': { FL1: 2 } });
  // without the FBA bookkeeping wired, the boxes of such a list do not change
  await assert.rejects(packingLists('m@x.com', scanOf('PK-FL1', [{ code: 'AA-1', n: 1 }]), deps(db, MAKER, { ...more, boxesChanged: undefined })), /FBA lists are not on this server yet/);
  // the FBA list refusing the change stops it
  await assert.rejects(packingLists('m@x.com', scanOf('PK-FL1', [{ code: 'AA-1', n: 1 }]), deps(db, MAKER, { ...more, boxesChanged: async () => { throw new Error('The FBA list is shipped.'); } })), /shipped/);
});

test('packed against orders: min(ordered, India Store) is the ceiling; the order check must be wired', async () => {
  const db = fakeTxDb(START());
  const lines = [{ sku: 'AA-1', orderNo: 'O-1', qty: 5, store: 3 }, { sku: 'AA-1', orderNo: 'O-2', qty: 2, store: 9 }, { sku: 'BB-2', orderNo: 'O-1', qty: 1, store: 0 }];
  const more = { orderLines: async () => lines };
  await assert.rejects(packingLists('m@x.com', { requestId: rid(), op: 'import', list: {}, scan: { orders: ['O-9'] } }, deps(db, MAKER, more)), /Not in the Order Console: O-9/);
  await assert.rejects(packingLists('m@x.com', { requestId: rid(), op: 'import', list: {}, scan: { orders: ['O-1'] } }, deps(db)), /order check is not on this server yet/);
  const r = await packingLists('m@x.com', { requestId: rid(), op: 'import', list: { title: 'Orders' }, scan: { orders: ['o-1', 'O-2'] } }, deps(db, MAKER, more));
  await assert.rejects(packingLists('m@x.com', scanOf(r.id, [{ code: 'AA-1', n: 1 }]), deps(db)), /order check is not on this server yet/);
  await assert.rejects(packingLists('m@x.com', scanOf(r.id, [{ code: 'BB-2', n: 1 }]), deps(db, MAKER, more)), /India Store holds no more BB-2/);
  const ok = await packingLists('m@x.com', scanOf(r.id, [{ code: 'AA-1', n: 5 }]), deps(db, MAKER, more));   // 3 for O-1 (store cap) + 2 for O-2
  assert.deepEqual(one(db, r.id).scan.packed, { 'AA-1': { 'O-1': 3, 'O-2': 2 } }); assert.equal(ok.left, 0);
  await assert.rejects(packingLists('m@x.com', scanOf(r.id, [{ code: 'AA-1', n: 1 }]), deps(db, MAKER, more)), /India Store holds no more AA-1/);
  await packingLists('m@x.com', scanOf(r.id, [{ code: 'AA-1', n: -1 }]), deps(db, MAKER, more));   // newest order first
  assert.deepEqual(one(db, r.id).scan.packed, { 'AA-1': { 'O-1': 3, 'O-2': 1 } });
});

test('a Completed list takes no scans; status moves between the three; a missing list is not an error', async () => {
  const db = fakeTxDb(START());
  const id = await mk(db);
  const w0 = db.writes();
  const s1 = await packingLists('m@x.com', { requestId: rid(), op: 'status', id, status: 'progress' }, deps(db));
  assert.equal(s1.repeat, true); assert.equal(db.writes(), w0);
  const s2 = await packingLists('m@x.com', { requestId: rid(), op: 'status', id, status: 'done' }, deps(db));
  assert.equal(s2.word, 'Completed'); assert.equal(one(db, id).status, 'done');
  await assert.rejects(packingLists('m@x.com', scanOf(id, [{ code: 'AA-1', n: 1 }]), deps(db)), /Completed and takes no more scans/);
  await packingLists('m@x.com', { requestId: rid(), op: 'status', id, status: 'progress' }, deps(db));
  await packingLists('m@x.com', scanOf(id, [{ code: 'AA-1', n: 1 }]), deps(db));
  const gone = await packingLists('m@x.com', { requestId: rid(), op: 'status', id: 'PK-NONE', status: 'done' }, deps(db));
  assert.equal(gone.missing, true);
  await assert.rejects(packingLists('m@x.com', scanOf('PK-NONE', [{ code: 'AA-1', n: 1 }]), deps(db)), /not there any more/);
});

test('edit changes only what is sent: header, box sizes by number, a weight to every box and the master', async () => {
  const db = fakeTxDb(START());
  const id = await mk(db, { list: { boxes: [{ n: 1, items: [{ sku: 'AA-1', qty: 5 }] }, { n: 2, items: [{ sku: 'AA-1', qty: 1 }] }] } });
  await packingLists('b@x.com', scanOf(id, [{ code: 'AA-1', n: 4 }], { box: 2 }), deps(db));
  await packingLists('m@x.com', { requestId: rid(), op: 'edit', id, values: { title: 'New', status: 'done', pkgWt: '2', volDiv: 6000 }, boxes: [{ n: 2, L: 10, W: 20, H: 30, grossWtOverride: 7.5 }], weights: { 'aa-1': 0.25 }, meta: { 'AA-1': { desc: 'Cotton cushion cover' } } }, deps(db));
  const p = one(db, id);
  assert.deepEqual({ t: p.title, st: p.status, pk: p.pkgWt, vd: p.volDiv, inv: p.invoice }, { t: 'New', st: 'done', pk: 2, vd: 6000, inv: '' });
  assert.deepEqual([p.boxes[0].L, p.boxes[1].L, p.boxes[1].grossWtOverride], ['', 10, 7.5]);
  assert.equal(p.boxes[1].items[0].qty, 5);                         // the scan's pieces were not lost
  assert.deepEqual(p.boxes.flatMap((b: any) => b.items.map((i: any) => [i.perPcsWt, i.desc])), [[0.25, 'Cotton cushion cover'], [0.25, 'Cotton cushion cover']]);
  assert.deepEqual({ w: db.store['rp_packwt/AA-1'].wt, d: db.store['rp_packwt/AA-1'].desc }, { w: 0.25, d: 'Cotton cushion cover' });
  await assert.rejects(packingLists('m@x.com', { requestId: rid(), op: 'edit', id, boxes: [{ n: 9, L: 1 }] }, deps(db)), /Box 9 is not in this list/);
  await assert.rejects(packingLists('m@x.com', { requestId: rid(), op: 'edit', id, values: { status: 'sent' } }, deps(db)), /Draft, In progress or Completed/);
  await assert.rejects(packingLists('m@x.com', { requestId: rid(), op: 'edit', id, weights: { 'AA-1': -2 } }, deps(db)), /weight must be a number/);
  assert.equal(one(db, id).title, 'New');
});

test('weights: merged per SKU, a description kept beside a weight; onlyBlank keeps a recorded weight; refuses a bad figure', async () => {
  const db = fakeTxDb(START());
  await packingLists('m@x.com', { requestId: rid(), op: 'weights', weights: { 'AA-1': 0.3 }, meta: { 'AA-1': { desc: 'Cushion', size: '16x16' } } }, deps(db));
  await packingLists('m@x.com', { requestId: rid(), op: 'weights', weights: { 'AA-1': 0.4 } }, deps(db));
  assert.deepEqual({ w: db.store['rp_packwt/AA-1'].wt, d: db.store['rp_packwt/AA-1'].desc, z: db.store['rp_packwt/AA-1'].size, by: db.store['rp_packwt/AA-1'].by }, { w: 0.4, d: 'Cushion', z: '16x16', by: 'm@x.com' });
  const w = db.writes();
  await packingLists('m@x.com', { requestId: rid(), op: 'weights', weights: { 'AA-1': 0.9 }, onlyBlank: true }, deps(db));
  assert.equal(db.writes(), w); assert.equal(db.store['rp_packwt/AA-1'].wt, 0.4);
  await assert.rejects(packingLists('m@x.com', { requestId: rid(), op: 'weights', weights: { 'AA-1': 'heavy' } }, deps(db)), /must be a number/);
  await assert.rejects(packingLists('m@x.com', { requestId: rid(), op: 'weights', weights: { 'A/B': 1 } }, deps(db)), /can hold/);
});

test('delete: gone, and a second press is not an error; the FBA list is told first', async () => {
  const db = fakeTxDb(START());
  const id = await mk(db);
  const r = await packingLists('m@x.com', { requestId: rid(), op: 'delete', id }, deps(db));
  assert.equal(r.repeat, false); assert.equal(one(db, id), undefined);
  const again = await packingLists('m@x.com', { requestId: rid(), op: 'delete', id }, deps(db));
  assert.equal(again.repeat, true);
  const told: any[] = [];
  const more = { fbaPlan: async () => ({ account: 'Ridhi', lines: [{ sku: 'AA-1', qty: 4 }] }), boxesChanged: async (_s: any, l: string, t: any) => { told.push([l, t]); } };
  await packingLists('m@x.com', { requestId: rid(), op: 'import', list: {}, fbaListId: 'FL2' }, deps(db, MAKER, more));
  await assert.rejects(packingLists('m@x.com', { requestId: rid(), op: 'delete', id: 'PK-FL2' }, deps(db)), /cannot be deleted here/);
  await packingLists('m@x.com', { requestId: rid(), op: 'delete', id: 'PK-FL2' }, deps(db, MAKER, more));
  assert.deepEqual(told.at(-1), ['FL2', {}]); assert.equal(one(db, 'PK-FL2'), undefined);
});
