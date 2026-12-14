import { test } from 'node:test';
import assert from 'node:assert/strict';
import { customSkus, checkCsk, b2bPrefix, mintB2B, tcCutReq, cskChannel, CSK_NO_SO, CSK_MAX_ROWS } from '../src/erp/actions/custom-skus.ts';
import { MDB_NO_EDIT } from '../src/erp/actions/master-database.ts';
import { txKit } from '../src/erp/actions/tx-kit.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');   // India 11:30 on 9 Dec -> 261209
const START = () => ({
  'pt_masterDB/mdb_1': { sku: 'RTC-6060', articleType: 'Tablecloth', subtype: 'Square', color: 'Blue', size: '60x60', asin: 'B0CHW5KTPB', parentAsin: 'B0CHW5KTPC', fabric: 'Sheeting 82', brand: 'Ridhi', renamedAt: 'old', imageUrl: 'http://x/y.jpg' },
  'pt_masterDB/mdb_2': { sku: 'TC-CUST-260820-09', articleType: 'Tablecloth', subtype: 'Square', color: 'Blue', size: '60x60', brand: 'Acme', isCustom: true },
  'pt_masterDB/mdb_3': { sku: 'CC-CUST-260801-01', articleType: 'Cushion Cover', subtype: 'Plain', color: 'Red', size: '16x16', isCustom: true },
  'pt_masterDB/mdb_4': { sku: 'HDC-CUST-261209-03', articleType: 'Quilt', subtype: 'Plain', color: 'Red', size: '90x100' },
  'pt_baseData/b1': { sku: 'TC-CUST-260820-09', issuePieces: 10 },
  'pt_baseData/b2': { sku: 'CC-CUST-260801-01', issuePieces: 5 },
  'pt_baseData/b3': { sku: 'B2B-CUST-261128-01', issuePieces: 7, articleType: 'Tablecloth', articleSubtype: 'Square', color: 'Green', size: '60x60' },
  'pt_baseDone/d1': { sku: 'HDC-CUST-261209-07', issuePieces: 1 },
  'pt_cuttingData/c1': { sku: 'TC-CUST-260820-09' },
  'pt_orderBook/o1': { sku: 'TC-CUST-260820-09', orderNo: 'B2B-1' },
  'pt_orderBook/o2': { sku: 'CC-CUST-260801-01', orderNo: 'B2B-2' },
  'pt_customSkus/CC-CUST-260801-01': { sku: 'CC-CUST-260801-01', shopName: 'Cushion' },
  'pt_customSkus/WHOLE-1': { sku: 'WHOLE-1', shopName: 'Completed by somebody', cuttingRequired: false },
  'pt_salesOrders/SO1': { lines: [{ sku: 'TC-CUST-260820-09', qty: 1 }, { sku: 'RTC-6060', qty: 2 }] },
  'pt_vendorOrders/V1/vo1': { id: 'vo1', lines: { 0: { sku: 'TC-CUST-260820-09' } } },
  'pt_skuPriority/CC-CUST-260801-01': 'P1',
});
const deps = (db: any, perms: any = { tabs: ['so'] }, guessOf?: any) => ({ tx: db.tx, perms: async () => perms, now: () => NOW, ...(guessOf ? { guessOf } : {}) });
const view = (db: any, path: string): Promise<any> => db.tx(async (sql: any) => txKit(sql).get(path), 'x@x.com');
const NEW = (o: any = {}) => ({ requestId: 'req-12345678', op: 'newItems' as const, channel: 'B2B', orderId: 'B2B-20261209-01', ...o });
const FIX = (rows: any[], o: any = {}) => ({ requestId: 'req-87654321', op: 'fix' as const, rows, ...o });
const ME = 'u@x.com';

test('small rules: channel, brand prefix, mint, tablecloth cut', () => {
  assert.equal(cskChannel(' b2b '), 'B2B'); assert.equal(cskChannel('onl'), 'ONL'); assert.equal(cskChannel('AMZ'), '');
  assert.equal(b2bPrefix('Home Decor Co'), 'HDC'); assert.equal(b2bPrefix('Acme'), 'ACME'); assert.equal(b2bPrefix('Hindustan Lever Limited India'), 'HLLI'); assert.equal(b2bPrefix(''), 'B2B');
  assert.equal(mintB2B('Acme', '261209', new Set()), 'ACME-CUST-261209-01');
  assert.equal(mintB2B('Acme', '261209', new Set(['ACME-CUST-261209-01', 'ACME-CUST-261209-05'])), 'ACME-CUST-261209-06');
  assert.equal(tcCutReq('Tablecloth', 'x'), false); assert.equal(tcCutReq('Tablecloth', 'Ruffle'), true); assert.equal(tcCutReq('Quilt', ''), null); assert.equal(tcCutReq('Embroidered Tablecloth', 'Ruffle'), false);
});

test('input words', () => {
  assert.match(checkCsk(null), /Nothing was sent/);
  assert.match(checkCsk({ requestId: 'short', op: 'fix' }), /no id/);
  assert.match(checkCsk({ requestId: 'req-12345678', op: 'zap' }), /Say what to do/);
  assert.match(checkCsk(NEW({ channel: 'AMZ', lines: [{}] })), /B2B or an Online/);
  assert.match(checkCsk(NEW({ orderId: '', lines: [{}] })), /Which order/);
  assert.match(checkCsk(NEW({ orderId: 'a/b', lines: [{}] })), /not valid/);
  assert.match(checkCsk(NEW({ lines: [] })), /no order lines/);
  assert.match(checkCsk(NEW({ lines: [{ qty: 'x' }] })), /not a number/);
  assert.match(checkCsk(NEW({ lines: [{ itemName: 'x'.repeat(501) }] })), /too long/);
  assert.match(checkCsk(FIX([])), /Upload the filled sheet/);
  assert.match(checkCsk(FIX(Array.from({ length: CSK_MAX_ROWS + 1 }, () => ({ from: 'a', to: 'b' })))), /too many/);
  assert.equal(checkCsk(FIX([{ from: 'a', to: 'b' }])), '');
});

test('rights: new items need admin or the Sales Orders screen; the sheet needs admin or mdbEdit; never a vendor', async () => {
  const db = fakeTxDb(START());
  const line = { sku: 'NEW-ONE', qty: 1, itemName: 'Cushion' };
  for (const p of [null, {}, { mdbEdit: true }, { vendor: true, admin: true }, { vendor: true, tabs: ['so'] }, { tabs: ['pbase'] }])
    await assert.rejects(customSkus(ME, NEW({ lines: [line] }), deps(db, p)), new RegExp(CSK_NO_SO.slice(0, 30)));
  for (const p of [null, {}, { tabs: ['so'] }, { vendor: true, admin: true }, { vendor: true, mdbEdit: true }])
    await assert.rejects(customSkus(ME, FIX([{ from: 'TC-CUST-260820-09', to: 'RTC-6060' }]), deps(db, p)), new RegExp(MDB_NO_EDIT.slice(0, 30)));
  assert.equal(db.writes(), 0);
  await customSkus(ME, NEW({ lines: [line] }), deps(db, { admin: true }));
  await customSkus(ME, NEW({ requestId: 'req-22222222', lines: [{ ...line, sku: 'NEW-TWO' }] }), deps(db, { replTabs: ['so'] }));
  assert.ok(db.store['pt_customSkus/NEW-ONE'] && db.store['pt_customSkus/NEW-TWO']);
});

test('B2B: a line with no code is given one, brand initials + India date + next free number, under the shared lock', async () => {
  const db = fakeTxDb(START());
  const r = await customSkus(ME, NEW({ lines: [
    { brand: 'Home Decor Co', itemName: 'Tablecloth', qty: 5, color: 'Ivory', size: '60x90', label: 'L1', material: 'Cotton', customization: 'Logo', img: 'http://i/1.jpg' },
    { brand: 'Home Decor Co', itemName: 'Mystery Item', qty: 3 },
    { brand: 'Home Decor Co', itemName: 'Ghost', qty: 0 },          // no quantity: no code
    { brand: 'Home Decor Co', qty: 4 },                              // no item name: no code
  ] }), deps(db));
  // HDC-CUST-261209-03 is in the master and -07 in a completed Job Work row: the next free number is 08
  assert.deepEqual(r.lines.map((l: any) => l.sku), ['HDC-CUST-261209-08', 'HDC-CUST-261209-09', '', '']);
  assert.deepEqual(r.added, ['HDC-CUST-261209-08', 'HDC-CUST-261209-09']);
  const rec = db.store['pt_customSkus/HDC-CUST-261209-08'];
  assert.equal(rec.articleType, 'Tablecloth');                // the master's own spelling of the buyer's article
  assert.equal(rec.cuttingRequired, false);                   // a plain tablecloth is a cut piece
  assert.equal(rec.brand, 'Home Decor Co'); assert.equal(rec.shopName, 'Tablecloth'); assert.equal(rec.b2bOrder, 'B2B-20261209-01');
  assert.equal(rec.color, 'Ivory'); assert.equal(rec.imageUrl, 'http://i/1.jpg'); assert.equal(rec.isCustom, true); assert.equal(rec.fromB2B, true); assert.equal(rec.addedBy, ME);
  assert.equal(db.store['pt_customSkus/HDC-CUST-261209-09'].articleType, '');   // not one of the master's articles
  assert.equal(db.store['pt_customSkus/HDC-CUST-261209-09'].cuttingRequired, true);
});

test('B2B: a repeat of the request gives the same codes and writes nothing; a new request takes the next numbers', async () => {
  const db = fakeTxDb(START());
  const lines = [{ brand: 'Acme', itemName: 'Quilt', qty: 2 }, { brand: 'Acme', itemName: 'Quilt', qty: 3 }];
  const a = await customSkus(ME, NEW({ lines }), deps(db));
  const w = db.writes();
  const b = await customSkus(ME, NEW({ lines }), deps(db));
  assert.deepEqual(b.lines.map((l: any) => l.sku), a.lines.map((l: any) => l.sku));
  assert.equal(b.repeat, true); assert.equal(db.writes(), w);
  const c = await customSkus(ME, NEW({ requestId: 'req-99999999', lines }), deps(db));
  assert.deepEqual(c.lines.map((l: any) => l.sku), ['ACME-CUST-261209-03', 'ACME-CUST-261209-04']);
});

test('B2B: master code is not added, a completed list entry is left as it is, a code the master lacks is added once', async () => {
  const db = fakeTxDb(START());
  const r = await customSkus(ME, NEW({ lines: [
    { sku: 'rtc-6060', qty: 1 }, { sku: 'whole-1', qty: 1, itemName: 'New words' }, { sku: 'FRESH-1', qty: 1, itemName: 'Quilt' }, { sku: 'FRESH-1', qty: 4, itemName: 'Other words' }] }), deps(db));
  assert.deepEqual(r.added, ['FRESH-1']); assert.deepEqual(r.kept, ['WHOLE-1']); assert.deepEqual(r.inMaster, ['RTC-6060']);
  assert.equal(db.store['pt_customSkus/WHOLE-1'].shopName, 'Completed by somebody');
  assert.equal(db.store['pt_customSkus/FRESH-1'].shopName, 'Quilt');           // the first line that names it describes it
  assert.equal(db.store['pt_customSkus/RTC-6060'], undefined);
  // somebody else got there between the read and the write: left alone, said kept
  const racing = fakeTxDb(START(), { casChanged: true });
  const q = await customSkus(ME, NEW({ lines: [{ sku: 'FRESH-2', qty: 1 }] }), deps(racing));
  assert.deepEqual(q.kept, ['FRESH-2']); assert.equal(racing.writes(), 0);
});

test('B2B: refusals, nothing written', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(customSkus(ME, NEW({ lines: [{ sku: 'A-1', qty: -2 }] }), deps(db)), /cannot be negative/);
  await assert.rejects(customSkus(ME, NEW({ lines: [{ sku: 'A.1', qty: 2 }, { sku: 'B/2', qty: 1 }] }), deps(db)), /cannot use in a key: A\.1, B\/2/);
  assert.equal(db.writes(), 0);
});

test('Online: needs the look-alike lookup; new items are described by it', async () => {
  const db = fakeTxDb(START());
  const lines = [{ sku: 'ONL-RED-1', qty: 2 }, { sku: 'RTC-6060', qty: 1 }];
  await assert.rejects(customSkus(ME, NEW({ channel: 'ONL', orderId: 'ONL-1', lines }), deps(db)), /cannot be worked out on this server/);
  assert.equal(db.writes(), 0);
  const guess = async (_s: any, sku: string) => (sku === 'ONL-RED-1' ? { articleType: 'Cushion Cover', subtype: 'Plain', color: 'Red', size: '16x16' } : null);
  const r = await customSkus(ME, NEW({ channel: 'onl', orderId: 'ONL-1', lines }), deps(db, { tabs: ['so'] }, guess));
  assert.deepEqual(r.added, ['ONL-RED-1']);
  const rec = db.store['pt_customSkus/ONL-RED-1'];
  assert.equal(rec.articleType, 'Cushion Cover'); assert.equal(rec.fromOnline, true); assert.equal(rec.onlineOrder, 'ONL-1'); assert.equal(rec.cuttingRequired, true); assert.equal(rec.fromB2B, undefined);
  // an order with nothing new needs no lookup
  const ok = await customSkus(ME, NEW({ requestId: 'req-55555555', channel: 'ONL', orderId: 'ONL-2', lines: [{ sku: 'RTC-6060', qty: 1 }] }), deps(db));
  assert.deepEqual(ok.added, []);
});

test('sheet: rename a custom master row onto a new code, everything that points at it moves, priority too; repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await customSkus(ME, FIX([{ from: 'cc-cust-260801-01', to: 'rcc-1616' }]), deps(db, { mdbEdit: true }));
  assert.equal(r.renamed, 1); assert.equal(r.merged, 0); assert.equal(r.created, 0);
  const m = await view(db, 'pt_masterDB/mdb_3');
  assert.equal(m.sku, 'RCC-1616'); assert.equal(m.renamedFrom, 'CC-CUST-260801-01'); assert.equal(m.renamedBy, ME); assert.equal(m.articleType, 'Cushion Cover');
  assert.equal((await view(db, 'pt_baseData/b2')).sku, 'RCC-1616');
  assert.equal((await view(db, 'pt_baseData/b2')).skuWas, undefined);       // a rename does not leave skuWas on a register row ...
  const ob = await view(db, 'pt_orderBook/o2'); assert.equal(ob.sku, 'RCC-1616'); assert.equal(ob.skuWas, 'CC-CUST-260801-01');   // ... except the order book
  assert.equal((await view(db, 'pt_customSkus/CC-CUST-260801-01')).sku, 'RCC-1616');
  assert.equal(await view(db, 'pt_skuPriority/RCC-1616'), 'P1'); assert.equal(await view(db, 'pt_skuPriority/CC-CUST-260801-01'), null);
  assert.equal((await view(db, 'pt_baseData/b1')).sku, 'TC-CUST-260820-09');   // others untouched
  const w = db.writes();
  const again = await customSkus(ME, FIX([{ from: 'CC-CUST-260801-01', to: 'RCC-1616' }], { requestId: 'req-11112222' }), deps(db, { mdbEdit: true }));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
});

test('sheet: merge onto a SKU the master has; the custom master row stays, marked; order lines move', async () => {
  const db = fakeTxDb(START());
  const r = await customSkus(ME, FIX([{ from: 'TC-CUST-260820-09', to: 'rtc-6060' }]), deps(db, { admin: true }));
  assert.equal(r.merged, 1);
  for (const p of ['pt_baseData/b1', 'pt_cuttingData/c1', 'pt_orderBook/o1']) { const v = await view(db, p); assert.equal(v.sku, 'RTC-6060'); assert.equal(v.skuWas, 'TC-CUST-260820-09'); }
  const m = await view(db, 'pt_masterDB/mdb_2');
  assert.equal(m.sku, 'TC-CUST-260820-09'); assert.equal(m.mergedInto, 'RTC-6060'); assert.equal(m.mergedBy, ME);   // stays, never removed
  assert.equal(db.store['pt_salesOrders/SO1/lines/0/sku'], 'RTC-6060'); assert.equal(db.store['pt_salesOrders/SO1/lines/1/sku'], undefined);   // only the custom line, by its own place
  assert.equal(db.store['pt_vendorOrders/V1/vo1/lines/0/sku'], 'RTC-6060');
  assert.equal(r.refs, 6);   // base, cutting, order book, master mark, sales line, vendor line
  // a repeat, and the same code asked again, write nothing
  const w = db.writes();
  assert.equal((await customSkus(ME, FIX([{ from: 'TC-CUST-260820-09', to: 'RTC-6060' }], { requestId: 'req-33334444' }), deps(db, { admin: true }))).repeat, true);
  assert.equal(db.writes(), w);
});

test('sheet: a new real code with no master row is ADDED from the Job Work row and a sibling; two custom codes onto one new code: first becomes it, the rest merge', async () => {
  const db = fakeTxDb({ ...START(), 'pt_baseData/b4': { sku: 'B2B-CUST-261128-02', articleType: 'Tablecloth', subtype: 'Square', color: 'Pink', size: '60x60' } });
  const r = await customSkus(ME, FIX([{ from: 'B2B-CUST-261128-01', to: 'rtc-green', brand: 'Acme' }, { from: 'B2B-CUST-261128-02', to: 'RTC-GREEN' }]), deps(db, { admin: true }));
  assert.equal(r.created, 1); assert.equal(r.merged, 1);
  const key = Object.keys(db.store).find(k => /^pt_masterDB\/mdb_[a-z0-9]+_c000$/.test(k))!;
  const rec = db.store[key];
  assert.equal(rec.sku, 'RTC-GREEN'); assert.equal(rec.color, 'Green'); assert.equal(rec.brand, 'Acme'); assert.equal(rec.isCustom, false); assert.equal(rec.createdFrom, 'B2B-CUST-261128-01');
  assert.equal(rec.fabric, 'Sheeting 82');                                   // from the sibling Tablecloth / Square / 60x60
  for (const f of ['asin', 'parentAsin', 'renamedAt', 'mergedInto']) assert.equal(rec[f], undefined);
  assert.equal(rec.imageUrl, '');
  assert.equal((await view(db, 'pt_baseData/b3')).sku, 'RTC-GREEN'); assert.equal((await view(db, 'pt_baseData/b4')).sku, 'RTC-GREEN');
  const w = db.writes();
  assert.equal((await customSkus(ME, FIX([{ from: 'B2B-CUST-261128-01', to: 'RTC-GREEN' }], { requestId: 'req-55556666' }), deps(db, { admin: true }))).repeat, true);
  assert.equal(db.writes(), w);
});

test('sheet: one bad row refuses the whole sheet, said by row; nothing is written', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(customSkus(ME, FIX([
    { from: 'TC-CUST-260820-09', to: 'RTC-6060' },        // good
    { from: 'RTC-7070', to: 'RTC-1' },                    // row 3: not a custom code
    { from: 'CC-CUST-260801-01', to: 'X-CUST-261209-01' }, // row 4: to is custom
    { from: 'TC-CUST-260820-09', to: 'RTC-6060' },        // row 5: twice
    { from: 'NOWHERE-CUST-260101-01', to: 'RTC-NEW' },    // row 6: no article to build from
    { from: 'HDC-CUST-261209-03', to: 'BAD/CODE' },       // row 7: not a key
    { from: '', to: '' },                                  // blank, skipped
  ]), deps(db, { admin: true })), (e: any) => /^Nothing was changed\./.test(e.message) && /Row 3: RTC-7070 is not a custom-order code/.test(e.message) && /Row 4: X-CUST-261209-01 is itself a custom-order code/.test(e.message)
    && /Row 5: TC-CUST-260820-09 is on the sheet twice \(also row 2\)/.test(e.message) && /Row 6: NOWHERE-CUST-260101-01 has no article, subtype and size/.test(e.message) && /Row 7: BAD\/CODE/.test(e.message));
  assert.equal(db.writes(), 0);
  // a merge that moves nothing, and a code already merged away, are refused
  await assert.rejects(customSkus(ME, FIX([{ from: 'TYPO-CUST-260101-01', to: 'RTC-6060' }]), deps(db, { admin: true })), /is not used anywhere/);
  await customSkus(ME, FIX([{ from: 'TC-CUST-260820-09', to: 'RTC-6060' }]), deps(db, { admin: true }));
  await assert.rejects(customSkus(ME, FIX([{ from: 'TC-CUST-260820-09', to: 'RTC-7070' }], { requestId: 'req-77778888' }), deps(db, { admin: true })), /already merged into RTC-6060/);
  await assert.rejects(customSkus(ME, FIX([{ from: 'x', to: '' }, { from: '', to: '' }]), deps(db, { admin: true })), /no rows to change/);
});

test('sheet: preview says what would move and writes nothing', async () => {
  const db = fakeTxDb(START());
  const p = await customSkus(ME, FIX([{ from: 'TC-CUST-260820-09', to: 'RTC-6060' }, { from: 'CC-CUST-260801-01', to: 'RCC-1616' }], { preview: true }), deps(db, { admin: true }));
  assert.equal(p.preview, true); assert.equal(p.merged, 1); assert.equal(p.renamed, 1); assert.ok(p.refs > 5);
  assert.equal(db.writes(), 0);
});
