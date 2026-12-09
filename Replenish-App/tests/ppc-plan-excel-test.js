/* PPC → Production: "Plan by Excel" back on the lots page (src/app/core/ppc-one.js, p1PlanXl).
 * Ravi, 2 Dec: "pehle to plan me hum excel se plan karte the wo chahiye mujhe" — the 17 Oct flow-ppc.js feature (download the
 * waiting-for-a-plan lines as a sheet, fill in how each is made, re-upload with Raise = yes) was never wired into this lots
 * page: its own Download/Import buttons (flXlOut/flXlIn) only ever showed on the older Production flow screen. p1PlanXl
 * reuses the SAME flow-ppc.js functions (flowPpcXlOut / flowPpcXlIn), on exactly the lines this page already calls "To plan"
 * (p1Waiting('PLAN') — bucket 'ppc', the same set the per-lot "Plan" button counts).
 *   node tests/ppc-plan-excel-test.js      (PPC_ONE=<file> to test another copy) */
const fs = require('fs'), path = require('path'), vm = require('vm');
const FILE = process.env.PPC_ONE || path.join(__dirname, '..', 'src', 'app', 'core', 'ppc-one.js');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); } };

const page = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
const calls = { xlOut: null, xlFile: null, open: null };
const fakeInput = { type: 'file', onchange: null, clicked: 0, click() { this.clicked++; }, dataset: {} };
const els = { p1XlFile: fakeInput, p1XlMsg: { className: '', textContent: '' } };
const fpicks = [];
const ctx = {
  obUC: s => String(s == null ? '' : s).trim().toUpperCase(), esc: s => String(s == null ? '' : s), console, Date, Math, Set, Map, Object, setTimeout: () => 0, clearTimeout() {},
  ptIsoDate: v => String(v || '').slice(0, 10), ptDtMs: v => Date.parse(v) || 0, FLOW: { ppc: {}, res: {} }, FLOW_ROUTES: [], flowRouteOf: () => 'inhouse',
  ME: { admin: true, tabs: [] },
  document: { querySelector: () => null, querySelectorAll: sel => (sel === '[data-fpick]' ? fpicks : []), addEventListener() {} },
  $: id => (id === 'p1Home' ? page : els[id] || page),
  flowRows: () => ctx.__rows || [],
  flowPpcXlOut: (xs, name) => { calls.xlOut = { xs, name }; },
  flowPpcXlIn: (file, msgId) => { calls.xlFile = { file, msgId }; },
  flowPpcDrafts: () => ctx.__drafts || {},
  flowPpcOpen: (a, b, keys) => { calls.open = keys; },
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(FILE, 'utf8') + '\n;this.__t = { P1, p1DrawInv, p1Waiting, p1XlExcelLeft, p1XlOpenNext };', ctx);

const stages = {}; ['plan', 'rfd', 'prn', 'cut', 'iss', 'kar', 'qc', 'rdy'].forEach(k => { stages[k] = { w: 0, m: 0, done: false, na: false }; });
const x = (n, bucket) => ({ r: { orderNo: 'AMZ-' + n, sku: 'CPC-0' + n, qty: 10 * n }, s: { bucket, key: 'AMZ-' + n + '__CPC-0' + n } });
const asLine = xx => ({ x: xx, st: Object.assign({ q: xx.r.qty }, stages), D: {}, due: '', at: 'plan', chan: 'Amazon', printer: '' });
const lot = (gk, xs) => { const lines = xs.map(asLine); return { gk, lot: null, notPlanned: xs.length, isNew: false, sku: xs[0].r.sku, what: 'Square Tablecloth', ordered: xs.reduce((t, xx) => t + xx.r.qty, 0),
  orders: new Set(xs.map(xx => xx.r.orderNo)), lines: xs, ln: lines, stg: stages, D: {}, holds: [], at: 'plan', due: '', over: 0, stuck: 0,
  chans: ['Amazon'], printers: [], kars: [], find: xs[0].r.sku }; };
ctx.p1ViewSeg = () => ''; ctx.p1Local = () => '2026-12-02';
ctx.pslFill = () => {};   // printers' stock under open lines (orders/printer-stock-lines.js); not what this suite checks

console.log('== nothing waiting for a plan: no toolbar ==');
{
  ctx.__rows = [x(1, 'done'), x(2, 'wip')];
  ctx.p1Board = () => [lot('L1', [ctx.__rows[0]]), lot('L2', [ctx.__rows[1]])];
  ctx.__t.P1.inv = '';
  ctx.__t.p1DrawInv();
  ok('no Download / Import buttons, no file input', !/data-p1xlout|data-p1xlin|id="p1XlFile"/.test(page.innerHTML));
}

console.log('== something waiting for a plan: the toolbar, on exactly those lines ==');
{
  const planned = [x(3, 'ppc'), x(4, 'ppc')], other = x(5, 'wip');
  ctx.__rows = [...planned, other];
  ctx.p1Board = () => [lot('L3', planned), lot('L5', [other])];
  ctx.__t.P1.inv = '';
  ctx.__t.p1DrawInv();
  const h = page.innerHTML;
  ok('Download and Import buttons, and the hidden file input, are on the page', /data-p1xlout/.test(h) && /data-p1xlin/.test(h) && /id="p1XlFile"/.test(h) && /id="p1XlMsg"/.test(h));
  ok('p1Waiting(\'PLAN\') is exactly the bucket \'ppc\' lines (what "To plan" already counts)', ctx.__t.p1Waiting('PLAN').length === 2 && ctx.__t.p1Waiting('PLAN').every(x => x.s.bucket === 'ppc'));
  const bar = (h.match(/<div class="p1-bar"[\s\S]*?id="p1XlMsg"/) || [''])[0];
  ok('a Refresh button sits in the same bar as Download / Import plan (Ravi, 9 Dec)', /<button[^>]*data-p1r[^>]*>↻ Refresh<\/button>/.test(bar));

  /* re-run through the real wiring (the `on` helper inside p1DrawInv), capturing what it attaches */
  const captured = {};
  page.querySelectorAll = sel => { if (sel === '[data-p1xlout]') return [{ set onclick(f) { captured.out = f; } }];
    if (sel === '[data-p1xlin]') return [{ set onclick(f) { captured.in = f; } }]; return []; };
  ctx.__t.p1DrawInv();
  captured.out({});
  ok('Download calls flowPpcXlOut with the waiting-for-a-plan lines, named "ppc-plan"', calls.xlOut && calls.xlOut.xs.length === 2 && calls.xlOut.xs.every(x => x.s.bucket === 'ppc') && calls.xlOut.name === 'ppc-plan');
  fakeInput.clicked = 0; captured.in({});
  ok('Import opens the file picker', fakeInput.clicked === 1);
  const fakeFile = { name: 'ppc-plan-2026-12-02.xlsx' };
  fakeInput.onchange({ target: { files: [fakeFile], value: 'x' } });
  ok('picking a file hands it to flowPpcXlIn with this page\'s own message span', calls.xlFile && calls.xlFile.file === fakeFile && calls.xlFile.msgId === 'p1XlMsg');
}

console.log('== "Open imported" survives a reload: it reads the kept draft (localStorage), not an in-memory batch counter ==');
{
  // 3 lines still in PPC (bucket 'ppc'), 2 carry an imported draft (from: 'excel') - a reload would have emptied FLOW_XL_IMP,
  // but the draft itself is kept, so the button must still find them.
  const imported1 = x(6, 'ppc'), imported2 = x(7, 'ppc'), raisedAlready = x(8, 'ppc'), notInPpcAnyMore = x(9, 'done');
  ctx.__rows = [imported1, imported2, raisedAlready, notInPpcAnyMore];
  ctx.__drafts = {
    [imported1.s.key]: { at: new Date().toISOString(), from: 'excel', v: {} },
    [imported2.s.key]: { at: new Date().toISOString(), from: 'excel', v: {} },
    [raisedAlready.s.key]: { at: new Date().toISOString(), from: 'typed', v: {} },   // a hand-typed draft, not an import - left alone
    [notInPpcAnyMore.s.key]: { at: new Date().toISOString(), from: 'excel', v: {} },  // already raised and off PPC - not "left"
  };
  const left = ctx.__t.p1XlExcelLeft();
  ok('exactly the two still-in-PPC imported lines are "left"', JSON.stringify(left.sort()) === JSON.stringify([imported1.s.key, imported2.s.key].sort()), JSON.stringify(left));

  ctx.p1Board = () => [lot('L6', [imported1]), lot('L7', [imported2]), lot('L8', [raisedAlready])];
  ctx.__t.P1.inv = '';
  ctx.__t.p1DrawInv();
  const h = page.innerHTML;
  ok('"Open imported (2)" is on the page', /data-p1xlnext/.test(h) && /Open imported \(2\)/.test(h));

  const captured = {};
  page.querySelectorAll = sel => { if (sel === '[data-p1xlnext]') return [{ set onclick(f) { captured.next = f; } }]; return []; };
  ctx.__t.p1DrawInv();
  fpicks.length = 0; fpicks.push({ checked: false, addEventListener() {}, dispatchEvent() {} }, { checked: false, addEventListener() {}, dispatchEvent() {} });
  captured.next({});
  ok('clicking it opens the plan form for exactly those 2 imported keys', JSON.stringify((calls.open || []).sort()) === JSON.stringify([imported1.s.key, imported2.s.key].sort()), JSON.stringify(calls.open));
  ok('…and ticks every [data-fpick] box on the form, the same as the sheet\'s first batch did', fpicks.every(el => el.checked === true));
}

console.log('== nothing imported and waiting: no "Open imported" button ==');
{
  ctx.__drafts = {};
  const planned = [x(10, 'ppc')];
  ctx.__rows = planned;
  ctx.p1Board = () => [lot('L10', planned)];
  ctx.__t.P1.inv = '';
  ctx.__t.p1DrawInv();
  ok('no "Open imported" button when nothing was imported', !/data-p1xlnext/.test(page.innerHTML));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
