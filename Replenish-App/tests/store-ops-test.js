/* STORE OPERATIONS (inventory/store-ops.js): what is pending, what is accepted, what is ready to issue, and the four cards. Made-up data only.
 *   node tests/store-ops-test.js */
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(__dirname + '/../src/app/inventory/store-ops.js', 'utf8');
const a = src.indexOf('/* SO-PURE-BEGIN */'), b = src.indexOf('/* SO-PURE-END */');
assert(a > 0 && b > a, 'markers');
const ctx = {}; vm.createContext(ctx);
vm.runInContext(src.slice(a, b) + ';this.api = { soBuild, soView, soFrom, soKey, soTabRows, soAgo, SO_TABS };', ctx);
const A = ctx.api;
const st = fs.readFileSync(__dirname + '/../src/app/inventory/store.js', 'utf8').replace(/\r\n/g, '\n'), sa = st.indexOf('function stAllRow('), sb = st.indexOf('\n}\n', sa) + 3;
assert(sa > 0 && sb > sa, 'stAllRow');
vm.runInContext(st.slice(sa, sb) + ';this.stAllRow = stAllRow;', ctx);
A.stAllRow = ctx.stAllRow;
let ok = 0; const t = (c, m) => { assert(c, m); ok++; };

const TODAY = '2026-11-29';
t(A.soFrom(TODAY, 'today') === '2026-11-29' && A.soFrom(TODAY, '7') === '2026-11-23' && A.soFrom(TODAY, '30') === '2026-10-31' && A.soFrom(TODAY, 'all') === '', 'the date windows');
t(A.soKey('flow/RFD-1/rc.1/k#2') === 'flow_RFD-1_rc_1_k_2', 'a database-safe key');

const v = (k, o) => Object.assign({ key2: k, at: '2026-11-28T10:00:00Z', unit: 'm', qty: 120, fabric: 'Cambric', colour: 'Agate Green', vendor: 'RBP-Bagru', id: 'RFD-202611-001', ordNo: 'AMZ-1', what: '', test: false }, o || {});
const SRC = {
  vlog: [v('flow/RFD-202611-001/r1/a'), v('flow/RFD-202611-001/r2/b', { qty: 30, colour: 'Coral Pink' }), v('flow/RFD-202611-002/r1/c', { id: 'RFD-202611-002' }),
    v('flow/T1/r1/d', { test: true }), v('flow/RFD-202610-009/r1/e', { at: '2026-10-01T10:00:00Z' }), v('flow/RFD-202611-003/r1/p', { unit: 'pcs', qty: 40, what: 'Ruffle Pillow Cover · Blush Rose', id: 'RFD-202611-003' })],
  cut: [{ id: 'c1', orderNo: 'AMZ-1', sku: 'rpcru327-1818', pieces: 248, addedAt: '2026-11-28T09:00:00Z', addedBy: 'cut@x', articleSubtype: 'Ruffle Pillow Cover', color: 'Light Steel Blue', size: '18x18' },
    { id: 'c2', orderNo: 'AMZ-2', sku: 'S2', pieces: 10, addedAt: '2026-11-28T09:30:00Z', addedBy: 'cut@x' }, { id: 'c3', orderNo: 'TEST-1', sku: 'S3', pieces: 5, addedAt: '2026-11-28T09:30:00Z' }, { id: 'c4', orderNo: 'AMZ-3', sku: 'S4', pieces: 0, addedAt: '2026-11-28T09:30:00Z' }],
  ready: [{ key: 'L1', orderNo: 'AMZ-1', sku: 'RPCRU327-1818', item: 'Ruffle Pillow Cover · Light Steel Blue · 18x18', pcs: 111, x: {} }, { key: 'L2', orderNo: 'AMZ-9', sku: 'S9', item: 'Plain Napkin', pcs: 24 }, { key: 'L3', orderNo: 'AMZ-8', sku: 'S8', item: 'x', pcs: 0 }],
  base: [{ id: 'b1', orderNo: 'AMZ-9', sku: 'S9', empName: 'Suresh', issuePieces: 100, receivedPieces: 40, rejectionPieces: 0, addedAt: '2026-11-29T05:00:00Z', issueDate: '2026-11-29' },
    { id: 'b2', orderNo: 'AMZ-9', sku: 'S9', empName: 'Ramesh', issuePieces: 50, receivedPieces: 50, rejectionPieces: 0, addedAt: '2026-11-29T06:00:00Z', issueDate: '2026-11-29' },
    { id: 'b3', orderNo: 'AMZ-7', sku: 'S7', empName: 'Anil', issuePieces: 20, receivedPieces: 0, rejectionPieces: 0, addedAt: '2026-11-20T06:00:00Z', issueDate: '2026-11-20', frozen: true },
    { id: 'b4', orderNo: 'TEST-4', sku: 'S7', empName: 'Anil', issuePieces: 99, receivedPieces: 0, rejectionPieces: 0, addedAt: '2026-11-29T06:00:00Z' }],
};
let r = A.soBuild(SRC, { today: TODAY, win: '7', acc: {} });
t(r.rows.print.length === 4, 'three cloth deliveries and one pieces delivery are pending; the test one and the October one are not: ' + r.rows.print.length);
t(r.kpi.printPending === 3, 'the card counts challans, not lines: 001, 002 and 003');
t(r.rows.cut.length === 2 && r.kpi.cutPending === 2, 'two real cutting entries wait (the test order and the 0-piece entry do not)');
t(r.rows.issue.length === 1 && r.rows.issue[0].order === 'AMZ-9', 'the line whose cutting is not accepted yet is NOT ready; the one with no cutting entry is, a 0-piece line is not');
t(r.kpi.ready === 1, 'ready for karigar issue: 1');
t(r.rows.krecv.length === 1 && r.rows.krecv[0].qty === 60 && r.rows.krecv[0].received === 40, 'a karigar still holds 60: 100 issued, 40 back; complete, frozen and test rows are not listed');
t(r.kpi.issuedToday === 150, 'issued today: 100 + 50 pieces (the test order is not counted)');

// accepting moves a row to History and frees the line
const acc = { [A.soKey('flow/RFD-202611-001/r1/a')]: { counted: 120, short: 0, at: '2026-11-29T08:00:00Z', by: 'store@x' }, [A.soKey('cut/c1')]: { counted: 240, short: 8, at: '2026-11-29T08:05:00Z', by: 'store@x' } };
r = A.soBuild(SRC, { today: TODAY, win: '7', acc });
t(r.rows.print.length === 3 && r.rows.hist.length === 2, 'two accepted rows are in History, three cloth/pieces rows still pending');
t(r.rows.issue.length === 2 && r.rows.issue.some(x => x.order === 'AMZ-1'), 'once AMZ-1 cutting is accepted its line becomes ready to issue');
t(A.soView(r.rows.hist.find(x => x.kind === 'cut')).status === 'Short 8 pcs' && A.soView(r.rows.hist.find(x => x.kind === 'print')).status === 'Accepted', 'a short acceptance says so');

// views
t(A.soView(r.rows.print[0]).action === 'Receive' && A.soView(r.rows.cut[0]).action === 'Review' && A.soView(r.rows.issue[0]).action === 'Issue' && A.soView(r.rows.krecv[0]).action === 'Receive', 'the button of each kind');
t(A.soView(r.rows.krecv[0]).status === 'Part received', 'a karigar row part received');

// window and search
r = A.soBuild(SRC, { today: TODAY, win: 'today', acc: {} });
t(r.rows.print.length === 0 && r.rows.cut.length === 0, 'Today shows nothing of 28 Nov');
r = A.soBuild(SRC, { today: TODAY, win: 'all', acc: {} });
t(r.rows.print.length === 5, 'All shows the October delivery too');
r = A.soBuild(SRC, { today: TODAY, win: '7', acc: {}, q: 'coral' });
t(r.rows.print.length === 1 && r.counts.print === 4, 'search narrows the list; the tab counts stay');
t(A.soTabRows(A.soBuild(SRC, { today: TODAY, win: '7', acc: {} }).rows, 'all').length === 4 + 2 + 1 + 1, 'All activity = pending print + cut + ready + karigar receive');
t(A.soAgo('2026-11-29T10:00:00Z', Date.parse('2026-11-29T10:12:00Z')) === '12 min ago', 'ago in minutes');

// typed From / To dates win over the window
r = A.soBuild(SRC, { today: TODAY, win: '7', acc: {}, from: '2026-09-25', to: '2026-10-05' });
t(r.rows.print.length === 1 && r.rows.print[0].day === '2026-10-01' && r.rows.cut.length === 0, 'From / To pick the October delivery only');
r = A.soBuild(SRC, { today: TODAY, win: '7', acc: {}, from: '2026-11-28' });
t(r.rows.print.length === 4 && r.rows.cut.length === 2, 'a From date alone: everything from that day on');
r = A.soBuild(SRC, { today: TODAY, win: '7', acc: {}, to: '2026-11-27' });
t(r.rows.print.length === 1 && r.rows.cut.length === 0, 'a To date alone: nothing after it');

// the window's tabs
const names = A.SO_TABS.map(x => x[1]).join('|');
t(names === 'All|Printed receive|Cutting acceptance|Karigar issue|Receive from karigar|Job Work|History', 'the tabs, in the order asked for: ' + names);

// the All tab (the shelf): SKU · Picture · Item · IN Stock · Issued · Received
const pcs = A.stAllRow({ key: 'pcs|S1', unit: 'pcs', sku: 'RPCRU327-1818', name: 'Ruffle Pillow Cover · Light Steel Blue', qty: 111, inQty: 248, outQty: 137, returned: 0, last: '2026-11-28T09:00:00Z' });
t(pcs.sku === 'RPCRU327-1818' && pcs.inStock === 111 && pcs.received === 248 && pcs.issued === 137 && pcs.returned === 0, 'a pieces row: SKU, shelf 111, received 248, issued 137');
t(pcs.received - pcs.issued - pcs.returned === pcs.inStock, 'Received − Issued − Returned = IN Stock');
const cloth = A.stAllRow({ key: 'm|CAMBRIC|AGATE GREEN', unit: 'm', sku: '', name: 'Cambric · Agate Green', qty: 350, inQty: 400, outQty: 80, returned: 30, last: '2026-11-21' });
t(cloth.sku === '' && cloth.unit === 'm' && cloth.issued === 50 && cloth.returned === 30 && cloth.inStock === 350, 'a cloth row has no SKU; returned to a printer is not in Issued but is kept apart');
t(A.stAllRow({ key: 'k', unit: 'pcs', sku: 'S', name: 'x', qty: -3.456, inQty: 0, outQty: 0, returned: 0 }).inStock === -3.46, 'below zero is kept and rounded to 2 places');
console.log(ok + ' passed, 0 failed');
