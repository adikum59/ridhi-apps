/* Takes pieces of the app's own source for the FBA Dispatch, Receive-from-Excel and FBA list suites, so the tests run the real
 * functions and cannot drift from them. A teeth run sets MUT_FILE=<path under src/app> and MUT_SRC=<a broken copy of that file>:
 * the suites then load the broken copy in place of the real one. */
const fs = require('fs'), path = require('path');
const APP = path.join(__dirname, '..', 'src', 'app');

const appFile = rel => {
  const real = path.join(APP, rel), from = process.env.MUT_FILE === rel ? process.env.MUT_SRC : real;
  return fs.readFileSync(from, 'utf8').replace(/\r\n/g, '\n');
};
/** The text from `from` up to (not including) `to`, in one app file. */
function between(rel, from, to) {
  const src = appFile(rel), a = src.indexOf(from);
  if (a < 0) throw new Error('not found in ' + rel + ': ' + from);
  const b = src.indexOf(to, a + 1);
  if (b < 0) throw new Error('end not found in ' + rel + ': ' + to);
  return src.slice(a, b) + '\n';
}
/** One whole function (or async function) by name, from its first line to its closing brace. */
function whole(rel, name) {
  const src = appFile(rel), i = src.search(new RegExp('^(async )?function ' + name + '\\(', 'm'));
  if (i < 0) throw new Error(name + ' not found in ' + rel);
  return src.slice(i, src.indexOf('\n}', i) + 2) + '\n';
}
/** One single-line statement, from `start` to the end of its line. */
function line(rel, start) { return between(rel, start, '\n'); }

/** The pass / fail counting every suite uses. */
function suite() {
  let pass = 0, fail = 0;
  return {
    ok(name, cond, extra) { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? ' - ' + extra : '')); } },
    done() { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); },
  };
}
const copy = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const tick = () => new Promise(r => setImmediate(r));

/** The app's date rules (core/helpers.js), as the page has them. */
const DATE_RULES = () => line('core/helpers.js', 'const dToday') + line('core/helpers.js', 'const dAdd') + line('core/helpers.js', 'const dDiff')
  + between('core/helpers.js', 'const PT_DATE_BACK_DAYS', 'function ptDateErr(') + whole('core/helpers.js', 'ptDateErr')
  + whole('core/database-read.js', 'ptDtMs') + between('production/whatsapp.js', 'const ptIsoDate = v =>', '};\n') + '};\n';

module.exports = { appFile, between, whole, line, suite, copy, tick, DATE_RULES };
