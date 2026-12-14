/* THE ONE WAY a backend job reads and writes the inventory tables (schema `inventory`, sql/inventory_schema.sql and
 * sql/inventory_functions.sql). A job is GIVEN an InventoryStore, so tests (and "dry" mode) need no database:
 * test/support-inventory.ts has an in-memory one with the same rules.
 *
 * SupabaseInventoryStore is the real one, through a DbLike built for the schema: new Db(SUPABASE_URL, key, 'inventory').
 * Rules: brand is SP or CPC; every list is checked before anything is sent; reads are paged (PostgREST answers at most
 * 1000 rows) in key order and refuse a set that grows past a limit instead of cutting it silently; writes go in pieces
 * of 500 rows (Db.upsert); a set that must be all-or-nothing goes through a database function. */

import type { DbLike } from './db.ts';

export type Brand = 'SP' | 'CPC';
const BRANDS = ['SP', 'CPC'];

export interface OrderRow {
  order_id: string; sku: string; asin: string | null; purchased_at: string | null; order_date: string;
  units: number; revenue: number; status: string | null; channel: string | null; mcf: boolean;
}
export interface ShipmentRow {
  fba_id: string; sku: string; ship_date: string | null; eta: string | null; selling_month: string | null; qty: number;
  mode: string | null; status: string | null; transit_days: number | null; shipment_name: string | null; date_from: string | null;
  first_seen_at?: string;
}
export interface CatalogRow {
  sku: string; asin: string | null; fnsku: string | null; parent_asin: string | null; title: string | null; brand_name: string | null;
  image_url: string | null; color: string | null; size: string | null; sub_category: string | null; listing_type: string | null;
  parent_title: string | null; first_seen_at?: string;
}
export interface CatalogEdit { sku: string; field: string; value: string | null; edited_by?: string | null }
export interface StockSet { rows: Record<string, unknown>[]; at: string | null }

export interface InventoryStore {
  /** Replace the brand's orders from `from` (YYYY-MM-DD) onward, all-or-nothing (rpc replace_orders). Refuses an empty list. */
  replaceOrders(brand: Brand, from: string, rows: OrderRow[]): Promise<number>;
  /** Insert or update orders by Order ID + SKU (history loads, one month at a time). */
  upsertOrders(brand: Brand, rows: OrderRow[]): Promise<number>;
  /** The brand's orders with order_date in [from, to] (YYYY-MM-DD, inclusive). */
  getOrders(brand: Brand, from: string, to: string): Promise<OrderRow[]>;
  upsertShipments(brand: Brand, rows: ShipmentRow[]): Promise<number>;
  getShipments(brand: Brand): Promise<ShipmentRow[]>;
  /** Delete shipment lines by FBA ID + SKU, all-or-nothing (rpc delete_shipments); answers how many rows were removed. */
  deleteShipments(brand: Brand, keys: { fba_id: string; sku: string }[]): Promise<number>;
  upsertCatalog(brand: Brand, rows: CatalogRow[]): Promise<number>;
  getCatalog(brand: Brand): Promise<CatalogRow[]>;
  getCatalogEdits(brand: Brand): Promise<CatalogEdit[]>;
  /** Replace the brand's stock snapshot, all-or-nothing (rpc set_stock). Refuses an empty set. */
  setStock(brand: Brand, rows: Record<string, unknown>[], at: string): Promise<number>;
  getStock(brand: Brand): Promise<StockSet>;
  getMeta(key: string): Promise<unknown | null>;
  setMeta(key: string, value: unknown): Promise<void>;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isBrand = (b: unknown): b is Brand => typeof b === 'string' && BRANDS.includes(b);
function brandOf(b: unknown): Brand { if (!isBrand(b)) throw new Error(`unknown brand "${String(b)}"`); return b; }
function dateOf(d: unknown, what: string): string {
  if (typeof d !== 'string' || !DATE.test(d) || Number.isNaN(Date.parse(d))) throw new Error(`${what} must be a date like 2026-12-12`);
  return d;
}
const listOf = <T>(rows: unknown, what: string): T[] => { if (!Array.isArray(rows)) throw new Error(`${what} must be a list`); return rows as T[]; };

/** Most rows one read may return before it is refused (orders for a very long window); raise it deliberately, never silently. */
export const READ_LIMIT = 400_000;
const PAGE = 1000;

export class SupabaseInventoryStore implements InventoryStore {
  db: DbLike;
  readLimit: number;
  constructor(db: DbLike, o: { readLimit?: number } = {}) { this.db = db; this.readLimit = o.readLimit ?? READ_LIMIT; }

  /** Every row of a query, in pages, in key order. Throws instead of returning a cut set. */
  private async all<T>(table: string, filter: string, order: string): Promise<T[]> {
    const out: T[] = [];
    for (let off = 0; ; off += PAGE) {
      const part = await this.db.select<T>(table, `${filter}&order=${order}&limit=${PAGE}&offset=${off}`);
      out.push(...part);
      if (part.length < PAGE) return out;
      if (out.length >= this.readLimit) throw new Error(`${table}: more than ${this.readLimit} rows; refusing to read a cut set`);
    }
  }

  async replaceOrders(brand: Brand, from: string, rows: OrderRow[]): Promise<number> {
    brandOf(brand); dateOf(from, 'the window start');
    const list = listOf<OrderRow>(rows, 'orders');
    if (!list.length) throw new Error('refusing to replace orders with an empty list');
    const n = Number(await this.db.rpc('replace_orders', { p_brand: brand, p_from: from, p_rows: list }));
    if (!Number.isFinite(n) || n < 1) throw new Error(`replace_orders took ${String(n)} rows`);
    return n;
  }
  async upsertOrders(brand: Brand, rows: OrderRow[]): Promise<number> {
    brandOf(brand);
    const list = listOf<OrderRow>(rows, 'orders');
    for (const r of list) { if (!r.order_id || !r.sku) throw new Error('an order row has no Order ID or SKU'); dateOf(r.order_date, `order ${r.order_id} date`); }
    return list.length ? this.db.upsert('orders', list.map(r => ({ ...r, brand, updated_at: new Date().toISOString() })), 'brand,order_id,sku') : 0;
  }
  getOrders(brand: Brand, from: string, to: string): Promise<OrderRow[]> {
    brandOf(brand); dateOf(from, 'from'); dateOf(to, 'to');
    return this.all<OrderRow>('orders', `brand=eq.${brand}&order_date=gte.${from}&order_date=lte.${to}&select=order_id,sku,asin,purchased_at,order_date,units,revenue,status,channel,mcf`, 'order_id.asc,sku.asc');
  }

  async upsertShipments(brand: Brand, rows: ShipmentRow[]): Promise<number> {
    brandOf(brand);
    const list = listOf<ShipmentRow>(rows, 'shipments');
    for (const r of list) if (!r.fba_id || !r.sku) throw new Error('a shipment row has no FBA ID or SKU');
    // first_seen_at is only set when the row is new: it is left out of the update by never sending it for known rows
    return list.length ? this.db.upsert('shipments', list.map(r => ({ ...r, brand, updated_at: new Date().toISOString() })), 'brand,fba_id,sku') : 0;
  }
  getShipments(brand: Brand): Promise<ShipmentRow[]> {
    brandOf(brand);
    return this.all<ShipmentRow>('shipments', `brand=eq.${brand}&select=fba_id,sku,ship_date,eta,selling_month,qty,mode,status,transit_days,shipment_name,date_from,first_seen_at`, 'fba_id.asc,sku.asc');
  }

  async deleteShipments(brand: Brand, keys: { fba_id: string; sku: string }[]): Promise<number> {
    brandOf(brand);
    const list = listOf<{ fba_id: string; sku: string }>(keys, 'shipment keys');
    if (!list.length) return 0;
    for (const k of list) if (!k || !k.fba_id || !k.sku) throw new Error('a shipment key has no FBA ID or SKU');
    if (list.length > 5000) throw new Error('refusing to delete more than 5000 shipment lines at once');
    const n = Number(await this.db.rpc('delete_shipments', { p_brand: brand, p_keys: list.map(k => ({ fba_id: k.fba_id, sku: k.sku })) }));
    if (!Number.isFinite(n) || n !== list.length) throw new Error(`delete_shipments removed ${String(n)} of ${list.length} rows`);
    return n;
  }

  async upsertCatalog(brand: Brand, rows: CatalogRow[]): Promise<number> {
    brandOf(brand);
    const list = listOf<CatalogRow>(rows, 'catalog');
    for (const r of list) if (!r.sku) throw new Error('a catalog row has no SKU');
    return list.length ? this.db.upsert('catalog', list.map(r => ({ ...r, brand, updated_at: new Date().toISOString() })), 'brand,sku') : 0;
  }
  getCatalog(brand: Brand): Promise<CatalogRow[]> {
    brandOf(brand);
    return this.all<CatalogRow>('catalog', `brand=eq.${brand}&select=sku,asin,fnsku,parent_asin,title,brand_name,image_url,color,size,sub_category,listing_type,parent_title,first_seen_at`, 'sku.asc');
  }
  getCatalogEdits(brand: Brand): Promise<CatalogEdit[]> {
    brandOf(brand);
    return this.all<CatalogEdit>('catalog_edits', `brand=eq.${brand}&select=sku,field,value,edited_by`, 'sku.asc,field.asc');
  }

  async setStock(brand: Brand, rows: Record<string, unknown>[], at: string): Promise<number> {
    brandOf(brand);
    const list = listOf<Record<string, unknown>>(rows, 'stock');
    if (!list.length) throw new Error('refusing an empty stock set');
    if (Number.isNaN(Date.parse(at))) throw new Error('the snapshot time is not a time');
    const n = Number(await this.db.rpc('set_stock', { p_brand: brand, p_rows: list, p_at: at }));
    if (!Number.isFinite(n) || n < 1) throw new Error(`set_stock took ${String(n)} rows`);
    return n;
  }
  async getStock(brand: Brand): Promise<StockSet> {
    brandOf(brand);
    const rows = await this.all<{ data: Record<string, unknown>; snapshot_at: string }>('stock', `brand=eq.${brand}&select=data,snapshot_at`, 'sku.asc');
    return { rows: rows.map(r => r.data), at: rows.length ? rows[0].snapshot_at : null };
  }

  async getMeta(key: string): Promise<unknown | null> {
    if (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(key)) throw new Error('the meta key is not valid');
    const r = await this.db.select<{ value: unknown }>('meta', `key=eq.${encodeURIComponent(key)}&select=value&limit=1`);
    return r.length ? r[0].value : null;
  }
  async setMeta(key: string, value: unknown): Promise<void> {
    if (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(key)) throw new Error('the meta key is not valid');
    if (value === undefined) throw new Error('the meta value is missing');
    await this.db.upsert('meta', [{ key, value, updated_at: new Date().toISOString() }], 'key');
  }
}
