/* The live site is not the test website. Ravi, 30 Nov: after the release the live ERP showed the test-only Supabase/Firebase
 * comparison lines, because since the Supabase switch (22 Nov) the data layer (shared/erp-data/layer.js) sets window.__TEST_ERP on
 * the real site too, with mode 'live'. Every test-only switch now also asks that the mode is not 'live'. Made-up pages only.
 *   node tests/test-site-flag-test.js */
const fs = require('fs'), path = require('path'), vm = require('vm');
const APP = path.join(__dirname, '..', 'src', 'app'), src = f => fs.readFileSync(path.join(APP, f), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); } };
const CHECK = "(typeof window !== 'undefined' && !!window.__TEST_ERP && window.__TEST_ERP.mode !== 'live')";
/* inventory/fba-lists.js left the list on 1 Dec: its switch is the new Finished Goods page's (shpNewPageOn, fg-shop-hold.js). */
const FILES = ['core/mirror.js', 'core/access-shadow.js', 'core/page-parts.js', 'flow/flow-cutting-desk.js',
  'inventory/fg-shop-hold.js', 'inventory/fg-store-alloc.js', 'inventory/fg-tabs.js'];
/* the check itself, on the four kinds of page */
const ask = (check, win) => { const c = { window: win }; vm.createContext(c); return vm.runInContext(check, c); };
ok('the live site (data layer, mode live) is NOT the test website', ask(CHECK, { __TEST_ERP: { mode: 'live', sbOn: true } }) === false);
ok('the test website (its guard, no mode) is the test website', ask(CHECK, { __TEST_ERP: { sha: 'abc', sbOn: true } }) === true);
ok('a preview link of the data layer (mode preview) is a test website', ask(CHECK, { __TEST_ERP: { mode: 'preview' } }) === true);
ok('a page with no flag at all is not the test website', ask(CHECK, {}) === false);
/* every test-only switch uses that check and never the bare flag */
FILES.forEach(f => {
  const s = src(f);
  ok(f + ': the test-only switch asks that the mode is not live, never the bare flag',
    s.includes(CHECK) && !/!!window\.__TEST_ERP(?!\s*&&\s*window\.__TEST_ERP\.mode)/.test(s) && !/\(window\.__TEST_ERP\)|&&\s*window\.__TEST_ERP\)/.test(s));
});
/* the comparison lines (core/access-shadow.js ASH.on) and the store / FBA switches are off on the live site */
const ashOn = (src('core/access-shadow.js').match(/^\s*on: (typeof window[^\n]*),$/m) || [])[1];
ok('the Supabase/Firebase comparison lines are off on the live site', !!ashOn && ask(ashOn.replace('location.hostname', "'fabricrush-replenish.web.app'"), { __TEST_ERP: { mode: 'live' } }) === false);
ok('…and still on on the test website', !!ashOn && ask(ashOn.replace('location.hostname', "'ravikumar7357.github.io'"), { __TEST_ERP: {} }) === true);
/* teeth: the old test (the flag alone) says the live site is a test website — the very bug */
ok('teeth: the old test would have called the live site a test website', ask("!!window.__TEST_ERP", { __TEST_ERP: { mode: 'live' } }) === true);
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
