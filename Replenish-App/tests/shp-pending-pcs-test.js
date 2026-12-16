/* ORDER PENDING SHOWS ITS PIECES (Ravi, 14 Dec: "order pending ke sath total pending qty bhi dikhana chahiye").
 *   node tests/shp-pending-pcs-test.js
 * The real line is cut out of src/app/orders/shp-board.js and run against stubs: pending pieces = each pending line's pieces less those pressed
 * (prsD) or completed from ready stock (stk), never below 0, and the tab button says "<lines> · <pieces> pcs". */
const fs = require('fs'), path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'orders', 'shp-board.js'), 'utf8').replace(/\r\n/g, '\n');
const line = head => { const i = SRC.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return SRC.slice(i, SRC.indexOf('\n', i)); };
const calc = line('  const pendPcs = ');
const btn = line("    + `<div style=\"display:flex;gap:8px;margin-left:auto\">");
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); } };
const run = pend => new Function('pend', 'shpbStages', calc + '\nreturn pendPcs;')(pend, ls => ls[0].s);
ok('pieces less pressed less from stock', run([{ qty: 10, s: { prsD: 3, stk: 2 } }, { qty: 5, s: { prsD: 0, stk: 0 } }]) === 10);
ok('never below zero', run([{ qty: 4, s: { prsD: 6, stk: 0 } }]) === 0);
ok('no lines → 0', run([]) === 0);
ok('the tab says lines · pcs', /Order pending[^`]*nf\(pend\.length\)[^`]*nf\(pendPcs\)[^`]*pcs/.test(btn), btn);
/* COMPLETE too (Ravi, 15 Dec: "complete me bhi qty show ho"): the pieces of the completed lines, beside their count. */
const doneCalc = line('  const donePcs = ');
const runDone = done => new Function('done', doneCalc + '\nreturn donePcs;')(done);
ok('complete pieces add up', runDone([{ qty: 2 }, { qty: 7 }, { qty: '5' }]) === 14);
ok('complete: no lines → 0', runDone([]) === 0);
ok('complete: a line with no qty counts 0', runDone([{ qty: 3 }, {}]) === 3);
ok('the complete tab says lines · pcs', /tabBtn\('done', 'Complete · ' \+ nf\(done\.length\) \+ ' · ' \+ nf\(donePcs\) \+ ' pcs'\)/.test(btn), btn);
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
