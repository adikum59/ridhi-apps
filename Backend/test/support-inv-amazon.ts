/* Shared by the inventory shipment and catalogue job tests: a fake Amazon (shipments, AWD, reports, catalogue) that can be put behind
 * the TypeScript gateway OR behind the real InvSync.gs (as spRetry_/invReport_), random fixtures, and the loader of InvSync.gs in a
 * node:vm with its Apps Script services replaced. No network anywhere. */

import { AmazonError } from '../src/lib/gateway.ts';
import { FakeShopify, loadGs, rng, type Rng, type GsWorld } from './support-shopify.ts';
import type { JobCtx } from '../src/lib/tasks.ts';

export const NOW = Date.UTC(2026, 11, 12, 6, 30);          // Sat 12 Dec 2026, 12:00 IST
export const DAY = 86_400_000;
export const SKUS = ['KUR-RED-M', 'KUR-RED-L', 'PNT-BLU-S', 'PNT-BLU-M', 'SHT-WHT-XL', 'dup-1', 'dup-2', 'A1', 'B2', 'C-3', ' pad-sku '];

/* ---------- a fake gateway ---------- */

export interface Call { op: string; brand: string; req: any; ctx: any }
export class FakeGw {
  calls: Call[] = [];
  /** return an Error to make that call fail */
  fail: ((op: string, req: any, brand: string) => Error | undefined) | null = null;
  handle: (op: string, brand: string, req: any) => any;
  constructor(handle: (op: string, brand: string, req: any) => any) { this.handle = handle; }
  call = async (op: string, brand: string, req: any, ctx: any): Promise<any> => {
    this.calls.push({ op, brand, req, ctx });
    const bad = this.fail?.(op, req, brand);
    if (bad) throw bad;
    return this.handle(op, brand, req);
  };
  count = (op: string) => this.calls.filter(c => c.op === op).length;
}

export const ENV: Record<string, string> = { SP_MARKETPLACE_ID: 'ATVPDKIKX0DER', CPC_MARKETPLACE_ID: 'CPCMARKET' };
export function jobCtx(gw: FakeGw, o: { now?: () => number; env?: Record<string, string> } = {}): JobCtx {
  const env = { ...ENV, ...(o.env || {}) };
  return { env: (n: string) => env[n] || '', db: {} as any, now: o.now || (() => NOW), gateway: async () => gw as any };
}
export const httpErr = (op: string, status: number) => new AmazonError(op, status, `fake ${status}`);

/* ---------- shipments ---------- */

export interface ClassicSpec { id: string; name: string; status: string; items: any[] }
export interface AwdSpec { id: string; status: string; createdAt?: string; detail: any }
export interface ShipWorld { classic: ClassicSpec[]; awd: AwdSpec[]; page: number; itemPage: number }

const off = (tok: string | null | undefined, kind: string): number => {
  if (!tok) return 0;
  const m = new RegExp('^' + kind + '(\\d+)$').exec(tok);
  if (!m) throw httpErr('token', 400);
  return +m[1];
};

/** What Amazon answers, by kind. Tokens are "<kind><offset>"; an unknown token is a 400. */
export const shipAnswers = (w: ShipWorld) => ({
  classicList(token: string | null): any {
    const o = off(token, 'L'), part = w.classic.slice(o, o + w.page);
    const next = o + w.page < w.classic.length ? 'L' + (o + w.page) : undefined;
    return { payload: { ShipmentData: part.map(s => ({ ShipmentId: s.id, ShipmentName: s.name, ShipmentStatus: s.status })), ...(next ? { NextToken: next } : {}) } };
  },
  items(id: string, token: string | null): any {
    const s = w.classic.find(x => x.id === id);
    if (!s) throw httpErr('items', 404);
    const o = off(token ? token.split('|')[1] : null, 'I'), part = s.items.slice(o, o + w.itemPage);
    const next = o + w.itemPage < s.items.length ? id + '|I' + (o + w.itemPage) : undefined;
    return { payload: { ItemData: part, ...(next ? { NextToken: next } : {}) } };
  },
  awdList(token: string | null): any {
    const o = off(token, 'A'), part = w.awd.slice(o, o + w.page);
    const next = o + w.page < w.awd.length ? 'A' + (o + w.page) : undefined;
    return { shipments: part.map(s => ({ shipmentId: s.id, shipmentStatus: s.status, ...(s.createdAt !== undefined ? { createdAt: s.createdAt } : {}) })), ...(next ? { nextToken: next } : {}) };
  },
  awdDetail(id: string): any {
    const s = w.awd.find(x => x.id === id);
    if (!s) throw httpErr('awd', 404);
    return s.detail;
  },
});

/** Behind the TypeScript gateway: one world per brand. */
export function shipHandler(worlds: Record<string, ShipWorld>) {
  return (op: string, brand: string, req: any): any => {
    const a = shipAnswers(worlds[brand]), q = req.query || {};
    if (op === 'inboundV0.getShipments') return a.classicList(q.QueryType === 'NEXT_TOKEN' ? q.NextToken : null);
    if (op === 'inboundV0.getShipmentItems') {
      if (q.QueryType === 'NEXT_TOKEN') return a.items(String(q.NextToken).split('|')[0], q.NextToken);
      const m = /^\/fba\/inbound\/v0\/shipments\/(.+)\/items$/.exec(req.path);
      return a.items(decodeURIComponent(m![1]), null);
    }
    if (op === 'awd.listInboundShipments') return a.awdList(q.nextToken || null);
    if (op === 'awd.getInboundShipment') return a.awdDetail(decodeURIComponent(/inboundShipments\/(.+)$/.exec(req.path)![1]));
    throw new Error('unexpected op ' + op);
  };
}

/** Behind the .gs: spRetry_(path) with the same answers. */
export function shipSpRetry(w: ShipWorld) {
  const a = shipAnswers(w);
  return (path: string): any => {
    const u = new URL('http://x' + path), q = u.searchParams;
    if (u.pathname === '/fba/inbound/v0/shipments') return a.classicList(q.get('QueryType') === 'NEXT_TOKEN' ? q.get('NextToken') : null);
    if (u.pathname === '/fba/inbound/v0/shipmentItems') return a.items(String(q.get('NextToken')).split('|')[0], q.get('NextToken'));
    const m = /^\/fba\/inbound\/v0\/shipments\/(.+)\/items$/.exec(u.pathname);
    if (m) return a.items(decodeURIComponent(m[1]), null);
    if (u.pathname === '/awd/2024-05-09/inboundShipments') return a.awdList(q.get('nextToken'));
    const d = /^\/awd\/2024-05-09\/inboundShipments\/(.+)$/.exec(u.pathname);
    if (d) return a.awdDetail(decodeURIComponent(d[1]));
    throw new Error('unexpected path ' + path);
  };
}

/* ---------- random fixtures ---------- */

const mdY = (ms: number, hm = false) => {
  const d = new Date(ms + 330 * 60_000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}` + (hm ? ` ${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}` : '');
};
export const STATUSES = ['WORKING', 'READY_TO_SHIP', 'SHIPPED', 'IN_TRANSIT', 'CHECKED_IN', 'RECEIVING', 'DELIVERED', 'CANCELLED', 'CLOSED', 'in_transit', 'Shipped', 'ERROR'];

export function randomShipWorld(r: Rng, tag = ''): ShipWorld {
  const classic: ClassicSpec[] = [];
  const nC = r.int(13);
  for (let i = 0; i < nC; i++) {
    const when = NOW - r.int(110 * DAY) + r.int(25 * DAY);
    const name = r.pick([
      `Ocean batch (${mdY(when)})`, `Air shipment (${mdY(when, true)})`, `Sea-freight (${mdY(when)}) lot ${i}`, 'no date here', 'Air express', `FBA (${mdY(when, true)})`,
      `Plain ${i}`, `(${mdY(when)}) sea`, '', 'Seaside special', 'AIRBUS order',
    ]);
    const items: any[] = [];
    for (let k = r.int(8); k > 0; k--) {
      items.push({ SellerSKU: r.pick([...SKUS, '', null as any]), QuantityShipped: r.pick([5, 12, '12', 0, '7x', null as any, -3, 'abc', 100, 1, 40, 250]) });
    }
    classic.push({ id: `FBA${tag}${i}${r.pick(['X', 'Y', ''])}`, name, status: r.pick(STATUSES), items });
  }
  const awd: AwdSpec[] = [];
  for (let i = 0, nA = r.int(7); i < nA; i++) {
    const created = new Date(NOW - r.int(70 * DAY)).toISOString();
    const prods = (n: number) => Array.from({ length: n }, () => ({ sku: r.pick(SKUS), quantity: r.pick([1, 2, 6, 10, null as any]) }));
    const detail: any = {};
    if (r.chance(0.7)) detail.createdAt = r.pick([created, '', 'garbage']);
    if (r.chance(0.7)) detail.shipmentContainerQuantities = Array.from({ length: r.int(4) }, () => ({ count: r.pick([1, 2, 5, 0, null as any]), distributionPackage: { contents: { products: prods(r.int(4)) } } }));
    if (r.chance(0.6)) detail.shipmentSkuQuantities = Array.from({ length: r.int(4) }, () => ({ sku: r.pick(SKUS), expectedQuantity: r.chance(0.8) ? { quantity: r.pick([0, 12, 30, 100]) } : undefined }));
    awd.push({ id: `STAR-${tag}${i}`, status: r.pick(['CREATED', 'SHIPPED', 'RECEIVING', 'DELIVERED', 'created']), createdAt: r.pick([created, '', undefined as any, created]), detail });
  }
  return { classic, awd, page: 1 + r.int(5), itemPage: 1 + r.int(4) };
}

export const randomSettings = (r: Rng) => ({ air: 5 + r.int(25), sea: 30 + r.int(70), awd: 3 + r.int(15), cutoff: 1 + r.int(31) });

/* ---------- InvSync.gs in a vm ---------- */

export interface InvGs { w: GsWorld; clock: { ms: number } }
const NUM_ = 'function num_(v) { var f = parseFloat(v); return isNaN(f) ? 0 : f; }';
/** The real InvSync.gs with the Apps Script and Firestore-facing functions stubbed (`over` runs after loading, as code). */
export function loadInvSync(clock: { ms: number } = { ms: NOW }, over = ''): InvGs {
  const w = loadGs(['InvSync.gs'], { clock, shop: new FakeShopify([]) });
  w.run(NUM_ + '\nfunction marketplaceId_() { return "MP"; }\n' + over);
  return { w, clock };
}
export { rng };
export type { Rng };
