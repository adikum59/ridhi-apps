/* THE SHARED TOOLS of every action that saves inside ONE database transaction (3 Dec).
 *
 *   get      read a record (or a list filtered by one field) as the signed-in person — rt_get
 *   cas      write a record only if it is still what was read (null = only if it does not exist yet) — rt_cas
 *   save     write a list of changes — rt_save (inside the same transaction, so with everything else or not at all)
 *   nextNo   the next number from the database counter — next_no
 *   lock     one at a time for a key, until the transaction ends
 *
 * SAFE TO REPEAT, DURABLY: an action derives the ids it writes from the request (requestKey). A repeat of the same request —
 * after a timeout, a restart, or on another server — finds what the first one wrote and writes nothing again. The memory
 * guard in the door only saves a second trip; it is no longer what stops a double save. */

import type { Sql } from '../../lib/pg.ts';

export const CHANGED = 'changed';

/** A short, stable id from text: the same text always gives the same id (two 32-bit FNV-style hashes). */
export function stableId(text: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 ^ c, 2246822519) >>> 0; }
  return h1.toString(36) + h2.toString(36);
}

/** The key that ties everything one request writes together: the same person + the same requestId = the same key. */
export const requestKey = (email: string, action: string, requestId: string) =>
  stableId(String(email).toLowerCase() + '|' + action + '|' + requestId);

export interface Tx {
  get: (path: string, by?: string | null, eq?: unknown) => Promise<any>;
  cas: (path: string, expect: unknown, next: unknown) => Promise<string>;
  save: (changes: object[], screen: string) => Promise<void>;
  nextNo: (kind: string, period: string) => Promise<number>;
  lock: (key: string) => Promise<void>;
}

export function txKit(sql: Sql): Tx {
  return {
    get: async (path, by = null, eq = null) =>
      (await sql.query('select core.rt_get($1, $2, $3::jsonb, null) as v', [path, by, eq == null ? null : JSON.stringify(eq)]))[0]?.v ?? null,
    cas: async (path, expect, next) =>
      String((await sql.query('select core.rt_cas($1, $2::jsonb, $3::jsonb) as r', [path, JSON.stringify(expect ?? null), JSON.stringify(next)]))[0]?.r ?? ''),
    save: async (changes, screen) => { if (changes.length) await sql.query('select core.rt_save($1::jsonb, $2)', [JSON.stringify(changes), screen]); },
    nextNo: async (kind, period) => Number((await sql.query('select core.next_no($1, $2, 0) as n', [kind, period]))[0]?.n),
    lock: async key => { await sql.query('select pg_advisory_xact_lock(hashtext($1))', [key]); },
  };
}

/** The values of a record-or-list answer as an array (rt_get gives an object keyed by id, or an array). */
export const valuesOf = (v: any): any[] => (v && typeof v === 'object' ? (Array.isArray(v) ? v : Object.values(v)) : []).filter(Boolean);
