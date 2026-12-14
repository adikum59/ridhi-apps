import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { purchaseOrders, checkPo, poDate, poDateOrderErr, poLine, mayPo, PO_NO_RIGHT, PO_MAX_ROWS } from '../src/erp/actions/purchase-orders.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const START = () => ({
  'rp_po/po1': { brand: 'SP', supplier: 'Acme', mode: 'sea', orderDate: '2026-11-01', eta: '2026-12-20', priority: 'high', status: 'ordered', note: 'keep note',
    lines: [{ sku: 'RTC-1', subcat: 'Sq', color: 'Blue', size: '60x60', airQty: 0, seaQty: 100, qty: 100 }], by: 'old@x.com', at: '2026-11-01T00:00:00.000Z' },
  'rp_poFollowup/po1/fu_a': { date: '2026-11-10', note: 'called', by: 'a@x.com', at: '2026-11-10T00:00:00.000Z' },
  'rp_po/old': { brand: 'CPC', supplier: 'Legacy Co', mode: 'air', orderDate: '', eta: '', priority: 'low', status: 'draft',
    lines: [{ sku: 'L-1', airQty: 5, seaQty: 0, qty: 5 }], followups: [{ date: '2026-10-01', note: 'first', by: 'z@x.com' }, { date: '2026-10-05', note: 'second', by: 'z@x.com' }], at: 'x' },
});
const ok = { replTabs: ['repl'] };
const deps = (db: any, perms: any = ok) => ({ tx: db.tx, perms: async () => perms, now: () => NOW });
const vals = (o: any = {}) => ({ brand: 'SP', supplier: 'New Mill', mode: 'air', orderDate: '2026-12-09', eta: '2026-12-30', priority: 'medium', status: 'draft', note: ' hi ',
  lines: [{ sku: 'SKU-1', subcat: 'Sq', color: 'Red', size: '1x1', airQty: 10, seaQty: 5 }], ...o });
const X = (op: string, o: any = {}) => ({ requestId: 'req-12345678', op: op as any, ...o });
const E = 'm@x.com';
const fus = (db: any, id: string) => Object.entries(db.store).filter(([k]) => k.startsWith('rp_poFollowup/' + id + '/')).map(([, v]) => v as any);

test('rights: admin or the Replenishment section; never a vendor; nothing written otherwise', async () => {
  assert.equal(mayPo({ admin: true }), true); assert.equal(mayPo({ replTabs: ['repl', 'pcut'] }), true);
  assert.equal(mayPo({ repl: true, replTabs: [] }), true);           // an old whole-ERP record
  assert.equal(mayPo({ repl: true, replTabs: ['pcut'] }), false);    // another screen only
  assert.equal(mayPo({ admin: true, vendor: true }), false); assert.equal(mayPo(null), false);
  const db = fakeTxDb(START());
  for (const p of [null, {}, { replTabs: ['pcut'] }, { vendor: true, admin: true, replTabs: ['repl'] }]) await assert.rejects(purchaseOrders(E, X('add', { values: vals() }), deps(db, p)), new RegExp(PO_NO_RIGHT.slice(0, 30)));
  assert.equal(db.writes(), 0);
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'erp', 'actions', 'purchase-orders.ts'), 'utf8');
  assert.ok(src.includes("'repl'"));
});

test('input words', () => {
  assert.match(checkPo({ requestId: 'short', op: 'add' }), /no id/);
  assert.match(checkPo(X('zap')), /add, edit, delete/);
  assert.match(checkPo(X('edit', { values: vals() })), /Which purchase order/);
  assert.match(checkPo(X('delete', { id: 'a/b' })), /Which purchase order/);
  assert.match(checkPo(X('followup', { id: 'po1' })), /follow-up date/);
  assert.match(checkPo(X('followup', { id: 'po1', date: '2026-02-31' })), /not a date/);
  assert.match(checkPo(X('import', { rows: [] })), /No valid rows/);
  assert.match(checkPo(X('import', { rows: new Array(PO_MAX_ROWS + 1).fill({}) })), /more than 2,000 rows/);
  assert.equal(checkPo(X('add', { values: vals() })), '');
});

test('dates and the order check', () => {
  assert.equal(poDate('2026-12-09'), '2026-12-09'); assert.equal(poDate('9/12/2026'), '2026-12-09'); assert.equal(poDate('46365'), '2026-12-09');
  assert.equal(poDate(''), ''); assert.equal(poDate('2026-02-31'), null); assert.equal(poDate('soon'), null);
  assert.equal(poDateOrderErr([['Order', '2026-12-01'], ['Delivery', '']]), '');
  assert.match(poDateOrderErr([['Order', '2026-12-10'], ['Delivery', '2026-12-01']]), /Delivery date 01\/12\/2026 is before the Order date 10\/12\/2026/);
});

test('a line: air + sea = qty; only a total goes on the mode; negatives, fractions and nothing refused', () => {
  assert.deepEqual(poLine({ sku: 'A', airQty: 3, seaQty: 4, qty: 99 }, 'sea').line, { sku: 'A', subcat: '', color: '', size: '', airQty: 3, seaQty: 4, qty: 7 });
  assert.equal(poLine({ sku: 'A', qty: 50 }, 'air').line.airQty, 50); assert.equal(poLine({ sku: 'A', qty: 50 }, 'sea').line.seaQty, 50);
  assert.match(poLine({ sku: 'A', airQty: -1 }, 'sea').err!, /below 0/); assert.match(poLine({ sku: 'A' }, 'sea').err!, /above 0/);
  assert.match(poLine({ sku: 'A', airQty: 1.5 }, 'sea').err!, /whole pieces/); assert.match(poLine({ sku: '' , airQty: 1 }, 'sea').err!, /SKU/);
  assert.match(poLine({ sku: 'A', airQty: 'x' }, 'sea').err!, /not a number/);
});

test('add: the page checks, stored shape, repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await purchaseOrders(E, X('add', { values: vals() }), deps(db));
  const rec = db.store['rp_po/' + r.id];
  assert.equal(rec.supplier, 'New Mill'); assert.equal(rec.note, 'hi'); assert.equal(rec.by, E); assert.equal(rec.lines[0].qty, 15); assert.equal(rec.followups, undefined);
  assert.equal(rec.at, new Date(NOW).toISOString());
  const w = db.writes();
  const again = await purchaseOrders(E, X('add', { values: vals({ supplier: 'Changed' }) }), deps(db));
  assert.equal(again.repeat, true); assert.equal(again.id, r.id); assert.equal(db.writes(), w); assert.equal(db.store['rp_po/' + r.id].supplier, 'New Mill');
  const R = (o: any, re: RegExp) => assert.rejects(purchaseOrders(E, X('add', { requestId: 'req-' + Math.random().toString().slice(2, 12), values: vals(o) }), deps(db)), re);
  await R({ supplier: ' ' }, /Enter a supplier/);
  await R({ lines: [] }, /at least one line/);
  await R({ orderDate: '2026-12-31', eta: '2026-12-01' }, /Delivery date 01\/12\/2026 is before the Order date 31\/12\/2026/);
  await R({ brand: 'XYZ' }, /pick SP or CPC/);
  await R({ mode: 'rail' }, /Air or Sea/);
  await R({ priority: 'urgent' }, /High, Medium or Low/);
  await R({ status: 'lost' }, /Draft, Ordered/);
  await R({ lines: [{ sku: 'A', airQty: -2 }] }, /Line 1: .*below 0/);
  await R({ orderDate: '2026-02-30' }, /not a date/);
  assert.equal(db.writes(), w);
});

test('edit: whole record replaced, follow-ups untouched, stale save refused, repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await purchaseOrders(E, X('edit', { id: 'po1', values: vals({ supplier: 'Acme 2', status: 'transit' }), was: '2026-11-01T00:00:00.000Z' }), deps(db));
  assert.equal(r.repeat, false);
  const rec = db.store['rp_po/po1']; assert.equal(rec.supplier, 'Acme 2'); assert.equal(rec.status, 'transit'); assert.equal(rec.by, E); assert.equal(rec.note, 'hi');
  assert.equal(fus(db, 'po1').length, 1);
  const w = db.writes();
  assert.equal((await purchaseOrders(E, X('edit', { id: 'po1', values: vals({ supplier: 'Other' }), was: '2026-11-01T00:00:00.000Z' }), deps(db))).repeat, true);
  assert.equal(db.writes(), w);
  await assert.rejects(purchaseOrders(E, X('edit', { requestId: 'req-87654321', id: 'po1', values: vals(), was: '2026-11-01T00:00:00.000Z' }), deps(db)), /changed by someone else/);
  await assert.rejects(purchaseOrders(E, X('edit', { requestId: 'req-87654321', id: 'nope', values: vals() }), deps(db)), /not there any more/);
  assert.equal(db.writes(), w);
});

test('a follow-up logged meanwhile survives a PO edit (the page lost it)', async () => {
  const db = fakeTxDb(START());
  await purchaseOrders('b@x.com', X('followup', { id: 'po1', date: '2026-12-01', note: ' ring them ' }), deps(db));
  await purchaseOrders(E, X('edit', { id: 'po1', values: vals() }), deps(db));
  const f = fus(db, 'po1'); assert.equal(f.length, 2); assert.ok(f.some(x => x.note === 'ring them' && x.by === 'b@x.com'));
});

test('follow-up: own path, repeat writes nothing, a missing PO is refused, the PO record is not rewritten', async () => {
  const db = fakeTxDb(START());
  const before = JSON.stringify(db.store['rp_po/po1']);
  const r = await purchaseOrders(E, X('followup', { id: 'po1', date: '9/12/2026', note: 'x'.repeat(400) }), deps(db));
  assert.equal(r.count, 2); const f = db.store['rp_poFollowup/po1/' + r.fid]; assert.equal(f.date, '2026-12-09'); assert.equal(f.note.length, 300); assert.equal(f.by, E);
  assert.equal(JSON.stringify(db.store['rp_po/po1']), before);
  const w = db.writes();
  assert.equal((await purchaseOrders(E, X('followup', { id: 'po1', date: '2026-12-09' }), deps(db))).repeat, true); assert.equal(db.writes(), w);
  await assert.rejects(purchaseOrders(E, X('followup', { requestId: 'req-99999999', id: 'gone', date: '2026-12-09' }), deps(db)), /not there any more/);
});

test('an old PO with followups[] inside: they move to their own paths, once, and are not listed twice', async () => {
  const db = fakeTxDb(START());
  await purchaseOrders(E, X('followup', { id: 'old', date: '2026-12-09', note: 'new' }), deps(db));
  assert.equal(db.store['rp_po/old'].followups, undefined); assert.equal(db.store['rp_po/old'].supplier, 'Legacy Co');
  const f = fus(db, 'old'); assert.equal(f.length, 3); assert.equal(f.filter(x => x.legacy).length, 2);
  await purchaseOrders(E, X('edit', { requestId: 'req-22222222', id: 'old', values: vals() }), deps(db));
  assert.equal(fus(db, 'old').length, 3);
  const db2 = fakeTxDb(START());
  await purchaseOrders(E, X('edit', { id: 'old', values: vals() }), deps(db2));
  assert.equal(fus(db2, 'old').length, 2); assert.equal(db2.store['rp_po/old'].followups, undefined);
});

test('delete: PO and its follow-ups go, twice is fine', async () => {
  const db = fakeTxDb(START());
  const r = await purchaseOrders(E, X('delete', { id: 'po1' }), deps(db));
  assert.equal(r.followupsRemoved, 1); assert.equal(db.store['rp_po/po1'], undefined); assert.equal(fus(db, 'po1').length, 0); assert.ok(db.store['rp_po/old']);
  const w = db.writes();
  const again = await purchaseOrders(E, X('delete', { requestId: 'req-55555555', id: 'po1' }), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
});

const row = (o: any = {}) => ({ supplier: 'Acme', brand: 'Ridhi', sku: 'S-1', airQty: undefined, air: 2, sea: 3, mode: 'Sea', orderDate: '01-12-2026', eta: '20-12-2026', priority: 'High', status: 'In transit', ...o });

test('import: new POs grouped as the page does, existing id replaced (follow-ups and note kept), one transaction', async () => {
  const db = fakeTxDb(START());
  const rows = [row({ line: 2 }), row({ line: 3, sku: 'S-2', air: '', sea: '', qty: 40 }), row({ line: 4, supplier: 'Beta', brand: 'cpc', sku: 'B-1', mode: 'air', status: '' }),
    row({ line: 5, id: 'po1', sku: 'R-1' }), row({ line: 6, id: 'po1', sku: 'R-2', sea: 7 }), {}];
  const r = await purchaseOrders(E, X('import', { rows, fileName: 'po.csv' }), deps(db));
  assert.equal(r.count, 3); assert.equal(r.added, 2); assert.equal(r.updated, 1); assert.equal(r.lines, 5);
  const a = db.store['rp_po/' + r.ids[0]]; assert.equal(a.brand, 'SP'); assert.equal(a.orderDate, '2026-12-01'); assert.equal(a.status, 'transit'); assert.equal(a.priority, 'high'); assert.equal(a.lines.length, 2);
  assert.equal(a.lines[1].seaQty, 40); assert.equal(a.lines[1].qty, 40);          // only a Total: it lands on the mode, so the split agrees
  const b = db.store['rp_po/' + r.ids[1]]; assert.equal(b.brand, 'CPC'); assert.equal(b.status, 'ordered'); assert.equal(b.mode, 'air');
  const p1 = db.store['rp_po/po1']; assert.equal(p1.lines.length, 2); assert.equal(p1.note, 'keep note'); assert.equal(p1.supplier, 'Acme'); assert.equal(fus(db, 'po1').length, 1);
});

test('import: all or nothing, every bad line listed; repeat writes nothing; unknown PO ID refused', async () => {
  const db = fakeTxDb(START());
  const rows = [row({ line: 2 }), row({ line: 3, supplier: '' }), row({ line: 4, status: 'lost' }), row({ line: 5, orderDate: '2026-12-30', eta: '2026-12-01' }),
    row({ line: 6, sku: '' }), row({ line: 7, id: 'po1', supplier: 'Else' }), row({ line: 8, brand: 'xx' }), row({ line: 9, air: -1 }), row({ line: 10, mode: 'rail' }), row({ line: 11, orderDate: 'tomorrow' })];
  await assert.rejects(purchaseOrders(E, X('import', { rows }), deps(db)), (e: any) => {
    for (const re of [/Line 3: Put in the supplier/, /Line 4: Status "lost"/, /Line 5: Delivery date 01\/12\/2026 is before the Order date 30\/12\/2026/, /Line 6: Put in the SKU/, /Line 8: Brand "xx"/, /Line 9: .*below 0/, /Line 10: Mode "rail"/, /Line 11: Order date "tomorrow" is not a date/]) assert.match(e.message, re);
    assert.match(e.message, /nothing was saved/); return true; });
  assert.equal(db.writes(), 0);
  // line 7 alone: the id's first line is line 7, so it is the first -> valid; make a second line disagree
  await assert.rejects(purchaseOrders(E, X('import', { rows: [row({ line: 2, id: 'po1' }), row({ line: 3, id: 'po1', supplier: 'Else' })] }), deps(db)), /Line 3: .*supplier is not the same as on line 2/);
  await assert.rejects(purchaseOrders(E, X('import', { rows: [row({ line: 2, id: 'typo-id' })] }), deps(db)), /PO ID "typo-id" is not a purchase order we have/);
  assert.equal(db.writes(), 0);
  const good = [row({ line: 2 }), row({ line: 3, supplier: 'Beta', sku: 'B' })];
  const r = await purchaseOrders(E, X('import', { rows: good }), deps(db)); const w = db.writes();
  const again = await purchaseOrders(E, X('import', { rows: good }), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w); assert.equal(r.count, 2);
  // an import that replaced an existing PO repeats harmlessly too
  const up = [row({ line: 2, id: 'po1' })]; await purchaseOrders(E, X('import', { requestId: 'req-77777777', rows: up }), deps(db)); const w2 = db.writes();
  assert.equal((await purchaseOrders(E, X('import', { requestId: 'req-77777777', rows: up }), deps(db))).repeat, true); assert.equal(db.writes(), w2);
});

test('import: the row cap and rights', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(purchaseOrders(E, X('import', { rows: new Array(PO_MAX_ROWS + 1).fill(row()) }), deps(db)), /more than 2,000 rows/);
  await assert.rejects(purchaseOrders(E, X('import', { rows: [row()] }), deps(db, {})), new RegExp(PO_NO_RIGHT.slice(0, 30)));
  assert.equal(db.writes(), 0);
});
