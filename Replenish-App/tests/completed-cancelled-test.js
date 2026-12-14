/* COMPLETED SHOWS CANCELLED LINES IN EVERY VIEW (Ravi, 14 Dec: A R Textile Printer's Completed tab said (1) and drew nothing).
 * Completed counts a cancelled line as finished, but the order sheet, By product and Colour board leave cancelled lines out, so
 * those three views end with a plain list of them; By order and Every line already show them in place.
 *   node tests/completed-cancelled-test.js
 * The real functions are cut out of src/ (vendor-portal.js) and run against a made-up printer, today = 14 Dec 2026. */
const fs = require('fs'), path = require('path');
const VPS = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'vendors', 'portal', 'vendor-portal.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = name => { const i = VPS.indexOf('function ' + name + '('); if (i < 0) throw new Error(name + ' not found'); return VPS.slice(i, VPS.indexOf('\n}', i) + 2); };
const line = head => { const i = VPS.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return VPS.slice(i, VPS.indexOf('\n', i)) + '\n'; };
const PARTS = [line('const VP_VIEWS_WITHOUT_CANCELLED ='), line('const vpViewDropsCancelled ='), cut('vpCancelledTable'), line('const vpColour ='),
  line('const vpQty =')].join('\n');
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); } };

function load(view) {
  const els = { vpView: { value: view } };
  const ctx = {
    $: id => els[id], esc: s => String(s == null ? '' : s), nf: n => String(n), dShow: iso => iso.split('-').reverse().join('/'),
    voLines: o => o.lines, vpLineOn: () => false, voLineMatches: () => true, vpQOk: () => true, voWant: l => l.due || '',
    vpSheetTable: (cols, body) => `<table><thead>${cols.join('|')}</thead>${body}</table>`,
  };
  return new Function(...Object.keys(ctx), PARTS + '\nreturn { vpViewDropsCancelled, vpCancelledTable };')(...Object.values(ctx));
}
/* The real case: a running-fabric order, one line cancelled, the rest still open. */
const o = { id: 'o1', orderNo: 'VPO-261029-BUA', orderType: 'running', lines: [
  { sku: 'CPCF015', fabricType: 'Cambric', color: 'Jade Green', printDirection: 'Vertical', meters: 1, due: '2026-11-01', cancelled: true },
  { sku: 'CPCF016', fabricType: 'Cambric', color: 'Red', meters: 5 },
] };

for (const v of ['sheet', 'product', 'board']) ok(`View "${v}" leaves cancelled lines out, so Completed lists them itself`, load(v).vpViewDropsCancelled());
for (const v of ['orders', 'lines', '']) ok(`View "${v || 'table'}" already shows them in place: no second list`, !load(v).vpViewDropsCancelled());

const t = load('product').vpCancelledTable([o], {});
ok('one cancelled line: said in words', /1 cancelled line</.test(t) && !/1 cancelled lines/.test(t), t);
ok('…with order, SKU, colour, direction, quantity and its date, marked cancelled',
  /VPO-261029-BUA/.test(t) && /CPCF015/.test(t) && /Jade Green/.test(t) && /Vertical/.test(t) && />1 m</.test(t) && /01\/11\/2026/.test(t) && />cancelled</.test(t), t);
ok('…and not the live line of the same order', !/CPCF016/.test(t));
ok('nothing cancelled: no list, not an empty box', load('product').vpCancelledTable([{ id: 'o2', lines: [{ sku: 'X', qty: 2 }] }], {}) === '');
const cut2 = { id: 'o3', orderNo: 'VPO-3', orderType: 'cut', lines: [{ sku: 'C-1', articleType: 'Tablecloth', size: '60x60', qty: 4, cancelled: true }, { sku: 'C-2', qty: 1, cancelled: true }] };
const t2 = load('board').vpCancelledTable([cut2], {});
ok('a cut order: pieces, article and size; two lines read "2 cancelled lines"', /2 cancelled lines/.test(t2) && />4 pcs</.test(t2) && /Tablecloth · 60x60/.test(t2), t2);

/* wired into the Completed tab, and only there */
ok('Completed draws the list after the chosen view, for printer orders (not Shopify ones, whose table shows cancelled lines itself)',
  /doneTab \? \(rows\.some\(o => !vpIsShop\(o\)\) \? vpViewOf\(rows\.filter\(o => !vpIsShop\(o\)\), f\) \+ \(vpViewDropsCancelled\(\) \? vpCancelledTable\(rows\.filter\(o => !vpIsShop\(o\)\), f\) : ''\)/.test(VPS));
ok('the Bulk, Custom and Vendor sent tabs never draw it', (VPS.match(/vpCancelledTable\(/g) || []).length === 2);   // its definition and the one Completed call

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
