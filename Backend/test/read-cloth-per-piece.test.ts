import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join } from 'node:path';
import { checkClothQuery, buildClothPerPiece, clothRegisters, pmdbApply, ClothPerPieceService, clothPerPiecePaths, MAX_LIMIT, type ClothQuery } from '../src/erp/reads/cloth-per-piece.ts';
import { consPlan, fabricWidths, printRuleMap, ptCutOf, ptLayOn, mdbYnFix } from '../src/erp/rules-biz/master-data.ts';

const Q = (o: Partial<ClothQuery> = {}): ClothQuery => ({ brand: '', art: '', sub: '', col: '', sz: '', cut: '', maker: '', q: '', offset: 0, limit: 600, ...o });

/* ---- hand-checked fixture ----
 * Rolls: Voil 92 (92 in, typed), Cotton 62 (62 from its name), Canvas (58 in, typed), Cambric (no width anywhere: left out).
 * A 60x90 piece is cut 62 x 92 (two inches of margin each way):
 *   on 92": 62 across turned = 92 across, 62 along -> 1 across, 0.0254 * 62 = 1.5748 m, 0% waste; unturned 1 across, 92 along = 2.3368 m, 32.6% waste
 *   on 62": 62 across, 92 along -> 1 across, 2.3368 m, 0% waste (the 92 side does not fit across)
 *   on 58": nothing fits.
 * Best = least waste, a tie to the narrower roll -> Cotton 62, 2.337 m. A size of "90" is a round: cut from 92 x 92, only Voil 92 takes it. */
const MASTERS = {
  fabricType: { r0: { code: 'V92', desc: 'Voil 92', widthIn: 92 }, r1: { code: 'C62', desc: 'Cotton 62' }, r2: { code: 'CNV', desc: 'Canvas', widthIn: '58' }, r3: { code: 'CAM', desc: 'Cambric' }, r4: { code: 'OLD', desc: 'Old 80', active: false } },
  printRule: [{ articleType: 'Quilt', subtype: 'Ruffle Quilt', fabric: '*', panels: 2 }, { articleType: 'quilt', subtype: 'ruffle quilt', fabric: 'Voil 92', panels: 9 }],
};
const MDB = {
  a: { sku: 'A1', brand: 'CPC', articleType: 'Quilt', subtype: 'Std', color: 'Red', size: '60x90', fabric: 'Voil 92', consumption: 1.6, cuttingRequired: true },
  b: { sku: 'A2', brand: 'CPC', articleType: 'Quilt', subtype: 'Std', color: 'Blue', size: '90', fabric: 'Voil 92', cuttingRequired: 'yes' },
  c: { sku: 'A3', brand: 'SP', articleType: 'Pillow', subtype: 'Cover', color: 'Red', size: '', cuttingRequired: false },
  d: { sku: 'A4', brand: 'SP', articleType: 'Quilt', subtype: 'Plain', color: 'Red', size: '60x90', consumption: '5', manufacturer: 'Acme Mills' },
  e: { sku: 'A5', brand: 'CPC', articleType: 'Quilt', subtype: 'Ruffle Quilt', color: 'Red', size: '60 x 90', fabric: 'Voil 92' },
};
const REGS = () => clothRegisters({ pt_masterDB: structuredClone(MDB), pt_masters: structuredClone(MASTERS) });

test('paths: the master database and the masters', () => { assert.deepEqual([...clothPerPiecePaths].sort(), ['pt_masterDB', 'pt_masters']); });

test('checkClothQuery: plain reasons', () => {
  assert.ok('q' in checkClothQuery(undefined));
  assert.ok('q' in checkClothQuery({ cut: 'Y', maker: 'READY', q: 'x', limit: 5 }));
  for (const bad of [[1], 'x', { cut: 'maybe' }, { maker: 'self' }, { offset: -1 }, { limit: 0 }, { limit: MAX_LIMIT + 1 }, { q: 'x'.repeat(201) }, { brand: 'b'.repeat(201) }])
    assert.ok('error' in checkClothQuery(bad), JSON.stringify(bad));
});

test('the cut: size plus two inches each way; a round; refused sizes say why', () => {
  assert.deepEqual(ptCutOf('60x90'), { w: 62, l: 92 });
  assert.deepEqual(ptCutOf('90'), { w: 92, l: 92, round: true });
  assert.deepEqual(ptCutOf('60.5 X 90'), { w: 62.5, l: 92 });
  assert.match(ptCutOf('')!.why!, /no size/); assert.match(ptCutOf('Queen')!.why!, /no measurement/); assert.match(ptCutOf('1x2x3')!.why!, /3 measurements/);
  assert.equal(ptLayOn({ w: 62, l: 92 }, 58, ''), null);
  assert.equal(ptLayOn({ w: 62, l: 92 }, 92, 'width')!.across, 1);
  assert.equal(ptLayOn({ w: 62, l: 92 }, 92, 'width')!.turned, false);
  assert.equal(ptLayOn({ w: 62, l: 92 }, 92, 'length')!.turned, true);
  assert.equal(ptLayOn({ w: 62, l: 92 }, 92, '')!.turned, true);               // least cloth wins
  assert.equal(ptLayOn({ w: 40, l: 40 }, 80, '')!.turned, false);              // a tie goes to the piece not turned
});

test('the rolls: the typed width, else the name; a roll with neither, or retired, is left out', () => {
  assert.deepEqual(fabricWidths(MASTERS), [{ fabric: 'Cotton 62', widthIn: 62 }, { fabric: 'Canvas', widthIn: 58 }, { fabric: 'Voil 92', widthIn: 92 }].sort((a, b) => a.widthIn - b.widthIn));
  assert.deepEqual(fabricWidths({}), []);
});

test('the plan for each SKU (hand-checked)', () => {
  const w = fabricWidths(MASTERS), rules = printRuleMap(MASTERS);
  const p = (k: keyof typeof MDB) => consPlan(mdbYnFix(MDB[k]), w, rules);
  const a = p('a');
  assert.deepEqual([a.fabric, a.widthIn, a.across, a.turned, a.waste, a.metres, a.fromRule, a.panels], ['Voil 92', 92, 1, true, 0, 1.575, true, 1]);
  assert.deepEqual([a.best!.fabric, a.best!.metres, a.best!.waste], ['Cotton 62', 2.337, 0]);
  const b = p('b'); assert.deepEqual([b.fabric, b.metres, b.cut], ['Voil 92', 2.337, { w: 92, l: 92, round: true }]);
  assert.match(p('c').why!, /no size/);
  const d = p('d'); assert.deepEqual([d.fabric, d.metres, d.fromRule, d.namedUnfit, d.named], ['Cotton 62', 2.337, false, false, '']);
  const e = p('e'); assert.deepEqual([e.fabric, e.metres, e.panels, e.named], ['Cotton 62', 4.674, 2, '']);   // the FIRST rule wins ('*' = whichever wastes least); two panels
  assert.match(consPlan({ size: '60x90' }, [], rules).why!, /no fabric has a width/);
  assert.match(consPlan({ size: '60x90' }, [{ fabric: 'Narrow 40', widthIn: 40 }], rules).why!, /nothing is wide enough: the cut is 62" × 92"/);
  const unfit = consPlan({ size: '60x90', fabric: 'Canvas' }, w, rules);
  assert.deepEqual([unfit.namedUnfit, unfit.fabric, unfit.fromRule, unfit.named], [true, 'Cotton 62', false, 'Canvas']);
});

test('cards, rows, paging (hand-checked)', () => {
  const a = buildClothPerPiece(REGS(), Q());
  assert.deepEqual(a.kpis, { skusShown: 5, workedOut: 4, cannotBeWorkedOut: 1, noFigureStored: 2, wouldChange: 4, atZeroWaste: 4, singleRectangleNoRule: 3, wouldChangeByOverQuarter: 1 });
  assert.deepEqual(a.rows.map(r => r.sku), ['A1', 'A2', 'A3', 'A4', 'A5']);
  const r1: any = a.rows[0], r3: any = a.rows[2], r4: any = a.rows[3];
  assert.equal(r1.metres, 1.575); assert.ok(Math.abs(r1.change - (1.575 - 1.6)) < 1e-9); assert.equal(r1.bigChange, false);
  assert.match(r3.why, /no size/); assert.equal(r3.metres, undefined);
  assert.equal(r4.stored, 5); assert.equal(r4.bigChange, true);
  assert.equal(a.marginIn, 2);
  const p = buildClothPerPiece(REGS(), Q({ offset: 3, limit: 1 }));
  assert.equal(p.total, 5); assert.deepEqual(p.rows.map(r => r.sku), ['A4']);
  assert.deepEqual(p.kpis, a.kpis);                       // the cards cover every filtered SKU, not just the page
});

test('filters: brand, article, cutting required (plain true/false), maker, search; cascading lists', () => {
  const rows = REGS().mdb;
  const ids = (f: Partial<ClothQuery>) => pmdbApply(rows, Q(f)).map(r => r.sku);
  assert.deepEqual(ids({ brand: ' cpc ' }), ['A1', 'A2', 'A5']);
  assert.deepEqual(ids({ cut: 'y' }), ['A1', 'A2']);                        // 'yes' text was read as true; A4/A5 do not say -> No
  assert.deepEqual(ids({ cut: 'n' }), ['A3', 'A4', 'A5']);
  assert.deepEqual(ids({ maker: 'ready' }), ['A4']); assert.deepEqual(ids({ maker: 'ridhi' }), ['A1', 'A2', 'A3', 'A5']);
  assert.deepEqual(ids({ q: 'acme' }), ['A4']);
  const a = buildClothPerPiece(REGS(), Q({ brand: 'SP' }));
  assert.deepEqual(a.options.brand, ['CPC', 'SP']); assert.deepEqual(a.options.art, ['Pillow', 'Quilt']);
  assert.equal(a.total, 2);
});

test('nothing in the registers, or junk, does not break it', () => {
  const none = buildClothPerPiece(clothRegisters({}), Q());
  assert.equal(none.total, 0); assert.deepEqual(none.rows, []);
  const junk = buildClothPerPiece(clothRegisters({ pt_masterDB: [null, 'x', { sku: 'Z', size: '10x10', consumption: 'abc' }], pt_masters: [1] }), Q());
  assert.equal(junk.total, 2); assert.equal(junk.kpis.cannotBeWorkedOut, 2);   // no roll has a width yet
});

/* ---- the page's own functions, run as they are written ---- */
const APP = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
const FILES = ['core/database-read.js', 'core/gates.js', 'core/look-alike-skus.js', 'masters/cloth-per-piece.js', 'masters/master-database.js', 'masters/master-database-edit.js',
  'masters/asin-from-amazon.js', 'vendors/orders/day-by-day.js', 'vendors/printing/printed-on-what.js'];
const havePage = FILES.every(f => existsSync(join(APP, f)));
const src = (f: string) => readFileSync(join(APP, f), 'utf8');
const line = (s: string, a: string) => { const i = s.indexOf(a); if (i < 0) throw new Error('page marker moved: ' + a); return s.slice(i, s.indexOf('\n', i)); };
const between = (s: string, a: string, b: string) => { const i = s.indexOf(a), j = s.indexOf(b, i + a.length); if (i < 0 || j < 0) throw new Error(`page markers moved: ${a} .. ${b}`); return s.slice(i, j); };
function fnSrc(s: string, head: string) {
  const i = s.indexOf(head); if (i < 0) throw new Error('page marker moved: ' + head);
  let depth = 0, k = s.indexOf('{', i);
  for (; k < s.length; k++) { if (s[k] === '{') depth++; else if (s[k] === '}' && --depth === 0) break; }
  return s.slice(i, k + 1);
}

function pageEngine(masters: any, mdbRaw: any[]) {
  const ctx: any = vm.createContext({ console });
  const run = (code: string) => vm.runInContext(code, ctx);
  run(between(src('core/database-read.js'), 'function ptList(raw)', '/** Fill a <select>'));
  run(line(src('core/gates.js'), 'const obUC ='));
  const am = src('masters/asin-from-amazon.js');
  ['const mdbYes =', 'const MDB_YN =', 'const mdbEmbNoCut ='].forEach(m => run(line(am, m)));
  run(fnSrc(am, 'function mdbYnFix'));
  run(fnSrc(src('masters/master-database-edit.js'), 'function mdbIsReady'));
  const fc = src('core/look-alike-skus.js');
  run(fnSrc(fc, 'function cutFabrics'));
  const dd = src('vendors/orders/day-by-day.js');
  run(fnSrc(dd, 'function voFabWidthM')); run(line(dd, 'let FABW_IX')); run(fnSrc(dd, 'function fabWidthMap')); run(line(dd, 'const fabWidthIn ='));
  const po = src('vendors/printing/printed-on-what.js');
  ['const ptPrintKey =', 'const ptPrintRules =', 'let PRULE_IX', 'const PRINT_BY_WIDTH ='].forEach(m => run(line(po, m)));
  run(fnSrc(po, 'function ptPrintRuleMap')); run(fnSrc(po, 'function ptPrintRuleOf'));
  const cp = src('masters/cloth-per-piece.js');
  run(between(cp, 'const PT_MARGIN_IN', '/** The panel.'));
  run(fnSrc(src('masters/master-database.js'), 'function pmdbApply'));
  ctx.__m = masters; ctx.__rows = mdbRaw;
  run('var PTG = { masters: __m }; var PT = { mdb: ptList(__rows).map(mdbYnFix) };');
  return {
    rows: () => run('PT.mdb') as any[],
    plans: () => JSON.parse(run('JSON.stringify(PT.mdb.map(r => ptConsPlan(r)))')),
    apply: (f: any) => { ctx.__f = JSON.stringify(f); return JSON.parse(run('JSON.stringify(pmdbApply(PT.mdb, JSON.parse(__f)).map(r => r.sku))')); },
    kpis: (f: any) => { ctx.__f = JSON.stringify(f); return JSON.parse(run(`(() => { const rows = pmdbApply(PT.mdb, JSON.parse(__f)).map(r => Object.assign({ row: r, stored: parseFloat(r.consumption) || 0 }, { plan: ptConsPlan(r) }))
      .sort((a, b) => String(a.row.sku || '').localeCompare(String(b.row.sku || '')));
      const done = rows.filter(x => !x.plan.why), blocked = rows.filter(x => x.plan.why);
      const changed = done.filter(x => Math.abs(x.plan.metres - x.stored) > 0.005);
      return JSON.stringify({ skus: rows.map(x => x.row.sku), shown: rows.length, done: done.length, blocked: blocked.length, blank: done.filter(x => !(x.stored > 0)).length, changed: changed.length,
        zero: done.filter(x => x.plan.waste < 0.005).length, noPanels: done.filter(x => x.plan.panels === 1 && !ptPrintRuleOf(x.row)).length,
        big: changed.filter(x => x.stored > 0 && Math.abs(x.plan.metres - x.stored) > 0.25 * x.stored).length }); })()`)); },
  };
}

function compare(masters: any, mdb: any[], f: ClothQuery, label: string) {
  const page = pageEngine(structuredClone(masters), structuredClone(mdb));
  const regs = clothRegisters({ pt_masterDB: structuredClone(mdb), pt_masters: structuredClone(masters) });
  const w = fabricWidths(regs.masters), rules = printRuleMap(regs.masters);
  assert.deepEqual(regs.mdb.map(r => consPlan(r, w, rules)).map(x => JSON.parse(JSON.stringify(x))), page.plans(), label + ' plans');
  assert.deepEqual(pmdbApply(regs.mdb, f).map(r => r.sku), page.apply(f), label + ' filter');
  const a = buildClothPerPiece(regs, { ...f, offset: 0, limit: MAX_LIMIT }), k = page.kpis(f);
  assert.deepEqual(a.rows.map(r => r.sku), k.skus, label + ' order');
  assert.deepEqual([a.kpis.skusShown, a.kpis.workedOut, a.kpis.cannotBeWorkedOut, a.kpis.noFigureStored, a.kpis.wouldChange, a.kpis.atZeroWaste, a.kpis.singleRectangleNoRule, a.kpis.wouldChangeByOverQuarter],
    [k.shown, k.done, k.blocked, k.blank, k.changed, k.zero, k.noPanels, k.big], label + ' kpis');
}

test('equals the page\'s ptConsPlan, pmdbApply and cards on a fixed fixture', { skip: !havePage && 'page source not beside the backend' }, () => {
  compare(MASTERS, Object.values(MDB), Q(), 'all');
  compare(MASTERS, Object.values(MDB), Q({ cut: 'y', brand: 'cpc' }), 'filtered');
  compare(MASTERS, Object.values(MDB), Q({ maker: 'ready' }), 'maker');
});

test('equals the page on many random fixtures', { skip: !havePage && 'page source not beside the backend' }, () => {
  let seed = 31337;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const fabNames = ['Voil 92', 'Cotton 62', 'Canvas', 'Sheeting 112', 'Poly 72 ', 'Cambric', 'Silk 44', ' voil 92'];
  const sizes = ['60x90', '90', '16 x 16', '90 X 96', '108x108', '', 'Queen', '1x2x3', '20.5x30', '30', '60X90 cm'];
  const arts = ['Quilt', 'Pillow', 'quilt', ''], subs = ['Std', 'Ruffle Quilt', 'ruffle quilt', 'Plain', 'Embroidery Quilt', ''];
  for (let round = 0; round < 40; round++) {
    const fabricType = Object.fromEntries(Array.from({ length: 1 + rnd(8) }, (_, i) => ['r' + i, { code: 'F' + rnd(5), desc: fabNames[rnd(fabNames.length)], widthIn: [92, '62', 0, undefined, 'x', 112][rnd(6)], active: [true, false, undefined][rnd(3)] }]));
    const printRule = Array.from({ length: rnd(5) }, () => ({ articleType: arts[rnd(arts.length)], subtype: subs[rnd(subs.length)], fabric: ['*', 'Voil 92', 'Canvas', '', undefined, 'Nope'][rnd(6)],
      lay: ['', 'width', 'length', undefined, 'sideways'][rnd(5)], panels: [1, 2, '3', 'x', 0, undefined, 25][rnd(7)] }));
    const masters = { fabricType, printRule: rnd(3) ? printRule : Object.fromEntries(printRule.map((r, i) => ['p' + i, r])) };
    const mdb = Array.from({ length: rnd(25) }, (_, i) => ({ sku: 'K' + (i < 3 ? 0 : i), brand: ['CPC', 'SP', 'cpc', ''][rnd(4)], articleType: arts[rnd(arts.length)], subtype: subs[rnd(subs.length)], color: ['Red', 'Blue'][rnd(2)],
      size: sizes[rnd(sizes.length)], fabric: fabNames[rnd(fabNames.length)], consumption: [1.2, '2.5', 0, 'x', undefined, 4.674][rnd(6)], cuttingRequired: [true, false, 'yes', 'no', undefined][rnd(5)],
      manufacturer: ['', 'Ridhi Home', 'Acme', undefined][rnd(4)] }));
    const f = Q({ brand: ['', '', 'cpc', 'SP'][rnd(4)], art: ['', '', 'Quilt'][rnd(3)], cut: ['', '', 'y', 'n'][rnd(4)] as any, maker: ['', '', 'ready', 'ridhi'][rnd(4)] as any, q: ['', '', 'k1', 'acme'][rnd(4)] });
    compare(masters, mdb, f, 'round ' + round);
  }
});

/* ---- the service ---- */
const cacheOf = (data: any, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};
const RAW = () => ({ pt_masterDB: structuredClone(MDB), pt_masters: structuredClone(MASTERS) });

test('service: answers, keeps the registers 30 s, never throws', async () => {
  let t = 1_000_000;
  const cache = cacheOf(RAW());
  const svc = new ClothPerPieceService({ cache, now: () => t });
  const a: any = await svc.query({});
  assert.equal(a.ok, true); assert.equal(a.total, 5); assert.equal(a.kpis.workedOut, 4);
  await svc.query({ brand: 'SP' });
  assert.equal(cache.calls, 1);
  t += 31_000; await svc.query({});
  assert.equal(cache.calls, 2);
  for (const bad of [7, [1], { cut: 'z' }, { limit: 0 }]) { const r: any = await svc.query(bad); assert.equal(r.ok, false); assert.equal(typeof r.error, 'string'); }
});

test('service: a failed or incomplete read is refused, never served from an older copy', async () => {
  let t = 1_000_000;
  const cache = cacheOf(RAW());
  const svc = new ClothPerPieceService({ cache, now: () => t });
  assert.equal(((await svc.query({})) as any).ok, true);
  cache.failed = ['pt_masters']; t += 31_000;
  const r: any = await svc.query({});
  assert.equal(r.ok, false); assert.match(r.error, /pt_masters/);
  const r2: any = await new ClothPerPieceService({ cache: cacheOf({}, { complete: false }), now: () => t }).query({});
  assert.equal(r2.ok, false); assert.match(r2.error, /incomplete/);
  cache.failed = []; t += 31_000;
  assert.equal(((await svc.query({})) as any).ok, true);
});
