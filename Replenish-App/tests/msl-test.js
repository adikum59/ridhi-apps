/* REPLENISHMENT — MSL (minimum stock level) + RANGE GAPS (Ravi, 12 Dec 2026).
 *   MSL: kept per SKU in repl/prodstatus.msl; two columns after Fulfillable; All · Below MSL · No MSL yet; typed in the table or
 *   uploaded from Excel (empty = no change, 0 = remove, unknown SKUs and non-numbers skipped, a SKU twice with two numbers skipped).
 *   Range gaps: colours selling in one shape with no SKU in another; Not made vs Not on Amazon from the master; Plan it / Not now.
 *   node tests/msl-test.js            (ends with the teeth: broken copies of the code must fail) */
const fs = require('fs'), path = require('path'), vm = require('vm');
const APP = path.join(__dirname, '..', 'src', 'app');
const MSL_SRC = fs.readFileSync(path.join(APP, 'replenishment', 'msl.js'), 'utf8');
const RG_SRC = fs.readFileSync(path.join(APP, 'replenishment', 'range-gaps.js'), 'utf8');

function suite(MSRC, GSRC, quiet) {
  let pass = 0, fail = 0;
  const ok = (name, cond, extra) => { if (cond) { pass++; if (!quiet) console.log('  PASS ' + name); } else { fail++; if (!quiet) console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); } };
  const P = async f => { try { await f(); } catch (e) { fail++; if (!quiet) console.log('  FAIL threw: ' + (e && e.stack || e)); } };

  function load(o = {}) {
    const els = {};
    const el = id => els[id] || (els[id] = (() => {
      const cls = new Set(), kids = [];
      return { id, innerHTML: '', textContent: '', value: o.vals && o.vals[id] || '', dataset: {}, children: kids, files: [],
        classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), contains: c => cls.has(c), add: c => cls.add(c), remove: c => cls.delete(c) },
        addEventListener: (ev, f) => { (el(id)._on = el(id)._on || {})[ev] = f; }, querySelectorAll: () => [], querySelector: () => null, click: () => {} };
    })());
    const saved = [], said = [], dialogs = [], dlgMsg = [];
    let renders = 0;
    const ctx = {
      console, Math, String, Number, Array, Object, Map, Set, Date, JSON, Promise, isFinite, Infinity,
      setInterval: () => 0, clearInterval: () => {},
      $: id => el(id),
      nf: n => Number(n).toLocaleString('en-US'),
      esc: s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
      ME: { projEdit: o.edit !== false, email: 'ravi@example.com' }, PROD_LOADED: o.loaded !== false,
      R_ALL_ROWS: o.all || [], R_RENDER: { rows: o.shown || [], defs: [] }, R_SORT: { k: 'avgSale', dir: -1 },
      REPL: o.repl || {}, BRAND_NAME: { SP: 'Ridhi', CPC: 'CPC' },
      db: {}, doc: (d, c, i) => c + '/' + i,
      fsSetDoc: async (ref, data, opts) => { if (o.saveFails && saved.length >= (o.saveFails - 1)) throw new Error('offline'); saved.push({ ref, data, opts }); },
      rMsg: (t, bad) => said.push({ t, bad }), renderRepl: () => { renders++; },
      ptOpenDialog: c => dialogs.push(c), ptDlgMsg: (t, bad) => dlgMsg.push({ t, bad }),
      recipeXlsx: rows => rows, pkReadXlsx: async () => [], parseCsv: () => [],
      skuOutOfScope: r => !!r.hidden, replMaster: () => o.master || null, replMasterLoad: async () => {},
      document: { createElement: () => ({ click: () => {} }) }, URL: { createObjectURL: () => '', revokeObjectURL: () => {} }, Blob: function () {},
    };
    vm.createContext(ctx);
    vm.runInContext(MSRC + '\n' + GSRC + '\n;this.__ = { mslTake, mslOf, mslGap, mslDefs, mslCell, mslGapCell, mslSeg, mslPlan, mslPlanHtml, mslSavePlan, mslSaveOne, mslXlRows, mslKnown, '
      + 'mslStep, rgTake, rgBuild, rgKey, rgListHtml, rgGridHtml, rgDecide, rgMasterBrand, RG, RG_GROUPS, setR: v => { R_MSL = v; }, getR: () => R_MSL };', ctx);
    return Object.assign(ctx.__, { ctx, els, el, saved, said, dialogs, dlgMsg, renders: () => renders });
  }
  const row = (sku, ful, extra) => Object.assign({ sku, fulfillable: ful, avgSale: 10, brand: 'SP' }, extra);

  return (async () => {
    if (!quiet) console.log('— MSL kept per SKU');
    await P(async () => {
      const A = load();
      A.mslTake({ msl: { ' cpctb005 ': 1000, RCNE508: '500', X0: 0, XN: null, XB: 'abc', XM: -4 } });
      ok('read: upper case, numbers kept, 0 / null / text / negative dropped', JSON.stringify(A.ctx.MSL) === '{"CPCTB005":1000,"RCNE508":500}', JSON.stringify(A.ctx.MSL));
      ok('a row reads its MSL by SKU in any case', A.mslOf({ sku: 'cpcTB005' }) === 1000 && A.mslOf({ sku: 'none' }) === 0);
      ok('gap = fulfillable − MSL; null without an MSL', A.mslGap(row('CPCTB005', 646)) === -354 && A.mslGap(row('RCNE508', 900)) === 400 && A.mslGap(row('ZZ', 5)) === null);
      const [m, g] = A.mslDefs();
      ok('two columns: MSL (totalled) and Fulfillable vs MSL (not totalled)', m.k === 'msl' && !m.noTotal && g.k === 'mslGap' && g.noTotal === 1);
      ok('below: "354 below MSL" in red', /msl-low">354 below MSL/.test(A.mslGapCell(row('CPCTB005', 646))));
      ok('above: "OK · 400 above"; exactly at it: "OK · at MSL"; none: —', /OK · 400 above/.test(A.mslGapCell(row('RCNE508', 900))) && /OK · at MSL/.test(A.mslGapCell(row('RCNE508', 500))) && /—/.test(A.mslGapCell(row('ZZ', 1))));
      A.ctx.R_SORT.dir = -1; const d1 = g.sortv(row('ZZ', 1)); A.ctx.R_SORT.dir = 1; const d2 = g.sortv(row('ZZ', 1));
      ok('no MSL sorts last both ways', d1 < -1e12 && d2 > 1e12);
      ok('the export carries the gap, blank without an MSL', g.map(row('CPCTB005', 646)) === -354 && g.map(row('ZZ', 1)) === '');
      ok('editor: a box with the value, and "≈ 100 days of sale" (MSL ÷ Avg/day)', /class="mslin"[^>]*value="1000"/.test(A.mslCell(row('CPCTB005', 646))) && /≈ 100 days of sale/.test(A.mslCell(row('CPCTB005', 646))));
    });
    await P(async () => {
      const A = load({ edit: false }); A.mslTake({ msl: { A1: 50 } });
      const c = A.mslCell(row('A1', 0));
      ok('no right: the number, no box', !/<input/.test(c) && /^50/.test(c));
      const B = load({ loaded: false });
      ok('saved MSLs still loading: "…", no box to type into', /…/.test(B.mslCell(row('A1', 0))) && !/<input/.test(B.mslCell(row('A1', 0))));
    });

    if (!quiet) console.log('— All · Below MSL · No MSL yet');
    await P(async () => {
      const all = [row('A', 5), row('B', 50), row('C', 0), row('D', 9)];
      const A = load({ all });
      A.mslTake({ msl: { A: 10, B: 20, D: 9 } });
      const btns = ['', 'below', 'none'].map(k => ({ dataset: { msl: k }, textContent: '', classList: { toggle() {} } }));
      A.el('rMslSeg').querySelectorAll = () => btns;
      const out = A.mslSeg(all);
      ok('counts over every SKU: All · 4, Below MSL · 1, No MSL yet · 1', btns[0].textContent === 'All · 4' && btns[1].textContent === 'Below MSL · 1' && btns[2].textContent === 'No MSL yet · 1', btns.map(b => b.textContent).join(' | '));
      ok('nothing picked: every row stays', out.length === 4);
      A.setR('below'); ok('Below MSL: only the SKU under its minimum', A.mslSeg(all).map(r => r.sku).join() === 'A');
      A.setR('none'); ok('No MSL yet: only the SKU without one', A.mslSeg(all).map(r => r.sku).join() === 'C');
      ok('the note says how many have an MSL', /3 SKU\(s\) have an MSL/.test(A.el('rMslNote').textContent));
      ok('the upload button shows for an editor', !A.el('rMslIn').classList.contains('hide'));
      const B = load({ all, edit: false }); B.mslSeg(all);
      ok('…and hides for everybody else', B.el('rMslIn').classList.contains('hide'));
    });

    if (!quiet) console.log('— typing one in the table');
    await P(async () => {
      const A = load(); A.mslTake({ msl: { A: 10 } });
      const inp = { dataset: { sku: 'a' }, value: '12x', closest: () => null };
      await A.mslSaveOne(inp);
      ok('not a whole number: refused, the box goes back, nothing saved', A.saved.length === 0 && inp.value === 10 && A.said.some(s => s.bad && /whole units/.test(s.t)));
      inp.value = '1,500'; await A.mslSaveOne(inp);
      ok('"1,500" saves 1500 under the upper-case SKU', A.saved.length === 1 && JSON.stringify(A.saved[0].data) === '{"msl":{"A":1500}}' && A.saved[0].opts.merge === true && A.saved[0].ref === 'repl/prodstatus' && A.ctx.MSL.A === 1500);
      inp.value = ''; await A.mslSaveOne(inp);
      ok('an empty box removes it (saved as null)', A.saved.length === 2 && A.saved[1].data.msl.A === null && !('A' in A.ctx.MSL));
      inp.value = ''; await A.mslSaveOne(inp);
      ok('no change: nothing saved', A.saved.length === 2);
      const B = load({ saveFails: 1 }); B.mslTake({ msl: { A: 10 } });
      await B.mslSaveOne({ dataset: { sku: 'A' }, value: '30', closest: () => null });
      ok('a save that fails puts the old MSL back and says so', B.ctx.MSL.A === 10 && B.said.some(s => s.bad && /Could not save the MSL/.test(s.t)));
      const E = load(); let free = [];
      E.ctx.fsSetDoc = () => new Promise(res => free.push(res));
      const p1 = E.mslSaveOne({ dataset: { sku: 'A' }, value: '300', closest: () => null }), p2 = E.mslSaveOne({ dataset: { sku: 'B' }, value: '40', closest: () => null });
      free[1](); await p2; free[0](); await p1;
      ok('two typed fast, saved out of order: the message names the last one typed', E.said.length === 1 && /MSL of B saved: 40/.test(E.said[0].t), JSON.stringify(E.said));
      const C = load({ edit: false }); C.mslTake({ msl: { A: 10 } });
      await C.mslSaveOne({ dataset: { sku: 'A' }, value: '30', closest: () => null });
      ok('no right: nothing saved', C.saved.length === 0 && C.ctx.MSL.A === 10);
      const D = load(), went = [];
      const boxes = ['A', 'B', 'C'].map(s => ({ s, focus() { went.push('focus ' + s); }, select() {}, blur() { went.push('blur ' + s); } }));
      D.el('rTable').querySelectorAll = () => boxes;
      D.mslStep(boxes[0], 1); D.mslStep(boxes[2], -1); D.mslStep(boxes[2], 1);
      ok('Enter / Tab go to the next SKU\'s box, Shift+Tab back; the last one just lets go', went.join() === 'focus B,focus B,blur C', went.join());
    });

    if (!quiet) console.log('— Excel out and in');
    await P(async () => {
      const A = load(); A.mslTake({ msl: { A: 10 } });
      const x = A.mslXlRows([row('A', 5, { color: 'Jade', size: '60x84', subcat: 'Rectangular Tablecloth', last90: 90, avgSale: 1.234 }), row('B', 0, { brand: 'CPC' })]);
      ok('download: header with SKU and MSL, the MSL filled or blank, brand by name', x[0][0] === 'SKU' && x[0][9] === 'MSL' && x[1][9] === 10 && x[2][9] === '' && x[2][1] === 'CPC' && x[1][8] === 1.23);
      const known = new Set(['A', 'B', 'C', 'D', 'E']);
      A.mslTake({ msl: { A: 10, B: 20, E: 5 } });
      const sheet = [['Fill the MSL column'], ['SKU', 'Brand', 'MSL'], ['a', '', '10'], ['B', '', '25'], ['C', '', '1,000'], ['D', '', ''], ['E', '', '0'],
        ['ZZ', '', '4'], ['C2', '', ''], ['B', '', '25'], ['A', '', '2.5'], ['C', '', '7'], ['', '', '9'], ['F', '', '0']];
      sheet.forEach((r, i) => { r.r = i + 1; });
      A.ctx.MSL; known.add('F');
      const p = A.mslPlan(sheet, known);
      const k = s => (p.items.find(it => it.sku === s && it.line === Number(s.split('@')[1] || 0)) || p.items.find(it => it.sku === s) || {}).kind;
      ok('the header is found under a title line', !p.err);
      ok('same number as now: unchanged', p.items.find(it => it.sku === 'A' && it.line === 3).kind === 'same');
      ok('a different number: changed (20 → 25)', k('B') === 'change' && p.patch.B === 25);
      ok('an empty MSL cell: left as it is (not in the list)', !p.items.some(it => it.sku === 'D'));
      ok('0 on a SKU that has one: removed (saved as null)', k('E') === 'remove' && p.patch.E === null && 'E' in p.patch);
      ok('0 on a SKU without one: nothing to do', k('F') === 'same' && !('F' in p.patch));
      ok('unknown SKU: skipped, with the reason', k('ZZ') === 'skip' && /No such SKU/.test(p.items.find(it => it.sku === 'ZZ').why));
      ok('2.5: skipped (whole units only)', p.items.some(it => it.sku === 'A' && it.kind === 'skip' && /whole number/.test(it.why)));
      ok('the same number twice: counted once', p.items.filter(it => it.sku === 'B').length === 1);
      ok('one SKU with two numbers (1,000 and 7): both lines skipped, neither saved', p.items.filter(it => it.sku === 'C').every(it => it.kind === 'skip') && !('C' in p.patch));
      ok('line numbers are Excel\'s own', p.items.find(it => it.sku === 'ZZ').line === 8);
      ok('the counts add up', JSON.stringify(p.n) === JSON.stringify({ new: 0, change: 1, remove: 1, same: 2, skip: 4 }), JSON.stringify(p.n));
      ok('no SKU / MSL header: told to use the download', /SKU.*MSL/.test(A.mslPlan([['Item', 'Qty'], ['A', '1']], known).err || ''));
      ok('"Minimum stock" is read as the MSL column', !A.mslPlan([['SKU', 'Minimum stock'], ['A', '3']], known).err);
      const h = A.mslPlanHtml(p);
      ok('the check lists skips first, with their reason', h.indexOf('Skipped') < h.indexOf('Changed') && /No such SKU/.test(h));
    });
    await P(async () => {
      const A = load();
      const big = {}; for (let i = 0; i < 950; i++) big['S' + i] = i + 1;
      const err = await A.mslSavePlan({ patch: big });
      ok('a big upload saves in parts of 400 (3 saves), and the table redraws', !err && A.saved.length === 3 && Object.keys(A.saved[0].data.msl).length === 400 && A.ctx.MSL.S949 === 950 && A.renders() === 1);
      const B = load({ saveFails: 2 }); B.mslTake({ msl: {} });
      const e2 = await B.mslSavePlan({ patch: big });
      ok('a part that fails: says how many were saved, keeps only those', /Saved 400 of 950/.test(e2) && B.ctx.MSL.S0 === 1 && !B.ctx.MSL.S949);
      const C = load({ edit: false });
      ok('no right: refused before anything is saved', /right/.test(await C.mslSavePlan({ patch: big })) && C.saved.length === 0);
    });

    if (!quiet) console.log('— Range gaps');
    await P(async () => {
      const R = (sku, color, subcat, l90, extra) => Object.assign({ sku, color, subcat, last90: l90, l90amt: l90 * 10, size: '60x84' }, extra);
      const repl = { CPC: { rows: [
        R('C1', 'Jade Green', 'Rectangular Tablecloth', 300), R('C2', 'Jade green ', 'Rectangular Tablecloth', 158, { size: '60x102' }),
        R('C3', 'Jade Green', 'Square Tablecloth', 310), R('C4', 'Ocean Vine', 'Rectangular Tablecloth', 209), R('C5', 'Ocean Vine', 'Round Tablecloth', 5),
        R('C6', 'Tiny', 'Rectangular Tablecloth', 10), R('C7', 'Jade Green', 'Ruffle Pillow Cover', 99), R('C8', 'Hidden', 'Rectangular Tablecloth', 500, { hidden: true }),
        R('C9', 'Any', 'Round Tablecloth', 803, { size: '90 Round' }), R('C10', 'Any2', 'Round Tablecloth', 702, { size: '60 Round' }), R('C11', 'Any3', 'Round Tablecloth', 100, { size: '90 Round' }),
      ] }, SP: { rows: [R('S1', 'Jade Green', 'Round Tablecloth', 50)] } };
      const master = [{ sku: 'CPCRT-JG', brand: 'CPC', color: 'jade green', subtype: 'Table Runner' }, { sku: 'TC-CUST-1', brand: 'CPC', color: 'Ocean Vine', subtype: 'Square Tablecloth', isCustom: 'Yes' },
        { sku: 'TC-CUST-2', brand: 'CPC', color: 'Ocean Vine', subtype: 'Table Runner' }];
      const A = load({ repl, master });
      const tc = A.RG_GROUPS.find(g => g.key === 'tc');
      const B = A.rgBuild(tc, 'CPC', 20);
      const jade = B.colours.find(x => x.cn === 'jade green');
      ok('colours join across case and spaces (Jade Green + "Jade green ")', jade && jade.cells[0].units === 458 && jade.cells[0].skus === 2);
      ok('only the group\'s shapes count (a pillow cover is not a tablecloth)', jade.units === 768);
      ok('a hidden SKU is left out, as in the table', !B.colours.some(x => x.cn === 'hidden'));
      ok('the other brand is not mixed in (Ridhi Jade Green Round)', jade.cells[1].skus === 0);
      const gj = B.gaps.filter(g => g.cn === 'jade green').map(g => g.label + ':' + g.state).join();
      ok('Jade Green: no Round (not made), no Runner (in master, not on Amazon)', gj === 'Round:none,Runner:nolist', gj);
      ok('a colour that already has the shape is no gap (Ocean Vine has a Round)', !B.gaps.some(g => g.cn === 'ocean vine' && g.label === 'Round'));
      ok('a custom master SKU does not count as made (Ocean Vine Square = not made)', (B.gaps.find(g => g.cn === 'ocean vine' && g.label === 'Square') || {}).state === 'none');
      ok('…nor a -CUST- SKU without the custom flag (Ocean Vine Runner = not made)', (B.gaps.find(g => g.cn === 'ocean vine' && g.label === 'Runner') || {}).state === 'none');
      ok('under the pcs floor: no gap (Tiny sells 10)', !B.gaps.some(g => g.cn === 'tiny'));
      ok('what the colour does sell, biggest first', jade.gaps[0].sells.map(s => s.label + ' ' + s.units).join() === 'Rectangular 458,Square 310');
      const sz = B.sizeList('CPC', 1).map(s => s.size + ' ' + s.units + '/' + s.skus).join();
      ok('the best-selling Round sizes, for the plan', sz.startsWith('90 Round 903/2,60 Round 702/1'), sz);
      ok('the decision key is safe to save', A.rgKey('CPC', 'black/white.', 'Café & Kitchen Curtains') === 'CPC|black_white_|caf_ & kitchen curtains');
      const C = A.rgBuild(tc, 'CPC', 20, null);
      A.ctx.replMaster = () => null; A.RG.mset = null; A.RG.msrc = null;
      const D = A.rgBuild(tc, 'CPC', 20);
      ok('master not loaded: the gap is still shown, marked as not yet known', D.gaps.length === C.gaps.length && D.gaps.every(g => g.state === 'unknown'));
      ok('ALL brands: Ridhi Jade Green is its own row', A.rgBuild(tc, 'ALL', 20).colours.some(x => x.brand === 'SP' && x.cn === 'jade green'));
      ok('master brand: Ridhi = SP, CPC = CPC, blank = by SKU', A.rgMasterBrand({ brand: 'Ridhi' }) === 'SP' && A.rgMasterBrand({ brand: 'CPC' }) === 'CPC' && A.rgMasterBrand({ brand: '', sku: 'CPCX' }) === 'CPC' && A.rgMasterBrand({ brand: 'WC' }) === '');
    });
    await P(async () => {
      const R = (sku, color, subcat, l90) => ({ sku, color, subcat, last90: l90, l90amt: l90, size: 'S' });
      const repl = { CPC: { rows: [R('A', 'Red', 'Rectangular Tablecloth', 100), R('B', 'Blue', 'Rectangular Tablecloth', 90), R('C', 'Green', 'Rectangular Tablecloth', 80)] } };
      const A = load({ repl, master: [{ sku: 'X', brand: 'CPC', color: 'Other', subtype: 'Round Tablecloth' }] });
      A.rgTake({ gapPlan: { 'CPC|red|round tablecloth': { st: 'plan', by: 'ravi@x', at: '2026-12-12T10:00:00Z', note: 'make 90 round' }, 'CPC|blue|round tablecloth': { st: 'no' }, junk: { st: 'maybe' }, gone: null } });
      ok('decisions read: plan / no kept, anything else dropped', Object.keys(A.ctx.GAP_PLAN).sort().join() === 'CPC|blue|round tablecloth,CPC|red|round tablecloth');
      A.RG.group = 'tc'; A.RG.brand = 'CPC'; A.RG.min = 20; A.RG.miss = '1'; A.RG.ltab = 'open';
      const B = A.rgBuild(A.RG_GROUPS[0], 'CPC', 20);
      let h = A.rgListHtml(B);
      ok('Missing: Round — open 1 (Green), planned 1 (Red), not now 1 (Blue)', /Open · 1/.test(h) && /Planned · 1/.test(h) && /Not now · 1/.test(h) && /Green/.test(h) && !/>Red</.test(h), h.slice(0, 300));
      A.RG.ltab = 'plan'; h = A.rgListHtml(B);
      ok('the planned tab says who, when and the note, and offers Back to open', /Planned by ravi · 2026-12-12 — make 90 round/.test(h) && /data-rgopen=/.test(h));
      A.RG.ltab = 'open'; A.RG.planning = 'CPC|green|round tablecloth'; h = A.rgListHtml(B);
      ok('Plan it opens the form with the sizes and a note box', /Plan CPC · Green · Round Tablecloth/.test(h) && /id="rgNote"/.test(h));
      const g = A.rgGridHtml(B);
      ok('grid: amber "Not made" cells, a decided one marked, Plan on the open one only', /rg-gap"[^>]*><b>Not made<\/b><button[^>]*data-rgplan="CPC\|green\|round tablecloth"/.test(g) && /rg-done[^>]*><b>Not made<\/b><small>Planned<\/small><\/td>/.test(g));
      A.el('rgOut');
      await A.rgDecide('CPC|green|round tablecloth', 'plan', ' sizes 60 and 90 ');
      const s = A.saved[0];
      ok('Plan it saves into repl/prodstatus.gapPlan with who, what and the note', s && s.ref === 'repl/prodstatus' && s.opts.merge && s.data.gapPlan['CPC|green|round tablecloth'].st === 'plan'
        && s.data.gapPlan['CPC|green|round tablecloth'].note === 'sizes 60 and 90' && s.data.gapPlan['CPC|green|round tablecloth'].colour === 'Green' && s.data.gapPlan['CPC|green|round tablecloth'].by === 'ravi@example.com', JSON.stringify(s));
      await A.rgDecide('CPC|red|round tablecloth', '', '');
      ok('Back to open saves null and the gap is open again', A.saved[1].data.gapPlan['CPC|red|round tablecloth'] === null && !A.ctx.GAP_PLAN['CPC|red|round tablecloth']);
      const F = load({ repl, master: [], saveFails: 1 }); F.rgTake({ gapPlan: {} }); F.el('rgOut');
      await F.rgDecide('CPC|green|round tablecloth', 'no', '');
      ok('a save that fails takes the decision back and says so', !F.ctx.GAP_PLAN['CPC|green|round tablecloth'] && F.dlgMsg.some(m => m.bad && /Not saved/.test(m.t)));
      const N = load({ repl, master: [], edit: false }); N.el('rgOut');
      await N.rgDecide('CPC|green|round tablecloth', 'plan', '');
      ok('no right: nothing saved, and no Plan it buttons drawn', N.saved.length === 0 && !/data-rgplan|data-rgno/.test(N.rgListHtml(N.rgBuild(N.RG_GROUPS[0], 'CPC', 20))));
    });
    return { pass, fail };
  })();
}

(async () => {
  const { pass, fail } = await suite(MSL_SRC, RG_SRC, false);
  console.log(`\n${pass} passed, ${fail} failed`);
  /* TEETH: each broken copy must fail at least one check above. */
  const breaks = [
    ['msl', 'if (n > 0) out[mslKey(k)] = Math.round(n);', 'out[mslKey(k)] = Math.round(n);'],
    ['msl', "return m ? (Number(r && r.fulfillable) || 0) - m : null;", "return m ? m - (Number(r && r.fulfillable) || 0) : null;"],
    ['msl', "if (g < 0) return `<span class=\"msl-low\">", "if (g > 0) return `<span class=\"msl-low\">"],
    ['msl', "(R_SORT.dir < 0 ? -1e15 : 1e15)", "0"],
    ['msl', "if (!mslCan()) return (m ? nf(m) : '<span class=\"muted\">—</span>') + days;", ''],
    ['msl', "if (R_MSL === 'below') return rows.filter(r => { const g = mslGap(r); return g != null && g < 0; });", "if (R_MSL === 'below') return rows;"],
    ['msl', "if (R_MSL === 'none') return rows.filter(r => !mslOf(r));", ''],
    ['msl', "if (raw !== '' && !/^\\d+$/.test(raw)) {", 'if (false) {'],
    ['msl', "{ msl: { [k]: n > 0 ? n : null } }", "{ msl: { [k]: n } }"],
    ['msl', "if (was) MSL[k] = was; else delete MSL[k];\r\n    renderRepl();", "renderRepl();"],
    ['msl', "if (!sku || raw === '') return;", "if (!sku) return;"],
    ['msl', "if (!known.has(sku)) { it.kind = 'skip'; it.why = 'No such SKU in Replenishment'; }", "if (false) {}"],
    ['msl', "!/^\\d+(\\.0+)?$/.test(raw)", "!isFinite(n)"],
    ['msl', "if (prev && prev.now === it.now) return;", ''],
    ['msl', "next = boxes[i + by];", "next = boxes[i + 1];"],
    ['msl', "if (seq === MSL_SEQ) rMsg(", "rMsg("],
    ['msl', "if (!next) { inp.blur(); return; }", "if (!next) return;"],
    ['msl', "prev.kind = 'skip'; prev.why = why; ", ''],
    ['msl', "else if (it.kind === 'remove') patch[it.sku] = null;", ''],
    ['msl', "i += MSL_CHUNK", "i += 100000"],
    ['msl', "if (!mslCan()) return 'MSL needs", "if (false) return 'MSL needs"],
    ['msl', "for (let i = 0; i < Math.min(rows.length, 15) && h < 0; i++) {", "for (let i = 0; i < 1 && h < 0; i++) {"],
    ['rg', "const cn = rgNorm(r.color); if (!cn) return;", "const cn = String(r.color); if (!cn) return;"],
    ['rg', "if (typeof skuOutOfScope === 'function' && skuOutOfScope(r)) return;", ''],
    ['rg', "if (other < min) return;", ''],
    ['rg', "master.has(x.brand + '|' + x.cn + '|' + rgNorm(sub)) ? 'nolist' : 'none'", "'none'"],
    ['rg', "|| /-CUST-/i.test(m.sku)) return;", ") return;"],
    ['rg', ".filter(b => brand === 'ALL' || b === brand)", ".filter(b => true)"],
    ['rg', "if (v && (v.st === 'plan' || v.st === 'no')) out[k] = v;", 'if (v) out[k] = v;'],
    ['rg', "if (val) GAP_PLAN[key] = val; else delete GAP_PLAN[key];", 'if (val) GAP_PLAN[key] = val;'],
    ['rg', "if (was) GAP_PLAN[key] = was; else delete GAP_PLAN[key];\r\n    rgDraw();", 'rgDraw();'],
    ['rg', "note: String(note || '').trim().slice(0, 300)", "note: String(note || '')"],
    ['rg', ".map(x => String(x).replace(/[^a-z0-9 &|_-]/gi, '_'))", ''],
    ['rg', "const can = typeof mslCan === 'function' && mslCan();", 'const can = true;'],
  ];
  let caught = 0, missing = 0;
  for (const [which, from, to] of breaks) {
    const src = which === 'msl' ? MSL_SRC : RG_SRC;
    if (!src.includes(from)) { missing++; console.log('  TEETH anchor missing: ' + from.slice(0, 70)); continue; }
    const r = await suite(which === 'msl' ? src.replace(from, to) : MSL_SRC, which === 'rg' ? src.replace(from, to) : RG_SRC, true);
    if (r.fail > 0) caught++; else console.log('  TEETH not caught: ' + which + ' · ' + from.slice(0, 80));
  }
  console.log(`teeth: ${caught} of ${breaks.length} broken copies caught${missing ? ` (${missing} anchors missing)` : ''}`);
  if (fail || caught !== breaks.length) process.exitCode = 1;
})();
