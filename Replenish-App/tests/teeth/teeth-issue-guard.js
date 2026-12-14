/* TEETH for tests/issue-guard-test.js: break the issue guard and the saves around it on purpose and the suite must fail every time.
 *   node tests/teeth/teeth-issue-guard.js */
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const APP = path.join(__dirname, '..', '..', 'src', 'app');
const G = 'inventory/fg-issue-guard.js', OM = 'inventory/fg-other-movements.js', SH = 'inventory/fg-shop-hold.js', A = 'inventory/fg-store-alloc.js',
  SC = 'inventory/fg-scanning.js', CS = 'orders/complete-from-stock.js', SB = 'orders/shp-board.js', CO = 'orders/customer-orders.js';
const breaks = {
  'no check after the write': [G, 'const taken = await fgigFirstLost(recs, saves, outside);', 'const taken = null;'],
  'the row is not taken away': [G, 'try { await saves.undo(); }', 'try { }'],
  'the switch is ignored': [G, "if (!outside.on()) return '';", ''],
  'a check that cannot read blocks the issue': [G, 'so the issue stands:`, e);\n    return false;', 'so the issue stands:`, e);\n    return true;'],
  'the issue is counted against itself': [G, 'rows.filter(r => fgiRowId(r) !== rec._id)', 'rows'],
  'only the first SKU of a batch is checked': [G, 'for (const rec of recs) if (await fgigLost', 'for (const rec of recs.slice(0, 1)) if (await fgigLost'],
  'the message does not name the SKU': [G, 'fgigGiveBack(taken, `${taken.sku}: ${FGIG_LOST}`, saves)', 'fgigGiveBack(taken, FGIG_LOST, saves)'],
  'the message says something else': [G, "const FGIG_LOST = 'Another PC issued the same pieces first.';", "const FGIG_LOST = 'Not saved.';"],
  'the custom "without this issue" is ignored': [G, 'saves.before ? saves.before(rows) :', ''],
  'the screen keeps the ledger of the check': [G, '  finally { FGI.rows = shown; }', '  finally { }'],
  'the bucket is not checked': [G, "|| fgaIssueRefusal(fgigWants(rec))", ''],
  'the stock is not checked': [G, "!!(fgiOutCheck(rec.sku, rec.qty, 'ISSUE', 0) ||", '!!('],
  '2.5 pieces is read as 2': [G, 'FGIG_WHOLE_NUMBER.test(text) ? parseInt(text, 10) : 0', 'parseInt(text, 10) || 0'],
  'a Stock entry issue is not checked against other PCs': [OM, 'const lost = await fgigIssue(rec, fgigRowSaves(rec, write));', "await write(); const lost = '';"],
  'a leftover "why" makes an order issue a no-order issue': [OM, "why: order === '__none' ? ($('fgmOutWhy') || {}).value : '',", "why: ($('fgmOutWhy') || {}).value,"],
  'Stock entry reads 2.5 as 2': [OM, "const qty = fgigPieces(($('fgmQty') || {}).value);", "const qty = parseInt(($('fgmQty') || {}).value, 10);"],
  'a website order under its Shopify name is not found': [SH, '(obUC(n.ref) === n.orderNo ? 0 : under(n.ref))', '0'],
  'an order under its production number is not found': [SH, 'under(n.orderNo) +', '0 +'],
  'issued pieces stay held for the website order': [A, "fgaSum(fgaWebOrders(key, store, hold, issues), 'pending')", "fgaSum(fgaWebOrders(key, store, hold, []), 'pending')"],
  'a failed scan stops the scans after it': [SC, '.then(job).catch(fgiScanFailed)', '.then(job)'],
  'a failed scan says nothing': [SC, 'A scan was not entered', 'A scan was'],
  'a retried scan makes a new row': [SC, 'r.draftId = r.draftId || fgiNewId(', 'r.draftId = fgiNewId('],
  'a row that landed is not taken as the batch\'s own': [SC, '  if (!landed) return;\n  r.id = r.draftId;', '  return;\n  r.id = r.draftId;'],
  'a scanned issue is not checked against other PCs': [SC, 'await fgigIssue(rec, fgigRowSaves(rec, () => ptPatch(put)))', "(await ptPatch(put), '')"],
  'pieces added to a scanned row are not taken back': [SC, 'undo: () => ptPatch(undo),', 'undo: async () => {},'],
  'a scanned row that is added to is judged with the added pieces already in it': [SC, 'before: rows => rows.map(x => (fgiRowId(x) === id ? Object.assign({}, x, was) : x)) });', 'before: rows => rows });'],
  'a scanned batch (Save all) is not checked': [SC, "} else if (h.t === 'ISSUE') {", '} else if (false) {'],
  'an Order Console issue is not checked against other PCs': [CS, "const lost = await fgigIssue(issue, fgigRowSaves(issue, () => ptPatch({ ['pt_fgiLedger/' + issue._id]: issue })));", "await ptPatch({ ['pt_fgiLedger/' + issue._id]: issue }); const lost = '';"],
  'an SHP board issue is not checked against other PCs': [SB, 'const lost = await fgigIssue(issue, saves);', "await saves.write(); const lost = '';"],
  'a Customer Orders issue is not checked against other PCs': [CO, "const lost = await fgigIssue(issue, fgigRowSaves(issue, () => ptPatch({ ['pt_fgiLedger/' + issue._id]: issue })));", "await ptPatch({ ['pt_fgiLedger/' + issue._id]: issue }); const lost = '';"],
  'a line with no quantity is issued': [CO, 'if (q0 < 1) return `', 'if (false) return `'],
  'two admins can both issue one line': [CO, 'if (await ptCas(path, fresh, line)) return', 'if (false) return'],
  'the issue stays when another admin got the line': [CO, "return { err: await fgigGiveBack(issue, 'That line was changed", "return { err: ('That line was changed"],
};
let caught = 0, missed = [];
for (const [name, [file, from, to]] of Object.entries(breaks)) {
  const src = fs.readFileSync(path.join(APP, file), 'utf8').replace(/\r\n/g, '\n');
  if (!src.includes(from)) { console.log('  BAD    ' + name + ' - the text to break is not in ' + file); missed.push(name); continue; }
  const tmp = path.join(os.tmpdir(), 'teeth-issue-guard-' + process.pid + '.js');
  fs.writeFileSync(tmp, src.replace(from, () => to));
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'issue-guard-test.js')], { env: Object.assign({}, process.env, { FGA_MUT_FILE: file, FGA_MUT_SRC: tmp }), encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) { caught++; console.log('  CAUGHT ' + name); } else { missed.push(name); console.log('  MISSED ' + name); }
  fs.unlinkSync(tmp);
}
console.log('\n' + caught + ' broken copies caught, ' + missed.length + ' not' + (missed.length ? ': ' + missed.join('; ') : ''));
process.exit(missed.length ? 1 : 0);
