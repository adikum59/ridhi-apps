/**
 * VENDOR ORDERS — the rules the Vendor Orders, Vendor Order Requests, Received (History) and Vendor Portal screens share.
 *
 * Server copy of the page functions in Replenish-App/src/app/vendors/orders/vendor-orders.js (voLines, voDone, voDays, voDueOf,
 * voSummary, voStale, voName, voSortMs ...) and vendors/orders/accept-delivery.js (vlOk, vlNo, vlQtyOf, voSortMs). Pure: no database,
 * no network, no clock (today is handed in as a yyyy-mm-dd text). The answers must match the page on the same data, so the odd
 * corners are copied on purpose: parseFloat everywhere, a delivery marked "never arrived" counts nothing, a delivery with an
 * acceptance counts what was accepted, a vendor with no master row is shown by its code.
 *
 * Reused, not copied, from rules-biz/vendor-holdings.ts: obUC, ptDtMs, voLines, voDels, voKind, vlOk.
 *
 * NOT here: the flow-only helpers the page loads only in the Production-flow preview (flowVoExtra, flowChIndex).
 */

import { obUC, ptDtMs, voLines, voDels, voKind, vlOk } from './vendor-holdings.ts';

export { obUC, ptDtMs, voLines, voDels, voKind, vlOk };

export type Obj = Record<string, any>;
export const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);

/** The page's ptList: an array without its nulls, a keyed object as its values with `_key`. */
export function ptList(raw: any): any[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(v => v != null);
  if (typeof raw !== 'object') return [];
  return Object.keys(raw).map(k => {
    const v = raw[k];
    return (v && typeof v === 'object' && !Array.isArray(v)) ? Object.assign({ _key: k }, v) : { _key: k, value: v };
  });
}

/** ensureVo: pt_vendorOrders is vendor code → order id → order; flattened, keeping the vendor it came from (a vendorCode written
 *  on the order itself wins, as Object.assign does on the page). */
export function flattenVendorOrders(raw: unknown): Obj[] {
  const rows: Obj[] = [];
  Object.entries((raw as Obj) || {}).forEach(([code, orders]) => Object.values((orders as Obj) || {})
    .forEach(o => { if (o) rows.push(Object.assign({ vendorCode: code }, o)); }));
  return rows;
}

export const voRunning = (o: Obj): boolean => o.orderType === 'running';
export const voUnit = (o: Obj): 'm' | 'pcs' => (voRunning(o) ? 'm' : 'pcs');
/** Running lines carry metres, cut lines pieces. */
export const voQty = (o: Obj, l: Obj): number => { const n = parseFloat(voRunning(o) ? l.meters : l.qty); return isFinite(n) ? n : 0; };

/** Marked as never having arrived (and not accepted). */
export const vlNo = (d: any): any => (d && d.no && !vlOk(d)) ? d.no : null;
/** What a delivery is worth: nothing if it never arrived, what was accepted if accepted, else what the printer claimed. */
export const vlQtyOf = (d: any): number => {
  if (vlNo(d)) return 0;
  const k = vlOk(d);
  return k ? (parseFloat(k.qty as string) || 0) : (parseFloat(d && d.qty) || 0);
};
/** Accepted beats claimed: the deliveries when there are any, else the cached figure on the line. */
export function voDone(l: Obj): number {
  const d = voDels(l);
  if (d.length) return d.reduce((s, x) => s + vlQtyOf(x), 0);
  const cached = parseFloat(l.vendorQty != null ? l.vendorQty : l.dispatchedQty);
  return isFinite(cached) ? cached : 0;
}

export const voWant = (l: Obj): string => String((l && l.deliveryDate) || '').trim();
export const voProm = (l: Obj): string => String((l && l.vendorDate) || '').trim();
export const voPromFirst = (l: Obj): string => String((l && l.vendorDateFirst) || '').trim() || voProm(l);
export const voDue = (l: Obj): string => voProm(l) || voWant(l);

/** Whole days from one ISO date to another, or null if either is missing or unreadable. Exactly the page's (local midnights). */
export function voDays(fromIso: unknown, toIso: unknown): number | null {
  const a = String(fromIso || '').trim(), b = String(toIso || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) return null;
  const ms = new Date(b + 'T00:00:00').getTime() - new Date(a + 'T00:00:00').getTime();
  return isFinite(ms) ? Math.round(ms / 86400000) : null;
}
export const voGap = (l: Obj): number | null => voDays(voWant(l), voProm(l));
export const voSlip = (l: Obj): number | null => voDays(voPromFirst(l), voProm(l));
export const voMoves = (l: Obj): number => (Array.isArray(l && l.vendorDateLog) ? l.vendorDateLog : []).length;

export const VO_SOON = 3;
const VO_DUE_CTX = new WeakMap<object, { items: unknown; cnt: Record<string, number>; keyOf: (p: unknown) => string }>();
const VO_NO_ITEMS = Object.freeze({});
export const voParts = (l: Obj): string[] => Array.isArray(l.parts) ? l.parts : String(l.flowPart || '').split('+').filter(Boolean);
function voFlowCtx(o: Obj) {
  const p = o && o.flowProg; if (!p) return null;
  const items = p.items || (!(+p.given > 0) && !(+p.back > 0) ? VO_NO_ITEMS : null); if (!items) return null;
  let c = VO_DUE_CTX.get(o); if (c && c.items === items) return c;
  const keyOf = (q: unknown): string => { const [k, part] = String(q || '').split('|'); return part === 'ruffle' ? k + '~ruffle' : k!; };
  const cnt: Record<string, number> = {};
  voLines(o).forEach(l => voParts(l).forEach(q => { const k = keyOf(q); cnt[k] = (cnt[k] || 0) + 1; }));
  c = { items, cnt, keyOf }; VO_DUE_CTX.set(o, c); return c;
}

export interface DueOf { due: string; left: number; withV: number; given: number | null; back: number; ord: number; unit: string; days: number | null; st: '' | 'wait' | 'late' | 'today' | 'soon' | 'later' }

/** Due at the printer: what is left, what the printer holds, and where the due date stands today. null = nothing left (or cancelled). */
export function voDueOf(o: Obj, l: Obj, todayIso: string): DueOf | null {
  if (!o || !l || l.cancelled) return null;
  const ord = voQty(o, l), c = voFlowCtx(o);
  let back = voDone(l), given: number | null = null;
  if (c && voParts(l).length) {
    given = 0; back = 0;
    voParts(l).forEach(p => { const k = c.keyOf(p), it = (c.items as Obj)[k], n = c.cnt[k] || 1;
      if (it) { given! += (+it.given || 0) / n; back += (+it.back || 0) / n; } });
    given = Math.round(given * 100) / 100; back = Math.round(back * 100) / 100;
  }
  const left = Math.round((ord - back) * 100) / 100; if (!(left > 0.001)) return null;
  const withV = given == null ? left : Math.max(0, Math.round((given - back) * 100) / 100);
  const due = voDue(l);
  const base: DueOf = { due, left, withV, given, back, ord, unit: voUnit(o), days: null, st: '' };
  if (!(withV > 0.001)) return Object.assign(base, { st: 'wait' as const });
  if (!due) return Object.assign(base, { st: '' as const });
  const d = voDays(due, todayIso);
  if (d == null) return Object.assign(base, { st: '' as const });
  return Object.assign(base, { days: d > 0 ? d : null, st: (d > 0 ? 'late' : d === 0 ? 'today' : -d <= VO_SOON ? 'soon' : 'later') as DueOf['st'] });
}
/** Days late against the date the line runs on, null when not late. */
export const voLateBy = (o: Obj, l: Obj, todayIso: string): number | null => { const x = voDueOf(o, l, todayIso); return x && x.st === 'late' ? x.days : null; };

/** The row's colour on the vendor portal: late (red), near (yellow), or ''. */
export function voDueTone(x: DueOf | null, todayIso: string): '' | 'late' | 'near' {
  if (!x) return '';
  if (x.st === 'late') return 'late';
  if (x.st === 'today') return 'near';
  if (x.st === 'soon' && voDays(todayIso, x.due) === 1) return 'near';
  return '';
}

/** True when a cached figure no longer matches the deliveries it is supposed to summarise. */
export function voStale(l: Obj): boolean {
  const d = voDels(l); if (!d.length) return false;
  const sum = voDone(l);
  return [l.vendorQty, l.dispatchedQty].some(v => { const n = parseFloat(v); return isFinite(n) && Math.abs(sum - n) > 0.001; });
}

export interface OrderSummary {
  lines: number; live: number; cancelled: number; cancelledQty: number; ordered: number; done: number; owed: number;
  stale: number; unpromised: number; late: number; slipped: number; pct: number;
}
/** One order reduced to the numbers that matter, cancelled lines held apart. A cancelled order owes nothing. */
export function voSummary(o: Obj, todayIso: string): OrderSummary {
  const all = voLines(o), live = all.filter(l => !l.cancelled), dead = all.filter(l => l.cancelled);
  const ordered = live.reduce((s, l) => s + voQty(o, l), 0);
  const done = live.reduce((s, l) => s + voDone(l), 0);
  const dead0 = String((o && o.status) || '') === 'Cancelled';
  const owing = dead0 ? [] : live.filter(l => voDueOf(o, l, todayIso) != null);
  return { lines: all.length, live: live.length, cancelled: dead.length,
    cancelledQty: dead.reduce((s, l) => s + voQty(o, l), 0),
    ordered, done, owed: dead0 ? 0 : Math.max(0, ordered - done),
    stale: all.filter(voStale).length,
    unpromised: owing.filter(l => !voProm(l)).length,
    late: owing.filter(l => voLateBy(o, l, todayIso) != null).length,
    slipped: live.filter(l => (voSlip(l) || 0) > 0).length,
    pct: ordered ? Math.round(done / ordered * 100) : 0 };
}

/** A printer's standing order (VPO-SHOP-<code>). */
export const voIsStanding = (o: Obj): boolean => /^vpo_shop_/.test(String((o && o.id) || ''));
/** Where an order sits in the list: raised, or for a standing order the later of raised and last staff update. */
export function voSortMs(o: Obj): number {
  const raised = ptDtMs(o && o.orderDate) || 0;
  if (!voIsStanding(o)) return raised;
  const t = Date.parse((o && o.staffUpdatedAt) || '');
  return Math.max(raised, isFinite(t) ? t : 0);
}
/** The most urgent priority any live line carries (voOrderPri). */
export function voOrderPri(o: Obj): string {
  const rank: Obj = { P1: 1, P2: 2, P3: 3, P4: 4 };
  let best = '';
  voLines(o).forEach(l => {
    if (l.cancelled) return;
    const p = String(l.priority || '').trim().toUpperCase();
    if (!rank[p]) return;
    if (!best || rank[p] < rank[best]) best = p;
  });
  return best;
}

export const voServiceOf = (o: Obj): string => String((o && o.service) || 'Block print').trim();
export const voIsPrinting = (o: Obj): boolean => /print$/i.test(voServiceOf(o));

/** Names: the vendor master answers first, the login cache (pt_vendorMap) for a code the master no longer has, else the code. */
export class VendorNames {
  private master = new Map<string, Obj>();
  private map: Obj;
  constructor(masters: unknown, vendorMap: unknown) {
    ptList(isObj(masters) ? masters.vendor : null).forEach(v => { if (v) { const k = String(v.code); if (!this.master.has(k)) this.master.set(k, v); } });
    this.map = isObj(vendorMap) ? vendorMap : {};
  }
  row(c: unknown): Obj | null { return this.master.get(String(c)) || null; }
  /** voName */
  name(c: unknown): string {
    const m = this.row(c);
    const fromMaster = m && String(m.desc || m.name || '').trim();
    if (fromMaster) return fromMaster;
    const cached = this.map[c as string];
    return (cached && cached.name) || (c as string) || '(no vendor)';
  }
  /** voKnown */
  known(c: unknown): boolean { const cached = this.map[c as string]; return !!(this.row(c) || (cached && cached.name)); }
  /** voCatOf */
  category(c: unknown): string { const v = this.row(c); return v ? String(v.category || '').trim() : ''; }
}

/** The email key pt_vendorByEmail uses (page vpEmailKey). */
export const vpEmailKey = (e: unknown): string => String(e || '').trim().toLowerCase().replace(/\./g, ',');
export const vpPhone = (p: unknown): string => { const d = String(p == null ? '' : p).replace(/\D/g, ''); return d.length > 10 ? d.slice(-10) : d; };

/** Which vendor a verified email belongs to: the pt_vendorByEmail entry first, then pt_vendorMap by email, then by the cellphone
 *  written before the @ (the page's own order). null = not a vendor. Never trusts anything but the registers. */
export function vendorOfEmail(email: unknown, byEmail: unknown, vendorMap: unknown): { code: string; name: string } | null {
  const e = String(email == null ? '' : email).trim().toLowerCase();
  if (!e || e.length > 200 || !e.includes('@')) return null;
  const own = isObj(byEmail) ? (byEmail as Obj)[vpEmailKey(e)] : null;
  if (isObj(own) && own.code) return { code: String(own.code), name: String(own.name || own.code) };
  const map: Obj = isObj(vendorMap) ? vendorMap : {};
  let code = Object.keys(map).find(k => map[k] && String(map[k].email || '').trim().toLowerCase() === e) || null;
  if (!code) {
    const ph = vpPhone(e.split('@')[0]);
    if (ph.length >= 10) code = Object.keys(map).find(k => map[k] && vpPhone(map[k].phone) === ph) || null;
  }
  return code ? { code, name: String(map[code].name || code) } : null;
}

/** today as a yyyy-mm-dd text in India time (the zone the people use the page in). */
export const todayIst = (ms: number): string => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);

/** A number that must be finite — the whole answer is refused otherwise (never a NaN on screen). */
export function mustBeFinite(label: string, ...nums: unknown[]): void {
  for (const n of nums) if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`${label} has a figure that is not a number, so nothing is shown`);
}
