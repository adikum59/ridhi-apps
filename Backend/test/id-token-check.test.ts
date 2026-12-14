import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkVerifiedEmail, explainEmailCheck } from '../src/lib/id-token-check.ts';
import { parseAllowDomains } from '../src/lib/firebase-token.ts';

test('verified email passes and is returned as the token holds it (trimmed, case kept)', () => {
  assert.equal(checkVerifiedEmail({ email: 'Staff@Example.com', email_verified: true }), 'Staff@Example.com');
  assert.equal(checkVerifiedEmail({ email: '  a@x.com  ', email_verified: true }), 'a@x.com');
  assert.deepEqual(explainEmailCheck({ email: 'a@x.com', email_verified: true }), { email: 'a@x.com', reason: 'ok' });
});

test('anything but the boolean true is not verified', () => {
  for (const v of [false, undefined, null, 'true', 'TRUE', 1, 0, {}, [], [true]]) {
    assert.equal(checkVerifiedEmail({ email: 'a@x.com', email_verified: v }), null, JSON.stringify(v));
  }
  assert.equal(checkVerifiedEmail({ email: 'a@x.com' }), null);                       // claim missing
  assert.deepEqual(explainEmailCheck({ email: 'a@x.com', email_verified: false }), { email: null, reason: 'unverified' });
});

test('missing, empty or malformed email is refused even when verified', () => {
  const bad: unknown[] = [undefined, null, '', '   ', 42, true, {}, ['a@x.com'], 'no-at-sign', '@x.com', 'a@', 'a b@x.com', 'a@@x.com', 'a@b@x.com',
    'a@x\n.com', ' ', 'x'.repeat(250) + '@x.com'];
  for (const email of bad) {
    const r = explainEmailCheck({ email, email_verified: true });
    assert.equal(r.email, null, JSON.stringify(email)?.slice(0, 40));
    assert.equal(r.reason, 'no-email');
  }
  assert.equal(checkVerifiedEmail({ email_verified: true }), null);
});

test('not an object is refused and never throws', () => {
  for (const d of [null, undefined, 'a@x.com', 42, true, [], [{ email: 'a@x.com', email_verified: true }], () => 1, Symbol('x')]) {
    assert.equal(checkVerifiedEmail(d), null);
    assert.deepEqual(explainEmailCheck(d), { email: null, reason: 'not-a-token' });
  }
});

test('a decoded token with extra claims and a getter still works', () => {
  const t = { get email(): string { return 'a@x.com'; }, email_verified: true, sub: 'u1', aud: 'p', firebase: { sign_in_provider: 'password' } };
  assert.equal(checkVerifiedEmail(t), 'a@x.com');
});

test('allowDomains: made-up PIN addresses pass unverified, exact domain only', () => {
  const o = { allowDomains: parseAllowDomains('vendors-tfr.app, @PIN.example') };
  assert.equal(checkVerifiedEmail({ email: 'p9876543210@vendors-tfr.app', email_verified: false }, o), 'p9876543210@vendors-tfr.app');
  assert.equal(checkVerifiedEmail({ email: 'p9876543210@vendors-tfr.app' }, o), 'p9876543210@vendors-tfr.app');
  assert.equal(checkVerifiedEmail({ email: 'a@PIN.example', email_verified: false }, o), 'a@PIN.example');
  assert.equal(checkVerifiedEmail({ email: 'a@sub.vendors-tfr.app', email_verified: false }, o), null);           // no sub-domain match
  assert.equal(checkVerifiedEmail({ email: 'a@evilvendors-tfr.app', email_verified: false }, o), null);           // no look-alike match
  assert.equal(checkVerifiedEmail({ email: 'a@gmail.com', email_verified: false }, o), null);
  // the allow-list never rescues a missing email or a non-object
  assert.equal(checkVerifiedEmail({ email: '', email_verified: false }, o), null);
  assert.equal(checkVerifiedEmail(null, o), null);
  // a bad allow-list value is ignored, not trusted
  assert.equal(checkVerifiedEmail({ email: 'a@x.com', email_verified: false }, { allowDomains: 'x.com' as any }), null);
  assert.equal(checkVerifiedEmail({ email: 'a@x.com', email_verified: false }, { allowDomains: [] }), null);
});
