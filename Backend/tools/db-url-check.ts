/* Shows how DATABASE_URL is read and tries the login on each Supabase pooler address, WITHOUT printing the password.
 * Run: node --env-file=.env tools/db-url-check.ts */
import pg from 'pg';
const raw = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '';
if (!raw) { console.log('DATABASE_URL is empty'); process.exit(1); }
const u = new URL(raw);
const pw = decodeURIComponent(u.password);
console.log(JSON.stringify({ user: decodeURIComponent(u.username), host: u.hostname, port: u.port, passwordLength: pw.length }));
for (const host of [u.hostname, 'aws-1-ap-south-1.pooler.supabase.com', 'aws-0-ap-south-1.pooler.supabase.com']) {
  const t = new URL(raw); t.hostname = host;
  const c = new pg.Client({ connectionString: t.toString(), ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 8000 });
  try { await c.connect(); await c.query('select 1'); console.log(host + ' -> LOGIN OK'); await c.end(); break; }
  catch (e: any) { console.log(host + ' -> ' + String(e?.message || e).slice(0, 100)); await c.end().catch(() => {}); }
}
