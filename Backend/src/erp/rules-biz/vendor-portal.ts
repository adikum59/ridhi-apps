/**
 * THE VENDOR'S OWN PORTAL — page rules, server copy.
 *
 * From Replenish-App/src/app/vendors/portal/vendor-portal.js: vpPortalRows, voWhenMs, vpVisible, vpIsShop / vpIsPpcShop / vpIsCustom,
 * vpQty, vpVs* (the batches the printer says it sent), vpRej* (what the office rejected), vpSentKept, vpRecvOf, vpRecvAll,
 * vpLineIsDone / vpLineIsVs / vpLineIsHist, vpPartOk, vpOrderMatches, vpQOk, vpHistRows, vpCustKpis and the strip of renderVp.
 * Pure: no database, no clock (today is handed in). Reuses rules-biz/vendor-orders.ts (voDone, voDueOf, voLines ...).
 *
 * THE PRINTER'S OWN SIGN-IN ONLY. The page also reads the office's RFD challans (flowChIndex) when somebody from the office looks
 * "as a printer"; a printer's own sign-in cannot read them, and this port is that view: what was received comes from the vendor
 * order's deliveries, or the copy the office writes onto the order (flowProg.items).
 */

import { voLines, voDels, vlOk, vlNo, voDone, voDueOf, voProm, voParts, obUC, ptDtMs, type Obj, type DueOf } from './vendor-orders.ts';
import { voDayOf } from './vendor-deliveries.ts';

export const vpQty = (o: Obj, l: Obj): number => { const n = parseFloat(o.orderType === 'running' ? l.meters : l.qty); return isFinite(n) ? n : 0; };

/** Off the printer's portal, not off the books. */
export const vpPortalRows = (rows: readonly Obj[]): Obj[] => (rows || []).filter(o => !(o && o.portalHidden === true));

/** When an order was raised, as a number that sorts: createdAt, else the day-first orderDate. */
export function voWhenMs(o: Obj): number {
  const iso = String((o && o.createdAt) || '').trim();
  if (iso) { const t = Date.parse(iso); if (isFinite(t)) return t; }
  const d = ptDtMs((o && o.orderDate) || '');
  return isFinite(d) && d ? d : 0;
}

/** The orders a printer is shown, oldest first: no cancelled or pending-approval order, one per order number (the newest wins). */
export function vpVisible(rows: readonly Obj[]): Obj[] {
  const seen = new Set<string>(), kept: Obj[] = [];
  (rows || [])
    .filter(o => o && o.status !== 'Pending Approval' && o.status !== 'Cancelled')
    .slice()
    .sort((a, b) => voWhenMs(b) - voWhenMs(a))
    .forEach(o => {
      const k = String(o.orderNo || o.id || '').trim().toUpperCase();
      if (k && seen.has(k)) return;
      if (k) seen.add(k);
      kept.push(o);
    });
  return kept.sort((a, b) => voWhenMs(a) - voWhenMs(b) || String(a.orderNo || '').localeCompare(String(b.orderNo || '')));
}

const forOrdersOf = (l: Obj): unknown[] => ((l && Array.isArray(l.forOrders) ? l.forOrders : []) as Obj[]).map(x => x && x.orderNo).filter(Boolean);
export const vpIsShop = (o: Obj): boolean => String((o && o.demandSource) || '') === 'shopify';
export const vpIsPpcShop = (o: Obj): boolean => String((o && o.demandSource) || '') === 'ppc' && (/shopify/i.test(String(o.channel || ''))
  || voLines(o).some(l => (l && Array.isArray(l.forOrders) ? l.forOrders : []).some((x: Obj) => /^(SHP|ONL)-/i.test(String((x && x.orderNo) || '')))));
export const vpIsCustom = (o: Obj): boolean => vpIsShop(o) || vpIsPpcShop(o);

const round2 = (n: number): number => Math.round(n * 100) / 100;
const fabKey = (v: unknown): string => String(v || '').trim().toUpperCase();

/* ---- what the printer says it sent (batches in o.vSent) and what the office rejected (o.vRej) ---- */
const vsAllCache = new WeakMap<object, Obj[]>(), idsCache = new WeakMap<object, Set<unknown>>();
const vpVsKey = (run: boolean, l: Obj): string => run ? [obUC(l.sku), fabKey(l.fabricType), String(l.printDirection || '').toLowerCase(), fabKey(l.color)].join('|') : obUC(l.sku);
function vpVsAll(o: Obj): Obj[] {
  let a = o && vsAllCache.get(o);
  if (!a) {
    a = Object.entries((o && o.vSent) || {}).filter(([, b]) => b && +(b as Obj).qty > 0).map(([key, b]) => Object.assign({ key }, b))
      .sort((x: Obj, y: Obj) => String(x.at).localeCompare(String(y.at)));
    if (o) vsAllCache.set(o, a);
  }
  return a;
}
export function vpVsOf(o: Obj, l: Obj): Obj[] {
  const run = o.orderType === 'running';
  let ids = idsCache.get(o);
  if (!ids) { ids = new Set(voLines(o).map(x => x && x.lineId).filter(Boolean)); idsCache.set(o, ids); }
  const k = vpVsKey(run, l);
  return vpVsAll(o).filter(b => (b.lineId && b.lineId === l.lineId) || (!ids!.has(b.lineId) && vpVsKey(run, b) === k));
}
export const vpVsRound = round2;
const vpVsCounts = (b: Obj): boolean => !b.removed && !b.rejected && (!b.ask || !!b.approved);
const vpVsWaits = (b: Obj): boolean => !!(b.ask && !b.approved && !b.rejected && !b.removed);
export const vpVsSum = (list: Obj[]): number => round2(list.filter(vpVsCounts).reduce((a, b) => a + (+b.qty || 0), 0));
export const vpVsWait = (list: Obj[]): number => round2(list.filter(vpVsWaits).reduce((a, b) => a + (+b.qty || 0), 0));
export const vpVsRejected = (list: Obj[]): number => round2(list.filter(b => b.ask && b.rejected && !b.removed).reduce((a, b) => a + (+b.qty || 0), 0));
const vpVsApproved = (list: Obj[]): number => round2(list.filter(b => b.ask && b.approved && !b.rejected && !b.removed).reduce((a, b) => a + (+b.qty || 0), 0));
/** What is ordered on the line, with any extra an admin has approved. */
export const vpOrdOf = (o: Obj, l: Obj): number => round2(vpQty(o, l) + vpVsApproved(vpVsOf(o, l)));
const rejCache = new WeakMap<object, Obj[]>();
function vpRejAll(o: Obj): Obj[] {
  let a = o && rejCache.get(o);
  if (!a) {
    a = Object.entries((o && o.vRej) || {}).filter(([, r]) => r && +(r as Obj).qty > 0).map(([key, r]) => Object.assign({ key }, r))
      .sort((x: Obj, y: Obj) => String(x.at).localeCompare(String(y.at)));
    if (o) rejCache.set(o, a);
  }
  return a;
}
export const vpRejOf = (o: Obj, l: Obj): Obj[] => vpRejAll(o).filter(r => (r.lineId ? r.lineId === l.lineId : obUC(r.sku) === obUC(l.sku)));
export const vpRejSum = (list: Obj[]): number => round2(list.reduce((a, r) => a + (+r.qty || 0), 0));
/** What the printer sent that still counts: its batches, less what was rejected. */
export const vpSentKept = (o: Obj, l: Obj): number => round2(Math.max(0, vpVsSum(vpVsOf(o, l)) - vpRejSum(vpRejOf(o, l))));

/* ---- what has reached the office: the deliveries, or the copy the office writes onto the order ---- */
const recvCnt = new WeakMap<object, { lines: unknown; cnt: Record<string, number> }>();
const vpRecvKey = (p: unknown): string => { const [k, part] = String(p || '').split('|'); return part === 'ruffle' ? k + '~ruffle' : k!; };
function vpRecvCnt(o: Obj, l: Obj): Record<string, number> {
  const ls = o ? voLines(o) : [l], c = o && recvCnt.get(o);
  if (c && c.lines === o.lines) return c.cnt;
  const cnt: Record<string, number> = {}; ls.forEach(x => voParts(x).forEach(p => { const k = vpRecvKey(p); cnt[k] = (cnt[k] || 0) + 1; }));
  if (o) recvCnt.set(o, { lines: o.lines, cnt });
  return cnt;
}
export function vpRecvOf(l: Obj, o: Obj): { qty: number; how: string } {
  const vo = voDone(l) || 0;
  const parts: string[] = l ? (voParts(l).length ? voParts(l) : (l.flowKey ? [l.flowKey] : [])) : [];
  const share = (items: Obj): { qty: number; nos: unknown[]; how?: string } | null => {
    let q = 0, hit = false; const cnt = vpRecvCnt(o, l), nos: unknown[] = [];
    parts.forEach(p => { const k = vpRecvKey(p), e = items[k]; if (!e) return; hit = true; q += (+e.v || 0) / (cnt[k] || 1); if (e.no) nos.push(e.no); });
    return hit ? { qty: round2(q), nos: [...new Set(nos)] } : null;
  };
  let got: { qty: number; nos: unknown[]; how?: string } | null = null;
  if (!got && parts.length && o && o.flowProg && o.flowProg.items) {
    const items: Obj = {}; Object.entries(o.flowProg.items).forEach(([k, e]) => { if (e) items[k] = { v: (e as Obj).back }; });
    got = share(items); if (got) got.how = 'on our challan';
  }
  if (got && got.qty > vo) return { qty: got.qty, how: got.how || '' };
  return { qty: vo, how: vo ? 'on the vendor order' : '' };
}
export const vpRecvAll = (o: Obj, l: Obj): boolean => { const ord = Math.max(vpOrdOf(o, l), +(l && l.orderedTotal) || 0); return ord > 0 && vpRecvOf(l, o).qty >= ord - 0.01; };
const vpFullOf = (o: Obj, l: Obj): number => Math.max(vpQty(o, l), +(l && l.orderedTotal) || 0);

export const vpLineIsDone = (o: Obj, l: Obj): boolean => !!(l && (l.cancelled || ['Received', 'Cancelled'].indexOf((o && o.status) || '') >= 0
  || (vpQty(o, l) > 0 && vpFullOf(o, l) - voDone(l) <= 0) || (!vpIsCustom(o) && vpRecvAll(o, l))));
export const vpLineIsHist = (o: Obj, l: Obj): boolean => !!(l && !l.cancelled && vpIsCustom(o) && vpRecvAll(o, l) && vpVsSum(vpVsOf(o, l)) >= vpOrdOf(o, l) - 0.01 && !vpVsWait(vpVsOf(o, l)));
export const vpPendingRecv = (o: Obj, l: Obj): number => round2(Math.max(0, vpSentKept(o, l) - vpRecvOf(l, o).qty));
export const vpLineIsVs = (o: Obj, l: Obj): boolean => !!(l && !vpLineIsDone(o, l) && !vpLineIsHist(o, l) && vpQty(o, l) > 0 && vpPendingRecv(o, l) > 0.01);
/* PART-SENT STAYS IN BULK TOO (page, 7 Dec): a line with goods waiting to be received shows in Vendor sent AND stays in
 * Bulk / Custom while the printer still has some to send; sent in full, it leaves Bulk. */
export const vpStillToSend = (o: Obj, l: Obj): number => Math.max(0, vpVsRound(vpOrdOf(o, l) - vpSentKept(o, l)));
export const vpLineIsOpen = (o: Obj, l: Obj): boolean => !!(l && !vpLineIsDone(o, l) && !vpLineIsHist(o, l) && (!vpLineIsVs(o, l) || vpStillToSend(o, l) > 0.01));

export type Part = '' | 'open' | 'done' | 'vsent' | 'hist';
export const vpPartOk = (part: Part, o: Obj, l: Obj): boolean => !part || (part === 'done' ? vpLineIsDone(o, l)
  : part === 'vsent' ? vpLineIsVs(o, l) : part === 'hist' ? vpLineIsHist(o, l)
  : vpLineIsOpen(o, l));

export interface PortalFilter { status: string; type: string; q: string; from: string; to: string; at: string; sub: string; col: string; sz: string; pri: string }

const ptCi = (a: unknown, b: unknown): boolean => String(a == null ? '' : a).trim().toLowerCase() === String(b == null ? '' : b).trim().toLowerCase();
/** Does one line survive the attribute pickers? (voLineMatches) */
export function voLineMatches(l: Obj, f: PortalFilter): boolean {
  if (f.at && !ptCi(l.articleType, f.at)) return false;
  if (f.sub && !ptCi(l.articleSubtype, f.sub)) return false;
  if (f.col && !ptCi(l.color, f.col)) return false;
  if (f.sz && !ptCi(l.size, f.sz)) return false;
  if (f.pri && String(l.priority || '').trim().toUpperCase() !== f.pri) return false;
  return true;
}
const vpLineOn = (f: PortalFilter): boolean => !!(f.at || f.sub || f.col || f.sz || f.pri);
/** An order's date (day first as written) as yyyy-mm-dd, or ''. */
export const vpOrderIso = (o: Obj): string => { const m = String((o && o.orderDate) || '').match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  return m ? m[3] + '-' + m[2]!.padStart(2, '0') + '-' + m[1]!.padStart(2, '0') : (/^\d{4}-\d{2}-\d{2}/.test(String((o && o.orderDate) || '')) ? String(o.orderDate).slice(0, 10) : ''); };
const vpLineHay = (l: Obj): string => [l.sku, l.fabricType, l.color, l.printDirection, l.articleType, l.articleSubtype, l.size, ...forOrdersOf(l)].filter(Boolean).join(' ').toLowerCase();

/** Does this order survive the order-level filters? (vpOrderMatches) */
export function vpOrderMatches(o: Obj, f: PortalFilter): boolean {
  if (f.from || f.to) { const d = vpOrderIso(o); if (!d || (f.from && d < f.from) || (f.to && d > f.to)) return false; }
  if (f.status && String(o.status || 'Placed') !== f.status) return false;
  if (f.type && (o.orderType || 'cut') !== f.type) return false;
  if (f.q) {
    const hay = [o.orderNo, o.id, o.status, o.notes,
      ...voLines(o).flatMap(l => [l.sku, l.fabricType, l.color, l.printDirection, l.articleType, l.articleSubtype, l.size, ...forOrdersOf(l)])]
      .filter(Boolean).join(' ').toLowerCase();
    if (hay.indexOf(f.q) < 0) return false;
  }
  if (vpLineOn(f) && !voLines(o).some(l => voLineMatches(l, f))) return false;
  return true;
}
/** A search narrows the LINES too: when the words are found in some lines of an order only those count (vpQOk, "every due" form). */
export function vpQOk(o: Obj, l: Obj, q: string, hitsOf: (o: Obj) => Set<Obj>): boolean {
  if (!q || !o) return true;
  const hits = hitsOf(o);
  return !hits.size || hits.has(l);
}
export const searchHits = (q: string) => { const m = new WeakMap<object, Set<Obj>>();
  return (o: Obj): Set<Obj> => { let h = m.get(o); if (!h) { h = new Set(voLines(o).filter(x => x && vpLineHay(x).includes(q))); m.set(o, h); } return h; }; };

/** What this printer has recorded as sent, one row per delivery, oldest first (vpHistRows). */
export function vpHistRows(rows: readonly Obj[]): Obj[] {
  const out: Obj[] = [];
  (rows || []).forEach(o => {
    const run = o.orderType === 'running';
    voLines(o).forEach(l => {
      voDels(l).forEach((d: Obj) => {
        const sent = parseFloat(d && d.qty) || 0;
        if (!sent) return;
        const ok = vlOk(d) as Obj | null, no = vlNo(d);
        const kept = no ? 0 : (ok ? (parseFloat(ok.qty) || 0) : null);
        const beyond = ok ? (parseFloat(ok.beyond) || 0) : 0;
        out.push({
          date: String((d && d.date) || ''), day: voDayOf(d && d.date), orderNo: o.orderNo || o.id, run, unit: run ? 'm' : 'pcs',
          sku: run ? (l.fabricType || '') : (l.sku || ''),
          what: run ? [l.fabricType, l.color, l.printDirection].filter(Boolean).join(' · ') : [l.articleSubtype || l.articleType, l.color, l.size].filter(Boolean).join(' · '),
          sent, kept, no: !!no, ok: !!ok, beyond, short: kept === null ? 0 : Math.max(0, sent - kept - beyond),
          note: String((ok && ok.note) || (no && no.note) || ''), at: String((ok && ok.at) || (no && no.at) || (d && d.at) || ''),
        });
      });
    });
  });
  return out.sort((a, b) => String(a.day || a.date).localeCompare(String(b.day || b.date)));
}

export type Tab = 'bulk' | 'shop' | 'vsent' | 'done' | 'hist';
export const TABS: readonly Tab[] = ['bulk', 'shop', 'vsent', 'done', 'hist'];

export interface Strip {
  open: number; done: number; of: number;
  sentPcs: number; sentM: number; owedPcs: number; owedM: number;
  late: number; soon: number; wait: number; noDate: number;
}
export interface CustStrip { sent: [number, number]; recv: [number, number]; wait: [number, number]; histLines: number }

/** renderVp's counts and strip for one tab, from the printer's own (portal-visible) orders. */
export function portalTab(visible: readonly Obj[], tab: Tab, shopHist: boolean, f: PortalFilter, todayIso: string, check: () => void = () => {}) {
  const matched = visible.filter(o => vpOrderMatches(o, f));
  const hasOpen = (o: Obj) => voLines(o).some(l => l && vpLineIsOpen(o, l));
  const hasDone = (o: Obj) => voLines(o).some(l => l && vpLineIsDone(o, l));
  const hasVs = (o: Obj) => voLines(o).some(l => l && vpLineIsVs(o, l));
  const hasHist = (o: Obj) => voLines(o).some(l => l && vpLineIsHist(o, l));
  matched.forEach(check);
  const vsN = matched.reduce((t, o) => t + voLines(o).filter(l => l && vpLineIsVs(o, l)).length, 0);
  const openOrders = matched.filter(hasOpen);
  const shopN = openOrders.filter(vpIsCustom).length, bulkN = openOrders.length - shopN;
  const histOrders = matched.filter(o => vpIsCustom(o) && hasHist(o));
  const doneN = matched.reduce((t, o) => t + voLines(o).filter(l => l && vpLineIsDone(o, l)).length, 0);
  const counts = { bulk: bulkN, shop: shopN, vsent: vsN, done: doneN, histOrders: histOrders.length };

  const doneTab = tab === 'done', vsTab = tab === 'vsent', histOn = tab === 'shop' && shopHist;
  const part: Part = doneTab ? 'done' : vsTab ? 'vsent' : histOn ? 'hist' : 'open';
  const rows = doneTab ? matched.filter(hasDone) : vsTab ? matched.filter(hasVs) : histOn ? histOrders : openOrders.filter(o => (tab === 'shop') === vpIsCustom(o));
  const open = rows.filter(o => ['Received', 'Dispatched'].indexOf(o.status || 'Placed') < 0).length;

  const tot = { owedPcs: 0, owedM: 0, sentPcs: 0, sentM: 0, late: 0, soon: 0, wait: 0, noDate: 0 };
  const hitsOf = searchHits(f.q);
  rows.forEach(o => {
    const run = o.orderType === 'running';
    voLines(o).filter(l => !l.cancelled && vpPartOk(part, o, l) && vpQOk(o, l, f.q, hitsOf)).forEach(l => {
      const left = Math.max(0, vpQty(o, l) - voDone(l));
      if (run) { tot.owedM += left; tot.sentM += voDone(l); }
      else { tot.owedPcs += left; tot.sentPcs += voDone(l); }
      const x: DueOf | null = voDueOf(o, l, todayIso);
      if (x) {
        if (x.st === 'late') tot.late++;
        else if (x.st === 'today' || x.st === 'soon') tot.soon++;
        else if (x.st === 'wait') tot.wait++;
        if (x.st !== 'wait' && !voProm(l)) tot.noDate++;
      }
    });
  });
  const strip: Strip = { open, done: rows.length - open, of: rows.length, ...tot };

  let cust: CustStrip | null = null;
  if (tab === 'shop') {
    const t = { sent: [0, 0] as [number, number], recv: [0, 0] as [number, number], wait: [0, 0] as [number, number] };
    matched.filter(vpIsCustom).forEach(o => { const k = o.orderType === 'running' ? 1 : 0;
      voLines(o).forEach(l => { if (!l || l.cancelled) return; const list = vpVsOf(o, l);
        t.sent[k] += vpVsSum(list); t.recv[k] += vpRecvOf(l, o).qty; t.wait[k] += vpVsWait(list); }); });
    cust = { ...t, histLines: histOrders.reduce((a, o) => a + voLines(o).filter(l => l && vpLineIsHist(o, l)).length, 0) };
  }
  return { matched: matched.length, counts, rows, part, strip, cust };
}

/** The tabs' pickers, built from the printer's OWN orders only (a list of every colour the factory buys would tell a printer what
 *  the others are printing). */
export function portalPickers(rows: readonly Obj[]) {
  const uniq = (fn: (l: Obj) => unknown): string[] => [...new Set(rows.flatMap(o => voLines(o).map(fn)).map(v => String(v || '').trim()).filter(Boolean))]
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  return { statuses: [...new Set(rows.map(o => String(o.status || 'Placed')))].sort(), articleTypes: uniq(l => l.articleType), subtypes: uniq(l => l.articleSubtype),
    colours: uniq(l => l.color), sizes: uniq(l => l.size), priorities: uniq(l => l.priority) };
}
