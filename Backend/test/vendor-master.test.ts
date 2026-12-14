import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vendorMaster, checkVm, vpPhone, vpEmailKey, vmValid, vmReal, VM_NO_ADMIN, VM_NO_GRANT } from '../src/erp/actions/vendor-master.ts';
import { fakeTxDb } from './fake-tx-db.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const START = () => ({
  'pt_masters/vendor/r0': { code: 'VND001', desc: 'A R Textile', category: 'Printer', email: '', phone: '98765 43210', active: true, address: 'keep me' },
  'pt_masters/vendor/r1': { code: 'VND002', desc: 'Friends Filling', category: 'Filling', email: 'ff@x.com', phone: '', active: true },
  'pt_vendorMap/VND001': { email: 'p9876543210@vendors-tfr.app', phone: '9876543210', name: 'A R Textile' },
  'pt_loginDir/9876543210': { email: 'p9876543210@vendors-tfr.app', name: 'A R Textile', updatedAt: 'old' },
  'pt_vendorByEmail/p9876543210@vendors-tfr,app': { code: 'VND001', name: 'A R Textile', phone: '9876543210' },
  'pt_vendorByEmail/boss@x,com': { code: 'VND009', name: 'Other', phone: '' },
});
const granted: string[] = [];
const deps = (db: any, perms: any = { admin: true }, o: any = {}) => ({
  tx: db.tx, now: () => NOW,
  // the signed-in person gets `perms`; a vendor's own login address has no rights of its own unless the test says so (like the page's perms/<email> read)
  perms: async (e: string) => (o.targets && e in o.targets ? o.targets[e] : /^(ff|boss)@|@vendors-tfr\.app$/.test(e) ? null : perms),
  grantPortalOnly: o.noGrant ? undefined : async (e: string) => { granted.push(e); },
});
const X = (op: string, o: any = {}) => ({ requestId: 'req-12345678', op: op as any, ...o });

test('helpers: phone is the last ten digits, email key swaps dots, real vs invented address', () => {
  assert.equal(vpPhone('+91 98765-43210'), '9876543210');
  assert.equal(vpEmailKey(' A.B@x.COM '), 'a,b@x,com');
  assert.ok(vmValid('a@b.co')); assert.ok(!vmValid('a@b'));
  assert.ok(vmReal('a@b.co')); assert.ok(!vmReal('p9876543210@vendors-tfr.app'));
});

test('input words', () => {
  assert.match(checkVm({ requestId: 'x', op: 'save' }), /no id/);
  assert.match(checkVm(X('zap')), /save the list/);
  assert.match(checkVm(X('save')), /no rows/);
  assert.match(checkVm(X('save', { rows: [{ name: 'x' }] })), /no valid key/);
  assert.match(checkVm(X('save', { rows: [{ key: 'r0' }, { key: 'r0' }] })), /came twice/);
  assert.match(checkVm(X('link')), /Which vendor/);
  assert.equal(checkVm(X('save', { rows: [{ key: 'r0' }] })), '');
});

test('rights: only an admin, never a vendor; the PIN marker is for any signed-in person', async () => {
  const db = fakeTxDb(START());
  for (const p of [null, {}, { vendor: true, admin: true }, { vendor: true }])
    await assert.rejects(vendorMaster('m@x.com', X('save', { rows: [{ key: 'r0', name: 'New' }] }), deps(db, p)), new RegExp(VM_NO_ADMIN.slice(0, 25)));
  await assert.rejects(vendorMaster('m@x.com', X('add', { code: 'V1', name: 'n', phone: '9999988888' }), deps(db, {})), /Only an admin/);
  assert.equal(db.writes(), 0);
  const r = await vendorMaster('v@x.com', X('pin'), deps(db, { vendor: true }));
  assert.equal(r.ok, true);
  assert.equal(db.store['pt_vendorPin/v@x,com'].changedAt, '2026-12-09T06:00:00.000Z');
  await assert.rejects(vendorMaster('v@x.com', X('pin'), deps(db, null)), /Only an admin/);
});

test('save: a rename follows the vendor\'s own login rows, fields on their own paths, stamps, repeat writes nothing', async () => {
  const db = fakeTxDb(START());
  const r = await vendorMaster('A@x.com', X('save', { rows: [{ key: 'r0', name: ' A R Textile Printers ', category: 'Printer', email: '', phone: '9876543210' }, { key: 'r1' }] }), deps(db));
  assert.equal(r.touched, 1);
  assert.equal(db.store['pt_masters/vendor/r0/desc'], 'A R Textile Printers');
  assert.equal(db.store['pt_vendorMap/VND001/name'], 'A R Textile Printers');
  assert.equal(db.store['pt_loginDir/9876543210/name'], 'A R Textile Printers');
  assert.equal(db.store['pt_vendorByEmail/p9876543210@vendors-tfr,app/name'], 'A R Textile Printers');
  assert.equal(db.store['pt_masters/vendor/r0/modifiedBy'], 'a@x.com');
  assert.equal(db.store['pt_masters/vendor/r0/phone'], undefined);            // phone is the same ten digits: not rewritten
  assert.equal(db.store['pt_masters/vendor/r0'].address, 'keep me');           // the rest of the row is never overwritten
  assert.equal(db.store['pt_masters/vendor/r1/modifiedAt'], undefined);
  const w = db.writes();
  const again = await vendorMaster('A@x.com', X('save', { rows: [{ key: 'r0', name: 'A R Textile Printers' }] }), deps(db));
  assert.equal(again.touched, 0); assert.equal(again.message, 'Nothing was changed.'); assert.equal(db.writes(), w);
});

test('save: a login row left by a different firm is not renamed', async () => {
  const s = START(); s['pt_vendorMap/VND001'].phone = '1112223334';
  const db = fakeTxDb(s);
  await vendorMaster('a@x.com', X('save', { rows: [{ key: 'r0', name: 'New Name' }] }), deps(db));
  assert.equal(db.store['pt_masters/vendor/r0/desc'], 'New Name');
  assert.equal(db.store['pt_vendorMap/VND001/name'], undefined);               // no leaf write: the row itself is untouched
  assert.equal(db.store['pt_vendorMap/VND001'].name, 'A R Textile');
  assert.equal(db.store['pt_loginDir/9876543210'].name, 'A R Textile');
  assert.equal(db.store['pt_vendorByEmail/p9876543210@vendors-tfr,app'].name, 'A R Textile');
});

test('save: email, phone and kind change; the page\'s refusals; all or nothing', async () => {
  const db = fakeTxDb(START());
  await vendorMaster('a@x.com', X('save', { rows: [{ key: 'r1', email: ' FF@Own.COM ', phone: '+91 91234 56789', category: 'Fabricator' }] }), deps(db));
  assert.equal(db.store['pt_masters/vendor/r1/email'], 'ff@own.com');
  assert.equal(db.store['pt_masters/vendor/r1/phone'], '9123456789');
  assert.equal(db.store['pt_masters/vendor/r1/category'], 'Fabricator');
  const w = db.writes();
  await assert.rejects(vendorMaster('a@x.com', X('save', { rows: [{ key: 'r0', name: 'Good' }, { key: 'r1', name: '  ' }] }), deps(db)), /VND002: a vendor needs a name/);
  await assert.rejects(vendorMaster('a@x.com', X('save', { rows: [{ key: 'r0', name: 'Good', email: 'nope' }] }), deps(db)), /"nope" is not an email address/);
  await assert.rejects(vendorMaster('a@x.com', X('save', { rows: [{ key: 'r0', phone: '12345' }] }), deps(db)), /not a ten-digit cellphone/);
  await assert.rejects(vendorMaster('a@x.com', X('save', { rows: [{ key: 'r0', category: 'Wizard' }] }), deps(db)), /what kind of firm/);
  await assert.rejects(vendorMaster('a@x.com', X('save', { rows: [{ key: 'zz', name: 'n' }] }), deps(db)), /not in the vendor master any more/);
  assert.equal(db.writes(), w); assert.equal(db.store['pt_masters/vendor/r0/desc'], undefined);
  // a cleared phone is allowed; many mistakes are summarised
  await vendorMaster('a@x.com', X('save', { rows: [{ key: 'r0', phone: '' }] }), deps(db));
  assert.equal(db.store['pt_masters/vendor/r0/phone'], '');
});

test('add: the page\'s checks in order, next key, repeat, duplicate', async () => {
  const db = fakeTxDb(START());
  const add = (o: any) => vendorMaster('a@x.com', X('add', o), deps(db));
  await assert.rejects(add({}), /Give the printer a code/);
  await assert.rejects(add({ code: 'a b' }), /letters, digits/);
  await assert.rejects(add({ code: 'vnd001', name: 'x' }), /already in the vendor master/);
  await assert.rejects(add({ code: 'VND003' }), /Give the printer a name/);
  await assert.rejects(add({ code: 'VND003', name: 'N', email: 'bad' }), /not an email address/);
  await assert.rejects(add({ code: 'VND003', name: 'N', phone: '123' }), /ten digits/);
  await assert.rejects(add({ code: 'VND003', name: 'N' }), /needs a cellphone or an email/);
  await assert.rejects(add({ code: 'VND003', name: 'N', phone: '9999988888', category: 'Wizard' }), /what kind of firm/);
  assert.equal(db.writes(), 0);
  const r = await add({ code: 'vnd003', name: ' New Fill ', category: 'Filling' });          // a filling firm may have neither
  assert.equal(r.key, 'r2'); assert.equal(r.code, 'VND003');
  const row = db.store['pt_masters/vendor/r2'];
  assert.equal(row.name, 'New Fill'); assert.equal(row.active, true); assert.equal(row.createdBy, 'a@x.com'); assert.equal(row.gstin, '');
  const w = db.writes();
  const again = await add({ code: 'VND003', name: 'New Fill', category: 'Filling' });
  assert.equal(again.repeat, true); assert.equal(db.writes(), w);
  await assert.rejects(add({ code: 'VND003', name: 'Someone else', category: 'Filling' }), /already in the vendor master/);
});

test('add: a key that is not r<number> gets a key from the request, not a guess', async () => {
  const s: any = START(); s['pt_masters/vendor/odd'] = { code: 'VND050', desc: 'Odd' };
  const db = fakeTxDb(s);
  const r = await vendorMaster('a@x.com', X('add', { code: 'N1', name: 'N', phone: '9999988888' }), deps(db));
  assert.match(r.key, /^v_/); assert.ok(db.store['pt_masters/vendor/' + r.key]);
});

test('link: needs the confirm, the grant, a real own email; never an admin or another vendor\'s address', async () => {
  const db = fakeTxDb(START());
  await assert.rejects(vendorMaster('a@x.com', X('link', { code: 'VND999', confirmed: true }), deps(db)), /not in the vendor master/);
  await assert.rejects(vendorMaster('a@x.com', X('link', { code: 'VND001', confirmed: true }), deps(db)), /no email address of their own/);
  await assert.rejects(vendorMaster('a@x.com', X('link', { code: 'VND002' }), deps(db)), /confirm/);
  await assert.rejects(vendorMaster('a@x.com', X('link', { code: 'VND002', confirmed: true }), deps(db, { admin: true }, { noGrant: true })), new RegExp(VM_NO_GRANT.slice(0, 30)));
  await assert.rejects(vendorMaster('a@x.com', X('link', { code: 'VND002', confirmed: true }), deps(db, { admin: true }, { targets: { 'ff@x.com': { admin: true } } })), /admin account/);
  assert.equal(db.writes(), 0);
  // an address that already belongs to another vendor
  const s: any = START(); s['pt_masters/vendor/r1'].email = 'boss@x.com';
  await assert.rejects(vendorMaster('a@x.com', X('link', { code: 'VND002', confirmed: true }), deps(fakeTxDb(s))), /already belongs to vendor VND009/);
  granted.length = 0;
  const r = await vendorMaster('a@x.com', X('link', { code: 'VND002', confirmed: true }), deps(db));
  assert.equal(r.login, 'ff@x.com'); assert.deepEqual(granted, ['ff@x.com']);
  assert.deepEqual(db.store['pt_vendorByEmail/ff@x,com'], { code: 'VND002', name: 'Friends Filling', phone: '' });
  assert.deepEqual(db.store['pt_vendorMap/VND002'], { email: 'ff@x.com', phone: '', name: 'Friends Filling' });
  assert.equal(db.store['pt_loginDir/'], undefined);                 // no cellphone: no directory row
  const w = db.writes();
  const again = await vendorMaster('a@x.com', X('link', { code: 'VND002', confirmed: true }), deps(db));
  assert.equal(again.repeat, true); assert.equal(db.writes(), w); assert.equal(granted.length, 1);
});

test('grant: the account must exist first; built on the cellphone; no PIN anywhere; another login\'s phone row is not overwritten', async () => {
  const s: any = START(); delete s['pt_vendorMap/VND001']; delete s['pt_loginDir/9876543210']; delete s['pt_vendorByEmail/p9876543210@vendors-tfr,app'];
  const db = fakeTxDb(s);
  await assert.rejects(vendorMaster('a@x.com', X('grant', { code: 'VND002', accountReady: true }), deps(db)), /neither a ten-digit cellphone/);
  await assert.rejects(vendorMaster('a@x.com', X('grant', { code: 'VND001' }), deps(db)), /account has not been made yet/);
  granted.length = 0;
  const r = await vendorMaster('a@x.com', X('grant', { code: 'VND001', accountReady: true, pin: '482913' } as any), deps(db));
  assert.equal(r.login, 'p9876543210@vendors-tfr.app'); assert.deepEqual(granted, ['p9876543210@vendors-tfr.app']);
  assert.deepEqual(db.store['pt_vendorMap/VND001'], { email: 'p9876543210@vendors-tfr.app', phone: '9876543210', name: 'A R Textile' });
  assert.equal(db.store['pt_loginDir/9876543210'].email, 'p9876543210@vendors-tfr.app');
  assert.equal(db.store['pt_vendorByEmail/p9876543210@vendors-tfr,app'].code, 'VND001');
  assert.ok(!JSON.stringify([r, db.store]).includes('482913'));        // a PIN is never kept or answered
  const again = await vendorMaster('a@x.com', X('grant', { code: 'VND001', accountReady: true }), deps(db));
  assert.equal(again.repeat, true);
  // a staff member's directory row on the same cellphone stays
  const s2: any = START(); delete s2['pt_vendorMap/VND001']; s2['pt_loginDir/9876543210'] = { email: 'p9876543210@thefabricrush.com', name: 'Staff' };
  const db2 = fakeTxDb(s2);
  await assert.rejects(vendorMaster('a@x.com', X('grant', { code: 'VND001', accountReady: true }), deps(db2)), /already belongs to a different login/);
  assert.equal(db2.writes(), 0);
});

test('pin marker: only the signed-in person\'s own key, written once', async () => {
  const db = fakeTxDb(START());
  const r = await vendorMaster('V.One@x.com', X('pin', { email: 'someone@else.com' } as any), deps(db, { vendor: true }));
  assert.equal(r.repeat, false);
  assert.deepEqual(Object.keys(db.store).filter(k => k.startsWith('pt_vendorPin')), ['pt_vendorPin/v,one@x,com']);
  const w = db.writes();
  assert.equal((await vendorMaster('V.One@x.com', X('pin'), deps(db, { vendor: true }))).repeat, true);
  assert.equal(db.writes(), w);
});
