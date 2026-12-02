/* THE REGISTERS, KEPT IN MEMORY AND TOPPED UP WITH WHAT CHANGED (30 Nov). The first read takes every list whole (~37 MB);
 * after that each run asks the database's own change feed (core.rt_changes, the same one ERP pages use) for the records saved
 * since the last read, and patches them in. A list the feed cannot describe (a whole-list save, or very many changes) is
 * read whole again. READ ONLY: this never writes. */

import type { PgDb } from '../lib/pg.ts';

type Obj = Record<string, any>;

/** Put one changed record into a list: key "id" or "day/id" (null = gone). */
export function patchRecord(list: Obj, key: string, value: unknown): void {
  const parts = key.split('/').filter(Boolean);
  let n: Obj = list;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!n[parts[i]] || typeof n[parts[i]] !== 'object') n[parts[i]] = {};
    n = n[parts[i]];
  }
  const last = parts[parts.length - 1];
  if (value == null) delete n[last]; else n[last] = value;
}

/** What one refresh did to one list. */
export interface RegStat { mode: 'full' | 'changes' | 'failed'; records: number; ms: number; error?: string }

const LIST_NAME = /^pt_[A-Za-z0-9_]{1,60}$/;
const STATEMENT_MS = 60_000;      // one list never holds a connection longer than this

export class RegistersCache {
  db: PgDb;
  regs: string[];
  data: Record<string, Obj | null> = {};
  upto: Record<string, number> = {};
  /** what the last refresh did, per list */
  last: Record<string, RegStat> = {};
  /** true once every list has been read whole at least once (a job must not work on half the registers) */
  get complete(): boolean { return this.regs.every(r => this.data[r] !== undefined); }

  constructor(db: PgDb, regs: string[]) {
    const bad = regs.filter(r => !LIST_NAME.test(r));
    if (bad.length) throw new Error(`registers-cache: not list names: ${bad.join(', ')}`);
    this.db = db; this.regs = [...new Set(regs)];
  }

  /** One connection for one list, read only, told it is the server (service role) so the change feed answers it,
   *  with a statement time limit. */
  private async withConn<T>(work: (q: (t: string, p?: unknown[]) => Promise<any[]>) => Promise<T>): Promise<T> {
    const c = await this.db.pool.connect();
    try {
      await c.query('begin read only');
      await c.query(`select set_config('statement_timeout', $1, true)`, [String(STATEMENT_MS)]);
      await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
      const out = await work(async (t, p = []) => (await c.query(t, p)).rows);
      await c.query('commit');
      return out;
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; }
    finally { c.release(); }
  }

  /** Bring one list up to date: the changes since the last read when the feed can say them, else the whole list.
   *  Never throws: a list that cannot be read keeps its last copy and says why in `last`. */
  private async refreshOne(r: string): Promise<RegStat> {
    const t0 = Date.now();
    try {
      return await this.withConn(async q => {
        const since = this.upto[r];
        if (since != null && this.data[r] !== undefined) {
          const ans = (await q('select core.rt_changes($1, $2) as a', [r, since]))[0]?.a || {};
          if (!ans.full && Number.isFinite(Number(ans.upto))) {
            const ch: Obj = ans.ch && typeof ans.ch === 'object' ? ans.ch : {};
            const list = this.data[r] || (this.data[r] = {});
            for (const [k, v] of Object.entries(ch)) patchRecord(list, k, v);
            this.upto[r] = Number(ans.upto);
            return { mode: 'changes' as const, records: Object.keys(ch).length, ms: Date.now() - t0 };
          }
        }
        const row = (await q('select core.rt_upto() as u, core.rt_value($1) as v', [r]))[0] || {};
        if (!Number.isFinite(Number(row.u))) throw new Error('the database gave no change mark');
        this.data[r] = row.v ?? null; this.upto[r] = Number(row.u);
        return { mode: 'full' as const, records: row.v && typeof row.v === 'object' ? Object.keys(row.v).length : 0, ms: Date.now() - t0 };
      });
    } catch (e: any) {
      delete this.upto[r];   // next time this list is read whole, so a missed change can never stay missed
      return { mode: 'failed', records: 0, ms: Date.now() - t0, error: String(e?.message || e).slice(0, 200) };
    }
  }

  private running: Promise<string[]> | null = null;

  /** Every list, one after another. Answers the lists that failed (empty = all fine). Callers at the same moment (the alert
   *  job and a screen's read) share one refresh, so two never patch the same list at once. */
  refresh(): Promise<string[]> {
    if (!this.running) {
      this.running = (async () => {
        const failed: string[] = [];
        for (const r of this.regs) {
          const s = await this.refreshOne(r);
          this.last[r] = s;
          if (s.mode === 'failed') failed.push(r);
        }
        return failed;
      })().finally(() => { this.running = null; });
    }
    return this.running;
  }
}
