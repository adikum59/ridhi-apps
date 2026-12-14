process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { OPS } from '../src/lib/amazon-limits.ts';
import { ThrottledError } from '../src/lib/gateway.ts';
import { PausedError } from '../src/lib/gateway.ts';
import type { CatalogEdit, CatalogRow } from '../src/lib/inventory-store.ts';
import { makeInvCatalogJob, catMode, type CatMode } from '../src/jobs/inv-catalog.ts';
import { buildRows, catalogMap, compareCatalog, itemInfo, keep, listingType, needLookup, parseFnsku, parseListings, tsv } from '../src/jobs/inv-cat-rules.ts';
import { FNSKU_REPORT, LISTINGS_REPORT } from '../src/jobs/inv-cat-fetch.ts';
import { haveGs, plainJson } from './support-shopify.ts';
import { MemInventoryStore } from './support-inventory.ts';
import { DAY, FakeGw, NOW, httpErr, jobCtx, loadInvSync, rng, type Rng } from './support-inv-amazon.ts';

const GS = haveGs('InvSync.gs');

/* ---------- a fake Amazon: reports (asked, cooking, done, reused) and the catalogue ---------- */

interface CatWorld {
  listings: string;
  /** null = the FNSKU report ends FATAL */
  fn: string | null;
  items: Record<string, any>;
  /** polls of a report that answer "still cooking" before it is DONE */
  readyAfter?: number;
  gzip?: boolean;
  /** extra: make a catalogue call fail (return an Error) */
  failCat?: (asins: string[], n: number) => Error | undefined;
}
const tsvOf = (head: string[], rows: string[][]) => [head.join('\t'), ...rows.map(r => r.join('\t'))].join('\n');
const listingsTsv = (rows: [string, string, string, string][]) => tsvOf(['seller-sku', 'item-name', 'open-date', 'asin1', 'status'], rows.map(r => [r[0], r[2], r[3], r[1], 'Active']));
const fnTsv = (rows: [string, string][]) => tsvOf(['sku', 'fnsku', 'asin'], rows.map(r => [r[0], r[1], 'x']));

function catHandler(w: CatWorld) {
  const made: { reportId: string; reportType: string; polls: number }[] = [];
  let catCalls = 0;
  const h = (op: string, _brand: string, req: any): any => {
    if (op === 'reports.getReports') {
      const types = String(req.query.reportTypes).split(',');
      return { reports: made.filter(r => types.includes(r.reportType) && !(r.reportType === FNSKU_REPORT && w.fn === null)).map(r => ({ reportId: r.reportId, reportType: r.reportType, processingStatus: 'IN_PROGRESS' })) };
    }
    if (op === 'reports.createReport') { const r = { reportId: 'R' + (made.length + 1), reportType: req.body.reportType, polls: 0 }; made.push(r); return { reportId: r.reportId }; }
    if (op === 'reports.getReport') {
      const r = made.find(x => req.path.endsWith('/' + x.reportId))!;
      r.polls++;
      if (r.reportType === FNSKU_REPORT && w.fn === null) return { processingStatus: 'FATAL' };
      return r.polls > (w.readyAfter ?? 0) ? { processingStatus: 'DONE', reportDocumentId: 'D' + r.reportId } : { processingStatus: 'IN_PROGRESS' };
    }
    if (op === 'reports.getReportDocument') {
      const r = made.find(x => req.path.endsWith('/D' + x.reportId))!;
      const text = r.reportType === LISTINGS_REPORT ? w.listings : (w.fn as string);
      const bytes = w.gzip ? gzipSync(Buffer.from(text)) : Buffer.from(text);
      return { url: 'data:application/octet-stream;base64,' + bytes.toString('base64'), ...(w.gzip ? { compressionAlgorithm: 'GZIP' } : {}) };
    }
    if (op === 'catalog.searchCatalogItems') {
      const ids = String(req.query.identifiers).split(',');
      const bad = w.failCat?.(ids, ++catCalls);
      if (bad) throw bad;
      return { items: ids.map(a => w.items[a]).filter(Boolean) };
    }
    throw new Error('unexpected op ' + op);
  };
  return { h, made };
}
const mkGw = (w: CatWorld) => { const c = catHandler(w); const gw = new FakeGw(c.h); return Object.assign(gw, { made: c.made }); };

const clock = { ms: NOW };
const mkJob = (store: MemInventoryStore, mode: CatMode = 'write', extra: any = {}) => makeInvCatalogJob({ store, mode, sleep: async (ms: number) => { clock.ms += ms; }, ...extra });
const run = (job: ReturnType<typeof mkJob>, gw: FakeGw, brand?: 'SP' | 'CPC', o: any = {}) => { clock.ms = NOW; return job.run({ job: 'inv-catalog', ...(brand ? { brand } : {}) }, jobCtx(gw, { now: () => clock.ms, ...o })); };
const item = (asin: string, o: any = {}) => ({
  asin, summaries: [{ itemName: 'Title ' + asin, brand: 'FabriCrush', color: 'Red', size: 'M', browseClassification: { displayName: 'Kurtas' } }],
  images: [{ images: [{ variant: 'PT01', link: 'http://i/' + asin + '-pt' }, { variant: 'MAIN', link: 'http://i/' + asin + '-main' }] }],
  relationships: [{ relationships: [{ parentAsins: ['P' + asin] }] }], productTypes: [{ productType: 'SHIRT' }], ...o,
});
const row = (sku: string, o: Partial<CatalogRow> = {}): CatalogRow => ({ sku, asin: null, fnsku: null, parent_asin: null, title: null, brand_name: null, image_url: null, color: null, size: null, sub_category: null, listing_type: null, parent_title: null, ...o });
const cat = (s: MemInventoryStore, b = 'SP') => [...s.catalog].filter(([k]) => k.startsWith(b + '\u0001')).map(([, r]) => r).sort((a, b2) => (a.sku < b2.sku ? -1 : 1));
const OPEN_NEW = '2026-12-01 10:00:00 PST';

/* ---------- pure rules against the real .gs ---------- */

test('modes: only the exact words turn the job on', () => {
  for (const v of [undefined, '', 'off', 'on', 'true', 'writ', 'yes']) assert.equal(catMode(v), 'off', String(v));
  assert.equal(catMode('dry'), 'dry'); assert.equal(catMode(' Write '), 'write');
});

test('the report reader, keep() and the listing type: hand-checked, and against invTsv_ / invPick_', () => {
  assert.deepEqual(tsv('a\tb\r\n1\t2\r\n\r\n3\n'), [{ a: '1', b: '2' }, { a: '3', b: undefined }]);
  assert.deepEqual(tsv('only a header'), []); assert.deepEqual(tsv(''), []); assert.deepEqual(tsv(null), []);
  assert.equal(keep('  held ', 'api'), 'held'); assert.equal(keep('', ' api '), 'api'); assert.equal(keep(null, undefined), ''); assert.equal(keep('   ', 'x'), 'x');
  assert.equal(listingType('2026-09-14 00:00:00 PST', NOW), 'New'); assert.equal(listingType('2026-09-13 00:00:00 PST', NOW), 'Old');
  assert.equal(listingType('', NOW), ''); assert.equal(listingType('garbage', NOW), '');
  if (!GS) return;
  const g = loadInvSync();
  const r = rng(3);
  const texts = ['a\tb\r\n1\t2\r\n\r\n3\n', 'x', '', 'h1\th2\th1\nv1\tv2\tv3\nshort', ' SKU \tAsin1\nk1\tB0\n\nk2\tB1\n'];
  for (let i = 0; i < 60; i++) {
    const t = i < texts.length ? texts[i] : Array.from({ length: 1 + r.int(5) }, () => Array.from({ length: 1 + r.int(4) }, () => r.pick(['a', 'b', '', ' c ', 'seller-sku', 'sku'])).join('\t')).join(r.pick(['\n', '\r\n']));
    g.w.ctx.T = t;
    assert.deepEqual(plainJson(tsv(t)), plainJson(g.w.run('invTsv_(T)')), JSON.stringify(t));
  }
});

/* ---------- the whole step against the real .gs ---------- */

const COLS = ['sku', 'asin', 'fnsku', 'parent_asin', 'title', 'brand_name', 'image_url', 'color', 'size', 'sub_category', 'listing_type', 'parent_title'] as const;
const flat = (r: CatalogRow) => COLS.map(c => (r as any)[c] ?? '');
const asArray = (r: CatalogRow) => [r.sku, r.asin ?? '', r.fnsku ?? '', r.parent_asin ?? '', r.title ?? '', r.brand_name ?? '', r.image_url ?? '', r.color ?? '', r.size ?? '', r.sub_category ?? '', 0, r.listing_type ?? '', r.parent_title ?? ''];

function gsCat(w: CatWorld, prev: CatalogRow[]): any[][] {
  const g = loadInvSync();
  Object.assign(g.w.ctx, { LT: w.listings, FT: w.fn, ITEMS: w.items, PREV: prev.map(asArray), OUT: [] });
  g.w.run(`
    invStatus_ = function () { return { seeded: 1 }; };
    invReport_ = function (st, body) { if (body.reportType === 'GET_MERCHANT_LISTINGS_ALL_DATA') return LT; if (FT === null) throw new Error('fnsku down'); return FT; };
    invReadSet_ = function () { return { idx: {}, rows: PREV }; };
    spRetry_ = function (path) { var ids = path.split('identifiers=')[1].split(','); return { items: ids.map(function (a) { return ITEMS[a]; }).filter(Boolean) }; };
    invWriteSet_ = function (c, b, i, rows) { OUT = rows; };`);
  const res: any = g.w.run('INV_STEPS.cat("SP", {}, Date.now() + 1e9)');
  assert.equal(res.done, true); assert.ok(!res.err, res.err);
  return plainJson(g.w.ctx.OUT).map((a: any[]) => [a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8], a[9], a[11], a[12]]);
}

function randomCatWorld(r: Rng): { w: CatWorld; prev: CatalogRow[] } {
  const n = 1 + r.int(25), listings: [string, string, string, string][] = [], items: Record<string, any> = {}, prev: CatalogRow[] = [], fn: [string, string][] = [];
  const maybe = (v: string) => (r.chance(0.5) ? v : r.pick(['', ' ' + v + ' ', v]));
  for (let i = 0; i < n; i++) {
    const sku = 'SK-' + String(i).padStart(3, '0'), asin = r.chance(0.1) ? '' : r.chance(0.2) ? 'B0SHARED' : 'B0' + String(i).padStart(8, '0');
    listings.push([sku, asin, r.pick(['', 'Listing name ' + i, 'Name\twith tab'.replace('\t', ' ')]), r.pick([OPEN_NEW, '2025-01-01 00:00:00 PST', '', 'junk', '2026-09-13 05:00:00 PST', '2026-09-14 05:00:00 PST'])]);
    if (asin && !items[asin] && r.chance(0.8)) {
      items[asin] = {
        asin,
        ...(r.chance(0.9) ? { summaries: [{ ...(r.chance(0.8) ? { itemName: 'API title ' + asin } : {}), ...(r.chance(0.7) ? { brand: 'Brand ' + i } : {}), ...(r.chance(0.7) ? { color: 'Blue' } : {}), ...(r.chance(0.7) ? { size: 'L' } : {}), ...(r.chance(0.6) ? { browseClassification: { displayName: 'Cat' + i } } : {}) }] } : {}),
        ...(r.chance(0.8) ? { images: [{ images: r.chance(0.7) ? [{ variant: 'PT01', link: 'http://p' + i }, { variant: 'MAIN', link: 'http://m' + i }] : r.chance(0.5) ? [{ variant: 'PT01', link: 'http://p' + i }] : [] }] } : {}),
        ...(r.chance(0.6) ? { relationships: [{ relationships: [{ parentAsins: ['PAR' + i] }] }] } : {}),
        ...(r.chance(0.6) ? { productTypes: [{ productType: 'TYPE' + i }] } : {}),
      };
    }
    if (r.chance(0.5)) {
      prev.push(row(sku, {
        asin: asin || null, fnsku: r.chance(0.5) ? 'OLDFN' + i : null, parent_asin: r.chance(0.5) ? maybe('HELDPAR') .trim() || null : null,
        title: r.chance(0.5) ? maybe('Hand title') : null, brand_name: r.chance(0.3) ? 'HeldBrand' : null, image_url: r.chance(0.5) ? 'http://held' + i : null,
        color: r.chance(0.3) ? 'Held colour' : null, size: r.chance(0.3) ? 'XL' : null, sub_category: r.chance(0.3) ? 'HeldCat' : null,
        listing_type: r.pick([null, 'Old', 'New']), parent_title: r.chance(0.4) ? 'Parent title ' + i : null,
      }));
      if (prev[prev.length - 1].title === '' || prev[prev.length - 1].title === ' Hand title ') prev[prev.length - 1].title = prev[prev.length - 1].title === '' ? null : 'Hand title';
    }
    if (r.chance(0.6)) fn.push([sku, r.pick(['X00' + i, '', 'X00' + i])]);
  }
  return { w: { listings: listingsTsv(listings), fn: r.chance(0.2) ? null : fnTsv(fn), items }, prev };
}

test('the job gives the .gs catalogue rows: fixed fixture and 40 random ones', async () => {
  if (!GS) return;
  for (let seed = 1; seed <= 41; seed++) {
    const { w, prev } = seed === 41 ? { w: { listings: listingsTsv([['K1', 'B01', 'Name 1', OPEN_NEW], ['K2', 'B02', '', '2025-01-01']]), fn: fnTsv([['K1', 'FN1']]), items: { B01: item('B01') } } as CatWorld, prev: [row('K2', { title: ' held ', fnsku: 'OLD2' })] } : randomCatWorld(rng(seed * 104729));
    const expected = gsCat(w, prev).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const store = new MemInventoryStore();
    for (const p of prev) store.catalog.set(['SP', p.sku].join('\u0001'), { ...p, first_seen_at: '2026-01-01T00:00:00.000Z' });
    await run(mkJob(store), mkGw(w), 'SP');
    assert.deepEqual(cat(store).map(flat), expected, `seed ${seed}`);
  }
});

/* ---------- the rules, by hand ---------- */

const W1 = (o: Partial<CatWorld> = {}): CatWorld => ({
  listings: listingsTsv([['K1', 'B01', 'Listing 1', OPEN_NEW], ['K2', 'B02', 'Listing 2', '2025-01-01 00:00:00 PST']]),
  fn: fnTsv([['K1', 'FN1'], ['K2', 'FN2']]), items: { B01: item('B01'), B02: item('B02') }, ...o,
});

test('a new listing is filled from Amazon; type comes from the open date; first_seen_at is not sent', async () => {
  const store = new MemInventoryStore(); const sent: CatalogRow[] = [];
  const orig = store.upsertCatalog.bind(store); store.upsertCatalog = async (b, r) => { sent.push(...r); return orig(b, r); };
  const o: any = await run(mkJob(store), mkGw(W1()), 'SP');
  assert.equal(o.rows, 2);
  assert.deepEqual(cat(store)[0], { sku: 'K1', asin: 'B01', fnsku: 'FN1', parent_asin: 'PB01', title: 'Title B01', brand_name: 'FabriCrush', image_url: 'http://i/B01-main', color: 'Red', size: 'M', sub_category: 'Kurtas', listing_type: 'New', parent_title: null, first_seen_at: '2026-12-12T00:00:00.000Z' });
  assert.equal(cat(store)[1].listing_type, 'Old');
  assert.ok(sent.every(r => !('first_seen_at' in r)));
});

test('A HELD VALUE ALWAYS WINS over Amazon; Amazon fills only what is empty; FNSKU is the one exception; Parent Title is never filled', async () => {
  const store = new MemInventoryStore();
  store.catalog.set('SP\u0001K1', row('K1', { asin: 'B01', fnsku: 'OLDFN', parent_asin: null, title: 'My own title', brand_name: null, image_url: 'http://held', color: ' Held red ', size: null, sub_category: 'Held cat', listing_type: 'Old', parent_title: 'Held parent title', first_seen_at: '2026-01-01T00:00:00.000Z' }));
  store.catalog.set('SP\u0001K2', row('K2', { asin: 'B02', parent_asin: 'HELDPAR', image_url: null, title: null }));
  await run(mkJob(store), mkGw(W1()), 'SP');
  const [k1, k2] = cat(store);
  assert.deepEqual([k1.title, k1.image_url, k1.color, k1.sub_category, k1.parent_title], ['My own title', 'http://held', 'Held red', 'Held cat', 'Held parent title']);   // held wins (trimmed)
  assert.deepEqual([k1.parent_asin, k1.brand_name, k1.size], ['PB01', 'FabriCrush', 'M']);                // empty held -> Amazon fills
  assert.deepEqual([k2.parent_asin, k2.image_url, k2.title], ['HELDPAR', 'http://i/B02-main', 'Title B02']);   // held parent wins over Amazon's, empty ones are filled
  assert.equal(k1.fnsku, 'FN1');                                                  // the fresh FNSKU report wins
  assert.equal(k1.listing_type, 'New');                                           // recomputed
  assert.equal(k1.first_seen_at, '2026-01-01T00:00:00.000Z');                     // a known row keeps it
});

test('FNSKU: held stays when the report is missing the SKU, has no value for it, or fails; the run still goes on', async () => {
  const mk = () => { const s = new MemInventoryStore(); s.catalog.set('SP\u0001K1', row('K1', { asin: 'B01', fnsku: 'OLDFN', image_url: 'i', parent_asin: 'p' })); s.catalog.set('SP\u0001K2', row('K2', { asin: 'B02', fnsku: 'OLD2', image_url: 'i', parent_asin: 'p' })); return s; };
  const s1 = mk(); await run(mkJob(s1), mkGw(W1({ fn: fnTsv([['K1', '']]) })), 'SP');                      // K1 empty, K2 absent
  assert.deepEqual(cat(s1).map(r => r.fnsku), ['OLDFN', 'OLD2']);
  const s2 = mk(); const o: any = await run(mkJob(s2), mkGw(W1({ fn: null })), 'SP');                        // the FNSKU report FATAL
  assert.deepEqual(cat(s2).map(r => r.fnsku), ['OLDFN', 'OLD2']); assert.equal(o.details.brands[0].fnsku, 'kept'); assert.match(o.details.brands[0].fnskuError, /failed|FATAL/i);
});

test('only listings we know nothing useful about are looked up (no picture or no parent, or not held)', async () => {
  const store = new MemInventoryStore();
  store.catalog.set('SP\u0001K1', row('K1', { asin: 'B01', image_url: 'i', parent_asin: 'p' }));           // complete: not looked up
  store.catalog.set('SP\u0001K2', row('K2', { asin: 'B02', image_url: 'i' }));                               // no parent: looked up
  const w = W1({ listings: listingsTsv([['K1', 'B01', 'a', ''], ['K2', 'B02', 'b', ''], ['K3', 'B03', 'c', ''], ['K4', '', 'd', '']]), items: { B02: item('B02'), B03: item('B03') } });
  const gw = mkGw(w);
  await run(mkJob(store), gw, 'SP');
  const asked = gw.calls.filter(c => c.op === 'catalog.searchCatalogItems').map(c => c.req.query.identifiers);
  assert.deepEqual(asked, ['B02,B03']);
  assert.equal(cat(store).find(r => r.sku === 'K4')!.asin, null);                                            // a listing with no ASIN is still a row
  assert.deepEqual(needLookup([{ sku: 'K', asin: 'A', name: '', openDate: '' }], new Map([['K', row('K', { image_url: ' ', parent_asin: 'p' })]])), ['A']);
});

test('catalogue calls go 8 ASINs at a time, through known operations with the right dataset', async () => {
  const asins = Array.from({ length: 19 }, (_, i) => 'B0' + String(i).padStart(3, '0'));
  const w = W1({ listings: listingsTsv(asins.map((a, i) => ['K' + i, a, 'n', ''])), fn: fnTsv([]), items: Object.fromEntries(asins.map(a => [a, item(a)])) });
  const gw = mkGw(w); const store = new MemInventoryStore();
  await run(mkJob(store), gw, 'CPC');
  assert.deepEqual(gw.calls.filter(c => c.op === 'catalog.searchCatalogItems').map(c => c.req.query.identifiers.split(',').length), [8, 8, 3]);
  for (const c of gw.calls) { assert.ok(Object.hasOwn(OPS, c.op), c.op); assert.equal(c.ctx.job, 'inv-catalog'); assert.equal(c.ctx.dataset, c.op.startsWith('catalog.') ? 'catalog' : 'listings'); assert.equal(c.brand, 'CPC'); }
  const c0 = gw.calls.find(c => c.op === 'catalog.searchCatalogItems')!;
  assert.equal(c0.req.query.marketplaceIds, 'CPCMARKET'); assert.equal(c0.req.query.identifiersType, 'ASIN');
  assert.equal(cat(store, 'CPC').length, 19);
});

/* ---------- modes ---------- */

test('off (the default): nothing is called, nothing is read, nothing is written', async () => {
  const store = new MemInventoryStore(), gw = mkGw(W1());
  const o: any = await makeInvCatalogJob({ store }).run({ job: 'inv-catalog' }, jobCtx(gw));
  assert.match(o.details.skipped, /off/); assert.equal(gw.calls.length, 0); assert.deepEqual(store.calls, []);
  const o2: any = await makeInvCatalogJob({ store }).run({ job: 'inv-catalog' }, jobCtx(gw, { env: { INV_CATALOG_JOB: 'on' } }));
  assert.match(o2.details.skipped, /off/);
});

test('dry: compares (same / new / changed / only in store) and WRITES NOTHING; edits are counted', async () => {
  const store = new MemInventoryStore();
  store.catalog.set('SP\u0001K1', row('K1', { asin: 'B01', fnsku: 'FN1', parent_asin: 'PB01', title: 'Title B01', brand_name: 'FabriCrush', image_url: 'http://i/B01-main', color: 'Red', size: 'M', sub_category: 'Kurtas', listing_type: 'New' }));   // same
  store.catalog.set('SP\u0001K2', row('K2', { asin: 'B02', fnsku: 'OLD', image_url: 'i', parent_asin: 'p', listing_type: 'Old', title: 't', brand_name: 'b', color: 'c', size: 's', sub_category: 'x' }));                                                // changed (fnsku)
  store.catalog.set('SP\u0001GONE', row('GONE', { asin: 'B99' }));                                                                                                                                                                                       // only in store
  store.edits.push({ brand: 'SP', sku: 'K1', field: 'color', value: 'Green' }, { brand: 'SP', sku: 'NOPE', field: 'size', value: 'S' });
  const w = W1({ listings: listingsTsv([['K1', 'B01', 'Listing 1', OPEN_NEW], ['K2', 'B02', 'l', '2025-01-01'], ['K3', 'B03', 'l3', '']]), items: { B01: item('B01'), B02: item('B02'), B03: item('B03') }, fn: fnTsv([['K1', 'FN1'], ['K2', 'FN2'], ['K3', 'FN3']]) });
  store.calls.length = 0;
  const gw = mkGw(w);
  const o: any = await run(mkJob(store, 'dry'), gw, 'SP');
  const rep = o.details.brands[0];
  assert.equal(o.rows, 0);
  assert.deepEqual([rep.compare.same, rep.compare.fresh, rep.compare.changed, rep.compare.onlyInStore], [1, 1, 1, 1]);
  assert.deepEqual(rep.compare.samples.onlyInStore, ['GONE']); assert.equal(rep.compare.samples.changed[0].diff.fnsku[1], 'FN2'); assert.equal(rep.compare.samples.new[0].sku, 'K3');
  assert.deepEqual(rep.edits, { total: 2, onUnknownSku: 1 });
  assert.ok(store.calls.every(c => c.startsWith('get')), store.calls.join());
  assert.equal(cat(store).length, 3); assert.ok(gw.calls.length > 0);
});

/* ---------- reports: not ready is not a failure; the same report is reused ---------- */

test('a report still cooking: no write, no error, and the next run reuses the SAME report (asked for once)', async () => {
  const store = new MemInventoryStore(), w = W1({ readyAfter: 1000 }), gw = mkGw(w), job = mkJob(store);
  const o: any = await run(job, gw, 'SP');
  assert.match(o.details.brands[0].waiting, /listings report is not ready/); assert.equal(o.rows, 0); assert.equal(cat(store).length, 0);
  assert.ok(gw.count('reports.getReport') > 3);                                           // it looked, with waits in between
  w.readyAfter = 0;
  const o2: any = await run(job, gw, 'SP');
  assert.equal(o2.rows, 2);
  assert.equal(gw.count('reports.createReport'), 2);                                      // listings once + FNSKU once, over BOTH runs
});

test('a gzip report is read; a listings report that failed, is empty, has no data or looks cut writes nothing', async () => {
  const s0 = new MemInventoryStore();
  await run(mkJob(s0), mkGw(W1({ gzip: true })), 'SP'); assert.equal(cat(s0).length, 2);

  const fail = async (listings: string, re: RegExp, held = 0, mode: CatMode = 'write') => {
    const s = new MemInventoryStore();
    for (let i = 0; i < held; i++) s.catalog.set('SP\u0001H' + i, row('H' + i, { asin: 'A' + i }));
    s.calls.length = 0;
    await assert.rejects(run(mkJob(s, mode), mkGw(W1({ listings })), 'SP'), re);
    assert.ok(!s.calls.includes('upsertCatalog'));
    assert.equal(cat(s).length, held);
  };
  await fail('', /no listings/);
  await fail('seller-sku\tasin1', /no listings/);                                         // header only
  await fail('seller-sku\tasin1\n\t\n', /no listings/);                                   // lines with no SKU
  await fail(listingsTsv([['K1', 'B01', 'n', '']]), /report looks cut/, 25);              // 1 listing against 25 held
  // the same cut report in dry is shown, not hidden: the run is not refused because dry writes nothing, but it is not written either
});

test('a listings report that ends FATAL is an error (old rows stay); an FNSKU report that ends FATAL is not', async () => {
  const w = W1(); const gw = mkGw(w);
  const h = gw.handle;
  gw.handle = (op, b, r) => { if (op === 'reports.getReport' && gw.made.find(x => r.path.endsWith('/' + x.reportId))?.reportType === LISTINGS_REPORT) return { processingStatus: 'CANCELLED' }; return h(op, b, r); };
  const store = new MemInventoryStore(); store.catalog.set('SP\u0001Z', row('Z'));
  await assert.rejects(run(mkJob(store), gw, 'SP'), /listings report failed: .*cancelled/);
  assert.equal(cat(store).length, 1);
});

/* ---------- catalogue details: failures never pin a fallback title ---------- */

test('a failed catalogue batch: the complete rows are written, the others wait, and the run is reported as failed', async () => {
  const asins = Array.from({ length: 12 }, (_, i) => 'B0' + String(i).padStart(3, '0'));
  const w = W1({ listings: listingsTsv(asins.map((a, i) => ['K' + String(i).padStart(2, '0'), a, 'Own name ' + i, ''])), fn: fnTsv([]), items: Object.fromEntries(asins.map(a => [a, item(a)])), failCat: (ids) => (ids.includes('B0008') ? httpErr('catalog', 400) : undefined) });
  const store = new MemInventoryStore();
  await assert.rejects(run(mkJob(store), mkGw(w), 'SP'), /1 catalogue batch\(es\) failed/);
  assert.deepEqual(cat(store).map(r => r.sku), ['K00', 'K01', 'K02', 'K03', 'K04', 'K05', 'K06', 'K07']);       // the second batch (K08..K11) was not written
  assert.ok(cat(store).every(r => r.title!.startsWith('Title ')));                                              // and never "Own name": nothing was pinned
  w.failCat = undefined;                                                                                         // next run: the rest
  await run(mkJob(store), mkGw(w), 'SP');
  assert.equal(cat(store).length, 12); assert.equal(cat(store)[8].title, 'Title B0008');
});

test('the speed limit or the time budget reached while looking up: what is complete is written, it is not a failure, the next run goes on', async () => {
  const asins = Array.from({ length: 20 }, (_, i) => 'B0' + String(i).padStart(3, '0'));
  const base = { listings: listingsTsv(asins.map((a, i) => ['K' + String(i).padStart(2, '0'), a, 'n', ''])), fn: fnTsv([]), items: Object.fromEntries(asins.map(a => [a, item(a)])) };
  const store = new MemInventoryStore();
  const o: any = await run(mkJob(store), mkGw({ ...base, failCat: (_i, n) => (n === 2 ? new ThrottledError('x', 5000, 'limit') : undefined) }), 'SP');
  assert.equal(cat(store).length, 8); assert.equal(o.details.brands[0].stoppedBy, 'the speed limit'); assert.equal(o.details.brands[0].notWritten, 12);
  const o2: any = await run(mkJob(store), mkGw(base), 'SP');
  assert.equal(cat(store).length, 20); assert.equal(o2.rows, 12);                                       // only the 12 new ones are written
  // the time budget
  const s2 = new MemInventoryStore(); const gw = mkGw(base); const h = gw.handle;
  gw.handle = (op, b, r) => { if (op === 'catalog.searchCatalogItems') clock.ms += 200_000; return h(op, b, r); };
  const o3: any = await run(mkJob(s2, 'write', { budgetMs: 400_000 }), gw, 'SP');
  assert.equal(o3.details.brands[0].stoppedBy, 'the run time budget'); assert.ok(cat(s2).length > 0 && cat(s2).length < 20);
});

test('an ASIN Amazon does not know (asked, not answered) is written from the listing\'s own name; the switch (paused) stops everything', async () => {
  const store = new MemInventoryStore();
  await run(mkJob(store), mkGw(W1({ items: { B02: item('B02') } })), 'SP');
  assert.equal(cat(store)[0].title, 'Listing 1'); assert.equal(cat(store)[0].image_url, null); assert.equal(cat(store)[1].title, 'Title B02');
  const g = mkGw(W1()); g.fail = op => (op === 'catalog.searchCatalogItems' ? new PausedError('the job "inv-catalog"') : undefined);
  await assert.rejects(run(mkJob(new MemInventoryStore()), g, 'SP'), /paused/);
});

/* ---------- hand edits ---------- */

test('hand edits are applied on top by catalogMap (same as invCatalogMap_) and are never written into the catalogue', async () => {
  const rows = [row('K1', { asin: 'A', parent_asin: 'P', image_url: 'i', color: 'c', size: 's', sub_category: 'x' }), row('K2', { asin: 'B' })];
  const edits: CatalogEdit[] = [
    { sku: 'K1', field: 'color', value: 'Green' }, { sku: 'K1', field: 'size', value: '' }, { sku: 'K1', field: 'parent', value: 'NEWP' },
    { sku: 'NEW', field: 'image', value: 'http://new' }, { sku: 'K2', field: 'unknown', value: 'x' }, { sku: 'K2', field: 'sub_category', value: 'Sub' },
  ];
  const m = catalogMap(rows, edits);
  assert.deepEqual(m.get('K1'), { asin: 'A', parent: 'NEWP', image: 'i', color: 'Green', size: 's', subcat: 'x' });
  assert.deepEqual(m.get('NEW'), { image: 'http://new' }); assert.equal(m.get('K2')!.subcat, 'Sub');
  if (GS) {
    const g = loadInvSync();
    const obj: Record<string, Record<string, string>> = {};
    for (const e of edits) { const k = e.field === 'sub_category' ? 'subcat' : e.field; (obj[e.sku] = obj[e.sku] || {})[k] = e.value as string; }
    Object.assign(g.w.ctx, { ROWS: rows.map(asArray), EDITS: obj });
    g.w.run('invReadSet_ = function () { return { rows: ROWS }; }; invGet_ = function () { return EDITS; };');
    const exp = plainJson(g.w.run('invCatalogMap_("SP")'));
    assert.deepEqual(plainJson(Object.fromEntries(m)), exp);
  }
  const store = new MemInventoryStore(); store.edits.push({ brand: 'SP', sku: 'K1', field: 'color', value: 'Green' });
  await run(mkJob(store), mkGw(W1()), 'SP');
  assert.equal(cat(store)[0].color, 'Red');                                                // Amazon's value, not the edit
});

/* ---------- the rest ---------- */

test('a SKU twice in the report is one row (the last line wins); parseFnsku and itemInfo hand-checked', () => {
  const t = listingsTsv([['K1', 'B01', 'first', ''], ['K1', 'B09', 'second', '']]);
  const { list, dupes } = parseListings(t);
  assert.equal(list.length, 1); assert.equal(dupes, 1); assert.equal(list[0].asin, 'B09');
  assert.deepEqual([...parseFnsku(fnTsv([['a', 'F1'], ['b', '']]))], [['a', 'F1'], ['b', '']]);
  assert.deepEqual(itemInfo({ summaries: [{ itemName: 'N', brand: 'B' }], images: [{ images: [{ variant: 'PT01', link: 'x' }] }], productTypes: [{ productType: 'T' }] }), ['N', 'B', 'x', '', '', '', 'T']);
  assert.deepEqual(itemInfo({}), ['', '', '', '', '', '', '']);
  const b = buildRows([{ sku: 'K', asin: 'A', name: 'Own', openDate: '' }], null, new Map(), new Map(), NOW, new Set(['A']));
  assert.deepEqual(b.skipped, ['K']); assert.equal(b.rows.length, 0);
});

test('a store that fails on write shows the error; compare keeps first_seen_at for known rows', async () => {
  const store = new MemInventoryStore(); store.failNext.add('upsertCatalog');
  await assert.rejects(run(mkJob(store), mkGw(W1()), 'SP'), /store upsertCatalog failed/);
  const c = compareCatalog([row('K', { title: 'b' })], [row('K', { title: 'a', first_seen_at: 'T' })]);
  assert.equal(c.changed, 1); assert.equal(c.toWrite[0].first_seen_at, 'T');
  assert.equal(compareCatalog([row('K', { title: '' as any })], [row('K', { title: null })]).same, 1);           // '' and null are the same
});

test('task checks, brands, one run at a time', async () => {
  const store = new MemInventoryStore(), gw = mkGw(W1()), job = mkJob(store);
  await assert.rejects(job.run({ job: 'inv-catalog', brand: 'XX' as any }, jobCtx(gw)), /not SP or CPC/);
  await assert.rejects(job.run({ job: 'inv-catalog', args: { days: 3 } }, jobCtx(gw)), /unknown arg "days"/);
  assert.equal(gw.calls.length, 0);
  // both brands, one failing: the other is still done, the run fails
  const g2 = mkGw(W1()); const h = g2.handle;
  g2.handle = (op, b, r) => { if (b === 'SP' && op === 'reports.createReport') throw httpErr(op, 500); return h(op, b, r); };
  const s2 = new MemInventoryStore();
  await assert.rejects(run(mkJob(s2), g2), /SP: .*500/);
  assert.equal(cat(s2, 'CPC').length, 2); assert.equal(cat(s2, 'SP').length, 0);
  // one at a time
  let release!: () => void; let first = true;
  const slow = mkGw(W1()); const hs = slow.handle;
  slow.handle = (op, b, r) => (first && op === 'reports.getReports' ? (first = false, new Promise(res => { release = () => res(hs(op, b, r)); })) : hs(op, b, r));
  const j3 = mkJob(new MemInventoryStore(), 'dry');
  const p1 = run(j3, slow, 'SP');
  await new Promise(r => setTimeout(r, 20));
  const second: any = await run(j3, slow, 'SP');
  assert.match(second.details.skipped, /still going/);
  release(); await p1;
});

test('a throttled report ask is "come back later" for the queue, not a failure of the data', async () => {
  const gw = mkGw(W1()); const h = gw.handle;
  gw.handle = (op, b, r) => { if (op === 'reports.getReports') throw new ThrottledError(op, 9000, 'amazon'); return h(op, b, r); };
  const o: any = await run(mkJob(new MemInventoryStore(), 'write', { reportWaitMs: 60_000 }), gw, 'SP');       // the ask itself is retried inside the wait; never ready: waiting
  assert.match(o.details.brands[0].waiting, /not ready/);
});
