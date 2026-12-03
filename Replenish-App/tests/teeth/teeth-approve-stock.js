/* TEETH for tests/approve-stock-test.js: break the stock pop-up at Approve on purpose and the suite must fail every time.
 *   node tests/teeth/teeth-approve-stock.js */
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const APP = path.join(__dirname, '..', '..', 'src', 'app');
const F = 'orders/approve-stock-check.js', SO = 'orders/raise-sales-order.js', FGA = 'inventory/fg-store-alloc.js';
const breaks = {
  'no pop-up: always approved straight away': [F, '  if (!found.length) return soApproveRun(id, form);', '  return soApproveRun(id, form);'],
  'the pop-up approves first': [F, '  setTimeout(() => soStockAsk(o, form, found), 0);   // after', '  await soApproveRun(id, form); setTimeout(() => soStockAsk(o, form, found), 0);   // after'],
  'a missing date is asked about only after the stock': [F, '  if (err) return err;\n  const unread = await soStockRead();', '  const unread = await soStockRead();'],
  'stock that cannot be read is ignored': [F, 'const unread = await soStockRead(); if (unread) return unread;', 'await soStockRead();'],
  "Ravi's words are lost": [F, "const SO_STOCK_SAYS = 'This article already exists in inventory. You can fulfill this order from there.';", "const SO_STOCK_SAYS = 'Stock found.';"],
  'more than the order asks is offered': [F, 'free: Math.min(x.qty, fgaFreeForNewOrder(x.sku, o._id))', 'free: fgaFreeForNewOrder(x.sku, o._id)'],
  'SKUs with no stock are listed': [F, '.filter(x => x.free > 0);', ';'],
  'fulfil offered without the right': [F, 'const canFulfil = fgiCanEntry() || ordStockCan();', 'const canFulfil = true;'],
  'no Approve only': [F, "alt: canFulfil ? { label: 'Approve only', run: approveOnly } : null,", 'alt: null,'],
  'Cancel does not go back to the review': [F, 'onCancel: () => soStockBack(o._id, form),', ''],
  'Approve only forgets the review values': [F, 'const approveOnly = () => soApproveRun(o._id, form);', 'const approveOnly = () => soApproveRun(o._id, {});'],
  'fulfil opens even when the approval is refused': [F, '  const err = await soApproveRun(o._id, form);\n  if (err) return err;', '  await soApproveRun(o._id, form);'],
  'fulfil never opens': [F, '  setTimeout(() => soStockFulfilOpen(o._id, found), 0);   // after the pop-up', '  // after the pop-up'],
  'the boxes start empty': [F, 'max: x.free, value: x.free }', 'max: x.free, value: 0 }'],
  'more than free is allowed': [F, '  if (pcs > x.free) return', '  if (false) return'],
  'a missing line is not caught': [F, "  if (!l) return 'not on the order book yet", "  if (false) return 'not on the order book yet"],
  'the Approve reason is lost': [F, "{ pcs, note: '', reason: SO_STOCK_REASON }", "{ pcs, note: '' }"],
  'a refusal does not stop the rest': [F, "    if (why) return soStockStopped(issued, x.sku + ': ' + why);", "    if (why) continue;"],
  'issued SKUs are issued again on a second press': [F, '    left.delete(x.sku);\n', ''],
  'the stopped message forgets what was issued': [F, "(issued.length ? 'Issued: ' + issued.join(', ') + '. ' : '')", "''"],
  'a box left at 0 is still written': [F, "const why = pcs > 0 ? await soStockIssueOne(orderNo, x, pcs) : '';", 'const why = await soStockIssueOne(orderNo, x, pcs);'],
  'SKUs already on the book are asked about': [SO, ".filter(x => x.qty > 0 && !have.has(x.sku));", '.filter(x => x.qty > 0);'],
  'lines of one SKU are not added up': [SO, 'per.set(s, (per.get(s) || 0) + (parseFloat(l.qty) || 0));', 'per.set(s, parseFloat(l.qty) || 0);'],
  'the date is not checked': [SO, "  if (!form.date) return { err: 'Set the delivery date", "  if (false) return { err: 'Set the delivery date"],
  'a new Custom order is given the older orders\' pieces': [FGA, 'return ordSrcOf(orderNo) === \'AMZ\' ? excess : s.air + s.sea + s.awd + excess;', 'return ordSrcOf(orderNo) === \'AMZ\' ? excess : s.custom + s.air + s.sea + s.awd + excess;'],
  'an Amazon order gets the FBA lanes': [FGA, 'return ordSrcOf(orderNo) === \'AMZ\' ? excess : s.air + s.sea + s.awd + excess;', 'return s.air + s.sea + s.awd + excess;'],
  'old FBA figures still free the Excess': [FGA, 'const excess = fgiFbaAgeWhy(hold) ? 0 : s.excess;', 'const excess = s.excess;'],
  'shares off gives nothing': [FGA, '  if (!fgaOn()) return Math.max(0, Math.floor(current));\n  const hold', '  if (!fgaOn()) return 0;\n  const hold'],
};
let survived = 0;
const tmp = path.join(os.tmpdir(), 'teeth-approve-stock-' + process.pid + '.js');
for (const [name, [file, from, to]] of Object.entries(breaks)) {
  const src = fs.readFileSync(path.join(APP, file), 'utf8').replace(/\r\n/g, '\n');
  if (!src.includes(from)) { console.log('  NOT APPLIED ' + name); survived++; continue; }
  fs.writeFileSync(tmp, src.replace(from, () => to));
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'approve-stock-test.js')], { env: Object.assign({}, process.env, { APPROVE_MUT_FILE: file, APPROVE_MUT_SRC: tmp }) });
  const caught = run.status !== 0;
  if (!caught) survived++;
  console.log((caught ? '  caught   ' : '  SURVIVED ') + name);
}
fs.rmSync(tmp, { force: true });
console.log('\n' + (Object.keys(breaks).length - survived) + ' of ' + Object.keys(breaks).length + ' broken copies caught');
process.exit(survived ? 1 : 0);
