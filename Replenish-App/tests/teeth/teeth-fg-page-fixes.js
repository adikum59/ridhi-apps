/* TEETH for tests/fg-page-fixes-test.js: break each fix of the Finished Goods page on purpose and the suite must fail every time.
 *   node tests/teeth/teeth-fg-page-fixes.js */
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const APP = path.join(__dirname, '..', '..', 'src', 'app');
const CR = 'inventory/fg-change-remove.js', CO = 'inventory/fg-corrections.js', FG = 'inventory/finished-goods.js', EX = 'inventory/fg-external-orders.js';
const breaks = {
  /* deleting on an old copy */
  'delete does not read the ledger again': [CR, '  const unread = await fgiStockReread(); if (unread) return unread;\n  Object.assign(plan, fgiDeletePlan(plan.ids, plan.extra));', '  Object.assign(plan, fgiDeletePlan(plan.ids, plan.extra));'],
  'delete runs the old plan, not a fresh one': [CR, 'Object.assign(plan, fgiDeletePlan(plan.ids, plan.extra));', ''],
  'delete forgets the answer of an approved correction': [CR, 'const updates = Object.assign({}, extra),', 'const updates = {},'],
  'delete ignores a ledger that cannot be read': [CR, '  const unread = await fgiStockReread(); if (unread) return unread;\n  Object.assign(plan', '  Object.assign(plan'],
  'edit does not read the ledger again': [CO, '  const unread = await fgiStockReread(); if (unread) return unread;\n  const r = (FGI.rows', '  const r = (FGI.rows'],
  'count correction uses the old copy': [CR, "  const unread = await fgiStockReread(); if (unread) return unread;\n  const s = obUC(sku), b = fgiOf(s)", '  const s = obUC(sku), b = fgiOf(s)'],
  /* sending back to press */
  'a counted-in transfer can be sent back': [FG, "  if (tr.confirmed === true) return `", "  if (false) return `"],
  'a transfer can be sent back twice': [FG, '  if (tr.reversed === true) return `', '  if (false) return `'],
  'the transfer is not read again': [FG, "  const fresh = await ptGet('pt_fgiLedger/' + id);\n  if (!fresh || fresh.txnType !== 'TRANSFER_IN') return 'That transfer is gone.';\n  Object.assign(tr, fresh);", ''],
  /* opening stock */
  'thousands are cut at the comma': [FG, "if (/^-?\\d{1,3}(,\\d{3})+$/.test(text)) return parseInt(text.replace(/,/g, ''), 10);", "if (/^-?\\d{1,3}(,\\d{3})+$/.test(text)) return parseInt(text.split(',').pop(), 10);"],
  'half pieces are accepted': [FG, 'if (/^-?\\d+$/.test(text)) return parseInt(text, 10);', 'if (/^-?\\d+(\\.\\d+)?$/.test(text)) return parseFloat(text);'],
  'an unclear 1,20 is guessed': [FG, "if (/^-?\\d{1,3}(,\\d{3})+$/.test(text))", "if (/^-?\\d{1,3}(,\\d{1,3})+$/.test(text))"],
  'a negative opening line skips the below-zero check': [FG, '  const short = fgiOpeningShort(out); if (short) return short;', ''],
  'two lines of one SKU are judged one at a time': [FG, "lines.forEach(l => change.set(l.sku, (change.get(l.sku) || 0) + l.qty));", "lines.forEach(l => change.set(l.sku, l.qty));"],
  'a negative opening line is judged on the old copy': [FG, "  if (out.some(r => r.qty < 0)) { const unread = await fgiStockReread(); if (unread) return unread; }\n", ''],
  'an already-negative SKU may get worse': [FG, '.filter(x => x.after < 0 && x.after < x.before);\n  if (!below.length) return', '.filter(x => x.after < 0 && x.after < 0);\n  if (!below.length) return'],
  /* silent buttons */
  'Mark reviewed fails without a word': [FG, ".then(fgiSay).catch(e => fgiButtonFailed('Marking that receipt reviewed', e));", ".then(fgiSay);"],
  'Approve fails without a word': [FG, ".then(fgiSay).catch(e => fgiButtonFailed('Approving that correction', e));", ".then(fgiSay);"],
  'a failed button leaves no console line': [FG, "  console.warn('[finished goods] ' + what + ' failed:', e);\n", ''],
  'a failed button shows nothing on screen': [FG, "  fgiSay(`${what} did not go through", "  console.log(`${what} did not go through"],
  /* one warning per request */
  'one warning covers every request': [CO, 'if (moved && !FGC_MOVED_SEEN.has(id)) { FGC_MOVED_SEEN.add(id);', 'if (moved && !FGC_MOVED_SEEN.has(\'any\')) { FGC_MOVED_SEEN.add(\'any\');'],
  'the warning is never shown again': [CO, '  FGC_MOVED_SEEN.delete(id);\n', ''],
  'the warning is never shown': [CO, 'if (moved && !FGC_MOVED_SEEN.has(id)) {', 'if (false) {'],
  /* server list */
  'the server list keeps its first answer': [FG, 'const key = JSON.stringify([f, FGI_SRV.gen, (FGI.rows || []).length]);', 'const key = JSON.stringify(f);'],
  'a save does not make the server answer old': [FG, 'function fgiSrvStale() { FGI_SRV.gen++; }', 'function fgiSrvStale() { }'],
  'Refresh does not make the server answer old': [FG, '  fgiSrvStale();   // the server\'s list, when it is on, is asked again\n', ''],
  'opening stock does not fetch the master': [FG, '  await fgiNeedMaster();\n  if (!(PTG.mdb || []).length)', '  if (!(PTG.mdb || []).length)'],
  'an empty master is blamed on the SKUs': [FG, "  if (!(PTG.mdb || []).length) return 'Nothing was saved — the master database could not be read just now, so the SKUs cannot be checked. Try again.';\n", ''],
  'changing a SKU does not fetch the master': [CO, '    if (next.sku !== obUC(r.sku)) await fgiNeedMaster();\n', ''],
  /* receipts over their order */
  'the over-order flag is left after an edit': [CO, '  Object.assign(next, over.fields); Object.assign(after, over.fields);', ''],
  'the flag is never cleared': [CO, 'if (now === had) return { fields: {} };', 'if (now <= had) return { fields: {} };'],
  'the receipt counts itself twice': [CO, "no === obUC(r.orderNo) && sku === obUC(r.sku) ? -fgiNum(r.qty) : 0", '0'],
  'a grown flag is not opened again': [CO, "now > had ? { overStatus: 'open' } : {}", '{}'],
  'a note change re-judges the flag': [CO, 'if (!touched || r.txnType', 'if (r.txnType'],
  'an edit past the order needs no reason': [CO, '  if (check.needOver) return', '  if (false) return'],
  /* external order numbers */
  'a made number ignores the live ledger': [EX, "  try { FGI.rows = ptList(await ptGet('pt_fgiLedger')); }", "  try { }"],
  'a made number is refused when the read fails': [EX, "console.warn('[finished goods] external order number: the ledger could not be read again, numbered from this page\\'s copy:', e); }", 'throw e; }'],
  'a made number skips the taken ones': [EX, 'while (used.has(base + p(i))) i++;', ''],
  /* edit history */
  'an edit rewrites the whole list': [CO, "updates['pt_fgiLedger/' + id + '/edits/' + key] = entry;", "updates['pt_fgiLedger/' + id + '/edits'] = fgiEditsOf({ edits: undefined }).concat(entry);"],
  'old lists are not read': [CO, '(Array.isArray(e) ? e : Object.values(e))', 'Object.values(e).slice(0, 0)'],
  'the history on screen forgets the new line': [CO, '  r.edits = fgiEditsWith(r, editKey, entry);\n', ''],
  'a bulk edit rewrites the whole list': [CR, 'touched.push([r, set, fgiEditAdd(updates, id, entry), entry]);', "updates['pt_fgiLedger/' + id + '/edits'] = [entry]; touched.push([r, set, 'k', entry]);"],
};
let caught = 0; const missed = [];
for (const [name, [file, from, to]] of Object.entries(breaks)) {
  const src = fs.readFileSync(path.join(APP, file), 'utf8').replace(/\r\n/g, '\n');
  if (!src.includes(from)) { console.log('  BAD    ' + name + ' — the text to break is not in ' + file); missed.push(name); continue; }
  /* the harness loads the broken copy from a file (FGA_MUT_SRC is its path) */
  const broken = path.join(os.tmpdir(), 'teeth-fg-page-' + process.pid + '.js');
  fs.writeFileSync(broken, src.replace(from, () => to));
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'fg-page-fixes-test.js')],
    { env: Object.assign({}, process.env, { FGA_MUT_FILE: file, FGA_MUT_SRC: broken }), encoding: 'utf8', maxBuffer: 1 << 26 });
  fs.unlinkSync(broken);
  if (r.status !== 0) { caught++; console.log('  CAUGHT ' + name + (r.status === 2 ? '  (crashed, not a failed check)' : '')); } else { missed.push(name); console.log('  MISSED ' + name); }
}
console.log('\n' + caught + ' broken copies caught, ' + missed.length + ' not' + (missed.length ? ': ' + missed.join('; ') : ''));
process.exit(missed.length ? 1 : 0);
