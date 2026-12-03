/* ACTION · ACCEPT A PRINTER DELIVERY — goods in, accepted at the factory, on a NON-flow vendor order (3 Dec).
 *
 * Today (Replenish-App/src/app/vendors/orders/accept-delivery.js, vlAcceptWrite) the page rewrites each touched order
 * pt_vendorOrders/<vendor>/<order> as a whole-record PUT from its in-memory copy: no compare-and-set (another person's or
 * the printer's change made meanwhile is silently undone), and a bulk accept saves order after order, so a failure
 * half-way leaves some orders accepted and others not. The right (admin or "Can accept printer deliveries", never a
 * vendor) is only checked in the browser.
 *
 * Here, in ONE database transaction, as the signed-in person:
 *   1. the right is checked by the server (perms)
 *   2. every order is read FRESH (core.rt_get); a Production flow order is refused (it is received on its RFD challan)
 *   3. each delivery's d.ok is rebuilt EXACTLY as the page builds it (qty clipped to room on the line, beyond, was,
 *      rej, over, note, orders) and the line's vendorQty / dispatchedQty recounted; every other field is kept as read
 *   4. each order is written with compare-and-set (core.rt_cas): changed meanwhile => everything undone
 * No number is taken (the page takes none). A repeat of the same accept by the same person changes nothing (the delivery
 * already carries that very acceptance), so `was` is not pushed twice; door.ts also remembers the requestId.
 *
 * The page still works out WHICH sales orders a cut line's pieces are for (it needs the whole order book) and sends
 * them; the server only clips them to what was kept, as the page does. A Shopify line's single order is worked out here. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, CHANGED } from './tx-kit.ts';

export interface AcceptItem {
  vendorCode: string;
  orderId: string;
  li: number;                                         // line index (voLines order)
  di: number;                                         // delivery index (voDels order)
  kept?: number;                                      // omitted = the printer's claimed figure (bulk accept)
  returned?: number;                                  // rejects sent back; omitted/blank = 0
  orders?: { orderNo: string; qty: number }[];        // cut lines: which sales orders (the page's plan or typed split)
}
export interface AcceptInput {
  requestId: string;
  note?: string;
  items: AcceptItem[];
}
export interface AcceptDeps {
  /** one transaction as the signed-in person (PgDb.tx with asEmail) */
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<{ admin?: boolean; vlogAccept?: boolean; vendor?: boolean } | null>;
  now: () => number;
}

export const VLOG_NO_ACCEPT = 'Accepting a delivery needs permission. Ask an admin to switch on "Can accept printer deliveries" for your account.';
export const FLOW_REFUSED = 'Not accepted — a Production flow order is received on its RFD challan: PPC · Production flow → Demand → Printed fabric in.';
export const GONE = 'That delivery is no longer there — press Refresh.';

const KEY_OK = /^[^/\s][^/]{0,199}$/;
const ORDER_NO_OK = /^[^:=\s]{1,100}$/;

/* ── the page's helpers, ported exactly ── */
export const obUC = (s: unknown) => String(s == null ? '' : s).trim().toUpperCase();
const voLines = (o: any): any[] => (Array.isArray(o.lines) ? o.lines : Object.values(o.lines || {})).filter(Boolean);
const voDels = (l: any): any[] => (Array.isArray(l.deliveries) ? l.deliveries : Object.values((l && l.deliveries) || {})).filter(Boolean);
const voRunning = (o: any) => o.orderType === 'running';
const voQty = (o: any, l: any) => { const n = parseFloat(voRunning(o) ? l.meters : l.qty); return isFinite(n) ? n : 0; };
const voKind = (l: any) => (l && l.kind === 'running' ? 'running' : (l && l.kind === 'custom' ? 'custom' : 'cut'));
export const vlOk = (d: any) => (d && d.ok && isFinite(parseFloat(d.ok.qty)) ? d.ok : null);
const vlNo = (d: any) => (d && d.no && !vlOk(d) ? d.no : null);
export const vlQtyOf = (d: any) => {
  if (vlNo(d)) return 0;
  const k = vlOk(d);
  return k ? (parseFloat(k.qty) || 0) : (parseFloat(d && d.qty) || 0);
};
/** flowVoIsFlow with the flow switched on (it is on in the live app). */
export const isFlowOrder = (o: any) => !!(o && (o.test || o.demandSource === 'ppc' || /^(vpo_flow_|tvpo_)/.test(String(o.id || ''))));

/** Plain-words reason the input cannot be used, or ''. */
export function checkAcceptInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (x.note !== undefined && typeof x.note !== 'string') return 'The note must be text.';
  if (!Array.isArray(x.items) || !x.items.length) return 'Pick at least one delivery to accept.';
  if (x.items.length > 200) return 'Too many deliveries at once — accept 200 or fewer.';
  const seen = new Set<string>();
  for (const it of x.items) {
    if (!it || typeof it !== 'object') return 'A delivery on the list is wrong.';
    if (!KEY_OK.test(String(it.vendorCode || '')) || !KEY_OK.test(String(it.orderId || ''))) return 'A delivery on the list has no vendor or order.';
    if (!Number.isInteger(it.li) || it.li < 0 || !Number.isInteger(it.di) || it.di < 0) return 'A delivery on the list points at no line.';
    const k = `${it.vendorCode}/${it.orderId}/${it.li}/${it.di}`;
    if (seen.has(k)) return 'The same delivery is on the list twice.';
    seen.add(k);
    if (it.kept !== undefined && (typeof it.kept !== 'number' || !Number.isFinite(it.kept) || it.kept < 0)) return 'Put in how many you kept.';
    if (it.returned !== undefined && it.returned !== null && (typeof it.returned !== 'number' || !Number.isFinite(it.returned) || it.returned < 0)) return 'Returned must be a number, or blank for none.';
    if (it.orders !== undefined) {
      if (!Array.isArray(it.orders) || it.orders.length > 50) return 'The orders list is wrong.';
      for (const o of it.orders) {
        if (!o || !ORDER_NO_OK.test(String(o.orderNo || '').trim())) return 'An order number on the list looks wrong.';
        if (typeof o.qty !== 'number' || !Number.isFinite(o.qty) || !(o.qty > 0)) return `Say how many pieces for ${obUC(o.orderNo)}.`;
      }
    }
  }
  return '';
}

/** Which sales orders a delivery's kept pieces are for: the page's list, else a Shopify line's own order; clipped to q. */
export function clipOrders(o: any, l: any, q: number, given: { orderNo: string; qty: number }[] | undefined): { orderNo: string; qty: number }[] {
  let ords: { orderNo: string; qty: number }[] = given && given.length ? given : [];
  if (!ords.length && voKind(l) === 'cut' && q > 0 && (l.shopOrderNo || l.shopKey)) ords = [{ orderNo: obUC(l.shopOrderNo || String(l.shopKey).split('__')[0]), qty: q }];
  let room = q;
  const out: { orderNo: string; qty: number }[] = [];
  for (const x of ords) {
    const take = Math.min(room, parseFloat(String(x.qty)) || 0);
    room -= take;
    const orderNo = obUC(x.orderNo);
    if (orderNo && take > 0) out.push({ orderNo, qty: take });
  }
  return out;
}

const sameOk = (a: any, b: any) => JSON.stringify({ ...a, at: '', was: undefined, requestKey: undefined }) === JSON.stringify({ ...b, at: '', was: undefined, requestKey: undefined });

export interface PlanResult { next: any; accepted: number; same: number }

/**
 * One order after accepting these of its deliveries, or a plain reason. Pure: works on what was read.
 * The record keeps every field as read; only the touched lines' deliveries / vendorQty / dispatchedQty change,
 * plus staffUpdatedAt / staffUpdatedBy, exactly as the page writes it.
 */
export function planAccept(o: any, items: AcceptItem[], note: string, by: string, nowIso: string, rqKey = ''): PlanResult | { error: string } {
  if (!o || typeof o !== 'object') return { error: GONE };
  if (isFlowOrder(o)) return { error: FLOW_REFUSED };
  const lines = voLines(o).map(l => ({ ...l }));
  const touched = new Set<number>();
  let accepted = 0, same = 0;
  for (const it of items) {
    const l0 = lines[it.li];
    if (!l0) return { error: GONE };
    const dels = voDels(l0).map(d => ({ ...d }));
    const d = dels[it.di];
    if (!d) return { error: GONE };
    // this very request already accepted it (a repeat after a lost answer or a restart): never re-applied, even when
    // somebody else has accepted it again since
    if (rqKey && vlOk(d) && vlOk(d).requestKey === rqKey) { same++; continue; }
    if (o.status === 'Cancelled' || l0.cancelled) return { error: `Not accepted — ${o.status === 'Cancelled' ? 'order ' + (o.orderNo || o.id || '') : 'that line'} is cancelled. Press Refresh.` };
    const claimed = parseFloat(d.qty);
    const asked = it.kept !== undefined ? it.kept : claimed;
    if (!(asked >= 0)) return { error: 'Put in how many you kept.' };
    const rj = it.returned ? +it.returned : 0;
    if (asked + rj > (parseFloat(d.qty) || 0) && !note) return { error: `${(parseFloat(d.qty) || 0)} were claimed and ${asked + rj} came in — more is allowed, but first write the challan number or the reason in the note.` };
    const lineOrd = voQty(o, l0);
    const others = dels.reduce((t, x, i) => (i === it.di ? t : t + (i < it.di ? vlQtyOf(x) : (vlOk(x) ? vlQtyOf(x) : 0))), 0);
    const q = lineOrd > 0 ? Math.min(asked, Math.max(0, lineOrd - others)) : asked;
    const beyond = Math.max(0, asked - q);
    const prev = vlOk(d);
    const ok: any = { qty: q, by, at: nowIso, ...(rqKey ? { requestKey: rqKey } : {}) };
    if (beyond > 0) ok.beyond = Math.round(beyond * 100) / 100;
    const was: any[] = prev && Array.isArray(prev.was) ? prev.was.slice() : [];
    if (prev) {
      was.push({ qty: parseFloat(prev.qty) || 0, rej: parseFloat(prev.rej) || 0, by: prev.by || '', at: prev.at || '' });
      while (was.length > 10) was.shift();
    }
    if (was.length) ok.was = was;
    if (rj > 0) ok.rej = rj;
    const over = (q + rj) - (parseFloat(d.qty) || 0);     // as the page: a claim with no figure counts as 0
    if (over > 0) ok.over = over;
    if (note) ok.note = String(note).slice(0, 200);
    if (voKind(l0) === 'cut') {
      const orders = clipOrders(o, l0, q, it.orders);
      if (orders.length) ok.orders = orders;
    }
    if (prev && sameOk(prev, ok)) { same++; continue; }   // the very same acceptance is already there: a repeat, nothing to do
    d.ok = ok;
    dels[it.di] = d;
    const l = { ...l0, deliveries: dels };
    l.vendorQty = dels.reduce((s: number, x: any) => s + vlQtyOf(x), 0);
    l.dispatchedQty = l.vendorQty;
    lines[it.li] = l;
    touched.add(it.li);
    accepted++;
  }
  if (!touched.size) return { next: null, accepted, same };
  const next: any = { ...o, lines, staffUpdatedAt: nowIso, staffUpdatedBy: by };
  delete next.vendorCode;
  return { next, accepted, same };
}

export async function acceptPrinterDelivery(email: string, x: AcceptInput, d: AcceptDeps): Promise<{ ok: true; orders: string[]; accepted: number; alreadyAccepted: number }> {
  const bad = checkAcceptInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin || p.vlogAccept)) throw new Error(VLOG_NO_ACCEPT);
  const nowIso = new Date(d.now()).toISOString();
  const note = String(x.note || '').trim();

  const groups = new Map<string, AcceptItem[]>();
  for (const it of x.items) {
    const k = it.vendorCode + '/' + it.orderId;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(it);
  }

  const rqKey = requestKey(email, 'accept-printer-delivery', x.requestId);

  return d.tx(async sql => {
    const t = txKit(sql);
    const orders: string[] = [];
    let accepted = 0, same = 0;
    for (const [k, items] of groups) {
      const path = 'pt_vendorOrders/' + k;
      const o = await t.get(path);
      const plan = planAccept(o, items, note, email, nowIso, rqKey);
      if ('error' in plan) throw new Error(plan.error);
      accepted += plan.accepted; same += plan.same;
      if (!plan.next) continue;
      if (await t.cas(path, o, plan.next) === CHANGED) throw new Error(`Order ${o.orderNo || o.id || k} was changed by someone else just now — nothing was saved. Press Refresh and try again.`);
      orders.push(k);
    }
    return { ok: true as const, orders, accepted, alreadyAccepted: same };
  }, email);
}
