/* ROLLBACK TEST · which REAL records to aim at (pure: works on registers already read, no database here).
 * Each picker answers null when no suitable record exists; the rules follow the actions' own checks, so a picked record
 * is one the action should accept for a person who has the right. Tested in test/rollback-pick.test.ts. */
import { ppcKey } from '../src/erp/actions/ppc-plan.ts';
import { isFlowOrder, vlOk } from '../src/erp/actions/accept-printer-delivery.ts';
import { inboxEntries } from '../src/erp/actions/qc-pass.ts';

/** strictest key rule of the actions (no / . # $ [ ] and no leading space) */
const KEY_OK = /^[^/\s.#$[\]][^/.#$[\]]{0,199}$/;
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
/** a register as [key, record] pairs (an object keyed by id, or an array) */
export const entriesOf = (v: unknown): [string, any][] =>
  (v && typeof v === 'object' ? (Array.isArray(v) ? v.map((x, i) => [String(i), x] as [string, any]) : Object.entries(v as object)) : [])
    .filter(([, x]) => x && typeof x === 'object');
const listOf = (v: any): any[] => (Array.isArray(v) ? v : Object.values(v || {})).filter(Boolean);

/** approve-sales-order: not deleted / cancelled / rejected, ≥1 line; submitted or draft first. */
export function pickSalesOrder(orders: unknown): { orderId: string; status: string } | null {
  const ok = entriesOf(orders).filter(([k, o]) => {
    const st = String(o.status || 'draft').toLowerCase();
    return KEY_OK.test(k) && !o.deleted && !o.cancelled && !['cancelled', 'canceled', 'deleted', 'rejected'].includes(st) && listOf(o.lines).length > 0;
  });
  const pref = ok.find(([, o]) => ['submitted', 'draft'].includes(String(o.status || 'draft').toLowerCase())) || ok[0];
  return pref ? { orderId: pref[0], status: String(pref[1].status || 'draft') } : null;
}

const activeVendors = (vendors: unknown) => listOf(vendors).filter(v => v && v.active !== false && KEY_OK.test(String(v.code ?? '')));

/** approve-vendor-order: a pending request with ≥1 live line whose vendor is active in the vendor master. */
export function pickVendorRequest(reqs: unknown, vendors: unknown): { reqId: string; vendorCode: string } | null {
  const codes = new Set(activeVendors(vendors).map(v => String(v.code)));
  const hit = entriesOf(reqs).find(([k, r]) => KEY_OK.test(k) && r.status === 'pending' && codes.has(String(r.vendorCode || '').trim())
    && listOf(r.lines).some((l: any) => !l.cancelled));
  return hit ? { reqId: hit[0], vendorCode: String(hit[1].vendorCode).trim() } : null;
}

/** ppc-plan: any order-book line with an order number and a SKU (its key as the page makes it). */
export function pickPpcLine(orderBook: unknown): { orderNo: string; sku: string; key: string } | null {
  for (const [, r] of entriesOf(orderBook)) {
    const orderNo = String(r.orderNo ?? '').trim(), sku = String(r.sku ?? '').trim();
    if (!orderNo || !sku) continue;
    const key = ppcKey(orderNo, sku);
    if (KEY_OK.test(key)) return { orderNo, sku, key };
  }
  return null;
}

/** place-vendor-order: any active vendor in the vendor master. */
export function pickActiveVendor(vendors: unknown): { vendorCode: string } | null {
  const v = activeVendors(vendors)[0];
  return v ? { vendorCode: String(v.code) } : null;
}

/** accept-printer-delivery: a non-flow, not-cancelled order; a live line; a delivery with a claimed figure and no ok / no "no". */
export function pickDelivery(vendorOrders: unknown): { vendorCode: string; orderId: string; li: number; di: number } | null {
  for (const [code, orders] of entriesOf(vendorOrders)) {
    if (!KEY_OK.test(code)) continue;
    for (const [orderId, o] of entriesOf(orders)) {
      if (!KEY_OK.test(orderId) || isFlowOrder(o) || o.status === 'Cancelled') continue;
      const lines = listOf(o.lines);                                 // same order as the action's voLines
      for (let li = 0; li < lines.length; li++) {
        const l = lines[li];
        if (!l || l.cancelled) continue;
        const dels = listOf(l.deliveries);                           // same order as the action's voDels
        for (let di = 0; di < dels.length; di++) {
          const d = dels[di];
          if (!vlOk(d) && !d.no && num(d.qty) > 0) return { vendorCode: code, orderId, li, di };
        }
      }
    }
  }
  return null;
}

/** qc-pass: a Job Work row received on/after 05/10/2026 with pieces still waiting — worked out by the action's own rule. */
export function pickQcRow(baseData: unknown, qcChecks: unknown, nowMs: number): { baseId: string; wait: number } | null {
  const base: Record<string, any> = {};
  for (const [k, r] of entriesOf(baseData)) if (KEY_OK.test(k) && (r.id == null || String(r.id) === k) && String(r.sku || '').trim()) base[k] = r;
  const checks = entriesOf(qcChecks).map(([k, c]) => ({ ...c, id: c.id || k }));
  const e = inboxEntries(base, {}, checks, nowMs).find(x => x.wait > 0 && num(x.r.receivedPieces) > 0);
  return e ? { baseId: String(e.r.id), wait: e.wait } : null;
}

/** job-work-correction ask: a row with a karigar and ≥1 issued, figures that add up, no pending request, remarks that would change. */
export function pickJwcRow(baseData: unknown, jwReqs: unknown, newRemarks: string): { rowId: string } | null {
  const pending = new Set(entriesOf(jwReqs).filter(([, q]) => q.status === 'pending').map(([, q]) => String(q.rowId)));
  for (const [k, r] of entriesOf(baseData)) {
    if (!KEY_OK.test(k) || pending.has(k) || !String(r.empName || '').trim()) continue;
    const iss = num(r.issuePieces), recv = num(r.receivedPieces), rej = num(r.rejectionPieces);
    if (!(iss >= 1) || recv < 0 || rej < 0 || recv + rej > iss) continue;
    if (String(r.remarks ?? '').trim() === newRemarks) continue;
    return { rowId: k };
  }
  return null;
}
