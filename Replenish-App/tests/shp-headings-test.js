/* THE BOARD TABS AND COLUMN HEADINGS (Ravi, 16 Dec: on the SHP, AMZ, B2B and SPY boards the six step tabs and the six step columns read
 * "To printer receive", "To cut", "To issue", "To receive", "To QC pass" and "To press" — each is what is still to do at that step).
 *   node tests/shp-headings-test.js
 * One table draws all four boards, so the names and the heading row are cut out of src/app/orders/shp-board.js and run with stubs. */
const fs = require('fs'), path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'orders', 'shp-board.js'), 'utf8').replace(/\r\n/g, '\n');
const from = head => { const i = SRC.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return i; };
const line = head => SRC.slice(from(head), SRC.indexOf('\n', from(head)));
const STAGES = SRC.slice(from('const SHPB_STAGES ='), SRC.indexOf('];', from('const SHPB_STAGES =')) + 2);
const NAMES = [STAGES, line('const SHPB_TO_NAMES ='), line('const shpbTabName =')].join('\n');
const headRow = SRC.slice(from("+ ['prcv', 'cut', 'issue', 'receive', 'qc']"), SRC.indexOf('</tr></thead>', from("+ ['prcv', 'cut', 'issue', 'receive', 'qc']")));
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); } };

const headingsWith = fillerOn => new Function('SHPB_FILLCOL', 'th', 'SHPB_PAD',
  NAMES + '\nreturn ' + headRow.replace(/^\+ /, '').replace(/\.map\(h => th\(h, 'num'\)\)\.join\(''\).*$/s, ''))(fillerOn, h => h, '');
const tabs = new Function(NAMES + '\nreturn SHPB_STAGES.map(shpbTabName);')();
const headings = headingsWith(false);

ok('the step tabs read To plan, To printer receive, To cut, To issue, To receive, To QC pass, To press, Shipping to accept',
  JSON.stringify(tabs) === JSON.stringify(['To plan', 'To printer receive', 'To cut', 'To issue', 'To receive', 'To QC pass', 'To press', 'Shipping to accept']), JSON.stringify(tabs));
ok('the step columns read To printer receive, To cut, To issue, To receive, To QC pass, To press',
  JSON.stringify(headings) === JSON.stringify(['To printer receive', 'To cut', 'To issue', 'To receive', 'To QC pass', 'To press']), JSON.stringify(headings));
ok('no column still carries the old words Issued, Received or QC passed', !headings.some(h => /Issued|Received|QC passed/.test(h)));
ok('the filling columns (Filler, Qty, Rec) sit before To press when the filler switch is on',
  headingsWith(true).join('|') === 'To printer receive|To cut|To issue|To receive|To QC pass|Filler|Qty|Rec|To press');

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
