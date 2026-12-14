/* Shared by the inv-stock tests: random fixtures (Amazon's FBA / AWD answers + what the store holds), a fake gateway that pages
 * like Amazon, and the real InvSync.gs in a node:vm with its Firestore and Amazon helpers replaced by fixtures. No network. */

import type { Brand } from '../src/lib/env.ts';
import type { CatalogEdit, CatalogRow, OrderRow, ShipmentRow } from '../src/lib/inventory-store.ts';
import { MemInventoryStore } from './support-inventory.ts';
import { FakeShopify, loadGs, rng, type Rng } from './support-shopify.ts';

export const DAY = 86_400_000;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export const POOL = ['KUR-RED-M', 'KUR-RED-L', 'PNT-BLU-S', 'PNT-BLU-M', 'SHT-WHT-XL', 'pad-sku', 'dup-1', 'dup-2', 'A', 'B', '123', '45', 'AMZN.gr.R1', 'amzn.gr.R2', 'ONLY-IN-CAT', 'ONLY-IN-SHIP'];

export interface Fixture {
  nowMs: number;
  fbaItems: any[];
  awdItems: any[];
  catalog: CatalogRow[];
  edits: CatalogEdit[];
  orders: OrderRow[];
  ships: ShipmentRow[];
  settings: unknown;
}

const ptDayOf = (ms: number) => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms);
  const g = (t: string) => p.find(x => x.type === t)!.value;
  return `${g('year')}-${g('month')}-${g('day')}`;
};

/** One random world, with every oddity the rules have an answer for. */
export function makeFixture(seed: number): Fixture {
  const r: Rng = rng(seed);
  const nowMs = Date.UTC(2026, 0, 1) + r.int(365 * DAY) + r.int(DAY);
  const today = ptDayOf(nowMs);
  const todayMs = Date.parse(today + 'T00:00:00Z');
  const sub = (p: number) => POOL.filter(() => r.chance(p));

  const fbaItems: any[] = [];
  for (const sku of sub(0.7)) {
    const it: any = { sellerSku: sku, asin: r.pick(['B0AAAAAAA1', 'B0AAAAAAA2', '', undefined]), totalQuantity: r.pick([0, 5, 20, 100, 340]) };
    if (r.chance(0.9)) {
      const d: any = {};
      if (r.chance(0.9)) d.fulfillableQuantity = r.int(200);
      if (r.chance(0.7)) d.reservedQuantity = { totalReservedQuantity: r.int(30), pendingCustomerOrderQuantity: r.int(10) };
      if (r.chance(0.5)) d.unfulfillableQuantity = { totalUnfulfillableQuantity: r.int(15) };
      if (r.chance(0.3)) d.researchingQuantity = { totalResearchingQuantity: r.int(5) };
      if (r.chance(0.6)) d.inboundWorkingQuantity = r.int(50);
      if (r.chance(0.6)) d.inboundShippedQuantity = r.int(50);
      if (r.chance(0.7)) d.inboundReceivingQuantity = r.int(60);
      it.inventoryDetails = d;
    }
    fbaItems.push(it);
  }
  if (r.chance(0.3)) fbaItems.push({ asin: 'B0NOSKU000', totalQuantity: 4 });                       // no sellerSku: skipped
  if (r.chance(0.3) && fbaItems.length) fbaItems.push({ ...fbaItems[0], totalQuantity: 77 });         // the same SKU again: the last wins
  if (!fbaItems.some(i => i.sellerSku)) fbaItems.unshift({ sellerSku: 'KUR-RED-M', asin: 'B0AAAAAAA1', totalQuantity: 9, inventoryDetails: { fulfillableQuantity: 9 } });
  const awdItems = sub(0.4).map(sku => ({ sku, totalOnhandQuantity: r.int(120), totalInboundQuantity: r.pick([0, 0, 10, 60, 200]) }));

  const catalog: CatalogRow[] = sub(0.6).map(sku => ({
    sku, asin: r.pick(['B0CATALOG1', 'B0CATALOG2', '']), fnsku: 'X00' + r.int(99), parent_asin: r.pick(['B0PARENT01', '']), title: 't', brand_name: 'b',
    image_url: r.pick(['http://i/1.jpg', '']), color: r.pick(['Red', 'Blue', '']), size: r.pick(['M', 'XL', '']), sub_category: r.pick(['Kurta', 'Pants', 'Women', '']),
    listing_type: 'Old', parent_title: '',
  }));
  const edits: CatalogEdit[] = [];
  const editKeys = new Set<string>();
  for (let i = r.int(6); i > 0; i--) {
    const sku = r.pick(POOL), field = r.pick(['parent', 'image', 'color', 'size', 'subcat', 'bogus']), k = sku + '|' + field;
    if (editKeys.has(k)) continue;
    editKeys.add(k);
    edits.push({ sku, field, value: r.pick(['E1', 'E2', '', null]) });
  }

  const orders: OrderRow[] = [];
  for (let i = r.int(140); i > 0; i--) {
    const date = ptDayOf(todayMs - r.int(100) * DAY + 3 * 3600_000);
    const sku = r.pick([...POOL, ' pad-sku ', 'KUR-RED-M ', '']);
    orders.push({
      order_id: `${date}-${pad(orders.length, 4)}`, sku, asin: 'B0AAAAAAA1', purchased_at: date + 'T10:00:00.000Z', order_date: date,
      units: r.pick([0, 1, 1, 1, 2, 3, 5]), revenue: r.int(9000) / 100, status: r.pick(['Shipped', 'Shipped', 'Cancelled', 'cancelled', 'Pending', null]),
      channel: 'Amazon.com', mcf: r.chance(0.1),
    });
  }

  const ships: ShipmentRow[] = [];
  const keys = new Set<string>();
  for (let i = r.int(26); i > 0; i--) {
    const star = r.chance(0.2), id = (star ? 'STAR-' : 'FBA') + r.int(9), sku = r.pick(POOL);
    if (keys.has(id + '|' + sku)) continue;
    keys.add(id + '|' + sku);
    const shipMs = nowMs - r.int(150 * DAY), days = r.pick([7, 15, 80]);
    const eta = r.chance(0.85) ? shipMs + days * DAY + r.int(5 * DAY) : 0;
    const mm = new Date(nowMs + (r.int(9) - 2) * 31 * DAY);
    ships.push({
      fba_id: id, sku, ship_date: new Date(shipMs).toISOString(), eta: eta ? new Date(eta).toISOString() : null,
      selling_month: r.chance(0.8) ? `${mm.getUTCFullYear()}-${pad(mm.getUTCMonth() + 1)}` : null, qty: r.pick([0, 10, 50, 120, 300]),
      mode: r.pick(['Air', 'Sea', 'AWD']), status: r.pick(['Working', 'Shipped', 'In Transit', 'Checked In', 'Checked In', 'Ready to Ship', 'Created']),
      transit_days: days, shipment_name: star && r.chance(0.5) ? id : r.pick(['Ship (1/2/2026)', 'ocean one', 'air two', id]), date_from: 'name',
    });
  }
  const settings = r.pick<unknown>([null, {}, { sea: 80, cutoff: 20 }, { sea: 60, cutoff: 5, air: 10 }, { sea: 0, cutoff: 28 }, { sea: '', cutoff: 'abc', air: null }, { sea: '100', cutoff: '15' }]);
  return { nowMs, fbaItems, awdItems, catalog, edits, orders, ships, settings };
}

/** A store holding the fixture's data (and nothing else). */
export function storeFor(fx: Fixture, brand: Brand = 'SP'): MemInventoryStore {
  const m = new MemInventoryStore();
  for (const c of fx.catalog) m.catalog.set(brand + '\u0001' + c.sku, { ...c });
  for (const e of fx.edits) m.edits.push({ ...e, brand });
  for (const o of fx.orders) m.orders.set([brand, o.order_id, o.sku].join('\u0001'), { ...o });
  for (const s of fx.ships) m.shipments.set([brand, s.fba_id, s.sku].join('\u0001'), { ...s });
  if (fx.settings !== null) m.meta.set('inv-settings', fx.settings);   // the key inv-stock and inv-shipments share (SETTINGS_KEY)
  return m;
}

/** Amazon's two answers, paged like Amazon (tokens that must be sent back), behind the gateway's `call`. */
export class FakeGateway {
  calls: { op: string; brand: string; req: any; ctx: any }[] = [];
  fbaItems: any[] = [];
  awdItems: any[] = [];
  pageSize = 1000;
  /** return something (or throw) to answer call number `i` (0-based, all ops) yourself; undefined = the normal answer */
  hook: ((i: number, op: string, req: any) => unknown) | null = null;
  constructor(fx?: { fbaItems: any[]; awdItems: any[] }, pageSize = 1000) { if (fx) { this.fbaItems = fx.fbaItems; this.awdItems = fx.awdItems; } this.pageSize = pageSize; }
  call = async (op: string, brand: string, req: any, ctx: any): Promise<any> => {
    const i = this.calls.length;
    this.calls.push({ op, brand, req: JSON.parse(JSON.stringify(req)), ctx });
    const h = this.hook?.(i, op, req);
    if (h !== undefined) return h;
    const page = (list: any[]) => {
      const tok = req.query?.nextToken as string | undefined, off = tok ? Number(tok.replace('tok', '')) : 0;
      if (tok && !/^tok\d+$/.test(tok)) throw Object.assign(new Error('bad token'), { status: 400 });
      return { slice: list.slice(off, off + this.pageSize), next: off + this.pageSize < list.length ? 'tok' + (off + this.pageSize) : undefined };
    };
    if (op === 'fbaInventory.getInventorySummaries') {
      const p = page(this.fbaItems);
      return { payload: { inventorySummaries: p.slice }, pagination: p.next ? { nextToken: p.next } : {} };
    }
    if (op === 'awd.listInventory') {
      const p = page(this.awdItems);
      return { inventory: p.slice, ...(p.next ? { nextToken: p.next } : {}) };
    }
    throw new Error('unexpected op ' + op);
  };
}

/* ---------- the real InvSync.gs, with its Firestore and Amazon helpers replaced ---------- */

function formatDate(d: Date, tz: string, fmt: string): string {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d)) p[x.type] = x.value;
  if (fmt === 'yyyy-MM-dd') return `${p.year}-${p.month}-${p.day}`;
  if (fmt === 'yyyy-MM') return `${p.year}-${p.month}`;
  throw new Error('formatDate: format not stubbed ' + fmt);
}

/** Row forms the .gs keeps: orders [Order ID, Purchase Date/Time, Date, SKU, ASIN, Units, Revenue, Status, Channel, MCF 1|0]. */
const ordRow = (o: OrderRow) => [o.order_id, o.purchased_at, o.order_date, o.sku, o.asin, o.units, o.revenue, o.status, o.channel, o.mcf ? 1 : 0];
/** ships [Ship Date ms, ETA ms, Selling Month, FBA ID, SKU, Qty, Mode, Status, Transit Days, Shipment Name, Date From]. */
const shipRow = (s: ShipmentRow) => [s.ship_date ? Date.parse(s.ship_date) : 0, s.eta ? Date.parse(s.eta) : 0, s.selling_month || '', s.fba_id, s.sku, s.qty, s.mode, s.status, s.transit_days, s.shipment_name, s.date_from];
/** cat [SKU, ASIN, FNSKU, ParentASIN, Title, Brand, ImageURL, Color, Size, Sub Category, UpdatedAt, Listing Type, Parent Title]. */
const catRow = (c: CatalogRow) => [c.sku, c.asin ?? '', c.fnsku ?? '', c.parent_asin ?? '', c.title ?? '', c.brand_name ?? '', c.image_url ?? '', c.color ?? '', c.size ?? '', c.sub_category ?? '', 0, c.listing_type ?? '', c.parent_title ?? ''];

export interface GsInv {
  run: <T = any>(code: string) => T;
  /** what INV_STEPS.inv would write: cols + rows (arrays) */
  written: () => { cols: string[]; rows: any[][] } | null;
}

/** The fixture as InvSync.gs sees it: Firestore reads answered from the fixture, Amazon answered with one page each. */
export function gsWorld(fx: Fixture, brand: Brand = 'SP'): GsInv {
  const clock = { ms: fx.nowMs };
  const w = loadGs(['InvSync.gs'], { clock, shop: new FakeShopify([]) });
  const mem = storeFor(fx, brand);
  const ords = [...mem.orders.values()].sort((a, b) => (a.order_id + a.sku).localeCompare(b.order_id + b.sku));
  const byMonth: Record<string, any[][]> = {};
  for (const o of ords) (byMonth[o.order_date.slice(0, 7)] = byMonth[o.order_date.slice(0, 7)] || []).push(ordRow(o));
  const months: Record<string, number> = {};
  Object.keys(byMonth).sort().forEach(k => { months[k] = byMonth[k].length; });
  const edits: Record<string, Record<string, unknown>> = {};
  for (const e of fx.edits) (edits[e.sku] = edits[e.sku] || {})[e.field] = e.value;
  let captured: { cols: string[]; rows: any[][] } | null = null;
  const c = w.ctx as any;
  c.Utilities = { formatDate, sleep() { /* no waiting */ } };
  c.marketplaceId_ = () => 'ATVPDKIKX0DER';
  c.invGet_ = (path: string) => {
    if (path === 'idx/ord_' + brand) return { months, at: 1 };
    if (path === 'catedit/' + brand) return edits;
    if (path === 'meta/settings') return fx.settings;
    return null;
  };
  c.invReadSet_ = (coll: string, base: string) => {
    if (coll === 'ord') return { rows: byMonth[base.slice(brand.length + 1)] || [] };
    if (coll === 'ship') return { rows: [...mem.shipments.values()].map(shipRow) };
    if (coll === 'cat') return { rows: [...mem.catalog.values()].sort((a, b) => a.sku.localeCompare(b.sku)).map(catRow) };
    throw new Error('unexpected set ' + coll);
  };
  c.invWriteSet_ = (coll: string, _b: string, _i: string, rows: any[][], meta: any) => { if (coll === 'inv') captured = { cols: meta.cols, rows }; };
  c.spRetry_ = (path: string) => {
    if (path.startsWith('/fba/inventory/v1/summaries')) return { payload: { inventorySummaries: fx.fbaItems }, pagination: {} };
    if (path.startsWith('/awd/2024-05-09/inventory?')) return { inventory: fx.awdItems };
    throw new Error('unexpected Amazon path ' + path);
  };
  return { run: w.run, written: () => captured };
}
export { rng };
