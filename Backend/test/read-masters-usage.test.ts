import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { checkMastersUsageQuery, buildMastersUsage, mastersRegisters, usageIndex, usageOf, ruffleCombos, MastersUsageService, mastersUsagePaths, MASTER_LISTS, MAX_LIMIT,
  type MastersUsageQuery } from '../src/erp/reads/masters-usage.ts';

const Q = (o: Partial<MastersUsageQuery> = {}): MastersUsageQuery => ({ list: 'colour', q: '', showOff: false, offset: 0, limit: 500, ...o });

/* ---- hand-checked fixture ---- */
const MASTERS = {
  colour: { r0: { code: 'RD', desc: 'Red', noPrint: false }, r1: { code: 'WH', desc: 'White', noPrint: true }, r2: { code: 'BL', desc: 'Blue', active: false }, r3: { code: 'GR', desc: 'Green' } },
  articleType: { r0: { code: 'QLT', desc: 'Quilt' }, r1: { code: 'PIL', desc: 'Pillow' } },
  articleSubtype: { r0: { code: 'RFQ', desc: 'Ruffle Quilt', parentCode: 'QLT' }, r1: { code: 'PC', desc: 'Pillow Cover', parentCode: 'PIL' }, r2: { code: 'XX', desc: 'Orphan', parentCode: 'ZZ' } },
  fabricType: { r0: { code: 'V92', desc: 'Voil 92', widthIn: 92 }, r1: { code: 'CT', desc: 'Cotton 62' }, r2: { code: 'CAM', desc: 'Cambric' }, r3: { code: 'CNV', desc: 'Canvas', widthIn: '58' } },
  ruffleRule: [{ subtype: 'Ruffle Quilt', size: '60 x 90', fabric: 'Voil 92', meters: 0.5 }, { subtype: 'Ruffle Quilt', size: '60x90', fabric: 'Other', meters: 9 }],
};
const MDB = { m1: { sku: 'A', color: 'red', articleType: 'Quilt', subtype: 'Ruffle Quilt', size: '60x90', fabric: 'Voil 92', packOf: 1 },
  m2: { sku: 'B', color: ' Red ', articleType: 'Pillow', subtype: 'Pillow Cover', size: '16x16', fabric: 'Cotton 62', packOf: 2 },
  m3: { sku: 'C', color: 'White', articleType: 'Quilt', subtype: 'Ruffle Quilt', size: '90x96', isRuffle: 'yes', ruffleFabric: 'Voil 92', ruffleMeters: '1.2' },
  m4: { sku: 'D', color: 'Green', subtype: 'Pillow Ruffle', size: '16 x 16', isRuffle: true } };
const BASE = { b1: { id: 'b1', color: 'Red', articleType: 'Quilt', articleSubtype: 'Ruffle Quilt', size: '60x90', empType: 'Company Contractor' }, b2: { id: 'b2', color: 'RED', empType: 'External Contractor' } };
const DONE = { '2026-11-02': { d1: { id: 'd1', color: 'Red', empType: 'Company Contractor' } } };
const CUT = { c1: { id: 'c1', color: 'Red', size: '60x90' } };
const PRESS = { p1: { id: 'p1', color: 'White', articleType: 'Pillow' } };
const RAW = () => ({ pt_masters: structuredClone(MASTERS), pt_masterDB: structuredClone(MDB), pt_baseData: structuredClone(BASE), pt_baseDone: structuredClone(DONE),
  pt_cuttingData: structuredClone(CUT), pt_pressInventory: structuredClone(PRESS) });

test('paths: the masters, the master database, Job Work (open and done), Cutting and Press', () => {
  assert.deepEqual([...mastersUsagePaths].sort(), ['pt_baseData', 'pt_baseDone', 'pt_cuttingData', 'pt_masterDB', 'pt_masters', 'pt_pressInventory']);
});

test('checkMastersUsageQuery: plain reasons', () => {
  assert.ok('q' in checkMastersUsageQuery(undefined));
  assert.ok('q' in checkMastersUsageQuery({ list: 'fabricType', showOff: true, q: 'x', limit: 3 }));
  for (const bad of [[1], 'x', { list: 'nope' }, { list: 'printRule' }, { showOff: 'yes' }, { offset: -2 }, { limit: 0 }, { limit: MAX_LIMIT + 1 }, { q: 'y'.repeat(201) }])
    assert.ok('error' in checkMastersUsageQuery(bad), JSON.stringify(bad));
  assert.match((checkMastersUsageQuery({ list: 'printRule' }) as any).error, /Order Console/);
});

test('"In records": how many records carry the text (hand-checked)', () => {
  const ix = usageIndex(mastersRegisters(RAW()));
  // Red: master rows m1, m2 (trimmed, any case) + Job Work b1, b2 + done d1 + Cutting c1 = 6; Press has none
  assert.equal(usageOf(ix, 'colour', 'RED'), 6);
  assert.equal(usageOf(ix, 'colour', 'White'), 2);         // m3 + press p1
  assert.equal(usageOf(ix, 'colour', ''), 0); assert.equal(usageOf(ix, 'colour', null), 0); assert.equal(usageOf(ix, 'colour', 'Nobody'), 0);
  assert.equal(usageOf(ix, 'articleType', 'Quilt'), 3);     // m1, m3, b1
  assert.equal(usageOf(ix, 'articleSubtype', 'Ruffle Quilt'), 3);   // m1, m3 (master "subtype") + b1 (record "articleSubtype")
  assert.equal(usageOf(ix, 'size', '60x90'), 3);            // m1, b1, c1
  assert.equal(usageOf(ix, 'fabricType', 'voil 92'), 1);    // only the master database carries a fabric
  assert.equal(usageOf(ix, 'packOf', '2'), 1);
  assert.equal(usageOf(ix, 'employmentType', 'Company Contractor'), 2);   // b1 + done d1
  assert.equal(usageOf(ix, 'department', 'x'), 0);
});

test('a master list: cards, filter, sort, parent, fabric width note, colour printed flag', () => {
  const regs = mastersRegisters(RAW());
  const c = buildMastersUsage(regs, Q());
  assert.deepEqual(c.kpis, { inUse: 3, retired: 1 });
  assert.deepEqual((c.rows as any[]).map(r => r.desc), ['Green', 'Red', 'White']);                // Blue is retired and hidden
  assert.equal((c.rows as any[]).find(r => r.desc === 'Red').used, 6);
  assert.equal((c.rows as any[]).find(r => r.desc === 'White').noPrint, true);
  assert.deepEqual((buildMastersUsage(regs, Q({ showOff: true })).rows as any[]).map(r => r.desc), ['Blue', 'Green', 'Red', 'White']);
  assert.deepEqual((buildMastersUsage(regs, Q({ q: 'wh' })).rows as any[]).map(r => r.code), ['WH']);
  const s = buildMastersUsage(regs, Q({ list: 'articleSubtype' }));
  assert.deepEqual((s.rows as any[]).map(r => [r.desc, r.parent]), [['Orphan', 'ZZ'], ['Pillow Cover', 'Pillow'], ['Ruffle Quilt', 'Quilt']]);   // a parent that is gone shows its code
  const f = buildMastersUsage(regs, Q({ list: 'fabricType' }));
  assert.deepEqual((f.rows as any[]).map(r => [r.desc, r.widthNote]), [['Cambric', 'none'], ['Canvas', 'set'], ['Cotton 62', 'name'], ['Voil 92', 'set']]);
  assert.deepEqual((f.lists as any[]).find(l => l.key === 'ruffleRule'), { key: 'ruffleRule', label: 'Ruffle fabric', served: true, count: 2 });
  assert.equal((f.lists as any[]).find(l => l.key === 'printRule').served, false);
  const p = buildMastersUsage(regs, Q({ offset: 1, limit: 1 }));
  assert.equal(p.total, 3); assert.deepEqual((p.rows as any[]).map(r => r.desc), ['Red']);
});

test('ruffle rules: every ruffle subtype and size, the first rule wins, SKUs covered (hand-checked)', () => {
  const regs = mastersRegisters(RAW());
  const combos = ruffleCombos(regs);
  // m1 + m3 are "Ruffle Quilt" (m3 by yes-text -> true); m4 is ruffle by its subtype; m2 is not ruffle
  assert.deepEqual(combos.map(g => [g.subtype, g.size, g.skus, g.own, g.fabric, g.meters]),
    [['Pillow Ruffle', '16 x 16', 1, 0, '', ''], ['Ruffle Quilt', '60x90', 1, 0, 'Voil 92', 0.5], ['Ruffle Quilt', '90x96', 1, 1, '', '']]);
  const r = buildMastersUsage(regs, Q({ list: 'ruffleRule' }));
  assert.deepEqual(r.kpis, { combos: 3, set: 1, blank: 2, skusCovered: 1, skusAll: 3 });
  assert.deepEqual((buildMastersUsage(regs, Q({ list: 'ruffleRule', q: 'voil' })).rows as any[]).map(x => x.size), ['60x90']);
});

test('empty and broken registers do not break it', () => {
  const none = buildMastersUsage(mastersRegisters({}), Q());
  assert.deepEqual(none.kpis, { inUse: 0, retired: 0 }); assert.deepEqual(none.rows, []);
  const junk = buildMastersUsage(mastersRegisters({ pt_masters: [1, 2], pt_masterDB: [null, 'x'], pt_baseData: 7, pt_cuttingData: 'a' }), Q());
  assert.equal(junk.total, 0);
});

/* ---- the page's own functions, run as they are written ---- */
const APP = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const FILES = ['core/database-read.js', 'masters/masters.js', 'inventory/accessories.js', 'masters/asin-from-amazon.js'];
const havePage = FILES.every(f => existsSync(join(APP, f)));
const src = (f: string) => readFileSync(join(APP, f), 'utf8');
const line = (s: string, a: string) => { const i = s.indexOf(a); if (i < 0) throw new Error('page marker moved: ' + a); return s.slice(i, s.indexOf('\n', i)); };
const between = (s: string, a: string, b: string) => { const i = s.indexOf(a), j = s.indexOf(b, i + a.length); if (i < 0 || j < 0) throw new Error(`page markers moved: ${a} .. ${b}`); return s.slice(i, j); };
/** A function's source, from its first line to its matching closing brace. */
function fnSrc(s: string, head: string) {
  const i = s.indexOf(head); if (i < 0) throw new Error('page marker moved: ' + head);
  let depth = 0, k = s.indexOf('{', i);
  for (; k < s.length; k++) { if (s[k] === '{') depth++; else if (s[k] === '}' && --depth === 0) break; }
  return s.slice(i, k + 1);
}

function pageEngine(raw: ReturnType<typeof RAW>) {
  const ctx: any = vm.createContext({ console });
  vm.runInContext(between(src('core/database-read.js'), 'function ptList(raw)', '/** Fill a <select>'), ctx);
  const ms = src('masters/masters.js'), ac = src('inventory/accessories.js'), am = src('masters/asin-from-amazon.js');
  vm.runInContext(line(am, 'const mdbYes ='), ctx);
  vm.runInContext(line(am, 'const MDB_YN ='), ctx);
  vm.runInContext(line(am, 'const mdbEmbNoCut ='), ctx);
  vm.runInContext(fnSrc(am, 'function mdbYnFix'), ctx);
  vm.runInContext(line(ac, 'const ptIsRuffle ='), ctx);
  vm.runInContext(line(ac, 'const ptRuffleRules ='), ctx);
  vm.runInContext(ac.slice(ac.indexOf('const ptRufKey'), ac.indexOf(';', ac.indexOf('replace(', ac.indexOf('const ptRufKey'))) + 1), ctx);
  vm.runInContext(line(ms, 'let MST_USE_IX'), ctx);
  vm.runInContext(fnSrc(ms, 'function mstUsageIx'), ctx);
  vm.runInContext(fnSrc(ms, 'function mstUsage('), ctx);
  vm.runInContext(fnSrc(ms, 'function ruffleCombos'), ctx);
  const regs = mastersRegisters(raw);
  ctx.__mdb = regs.mdb; ctx.__base = regs.base; ctx.__cut = regs.cut; ctx.__press = regs.press; ctx.__masters = regs.masters;
  vm.runInContext('var PTG = { mdb: __mdb, press: __press, masters: __masters }; var PT = { base: __base, cut: __cut };', ctx);
  return {
    usage: (key: string, v: unknown) => { ctx.__a = JSON.stringify([key, v ?? null]); return vm.runInContext('(() => { const [k, v] = JSON.parse(__a); return mstUsage(k, v); })()', ctx) as number; },
    ruffle: () => JSON.parse(vm.runInContext('JSON.stringify(ruffleCombos())', ctx)),
    mdbFixed: () => JSON.parse(vm.runInContext('JSON.stringify(__mdb.map(mdbYnFix))', ctx)),
  };
}

function compare(raw: ReturnType<typeof RAW>, label: string) {
  const page = pageEngine(raw), regs = mastersRegisters(raw), ix = usageIndex(regs);
  for (const m of MASTER_LISTS.filter(x => x.served && x.key !== 'ruffleRule')) {
    const rows = Object.values((regs.masters[m.key] as any) || {}) as any[];
    for (const r of rows) if (r && typeof r === 'object') assert.equal(usageOf(ix, m.key, r.desc || r.code), page.usage(m.key, r.desc || r.code), `${label} ${m.key} ${r.desc}`);
  }
  for (const probe of ['red', 'Red', ' RED ', 'quilt', 'x']) for (const k of ['colour', 'articleType', 'articleSubtype', 'size', 'fabricType', 'packOf', 'employmentType'])
    assert.equal(usageOf(ix, k, probe), page.usage(k, probe), `${label} ${k} ${probe}`);
  assert.deepEqual(JSON.parse(JSON.stringify(ruffleCombos(regs))), page.ruffle(), label + ' ruffle');
}

test('equals the page\'s mstUsage and ruffleCombos on a fixed fixture', { skip: !havePage && 'page source not beside the backend' }, () => compare(RAW(), 'fixed'));

test('equals the page on many random fixtures', { skip: !havePage && 'page source not beside the backend' }, () => {
  let seed = 777;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const colours = ['Red', 'red', ' Red ', 'Blue', 'White', '', undefined, 'Ocean Vine'], types = ['Quilt', 'Pillow', ' quilt', '', undefined], subs = ['Ruffle Quilt', 'Pillow Cover', 'ruffle pillow', 'Plain', undefined];
  const sizes = ['60x90', '16 x 16', '90 X 96', '', undefined], fabs = ['Voil 92', 'Cotton 62', '', undefined];
  for (let round = 0; round < 40; round++) {
    const mk = (n: number, f: (i: number) => any) => Object.fromEntries(Array.from({ length: rnd(n) }, (_, i) => ['r' + i, f(i)]));
    const masters: any = {
      colour: mk(8, () => ({ code: ['RD', 'BL', ''][rnd(3)], desc: colours[rnd(colours.length)] })), articleType: mk(4, () => ({ code: 'T' + rnd(3), desc: types[rnd(types.length)] })),
      articleSubtype: mk(4, () => ({ desc: subs[rnd(subs.length)] })), size: mk(4, () => ({ code: sizes[rnd(sizes.length)] })), fabricType: mk(4, () => ({ desc: fabs[rnd(fabs.length)] })),
      packOf: mk(3, () => ({ desc: String(1 + rnd(3)) })), employmentType: mk(3, () => ({ desc: ['Company Contractor', 'External Contractor'][rnd(2)] })),
      ruffleRule: rnd(2) ? Array.from({ length: rnd(4) }, () => ({ subtype: subs[rnd(subs.length)], size: sizes[rnd(sizes.length)], fabric: fabs[rnd(fabs.length)], meters: [0.5, '', '0', undefined][rnd(4)] })) : mk(3, () => ({ subtype: subs[rnd(subs.length)], size: sizes[rnd(sizes.length)], fabric: 'Voil 92', meters: 1 })),
    };
    const rec = (i: number) => ({ id: 'x' + i, color: colours[rnd(colours.length)], articleType: types[rnd(types.length)], articleSubtype: subs[rnd(subs.length)], size: sizes[rnd(sizes.length)], empType: ['Company Contractor', '', undefined][rnd(3)] });
    const mdb = mk(14, () => ({ color: colours[rnd(colours.length)], articleType: types[rnd(types.length)], subtype: subs[rnd(subs.length)], size: sizes[rnd(sizes.length)], fabric: fabs[rnd(fabs.length)],
      packOf: [1, 2, '', undefined][rnd(4)], isRuffle: [true, 'yes', 'no', false, undefined][rnd(5)], ruffleFabric: ['Voil 92', '', undefined][rnd(3)], ruffleMeters: [1, '0.5', 0, 'x', undefined][rnd(5)], cuttingRequired: ['yes', 'no', undefined][rnd(3)] }));
    compare({ pt_masters: masters, pt_masterDB: mdb, pt_baseData: mk(10, rec), pt_baseDone: rnd(2) ? { '2026-11-02': mk(5, rec) } : {}, pt_cuttingData: mk(8, rec), pt_pressInventory: mk(8, rec) } as any, 'round ' + round);
  }
});

/* ---- the service ---- */
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};

test('service: answers, keeps the registers 30 s, never throws', async () => {
  let t = 1_000_000;
  const cache = cacheOf(RAW());
  const svc = new MastersUsageService({ cache, now: () => t });
  const a: any = await svc.query({ list: 'colour' });
  assert.equal(a.ok, true); assert.equal(a.total, 3); assert.equal(a.rows.find((r: any) => r.desc === 'Red').used, 6);
  assert.equal(((await svc.query({ list: 'ruffleRule' })) as any).kpis.combos, 3);
  assert.equal(cache.calls, 1);
  t += 31_000; await svc.query({});
  assert.equal(cache.calls, 2);
  for (const bad of [7, [1], { list: 'zz' }, { limit: 0 }]) { const r: any = await svc.query(bad); assert.equal(r.ok, false); assert.equal(typeof r.error, 'string'); }
});

test('service: a failed or incomplete read is refused, never served from an older copy', async () => {
  let t = 1_000_000;
  const cache = cacheOf(RAW());
  const svc = new MastersUsageService({ cache, now: () => t });
  assert.equal(((await svc.query({})) as any).ok, true);
  cache.failed = ['pt_masterDB']; t += 31_000;
  const r: any = await svc.query({});
  assert.equal(r.ok, false); assert.match(r.error, /pt_masterDB/);
  const r2: any = await new MastersUsageService({ cache: cacheOf({}, { complete: false }), now: () => t }).query({});
  assert.equal(r2.ok, false); assert.match(r2.error, /incomplete/);
  cache.failed = []; t += 31_000;
  assert.equal(((await svc.query({})) as any).ok, true);
});
