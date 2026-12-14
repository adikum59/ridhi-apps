/* Dates in a named zone, the way Utilities.formatDate gave them in the Apps Script ('yyyy-MM-dd', 'H', 'm', 'yyyy-MM-dd HH:mm').
 * The zones that matter: Asia/Kolkata (the script's own zone and the shared copy's day), America/Los_Angeles (ORDERS_PT,
 * the window of the per-SKU sales) and UTC. */

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function parts(ms: number, tz: string): Record<string, string> {
  if (!Number.isFinite(ms)) throw new Error('A real time is needed.');
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    fmtCache.set(tz, f);
  }
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  return o;
}

export const TZ_IST = 'Asia/Kolkata';
export const TZ_PT = 'America/Los_Angeles';

/** yyyy-MM-dd in the zone. */
export function dayIn(ms: number, tz: string): string { const p = parts(ms, tz); return `${p.year}-${p.month}-${p.day}`; }
/** yyyy-MM-dd HH:mm in the zone (nowStamp_). */
export function stampIn(ms: number, tz: string): string { const p = parts(ms, tz); return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`; }
/** The zone's clock: hour 0-23 and minute 0-59. */
export function clockIn(ms: number, tz: string): { hour: number; minute: number } { const p = parts(ms, tz); return { hour: Number(p.hour), minute: Number(p.minute) }; }
/** The day IST, as scDayIso_. */
export const istDay = (ms: number): string => dayIn(ms, TZ_IST);
