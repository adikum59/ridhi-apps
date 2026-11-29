/* THE STORE WINDOW (inventory/store-ops.js + the gate in inventory/store.js): Printed Fabric · Acceptance · Job Work. Made-up data only.
 *   node tests/store-ops-test.js */
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(__dirname + '/../src/app/inventory/store-ops.js', 'utf8');
const a = src.indexOf('/* SO-PURE-BEGIN */'), b = src.indexOf('/* SO-PURE-END */');
assert(a > 0 && b > a, 'markers');
const ctx = {}; vm.createContext(ctx);
vm.runInContext(src.slice(a, b) + ';this.api = { soBuild, soView, soFrom, soKey, soTabRows, soAgo, soMoveInfo, soPending, soAccStatus, soAccWords, SO_TABS };', ctx);
const A = ctx.api;
const st = fs.readFileSync(__dirname + '/../src/app/inventory/store.js', 'utf8').replace(/\r\n/g, '\n'), sa = st.indexOf('function stAllRow('), sb = st.indexOf('\n}\n', sa) + 3;
assert(sa > 0 && sb > sa, 'stAllRow');
vm.runInContext(st.slice(sa, sb) + ';this.stAllRow = stAllRow;', ctx);
A.stAllRow = ctx.stAllRow;
let ok = 0; const t = (c, m) => { assert(c, m); ok++; };

const TODAY = '2026-11-29';
t(A.soFrom(TODAY, 'today') === '2026-11-29' && A.soFrom(TODAY, '7') === '2026-11-23' && A.soFrom(TODAY, '30') === '2026-10-31' && A.soFrom(TODAY, 'all') === '', 'the date windows');
t(A.soKey('flow/RFD-1/rc.1/k#2') === 'flow_RFD-1_rc_1_k_2', 'a database-safe key');
t(A.soAgo('2026-11-29T10:00:00Z', Date.parse('2026-11-29T10:12:00Z')) === '12 min ago', 'ago in minutes');

/* ---- the three tabs ---- */
t(A.SO_TABS.map(x => x[1]).join('|') === 'Printed Fabric|Acceptance|Job Work', 'three tabs, in Ravi\'s order: ' + A.SO_TABS.map(x => x[1]).join('|'));

/* ---- the acceptance maths ---- */
t(A.soPending(120, null) === 120, 'nothing settled: all 120 pending');
t(A.soPending(120, { accepted: 70 }) === 50 && A.soAccStatus({ accepted: 70 }, 120) === 'partial', 'accept 70 of 120: 50 left, partial');
t(A.soPending(120, { accepted: 100, returned: 20 }) === 0 && A.soAccStatus({ accepted: 100, returned: 20 }, 120) === 'partial', 'accept 100 + return 20: nothing left, partly accepted');
t(A.soAccStatus({ accepted: 120 }, 120) === 'accepted' && A.soAccStatus({ returned: 120, accepted: 0 }, 120) === 'returned' && A.soAccStatus({ rejected: 120, accepted: 0 }, 120) === 'rejected', 'accepted / returned / rejected whole');
t(A.soAccStatus({ accepted: 0 }, 120) === 'pending', 'a record with nothing settled is still pending');
t(A.soPending(120, { counted: 120, short: 0 }) === 0 && A.soAccStatus({ counted: 110, short: 10 }, 120) === 'partial' && A.soAccStatus({ counted: 120, short: 0 }, 120) === 'accepted', 'an old confirmation record (counted / short) counts as settled');
t(A.soAccWords({ accepted: 100, returned: 15.5, rejected: 4.5 }, 'm') === 'accepted 100 m · returned 15.5 m · rejected 4.5 m', 'the words of a settlement');

/* ---- the lists ---- */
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
const OFF = { on: false, from: '2026-11-29' };
let r = A.soBuild(SRC, { today: TODAY, win: '7', acc: {}, gate: OFF });
t(r.rows.print.length === 4, 'three cloth deliveries and one pieces delivery wait; the test one and the October one do not: ' + r.rows.print.length);
t(r.kpi.printPending === 3, 'the card counts challans (001, 002, 003), not lines');
t(r.rows.cut.length === 2 && r.kpi.cutPending === 2, 'two real cutting entries wait (the test order and the 0-piece entry do not)');
t(r.counts.accept === 6 && r.counts.jobwork === r.rows.issue.length, 'tab counts: Acceptance = deliveries + cutting; Job Work = ready to issue');
t(r.rows.issue.length === 2 && r.rows.krecv.length === 1 && r.rows.krecv[0].qty === 60 && r.rows.krecv[0].received === 40, 'ready: 2; a karigar still holds 60 (100 issued, 40 back); complete, frozen and test rows are not listed');
t(r.kpi.issuedToday === 150, 'issued today: 100 + 50 pieces (the test order is not counted)');
t(A.soTabRows(r.rows, 'accept').length === 6 && A.soTabRows(r.rows, 'jobwork').length === r.rows.issue.length + 1 && A.soTabRows(r.rows, 'fabric') === r.rows.stock, 'what each tab lists');

/* accept / partial / return / reject, in steps */
const K = x => A.soKey(x);
let acc = {
  [K('flow/RFD-202611-001/r1/a')]: { accepted: 120, at: '2026-11-29T08:00:00Z', by: 'store@x', recorded: 120, unit: 'm', item: 'Cambric · Agate Green', orderNo: 'AMZ-1', ref: 'RFD-202611-001' },
  [K('flow/RFD-202611-001/r2/b')]: { accepted: 10, at: '2026-11-29T08:01:00Z', by: 'store@x', recorded: 30, unit: 'm', item: 'Cambric · Coral Pink', note: '' },
  [K('flow/RFD-202611-002/r1/c')]: { accepted: 0, returned: 120, note: 'colour bleeds', at: '2026-11-29T08:02:00Z', by: 'store@x', recorded: 120, unit: 'm', item: 'Cambric · Agate Green' },
  [K('cut/c1')]: { accepted: 240, rejected: 8, note: 'torn', at: '2026-11-29T08:05:00Z', by: 'store@x', recorded: 248, unit: 'pcs', kind: 'cut', item: 'Ruffle Pillow Cover' },
};
r = A.soBuild(SRC, { today: TODAY, win: '7', acc, gate: OFF });
const pb = r.rows.print.find(x => x.key === 'flow/RFD-202611-001/r2/b');
t(r.rows.print.length === 2 && pb && pb.qty === 20 && pb.recorded === 30, 'accepted whole and returned whole leave the list; a part-accepted one keeps its 20 m: ' + r.rows.print.map(x => x.key));
t(/Partly settled/.test(A.soView(pb).status) && A.soView(pb).action === 'Accept', 'a part-settled row says so and can be accepted again');
t(r.rows.cut.length === 1 && r.rows.cut[0].order === 'AMZ-2', 'accepted 240 + rejected 8 of 248 settles the cutting entry');
const hs = r.rows.hist.filter(x => x.acc);
t(hs.length === 4 && hs.find(x => x.accKey === K('flow/RFD-202611-002/r1/c')).stat === 'Returned' && hs.find(x => x.accKey === K('cut/c1')).stat === 'Partly accepted'
  && hs.find(x => x.accKey === K('flow/RFD-202611-001/r1/a')).stat === 'Accepted', 'History carries each settlement with its status');
t(/returned 120 m/.test(hs.find(x => x.stat === 'Returned').note) && /colour bleeds/.test(hs.find(x => x.stat === 'Returned').note), 'a return keeps its quantity and reason');
t(A.soView(hs[0]).action === 'View', 'a settlement row can be viewed');

/* THE GATE and its cutover: nothing counted twice, nothing lost */
r = A.soBuild(SRC, { today: TODAY, win: 'today', acc: {}, gate: { on: true, from: '2026-11-28' } });
t(r.rows.print.length === 4 && r.rows.cut.length === 2, 'gate on, cutover 28 Nov: the 28 Nov receipts wait for acceptance whatever the window');
r = A.soBuild(SRC, { today: TODAY, win: '7', acc: {}, gate: { on: true, from: '2026-11-29' } });
t(r.rows.print.length === 0 && r.rows.cut.length === 0, 'cutover 29 Nov: receipts before it keep their automatic IN and have nothing to accept');
r = A.soBuild(SRC, { today: TODAY, win: 'all', acc: {}, gate: { on: true, from: '2026-11-28' } });
t(r.rows.print.length === 4, 'the October delivery is before the cutover: never asked to be accepted');
r = A.soBuild(SRC, { today: TODAY, win: 'all', acc: {}, gate: OFF });
t(r.rows.print.length === 5, 'gate off, All dates: the October delivery shows as to-confirm too');

/* Job Work: ready to issue = flow's raw cutting less what is held, plus what Job Work lets you issue */
const R2 = Object.assign({}, SRC, {
  stock: [
    { key: 'M|CAMBRIC|AGATE GREEN', unit: 'm', sku: '', fabric: 'Cambric', colour: 'Agate Green', name: 'Cambric · Agate Green', qty: 350, last: '2026-11-21T08:00:00Z' },
    { key: 'M|92|QUEEN BLUE', unit: 'm', sku: '', fabric: '92', colour: 'Queen Blue', name: '92 · Queen Blue', qty: 9, last: '2026-10-16T08:00:00Z' },
    { key: 'M|CAMBRIC|GONE', unit: 'm', sku: '', fabric: 'Cambric', colour: 'Gone', name: 'Cambric · Gone', qty: 0, last: '2026-10-01T08:00:00Z' },
    { key: 'M|CAMBRIC|SHORT', unit: 'm', sku: '', fabric: 'Cambric', colour: 'Short', name: 'Cambric · Short', qty: -2, last: '2026-11-02T08:00:00Z' },
    { key: 'P|RTC1', unit: 'pcs', sku: 'rtc1', fabric: '', colour: '', name: 'RTC1', qty: 12, last: '2026-11-25T08:00:00Z' }],
  avail: [
    { orderNo: 'AMZ-1', sku: 'RPCRU327-1818', item: 'x', pcs: 111, cutReq: true },        // already listed by the flow: not doubled
    { orderNo: 'AMZ-30', sku: 'RUN-1', item: 'Table Runner · Blue · 14x72', pcs: 40, cutReq: false },   // no cutting needed
    { orderNo: 'AMZ-31', sku: 'BNP-1', item: 'Border Napkin · Red · 18x18', pcs: 25, cutReq: true },      // cut pieces
    { orderNo: 'AMZ-32', sku: 'S32', item: 'nothing left', pcs: 0, cutReq: true }],
  moves: [
    { src: 'printer', id: 'k1', unit: 'm', fabric: 'Cambric', colour: 'Agate Green', printer: 'RBP-Bagru', qty: 350, date: '2026-11-27', at: '2026-11-27T08:00:00Z', who: 'a@x' },
    { src: 'typed', id: 's1', kind: 'OUT', unit: 'm', fabric: 'Cambric', colour: 'Agate Green', qty: -40, remark: 'Fabric issue · for Table Runner · AMZ-30 · to Mahesh', orderNo: 'AMZ-30', date: '2026-11-28', at: '2026-11-28T10:00:00Z', who: 'store@x' },
    { src: 'typed', id: 's2', kind: 'RETURN', unit: 'm', fabric: '92', colour: 'Queen Blue', printer: 'A R Textile Printer', qty: -1, date: '2026-11-28', at: '2026-11-28T11:00:00Z' },
    { src: 'cut', id: 'cut-c1', unit: 'm', fabric: 'Cambric', colour: 'Agate Green', qty: -20, date: '2026-11-28', at: '2026-11-28T12:00:00Z' },
    { src: 'jobwork', id: 'jw-b1', unit: 'pcs', sku: 'S9', qty: -100, date: '2026-11-29', at: '2026-11-29T05:00:00Z' },        // a karigar issue comes from the register, not twice from here
    { src: 'typed', id: 's3', kind: 'OUT', unit: 'm', fabric: 'Old', colour: '', qty: -5, remark: 'old', date: '2026-09-01', at: '2026-09-01T10:00:00Z' }],
  base: SRC.base.concat([{ id: 'b5', orderNo: 'AMZ-9', sku: 'S9', empName: 'Mohan', issuePieces: 30, receivedPieces: 30, rejectionPieces: 0, addedAt: '2026-11-27T06:00:00Z', issueDate: '2026-11-27',
    receipts: [{ at: '2026-11-28T09:00:00Z', qty: 10 }, { at: '2026-11-29T09:00:00Z', qty: 20 }] }]),
});
r = A.soBuild(R2, { today: TODAY, win: '7', acc: {}, gate: OFF });
t(r.rows.issue.map(x => x.order + ':' + x.qty).join() === 'AMZ-1:111,AMZ-9:24,AMZ-30:40,AMZ-31:25', 'ready: the flow lines, then a runner that needs no cutting and a border napkin of cut pieces: ' + r.rows.issue.map(x => x.order + ':' + x.qty));
t(r.rows.issue.find(x => x.order === 'AMZ-30').stat === 'No cutting needed' && r.rows.issue.find(x => x.order === 'AMZ-31').stat === 'Cut pieces available', 'each says why it can be issued');
t(A.soView(r.rows.issue.find(x => x.order === 'AMZ-30')).action === 'Issue' && r.kpi.ready === 4, 'every ready line has an Issue button and the card counts them');
r = A.soBuild(Object.assign({}, R2, { avail: R2.avail.filter(z => z.orderNo !== 'AMZ-1'), held: { 'AMZ-1|RPCRU327-1818': 111 } }), { today: TODAY, win: '7', acc: {}, gate: { on: true, from: '2026-11-28' } });
t(!r.rows.issue.some(x => x.order === 'AMZ-1') && r.kpi.ready === 3, 'cut pieces not yet accepted are held back from Job Work');
r = A.soBuild(Object.assign({}, R2, { avail: R2.avail.filter(z => z.orderNo !== 'AMZ-1'), held: { 'AMZ-1|RPCRU327-1818': 60 } }), { today: TODAY, win: '7', acc: {}, gate: { on: true, from: '2026-11-28' } });
t(r.rows.issue.find(x => x.order === 'AMZ-1').qty === 51, 'cut pieces accepted in part: only the accepted pieces (111 − 60) are issuable');

/* Printed Fabric = all the stock */
r = A.soBuild(R2, { today: TODAY, win: '7', acc: {}, gate: OFF });
t(r.rows.stock.length === 4, 'ALL printed stock is listed (cloth and pieces; a zero balance is not, a negative one is): ' + r.rows.stock.length);
t(r.rows.stock[0].qty === -2 && r.rows.stock[0].material === 'Cambric · Short', 'a shelf below zero comes first');
t(A.soView(r.rows.stock.find(x => x.unit === 'm' && x.qty > 0)).action === 'Issue' && A.soView(r.rows.stock[0]).status === 'Below zero' && A.soView(r.rows.stock[1]).status === 'In store', 'every stock row has Issue');
r = A.soBuild(R2, { today: TODAY, win: '7', acc: {}, q: 'queen', gate: OFF });
t(r.rows.stock.length === 1 && r.rows.stock[0].fabric === '92', 'search finds a fabric in the stock');

/* History of everything */
r = A.soBuild(R2, { today: TODAY, win: '7', acc, gate: OFF });
const hv = r.rows.hist.map(x => x.activity);
t(['Printed fabric settled', 'Raw cutting settled', 'Printed fabric in', 'Fabric issue', 'Returned to printer', 'Fabric to cutting', 'Karigar issue', 'Karigar receive'].every(w => hv.includes(w)),
  'History holds settlements, receipts, fabric issues, returns, cutting, karigar issues and receipts: ' + [...new Set(hv)].join(' | '));
t(!r.rows.hist.some(x => x.key === 'mv/jw-b1'), 'a karigar issue is taken from the register, not doubled from the store movements');
t(r.rows.hist.filter(x => x.activity === 'Karigar receive').length === 4, 'each receipt of a row is its own line: ' + r.rows.hist.filter(x => x.activity === 'Karigar receive').length);
t(r.rows.hist.find(x => x.activity === 'Fabric issue').order === 'AMZ-30' && r.rows.hist.find(x => x.activity === 'Fabric issue').qty === 40, 'a Fabric issue keeps its order and metres');
t(!r.rows.hist.some(x => x.note === 'old'), 'the window applies to History too');
t(A.soView(r.rows.hist.find(x => x.activity === 'Karigar issue')).action === '', 'History movements are records, not buttons');
r = A.soBuild(R2, { today: TODAY, win: 'all', acc, gate: OFF });
t(r.rows.hist.some(x => x.note === 'old'), 'All dates shows the September entry');
t(A.soMoveInfo({ src: 'typed', kind: 'OUT', unit: 'pcs' }).activity === 'Pieces out' && A.soMoveInfo({ src: 'typed', kind: 'ADJUST', unit: 'm' }).stat === 'Corrected', 'movement labels');
r = A.soBuild(SRC, { today: TODAY, win: '7', acc: {}, gate: OFF, from: '2026-09-25', to: '2026-10-05' });
t(r.rows.print.length === 1 && r.rows.print[0].day === '2026-10-01' && r.rows.cut.length === 0, 'typed From / To beat the window');
r = A.soBuild(SRC, { today: TODAY, win: '7', acc: {}, gate: OFF, q: 'coral' });
t(r.rows.print.length === 1 && r.counts.print === 4, 'search narrows the list; the counts stay');

/* ---- the shelf of the Printed Fabric tab: SKU · Picture · Item · IN Stock · Issued · Received ---- */
const pcs = A.stAllRow({ key: 'pcs|S1', unit: 'pcs', sku: 'RPCRU327-1818', name: 'Ruffle Pillow Cover · Light Steel Blue', qty: 111, inQty: 248, outQty: 137, returned: 0, last: '2026-11-28T09:00:00Z' });
t(pcs.sku === 'RPCRU327-1818' && pcs.inStock === 111 && pcs.received === 248 && pcs.issued === 137 && pcs.returned === 0, 'a pieces row: SKU, shelf 111, received 248, issued 137');
const cloth = A.stAllRow({ key: 'm|CAMBRIC|AGATE GREEN', unit: 'm', sku: '', name: 'Cambric · Agate Green', qty: 350, inQty: 400, outQty: 80, returned: 30, last: '2026-11-21' });
t(cloth.sku === '' && cloth.issued === 50 && cloth.returned === 30 && cloth.inStock === 350, 'a cloth row has no SKU; returned to a printer is kept apart from Issued');

/* ---- the gate in store.js: switch, cutover, held cutting ---- */
const gsrc = st.slice(st.indexOf('const ST_GATE_FROM_DEFAULT'), st.indexOf("/** Did this PPC plan's printed stock"));
assert(gsrc.length > 200, 'gate block');
const mkG = (win, ls, cut) => {
  const store = Object.assign({}, ls || {});
  const g = { window: win, localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, x) => { store[k] = x; } }, PT: { cut: cut || [] },
    obUC: s => String(s == null ? '' : s).trim().toUpperCase(), ptIsoDate: at => (String(at || '').match(/^\d{4}-\d{2}-\d{2}/) || [''])[0], ptGet: async () => ({}) };
  vm.createContext(g); vm.runInContext(gsrc + ';this.G = { stGateOn, stGateFrom, stCutHeld, stCutHeldMap, stAccQty, stAccKey };', g); return g;
};
t(mkG({ __TEST_ERP: { mode: 'uat' } }).G.stGateOn() === true && mkG({ __TEST_ERP: { mode: 'live' } }).G.stGateOn() === false && mkG({}).G.stGateOn() === false, 'gate: ON on the UAT page, OFF in the live build and on a plain page');
t(mkG({}, { storeAcceptGate: '1' }).G.stGateOn() === true && mkG({ __TEST_ERP: { mode: 'uat' } }, { storeAcceptGate: '0' }).G.stGateOn() === false, 'gate: one browser can switch it either way');
t(mkG({}).G.stGateFrom() === '2026-11-29' && mkG({}, { storeAcceptFrom: '2026-12-05' }).G.stGateFrom() === '2026-12-05' && mkG({}, { storeAcceptFrom: 'junk' }).G.stGateFrom() === '2026-11-29', 'cutover day: default, override, junk ignored');
t(['flow/RFD-1/r.1/k#2', 'cut/c1', 'a b'].every(k => mkG({}).G.stAccKey(k) === A.soKey(k)), 'the store and the window build the same record key');
t(mkG({}).G.stAccQty({ accepted: 40, counted: 99 }) === 40 && mkG({}).G.stAccQty({ counted: 99 }) === 99 && mkG({}).G.stAccQty(null) === 0, 'accepted quantity of a record (old records have counted)');
const cuts = [{ id: 'c1', orderNo: 'AMZ-1', sku: 'rpc1', pieces: 100, addedAt: '2026-11-30T09:00:00Z' }, { id: 'c2', orderNo: 'AMZ-1', sku: 'RPC1', pieces: 50, addedAt: '2026-11-20T09:00:00Z' },
  { id: 'c3', orderNo: 'TEST-1', sku: 'RPC1', pieces: 9, addedAt: '2026-11-30T09:00:00Z' }];
const G1 = mkG({ __TEST_ERP: { mode: 'uat' } }, null, cuts);
t(Object.keys(G1.G.stCutHeldMap()).length === 0, 'held cutting is empty until the acceptances are read');
vm.runInContext('ST_ACC = {}', G1);
t(G1.G.stCutHeld('AMZ-1', 'RPC1') === 100, 'a cutting entry after the cutover is held in full until accepted; one before it, and a test order, are not');
vm.runInContext("ST_ACC = { cut_c1: { accepted: 40 } }", G1);
t(G1.G.stCutHeld('amz-1', 'rpc1') === 60, 'accepted 40 of 100: 60 still held');
vm.runInContext("ST_ACC = { cut_c1: { accepted: 100 } }", G1);
t(G1.G.stCutHeld('AMZ-1', 'RPC1') === 0, 'fully accepted: nothing held');
t(Object.keys(mkG({ __TEST_ERP: { mode: 'live' } }, null, cuts).G.stCutHeldMap()).length === 0, 'live (gate off): nothing is ever held');

/* ---- wiring (source checks) ---- */
t(/data-so-go="custom"/.test(src) && /soIssueTo\(\{ custom: true \}\)/.test(src) && /bwCustom'\)\.checked = true/.test(src), 'a Custom order issue button opens the Job Work form with Custom Order ticked, in the same tab');
t(/kind: 'OUT', unit: 'm'/.test(src) && /Only ' \+ nf\(have\)/.test(src) && /soOrdersFor\(/.test(src), 'Fabric issue writes the store OUT entry, offers only the article\'s open orders and refuses more than the shelf holds');
t(/ptPut\('pt_storeAccept\/'/.test(src) && /Write why it is returned or rejected/.test(src) && /more than the/.test(src), 'acceptance saves pt_storeAccept, needs a reason to return / reject and refuses more than is left');
t(!/switchTab|showTab\('pbase'\)|navTo\('pbase'\)/.test(src), 'no redirect to another screen');

/* ---- tolerant fabric names, fabric SKUs, article matching, one-row issue (30 Nov) ---- */
{
  const fa = src.indexOf('const SO_FAB_ALIAS'), fb = src.indexOf('/* ---- FABRIC ISSUE: printed cloth out of the store');
  const aa = src.indexOf('function soArticlesFor('), ab = src.indexOf('/** The OPEN order lines of those SKUs');
  assert(fa > 0 && fb > fa && aa > fb && ab > aa, 'fabric markers');
  const MDB = [
    { sku: 'RQL510-T', subtype: 'Twin Quilt', color: 'Queen Blue', fabric: 'Voil 92' },
    { sku: 'RQL510-Q', subtype: 'Queen Quilt', color: 'Queen Blue', fabric: 'Voil 92' },
    { sku: 'RQL510-K', subtype: 'King Quilt', color: 'Queen Blue', fabric: 'Voil 112' },
    { sku: 'SH92-QB', subtype: 'Plain Napkin', color: 'Queen  Blue', fabric: 'Sheeting 92' },
    { sku: 'RUF-QB', subtype: 'Ruffle Pillow Cover', color: 'Queen Blue', fabric: 'Cambric', ruffleFabric: 'Voil 92' },
    { sku: 'CAM-AG', subtype: 'Piping Pillow Cover', color: 'Agate Green', fabric: 'Cambric' },
  ];
  const L = (sku, fabric, brand, dir, extra) => Object.assign({ sku, colour: 'Queen Blue', fabric, brand, dir, brandName: brand === 'CPC' ? 'Cotton Print Club' : 'Ridhi', imageUrl: '' }, extra || {});
  const FS = [L('RBP-VQ-92-V', 'Voil 92', 'RBP', 'Vertical', { imageUrl: 'https://img.example/qb.jpg' }), L('CPC-VQ-92-V', 'Voil 92', 'CPC', 'Vertical'), L('RBP-S92-V', 'Sheeting 92', 'RBP', 'Vertical'),
    L('RBP-S92-H', 'Sheeting 92', 'RBP', 'Horizontal'), L('RBP-VQ-112-V', 'Voil 112', 'RBP', 'Vertical'), L('', 'Voil 92', 'RBP', 'Vertical'),
    { sku: 'RBP-CAM-AG', colour: 'Agate Green', fabric: 'Cambric', brand: 'RBP', dir: 'Vertical', imageUrl: '' }];
  const c2 = { esc: x => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), obUC: x => String(x || '').trim().toUpperCase(),
    PTG: { mdb: MDB, masters: { fabricSku: {} } }, MDBX: { custom: [] }, fsRows: () => FS };
  vm.createContext(c2);
  vm.runInContext(src.slice(fa, fb) + src.slice(aa, ab) + ';this.f = { soFabSame, soFabSkus, soFabSkuCell, soFabPicCell, soArticlesFor };', c2);
  const F = c2.f, same = (x, y) => F.soFabSame(x, y);
  t(same('92', 'Voil 92') && same('92', 'Sheeting 92') && !same('92', 'Voil 112') && same('112', 'Voil 112'), "a bare '92' is Voil 92 and Sheeting 92, never Voil 112");
  t(same('VOIL  92 ', 'voil 92') && same('400 TC', '400 Tc') && same('Waffle 30', 'Wuffle 30') && same('Chambray', 'Chamray') && !same('Cambric', 'Canvas') && !same('', 'Voil 92'), 'case, spacing and the master typos are tolerated; different cloths are not');
  let a92 = F.soArticlesFor('92', 'Queen Blue');
  t(Object.keys(a92).sort().join('|') === 'Plain Napkin|Queen Quilt|Ruffle Pillow Cover|Twin Quilt', "'92 · Queen Blue' finds the quilts (and the ruffle that uses Voil 92): " + Object.keys(a92).join('|'));
  t(a92['Twin Quilt'].join() === 'RQL510-T' && !a92['King Quilt'], 'Twin Quilt is RQL510-T; the Voil 112 King Quilt is not offered');
  t(Object.keys(F.soArticlesFor('92', 'queen blue')).length === 4 && Object.keys(F.soArticlesFor('Voil 112', 'Queen Blue')).join() === 'King Quilt', 'the colour is matched without case or double spaces; 112 finds only the King Quilt');
  t(Object.keys(F.soArticlesFor('92', 'Agate Green')).length === 0 && Object.keys(F.soArticlesFor('Cambric', 'Agate Green')).join() === 'Piping Pillow Cover', 'a cloth no master SKU uses stays empty (a real gap), Cambric Agate Green finds its SKU');
  const sk = F.soFabSkus('92', 'Queen Blue');
  t(sk.length === 4 && sk.map(x => x.sku).sort().join() === 'CPC-VQ-92-V,RBP-S92-H,RBP-S92-V,RBP-VQ-92-V', 'fabric SKUs of 92 · Queen Blue: both brands and both directions, not Voil 112, not the blank one: ' + sk.map(x => x.sku).join());
  t(F.soFabSkus('Cambric', 'Agate Green').length === 1 && F.soFabSkus('Cambric', 'Nobody').length === 0, 'a colour with one fabric SKU gets one; an unknown colour none');
  const cell = F.soFabSkuCell({ fabric: '92', colour: 'Queen Blue' });
  t(/RBP-VQ-92-V/.test(cell) && /\+1 more/.test(cell) && /Cotton Print Club/.test(cell), 'four fabric SKUs: three chips and +1 more, brand in the tooltip');
  t(/muted/.test(F.soFabSkuCell({ fabric: 'Duck', colour: 'Red' })) && !/RBP|CPC/.test(F.soFabSkuCell({ fabric: 'Duck', colour: 'Red' })), 'no fabric SKU: a blank dash, not an error');
  t(/<img src="https:\/\/img.example\/qb.jpg"/.test(F.soFabPicCell({ fabric: '92', colour: 'Queen Blue' })) && F.soFabPicCell({ fabric: 'Cambric', colour: 'Agate Green' }) === '', 'the picture is the fabric SKU\'s own; none when it has none');
  t(/rowMode = !!pre\.fabric/.test(src) && /readonly: true, span: true/.test(src), 'the dialog has a row mode with a read-only cloth field');
  t(/const z = rowMode \? sel : cloth\.find/.test(src) && /No article in the master uses this cloth/.test(src), 'a row issue is for that cloth only (no cloth list)');
}

/* ---- return after QC (Ravi, 30 Nov: "QC check karne ke baad pata chalta hai ki fabric reject hai, to baad me bhi return kar sakte hain") ---- */
{
  const mv = (id, o) => Object.assign({ src: 'printer', id, unit: 'm', qty: 120, fabric: 'Cambric', colour: 'Agate Green', sku: '', printer: 'RBP-Bagru', remark: 'AMZ-1', date: '2026-11-27', at: '2026-11-27T10:00:00Z' }, o || {});
  const ret = (ref, q) => ({ src: 'typed', kind: 'RETURN', id: 'rt' + ref + q, ref, qty: -q, unit: 'm', date: '2026-11-29', at: '2026-11-29T10:00:00Z', remark: 'AMZ-1 · After QC · pilling' });
  const run = (moves, accx) => A.soBuild({ vlog: [], cut: [], base: [], ready: [], stock: [], moves }, { today: TODAY, win: '7', acc: accx || {}, gate: OFF });
  let q = run([mv('d1')]);
  t(q.rows.retq.length === 1 && q.rows.retq[0].qty === 120 && q.counted === undefined && q.counts.retq === 1, 'an accepted 120 m delivery can go back as a whole');
  q = run([mv('d1'), ret('d1', 50)]);
  t(q.rows.retq.length === 1 && q.rows.retq[0].qty === 70 && q.rows.retq[0].returned === 50 && q.rows.retq[0].counted === 120, 'after 50 m went back, 70 m are left on the shelf; counted and returned are shown');
  q = run([mv('d1'), ret('d1', 50), ret('d1', 70)]);
  t(q.rows.retq.length === 0, 'a delivery with nothing left is not offered again (cannot return more than is left)');
  q = run([mv('d1', { at: '2026-09-01T10:00:00Z', date: '2026-09-01' }), mv('d2', { qty: 0 }), mv('d3', { src: 'typed' })]);
  t(q.rows.retq.length === 0, 'a delivery older than 30 days, an empty one and a typed entry are not offered');
  q = run([mv('d1', { at: '2026-11-20T10:00:00Z', date: '2026-11-20' }), mv('d2', { at: '2026-11-28T10:00:00Z', date: '2026-11-28' })]);
  t(q.rows.retq.map(x => x.key).join() === 'd2,d1', 'newest delivery first');
  const rw = A.soView(q.rows.retq[0]);
  t(rw.action === 'Return' && /can go back/.test(rw.status), 'the row says Return');
  t(A.soAccWords({ accepted: 100, afterQc: 30 }, 'm') === 'accepted 100 m · returned after QC 30 m', 'the acceptance record shows returned after QC');
  const pen = A.soPending(120, { accepted: 120, afterQc: 30 });
  t(pen === 0 && A.soAccStatus({ accepted: 120, afterQc: 30 }, 120) === 'accepted', 'returning after QC does not reopen the acceptance');
  t(A.soMoveInfo({ src: 'typed', kind: 'RETURN', unit: 'm', printer: 'RBP', remark: 'AMZ-1 · After QC · pilling' }).activity === 'Returned to printer after QC' && A.soMoveInfo({ src: 'typed', kind: 'RETURN', unit: 'm', printer: 'RBP', remark: 'wrong lot' }).activity === 'Returned to printer', 'History says returned after QC');
}
t(src.includes("show('stToolCard', tab !== 'accept')") && !/Ready for Job Work/.test(src.slice(src.indexOf('soRender'))), 'the Acceptance tab has no toolbar and no Ready for Job Work card');
t(['Accept', 'Part', 'Return', 'Reject'].every(w => src.includes("'" + w + "'")) && /data-so-ret=/.test(st), 'four buttons per acceptance row and a Return on the Printed Fabric row');
/* ---- SPEED (30 Nov: the UAT showed "Page Unresponsive": the held-cutting map was rebuilt for every order line, 3,000 x a 30,000-row walk) ---- */
{
  const cutS = (s, from, to) => { const i = s.indexOf(from); assert(i >= 0, 'missing ' + from); const j = s.indexOf(to, i); assert(j > i, 'missing end ' + to); return s.slice(i, j); };
  const so = src.replace(/\r\n/g, '\n');
  const PT = { cut: [] }, ACC = {}, fsk = [];
  for (let i = 0; i < 30000; i++) PT.cut.push({ id: 'c' + i, orderNo: 'AMZ-' + (i % 300), sku: 'SKU' + (i % 3000), pieces: 10 + (i % 40), addedAt: '2026-11-' + String(1 + (i % 29)).padStart(2, '0') + 'T08:00:00Z' });
  for (let i = 0; i < 600; i++) ACC['cut_c' + i] = { accepted: 5 };
  const FABS = ['Voil 92', 'Voil 112', 'Sheeting 92', 'Cambric', 'Canvas', 'Sheeting 62', 'Sheeting 38', '400 Tc'];
  for (let i = 0; i < 2000; i++) fsk.push({ sku: 'F' + i, fabric: FABS[i % 8], colour: 'Colour ' + (i % 240), brand: 'RBP', imageUrl: '' });
  let fsCalls = 0;
  const c2 = { PT, PTG: { mdb: [], masters: { fabricSku: {} } }, ACC_INIT: ACC, console, localStorage: { getItem: k => (k === 'storeAcceptGate' ? '1' : null) }, obUC: s => String(s || '').trim().toUpperCase(),
    ptDtMs: v => Date.parse(v) || 0, fsRows: () => { fsCalls++; return fsk; } };
  vm.createContext(c2);
  vm.runInContext("var ptIsoDate = v => { const ms = ptDtMs(v); return ms ? new Date(ms).toISOString().slice(0, 10) : ''; }; var ST_GATE_FROM_DEFAULT = '2026-11-29';", c2);
  const stCode = cutS(st, 'let ST_ACC = null;', 'async function stAccLoad').replace('let ST_ACC = null;', 'var ST_ACC = ACC_INIT;').replace('let ST_ACC_BUSY = false;', '').replace('const ST_GATE_FROM_DEFAULT', 'var _x');
  vm.runInContext(stCode + '\n' + cutS(st, 'function stCutHeld(', '/** Did this PPC plan'), c2);
  vm.runInContext(cutS(so, 'const SO_FAB_ALIAS', 'const soFabSkuTip').replace(/\blet SO_FSK\b/, 'var SO_FSK') + ';this.api = { stCutHeld, stCutHeldMap, soFabSkus };', c2);
  const X = c2.api, T0 = () => process.hrtime.bigint(), ms = t0 => Number(process.hrtime.bigint() - t0) / 1e6;
  let t0 = T0(), tot = 0;
  for (let i = 0; i < 3000; i++) tot += X.stCutHeld('AMZ-' + (i % 300), 'SKU' + (i % 3000));
  t(ms(t0) < 3000 && tot > 0, 'held pieces for 3,000 order lines over 30,000 cuts stay fast (was minutes): ' + ms(t0).toFixed(0) + ' ms');
  t(X.stCutHeldMap() === X.stCutHeldMap(), 'the held map is built once and shared until the cuts or acceptances change');
  t0 = T0(); let n = 0;
  for (let r = 0; r < 3; r++) for (let i = 0; i < 700; i++) { n += X.soFabSkus(FABS[i % 8], 'Colour ' + (i % 240)).length; X.soFabSkus(FABS[i % 8], 'Colour ' + (i % 240)); }
  t(ms(t0) < 500 && n > 0, '700 shelf rows x 2 cells x 3 redraws match fabric SKUs inside the budget: ' + ms(t0).toFixed(0) + ' ms');
  t(fsCalls === 1, 'the fabric-SKU catalogue is read once, not per row: ' + fsCalls);
}
console.log(ok + ' passed, 0 failed');
