/* THE VENDOR'S OWN PORTAL (screen key vend), WORKED OUT BY THE SERVER. Read only.
 *
 * WHOSE ORDERS: only the signed-in person's own. The vendor is found from the VERIFIED email the door passes in (`who`) through the
 * register pt_vendorByEmail (then pt_vendorMap by email, then by the cellphone before the @, the page's own order) — never from the
 * request body. A question that names a vendor is refused, so nobody can ask for another firm's orders. Anyone who is not a vendor is
 * told so and gets nothing. (The office "looking as a printer" is not served here; that view reads RFD challans too and stays on the page.)
 *
 * WHAT IT COMPUTES — the page (Replenish-App/src/app/vendors/portal/vendor-portal.js, ensureVp / renderVp) in the printer's browser:
 * the orders the printer is shown (no cancelled or pending-approval order, one per order number, oldest first), the five tabs and
 * their counts (Bulk orders, Custom orders, Vendor sent, Completed, What I have sent), which lines are done / sent-waiting-to-be-received /
 * received-in-full (the batches the printer entered, what the office rejected, what has reached the office), the strip (open and
 * done orders, sent, left to send, lines past the due date, due in the next 3 days, waiting for our cloth, no date from the printer),
 * the Custom orders strip and the delivery ledger. rules-biz/vendor-portal.ts is a line-for-line copy; test/read-vendor-portal.test.ts
 * runs the page's own functions against it.
 *
 * NOT HERE: the RFD fabric tab, the Daily challan tab, the PIN, the pictures (they read other registers), the "show only late lines"
 * button that narrows the table's lines on screen, the Send / date buttons (they write). The payout view is deliberately not part of
 * this. Never throws; a broken figure refuses the whole answer. */

import { ptList, vendorOfEmail, mustBeFinite, todayIst, voLines, voDone, voDueOf, voQty, voUnit, type Obj } from '../rules-biz/vendor-orders.ts';
import { vpPortalRows, vpVisible, portalTab, portalPickers, vpHistRows, vpIsCustom, vpLineIsDone, vpLineIsVs, vpLineIsHist, vpLineIsOpen, vpPartOk, searchHits, vpQOk,
  TABS, type Tab, type PortalFilter } from '../rules-biz/vendor-portal.ts';
import { FreshRegs, whole, textIn, isoDay, deadline, type KitDeps } from './vendor-read-kit.ts';

/** pt_vendorOrders is read whole by the cache and only the signed-in vendor's branch is ever used from it. */
export const vendorPortalPaths: string[] = ['pt_vendorByEmail', 'pt_vendorMap', 'pt_vendorOrders'];

export const MAX_LIMIT = 1000;
export const DEFAULT_LIMIT = 300;
export const MAX_HIST = 5000;
const WORK_MS = 8_000;

export interface PortalQuery extends PortalFilter { tab: Tab; shopHist: boolean; offset: number; limit: number }

export function checkPortalQuery(x: unknown): { q: PortalQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Obj;
  // Whose orders is decided by the sign-in alone. Anything that tries to name a vendor is refused, not ignored.
  for (const k of ['vendor', 'vendorCode', 'code', 'email', 'who']) if (k in o) return { error: 'You see your own orders only; the question cannot name a vendor.' };
  const tab = o.tab == null || o.tab === '' ? 'bulk' : String(o.tab).trim();
  if (!(TABS as readonly string[]).includes(tab)) return { error: `tab must be one of ${TABS.join(', ')}.` };
  if (o.shopHist != null && typeof o.shopHist !== 'boolean') return { error: 'shopHist must be true or false.' };
  const t: Record<string, { v: string } | { err: string }> = {};
  for (const [k, max] of [['status', 60], ['type', 20], ['q', 200], ['from', 10], ['to', 10], ['at', 80], ['sub', 80], ['col', 80], ['sz', 40], ['pri', 10]] as const) t[k] = textIn(o[k], k, max);
  for (const k of Object.keys(t)) { const e = t[k]!; if ('err' in e) return { error: e.err }; }
  const v = (k: string): string => (t[k] as { v: string }).v;
  if (!isoDay(v('from')) || !isoDay(v('to'))) return { error: 'from and to must be dates like 2026-11-30.' };
  if (v('type') !== '' && v('type') !== 'cut' && v('type') !== 'running') return { error: 'type must be "cut" or "running" (or left out).' };
  const offset = whole(o.offset, 0, 0, 1_000_000, 'offset'), limit = whole(o.limit, DEFAULT_LIMIT, 1, MAX_LIMIT, 'limit');
  if (typeof offset === 'string') return { error: offset };
  if (typeof limit === 'string') return { error: limit };
  return { q: { tab: tab as Tab, shopHist: o.shopHist === true, status: v('status'), type: v('type'), q: v('q').toLowerCase(), from: v('from'), to: v('to'),
    at: v('at'), sub: v('sub'), col: v('col'), sz: v('sz'), pri: v('pri').toUpperCase(), offset, limit } };
}

export interface PortalView { byEmail: unknown; vendorMap: unknown; orders: Record<string, unknown> }

export function buildPortalView(data: Record<string, any>): PortalView {
  const orders = data.pt_vendorOrders && typeof data.pt_vendorOrders === 'object' && !Array.isArray(data.pt_vendorOrders) ? data.pt_vendorOrders : {};
  return { byEmail: data.pt_vendorByEmail, vendorMap: data.pt_vendorMap, orders };
}

/** The signed-in vendor's own orders (the page's ensureVp: one vendor's branch, portal-hidden ones left out). */
export function ownOrders(v: PortalView, who: string): { vendor: { code: string; name: string }; rows: Obj[] } | { error: string } {
  const vendor = vendorOfEmail(who, v.byEmail, v.vendorMap);
  if (!vendor) return { error: `${String(who).slice(0, 120)} is not linked to a vendor yet, so there are no orders to show. Ask the office to link this sign-in to your firm.` };
  const branch = Object.prototype.hasOwnProperty.call(v.orders, vendor.code) ? v.orders[vendor.code] : null;
  return { vendor, rows: vpPortalRows(ptList(branch)) };
}

export function buildPortal(rows: readonly Obj[], q: PortalQuery, todayIso: string, check: () => void = () => {}) {
  const visible = vpVisible(rows);
  const pickers = portalPickers(visible);
  const filter: PortalFilter = { status: q.status, type: q.type, q: q.q, from: q.from, to: q.to, at: q.at, sub: q.sub, col: q.col, sz: q.sz, pri: q.pri };
  const histAll = vpHistRows(rows);
  if (q.tab === 'hist') {
    const hist = histAll.filter(r => !q.q || [r.orderNo, r.sku, r.what, r.date].join(' ').toLowerCase().indexOf(q.q) >= 0);
    if (hist.length > MAX_HIST) throw new Error(`there are ${hist.length} deliveries, more than this read gives (${MAX_HIST}); search to narrow them`);
    const sum = (fn: (r: Obj) => number, run: boolean) => hist.filter(r => !!r.run === run).reduce((a, r) => a + fn(r), 0);
    const kpi = { deliveries: hist.length, sent: { pcs: sum(r => r.sent, false), m: sum(r => r.sent, true) }, accepted: { pcs: sum(r => r.kept || 0, false), m: sum(r => r.kept || 0, true) },
      short: { pcs: sum(r => r.short, false), m: sum(r => r.short, true) }, notChecked: hist.filter(r => r.kept === null).length };
    mustBeFinite('the ledger', kpi.deliveries, kpi.sent.pcs, kpi.sent.m, kpi.accepted.pcs, kpi.accepted.m, kpi.short.pcs, kpi.short.m);
    return { tab: q.tab, visible: visible.length, historyCount: histAll.length, pickers, hist, kpi };
  }
  const t = portalTab(visible, q.tab, q.shopHist, filter, todayIso, check);
  const hitsOf = searchHits(q.q);
  const orders = t.rows.map(o => {
    const lines = voLines(o).filter(l => l);
    const live = lines.filter(l => !l.cancelled && vpPartOk(t.part, o, l) && vpQOk(o, l, q.q, hitsOf));
    const ordered = live.reduce((s, l) => s + voQty(o, l), 0), sent = live.reduce((s, l) => s + voDone(l), 0);
    const late = live.filter(l => { const x = voDueOf(o, l, todayIso); return !!x && x.st === 'late'; }).length;
    const row = { id: String(o.id ?? ''), orderNo: String(o.orderNo || o.id || ''), status: String(o.status || 'Placed'), orderType: String(o.orderType || 'cut'),
      orderDate: String(o.orderDate || ''), unit: voUnit(o), custom: vpIsCustom(o),
      lines: { total: lines.length, open: lines.filter(l => vpLineIsOpen(o, l)).length,
        vsent: lines.filter(l => vpLineIsVs(o, l)).length, done: lines.filter(l => vpLineIsDone(o, l)).length, hist: lines.filter(l => vpLineIsHist(o, l)).length },
      ordered, sent, left: Math.max(0, ordered - sent), late };
    mustBeFinite(`order ${row.orderNo.slice(0, 40)}`, row.ordered, row.sent, row.left, row.late);
    return row;
  });
  const s = t.strip;
  mustBeFinite('the strip', s.open, s.done, s.of, s.sentPcs, s.sentM, s.owedPcs, s.owedM, s.late, s.soon, s.wait, s.noDate);
  return { tab: q.tab, visible: visible.length, historyCount: histAll.length, matched: t.matched, counts: t.counts, strip: t.strip, cust: t.cust, pickers, orders };
}

export class VendorPortalService {
  private d: KitDeps;
  private regs: FreshRegs<PortalView>;
  constructor(d: KitDeps) { this.d = d; this.regs = new FreshRegs(d, buildPortalView); }

  /** Never throws. `who` = the signed-in email the door verified; it alone decides whose orders are answered. */
  async query(raw: unknown, who?: string) {
    try {
      const w = typeof who === 'string' ? who.trim() : '';
      if (!w) return { ok: false as const, error: 'Sign in again — the server could not confirm who you are.' };
      const chk = checkPortalQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.regs.current();
      const own = ownOrders(cur.value, w);
      if ('error' in own) return { ok: false as const, error: own.error };
      const now = (this.d.now || Date.now)();
      const a: Obj = buildPortal(own.rows, q, todayIst(now), deadline(WORK_MS));
      const page = a.orders ? { total: a.orders.length, offset: q.offset, orders: a.orders.slice(q.offset, q.offset + q.limit) }
        : { total: a.hist.length, offset: q.offset, hist: a.hist.slice(q.offset, q.offset + q.limit) };
      const { orders: _o, hist: _h, ...rest } = a;
      return { ok: true as const, at: new Date(cur.at).toISOString(), today: todayIst(now), vendor: own.vendor, ...rest, ...page };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
