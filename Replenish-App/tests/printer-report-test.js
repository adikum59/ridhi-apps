/* PRINTER REPORT (Ravi, 12 Dec 2026): the office's Excel of one printer's open lines, in the layout of his sheet.
 *   node tests/printer-report-test.js        (PRP_SRC=<file> runs another copy of printer-report.js; tests/teeth/teeth-printer-report.js)
 * The whole of printer-report.js runs against stubs; the helpers it shares with other screens (the line list, the order key, the
 * channel names, Excel's day numbers, the column letters) are cut out of their own files.
 * What must hold:
 *   - only open lines: cancelled lines and orders, test orders and lines received in full are left out;
 *   - one row per sales order, Ordered and To receive shared out by what each asked for, pieces whole, adding up to the line;
 *   - SKU, sales order date and channel come from the order book line behind the printer line; a cloth line of two SKUs names both;
 *   - Printer Open Order is the day (in India) the printer marked that sales order's cloth received, blank while it has not come;
 *   - Category is the Revenue target A/B/C/D of the SKU;
 *   - the sheet: printer name on row 1, the headings of Ravi's sheet in his order on row 3;
 *   - the button is the office's only, and a click with nothing open makes no file. */
const fs = require('fs'), path = require('path');
const rd = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const APP = path.join(__dirname, '..', 'src', 'app');
const PRP = rd(process.env.PRP_SRC || path.join(APP, 'vendors/portal/printer-report.js'));
const line = (src, head) => { const i = src.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return src.slice(i, src.indexOf('\n', i)) + '\n'; };
const VO = rd(path.join(APP, 'vendors/orders/vendor-orders.js')), VP = rd(path.join(APP, 'vendors/portal/vendor-portal.js'));
const FC = rd(path.join(APP, 'flow/flow-core.js')), FR = rd(path.join(APP, 'flow/flow-report.js')), SO = rd(path.join(APP, 'shopify/imported-orders-bulk.js'));
const SHARED = [line(VO, 'const voLines ='), line(VP, 'const vpToReceive ='), line(VP, 'const vpColour ='), line(FC, 'const flowKey ='),
  line(FR, 'const FLOW_REP_CHANNEL ='), line(FR, 'const flowRepChannel ='), line(FR, 'const flowRepSerial ='), line(SO, 'const soColName =')].join('');

let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? ' — ' + JSON.stringify(d) : '')); } };

/* ---- the business set-up, in words ---- */
const amazonOrder = (no, sku, date) => ({ orderNo: no, sku, orderDate: date, src: '' });
const clothChallan = (no, orderNo, receivedAt) => ({ c: { no, lines: [{ orderNo }], received: receivedAt ? { at: receivedAt } : null } });
/** A printer order (VPO) with its lines. A line: { sku, qty, got (received so far), forOrders, parts, color, cancelled }. */
const printerOrder = (vpo, lines, more) => Object.assign({ id: vpo, orderNo: vpo, orderType: 'cut', lines }, more || {});

function load(o) {
  o = o || {};
  const els = { vpPrintRep: { disabled: false, textContent: 'Printer report (Excel)', classList: { hidden: null, toggle(c, on) { this.hidden = on; } } } };
  const said = [], files = [];
  const ctx = {
    VP: Object.assign({ code: 'VND002', name: 'Choudhary Hand Block', tab: 'bulk', viewAs: true, rows: o.orders || [] }, o.vp || {}),
    PTG: { ob: o.ob === undefined ? [] : o.ob }, PCL: { err: o.clothErr || '' }, $: id => els[id],
    obUC: s => String(s || '').toUpperCase(), toast: m => said.push(m), dToday: () => '2026-12-12',
    vprOn: () => !o.printerSignIn, voParts: l => l.parts || [], vprKeys: l => [...new Set((l.parts || []).map(p => String(p).split('|')[0]))],
    vpOrdOf: (x, l) => +l.qty || 0, vpRecvOf: l => ({ qty: +l.got || 0 }), vpIsShop: x => !!x.shop,
    vprFabricOf: (x, l) => ({ cloth: l.fabric || '' }), ptIsoDate: d => { const m = String(d || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : String(d || ''); },
    pclForLine: (x, l) => l.cloth || [], replRowMap: () => o.repl || {},
    ptNeed: async () => {}, pclLoad: async () => {}, flowRepXlsx: sheets => { files.push(sheets); return 'bytes'; },
    document: { createElement: () => ({ click() {} }) }, URL: { createObjectURL: () => 'blob:', revokeObjectURL() {} }, Blob: function () {}, setTimeout: () => {},
    console: { warn() {} },
  };
  const names = Object.keys(ctx);
  const A = new Function(...names, SHARED + PRP + '\nreturn { prpSync, prpDownload, prpRows, prpLookups, prpShare, prpSheet, prpClothDay, prpIndiaDay, PRP_COLS };')(...names.map(k => ctx[k]));
  return Object.assign(A, { els, said, files, ctx });
}
const rowsOf = o => { const A = load(o); return A.prpRows(A.ctx.VP.rows, A.prpLookups()); };

(async () => {
  /* ---- sharing a figure out ---- */
  {
    const A = load();
    ok('10 pcs for orders of 5 and 5: 5 and 5', JSON.stringify(A.prpShare(10, [5, 5], true)) === '[5,5]', A.prpShare(10, [5, 5], true));
    ok('9 pcs for orders of 1 and 1: whole pieces that add up to 9', (s => s.every(Number.isInteger) && s[0] + s[1] === 9)(A.prpShare(9, [1, 1], true)), A.prpShare(9, [1, 1], true));
    ok('10 pcs for 3 equal orders: 4, 3, 3 (adds up, no fractions)', JSON.stringify(A.prpShare(10, [1, 1, 1], true).slice().sort().reverse()) === '[4,3,3]', A.prpShare(10, [1, 1, 1], true));
    ok('9.08 m for orders of 2 and 1: two decimals, adding up to 9.08', (s => Math.round((s[0] + s[1]) * 100) === 908 && s[0] === 6.05)(A.prpShare(9.08, [2, 1], false)), A.prpShare(9.08, [2, 1], false));
    ok('no quantity on the sales orders: equal shares', JSON.stringify(A.prpShare(6, [0, 0], true)) === '[3,3]', A.prpShare(6, [0, 0], true));
    ok('one sales order takes the whole figure', JSON.stringify(A.prpShare(7.5, [3], false)) === '[7.5]');
    ok('0 shares out as 0', JSON.stringify(A.prpShare(0, [1, 1], true)) === '[0,0]');
  }

  /* ---- which lines are open ---- */
  {
    const open = { sku: 'CPC002-120R', qty: 10, got: 0, forOrders: [{ orderNo: 'AMZ-01122026-01-SEA', qty: 10 }] };
    const rows = rowsOf({ orders: [
      printerOrder('VPO-1', [open, Object.assign({}, open, { cancelled: true }), Object.assign({}, open, { got: 10 })]),
      printerOrder('VPO-2', [open], { status: 'Cancelled' }), printerOrder('VPO-3', [open], { test: true })] });
    ok('only the open line of a live order is listed (cancelled line, received in full, cancelled order and test order left out)', rows.length === 1 && rows[0].vpo === 'VPO-1', rows.length);
    ok('…part received: To receive is what is still owed', rowsOf({ orders: [printerOrder('VPO-1', [Object.assign({}, open, { got: 4 })])] })[0].toReceive === 6);
    ok('…received more than ordered is not open', !rowsOf({ orders: [printerOrder('VPO-1', [Object.assign({}, open, { got: 11 })])] }).length);
    ok('…nothing open: no rows', !rowsOf({ orders: [] }).length);
  }

  /* ---- one row per sales order ---- */
  {
    const l = { sku: 'CPC002-121', qty: 15, got: 3, color: 'Olive Green', fabric: 'Sheeting 82',
      forOrders: [{ orderNo: 'AMZ-06122026-01-SEA', qty: 10 }, { orderNo: 'SPY-08122026-02', qty: 5 }],
      parts: ['AMZ-06122026-01-SEA__CPC002-121|print', 'SPY-08122026-02__CPC002-121|print'] };
    const ob = [amazonOrder('AMZ-06122026-01-SEA', 'CPC002-121', '06/12/2026'), amazonOrder('SPY-08122026-02', 'CPC002-121', '09/12/2026')];
    const rows = rowsOf({ orders: [printerOrder('VPO-261206-QPA', [l])], ob, repl: { 'CPC002-121': { category: 'B' } } });
    ok('a line for two sales orders is two rows', rows.length === 2, rows.length);
    ok('…Ordered shared by what each asked for: 10 and 5', rows[0].ordered === 10 && rows[1].ordered === 5, rows.map(r => r.ordered));
    ok('…To receive (12) shared the same way: 8 and 4, adding up to the line', rows[0].toReceive === 8 && rows[1].toReceive === 4, rows.map(r => r.toReceive));
    ok('…each row its own sales order, date and channel', rows[0].so === 'AMZ-06122026-01-SEA' && rows[0].soDate === '2026-12-06' && rows[0].channel === 'Amazon'
      && rows[1].so === 'SPY-08122026-02' && rows[1].soDate === '2026-12-09', rows);
    ok('…print name, fabric, VPO and category on every row', rows.every(r => r.print === 'Olive Green' && r.fabric === 'Sheeting 82' && r.vpo === 'VPO-261206-QPA' && r.cat === 'B'), rows);
    ok('…S.no counts 1, 2 in sales order date order', rows[0].no === 1 && rows[1].no === 2);
    ok('…unit pcs on a cut order', rows.every(r => r.unit === 'pcs'));
  }
  {
    /* the newer order's number sorts first by letter (AMZ before B2B), so only the date can put B2B first */
    const a = { sku: 'X1', qty: 5, got: 0, forOrders: [{ orderNo: 'AMZ-10122026-01', qty: 5 }], parts: ['AMZ-10122026-01__X1|p'] };
    const b = { sku: 'X2', qty: 5, got: 0, forOrders: [{ orderNo: 'B2B-01122026-01', qty: 5 }], parts: ['B2B-01122026-01__X2|p'] };
    const rows = rowsOf({ orders: [printerOrder('VPO-9', [a, b])], ob: [amazonOrder('AMZ-10122026-01', 'X1', '10/12/2026'), amazonOrder('B2B-01122026-01', 'X2', '01/12/2026')] });
    ok('oldest sales order first, whatever the printer order or the order number says', rows[0].so === 'B2B-01122026-01' && rows[0].no === 1 && rows[1].no === 2, rows.map(r => r.so));
  }

  /* ---- SKU and channel ---- */
  {
    const cloth = { sku: 'CPCF020', qty: 9.08, got: 0, forOrders: [{ orderNo: 'AMZ-01122026-01-SEA', qty: 8 }],
      parts: ['AMZ-01122026-01-SEA__CPC-PIL-16|cloth', 'AMZ-01122026-01-SEA__CPC-PIL-18|cloth', 'AMZ-01122026-01-SEA__CPC-PIL-18|ruffle'] };
    const ob = [amazonOrder('AMZ-01122026-01-SEA', 'CPC-PIL-16', '02/12/2026'), amazonOrder('AMZ-01122026-01-SEA', 'CPC-PIL-18', '02/12/2026')];
    const r = rowsOf({ orders: [printerOrder('VPO-261202-DVZ', [cloth], { orderType: 'running' })], ob, repl: { 'CPC-PIL-16': { category: 'A' }, 'CPC-PIL-18': { category: 'C' } } })[0];
    ok('a cloth line for two product SKUs names both, not the fabric SKU', r.sku === 'CPC-PIL-16, CPC-PIL-18', r.sku);
    ok('…mixed categories are both listed', r.cat === 'A, C', r.cat);
    ok('…running cloth is in metres, to two decimals', r.unit === 'm' && r.ordered === 9.08 && r.toReceive === 9.08, r);
    const noBook = rowsOf({ orders: [printerOrder('VPO-261202-DVZ', [cloth], { orderType: 'running' })], ob: null })[0];
    ok('…without the order book: the printer line\'s own SKU, no date, channel still from the order number', noBook.sku === 'CPCF020' && noBook.soDate === '' && noBook.channel === 'Amazon', noBook);
  }
  {
    const b2b = rowsOf({ orders: [printerOrder('VPO-5', [{ sku: 'B1', qty: 2, got: 0, forOrders: [{ orderNo: 'B2B-0912-01', qty: 2 }] }])] })[0];
    ok('a B2B sales order is channel B2B', b2b.channel === 'B2B', b2b.channel);
    const shop = rowsOf({ orders: [printerOrder('VPO-6', [{ sku: 'S1', qty: 1, got: 0, shopRef: '#9082' }], { shop: true })] })[0];
    ok('a Shopify line names its own order and channel Shopify', shop.so === '#9082' && shop.channel === 'Shopify', shop);
    const old = rowsOf({ orders: [printerOrder('VPO-7', [{ sku: 'O1', qty: 3, got: 0 }], { channel: 'Amazon FBA' })] })[0];
    ok('an old line with no sales order: blank order number, the printer order\'s own channel, full quantity', old.so === '' && old.channel === 'Amazon FBA' && old.ordered === 3, old);
  }

  /* ---- the day the printer got the cloth ---- */
  {
    const A = load();
    ok('a moment late in the evening world time is the next day in India', A.prpIndiaDay('2026-12-01T20:00:00Z') === '2026-12-02');
    ok('…early morning world time is the same day', A.prpIndiaDay('2026-12-01T05:00:00Z') === '2026-12-01');
    const l = { cloth: [clothChallan('RFD-2', 'AMZ-1', '2026-12-05T06:00:00Z'), clothChallan('RFD-1', 'AMZ-1', '2026-12-03T06:00:00Z'),
      clothChallan('RFD-3', 'AMZ-2', '2026-12-01T06:00:00Z'), clothChallan('RFD-4', 'AMZ-1', null)] };
    ok('the first day the cloth for that sales order came', A.prpClothDay({}, l, 'AMZ-1') === '2026-12-03', A.prpClothDay({}, l, 'AMZ-1'));
    ok('…another sales order\'s cloth does not count', A.prpClothDay({}, l, 'AMZ-2') === '2026-12-01');
    ok('…cloth still in transit: blank', A.prpClothDay({}, { cloth: [clothChallan('RFD-4', 'AMZ-1', null)] }, 'AMZ-1') === '');
    ok('…no cloth sent yet: blank (the line is still listed)', A.prpClothDay({}, {}, 'AMZ-1') === '' && rowsOf({ orders: [printerOrder('V', [{ sku: 'Z', qty: 1, got: 0 }])] }).length === 1);
  }

  /* ---- the sheet ---- */
  {
    const A = load();
    const rows = rowsOf({ orders: [printerOrder('VPO-1', [{ sku: 'K1', qty: 4, got: 1, forOrders: [{ orderNo: 'AMZ-1', qty: 4 }], parts: ['AMZ-1__K1|p'],
      cloth: [clothChallan('RFD-1', 'AMZ-1', '2026-12-02T06:00:00Z')] }])], ob: [amazonOrder('AMZ-1', 'K1', '01/12/2026')] });
    const sh = A.prpSheet('Choudhary Hand Block', rows, 'note');
    ok('row 1 is the printer name', sh.rows[0][0].v === 'Printer Name: Choudhary Hand Block');
    const want = ['S.no', 'Sales Order Number', 'SKU', 'Print Name', 'Buyer Channel', 'Fabric Quality', 'Ordered (Mtr/Pcs)', 'To receive (Mtr/Pcs)', 'Unit',
      'Sales Order Date', 'Printer Open Order', 'VPO Number', 'Category Bucket'];
    ok('row 3 has the headings of Ravi\'s sheet in his order', JSON.stringify(sh.rows[2].map(c => c.v)) === JSON.stringify(want), sh.rows[2].map(c => c.v));
    const r = sh.rows[3], at = h => r[want.indexOf(h)];
    ok('dates are real Excel dates (1 Dec 2026 = 46357)', at('Sales Order Date').v === 46357 && at('Printer Open Order').v === 46358, [at('Sales Order Date').v, at('Printer Open Order').v]);
    ok('quantities are numbers', at('Ordered (Mtr/Pcs)').v === 4 && at('To receive (Mtr/Pcs)').v === 3);
    ok('the filter starts on the headings and ends on the last row', sh.filter === 'A3:M4', sh.filter);
    ok('rows 1 and 2 run across the sheet', sh.merges.includes('A1:M1') && sh.merges.includes('A2:M2'));
  }

  /* ---- the button ---- */
  {
    const A = load(); A.prpSync();
    ok('the office looking at a printer sees the button', A.els.vpPrintRep.classList.hidden === false);
    const P = load({ printerSignIn: true }); P.prpSync();
    ok('the printer\'s own sign-in does not', P.els.vpPrintRep.classList.hidden === true);
    const R = load({ vp: { tab: 'rfd' } }); R.prpSync();
    ok('the RFD tab has no order lines: no button', R.els.vpPrintRep.classList.hidden === true);
  }
  {
    const A = load({ orders: [] });
    await A.prpDownload();
    ok('nothing open: says so and makes no file', !A.files.length && /No open line for Choudhary Hand Block/.test(A.said[0]), A.said);
    ok('…and the button is ready again', A.els.vpPrintRep.disabled === false && A.els.vpPrintRep.textContent === 'Printer report (Excel)');
  }
  {
    const A = load({ orders: [printerOrder('VPO-1', [{ sku: 'K1', qty: 2, got: 0, forOrders: [{ orderNo: 'AMZ-1', qty: 2 }] }])], ob: null, clothErr: 'denied' });
    await A.prpDownload();
    const note = A.files[0] && A.files[0][0].rows[1][0].v;
    ok('a file with one sheet comes', A.files.length === 1 && A.files[0].length === 1);
    ok('…and an unread order book or cloth list is said on row 2', /could not read the order book \(sales order dates\) and cloth received dates/.test(note), note);
  }
  {
    const A = load({ orders: [printerOrder('VPO-1', [{ sku: 'K1', qty: 2, got: 0 }])] });
    A.els.vpPrintRep.disabled = true;
    await A.prpDownload();
    ok('a second press while the first is working makes no second file', !A.files.length);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
