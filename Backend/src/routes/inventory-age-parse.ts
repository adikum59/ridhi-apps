/* FBA inventory age: reading the report text. The PURE part of the route (no Amazon, no store), ported line for line from
 * Pricing-API/InventoryAge.gs (parseTsv_, pick_, and the second half of agePoll_) plus num_ from SpApi.gs.
 *
 * The rules, each kept exactly as the .gs has them (test/inventory-age-equivalence.test.ts runs the REAL .gs beside this on fixed and
 * random reports and requires the same answer):
 *   - the first line is the header; names are trimmed and lower-cased; a data line is cut at tabs; an EMPTY line is skipped (a line of
 *     spaces is not: it just has no SKU); a cell a line does not have is undefined; two columns with one name: the later one wins;
 *   - age buckets = every column whose name matches /inv[-_ ]?age|inventory[-_ ]?age/i. Their names are READ from the report (Amazon
 *     has moved the bucket boundaries over the years), never hard-coded; each row's `age` holds one number per bucket, `total` their sum;
 *   - storage column = a column naming storage AND cost|fee|charge but not long-term; else the first column naming storage; else '';
 *   - AVAILABLE is not the column called `available` (it counts more than Amazon can ship today: RQL147-K read 13 there while Seller
 *     Central showed 7). The explicit order is afn-fulfillable-quantity, then sellable-quantity, then available, and the name that was
 *     used comes back as availCol so the screen can say which number it shows;
 *   - the SKU is the first non-empty of sku / msku / seller-sku, trimmed; a row without one is dropped; parent comes from the parents
 *     list; worst ageing first (stable: equal totals keep the report's order); at most 3000 rows are kept, `total` counts them all;
 *   - a report with a header but no data lines answers { rows: [], ageCols: [], total: 0 } and nothing else (as the .gs does).
 * One safety the .gs does not have: a parent is only taken from the parents list's OWN keys (a SKU called "constructor" or "toString"
 * would have picked up a function from the object's prototype). */

export const MAX_ROWS_KEPT = 3000;
/** A header with more columns than this is not an inventory report. */
export const MAX_HEADERS = 2000;
export const AVAIL_PREF = ['afn-fulfillable-quantity', 'sellable-quantity', 'available'] as const;
export const SKU_HEADERS = ['sku', 'msku', 'seller-sku'] as const;

export interface AgeRow {
  sku: string; asin: string; parent: string; fnsku: string; product: string;
  available: number; storage: number; age: Record<string, number>; total: number;
}

export interface AgeDone {
  ok: true; status: 'done'; rows: AgeRow[]; ageCols: string[]; total: number;
  /** absent only when the report had no data lines (the .gs answers just rows / ageCols / total then) */
  storageCol?: string; availCol?: string; headers?: string[];
  /** set by the route when the parent ASINs could not be read (they are blank then) */
  parentsNote?: string;
}

type Cells = Record<string, string | undefined>;

/** num_ (SpApi.gs): parseFloat, and anything that is not a number is 0. */
export function num(v: unknown): number {
  const f = parseFloat(v as string);
  return Number.isNaN(f) ? 0 : f;
}

/** parseTsv_: TSV text -> one object per data line, keyed by the lower-cased trimmed header. */
export function parseTsv(text: unknown): Cells[] {
  const lines = String(text || '').split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = lines[0].split('\t').map(h => h.trim().toLowerCase());
  if (headers.length > MAX_HEADERS) throw new Error(`the report has ${headers.length} columns, over the limit of ${MAX_HEADERS}; it is not the inventory planning report`);
  const out: Cells[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const c = lines[i].split('\t'), o: Cells = {};
    for (let j = 0; j < headers.length; j++) o[headers[j]] = c[j];
    out.push(o);
  }
  return out;
}

/** pick_: the first non-empty value among the candidate keys of an object. */
export function pick(o: Cells, names: readonly string[]): string {
  for (let i = 0; i < names.length; i++) if (o[names[i]] !== undefined && o[names[i]] !== '') return o[names[i]] as string;
  return '';
}

const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** The rest of agePoll_ once the report text is in hand. `parents` maps SKU -> parent ASIN (may be empty). */
export function parseAge(text: unknown, parents: Record<string, string>): AgeDone {
  const rows = parseTsv(text);
  if (!rows.length) return { ok: true, status: 'done', rows: [], ageCols: [], total: 0 };

  const headers = Object.keys(rows[0]);
  const ageCols = headers.filter(h => /inv[-_ ]?age|inventory[-_ ]?age/i.test(h));
  const storageCol = headers.filter(h => /storage/i.test(h) && /cost|fee|charge/i.test(h) && !/long.?term/i.test(h))[0]
    || headers.filter(h => /storage/i.test(h))[0] || '';

  let availCol = '';
  for (let ai = 0; ai < AVAIL_PREF.length && !availCol; ai++) {
    for (let hi = 0; hi < headers.length; hi++) {
      if (String(headers[hi]).trim().toLowerCase() === AVAIL_PREF[ai]) { availCol = headers[hi]; break; }
    }
  }

  const out = rows.map((x): AgeRow | null => {
    const sku = String(pick(x, SKU_HEADERS) || '').trim();
    if (!sku) return null;
    const p = hasOwn(parents, sku) ? parents[sku] : '';
    const o: AgeRow = {
      sku, asin: pick(x, ['asin']) || '', parent: typeof p === 'string' ? p : '', fnsku: String(pick(x, ['fnsku', 'fn-sku']) || '').trim(),
      product: String(pick(x, ['product-name', 'item-name']) || '').slice(0, 90),
      available: availCol ? num(x[availCol]) : num(pick(x, AVAIL_PREF)),
      storage: storageCol ? num(x[storageCol]) : 0,
      age: {}, total: 0,
    };
    ageCols.forEach(h => { const v = num(x[h]); o.age[h] = v; o.total += v; });
    return o;
  }).filter((r): r is AgeRow => r !== null).sort((a, b) => b.total - a.total);   // worst ageing first

  return { ok: true, status: 'done', rows: out.slice(0, MAX_ROWS_KEPT), ageCols, storageCol, availCol, headers, total: out.length };
}

/** A parsed answer that cannot be right, said in words ('' = fine). The .gs answered ok:true with no rows for these, which a screen reads
 *  as "no stock": a report with data lines but no SKU column is not the inventory planning report (an error page, a wrong report type). */
export function ageProblem(a: AgeDone): string {
  if (a.headers && !a.headers.some(h => (SKU_HEADERS as readonly string[]).includes(h))) {
    return 'the report has no SKU column (columns seen: ' + a.headers.slice(0, 8).join(', ').slice(0, 160) + '); it is not the inventory planning report';
  }
  return '';
}
