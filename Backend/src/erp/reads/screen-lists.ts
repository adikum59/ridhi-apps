/* ANY SCREEN'S LISTS, IN ONE SERVER ANSWER (12 Dec).
 *
 * Most ERP screens have no server read of their own: opening one makes the browser ask ERP data for each register the screen
 * needs, one call after another, and the database answers each as that person. This read does it for ALL screens at once:
 *
 *   POST /erp/read/screen-lists  { idToken, screen: 'acc' }  →  { ok, screen, lists: { pt_x: <value> … }, skipped: { pt_y: 'reason' } }
 *
 * The registers each screen opens come from the rules' own call-graph audit (screen-map.ts, generated from read-map.json).
 * For every register the server asks the access rules (rules-biz/access.ts) whether THIS person may read it (a register they may not
 * read is skipped with the reason, not an error — the screen shows what it can), then reads it with the server key, in a few at a time.
 * A register over the size limit is skipped ("too big — read it straight"), never cut in half. Read only; never throws.
 *
 * What it is not: a faster or slimmer answer per screen (the screens that need that have their own reads: order-lines, flow, qc, ...).
 * What it gives: one call instead of many, the access rules asked by the server, a size and time limit on every register, and the
 * one place to switch a screen over to server reads later. Off unless READ_SCREEN_LISTS=on. */

import { contextOf, type GateDeps } from '../access-gate.ts';
import { canRead } from '../rules-biz/access.ts';
import { SCREEN_NODES } from './screen-map.ts';

export const MAX_NODE_BYTES = 6_000_000;     // one register
export const MAX_TOTAL_BYTES = 24_000_000;   // one answer
const PARALLEL = 4;
const NODE_TIMEOUT_MS = 12_000;

export interface ScreenListsQuery { screen: string }

export function checkScreenQuery(x: any, table: Readonly<Record<string, readonly string[]>> = SCREEN_NODES): { q: ScreenListsQuery } | { error: string } {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const screen = typeof x.screen === 'string' ? x.screen.trim() : '';
  if (!screen) return { error: 'Which screen? (screen is missing)' };
  if (!/^[a-z][a-z0-9]{0,20}$/.test(screen)) return { error: 'That is not a screen name.' };
  if (!Object.prototype.hasOwnProperty.call(table, screen)) return { error: `The server has no list of registers for the screen "${screen}".` };
  return { q: { screen } };
}

export interface ScreenListsDeps extends GateDeps {
  /** for tests: the screen → registers table (default: the generated one) */
  nodes?: Readonly<Record<string, readonly string[]>>;
  maxNodeBytes?: number;
  maxTotalBytes?: number;
}

const withTimeout = <T>(p: Promise<T>): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timed out')), NODE_TIMEOUT_MS))]);

export class ScreenListsService {
  private d: ScreenListsDeps;
  constructor(d: ScreenListsDeps) { this.d = d; }

  /** `who` = the signed-in email (the door passes it). Never throws. */
  async query(raw: unknown, who?: string) {
    try {
      const table = this.d.nodes || SCREEN_NODES;
      const chk = checkScreenQuery(raw, table);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      if (!who) return { ok: false as const, error: 'Sign in again — the server could not confirm who you are.' };
      const nodes = table[chk.q.screen];
      if (!nodes) return { ok: false as const, error: `The server has no list of registers for the screen "${chk.q.screen}".` };
      const ctx = await contextOf(who, this.d);
      if (!ctx) return { ok: false as const, error: 'Your access could not be checked just now — try again.' };
      const maxNode = this.d.maxNodeBytes ?? MAX_NODE_BYTES, maxTotal = this.d.maxTotalBytes ?? MAX_TOTAL_BYTES;
      const lists: Record<string, unknown> = {}, skipped: Record<string, string> = {};
      let total = 0;
      const allowed = nodes.filter(n => { const a = canRead(ctx, n); if (!a.ok) skipped[n] = a.why; return a.ok; });
      for (let i = 0; i < allowed.length; i += PARALLEL) {
        const batch = allowed.slice(i, i + PARALLEL);
        const got = await Promise.all(batch.map(async n => {
          try { return { n, v: await withTimeout(this.d.getRecord(n)) as unknown }; } catch (e) { return { n, err: String((e as Error)?.message || e).slice(0, 80) }; }
        }));
        for (const g of got) {
          if ('err' in g) { skipped[g.n] = 'could not be read just now'; continue; }
          const size = g.v == null ? 0 : JSON.stringify(g.v).length;
          if (size > maxNode) { skipped[g.n] = 'too big for this read — read it straight'; continue; }
          if (total + size > maxTotal) { skipped[g.n] = 'the answer is full — read it straight'; continue; }
          total += size; lists[g.n] = g.v ?? null;
        }
      }
      return { ok: true as const, screen: chk.q.screen, at: new Date().toISOString(), bytes: total, lists, skipped };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
