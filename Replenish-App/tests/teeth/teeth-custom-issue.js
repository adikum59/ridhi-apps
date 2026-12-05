/* TEETH for tests/custom-issue-test.js: break the Custom-order issue on purpose and the suite must fail every time.
 *   node tests/teeth/teeth-custom-issue.js */
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const APP = path.join(__dirname, '..', '..', 'src', 'app');
const F = 'inventory/fg-custom-issue.js', DONE = 'orders/complete-from-stock.js', SHP = 'orders/shp-board.js';
const breaks = {
  'a button without the right to enter stock': [F, 'if (!fgiCanEntry() || !(o.counted > 0)', 'if (!(o.counted > 0)'],
  'a button for an order with nothing counted': [F, '|| !(o.counted > 0) ||', '||'],
  'a button for an order with no open line': [F, " || !(fgcLineOf(o.no, sku) || o.web)) return '';", ") return '';"],
  'a closed line still found': [F, '&& fgaIsOpen(l)) || null;', ') || null;'],
  'the button forgets the order': [F, ' data-fgcorder="${esc(o.no)}"', ''],
  'the button forgets the pieces': [F, ' data-fgcpcs="${o.counted}"', ''],
  'the pieces start at nothing': [F, "type: 'number', step: 1, min: 1, value: ask.most }", "type: 'number', step: 1, min: 1, value: 0 }"],
  'an order with no line can be saved': [F, "if (!l) return ptOpenDialog({ title: 'Issue for '", "if (false) return ptOpenDialog({ title: 'Issue for '"],
  'no right, still saves': [F, 'if (!fgiCanEntry()) return FGI_NO_ENTRY;', ''],
  'more than counted is allowed': [F, 'if (pcs > ask.most) return', 'if (false) return'],
  'every order goes through the Order Console': [DONE, '(ordIsMto(l.orderNo) ? shpbStockWrite : ordStockWrite)(l, v)', 'ordStockWrite(l, v)'],
  'every order goes through the SHP board': [DONE, '(ordIsMto(l.orderNo) ? shpbStockWrite : ordStockWrite)(l, v)', 'shpbStockWrite(l, v)'],
  'the Finished Goods reason is lost': [F, 'note: v.note, reason: ask.inProduction', 'note: v.note, xreason: ask.inProduction'],
  'the note is lost': [F, '{ pcs, note: v.note, reason:', '{ pcs, reason:'],
  'the in-production reason is never used': [F, 'reason: ask.inProduction ? FGC_REASON_IN_PRODUCTION : FGC_REASON', 'reason: FGC_REASON'],
  'the in-production reason always used': [F, 'reason: ask.inProduction ? FGC_REASON_IN_PRODUCTION : FGC_REASON', 'reason: FGC_REASON_IN_PRODUCTION'],
  'production is never asked about': [F, '  if (!work.length) return fgcIssueForm(l, { most, inProduction: false });', '  return fgcIssueForm(l, { most, inProduction: false });'],
  'store staff may go on too': [F, "  if (!ME.admin) return ptOpenDialog(Object.assign(ask, { msg:", "  if (false) return ptOpenDialog(Object.assign(ask, { msg:"],
  'Continue does not open the Issue window': [F, "onSave: () => { setTimeout(go, 0); return ''; }", "onSave: () => ''"],
  "the question loses Ravi's words": [F, "note: FGC_IN_PRODUCTION_ASK + ' Done so far: '", "note: 'Done so far: '"],
  'the save does not check again': [F, "  const stop = l.web ? '' : await fgcStillAllowed(l, ask); if (stop) return stop;\n", ''],
  'work started since is let through': [F, "if (!ask.inProduction) return `${l.orderNo} went into production since", "if (false) return `${l.orderNo} went into production since"],
  'the save lets store staff go on': [F, "return ME.admin ? '' : 'Only an admin", "return true ? '' : 'Only an admin"],
  'a check that cannot be read is ignored at the save': [F, '  if (read.err) return read.err;\n  if (!read.line', '  if (!read.line'],
  'a check that cannot be read still opens the window': [F, "if (read.err) return ptOpenDialog({ title: 'Issue for ' + obUC(orderNo), subtitle: read.err });", ''],
  'a completed line counts as in production': [F, "  if (!(l.pendingMake > 0)) return [];   // made in full", "  if (false) return [];   // made in full"],
  'pieces from stock count as pressed work': [F, '(+l.pressed || 0) - Math.min(+l.qty || 0, +l.fromStock || 0)', '(+l.pressed || 0)'],
  'cloth given out is not production': [F, "[cloth && 'cloth given out'", "[false && 'cloth given out'"],
  'cut pieces are not production': [F, 'l.cut > 0 && `${nf(l.cut)} cut`', 'false'],
  'karigar work is not production': [F, 'l.issued > 0 && `${nf(l.issued)} with karigars`', 'false'],
  'printing is not production': [F, 'l.printed > 0 && `${nf(l.printed)} printed`', 'false'],
  'the cloth mark is not read fresh': [F, "ptGetFresh('pt_flowDemand/' + flowKey(orderNo, sku) + '/fabricReady')", 'null'],
  'the registers are not read again': [F, ", ...['ob', 'cut', 'base', 'press'].map(ptReadReg)", ''],
  'the list is drawn even when refused': [F, 'if (!err) renderFgi();', 'renderFgi();'],
  'the list is never drawn again': [F, 'if (!err) renderFgi();', ''],
  'a Shopify order says nothing of shipping': [F, "'The store gives the pieces up, the order counts them as made, and shipping is handed them to accept.'", "'The store gives the pieces up.'"],
  'the Order Console credits more than the line owed': [DONE, 'ordStockCredit(key, Math.min(pcs, ordStockOwed(l)), issue)', 'ordStockCredit(key, pcs, issue)'],
  'the Order Console credits nothing': [DONE, 'ordStockCredit(key, Math.min(pcs, ordStockOwed(l)), issue)', 'ordStockCredit(key, 0, issue)'],
  'the order book is written when nothing is credited': [DONE, 'if (!credit) return { lineNow: {} };', ''],
  'the issue row carries only what was credited': [DONE, 'qty: pcs, date: p2(d.getDate())', 'qty: Math.min(pcs, ordStockOwed(l)), date: p2(d.getDate())'],
  'the reason given is ignored': [DONE, "reason: v.reason || 'Order Console — completed from ready stock'", "reason: 'Order Console — completed from ready stock'"],
  'the Order Console button allows more than owed': [DONE, 'if (parseInt(v.pcs, 10) > owed)', 'if (false)'],
  'a Shopify line is completed here': [DONE, "if (ordIsMto(l.orderNo)) return 'Shopify and Online", "if (false) return 'Shopify and Online"],
  'the stock is not read again': [DONE, 'const unread = await fgiStockReread(); if (unread) return unread;', ''],
  'the board record is not read fresh': [SHP, "try { own = await ptGetFresh(SHPB_NODE + '/' + key); }", 'try { own = SHPB.ready[key]; }'],
  'a board record that cannot be read is ignored': [SHP, "catch (e) { return { err: `Nothing was saved — ${r.orderNo}'s board record could not be read (${e.message || e}). Check the connection and try again.` }; }", 'catch (e) { own = null; }'],
  'the fresh record is not used for the count': [SHP, 'if (own) SHPB.ready[key] = own; else delete SHPB.ready[key];', ''],
  'the count starts again from nothing': [SHP, 'stockQty: line.stk + credit, by: ME.email', 'stockQty: credit, by: ME.email'],
  'a refused hand-over is returned, so the dialog stays open': [SHP, "if (err) shpbHandOverFailed(pcs, err);\n  return '';", "if (err) return err;\n  return '';"],
  'a refused hand-over is not said': [SHP, 'if (err) shpbHandOverFailed(pcs, err);', ''],
  'the board write ignores the reason given': [SHP, "reason: v.reason || 'SHP board — completed from ready stock'", "reason: 'SHP board — completed from ready stock'"],
  'the board write allows more than the line needs': [SHP, 'if (pcs > line.need) return', 'if (false) return'],
  'the board write does not ask shipping': [SHP, 'const err = await shpReceiveWrite([{', 'const err = await Promise.resolve([{'],
  'the issue and the credit are two writes': [DONE, 'const seen = await ptGetFresh(path), total = (parseInt(seen, 10) || 0) + credit;', 'const seen = await ptGetFresh(path), total = credit;'],
  'a line another PC changed is not read again': [DONE, 'if (!(await ptCas(path, seen, total))) return total;', 'await ptCas(path, seen, total); return total;'],
  'a credit that fails leaves the issue row standing': [DONE, "return { err: await fgigGiveBack(issue, 'Not saved: ' + (x.message || x) + '.') };", "return { err: 'Not saved: ' + (x.message || x) };"],
  'the Custom box is refused pieces of a pressed line': [SHP, 'const credit = Math.min(pcs, line.need), key = line.key;', 'if (pcs > line.need) return "Only " + line.need + " piece(s) of this line still need to be made.";\n  const credit = Math.min(pcs, line.need), key = line.key;'],
};
const FGA = 'inventory/fg-store-alloc.js';
Object.assign(breaks, {
  'a website order gets no button': [F, '!(fgcLineOf(o.no, sku) || o.web)', '!fgcLineOf(o.no, sku)'],
  'every order with no line gets a button': [F, '!(fgcLineOf(o.no, sku) || o.web)', 'false'],
  'the button is not marked as a website order': [F, "${o.web ? ' data-fgcweb=\"1\"' : ''}", ''],
  'the website order flag is lost on click': [F, ", b.hasAttribute('data-fgcweb'));", ');'],
  'a website order is asked about production': [F, 'if (web && !fgcLineOf(orderNo, sku)) return fgcIssueForm(', 'if (false) return fgcIssueForm('],
  'a website order says the Order Console counts it': [F, 'const fgcWhatHappens = l => (l.web\n  ?', 'const fgcWhatHappens = l => (false\n  ?'],
  'a website order is saved through the Order Console': [F, 'const write = l.web ? fgcWebWrite : ordFromStockWrite;', 'const write = ordFromStockWrite;'],
  'a website order is checked for production again': [F, "const stop = l.web ? '' : await fgcStillAllowed(l, ask);", 'const stop = await fgcStillAllowed(l, ask);'],
  'the website issue does not name the order': [F, ' shpOrderNo: l.orderNo,', ''],
  'the website issue forgets who it is for': [F, "issuedFor: 'Shopify order ' + l.orderNo,", ''],
  'the website issue skips the stock re-read': [F, 'const unread = await fgiStockReread(); if (unread) return unread;\n  const short = fgiOutCheck(l.sku', 'const short = fgiOutCheck(l.sku'],
  'the website issue skips the enough-stock check': [F, "const short = fgiOutCheck(l.sku, pcs, 'ISSUE', 0); if (short) return short;", ''],
  'the website issue skips the kept-for-others check': [F, 'const kept = fgaIssueRefusal([{ sku: l.sku, qty: pcs, orders: [{ orderNo: l.orderNo, qty: pcs }] }]); if (kept) return kept;', ''],
  'the website issue accepts no pieces': [F, 'if (!(pcs >= 1)) return FGIG_PIECES_WHY;', ''],
  'a failed website save is called saved': [F, "catch (x) { return `Not saved: ${l.orderNo} · ${l.sku} (${x.message || x})`; }", "catch (x) { return ''; }"],
  'the website issue row is not kept in the list': [F, "  FGI.rows = (FGI.rows || []).concat(issue);\n  return '';\n}\n/** The production check again", "  return '';\n}\n/** The production check again"],
  'noted website orders are not marked': [FGA, 'pending: Number(o.pcs), web: true }));', 'pending: Number(o.pcs) }));'],
  'issues since the figure are not taken off': [FGA, "pending: Math.max(0, o.pending - (since.get(obUC(o.no) + '|' + key) || 0))", 'pending: o.pending'],
  'issues before the figure are taken off twice': [FGA, '> (Number(figure.at) || 0)', '> 0'],
  'the store check knows no website order': [FGA, 'if (!lines.length) return fgaWebPendingOf(orderNo, key, hold);', ''],
  'the website pending ignores which order': [FGA, 'o.web && obUC(o.no) === obUC(orderNo)', 'o.web'],
});
let survived = 0;
const tmp = path.join(os.tmpdir(), 'teeth-custom-issue-' + process.pid + '.js');
for (const [name, [file, from, to]] of Object.entries(breaks)) {
  const src = fs.readFileSync(path.join(APP, file), 'utf8').replace(/\r\n/g, '\n');
  if (!src.includes(from)) { console.log('  NOT APPLIED ' + name); survived++; continue; }
  fs.writeFileSync(tmp, src.replace(from, () => to));
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'custom-issue-test.js')], { env: Object.assign({}, process.env, { CUSTOM_MUT_FILE: file, CUSTOM_MUT_SRC: tmp }) });
  const caught = run.status !== 0;
  if (!caught) survived++;
  console.log((caught ? '  caught   ' : '  SURVIVED ') + name);
}
fs.rmSync(tmp, { force: true });
console.log('\n' + (Object.keys(breaks).length - survived) + ' of ' + Object.keys(breaks).length + ' broken copies caught');
process.exit(survived ? 1 : 0);
