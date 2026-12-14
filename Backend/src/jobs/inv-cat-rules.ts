/* INVENTORY CATALOGUE · the rules, pure (no network, no store). Port of the catalogue part of Pricing-API/InvSync.gs
 * (invTsv_, invPick_, invCatalogMap_ and the row building inside INV_STEPS.cat). test/inv-catalog.test.ts runs the REAL .gs next
 * to these and requires the same answers.
 *
 * THE RULE (change 1 of 24 Oct): a value already held ALWAYS wins over Amazon's; Amazon only fills what is empty. Kept exactly:
 *   parent ASIN, title, brand, picture, colour, size, sub-category: held first, Amazon's after;
 *   FNSKU is the one exception - the fresh FNSKU report wins; the held one stays when the report is missing or has no value;
 *   Listing Type is always recomputed from the open date (New within 90 days, else Old, empty with no date);
 *   Parent Title is never filled by this step: what is held stays.
 * NOT ported: invSeed_, which copied the hand-typed values from the old Google Sheets once. Whatever is in the store is what is held.
 * Hand edits (catedit) are NOT written into the catalogue; catalogMap() applies them on top for whoever reads the catalogue. */

import type { CatalogEdit, CatalogRow } from '../lib/inventory-store.ts';
import { DAY } from './inv-ship-rules.ts';

export const CAT_NEW_DAYS = 90;
export const CAT_BATCH = 8;                 // ASINs per catalogue call (as the old step)
export const MAX_LISTINGS = 100_000;

/** invTsv_ */
export function tsv(text: unknown): Record<string, string>[] {
  const lines = String(text || '').split(/\r?\n/);
  if (lines.length < 2) return [];
  const h = lines[0].split('\t').map(x => x.trim().toLowerCase()), out: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const c = lines[i].split('\t'), o: Record<string, string> = {};
    for (let j = 0; j < h.length; j++) o[h[j]] = c[j];
    out.push(o);
  }
  return out;
}

/** invPick_ */
export function pick(o: Record<string, string>, names: readonly string[]): string {
  for (const n of names) if (Object.hasOwn(o, n) && o[n] !== undefined && o[n] !== '') return o[n];
  return '';
}

export interface Listing { sku: string; asin: string; name: string; openDate: string }

/** The listings report -> [SKU, ASIN, item name, open date] (rows with no SKU dropped). A SKU twice: the last line wins. */
export function parseListings(text: string): { list: Listing[]; dupes: number } {
  const by = new Map<string, Listing>();
  let dupes = 0;
  for (const r of tsv(text)) {
    const sku = pick(r, ['seller-sku', 'sku']);
    if (!sku) continue;
    if (by.has(sku)) dupes++;
    by.set(sku, { sku, asin: pick(r, ['asin1', 'asin']), name: pick(r, ['item-name']), openDate: String(pick(r, ['open-date']) || '') });
  }
  return { list: [...by.values()], dupes };
}

/** The FNSKU report -> SKU -> FNSKU ('' when the line has none). */
export function parseFnsku(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of tsv(text)) { const s = pick(r, ['sku', 'seller-sku']); if (s) m.set(s, pick(r, ['fnsku'])); }
  return m;
}

/** What the catalogue call knows about one ASIN: [name, brand, picture, parent ASIN, colour, size, category]. */
export type Info = [string, string, string, string, string, string, string];

const arr = (x: unknown): any[] => (Array.isArray(x) ? x : []);

/** The .gs reading of one catalogue item (MAIN picture, else the first; the first parent ASIN; the browse category, else the product type). */
export function itemInfo(it: any): Info {
  const sum = arr(it?.summaries)[0] || {};
  let img = '';
  const ig = arr(it?.images)[0];
  if (ig) {
    const imgs = arr(ig.images);
    for (const x of imgs) if (x?.variant === 'MAIN') { img = x.link; break; }
    if (!img && imgs.length) img = imgs[0].link;
  }
  let parent = '';
  for (const g of arr(it?.relationships)) for (const r of arr(g?.relationships)) if (!parent && arr(r?.parentAsins).length) parent = r.parentAsins[0];
  const cat = (sum.browseClassification && sum.browseClassification.displayName) || (arr(it?.productTypes)[0] || {}).productType || '';
  const s = (v: unknown) => (v == null ? '' : String(v));
  return [s(sum.itemName), s(sum.brand), s(img), s(parent), s(sum.color), s(sum.size), s(cat)];
}

const text = (v: unknown): string => String(v == null ? '' : v).trim();
/** keep(): the value held wins; Amazon's only fills an empty one. */
export const keep = (old: unknown, api: unknown): string => text(old) || text(api);
const orNull = (s: string): string | null => (s === '' ? null : s);

/** Listings the catalogue call is needed for: an ASIN we know nothing useful about (not held, or held with no picture or no parent). */
export function needLookup(listings: readonly Listing[], prev: ReadonlyMap<string, CatalogRow>): string[] {
  const need = new Set<string>();
  for (const l of listings) { const p = prev.get(l.sku); if (l.asin && (!p || !text(p.image_url) || !text(p.parent_asin))) need.add(l.asin); }
  return [...need];
}

/** Listing Type from the open date. */
export function listingType(openDate: string, now: number): string {
  const m = openDate.match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? ((now - Date.UTC(+m[1], +m[2] - 1, +m[3])) / DAY <= CAT_NEW_DAYS ? 'New' : 'Old') : '';
}

/** The catalogue rows. `info` = what the catalogue call said (an ASIN that was asked about but not answered is absent: that is fine);
 *  `fn` = the FNSKU report, or null when it was not available (held FNSKUs stay). A listing whose ASIN was NOT looked up although it
 *  needed to be (a failed or unreached batch) is skipped: writing it now would pin the listing's own name as the held title. */
export function buildRows(listings: readonly Listing[], fn: ReadonlyMap<string, string> | null, info: ReadonlyMap<string, Info>,
  prev: ReadonlyMap<string, CatalogRow>, now: number, notLooked: ReadonlySet<string> = new Set()): { rows: CatalogRow[]; skipped: string[] } {
  const rows: CatalogRow[] = [], skipped: string[] = [];
  for (const l of listings) {
    const p = prev.get(l.sku);
    if (l.asin && notLooked.has(l.asin)) { skipped.push(l.sku); continue; }
    const inf: Info = info.get(l.asin) || ['', '', '', '', '', '', ''];
    const heldFn = text(p?.fnsku);
    const fresh = fn ? (fn.get(l.sku) || '') : heldFn;
    rows.push({
      sku: l.sku, asin: orNull(l.asin), fnsku: orNull(fresh || heldFn),
      parent_asin: orNull(keep(p?.parent_asin, inf[3])), title: orNull(keep(p?.title, inf[0] || l.name)), brand_name: orNull(keep(p?.brand_name, inf[1])),
      image_url: orNull(keep(p?.image_url, inf[2])), color: orNull(keep(p?.color, inf[4])), size: orNull(keep(p?.size, inf[5])),
      sub_category: orNull(keep(p?.sub_category, inf[6])), listing_type: orNull(listingType(l.openDate, now)),
      // never filled here; the .gs carried `p[12] || ''` untouched (not trimmed)
      parent_title: orNull(String(p?.parent_title ?? '')),
    });
  }
  rows.sort((x, y) => (x.sku < y.sku ? -1 : x.sku > y.sku ? 1 : 0));
  return { rows, skipped };
}

/* ---------- hand edits on top (invCatalogMap_) ---------- */

export interface CatMapEntry { asin?: string; parent?: string; image?: string; color?: string; size?: string; subcat?: string }
const EDIT_FIELD: Record<string, keyof CatMapEntry> = {
  parent: 'parent', parent_asin: 'parent', image: 'image', image_url: 'image', color: 'color', size: 'size', subcat: 'subcat', sub_category: 'subcat',
};

/** invCatalogMap_: SKU -> { asin, parent, image, color, size, subcat } from the catalogue, then each hand edit on top (an empty edit changes nothing;
 *  an edit for a SKU the catalogue does not know makes an entry of its own). */
export function catalogMap(rows: readonly CatalogRow[], edits: readonly CatalogEdit[]): Map<string, CatMapEntry> {
  const map = new Map<string, CatMapEntry>();
  for (const r of rows) map.set(r.sku, { asin: r.asin ?? '', parent: r.parent_asin ?? '', image: r.image_url ?? '', color: r.color ?? '', size: r.size ?? '', subcat: r.sub_category ?? '' });
  for (const e of edits) {
    const key = Object.hasOwn(EDIT_FIELD, e.field) ? EDIT_FIELD[e.field] : null;
    if (!key || !e.value) continue;
    let m = map.get(e.sku);
    if (!m) { m = {}; map.set(e.sku, m); }
    m[key] = e.value;
  }
  return map;
}

/* ---------- comparing with what the store holds ---------- */

export const CAT_FIELDS = ['asin', 'fnsku', 'parent_asin', 'title', 'brand_name', 'image_url', 'color', 'size', 'sub_category', 'listing_type', 'parent_title'] as const;
const norm = (v: unknown): string => (v == null ? '' : String(v));

export interface CatCompare {
  same: number; fresh: number; changed: number; onlyInStore: number;
  toWrite: CatalogRow[];
  samples: { new: unknown[]; changed: unknown[]; onlyInStore: string[] };
}

export function compareCatalog(fresh: readonly CatalogRow[], held: readonly CatalogRow[]): CatCompare {
  const had = new Map(held.map(r => [r.sku, r]));
  const seen = new Set<string>();
  const out: CatCompare = { same: 0, fresh: 0, changed: 0, onlyInStore: 0, toWrite: [], samples: { new: [], changed: [], onlyInStore: [] } };
  for (const r of fresh) {
    seen.add(r.sku);
    const h = had.get(r.sku);
    if (!h) { out.fresh++; out.toWrite.push(r); if (out.samples.new.length < 5) out.samples.new.push({ sku: r.sku, asin: r.asin, title: r.title }); continue; }
    const diff: Record<string, [string, string]> = {};
    for (const f of CAT_FIELDS) if (norm(h[f]) !== norm(r[f])) diff[f] = [norm(h[f]), norm(r[f])];
    if (!Object.keys(diff).length) { out.same++; continue; }
    out.changed++;
    out.toWrite.push(h.first_seen_at !== undefined ? { ...r, first_seen_at: h.first_seen_at } : r);
    if (out.samples.changed.length < 5) out.samples.changed.push({ sku: r.sku, diff });
  }
  for (const h of held) if (!seen.has(h.sku)) { out.onlyInStore++; if (out.samples.onlyInStore.length < 5) out.samples.onlyInStore.push(h.sku); }
  return out;
}
