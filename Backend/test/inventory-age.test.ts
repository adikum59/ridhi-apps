process.env.TZ = 'Asia/Kolkata';

/* The inventory age route (src/routes/inventory-age.ts) with a fake Amazon: the real gateway (switches, limits, counting) in front of a fake
 * Selling Partner API and a fake file store, so no network and no keys. The parsing's equality with the real .gs is proved in
 * inventory-age-equivalence.test.ts; here are the route's own rules: report reuse, refusals, every way Amazon or the file can fail,
 * throttling, limits, and the parent ASIN fallback. */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { findRoute, handle, type Route } from '../src/lib/router.ts';
import { clearTokenCache } from '../src/lib/amazon.ts';
import { AmazonGateway } from '../src/lib/gateway.ts';
import { MemoryLimiter } from '../src/lib/limiter.ts';
import { controlsFrom } from '../src/lib/controls.ts';
import type { Brand } from '../src/lib/env.ts';
import {
  MAX_REPORT_CHARS, ageBrand, makeDownloader, makeInventoryAgeRoute, parseAge, reportText, storeParentSource, type InventoryAgeRouteDeps, type ParentSource,
} from '../src/routes/inventory-age.ts';
import { parseTsv, MAX_HEADERS } from '../src/routes/inventory-age-parse.ts';
import { MemInventoryStore } from './support-inventory.ts';
import { FakeDb, env, fakeFetch, json, lwa, type FakeRoute } from './fakes.ts';

/* ---------- a fake Amazon ---------- */

interface Seen { method: string; path: string; query: string; token: string | null; body?: string }
interface World {
  seen: Seen[];
  /** reports Amazon lists for the reuse check */
  existing: object[];
  onList?: () => Response; onCreate?: () => Response; onReport?: () => Response; onDoc?: () => Response; onFile?: () => Response;
  report: { processingStatus: string; reportDocumentId?: string } | null;
  doc: { url?: string; compressionAlgorithm?: string };
  file: Uint8Array;
}
const fresh = (): World => ({
  seen: [], existing: [], report: { processingStatus: 'DONE', reportDocumentId: 'DOC1' },
  doc: { url: 'https://files.example/age.tsv', compressionAlgorithm: undefined }, file: Buffer.from(''),
});
let W = fresh();
beforeEach(() => { clearTokenCache(); W = fresh(); });

const retry120 = () => new Response('{"errors":[{"code":"QuotaExceeded"}]}', { status: 429, headers: { 'retry-after': '120' } });

const sp: FakeRoute = (url, init) => {
  if (url.hostname === 'files.example') return W.onFile ? W.onFile() : new Response(W.file as BodyInit, { status: 200 });
  if (url.hostname !== 'sellingpartnerapi-na.amazon.com') return null;
  const method = String(init.method || 'GET');
  W.seen.push({ method, path: url.pathname, query: url.search, token: new Headers(init.headers).get('x-amz-access-token'), body: init.body ? String(init.body) : undefined });
  if (url.pathname === '/reports/2021-06-30/reports') {
    if (method === 'POST') return W.onCreate ? W.onCreate() : json({ reportId: 'R-NEW' });
    return W.onList ? W.onList() : json({ reports: W.existing });
  }
  if (/^\/reports\/2021-06-30\/reports\/[^/]+$/.test(url.pathname)) return W.onReport ? W.onReport() : json(W.report);
  if (/^\/reports\/2021-06-30\/documents\/[^/]+$/.test(url.pathname)) return W.onDoc ? W.onDoc() : json(W.doc);
  return json({ errors: [{ code: 'NotFound' }] }, 404);
};

const OURS = [{ key: 'owner:inventory-age', value: 'backend' }];
const gatewayOwning = (rows: { key: string; value: unknown }[] = OURS) => async () =>
  new AmazonGateway({ env, limiter: new MemoryLimiter(), controls: controlsFrom(rows), sleep: async () => {} });

/* ---------- a catalogue and the route ---------- */

function catalogStore(): MemInventoryStore {
  const s = new MemInventoryStore();
  const row = (brand: Brand, sku: string, parent: string | null) => s.catalog.set(brand + '\u0001' + sku, {
    sku, asin: 'B0' + sku, fnsku: null, parent_asin: parent, title: null, brand_name: null, image_url: null, color: null, size: null,
    sub_category: null, listing_type: null, parent_title: null,
  });
  row('SP', 'A-1', 'P-A'); row('SP', 'B-2', null); row('CPC', 'A-1', 'CPC-PARENT');
  s.edits.push({ brand: 'SP', sku: 'B-2', field: 'parent', value: 'P-B' });
  return s;
}

const REPORT = [
  ['sku', 'asin', 'fnsku', 'product-name', 'available', 'afn-fulfillable-quantity', 'inv-age-0-to-90-days', 'inv-age-91-to-180-days', 'estimated-storage-cost-next-month'],
  ['A-1', 'B01', 'X1', 'Quilt', '9', '4', '1', '2', '0.5'],
  ['B-2', 'B02', 'X2', 'Sheet', '3', '3', '0', '7', '0.2'],
].map(r => r.join('\t')).join('\n') + '\n';

const EXPECTED = {
  ok: true, status: 'done',
  rows: [
    { sku: 'B-2', asin: 'B02', parent: 'P-B', fnsku: 'X2', product: 'Sheet', available: 3, storage: 0.2, age: { 'inv-age-0-to-90-days': 0, 'inv-age-91-to-180-days': 7 }, total: 7 },
    { sku: 'A-1', asin: 'B01', parent: 'P-A', fnsku: 'X1', product: 'Quilt', available: 4, storage: 0.5, age: { 'inv-age-0-to-90-days': 1, 'inv-age-91-to-180-days': 2 }, total: 3 },
  ],
  ageCols: ['inv-age-0-to-90-days', 'inv-age-91-to-180-days'], storageCol: 'estimated-storage-cost-next-month', availCol: 'afn-fulfillable-quantity',
  headers: ['sku', 'asin', 'fnsku', 'product-name', 'available', 'afn-fulfillable-quantity', 'inv-age-0-to-90-days', 'inv-age-91-to-180-days', 'estimated-storage-cost-next-month'],
  total: 2,
};

const routesFor = (parents: ParentSource = storeParentSource(catalogStore()), more: Partial<InventoryAgeRouteDeps> = {}): Route[] =>
  makeInventoryAgeRoute({ parents, ...more });

interface Ask { routes?: Route[]; gateway?: (() => Promise<AmazonGateway>) | null; db?: FakeDb }
async function ask(q: Record<string, string>, o: Ask = {}): Promise<any> {
  const gateway = o.gateway === null ? undefined : (o.gateway || gatewayOwning());
  const res = await handle({ env, db: o.db || new FakeDb(), routes: o.routes || routesFor(), gateway }, 'GET', { key: 'secret-key', ...q }, '');
  return JSON.parse(res.body);
}
const poll = (o: Ask = {}, brand = 'SP', id = '5001') => ask({ age: 'poll', brand, id }, o);
const create = (o: Ask = {}, brand = 'SP') => ask({ age: 'create', brand }, o);

/** Run `work` with the fake Amazon installed. */
async function withAmazon<T>(work: (f: ReturnType<typeof fakeFetch>) => Promise<T>): Promise<T> {
  const f = fakeFetch([lwa, sp]);
  try { return await work(f); } finally { f.restore(); }
}
const amazonCalls = (f: ReturnType<typeof fakeFetch>) => f.calls.filter(c => !c.url.startsWith('https://api.amazon.com/'));

/* ---------- registration ---------- */

test('two GET routes named age:create and age:poll, found by the age parameter', () => {
  const routes = routesFor();
  assert.deepEqual(routes.map(r => [r.name, r.method, r.param, r.value, r.auth]), [['age:create', 'GET', 'age', 'create', 'key'], ['age:poll', 'GET', 'age', 'poll', 'key']]);
  assert.equal(findRoute(routes, 'GET', { age: 'create' })?.name, 'age:create');
  assert.equal(findRoute(routes, 'GET', { age: 'poll' })?.name, 'age:poll');
  assert.equal(findRoute(routes, 'GET', { age: 'other' }), null);
  assert.equal(findRoute(routes, 'POST', { age: 'poll' }), null);
});

test('an unknown age action has not moved: the front door says so', async () => {
  const got = await ask({ age: 'bogus', brand: 'SP' });
  assert.equal(got.ok, false);
  assert.match(got.error, /has not moved to the new backend yet/);
});

test('the route needs a parent source', () => {
  assert.throws(() => makeInventoryAgeRoute({} as any), /needs a ParentSource/);
});

/* ---------- create ---------- */

test('create: asks Amazon for the planning report with the brand\'s own login and answers like ageCreate_', () => withAmazon(async f => {
  const got = await create();
  assert.deepEqual(got, { ok: true, reportId: 'R-NEW', brand: 'SP', reused: false });
  const post = W.seen.find(s => s.method === 'POST')!;
  assert.deepEqual(JSON.parse(post.body!), { reportType: 'GET_FBA_INVENTORY_PLANNING_DATA', marketplaceIds: ['ATVPDKIKX0DER'] });
  assert.equal(post.token, 'Atza|spid');
  assert.equal(amazonCalls(f).length, 2);                                   // the reuse check, then the request
  const cpc = await create({}, 'cpc');                                      // any case; the CPC login
  assert.equal(cpc.brand, 'CPC');
  assert.equal(W.seen.filter(s => s.method === 'POST')[1].token, 'Atza|cpcid');
}));

test('create: an equal report asked for in the last hour is reused, and nothing new is requested', () => withAmazon(async () => {
  W.existing = [{ reportId: 'R-OLD', reportType: 'GET_FBA_INVENTORY_PLANNING_DATA', processingStatus: 'DONE' }];
  const got = await create();
  assert.deepEqual(got, { ok: true, reportId: 'R-OLD', brand: 'SP', reused: true });
  assert.ok(!W.seen.some(s => s.method === 'POST'));
  const list = W.seen[0];
  assert.match(list.query, /reportTypes=GET_FBA_INVENTORY_PLANNING_DATA/);
  assert.match(list.query, /processingStatuses=IN_QUEUE%2CIN_PROGRESS%2CDONE/);
  assert.match(list.query, /createdSince=/);
}));

test('create: a missing or malformed brand is refused before anything is sent', () => withAmazon(async f => {
  for (const b of ['', 'XX', 'S P', 'SP,CPC', '../CPC']) {
    const got = await ask({ age: 'create', brand: b });
    assert.equal(got.ok, false, `brand "${b}"`);
    assert.match(got.error, /brand must be SP or CPC/);
  }
  assert.equal((await ask({ age: 'create' })).ok, false);
  assert.equal(f.calls.length, 0);
  assert.equal(ageBrand(' cpc '), 'CPC');
  assert.throws(() => ageBrand(null), /SP or CPC/);
}));

test('create: while Apps Script owns inventory-age nothing is sent to Amazon', () => withAmazon(async f => {
  const got = await create({ gateway: gatewayOwning([]) });
  assert.equal(got.ok, false);
  assert.match(got.error, /"inventory-age" belongs to apps-script/);
  assert.equal(f.calls.length, 0);
}));

test('create: an Amazon refusal is an error with Amazon\'s words, cut to 400 characters', () => withAmazon(async () => {
  W.onCreate = () => json({ errors: [{ code: 'InvalidInput', message: 'x'.repeat(900) }] }, 400);
  const got = await create();
  assert.equal(got.ok, false);
  assert.match(got.error, /^reports\.createReport 400/);
  assert.ok(got.error.length <= 400);
}));

test('create: Amazon\'s own 429 says so (the screen\'s quota message looks for it) and says when to come back', () => withAmazon(async () => {
  W.onList = retry120;
  const got = await create();
  assert.equal(got.ok, false);
  assert.match(got.error, /Amazon said slow down/);
  assert.match(got.error, /429/);
  assert.equal(got.retryAfterMs, 120_000);
}));

test('create: our own speed limit used up is an error that says so, not a 429', () => withAmazon(async () => {
  const limiter = { take: async () => 90_000 } as any;                       // a long wait is put off, never slept through
  const got = await create({ gateway: async () => new AmazonGateway({ env, limiter, controls: controlsFrom(OURS), sleep: async () => {} }) });
  assert.equal(got.ok, false);
  assert.match(got.error, /our speed limit is used up/);
  assert.doesNotMatch(got.error, /429/);
  assert.equal(got.retryAfterMs, 90_000);
}));

test('create: Amazon answering no report id is an error', () => withAmazon(async () => {
  W.onCreate = () => json({});
  const got = await create();
  assert.equal(got.ok, false);
  assert.match(got.error, /no report id/);
}));

test('create: a call that never answers stops waiting and says which call', async () => {
  const hang: AmazonGateway = { call: () => new Promise(() => {}), flush: async () => {} } as any;
  const got = await create({ routes: routesFor(undefined, { callTimeoutMs: 20 }), gateway: async () => hang });
  assert.equal(got.ok, false);
  assert.match(got.error, /asking Amazon for the inventory age report took longer than/);
});

test('without a gateway the backend says so plainly', async () => {
  const got = await create({ gateway: null });
  assert.deepEqual(got, { ok: false, error: 'This backend cannot call Amazon: no gateway was set up.' });
});

/* ---------- poll: waiting and failing ---------- */

test('poll: a report still building is { ok:true, status:processing }, whatever Amazon calls the wait', () => withAmazon(async () => {
  for (const st of ['IN_QUEUE', 'IN_PROGRESS', 'SOMETHING_NEW', '']) {
    W.report = { processingStatus: st };
    assert.deepEqual(await poll(), { ok: true, status: 'processing' }, st);
  }
  assert.ok(!W.seen.some(s => s.path.includes('/documents/')));
}));

test('poll: FATAL and CANCELLED end the wait with the status and Amazon\'s word for it', () => withAmazon(async () => {
  for (const st of ['FATAL', 'CANCELLED']) {
    W.report = { processingStatus: st };
    assert.deepEqual(await poll(), { ok: false, status: st, error: 'Report ended as ' + st });
  }
}));

test('poll: Amazon failing to answer about the report is an error, not "processing"', () => withAmazon(async () => {
  W.onReport = () => json({ errors: [{ code: 'NotFound', message: 'x'.repeat(600) }] }, 404);
  const got = await poll();
  assert.equal(got.ok, false);
  assert.equal(got.status, undefined);
  assert.match(got.error, /^reports\.getReport 404/);
  assert.ok(got.error.length <= 300);
  W.onReport = () => new Response('', { status: 200 });                       // an empty answer
  const nothing = await poll();
  assert.equal(nothing.ok, false);
  assert.match(nothing.error, /nothing readable/);
}));

test('poll: held back by Amazon or by our limit is "processing" with the reason, never an error or an empty list', () => withAmazon(async () => {
  W.onReport = retry120;
  assert.deepEqual(await poll(), { ok: true, status: 'processing', throttled: true, retryAfterMs: 120_000 });
  W.onReport = undefined;
  W.onDoc = retry120;
  assert.deepEqual(await poll(), { ok: true, status: 'processing', throttled: true, retryAfterMs: 120_000 });
}));

test('poll: no report id, or one that is not an id, is refused before anything is sent', () => withAmazon(async f => {
  assert.deepEqual(await ask({ age: 'poll', brand: 'SP' }), { ok: false, error: 'no report id' });
  assert.deepEqual(await ask({ age: 'poll', brand: 'SP', id: '  ' }), { ok: false, error: 'no report id' });
  for (const id of ['../x', 'a b', 'a/b', '1?x=2', 'x'.repeat(65)]) {
    const got = await ask({ age: 'poll', brand: 'SP', id });
    assert.equal(got.ok, false, id);
    assert.match(got.error, /not a report id/);
  }
  assert.equal((await ask({ age: 'poll', brand: 'nope', id: '5' })).ok, false);
  assert.equal(f.calls.length, 0);
}));

test('poll: while Apps Script owns inventory-age nothing is sent', () => withAmazon(async f => {
  const got = await poll({ gateway: gatewayOwning([]) });
  assert.equal(got.ok, false);
  assert.match(got.error, /belongs to apps-script/);
  assert.equal(f.calls.length, 0);
}));

/* ---------- poll: done ---------- */

test('poll: a finished plain report becomes the answer agePoll_ gave, parents from the catalogue with hand edits on top', () => withAmazon(async () => {
  W.file = Buffer.from(REPORT);
  const got = await poll();
  assert.deepEqual(got, EXPECTED);
  const calls = W.seen.map(s => s.path);
  assert.deepEqual(calls, ['/reports/2021-06-30/reports/5001', '/reports/2021-06-30/documents/DOC1']);
}));

test('poll: gzip is unpacked; a file declared GZIP that is really plain is read as plain', () => withAmazon(async () => {
  W.doc = { url: 'https://files.example/age.tsv.gz', compressionAlgorithm: 'GZIP' };
  W.file = gzipSync(Buffer.from(REPORT));
  assert.deepEqual(await poll(), EXPECTED);
  W.file = Buffer.from(REPORT);
  assert.deepEqual(await poll(), EXPECTED);
}));

test('poll: CPC reads the CPC catalogue and uses the CPC login', () => withAmazon(async () => {
  W.file = Buffer.from(REPORT);
  const got = await poll({}, 'CPC');
  assert.deepEqual(got.rows.map((r: any) => r.parent), ['', 'CPC-PARENT']);
  assert.ok(W.seen.every(s => s.token === 'Atza|cpcid'));
}));

test('poll: a header with no data lines is a valid, empty answer (as the .gs); a document with no header at all is not', () => withAmazon(async () => {
  W.file = Buffer.from('sku\tinv-age-0\n');
  assert.deepEqual(await poll(), { ok: true, status: 'done', rows: [], ageCols: [], total: 0 });
  W.file = Buffer.from('  \n');
  const empty = await poll();
  assert.equal(empty.ok, false);
  assert.match(empty.error, /document was empty/);
}));

test('poll: a report with data but no SKU column is refused, not shown as "no stock"', () => withAmazon(async () => {
  W.file = Buffer.from('<html>\tError\nbody\tx\n');
  const got = await poll();
  assert.equal(got.ok, false);
  assert.match(got.error, /no SKU column/);
}));

test('poll: every call is counted in the call log', () => withAmazon(async () => {
  W.file = Buffer.from(REPORT);
  const db = new FakeDb();
  await poll({ db });
  const rows = (db.rpcs.find(r => r.fn === 'count_calls')!.args as any).p_rows;
  assert.deepEqual(rows.map((r: any) => `${r.brand} ${r.op} ${r.outcome} ${r.n}`).sort(), ['SP reports.getReport ok 1', 'SP reports.getReportDocument ok 1']);
  const db2 = new FakeDb();
  await create({ db: db2 });
  const rows2 = (db2.rpcs.find(r => r.fn === 'count_calls')!.args as any).p_rows;
  assert.deepEqual(rows2.map((r: any) => `${r.brand} ${r.op} ${r.outcome} ${r.n}`).sort(), ['SP reports.createReport ok 1', 'SP reports.getReports ok 1']);
}));

/* ---------- poll: the document and the download fail ---------- */

test('poll: DONE with no document, a document call that fails, or no download address: "document: …"', () => withAmazon(async () => {
  W.report = { processingStatus: 'DONE' };
  const noDoc = await poll();
  assert.equal(noDoc.ok, false);
  assert.match(noDoc.error, /^document: .*named no document/);
  W.report = { processingStatus: 'DONE', reportDocumentId: 'DOC1' };
  W.onDoc = () => json({ errors: [{ code: 'InvalidInput', message: 'y'.repeat(600) }] }, 400);
  const bad = await poll();
  assert.equal(bad.ok, false);
  assert.match(bad.error, /^document: reports\.getReportDocument 400/);
  assert.ok(bad.error.length <= 'document: '.length + 200);
  W.onDoc = () => json({});
  const noUrl = await poll();
  assert.equal(noUrl.ok, false);
  assert.match(noUrl.error, /^document: Amazon gave no download address/);
}));

test('poll: a download that fails is an error (and the signed address is never repeated in it)', () => withAmazon(async () => {
  W.onFile = () => new Response('denied', { status: 403 });
  const got = await poll();
  assert.equal(got.ok, false);
  assert.match(got.error, /downloading the report: HTTP 403/);
  assert.ok(!got.error.includes('files.example'));
}));

test('poll: only an https address is downloaded', () => withAmazon(async f => {
  W.doc = { url: 'http://files.example/age.tsv' };
  const got = await poll();
  assert.equal(got.ok, false);
  assert.match(got.error, /not https/);
  assert.ok(!amazonCalls(f).some(c => c.url.startsWith('http://files')));
}));

test('poll: a file over the size limit is refused while it streams', () => withAmazon(async () => {
  W.file = Buffer.alloc(500, 97);
  const routes = routesFor(undefined, { download: makeDownloader({ maxBytes: 100 }) });
  const got = await poll({ routes });
  assert.equal(got.ok, false);
  assert.match(got.error, /over the limit of 100 bytes/);
}));

test('poll: a download that never finishes stops waiting', async () => {
  const routes = routesFor(undefined, { download: () => new Promise(() => {}), downloadTimeoutMs: 20 });
  await withAmazon(async () => {
    const got = await poll({ routes });
    assert.equal(got.ok, false);
    assert.match(got.error, /downloading the report took longer than/);
  });
});

test('poll: a gzip that will not unpack is refused (the .gs parsed the compressed bytes as text)', () => withAmazon(async () => {
  W.doc = { url: 'https://files.example/x.gz', compressionAlgorithm: 'GZIP' };
  W.file = Buffer.concat([Buffer.from([0x1f, 0x8b, 8, 0]), Buffer.from('this is not a gzip stream')]);
  const got = await poll();
  assert.equal(got.ok, false);
  assert.match(got.error, /could not be unpacked/);
}));

/* ---------- parents: never an error ---------- */

const blankParents = (got: any) => {
  assert.equal(got.ok, true);
  assert.equal(got.status, 'done');
  assert.deepEqual(got.rows.map((r: any) => r.parent), ['', '']);
  assert.deepEqual(got.rows.map((r: any) => r.sku), ['B-2', 'A-1']);          // everything else is as it was
  return got;
};

test('parents: an unreadable catalogue leaves them blank, says why, and the rest of the answer is untouched', () => withAmazon(async () => {
  W.file = Buffer.from(REPORT);
  const broken = await poll({ routes: routesFor({ parents: async () => { throw new Error('Supabase inventory.catalog 500'); } }) });
  assert.match(blankParents(broken).parentsNote, /could not be read, so Parent is blank: Supabase inventory\.catalog 500/);
  const { parentsNote, ...rest } = broken;
  void parentsNote;
  assert.deepEqual(rest.rows.map((r: any) => ({ ...r, parent: 'x' })), EXPECTED.rows.map(r => ({ ...r, parent: 'x' })));
  assert.equal(rest.total, 2);

  const store = catalogStore();
  store.failNext.add('getCatalog');                                          // the real source on a failing store
  blankParents(await poll({ routes: routesFor(storeParentSource(store)) }));
  const store2 = catalogStore();
  store2.failNext.add('getCatalogEdits');
  blankParents(await poll({ routes: routesFor(storeParentSource(store2)) }));
}));

test('parents: not an object, too many, or too slow: blank, with a note', () => withAmazon(async () => {
  W.file = Buffer.from(REPORT);
  for (const bad of [null, 'x', 5, ['a']] as any[]) {
    const got = blankParents(await poll({ routes: routesFor({ parents: async () => bad }) }));
    assert.match(got.parentsNote, /not an object/);
  }
  const slow = blankParents(await poll({ routes: routesFor({ parents: () => new Promise(() => {}) }, { parentsTimeoutMs: 20 }) }));
  assert.match(slow.parentsNote, /reading the parent ASINs took longer than/);
}));

test('parents: an empty catalogue is blank parents with a note, not an error', () => withAmazon(async () => {
  W.file = Buffer.from(REPORT);
  const got = blankParents(await poll({ routes: routesFor(storeParentSource(new MemInventoryStore())) }));
  assert.match(got.parentsNote, /holds no parent ASINs/);
}));

test('parents: a note is added only when there are rows to carry it', () => withAmazon(async () => {
  W.file = Buffer.from('sku\tinv-age-0\n');
  assert.deepEqual(await poll({ routes: routesFor({ parents: async () => { throw new Error('boom'); } }) }), { ok: true, status: 'done', rows: [], ageCols: [], total: 0 });
}));

/* ---------- storeParentSource ---------- */

test('storeParentSource: parent_asin per SKU with hand edits on top (parent / parent_asin; empty edits and unknown SKUs ignored)', async () => {
  const s = catalogStore();
  s.edits.push({ brand: 'SP', sku: 'A-1', field: 'parent_asin', value: 'P-A2' });          // the table's own column name
  s.edits.push({ brand: 'SP', sku: 'A-1', field: 'color', value: 'red' });                 // a field that is not the parent
  s.edits.push({ brand: 'SP', sku: 'B-2', field: 'parent', value: '' });                   // an empty edit changes nothing
  s.edits.push({ brand: 'SP', sku: 'GHOST', field: 'parent', value: 'P-G' });              // a SKU not in the catalogue
  assert.deepEqual(await storeParentSource(s).parents('SP'), { 'A-1': 'P-A2', 'B-2': 'P-B' });
  assert.deepEqual(await storeParentSource(s).parents('CPC'), { 'A-1': 'CPC-PARENT' });
  assert.deepEqual(await storeParentSource(new MemInventoryStore()).parents('SP'), {});
  await assert.rejects(() => storeParentSource(s).parents('XX' as Brand), /SP or CPC/);
});

test('storeParentSource: a store that does not answer a list is refused', async () => {
  const bad: any = { getCatalog: async () => ({}), getCatalogEdits: async () => [] };
  await assert.rejects(() => storeParentSource(bad).parents('SP'), /did not answer a list/);
  const bad2: any = { getCatalog: async () => [], getCatalogEdits: async () => 'x' };
  await assert.rejects(() => storeParentSource(bad2).parents('SP'), /did not answer a list/);
});

/* ---------- the file and the text (unit) ---------- */

test('reportText: limits and the gzip rule', () => {
  const text = 'sku\tinv-age-0\nA\t1\n';
  assert.equal(reportText(Buffer.from(text), undefined), text);
  assert.equal(reportText(gzipSync(Buffer.from(text)), 'GZIP'), text);
  assert.equal(reportText(Buffer.from(text), 'GZIP'), text);                                   // declared GZIP, plain bytes
  assert.equal(reportText(gzipSync(Buffer.from(text)), undefined).startsWith('sku'), false);   // gzip not declared: not unpacked (as the .gs)
  assert.throws(() => reportText(Buffer.alloc(11), undefined, { maxDownloadBytes: 10 }), /over the limit of 10/);
  assert.throws(() => reportText(gzipSync(Buffer.alloc(5000, 97)), 'GZIP', { maxUnzippedBytes: 1000 }), /could not be unpacked/);
  assert.throws(() => reportText(Buffer.alloc(101, 97), undefined, { maxChars: 100 }), /over 100 characters/);
  assert.equal(reportText(Buffer.alloc(100, 97), undefined, { maxChars: 100 }).length, 100);
  assert.throws(() => reportText(Buffer.from(' \n\t'), undefined), /document was empty/);
  assert.throws(() => reportText('not bytes' as any, undefined), /not bytes/);
  assert.equal(MAX_REPORT_CHARS, 30_000_000);
});

test('makeDownloader: https only, status checked, size counted while streaming, time limited', async () => {
  const ok = (body: BodyInit, status = 200, headers: Record<string, string> = {}): typeof fetch => (async () => new Response(body, { status, headers })) as any;
  assert.equal(Buffer.from(await makeDownloader({ fetch: ok('hello') })('https://a.example/x')).toString(), 'hello');
  await assert.rejects(() => makeDownloader({ fetch: ok('x') })('http://a.example/x'), /not https/);
  await assert.rejects(() => makeDownloader({ fetch: ok('x') })('not a url'), /not a web address/);
  await assert.rejects(() => makeDownloader({ fetch: ok('x', 500) })('https://a.example/x'), /HTTP 500/);
  await assert.rejects(() => makeDownloader({ fetch: ok('x'.repeat(50), 200, { 'content-length': '50' }), maxBytes: 10 })('https://a.example/x'), /50 bytes, over the limit of 10/);
  await assert.rejects(() => makeDownloader({ fetch: ok('x'.repeat(50)), maxBytes: 10 })('https://a.example/x'), /over the limit of 10 bytes/);
  const forever: typeof fetch = ((_u: any, init: RequestInit) => new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(init.signal!.reason)))) as any;
  await assert.rejects(() => makeDownloader({ fetch: forever, timeoutMs: 20 })('https://a.example/x'));
});

/* ---------- the pure parse: the safety the .gs lacks ---------- */

test('parseAge: a parent is only taken from the list\'s own keys; SKUs named like object methods are safe', () => {
  const text = 'sku\tinv-age-0\nconstructor\t1\ntoString\t2\n__proto__\t3\nreal\t4\n';
  const got = parseAge(text, { real: 'P-REAL' });
  assert.deepEqual(got.rows.map(r => [r.sku, r.parent]), [['real', 'P-REAL'], ['__proto__', ''], ['toString', ''], ['constructor', '']]);
  assert.equal(parseAge(text, Object.fromEntries([['__proto__', 'P-X']])).rows.find(r => r.sku === '__proto__')?.parent, 'P-X');
  assert.equal(parseAge('sku\tinv-age-0\nA\t1\n', { A: 5 as any }).rows[0].parent, '');      // a parent that is not text is blank
});

test('parseTsv: a header with an absurd number of columns is refused', () => {
  const head = Array.from({ length: MAX_HEADERS + 1 }, (_, i) => 'c' + i).join('\t');
  assert.throws(() => parseTsv(head + '\n1\n'), /not the inventory planning report/);
  assert.equal(parseTsv(Array.from({ length: MAX_HEADERS }, (_, i) => 'c' + i).join('\t') + '\n1\n').length, 1);
});

test('poll: the answer for a huge-column report is an error, not a crash', () => withAmazon(async () => {
  W.file = Buffer.from(Array.from({ length: MAX_HEADERS + 1 }, (_, i) => 'c' + i).join('\t') + '\n1\n');
  const got = await poll();
  assert.equal(got.ok, false);
  assert.match(got.error, /not the inventory planning report/);
}));
