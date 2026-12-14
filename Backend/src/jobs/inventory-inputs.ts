/* THE READERS of the inventory tables (12 Dec 2026): what three finished backend pieces were waiting for, built on the ONE access
 * layer (lib/inventory-store.ts, InventoryStore) so that when the tables fill, those pieces run on real data.
 *
 *   storeSnapshotInputs(store)       → SnapshotInputs for jobs/repl-snap-job.ts   (inv, ships, cat, orders, in InvSync's shapes)
 *   storeOrdersSource(store, {from}) → OrdersSource for jobs/order-audits.ts      (the brand's Orders rows, columns A..J)
 *   noCaches                         → CacheSource that answers null (the nightly caches are not ported; the job then says
 *                                      "fail: cache missing", as designed). NOT an invented cache.
 *   storeCatalogSource(store)        → CatalogSource for routes/sku-pictures.ts   ("Catalog" / "CPC Catalog" tab rows)
 *
 * COLUMN ORDERS (each is InvSync.gs's own constant, so the consumers read the same positions they always did):
 *   ORD  (INV_ORD_COLS)  Order ID, Purchase Date/Time, Date, SKU, ASIN, Units, Revenue, Order Status, Sales Channel, MCF
 *        Purchase Date/Time = ISO text (or ''); Date = the Los Angeles day 'YYYY-MM-DD' as stored (order_date); MCF = 'MCF' or ''
 *        ('MCF' is what BOTH consumers understand: repl-snap takes 1 or 'MCF', the audits only 'MCF').
 *   SHIP (INV_SHIP_COLS) Ship Date (ms), ETA (ms), Selling Month, FBA ID, SKU, Qty, Mode, Status, Transit Days, Shipment Name, Date From
 *        a missing date is '' (repl-snap reads it as 0); dates are milliseconds because repl-snap does Number(r[0]) / Number(r[1]).
 *   CAT  (INV_CAT_COLS)  SKU, ASIN, FNSKU, ParentASIN, Title, Brand, ImageURL, Color, Size, Sub Category, UpdatedAt, Listing Type, Parent Title
 *        UpdatedAt is '' (the table keeps no such column). Hand edits (catalog_edits) go on top as InvSync's catedit rule says:
 *        a NON-EMPTY edit for parent / image / color / size / subcat replaces ParentASIN / ImageURL / Color / Size / Sub Category.
 *        The field may be named as the .gs does (parent, image, color, size, subcat) or as the table column (parent_asin,
 *        image_url, color, size, sub_category); any other field is ignored, as InvSync ignores it; an edit for a SKU that is not in
 *        the catalogue is ignored (InvSync's cat sheet never gets a row for it either).
 *   INV  the stock snapshot rows are jsonb objects {column: value} (jsonb forgets key order), so the column order is FIXED here:
 *        SKU first; then the columns InvSync writes before the monthly receipts (Image, ASIN, Parent ASIN, Color, Size, Sub-Category,
 *        Total Stock, warehouse, fulfillable, Unsellable, reserved); then every "<Mon> '<yy> Rec." column in calendar order;
 *        then the columns InvSync writes after them (inbound_working … Sea Qty); then any other key, sorted by code unit.
 *        Only the keys that occur in at least one row become columns. A key a row lacks is '' (repl-snap reads '' as 0).
 *
 * RULES (each has a test): every read is checked before anything is handed over; ONE failing read, a malformed row, a duplicate key,
 * an unreadable date or number, or a set over its size limit makes the whole call throw (never a partial set). No stock rows → inv
 * null (repl-snap then refuses with "no inventory stored"). A stock set with rows but no snapshot time is refused. */

import type { Brand, InventoryStore, OrderRow, ShipmentRow, CatalogRow, CatalogEdit } from '../lib/inventory-store.ts';
import { ymIn, recYM, type BrandInputs, type InvTable, type SnapshotInputs } from '../erp/rules-biz/repl-snap.ts';
import { DAY, ptToday } from '../lib/dates.ts';
import type { CacheSource, OrdersSource } from './order-audits.ts';
import type { CatalogSource, CatalogTab } from '../routes/sku-pictures.ts';

type Cell = string | number | boolean;

export const INV_ORD_COLS = ['Order ID', 'Purchase Date/Time', 'Date', 'SKU', 'ASIN', 'Units', 'Revenue', 'Order Status', 'Sales Channel', 'MCF'] as const;
export const INV_SHIP_COLS = ['Ship Date', 'ETA', 'Selling Month', 'FBA ID', 'SKU', 'Qty', 'Mode', 'Status', 'Transit Days', 'Shipment Name', 'Date From'] as const;
export const INV_CAT_COLS = ['SKU', 'ASIN', 'FNSKU', 'ParentASIN', 'Title', 'Brand', 'ImageURL', 'Color', 'Size', 'Sub Category', 'UpdatedAt', 'Listing Type', 'Parent Title'] as const;
export const STOCK_LEAD = ['SKU', 'Image', 'ASIN', 'Parent ASIN', 'Color', 'Size', 'Sub-Category', 'Total Stock', 'warehouse', 'fulfillable', 'Unsellable', 'reserved'] as const;
export const STOCK_TAIL = ['inbound_working', 'inbound_shipped', 'inbound_receiving', 'reserved_orders', 'AWD Available', 'AWD Transit', 'Yesterday', 'Today',
  'Last 7 Days', 'Last 14 Days', 'Last 30 Days', 'Last 90 Days', 'Last 90 Days $', 'This Month', 'Air DoS', 'Air Qty', 'Sea DoS', 'Sea Qty'] as const;
/** INV.brands[b].catTab in InvSync.gs; the route's CATALOG_TABS has the same words (a test checks it). */
export const CATALOG_TAB: Record<Brand, string> = { SP: 'Catalog', CPC: 'CPC Catalog' };

export const LIMITS = {
  /** INV.ordStart: where InvSync's order history begins; the default start of every order window here */
  ordersFrom: '2025-01-01',
  maxOrders: 1_000_000, maxShips: 500_000, maxCat: 500_000, maxStock: 200_000, maxStockCols: 400,
  /** the repl snapshot reads the months from the one the 90 days that ended a year ago began in (repl-snap histMonths): 365 + 90 days, plus a month of margin */
  histBackDays: 365 + 90 + 31,
} as const;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const YM = /^\d{4}-\d{2}$/;
const isBrand = (b: unknown): b is Brand => b === 'SP' || b === 'CPC';
function brandOf(b: unknown): Brand { if (!isBrand(b)) throw new Error(`unknown brand "${String(b).slice(0, 20)}"`); return b; }
const isDate = (d: unknown): d is string => typeof d === 'string' && DATE.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;

function list<T>(v: unknown, what: string, max: number): T[] {
  if (!Array.isArray(v)) throw new Error(`${what}: the store did not answer a list`);
  if (v.length > max) throw new Error(`${what}: ${v.length} rows is over the limit of ${max}; refusing a set this large`);
  return v as T[];
}
const text = (v: unknown): string => (v == null ? '' : String(v));
function need(v: unknown, what: string): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new Error(`${what} is empty`);
  return s;
}
function numOf(v: unknown, what: string): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new Error(`${what} is not a number`);
  return n;
}
/** a timestamp (ISO text) → ms; null/'' → '' ; anything else unreadable throws */
function msOrBlank(v: unknown, what: string): number | '' {
  if (v == null || v === '') return '';
  const ms = typeof v === 'string' ? Date.parse(v) : NaN;
  if (!Number.isFinite(ms)) throw new Error(`${what} is not a date`);
  return ms;
}
const todayLA = (now: number) => ptToday(now);

/* ------------------------------------------------------------------ row mappers */

/** One order line in INV_ORD_COLS order. */
export function orderLine(r: OrderRow): Cell[] {
  if (!r || typeof r !== 'object') throw new Error('an order row is not an object');
  const id = need(r.order_id, 'an order row Order ID'), sku = need(r.sku, `order ${id} SKU`);
  if (!isDate(r.order_date)) throw new Error(`order ${id} has no valid date`);
  const at = msOrBlank(r.purchased_at, `order ${id} purchase time`);
  return [id, at === '' ? '' : new Date(at).toISOString(), r.order_date, sku, text(r.asin), numOf(r.units, `order ${id} units`), numOf(r.revenue, `order ${id} revenue`),
    text(r.status), text(r.channel), r.mcf === true ? 'MCF' : ''];
}

/** One shipment line in INV_SHIP_COLS order (dates in ms). */
export function shipLine(r: ShipmentRow): Cell[] {
  if (!r || typeof r !== 'object') throw new Error('a shipment row is not an object');
  const id = need(r.fba_id, 'a shipment FBA ID'), sku = need(r.sku, `shipment ${id} SKU`);
  return [msOrBlank(r.ship_date, `shipment ${id} ship date`), msOrBlank(r.eta, `shipment ${id} ETA`), text(r.selling_month), id, sku, numOf(r.qty, `shipment ${id} qty`),
    text(r.mode), text(r.status), r.transit_days == null ? '' : numOf(r.transit_days, `shipment ${id} transit days`), text(r.shipment_name), text(r.date_from)];
}

const EDIT_COL: Record<string, number> = { parent: 3, parent_asin: 3, image: 6, image_url: 6, color: 7, size: 8, subcat: 9, sub_category: 9 };

/** The catalogue in INV_CAT_COLS order with the hand edits on top (FriBooks.gs friMainBook_ cat(): the same rule). */
export function catalogLines(cat: CatalogRow[], edits: CatalogEdit[]): Cell[][] {
  const out: Cell[][] = [], at = new Map<string, Cell[]>();
  for (const r of cat) {
    if (!r || typeof r !== 'object') throw new Error('a catalogue row is not an object');
    const sku = need(r.sku, 'a catalogue row SKU');
    if (at.has(sku)) throw new Error(`the catalogue has SKU ${sku} twice`);
    const row: Cell[] = [sku, text(r.asin), text(r.fnsku), text(r.parent_asin), text(r.title), text(r.brand_name), text(r.image_url), text(r.color), text(r.size),
      text(r.sub_category), '', text(r.listing_type), text(r.parent_title)];
    at.set(sku, row); out.push(row);
  }
  for (const e of edits) {
    if (!e || typeof e !== 'object') throw new Error('a catalogue edit is not an object');
    const row = at.get(String(e.sku)), col = EDIT_COL[String(e.field)];
    if (!row || col === undefined) continue;
    const v = text(e.value);
    if (v !== '') row[col] = v;                       // an empty edit changes nothing (the .gs: `if (e.parent) …`)
  }
  return out;
}

/** The stock snapshot's columns in the fixed order (see the top of the file) and its rows as arrays in that order. */
export function stockTable(rows: Record<string, unknown>[], at: number): InvTable {
  const keys = new Set<string>();
  const skus = new Set<string>();
  for (const r of rows) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('a stock row is not an object');
    const sku = need(r.SKU, 'a stock row SKU');
    if (skus.has(sku)) throw new Error(`the stock has SKU ${sku} twice`);
    skus.add(sku);
    for (const k of Object.keys(r)) keys.add(k);
  }
  if (keys.size > LIMITS.maxStockCols) throw new Error(`the stock has ${keys.size} columns, over the limit of ${LIMITS.maxStockCols}`);
  const rec = [...keys].filter(k => /rec\.?\s*$/i.test(k.trim()) && !/^rec/i.test(k.trim()) && recYM(k) !== null)
    .sort((a, b) => (recYM(a)! < recYM(b)! ? -1 : recYM(a)! > recYM(b)! ? 1 : a < b ? -1 : a > b ? 1 : 0));
  const known = new Set<string>([...STOCK_LEAD, ...STOCK_TAIL, ...rec]);
  const extra = [...keys].filter(k => !known.has(k)).sort();
  const cols = [...STOCK_LEAD.filter(k => keys.has(k)), ...rec, ...STOCK_TAIL.filter(k => keys.has(k)), ...extra];
  const body: Cell[][] = rows.map(r => cols.map(c => {
    const v = r[c];
    if (v == null) return '';
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
    throw new Error(`stock SKU ${String(r.SKU)} column "${c}" holds a nested value`);
  }));
  return { cols, rows: body, at };
}

/* ------------------------------------------------------------------ (1) repl-snap inputs */

export interface InputsOpts { now?: () => number }

/** The first day of the order window the snapshot needs: the same month rule as repl-snap's histMonths, never before InvSync's own start. */
export function ordersWindow(nowMs: number): { from: string; to: string } {
  const from = ymIn('UTC', nowMs - LIMITS.histBackDays * DAY) + '-01';
  return { from: from < LIMITS.ordersFrom ? LIMITS.ordersFrom : from, to: todayLA(nowMs) };
}

export function storeSnapshotInputs(store: InventoryStore, o: InputsOpts = {}): SnapshotInputs {
  const now = o.now ?? Date.now;
  return {
    async forBrand(brand: Brand): Promise<BrandInputs> {
      brandOf(brand);
      const t = now(), w = ordersWindow(t);
      // all five reads must succeed: one failing makes the whole call throw, so a half-filled input never reaches the job
      const [stock, ships, cat, edits, ords] = await Promise.all([
        store.getStock(brand), store.getShipments(brand), store.getCatalog(brand), store.getCatalogEdits(brand), store.getOrders(brand, w.from, w.to),
      ]);
      if (!stock || typeof stock !== 'object') throw new Error(`${brand}: the stock answer is not readable`);
      const stockRows = list<Record<string, unknown>>(stock.rows, `${brand} stock`, LIMITS.maxStock);
      let inv: InvTable | null = null;
      if (stockRows.length) {
        const atMs = typeof stock.at === 'string' ? Date.parse(stock.at) : NaN;
        if (!Number.isFinite(atMs)) throw new Error(`${brand}: the stock has rows but no readable snapshot time`);
        inv = stockTable(stockRows, atMs);
      }
      const shipLines = list<ShipmentRow>(ships, `${brand} shipments`, LIMITS.maxShips).map(shipLine);
      const catLines = catalogLines(list<CatalogRow>(cat, `${brand} catalogue`, LIMITS.maxCat), list<CatalogEdit>(edits, `${brand} catalogue edits`, LIMITS.maxCat * 4));
      const byMonth = new Map<string, Cell[][]>();
      for (const r of list<OrderRow>(ords, `${brand} orders`, LIMITS.maxOrders)) {
        const line = orderLine(r), ym = String(line[2]).slice(0, 7);
        let m = byMonth.get(ym); if (!m) byMonth.set(ym, m = []);
        m.push(line);
      }
      const months = [...byMonth.keys()].sort();
      return {
        inv, ships: shipLines, cat: catLines,
        // `at` = when these orders were read: the store keeps no "orders built at" time (reported to the caller)
        orders: { at: t, months, read: async (ym: string) => { if (!YM.test(ym)) throw new Error(`"${String(ym).slice(0, 20)}" is not a month like 2026-11`); return (byMonth.get(ym) || []).map(r => r.slice()); } },
      };
    },
  };
}

/* ------------------------------------------------------------------ (2) order-audits sources */

export interface OrdersSourceOpts { from?: string; to?: string; now?: () => number }

/** The Orders tab of a brand, header removed, columns A..J = INV_ORD_COLS. WINDOW: from `from` (default 2025-01-01, InvSync's own start)
 *  to today in Los Angeles (or `to`); oldest day first. Throws when the store fails; an empty window answers [] (the job reports that). */
export function storeOrdersSource(store: InventoryStore, o: OrdersSourceOpts = {}): OrdersSource {
  const now = o.now ?? Date.now;
  if (o.from !== undefined && !isDate(o.from)) throw new Error('from must be a date like 2025-01-01');
  if (o.to !== undefined && !isDate(o.to)) throw new Error('to must be a date like 2026-12-12');
  return {
    async rows(brand: Brand): Promise<unknown[][]> {
      brandOf(brand);
      const from = o.from ?? LIMITS.ordersFrom, to = o.to ?? todayLA(now());
      if (from > to) throw new Error(`the order window is backwards (${from} to ${to})`);
      const got = list<OrderRow>(await store.getOrders(brand, from, to), `${brand} orders`, LIMITS.maxOrders);
      const key = (r: Cell[]) => `${String(r[2])}\u0001${String(r[0])}\u0001${String(r[3])}`;
      return got.map(orderLine).sort((a, b) => { const x = key(a), y = key(b); return x < y ? -1 : x > y ? 1 : 0; });
    },
  };
}

/** The nightly caches (Nightly.gs) are not ported: both names answer null, so every check that needs one reports "cache missing". */
export const noCaches: CacheSource = { async read() { return null; } };

/* ------------------------------------------------------------------ (3) sku-pictures catalogue */

/** The two tabs of the old Google workbooks, from the catalogue table: tab "Catalog" (SP) or "CPC Catalog" (CPC), the header row first
 *  (INV_CAT_COLS: SKU in column A, ASIN in column B), then one row per SKU with the hand edits on top. Any other tab name: rows null
 *  with tabsSeen (what the brand does have). */
export function storeCatalogSource(store: InventoryStore): CatalogSource {
  return {
    async load(brand: Brand, tab: string): Promise<CatalogTab> {
      brandOf(brand);
      if (tab !== CATALOG_TAB[brand]) return { rows: null, tabsSeen: [CATALOG_TAB[brand]] };
      const [cat, edits] = await Promise.all([store.getCatalog(brand), store.getCatalogEdits(brand)]);
      const lines = catalogLines(list<CatalogRow>(cat, `${brand} catalogue`, LIMITS.maxCat), list<CatalogEdit>(edits, `${brand} catalogue edits`, LIMITS.maxCat * 4));
      return { rows: [[...INV_CAT_COLS], ...lines] };
    },
  };
}
