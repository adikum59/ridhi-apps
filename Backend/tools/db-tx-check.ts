/* Proves the all-or-nothing save on the real database, leaving nothing behind.
 * A transaction writes a throw-away counter row, then fails on purpose; afterwards the row must not exist.
 * Run: node --env-file=.env tools/db-tx-check.ts */
import { pgFromEnv } from '../src/lib/pg.ts';

const db = pgFromEnv(k => process.env[k] || '');
if (!db) { console.log('DATABASE_URL is not set'); process.exit(1); }
const KIND = 'txcheck-' + Date.now();
let insideSaw = 0;
try {
  await db.tx(async sql => {
    await sql.query(`insert into erp.counters (kind, period, last_no, updated_by) values ($1, '', 1, 'tx-check')`, [KIND]);
    insideSaw = (await sql.query(`select count(*)::int n from erp.counters where kind = $1`, [KIND]))[0].n;
    throw new Error('stop on purpose');
  });
} catch (e: any) { if (e.message !== 'stop on purpose') throw e; }
const after = (await db.query(`select count(*)::int n from erp.counters where kind = $1`, [KIND]))[0].n;
console.log(JSON.stringify({ rowSeenInsideTransaction: insideSaw, rowLeftAfterFailure: after }));
console.log(insideSaw === 1 && after === 0 ? 'PASS: a failed save leaves nothing behind' : 'FAIL');
await db.close();
