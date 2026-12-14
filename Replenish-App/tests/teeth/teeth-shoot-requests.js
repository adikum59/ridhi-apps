/* TEETH for tests/shoot-requests-test.js: break the photoshoot request rules on purpose and the suite must fail every time.
 *   node tests/teeth/teeth-shoot-requests.js */
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const APP = path.join(__dirname, '..', '..', 'src', 'app');
const A = 'inventory/fg-store-alloc.js', R = 'inventory/fg-shoot-requests.js', P = 'inventory/fg-photoshoot.js', F = 'inventory/finished-goods.js', T = 'inventory/fg-tabs.js';
const breaks = {
  'a computer cannot turn it off with 0': [R, "if (own === '0') return false;", ''],
  'needs no photoshoot pieces switch': [R, "if (typeof shootOn !== 'function' || !shootOn()) return false;", ''],
  'the flag is ignored': [R, "const everybody = localStorage.getItem(SHR_FLAG_KEY); if (everybody === '1') return true; if (everybody === '0') return false;", ''],
  'the flag beats a computer\'s own choice': [R, "const own = localStorage.getItem('shootReq'); if (own === '1') return true; if (own === '0') return false;\n    const everybody = localStorage.getItem(SHR_FLAG_KEY); if (everybody === '1') return true; if (everybody === '0') return false;", "const everybody = localStorage.getItem(SHR_FLAG_KEY); if (everybody === '1') return true; if (everybody === '0') return false;\n    const own = localStorage.getItem('shootReq'); if (own === '1') return true; if (own === '0') return false;"],
  'a cleared flag stays on the computer': [R, "else localStorage.removeItem(SHR_FLAG_KEY);", "else localStorage.setItem(SHR_FLAG_KEY, '1');"],
  'live is off unless a computer or the flag says on': [R, "this browser blocks saved settings, so the switch uses its default (on).'); }\n  return true;", "this browser blocks saved settings, so the switch uses its default (on).'); }\n  return shpOnTestSite();"],
  'anybody may ask': [R, 'const shrCanAsk = () => !spIsVendor() && !!(ME.admin || (ME.tabs || []).includes(SHR_RIGHT));', 'const shrCanAsk = () => true;'],
  'a vendor may ask': [R, 'const shrCanAsk = () => !spIsVendor() &&', 'const shrCanAsk = () =>'],
  'the asker may approve': [R, 'const shrCanDecide = () => fgiCanEntry();', 'const shrCanDecide = () => true;'],
  'the cap is not checked': [R, 'if (pcs <= room) return \'\';', "return '';"],
  'pieces at the shoot do not count against the cap': [R, 'const taken = shrAskedPcs(sku) + shrOutPcs(sku)', 'const taken = shrAskedPcs(sku)'],
  'requests waiting do not count against the cap': [R, 'const taken = shrAskedPcs(sku) + shrOutPcs(sku)', 'const taken = shrOutPcs(sku)'],
  'a SKU off the list can be asked for': [R, 'if (cap <= 0) return', 'if (false) return'],
  'a SKU outside the Master can be asked for': [R, "if (!sku || !fgiMaster(sku).sku) return", 'if (false) return'],
  'a half piece is read as a whole one': [R, 'fgigPieces(v.pcs)', 'parseInt(v.pcs, 10)'],
  'the same SKU twice is two requests judged apart': [R, 'had.pcs += a.pcs;', 'had.pcs = a.pcs;'],
  'one refused SKU does not stop the others': [R, 'const refused = bySku.map(a => shrAskWhy(a.sku, a.pcs)).find(Boolean);\n  if (refused) return refused;', ''],
  'a failed save is shown as sent': [R, "return 'The request could not be saved. Nothing was asked for. Try again.'; }", '}'],
  'a request is kept on screen though it failed': [R, "  try { await ptPatch(Object.fromEntries(recs.map", "  shrKeep(recs);\n  try { await ptPatch(Object.fromEntries(recs.map"],
  'a decided request can be approved again': [R, "if (!q || q.status !== 'pending') return 'This request has already been decided. Refresh the screen to see it.';\n  const who", 'const who'],
  'approving needs nobody to take the pieces': [R, "if (!who) return 'Say who takes", "if (false) return 'Say who takes"],
  'approving takes pieces kept for orders': [R, "const refused = fgaIssueRefusal([{ sku: q.sku, qty: fgiNum(q.pcs), orders: [], shoot: true }]); if (refused) return refused;", ''],
  'approving does not read the stock again': [R, '  const unread = await fgiStockReread(); if (unread) return unread;\n  const short', '  const short'],
  'two approvers both succeed': [R, 'said = await shrCasFresh(SHR_PATH + \'/\' + q.id, q, next);', "said = ''; await ptPatch({ [SHR_PATH + '/' + q.id]: next });"],
  'the issue is not marked for the shoot': [R, 'forShoot: true, shootReq: q.id,', 'shootReq: q.id,'],
  'the issue is not checked against other PCs': [R, "lost = await fgigIssue(rec, fgigRowSaves(rec, () => ptPut('pt_fgiLedger/' + rec._id, rec)));", "await ptPut('pt_fgiLedger/' + rec._id, rec); lost = '';"],
  'a lost issue leaves the request approved': [R, 'if (lost) return lost + await shrUnclaim(q, next);', 'if (lost) return lost;'],
  'a failed issue is shown as done': [R, "lost = 'The pieces could not be issued. Nothing was changed.'; }", "lost = ''; }"],
  'a rejection needs no reason': [R, "if (!reason) return 'Say why", "if (false) return 'Say why"],
  'the reason is not kept for the asker': [R, ', rejectWhy: reason }', ' }'],
  'a rejection leaves the request waiting': [R, "const next = Object.assign({}, q, { status: 'rejected'", "const next = Object.assign({}, q, { status: 'pending'"],
  'receive back brings part of the pieces': [R, "qty: fgiNum(issue.qty), date: shrLedgerDay(d),\n    receivedFrom", "qty: Math.max(1, fgiNum(issue.qty) - 1), date: shrLedgerDay(d),\n    receivedFrom"],
  'receive back can be pressed twice': [R, "if (!issue) return 'These pieces are already back", "if (false) return 'These pieces are already back"],
  'receive back row has a new id each time': [R, "_id: 'RCP-' + fgiRowId(issue)", "_id: fgiNewId('RCP')"],
  'the return is not tied to its issue': [R, 'shootReturnOf: fgiRowId(issue),', ''],
  'pieces back still count as at the shoot': [R, "r.forShoot === true && !back.has(fgiRowId(r)));\n  const by", "r.forShoot === true);\n  const by"],
  'any issue counts as at the shoot': [R, "r.txnType === 'ISSUE' && r.forShoot === true && !back.has", "r.txnType === 'ISSUE' && !back.has"],
  'the asker receives back': [R, "async function shrReceiveBack(issueId) {\n  if (!shrCanDecide()) return FGI_NO_ENTRY;", 'async function shrReceiveBack(issueId) {'],
  'a failed receive back is shown as done': [R, "return 'The pieces could not be received back. Nothing was changed. Try again.'; }", '}'],
  'a request of another SKU keeps pieces here': [R, 'shrSameSku(q.sku, sku)).sort', 'true).sort'],
  'a decided request still keeps pieces': [R, "q.status === 'pending' && shrSameSku(q.sku, sku)", 'shrSameSku(q.sku, sku)'],
  'requests count with the switch off': [R, 'if (!shrOn()) return [];', ''],
  'the waiting SKU does not come first': [R, 'const shrAskedFirst = (a, b) => (shrPendingOf(b.sku).length > 0) - (shrPendingOf(a.sku).length > 0);', 'const shrAskedFirst = () => 0;'],
  'the count is shown to everybody': [R, 'const n = on && shrCanDecide() ?', 'const n = on ?'],
  'old rejections stay for ever': [R, 'Date.parse(q.decidedAt) >= cutoff', 'true'],
  'the old buttons stay with requests on': [R, "['fgShootAllot', 'fgShootIssue'].forEach(id => { if ($(id)) $(id).classList.toggle('hide', on); });", ''],
  'the list stays when the switch goes off': [R, "if (!on && $('fgView').value === 'shoot') $('fgView').value = 'stock';", ''],
  'the screen does not draw the list': [F, "if (view === 'shoot' && typeof shrOn === 'function' && shrOn()) return shrRender();", ''],
  'Export is not the photoshoot list': [F, "if (view === 'shoot') return shrExport();", ''],
  'the search is ignored': [R, "!text || words(r).includes(text)", 'true'],
  'Export sends what the search left out too': [R, "const rows = shrSought(shrListRows()); if (!rows.length) return;", "const rows = shrListRows(); if (!rows.length) return;"],
  'the screen lists every SKU, not only the Photoshoot list': [R, "shootCap(shpHoldKey(m.sku), node, m, now) > 0", 'true'],
  'Allotted shows the pieces asked, not the pieces at the shoot': [R, "allotted: shrOutPcs(m.sku)", "allotted: shrAskedPcs(m.sku)"],
  'the screen draws every row at once': [R, "found.slice(0, SHR_LIST_MAX)", "found"],
  'the Request button shows to everybody': [R, ", ask = shrCanAsk();", ", ask = true;"],
  'a rejection never shows on its row': [R, "why: refused ? `${refused.rejectWhy || ''} — ${shrWho(refused.decidedBy)}` : ''", "why: ''"],
  'the Issue list shows to the photo shoot team': [R, "  if (!shrCanDecide()) return '';\n  const waiting = shrAll()", "  const waiting = shrAll()"],
  'the Issue list shows on every tab': [R, "FGTAB.tab === 'issue'", 'true'],
  'the column keeps the automatic cap with requests on': [P, "if (typeof shrOn === 'function' && shrOn()) return 0;", ''],
  'a shoot issue is held to pieces set aside with requests on': [A, "if (w.shoot) return (typeof shrOn === 'function' && shrOn()) ? shootIssueExcessWhy(w, shares.excess) : shootIssueWhy(w.sku, w.qty, shares.photo);", "if (w.shoot) return shootIssueWhy(w.sku, w.qty, shares.photo);"],
  'the claim compares a rebuilt copy, not the stored one': [R, 'return ptCas(path, fresh, next);', 'return ptCas(path, Object.fromEntries(Object.keys(seen).sort().map(k => [k, seen[k]])), next);'],
  'the claim does not check the screen still holds what is stored': [R, "if (!fresh || !ptSame(fresh, seen)) return 'changed';", "if (!fresh) return 'changed';"],
  'the Photoshoot tab shows with the switch off': [T, "FGT_TABS.filter(fgtTabOffered).map", "FGT_TABS.map"],
  'the Photoshoot tab has no count': [T, "['receive', 'shoot', 'todo'].includes(t.key)", "['receive', 'todo'].includes(t.key)"],
  'a request waiting sets pieces aside': [P, "if (typeof shrOn === 'function' && shrOn()) return 0;", "if (typeof shrOn === 'function' && shrOn()) return shrAskedPcs(sku);"],
  'the column shows its share, not the pieces at the shoot': [A, "share === 'photo' && typeof shrOn === 'function' && shrOn() ? shrOutPcs(r.sku) : r.alloc[share]", "r.alloc[share]"],
  'the column shows the pieces at the shoot with requests off': [A, "share === 'photo' && typeof shrOn === 'function' && shrOn() ?", "share === 'photo' ?"],
  'the cells ignore the Photoshoot figure': [A, "nf(fgaShown(r, k))) || fgaNum(fgaShown(r, k))", "nf(r.alloc[k])) || fgaNum(r.alloc[k])"],
  'the card ignores the Photoshoot figure': [A, "const figure = `${label} <b>${nf(fgaShown(r, k))}</b>`;", "const figure = `${label} <b>${nf(r.alloc[k])}</b>`;"],
  'pieces back stay in the column': [R, "r.txnType === 'RECEIVE' && r.shootReturnOf).map(r => r.shootReturnOf)", "r.txnType === 'RECEIVE' && r.shootReturnOf).map(r => '')"],
  'two issues count as one': [R, "by.set(shpHoldKey(r.sku), (by.get(shpHoldKey(r.sku)) || 0) + fgiNum(r.qty))", "by.set(shpHoldKey(r.sku), fgiNum(r.qty))"],
  'the count is kept after the ledger changes': [R, 'if (SHR_OUT.rows === rows) return SHR_OUT;', 'if (SHR_OUT.rows) return SHR_OUT;'],
  'a SKU with all pieces at the shoot drops out of the list': [A, " || (typeof shrOutAlone === 'function' && shrOutAlone(b.sku))", ''],
  'the stock list ignores waiting requests': [F, '(typeof shrAskedFirst === \'function\' ? shrAskedFirst(a, b) : 0) || ', ''],
  'the tab has no count for requests': [T, "shoot: 'shrBadge', ", ''],
  'the SKU cell has no mark': [T, "${typeof shrSkuTag === 'function' ? shrSkuTag(r.sku) : ''}", ''],
  'the panel has no Photoshoot part': [T, "(typeof shrPanelHtml === 'function' ? shrPanelHtml(row.sku) : '')", "''"],
};
let caught = 0, missed = [];
for (const [name, [file, from, to]] of Object.entries(breaks)) {
  const src = fs.readFileSync(path.join(APP, file), 'utf8').replace(/\r\n/g, '\n');
  if (!src.includes(from)) { console.log('  BAD   ' + name + ' — the text to break is not in ' + file); missed.push(name); continue; }
  const tmp = path.join(os.tmpdir(), 'teeth-shr-' + process.pid + '.js');
  fs.writeFileSync(tmp, src.replace(from, () => to));
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'shoot-requests-test.js')], { env: Object.assign({}, process.env, { FGA_MUT_FILE: file, FGA_MUT_SRC: tmp }), encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) { caught++; console.log('  CAUGHT ' + name); } else { missed.push(name); console.log('  MISSED ' + name); }
  fs.unlinkSync(tmp);
}
console.log('\n' + caught + ' broken copies caught, ' + missed.length + ' not' + (missed.length ? ': ' + missed.join('; ') : ''));
process.exit(missed.length ? 1 : 0);
