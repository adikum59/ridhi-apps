/* THE FNSKU LIST SHOWS HOW OLD IT IS (Ravi, 2 Dec: it stood at 16 Sep for eleven weeks and every new listing's label read NOT KNOWN).
 * Pack & verify shows the list's age under the start row, red when it is older than a week, and says so under a NOT KNOWN scan.
 *   node tests/fnsku-age-test.js
 *   FGA_MUT_FILE=<path under src/app> FGA_MUT_SRC=<file> runs it against a broken copy (the part at the end does this). */
const { fs, path, appFile, line, whole, store, counts, check: ok } = require('./india-store-harness');
const os = require('os'), { spawnSync } = require('child_process');

const SCAN = 'inventory/fg-scanning.js', VERIFY = 'inventory/pack-verify.js';
const DAY = 864e5;
const NOW = Date.parse('2026-12-02T10:00:00Z');
const fiveCodes = () => new Map([['X001', 'A'], ['X002', 'B'], ['X003', 'C'], ['X004', 'D'], ['X005', 'E']]);

/** The app's own age rule, over a list filled at `at` (ISO) with `codes` codes. */
function age(at, map) {
  const S = store({});
  S.ctx.nf = v => Number(v).toLocaleString('en-US');
  S.run('var FN = { map: null, at: "", n: 0, src: "" };' + line(SCAN, 'const FN_STALE_DAYS') + line(SCAN, 'const FN_REFRESH_HOW')
    + line('inventory/fg-change-remove.js', 'const fgiDmy') + whole(SCAN, 'fnAge'));
  S.ctx.FN.map = map === undefined ? fiveCodes() : map;
  S.ctx.FN.at = at;
  return S.ctx.fnAge(NOW);
}

/** Pack & verify's start dialog and a NOT KNOWN scan, for a list filled `daysAgo` days ago. */
function screen(daysAgo) {
  const S = store({});
  const dialogs = [];
  Object.assign(S.ctx, {
    nf: v => Number(v).toLocaleString('en-US'), ptOpenDialog: cfg => dialogs.push(cfg),
    packFbaOn: () => true, packFbaOptions: () => '', PK: [], packFbaStillOpen: () => true, FGI_FBA_ACCOUNTS: ['Ridhi FBA'],
    pkvPlanAsk: () => {}, pksResolve: () => ({ sku: '', how: '' }), packOrderLines: () => [], PACK_CORE: { apply: () => ({ kind: 'unknown' }) },
    pkvMark: () => {}, pkvRender: () => {}, pksBeep: () => {}, pksImg: () => '', mdbOf: () => ({}),
    PKV: { p: { scan: { packed: {}, wrong: [], ledgerIds: [] } }, tab: 'order', last: { code: '', at: 0 }, box: 1, hist: [] },
  });
  S.run('var FN = { map: null, at: "", n: 0, src: "" };' + line(SCAN, 'const FN_STALE_DAYS') + line(SCAN, 'const FN_REFRESH_HOW')
    + line('inventory/fg-change-remove.js', 'const fgiDmy') + whole(SCAN, 'fnAge') + whole(VERIFY, 'pkvFnAgeHtml')
    + line(VERIFY, 'const pkvOpenLists') + line(VERIFY, 'const PKV_DEBOUNCE_MS') + whole(VERIFY, 'pkvDialog') + whole(VERIFY, 'pkvSay') + whole(VERIFY, 'pkvOnCode'));
  S.ctx.FN.map = fiveCodes();
  S.ctx.FN.at = new Date(Date.now() - daysAgo * DAY).toISOString();
  S.ctx.pkvDialog();
  S.ctx.pkvOnCode('X005BQXDHL', 'scan');
  return { html: dialogs[0].html, sub: S.box('pkvFbSub').innerHTML };
}

console.log('== the age rule ==');
{
  const fresh = age(new Date(NOW - 2 * DAY).toISOString());
  ok('a list filled two days ago is fine, and says when', !fresh.stale && fresh.text === 'FNSKU list: 5 codes · updated 30/11/2026', fresh.text);
  ok('seven days is still fine', !age(new Date(NOW - 7 * DAY).toISOString()).stale);
  const old = age('2026-09-16T02:20:46.854Z');
  ok('eleven weeks is stale, with its date and its age and what to do', old.stale && /^FNSKU list: 5 codes · last updated 16\/09\/2026, 77 days ago\. Refresh it in Finished Goods → FNSKU list\.$/.test(old.text), old.text);
  ok('eight days is stale', age(new Date(NOW - 8 * DAY).toISOString()).stale);
  const none = age('2026-12-02T01:00:00Z', new Map());
  ok('a list with no codes is stale: every label would read NOT KNOWN', none.stale && /empty — every label will read as NOT KNOWN/.test(none.text), none.text);
  ok('a list that was not read at all is the same', age('', null).stale);
  const noDate = age('');
  ok('codes with no date are stale, and say so', noDate.stale && /date unknown/.test(noDate.text), noDate.text);
  ok('a date in the future (a clock out of step) is fresh', !age(new Date(NOW + 2 * DAY).toISOString()).stale);
  ok('the date shown is the day in India: 8:00 pm UTC on the 15th is the 16th', /16\/09\/2026/.test(age('2026-09-15T20:00:00Z').text));
}

console.log('== Pack & verify shows it ==');
{
  const fresh = screen(1), stale = screen(40);
  ok('the start dialog has the age line, plain when fresh', /id="pkvFnAge" class="muted"[^>]*>FNSKU list: 5 codes · updated /.test(fresh.html), fresh.html.slice(-400));
  ok('and red when stale', /id="pkvFnAge" class="err"[^>]*>FNSKU list: 5 codes · last updated /.test(stale.html));
  ok('a NOT KNOWN scan on a fresh list adds nothing to the message', fresh.sub === 'Not a SKU and not an FNSKU in the list. Nothing added.', fresh.sub);
  ok('on a stale list it says the list is old and how to refresh it', /Nothing added\. FNSKU list: 5 codes · last updated .*40 days ago\. Refresh it in Finished Goods → FNSKU list\./.test(stale.sub), stale.sub);
}

const { pass, fail } = counts();
console.log(`\n${pass} passed, ${fail} failed`);
if (!fail && !process.env.FGA_MUT_FILE) teeth();
process.exit(process.exitCode || (fail ? 1 : 0));

/** Break the rule on purpose, eight ways: the suite must fail each time. */
function teeth() {
  const broken = [
    [SCAN, 'const FN_STALE_DAYS = 7;', 'const FN_STALE_DAYS = 14;'],
    [SCAN, 'days <= FN_STALE_DAYS', 'days < FN_STALE_DAYS'],
    [SCAN, "if (!codes) return { stale: true,", 'if (false) return { stale: true,'],
    [SCAN, 'if (!isFinite(filled)) return { stale: true,', 'if (false) return { stale: true,'],
    [SCAN, 'new Date(filled + 330 * 60000)', 'new Date(filled)'],
    [VERIFY, "class=\"${age.stale ? 'err' : 'muted'}\"", 'class="muted"'],
    [VERIFY, '      ${pkvFnAgeHtml()}\n', ''],
    [VERIFY, "(age.stale ? ' ' + esc(age.text) : '')", "''"],
  ];
  const tmp = path.join(os.tmpdir(), `fnage-broken-${process.pid}.js`);
  let missed = 0;
  for (const [file, from, to] of broken) {
    const src = appFile(file);
    if (!src.includes(from)) { console.log('  FAIL teeth: not found: ' + from); missed++; continue; }
    fs.writeFileSync(tmp, src.replace(from, () => to));
    const run = spawnSync(process.execPath, [__filename], { env: Object.assign({}, process.env, { FGA_MUT_FILE: file, FGA_MUT_SRC: tmp }) });
    if (run.status === 0) { console.log('  FAIL teeth: survived: ' + from); missed++; }
  }
  fs.rmSync(tmp, { force: true });
  console.log(`teeth: ${broken.length - missed} of ${broken.length} broken copies caught`);
  if (missed) process.exitCode = 1;
}
