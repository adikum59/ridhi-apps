import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import vm from 'node:vm';
import { join } from 'node:path';
import { groupsFromLines, groupsFromRegisters, PrinterGroupsService, printerAllocationGroupPaths } from '../src/erp/reads/printer-allocation-groups.ts';
import { PrinterAllocationService, checkProvidedGroups } from '../src/erp/reads/printer-allocation.ts';
import { loadPage } from '../src/erp/page-code.ts';
import { SOURCES, CONSOLE_SOURCES } from '../src/erp/order-alerts.ts';

/* ---- a tiny built page: ordLines from the order book (pm = pendingMake), mdbOf from the master ---- */
const PAGE = `<script type="module">
/* ================= PRODUCTION TRACKER */
let PTG = {}, PT = {}, QC = {}, SOX = {}, MDBX = {}, FLOW = {}, ORD = {}, ORD_IX = {};
function ptList(raw) { return raw ? Object.values(raw) : []; }
function mdbOf(sku) { return (PTG.mdb || []).find(r => String(r.sku).toUpperCase() === String(sku).toUpperCase()); }
function ordLines() { return (PTG.ob || []).map(r => ({ sku: r.sku, qty: r.qty, pendingMake: r.pm, printer: r.printer, color: r.color })); }
/* ================= SHOPIFY ORDERS & ADJUSTMENTS */
</script>`;
const pagePath = () => {
  let d: string;
  try { d = mkdtempSync(join(tmpdir(), 'pag-')); }
  catch { const base = join(import.meta.dirname, '.tmp'); mkdirSync(base, { recursive: true }); d = mkdtempSync(join(base, 'pag-')); }
  const p = join(d, 'index.html'); writeFileSync(p, PAGE); return p;
};

/* Same fixture as read-printer-allocation.test.ts (hand-checked there), with the colours coming from the order book.
 * G1 = "CPC Red" group holds design CPC|Red A (3000 to make, Beta prints it now) and CPC|Red B (0 to make).
 * CPC|Blue is in no group, 100 to make -> "CPC — ungrouped", which nobody was given. */
const NOW = new Date(2026, 11, 15, 10, 0, 0);
const REGS = (): any => ({
  pt_printers: { p1: { name: 'Alpha', tables: 2, vendorCode: 'v1', groups: ['G1'] }, p2: { name: 'Beta', tables: 4, groups: ['G1'] }, p3: { name: 'Gamma', tables: 0, pcsMonth: 500, groups: [] } },
  pt_masters: { vendor: { a: { code: 'V1', name: 'Alpha Prints' }, b: { code: 'V2', name: 'Beta' } } },
  pt_vendorOrders: {
    V1: { o1: { id: 'o1', lines: [{ deliveries: [{ qty: 1000, at: '2026-11-10' }] }, { deliveries: { x: { qty: 600, date: '2026-12-02' } } }] } },
    V2: { o2: { id: 'o2', lines: { a: { deliveries: [{ qty: '1200', on: '10-11-2026' }] } } } },
  },
  pt_blockHave: { p1: { 'CPC|Red A': 3 } },
  pt_blockNeed: { map: { 'CPC|Red A': 5, 'CPC|Red B': 2 } },
  pt_colorGroups: { map: { 'CPC|Red A': 'G1', 'CPC|Red B': 'G1' } },
  pt_masterDB: { m1: { sku: 'S1', brand: 'CPC', color: 'Red A' }, m2: { sku: 'S2', brand: 'CPC', color: 'Red B' }, m3: { sku: 'S3', brand: 'CPC', color: 'Blue' } },
  pt_orderBook: { a: { sku: 'S1', qty: 4000, pm: 3000, printer: 'Beta' }, b: { sku: 'S3', qty: 100, pm: 100 }, c: { sku: 'S2', qty: 10, pm: 0, printer: 'Alpha' } },
});
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};

test('paths: the Order Console registers plus the colour groups and blocks', () => {
  for (const s of [...SOURCES, ...CONSOLE_SOURCES]) assert.ok(printerAllocationGroupPaths.includes(s.path), s.path);
  for (const p of ['pt_baseDone', 'pt_colorGroups', 'pt_blockNeed']) assert.ok(printerAllocationGroupPaths.includes(p), p);
  assert.equal(new Set(printerAllocationGroupPaths).size, printerAllocationGroupPaths.length);
});

test('groupsFromLines: toMake, who prints now, designs, order (hand-checked)', () => {
  const mdb = [{ brand: 'CPC', color: 'Red A' }, { brand: 'CPC', color: 'Red B' }, { brand: 'Ridhi', color: 'Blue' }, { brand: 'CPC', color: '' }];
  const bySku: any = { S1: { brand: 'CPC', color: 'Red A' }, S2: { brand: 'CPC', color: 'Red B' }, S3: { brand: 'RIDHI', color: 'Blue' } };
  const lines = [
    { sku: 'S1', pendingMake: 100, printer: 'Beta' }, { sku: 'S1', pendingMake: '50', printer: 'Beta' }, { sku: 'S1', pendingMake: 0, printer: 'Alpha' },
    { sku: 'S2', pendingMake: 30, printer: 'Alpha' }, { sku: 'S3', pendingMake: 70 }, { sku: 'S3', pendingMake: 5, printer: 'Gamma' },
    { sku: 'X', color: 'Loose', pendingMake: 9 }, { sku: 'Y', pendingMake: 9 },                    // a colour on the line itself; no colour at all (skipped)
  ];
  const g = groupsFromLines({ lines, mdb, mdbOf: s => bySku[s as string], blockNeed: { map: { 'CPC|Red A': 4 } },
    colorGroups: { map: { 'CPC|Red A': ' Reds ', 'CPC|Red B': 'Reds' }, live: { 'RBP|Blue': false } } });
  // Blue (RIDHI -> RBP) was taken off the list: it owes 0, but still has a row; "?" brand for the loose line
  assert.deepEqual(g.map(x => [x.name, x.toMake]), [['Reds', 180], ['? — ungrouped', 9], ['RBP — ungrouped', 0]]);
  assert.deepEqual(g[0], { name: 'Reds', toMake: 180, now: ['Beta', 'Alpha'], designs: ['CPC|Red A', 'CPC|Red B'] });
  assert.deepEqual(g[2]?.designs, ['RBP|Blue']);
});

test('groupsFromLines: bad shapes are refused in plain words; nothing saved is empty, not broken', () => {
  const base = { lines: [], mdb: [], mdbOf: () => null, colorGroups: null, blockNeed: null };
  assert.deepEqual(groupsFromLines(base), []);
  assert.throws(() => groupsFromLines({ ...base, colorGroups: [1] }), /pt_colorGroups cannot be read/);
  assert.throws(() => groupsFromLines({ ...base, blockNeed: 'x' }), /pt_blockNeed cannot be read/);
  assert.throws(() => groupsFromLines({ ...base, colorGroups: { map: 5 } }), /not a record/);
  assert.throws(() => groupsFromLines({ ...base, lines: null as any }), /no order lines/);
});

/* ---- against the page's own palDesigns / palGroups, run as written ---- */
const APP = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const PA = join(APP, 'vendors/printing/printer-allocation.js'), PC = join(APP, 'vendors/printing/printer-capacity.js'), GATES = join(APP, 'core/gates.js');
const havePage = [PA, PC, GATES].every(f => existsSync(f));
function pageGroups(fx: { lines: any[]; mdb: any[]; mdbOf: (s: unknown) => any; colorGroups: any; blockNeed: any }) {
  const ctx: any = vm.createContext({ console });
  const gates = readFileSync(GATES, 'utf8'), pa = readFileSync(PA, 'utf8'), pc = readFileSync(PC, 'utf8');
  vm.runInContext(gates.slice(gates.indexOf('const obUC ='), gates.indexOf('\n', gates.indexOf('const obUC ='))), ctx);
  vm.runInContext(pa.slice(pa.indexOf('let PAL = {'), pa.indexOf('/** A printer already printing the colour')), ctx);
  vm.runInContext(pc.slice(pc.indexOf('const palLiveOf ='), pc.indexOf('\n', pc.indexOf('const palLiveOf ='))), ctx);
  ctx.ordLines = () => fx.lines; ctx.mdbOf = fx.mdbOf; ctx.PTG = { mdb: fx.mdb }; ctx.REPL = {};
  ctx.__cg = JSON.stringify(fx.colorGroups); ctx.__bn = JSON.stringify(fx.blockNeed);
  return JSON.parse(vm.runInContext(`(() => {
    const g = JSON.parse(__cg), n = JSON.parse(__bn);
    PAL.groups = { map: (g && g.map) || {}, live: (g && g.live) || {} }; PAL.need = { map: (n && n.map) || {}, info: {} };
    return JSON.stringify(palGroups(palDesigns()).map(g => ({ name: g.name, toMake: g.toMake, now: [...g.now.keys()], designs: g.designs.map(d => d.key), blocks: g.blocks })));
  })()`, ctx));
}
const blocksOf = (g: { designs: string[] }, nmap: any) => g.designs.reduce((s, d) => s + (parseFloat(nmap[d]) || 0), 0);

test('equals the page\'s palDesigns + palGroups on a fixed fixture', { skip: !havePage && 'page source not beside the backend' }, () => {
  const mdb = [{ brand: 'CPC', color: 'Agate Green' }, { brand: 'CPC', color: 'Olive Green' }, { brand: 'Ridhi', color: 'Blue' }, { brand: 'sp', color: 'Blue' }, { brand: 'CPC', color: 'Agate Green' }, { color: 'Odd' }];
  const bySku: any = { A: { brand: 'CPC', color: 'Agate Green' }, B: { brand: 'CPC', color: 'Olive Green' }, C: { brand: 'RIDHI', color: 'Blue' }, D: { brand: 'SP', color: 'Blue' } };
  const lines = [{ sku: 'A', pendingMake: 40, printer: 'Beta' }, { sku: 'B', pendingMake: '25.5', printer: 'Alpha' }, { sku: 'B', pendingMake: 10, printer: 'Beta' },
    { sku: 'C', pendingMake: 7 }, { sku: 'D', pendingMake: 'x', printer: 'Gamma' }, { sku: 'Z', color: ' Free ', pendingMake: 3, printer: 'Alpha' }, { sku: 'Q', pendingMake: 3 }];
  const fx = { lines, mdb, mdbOf: (s: unknown) => bySku[s as string], blockNeed: { map: { 'CPC|Agate Green': 3, 'CPC|Olive Green': '2', 'RBP|Blue': 'n/a' } },
    colorGroups: { map: { 'CPC|Agate Green': 'CPC Green', 'CPC|Olive Green': ' CPC Green ', 'SP|Blue': '' }, live: { 'CPC|Olive Green': false } } };
  const page = pageGroups(fx), mine = groupsFromLines(fx);
  assert.deepEqual(mine.map(g => ({ name: g.name, toMake: g.toMake, now: g.now, designs: g.designs })), page.map((g: any) => ({ name: g.name, toMake: g.toMake, now: g.now, designs: g.designs })));
  assert.ok(page.length >= 4);
  page.forEach((g: any, i: number) => assert.equal(blocksOf(mine[i]!, fx.blockNeed.map), g.blocks));
});

test('equals the page on many random fixtures', { skip: !havePage && 'page source not beside the backend' }, () => {
  let seed = 12345;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const brands = ['CPC', 'Ridhi', 'RIDHI', 'sp', 'SP', '', undefined, 'Ridhi Home'], colors = ['Red', 'Blue', 'Agate Green', ' Olive ', 'Sand', '', 'Ocean Vine'];
  const printers = ['Alpha', 'Beta', 'Gamma', '', undefined, 7], pms = [0, 5, 12.5, '30', 'abc', -4, undefined, null, 100];
  for (let round = 0; round < 40; round++) {
    const mdb = Array.from({ length: rnd(12) }, () => ({ brand: brands[rnd(brands.length)], color: colors[rnd(colors.length)] }));
    const skus = Array.from({ length: 8 }, (_, i) => 'K' + i), bySku: any = {};
    skus.forEach(s => { if (rnd(4)) bySku[s] = { brand: brands[rnd(brands.length)], color: colors[rnd(colors.length)] }; });
    const lines = Array.from({ length: rnd(30) }, () => ({ sku: skus[rnd(skus.length)], color: colors[rnd(colors.length)], pendingMake: pms[rnd(pms.length)], printer: printers[rnd(printers.length)] }));
    const keys: string[] = []; for (const b of brands) for (const c of colors) keys.push((String(b ?? '').trim().toUpperCase().replace('RIDHI', 'RBP') || '?') + '|' + c.trim());
    const map: any = {}, live: any = {}, need: any = {};
    keys.forEach(k => { const r = rnd(6); if (r === 0) map[k] = 'G' + rnd(3); if (r === 1) map[k] = '  '; if (rnd(7) === 0) live[k] = false; if (rnd(5) === 0) need[k] = [1, '2', 'x', 0][rnd(4)]; });
    const fx = { lines, mdb, mdbOf: (s: unknown) => bySku[s as string], colorGroups: rnd(5) ? { map, live } : null, blockNeed: rnd(5) ? { map: need } : null };
    const page = pageGroups(fx), mine = groupsFromLines(fx);
    // a printer that is not text (the page would key a Map by it) can never match a printer's name, so it is left out here
    assert.deepEqual(mine.map(g => ({ name: g.name, toMake: g.toMake, now: g.now, designs: g.designs })),
      page.map((g: any) => ({ name: g.name, toMake: g.toMake, now: g.now.filter((x: unknown) => typeof x === 'string'), designs: g.designs })), 'round ' + round);
    page.forEach((g: any, i: number) => assert.equal(blocksOf(mine[i]!, (fx.blockNeed as any)?.map || {}), g.blocks, 'blocks, round ' + round));
  }
});

/* ---- registers in, through a page that is really loaded ---- */
test('groupsFromRegisters: registers -> page lists -> groups (loader pattern of the Order Console read)', () => {
  const app = loadPage(pagePath());
  const g = groupsFromRegisters(REGS(), app);
  assert.deepEqual(g.map(x => [x.name, x.toMake, x.now]), [['G1', 3000, ['Beta']], ['CPC — ungrouped', 100, []]]);
  assert.deepEqual(g[0]?.designs, ['CPC|Red A', 'CPC|Red B']);
  const none = groupsFromRegisters({}, loadPage(pagePath()));
  assert.deepEqual(none, []);
  assert.throws(() => groupsFromRegisters({ pt_colorGroups: [1] }, loadPage(pagePath())), /pt_colorGroups cannot be read/);
});

/* ---- the whole read: no groups sent -> the server's own ---- */
const make = (o: { regs?: any; failed?: string[]; t?: () => number } = {}) => {
  const cache = cacheOf(o.regs ?? REGS(), { failed: o.failed });
  const now = o.t || (() => NOW.getTime());
  const groups = new PrinterGroupsService({ cache, page: () => ({ path: pagePath() }), now });
  return { cache, svc: new PrinterAllocationService({ cache, now, groups: groups.provide }), groups };
};

test('service: no groups sent -> the server works them out and the plan matches the hand-checked one', async () => {
  const { svc } = make();
  const a: any = await svc.query({});
  assert.equal(a.ok, true); assert.equal(a.groupsFrom, 'server'); assert.equal(a.groupsError, undefined);
  const [g1, g2] = a.plan;
  assert.deepEqual(g1.picks.map((p: any) => [p.name, p.pcs]), [['Beta', 2480], ['Alpha', 520]]);
  assert.deepEqual([g1.picks[1].need, g1.picks[1].have, g1.picks[1].gap], [7, 3, 4]);
  assert.equal(g2.group, 'CPC — ungrouped'); assert.equal(g2.unassigned, true); assert.equal(g2.short, 100);
  assert.equal(a.totals.load, 3000); assert.equal(a.totals.short, 100);
});

test('service: groups sent by the page win; no provider keeps the old behaviour', async () => {
  const { svc } = make();
  const sent: any = await svc.query({ groups: [{ name: 'Mine', toMake: 50, now: ['Beta'], designs: [] }] });
  assert.equal(sent.groupsFrom, 'query'); assert.deepEqual(sent.plan.map((r: any) => r.group), ['Mine']);
  const plain = new PrinterAllocationService({ cache: cacheOf(REGS()), now: () => NOW.getTime() });
  const old: any = await plain.query({});
  assert.equal(old.ok, true); assert.equal(old.plan.length, 0); assert.equal(old.groupsFrom, 'none');
});

test('service: groups cannot be worked out -> capacity only, with the reason; never a half plan', async () => {
  const regs = REGS(); regs.pt_colorGroups = [1];
  const a: any = await make({ regs }).svc.query({});
  assert.equal(a.ok, true); assert.equal(a.plan.length, 0); assert.equal(a.groupsFrom, 'none'); assert.match(a.groupsError, /pt_colorGroups cannot be read/);
  assert.equal(a.printers.length, 3);
  const boom = new PrinterAllocationService({ cache: cacheOf(REGS()), now: () => NOW.getTime(), groups: async () => { throw new Error('page broke'); } });
  const b: any = await boom.query({});
  assert.equal(b.ok, true); assert.match(b.groupsError, /page broke/); assert.equal(b.plan.length, 0);
  const bad = new PrinterAllocationService({ cache: cacheOf(REGS()), now: () => NOW.getTime(), groups: async () => [{ name: 'x', toMake: -1, now: [], designs: [] }] as any });
  assert.match(((await bad.query({})) as any).groupsError, /toMake/);
});

test('service: the groups are worked out again only after 30 s; a failed refresh is refused, not served half old', async () => {
  let t = NOW.getTime();
  const { svc, cache } = make({ t: () => t });
  await svc.query({}); await svc.query({});
  assert.equal(cache.calls, 2);                       // one for the capacity registers, one for the groups, then both fresh
  t += 31_000; await svc.query({});
  assert.equal(cache.calls, 4);
  cache.failed = ['pt_orderBook']; t += 31_000;
  const a: any = await svc.query({});
  assert.equal(a.groupsFrom, 'none'); assert.match(a.groupsError, /pt_orderBook/);
});

test('checkProvidedGroups: refuses what the plan cannot use', () => {
  assert.equal(checkProvidedGroups([{ name: 'a', toMake: 1, now: [], designs: [] }]), '');
  for (const x of [null, [5], [{ name: '', toMake: 1, now: [], designs: [] }], [{ name: 'a', toMake: NaN, now: [], designs: [] }], [{ name: 'a', toMake: 1, now: [1], designs: [] }],
    [{ name: 'a', toMake: 1, now: [], designs: [] }, { name: 'a', toMake: 1, now: [], designs: [] }]]) assert.notEqual(checkProvidedGroups(x), '');
});
