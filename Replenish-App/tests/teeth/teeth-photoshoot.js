/* TEETH for tests/photoshoot-test.js: break the photoshoot rules on purpose and the suite must fail every time.
 *   node tests/teeth/teeth-photoshoot.js */
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const APP = path.join(__dirname, '..', '..', 'src', 'app');
const P = 'inventory/fg-photoshoot.js', A = 'inventory/fg-store-alloc.js', V = 'orders/vendor-holdings.js';
const breaks = {
  'on for everybody': [P, "return typeof window !== 'undefined' && !!window.__TEST_ERP;", 'return true;'],
  'no need for the store shares': [P, 'if (!fgaOn()) return false;', ''],
  'a new product keeps 2, not 4': [P, 'return { pcs: SHOOT_NEW_PCS, since: added };', 'return { pcs: SHOOT_PCS, since: added };'],
  'new for ever': [P, 'now - added < SHOOT_NEW_DAYS * SHOOT_DAY_MS', 'true'],
  'new for a day': [P, 'now - added < SHOOT_NEW_DAYS * SHOOT_DAY_MS', 'now - added < SHOOT_DAY_MS'],
  'a product that is not shot is new': [P, 'const isNew = shootProductOf(m) && added > 0', 'const isNew = added > 0'],
  'an old SKU with no date is new': [P, 'added > 0 && now - added', 'now - added'],
  'after the new months nothing is kept': [P, 'return { pcs: SHOOT_PCS, since: added + SHOOT_NEW_DAYS * SHOOT_DAY_MS };', 'return { pcs: 0, since: 0 };'],
  'the list is ignored': [P, "const listed = Number(((node || {}).skus || {})[key]) || 0;", 'const listed = 0;'],
  'a size is not turned smaller side first': [P, '.sort((a, b) => a - b)', ''],
  'every tablecloth size is shot': [P, "[/table ?cloth/i, ['60x90', '70x108', '90 round']]", "[/table ?cloth/i, ['60x90', '70x108', '90 round', '60x120', '72x160']]"],
  'Dish Cloth is shot only in some sizes': [P, 'dish ?cloth|', ''],
  'lampshades are not shot': [P, '|lamp ?shade/i', '/i'],
  'issued for the shoot does not come off': [P, "r.forShoot === true && shpHoldKey", "r.forShoot === false && shpHoldKey"],
  'an ordinary issue comes off the shoot pieces': [P, "r.forShoot === true && shpHoldKey", "shpHoldKey"],
  'another SKU\'s issue comes off': [P, 'shpHoldKey(r.sku) === key', 'true'],
  'issues before the pieces were given come off': [P, '&& !(Date.parse(r.createdAt) < since)', ''],
  'pieces never run out': [P, 'return Math.max(0, given.pcs - shootUsed(key, FGI.rows, given.since));', 'return given.pcs;'],
  'the shoot pieces are not given out first': [A, "const photo = take(typeof shootPcs === 'function' ? shootPcs(sku) : 0);", 'const photo = 0;'],
  'the shoot is served after Custom': [A, "const photo = take(typeof shootPcs === 'function' ? shootPcs(sku) : 0);   // kept for the photo shoot (fg-photoshoot.js); 0 with its switch off\n  const custom = take((book.ordered[shpHoldKey(sku)] || 0) + fgiHeld(sku, hold));",
    "const custom = take((book.ordered[shpHoldKey(sku)] || 0) + fgiHeld(sku, hold));\n  const photo = take(typeof shootPcs === 'function' ? shootPcs(sku) : 0);"],
  'a shoot issue is held to the order rules': [A, 'if (w.shoot) return shootIssueWhy(w.sku, w.qty, shares.photo);', ''],
  'the shoot flag is lost when rows are merged': [A, 'had.shoot = had.shoot || w.shoot === true;', ''],
  'a shoot issue may take more than is kept': [P, 'if (qty <= kept) return \'\';', "return '';"],
  'the form does not mark the row': [V, '    fields.forShoot = true;\n', ''],
  'the form gives the shoot an order': [V, "fields.noOrderWhy = 'Photo shoot';", "fields.noOrderWhy = 'Photo shoot'; fields.orders = [{ orderNo: 'X', qty }];"],
  'a "2 Units" cell is not read': [P, "String(count).replace(/units?/i, '')", 'String(count)'],
  'pieces left out are 0': [P, 'count === undefined || count === \'\' ? SHOOT_PCS :', "count === undefined || count === '' ? 0 :"],
  'a line that cannot be read is dropped quietly': [P, '{ bad.push(line); return; }', 'return;'],
  'anybody changes the list': [P, "if (!ME.admin) {", 'if (false) {'],
  'a failed save is shown as saved': [P, "return 'The list could not be saved. Nothing was changed. Try again.'; }", "}"],
  'the list is kept even when the save failed': [P, "try { await ptPatch({ [SHOOT_PATH]: next }, { timeoutMs: SHOOT_SAVE_MS }); }\n      catch (e) { console.warn('Photoshoot list: save failed —', e);", "FGI.set = Object.assign({}, FGI.set, { _photoshoot: next });\n      try { await ptPatch({ [SHOOT_PATH]: next }, { timeoutMs: SHOOT_SAVE_MS }); }\n      catch (e) { console.warn('Photoshoot list: save failed —', e);"],
  'an empty list replaces the old one': [P, "if (!Object.keys(got.skus).length) return 'The list is empty. Paste the SKUs first.';", ''],
};
let caught = 0, missed = [];
for (const [name, [file, from, to]] of Object.entries(breaks)) {
  const src = fs.readFileSync(path.join(APP, file), 'utf8').replace(/\r\n/g, '\n');
  if (!src.includes(from)) { console.log('  BAD   ' + name + ' — the text to break is not in ' + file); missed.push(name); continue; }
  const tmp = path.join(os.tmpdir(), 'teeth-shoot-' + process.pid + '.js');
  fs.writeFileSync(tmp, src.replace(from, () => to));
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'photoshoot-test.js')], { env: Object.assign({}, process.env, { FGA_MUT_FILE: file, FGA_MUT_SRC: fs.readFileSync(tmp, 'utf8') }), encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) { caught++; console.log('  CAUGHT ' + name); } else { missed.push(name); console.log('  MISSED ' + name); }
  fs.unlinkSync(tmp);
}
console.log('\n' + caught + ' broken copies caught, ' + missed.length + ' not' + (missed.length ? ': ' + missed.join('; ') : ''));
process.exit(missed.length ? 1 : 0);
