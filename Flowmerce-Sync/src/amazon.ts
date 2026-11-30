/* Amazon Selling Partner API for Flowmerce: the Login-with-Amazon token and a GET that keeps to Amazon's limits.
 * Same login as Sellora (SP_* for Ridhi, CPC_* for CPC), kept in memory only.
 *
 * Fulfillment Outbound (MCF) limits are about 2 calls a second per operation; we keep 550 ms between calls, so one store
 * never goes over, and a 429 waits for Amazon's Retry-After (http.ts). */

import { callJson, HttpError, sleep } from './http.ts';

export const LWA_URL = 'https://api.amazon.com/auth/o2/token';
export const SP_HOST = 'https://sellingpartnerapi-na.amazon.com';

export interface LwaCred { clientId: string; clientSecret: string; refreshToken: string }

const tokens = new Map<string, { token: string; until: number }>();

/** An access token (valid an hour), kept until 5 minutes before it runs out. Amazon's own reason is put first in an error. */
export async function lwaToken(c: LwaCred, what = 'Amazon login'): Promise<string> {
  const k = c.clientId + '|' + c.refreshToken.slice(-12);
  const hit = tokens.get(k);
  if (hit && hit.until > Date.now()) return hit.token;
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: c.refreshToken, client_id: c.clientId, client_secret: c.clientSecret });
  let j: { access_token: string; expires_in?: number };
  try {
    j = await callJson<{ access_token: string; expires_in?: number }>(what, LWA_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(),
    });
  } catch (e) {
    if (e instanceof HttpError) {
      let why = '';
      try { const x = JSON.parse(e.body); why = [x.error, x.error_description].filter(Boolean).join(' — '); } catch { /* not JSON */ }
      throw new Error(`${what} ${e.status}: ${why || e.body.slice(0, 200)} (client id …${c.clientId.slice(-6)})`);
    }
    throw e;
  }
  if (!j || !j.access_token) throw new Error('Amazon login: no access token in the answer');
  tokens.set(k, { token: j.access_token, until: Date.now() + Math.max(60, (j.expires_in || 3600) - 300) * 1000 });
  return j.access_token;
}

/** The two things the MCF job needs from Amazon; tests stand in with a fake. */
export interface Amazon {
  calls: number;
  get<T = any>(what: string, path: string, query?: Record<string, string>): Promise<T>;
}

export class SpApi implements Amazon {
  calls = 0;
  private last = 0;
  private cred: LwaCred;
  private gapMs: number;
  private host: string;
  constructor(cred: LwaCred, gapMs = 550, host = SP_HOST) { this.cred = cred; this.gapMs = gapMs; this.host = host; }

  async get<T = any>(what: string, path: string, query: Record<string, string> = {}): Promise<T> {
    const wait = this.last + this.gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    this.last = Date.now();
    const token = await lwaToken(this.cred);
    const q = new URLSearchParams(query).toString();
    this.calls++;
    return callJson<T>(what, `${this.host}${path}${q ? '?' + q : ''}`, {
      headers: { 'x-amz-access-token': token, Accept: 'application/json' },
    }, 5, 2500);
  }
}
