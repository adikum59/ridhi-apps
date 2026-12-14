/* THE PAGE'S SMALL HELPERS, AS WRITTEN, shared by the reads of the making screens (masters, master database, cutting).
 * Sources: Replenish-App/src/app/core/database-read.js (ptList, ptNum, ptCi, ptDtMs, ptFill), gates.js (obUC), lookups.js (obKeyOf).
 * One difference, said plainly: the page reads "26/08/2026, 15:20" in the BROWSER's time zone; here it is India time (UTC+05:30),
 * the zone the people use the page in (the same rule payouts.ts uses). Nothing here reads a database or a page. */

export type Obj = Record<string, any>;
const IST_MS = 5.5 * 3600_000;
const NO_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/** ptList: an array without its nulls; a keyed object as a list of its values (each object value carries its key as _key). */
export function ptList(raw: unknown): any[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(v => v != null);
  if (typeof raw !== 'object') return [];
  const o = raw as Obj;
  return Object.keys(o).map(k => {
    const v = o[k];
    return (v && typeof v === 'object' && !Array.isArray(v)) ? Object.assign({ _key: k }, v) : { _key: k, value: v };
  });
}
export const ptNum = (v: unknown): number => { const n = Number(v); return isFinite(n) ? n : 0; };
export const obUC = (s: unknown): string => String(s == null ? '' : s).trim().toUpperCase();
export const obKeyOf = (orderNo: unknown, sku: unknown): string => obUC(orderNo) + '|' + obUC(sku);
export const ptCi = (a: unknown, b: unknown): boolean => String(a == null ? '' : a).trim().toLowerCase() === String(b == null ? '' : b).trim().toLowerCase();

/** ptDtMs: a date text as milliseconds, 0 when unreadable. Day first ("26/08/2026, 15:20"), read in India time. */
export function ptDtMs(s: unknown): number {
  if (!s) return 0;
  const m = String(s).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (m) return Date.UTC(+m[3]!, +m[2]! - 1, +m[1]!, +(m[4] || 0), +(m[5] || 0)) - IST_MS;
  const t = String(s);
  const d = new Date(NO_ZONE.test(t) ? t.replace(' ', 'T') + '+05:30' : t);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}
/** The two date boxes ("2026-11-05"): start of the first day and end of the last, India time. NaN = not a date. */
export const dayStartMs = (iso: string): number => new Date(iso + 'T00:00:00+05:30').getTime();
export const dayEndMs = (iso: string): number => new Date(iso + 'T23:59:59+05:30').getTime();

/** ptFill's list: the distinct trimmed non-empty values, sorted by lower-case text. */
export function fillValues(values: Iterable<unknown>): string[] {
  const seen = new Set<string>();
  for (const v of values) { const s = String(v == null ? '' : v).trim(); if (s) seen.add(s); }
  return [...seen].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

/** whoShort / whoTouched (production/whatsapp.js): who entered or changed a row, lower case. */
export const whoTouched = (r: Obj | null | undefined): string[] => [String((r && r.addedBy) || ''), String((r && r.lastEditedBy) || '')]
  .map(s => s.trim().toLowerCase()).filter(Boolean);
export const whoList = (rows: readonly Obj[]): string[] => [...new Set(rows.flatMap(whoTouched))].sort();

/** A text value from a query, bounded. */
export function boundedText(o: Obj, key: string, max = 200): string {
  const v = o[key] == null ? '' : String(o[key]);
  if (v.length > max) throw new Error(`${key} is too long.`);
  return v;
}
