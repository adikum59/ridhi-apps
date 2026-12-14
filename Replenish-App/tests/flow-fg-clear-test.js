/* Finished Goods → From QC — to accept → Clear all (Ravi, 14 Dec: "fresh start from today").
 * A cleared line leaves the list, India stock stays as it is, and one history record per line is written in one save.
 * Cases are made up.   node tests/flow-fg-clear-test.js      (FLOW_QCFG=<file> to test another copy) */
const fs = require('fs'), path = require('path'), vm = require('vm');
const QCFG = process.env.FLOW_QCFG || path.join(__dirname, '..', 'src', 'app', 'flow', 'flow-qcfg.js');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); } };
const obUC = s => String(s == null ? '' : s).trim().toUpperCase();
const src = fs.readFileSync(QCFG, 'utf8').replace(/\r/g, '');
const grab = re => { const m = src.match(re); if (!m) throw new Error('not found in flow-qcfg.js: ' + re); return m[0]; };
const CODE = [/^const flowFgOf = .*$/m, /^const flowFgClearedOf = .*$/m, /^const flowFgToAccept = .*$/m, /^const flowFgWaiting = .*$/m, /^const flowFgLines = .*$/m, /^const flowFgLog = [\s\S]*?rec\)\]; \};$/m,
  /^async function flowFgClearAll\([\s\S]*?\n\}$/m].map(grab).join('\n');

function load(fg, lines) {
  const writes = [], said = [];
  const ctx = { obUC, nf: String, FLOW: { fg }, ME: { email: 'ravi@x' }, flowRows: () => lines, flowIsMto: () => false, ptPatch: async p => { if (ctx.fail) throw new Error('denied'); writes.push(p); },
    flowFgAfter() {}, flowFgSay: (t, bad) => said.push([t, !!bad]), Date, Math, Object, String, Promise };
  vm.createContext(ctx); vm.runInContext(CODE + '\n;this.t = { flowFgToAccept, flowFgLines, flowFgClearAll };', ctx);
  return { t: ctx.t, writes, said, ctx };
}
const line = (orderNo, sku, made, india) => ({ r: { orderNo, sku, qty: made }, s: { plan: true, route: 'inhouse', made, india, key: orderNo + '__' + sku } });

(async () => {
  const L = [line('B2B-1', 'RTC1', 515, 76), line('B2B-2', 'RTC2', 10, 0)];
  let A = load({}, L);
  ok('before clearing: 439 + 10 wait to be accepted', A.t.flowFgToAccept(L[0].r, L[0].s) === 439 && A.t.flowFgLines().length === 2);

  const er = await A.t.flowFgClearAll(A.t.flowFgLines(), 'Fresh start');
  const recs = Object.values(A.writes[0] || {});
  ok('one save for all lines, one record each', !er && A.writes.length === 1 && recs.length === 2);
  ok('record keeps the pieces, status cleared and the reason', recs.some(r => r.orderNo === 'B2B-1' && r.pcs === 439 && r.status === 'cleared' && r.why === 'Fresh start' && r.by === 'ravi@x'));
  ok('after clearing: the list is empty', A.t.flowFgLines().length === 0);
  ok('India stock is not touched (no stock row written)', A.writes.every(w => Object.keys(w).every(k => k.startsWith('pt_flowFgSend/'))));

  const later = L.map(x => ({ r: x.r, s: Object.assign({}, x.s, { made: x.s.made + 5 }) }));
  A.ctx.flowRows = () => later;
  ok('5 new QC passes after the clear show up again (fresh start, not a block)', A.t.flowFgLines().length === 2 && A.t.flowFgToAccept(later[0].r, later[0].s) === 5);

  A = load({}, L); A.ctx.fail = true;
  const bad = await A.t.flowFgClearAll(A.t.flowFgLines(), 'x');
  ok('a refused save says so and the list stays as it was', /Could not save/.test(bad) && A.t.flowFgLines().length === 2);
  ok('no reason, no clear', /why/i.test(await load({}, L).t.flowFgClearAll(L, '')));

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
