/* Read-only proof for the security fix "signed-in role in each transaction":  node --env-file=.env tools/role-check.ts <email>
 * Opens ONE transaction as that person (exactly as an action does), reads who the database thinks we are and one list,
 * then throws on purpose so the transaction is rolled back: nothing can be saved. Prints yes/no facts only. */
import { pgFromEnv } from '../src/lib/pg.ts';
import { processEnv } from '../src/lib/env.ts';

const email = String(process.argv[2] || '');
const pg = pgFromEnv(processEnv);
if (!pg) { console.log('DATABASE_URL is not set in Backend/.env'); process.exit(1); }
let facts: object = {};
try {
  await pg.tx(async sql => {
    const who = (await sql.query(`select current_user as role, core.me_email() as email`))[0];
    const list = (await sql.query(`select core.rt_get('pt_masters/greigeRfd', null, null, null) as v`))[0]?.v;
    // the raw save inbox: row security is on with no rule, so the signed-in role must see 0 rows (the owner would see all)
    let ownerOnly = 'refused (good)';
    try { const n = Number((await sql.query(`select count(*)::int as n from core.sync_inbox`))[0]?.n); ownerOnly = n === 0 ? 'sees 0 rows (good: row rules apply)' : `SEES ${n} ROWS (row rules not applied)`; }
    catch { /* refused: good */ }
    facts = { roleInTransaction: who.role, databaseSeesEmail: who.email, readAList: list && typeof list === 'object' ? Object.keys(list).length + ' items' : String(list), ownerOnlyTable: ownerOnly };
    throw new Error('rollback on purpose');
  }, email);
} catch (e) { if ((e as Error).message !== 'rollback on purpose') facts = { error: String((e as Error).message).slice(0, 200) }; }
console.log(JSON.stringify(facts));
await pg.close();
