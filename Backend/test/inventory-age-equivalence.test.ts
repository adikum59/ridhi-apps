process.env.TZ = 'Asia/Kolkata';

/* PROOF that the TypeScript reads the inventory age report exactly like Pricing-API/InventoryAge.gs: the REAL .gs (agePoll_, parseTsv_,
 * pick_, catalogParents_ and, from SpApi.gs, num_) runs in a node:vm with only Apps Script's services replaced (sp_, UrlFetchApp,
 * Utilities.ungzip, bookOpen_), on fixed reports and on random ones (random column order, missing columns, case and padding in the
 * names, empty rows, short rows, junk numbers, CRLF, a BOM), and the answers must be identical: rows, ageCols, storageCol, availCol,
 * headers, total. The parent ASINs go through the real catalogParents_ on one side and storeParentSource on the other. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { gsPath, haveGs, rng, plainJson, type Rng } from './support-shopify.ts';
import { MemInventoryStore } from './support-inventory.ts';
import { handle } from '../src/lib/router.ts';
import { FakeDb, env } from './fakes.ts';
import { ageProblem, makeInventoryAgeRoute, parseAge, storeParentSource } from '../src/routes/inventory-age.ts';
import type { Brand } from '../src/lib/env.ts';

const GS = haveGs('InventoryAge.gs', 'SpApi.gs');

/* ---------- the REAL .gs in a vm ---------- */

interface Old { bytes: Buffer; sheets: Record<string, unknown[][]>; brand: Brand; compression: string | undefined }

function world() {
  const st: Old = { bytes: Buffer.alloc(0), sheets: {}, brand: 'SP', compression: undefined };
  const blobOf = (b: Buffer) => ({ bytes: b, setContentType() { return this; }, getDataAsString: () => b.toString('utf8') });
  const g: any = {
    ACTIVE_PREFIX: 'SP', RIDHI_SHEET_ID: 'R', CPC_SHEET_ID: 'C',
    Logger: { log() { /* quiet */ } },
    Utilities: { sleep() { /* none */ }, ungzip: (blob: { bytes: Buffer }) => blobOf(gunzipSync(blob.bytes)) },   // throws on plain bytes, as Apps Script does
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
    UrlFetchApp: { fetch: () => ({ getBlob: () => blobOf(st.bytes) }) },
  };
  g.__sp = (path: string) => {
    if (/\/reports\/[^/]+$/.test(path)) return { processingStatus: 'DONE', reportDocumentId: 'D1' };
    if (/\/documents\//.test(path)) return { url: 'https://doc.example/file', compressionAlgorithm: st.compression };
    throw new Error('unexpected path ' + path);
  };
  g.__book = (id: string) => ({
    getSheetByName: (tab: string) => {
      const rows = st.sheets[id + '|' + tab];
      if (!rows) return null;
      return {
        getLastRow: () => rows.length,
        getRange: (r: number, c: number, nr: number, nc: number) => ({ getValues: () => rows.slice(r - 1, r - 1 + nr).map(x => { const o = x.slice(c - 1, c - 1 + nc); while (o.length < nc) o.push(''); return o; }) }),
      };
    },
  });
  const ctx = vm.createContext(g);
  for (const f of ['SpApi.gs', 'InventoryAge.gs']) vm.runInContext(readFileSync(gsPath(f), 'utf8'), ctx, { filename: f });
  vm.runInContext('sp_ = __sp; bookOpen_ = __book;', ctx);            // only the Apps Script services are replaced
  return {
    st,
    poll(): any { vm.runInContext(`ACTIVE_PREFIX = ${JSON.stringify(st.brand)};`, ctx); return plainJson(vm.runInContext("agePoll_('123')", ctx)); },
  };
}

/** The same catalogue as the sheet tab, in the table's shape: unique trimmed SKUs, parent in column D = parent_asin. */
function storeFor(brand: Brand, sheet: unknown[][]): MemInventoryStore {
  const s = new MemInventoryStore();
  for (const row of sheet.slice(1)) {
    const sku = String(row[0] || '').trim();
    if (!sku) continue;
    s.catalog.set(brand + '\u0001' + sku, { sku, asin: String(row[1] || ''), fnsku: null, parent_asin: row[3] ? String(row[3]) : null, title: null, brand_name: null, image_url: null,
      color: null, size: null, sub_category: null, listing_type: null, parent_title: null });
  }
  return s;
}

const SHEET: Record<Brand, [string, string]> = { SP: ['R', 'Catalog'], CPC: ['C', 'CPC Catalog'] };

/** Run the real .gs and the TypeScript on one report and one catalogue and require the same answer. Returns the answer. */
async function same(label: string, text: string, sheetRows: unknown[][], brand: Brand = 'SP'): Promise<any> {
  const w = world();
  w.st.brand = brand;
  w.st.bytes = Buffer.from(text, 'utf8');
  w.st.sheets[SHEET[brand].join('|')] = sheetRows;
  const old = w.poll();
  const parents = await storeParentSource(storeFor(brand, sheetRows)).parents(brand);
  const mine = plainJson(parseAge(text, parents));
  assert.deepEqual(mine, old, label);
  return old;
}

const HEAD = ['sku', 'fnsku', 'asin', 'product-name', 'condition', 'available', 'afn-fulfillable-quantity', 'sellable-quantity', 'inv-age-0-to-90-days',
  'inv-age-91-to-180-days', 'inv-age-181-to-270-days', 'inv-age-271-to-365-days', 'inv-age-365-plus-days', 'estimated-storage-cost-next-month', 'long-term-storage-fee'];
const tsv = (head: string[], rows: (string | number)[][], eol = '\n') => [head.join('\t'), ...rows.map(r => r.join('\t'))].join(eol) + eol;
const CAT_HEAD = ['SKU', 'ASIN', 'FNSKU', 'ParentASIN'];

/* ---------- fixed reports ---------- */

test('a typical report: same answer as the real .gs, and the numbers are the ones worked out by hand', { skip: !GS }, async () => {
  const text = tsv(HEAD, [
    ['RQL147-K', 'X001', 'B0AAA', 'Quilt king', 'New', 13, 7, 7, 1, 2, 3, 0, 0, '1.50', '0.25'],
    ['OLD-1', 'X002', 'B0BBB', 'Old stock', 'New', 5, 5, 5, 0, 0, 0, 4, 9, '0.10', '2'],
    ['NEW-1', 'X003', 'B0CCC', 'New stock', 'New', 8, 8, 8, 8, 0, 0, 0, 0, '0', '0'],
  ]);
  const got = await same('typical', text, [CAT_HEAD, ['RQL147-K', 'B0AAA', 'X001', 'P-ONE'], ['OLD-1', 'B0BBB', 'X002', ''], [' NEW-1 ', 'B0CCC', 'X003', 'P-TWO']]);
  assert.equal(got.ok, true);
  assert.equal(got.status, 'done');
  assert.equal(got.availCol, 'afn-fulfillable-quantity');                            // not the friendlier-named `available`
  assert.equal(got.rows.find((r: any) => r.sku === 'RQL147-K').available, 7);       // Seller Central's Available, not the 13 of `available`
  assert.equal(got.storageCol, 'estimated-storage-cost-next-month');               // not the long-term fee
  assert.deepEqual(got.rows.map((r: any) => r.sku), ['OLD-1', 'NEW-1', 'RQL147-K']);   // worst ageing first: 13, 8, 6
  assert.deepEqual(got.rows.map((r: any) => r.total), [13, 8, 6]);
  assert.deepEqual(got.rows.map((r: any) => r.parent), ['', 'P-TWO', 'P-ONE']);
  assert.deepEqual(got.ageCols, ['inv-age-0-to-90-days', 'inv-age-91-to-180-days', 'inv-age-181-to-270-days', 'inv-age-271-to-365-days', 'inv-age-365-plus-days']);
  assert.equal(got.total, 3);
});

test('availability rule: fulfillable, then sellable, then available, then nothing', { skip: !GS }, async () => {
  for (const [cols, want] of [
    [['available', 'sellable-quantity', 'afn-fulfillable-quantity'], 'afn-fulfillable-quantity'],
    [['available', 'sellable-quantity'], 'sellable-quantity'],
    [['available'], 'available'],
    [['Available '], 'available'],
    [[], ''],
  ] as [string[], string][]) {
    const head = ['sku', 'asin', 'fnsku', 'product-name', ...cols];
    const text = tsv(head, [['S1', 'B', 'F', 'p', ...cols.map((_, i) => 10 + i)]]);
    const got = await same('avail ' + cols.join(','), text, [CAT_HEAD]);
    assert.equal(got.availCol, want);
    assert.equal(got.rows[0].available, want ? 10 + cols.findIndex(c => c.trim().toLowerCase() === want) : 0);
  }
});

test('storage column rule: cost/fee/charge without long-term, else any storage column, else none', { skip: !GS }, async () => {
  for (const [cols, want] of [
    [['long-term-storage-fee', 'estimated-storage-cost-next-month'], 'estimated-storage-cost-next-month'],
    [['long-term-storage-fee', 'storage-type'], 'long-term-storage-fee'],       // the second rule takes the FIRST storage column of any kind
    [['storage-type'], 'storage-type'],
    [['monthly-storage-charge', 'estimated-storage-cost'], 'monthly-storage-charge'],
    [['asin'], ''],
  ] as [string[], string][]) {
    const head = ['sku', ...cols];
    const got = await same('storage ' + cols.join(','), tsv(head, [['S1', ...cols.map(() => '2.5')]]), [CAT_HEAD]);
    assert.equal(got.storageCol, want);
  }
});

test('age buckets are read from the report: any column named inv-age / inventory-age in any case or separator', { skip: !GS }, async () => {
  const head = ['SKU', 'Inv-Age-0-90', 'inventory age 91-180', 'INV_AGE_181', 'inventoryage 365', 'age', 'inventory-turn'];
  const got = await same('buckets', tsv(head, [['S1', 1, 2, 3, 4, 100, 100]]), [CAT_HEAD]);
  assert.deepEqual(got.ageCols, ['inv-age-0-90', 'inventory age 91-180', 'inv_age_181', 'inventoryage 365']);
  assert.equal(got.rows[0].total, 10);
});

test('edge reports: empty, header only, no data lines, no SKU column, blank lines, short rows, CRLF, BOM', { skip: !GS }, async () => {
  await same('empty', '', [CAT_HEAD]);
  await same('header only', 'sku\tinv-age-0\n', [CAT_HEAD]);
  await same('header only crlf', 'sku\tinv-age-0\r\n', [CAT_HEAD]);
  await same('only blank lines', 'sku\tinv-age-0\n\n\n', [CAT_HEAD]);
  await same('no sku column', 'asin\tinv-age-0\nB0\t5\n', [CAT_HEAD]);
  await same('rows without sku', 'sku\tinv-age-0\n\t5\n \t6\n', [CAT_HEAD]);
  await same('short rows', 'sku\tasin\tinv-age-0\tinv-age-1\nA\nB\tB0\t3\nC\tB1\t4\t5\t6\t7\n', [CAT_HEAD]);
  await same('crlf', 'sku\tinv-age-0\r\nA\t3\r\nB\t4\r\n', [CAT_HEAD]);
  await same('bom', '﻿sku\tinv-age-0\nA\t3\n', [CAT_HEAD]);
  await same('duplicate header: the later column wins', 'sku\tinv-age-0\tinv-age-0\nA\t1\t9\n', [CAT_HEAD]);
  await same('msku and seller-sku', 'seller-sku\tmsku\tinv-age-0\nS1\tM1\t2\n\tM2\t3\n', [CAT_HEAD]);
  await same('long product name is cut at 90', 'sku\tproduct-name\n' + 'A\t' + 'x'.repeat(200) + '\n', [CAT_HEAD]);
  await same('junk numbers', 'sku\tinv-age-0\tinv-age-1\tavailable\nA\t1,234\tabc\t 7 \nB\t-2\t1e3\t0x10\nC\t\t.5\t12abc\n', [CAT_HEAD]);
});

test('more than 3000 rows: 3000 kept, worst first, total counts them all', { skip: !GS }, async () => {
  const rows: (string | number)[][] = [];
  for (let i = 0; i < 3100; i++) rows.push(['SKU' + i, (i * 7919) % 1000, 1]);
  const got = await same('big', tsv(['sku', 'inv-age-0', 'inv-age-1'], rows), [CAT_HEAD]);
  assert.equal(got.rows.length, 3000);
  assert.equal(got.total, 3100);
  assert.ok(got.rows.every((r: any, i: number, a: any[]) => i === 0 || a[i - 1].total >= r.total));
});

test('CPC reads its own catalogue tab', { skip: !GS }, async () => {
  const text = tsv(['sku', 'inv-age-0'], [['A', 1], ['B', 2]]);
  const sheet = [CAT_HEAD, ['A', 'B0', 'F', 'CPC-PARENT']];
  const got = await same('cpc', text, sheet, 'CPC');
  assert.deepEqual(got.rows.map((r: any) => r.parent), ['', 'CPC-PARENT']);
});

test('no Sheets access in the .gs / unreadable catalogue here: parents blank, the rest identical', { skip: !GS }, async () => {
  const text = tsv(['sku', 'inv-age-0'], [['A', 1]]);
  const w = world();                                                   // no sheet at all: catalogParents_ answers {}
  w.st.bytes = Buffer.from(text);
  const old = w.poll();
  assert.equal(old.rows[0].parent, '');
  assert.deepEqual(plainJson(parseAge(text, {})), old);
});

/* ---------- random reports ---------- */

function shuffle<T>(r: Rng, a: T[]): T[] { for (let i = a.length - 1; i > 0; i--) { const j = r.int(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const subset = <T>(r: Rng, a: T[], p: number): T[] => a.filter(() => r.chance(p));
const NUMS = ['0', '1', '2', '15', '3.5', '-2', '1e3', 'abc', '', '1,234', ' 7 ', '0x10', '12abc', '.5', '007', '9999999'];
const SKU_POOL = ['A-1', 'A-2', ' pad-3 ', 'lower-4', 'UP-5', 'x y', 'dup', 'dup', 'S-6', 'S-7', 'S-8', '', '  '];
const PARENTS = ['B0PARENT01', 'B0PARENT02', '', 'B0PARENT03'];

interface Fixture { text: string; sheet: unknown[][]; brand: Brand }

function randomFixture(r: Rng): Fixture {
  const skuCols = r.chance(0.1) ? [] : shuffle(r, ['sku', 'msku', 'seller-sku']).slice(0, 1 + r.int(2));
  const cols = [
    ...skuCols,
    ...subset(r, ['asin', 'fnsku', 'fn-sku', 'product-name', 'item-name', 'condition'], 0.6),
    ...subset(r, ['available', 'sellable-quantity', 'afn-fulfillable-quantity', 'Afn-Fulfillable-Quantity'], 0.5),
    ...subset(r, ['inv-age-0-to-90-days', 'inv-age-91-to-180-days', 'inv-age-181-to-270-days', 'inv-age-271-to-365-days', 'inv-age-365-plus-days', 'inventory-age 0-90', 'INV_AGE_366',
      'age', 'inventory-turn', 'days-of-supply'], 0.55),
    ...subset(r, ['estimated-storage-cost-next-month', 'storage-fee', 'long-term-storage-fee', 'storage-type', 'monthly-storage-charge', 'estimated-ltsf-next-charge'], 0.4),
    ...subset(r, ['unit-cost', 'x', 'currency'], 0.4),
  ];
  if (cols.length && r.chance(0.15)) cols.push(r.pick(cols));          // a repeated name
  shuffle(r, cols);
  const head = cols.map(c => (r.chance(0.2) ? c.toUpperCase() : c)).map(c => (r.chance(0.15) ? ` ${c} ` : c));
  const eol = r.chance(0.3) ? '\r\n' : '\n';
  const lines: string[] = [(r.chance(0.1) ? '﻿' : '') + head.join('\t')];
  const n = r.int(90);
  for (let i = 0; i < n; i++) {
    if (r.chance(0.05)) { lines.push(''); continue; }
    if (r.chance(0.02)) { lines.push('   '); continue; }
    let cells = cols.map(c => {
      const k = c.toLowerCase();
      if (k === 'sku' || k === 'msku' || k === 'seller-sku') return r.pick(SKU_POOL);
      if (k === 'asin') return r.pick(['B0AAA', '', ' B0BBB ']);
      if (k.includes('fnsku') || k === 'fn-sku') return r.pick(['X00' + r.int(9), ' X001 ', '']);
      if (k === 'product-name' || k === 'item-name') return r.pick(['Cotton quilt', 'y'.repeat(120), '', 'Bed sheet, king']);
      if (k === 'condition' || k === 'currency') return 'New';
      return r.pick(NUMS);
    });
    if (r.chance(0.15)) cells = cells.slice(0, r.int(cells.length + 1));      // a short row
    lines.push(cells.join('\t') + (r.chance(0.05) ? '\t' : ''));
  }
  const text = lines.join(eol) + (r.chance(0.8) ? eol : '');
  const brand: Brand = r.chance(0.3) ? 'CPC' : 'SP';
  const sheet: unknown[][] = [CAT_HEAD];
  const seen = new Set<string>();
  for (const s of [...SKU_POOL, 'EXTRA-1', 'EXTRA-2']) {
    const t = s.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    if (r.chance(0.7)) sheet.push([r.chance(0.2) ? ` ${s} ` : s, 'B0', 'F', r.pick(PARENTS)]);
  }
  return { text, sheet, brand };
}

test('40+ random reports: the TypeScript and the real .gs give identical answers', { skip: !GS }, async () => {
  const r = rng(20261214);
  let withRows = 0, bigAge = 0;
  for (let i = 0; i < 60; i++) {
    const f = randomFixture(r);
    const got = await same(`random #${i}`, f.text, f.sheet, f.brand);
    if (got.rows.length) withRows++;
    if (got.ageCols.length > 1) bigAge++;
  }
  assert.ok(withRows >= 25, `only ${withRows} of the random reports had rows: the fixtures are too thin to prove anything`);
  assert.ok(bigAge >= 10, `only ${bigAge} random reports had several age columns`);
});

/* ---------- the same, through the whole route (gzip or plain file, the gateway's two calls, the download) ---------- */

/** A gateway that answers the two report calls from a script and records them. The real gateway has its own tests. */
function scriptedGateway(compression: string | undefined, calls: string[]) {
  return {
    async call(op: string, brand: string) {
      calls.push(op + ':' + brand);
      if (op === 'reports.getReport') return { processingStatus: 'DONE', reportDocumentId: 'D1' };
      if (op === 'reports.getReportDocument') return { url: 'https://doc.example/file', compressionAlgorithm: compression };
      throw new Error('unexpected op ' + op);
    },
    async flush() { /* nothing to count */ },
  };
}

test('through the route: gzip, GZIP-but-plain and plain files all end as the real .gs answers', { skip: !GS }, async () => {
  const r = rng(77);
  let compared = 0, refused = 0;
  for (let i = 0; i < 18; i++) {
    const f = randomFixture(r);
    const w = world();
    w.st.brand = f.brand;
    w.st.sheets[SHEET[f.brand].join('|')] = f.sheet;
    const variant = i % 3;                                                   // 0 gzip, 1 declared GZIP but plain, 2 not declared and plain
    const raw = Buffer.from(f.text, 'utf8');
    const bytes = variant === 0 ? gzipSync(raw) : raw;
    const compression = variant === 2 ? undefined : 'GZIP';
    w.st.bytes = bytes; w.st.compression = compression;
    const old = w.poll();
    const calls: string[] = [];
    const store = storeFor(f.brand, f.sheet);
    const routes = makeInventoryAgeRoute({ parents: storeParentSource(store), download: async () => bytes });
    const res = await handle({ env, db: new FakeDb(), routes, gateway: async () => scriptedGateway(compression, calls) as any }, 'GET',
      { age: 'poll', brand: f.brand.toLowerCase(), id: '123', key: 'secret-key' }, '');
    const got = JSON.parse(res.body);
    // the answers the route refuses on purpose: no header at all (a failed download), or data lines but no SKU column
    const noHeader = !f.text.trim();
    const noSku = !noHeader && old.headers && !old.headers.some((h: string) => ['sku', 'msku', 'seller-sku'].includes(h));
    if (noHeader || noSku) { assert.equal(got.ok, false, `fixture ${i} should be refused`); refused++; continue; }
    delete got.parentsNote;
    assert.deepEqual(got, old, `route fixture ${i} (variant ${variant})`);
    assert.deepEqual(calls, [`reports.getReport:${f.brand}`, `reports.getReportDocument:${f.brand}`]);
    compared++;
  }
  assert.ok(compared >= 10, `only ${compared} fixtures reached the comparison (${refused} refused)`);
});

test('ageProblem is the only place the route refuses a parsed answer, and it needs data lines', () => {
  assert.equal(ageProblem(parseAge('sku\tinv-age-0\nA\t1\n', {})), '');
  assert.equal(ageProblem(parseAge('sku\tinv-age-0\n', {})), '');                       // header only: a valid, empty answer
  assert.match(ageProblem(parseAge('asin\tinv-age-0\nB0\t1\n', {})), /no SKU column/);
});
