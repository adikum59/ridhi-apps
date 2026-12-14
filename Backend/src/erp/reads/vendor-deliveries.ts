/* VENDOR DELIVERIES — "HISTORY: WHAT PRINTERS HAVE SENT" (screen key vlog), WORKED OUT BY THE SERVER. Read only.
 *
 * The page (Replenish-App/src/app/vendors/orders/accept-delivery.js renderVlog, day-by-day.js voLogRows / voSqm) downloads every
 * vendor order, the vendor master, and (for the cloth figure) the master database and fabric widths, then in the browser lays out
 * every delivery a printer recorded, by day: filters it (printer, cut / running, date window, state, search), counts the tiles
 * (days, deliveries, printers, orders, waiting to be accepted, never arrived, pieces, metres, returned, over the challan, fabric m2
 * and how many rows could not be worked out) and adds each day's subtotal. The server does the same from its registers with
 * rules-biz/vendor-deliveries.ts, a line-for-line copy of those page functions — proven equal in test/read-vendor-deliveries.test.ts.
 *
 * ANSWER: the tiles, one subtotal per day, and the delivery rows in the page's own order (newest day first; rows whose date could not
 * be read first of all — the page sorts its "zzz" key that way; inside a day by when it was recorded), paged.
 * Pieces and metres are never added together. Not here: the Production-flow preview's extra receipts, the Accept / Didn't arrive buttons
 * (they depend on the signed-in person's rights and write). Staff only: a signed-in vendor is refused. Never throws; a broken figure
 * refuses the answer. */

import { flattenVendorOrders, VendorNames, mustBeFinite, todayIst, vlNo, type Obj } from '../rules-biz/vendor-orders.ts';
import { voLogRows, vlogApply, vlOver, vlInHand, voSqm, fabWidthMap, mdbIndex, type LogRow, type LogFilter, type SqmCtx } from '../rules-biz/vendor-deliveries.ts';
import { FreshRegs, staffOnly, whole, textIn, isoDay, deadline, type KitDeps } from './vendor-read-kit.ts';

export const vendorDeliveriesPaths: string[] = ['pt_vendorOrders', 'pt_vendorMap', 'pt_masters', 'pt_masterDB', 'pt_vendorByEmail'];

export const MAX_LIMIT = 5000;
export const DEFAULT_LIMIT = 1000;
const MAX_ROWS = 400_000;
const WORK_MS = 10_000;
export const STATES = ['pending', 'accepted', 'short', 'returned', 'never'] as const;

export interface VdQuery extends LogFilter { offset: number; limit: number }

export function checkVdQuery(x: unknown): { q: VdQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Obj;
  const vendor = textIn(o.vendor, 'vendor', 60), q = textIn(o.q, 'The search'), from = textIn(o.from, 'from', 10), to = textIn(o.to, 'to', 10);
  for (const t of [vendor, q, from, to]) if ('err' in t) return { error: t.err };
  if (!isoDay((from as { v: string }).v) || !isoDay((to as { v: string }).v)) return { error: 'from and to must be dates like 2026-11-30.' };
  const type = o.type == null || o.type === '' ? '' : String(o.type).trim();
  if (type !== '' && type !== 'cut' && type !== 'running') return { error: 'type must be "cut" or "running" (or left out).' };
  const state = o.state == null || o.state === '' ? '' : String(o.state).trim();
  if (state !== '' && !(STATES as readonly string[]).includes(state)) return { error: `state must be one of ${STATES.join(', ')} (or left out).` };
  const offset = whole(o.offset, 0, 0, 10_000_000, 'offset'), limit = whole(o.limit, DEFAULT_LIMIT, 1, MAX_LIMIT, 'limit');
  if (typeof offset === 'string') return { error: offset };
  if (typeof limit === 'string') return { error: limit };
  return { q: { vendor: (vendor as { v: string }).v, type, from: (from as { v: string }).v, to: (to as { v: string }).v, state, q: (q as { v: string }).v.toLowerCase(), offset, limit } };
}

export interface VdView { orders: Obj[]; names: VendorNames; ctx: SqmCtx; byEmail: unknown; vendorMap: unknown }

export function buildVdView(data: Record<string, any>): VdView {
  const orders = flattenVendorOrders(data.pt_vendorOrders);
  if (orders.length > MAX_ROWS) throw new Error(`there are ${orders.length} vendor orders, more than this read will work out`);
  return { orders, names: new VendorNames(data.pt_masters, data.pt_vendorMap),
    ctx: { fab: fabWidthMap(data.pt_masters), mdbOf: mdbIndex(data.pt_masterDB) }, byEmail: data.pt_vendorByEmail, vendorMap: data.pt_vendorMap };
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

/** renderVlog without the DOM. */
export function buildVd(v: VdView, q: VdQuery, check: () => void = () => {}) {
  const all = voLogRows(v.orders, v.names, check);
  if (all.length > MAX_ROWS) throw new Error(`there are ${all.length} deliveries, more than this read will work out`);
  const rows = vlogApply(all, q);
  const byDay = new Map<string, LogRow[]>();
  rows.forEach(r => { const k = r.key || 'zzz'; if (!byDay.has(k)) byDay.set(k, []); byDay.get(k)!.push(r); });
  const days = [...byDay.keys()].sort().reverse();
  const sum = (list: LogRow[], run: boolean) => list.filter(r => r.run === run).reduce((n, r) => n + r.qty, 0);
  const sqmOf = (r: LogRow) => voSqm(v.ctx, r, vlInHand(r));
  const sqmVals = rows.map(sqmOf);
  const sqmTotal = sqmVals.filter((x): x is number => x != null).reduce((a, b) => a + b, 0);
  const tiles = {
    days: days.length, deliveries: rows.length, printers: new Set(rows.map(r => r.vendorCode)).size, orders: new Set(rows.map(r => r.orderNo)).size,
    waiting: rows.filter(r => !r.ok && !(r.del && r.del.no)).length, never: rows.filter(r => r.del && r.del.no && !r.ok).length,
    pcs: sum(rows, false), m: sum(rows, true),
    returned: rows.reduce((n, r) => n + (r.ok ? (parseFloat(r.ok.rej) || 0) : 0), 0),
    overCount: rows.filter(r => vlOver(r.del) > 0).length, overQty: rows.reduce((n, r) => n + vlOver(r.del), 0),
    sqm: sqmTotal, sqmUnknown: sqmVals.filter(x => x == null).length, undated: rows.filter(r => !r.day).length,
    waitingAll: rows.filter(r => !r.ok).length,
  };
  mustBeFinite('the totals', ...Object.values(tiles));
  const dayList = days.map(k => {
    const list = byDay.get(k)!;
    const dayS = list.map(sqmOf).filter((x): x is number => x != null);
    const s = dayS.length ? dayS.reduce((a, b) => a + b, 0) : null;
    return { key: k === 'zzz' ? '' : k, day: list[0]!.day, deliveries: list.length, pcs: sum(list, false), m: sum(list, true), sqm: s == null ? null : s,
      waiting: list.filter(r => !r.ok).length };
  });
  const flat: Obj[] = [];
  for (const k of days) {
    const sorted = byDay.get(k)!.slice().sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
    for (const r of sorted) {
      const okQty = r.ok ? (parseFloat(r.ok.qty) || 0) : null, rej = r.ok ? (parseFloat(r.ok.rej) || 0) : 0, beyond = r.ok ? (parseFloat(r.ok.beyond) || 0) : 0;
      const never = !!(r.del && r.del.no && !r.ok), sqm = sqmOf(r);
      mustBeFinite('a delivery', r.qty, rej, beyond, okQty ?? 0);
      flat.push({ key: r.key2, day: r.day, vendorCode: r.vendorCode, vendor: r.vendor, orderNo: r.orderNo, orderId: r.id, run: r.run, unit: r.unit, printing: r.printing,
        sku: r.sku, what: r.what, qty: r.qty, state: never ? 'never' : r.ok ? 'accepted' : 'waiting',
        accepted: r.ok ? { qty: okQty, returned: rej, beyond, by: String(r.ok.by || ''), at: String(r.ok.at || ''), note: String(r.ok.note || ''),
          orders: Array.isArray(r.ok.orders) ? r.ok.orders : [], changedTimes: Array.isArray(r.ok.was) ? r.ok.was.length : 0 } : null,
        never: never ? { by: String(vlNo(r.del)?.by || ''), note: String(vlNo(r.del)?.note || '') } : null,
        shortBy: r.ok ? Math.max(0, r.qty - (okQty as number) - rej - beyond) : 0, over: vlOver(r.del), sqm: sqm == null ? null : round2(sqm),
        by: r.by, at: r.at, rawDate: r.raw });
    }
  }
  const vendors = [...new Set(all.map(r => r.vendorCode))].sort().map(c => ({ code: String(c), name: v.names.name(c) }));
  return { all: all.length, total: flat.length, tiles, days: dayList, rows: flat, vendors };
}

export class VendorDeliveriesService {
  private d: KitDeps;
  private regs: FreshRegs<VdView>;
  constructor(d: KitDeps) { this.d = d; this.regs = new FreshRegs(d, buildVdView); }

  /** Never throws. `who` = the signed-in email (the door passes it). */
  async query(raw: unknown, who?: string) {
    try {
      const chk = checkVdQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.regs.current();
      const no = await staffOnly(this.d, who, { pt_vendorByEmail: cur.value.byEmail, pt_vendorMap: cur.value.vendorMap });
      if (no) return { ok: false as const, error: no };
      const a = buildVd(cur.value, q, deadline(WORK_MS));
      return { ok: true as const, at: new Date(cur.at).toISOString(), today: todayIst((this.d.now || Date.now)()), all: a.all, total: a.total, offset: q.offset,
        tiles: a.tiles, days: a.days, rows: a.rows.slice(q.offset, q.offset + q.limit), vendors: a.vendors };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
