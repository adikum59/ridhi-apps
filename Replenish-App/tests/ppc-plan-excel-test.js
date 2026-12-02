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
const calls = { xlOut: null, xlFile: null };
const fakeInput = { type: 'file', onchange: null, clicked: 0, click() { this.clicked++; }, dataset: {} };
const els = { p1XlFile: fakeInput, p1XlMsg: { className: '', textContent: '' } };
const ctx = {
  obUC: s => String(s == null ? '' : s).trim().toUpperCase(), esc: s => String(s == null ? '' : s), console, Date, Math, Set, Map, setTimeout: () => 0, clearTimeout() {},
  ptIsoDate: v => String(v || '').slice(0, 10), ptDtMs: v => Date.parse(v) || 0, FLOW: { ppc: {}, res: {} }, FLOW_ROUTES: [], flowRouteOf: () => 'inhouse',
  ME: { admin: true, tabs: [] }, document: { querySelector: () => null, querySelectorAll: () => [], addEventListener() {} },
  $: id => (id === 'p1Home' ? page : els[id] || page),
  flowRows: () => ctx.__rows || [],
  flowPpcXlOut: (xs, name) => { calls.xlOut = { xs, name }; },
  flowPpcXlIn: (file, msgId) => { calls.xlFile = { file, msgId }; },
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(FILE, 'utf8') + '\n;this.__t = { P1, p1DrawInv, p1Waiting };', ctx);

const stages = {}; ['plan', 'rfd', 'prn', 'cut', 'iss', 'kar', 'qc', 'rdy'].forEach(k => { stages[k] = { w: 0, m: 0, done: false, na: false }; });
const x = (n, bucket) => ({ r: { orderNo: 'AMZ-' + n, sku: 'CPC-0' + n, qty: 10 * n }, s: { bucket, key: 'AMZ-' + n + '__CPC-0' + n } });
const asLine = xx => ({ x: xx, st: Object.assign({ q: xx.r.qty }, stages), D: {}, due: '', at: 'plan', chan: 'Amazon', printer: '' });
const lot = (gk, xs) => { const lines = xs.map(asLine); return { gk, lot: null, notPlanned: xs.length, isNew: false, sku: xs[0].r.sku, what: 'Square Tablecloth', ordered: xs.reduce((t, xx) => t + xx.r.qty, 0),
  orders: new Set(xs.map(xx => xx.r.orderNo)), lines: xs, ln: lines, stg: stages, D: {}, holds: [], at: 'plan', due: '', over: 0, stuck: 0,
  chans: ['Amazon'], printers: [], kars: [], find: xs[0].r.sku }; };
ctx.p1ViewSeg = () => ''; ctx.p1Local = () => '2026-12-02';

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

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
