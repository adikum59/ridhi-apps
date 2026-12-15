/* AN ORDER CUT DOWN → THE PRINTERS' PAPERS FOLLOW. node tests/qty-trim-papers-test.js
 * ordQtyTrimPatch is cut out of src/app/orders/quantity-trim-papers.js and run on the shapes of SPY-08122026-02 (15 Dec). */
const fs = require('fs'), path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'orders', 'quantity-trim-papers.js'), 'utf8').replace(/\r\n/g, '\n');
const trim = new Function(SRC + '\nreturn ordQtyTrimPatch;')();
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); } };
const O = 'SPY-08122026-02', K = k => O + '__' + k;
const base = () => ({
  orderNo: O, sku: 'CPC-02', to: 66, by: 'ravi@x', now: 'T',
  ppc: { [K('CPC-02')]: { qty: 110, fabric: { perPc: 2.35, metres: 258.5 } }, [K('CPCRU035-120')]: { qty: 20 }, [K('CPCRU035-12R')]: { qty: 15 } },
  po: { 'PRN-1': { items: { [K('CPC-02')]: { pcs: 110 } } }, 'PRN-T': { test: true, items: { [K('CPC-02')]: { pcs: 110 } } } },
  vo: [{ vendorCode: 'VND003', id: 'v1', orderNo: 'VPO-A', status: 'Placed', lines: [
    { lineId: 'l1', kind: 'cut', flowKey: K('CPC-02'), flowPart: K('CPC-02') + '|sku', qty: 110, forOrders: [{ orderNo: O, qty: 110 }, { orderNo: 'OTHER', qty: 5 }] },
    { lineId: 'l2', kind: 'cut', flowKey: K('CPC-06'), flowPart: K('CPC-06') + '|sku', qty: 10 }] }],
  chIndex: {}
});
let r = trim(base());
ok('plan qty', r.patch[`pt_ppc/${K('CPC-02')}/qty`] === 66);
ok('plan metres follow', r.patch[`pt_ppc/${K('CPC-02')}/fabric/metres`] === 155.1, JSON.stringify(r.patch));
ok('plan stamped', r.patch[`pt_ppc/${K('CPC-02')}/editedBy`] === 'ravi@x' && !!r.patch[`pt_ppc/${K('CPC-02')}/editedWhy`]);
ok('print order item', r.patch[`pt_flowPrintOrders/PRN-1/items/${K('CPC-02')}/pcs`] === 66);
ok('test print order untouched', !Object.keys(r.patch).some(k => k.includes('PRN-T')));
ok('vendor cut line', r.patch['pt_vendorOrders/VND003/v1/lines/0/qty'] === 66);
ok('forOrders: this order only', JSON.stringify(r.patch['pt_vendorOrders/VND003/v1/lines/0/forOrders']) === JSON.stringify([{ orderNo: O, qty: 66 }, { orderNo: 'OTHER', qty: 5 }]));
ok('another SKU on the same vendor order untouched', !Object.keys(r.patch).some(k => k.includes('/lines/1/')));
let b = base(); b.chIndex = { [K('CPC-02')]: { no: 'RFD-1' } }; r = trim(b);
ok('cloth on a challan keeps its metres', r.patch[`pt_ppc/${K('CPC-02')}/fabric/metres`] === undefined && r.patch[`pt_ppc/${K('CPC-02')}/qty`] === 66);
b = base(); b.vo[0].vSent = { a: { lineId: 'l1', qty: 80 } }; r = trim(b);
ok('never below what the printer sent', r.patch['pt_vendorOrders/VND003/v1/lines/0/qty'] === 80);
b = base(); b.vo[0].flowProg = { items: { [K('CPC-02')]: { given: 70, back: 70 } } }; r = trim(b);
ok('never below what was given', r.patch['pt_vendorOrders/VND003/v1/lines/0/qty'] === 70);
b = base(); b.vo[0].lines[0].dispatchedQty = 5; r = trim(b);
ok('line with deliveries left alone and said', r.patch['pt_vendorOrders/VND003/v1/lines/0/qty'] === undefined && r.said.some(s => /deliveries/.test(s)));
b = base(); b.vo[0].status = 'Cancelled'; r = trim(b);
ok('cancelled vendor order left alone', !Object.keys(r.patch).some(k => k.startsWith('pt_vendorOrders')));
b = base(); b.to = 110; ok('same quantity changes nothing', Object.keys(trim(b).patch).length === 0);
b = base(); b.to = 200; ok('going up changes nothing', Object.keys(trim(b).patch).length === 0);
b = base(); b.ppc = {}; ok('no plan changes nothing', Object.keys(trim(b).patch).length === 0);
b = base(); b.po['PRN-1'].items[K('CPC-02')].pcs = 40; ok('a print order already below the new figure is not raised', trim(b).patch[`pt_flowPrintOrders/PRN-1/items/${K('CPC-02')}/pcs`] === undefined);
/* running cloth lines */
b = base(); b.sku = 'CPCRU035-120'; b.to = 12;
b.vo = [{ vendorCode: 'VND003', id: 'v9', orderNo: 'VPO-R', status: 'Placed', lines: [
  { lineId: 'r1', kind: 'running', meters: 92.9, flowPart: K('CPCRU035-120') + '|body+' + K('CPCRU035-12R') + '|body', forOrders: [{ orderNo: O, qty: 35 }] }] }];
r = trim(b);
ok('running line in proportion (35 → 27 pcs)', r.patch['pt_vendorOrders/VND003/v9/lines/0/meters'] === 71.67 && r.patch['pt_vendorOrders/VND003/v9/lines/0/forOrders'][0].qty === 27, JSON.stringify(r.patch));
b.vo[0].flowProg = { items: { [K('CPCRU035-120')]: { given: 80 } } }; r = trim(b);
ok('running line never below the cloth given', r.patch['pt_vendorOrders/VND003/v9/lines/0/meters'] === 80);
b.vo[0].flowProg = { items: { [K('CPCRU035-120')]: { given: 95 } } }; r = trim(b);
ok('given more than the line holds → left alone', r.patch['pt_vendorOrders/VND003/v9/lines/0/meters'] === undefined);
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
