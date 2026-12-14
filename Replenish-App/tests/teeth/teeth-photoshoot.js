/* TEETH for tests/photoshoot-test.js: break the photoshoot rules on purpose and the suite must fail every time.
 *   node tests/teeth/teeth-photoshoot.js */
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const APP = path.join(__dirname, '..', '..', 'src', 'app');
const L = 'inventory/fg-photoshoot-list.js', P = 'inventory/fg-photoshoot.js', A = 'inventory/fg-store-alloc.js', V = 'orders/vendor-holdings.js', H = 'inventory/fg-shop-hold.js';
const breaks = {
  'off on live again (the old default)': [P, "return true;   // on for everybody, live site included (Ravi, 5 Dec); a computer's own '0' above is the way back", "return typeof window !== 'undefined' && !!window.__TEST_ERP && window.__TEST_ERP.mode !== 'live';"],
  'off everywhere unless a computer says 1': [P, "return true;   // on for everybody, live site included (Ravi, 5 Dec); a computer's own '0' above is the way back", 'return false;'],
  'a computer cannot turn it off with 0': [P, "if (v === '0') return false;", ''],
  'no need for the store shares': [P, 'if (!fgaOn()) return false;', ''],
  'a new product has a cap of 2, not 4': [P, 'return SHOOT_NEW_PCS;', 'return SHOOT_PCS;'],
  'new for ever': [P, 'now - added < SHOOT_NEW_DAYS * SHOOT_DAY_MS) return', 'true) return'],
  'new for a day': [P, 'now - added < SHOOT_NEW_DAYS * SHOOT_DAY_MS) return', 'now - added < SHOOT_DAY_MS) return'],
  'a product that is not shot is new': [P, 'if (product && added > 0 && now', 'if (added > 0 && now'],
  'after the new months there is no cap': [P, 'return product && added > 0 ? SHOOT_PCS : 0;', 'return 0;'],
  'the list is ignored': [P, "const listed = Number(((node || {}).skus || {})[key]) || 0;", 'const listed = 0;'],
  'an allotment above the cap counts in full': [P, 'Math.min(fgiNum(allot.pcs), cap)', 'fgiNum(allot.pcs)'],
  'an allotment is read from the cap, not what staff said': [P, 'Math.min(fgiNum(allot.pcs), cap)', 'cap'],
  'a SKU with no cap can be allotted': [P, 'if (cap <= 0) return', 'if (false) return'],
  'an allotment above the cap is accepted': [P, 'if (want > cap) return', 'if (false) return'],
  'a half piece is accepted': [P, '|| want !== Math.floor(want)', ''],
  'a SKU outside the Master is accepted': [P, "|| !fgiMaster(sku).sku", ''],
  'anybody allots': [P, 'if (!fgiCanEntry()) {', 'if (false) {'],
  'a failed allotment is shown as saved': [P, "return 'The allotment could not be saved. Nothing was changed. Try again.'; }", '}'],
  'the allotment is kept even when the save failed': [P, "catch (e) { console.warn('Photoshoot allotment: save failed for ' + sku + ' —', e);", "catch (e) { FGI.set = Object.assign({}, FGI.set, { _photoshootAllot: { [key]: rec } }); console.warn('Photoshoot allotment: save failed for ' + sku + ' —', e);"],
  'auto allot is off': [P, 'const target = allot ? Math.min(fgiNum(allot.pcs), cap) : cap;', 'const target = allot ? Math.min(fgiNum(allot.pcs), cap) : 0;'],
  'a cleared allotment springs back to the cap': [P, 'const target = allot ? Math.min', 'const target = allot && fgiNum(allot.pcs) > 0 ? Math.min'],
  'pieces never run out': [P, 'return Math.max(0, target - shootUsed(key, FGI.rows, since));', 'return Math.max(0, target);'],
  'issues before the allotment come off': [P, 'const since = allot ? Date.parse(allot.at) || 0 :', 'const since = allot ? 0 :'],
  'auto count ignores the day the list was loaded': [P, 'Math.max(onList ? Date.parse((node || {}).at) || 0 : 0,', 'Math.max(0,'],
  'blank does not go back to auto': [P, 'const rec = want === null ? null :', 'const rec ='],
  'zero is not remembered as none': [P, "String(v.pcs).trim() === '' ? null : Number(v.pcs)", 'Number(v.pcs) || null'],
  'a blank is refused': [P, "if (want === null) return '';", ''],
  'a size is not turned smaller side first': [P, '.sort((a, b) => a - b)', ''],
  'every tablecloth size is shot': [P, "[/table ?cloth/i, ['60x90', '70x108', '90 round']]", "[/table ?cloth/i, ['60x90', '70x108', '90 round', '60x120', '72x160']]"],
  'Dish Cloth is shot only in some sizes': [P, 'dish ?cloth|', ''],
  'lampshades are not shot': [P, '|lamp ?shade/i', '/i'],
  'issued for the shoot does not come off': [P, "r.forShoot === true && shpHoldKey", "r.forShoot === false && shpHoldKey"],
  'an ordinary issue comes off the shoot pieces': [P, "r.forShoot === true && shpHoldKey", "shpHoldKey"],
  'another SKU\'s issue comes off': [P, 'shpHoldKey(r.sku) === key', 'true'],
  'the shoot pieces are not given out first': [A, "const photo = take(typeof shootPcs === 'function' ? shootPcs(sku) : 0);", 'const photo = 0;'],
  'the shoot is served after Custom': [A, "const photo = take(typeof shootPcs === 'function' ? shootPcs(sku) : 0);   // kept for the photo shoot (fg-photoshoot.js); 0 with its switch off\n  const custom = take((book.ordered[shpHoldKey(sku)] || 0) + fgaHeldNow(sku, hold, book));",
    "const custom = take((book.ordered[shpHoldKey(sku)] || 0) + fgaHeldNow(sku, hold, book));\n  const photo = take(typeof shootPcs === 'function' ? shootPcs(sku) : 0);"],
  'a shoot issue is held to the order rules': [A, "if (w.shoot) return (typeof shrOn === 'function' && shrOn()) ? shootIssueExcessWhy(w, shares.excess) : shootIssueWhy(w.sku, w.qty, shares.photo);", ''],
  'the shoot flag is lost when rows are merged': [A, 'had.shoot = had.shoot || w.shoot === true;', ''],
  'a shoot issue may take more than is kept': [P, 'if (qty <= kept) return \'\';', "return '';"],
  'the form does not mark the row': [V, '    fields.forShoot = true;\n', ''],
  'the form gives the shoot an order': [V, "fields.noOrderWhy = 'Photo shoot';", "fields.noOrderWhy = 'Photo shoot'; fields.orders = [{ orderNo: 'X', qty }];"],
  'pieces left out are 0': [P, 'count === undefined || count === \'\' ? SHOOT_PCS :', "count === undefined || count === '' ? 0 :"],
  'a line that cannot be read is dropped quietly': [P, '{ bad.push(line); return; }', 'return;'],
  'anybody changes the list': [P, "if (!ME.admin) {", 'if (false) {'],
  'a failed save is shown as saved': [P, "return 'The list could not be saved. Nothing was changed. Try again.'; }", "}"],
  'the list is kept even when the save failed': [P, "try { await ptPatch({ [SHOOT_PATH]: next }, { timeoutMs: SHOOT_SAVE_MS }); }\n      catch (e) { console.warn('Photoshoot list: save failed —', e);", "FGI.set = Object.assign({}, FGI.set, { _photoshoot: next });\n      try { await ptPatch({ [SHOOT_PATH]: next }, { timeoutMs: SHOOT_SAVE_MS }); }\n      catch (e) { console.warn('Photoshoot list: save failed —', e);"],
  'the fixed list is ignored': [P, 'skus: SHOOT_FIXED_SKUS }', 'skus: {} }'],
  'a list an admin saved is ignored': [P, 'return Object.keys((saved || {}).skus || {}).length ? saved :', 'return false ? saved :'],
  'the fixed list loses a SKU': [L, '"RCNE508": 2,', ''],
  'the fixed list gives 3 pieces': [L, '"CPC011-06": 2,', '"CPC011-06": 3,'],
  'the issue has nobody on it': [P, "if (!who) return", "if (false) return"],
  'the issue has no purpose': [P, "if (!why) return", "if (false) return"],
  'the issue is not marked for the shoot': [P, "order: '__shoot' });\n  const refused", "order: '__none', why: why });\n  const refused"],
  'a failed issue is shown as saved': [P, "return 'The issue could not be saved. Nothing was changed. Try again.'; }", "}"],
  'a failed issue is kept on screen': [P, "  try {\n    const lost = await fgigIssue(", "  FGI.rows = (FGI.rows || []).concat(rec);\n  try {\n    const lost = await fgigIssue("],
  'the issue row is not checked against other PCs': [P, "const lost = await fgigIssue(rec, fgigRowSaves(rec, () => ptPut('pt_fgiLedger/' + rec._id, rec)));", "await ptPut('pt_fgiLedger/' + rec._id, rec); const lost = '';"],
  'a piece count of 2.5 is read as 2': [P, 'qty = fgigPieces(v.pcs)', 'qty = parseInt(v.pcs, 10)'],
  'the list and allotments are not read again at the save': [P, 'const [list, allot] = await Promise.all([ptGetFresh(SHOOT_PATH), ptGetFresh(SHOOT_ALLOT_PATH)]);', 'const list = FGI.set._photoshoot, allot = FGI.set._photoshootAllot;'],
  'they are read again even with the switch off': [P, 'if (!shootOn()) return;\n  const [list', 'const [list'],
  'the save does not ask for them to be read again': [H, "if (typeof shootReread === 'function') await shootReread();", ''],
  'anybody issues': [P, "async function shootIssueSave(v) {\n  if (!fgiCanEntry()) return FGI_NO_ENTRY;", "async function shootIssueSave(v) {"],
  'an empty list replaces the old one': [P, "if (!Object.keys(got.skus).length) return 'The list is empty. Paste the SKUs first.';", ''],
};
let caught = 0, missed = [];
for (const [name, [file, from, to]] of Object.entries(breaks)) {
  const src = fs.readFileSync(path.join(APP, file), 'utf8').replace(/\r\n/g, '\n');
  if (!src.includes(from)) { console.log('  BAD   ' + name + ' — the text to break is not in ' + file); missed.push(name); continue; }
  const tmp = path.join(os.tmpdir(), 'teeth-shoot-' + process.pid + '.js');
  fs.writeFileSync(tmp, src.replace(from, () => to));
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'photoshoot-test.js')], { env: Object.assign({}, process.env, { FGA_MUT_FILE: file, FGA_MUT_SRC: tmp }), encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) { caught++; console.log('  CAUGHT ' + name); } else { missed.push(name); console.log('  MISSED ' + name); }
  fs.unlinkSync(tmp);
}
console.log('\n' + caught + ' broken copies caught, ' + missed.length + ' not' + (missed.length ? ': ' + missed.join('; ') : ''));
process.exit(missed.length ? 1 : 0);
