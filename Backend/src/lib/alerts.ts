/* Failure alerts and the "is the server healthy" rule.
 *
 * sendAlert(text): posts to Telegram when TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set, otherwise only logs.
 * The same text goes out at most once per 30 minutes. Never throws. */

type Log = (line: object) => void;
type Fetch = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;

export const DEDUP_MS = 30 * 60_000;
export const DB_STALE_MS = 3 * 60_000;

export interface AlerterOpts {
  env: (name: string) => string | undefined;
  log: Log;
  fetch?: Fetch;
  now?: () => number;
}

export function makeAlerter(o: AlerterOpts) {
  const sent = new Map<string, number>();
  const now = o.now || Date.now;
  const doFetch: Fetch = o.fetch || ((url, init) => fetch(url, init));
  return async function sendAlert(text: string): Promise<'sent' | 'logged' | 'duplicate' | 'error'> {
    try {
      const t = String(text).slice(0, 3500);
      const n = now();
      const last = sent.get(t);
      if (last !== undefined && n - last < DEDUP_MS) return 'duplicate';
      sent.set(t, n);
      for (const [k, v] of sent) if (n - v >= DEDUP_MS) sent.delete(k);   // keep the map small
      const token = o.env('TELEGRAM_BOT_TOKEN'), chat = o.env('TELEGRAM_CHAT_ID');
      o.log({ alert: t });
      if (!token || !chat) return 'logged';
      const r = await doFetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text: t }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) { o.log({ warn: 'alert not delivered', status: r.status }); return 'error'; }
      return 'sent';
    } catch (e) {
      try { o.log({ warn: 'alert not delivered', error: String((e as Error)?.message || e).slice(0, 200) }); } catch { /* ignore */ }
      return 'error';
    }
  };
}

/* Healthy unless the database link is configured and its last ping failed, or no ping has succeeded for 3 minutes. */
export function isHealthy(s: { dbConfigured: boolean; lastOk: boolean; lastOkAt: number | null; now: number }): boolean {
  if (!s.dbConfigured) return true;
  if (!s.lastOk) return false;
  if (s.lastOkAt === null || s.now - s.lastOkAt > DB_STALE_MS) return false;
  return true;
}
