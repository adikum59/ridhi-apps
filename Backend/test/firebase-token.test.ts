import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign, type KeyObject } from 'node:crypto';
import { verifyFirebaseIdToken, parseAllowDomains, emailDomainAllowed } from '../src/lib/firebase-token.ts';

const PROJECT = 'price-research-48ff3';
const NOW = Date.parse('2026-11-26T10:00:00Z');
const sec = Math.floor(NOW / 1000);

const google = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
const keys = async () => new Map<string, KeyObject>([['k1', google.publicKey]]);

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims: object, o: { kid?: string; alg?: string; key?: KeyObject } = {}) {
  const head = b64({ alg: o.alg ?? 'RS256', kid: o.kid ?? 'k1', typ: 'JWT' });
  const body = b64(claims);
  const sig = createSign('RSA-SHA256').update(head + '.' + body).sign(o.key ?? google.privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}
const good = {
  iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: 'uid123', email: 'staff@example.com',
  iat: sec - 60, auth_time: sec - 600, exp: sec + 3000,
};
const check = (t: string) => verifyFirebaseIdToken(t, PROJECT, { now: () => NOW, keys });

test('a good sign-in gives the email', async () => {
  assert.equal(await check(token(good)), 'staff@example.com');
});

test('signed by someone else: not signed in', async () => {
  assert.equal(await check(token(good, { key: stranger.privateKey })), null);
});

test('changed after signing (a different email): not signed in', async () => {
  const [h, , s] = token(good).split('.');
  assert.equal(await check(`${h}.${b64({ ...good, email: 'boss@example.com' })}.${s}`), null);
});

test('expired, from the future, another project, no user: not signed in', async () => {
  assert.equal(await check(token({ ...good, exp: sec - 1 })), null);
  assert.equal(await check(token({ ...good, iat: sec + 3600 })), null);
  assert.equal(await check(token({ ...good, aud: 'some-other-app' })), null);
  assert.equal(await check(token({ ...good, iss: 'https://securetoken.google.com/some-other-app' })), null);
  assert.equal(await check(token({ ...good, sub: '' })), null);
});

test('an unknown key id, a weak algorithm, or rubbish: not signed in, never an error', async () => {
  assert.equal(await check(token(good, { kid: 'k9' })), null);
  assert.equal(await check(token(good, { alg: 'HS256' })), null);
  assert.equal(await check('not-a-token'), null);
  assert.equal(await check(''), null);
  assert.equal(await check('a.b.c'), null);
});

test('email_verified: verified passes; unverified logs (default) or is refused; allowed domains pass unlogged', async () => {
  const seen: any[] = [];
  const opts = (o: object) => ({ now: () => NOW, keys, onUnverified: (e: string, i: object) => { seen.push([e, i]); }, ...o });
  assert.equal(await verifyFirebaseIdToken(token({ ...good, email_verified: true }), PROJECT, opts({ unverified: 'refuse' })), 'staff@example.com');
  assert.equal(seen.length, 0);
  assert.equal(await verifyFirebaseIdToken(token(good), PROJECT, opts({})), 'staff@example.com');
  assert.deepEqual(seen.pop(), ['staff@example.com', { mode: 'log', wouldRefuse: true }]);
  assert.equal(await verifyFirebaseIdToken(token(good), PROJECT, opts({ unverified: 'refuse' })), null);
  assert.deepEqual(seen.pop(), ['staff@example.com', { mode: 'refuse', wouldRefuse: true }]);
  const pin = { ...good, email: '1234@TheFabricRush.com' };
  assert.equal(await verifyFirebaseIdToken(token(pin), PROJECT, opts({ unverified: 'refuse', allowDomains: parseAllowDomains(' @thefabricrush.com, vendors-tfr.app') })), '1234@TheFabricRush.com');
  assert.equal(seen.length, 0);
});

test('allow-list matches the exact domain only', () => {
  assert.deepEqual(parseAllowDomains('a.com, @B.com ,,'), ['a.com', 'b.com']);
  assert.deepEqual(parseAllowDomains(undefined), []);
  assert.equal(emailDomainAllowed('x@a.com', ['a.com']), true);
  assert.equal(emailDomainAllowed('x@evil-a.com', ['a.com']), false);
  assert.equal(emailDomainAllowed('x@sub.a.com', ['a.com']), false);
  assert.equal(emailDomainAllowed('x@a.com', []), false);
});

test('a sign-in with no email: not usable here', async () => {
  const { email: _e, ...noEmail } = good;
  assert.equal(await check(token(noEmail)), null);
});
