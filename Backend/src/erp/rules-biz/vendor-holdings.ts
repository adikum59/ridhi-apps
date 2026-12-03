/**
 * VENDOR HOLDINGS — what each vendor / printer holds for each order line: given minus returned.
 *
 * Server copy of the page rule ordVendorAlloc() in Replenish-App/src/app/orders/vendor-holdings.js
 * (with its helpers voLines, voDels, voKind, vlOk, obUC, ptDtMs). Pure: no database, no clock, no cache.
 * The answer must match the page exactly, so the odd corners (raw keys on order lines, uppercased keys
 * on vendor lines, parseFloat everywhere, no rounding) are copied on purpose, not tidied.
 *
 * Pieces only: running and custom lines are not part of it.
 */

export type VhDelivery = { ok?: { qty?: unknown; orders?: unknown } | null } & Record<string, unknown>;
export type VhLine = {
  sku?: unknown; qty?: unknown; kind?: unknown; cancelled?: unknown; shopKey?: unknown; shopOrderNo?: unknown;
  forOrders?: unknown; deliveries?: unknown; vendorDate?: unknown; deliveryDate?: unknown;
} & Record<string, unknown>;
export type VhVendorOrder = {
  status?: unknown; vendorCode?: unknown; orderNo?: unknown; id?: unknown; orderDate?: unknown; createdAt?: unknown;
  lines?: unknown;
} & Record<string, unknown>;
export type VhOrderLine = { orderNo: string; sku: string; qty: number; open: boolean; orderDate?: unknown } & Record<string, unknown>;

export type VhPart = { vendorCode: unknown; vpo: unknown; qty: number; back: number; stamped: boolean };
export type VhShare = { given: number; back: number; parts: VhPart[]; shared: boolean };

type Chunk = {
  vendorCode: unknown; vpo: unknown; left: number; backLeft: number;
  named: Map<string, number>; at: number; forOrders: unknown[];
};

/* ---- helpers, same behaviour as the page ---- */
export const obUC = (s: unknown): string => String(s == null ? '' : s).trim().toUpperCase();
const pf = (v: unknown): number => parseFloat(v as string);
const num0 = (v: unknown): number => pf(v) || 0;

/** Page ptDtMs: "d/m/yyyy[, hh:mm]" read as local time, else Date parse, else 0. */
export function ptDtMs(s: unknown): number {
  if (!s) return 0;
  const m = String(s).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (m) return new Date(+m[3]!, +m[2]! - 1, +m[1]!, +(m[4] || 0), +(m[5] || 0)).getTime();
  const d = new Date(String(s));
  const t = d.getTime();
  return isNaN(t) ? 0 : t;
}
const listOf = (v: unknown): unknown[] =>
  (Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v as object) : [])).filter(Boolean);
export const voLines = (o: VhVendorOrder): VhLine[] => listOf(o.lines) as VhLine[];
export const voDels = (l: VhLine): VhDelivery[] => listOf(l && l.deliveries) as VhDelivery[];
export const voKind = (l: VhLine | null | undefined): 'running' | 'custom' | 'cut' =>
  l && l.kind === 'running' ? 'running' : (l && l.kind === 'custom' ? 'custom' : 'cut');
export const vlOk = (d: VhDelivery | null | undefined): { qty?: unknown; orders?: unknown } | null =>
  (d && d.ok && isFinite(pf(d.ok.qty))) ? d.ok : null;

/** Step 1: the pile, per SKU, oldest chunk first. */
export function buildPile(vendorOrders: unknown): Map<string, Chunk[]> {
  const pile = new Map<string, Chunk[]>();
  (Array.isArray(vendorOrders) ? vendorOrders : []).forEach((o0: unknown) => {
    const o = o0 as VhVendorOrder | null;
    if (!o || typeof o !== 'object' || o.status === 'Cancelled') return;
    voLines(o).forEach(l => {
      if (!l || typeof l !== 'object' || l.cancelled || voKind(l) !== 'cut' || l.shopKey || l.shopOrderNo) return;
      const sku = obUC(l.sku), qty = num0(l.qty);
      if (!sku || !(qty > 0)) return;
      const back = voDels(l).reduce((t, d) => { const ok = vlOk(d); return t + (ok ? num0(ok.qty) : 0); }, 0);
      if (!pile.has(sku)) pile.set(sku, []);
      const named = new Map<string, number>(); let namedLeft = Math.min(back, qty);
      voDels(l).forEach(d => {
        const ok = vlOk(d); if (!ok || !Array.isArray(ok.orders)) return;
        (ok.orders as unknown[]).forEach(f0 => {
          const f = f0 as { orderNo?: unknown; qty?: unknown } | null;
          const no = obUC(f && f.orderNo), q = Math.min(num0(f && f.qty), namedLeft);
          if (no && q > 0) { named.set(no, (named.get(no) || 0) + q); namedLeft -= q; }
        });
      });
      const namedTot = [...named.values()].reduce((a, b) => a + b, 0);
      pile.get(sku)!.push({
        vendorCode: o.vendorCode, vpo: o.orderNo || o.id,
        left: qty, backLeft: Math.min(back, qty) - namedTot, named,
        at: ptDtMs(o.orderDate) || Date.parse(String(o.createdAt || '')) || 0,
        forOrders: Array.isArray(l.forOrders) ? (l.forOrders as unknown[]) : [],
      });
    });
  });
  pile.forEach(v => v.sort((a, b) => a.at - b.at));
  return pile;
}

/**
 * The whole answer: "ORDERNO|SKU" → {given, back, parts, shared}. A line with nothing is absent
 * (consumers read it as null / 0). Bad input gives an empty map, never a throw.
 */
export function vendorAlloc(vendorOrders: unknown, orderLines: unknown): Map<string, VhShare> {
  const map = new Map<string, VhShare>();
  const lines = (Array.isArray(orderLines) ? orderLines : [])
    .filter((r: unknown) => r && typeof r === 'object') as VhOrderLine[];
  const pile = buildPile(vendorOrders);
  const want = new Map<string, VhOrderLine[]>();
  lines.forEach(r => { if (!pile.has(r.sku)) return; if (!want.has(r.sku)) want.set(r.sku, []); want.get(r.sku)!.push(r); });
  const when = (r: VhOrderLine): number => ptDtMs(r.orderDate) || 0;
  want.forEach((rows, sku) => {
    const open = rows.filter(r => r.open).sort((a, b) => when(a) - when(b));
    const shut = rows.filter(r => !r.open).sort((a, b) => when(b) - when(a));
    const chunks = pile.get(sku)!;
    const partsOf = new Map<VhOrderLine, VhPart[]>(), gave = new Map<Chunk, Map<VhOrderLine, number>>();
    const give = (r: VhOrderLine, c: Chunk, take: number, stamped: boolean): void => {
      const nb = Math.min(take, c.named.get(r.orderNo) || 0);
      if (nb) c.named.set(r.orderNo, c.named.get(r.orderNo)! - nb);
      const ub = Math.min(take - nb, c.backLeft), back = nb + ub;
      c.left -= take; c.backLeft -= ub;
      if (!gave.has(c)) gave.set(c, new Map());
      gave.get(c)!.set(r, (gave.get(c)!.get(r) || 0) + take);
      if (!partsOf.has(r)) partsOf.set(r, []);
      partsOf.get(r)!.push({ vendorCode: c.vendorCode, vpo: c.vpo, qty: take, back, stamped });
    };
    const gaveFrom = (r: VhOrderLine, c: Chunk): number => (gave.get(c) && gave.get(c)!.get(r)) || 0;
    // (a) named deliveries
    chunks.forEach(c => c.named.forEach((q, no) => {
      const r = rows.find(x => x.orderNo === no);
      if (!r) { c.backLeft += q; c.named.delete(no); return; }
      const take = Math.min(q, c.left);
      if (take > 0) give(r, c, take, true);
    }));
    // (b) forOrders stamps
    chunks.forEach(c => c.forOrders.forEach(f0 => {
      const f = (f0 && typeof f0 === 'object' ? f0 : {}) as { orderNo?: unknown; qty?: unknown };
      const r = rows.find(x => x.orderNo === obUC(f.orderNo));
      const take = r ? Math.min(num0(f.qty) - gaveFrom(r, c), c.left) : 0;
      if (r && take > 0) give(r, c, take, true);
    }));
    // (c) sharing
    const held = (r: VhOrderLine): number => (partsOf.get(r) || []).reduce((t, p) => t + p.qty, 0);
    open.concat(shut).forEach(r => {
      let need = r.qty - held(r);
      for (const c of chunks) {
        if (!(need > 0)) break;
        if (!(c.left > 0)) continue;
        const take = Math.min(need, c.left);
        give(r, c, take, false); need -= take;
      }
    });
    partsOf.forEach((parts, r) => map.set(r.orderNo + '|' + r.sku, {
      given: parts.reduce((t, p) => t + p.qty, 0), back: parts.reduce((t, p) => t + p.back, 0), parts,
      shared: rows.length > 1 && parts.some(p => !p.stamped),
    }));
  });
  return map;
}

/** Page ordVendorOf: one line's share, or null. */
export const vendorOf = (alloc: Map<string, VhShare>, orderNo: unknown, sku: unknown): VhShare | null =>
  alloc.get(obUC(orderNo) + '|' + obUC(sku)) || null;

/** What the vendor holds for the line: given - back (null share = 0). */
export const holding = (v: VhShare | null): number => (v ? v.given - v.back : 0);

/**
 * Page ordVendorShown, display only, with the flow figures handed in. `flow` is the line's challan state
 * (s from flowRows) and `printerCode` the planned printer; when either is missing, the raw share stands.
 */
export function vendorShown(
  v: VhShare | null,
  flow: { printed?: unknown; fromStock?: unknown; po?: unknown; challan?: unknown; given: number; back: number } | null | undefined,
  printerCode: string = '',
): (VhShare & { onChallan?: boolean }) | null {
  const s = flow;
  if (!s || !s.printed || s.fromStock || !(s.po || s.challan) || (v && v.back >= s.back)) return v;
  const base: VhShare = { parts: printerCode ? [{ vendorCode: printerCode, vpo: 'RFD challan', qty: s.given, back: s.back, stamped: true }] : [], shared: false, given: 0, back: 0 };
  return Object.assign(base, v || {}, { given: Math.max(v ? v.given : 0, s.given), back: s.back, onChallan: true });
}
