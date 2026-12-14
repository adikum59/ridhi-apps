/* ?imgsku=<sku,sku,…> and ?piclinks=<url|url|…> — pictures for imported orders. Apps Script (Code.gs doGet):
 *
 *   if (p.imgsku) return json_(skuImages_(p.imgsku));
 *   if (p.piclinks) return json_(pictureLinks_(p.piclinks));
 *
 * Ported from Pricing-API/SkuPictures.gs (skuAsinMap_, skuImages_, skuImgWhy_, pictureLinks_) and the one Research.gs
 * helper it uses (lhImages_: which MAIN photo of an ASIN to take). skuImgTest (an editor log) is not ported.
 *
 *   imgsku    SKU → ASIN out of the seller's own Catalog tabs (SP: "Catalog", CPC: "CPC Catalog"), ASIN → picture from Amazon's
 *             catalogue, 20 ASINs a call, 300 ms apart. Answer { ok, n, asked, d: { SKU: url }, diag, why? }.
 *   piclinks  a share page (kommodo.ai/i/…, imgur.com/…, ibb.co/…) → the picture's own address. At most 60. Answer { d, n }.
 *
 * WHERE THE CATALOG ROWS COME FROM IS GIVEN (CatalogSource): today they are two Google Sheet tabs, and nothing in the backend
 * reads Google Sheets. Whoever wires this route says where those rows live (a Supabase copy of the tabs, for instance).
 * The catalogue call goes through the Amazon gateway (dataset "catalog"), so it obeys the switches and the speed limit.
 *
 * Quirks kept (so the answer is the same as Apps Script's, byte for byte on the same data):
 *   - SKUs are upper-cased; an ASIN must be 10 letters/digits; the FIRST row that has a SKU wins; the header row is FOUND in
 *     the first 10 rows by its "SKU" and "ASIN" cells, not assumed to be row 1; only the first 12 columns are read.
 *   - one brand's workbook failing is not fatal (the other may answer) but it is SAID, in diag and in why.
 *   - a SKU asked for twice makes n smaller than asked, so such an answer carries a why (an empty one when nothing is missing).
 *   - the catalogue picture is the SMALLEST MAIN image at least 150 px wide, else the largest MAIN there is.
 *   - the brand is always SP for the catalogue call (Apps Script never set it for this route).
 * Differences, all on purpose (a failure used to be swallowed; now it is refused or limited):
 *   - more than 500 SKUs, or a request over 60,000 characters, is refused; so is a piclinks list over 12,000 characters;
 *   - when EVERY catalogue call failed, or EVERY catalog tab was unreadable, the answer is ok:false with the reason (Apps
 *     Script answered ok:true with no pictures and a why, which a page reads as "this product has no photo");
 *   - a catalogue call that fails (error from Amazon, our limit) counts as an errored batch; Apps Script counted only a thrown
 *     error and ignored lhImages_'s own { ok:false };
 *   - the whole lookup has a time budget (45 s): ASINs not reached are left out and the why says so;
 *   - share pages: only https pages on those hosts are fetched, a redirect is followed only to those same hosts, a page is cut
 *     off at 2 MB, each fetch has a 10 s limit, 6 at a time, 40 s in all, and one page failing does not sink the others
 *     (Apps Script's fetchAll threw for all of them if one request threw). */

import type { Ctx, Route } from '../lib/router.ts';
import { amazonGateway } from '../lib/router.ts';
import type { AmazonGateway } from '../lib/gateway.ts';
import type { Brand } from '../lib/env.ts';
import { marketplaceId } from '../lib/amazon.ts';
import { withTimeout } from '../lib/with-timeout.ts';

export const CATALOG_TABS: Record<Brand, string> = { SP: 'Catalog', CPC: 'CPC Catalog' };
export const ASIN = /^[A-Z0-9]{10}$/;
export const MAX_SKUS = 500;
export const MAX_CSV_CHARS = 60_000;
export const MAX_LINK_CHARS = 12_000;
export const MAX_CATALOG_ROWS = 200_000;
export const CHUNK = 20;
export const CHUNK_GAP_MS = 300;
export const LOOKUP_BUDGET_MS = 45_000;
export const CATALOG_TIMEOUT_MS = 60_000;
export const CALL_TIMEOUT_MS = 30_000;

/* ------------------------------------------------------------------ SKU -> ASIN */

export interface CatalogTab {
  /** the tab's rows, header included (like getRange(1,1,lastRow,12)); null = the workbook has no tab of that name */
  rows: unknown[][] | null;
  /** when rows is null: the tab names the workbook does have (first 25 are shown) */
  tabsSeen?: string[];
}
export interface CatalogSource {
  /** Throws when the workbook cannot be opened (the answer says "cannot open that workbook: …"). */
  load(brand: Brand, tab: string): Promise<CatalogTab>;
}

export interface Note {
  brand: Brand; tab: string; n: number;
  error?: string; tabsSeen?: string[]; row1?: string[]; headerRow?: number; noAsin?: number;
}

const text = (e: unknown) => String((e as Error)?.message || e);

export async function skuAsinMap(src: CatalogSource, timeoutMs = CATALOG_TIMEOUT_MS): Promise<{ map: Record<string, string>; diag: Note[] }> {
  const out: Record<string, string> = {}, diag: Note[] = [];
  for (const brand of ['SP', 'CPC'] as Brand[]) {
    const tab = CATALOG_TABS[brand];
    const note: Note = { brand, tab, n: 0 };
    diag.push(note);
    try {
      const got = await withTimeout(() => src.load(brand, tab), timeoutMs, `reading the "${tab}" tab`);
      if (!got || typeof got !== 'object') throw new Error('the catalog answer was not an object');
      if (got.rows === null) {
        note.error = 'no tab named "' + tab + '"';
        note.tabsSeen = (Array.isArray(got.tabsSeen) ? got.tabsSeen : []).map(String).slice(0, 25);
        continue;
      }
      if (!Array.isArray(got.rows)) throw new Error('the catalog rows were not a list');
      if (got.rows.length < 2) { note.error = 'that tab is empty'; continue; }
      if (got.rows.length > MAX_CATALOG_ROWS) { note.error = `that tab has more than ${MAX_CATALOG_ROWS} rows`; continue; }
      const rows = got.rows.map(r => (Array.isArray(r) ? r.slice(0, 12) : []));
      // BY NAME, not by position, and the header row is FOUND: a hand-kept tab can open with a totals strip.
      const scan = Math.min(rows.length, 10);
      let hr = -1, iSku = -1, iAsin = -1;
      for (let h = 0; h < scan; h++) {
        const head = rows[h].map(c => String(c ?? '').trim().toLowerCase());
        const hs = head.indexOf('sku'), ha = head.indexOf('asin');
        if (hs >= 0 && ha >= 0) { hr = h; iSku = hs; iAsin = ha; break; }
      }
      if (hr < 0) {
        note.error = 'no row in the first ' + scan + ' carries both a "SKU" and an "ASIN" column';
        note.row1 = rows[0].map(c => String(c ?? '').slice(0, 20));
        continue;
      }
      note.headerRow = hr + 1;
      let noAsin = 0;
      for (let r = hr + 1; r < rows.length; r++) {
        const sku = String(rows[r][iSku] || '').trim().toUpperCase();
        if (!sku) continue;
        const asin = String(rows[r][iAsin] || '').trim().toUpperCase();
        if (!ASIN.test(asin)) { noAsin++; continue; }
        if (!out[sku]) { out[sku] = asin; note.n++; }
      }
      if (noAsin) note.noAsin = noAsin;
    } catch (e) {
      // Still not fatal — the other brand may answer — but it is SAID, not swallowed.
      note.error = 'cannot open that workbook: ' + text(e);
    }
  }
  return { map: out, diag };
}

/** One sentence a person can act on, built out of what the lookup actually met on the way. */
export function skuImgWhy(diag: Note[], miss: string[], nAsin: number, nImg: number, hurt: number): string {
  const say: string[] = [], broken: string[] = [];
  let pairs = 0;
  diag.forEach(d => {
    pairs += d.n;
    if (d.error) broken.push(d.tab + ': ' + d.error);
  });
  if (!pairs) {
    say.push('The Catalog tabs gave no SKU → ASIN pairs at all' + (broken.length ? ' — ' + broken.join('; ') : '') + '.');
  } else {
    if (broken.length) say.push(broken.join('; ') + '.');
    if (miss.length) say.push(miss.length + ' SKU(s) are not in the Catalog tabs (e.g. ' + miss.slice(0, 5).join(', ') + ').');
    if (nAsin && !nImg) say.push('The catalogue returned no image for any of the ' + nAsin + ' ASIN(s) that were found.');
    else if (nAsin && nImg < nAsin) say.push('The catalogue had no image for ' + (nAsin - nImg) + ' of ' + nAsin + ' ASIN(s).');
  }
  if (hurt) say.push(hurt + ' catalogue batch(es) errored.');
  return say.join(' ');
}

/* ------------------------------------------------------------------ ASIN -> picture */

/** Research.gs lhImages_, the choosing part: the MAIN photo per ASIN out of a catalogue answer's items. */
export function bestMainImages(items: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(items)) return out;
  for (const it of items as any[]) {
    if (!it || typeof it.asin !== 'string') continue;
    const imgs: any[] = (it.images && it.images[0] && it.images[0].images) || [];
    let best: { w: number; link: string } | null = null;
    for (const im of imgs) {
      if (!im || im.variant !== 'MAIN' || !im.link) continue;
      const w = Number(im.width) || 0;
      if (w < 150) continue;
      if (!best || w < best.w) best = { w, link: im.link };
    }
    // No MAIN at 150px+ — take the largest MAIN there is rather than showing nothing.
    if (!best) {
      for (const im of imgs) {
        if (!im || im.variant !== 'MAIN' || !im.link) continue;
        const w = Number(im.width) || 0;
        if (!best || w > best.w) best = { w, link: im.link };
      }
    }
    if (best) out[it.asin] = best.link;
  }
  return out;
}

/** The catalogue call, through the gateway. Up to 20 valid ASINs; throws on any failure (the caller counts the batch). */
export async function gatewayImages(gw: AmazonGateway, ctx: Ctx, asinsIn: string[]): Promise<Record<string, string>> {
  const asins = asinsIn.map(s => String(s).trim().toUpperCase()).filter(s => ASIN.test(s)).slice(0, CHUNK);
  if (!asins.length) return {};
  const r = await gw.call<{ items?: unknown }>('catalog.searchCatalogItems', 'SP', {
    path: '/catalog/2022-04-01/items',
    query: { marketplaceIds: marketplaceId(ctx.env, 'SP'), identifiers: asins.join(','), identifiersType: 'ASIN', pageSize: CHUNK, includedData: 'images,relationships' },
  }, { dataset: 'catalog', job: 'route:imgsku' });
  if (!r || typeof r !== 'object') throw new Error('the catalogue answered nothing readable');
  return bestMainImages(r.items);
}

export interface ImagesDeps {
  catalog: CatalogSource;
  /** up to 20 ASINs → { ASIN: picture url } for those that have one; throws when the call failed */
  images: (asins: string[]) => Promise<Record<string, unknown>>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  budgetMs?: number;
}

export interface SkuImagesAnswer { ok: true; n: number; asked: number; d: Record<string, string>; diag?: Note[]; why?: string }

/** Pull the SKUs out of the request the way the .gs does: split on commas, trim, upper-case, drop empties. */
export const wantedSkus = (csv: unknown): string[] => String(csv || '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean);

/** skuImages_. Also says how many catalogue batches were tried and how many failed, for the route's refusals. */
export async function skuImages(skusCsv: unknown, deps: ImagesDeps): Promise<{ answer: SkuImagesAnswer; chunks: number; hurt: number; diag: Note[] }> {
  const want = wantedSkus(skusCsv);
  if (!want.length) return { answer: { ok: true, n: 0, asked: 0, d: {} }, chunks: 0, hurt: 0, diag: [] };
  const sleep = deps.sleep || (ms => new Promise<void>(r => setTimeout(r, ms)));
  const now = deps.now || Date.now;
  const deadline = now() + (deps.budgetMs ?? LOOKUP_BUDGET_MS);
  const cat = await skuAsinMap(deps.catalog), map = cat.map;
  const asinOf: Record<string, string> = {}, asins: string[] = [], miss: string[] = [];
  want.forEach(sku => {
    const a = map[sku];
    if (a) { asinOf[sku] = a; if (asins.indexOf(a) < 0) asins.push(a); }
    else miss.push(sku);
  });
  const imgOf: Record<string, string> = {};
  let hurt = 0, chunks = 0, notReached = 0;
  // Twenty at a time: the catalogue call rejects the whole batch past that.
  for (let i = 0; i < asins.length; i += CHUNK) {
    if (now() > deadline) { notReached = asins.length - i; break; }
    const chunk = asins.slice(i, i + CHUNK);
    chunks++;
    try {
      const got = (await withTimeout(() => deps.images(chunk), CALL_TIMEOUT_MS, 'the catalogue call')) || {};
      Object.keys(got).forEach(a => { const v = got[a]; if (typeof v === 'string' && v) imgOf[a] = v; });
    } catch { hurt++; /* one bad chunk must not cost the rest — but it is counted */ }
    if (i + CHUNK < asins.length) await sleep(CHUNK_GAP_MS);
  }
  const out: Record<string, string> = {};
  want.forEach(sku => { const a = asinOf[sku]; if (a && imgOf[a]) out[sku] = imgOf[a]; });
  const res: SkuImagesAnswer = { ok: true, n: Object.keys(out).length, asked: want.length, d: out, diag: cat.diag };
  // A picture that does not arrive reads as "this product has no photo" — so anything short of a full answer says why.
  if (res.n < want.length) {
    res.why = skuImgWhy(cat.diag, miss, asins.length, Object.keys(imgOf).length, hurt);
    if (notReached) res.why += (res.why ? ' ' : '') + `Stopped after ${Math.round((deps.budgetMs ?? LOOKUP_BUDGET_MS) / 1000)} s: ${notReached} ASIN(s) were not looked up.`;
  }
  return { answer: res, chunks, hurt, diag: cat.diag };
}

export interface SkuImagesRouteDeps {
  catalog: CatalogSource;
  /** defaults to the catalogue call through the Amazon gateway */
  images?: (asins: string[], ctx: Ctx) => Promise<Record<string, unknown>>;
  sleep?: (ms: number) => Promise<void>;
  budgetMs?: number;
}

export function makeSkuImagesRoute(deps: SkuImagesRouteDeps): Route {
  return {
    name: 'imgsku',
    method: 'GET',
    param: 'imgsku',
    auth: 'key',
    async run(p, ctx) {
      const csv = String(p.imgsku ?? '');
      if (csv.length > MAX_CSV_CHARS) throw new Error(`The SKU list is longer than ${MAX_CSV_CHARS} characters.`);
      const asked = wantedSkus(csv).length;
      if (asked > MAX_SKUS) throw new Error(`Too many SKUs: ${asked} asked, at most ${MAX_SKUS} at a time.`);
      const used: { gw?: AmazonGateway } = {};
      const images = deps.images
        ? (asins: string[]) => deps.images!(asins, ctx)
        : async (asins: string[]) => { used.gw = used.gw || await amazonGateway(ctx); return gatewayImages(used.gw, ctx, asins); };
      let r: Awaited<ReturnType<typeof skuImages>>;
      try {
        r = await skuImages(csv, { catalog: deps.catalog, images, sleep: deps.sleep, now: ctx.now, budgetMs: deps.budgetMs });
      } finally {
        if (used.gw) await used.gw.flush(ctx.db);
      }
      // A broken lookup must not look like "no photo": every catalog tab unreadable, or every catalogue call failed.
      if (r.diag.length && r.diag.every(d => d.error)) throw new Error(('No SKU → ASIN list could be read. ' + (r.answer.why || '')).slice(0, 280));
      if (r.chunks > 0 && r.hurt === r.chunks) throw new Error(('The catalogue could not be asked: all ' + r.chunks + ' call(s) failed. ' + (r.answer.why || '')).slice(0, 280));
      return r.answer;
    },
  };
}

/* ------------------------------------------------------------------ a share page -> its picture */

/** The same test the .gs applies to every address in the list. */
export const PIC_LINK = /^https:\/\/(www\.)?(kommodo\.ai\/i\/|imgur\.com\/|ibb\.co\/)/i;
const PIC_HOSTS = new Set(['kommodo.ai', 'www.kommodo.ai', 'imgur.com', 'www.imgur.com', 'ibb.co', 'www.ibb.co']);
export const MAX_LINKS = 60;
export const PAGE_MAX_BYTES = 2_000_000;
export const PAGE_TIMEOUT_MS = 10_000;
export const LINKS_BUDGET_MS = 40_000;
const LINK_WORKERS = 6;

/** pictureLinks_, the reading part: the picture's own address in a page, or '' (only https counts). */
export function pictureFrom(u: string, html: string): string {
  if (!html) return '';
  const id = (u.match(/kommodo\.ai\/i\/([A-Za-z0-9_-]+)/i) || [])[1];
  let pic = '';
  if (id) {
    const m = html.match(new RegExp('https://[a-z0-9-]+\\.komododecks\\.com/\\d{6}/\\d{2}/' + id + '/image\\.(?:jpg|jpeg|png|webp)'));
    pic = m ? m[0] : '';
  } else {
    const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    pic = og ? og[1] : '';
  }
  return /^https:\/\//i.test(pic) ? pic : '';
}

/** One page's text, or '' when it did not answer 200 (the .gs: "html = code === 200 ? text : ''"). May throw. */
export type PageFetcher = (url: string) => Promise<string>;

async function readCapped(res: Response, max: number): Promise<string> {
  const len = Number(res.headers.get('content-length'));
  if (len > max) return '';
  if (!res.body) { const t = await res.text(); return t.length > max ? '' : t; }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let total = 0, s = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => undefined); return ''; }
    s += dec.decode(value, { stream: true });
  }
  return s + dec.decode();
}

export function makePageFetcher(o: { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number } = {}): PageFetcher {
  const f = o.fetch || fetch, timeoutMs = o.timeoutMs ?? PAGE_TIMEOUT_MS, maxBytes = o.maxBytes ?? PAGE_MAX_BYTES;
  return async (url: string) => {
    let cur = url;
    for (let hop = 0; hop < 4; hop++) {
      const u = new URL(cur);
      if (u.protocol !== 'https:' || !PIC_HOSTS.has(u.hostname.toLowerCase())) return '';   // never leave the three sites
      const res = await f(cur, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!loc) return '';
        cur = new URL(loc, cur).toString();
        continue;
      }
      if (res.status !== 200) { await res.body?.cancel().catch(() => undefined); return ''; }
      return readCapped(res, maxBytes);
    }
    return '';
  };
}

export async function pictureLinks(list: unknown, fetchPage: PageFetcher, o: { now?: () => number; budgetMs?: number; workers?: number } = {}): Promise<{ d: Record<string, string>; n: number }> {
  const urls = String(list || '').split('|').map(s => s.trim()).filter(s => PIC_LINK.test(s)).slice(0, MAX_LINKS);
  const out: Record<string, string> = {};
  if (!urls.length) return { d: out, n: 0 };
  const now = o.now || Date.now, deadline = now() + (o.budgetMs ?? LINKS_BUDGET_MS);
  const unique = [...new Set(urls)];
  const found = new Map<string, string>();
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= unique.length || now() > deadline) return;
      const u = unique[i];
      let html = '';
      try { html = await fetchPage(u); } catch { html = ''; }
      const pic = pictureFrom(u, html);
      if (pic) found.set(u, pic);
    }
  };
  await Promise.all(Array.from({ length: Math.min(o.workers ?? LINK_WORKERS, unique.length) }, worker));
  for (const u of urls) { const pic = found.get(u); if (pic) out[u] = pic; }       // in the order asked, as the .gs fills it
  return { d: out, n: Object.keys(out).length };
}

export function makePictureLinksRoute(deps: { fetchPage?: PageFetcher; budgetMs?: number } = {}): Route {
  const fetchPage = deps.fetchPage || makePageFetcher();
  return {
    name: 'piclinks',
    method: 'GET',
    param: 'piclinks',
    auth: 'key',
    async run(p, ctx) {
      const list = String(p.piclinks ?? '');
      if (list.length > MAX_LINK_CHARS) throw new Error(`The link list is longer than ${MAX_LINK_CHARS} characters.`);
      return pictureLinks(list, fetchPage, { now: ctx.now, budgetMs: deps.budgetMs });
    },
  };
}
