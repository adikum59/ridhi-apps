/* BULK UPLOAD: A ROW WITH A PROBLEM IS LEFT OUT, NOT THE WHOLE FILE; AMAZON AUTO DELIVERY DATE (Ravi, 1 Dec 2026:
 * "jo masterdata me available h unka sales order create ho jay" + an error file downloaded for the rest; "amazon ke
 * liye sales month march 27 select karu and sea select karu to auto delivery date march 2027 se 90 din pahle ki auto
 * fill ho and manually bhi add kar sakoon, air select karu to one month pahle ka auto select ho").
 *   node tests/so-upload-partial-test.js
 * Cuts soAutoDeliveryDate and soDownloadUploadErrors out of src/app/orders/raise-sales-order.js and runs them alone;
 * the rest is checked structurally against the source (soBulkFile no longer aborts the whole file on a row problem,
 * and the auto-delivery listeners are wired). What must hold: SEA fills 90 days before the 1st of the sale month, AIR
 * fills the 1st of the month before; neither fires without a mode or a sale month; the error file is Row, Problem one
 * line per left-out row; a non-Amazon channel never auto-fills; a typed or already-auto-filled delivery box behaves
 * right (see the dedicated DOM check). */
const fs = require('fs'), path = require('path');
const SO = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'orders', 'raise-sales-order.js'), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ' - ' + extra : '')); } };
const cut = re => { const i = SO.search(re); if (i < 0) throw new Error(re + ' not found'); return SO.slice(i, SO.indexOf('\n}', i) + 2); };
const line = re => { const i = SO.search(re); if (i < 0) throw new Error(re + ' not found'); return SO.slice(i, SO.indexOf('\n', i)) + '\n'; };

console.log('== the auto delivery date (SEA 90 days back, AIR one month back) ==');
{
  const fn = new Function(line(/^const SO_SEA_DAYS/m) + cut(/^function soAutoDeliveryDate\(/m) + '\nreturn soAutoDeliveryDate;')();
  const expSea = new Date(Date.UTC(2027, 2, 1) - 90 * 86400000).toISOString().slice(0, 10);
  ok('SEA: 90 days before 1 March 2027', fn('2027-03', 'SEA') === expSea, fn('2027-03', 'SEA') + ' vs ' + expSea);
  ok('AIR: the 1st of the month before — 1 Feb 2027', fn('2027-03', 'AIR') === '2027-02-01');
  const expSeaJan = new Date(Date.UTC(2027, 0, 1) - 90 * 86400000).toISOString().slice(0, 10);
  ok('SEA crosses the year back: Jan 2027 → into 2026', fn('2027-01', 'SEA') === expSeaJan && expSeaJan.slice(0, 4) === '2026');
  ok('AIR crosses the year back too: Jan 2027 → Dec 2026', fn('2027-01', 'AIR') === '2026-12-01');
  ok('no mode: nothing', fn('2027-03', '') === '' && fn('2027-03', 'COMPLETE') === '');
  ok('no sale month, or a bad one: nothing', fn('', 'SEA') === '' && fn('2027-3', 'AIR') === '' && fn(null, 'SEA') === '');
}

console.log('== wired on the form: Sale month and Shipping both refill the Delivery box ==');
{
  ok('soAutoDelivery only acts on an Amazon-style channel (soNeedsMode)', /function soAutoDelivery\(\) \{\n  const el = \$\('sof_delivery'\); if \(!el\) return;\n  if \(!soNeedsMode\(\(\$\('sof_channel'\) \|\| \{\}\)\.value\)\) return;/.test(SO));
  ok('an empty box, or one this rule filled before, is the only one replaced', /if \(want && \(!el\.value \|\| el\.value === SOF\.deliveryAuto\)\) \{ el\.value = want; SOF\.deliveryAuto = want; \}/.test(SO));
  ok('Shipping and Sale month changing both call it', /\['sof_mode', 'sof_smonth'\]\.forEach\(i => \{ if \(\$\(i\)\) \$\(i\)\.addEventListener\('change', soAutoDelivery\); \}\);/.test(SO));
  ok('SOF starts with no auto-filled value remembered', /SOF = \{ id: editing \? editing\._id : null, page: 0, deliveryAuto: null,/.test(SO));
}

console.log('== the upload: a row with a problem is left out, not the whole file ==');
{
  ok('mixed order dates still reject the whole file (there is no one date left to use)', /if \(dates\.size > 1\) \{ ptDlgMsg\('Nothing was loaded\. Every row must carry the same order date\./.test(SO));
  ok('every other problem downloads an error file instead of wiping out the good rows', /if \(errors\.length\) soDownloadUploadErrors\(errors\);\n  if \(!parsed\.length\)/.test(SO));
  ok('the old all-or-nothing abort on any error is gone', !/if \(errors\.length\) \{ ptDlgMsg\('Nothing was loaded\. ' \+ errors\.slice\(0, 6\)/.test(SO));
  ok('a wrong priority still leaves its row out (unchanged per-row check)', /if \(pr === null\) \{ errors\.push\(/.test(SO));
  ok('an unknown SKU still leaves its row out (unchanged per-row check)', /if \(!known\.has\(sku\) && !onl\) \{ errors\.push\(row \+ sku \+ ' is not in the master database'/.test(SO));
  ok('the success message names how many rows were left out', /\$\{nf\(errors\.length\)\} row\(s\) had a problem and were left out — downloaded as an error file\./.test(SO));
  ok('the Upload tooltip no longer says one bad row rejects the file', !SO.includes('One unknown SKU rejects the whole file') && (SO.match(/A row with a problem \(an unknown SKU included\) is left out and named in a downloaded error file/g) || []).length === 2);
}

console.log('== the error file itself: Row, Problem ==');
{
  const stub = { csvCell: v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }, ptDownload: (name, rows) => { stub.__name = name; stub.__rows = rows; } };
  const body = cut(/^function soDownloadUploadErrors\(/m);
  new Function('csvCell', 'ptDownload', body + '\nsoDownloadUploadErrors(this.__errors);')
    .call(stub, stub.csvCell, stub.ptDownload, (stub.__errors = ['Row 124: RTC-621-70108 is not in the master database — the master has RTC-621 in 6060, 6090.', 'Row 346: CPC055-6060 is not in the master database — the master has CPC055 in 04, 08.']));
  ok('one line per left-out row, the row number split from the rest of the message (quoted — the message has commas)', stub.__name === 'sales-order-upload-errors'
    && stub.__rows[0] === 'Row,Problem' && stub.__rows[1] === '124,"RTC-621-70108 is not in the master database — the master has RTC-621 in 6060, 6090."'
    && stub.__rows[2] === '346,"CPC055-6060 is not in the master database — the master has CPC055 in 04, 08."', JSON.stringify(stub.__rows));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
