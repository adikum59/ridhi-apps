process.env.TZ = 'Asia/Kolkata';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import {
  CHUNK, MAX_SKUS, PIC_LINK, bestMainImages, gatewayImages, makePageFetcher, makePictureLinksRoute, makeSkuImagesRoute, pictureFrom, pictureLinks,
  skuAsinMap, skuImages, skuImgWhy, wantedSkus, type CatalogSource,
} from '../src/routes/sku-pictures.ts';
import { handle } from '../src/lib/router.ts';
import { FakeDb, envFrom } from './fakes.ts';

/* ------------------------------------------------------------------ the .gs, run as written in a node:vm */

const GS = join(import.meta.dirname, '..', '..', 'Pricing-API');
const F = { pics: join(GS, 'SkuPictures.gs'), research: join(GS, 'Research.gs') };
const haveGs = Object.values(F).every(f => existsSync(f));
const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const slice = (src: string, name: string) => { const i = src.indexOf('function ' + name + '('); assert.ok(i >= 0, name); return src.slice(i, src.indexOf('\n}\n', i) + 3); };

const imgFor = (a: string) => (a.charCodeAt(9) % 3 === 0 ? '' : 'https://m.media/' + a + '.jpg');
const failFor = (first: string) => first.charCodeAt(9) % 7 === 0;
const mkRnd = (seed: number) => { let s = seed; return (n: number) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % n; }; };

type Tab = { rows: any[][] } | null | 'throw';

function skuWorld(tabs: { R: Tab; C: Tab }) {
  const calls: string[] = [], sleeps = { n: 0 };
  const ctx: any = vm.createContext({ console, __tabs: JSON.stringify(tabs), __calls: calls, __sleeps: sleeps, __img: imgFor, __fail: failFor, __want: '' });
  vm.runInContext(`const RIDHI_SHEET_ID = 'R', CPC_SHEET_ID = 'C';
    const Utilities = { sleep: () => { __sleeps.n++; } };
    const __T = JSON.parse(__tabs);
    function bookOpen_(id) { const t = __T[id]; if (t === 'throw') throw new Error('denied');
      return { getSheetByName: () => t ? { getLastRow: () => t.rows.length, getLastColumn: () => t.rows.reduce((m, r) => Math.max(m, r.length), 0),
        getRange: (r, c, nr, nc) => ({ getValues: () => t.rows.slice(r - 1, r - 1 + nr).map(x => { const o = x.slice(c - 1, c - 1 + nc); while (o.length < nc) o.push(''); return o; }) }) } : null,
        getSheets: () => ['Orders', 'Settings'].map(x => ({ getName: () => x })) }; }
    function lhImages_(csv) { __calls.push(csv); const list = csv.split(','); if (__fail(list[0])) throw new Error('boom');
      const d = {}; list.forEach(a => { const u = __img(a); if (u) d[a] = u; }); return { ok: true, images: d }; }`, ctx);
  vm.runInContext(read(F.pics), ctx);
  return { calls, sleeps, ctx, ask: (want: string) => { ctx.__want = want; return JSON.parse(vm.runInContext('JSON.stringify(skuImages_(__want))', ctx)); } };
}

function mineCatalog(tabs: { R: Tab; C: Tab }): CatalogSource {
  return {
    async load(brand) {
      const t = tabs[brand === 'SP' ? 'R' : 'C'];
      if (t === 'throw') throw new Error('denied');
      if (t === null) return { rows: null, tabsSeen: ['Orders', 'Settings'] };
      return { rows: t.rows };
    },
  };
}
const mineImages = (calls: string[]) => async (asins: string[]) => {
  calls.push(asins.join(','));
  if (failFor(asins[0])) throw new Error('boom');
  const d: Record<string, string> = {};
  asins.forEach(a => { const u = imgFor(a); if (u) d[a] = u; });
  return d;
};

async function compareSku(label: string, tabs: { R: Tab; C: Tab }, want: string) {
  const g = skuWorld(tabs), theirs = g.ask(want);
  const calls: string[] = [];
  let sleeps = 0;
  const mine = await skuImages(want, { catalog: mineCatalog(tabs), images: mineImages(calls), sleep: async () => { sleeps++; } });
  assert.deepEqual(JSON.parse(JSON.stringify(mine.answer)), theirs, label);
  assert.deepEqual(calls, g.calls, label + ' catalogue calls');
  assert.equal(sleeps, g.sleeps.n, label + ' pauses');
}

/* ------------------------------------------------------------------ fixtures */

const SKUS = Array.from({ length: 30 }, (_, i) => 'SKU-' + (i + 1));
const aKey = (rnd: (n: number) => number) => 'B0' + Array.from({ length: 8 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[rnd(36)]).join('');

function catalogRows(rnd: (n: number) => number): any[][] {
  const w = 5 + rnd(10), iSku = rnd(w), iAsin = (iSku + 1 + rnd(w - 1)) % w;
  const names = ['Parent', 'Title', 'Price', 'Cost', 'Notes', 'Brand', 'Color', 'Size', 'Stock', 'Qty', 'Extra1', 'Extra2', 'Extra3', 'Extra4'];
  const header = Array.from({ length: w }, (_, i) => (i === iSku ? [' sku', 'SKU', 'Sku '][rnd(3)] : i === iAsin ? ['ASIN', ' Asin'][rnd(2)] : names[i]));
  const rows: any[][] = [];
  for (let s = rnd(4) === 0 ? 11 : rnd(4); s > 0; s--) rows.push(Array.from({ length: w }, (_, i) => (i === 0 ? 'Totals' : rnd(100))));
  rows.push(header);
  for (let n = rnd(40); n > 0; n--) {
    const row: any[] = Array.from({ length: w }, () => '');
    const sku = SKUS[rnd(SKUS.length)];
    row[iSku] = [sku, sku.toLowerCase(), ' ' + sku + ' ', '', sku][rnd(5)];
    row[iAsin] = [aKey(rnd), aKey(rnd), aKey(rnd).toLowerCase(), ' ' + aKey(rnd), '', 'N/A', 'BAD', 12345][rnd(8)];
    rows.push(row);
  }
  return rows;
}
function tabOf(rnd: (n: number) => number): Tab {
  const k = rnd(12);
  if (k === 0) return null;
  if (k === 1) return 'throw';
  if (k === 2) return { rows: [] };
  if (k === 3) return { rows: [['SKU', 'ASIN']] };
  return { rows: catalogRows(rnd) };
}
const wantOf = (rnd: (n: number) => number) => Array.from({ length: rnd(70) }, () => [SKUS[rnd(30)], SKUS[rnd(30)].toLowerCase(), ' ' + SKUS[rnd(30)], 'NOPE-' + rnd(5), '', SKUS[0]][rnd(6)]).join(',');

/* ------------------------------------------------------------------ SKU -> picture against the .gs */

test('imgsku: hand-checked (header on row 3, first SKU wins, bad ASINs counted, lower case, one SKU not in the book, one without a picture)', async () => {
  const rows = [['Totals', 5, ''], ['', '', ''], ['Title', 'SKU', 'ASIN'], ['a', 'sku-1', 'b0aaaaaaa1'], ['b', 'SKU-1', 'B0AAAAAAA2'], ['c', 'SKU-2', 'N/A'], ['d', ' sku-3 ', 'B0AAAAAAA3'], ['e', '', 'B0AAAAAAA4']];
  const cat = mineCatalog({ R: { rows }, C: null });
  const r = await skuImages('SKU-1, sku-2,SKU-3,SKU-9', { catalog: cat, images: async asins => Object.fromEntries(asins.filter(a => a !== 'B0AAAAAAA3').map(a => [a, 'https://x/' + a])), sleep: async () => undefined });
  assert.deepEqual(r.answer.d, { 'SKU-1': 'https://x/B0AAAAAAA1' });
  assert.deepEqual([r.answer.n, r.answer.asked], [1, 4]);
  assert.deepEqual(r.answer.diag![0], { brand: 'SP', tab: 'Catalog', n: 2, headerRow: 3, noAsin: 1 });
  assert.deepEqual(r.answer.diag![1], { brand: 'CPC', tab: 'CPC Catalog', n: 0, error: 'no tab named "CPC Catalog"', tabsSeen: ['Orders', 'Settings'] });
  assert.equal(r.answer.why, 'CPC Catalog: no tab named "CPC Catalog". 2 SKU(s) are not in the Catalog tabs (e.g. SKU-2, SKU-9). The catalogue had no image for 1 of 2 ASIN(s).');
});

test('imgsku equals the .gs on a fixed set of broken and good books', { skip: !haveGs && 'Pricing-API not beside the backend' }, async () => {
  const good = (): Tab => ({ rows: [['SKU', 'ASIN'], ['SKU-1', 'B0AAAAAAA1'], ['SKU-2', 'B0AAAAAAA2'], ['SKU-3', 'B0AAAAAAA7']] });
  await compareSku('both good', { R: good(), C: good() }, 'SKU-1,SKU-2,sku-3,NOPE');
  await compareSku('no tab, throws', { R: null, C: 'throw' }, 'SKU-1');
  await compareSku('empty, header only', { R: { rows: [] }, C: { rows: [['SKU', 'ASIN']] } }, 'SKU-1');
  await compareSku('nothing asked', { R: good(), C: good() }, ' , ,');
  await compareSku('asked twice', { R: good(), C: null }, 'SKU-1,SKU-1,SKU-2');
  await compareSku('no header', { R: { rows: [['a', 'b'], ['c', 'd']] }, C: good() }, 'SKU-1');
});

test('imgsku equals the .gs on many random Catalog tabs, SKU lists, missing pictures and failing batches', { skip: !haveGs && 'Pricing-API not beside the backend' }, async () => {
  const rnd = mkRnd(1109);
  for (let round = 0; round < 40; round++) await compareSku('round ' + round, { R: tabOf(rnd), C: tabOf(rnd) }, wantOf(rnd));
});

test('the picture choice equals lhImages_: smallest MAIN of 150 px or more, else the largest MAIN', { skip: !haveGs && 'Pricing-API not beside the backend' }, () => {
  const rnd = mkRnd(4242);
  const widths = [0, 100, 149, 150, 151, 300, 1600, '200', undefined, 'x'];
  for (let round = 0; round < 40; round++) {
    const items = Array.from({ length: rnd(8) }, (_, i) => ({
      asin: 'B00000000' + i,
      ...(rnd(5) ? { images: [{ images: Array.from({ length: rnd(7) }, () => ({ variant: ['MAIN', 'MAIN', 'PT01'][rnd(3)], link: rnd(6) ? 'https://i/' + rnd(1000) + '.jpg' : '', width: widths[rnd(widths.length)] })) }] } : {}),
    }));
    const ctx: any = vm.createContext({ __items: JSON.stringify({ items }) });
    vm.runInContext(`function spRetry_() { return JSON.parse(__items); } function marketplaceId_() { return 'X'; }`, ctx);
    vm.runInContext(slice(read(F.research), 'lhImages_'), ctx);
    const theirs = JSON.parse(vm.runInContext(`JSON.stringify(lhImages_('B000000000').images)`, ctx));
    assert.deepEqual(bestMainImages(items), theirs, 'round ' + round);
  }
  assert.deepEqual(bestMainImages(null), {});
  assert.deepEqual(bestMainImages([null, 5, { asin: 7 }, { asin: 'B0AAAAAAA1', images: [] }]), {});
});

/* ------------------------------------------------------------------ SKU -> picture: the rules */

test('imgsku: catalogue calls of 20, a pause between them, a failed batch is counted and the rest still answered', async () => {
  const asins = Array.from({ length: 45 }, (_, i) => 'B0' + String(10000000 + i));
  const catalog = mineCatalog({ R: { rows: [['SKU', 'ASIN'], ...asins.map((a, i) => ['S' + i, a])] }, C: null });
  const calls: string[][] = [];
  let pauses = 0;
  const r = await skuImages(asins.map((_, i) => 'S' + i).join(','), {
    catalog, sleep: async () => { pauses++; },
    images: async list => { calls.push(list); if (calls.length === 2) throw new Error('503'); return Object.fromEntries(list.map(a => [a, 'https://x/' + a])); },
  });
  assert.deepEqual(calls.map(c => c.length), [20, 20, 5]);
  assert.equal(pauses, 2);
  assert.deepEqual([r.chunks, r.hurt, r.answer.n], [3, 1, 25]);
  assert.match(r.answer.why!, /1 catalogue batch\(es\) errored/);
});

test('imgsku: a SKU asked twice makes n smaller than asked, so the answer carries a why (an empty one) - as in Apps Script', async () => {
  const catalog = mineCatalog({ R: { rows: [['SKU', 'ASIN'], ['A', 'B0AAAAAAA1']] }, C: { rows: [['SKU', 'ASIN']] } });
  const r = await skuImages('A,A', { catalog, images: async a => ({ [a[0]]: 'https://x' }), sleep: async () => undefined });
  assert.deepEqual([r.answer.n, r.answer.asked], [1, 2]);
  assert.match(r.answer.why!, /CPC Catalog: that tab is empty/);       // the empty second tab is said; no SKU is missing
  assert.equal(wantedSkus(' a, b ,,A ').join('|'), 'A|B|A');
});

test('imgsku: answers that are not text, and a slow catalogue, cost only that batch; the time budget stops the lookup and says so', async () => {
  const catalog = mineCatalog({ R: { rows: [['SKU', 'ASIN'], ['A', 'B0AAAAAAA1'], ['B', 'B0AAAAAAA2']] }, C: null });
  const r = await skuImages('A,B', { catalog, images: async () => ({ B0AAAAAAA1: 5 as any, B0AAAAAAA2: '' }), sleep: async () => undefined });
  assert.equal(r.answer.n, 0);
  const none = await skuImages('A,B', { catalog, images: async () => null as any, sleep: async () => undefined });
  assert.equal(none.answer.n, 0);
  let t = 0;
  const late = await skuImages(Array.from({ length: 3 }, () => 'A').join(','), { catalog, images: async a => ({ [a[0]]: 'u' }), sleep: async () => undefined, now: () => (t += 10), budgetMs: -1 });
  assert.match(late.answer.why!, /Stopped after 0 s: 1 ASIN\(s\) were not looked up/);
  assert.equal(late.chunks, 0);
});

test('catalog tabs: an unreadable or oversized tab is said, not guessed at; a slow workbook is given up on', async () => {
  const hang = await skuAsinMap({ load: () => new Promise(() => undefined) }, 20);
  assert.match(hang.diag[0].error!, /cannot open that workbook: reading the "Catalog" tab took longer/);
  const notList = await skuAsinMap({ load: async () => ({ rows: 'x' as any }) });
  assert.match(notList.diag[1].error!, /rows were not a list/);
  const notObject = await skuAsinMap({ load: async () => null as any });
  assert.match(notObject.diag[0].error!, /not an object/);
  const wide = await skuAsinMap({ load: async () => ({ rows: Array.from({ length: 200_001 }, () => ['x']) }) });
  assert.match(wide.diag[0].error!, /more than 200000 rows/);
  assert.deepEqual(wide.map, {});
  const junkRows = await skuAsinMap({ load: async () => ({ rows: [['SKU', 'ASIN'], 'junk', null, ['s1', 'B0AAAAAAA1']] as any }) });
  assert.deepEqual(junkRows.map, { S1: 'B0AAAAAAA1' });
});

test('skuImgWhy: the sentences a person acts on', () => {
  const n = (x: object) => ({ brand: 'SP', tab: 'Catalog', n: 0, ...x }) as any;
  assert.equal(skuImgWhy([n({ error: 'that tab is empty' })], [], 0, 0, 0), 'The Catalog tabs gave no SKU → ASIN pairs at all — Catalog: that tab is empty.');
  assert.equal(skuImgWhy([n({ n: 3 })], ['X', 'Y'], 2, 0, 2), '2 SKU(s) are not in the Catalog tabs (e.g. X, Y). The catalogue returned no image for any of the 2 ASIN(s) that were found. 2 catalogue batch(es) errored.');
});

/* ------------------------------------------------------------------ the route */

const FIXED_ROWS = [['SKU', 'ASIN'], ['SKU-1', 'B0AAAAAAA1'], ['SKU-2', 'B0AAAAAAA2']];
function app(routes: any[], extra: object = {}) {
  return { env: envFrom({ API_KEY: 'k' }), db: new FakeDb(), routes, now: () => 1_000, ...extra };
}
const ask = async (a: any, q: Record<string, unknown>) => JSON.parse((await handle(a, 'GET', { key: 'k', ...q }, '')).body);

test('route imgsku: answers as Apps Script does; nothing asked is not this route', async () => {
  const route = makeSkuImagesRoute({ catalog: mineCatalog({ R: { rows: FIXED_ROWS }, C: { rows: FIXED_ROWS } }), images: async a => Object.fromEntries(a.map(x => [x, 'https://x/' + x])), sleep: async () => undefined });
  const out = await ask(app([route]), { imgsku: 'SKU-1,sku-2' });
  assert.deepEqual([out.ok, out.n, out.asked, out.d['SKU-2']], [true, 2, 2, 'https://x/B0AAAAAAA2']);
  assert.match((await ask(app([route]), { imgsku: '' })).error, /has not moved/);
});

test('route imgsku: more than 500 SKUs, or an over-long list, is refused before anything is read', async () => {
  let loads = 0;
  const route = makeSkuImagesRoute({ catalog: { load: async () => { loads++; return { rows: FIXED_ROWS }; } }, images: async () => ({}) });
  const many = Array.from({ length: MAX_SKUS + 1 }, (_, i) => 'S' + i).join(',');
  assert.match((await ask(app([route]), { imgsku: many })).error, /Too many SKUs: 501 asked, at most 500/);
  assert.match((await ask(app([route]), { imgsku: 'S,'.repeat(40_000) })).error, /longer than 60000/);
  assert.equal(loads, 0);
  assert.equal((await ask(app([route]), { imgsku: Array.from({ length: MAX_SKUS }, (_, i) => 'S' + i).join(',') })).ok, true);
});

test('route imgsku: a lookup that is broken is refused (ok:false with the reason), never "this product has no photo"', async () => {
  const allFail = makeSkuImagesRoute({ catalog: mineCatalog({ R: { rows: FIXED_ROWS }, C: null }), images: async () => { throw new Error('Not fetched: "catalog" belongs to apps-script, not this backend.'); }, sleep: async () => undefined });
  const a = await ask(app([allFail]), { imgsku: 'SKU-1,SKU-2' });
  assert.equal(a.ok, false);
  assert.match(a.error, /could not be asked: all 1 call\(s\) failed/);
  const noBook = makeSkuImagesRoute({ catalog: mineCatalog({ R: null, C: 'throw' }), images: async () => ({}) });
  const b = await ask(app([noBook]), { imgsku: 'SKU-1' });
  assert.equal(b.ok, false);
  assert.match(b.error, /No SKU .* ASIN list could be read/);
  const oneBook = makeSkuImagesRoute({ catalog: mineCatalog({ R: { rows: FIXED_ROWS }, C: 'throw' }), images: async a => Object.fromEntries(a.map(x => [x, 'u'])), sleep: async () => undefined });
  const c = await ask(app([oneBook]), { imgsku: 'SKU-1' });
  assert.equal(c.ok, true);
  assert.match(c.diag[1].error, /cannot open that workbook: denied/);
});

test('route imgsku: with no image function given it asks Amazon\'s catalogue through the gateway (dataset catalog, brand SP) and flushes the counts', async () => {
  const seen: any[] = [];
  let flushed = 0;
  const gw: any = {
    async call(op: string, brand: string, req: any, ctx: any) {
      seen.push({ op, brand, req, ctx });
      return { items: [{ asin: 'B0AAAAAAA1', images: [{ images: [{ variant: 'MAIN', link: 'https://i/big.jpg', width: 1600 }, { variant: 'MAIN', link: 'https://i/small.jpg', width: 200 }, { variant: 'PT01', link: 'https://i/other.jpg', width: 300 }] }] }] };
    },
    async flush() { flushed++; },
  };
  const route = makeSkuImagesRoute({ catalog: mineCatalog({ R: { rows: FIXED_ROWS }, C: null }), sleep: async () => undefined });
  const out = await ask(app([route], { gateway: async () => gw }), { imgsku: 'SKU-1,SKU-2' });
  assert.equal(out.d['SKU-1'], 'https://i/small.jpg');
  assert.equal(out.d['SKU-2'], undefined);
  assert.equal(seen.length, 1);
  assert.deepEqual([seen[0].op, seen[0].brand, seen[0].ctx], ['catalog.searchCatalogItems', 'SP', { dataset: 'catalog', job: 'route:imgsku' }]);
  assert.deepEqual(seen[0].req, { path: '/catalog/2022-04-01/items', query: { marketplaceIds: 'ATVPDKIKX0DER', identifiers: 'B0AAAAAAA1,B0AAAAAAA2', identifiersType: 'ASIN', pageSize: 20, includedData: 'images,relationships' } });
  assert.ok(flushed >= 1);   // the route flushes, and the handler flushes again (a second flush of a real gateway has nothing left to add)
  const noGw = await ask(app([route]), { imgsku: 'SKU-1' });
  assert.equal(noGw.ok, false);
});

test('gatewayImages: only valid ASINs, at most 20; nothing valid means no call; an unreadable answer is a failure', async () => {
  const seen: string[] = [];
  const gw: any = { call: async (_o: string, _b: string, req: any) => { seen.push(req.query.identifiers); return { items: [] }; } };
  const ctx: any = { env: envFrom({}) };
  assert.deepEqual(await gatewayImages(gw, ctx, ['n/a', 'short', '']), {});
  assert.equal(seen.length, 0);
  await gatewayImages(gw, ctx, [' b0aaaaaaa1 ', 'bad', ...Array.from({ length: 30 }, (_, i) => 'B0' + String(10000000 + i))]);
  assert.equal(seen[0].split(',').length, CHUNK);
  assert.ok(seen[0].startsWith('B0AAAAAAA1,B0'));
  await assert.rejects(gatewayImages({ call: async () => null } as any, ctx, ['B0AAAAAAA1']), /nothing readable/);
});

/* ------------------------------------------------------------------ a share page -> its picture */

const THROW = '__throw__';
function pageFor(u: string): { code: number; html: string } {
  const k = [...u].reduce((s, c) => s + c.charCodeAt(0), 0) % 9;
  const id = (u.match(/kommodo\.ai\/i\/([A-Za-z0-9_-]+)/i) || [])[1];
  const komodo = id ? `<img src="https://cdn1.komododecks.com/202611/05/${id}/image.png">` : '';
  if (k === 0) return { code: 404, html: komodo + '<meta property="og:image" content="https://i/x.jpg">' };
  if (k === 1) return { code: 200, html: '<html>' + komodo + '<meta property="og:image" content="https://i.imgur.com/' + k + '.jpg"></html>' };
  if (k === 2) return { code: 200, html: '<meta content="https://i.ibb.co/c.jpg" property="og:image">' };
  if (k === 3) return { code: 200, html: '<meta property="og:image" content="http://i.imgur.com/insecure.jpg">' };
  if (k === 4) return { code: 200, html: '' };
  if (k === 5) return { code: 200, html: THROW };
  if (k === 6) return { code: 200, html: '<html>no meta</html>' };
  if (k === 7) return { code: 200, html: '<img src="https://cdn1.komododecks.com/202611/05/someoneelse/image.jpg">' };
  return { code: 200, html: komodo };
}

test('piclinks equals pictureLinks_ in the .gs: which addresses are fetched, which picture is taken, the order of the answer', { skip: !haveGs && 'Pricing-API not beside the backend' }, async () => {
  const rnd = mkRnd(515);
  const pool = (n: number) => [`https://kommodo.ai/i/ab-${n}_Z`, `https://www.kommodo.ai/i/K${n}`, `https://imgur.com/g${n}`, `https://ibb.co/${n}`, `https://www.imgur.com/a/${n}`,
    `http://imgur.com/x${n}`, `https://evil.com/imgur.com/${n}`, `https://kommodo.ai.evil.com/i/${n}`, '  ', `  https://ibb.co/s${n}  `];
  const ctx: any = vm.createContext({ __page: (u: string) => { const p = pageFor(u); return { getResponseCode: () => p.code, getContentText: () => { if (p.html === THROW) throw new Error('x'); return p.html; } }; }, __list: '' });
  vm.runInContext(`const UrlFetchApp = { fetchAll: (reqs) => reqs.map(r => __page(r.url)) };`, ctx);
  vm.runInContext(slice(read(F.pics), 'pictureLinks_'), ctx);
  for (let round = 0; round < 40; round++) {
    const list = Array.from({ length: round % 5 === 0 ? 90 : rnd(30) }, () => pool(rnd(12))[rnd(10)]).join('|');
    ctx.__list = list;
    const theirs = vm.runInContext('JSON.stringify(pictureLinks_(__list))', ctx);
    const mine = await pictureLinks(list, async u => { const p = pageFor(u); if (p.html === THROW) throw new Error('x'); return p.code === 200 ? p.html : ''; });
    assert.equal(JSON.stringify(mine), theirs, 'round ' + round);
  }
});

test('piclinks: only the three sites, https only, at most 60, each address fetched once, one page failing costs only itself', async () => {
  const fetched: string[] = [];
  const good = Array.from({ length: 70 }, (_, i) => `https://imgur.com/p${i}`);
  const list = ['http://imgur.com/no', 'https://evil.com/i/x', 'https://kommodo.ai.evil.com/i/x', 'https://imgur.com.evil.com/x', '', ...good, good[0]].join('|');
  const r = await pictureLinks(list, async u => { fetched.push(u); if (u.endsWith('/p3')) throw new Error('reset'); return `<meta property="og:image" content="https://i/${u.split('/').pop()}">`; });
  assert.equal(fetched.length, 60);
  assert.equal(new Set(fetched).size, 60);
  assert.equal(r.n, 59);                                                                 // p3 threw
  assert.equal(r.d['https://imgur.com/p3'], undefined);
  assert.equal(r.d['https://imgur.com/p0'], 'https://i/p0');
  assert.deepEqual(Object.keys(r.d).slice(0, 3), good.slice(0, 3));
  assert.deepEqual(await pictureLinks('', async () => 'x'), { d: {}, n: 0 });
  assert.deepEqual(await pictureLinks(null, async () => 'x'), { d: {}, n: 0 });
  assert.ok(PIC_LINK.test('HTTPS://WWW.KOMMODO.AI/i/a') && !PIC_LINK.test('https://kommodo.ai/x'));
});

test('piclinks: the time budget stops fetching and what was found so far is answered', async () => {
  let t = 0, fetched = 0;
  const list = Array.from({ length: 10 }, (_, i) => `https://ibb.co/q${i}`).join('|');
  const r = await pictureLinks(list, async () => { fetched++; return '<meta property="og:image" content="https://i/a.jpg">'; }, { now: () => (t += 10), budgetMs: 45, workers: 1 });
  assert.ok(fetched >= 1 && fetched < 10, String(fetched));
  assert.equal(r.n, fetched);
});

test('pictureFrom: kommodo needs its own id in the picture address; others read og:image in either order; http is refused', () => {
  const k = 'https://kommodo.ai/i/Abc-1';
  assert.equal(pictureFrom(k, '<img src="https://x9.komododecks.com/202611/05/Abc-1/image.webp">'), 'https://x9.komododecks.com/202611/05/Abc-1/image.webp');
  assert.equal(pictureFrom(k, '<img src="https://x9.komododecks.com/202611/05/Other/image.webp">'), '');
  assert.equal(pictureFrom(k, '<meta property="og:image" content="https://logo.png">'), '');
  assert.equal(pictureFrom('https://imgur.com/a', '<meta property=\'og:image\' content=\'https://i/1.jpg\'>'), 'https://i/1.jpg');
  assert.equal(pictureFrom('https://imgur.com/a', '<meta content="https://i/2.jpg" property="og:image">'), 'https://i/2.jpg');
  assert.equal(pictureFrom('https://imgur.com/a', '<meta property="og:image" content="http://i/3.jpg">'), '');
  assert.equal(pictureFrom('https://imgur.com/a', ''), '');
});

test('page fetcher: stays on the three sites, follows a few redirects, caps the size, times out, never throws on a plain refusal', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const answers: Record<string, () => Response> = {};
  const f = (async (url: any, init: RequestInit) => { calls.push({ url: String(url), init }); const a = answers[String(url)]; return a ? a() : new Response('none', { status: 404 }); }) as typeof fetch;
  const get = makePageFetcher({ fetch: f, maxBytes: 100 });
  answers['https://imgur.com/ok'] = () => new Response('<html>hello</html>');
  assert.equal(await get('https://imgur.com/ok'), '<html>hello</html>');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.ok(calls[0].init.signal);
  assert.equal((calls[0].init.headers as any)['User-Agent'], 'Mozilla/5.0');
  answers['https://ibb.co/r1'] = () => new Response('', { status: 302, headers: { location: '/r2' } });
  answers['https://ibb.co/r2'] = () => new Response('landed');
  assert.equal(await get('https://ibb.co/r1'), 'landed');
  answers['https://ibb.co/away'] = () => new Response('', { status: 301, headers: { location: 'https://evil.com/steal' } });
  const before = calls.length;
  assert.equal(await get('https://ibb.co/away'), '');
  assert.equal(calls.length, before + 1);                                                // the evil address was never asked
  answers['https://ibb.co/down'] = () => new Response('', { status: 302, headers: { location: 'http://ibb.co/plain' } });
  assert.equal(await get('https://ibb.co/down'), '');
  answers['https://ibb.co/loop'] = () => new Response('', { status: 302, headers: { location: '/loop' } });
  assert.equal(await get('https://ibb.co/loop'), '');
  assert.equal(calls.filter(c => c.url === 'https://ibb.co/loop').length, 4);
  const n = calls.length;
  assert.equal(await get('http://imgur.com/ok'), '');
  assert.equal(await get('https://evil.com/ok'), '');
  assert.equal(await get('https://imgur.com.evil.com/ok'), '');
  assert.equal(calls.length, n);
  answers['https://imgur.com/big'] = () => new Response('x'.repeat(500));
  assert.equal(await get('https://imgur.com/big'), '');
  answers['https://imgur.com/told'] = () => new Response('tiny', { headers: { 'content-length': '5000' } });
  assert.equal(await get('https://imgur.com/told'), '');
  assert.equal(await get('https://imgur.com/missing'), '');
  await assert.rejects(get('not a url'));                                               // the caller (pictureLinks) turns this into "no picture"
});

test('route piclinks: answers { d, n }; an over-long list is refused', async () => {
  const route = makePictureLinksRoute({ fetchPage: async u => (u.endsWith('a') ? '<meta property="og:image" content="https://i/a.jpg">' : '') });
  const out = await ask(app([route]), { piclinks: 'https://imgur.com/a|https://imgur.com/b|https://evil.com/a' });
  assert.deepEqual(out, { d: { 'https://imgur.com/a': 'https://i/a.jpg' }, n: 1 });
  assert.match((await ask(app([route]), { piclinks: 'https://imgur.com/a|'.repeat(1000) })).error, /longer than 12000/);
});
