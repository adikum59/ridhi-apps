/* VENDOR ORDER REQUESTS (screen key vreq), WORKED OUT BY THE SERVER. Read only.
 *
 * The page (Replenish-App/src/app/vendors/orders/vendor-order-requests.js, renderVrq / vrqFiltered / vrqStage / vrqSkuTotals) reads
 * every request (pt_vendorOrderReqs) AND every vendor order, then in the browser: finds the vendor order each approved request
 * became, reads its progress live (sent / owed / %), decides the request's stage (pending / open / done / rejected), counts the four
 * tiles, filters, sorts (pending first, newest first) and, for the downloads, adds the request lines up per work + SKU. The server
 * does the same from its registers with rules-biz/vendor-orders.ts (the same voSummary the Vendor Orders read uses).
 *
 * `who` is the signed-in email: it is the "raised by me" filter. The approve / withdraw buttons depend on the person's rights
 * and stay on the page. Staff only: a signed-in vendor is refused.
 *
 * Page quirks kept: a request's order is found by id (and the vendor it was sent to), first one in register order; a line with no
 * lineId matches the first order line that also has none; the work list is only what the data holds (the page adds its own fixed
 * list of services, which is not on the server). Never throws; a broken figure refuses the whole answer. */

import { voLines, voQty, voDone, voWant, voSummary, voServiceOf, voKind, obUC, ptList, flattenVendorOrders, VendorNames,
  mustBeFinite, todayIst, type Obj, type OrderSummary } from '../rules-biz/vendor-orders.ts';
import { FreshRegs, staffOnly, whole, textIn, deadline, type KitDeps } from './vendor-read-kit.ts';

export const vendorOrderRequestsPaths: string[] = ['pt_vendorOrderReqs', 'pt_vendorOrders', 'pt_vendorMap', 'pt_masters', 'pt_vendorByEmail'];

export const MAX_LIMIT = 2000;
export const DEFAULT_LIMIT = 500;
export const MAX_SKU_ROWS = 5000;
const WORK_MS = 10_000;

export const STAGES = ['pending', 'open', 'done', 'rejected'] as const;
export type Stage = typeof STAGES[number];
export const STAGE_LABEL: Record<Stage, string> = { pending: 'Waiting for approval', open: 'With the vendor', done: 'Completed', rejected: 'Rejected / withdrawn' };

export interface VrqQuery { status: '' | Stage; kpi: '' | Stage; work: string; vendor: string; who: '' | 'me'; q: string; skuTotals: boolean; offset: number; limit: number }

export function checkVrqQuery(x: unknown): { q: VrqQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Obj;
  const status = o.status == null ? '' : String(o.status).trim(), kpi = o.kpi == null ? '' : String(o.kpi).trim();
  if (status !== '' && !(STAGES as readonly string[]).includes(status)) return { error: `status must be one of ${STAGES.join(', ')}.` };
  if (kpi !== '' && !(STAGES as readonly string[]).includes(kpi)) return { error: `kpi must be one of ${STAGES.join(', ')}.` };
  const work = textIn(o.work, 'work', 80), vendor = textIn(o.vendor, 'vendor', 60), q = textIn(o.q, 'The search');
  for (const t of [work, vendor, q]) if ('err' in t) return { error: t.err };
  const who = o.who == null || o.who === '' ? '' : String(o.who).trim();
  if (who !== '' && who !== 'me') return { error: 'who must be "me" (or left out).' };
  if (o.skuTotals != null && typeof o.skuTotals !== 'boolean') return { error: 'skuTotals must be true or false.' };
  const offset = whole(o.offset, 0, 0, 1_000_000, 'offset'), limit = whole(o.limit, DEFAULT_LIMIT, 1, MAX_LIMIT, 'limit');
  if (typeof offset === 'string') return { error: offset };
  if (typeof limit === 'string') return { error: limit };
  return { q: { status: status as '' | Stage, kpi: kpi as '' | Stage, work: (work as { v: string }).v, vendor: (vendor as { v: string }).v, who: who as '' | 'me',
    q: (q as { v: string }).v.toLowerCase(), skuTotals: o.skuTotals === true, offset, limit } };
}

export interface VrqView { reqs: Obj[]; orders: Obj[]; byId: Map<unknown, Obj[]>; names: VendorNames; byEmail: unknown; vendorMap: unknown }

export function buildVrqView(data: Record<string, any>): VrqView {
  const reqs = ptList(data.pt_vendorOrderReqs).filter(r => r && r.id);
  const orders = flattenVendorOrders(data.pt_vendorOrders);
  const byId = new Map<unknown, Obj[]>();
  for (const o of orders) { if (!o) continue; const l = byId.get(o.id); if (l) l.push(o); else byId.set(o.id, [o]); }
  return { reqs, orders, byId, names: new VendorNames(data.pt_masters, data.pt_vendorMap), byEmail: data.pt_vendorByEmail, vendorMap: data.pt_vendorMap };
}

const vrqUnit = (r: Obj): 'm' | 'pcs' => (r && r.orderType === 'running' ? 'm' : 'pcs');
const vrqTotal = (r: Obj): number => voLines(r).filter(l => !l.cancelled).reduce((s, l) => s + voQty(r, l), 0);
const vrqWanted = (r: Obj): string => voLines(r).map(l => voWant(l)).filter(Boolean).sort()[0] || '';
const vrqItem = (l: Obj): string => (voKind(l) === 'running'
  ? [l.fabricType, l.color, l.printDirection ? 'print ' + l.printDirection : ''].filter(Boolean).join(' · ')
  : '[' + l.sku + '] ' + [l.articleType, l.articleSubtype, l.color, l.size].filter(Boolean).join(' · '));

/** The vendor order an approved request became, read live; null when it has not become one. */
export function vrqOrder(v: VrqView, r: Obj): Obj | null {
  if (!r || !r.vendorOrderId) return null;
  return (v.byId.get(r.vendorOrderId) || []).find(o => !r.sentTo || String(o.vendorCode) === String(r.sentTo)) || null;
}

/** Where a request stands. */
export function vrqStage(v: VrqView, r: Obj, summaryOf: (o: Obj) => OrderSummary): Stage | '' {
  if (!r) return '';
  if (r.status === 'pending') return 'pending';
  if (r.status === 'rejected' || r.status === 'withdrawn') return 'rejected';
  const o = vrqOrder(v, r);
  if (!o) return 'open';
  if (o.status === 'Cancelled' || o.status === 'Received') return 'done';
  return summaryOf(o).owed > 0 ? 'open' : 'done';
}

export function buildVrq(v: VrqView, q: VrqQuery, me: string, todayIso: string, check: () => void = () => {}) {
  const cache = new Map<Obj, OrderSummary>();
  const summaryOf = (o: Obj): OrderSummary => { let s = cache.get(o); if (!s) { check(); s = voSummary(o, todayIso); cache.set(o, s); } return s; };
  const stageOf = (r: Obj) => vrqStage(v, r, summaryOf);
  const nameOf = (c: unknown) => v.names.name(c);
  const all = v.reqs.slice();
  const meL = me.toLowerCase();
  const base = all.filter(r => (!q.work || voServiceOf(r) === q.work)
    && (!q.vendor || String(r.sentTo || r.vendorCode) === q.vendor)
    && (q.who !== 'me' || String(r.requestedBy || '').toLowerCase() === meL)
    && (!q.q || [r.reqNo, r.vendorOrderNo, r.vendorName, r.sentToName, nameOf(r.vendorCode), r.service, r.requestedBy, r.why, r.notes].join(' ').toLowerCase().includes(q.q)
      || voLines(r).some(l => [l.sku, l.fabricType, l.color, l.articleType, l.articleSubtype].join(' ').toLowerCase().includes(q.q))));
  const shown = base.filter(r => (!q.status || stageOf(r) === q.status) && (!q.kpi || stageOf(r) === q.kpi))
    .sort((a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1)
      || String(b.requestedAt || '').localeCompare(String(a.requestedAt || '')));
  const counts = { pending: 0, open: 0, done: 0, rejected: 0 } as Record<Stage, number>;
  for (const r of base) { const s = stageOf(r); if (s) counts[s]++; }
  const pendingWaiting = base.filter(r => r.status === 'pending').length;

  const rows = shown.map(r => {
    const st = stageOf(r) as Stage, o = vrqOrder(v, r), unit = vrqUnit(r);
    let progress: Obj | null = null;
    if (r.status === 'approved') {
      if (o) { const sm = summaryOf(o); progress = { found: true, orderNo: String(o.orderNo || ''), orderStatus: String(o.status || 'Placed'), unit, ordered: sm.ordered, done: sm.done, owed: sm.owed, pct: sm.pct }; }
      else progress = { found: false, orderNo: String(r.vendorOrderNo || '') };
    }
    const moved = r.sentTo && String(r.sentTo) !== String(r.vendorCode);
    const total = vrqTotal(r);
    mustBeFinite(`request ${String(r.reqNo || r.id).slice(0, 40)}`, total, voLines(r).length, ...(progress && progress.found ? [progress.ordered, progress.done, progress.owed, progress.pct] : []));
    return { id: String(r.id), reqNo: String(r.reqNo || r.id), status: String(r.status || ''), stage: st, stageLabel: r.status === 'withdrawn' ? 'Withdrawn' : STAGE_LABEL[st],
      requestedAt: String(r.requestedAt || ''), requestedBy: String(r.requestedBy || ''), service: voServiceOf(r), orderType: String(r.orderType || ''), unit,
      vendorShown: moved ? String(r.sentToName || nameOf(r.sentTo)) : String(r.vendorName || nameOf(r.vendorCode)),
      askedOf: moved ? String(r.vendorName || nameOf(r.vendorCode)) : '', lines: voLines(r).length, total, wanted: vrqWanted(r),
      rejectReason: String(r.rejectReason || ''), why: String(r.why || ''), progress };
  });

  const works = [...new Set(all.map(voServiceOf))];
  const vendors = [...new Set(all.map(r => String(r.sentTo || r.vendorCode || '')).filter(Boolean))].map(c => ({ code: c, name: nameOf(c) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  let skuTotals: Obj[] | undefined;
  if (q.skuTotals) {
    const lines: Obj[] = [];
    for (const r of shown) {
      const o = vrqOrder(v, r), st = stageOf(r), unit = vrqUnit(r);
      const closed = !!(o && (o.status === 'Cancelled' || o.status === 'Received'));
      voLines(r).forEach(l => {
        const x = o ? voLines(o).find(y => y && y.lineId === l.lineId) || null : null;
        const cancelled = !!(l.cancelled || (x && x.cancelled) || (o && o.status === 'Cancelled'));
        const qty = x ? voQty(o!, x) : voQty(r, l), sent = x ? voDone(x) : 0;
        lines.push({ r, l, st, unit, cancelled, qty, sent, bal: cancelled || closed ? 0 : Math.max(0, qty - sent),
          sku: voKind(l) === 'running' ? '' : String(l.sku || '').trim(), item: vrqItem(l), work: voServiceOf(r),
          vendor: r.sentToName || r.vendorName || nameOf(r.sentTo || r.vendorCode) });
      });
    }
    const m = new Map<string, Obj>();
    for (const x of lines) {
      if (x.cancelled || x.st === 'rejected') continue;
      const key = x.work + '|' + (x.sku ? 'S|' + obUC(x.sku) : 'R|' + x.item) + '|' + x.unit;
      let t = m.get(key);
      if (!t) m.set(key, t = { work: x.work, sku: x.sku, item: x.item, unit: x.unit, l: x.l, given: 0, sent: 0, bal: 0, asked: 0, reqs: new Set<string>(), vend: new Set<string>() });
      if (x.st === 'pending') t.asked += x.qty; else { t.given += x.qty; t.sent += x.sent; t.bal += x.bal; }
      t.reqs.add(x.r.reqNo || x.r.id); if (x.vendor) t.vend.add(x.vendor);
    }
    const list = [...m.values()].sort((a, b) => a.work.localeCompare(b.work) || b.given - a.given || a.item.localeCompare(b.item));
    if (list.length > MAX_SKU_ROWS) throw new Error(`the SKU totals have ${list.length} rows, more than this read gives (${MAX_SKU_ROWS}); narrow the question`);
    skuTotals = list.map(t => { mustBeFinite('a SKU total', t.given, t.sent, t.bal, t.asked);
      return { work: t.work, sku: t.sku, item: t.item, article: t.l.articleType || t.l.fabricType || '', subtype: t.l.articleSubtype || '', colour: t.l.color || '',
        size: t.l.size || '', unit: t.unit, given: t.given, sent: t.sent, bal: t.bal, asked: t.asked, requests: [...t.reqs], vendors: [...t.vend] }; });
  }
  return { all: all.length, rows, counts, pendingWaiting, works, vendors, skuTotals };
}

export class VendorOrderRequestsService {
  private d: KitDeps;
  private regs: FreshRegs<VrqView>;
  constructor(d: KitDeps) { this.d = d; this.regs = new FreshRegs(d, buildVrqView); }

  /** Never throws. `who` = the signed-in email: it decides the "raised by me" filter. */
  async query(raw: unknown, who?: string) {
    try {
      const chk = checkVrqQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.regs.current();
      const no = await staffOnly(this.d, who, { pt_vendorByEmail: cur.value.byEmail, pt_vendorMap: cur.value.vendorMap });
      if (no) return { ok: false as const, error: no };
      const now = (this.d.now || Date.now)();
      const a = buildVrq(cur.value, q, String(who), todayIst(now), deadline(WORK_MS));
      return { ok: true as const, at: new Date(cur.at).toISOString(), all: a.all, total: a.rows.length, offset: q.offset, counts: a.counts, pendingWaiting: a.pendingWaiting,
        rows: a.rows.slice(q.offset, q.offset + q.limit), works: a.works, vendors: a.vendors, ...(a.skuTotals ? { skuTotals: a.skuTotals } : {}) };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
