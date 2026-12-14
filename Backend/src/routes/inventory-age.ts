/* ?age=create and ?age=poll — FBA inventory age. Apps Script (Code.gs doGet), both GET, both behind the shared key:
 *
 *   if (p.age === 'create') { setBrand_(p.brand); return json_(ageCreate_()); }
 *   if (p.age === 'poll')   { setBrand_(p.brand); return json_(agePoll_(p.id)); }
 *
 * Ported from Pricing-API/InventoryAge.gs. Asks Amazon for GET_FBA_INVENTORY_PLANNING_DATA, then (polled by the screen) turns the TSV into
 * rows worst-ageing first. Callers today: Pricing-App Inventory Age ("Refresh both brands"), Listing Health, Parent Listing Review and
 * Replenish-App FG scanning (the FNSKU map). The same two Apps Script functions are also called by ListingMatch, SalesLive and Notifications
 * inside Apps Script; those do not come through this route.
 *
 *   create   ?age=create&brand=SP|CPC               -> { ok, reportId, brand, reused }       (old: { ok, reportId, brand })
 *   poll     ?age=poll&brand=SP|CPC&id=<reportId>   -> { ok:true, status:'processing' }
 *                                                      | { ok:true, status:'done', rows, ageCols, storageCol, availCol, headers, total }
 *                                                      | { ok:false, status:'FATAL'|'CANCELLED', error }  | { ok:false, error }
 *   A row: { sku, asin, parent, fnsku, product, available, storage, age: { <bucket column>: n }, total }.
 *
 * The parsing is parseAge (inventory-age-parse.ts), proven equal to the real InventoryAge.gs; the file download is inventory-age-doc.ts.
 * Every Amazon API call goes through the gateway: dataset "inventory-age", job "route:inventory-age". Until owner:inventory-age is set to
 * "backend" in the switches, both actions answer ok:false with "Not fetched: … belongs to apps-script" and send nothing.
 *
 * PARENT ASIN used to come from the brand's Catalog sheet tab. Now it comes from a ParentSource (the real one, storeParentSource, reads the
 * inventory tables: SKU -> parent_asin with the hand edits on top, as inventory-inputs.ts storeCatalogSource does). An empty or unreadable
 * catalogue is NEVER an error: the parents stay blank, exactly like the old "no Sheets access" fallback, and the answer carries a parentsNote.
 *
 * Differences from Apps Script, all on purpose (a failure used to be swallowed, or anything was accepted):
 *   - the brand must be SP or CPC (any case); the .gs read everything but "CPC" as SP, so a typo asked about the wrong brand;
 *   - the report id must look like one (letters, digits, - and _, at most 64); an empty one still answers "no report id";
 *   - create REUSES an equal report asked for in the last hour (lib/reports.ts findOrCreateReport: createReport is limited to about one a
 *     minute, and Apps Script's own report is visible to us), so a "Refresh" can show a snapshot up to an hour old; `reused` says so;
 *   - every call has a time limit (30 s; the download 60 s) and the file has size limits (see inventory-age-doc.ts);
 *   - a poll Amazon or our own speed limit holds back answers { ok:true, status:'processing', throttled:true, retryAfterMs } (nothing is
 *     lost, the screen simply polls again); a create held back answers ok:false and says "429" when Amazon said it, so the screen's quota
 *     message still shows;
 *   - DONE with no document, a gzip that will not unpack, an empty document, a report with no SKU column, or an answer that is not an object
 *     are errors; the .gs let some of them through as an empty list of stock;
 *   - `reused` and `parentsNote` are additions; nothing the screens read was removed or renamed. */

import type { Ctx, Route } from '../lib/router.ts';
import { amazonGateway } from '../lib/router.ts';
import { ThrottledError } from '../lib/gateway.ts';
import type { Brand } from '../lib/env.ts';
import { marketplaceId } from '../lib/amazon.ts';
import { findOrCreateReport } from '../lib/reports.ts';
import { withTimeout } from '../lib/with-timeout.ts';
import type { CatalogEdit, CatalogRow, InventoryStore } from '../lib/inventory-store.ts';
import { LIMITS, catalogLines } from '../jobs/inventory-inputs.ts';
import { ageProblem, parseAge, type AgeDone } from './inventory-age-parse.ts';
import { DOWNLOAD_TIMEOUT_MS, makeDownloader, reportText, type Download } from './inventory-age-doc.ts';

export { parseAge, parseTsv, pick, num, ageProblem, MAX_ROWS_KEPT, AVAIL_PREF, type AgeDone, type AgeRow } from './inventory-age-parse.ts';
export { makeDownloader, reportText, MAX_REPORT_CHARS, MAX_DOWNLOAD_BYTES, MAX_UNZIPPED_BYTES, type Download } from './inventory-age-doc.ts';

export const REPORT_TYPE = 'GET_FBA_INVENTORY_PLANNING_DATA';
export const JOB = 'route:inventory-age';
export const CALL_TIMEOUT_MS = 30_000;
export const PARENTS_TIMEOUT_MS = 60_000;
export const MAX_PARENTS = 600_000;
const REPORT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CALL = { dataset: 'inventory-age', job: JOB } as const;

/** SKU -> parent ASIN for one brand. Throws when it cannot be read (the route then leaves the parents blank). */
export interface ParentSource {
  parents(brand: Brand): Promise<Record<string, string>>;
}

const msg = (e: unknown): string => String((e as Error)?.message || e);

/** setBrand_, but strict: SP or CPC in any case, anything else is refused. */
export function ageBrand(v: unknown): Brand {
  const s = typeof v === 'string' ? v.trim().toUpperCase() : '';
  if (s === 'SP' || s === 'CPC') return s;
  throw new Error(`The brand must be SP or CPC (got "${String(v ?? '').slice(0, 20)}").`);
}

/* ------------------------------------------------------------------ the real parent source */

/** SKU -> parent ASIN out of the catalogue table with the hand edits on top (inventory-inputs.ts catalogLines: the same rule as
 *  storeCatalogSource and the Catalog tab's column D). An unreadable catalogue throws; the route turns that into blank parents. */
export function storeParentSource(store: InventoryStore): ParentSource {
  return {
    async parents(brand: Brand): Promise<Record<string, string>> {
      const b = ageBrand(brand);
      const [cat, edits] = await Promise.all([store.getCatalog(b), store.getCatalogEdits(b)]);
      if (!Array.isArray(cat)) throw new Error(`${b} catalogue: the store did not answer a list`);
      if (!Array.isArray(edits)) throw new Error(`${b} catalogue edits: the store did not answer a list`);
      if (cat.length > LIMITS.maxCat) throw new Error(`${b} catalogue: ${cat.length} rows is over the limit of ${LIMITS.maxCat}`);
      if (edits.length > LIMITS.maxCat * 4) throw new Error(`${b} catalogue edits: ${edits.length} rows is over the limit of ${LIMITS.maxCat * 4}`);
      const lines = catalogLines(cat as CatalogRow[], edits as CatalogEdit[]);
      const pairs: [string, string][] = [];
      for (const l of lines) { const sku = String(l[0]).trim(); if (sku) pairs.push([sku, String(l[3] ?? '')]); }
      return Object.fromEntries(pairs);
    },
  };
}

/** The parents for a brand, or a blank list and the reason. Never throws. */
async function loadParents(src: ParentSource, brand: Brand, ms: number): Promise<{ parents: Record<string, string>; note?: string }> {
  try {
    const got = await withTimeout(() => src.parents(brand), ms, 'reading the parent ASINs');
    if (!got || typeof got !== 'object' || Array.isArray(got)) throw new Error('the parent list was not an object');
    const n = Object.keys(got).length;
    if (n > MAX_PARENTS) throw new Error(`the parent list has ${n} entries, over the limit of ${MAX_PARENTS}`);
    if (!n) return { parents: {}, note: 'The catalogue holds no parent ASINs, so Parent is blank.' };
    return { parents: got };
  } catch (e) {
    return { parents: {}, note: ('Parent ASINs could not be read, so Parent is blank: ' + msg(e)).slice(0, 200) };
  }
}

/* ------------------------------------------------------------------ the route */

export interface InventoryAgeRouteDeps {
  parents: ParentSource;
  /** the file download; defaults to a plain https fetch with the time and size limits */
  download?: Download;
  callTimeoutMs?: number;
  downloadTimeoutMs?: number;
  parentsTimeoutMs?: number;
}

interface Limits { callMs: number; downMs: number; parentsMs: number; parents: ParentSource; download: Download }

const waiting = (e: ThrottledError) => ({ ok: true, status: 'processing', throttled: true, retryAfterMs: e.retryAfterMs });

function failed(e: unknown, max: number): object {
  const m = msg(e);
  if (e instanceof ThrottledError) {
    // Amazon's own 429 keeps the word the screen looks for to show its "report quota used up" message.
    return { ok: false, error: (m + (/Amazon said slow down/.test(m) ? ' (HTTP 429 from Amazon)' : '')).slice(0, max), retryAfterMs: e.retryAfterMs };
  }
  return { ok: false, error: m.slice(0, max) };
}

/** ageCreate_ */
async function create(p: Record<string, any>, ctx: Ctx, l: Limits): Promise<object> {
  const brand = ageBrand(p.brand);
  const gw = await amazonGateway(ctx);
  try {
    const r = await withTimeout(
      () => findOrCreateReport(gw, brand, { reportType: REPORT_TYPE, marketplaceIds: [marketplaceId(ctx.env, brand)] }, CALL, ctx.now),
      l.callMs * 2, 'asking Amazon for the inventory age report');            // two calls: look for an equal report, else ask for one
    return { ok: true, reportId: r.reportId, brand, reused: r.reused };
  } catch (e) {
    return failed(e, 400);
  } finally {
    await gw.flush(ctx.db);
  }
}

/** agePoll_ */
async function poll(p: Record<string, any>, ctx: Ctx, l: Limits): Promise<object> {
  const brand = ageBrand(p.brand);
  const id = String(p.id ?? '').trim();
  if (!id) return { ok: false, error: 'no report id' };
  if (!REPORT_ID.test(id)) throw new Error('That is not a report id.');
  const gw = await amazonGateway(ctx);
  try {
    let r: any;
    try {
      r = await withTimeout(() => gw.call('reports.getReport', brand, { path: '/reports/2021-06-30/reports/' + encodeURIComponent(id) }, CALL), l.callMs, 'asking Amazon how the report is going');
    } catch (e) { return e instanceof ThrottledError ? waiting(e) : { ok: false, error: msg(e).slice(0, 300) }; }
    if (!r || typeof r !== 'object') return { ok: false, error: 'Amazon answered nothing readable about the report' };
    const st = r.processingStatus;
    if (st === 'FATAL' || st === 'CANCELLED') return { ok: false, status: st, error: 'Report ended as ' + st };
    if (st !== 'DONE') return { ok: true, status: 'processing' };

    const docId = r.reportDocumentId;
    if (typeof docId !== 'string' || !docId || docId.length > 200) return { ok: false, error: 'document: Amazon says the report is done but named no document' };
    let doc: any;
    try {
      doc = await withTimeout(() => gw.call('reports.getReportDocument', brand, { path: '/reports/2021-06-30/documents/' + encodeURIComponent(docId) }, CALL), l.callMs, 'asking Amazon for the report file');
    } catch (e) { return e instanceof ThrottledError ? waiting(e) : { ok: false, error: 'document: ' + msg(e).slice(0, 200) }; }
    if (!doc || typeof doc !== 'object' || typeof doc.url !== 'string' || !doc.url) return { ok: false, error: 'document: Amazon gave no download address' };

    let text: string;
    try {
      const bytes = await withTimeout(() => l.download(doc.url), l.downMs + 250, 'downloading the report');          // the default download stops itself first, in words; this guards one that was injected
      text = reportText(bytes, doc.compressionAlgorithm);
    } catch (e) { return { ok: false, error: msg(e).slice(0, 300) }; }

    const { parents, note } = await loadParents(l.parents, brand, l.parentsMs);
    let answer: AgeDone;
    try { answer = parseAge(text, parents); } catch (e) { return { ok: false, error: msg(e).slice(0, 300) }; }
    const bad = ageProblem(answer);
    if (bad) return { ok: false, error: bad.slice(0, 300) };
    if (note && answer.rows.length) answer.parentsNote = note;
    return answer;
  } finally {
    await gw.flush(ctx.db);
  }
}

/** The two routes (age=create, age=poll). Register both: `apiRoutes: [...ROUTES, ...makeInventoryAgeRoute({ parents: storeParentSource(store) })]`. */
export function makeInventoryAgeRoute(deps: InventoryAgeRouteDeps): Route[] {
  if (!deps || !deps.parents || typeof deps.parents.parents !== 'function') throw new Error('makeInventoryAgeRoute needs a ParentSource.');
  const downMs = deps.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const l: Limits = {
    callMs: deps.callTimeoutMs ?? CALL_TIMEOUT_MS, downMs, parentsMs: deps.parentsTimeoutMs ?? PARENTS_TIMEOUT_MS,
    parents: deps.parents, download: deps.download || makeDownloader({ timeoutMs: downMs }),
  };
  return [
    { name: 'age:create', method: 'GET', param: 'age', value: 'create', auth: 'key', run: (p, ctx) => create(p, ctx, l) },
    { name: 'age:poll', method: 'GET', param: 'age', value: 'poll', auth: 'key', run: (p, ctx) => poll(p, ctx, l) },
  ];
}
