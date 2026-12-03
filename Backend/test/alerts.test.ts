import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeAlerter, isHealthy, DEDUP_MS, DB_STALE_MS } from '../src/lib/alerts.ts';

const envOf = (m: Record<string, string>) => (k: string) => m[k];
const withTg = envOf({ TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '42' });

test('sends to Telegram when settings are present', async () => {
  const calls: { url: string; body: any }[] = [];
  const send = makeAlerter({ env: withTg, log: () => {}, fetch: async (url, init) => { calls.push({ url, body: JSON.parse(String(init.body)) }); return { ok: true, status: 200 }; } });
  assert.equal(await send('db down'), 'sent');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.telegram.org/bottok/sendMessage');
  assert.deepEqual(calls[0].body, { chat_id: '42', text: 'db down' });
});

test('only logs without settings', async () => {
  let fetched = 0; const logs: object[] = [];
  const send = makeAlerter({ env: envOf({}), log: l => logs.push(l), fetch: async () => { fetched++; return { ok: true, status: 200 }; } });
  assert.equal(await send('x'), 'logged');
  assert.equal(fetched, 0);
  assert.equal(logs.length, 1);
});

test('de-duplicates the same text within 30 minutes', async () => {
  let t = 1_000_000, fetched = 0;
  const send = makeAlerter({ env: withTg, log: () => {}, now: () => t, fetch: async () => { fetched++; return { ok: true, status: 200 }; } });
  assert.equal(await send('a'), 'sent');
  assert.equal(await send('a'), 'duplicate');
  assert.equal(await send('b'), 'sent');
  t += DEDUP_MS;
  assert.equal(await send('a'), 'sent');
  assert.equal(fetched, 3);
});

test('never throws on a failing fetch', async () => {
  const send = makeAlerter({ env: withTg, log: () => {}, fetch: async () => { throw new Error('network'); } });
  assert.equal(await send('z'), 'error');
  const send2 = makeAlerter({ env: withTg, log: () => {}, fetch: async () => ({ ok: false, status: 500 }) });
  assert.equal(await send2('z'), 'error');
});

test('isHealthy', () => {
  const now = 10_000_000;
  assert.equal(isHealthy({ dbConfigured: true, lastOk: true, lastOkAt: now - 1000, now }), true);
  assert.equal(isHealthy({ dbConfigured: true, lastOk: false, lastOkAt: now - 1000, now }), false);
  assert.equal(isHealthy({ dbConfigured: true, lastOk: true, lastOkAt: now - DB_STALE_MS - 1, now }), false);
  assert.equal(isHealthy({ dbConfigured: true, lastOk: true, lastOkAt: null, now }), false);
  assert.equal(isHealthy({ dbConfigured: false, lastOk: false, lastOkAt: null, now }), true);
});
