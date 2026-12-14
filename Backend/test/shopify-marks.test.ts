import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shopifyMarks, checkMarks, skuField, mayMark } from '../src/erp/actions/shopify-marks.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');          // 11:30 in India
const SHOP = { tabs: ['shop'] };
const START = (more: Record<string, any> = {}) => ({
  'so_marks/555': { mcfId: 'MCF-1', mcfAt: 'earlier', s: 'packed' },
  'so_skumeta/Q-1': { loc: 'A.1', hs: '63014000', by: 'z@x.com', at: 'old' },
  'pt_masterDB/m1': { sku: 'Q-1', articleType: 'Quilt' },
  'pt_masterDB/m2': { sku: 'P-1', articleType: 'Pillow cover' },
  ...more,
});
const deps = (db: any, perms: any = SHOP) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
let n = 0;
const rq = (op: string, o: any = {}, id?: string) => ({ requestId: id || 'req-' + op + '-' + String(++n).padStart(4, '0'), op: op as any, orderId: '555', ...o });
const run = (db: any, x: any, email = 'u@x.com', perms: any = SHOP) => shopifyMarks(email, x, deps(db, perms));
const ORDER = { no: '#1001', at: '2026-12-08', customer: 'A Buyer', shop: 'Ridhi', lines: [{ lid: 'L1', sku: 'Q-1', name: 'Quilt', variant: 'King', qty: 4 }, { lid: 'L2', sku: 'P-1', name: 'Pillow', variant: '', qty: 2 }] };

test('input words', () => {
  assert.match(checkMarks({ op: 'qty' }), /no id/);
  assert.match(checkMarks({ requestId: 'req-00001', op: 'zap' }), /Say what to do/);
  assert.match(checkMarks({ requestId: 'req-00001', op: 'qty', orderId: 'a/b', sku: 'Q' }), /Which order/);
  assert.match(checkMarks({ requestId: 'req-00001', op: 'qty', orderId: '5', sku: '' }), /Which line/);
  assert.match(checkMarks({ requestId: 'req-00001', op: 'returnStatus', orderId: '5' }), /Which case/);
  assert.match(checkMarks({ requestId: 'req-00001', op: 'skuMeta', sets: [] }), /Nothing to save/);
  assert.equal(checkMarks({ requestId: 'req-00001', op: 'stock' }), '');
});

test('rights: the Shopify screens or admin, never a vendor, never nobody', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { prodEdit: true }, { tabs: ['pcut'] }, { vendor: true, admin: true }, { vendor: true, tabs: ['shop'] }])
    await assert.rejects(run(db, rq('qty', { sku: 'Q-1', value: 1, ordered: 4 }), 'u@x.com', p), /needs the Shopify screens/);
  assert.equal(db.writes(), 0);
  for (const p of [{ admin: true }, { tabs: ['shop'] }, { tabs: ['adj'] }, { replTabs: ['shopify'] }, { replTabs: ['shopret'] }])
    assert.equal(mayMark(p), true);
  await run(db, rq('qty', { sku: 'Q-1', value: 1, ordered: 4 }), 'u@x.com', { replTabs: ['adj'] });
  assert.equal(db.store['so_marks/555'].q['Q-1'], 1);
});

test('qty: only a typed figure is stored; other boxes on the row stay; repeat writes nothing; bad text is refused', async () => {
  const db = fakeTxDb(START());
  await run(db, rq('qty', { sku: 'q-1', value: '2', ordered: 4 }));
  assert.deepEqual(db.store['so_marks/555'].q, { 'Q-1': 2 });
  assert.equal(db.store['so_marks/555'].mcfId, 'MCF-1');           // the Amazon mark is carried through
  const w = db.writes();
  assert.equal((await run(db, rq('qty', { sku: 'Q-1', value: 2, ordered: 4 }))).repeat, true);
  assert.equal(db.writes(), w);
  await run(db, rq('qty', { sku: 'Q-1', value: 4, ordered: 4 }));  // the same as ordered = no override
  assert.equal(db.store['so_marks/555'].q, undefined);
  await run(db, rq('qty', { sku: 'Q-1', value: 3, ordered: 4 }));
  await run(db, rq('qty', { sku: 'Q-1', value: '', ordered: 4 }));
  assert.equal(db.store['so_marks/555'].q, undefined);
  await assert.rejects(run(db, rq('qty', { sku: 'Q-1', value: 'abc', ordered: 4 })), /not a number of units/);
  await assert.rejects(run(db, rq('qty', { sku: 'Q-1', value: -2, ordered: 4 })), /not a number of units/);
});

test('an order with nothing left holds no row; two people on two SKUs of one order keep both', async () => {
  const db = fakeTxDb({});
  await run(db, rq('qty', { sku: 'A', value: 1, ordered: 3 }));
  await run(db, rq('qty', { sku: 'B', value: 2, ordered: 3 }), 'other@x.com');
  assert.deepEqual(db.store['so_marks/555'].q, { A: 1, B: 2 });
  await run(db, rq('qty', { sku: 'A', value: '', ordered: 3 }));
  await run(db, rq('qty', { sku: 'B', value: '', ordered: 3 }));
  assert.equal('so_marks/555' in db.store, false);
  /* one order's change never touches another order's row */
  const db2 = fakeTxDb(START({ 'so_marks/777': { q: { Z: 9 } } }));
  await run(db2, rq('qty', { sku: 'A', value: 1, ordered: 3 }));
  assert.deepEqual(db2.store['so_marks/777'], { q: { Z: 9 } });
});

test('lineQty: count, history, automatic shortfall adjustment, blank keeps what is not the count', async () => {
  const db = fakeTxDb(START());
  const base = { sku: 'q-1', ordered: 4, order: ORDER, item: { name: 'Quilt', qty: 4, img: 'http://i/1.jpg' } };
  const r = await run(db, rq('lineQty', { ...base, value: 3 }));
  assert.equal(r.repeat, false);
  const ln = () => db.store['so_marks/555'].lines['Q-1'];
  assert.equal(ln().q, 3); assert.equal(ln().log.length, 1); assert.equal(ln().log[0].by, 'u@x.com'); assert.equal(ln().log[0].at, '2026-12-09 11:30');
  assert.equal(ln().adj, 'ADJ-1001-Q1'); assert.equal(ln().adjQty, 1); assert.equal(ln().adjReason, 'Short'); assert.equal(ln().adjLoc, 'A.1');
  assert.equal(ln().adjStaged, 3); assert.equal(ln().adjAt, '2026-12-09 11:30'); assert.equal(ln().adjOrder, '#1001'); assert.equal(ln().adjOrderId, '555');
  const w = db.writes();
  assert.equal((await run(db, rq('lineQty', { ...base, value: 3 }))).repeat, true);       // same figure: nothing written
  assert.equal(db.writes(), w);
  await run(db, rq('lineQty', { ...base, value: 9 }));                                    // clamped to what was ordered, shortfall gone
  assert.equal(ln().q, 4); assert.equal(ln().adj, undefined); assert.equal(ln().log.length, 2);
  await assert.rejects(run(db, rq('lineQty', { ...base, value: 'x' })), /not a number of units/);
  await assert.rejects(run(db, rq('lineQty', { ...base, ordered: '', value: 1 })), /how many were ordered/);
  /* the status, then a hand-raised adjustment, then a blank count: the blank takes the count off, nothing else */
  await run(db, rq('lineStatus', { sku: 'Q-1', value: 'in stitching' }));
  assert.equal(ln().st, 'in stitching'); assert.equal(ln().stBy, 'u@x.com');
  await run(db, rq('adj', { sku: 'Q-1', qty: 2, reason: 'Wrong size', send: 'Q', want: 'K', note: 'n', order: ORDER, item: { name: 'Quilt', qty: 4 } }));
  assert.equal(ln().adjManual, 1);
  await run(db, rq('lineQty', { ...base, value: '' }));
  assert.equal(ln().q, undefined); assert.equal(ln().st, 'in stitching'); assert.equal(ln().adj, 'ADJ-1001-Q1'); assert.equal(ln().log.length, 2);
  /* a count typed under a hand-raised adjustment leaves the adjustment alone */
  await run(db, rq('lineQty', { ...base, value: 1 }));
  assert.equal(ln().adjQty, 2); assert.equal(ln().adjReason, 'Wrong size');
  await run(db, rq('lineStatus', { sku: 'Q-1', value: '' }));
  assert.equal(ln().st, undefined); assert.equal(ln().stAt, undefined);
});

test('lineQty: a list is saved together, one bad figure saves none', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(run(db, rq('lineQty', { lines: [{ orderId: '555', sku: 'A', ordered: 3, value: 1 }, { orderId: '666', sku: 'B', ordered: 3, value: 'x' }] })), /not a number/);
  assert.equal(db.writes(), 0);
  const r = await run(db, rq('lineQty', { lines: [{ orderId: '666', sku: 'B', ordered: 3, value: 2 }, { orderId: '555', sku: 'A', ordered: 3, value: 1 }] }));
  assert.equal(r.orders, 2);
  assert.equal(db.store['so_marks/666'].lines.B.q, 2); assert.equal(db.store['so_marks/555'].lines.A.q, 1);
});

test('adj: raise, repeat, too many, withdraw keeps the status and the history', async () => {
  const db = fakeTxDb(START());
  const x = { sku: 'Q-1', qty: 2, reason: 'Wrong size', send: 'King', want: 'Queen', note: ' hurry ', order: ORDER, item: { name: 'Quilt', qty: 4 } };
  await run(db, rq('adj', x));
  const ln = () => db.store['so_marks/555'].lines['Q-1'];
  assert.equal(ln().adj, 'ADJ-1001-Q1'); assert.equal(ln().adjNote, 'hurry'); assert.equal(ln().adjManual, 1); assert.equal(ln().adjBy, 'u@x.com'); assert.equal(ln().adjState, 'raised'); assert.equal(ln().adjLoc, 'A.1');
  const w = db.writes();
  assert.equal((await run(db, rq('adj', x))).repeat, true); assert.equal(db.writes(), w);
  await assert.rejects(run(db, rq('adj', { ...x, qty: 9 })), /only 4 were ordered/);
  await assert.rejects(run(db, rq('adj', { ...x, qty: 'abc' })), /not a quantity/);
  await run(db, rq('lineStatus', { sku: 'Q-1', value: 'packed' }));
  await run(db, rq('adj', { sku: 'Q-1', remove: true }));
  assert.equal(ln().adj, undefined); assert.equal(ln().adjManual, undefined); assert.equal(ln().st, 'packed');
  await run(db, rq('lineStatus', { sku: 'Q-1', value: '' }));
  assert.equal(db.store['so_marks/555'].lines, undefined);                                // nothing left on the line: no line
});

test('orderField: status and note, with who and when', async () => {
  const db = fakeTxDb(START());
  await run(db, rq('orderField', { field: 'note', text: ' call buyer ' }));
  assert.equal(db.store['so_marks/555'].note, 'call buyer'); assert.equal(db.store['so_marks/555'].by, 'u@x.com'); assert.equal(db.store['so_marks/555'].at, '2026-12-09 11:30');
  const w = db.writes();
  assert.equal((await run(db, rq('orderField', { field: 'note', text: 'call buyer' }))).repeat, true); assert.equal(db.writes(), w);
  await run(db, rq('orderField', { field: 's', text: '' }));
  assert.equal(db.store['so_marks/555'].s, undefined);
  await assert.rejects(run(db, rq('orderField', { field: 'mcfId', text: 'x' })), /Only the Status and the Note/);
});

test('typedSku: only a SKU the master knows, all or nothing, clear with blank', async () => {
  const db = fakeTxDb(START());
  await run(db, rq('typedSku', { lines: [{ orderId: '555', key: 'Quilt_King', value: 'q-1' }, { orderId: '666', key: 'Pillow_', value: 'P-1' }] }));
  assert.equal(db.store['so_marks/555'].mk.Quilt_King, 'Q-1'); assert.equal(db.store['so_marks/666'].mk.Pillow_, 'P-1');
  const w = db.writes();
  await assert.rejects(run(db, rq('typedSku', { lines: [{ orderId: '555', key: 'A', value: 'P-1' }, { orderId: '666', key: 'B', value: 'NOPE' }] })), /not in the Master Database/);
  assert.equal(db.writes(), w);
  await run(db, rq('typedSku', { lines: [{ orderId: '555', key: 'Quilt_King', value: '' }] }));
  assert.equal(db.store['so_marks/555'].mk, undefined);
  await assert.rejects(run(db, rq('typedSku', { lines: [{ orderId: '555', key: 'bad key!', value: 'Q-1' }] })), /no usable key/);
});

const returnsOf = (db: any) => db.store['so_marks/555'].returns;
const open = (db: any, items: any[], o: any = {}, rec: any = {}) => run(db, rq('return', { order: ORDER, rec: { items, what: 'return', status: 'started', reason: 'Damaged', ...rec }, ...o }));

test('return: opened under an id from the request, repeat is the same case, no unit on two cases', async () => {
  const db = fakeTxDb(START());
  const id = 'req-return-open-1';
  const x = rq('return', { order: ORDER, rec: { items: [{ lid: 'L1', qty: 3 }], what: 'return', status: 'started', reason: 'Damaged', trk: ' 9400 ' } }, id);
  const r = await run(db, x);
  assert.equal(r.repeat, false);
  const c1 = returnsOf(db)[r.id];
  assert.equal(c1.items[0].sku, 'Q-1'); assert.equal(c1.items[0].qty, 3); assert.equal(c1.trk, '9400'); assert.equal(c1.orderNo, '#1001'); assert.equal(c1.by, 'u@x.com');
  assert.equal(c1.date, '2026-12-09'); assert.equal(c1.log.length, 1); assert.match(c1.log[0].what, /^opened · Return · Return started/);
  const w = db.writes();
  const again = await run(db, x);
  assert.equal(again.repeat, true); assert.equal(again.id, r.id); assert.equal(db.writes(), w); assert.equal(Object.keys(returnsOf(db)).length, 1);
  await assert.rejects(open(db, [{ lid: 'L1', qty: 2 }]), /only 1 of 4 can still go on a case — 3 already on one/);
  await assert.rejects(open(db, [{ lid: 'L9', qty: 1 }]), /not on the order/);
  await assert.rejects(open(db, [{ lid: 'L1', qty: 0 }]), /Tick at least one line/);
  await assert.rejects(open(db, [{ lid: 'L2', qty: 1 }, { lid: 'L2', qty: 1 }]), /twice/);
  await assert.rejects(open(db, [{ lid: 'L2', qty: 1 }], {}, { what: 'sell' }), /return, a replacement or both/);
  await assert.rejects(open(db, [{ lid: 'L2', qty: 1 }], {}, { date: '9-12' }), /not a date/);
  await assert.rejects(open(db, [{ lid: 'L2', qty: 1 }], {}, { status: 'transit' }), /parcel with a number/);
  await open(db, [{ lid: 'L2', qty: 1 }], {}, { status: 'transit', trk: 'T1', carrier: 'UPS' });
  /* an edit may keep its own units: the cap leaves its own case out */
  await run(db, rq('return', { id: r.id, order: ORDER, rec: { items: [{ lid: 'L1', qty: 4 }], what: 'return', status: 'started' } }));
  assert.equal(returnsOf(db)[r.id].items[0].qty, 4); assert.equal(returnsOf(db)[r.id].log.length, 2); assert.match(returnsOf(db)[r.id].log[1].what, /^edited/);
  assert.equal(returnsOf(db)[r.id].at, c1.at);
  await assert.rejects(run(db, rq('return', { id: 'ret_gone', order: ORDER, rec: { items: [{ lid: 'L2', qty: 1 }] } })), /gone/);
});

test('return: the status moves forward only, transit needs a number, a case with a replacement still to send is not closed', async () => {
  const db = fakeTxDb(START());
  const o = await open(db, [{ lid: 'L1', qty: 2 }], {}, { what: 'both', from: 'fba' });
  const id = o.id, st = (status: string, more: any = {}) => run(db, rq('returnStatus', { id, status, ...more }));
  assert.equal(returnsOf(db)[id].rep.st, 'todo'); assert.equal(returnsOf(db)[id].rep.from, 'fba');
  await assert.rejects(st('transit'), /parcel with a number/);
  await st('transit', { extra: { trk: ' 1Z99 ', carrier: 'UPS', rogue: 'x' } });
  assert.equal(returnsOf(db)[id].trk, '1Z99'); assert.equal(returnsOf(db)[id].carrier, 'UPS'); assert.equal(returnsOf(db)[id].rogue, undefined);
  await st('received', { note: 'box dented' });
  assert.equal(returnsOf(db)[id].receivedAt, '2026-12-09'); assert.equal(returnsOf(db)[id].note, 'box dented'); assert.match(returnsOf(db)[id].log.at(-1).what, /^Received at the warehouse — box dented/);
  const w = db.writes();
  assert.equal((await st('received')).repeat, true); assert.equal(db.writes(), w);
  await assert.rejects(st('transit'), /only moves forward/);
  await assert.rejects(st('closed'), /replacement has not been sent/);
  await assert.rejects(st('nonsense'), /Not a stage/);
  await assert.rejects(run(db, rq('returnStatus', { id: 'ret_gone', status: 'closed' })), /gone/);
  /* the replacement is recorded after the page's own MCF send; then the case may close */
  const rep = await run(db, rq('replacement', { id, mcfId: 'MCF-R1', mcfBrand: 'sp', speed: 'Priority' }));
  assert.equal(rep.ref, '1001-R1');
  const r = returnsOf(db)[id].rep;
  assert.equal(r.st, 'sent'); assert.equal(r.mcfId, 'MCF-R1'); assert.equal(r.mcfBrand, 'SP'); assert.equal(r.speed, 'Priority'); assert.equal(r.sentBy, 'u@x.com');
  await st('closed');
  assert.equal(returnsOf(db)[id].closedAt, '2026-12-09');
});

test('replacement: recorded once, a repeat or a second press changes nothing, the reference is never shared, the place must match', async () => {
  const db = fakeTxDb(START());
  const a = await open(db, [{ lid: 'L1', qty: 1 }], {}, { what: 'replace', from: 'fba' });
  const b = await open(db, [{ lid: 'L2', qty: 1 }], {}, { what: 'both', from: 'india', trk: 'T' });
  await assert.rejects(run(db, rq('replacement', { id: a.id })), /Amazon's order id/);
  await assert.rejects(run(db, rq('replacement', { id: a.id, mcfId: 'M', mcfBrand: 'XX' })), /Which Amazon account/);
  await assert.rejects(run(db, rq('replacement', { id: a.id, mcfId: 'M', mcfBrand: 'CPC', ref: 'bogus' })), /not one this app makes/);
  const id1 = 'req-replacement-fixed';
  const x = rq('replacement', { id: a.id, mcfId: 'M1', mcfBrand: 'CPC', ref: '1001-R1', already: true }, id1);
  const r = await run(db, x);
  assert.equal(r.repeat, false); assert.equal(r.ref, '1001-R1'); assert.match(returnsOf(db)[a.id].log.at(-1).what, /^Replacement 1001-R1 already with Amazon as M1/);
  const w = db.writes();
  assert.equal((await run(db, x)).repeat, true);                                                        // the same request again
  assert.equal((await run(db, rq('replacement', { id: a.id, mcfId: 'OTHER', mcfBrand: 'SP' }))).repeat, true);   // a second press
  assert.equal(db.writes(), w); assert.equal(returnsOf(db)[a.id].rep.mcfId, 'M1');
  /* the page's own reference is kept unless another case has it */
  await assert.rejects(run(db, rq('replacement', { id: b.id, ref: '1001-R1' })), /already belongs to another case/);
  const rb = await run(db, rq('replacement', { id: b.id }));
  assert.equal(rb.ref, '1001-R2'); assert.equal(returnsOf(db)[b.id].rep.st, 'sent'); assert.equal(returnsOf(db)[b.id].rep.mcfId, undefined);
  /* a plain return has no replacement, a sent one cannot be turned into a plain return */
  await assert.rejects(open(db, [{ lid: 'L2', qty: 2 }], {}, { what: 'return' }), /only 1 of 2 can still go/);
  await assert.rejects(run(db, rq('return', { id: a.id, order: ORDER, rec: { items: [{ lid: 'L1', qty: 1 }], what: 'return' } })), /cannot be turned into a plain return/);
  await assert.rejects(run(db, rq('replacement', { id: 'ret_none' })), /no replacement/);
  /* production: needs the number it was opened under */
  const d2 = fakeTxDb(START());
  const p = await open(d2, [{ lid: 'L1', qty: 1 }], {}, { what: 'replace', from: 'prod' });
  await assert.rejects(run(d2, rq('replacement', { id: p.id, prodNo: 'x' })), /production number/);
  await run(d2, rq('replacement', { id: p.id, prodNo: 'shp-1001-r1' }));
  assert.equal(returnsOf(d2)[p.id].rep.prodNo, 'SHP-1001-R1');
});

test('skuMeta: one box at a time, checked, blank clears, an empty record is removed, other SKUs untouched', async () => {
  const db = fakeTxDb(START({ 'so_skumeta/Z-9': { loc: 'B.2' } }));
  const meta = () => db.store['so_skumeta/Q-1'];
  await run(db, rq('skuMeta', { sku: 'q-1', field: 'gst', value: '5' }));
  assert.equal(meta().gst, 5); assert.equal(meta().loc, 'A.1'); assert.equal(meta().by, 'u@x.com'); assert.equal(meta().at, '2026-12-09T06:00:00.000Z');
  const w = db.writes();
  assert.equal((await run(db, rq('skuMeta', { sku: 'Q-1', field: 'gst', value: 5 }))).repeat, true); assert.equal(db.writes(), w);
  await run(db, rq('skuMeta', { sets: [{ sku: 'Q-1', field: 'loc', value: 'a.3' }, { sku: 'Q-1', field: 'pack', value: '2.4' }, { sku: 'Q-1', field: 'hs', value: '6301-40 00' }, { sku: 'Q-1', field: 'amz', value: 'Q-1' }, { sku: 'N-1', field: 'rate', value: '12.5' }] }));
  assert.equal(meta().loc, 'A.3'); assert.equal(meta().pack, 2); assert.equal(meta().hs, '63014000'); assert.equal(meta().amz, undefined); assert.equal(db.store['so_skumeta/N-1'].rate, 12.5);
  await run(db, rq('skuMeta', { sku: 'Q-1', field: 'amz', value: 'rcQ1mix' }));
  assert.equal(meta().amz, 'rcQ1mix');                                                                   // Amazon's own spelling is kept
  assert.deepEqual(db.store['so_skumeta/Z-9'], { loc: 'B.2' });
  for (const f of ['loc', 'hs', 'gst', 'rate', 'amz', 'pack']) await run(db, rq('skuMeta', { sku: 'Q-1', field: f, value: '' }));
  assert.equal('so_skumeta/Q-1' in db.store, false);
  const before = db.writes();
  await assert.rejects(run(db, rq('skuMeta', { sets: [{ sku: 'N-1', field: 'rate', value: '5' }, { sku: 'N-2', field: 'gst', value: 'abc' }] })), /not a number/);
  await assert.rejects(run(db, rq('skuMeta', { sku: 'N-1', field: 'gst', value: 40 })), /between 0 and 28/);
  await assert.rejects(run(db, rq('skuMeta', { sku: 'N-1', field: 'rate', value: -1 })), /not sensible/);
  await assert.rejects(run(db, rq('skuMeta', { sku: 'N-1', field: 'loc', value: '<script>' })), /not a bin/);
  await assert.rejects(run(db, rq('skuMeta', { sku: 'N-1', field: 'hs', value: 'abc' })), /HS code/);
  await assert.rejects(run(db, rq('skuMeta', { sku: 'N-1', field: 'colour', value: 'red' })), /not a box a SKU holds/);
  await assert.rejects(run(db, rq('skuMeta', { sku: 'A/B', field: 'loc', value: 'A.1' })), /cannot be used as a SKU/);
  await assert.rejects(run(db, rq('skuMeta', { sets: [{ sku: 'N-1', field: 'loc', value: 'A' }, { sku: 'n-1', field: 'loc', value: 'B' }] })), /twice/);
  assert.equal(db.writes(), before);
  assert.deepEqual(skuField('gst', '', 'X'), { clear: true });
});

const report = (k: number, q = 1) => Object.fromEntries(Array.from({ length: k }, (_, i) => ['S' + i, q]));

test('stock: an empty report is refused in the page\'s words, rows are written one by one, a repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  for (const m of [{}, null, undefined])
    await assert.rejects(run(db, rq('stock', { brand: 'SP', map: m })), /Amazon's stock report for Ridhi came back with no rows, so nothing was saved — the quantities you already had are untouched/);
  await assert.rejects(run(db, rq('stock', { brand: 'CPC', map: {} })), /report for CPC came back with no rows/);
  await assert.rejects(run(db, rq('stock', { brand: 'XX', map: { A: 1 } })), /Which Amazon account/);
  assert.equal(db.writes(), 0);
  const r = await run(db, rq('stock', { brand: 'sp', map: { RCNBmix: 5, 'A-1': 0 } }));
  assert.deepEqual([r.n, r.added, r.changed, r.removed], [2, 2, 0, 0]);
  assert.equal(db.store['so_stock/SP/RCNBmix'].qty, 5); assert.equal(db.store['so_stock/SP/A-1'].qty, 0);   // Amazon's own spelling; zero is a figure
  assert.equal(db.store['so_stockRuns/SP'].by, 'u@x.com');
  const w = db.writes();
  assert.equal((await run(db, rq('stock', { brand: 'SP', map: { RCNBmix: 5, 'A-1': 0 } }))).repeat, true);
  assert.equal(db.writes(), w);
  const r2 = await run(db, rq('stock', { brand: 'SP', map: { RCNBmix: 7, 'B-2': 3 } }));
  assert.deepEqual([r2.added, r2.changed, r2.removed], [1, 1, 1]);
  assert.equal(db.store['so_stock/SP/RCNBmix'].qty, 7); assert.equal('so_stock/SP/A-1' in db.store, false);
  await run(db, rq('stock', { brand: 'CPC', map: { C: 1 } }));
  assert.equal(db.store['so_stock/SP/B-2'].qty, 3);                                                          // the other account is its own set of rows
});

test('stock: a figure that is not a count stops the whole report; an odd code is named and left out; a broken report is refused', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(run(db, rq('stock', { brand: 'SP', map: { A: 1, B: 'lots' } })), /B: "lots" is not a number of units/);
  await assert.rejects(run(db, rq('stock', { brand: 'SP', map: { A: 1.5 } })), /not a number of units/);
  await assert.rejects(run(db, rq('stock', { brand: 'SP', map: { A: -1 } })), /not a number of units/);
  assert.equal(db.writes(), 0);
  const r = await run(db, rq('stock', { brand: 'SP', map: { 'OK-1': 2, 'a/b': 1 } }));
  assert.equal(r.n, 1); assert.deepEqual(r.skipped, ['a/b']);
  await assert.rejects(run(db, rq('stock', { brand: 'SP', map: { 'a/b': 1 } })), /Not one SKU/);
  const big = fakeTxDb(START(Object.fromEntries(Object.entries(report(60)).map(([k, q]) => ['so_stock/SP/' + k, { qty: q, at: 'x' }]))));
  await assert.rejects(run(big, rq('stock', { brand: 'SP', map: report(5) })), /looks like a broken report/);
  assert.equal(big.writes(), 0);
  const ok = await run(big, rq('stock', { brand: 'SP', map: report(5), allowShrink: true }));
  assert.equal(ok.removed, 55);
  assert.equal(Object.keys(big.store).filter(k => k.startsWith('so_stock/SP/')).length, 5);
});

test('a failure in the middle commits nothing', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(run(db, rq('return', { order: ORDER, rec: { items: [{ lid: 'L1', qty: 9 }] } })), /only 4 of 4/);
  assert.equal(db.writes(), 0); assert.equal(db.store['so_marks/555'].returns, undefined);
});
