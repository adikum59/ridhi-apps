/* ACTION · PLACE A VENDOR ORDER — a printing / stitching order for some lines, straight to the vendor (3 Dec).
 *
 * Today (Replenish-App/src/app/orders/reserve.js, voPlace) the page checks against ITS OWN copy of the data (minutes old),
 * writes the custom SKUs first (a failure later leaves them behind), then overwrites pt_vendorOrders/<vendor>/<id> under a
 * number made in the browser (VPO-YYMMDD- and three random letters — two people can clash), then the vendor's login
 * (pt_vendorMap/<vendor>, errors swallowed). Pressing twice makes two orders.
 *
 * Here, in ONE database transaction, as the signed-in person (their rights, their name on every save):
 *   1. the right is checked by the server (not a vendor, and admin or "Approve vendor order requests" — as vrqCanApprove)
 *   2. the vendor is read FRESH from the vendor master (any category, active !== false)
 *   3. the printer cap is checked on FRESH sales orders and vendor orders (cut + printing + not Shopify)
 *   4. the same-colour check for running cloth: the page's confirm() is the flag confirmDuplicate
 *   5. the number comes from the counter (core.next_no 'VPO' — the same one approve-vendor-order uses): VPO-YYMMDD-NNN
 *   6. custom SKUs, the order and the vendor's login are written with compare-and-set: anything changed in between,
 *      or any failure, and NOTHING is saved
 * Repeat-safe: the order carries placeRequestId; the same request again finds it and writes nothing.
 *
 * Still on the page (it needs the whole order book): stamping the cut lines with the sales orders they are for
 * (voStampOrders → forOrders) and the "Production flow order" refusal. The page sends its stamped lines; the server keeps
 * forOrders only when it is a clean list of {orderNo, qty} that adds up to no more than the line's qty. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey } from './tx-kit.ts';

export const CHANNELS = ['Shopify', 'CPC Shopify', 'Amazon', 'B2B'] as const;
export const NO_PLACE_RIGHT = 'Placing a vendor order needs permission. Ask an admin to switch on "Approve vendor order requests" for your account, or send it as a request.';

export interface PlaceVoInput {
  requestId: string;
  vendorCode: string;
  channel: string;
  service?: string;              // default 'Block print'
  fillService?: boolean;         // the page's prSvc(service).fill — a filler is then required
  filler?: string;
  kind: 'running' | 'cut';
  notes?: string;
  confirmDuplicate?: boolean;    // the person said yes to "this colour is already on an open order"
  lines: any[];
}

export interface Change { k: 'put'; p: string; v: unknown; t: string }

const KEY_OK = /^[^/\s.#$\[\]][^/.#$\[\]]{0,199}$/;
const DAY_OK = /^(\d{4}-\d{2}-\d{2})?$/;
const listOf = (v: any): any[] => (Array.isArray(v) ? v : Object.values(v || {})).filter(Boolean);
const linesOf = (o: any): any[] => listOf(o?.lines);
const uc = (s: unknown) => String(s ?? '').trim().toUpperCase();
const low = (s: unknown) => String(s ?? '').trim().toLowerCase();
export const isPrinting = (service: string) => /print$/i.test(String(service || '').trim());

/** Plain-words reason the input cannot be used, or ''. Same words as the page where the page has them. */
export function checkPlaceInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!String(x.vendorCode || '').trim()) return 'Pick the vendor this order is going to.';
  if (!KEY_OK.test(String(x.vendorCode).trim())) return 'That vendor code looks wrong.';
  if (!Array.isArray(x.lines) || !x.lines.length) return 'Add at least one line.';
  if (x.lines.length > 500) return 'Too many lines for one order (500 at most).';
  if (x.fillService && !String(x.filler || '').trim()) return 'Say which filler this order is for — the firm prices each one apart.';
  if (!(CHANNELS as readonly string[]).includes(String(x.channel || ''))) return 'Pick who this order is for — Shopify, CPC Shopify, Amazon or B2B.';
  if (x.kind !== 'running' && x.kind !== 'cut') return 'Is this order running cloth (metres) or cut pieces?';
  for (const [i, l] of x.lines.entries()) {
    const n = i + 1;
    if (!l || typeof l !== 'object' || Array.isArray(l)) return `Line ${n} is empty.`;
    if (l.kind !== x.kind) return 'One order holds one kind only — running cloth or cut pieces, not both.';
    if (typeof l.lineId !== 'string' || !KEY_OK.test(l.lineId)) return `Line ${n} has no line id.`;
    if (!DAY_OK.test(String(l.deliveryDate ?? ''))) return `Line ${n}: the delivery date must look like 2026-12-31.`;
    if (l.priority && !/^P[1-4]$/.test(String(l.priority))) return `Line ${n}: priority is P1 to P4.`;
    if (x.kind === 'running') {
      if (!(Number(l.meters) > 0) || !Number.isFinite(Number(l.meters))) return `Line ${n}: how many metres?`;
      if (!String(l.color || '').trim()) return `Line ${n}: which colour?`;
    } else {
      if (!String(l.sku || '').trim()) return `Line ${n}: which SKU?`;
      const q = Number(l.qty);
      if (!(q >= 1) || q !== Math.round(q)) return `Line ${n}: pieces are whole, 1 or more.`;
    }
  }
  return '';
}

/** forOrders from the page, kept only when it is clean and adds up to no more than the line. */
function cleanFor(f: any, qty: number): { orderNo: string; qty: number }[] | null {
  if (!Array.isArray(f) || !f.length) return null;
  const out: { orderNo: string; qty: number }[] = [];
  let sum = 0;
  for (const e of f) {
    const no = String(e?.orderNo || '').trim(), q = Number(e?.qty);
    if (!no || !(q > 0) || !Number.isFinite(q)) return null;
    out.push({ orderNo: no, qty: q }); sum += q;
  }
  return sum <= qty + 1e-9 ? out : null;
}

/** One line as the page writes it (same fields; a cut SKU upper case; dispatchedQty 0). */
export function cleanLine(l: any): any {
  const out: any = { ...l, dispatchedQty: 0 };
  delete out._key;
  if (l.kind === 'running') { out.meters = Number(l.meters); delete out.forOrders; }
  else {
    out.sku = uc(l.sku); out.qty = Number(l.qty);
    const f = cleanFor(l.forOrders, out.qty);
    if (f) out.forOrders = f; else delete out.forOrders;
  }
  out.deliveryDate = String(l.deliveryDate ?? ''); out.priority = String(l.priority ?? ''); out.notes = String(l.notes ?? '');
  return out;
}

/** Today in India as DD/MM/YYYY, YYMMDD and YYYYMM. */
export function istDay(ms: number): { dmy: string; yymmdd: string; yyyymm: string } {
  const d = new Date(ms + 5.5 * 3600_000), y = d.getUTCFullYear(), m = String(d.getUTCMonth() + 1).padStart(2, '0'), dd = String(d.getUTCDate()).padStart(2, '0');
  return { dmy: `${dd}/${m}/${y}`, yymmdd: String(y).slice(2) + m + dd, yyyymm: `${y}${m}` };
}

/** THE PRINTER CAP. Problems (SKU, demand, held, adding, who holds) — empty when the order fits. Pure. */
export function capProblems(lines: any[], salesOrders: any[], vendorOrders: { code: string; name: string; o: any }[]): string[] {
  const adding = new Map<string, number>();
  for (const l of lines) if (l && !l.cancelled && l.kind === 'cut') adding.set(uc(l.sku), (adding.get(uc(l.sku)) || 0) + (Number(l.qty) || 0));
  const demand = new Map<string, number>();
  for (const so of salesOrders) {
    if (!so || so.status !== 'approved' || so.flow || so.flowOwned) continue;
    for (const l of linesOf(so)) if (adding.has(uc(l.sku))) demand.set(uc(l.sku), (demand.get(uc(l.sku)) || 0) + (Number(l.qty) || 0));
  }
  const held = new Map<string, number>(), who = new Map<string, Map<string, number>>();
  for (const { code, name, o } of vendorOrders) {
    if (!o || o.status === 'Cancelled' || (o.demandSource || 'bulk') !== 'bulk' || !isPrinting(o.service || 'Block print')) continue;
    for (const l of linesOf(o)) {
      if (l.cancelled || (l.kind || o.orderType) !== 'cut' || !adding.has(uc(l.sku))) continue;
      const s = uc(l.sku), q = Number(l.qty) || 0;
      held.set(s, (held.get(s) || 0) + q);
      const m = who.get(s) || new Map<string, number>(); m.set(name || code, (m.get(name || code) || 0) + q); who.set(s, m);
    }
  }
  const out: string[] = [];
  for (const [s, add] of adding) {
    const dem = demand.get(s) || 0, have = held.get(s) || 0;
    if (have + add > dem * 1.1 + 1e-9) {
      const holders = [...(who.get(s) || new Map<string, number>())].map(([n, q]) => `${n} ${q}`).join(', ');
      out.push(`${s}: approved demand ${dem}, already with printers ${have}${holders ? ' (' + holders + ')' : ''}, this order ${add}`);
    }
  }
  return out;
}

/** Open running orders holding the same cloth (colour + fabric + direction). Pure. */
export function sameColourOn(lines: any[], vendorOrders: { code: string; name: string; o: any }[]): string[] {
  const k = (l: any) => [low(l.color), low(l.fabricType), low(l.printDirection)].join('|');
  const want = new Set(lines.filter(l => l && l.kind === 'running').map(k));
  const hits = new Set<string>();
  for (const { o } of vendorOrders) {
    if (!o || o.status === 'Cancelled' || o.status === 'Completed' || o.status === 'Closed') continue;
    for (const l of linesOf(o)) if (!l.cancelled && (l.kind || o.orderType) === 'running' && want.has(k(l))) hits.add(String(o.orderNo || o.id || ''));
  }
  return [...hits].filter(Boolean);
}

/** The custom SKU records (pt_customSkus/<SKU>) the order brings, as voCustomRecs. Pure. */
export function customRecs(lines: any[], by: string, nowIso: string): Record<string, object> {
  const out: Record<string, object> = {};
  for (const l of lines) {
    if (!l || !l.customNew || l.kind !== 'cut') continue;
    const sku = uc(l.sku);
    if (!KEY_OK.test(sku) || out[sku]) continue;
    out[sku] = { sku, articleType: String(l.articleType || ''), subtype: String(l.articleSubtype || ''), color: String(l.color || ''), size: String(l.size || ''),
      brand: String(l.brand || ''), cuttingRequired: true, isCustom: true, fromVendorOrder: true, addedBy: by, addedAt: nowIso,
      lookalikeFrom: l.lookalikeFrom ? String(l.lookalikeFrom) : '' };
  }
  return out;
}

/** The order record exactly as the page writes it (plus placeRequestId for repeat-safety). Pure. */
export function planOrder(x: PlaceVoInput, vend: any, id: string, orderNo: string, by: string, nowIso: string, dmy: string): any {
  const code = String(x.vendorCode).trim();
  return {
    id, orderNo, vendorCode: code, vendorName: String(vend.desc || vend.name || code),
    service: String(x.service || 'Block print'),
    ...(x.channel ? { channel: String(x.channel) } : {}),
    orderType: x.kind, orderDate: dmy, status: 'Placed',
    ...(x.fillService && x.filler ? { filler: String(x.filler).trim() } : {}),
    notes: String(x.notes || '').trim().slice(0, 2000),
    lines: x.lines.map(cleanLine),
    createdBy: by, createdAt: nowIso,
    ...(x.kind === 'cut' ? { demandSource: 'bulk' } : {}),
    placeRequestId: x.requestId,
  };
}

export interface PlaceVoDeps {
  /** one transaction as the signed-in person (PgDb.tx with asEmail) */
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<{ admin?: boolean; vreqApprove?: boolean; vendor?: boolean } | null>;
  now: () => number;
  rand?: () => string;   // 5 base36 characters for the id
}

export interface PlaceVoOut { ok: true; orderNo: string; id: string; vendor: string; lines: number; noEmail: boolean; repeat: boolean; message: string }

export async function placeVendorOrder(email: string, x: PlaceVoInput, d: PlaceVoDeps): Promise<PlaceVoOut> {
  const bad = checkPlaceInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin || p.vreqApprove)) throw new Error(NO_PLACE_RIGHT);
  const code = String(x.vendorCode).trim();
  const now = d.now(), nowIso = new Date(now).toISOString(), day = istDay(now);
  // 3 Dec review: the id's tail comes from the request (no Math.random) — the same request always aims at the same id
  const rqKey = requestKey(email, 'place-vendor-order', x.requestId);
  const rand = d.rand || (() => rqKey.slice(0, 5).padEnd(5, '0'));

  return d.tx(async sql => {
    const t = txKit(sql);
    const get = (path: string) => t.get(path);
    const cas = (path: string, expect: unknown, next: unknown) => t.cas(path, expect, next);
    await t.lock('place-vendor-order|' + x.requestId);     // the same request twice at once: the second sees the first's order
    const changed = () => new Error('Something on this order was changed by someone else just now — nothing was saved. Press Refresh and try again.');

    const vend = listOf(await get('pt_masters/vendor')).find(v => v.active !== false && String(v.code) === code);
    if (!vend) throw new Error('That vendor is not active in the vendor master any more.');
    const vname = String(vend.desc || vend.name || code);

    // repeat of the same request: the order is already there — write nothing
    // 3 Dec (speed): the whole register is read ONCE and the vendor's own orders taken from it — reading
    // pt_vendorOrders/<code> first and then pt_vendorOrders again built the same big register twice
    const all = await get('pt_vendorOrders');
    const before = listOf((all as any)?.[code]).find(o => o.placeRequestId === x.requestId);
    if (before) return { ok: true as const, orderNo: String(before.orderNo), id: String(before.id), vendor: vname, lines: linesOf(before).length,
      noEmail: !vend.email, repeat: true, message: `${before.orderNo} was already placed with ${vname} — nothing saved twice.` };

    const vos: { code: string; name: string; o: any }[] = [];
    for (const [c, orders] of Object.entries(all || {})) for (const o of listOf(orders)) vos.push({ code: c, name: String(o.vendorName || c), o });
    const service = String(x.service || 'Block print');

    if (x.kind === 'cut' && isPrinting(service) && x.channel !== 'Shopify') {
      const probs = capProblems(x.lines, listOf(await get('pt_salesOrders')), vos);
      if (probs.length) throw new Error('Over the cap: ' + probs.slice(0, 3).join(' · ') + (probs.length > 3 ? ` and ${probs.length - 3} more` : ''));
    }
    if (x.kind === 'running' && !x.confirmDuplicate) {
      const on = sameColourOn(x.lines, vos);
      if (on.length) throw new Error(`Not placed — this cloth is already given for printing on an open order (${on.slice(0, 3).join(', ')}). Say yes to place it again.`);
    }

    // custom SKUs: only where none is yet; inside the same transaction
    for (const [sku, rec] of Object.entries(customRecs(x.lines, email, nowIso))) {
      const path = 'pt_customSkus/' + sku;
      if (await get(path) != null) continue;
      if (await cas(path, null, rec) === 'changed') throw changed();
    }

    // the number: one already on an order (made the old way, or another day's counter) is skipped, never used twice
    const taken = new Set(vos.map(v => String(v.o?.orderNo || '')));
    let orderNo = '';
    for (let tries = 0; tries < 5 && !orderNo; tries++) {
      const n = await t.nextNo('VPO', day.yyyymm);
      if (!(n >= 1)) throw new Error('Could not get an order number. Try again.');
      const cand = `VPO-${day.yymmdd}-${String(n).padStart(3, '0')}`;
      if (!taken.has(cand)) orderNo = cand;
    }
    if (!orderNo) throw new Error('Could not get a free order number. Try again.');
    const id = 'vpo_' + now + '_' + rand();
    const order = planOrder(x, vend, id, orderNo, email, nowIso, day.dmy);
    if (await cas(`pt_vendorOrders/${code}/${id}`, null, order) === 'changed') throw changed();

    if (vend.email) {
      const map = { email: low(vend.email), name: String(vend.name || code) };
      const was = await get('pt_vendorMap/' + code);
      if (JSON.stringify(was) !== JSON.stringify(map) && await cas('pt_vendorMap/' + code, was, map) === 'changed') throw changed();
    }
    const nl = order.lines.length;
    return { ok: true as const, orderNo, id, vendor: vname, lines: nl, noEmail: !vend.email, repeat: false,
      message: `${orderNo} placed with ${vname} · ${nl} line${nl === 1 ? '' : 's'}${vend.email ? '' : ' · no email on file'}` };
  }, email);
}
