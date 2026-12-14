/* SIZE CELL OF THE PRINTER'S ORDER SHEET (Ravi, 14 Dec: running fabric lines showed a dash under Size).
 * Cut pieces keep their size; running cloth shows the fabric's width and "(Running)".
 *   node tests/running-size-test.js */
const fs = require('fs'), path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'vendors', 'portal', 'printer-receive.js'), 'utf8').replace(/\r\n/g, '\n');
const i = SRC.indexOf('const vprSizeText ='); if (i < 0) throw new Error('vprSizeText not found');
const vprSizeText = new Function(SRC.slice(i, SRC.indexOf('\n};', i) + 3) + '\nreturn vprSizeText;')();
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); } };

ok('Sheeting 82 gives its width and (Running)', vprSizeText({ fabricType: 'Sheeting 82' }, true) === '82 (Running)', vprSizeText({ fabricType: 'Sheeting 82' }, true));
ok('Cambric 60 gives 60', vprSizeText({ fabricType: 'Cambric 60' }, true) === '60 (Running)');
ok('a width with a decimal is kept (Sheeting 62.5)', vprSizeText({ fabricType: 'Sheeting 62.5' }, true) === '62.5 (Running)');
ok('a fabric name with no width still says (Running)', vprSizeText({ fabricType: 'Canvas' }, true) === '(Running)');
ok('no fabric at all still says (Running), never undefined', vprSizeText({}, true) === '(Running)');
ok('a cut piece keeps its size', vprSizeText({ size: '60x102', fabricType: 'Sheeting 62' }, false) === '60x102');
ok('a cut piece with no size gives an empty cell (the sheet draws the dash)', vprSizeText({}, false) === '');
ok('the sheet draws its Size cell from it', /esc\(vprSizeText\(l, run\)\) \|\| '<span class="muted">—<\/span>'/.test(SRC));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
