/**
 * VENDOR DELIVERIES (the "History — what printers have sent" log) — page rules, server copy.
 *
 * From Replenish-App/src/app/vendors/orders/day-by-day.js (voDayOf, voDayKey, voFabWidthM, fabWidthMap, voSqm, voSizeSqm, voLogRows)
 * and vendors/orders/accept-delivery.js (vlogApply, vlInHand, vlOver). Pure: no database, no clock. Odd corners copied on purpose
 * (a date like "31/08//2026" is read, not dropped; a delivery counts its accepted figure once accepted).
 *
 * NOT here: the Production-flow preview's extra receipts (flowVlogRows).
 */

import { voLines, voDels, vlOk, voRunning, voUnit, obUC, ptList, isObj, type Obj, type VendorNames } from './vendor-orders.ts';
import { voIsPrinting } from './vendor-orders.ts';

/** Dates as they are in the data: "yyyy-mm-dd..." or day/month/year with stray spaces, one-digit parts, double slashes. '' = unreadable. */
export function voDayOf(raw: unknown): string {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return iso[3] + '/' + iso[2] + '/' + iso[1];
  const parts = s.split('/').map(x => x.trim()).filter(x => x !== '');
  if (parts.length < 3) return '';
  const d = parseInt(parts[0]!, 10), m = parseInt(parts[1]!, 10), y = parseInt(parts[2]!, 10);
  if (!(d >= 1 && d <= 31 && m >= 1 && m <= 12 && y >= 1900)) return '';
  return String(d).padStart(2, '0') + '/' + String(m).padStart(2, '0') + '/' + y;
}
/** Sortable form of a day-first date. */
export const voDayKey = (day: string): string => { const p = String(day).split('/'); return p.length === 3 ? p[2]! + p[1]! + p[0]! : ''; };

/** What the cloth master knows: fabric name or code (lower case) → width in inches. */
export function fabWidthMap(masters: unknown): Map<string, number> {
  const m = new Map<string, number>();
  ptList(isObj(masters) ? masters.fabricType : null).forEach(r => {
    const w = parseFloat(r && r.widthIn);
    if (!(w > 0)) return;
    [r.desc, r.code].forEach(x => { const k = String(x || '').trim().toLowerCase(); if (k) m.set(k, w); });
  });
  return m;
}

export interface SqmCtx { fab: Map<string, number>; mdbOf: (sku: unknown) => Obj | undefined }

/** Width of a cloth in metres: the master's width, else the number at the end of its name ("Sheeting 62"), else 0. */
export function voFabWidthM(ctx: SqmCtx, fabric: unknown): number {
  const fed = ctx.fab.get(String(fabric || '').trim().toLowerCase()) || 0;
  if (fed > 0) return fed * 0.0254;
  const m = String(fabric || '').match(/(\d{2,3})\s*$/);
  const inch = m ? +m[1]! : 0;
  return inch > 0 ? inch * 0.0254 : 0;
}
/** A tablecloth's or runner's own size in square metres ("60x90", "110 Round"), else null. */
export function voSizeSqm(m: Obj | null | undefined): number | null {
  if (!m || !/tablecloth|runner/i.test(String(m.articleType || '') + ' ' + String(m.subtype || ''))) return null;
  const z = String(m.size || '').trim();
  const r = z.match(/^(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/i);
  if (r) return (+r[1]!) * (+r[2]!) * 0.00064516;
  const d = z.match(/^(\d+(?:\.\d+)?)\s*(?:"|in)?\s*(?:round)?$/i);
  return d && (/round/i.test(z) || /round/i.test(String(m.subtype || ''))) ? (+d[1]!) * (+d[1]!) * 0.00064516 : null;
}
/** Square metres of cloth in a quantity, null when it cannot honestly be worked out. */
export function voSqm(ctx: SqmCtx, r: { run: boolean; fabric?: unknown; sku?: unknown }, qty: unknown): number | null {
  const q = parseFloat(qty as string) || 0;
  if (!(q > 0)) return null;
  if (r.run) { const w = voFabWidthM(ctx, r.fabric); return w ? q * w : null; }
  const m = ctx.mdbOf(r.sku);
  if (!m) return null;
  const a = voSizeSqm(m);
  if (a) return q * a;
  const cons = parseFloat(m.consumption) || 0;
  const w = voFabWidthM(ctx, m.fabric);
  if (!cons || !w) return null;
  return q * cons * w;
}

/** SKU → first master row (the page's mdbIndex). */
export function mdbIndex(rows: unknown): (sku: unknown) => Obj | undefined {
  const m = new Map<string, Obj>();
  ptList(rows).forEach(r => { if (r && r.sku) { const k = obUC(r.sku); if (!m.has(k)) m.set(k, r); } });
  return sku => m.get(obUC(sku));
}

export interface LogRow {
  day: string; key: string; raw: string; li: number; di: number; del: Obj; ok: Obj | null; key2: string; vendorCode: string; vendor: string;
  orderNo: string; id: unknown; run: boolean; unit: 'm' | 'pcs'; printing: boolean; sku: string; fabric: string; colour: string; what: string;
  qty: number; by: string; at: string;
}

/** Every recorded delivery, one row each (voLogRows). */
export function voLogRows(orders: readonly Obj[], names: VendorNames, check: () => void = () => {}): LogRow[] {
  const out: LogRow[] = [];
  orders.forEach(o => {
    check();
    const run = voRunning(o);
    voLines(o).forEach((l: Obj, li) => {
      voDels(l).forEach((d: Obj, di) => {
        const qty = parseFloat(d.qty) || 0;
        if (!qty) return;
        const day = voDayOf(d.date);
        out.push({
          day, key: voDayKey(day), raw: String(d.date || ''), li, di, del: d, ok: (d.ok && isFinite(parseFloat(d.ok.qty))) ? d.ok : null,
          key2: o.vendorCode + '/' + o.id + '/' + li + '/' + di, vendorCode: o.vendorCode, vendor: names.name(o.vendorCode),
          orderNo: o.orderNo || o.id, id: o.id, run, unit: voUnit(o),
          printing: /print/i.test(String(names.category(o.vendorCode) || '')) && (!o.service || voIsPrinting(o)),
          sku: l.sku || '', fabric: run ? (l.fabricType || '') : '', colour: l.color || '',
          what: run ? [l.fabricType, l.color, l.printDirection].filter(Boolean).join(' · ')
                    : [l.articleSubtype || l.articleType, l.color, l.size].filter(Boolean).join(' · '),
          qty, by: d.by || '', at: d.at || '',
        });
      });
    });
  });
  return out;
}

export interface LogFilter { vendor: string; type: string; from: string; to: string; q: string; state: string }

/** The filter bar (vlogApply). from / to are yyyy-mm-dd; rows carry day-first dates, both compared as yyyymmdd. */
export function vlogApply(rows: readonly LogRow[], f: LogFilter): LogRow[] {
  const isoKey = (s: string): string => String(s || '').slice(0, 10).replace(/-/g, '');
  const from = isoKey(f.from), to = isoKey(f.to);
  return rows.filter(r => {
    if (f.vendor && r.vendorCode !== f.vendor) return false;
    if (f.type && (r.run ? 'running' : 'cut') !== f.type) return false;
    if (from || to) { if (!r.key) return false;
      if (from && r.key < from) return false;
      if (to && r.key > to) return false; }
    if (f.state === 'pending' && r.ok) return false;
    if (f.state === 'accepted' && !r.ok) return false;
    if (f.state === 'short' && !(r.ok && (parseFloat(r.ok.qty) || 0) < r.qty)) return false;
    if (f.state === 'returned' && !(r.ok && (parseFloat(r.ok.rej) || 0) > 0)) return false;
    if (f.state === 'never' && !(r.del && r.del.no && !r.ok)) return false;
    if (f.state === 'pending' && r.del && r.del.no && !r.ok) return false;
    if (f.q && ![r.vendor, r.orderNo, r.sku, r.what, r.day, r.by].join(' ').toLowerCase().includes(f.q)) return false;
    return true;
  });
}

/** How much more was taken in than the printer wrote on the challan (vlOver). */
export const vlOver = (d: Obj): number => {
  const k = vlOk(d); if (!k) return 0;
  const got = (parseFloat(k.qty as string) || 0) + (parseFloat((k as Obj).rej) || 0);
  return Math.max(0, got - (parseFloat(d && d.qty) || 0));
};
/** The pieces actually in hand for a delivery: what was kept once accepted, what the printer says until then (vlInHand). */
export const vlInHand = (r: { ok: Obj | null; qty: number }): number => (r && r.ok) ? (parseFloat(r.ok.qty) || 0) : (parseFloat(r && (r.qty as any)) || 0);
