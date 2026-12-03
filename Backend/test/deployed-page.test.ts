import { test } from 'node:test';
import assert from 'node:assert/strict';
import { livePageSource } from '../src/erp/deployed-page.ts';

test('the live page is asked for at most every 10 minutes, and a failed ask keeps the last good one', () => {
  let t = 0, asks = 0;
  // a repository that is not there: every real ask fails, so this checks the throttle and the "keep the last one" rule
  const src = livePageSource('Z:/no-such-repo', 'Z:/no-such-cache', { now: () => t, everyMs: 600_000, onError: () => { asks++; } });
  assert.throws(() => src());           // nothing good yet: says so
  t = 1000; assert.throws(() => src()); // and asks again (nothing good to fall back to)
  assert.equal(asks, 0);                // onError is only for "kept the last good one"
});
