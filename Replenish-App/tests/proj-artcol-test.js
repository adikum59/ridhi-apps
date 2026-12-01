/* ARTICLE × COLOUR SEASON (Ravi, 30 Nov) — the Proj view 'a'.   node tests/proj-artcol-test.js
 * The AC_* helpers and replForecast are cut out of src/app/core/multi-select-filter.js and run on made-up rows. What must hold: square and
 * rectangular tablecloth are one family; the month factor = family index × the colour's lift over the brand; the twelve factors average ×1;
 * the base is today's Avg/day with the last three months' season taken out; a new SKU leans 30% on its family + colour; a stopped SKU is 0;
 * the select has the view and it hides the typed numbers. */
const fs = require('fs'), path = require('path');
const rd = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const MS = rd('src/app/core/multi-select-filter.js'), RP = rd('src/app/replenishment/replenishment.js'), IX = rd('src/index.html'), RT = rd('src/app/replenishment/revenue-target.js');
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' - ' + d : '')); } };
const cut = (src, name) => { const i = src.indexOf('function ' + name + '('); if (i < 0) throw new Error(name + ' not found'); return src.slice(i, src.indexOf('\n}', i) + 2); };
const line = (src, head) => { const i = src.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return src.slice(i, src.indexOf('\n', i)) + '\n'; };
const AC_SRC = MS.slice(MS.indexOf('const AC_SHRINK'), MS.indexOf('/* the hover line of a calculated Proj cell */'));
const CODE = [line(MS, 'const FC_SEASON_MIN ='), cut(MS, 'projOvrOf'), cut(MS, 'fcSeasonBase'), cut(MS, 'fcSeasonOf'), AC_SRC, cut(MS, 'replForecast'),
  line(RP, 'const fcViewSet ='), line(RP, 'const fcViewOf =')].join('\n');

/* Made-up brand SP, every row selling all year. Tablecloths sell 2× in June; the colour "blue" sells 1.5× in January; the rest is flat. */
const flat = n => new Array(12).fill(n);
const withM = (arr, m, x) => arr.map((v, i) => (i === m ? v * x : v));
const SP = [
  { sku: 'TSQ-BLUE', subcat: 'Square Tablecloth', color: 'Blue', avgSale: 10, lym: withM(withM(flat(300), 5, 2), 0, 1.5) },
  { sku: 'TRC-RED', subcat: 'Rectangle Tablecloth', color: 'Red', avgSale: 10, lym: withM(flat(300), 5, 2) },
  { sku: 'PC-RED', subcat: 'Ruffle Pillow Cover', color: 'Red', avgSale: 10, lym: flat(300) },
  { sku: 'PC2-BLUE', subcat: 'Piping Pillow Cover', color: 'Blue', avgSale: 10, lym: withM(flat(300), 0, 1.5) },
  { sku: 'NEW-BLUE', subcat: 'Square Tablecloth', color: 'Blue', avgSale: 2, lym: flat(0) },
  { sku: 'GONE', subcat: 'Square Tablecloth', color: 'Blue', avgSale: 10, lym: flat(300), stopped: true }];
const REPL = { SP: { rows: SP }, CPC: { rows: [] } };
const plan = [0, 5, 6].map(m => ({ key: '2027-' + String(m + 1).padStart(2, '0'), y: 2027, m, days: new Date(2027, m + 1, 0).getDate(), dim: new Date(2027, m + 1, 0).getDate(), label: 'M' + m, recCol: '' }));
const run = new Function('REPL', 'isStopped', 'plan', 'nf', 'mdbOf', 'Date0',
  'var FC_SEASON = true, FC_HAND = true, FC_ARTCOL = false, PROJ_OVR = {}; const awdArrivalIdx = () => -1;\n' + CODE +
  '\nfcViewSet("a");\nconst out = {}; REPL.SP.rows.forEach(r => { out[r.sku] = replForecast(r, plan); });' +
  '\nconst ix = acIndex(); return { out, view: fcViewOf(), hand: FC_HAND, artcol: FC_ARTCOL, fam: REPL.SP.rows.map(acFamily), comb: acCombOf(ix, "SP", "Tablecloth", "blue"), combRed: acCombOf(ix, "SP", "Pillow Cover", "red") };');
/* "today" is November: the last three months are Sep–Nov, all ×1 seasons in this data except none, so the base is the Avg/day itself */
const RealDate = Date;
global.Date = class extends RealDate { constructor(...a) { if (!a.length) super(2026, 10, 27); else super(...a); } };
const res = run(REPL, r => !!r.stopped, plan, v => String(v), () => null);
global.Date = RealDate;

ok('the view "a" is article × colour, and it hides the typed numbers', res.view === 'a' && res.artcol === true && res.hand === false);
ok('square and rectangular tablecloth are one family, ruffle and piping pillow cover another', res.fam[0] === 'Tablecloth' && res.fam[1] === 'Tablecloth' && res.fam[2] === 'Pillow Cover' && res.fam[3] === 'Pillow Cover', res.fam.join());
const avg = f => f.reduce((t, x, m) => t + x * new Date(2025, m + 1, 0).getDate(), 0) / 365;
ok('the twelve month factors average ×1 over the year', Math.abs(avg(res.comb.f) - 1) < 0.02 && Math.abs(avg(res.combRed.f) - 1) < 0.02, avg(res.comb.f) + ' / ' + avg(res.combRed.f));
ok('June is the tablecloth month: its article index is the highest', res.comb.art[5] === Math.max(...res.comb.art) && res.comb.art[5] > 1.3, res.comb.art.map(x => x.toFixed(2)).join(' '));
ok('January is the blue month: blue lifts over the brand in January and not in June', res.comb.col[0] > 1.1 && Math.abs(res.comb.col[5] - 1) < 0.15, res.comb.col.map(x => x.toFixed(2)).join(' '));
ok('a red pillow cover has neither: its factors stay near ×1 for January and June', Math.abs(res.combRed.f[0] - 1) < 0.2 && Math.abs(res.combRed.f[5] - 1) < 0.2, res.combRed.f.map(x => x.toFixed(2)).join(' '));
const sq = res.out['TSQ-BLUE'];
ok('Proj = base a day × days × the month factor, and the hover says how', sq[1].ac && sq[1].proj === Math.round(sq[1].ac.perDay * 30 * res.comb.f[5]) && /article Tablecloth/.test(sq[1].ac.fam ? 'article ' + sq[1].ac.fam : ''), JSON.stringify(sq[1].ac));
ok('the June Proj of a blue tablecloth is above its July Proj (the tablecloth season)', sq[1].proj > sq[2].proj, sq.map(x => x.proj).join(' '));
const nw = res.out['NEW-BLUE'];
ok('a new SKU leans 30% on the median of its family + colour', nw[0].ac && /new: 70%/.test(nw[0].ac.how) && nw[0].ac.perDay > 2, JSON.stringify(nw[0].ac));
ok('a stopped SKU gets no projection', res.out.GONE.every(x => x.proj === 0));
ok('the select offers the view', IX.includes('<option value="a">Proj: article × colour season (hand-typed hidden)</option>'));
ok('the forecast cache is rebuilt when the view changes to or from "a"', /FC_ARTCOL \? 'a' : ''/.test(RT));
ok('it is the default: every browser moves to it once (repl_season_ac), then its own pick is kept', RP.includes("localStorage.getItem('repl_season_ac') !== '1'") && RP.includes("localStorage.setItem('repl_season', 'a')"));
/* 1 Dec (Ravi: "projection bahut jyada h"): on 1 Dec the base month is NOVEMBER — Avg/day ÷ November's factor — never an average that counts December */
global.Date = class extends RealDate { constructor(...a) { if (!a.length) super(2026, 11, 1); else super(...a); } };
const resD = run(REPL, r => !!r.stopped, plan, v => String(v), () => null);
global.Date = RealDate;
const sqD = resD.out['TSQ-BLUE'][0].ac, fNov = resD.comb.f[10];
ok('on 1 Dec the base is Avg/day ÷ the November factor (the month the Avg/day was sold in)', Math.abs(sqD.perDay - Math.round(10 / fNov * 100) / 100) < 0.011 && /season of Nov/.test(sqD.how), JSON.stringify(sqD) + ' fNov ' + fNov);
/* 1 Dec (Ravi: "year on year ki growth bhi consider karni padegi" — the last three months' real growth, CPC 60% / Ridhi 55%): month by month from the base month */
global.GROWTH = { CPC: 60, SP: 55 };
global.Date = class extends RealDate { constructor(...a) { if (!a.length) super(2026, 10, 27); else super(...a); } };
const resG = run(REPL, r => !!r.stopped, plan, v => String(v), () => null);
global.Date = RealDate; delete global.GROWTH;
const g0 = resG.out['TSQ-BLUE'][0], g1 = resG.out['TSQ-BLUE'][1], gJan = Math.pow(1.55, 2 / 12), gJun = Math.pow(1.55, 7 / 12);
ok('growth: Jan 2027 is 2 months on from November → ×1.55^(2/12) on the SP SKU', g0.ac.ahead === 2 && Math.abs(g0.proj - Math.round(g0.ac.perDay * 31 * res.comb.f[0] * gJan)) <= 1 && g0.ac.g === 55, JSON.stringify(g0.ac) + ' ' + g0.proj);
ok('growth: June is 7 months on → ×1.55^(7/12), and more than without growth', g1.ac.ahead === 7 && Math.abs(g1.proj - Math.round(g1.ac.perDay * 30 * res.comb.f[5] * gJun)) <= 1 && g1.proj > sq[1].proj, g1.proj + ' vs ' + sq[1].proj);
ok('no growth set: the projection is as before', resD.out['TSQ-BLUE'][0].ac.gf === 1 && sq[1].ac.gf === 1);
ok('the growth boxes are beside the lead days, CPC and Ridhi', IX.includes('id="rGrowCPC"') && IX.includes('id="rGrowSP"') && /GROWTH\.CPC/.test(RT));
/* 1 Dec (Ravi: "projection mene excel me bheja h usko seasonal man kar … app me sahi karlo"): a SKU-month with a number in the projection Excel takes it */
global.pxlOf = (sku, mk) => ({ 'TSQ-BLUE|2027-01': 777, 'TSQ-BLUE|2027-06': 50 })[String(sku).toUpperCase() + '|' + mk] ?? null;
global.Date = class extends RealDate { constructor(...a) { if (!a.length) super(2026, 10, 27); else super(...a); } };
const resX = run(REPL, r => !!r.stopped, plan, v => String(v), () => null);
global.Date = RealDate; delete global.pxlOf;
const x0 = resX.out['TSQ-BLUE'][0], x1 = resX.out['TSQ-BLUE'][1], x2 = resX.out['TSQ-BLUE'][2];
ok('Excel: Jan takes 777, Jun takes 50 (whole months), and says it came from the Excel', x0.proj === 777 && x0.xl && x0.xl.whole === 777 && x1.proj === 50, JSON.stringify([x0.proj, x1.proj]));
ok('Excel: a month the Excel has no number for keeps the app\'s own figure (July)', x2.xl === null && x2.proj === sq[2].proj, x2.proj + ' vs ' + sq[2].proj);
ok('Excel: another SKU is untouched', resX.out['PC-RED'][0].proj === res.out['PC-RED'][0].proj);
{ const P = rd('src/app/replenishment/projection-excel.js');
  const pxl = new Function(P.slice(0, P.indexOf('/** Every worksheet of a workbook')) + '\nreturn { pxlParse, pxlMonthKey };')();
  ok('Excel parse: "Dec-26" is 2026-12, "Jun 2027" is 2027-06, a word is nothing', pxl.pxlMonthKey('Dec-26') === '2026-12' && pxl.pxlMonthKey('Jun 2027') === '2027-06' && pxl.pxlMonthKey('Type') === '');
  const sheets = [{ name: 'Summary', rows: [['RIDHI'], ['x']] }, { name: 'SKU Projection', rows: [['title'], [], ['SKU', 'ASIN', 'Nov-26', 'Base', 'Dec-26', 'Jan-27', 'Total units'], ['rcne508', 'B0', '649', '378', '390', '341', '731'], ['Total', '', '1', '', '9', '9', '18'], ['', '', '', '', '', '', ''], ['RX-1', '', '', '', '', '5.6', '']] }];
  const p = pxl.pxlParse(sheets, '2026-12');
  ok('Excel parse: the SKU sheet is found, history months (Nov-26) and the Total row are left out, blanks are not zero', p.sheet === 'SKU Projection' && p.map['RCNE508|2026-12'] === 390 && p.map['RCNE508|2027-01'] === 341
    && !('RCNE508|2026-11' in p.map) && !Object.keys(p.map).some(k => k.startsWith('TOTAL')) && !('RX-1|2026-12' in p.map) && p.map['RX-1|2027-01'] === 6, JSON.stringify(p.map)); }
console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
