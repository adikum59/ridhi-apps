/* EXPORT SAYS HOW FAR EACH LINE HAS GOT (Ravi, 15 Dec). node tests/shp-export-done-test.js
 * shpbDoneInfo is cut out of src/app/orders/shp-board.js: complete qty = pressed + from stock (capped at the line), pending = the rest,
 * "pending at" names the steps still holding pieces, Complete? Yes only when nothing is pending. */
const fs = require('fs'), path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'orders', 'shp-board.js'), 'utf8').replace(/\r\n/g, '\n');
const i = SRC.indexOf('function shpbDoneInfo'), fnSrc = SRC.slice(i, SRC.indexOf('\n}\n', i) + 2);
const f = quilt => new Function('shpbIsQuilt', fnSrc + '\nreturn shpbDoneInfo;')(() => quilt);
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); } };
const S = o => Object.assign({ prcA: 0, prcW: 0, cutW: 0, issW: 0, recW: 0, qcW: 0, prsW: 0, prsD: 0, stk: 0 }, o);
let r = f(false)({ qty: 22, cutReq: false }, S({ issW: 1, recW: 0, qcW: 7, prsW: 0, prsD: 14 }));
ok('pending line', r[0] === 14 && r[1] === 8 && r[2] === 'Issue 1 · QC 7' && r[3] === 'No', JSON.stringify(r));
r = f(false)({ qty: 12, cutReq: false }, S({ prsD: 12 }));
ok('complete line', r[0] === 12 && r[1] === 0 && r[2] === '' && r[3] === 'Yes', JSON.stringify(r));
r = f(false)({ qty: 10, cutReq: false }, S({ prsD: 4, stk: 6 }));
ok('stock pieces count as complete', r[0] === 10 && r[3] === 'Yes', JSON.stringify(r));
r = f(false)({ qty: 5, cutReq: false }, S({ prsD: 9 }));
ok('never above the order', r[0] === 5 && r[1] === 0, JSON.stringify(r));
r = f(false)({ qty: 8, cutReq: true }, S({ prcA: 8, prcW: 3, cutW: 5 }));
ok('printer + cut named', r[2] === 'Printer receive 3 · Cut 5', JSON.stringify(r));
r = f(false)({ qty: 8, cutReq: false }, S({ cutW: 5 }));
ok('cut ignored when not needed; nothing waiting says To plan', r[2] === 'To plan', JSON.stringify(r));
r = f(true)({ qty: 8, cutReq: false }, S({ prsW: 3, prsD: 5 }));
ok('quilt calls the last step Filler', r[2] === 'Filler 3', JSON.stringify(r));
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
