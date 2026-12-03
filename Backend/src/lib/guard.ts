/* WHO MAY CALL, HOW OFTEN, AND WHAT AN ERROR SAYS (3 Dec, security review).
 *
 *   allowedOrigin  CORS: only the ERP's own sites may read the server's answers in a browser (was: any website, '*').
 *                  The live ERP and its test links (Firebase project price-research-48ff3, site fabricrush-replenish),
 *                  the GitHub test site, this PC (localhost) — plus any extra in the setting ERP_ORIGINS (comma list).
 *   RateLimiter    a speed limit per caller: N requests a minute, then "slow down" until the minute is over.
 *   publicError    what the browser is told when something inside failed: a plain sentence and a reference; the full
 *                  database text stays in the server log under that reference (it named tables and functions before). */

import { randomBytes } from 'node:crypto';

const BUILT_IN: RegExp[] = [
  /^https:\/\/(fabricrush-replenish|price-research-48ff3)(--[a-z0-9-]+)?\.(web\.app|firebaseapp\.com)$/,   // live + preview links
  /^https:\/\/ravikumar7357\.github\.io$/,                                                                  // the test site
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/,                                                         // this PC
];

/** The origin to echo back if it may call us, or '' (then the browser keeps the answer from the page). */
export function allowedOrigin(origin: string | undefined, extra = ''): string {
  const o = String(origin || '').trim().replace(/\/+$/, '');
  if (!o) return '';
  if (BUILT_IN.some(r => r.test(o))) return o;
  const more = extra.split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
  return more.includes(o) ? o : '';
}

/** A fixed-window speed limit per key (an address or a person). Forgets keys whose minute is over. */
export class RateLimiter {
  perMinute: number;
  seen = new Map<string, { start: number; n: number }>();
  constructor(perMinute: number) { this.perMinute = perMinute; }
  /** true = go ahead; false = over the limit for this minute */
  take(key: string, now = Date.now()): boolean {
    if (!(this.perMinute > 0)) return true;
    if (this.seen.size > 50_000) for (const [k, v] of this.seen) if (now - v.start >= 60_000) this.seen.delete(k);
    const s = this.seen.get(key);
    if (!s || now - s.start >= 60_000) { this.seen.set(key, { start: now, n: 1 }); return true; }
    s.n++;
    return s.n <= this.perMinute;
  }
}

/** The caller's address. Behind our own front door (nginx on the same machine or Docker network) the real address is
 *  the first one nginx wrote; a header from anyone else is not trusted. */
export function callerAddress(remote: string | undefined, forwarded: string | string[] | undefined): string {
  const r = String(remote || '');
  const local = /^(127\.|::1$|::ffff:127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::ffff:(10|172|192)\.)/.test(r);
  const f = String(Array.isArray(forwarded) ? forwarded[0] : forwarded || '').split(',')[0].trim();
  return local && f ? f : r;
}

const newRef = () => randomBytes(3).toString('hex').toUpperCase();

/* A message from inside the database or a library: never shown as it is. An action's own plain sentence ("Challan … was
 * not found — press Refresh.") does not look like this and is shown unchanged. */
const INTERNAL = /permission denied|violates|relation |function |column |syntax error|duplicate key|null value|operator does not|invalid input syntax|rt_save:|rt_cas:|rt_get:|next_no|core\.|pg_|ECONN|ETIMEDOUT|fetch failed|aborted|timeout|socket|database \d{3}|^\w*Error:|[A-Z_]{3,}\(|https?:\/\//i;

/** What to tell the browser for an error, and the reference the log keeps it under. */
export function publicError(message: string): { error: string; ref: string; internal: boolean } {
  const m = String(message || '').trim();
  const ref = newRef();
  if (!m) return { error: `Something went wrong — nothing was saved. Ref ${ref}`, ref, internal: true };
  if (!INTERNAL.test(m)) return { error: m.slice(0, 300), ref, internal: false };
  if (/permission denied|not an ERP sign-in|only an admin/i.test(m)) return { error: `You are not allowed to do this. Ref ${ref}`, ref, internal: true };
  if (/timeout|aborted|ECONN|ETIMEDOUT|fetch failed|socket/i.test(m)) return { error: `The database did not answer in time — nothing was saved. Try again. Ref ${ref}`, ref, internal: true };
  return { error: `The database refused this — nothing was saved. If it happens again, give this reference: ${ref}`, ref, internal: true };
}
