/* TEETH for the FBA Dispatch / Receive-from-Excel / Pack & verify fixes: each line below breaks one rule on purpose, in a copy of
 * the app file, and the suite that guards it must fail every time.
 *   node tests/teeth/teeth-fgfix.js */
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const APP = path.join(__dirname, '..', '..', 'src', 'app');
const TESTS = path.join(__dirname, '..');

/* How each suite is told to load a broken copy of one app file. */
const MINE = (file, tmp) => ({ MUT_FILE: file, MUT_SRC: tmp });
const SUITES = {
  claim: { test: 'fba-claim-test.js', env: MINE },
  excel: { test: 'fg-receive-excel-test.js', env: MINE },
  lists: { test: 'fba-lists-test.js', env: (file, tmp) => ({ FGA_MUT_FILE: file, FGA_MUT_SRC: tmp }) },
  pack: { test: 'pack-verify-test.js', env: (file, tmp) => ({ PKV_SRC: tmp }) },
};
const DISP = 'inventory/fba-dispatch.js', SHIP = 'inventory/fba-ship-excel.js', REC = 'inventory/fg-receive-excel.js', LISTS = 'inventory/fba-lists.js', PKV = 'inventory/pack-verify.js';

const breaks = {
  /* two PCs on one dispatch */
  'no hold is taken': ['claim', DISP, "if (!(await ptCas(FBA_LEDGER + id, seen, mine))) return Object.assign(last, { seen, mine });", 'return Object.assign(last, { seen });'],
  'a hold in force is ignored': ['claim', DISP, 'if (fbaHoldLive(seen)) return', 'if (false) return'],
  'a hold nobody finished never frees': ['claim', DISP, 'const fbaHoldLive = r => !!r.fbaHoldAt && Date.now() - Date.parse(r.fbaHoldAt) <= FBA_HOLD_MS;', 'const fbaHoldLive = r => !!r.fbaHoldAt;'],
  'the hold stays after the write': ['claim', DISP, 'held.filter(h => h.mine).forEach(h => { updates[', 'held.filter(h => false).forEach(h => { updates['],
  'a refused save keeps its hold': ['claim', DISP, '    await fbaRelease(held);\n    return Object.assign(planned', '    return Object.assign(planned'],
  'a new return id every press': ['claim', SHIP, "_id: 'FBR-' + lstKey(fgiRowId(row)) + '-' + fbaState(row).returned,", "_id: 'FBR-' + Math.random().toString(36).slice(2),"],
  'the first press is not recognised again': ['claim', SHIP, 'if (back.press && row.fbaPress === back.press) { again.push(id); continue; }', ''],
  'a typed count is cut down': ['claim', SHIP, "const fbaWholePcs = text => (/^\\d+$/.test(String(text).trim()) ? Number(String(text).trim()) : 0);", 'const fbaWholePcs = text => parseInt(text, 10) || 0;'],
  'the Return box takes 2.7': ['claim', SHIP, "if (typedQty !== '' && !fbaWholePcs(typedQty)) return 'Put in how many pieces are coming back", "if (false) return 'Put in how many pieces are coming back"],
  'the Ship box takes 2.7': ['claim', SHIP, "if (typedQty !== '' && !fbaWholePcs(typedQty)) return 'Put in how many pieces are shipping", "if (false) return 'Put in how many pieces are shipping"],
  'an Excel date is not read': ['claim', SHIP, 'const dmy = fgsDate(raw);', "const dmy = '';"],
  /* Receive from Excel */
  'a month 25 passes as a date': ['excel', REC, "if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return '';", 'if (false) return "";'],
  'tomorrow passes': ['excel', REC, "return ptDateErr(ptIsoDate(dmy), `Row ${v.line} (${v.sku}) date`, 'fixed');", "return '';"],
  'the refusal does not name the row': ['excel', REC, '`Row ${v.line} (${v.sku}) date`', "'Date'"],
  'an issue sheet does not judge its dates': ['excel', REC, "const dateWhy = v.date && date ? fgiXlDateWhy(v, date) : '';\n    if (!v.sku) it.err = 'Put in the SKU.';\n    else if (!known.has(v.sku)) it.err = `${v.sku} is not in the master database.`;\n    else if (!isFinite(qty) || qty < 1) it.err = 'Put in how many pieces — a whole number, 1 or more.';\n    else if (!date) it.err = `\"${v.date}\" is not a date — write it as DD-MM-YYYY.`;\n    else if (dateWhy) it.err = dateWhy;\n    else if (!who)", "const dateWhy = '';\n    if (!v.sku) it.err = 'Put in the SKU.';\n    else if (!known.has(v.sku)) it.err = `${v.sku} is not in the master database.`;\n    else if (!isFinite(qty) || qty < 1) it.err = 'Put in how many pieces — a whole number, 1 or more.';\n    else if (!date) it.err = `\"${v.date}\" is not a date — write it as DD-MM-YYYY.`;\n    else if (dateWhy) it.err = dateWhy;\n    else if (!who)"],
  'a new row id every time the file is read': ['excel', REC, 'return lstKey(`${prefix}-XL-${fileName', 'return prefix + Math.random() + lstKey(`${prefix}-XL-${fileName'],
  'every row of a file has the same id': ['excel', REC, '-R${v.line}-', '-'],
  'a failed patch says only Not saved': ['excel', REC, 'if (wrote.err) { renderFgi(); return fgiXlPartWhy(p, wrote); }', "if (wrote.err) return 'Not saved.';"],
  'the saved part is not shown on screen': ['excel', REC, 'FGI.rows = fgiXlMerge(recs.slice(0, wrote.saved));', 'FGI.rows = FGI.rows;'],
  'the sheet is dropped after a part save': ['excel', REC, 'if (wrote.err) { renderFgi(); return', 'if (wrote.err) { FGI_XL = null; renderFgi(); return'],
  'the retry counts the saved issues again': ['excel', REC, 'const pending = fgiXlUnsaved(p.good.map(x => x.rec));', 'const pending = p.good.map(x => x.rec);'],
  'a row can be on screen twice': ['excel', REC, '.filter(r => !ids.has(fgiRowId(r))).concat(recs)', '.concat(recs)'],
  /* two FBA lists for one SKU */
  'Ship does not ask the repeat rule': ['lists', LISTS, "if (repeat.err) return 'Not shipped — ' + repeat.err;", 'if (false) return "";'],
  'anybody ships a repeat': ['lists', LISTS, 'if (repeat && !fapMayApprove()) return { err:', 'if (false) return { err:'],
  'the approver who ships a repeat is not noted': ['lists', LISTS, 'return { list: Object.assign({}, list, { lines }) };\n}\n/** The movements', 'return { list };\n}\n/** The movements'],
  'a list counts its own movements as earlier': ['lists', LISTS, '.some(r => r.fbaListId !== id)', '.length > 0'],
  /* Pack & verify */
  'Finish does not wait for the running save': ['pack', PKV, 'while (PKV.saving) await PKV.saving;', 'if (PKV.saving) return;'],
};

let survived = 0;
const tmp = path.join(os.tmpdir(), 'teeth-fgfix-' + process.pid + '.js');
for (const [name, [suite, file, from, to]] of Object.entries(breaks)) {
  const src = fs.readFileSync(path.join(APP, file), 'utf8').replace(/\r\n/g, '\n');
  if (!src.includes(from)) { console.log('  NOT APPLIED ' + name); survived++; continue; }
  fs.writeFileSync(tmp, src.replace(from, () => to));
  const s = SUITES[suite];
  const run = spawnSync(process.execPath, [path.join(TESTS, s.test)], { env: Object.assign({}, process.env, s.env(file, tmp)), timeout: 120000, encoding: 'utf8' });
  const caught = run.status !== 0;
  if (!caught) survived++;
  console.log((caught ? '  caught   ' : '  SURVIVED ') + name);
}
fs.rmSync(tmp, { force: true });
console.log('\n' + (Object.keys(breaks).length - survived) + ' of ' + Object.keys(breaks).length + ' broken copies caught');
process.exit(survived ? 1 : 0);
