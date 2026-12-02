import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCron } from '../src/lib/pg-queue.ts';

test('timer schedules become exact cron, or are refused', () => {
  assert.equal(toCron('every 30 minutes'), '*/30 * * * *');
  assert.equal(toCron('every 10 minutes'), '*/10 * * * *');
  assert.equal(toCron('every 2 hours'), '0 */2 * * *');
  assert.equal(toCron('*/5 * * * *'), '*/5 * * * *');
  assert.equal(toCron('every 45 minutes'), null);   // no exact cron: never guessed
  assert.equal(toCron('soon'), null);
});
