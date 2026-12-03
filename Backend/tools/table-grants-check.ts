/* Read-only: which tables can the browser roles (anon, authenticated) read or write directly, and is row security on?
 *   node --env-file=.env tools/table-grants-check.ts
 * Prints table names and yes/no only — never any row. */
import { pgFromEnv } from '../src/lib/pg.ts';
import { processEnv } from '../src/lib/env.ts';

const pg = pgFromEnv(processEnv);
if (!pg) { console.log('DATABASE_URL is not set in Backend/.env'); process.exit(1); }
const rows = await pg.query(`
  select n.nspname as schema, c.relname as tbl, c.relrowsecurity as rls,
         (select count(*) from pg_policies p where p.schemaname = n.nspname and p.tablename = c.relname)::int as policies,
         has_table_privilege('anon', c.oid, 'select') as anon_read, has_table_privilege('anon', c.oid, 'insert,update,delete') as anon_write,
         has_table_privilege('authenticated', c.oid, 'select') as auth_read, has_table_privilege('authenticated', c.oid, 'insert,update,delete') as auth_write,
         has_schema_privilege('anon', n.oid, 'usage') as anon_schema, has_schema_privilege('authenticated', n.oid, 'usage') as auth_schema
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r','v','m','p') and n.nspname not in ('pg_catalog','information_schema','extensions','graphql','graphql_public','pgbouncer',
         'realtime','storage','vault','auth','supabase_functions','net','cron','pgsodium','pgsodium_masks','supabase_migrations')
     and (has_table_privilege('anon', c.oid, 'select,insert,update,delete') or has_table_privilege('authenticated', c.oid, 'select,insert,update,delete'))
   order by 1, 2`);
const reachable = rows.filter((r: any) => r.anon_schema || r.auth_schema);
const open = reachable.filter((r: any) => !r.rls || r.policies === 0);
console.log(JSON.stringify({
  tablesWithBrowserGrant: rows.length,
  inSchemasBrowsersCanEnter: reachable.length,
  openWithoutRowRules: open.length,
  open: open.map((r: any) => `${r.schema}.${r.tbl} rls=${r.rls} policies=${r.policies} read=${r.anon_read ? 'anon' : r.auth_read ? 'signed-in' : '-'} write=${r.anon_write ? 'anon' : r.auth_write ? 'signed-in' : '-'}`),
}, null, 1));
await pg.close();
