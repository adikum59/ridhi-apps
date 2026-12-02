/* Does the database see the signed-in person through the direct link? READ ONLY, and the transaction is undone at the end.
 *   node --env-file=.env tools/as-person-check.ts it@ridhihome.com */
import { pgFromEnv } from '../src/lib/pg.ts';

const email = process.argv[2] || '';
const db = pgFromEnv(k => process.env[k] || '');
if (!db || !email) { console.log('usage: node --env-file=.env tools/as-person-check.ts <email>'); process.exit(1); }
let seen: any = null;
try {
  await db.tx(async sql => {
    seen = (await sql.query(`select core.me_email() as me, core.rt_get('pt_flowChallans/RFD-000000-000', null, null, null) is null as can_read`))[0];
    throw new Error('undo on purpose');
  }, email);
} catch (e: any) { if (e.message !== 'undo on purpose') { console.log('FAILED:', e.message); process.exit(1); } }
console.log(JSON.stringify({ asked: email, databaseSees: seen?.me, readWorks: seen?.can_read }));
console.log(seen?.me === email.toLowerCase() ? 'PASS: the database sees this person (nothing was saved)' : 'FAIL');
await db.close();
