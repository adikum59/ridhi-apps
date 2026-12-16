/* EXPORT SAYS HOW FAR EACH LINE AND EACH ORDER HAS GOT (Ravi, 15 Dec). node tests/shp-export-done-test.js
 * shpbDoneInfo and shpbOrderSummary are cut out of src/app/orders/shp-board.js. Complete qty = through the board's last step (Shopify: pressed / filled; AMZ, B2B,
 * SPY: QC passed) + pieces from stock, capped at the line; a closed line is complete; "pending at" names the steps still holding pieces. */
const fs = require('fs'), path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'orders', 'shp-board.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (head, end) => { const i = SRC.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return SRC.slice(i, SRC.indexOf(end, i) + end.length); };
const body = cut('function shpbDoneInfo', '\n}\n') + cut('function shpbOrderSummary', '\n}\n');
const mk = (shp, quilt) => new Function('shpbIsShp', 'shpbIsQuilt', 'ptIsoDate', body + '\nreturn { shpbDoneInfo, shpbOrderSummary };')(() => shp, () => quilt, d => d);
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); } };
const S = o => Object.assign({ prcA: 0, prcW: 0, cutW: 0, issW: 0, recW: 0, qcW: 0, prsW: 0, prsD: 0, qcD: 0, issD: 0, recD: 0, stk: 0 }, o);
const L = o => Object.assign({ qty: 10, open: true, cutReq: false, orderNo: 'A', orderDate: '2026-12-01' }, o);
const amz = mk(false, false).shpbDoneInfo;
let r = amz(L({ qty: 22 }), S({ issW: 1, qcW: 7, prsW: 14, qcD: 14, prsD: 0 }));
ok('AMZ: QC passed counts as complete; Press is not a place it waits', r[0] === 14 && r[1] === 8 && r[2] === 'Issue 1 · QC 7' && r[3] === 'No', JSON.stringify(r));
r = amz(L({ qty: 12 }), S({ qcD: 12 })); ok('AMZ: all through QC is complete', r[0] === 12 && r[1] === 0 && r[2] === '' && r[3] === 'Yes', JSON.stringify(r));
r = amz(L({ qty: 10 }), S({ qcD: 4, stk: 6 })); ok('stock pieces count as complete', r[0] === 10 && r[3] === 'Yes', JSON.stringify(r));
r = amz(L({ qty: 5 }), S({ qcD: 9 })); ok('never above the order', r[0] === 5 && r[1] === 0, JSON.stringify(r));
r = amz(L({ qty: 8, open: false }), S()); ok('a closed line is complete', r[0] === 8 && r[3] === 'Yes', JSON.stringify(r));
r = amz(L({ qty: 8, cutReq: true }), S({ prcA: 8, prcW: 3, cutW: 5 })); ok('printer + cut named', r[2] === 'Printer receive 3 · Cut 5', JSON.stringify(r));
r = amz(L({ qty: 8 }), S({ cutW: 5 })); ok('nothing waiting says To plan', r[2] === 'To plan', JSON.stringify(r));
const shp = mk(true, false).shpbDoneInfo;
r = shp(L({ qty: 10 }), S({ qcD: 10, prsW: 10, prsD: 0 })); ok('Shopify: through QC but not pressed is NOT complete, Press names it', r[0] === 0 && r[2] === 'Press 10', JSON.stringify(r));
r = shp(L({ qty: 10 }), S({ qcD: 10, prsD: 10 })); ok('Shopify: pressed is complete', r[0] === 10 && r[3] === 'Yes', JSON.stringify(r));
r = mk(false, true).shpbDoneInfo(L({ qty: 8 }), S({ qcD: 8, prsW: 3, prsD: 5 })); ok('quilt: filled back is the last step, Filler named', r[0] === 5 && r[2] === 'Filler 3', JSON.stringify(r));
/* order summary */
const sum = mk(false, false).shpbOrderSummary;
const rows = [
  { r: L({ orderNo: 'A', qty: 22 }), s: S({ issW: 1, qcW: 7, qcD: 14, issD: 21, recD: 21 }) },
  { r: L({ orderNo: 'A', qty: 12 }), s: S({ qcD: 12, issD: 12, recD: 12 }) },
  { r: L({ orderNo: 'B', qty: 5 }), s: S({ issW: 5 }) },
  { r: L({ orderNo: 'B', qty: 3, open: false }), s: S() }];
const o = sum(rows), A = o.find(x => x.order === 'A'), B = o.find(x => x.order === 'B');
ok('two orders', o.length === 2);
ok('A: pieces, complete, pending', A.pcs === 34 && A.complete === 26 && A.pending === 8 && A.lines === 2 && A.linesDone === 1, JSON.stringify(A));
ok('A: stage counts', A.issD === 33 && A.recD === 33 && A.qcD === 26 && A.iss === 1 && A.qc === 7, JSON.stringify(A));
ok('B: nothing made, one closed line complete', B.pcs === 8 && B.complete === 3 && B.pending === 5 && B.iss === 5, JSON.stringify(B));
ok('a closed line waits at no stage', mk(false, false).shpbOrderSummary([{ r: L({ qty: 4, open: false }), s: S({ issW: 4 }) }])[0].iss === 0);
const ex = cut('function shpbExport', '\n}\n');
ok('export takes every line in view unless a stage bucket / Late narrows it', /list = SHPB\.stage \|\| SHPB\.late \? tabList : shown/.test(ex), ex.slice(0, 300));
ok('one Excel file with a Summary and a Detail sheet', /name: 'Summary'/.test(ex) && /name: 'Detail'/.test(ex) && /p1Xlsx\(sheets\)/.test(ex));
/* a line row adds up to the order summary, in the same columns */
const both = (shp, quilt) => new Function('shpbIsShp', 'shpbIsQuilt', 'ptIsoDate', cut('function shpbDoneInfo', '\n}\n') + cut('function shpbOrderSummary', '\n}\n') + cut('function shpbLineRow', '\n}\n') + '\nreturn { shpbLineRow, shpbOrderSummary };')(() => shp, () => quilt, d => d);
const BB = both(false, false), lr = BB.shpbLineRow;
let x = lr(L({ qty: 22, cutReq: false }), S({ issW: 1, qcW: 7, prsW: 14, qcD: 14, issD: 21, recD: 21 }));
ok('line row: pieces, issued, received, QC passed, pressed, complete, pending, %', x.slice(0, 8).join() === '22,21,21,14,0,14,8,64', x.join());
ok('line row: pending at Issue 1, QC 7, no Press on AMZ; status Part complete', x.slice(8, 14).join() === '0,0,1,0,7,0' && x[14] === 'Part complete', x.join());
x = lr(L({ qty: 5, open: false }), S()); ok('closed line: complete 5, status Complete', x[5] === 5 && x[6] === 0 && x[14] === 'Complete', x.join());
const rowsIn = [{ r: L({ orderNo: 'A', qty: 22 }), s: S({ issW: 1, qcW: 7, qcD: 14, issD: 21, recD: 21 }) }, { r: L({ orderNo: 'A', qty: 12 }), s: S({ qcD: 12, issD: 12, recD: 12 }) }];
const tot = rowsIn.map(z => lr(z.r, z.s)).reduce((a, v) => a.map((n, i) => n + (typeof v[i] === 'number' ? v[i] : 0)), new Array(14).fill(0));
const so = BB.shpbOrderSummary(rowsIn)[0];
ok('detail lines add up to the summary row (pieces, issued, received, QC, complete, pending)', tot[0] === so.pcs && tot[1] === so.issD && tot[2] === so.recD && tot[3] === so.qcD && tot[5] === so.complete && tot[6] === so.pending, JSON.stringify([tot, so]));
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
