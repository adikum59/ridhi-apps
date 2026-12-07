/* TEETH for tests/printer-stock-alloc-test.js: each line below breaks one rule of the cloth-at-printers change in a copy of the source,
 * and the suite must fail on that copy. A line that does not fail, or does not apply, makes this fail.   node tests/teeth/teeth-printer-stock-alloc.js */
const fs = require('fs'), cp = require('child_process'), path = require('path'), os = require('os');
const ROOT = path.join(__dirname, '..', '..'), APP = path.join(ROOT, 'src', 'app') + path.sep, OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'teeth-psa-'));
const breaks = [
  ['PL_FILE', 'inventory/printer-ledger.js', 'counts a printer with no waiting line', s => s.replace('(printersOf && !(allowed && allowed.has(row.code)))', 'false')],
  ['PL_FILE', 'inventory/printer-ledger.js', 'ignores what is set aside (uses on-hand)', s => s.replace('!(row.available > 0)', '!(row.sent > 0)').replace("at.m = plR2(at.m + row.available)", "at.m = plR2(at.m + row.sent)")],
  ['PL_FILE', 'inventory/printer-ledger.js', 'turns pieces with no Average into metres', s => s.replace('if (avg) at.pcsM', 'if (true) at.pcsM')],
  ['GD_FILE', 'flow/greige-desk.js', 'Send to printer ignores cloth at printers', s => s.replace('(r.inStoreRfd > 0.05 || invAtPrinters(r))', 'r.inStoreRfd > 0.05')],
  ['GD_FILE', 'flow/greige-desk.js', 'short is not reduced', s => s.replace('short = Math.max(0, r2(f.short - held))', 'short = f.short')],
  ['GD_FILE', 'flow/greige-desk.js', 'a failed book is read as nothing held but counted', s => s.replace("if (!gdPrinterStockOn() || !books || books.some(function (b) { return b.book.failed; })) return {};", 'if (!gdPrinterStockOn() || !books) return {};')],
  ['GD_FILE', 'flow/greige-desk.js', 'figures read with the switch off', s => s.replace("typeof plgFreeByFabric === 'function' && psaOn(); }", "typeof plgFreeByFabric === 'function'; }")],
  ['PL_FILE', 'inventory/printer-ledger.js', 'switch OFF by default (no flag, no localStorage)', s => s.replace('const psaOn = () => plFlagOnDefault(PSA_FLAG);', 'const psaOn = () => plFlagOn(PSA_FLAG);')],
  ['GD_FILE', 'flow/greige-desk.js', 'Send to printer does not forget the read cloth', s => s.replace('gdPrinterStockForget();   // the challan may have set printer cloth aside', '')],
  ['GD_FILE', 'flow/greige-desk.js', 'forgetting leaves the old figures on screen', s => s.replace('GD_PS.books = null; GD_PS.at = 0;', 'GD_PS.at = 0;')],
  ['CH_FILE', 'flow/flow-challan.js', 'pre-tick on every redraw', s => s.replace('if (!keep) plcPreUseOnEmptyShelf(S);', 'plcPreUseOnEmptyShelf(S);')],
  ['CH_FILE', 'flow/flow-challan.js', 'pre-tick even with cloth on the shelf', s => s.replace("if (((FLOW_CH_COVER.fab[flowFabKey(S.fabric)] || {}).free || 0) > 0.05) return;", '')],
];
let bad = 0;
breaks.forEach(([env, rel, what, fn], i) => {
  const src = fs.readFileSync(APP + rel, 'utf8'), out = fn(src);
  if (out === src) { console.log('BREAK DID NOT APPLY: ' + what); bad++; return; }
  const f = path.join(OUT, 'broken' + i + '.js'); fs.writeFileSync(f, out);
  const r = cp.spawnSync('node', [path.join(ROOT, 'tests', 'printer-stock-alloc-test.js')], { env: Object.assign({}, process.env, { [env]: f }), encoding: 'utf8' });
  const failed = (r.stdout.match(/FAIL /g) || []).length;
  console.log((r.status !== 0 ? 'CAUGHT ' : 'MISSED ') + '(' + failed + ' failing) ' + what);
  if (r.status === 0) bad++;
});
fs.rmSync(OUT, { recursive: true, force: true });
console.log(bad ? bad + ' break(s) not caught' : 'every break was caught');
process.exit(bad ? 1 : 0);
