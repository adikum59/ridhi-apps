/* VENDOR ORDERS (screen key vord), WORKED OUT BY THE SERVER. Read only.
 *
 * The page (Replenish-App/src/app/vendors/orders/vendor-orders.js + accept-delivery.js renderVo) downloads every vendor's orders
 * (pt_vendorOrders, ~650 KB), the vendor master and the login cache, then works out in the browser, for each order: lines, what was
 * ordered, what came back (the deliveries, not the cached field), what is still owed, % done, lines past their due date, lines
 * with no promised date, lines whose date slipped, lines whose stored figure disagrees with the deliveries; and across the shown
 * orders the totals in pieces and in metres (never added together). Here the server does the same from the registers it keeps
 * (registers-cache) with rules-biz/vendor-orders.ts, a line-for-line copy of those page functions (voSummary, voDueOf, voDone,
 * voName, voSortMs ...) — proven equal to the page's own code in test/read-vendor-orders.test.ts.
 *
 * ANSWER: one row per order (summary only; the order's lines are opened by the page as before), the totals line, the pickers.
 * Filters as the toolbar: vendor, status (default: all except Cancelled), type, search (order no, vendor, notes, SKU, colour, fabric,
 * the sales order a line is for).
 *
 * NOT here, said plainly:
 *  - the attribute pickers on the cards view (article type, subtype, colour, size, priority) narrow lines on screen only;
 *  - the Production-flow preview's extra test orders (flowVoExtra);
 *  - buttons (Open / Received / Move / Cancel) depend on who is signed in and stay on the page;
 *  - a line whose forOrders is not a list (the page would stop with an error) is read as having none.
 * Never throws: a failure is { ok: false, error }. A broken figure refuses the whole answer. Staff only: a signed-in vendor is
 * refused (they see their own orders in vendor-portal). */

import { voLines, voSummary, voSortMs, voRunning, voUnit, voIsStanding, voOrderPri, flattenVendorOrders, VendorNames,
  mustBeFinite, todayIst, type Obj, type OrderSummary } from '../rules-biz/vendor-orders.ts';
import { FreshRegs, staffOnly, whole, textIn, deadline, type KitDeps } from './vendor-read-kit.ts';

/** The ERP registers this read needs (pt_vendorByEmail only to refuse a vendor's login). */
export const vendorOrdersPaths: string[] = ['pt_vendorOrders', 'pt_vendorMap', 'pt_masters', 'pt_vendorByEmail'];

export const MAX_LIMIT = 2000;
export const DEFAULT_LIMIT = 500;
const MAX_ORDERS = 100_000;
const WORK_MS = 10_000;

export interface VendorOrdersQuery { vendor: string; status: string; type: '' | 'cut' | 'running'; q: string; offset: number; limit: number }

export function checkVendorOrdersQuery(x: unknown): { q: VendorOrdersQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Obj;
  const vendor = textIn(o.vendor, 'vendor', 60), status = textIn(o.status, 'status', 60), q = textIn(o.q, 'The search');
  for (const t of [vendor, status, q]) if ('err' in t) return { error: t.err };
  const type = o.type == null || o.type === '' ? '' : String(o.type).trim();
  if (type !== '' && type !== 'cut' && type !== 'running') return { error: 'type must be "cut" or "running" (or left out).' };
  const offset = whole(o.offset, 0, 0, 1_000_000, 'offset'), limit = whole(o.limit, DEFAULT_LIMIT, 1, MAX_LIMIT, 'limit');
  if (typeof offset === 'string') return { error: offset };
  if (typeof limit === 'string') return { error: limit };
  return { q: { vendor: (vendor as { v: string }).v, status: (status as { v: string }).v, type, q: (q as { v: string }).v.toLowerCase(), offset, limit } };
}

export interface VendorOrdersView { rows: Obj[]; names: VendorNames; byEmail: unknown; vendorMap: unknown }

export function buildVendorOrdersView(data: Record<string, any>): VendorOrdersView {
  const rows = flattenVendorOrders(data.pt_vendorOrders);
  if (rows.length > MAX_ORDERS) throw new Error(`there are ${rows.length} vendor orders, more than this read will work out (${MAX_ORDERS})`);
  return { rows, names: new VendorNames(data.pt_masters, data.pt_vendorMap), byEmail: data.pt_vendorByEmail, vendorMap: data.pt_vendorMap };
}

/** The search text of an order: its own fields, then each line's (renderVo's filter). */
function orderMatches(v: VendorOrdersView, o: Obj, q: string): boolean {
  if (!q) return true;
  if ([o.orderNo, o.id, o.vendorCode, v.names.name(o.vendorCode), o.status, o.notes, o.flowPrintOrder].join(' ').toLowerCase().includes(q)) return true;
  return voLines(o).some(l => [l.sku, l.color, l.fabricType, l.articleSubtype, l.notes,
    ...(Array.isArray(l.forOrders) ? l.forOrders : []).map((f: Obj) => f && f.orderNo)].join(' ').toLowerCase().includes(q));
}

export interface OrderRow {
  key: string; vendorCode: string; vendorName: string; known: boolean; id: string; orderNo: string; orderType: string; status: string;
  orderDate: string; lastDispatch: string; standing: boolean; staffUpdatedAt: string; unit: 'm' | 'pcs'; priority: string;
  pill: 'ok' | 'low' | ''; summary: OrderSummary;
}

/** renderVo without the DOM. Throws a plain-words Error when a figure is broken. */
export function buildVendorOrders(v: VendorOrdersView, q: VendorOrdersQuery, todayIso: string, check: () => void = () => {}) {
  const all = v.rows;
  const picked: { o: Obj; s: OrderSummary }[] = [];
  for (const o of all) {
    if (!(q.status ? o.status === q.status : o.status !== 'Cancelled')) continue;
    if (!((!q.vendor || o.vendorCode === q.vendor) && (!q.type || (o.orderType || 'cut') === q.type))) continue;
    check();
    picked.push({ o, s: voSummary(o, todayIso) });
  }
  const rows = picked.filter(({ o }) => orderMatches(v, o, q.q))
    .sort((a, b) => voSortMs(b.o) - voSortMs(a.o) || String(a.o.orderNo || '').localeCompare(String(b.o.orderNo || '')));
  const tot = (run: boolean) => rows.filter(({ o }) => voRunning(o) === run)
    .reduce((a, { s }) => ({ ordered: a.ordered + s.ordered, delivered: a.delivered + s.done, owed: a.owed + s.owed }), { ordered: 0, delivered: 0, owed: 0 });
  const pcs = tot(false), m = tot(true);
  const lines = rows.reduce((n, x) => n + x.s.lines, 0);
  const stale = rows.reduce((n, { s }) => n + s.stale, 0);
  const unknown = [...new Set(rows.map(x => x.o.vendorCode).filter(c => !v.names.known(c)))];
  mustBeFinite('the totals', pcs.ordered, pcs.delivered, pcs.owed, m.ordered, m.delivered, m.owed, lines, stale);
  for (const { o, s } of rows) mustBeFinite(`order ${String(o.orderNo || o.id || '?').slice(0, 40)}`, s.lines, s.live, s.cancelled, s.cancelledQty, s.ordered, s.done, s.owed, s.stale, s.unpromised, s.late, s.slipped, s.pct);
  const out: OrderRow[] = rows.map(({ o, s }) => ({
    key: o.vendorCode + '/' + o.id, vendorCode: String(o.vendorCode), vendorName: v.names.name(o.vendorCode), known: v.names.known(o.vendorCode),
    id: String(o.id ?? ''), orderNo: String(o.orderNo || o.id || ''), orderType: String(o.orderType || 'cut'), status: String(o.status || ''),
    orderDate: String(o.orderDate || ''), lastDispatch: String(o.lastDispatchDate || o.dispatchDate || ''), standing: voIsStanding(o),
    staffUpdatedAt: String(o.staffUpdatedAt || ''), unit: voUnit(o), priority: voOrderPri(o),
    pill: s.owed <= 0 ? 'ok' : (o.status === 'Placed' ? '' : 'low'), summary: s }));
  const vendors = [...new Set(all.map(o => o.vendorCode))].sort().map(c => ({ code: String(c), name: v.names.name(c) }));
  const statuses = [...new Set(all.map(o => o.status).filter(Boolean).concat(['Cancelled']))].sort();
  return { all: all.length, rows: out, totals: { orders: rows.length, lines, vendors: new Set(rows.map(x => x.o.vendorCode)).size, pcs, m, stale, unknownCodes: unknown.map(String) }, vendors, statuses };
}

export class VendorOrdersService {
  private d: KitDeps;
  private regs: FreshRegs<VendorOrdersView>;
  constructor(d: KitDeps) { this.d = d; this.regs = new FreshRegs(d, buildVendorOrdersView); }

  /** Never throws. `who` = the signed-in email (the door passes it). */
  async query(raw: unknown, who?: string) {
    try {
      const chk = checkVendorOrdersQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.regs.current();
      const no = await staffOnly(this.d, who, { pt_vendorByEmail: cur.value.byEmail, pt_vendorMap: cur.value.vendorMap });
      if (no) return { ok: false as const, error: no };
      const now = (this.d.now || Date.now)();
      const a = buildVendorOrders(cur.value, q, todayIst(now), deadline(WORK_MS));
      return { ok: true as const, at: new Date(cur.at).toISOString(), today: todayIst(now), all: a.all, total: a.rows.length, offset: q.offset,
        rows: a.rows.slice(q.offset, q.offset + q.limit), totals: a.totals, vendors: a.vendors, statuses: a.statuses };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
