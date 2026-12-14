/* TEETH for tests/printer-report-test.js: break the printer report on purpose and the suite must fail every time.
 *   node tests/teeth/teeth-printer-report.js */
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const SRC = path.join(__dirname, '..', '..', 'src', 'app', 'vendors', 'portal', 'printer-report.js');
const breaks = {
  'cancelled lines are listed': ["!!l && !l.cancelled && prpToReceive(o, l) > 0", '!!l && prpToReceive(o, l) > 0'],
  'lines received in full are listed': ["!!l && !l.cancelled && prpToReceive(o, l) > 0", '!!l && !l.cancelled'],
  'cancelled printer orders are listed': ["o.status === 'Cancelled') return;", 'false) return;'],
  'test orders are listed': ['if (!o || o.test ||', 'if (!o ||'],
  'one row per printer line, not per sales order': ['if (by.size) return [...by].map(([so, qty]) => ({ so, qty }));', "if (by.size) return [{ so: [...by.keys()].join(', '), qty: 1 }];"],
  'every sales order gets the whole line': ['const ordered = prpShare(vpOrdOf(o, l), weights, !run)', 'const ordered = weights.map(() => vpOrdOf(o, l))'],
  'pieces are not kept whole': ['const step = whole ? 1 : 0.01', 'const step = 0.01'],
  'what rounding leaves is lost': ['if (rest > 0) { out[i] += 1; rest -= 1; }', ''],
  'To receive is the ordered figure': ['left = prpShare(prpToReceive(o, l), weights, !run)', 'left = prpShare(vpOrdOf(o, l), weights, !run)'],
  'the open date is the day in world time': ['new Date(ms + 330 * 60000)', 'new Date(ms)'],
  'the open date is the last cloth, not the first': ['.filter(Boolean).sort();', '.filter(Boolean).sort().reverse();'],
  'cloth of another sales order counts': ["(!want || (c.lines || []).some(x => obUC(x && x.orderNo) === want))", 'true'],
  'cloth in transit counts as received': ['.filter(({ c }) => c.received && c.received.at &&', '.filter(({ c }) => (c.received || { at: \'2026-12-01T00:00:00Z\' }) &&'],
  'the fabric SKU instead of the product SKUs': ['return skus.length ? skus.join(\', \') : String((l && l.sku) || \'\');', "return String((l && l.sku) || '');"],
  'a Shopify order is not called Shopify': ["channel: own ? 'Shopify' : ''", "channel: ''"],
  'oldest sales order not first': ["rows.sort((a, b) => (a.soDate || '9999').localeCompare(b.soDate || '9999') ||", 'rows.sort((a, b) =>'],
  'the headings are out of Ravi\'s order': ["['Buyer Channel', r => r.channel, '', 13], ['Fabric Quality', r => r.fabric, '', 15]", "['Fabric Quality', r => r.fabric, '', 15], ['Buyer Channel', r => r.channel, '', 13]"],
  'dates are written as text': ["if (c[2] === 'date') return { v: v ? flowRepSerial(v) : '',", "if (c[2] === 'date') return { v: v || '',"],
  'no printer name on row 1': ['v: `Printer Name: ${printer}`', 'v: \'Printer report\''],
  'the printer sees the button too': ['const show = vprOn() && !!VP.code', 'const show = !!VP.code'],
  'a file with nothing in it': ["if (!rows.length) { toast(`No open line for ${name}.`); return; }", ''],
  'the button stays off after a download': ["if (btn) { btn.disabled = false; btn.textContent = 'Printer report (Excel)'; }", ''],
  'a double click makes two files': ['if (!code || (btn && btn.disabled)) return;', 'if (!code) return;'],
  'an unread order book is not said': ["if (!PTG.ob) { gaps.push(", "if (false) { gaps.push("],
};
const src = fs.readFileSync(SRC, 'utf8');
let bad = 0;
Object.entries(breaks).forEach(([name, [from, to]]) => {
  if (!src.includes(from)) { bad++; console.log(`  NOT FOUND  ${name}`); return; }
  const tmp = path.join(os.tmpdir(), `prp-teeth-${process.pid}.js`);
  fs.writeFileSync(tmp, src.replace(from, to));
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'printer-report-test.js')], { env: Object.assign({}, process.env, { PRP_SRC: tmp }), encoding: 'utf8' });
  fs.unlinkSync(tmp);
  if (r.status === 0) { bad++; console.log(`  NO TEETH   ${name}`); } else console.log(`  caught     ${name}`);
});
console.log(bad ? `\n${bad} break(s) not caught` : `\nall ${Object.keys(breaks).length} breaks caught`);
process.exit(bad ? 1 : 0);
