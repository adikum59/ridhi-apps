import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessoryMovement, saveAccessoryItem, importAccessories, accBalance, ACC_NO_ENTRY, ACC_NO_EDIT } from '../src/erp/actions/accessories.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const deps = (db: ReturnType<typeof fakeTxDb>, perms: any = { accEntry: true }) => ({ tx: db.tx as any, perms: async () => perms, now: () => NOW });
const ITEMS = [{ code: '30', name: 'Zipper 30', category: 'Zipper', unit: 'pcs', reorderLevel: 10 }, { code: 'CUT-1', name: 'Cutter', category: 'Tool', unit: 'pcs', reorderLevel: null }];
const L = (id: string, txnType: string, qty: number, extra: any = {}) => ['pt_accLedger/' + id, { _id: id, txnType, itemCode: '30', qty, date: '2026-12-01', issuedTo: '', ...extra }] as const;
const start = (...rows: (readonly [string, any])[]) => ({ 'pt_masters/accessories': ITEMS, ...Object.fromEntries(rows) });
let seq = 0;
const M = (o: any) => ({ requestId: 'req-m' + String(++seq).padStart(6, '0'), op: 'add', txnType: 'IN', itemCode: '30', qty: 5, date: '2026-12-09', ...o });

test('the shelf: opening + in + return − out ± adjust, a row being changed not counting against itself', () => {
  const rows = [L('a', 'OPENING', 100)[1], L('b', 'OUT', 30)[1], L('c', 'RETURN', 5)[1], L('d', 'ADJUST', -2)[1], { _id: 'e', itemCode: 'x', txnType: 'IN', qty: 9 }];
  assert.equal(accBalance(rows, ' 30 '), 73);
  assert.equal(accBalance(rows, '30', 'b'), 103);
});

test('a movement: the item must be on the list, the page\'s checks in the page\'s words', async () => {
  const db = fakeTxDb(start());
  const a = await accessoryMovement('s@x.com', M({}) as any, deps(db));
  assert.deepEqual([a.repeat, db.store['pt_accLedger/' + a.id].createdBy, db.store['pt_accLedger/' + a.id].qty], [false, 's@x.com', 5]);
  await assert.rejects(accessoryMovement('s@x.com', M({ itemCode: 'NOPE' }) as any, deps(db)), /not on the accessories list/);
  await assert.rejects(accessoryMovement('s@x.com', M({ qty: 0 }) as any, deps(db)), /Enter a quantity/);
  await assert.rejects(accessoryMovement('s@x.com', M({ qty: -3 }) as any, deps(db)), /Only an adjustment can carry a negative/);
  await assert.rejects(accessoryMovement('s@x.com', M({ txnType: 'OUT', qty: 1 }) as any, deps(db)), /Say who it is being issued to/);
  await assert.rejects(accessoryMovement('s@x.com', M({ date: '' }) as any, deps(db)), /Enter the date/);
});

test('nothing leaves a shelf that has not got it; an adjustment upwards out of a shortfall is allowed; a repeat writes nothing', async () => {
  const db = fakeTxDb(start(L('a', 'OPENING', 10)));
  await assert.rejects(accessoryMovement('s@x.com', M({ txnType: 'OUT', qty: 11, issuedTo: 'Asha' }) as any, deps(db)), /Cannot issue 11 — "30" has 10 in stock/);
  await assert.rejects(accessoryMovement('s@x.com', M({ txnType: 'ADJUST', qty: -11 }) as any, deps(db)), /Cannot adjust by 11/);
  const same = M({ txnType: 'OUT', qty: 10, issuedTo: 'Asha' }) as any;
  const first = await accessoryMovement('s@x.com', same, deps(db));
  const w = db.writes();
  const again = await accessoryMovement('s@x.com', same, deps(db));
  assert.deepEqual([again.repeat, again.id, db.writes()], [true, first.id, w]);
  // the next one sees the first: nothing is left
  await assert.rejects(accessoryMovement('s@x.com', M({ requestId: 'req-87654321', txnType: 'OUT', qty: 1, issuedTo: 'Asha' }) as any, deps(db)), /has 0 in stock/);
  const short = fakeTxDb(start(L('a', 'OPENING', 3), L('b', 'OUT', 8)));
  const up = await accessoryMovement('s@x.com', M({ txnType: 'ADJUST', qty: 4 }) as any, deps(short));
  assert.equal(short.store['pt_accLedger/' + up.id].qty, 4);
});

test('take it back: only up to what that person still holds', async () => {
  const db = fakeTxDb(start(L('a', 'OPENING', 10), L('b', 'OUT', 4, { issuedTo: 'Asha' }), L('c', 'RETURN', 1, { issuedTo: 'asha' })));
  await assert.rejects(accessoryMovement('s@x.com', { requestId: 'req-12345678', op: 'return', itemCode: '30', qty: 4, date: '2026-12-09', issuedTo: 'Asha' } as any, deps(db)), /Only 3 is out with Asha/);
  await assert.rejects(accessoryMovement('s@x.com', { requestId: 'req-12345678', op: 'return', itemCode: '30', qty: 1, date: '2026-12-09', issuedTo: 'Ravi' } as any, deps(db)), /Nothing is out with Ravi/);
  const r = await accessoryMovement('s@x.com', { requestId: 'req-12345678', op: 'return', itemCode: '30', qty: 3, date: '2026-12-09', issuedTo: 'Asha', remarks: ' all ' } as any, deps(db));
  assert.deepEqual([r.row.txnType, r.row.qty, r.row.remarks], ['RETURN', 3, 'all']);
});

test('edit and delete need the edit right; a change that leaves the shelf below nothing (and worse) is refused', async () => {
  const rows = [L('a', 'OPENING', 10), L('b', 'OUT', 8, { issuedTo: 'Asha' })];
  const db = fakeTxDb(start(...rows));
  await assert.rejects(accessoryMovement('s@x.com', { requestId: 'req-12345678', op: 'delete', id: 'a' } as any, deps(db)), new RegExp(ACC_NO_EDIT.slice(0, 30)));
  const ed = deps(db, { accEdit: true });
  await assert.rejects(accessoryMovement('s@x.com', { requestId: 'req-12345678', op: 'delete', id: 'a' } as any, ed), /would be left at -8/);
  await assert.rejects(accessoryMovement('s@x.com', M({ op: 'edit', id: 'b', txnType: 'OUT', qty: 11, issuedTo: 'Asha' }) as any, ed), /Cannot issue 11/);
  const done = await accessoryMovement('s@x.com', M({ op: 'edit', id: 'b', txnType: 'OUT', qty: 9, issuedTo: 'Asha', remarks: 'fix' }) as any, ed);
  assert.deepEqual([done.row.qty, done.row.editedBy, done.row.createdAt, db.store['pt_accLedger/b'].remarks], [9, 's@x.com', undefined, 'fix']);
  await accessoryMovement('s@x.com', { requestId: 'req-12345678', op: 'delete', id: 'b' } as any, ed);
  assert.equal('pt_accLedger/b' in db.store, false);
  await assert.rejects(accessoryMovement('s@x.com', { requestId: 'req-12345678', op: 'delete', id: 'b' } as any, ed), /not there any more/);
  // a change in between saves nothing
  const raced = fakeTxDb(start(...rows), { casChanged: true });
  await assert.rejects(accessoryMovement('s@x.com', M({ op: 'edit', id: 'b', txnType: 'OUT', qty: 7, issuedTo: 'Asha' }) as any, deps(raced, { accEdit: true })), /changed by someone else/);
});

test('rights: a movement needs accEntry or accEdit or admin; never a vendor, never nobody', async () => {
  const db = fakeTxDb(start());
  for (const p of [{}, { vendor: true, accEntry: true, admin: true }, null]) await assert.rejects(accessoryMovement('s@x.com', M({}) as any, deps(db, p)), new RegExp(ACC_NO_ENTRY.slice(0, 30)));
  await accessoryMovement('s@x.com', M({}) as any, deps(db, { admin: true }));
  await accessoryMovement('s@x.com', M({ requestId: 'req-87654321' }) as any, deps(db, { accEdit: true }));
  assert.equal(db.writes(), 2);
});

test('items: add, edit (a code with movements is locked), delete (refused while movements point at it)', async () => {
  const db = fakeTxDb(start(L('a', 'OPENING', 10)));
  const ed = deps(db, { accEdit: true });
  await assert.rejects(saveAccessoryItem('s@x.com', { requestId: 'req-12345678', op: 'add', code: 'cut-1' }, deps(db)), new RegExp(ACC_NO_EDIT.slice(0, 30)));
  await assert.rejects(saveAccessoryItem('s@x.com', { requestId: 'req-12345678', op: 'add', code: 'cut-1' }, ed), /already exists/);
  const a = await saveAccessoryItem('s@x.com', { requestId: 'req-12345678', op: 'add', code: 'T-WHITE', name: ' Thread ', category: 'Thread', unit: 'reel', reorderLevel: '50', returnable: 'follow' }, ed);
  assert.equal(a.count, 3);
  assert.deepEqual(db.store['pt_masters/accessories'][2], { code: 'T-WHITE', name: 'Thread', reorderLevel: 50, category: 'Thread', unit: 'reel' });
  await saveAccessoryItem('s@x.com', { requestId: 'req-12345678', op: 'edit', code: '30', newCode: '31', name: 'Zip 30', returnable: 'yes' }, ed);
  assert.deepEqual([db.store['pt_masters/accessories'][0].code, db.store['pt_masters/accessories'][0].name, db.store['pt_masters/accessories'][0].returnable], ['30', 'Zip 30', true]);
  await assert.rejects(saveAccessoryItem('s@x.com', { requestId: 'req-12345678', op: 'delete', code: '30' }, ed), /1 movement\(s\) point at it/);
  await saveAccessoryItem('s@x.com', { requestId: 'req-12345678', op: 'edit', code: 'CUT-1', newCode: 'CUT-2' }, ed);
  assert.equal(db.store['pt_masters/accessories'][1].code, 'CUT-2');
  await assert.rejects(saveAccessoryItem('s@x.com', { requestId: 'req-12345678', op: 'edit', code: 'CUT-2', newCode: 'T-WHITE' }, ed), /already exists/);
  await saveAccessoryItem('s@x.com', { requestId: 'req-12345678', op: 'delete', code: 'CUT-2' }, ed);
  assert.equal(db.store['pt_masters/accessories'].length, 2);
  await assert.rejects(saveAccessoryItem('s@x.com', { requestId: 'req-12345678', op: 'delete', code: 'GONE' }, ed), /not on the list any more/);
});

test('import: items upserted without wiping names, movements written under the request, a file that sinks a shelf refused whole, a repeat writes nothing', async () => {
  const db = fakeTxDb(start(L('a', 'OPENING', 10)));
  const ed = deps(db, { accEdit: true });
  const rows = [
    { code: '30', unit: '', txnType: 'IN', qty: 5, date: '2026-12-09' },
    { code: 'NEW-1', name: 'New thing', category: 'label', txnType: 'OPENING', qty: 7, date: '2026-12-09' },
    { code: 'ONLY-ITEM', name: 'Item only' },
    { code: '30', txnType: 'OUT', qty: 3, issuedTo: 'Asha', date: '2026-12-09' },
  ];
  await assert.rejects(importAccessories('s@x.com', { requestId: 'req-12345678', rows: [{ code: '30', txnType: 'OUT', qty: 99, issuedTo: 'A', date: '2026-12-09' }] }, ed), /would be left at -89/);
  assert.equal(db.writes(), 0);
  const r = await importAccessories('s@x.com', { requestId: 'req-12345678', rows }, ed);
  assert.deepEqual([r.items, r.moves, r.repeat], [2, 3, false]);
  const items = db.store['pt_masters/accessories'];
  assert.deepEqual([items[0].name, items[0].unit, items.find((i: any) => i.code === 'NEW-1').category, items.find((i: any) => i.code === 'ONLY-ITEM').unit], ['Zipper 30', 'pcs', 'Label', 'pcs']);
  const ledger = Object.values(db.store).filter((v: any) => v && v._id && String(v._id).startsWith('acc_csv_')) as any[];
  assert.equal(ledger.length, 3);
  assert.equal(accBalance(Object.values(db.store).filter((v: any) => v && v._id) as any[], '30'), 12);
  const w = db.writes();
  assert.equal((await importAccessories('s@x.com', { requestId: 'req-12345678', rows }, ed)).repeat, true);
  assert.equal(db.writes(), w);
  await assert.rejects(importAccessories('s@x.com', { requestId: 'req-12345678', rows: [{ code: '30', txnType: 'OUT', qty: 1, date: '2026-12-09' }] }, ed), /needs a name in "Issued to"/);
  await assert.rejects(importAccessories('s@x.com', { requestId: 'req-12345678', rows: [{ code: '30', category: 'Gadget' }] }, ed), /Line 1: "Gadget" is not one of/);
  await assert.rejects(importAccessories('s@x.com', { requestId: 'req-12345678', rows: [] }, ed), /no lines/);
});
