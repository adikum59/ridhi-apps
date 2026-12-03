/* A direct Postgres connection to Supabase (through its pooler), so one business action can save in ONE transaction:
 * everything is written, or nothing is. The REST client in db.ts stays for the routes that already use it.
 *
 * Setting: DATABASE_URL (or SUPABASE_DB_URL) = the "Transaction pooler" string from Supabase -> Connect.
 * It holds the database password, so it lives in Backend/.env (never committed) or the server's environment. */

import pg from 'pg';

export interface Sql {
  query<T = any>(text: string, params?: unknown[]): Promise<T[]>;
}

export class PgDb {
  pool: pg.Pool;
  /** the Firebase project whose sign-ins the database accepts (core.me_email checks iss/aud) */
  firebaseProject: string;
  constructor(url: string, max = 5, firebaseProject = 'price-research-48ff3') {
    this.firebaseProject = firebaseProject;
    // Supabase's pooler uses a certificate Node does not know; the link is still encrypted. (Pinning Supabase's CA is on
    // the review list; it needs the CA file on the droplet first.)
    this.pool = new pg.Pool({ connectionString: url, max, ssl: { rejectUnauthorized: false }, idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000 });   // a database that does not answer: give up in 10 s, never hang a request
    this.pool.on('error', () => { /* a dropped idle connection: the pool makes a new one */ });
  }

  async query<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
    return (await this.pool.query(text, params)).rows as T[];
  }

  /** Run `work` inside one transaction. Any error rolls everything back and is thrown again.
   *  `asEmail` makes the database see the signed-in person (core.me_email()), as the browser path does — the same claims a
   *  Firebase sign-in carries, so every rights check and the "who saved" name work exactly as from the page.
   *  ONLY pass an email the server has just checked from that person's Firebase sign-in token (erp/door.ts does). */
  async tx<T>(work: (sql: Sql) => Promise<T>, asEmail?: string): Promise<T> {
    if (asEmail !== undefined && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(asEmail)) throw new Error('pg.tx: not an email');
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('statement_timeout', '60000', true)`);   // one action never holds the database longer
      if (asEmail) {
        await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({
          email: asEmail.toLowerCase(), role: 'authenticated',
          iss: 'https://securetoken.google.com/' + this.firebaseProject, aud: this.firebaseProject,
        })]);
        await c.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
        // 3 Dec (security review): the link logs in as the database owner, which skips row rules. For the rest of this
        // transaction it is the ordinary signed-in role, so the database applies EVERY rule it applies to a page — the
        // server can never do more than the person may. (Only for this transaction: "local" ends with commit/rollback.)
        await c.query('set local role authenticated');
      }
      const out = await work({ query: async (t, p = []) => (await c.query(t, p)).rows });
      await c.query('commit');
      return out;
    } catch (e) {
      await c.query('rollback').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  /** For /health: can we reach the database, and how fast. */
  async ping(): Promise<{ ok: boolean; ms: number; error?: string }> {
    const t0 = Date.now();
    try { await this.pool.query('select 1'); return { ok: true, ms: Date.now() - t0 }; }
    catch (e: any) { return { ok: false, ms: Date.now() - t0, error: String(e?.message || e).slice(0, 120) }; }
  }

  close(): Promise<void> { return this.pool.end(); }
}

export function pgFromEnv(env: (k: string) => string): PgDb | null {
  const url = env('DATABASE_URL') || env('SUPABASE_DB_URL');
  return url ? new PgDb(url) : null;
}
