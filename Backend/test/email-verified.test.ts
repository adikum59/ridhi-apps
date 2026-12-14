import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign, type KeyObject } from 'node:crypto';
import { verifyFirebaseIdToken } from '../src/lib/firebase-token.ts';

const PROJECT = 'proj-x';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const keys = async () => new Map<string, KeyObject>([['k1', publicKey]]);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

function token(claims: Record<string, unknown>): string {
  const now = Math.floor(Date.now() / 1000);
  const h = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
  const p = b64({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: 'u1', iat: now - 10, exp: now + 3600, ...claims });
  const sig = createSign('RSA-SHA256').update(h + '.' + p).sign(privateKey).toString('base64url');
  return `${h}.${p}.${sig}`;
}

test('switch off (default): unverified, missing and verified all behave as before', async () => {
  assert.equal(await verifyFirebaseIdToken(token({ email: 'a@x.com', email_verified: false }), PROJECT, { keys }), 'a@x.com');
  assert.equal(await verifyFirebaseIdToken(token({ email: 'a@x.com' }), PROJECT, { keys }), 'a@x.com');
  assert.equal(await verifyFirebaseIdToken(token({ email: 'a@x.com', email_verified: true }), PROJECT, { keys }), 'a@x.com');
  assert.equal(await verifyFirebaseIdToken(token({ email: 'a@x.com', email_verified: false }), PROJECT, { keys, requireVerified: false }), 'a@x.com');
});

test('switch on: unverified email is refused and reported', async () => {
  const seen: string[] = [];
  const o = { keys, requireVerified: true, onRefusedUnverified: (e: string) => { seen.push(e); } };
  assert.equal(await verifyFirebaseIdToken(token({ email: 'a@x.com', email_verified: false }), PROJECT, o), null);
  assert.deepEqual(seen, ['a@x.com']);
});

test('switch on: a token with no email_verified claim counts as not verified', async () => {
  assert.equal(await verifyFirebaseIdToken(token({ email: 'a@x.com' }), PROJECT, { keys, requireVerified: true }), null);
});

test('switch on: a verified email is let in', async () => {
  assert.equal(await verifyFirebaseIdToken(token({ email: 'a@x.com', email_verified: true }), PROJECT, { keys, requireVerified: true }), 'a@x.com');
});

test('switch on: the owner address is not special-cased', async () => {
  const o = { keys, requireVerified: true };
  assert.equal(await verifyFirebaseIdToken(token({ email: 'ravi@thefabricrush.com', email_verified: false }), PROJECT, o), null);
  assert.equal(await verifyFirebaseIdToken(token({ email: 'ravi@thefabricrush.com', email_verified: true }), PROJECT, o), 'ravi@thefabricrush.com');
});

test('switch on: the allow-domain list does not let an unverified email past', async () => {
  const o = { keys, requireVerified: true, allowDomains: ['x.com'] };
  assert.equal(await verifyFirebaseIdToken(token({ email: 'a@x.com', email_verified: false }), PROJECT, o), null);
});

test('switch on: a throwing logger does not change the answer; bad tokens stay null', async () => {
  const o = { keys, requireVerified: true, onRefusedUnverified: () => { throw new Error('log down'); } };
  assert.equal(await verifyFirebaseIdToken(token({ email: 'a@x.com', email_verified: false }), PROJECT, o), null);
  assert.equal(await verifyFirebaseIdToken('garbage', PROJECT, o), null);
});
