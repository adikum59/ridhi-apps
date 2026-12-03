import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedOrigin, RateLimiter, callerAddress, publicError } from '../src/lib/guard.ts';

test('CORS: only the ERP sites may read answers in a browser', () => {
  for (const ok of ['https://fabricrush-replenish.web.app', 'https://fabricrush-replenish--erp-speed-bgmsdie1.web.app',
    'https://price-research-48ff3.web.app', 'https://price-research-48ff3.firebaseapp.com', 'https://ravikumar7357.github.io',
    'http://localhost:8080', 'http://127.0.0.1:5500']) assert.equal(allowedOrigin(ok), ok);
  for (const bad of ['https://evil.example', 'https://fabricrush-replenish.web.app.evil.com', 'http://fabricrush-replenish.web.app',
    'https://someone.github.io', 'https://ravikumar7357.github.io.evil.com', '', undefined]) assert.equal(allowedOrigin(bad as any), '');
  assert.equal(allowedOrigin('https://erp.example.in', 'https://erp.example.in, https://other.in'), 'https://erp.example.in');   // the ERP_ORIGINS setting
});

test('speed limit: N a minute per key, then refused until the minute is over; 0 = off', () => {
  const r = new RateLimiter(3), t = 1_000_000;
  assert.deepEqual([r.take('a', t), r.take('a', t), r.take('a', t), r.take('a', t)], [true, true, true, false]);
  assert.equal(r.take('b', t), true);                     // another caller has its own count
  assert.equal(r.take('a', t + 60_000), true);            // a new minute
  const off = new RateLimiter(0);
  for (let i = 0; i < 100; i++) assert.equal(off.take('x', t), true);
});

test('the caller\'s address: the forwarded one only when our own front door (a local address) sent it', () => {
  assert.equal(callerAddress('172.18.0.2', '203.0.113.9, 10.0.0.1'), '203.0.113.9');
  assert.equal(callerAddress('127.0.0.1', '198.51.100.4'), '198.51.100.4');
  assert.equal(callerAddress('198.51.100.7', '1.2.3.4'), '198.51.100.7');   // a stranger cannot pretend to be someone else
  assert.equal(callerAddress('10.1.1.1', undefined), '10.1.1.1');
});

test('errors: an action\'s own sentence is shown; a database message is hidden behind a reference', () => {
  assert.equal(publicError('Challan RFD-202611-001 was not found — press Refresh.').error, 'Challan RFD-202611-001 was not found — press Refresh.');
  assert.equal(publicError('Approving a sales order needs permission. Ask an admin.').internal, false);
  const db = publicError('rt_save: permission denied — a@x.com may not change pt_salesOrders/1 (the same rule as Firebase)');
  assert.match(db.error, /^You are not allowed to do this\. Ref [0-9A-F]{6}$/);
  assert.doesNotMatch(db.error, /pt_salesOrders|rt_save/);
  for (const m of ['relation "core.sync_inbox" does not exist', 'duplicate key value violates unique constraint "x_pkey"', 'fetch failed', 'The operation was aborted due to timeout']) {
    const p = publicError(m);
    assert.equal(p.internal, true, m);
    assert.ok(p.error.includes(p.ref));
  }
});
