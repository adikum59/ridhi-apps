/* THE ORDER ALERT LIST, BUILT BY ONE SERVER JOB (30 Nov) instead of by every open ERP page.
 * Same list, same entry rule (oalEntry from the page itself), same place: pt_orderAlerts/l/<order>__<SKU>.
 * The registers are read from ERP data once per run; the page's own ordLines() works the lines out.
 *
 * This file only WORKS OUT the list and the difference with what is stored. Writing it is a separate, switched step. */

import type { PageApp } from './page-code.ts';

/** Every list the order lines are worked out from, and where the page keeps it. */
export const SOURCES: { path: string; put: (app: PageApp, raw: any) => void }[] = [
  { path: 'pt_orderBook', put: (a, v) => a.set('PTG', { ob: a.list(v) }) },
  { path: 'pt_masterDB', put: (a, v) => a.set('PTG', { mdb: a.list(v).map((r: any) => tryFix(a, r)) }) },
  { path: 'pt_masters', put: (a, v) => a.set('PTG', { masters: v || {} }) },
  { path: 'pt_pressInventory', put: (a, v) => a.set('PTG', { press: a.list(v) }) },
  { path: 'pt_cuttingFreezes', put: (a, v) => a.set('PTG', { freeze: v || {} }) },
  { path: 'pt_shopProd', put: (a, v) => a.set('PTG', { shopProd: v || {} }) },
  { path: 'pt_qcChecks', put: (a, v) => { const l = a.list(v); a.set('PTG', { qc: l }); a.set('QC', { checks: l }); } },
  { path: 'pt_cuttingData', put: (a, v) => a.set('PT', { cut: a.list(v) }) },
  { path: 'pt_baseData', put: (a, v) => a.set('PT', { base: a.list(v) }) },
  { path: 'pt_customSkus', put: (a, v) => a.set('MDBX', { custom: a.list(v) }) },
  { path: 'pt_salesOrders', put: (a, v) => a.set('SOX', { rows: a.list(v) }) },
  { path: 'pt_ppc', put: (a, v) => a.set('FLOW', { ppc: v || {} }) },
  // the per-SKU "needs cutting" override the Order Console reads (ordCutReq)
  { path: 'pt_cutRequired', put: (a, v) => a.set('ORD', { req: v || {} }) },
];

/** What the Order Console's other columns read (Phase C): QC issues, the finished-goods ledger, vendor orders and the
 *  vendor names, delete requests — loaded the way the page loads them (ensureOrd, fgiLoad, ensureVo, odrLoad). */
export const CONSOLE_SOURCES: typeof SOURCES = [
  { path: 'pt_qcIssuance', put: (a, v) => a.set('QC', { issue: a.list(v) }) },
  { path: 'pt_fgiLedger', put: (a, v) => a.set('FGI', { rows: a.list(v) }) },
  { path: 'pt_vendorOrders', put: (a, v) => {
    const rows: any[] = [];
    for (const [code, orders] of Object.entries((v as Record<string, any>) || {})) {
      for (const o of Object.values(orders || {})) if (o && typeof o === 'object') rows.push({ vendorCode: code, ...(o as object) });
    }
    a.set('VO', { rows });
  } },
  { path: 'pt_vendorMap', put: (a, v) => a.set('VO', { map: v || {} }) },
  { path: 'pt_obDeleteReqs', put: (a, v) => a.set('ODR', { rows: a.list(v).filter((r: any) => r && r.id) }) },
];

function tryFix(a: PageApp, r: any) { try { return a.call('mdbYnFix', r); } catch { return r; } }

export interface AlertEntry { [k: string]: unknown; id: string }

/** Job Work as the page reads it (core/job-work-split.js baseReadAll): the open entries in pt_baseData and the completed ones in
 *  pt_baseDone/<day>/<id>, one register by entry id; an entry in both takes the open part's fields over the completed ones. */
export function mergeBase(open: unknown, done: unknown): Record<string, unknown> {
  const out: Record<string, any> = {};
  for (const [day, grp] of Object.entries((done as Record<string, any>) || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !grp || typeof grp !== 'object') continue;
    for (const [id, r] of Object.entries(grp)) if (r && typeof r === 'object') out[id] = r;
  }
  const openObj: Record<string, any> = Array.isArray(open)
    ? Object.fromEntries(open.map((r: any, i: number) => [r && r.id ? r.id : String(i), r]).filter(([, r]) => r))
    : ((open as Record<string, any>) || {});
  for (const [id, r] of Object.entries(openObj)) if (r && typeof r === 'object') out[id] = Object.assign({}, out[id] || {}, r);
  return out;
}

/** The list as the page's rule makes it, from the registers given (pt_baseDone, when given, is merged into pt_baseData). */
export function buildEntries(app: PageApp, given: Record<string, unknown>): Map<string, AlertEntry> {
  const lists: Record<string, unknown> = { ...given, pt_baseData: mergeBase(given.pt_baseData, given.pt_baseDone) };
  for (const s of SOURCES) s.put(app, lists[s.path] ?? null);
  const soDue = app.call('ordDueIndex');
  const lines = app.call<any[]>('ordLines');
  if (!Array.isArray(lines)) throw new Error('order-alerts: the page code gave no order lines');
  const out = new Map<string, AlertEntry>();
  for (const l of lines) {
    const e = app.call('oalEntry', l, soDue);
    if (e) out.set(e.id, e);
  }
  return out;
}

/** BEFORE ANY WRITE: refuse a result that looks broken, with the reason. A server copy of the page that failed quietly (a list
 *  not read, a rule throwing) shows up as far fewer lines, or as most lines changing at once; writing that would wipe the
 *  list everybody reads. '' = safe to write. */
export function safeToWrite(next: Map<string, AlertEntry>, stored: Record<string, any> | null, d: { add: string[]; change: string[]; remove: string[] },
  o: { minKeep?: number; maxChangeShare?: number } = {}): string {
  const had = Object.keys(stored || {}).length;
  if (next.size === 0) return 'the server worked out no lines at all';
  const keep = o.minKeep ?? 0.8, share = o.maxChangeShare ?? 0.5;
  if (had >= 100 && next.size < had * keep) return `only ${next.size} lines against ${had} stored (below ${Math.round(keep * 100)}%)`;
  if (had >= 100 && (d.change.length + d.remove.length) > had * share) return `${d.change.length + d.remove.length} of ${had} lines would change or go (over ${Math.round(share * 100)}%)`;
  for (const [k, e] of next) {
    if (!e || e.id !== k || typeof (e as any).no !== 'string' || typeof (e as any).sku !== 'string') return `line ${k} is not a proper entry`;
  }
  return '';
}

const FIELDS =['no', 'sku', 'ch', 'what', 'qty', 'pr', 'fs', 'due', 'dh', 'st', 'tab', 'id'];
export const fingerprint = (e: any) => (e ? FIELDS.map(f => e[f]).join('|') : '');

/** What a write would change: lines to add, to update, to remove. */
export function diffEntries(next: Map<string, AlertEntry>, stored: Record<string, any> | null) {
  const have = stored || {};
  const add: string[] = [], change: string[] = [], remove: string[] = [];
  next.forEach((e, k) => { if (!have[k]) add.push(k); else if (fingerprint(have[k]) !== fingerprint(e)) change.push(k); });
  for (const k of Object.keys(have)) if (!next.has(k)) remove.push(k);
  return { add, change, remove };
}

/** The fingerprint fields that differ between two entries (what makes a line "changed"). */
export const changedFields = (a: any, b: any): string[] => FIELDS.filter(f => fv(a?.[f]) !== fv(b?.[f]));
const fv = (v: unknown) => (v == null ? '' : String(v));   // as join() in fingerprint sees it

const cap = (s: string, n = 200) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** For logs: up to `n` keys of each kind (each capped ~200 chars), and for changed lines which fields differ. Small on purpose. */
export function diffSamples(next: Map<string, AlertEntry>, stored: Record<string, any> | null, d: { add: string[]; change: string[]; remove: string[] }, n = 5) {
  const have = stored || {};
  return {
    add: d.add.slice(0, n).map(k => cap(k)),
    change: d.change.slice(0, n).map(k => ({ key: cap(k), fields: cap(changedFields(have[k], next.get(k)).join(',')) })),
    remove: d.remove.slice(0, n).map(k => cap(k)),
  };
}
