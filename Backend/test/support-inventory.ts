/* An in-memory InventoryStore with the same rules as the database functions (sql/inventory_functions.sql) and the real
 * store (src/lib/inventory-store.ts), for the tests of every job that reads or writes the inventory tables. */

import type { InventoryStore, Brand, OrderRow, ShipmentRow, CatalogRow, CatalogEdit, StockSet } from '../src/lib/inventory-store.ts';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const key = (...p: string[]) => p.join('\u0001');

export class MemInventoryStore implements InventoryStore {
  orders = new Map<string, OrderRow>();          // brand|order_id|sku
  shipments = new Map<string, ShipmentRow>();    // brand|fba_id|sku
  catalog = new Map<string, CatalogRow>();       // brand|sku
  edits: (CatalogEdit & { brand: Brand })[] = [];
  stock = new Map<Brand, { rows: Record<string, unknown>[]; at: string }>();
  meta = new Map<string, unknown>();
  /** every write call, in order, for tests that check what was (not) written */
  calls: string[] = [];
  /** make the next call of this method name throw (once) */
  failNext = new Set<string>();

  private boom(name: string) { this.calls.push(name); if (this.failNext.delete(name)) throw new Error(`store ${name} failed`); }

  async replaceOrders(brand: Brand, from: string, rows: OrderRow[]): Promise<number> {
    this.boom('replaceOrders');
    if (!rows.length) throw new Error('refusing to replace orders with an empty list');
    if (rows.some(r => r.order_date < from)) throw new Error(`a row is older than the window start ${from}`);
    const next = new Map(this.orders);
    for (const [k, r] of next) if (k.startsWith(brand + '\u0001') && r.order_date >= from) next.delete(k);
    const last = new Map<string, OrderRow>();
    for (const r of rows) if (r.order_id && r.sku) last.set(key(brand, r.order_id, r.sku), clone(r));
    for (const [k, r] of last) next.set(k, r);
    this.orders = next;
    return last.size;
  }
  async upsertOrders(brand: Brand, rows: OrderRow[]): Promise<number> {
    this.boom('upsertOrders');
    for (const r of rows) this.orders.set(key(brand, r.order_id, r.sku), clone(r));
    return rows.length;
  }
  async getOrders(brand: Brand, from: string, to: string): Promise<OrderRow[]> {
    this.boom('getOrders');
    return [...this.orders].filter(([k, r]) => k.startsWith(brand + '\u0001') && r.order_date >= from && r.order_date <= to).map(([, r]) => clone(r))
      .sort((a, b) => (a.order_id + a.sku).localeCompare(b.order_id + b.sku));
  }
  async upsertShipments(brand: Brand, rows: ShipmentRow[]): Promise<number> {
    this.boom('upsertShipments');
    for (const r of rows) {
      const k = key(brand, r.fba_id, r.sku), had = this.shipments.get(k);
      this.shipments.set(k, { ...clone(r), first_seen_at: r.first_seen_at ?? had?.first_seen_at ?? '2026-12-12T00:00:00.000Z' });
    }
    return rows.length;
  }
  async getShipments(brand: Brand): Promise<ShipmentRow[]> {
    this.boom('getShipments');
    return [...this.shipments].filter(([k]) => k.startsWith(brand + '\u0001')).map(([, r]) => clone(r));
  }
  async deleteShipments(brand: Brand, keys: { fba_id: string; sku: string }[]): Promise<number> {
    this.boom('deleteShipments');
    const next = new Map(this.shipments);
    for (const k of keys) { if (!next.delete(key(brand, k.fba_id, k.sku))) throw new Error('delete_shipments removed fewer rows than asked'); }
    this.shipments = next;
    return keys.length;
  }
  async upsertCatalog(brand: Brand, rows: CatalogRow[]): Promise<number> {
    this.boom('upsertCatalog');
    for (const r of rows) {
      const k = key(brand, r.sku), had = this.catalog.get(k);
      this.catalog.set(k, { ...clone(r), first_seen_at: r.first_seen_at ?? had?.first_seen_at ?? '2026-12-12T00:00:00.000Z' });
    }
    return rows.length;
  }
  async getCatalog(brand: Brand): Promise<CatalogRow[]> {
    this.boom('getCatalog');
    return [...this.catalog].filter(([k]) => k.startsWith(brand + '\u0001')).map(([, r]) => clone(r)).sort((a, b) => a.sku.localeCompare(b.sku));
  }
  async getCatalogEdits(brand: Brand): Promise<CatalogEdit[]> {
    this.boom('getCatalogEdits');
    return this.edits.filter(e => e.brand === brand).map(e => clone(e));
  }
  async setStock(brand: Brand, rows: Record<string, unknown>[], at: string): Promise<number> {
    this.boom('setStock');
    if (!rows.length) throw new Error('refusing an empty stock set');
    const kept = rows.filter(r => typeof r.SKU === 'string' && r.SKU !== '');
    this.stock.set(brand, { rows: clone(kept), at });
    return kept.length;
  }
  async getStock(brand: Brand): Promise<StockSet> {
    this.boom('getStock');
    const s = this.stock.get(brand);
    return s ? { rows: clone(s.rows), at: s.at } : { rows: [], at: null };
  }
  async getMeta(k: string): Promise<unknown | null> { this.boom('getMeta'); return this.meta.has(k) ? clone(this.meta.get(k)) : null; }
  async setMeta(k: string, v: unknown): Promise<void> { this.boom('setMeta'); this.meta.set(k, clone(v)); }
}
