import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canRead, canSave, emailKeys, rtrWith, accessTable, OWNER_EMAIL } from '../src/erp/rules-biz/access.ts';
import type { AccessCtx } from '../src/erp/rules-biz/access.ts';

const OK = { ok: true, why: '' };

// ── GOLDEN CASES ────────────────────────────────────────────────────────────────────────────────────

test('golden 1: HR may change a Pending rate row, never approve one', () => {
  const ctx: AccessCtx = { email: 'meena.s@x.com', rtPerms: { t: { hr: true } }, vendor: null };
  assert.deepEqual(canSave(ctx, 'pt_printerRates/R12', { status: 'Pending', rate: 14 }, { status: 'Pending', rate: 15 }), OK);
  assert.deepEqual(canSave(ctx, 'pt_printerRates/R12', { status: 'Pending', rate: 14 }, { status: 'Approved', rate: 15 }),
    { ok: false, why: 'Only Pending rate rows may be changed by HR.' });
  // a new row (no old record) that is Pending, and a delete of a Pending row, are both allowed
  assert.equal(canSave(ctx, 'pt_printerRates/R13', null, { status: 'Pending' }).ok, true);
  assert.equal(canSave(ctx, 'pt_printerRates/R12', { status: 'Pending' }, null).ok, true);
  // an approved row (or one with no status, which counts as approved) cannot be touched by HR
  assert.equal(canSave(ctx, 'pt_printerRates/R12', { status: 'Approved' }, { status: 'Pending' }).ok, false);
  assert.equal(canSave(ctx, 'pt_printerRates/R12', { rate: 14 }, { status: 'Pending' }).ok, false);
  // a field write below the row is judged on the row after the merge
  assert.equal(canSave(ctx, 'pt_printerRates/R12/rate', { status: 'Pending', rate: 14 }, 15).ok, true);
  assert.equal(canSave(ctx, 'pt_printerRates/R12/status', { status: 'Pending' }, 'Approved').ok, false);
  // the whole list is for admins and rateApprove only
  assert.equal(canSave(ctx, 'pt_printerRates', null, {}).ok, false);
  assert.equal(canSave({ email: 'a@x.com', rtPerms: { r: { rateApprove: true } } }, 'pt_printerRates/R12', { status: 'Pending' }, { status: 'Approved' }).ok, true);
});

test('golden 2: a vendor is limited to its own branch and opens no staff list', () => {
  const ctx: AccessCtx = { email: 'vend@y.com', rtPerms: null, vendor: { code: 'V07' } };
  assert.deepEqual(canSave(ctx, 'pt_vendorOrders/V07/ORD-55', null, { status: 'Sent' }), OK);
  assert.deepEqual(canSave(ctx, 'pt_vendorOrders/V09/ORD-1', null, {}), { ok: false, why: 'This order belongs to another vendor.' });
  assert.deepEqual(canRead(ctx, 'pt_cxOrders'), { ok: false, why: 'Vendors cannot open staff lists.' });
  assert.equal(canSave(ctx, 'pt_cuttingData/x', null, 1).ok, false);
  assert.equal(canRead(ctx, 'pt_vendorChallans/V07').ok, true);
  assert.equal(canRead(ctx, 'pt_rfdStock/V07/a').ok, true);
  assert.equal(canRead(ctx, 'pt_vendorOrders').ok, false);
  assert.equal(canSave(ctx, 'pt_vendorOrders', null, {}).ok, false);
});

test('golden 3: a Shopify-only Replenishment account', () => {
  const pack: AccessCtx = { email: 'pack@x.com', fsPerms: { repl: true, replTabs: ['shop', 'adj'] } };
  assert.equal(canRead(pack, 'replslim/RIDHI').ok, false);
  assert.equal(canRead(pack, 'replshop/RIDHI').ok, true);
  assert.equal(canRead(pack, 'stock/RIDHI').ok, true);
  assert.equal(canSave(pack, 'repl/fnsku', {}, {}).ok, false);
  assert.equal(canRead(pack, 'repl/SP').ok, false);
  const legacy: AccessCtx = { email: 'pack@x.com', fsPerms: { repl: true } };
  assert.equal(canRead(legacy, 'replslim/RIDHI').ok, true);
  assert.equal(canRead(legacy, 'replshop/RIDHI').ok, true);
  assert.equal(canRead(legacy, 'stock/RIDHI').ok, true);
  assert.equal(canSave(legacy, 'repl/fnsku', {}, {}).ok, true);
  assert.equal(canRead(legacy, 'repl/SP').ok, true);
  // an empty replTabs list is the old grant too
  assert.equal(canRead({ email: 'p@x.com', fsPerms: { repl: true, replTabs: [] } }, 'repl/SP').ok, true);
});

test('golden 4: the owner with no perms record', () => {
  const ctx: AccessCtx = { email: OWNER_EMAIL };
  for (const p of ['pt_perms/x', 'pt_payoutFreezes', 'pt_printerRates/R1', 'pt_masters/recipe/a', 'pt_masters/other', 'pt_vendorPin/a,b@c', 'pt_vendorOrders/V1/o',
    'pt_cuttingData/x', 'pt_sync/pt_masterDB/k', 'pt_sync/_reset', 'pt_whatever', 'pt_loginDir/a']) {
    assert.equal(canSave(ctx, p, null, { x: 1 }).ok, true, p);
  }
  for (const p of ['health/RIDHI', 'audit/RIDHI', 'replrows/1', 'packlist/1', 'b2bimg/SKU', 'perms/someone@x.com', 'stock/X']) {
    assert.equal(canSave(ctx, p, {}, {}).ok, true, p);
  }
  assert.deepEqual(canSave(ctx, 'config/api', {}, {}), { ok: false, why: 'Nobody may change this from the app.' });
  assert.equal(canSave(ctx, 'config/accessRoles', {}, {}).ok, true);   // the accessRoles block lets an admin write
  assert.equal(canSave(ctx, 'shopify_cache/a', {}, {}).ok, false);
  assert.equal(canSave(ctx, 'repl/projoverride', {}, {}).ok, true);
  // even the owner writes only his own data-meter key, and nothing sits at a bare grouping node
  assert.equal(canSave(ctx, 'pt_dataMeter/2026-12-01/someone,else@x.com', null, 1).ok, false);
  assert.equal(canSave(ctx, 'pt_dataMeter/2026-12-01/ravi@thefabricrush,com', null, 1).ok, true);
  assert.equal(canSave(ctx, 'pt_sync', null, {}).ok, false);
  // the owner check in Firestore is by the email as typed
  assert.equal(canRead({ email: 'Ravi@thefabricrush.com' }, 'health/RIDHI').ok, false);
  assert.equal(canRead({ email: 'Ravi@thefabricrush.com' }, 'pt_perms').ok, true);
});

test('golden 5: only the first dot becomes a comma', () => {
  assert.deepEqual(emailKeys('A.B.C@x.com'), { em: 'A.B.C@x.com', eml: 'a.b.c@x.com', k: 'a,b.c@x.com', vk: 'A,B.C@x.com' });
  assert.deepEqual(emailKeys('  Ravi.K@x.com '), { em: 'Ravi.K@x.com', eml: 'ravi.k@x.com', k: 'ravi,k@x.com', vk: 'Ravi,K@x.com' });
});

// ── REALTIME DB RULES ──────────────────────────────────────────────────────────────────────────────

test('admin must be the boolean true', () => {
  assert.equal(canSave({ email: 'a@x.com', rtPerms: { admin: 'true' } }, 'pt_perms/x', null, {}).ok, false);
  assert.equal(canSave({ email: 'a@x.com', rtPerms: { admin: true } }, 'pt_perms/x', null, {}).ok, true);
  assert.deepEqual(canSave({ email: 'a@x.com', rtPerms: {} }, 'pt_kaTargets', null, {}), { ok: false, why: 'Only an admin can change this.' });
});

test('tab-gated reads', () => {
  const hr: AccessCtx = { email: 'h@x.com', rtPerms: { t: { hr: true } } };
  assert.equal(canRead(hr, 'pt_advances').ok, true);
  assert.equal(canRead(hr, 'pt_cxOrders').ok, false);
  assert.deepEqual(canRead(hr, 'pt_cxOrders'), { ok: false, why: "Your access has no 'cx' screen." });
  assert.equal(canRead({ email: 'q@x.com', rtPerms: { t: { qc: true } } }, 'pt_qcChecks/a').ok, true);
  assert.equal(canRead({ email: 'q@x.com', rtPerms: { r: { mdbEdit: true } } }, 'pt_skuPriority').ok, true);
  // pt_gdTest is the one flow list without fgacc
  assert.equal(canRead({ email: 'g@x.com', rtPerms: { t: { fgacc: true } } }, 'pt_gdTest').ok, false);
  assert.equal(canRead({ email: 'g@x.com', rtPerms: { t: { fgacc: true } } }, 'pt_flowTest').ok, true);
  // unnamed lists ($other) and the data meter: admin reads only; staff may still write
  assert.equal(canRead(hr, 'pt_brandNew').ok, false);
  assert.equal(canSave(hr, 'pt_brandNew/x', null, 1).ok, true);
  assert.equal(canRead(hr, 'pt_dataMeter').ok, false);
  // a signed-in stranger (no pt_perms) gets nothing
  assert.equal(canSave({ email: 's@x.com' }, 'pt_cuttingData/x', null, 1).ok, false);
  assert.deepEqual(canSave({ email: 's@x.com' }, 'pt_cuttingData/x', null, 1), { ok: false, why: 'Your login has no access record.' });
});

test('right-gated writes', () => {
  const r = (x: string): AccessCtx => ({ email: 'r@x.com', rtPerms: { r: { [x]: true } } });
  assert.equal(canSave(r('accEdit'), 'pt_masters/accessories/a', null, 1).ok, true);
  assert.equal(canSave(r('accEdit'), 'pt_masters/recipe/a', null, 1).ok, false);
  assert.equal(canSave(r('mdbEdit'), 'pt_masters/skuCode', null, 1).ok, true);
  assert.equal(canSave(r('prodEdit'), 'pt_masters/printRule', null, 1).ok, true);
  assert.equal(canSave(r('prodEdit'), 'pt_masters/otherList', null, 1).ok, false);
  assert.equal(canSave(r('prodEdit'), 'pt_masters', null, {}).ok, false);
  assert.equal(canSave(r('prodEdit'), 'pt_masterDB/sku1', null, {}).ok, true);
  assert.equal(canSave(r('vreqApprove'), 'pt_vendorMap/a', null, {}).ok, true);
  assert.equal(canSave(r('empEdit'), 'pt_empList/a', null, {}).ok, true);
  assert.equal(canSave(r('empEdit'), 'pt_rateList/a', null, {}).ok, false);
  // pt_sync/pt_masters: staff, or a right holder even when a vendor record exists
  assert.equal(canSave({ email: 'v@x.com', rtPerms: { r: { accEdit: true } }, vendor: { code: 'V1' } }, 'pt_sync/pt_masters/k', null, 1).ok, true);
  assert.equal(canSave({ email: 'v@x.com', rtPerms: { r: { accEdit: true } }, vendor: { code: 'V1' } }, 'pt_sync/pt_orderBook/k', null, 1).ok, false);
  assert.equal(canSave({ email: 'v@x.com', rtPerms: {} }, 'pt_sync/unknown/k', null, 1).ok, false);
});

test('vendor PIN and own records use the original-case key', () => {
  const v: AccessCtx = { email: 'Ravi.K@x.com', vendor: { code: 'V1' } };
  assert.equal(canSave(v, 'pt_vendorPin/Ravi,K@x.com', null, { pin: 'x', changedAt: 1 }).ok, true);
  assert.equal(canSave(v, 'pt_vendorPin/ravi,k@x.com', null, { pin: 'x', changedAt: 1 }).ok, false);
  assert.deepEqual(canSave(v, 'pt_vendorPin/Ravi,K@x.com', null, { pin: 'x' }), { ok: false, why: 'A PIN record must keep its changedAt field.' });
  assert.equal(canSave(v, 'pt_vendorPin/Ravi,K@x.com/pin', { pin: 'a', changedAt: 1 }, 'b').ok, true);
  assert.equal(canSave(v, 'pt_vendorPin/Ravi,K@x.com', { changedAt: 1 }, null).ok, false);
  assert.equal(canRead(v, 'pt_vendorByEmail/Ravi,K@x.com').ok, true);
  assert.equal(canRead(v, 'pt_vendorByEmail/Other@x.com').ok, false);
  assert.equal(canRead(v, 'pt_vendorByEmail').ok, false);
  // a vendor code must match as text
  assert.equal(canSave({ email: 'n@x.com', vendor: { code: 7 } }, 'pt_vendorOrders/7', null, {}).ok, false);
});

test('data meter key is the lower-case one', () => {
  const s: AccessCtx = { email: 'Ravi.K@x.com', rtPerms: {} };
  assert.equal(canSave(s, 'pt_dataMeter/2026-12-01/ravi,k@x.com', null, 5).ok, true);
  assert.equal(canSave(s, 'pt_dataMeter/2026-12-01/Ravi,K@x.com', null, 5).ok, false);
  assert.equal(canSave(s, 'pt_dataMeter/2026-12-01', null, {}).ok, false);
});

test('rtrWith matches core.rtr_with', () => {
  assert.deepEqual(rtrWith({ a: 1 }, [], { b: 2 }), { b: 2 });
  assert.deepEqual(rtrWith({ a: 1 }, ['b'], 2), { a: 1, b: 2 });
  assert.equal(rtrWith({ a: 1 }, ['a'], null), null);
  assert.deepEqual(rtrWith('x', ['a', 'b'], 1), { a: { b: 1 } });
  assert.equal(rtrWith(null, [], undefined), null);
});

// ── FIRESTORE RULES ────────────────────────────────────────────────────────────────────────────────

test('firestore tabs, perms and config', () => {
  const h: AccessCtx = { email: 'h@x.com', fsPerms: { tabs: ['health'] } };
  assert.equal(canRead(h, 'health/RIDHI').ok, true);
  assert.equal(canSave(h, 'health/RIDHI', {}, {}).ok, true);
  assert.equal(canRead(h, 'config/api').ok, true);
  assert.equal(canSave(h, 'config/api', {}, {}).ok, false);
  assert.equal(canRead(h, 'perms/h@x.com').ok, true);
  assert.equal(canRead(h, 'perms/other@x.com').ok, false);
  assert.equal(canRead({ email: 'v@x.com', fsPerms: { accessView: true } }, 'perms/other@x.com').ok, true);
  assert.equal(canRead({ email: 'v@x.com', fsPerms: { accessView: true } }, 'config/accessRoles').ok, true);
  assert.equal(canRead({ email: 'v@x.com', fsPerms: {} }, 'config/flags').ok, true);
  assert.equal(canRead({ email: 'v@x.com' }, 'config/flags').ok, false);
  assert.equal(canRead({ email: 'w@x.com', fsPerms: { tabs: ['weekly'] } }, 'audit/weekly').ok, true);
  assert.equal(canRead({ email: 'w@x.com', fsPerms: { tabs: ['weekly'] } }, 'audit/RIDHI').ok, false);
  assert.equal(canSave({ email: 'b@x.com', fsPerms: { tabs: ['bsr'] } }, 'bsrweeks/2026-W40', null, { a: 1 }).ok, true);
  // a bsr week is created and updated, never deleted (firestore.rules names the methods; delete has no rule)
  assert.equal(canSave({ email: 'b@x.com', fsPerms: { tabs: ['bsr'] } }, 'bsrweeks/2026-W40', { a: 1 }, { a: 2 }).ok, true);
  assert.equal(canSave({ email: 'b@x.com', fsPerms: { tabs: ['bsr'] } }, 'bsrweeks/2026-W40', { a: 1 }, null).ok, false);
  assert.equal(canSave({ email: 'n@x.com', fsPerms: { tabs: ['shop'] } }, 'bsrweeks/2026-W40', null, { a: 1 }).ok, false);
  assert.deepEqual(canRead(h, 'nothere/doc'), { ok: false, why: 'No rule allows this path.' });
  assert.equal(canRead(h, 'health').ok, false);
  assert.equal(canRead(h, 'health/RIDHI/sub').ok, false);
  assert.equal(canRead({ email: 'h@x.com', fsPerms: { tabs: 'health' } }, 'health/RIDHI').ok, false);
});

test('repl documents, packing, projections, b2b pictures', () => {
  const full: AccessCtx = { email: 'p@x.com', fsPerms: { repl: true, replTabs: ['repl'] } };
  assert.equal(canSave(full, 'repl/projoverride', {}, {}).ok, false);
  assert.equal(canSave({ email: 'p@x.com', fsPerms: { replProj: true } }, 'repl/projoverride', {}, {}).ok, true);
  assert.equal(canRead(full, 'repl/projoverride').ok, true);
  const packer: AccessCtx = { email: 'k@x.com', fsPerms: { fgiEntry: true } };
  assert.equal(canSave(packer, 'repl/packwt', {}, {}).ok, true);
  assert.equal(canSave(packer, 'packlist/S1', {}, {}).ok, true);
  assert.equal(canRead(packer, 'repl/other').ok, false);
  assert.equal(canRead(packer, 'b2bimg/SKU1').ok, true);
  assert.equal(canSave(packer, 'b2bimg/SKU1', {}, {}).ok, false);
  assert.equal(canSave({ email: 's@x.com', fsPerms: { replTabs: ['so'] } }, 'b2bimg/SKU1', {}, {}).ok, true);
  assert.equal(canRead({ email: 'r@x.com', fsPerms: { prod: true } }, 'prod/orders').ok, true);
  assert.equal(canSave({ email: 'r@x.com', fsPerms: { prod: true } }, 'prod/orders', {}, {}).ok, false);
  assert.equal(canSave({ email: 'r@x.com', fsPerms: { prod: true } }, 'prod/notes', {}, {}).ok, true);
});

test('creatorOrders: create, update, delete', () => {
  const s: AccessCtx = { email: 's@x.com', fsPerms: { tabs: ['shop'] } };
  const good = { reference: 'ERP-CC-AB12', source: 'team', status: 'New' };
  assert.equal(canSave(s, 'creatorOrders/ERP-CC-AB12', null, good).ok, true);
  assert.equal(canSave(s, 'creatorOrders/ERP-CC-ab12', null, { ...good, reference: 'ERP-CC-ab12' }).ok, false);
  assert.equal(canSave(s, 'creatorOrders/ERP-CC-AB12', null, { ...good, status: 'Sent' }).ok, false);
  assert.equal(canSave(s, 'creatorOrders/ERP-CC-AB12', good, { ...good, status: 'Sent' }).ok, true);
  assert.equal(canSave(s, 'creatorOrders/ERP-CC-AB12', good, { ...good, source: 'setu' }).ok, false);
  assert.equal(canSave(s, 'creatorOrders/ERP-CC-AB12', good, null).ok, true);
  assert.equal(canSave(s, 'creatorOrders/ERP-CC-AB12', { ...good, amazon: { orderId: '' } }, null).ok, true);
  assert.equal(canSave(s, 'creatorOrders/ERP-CC-AB12', { ...good, amazon: { orderId: '171-1' } }, null).ok, false);
  assert.equal(canRead(s, 'creatorOrders/X').ok, true);
  assert.equal(canRead({ email: 'r@x.com', fsPerms: { repl: true, replTabs: ['shop'] } }, 'creatorOrders/X').ok, true);
  // ERP's SQL mirror has no rule here: it lists the collection empty
  assert.equal(canRead({ ...s, fsVariant: 'erp-sql' }, 'creatorOrders/X').ok, false);
});

test('shopbkt counts the same in firestore.rules and in the ERP SQL mirror (since 12 Dec)', () => {
  const b: AccessCtx = { email: 'b@x.com', fsPerms: { repl: true, replTabs: ['shopbkt'] } };
  for (const v of [undefined, 'firestore', 'erp-sql'] as const) {
    const c: AccessCtx = v ? { ...b, fsVariant: v } : b;
    assert.equal(canRead(c, 'stock/RIDHI').ok, true, String(v));
    assert.equal(canRead(c, 'audit/shoporders').ok, true, String(v));
    assert.equal(canRead(c, 'replslim/RIDHI').ok, false, String(v));                  // shop-data-only: no copy with sales in it
  }
});

// The shopbkt right is exactly the production-bucket scope in core.fs_can (and in the dev branch's firestore.rules): the order notes
// (read and write), the imported orders, the SKU notes (read only) and the Shopify cache / stock reads. Nothing else opens, nothing is written elsewhere.
test('shopbkt in the ERP SQL mirror opens only the production-bucket paths', () => {
  const s: AccessCtx = { email: 'b@x.com', fsPerms: { repl: true, replTabs: ['shopbkt'] }, fsVariant: 'erp-sql' };
  const doc = { a: 1 };
  assert.equal(canSave(s, 'audit/shoporders', doc, doc).ok, true);
  assert.equal(canRead(s, 'shop/imported').ok, true);
  assert.equal(canSave(s, 'shop/imported', doc, doc).ok, false);
  assert.equal(canRead(s, 'shopimp/X').ok, true);
  assert.equal(canSave(s, 'shopimp/X', doc, doc).ok, false);
  assert.equal(canRead(s, 'audit/skumeta').ok, true);
  assert.equal(canSave(s, 'audit/skumeta', doc, doc).ok, false);
  assert.equal(canRead(s, 'shopify_cache/X').ok, true);
  assert.equal(canRead(s, 'stock/RIDHI').ok, true);
  assert.equal(canSave(s, 'stock/RIDHI', doc, doc).ok, false);
  for (const p of ['audit/skuloc', 'audit/costs', 'age/X', 'prod/orders', 'prodorders/X', 'sarows/X']) {
    assert.equal(canRead(s, p).ok, false, p);
    assert.equal(canSave(s, p, doc, doc).ok, false, p);
  }
  // the same account on firestore.rules (shopbkt added 12 Dec): the very same scope, nothing more
  const f: AccessCtx = { ...s, fsVariant: 'firestore' };
  for (const p of ['audit/shoporders', 'shop/imported', 'shopimp/X', 'audit/skumeta', 'shopify_cache/X', 'stock/RIDHI']) assert.equal(canRead(f, p).ok, true, p);
  assert.equal(canSave(f, 'audit/shoporders', doc, doc).ok, true);
  for (const p of ['shop/imported', 'shopimp/X', 'audit/skumeta', 'stock/RIDHI']) assert.equal(canSave(f, p, doc, doc).ok, false, p);
  for (const p of ['audit/skuloc', 'audit/costs', 'age/X', 'prod/orders', 'prodorders/X', 'sarows/X']) assert.equal(canRead(f, p).ok, false, p);
});

// ── BAD INPUT ──────────────────────────────────────────────────────────────────────────────────────

test('bad input is refused safely', () => {
  for (const email of ['', '   ', null, undefined, 42, {}]) {
    assert.deepEqual(canRead({ email } as AccessCtx, 'pt_perms'), { ok: false, why: 'Not signed in.' });
    assert.deepEqual(canSave({ email } as AccessCtx, 'health/x', {}, {}), { ok: false, why: 'Not signed in.' });
  }
  assert.deepEqual(canRead(null as unknown as AccessCtx, 'pt_perms'), { ok: false, why: 'Not signed in.' });
  assert.deepEqual(canRead({ email: OWNER_EMAIL }, 42 as unknown as string), { ok: false, why: 'The path is missing or not valid.' });
  assert.deepEqual(canRead({ email: OWNER_EMAIL }, ''), { ok: false, why: 'No rule allows this path.' });
  assert.deepEqual(canRead({ email: OWNER_EMAIL }, '///'), { ok: false, why: 'No rule allows this path.' });
  assert.equal(canRead({ email: OWNER_EMAIL }, '/pt_perms/').ok, true);
  assert.equal(canRead({ email: OWNER_EMAIL }, 'health//x').ok, false);
  assert.equal(canSave({ email: 'a@x.com', rtPerms: 'junk' }, 'pt_cuttingData/x', null, 1).ok, true);   // a record exists: staff, as the SQL
  assert.equal(canSave({ email: 'a@x.com', rtPerms: { t: 'junk' } }, 'pt_rateList', null, 1).ok, false);
});

test('the table lists every rule', () => {
  const rows = accessTable();
  const rt = rows.filter((r) => r.db === 'realtime');
  const fs = rows.filter((r) => r.db === 'firestore');
  assert.ok(rt.some((r) => r.path === 'pt_printerRates/$id' && r.write.includes('Pending')));
  assert.ok(rt.some((r) => r.path === '$other' && r.read === 'admin'));
  assert.ok(rt.some((r) => r.path === 'pt_sync/_reset'));
  assert.ok(fs.some((r) => r.path === 'creatorOrders/{doc}' && r.note));
  assert.ok(fs.some((r) => r.path === 'repl/projoverride'));
  const lists = new Set(rt.map((r) => r.path.split('/')[0]));
  assert.ok(lists.size >= 77, `only ${lists.size} lists`);
});
