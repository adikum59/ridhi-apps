/* RFD TO RECEIVE (Ravi, 17 Dec): cloth the dyeing houses already held when counting began, entered once as "Greige sent for RFD"
 * rows flagged openingOut. Pins what the flag changes and nothing else:
 *   - with the switch OFF the rows count nowhere;
 *   - ON, the cloth is not taken out of the greige store, shows as RFD to receive (not at the processor), and is in no total and
 *     no value until "RFD received" puts it on the shelf; a part receipt counts for the part;
 *   - the loader (rtrPlan / rtrSave) names every line it cannot place, writes nothing while any stands, and run twice adds nothing.
 * Loads the real src/app/flow/greige-desk.js. Made-up fabrics and processors only.
 *   node tests/rfd-to-receive-test.js     (GD_FILE=<a broken greige-desk.js> to see the teeth) */
const fs = require('fs'), vm = require('vm'), path = require('path');
const SRC = process.env.GD_FILE ? path.resolve(process.env.GD_FILE) : path.join(__dirname, '..', 'src', 'app', 'flow', 'greige-desk.js');
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -- ' + info : '')); } };

/* The desk's own closure, opened up for the test: its inner functions are handed out just before it returns. */
function desk(switchOn) {
  const anchor = '  return { open: open,';
  const code = fs.readFileSync(SRC, 'utf8');
  if (code.split(anchor).length !== 2) throw new Error('greige-desk.js: the closing "return { open" line moved; update this test');
  const rootLine = '  var GD_ROOT = null;';
  if (code.split(rootLine).length !== 2) throw new Error('greige-desk.js: the GD_ROOT line moved; update this test');
  const els = {}, stub = () => ({ value: '', textContent: '', innerHTML: '', className: '', hidden: false, classList: { add() {}, remove() {}, toggle() {}, has: () => false }, getAttribute: () => null, setAttribute() {} });
  const root = { getElementById: id => els[id] || (els[id] = stub()), querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };
  const opened = code.replace(rootLine, '  var GD_ROOT = globalThis.__ROOT;').replace(anchor, '  globalThis.__GDT = { renderInv, invDetail, UI, fabLots, fabFlowRows, fabShelfLedger, dashPipeline, invAll, rtrPlan, rtrSave, fabIsOpeningOut, setState: function (s) { GD_STATE = s; }, getDB: function () { return DB; }, setDB: function (d) { DB = d; } };\n' + anchor);
  const store = {};
  const ctx = {
    console, __ROOT: root, ptPatch: async () => {}, ptPut: async () => {}, setTimeout: () => 0, clearTimeout: () => {}, ME: { admin: true, name: 'Test Admin' },
    window: { document: {}, localStorage: { getItem: k => (k === 'rfdToReceive' && switchOn ? '1' : null) } },
    ptCas: async (p, expected, row) => { if (p in store) return true; store[p] = row; return false; },   // true = somebody wrote it first
  };
  vm.createContext(ctx);
  vm.runInContext(opened, ctx);
  ctx.__GDT.store = store;
  return ctx.__GDT;
}

/* ---- the business, in its own words ---- */
const MASTER = [
  { rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', active: true },
  { rfd: 'Sheeting 112', greige: 'Greige Sheeting 120', active: true },
  { rfd: '', greige: 'Greige Canvas 50', active: true },
];
const VENDORS = [{ name: 'Test Dyeing', kind: 'RFD Processor', active: true }, { name: 'Test Mill', kind: 'Supplier', active: true }];
const POS = [{ poNo: 'PO/1', date: '2026-09-01', lines: [{ greige: 'Greige Sheeting 67', rate: '100' }] }];
let seq = 0;
const row = (txnType, qty, more) => Object.assign({ id: 'e' + (++seq), date: '2026-12-17', txnType, qty, party: '', bill: '', orderNo: '' }, more);
const owed = (qty, more) => row('ISSUE_TO_RFD', qty, Object.assign({ lot: 'OPEN-RTR-TEST-DYEING-GREIGE-SHEETING-67', fabricType: 'Greige Sheeting 67', party: 'Test Dyeing', openingOut: true }, more));
const back = (qty, more) => row('RECEIVE_RFD', qty, Object.assign({ lot: 'OPEN-RTR-TEST-DYEING-GREIGE-SHEETING-67', fabricType: 'Sheeting 62', party: 'Test Dyeing', final: false }, more));
/* an ordinary lot: greige received, 1,000 m sent to the processor by us */
const ownLot = () => [row('RECEIVE_GREIGE', 2000, { lot: 'L1', fabricType: 'Greige Sheeting 67', party: 'Test Mill', bill: 'M/1', orderNo: 'PO/1' }),
  row('ISSUE_TO_RFD', 1000, { lot: 'L1', fabricType: 'Greige Sheeting 67', party: 'Test Dyeing' })];
const load = (G, fab) => { G.setDB({ mst: MASTER, ven: VENDORS, fab, gpo: POS, users: [] }); };
const line = (G, fabric) => G.fabFlowRows(G.getDB().fab).filter(e => e.fabricType === fabric)[0];
const lotOf = (G, lot) => G.fabLots(G.getDB().fab).filter(g => g.lot === lot)[0];
const OWED_LOT = 'OPEN-RTR-TEST-DYEING-GREIGE-SHEETING-67';

console.log('== switch off: the rows count nowhere ==');
{
  const G = desk(false); load(G, [owed(4261)]);
  ok('no lot is made of them', G.fabLots(G.getDB().fab).length === 0);
  ok('no fabric line is made of them', G.fabFlowRows(G.getDB().fab).length === 0);
}

console.log('== switch on: owed cloth, not stock ==');
{
  const G = desk(true); load(G, [owed(4261)]);
  const l = lotOf(G, OWED_LOT);
  ok('the lot names itself from the row', l && l.fabricType === 'Greige Sheeting 67' && l.processor === 'Test Dyeing');
  ok('it is still out at the processor, so Receive RFD can check against it', l.withProcessor === 4261 && l.toReceive === 4261 && l.withProcessorOwn === 0, JSON.stringify([l.withProcessor, l.toReceive, l.withProcessorOwn]));
  ok('greige in the store is not driven negative', l.greigeLeft === 0, l.greigeLeft);
  const e = line(G, 'Sheeting 62');
  ok('the fabric line carries it as RFD to receive', e && e.toReceive === 4261, e && e.toReceive);
  ok('...and not as cloth at the processor', e.withProcessor === 0, e.withProcessor);
  ok('...and not out of the greige store', e.greigeLeft === 0, e.greigeLeft);
  const t = G.dashPipeline();
  ok('no total, no value while it is at the processor', t.total === 0 && t.totalV === 0 && t.proc === 0 && t.procV === 0, JSON.stringify([t.total, t.totalV]));
  ok('the Inventory row shows it beside the columns but not in the Total', (() => { const r = G.invAll().filter(x => x.fabric === 'Sheeting 62')[0]; return r && r.toReceive === 4261 && r.owned === 0; })());
  const gl = G.fabShelfLedger(G.getDB().fab, 'Greige Sheeting 67', 'greige', '', '');
  ok('it is not an entry of the greige shelf ledger', gl.lines.length === 0 && gl.closing === 0);
}

console.log('== the Inventory page ==');
{
  const on = desk(true); load(on, [owed(4261)]);
  const off = desk(false); load(off, [owed(4261)]);
  const withSwitch = on.renderInv(), without = off.renderInv();
  ok('no new column: the headings are the same with the switch on', !/RFD to receive<\/th>/.test(withSwitch) && /At RFD processor<\/th><th[^>]*>RFD on shelf<\/th><th[^>]*>Cut to size<\/th>/.test(withSwitch), (withSwitch.match(/At RFD processor.{0,80}/) || [''])[0]);
  ok('the owed metres are in the At RFD processor column of the Sheeting 62 row', /data-invd="Sheeting 62\|proc"[^>]*>4,261/.test(withSwitch));
  ok('...its hover says how much is RFD to receive, from whom, and that it is not in the Total yet', /title="4,261 m of this is RFD to receive from Test Dyeing, not in the Total until received"/.test(withSwitch));
  ok('switch off: no such row', !/Sheeting 62/.test(off.renderInv()) && !/Sheeting 62/.test(without));
  const r = on.invAll().filter(x => x.fabric === 'Sheeting 62')[0];
  ok('the Total leaves the owed cloth out', r.atProcessor === 4261 && r.toReceive === 4261 && r.owned === 0, JSON.stringify([r.atProcessor, r.owned]));
  const d = on.invDetail(r, 'proc');
  ok('clicking the figure lists the lot, the processor and the metres', /OPEN-RTR-TEST-DYEING/.test(d) && /Test Dyeing/.test(d) && /4,261 m/.test(d));
  ok('...with a Receive RFD button that opens for the lot with no PO', /data-rr="\|OPEN-RTR-TEST-DYEING-GREIGE-SHEETING-67"/.test(d), d.slice(0, 300));
}

console.log('== receiving it brings it into stock and value ==');
{
  const G = desk(true); load(G, [owed(4261), back(1000)]);
  const l = lotOf(G, OWED_LOT), e = line(G, 'Sheeting 62'), t = G.dashPipeline();
  ok('a part receipt: 1,000 m on the shelf', e.rfdLeft === 1000, e.rfdLeft);
  ok('...the rest is still owed', l.toReceive === 3261 && l.withProcessor === 3261 && e.toReceive === 3261, JSON.stringify([l.toReceive, l.withProcessor]));
  ok('...and only the part received is in the total and the value', t.total === 1000 && t.totalV === 100000, t.total + ' / ' + t.totalV);
  load(G, [owed(4261), back(4261, { final: true })]);
  const e2 = line(G, 'Sheeting 62'), l2 = lotOf(G, OWED_LOT);
  ok('a full receipt closes the lot: nothing owed, all on the shelf', l2.closed && l2.toReceive === 0 && e2.toReceive === 0 && e2.rfdLeft === 4261);
}

console.log('== cloth we sent ourselves is untouched ==');
{
  const G = desk(true); load(G, ownLot().concat([owed(4261)]));
  const e = line(G, 'Sheeting 62'), t = G.dashPipeline();
  ok('our own 1,000 m at the processor still counts as at the processor', e.withProcessor === 1000, e.withProcessor);
  ok('our greige left is 1,000 (2,000 in, 1,000 sent)', e.greigeLeft === 1000, e.greigeLeft);
  ok('the totals carry ours and not the owed cloth: 1,000 greige + 1,000 at processor', t.total === 2000 && t.totalV === 200000, t.total + ' / ' + t.totalV);
  ok('owed and ours are told apart on the one fabric', e.toReceive === 4261);
}

console.log('== loading it: the list, its checks, and loading twice ==');
(async () => {
  const G = desk(true); load(G, []); G.setState('ok');
  const LINES = [{ vendor: 'Test Dyeing', greige: 'Greige Sheeting 67', metres: 4261 }, { vendor: 'Test Dyeing', greige: 'Greige Sheeting 120', metres: 294 }];
  const p = G.rtrPlan(LINES);
  ok('two good lines make two flagged rows', p.rows.length === 2 && p.problems.length === 0 && p.rows.every(r => r.openingOut === true && r.txnType === 'ISSUE_TO_RFD'), p.problems.join('|'));
  ok('each row has a stable id made from processor and greige', p.rows[0].id === 'OPEN-RTR-TEST-DYEING-GREIGE-SHEETING-67' && p.rows[0].lot === p.rows[0].id, p.rows[0].id);
  const bad = G.rtrPlan([{ vendor: 'Nobody', greige: 'Greige Sheeting 67', metres: 5 }, { vendor: 'Test Dyeing', greige: 'Greige Nothing', metres: 5 },
    { vendor: 'Test Dyeing', greige: 'Greige Canvas 50', metres: 5 }, { vendor: 'Test Dyeing', greige: 'Greige Sheeting 67', metres: 0 },
    { vendor: 'Test Mill', greige: 'Greige Sheeting 67', metres: 5 }, LINES[0], LINES[0]]);
  ok('an unknown processor, an unknown greige, a greige with no RFD, no metres, a supplier, and a repeat are each a problem', bad.problems.length === 6 && bad.rows.length === 1, bad.problems.length + ' problems, ' + bad.rows.length + ' rows');
  let refused = '';
  try { await G.rtrSave([{ vendor: 'Nobody', greige: 'Greige Sheeting 67', metres: 5 }, LINES[0]]); } catch (e) { refused = e.message; }
  ok('nothing is written while any line has a problem', /Nothing was saved/.test(refused) && Object.keys(G.store).length === 0, refused);
  const NEW = [{ vendor: 'Monika Dyeing', greige: 'Greige Sheeting 120', metres: 1801 }];
  ok('a processor not in the list is a problem on its own', G.rtrPlan(NEW).problems.length === 1);
  const withNew = G.rtrPlan(NEW, ['Monika Dyeing']);
  ok('named as a new RFD Processor, the line is ready and the dry run says one vendor is added', withNew.problems.length === 0 && withNew.rows.length === 1 && withNew.newVendors.length === 1 && withNew.newVendors[0].kind === 'RFD Processor', JSON.stringify(withNew.problems));
  ok('a name already in the list is not added twice', G.rtrPlan(LINES, ['Test Dyeing']).newVendors.length === 0);
  const first = await G.rtrSave(LINES);
  ok('the first load adds both', first.added === 2 && Object.keys(G.store).length === 2, JSON.stringify(first));
  const again = await G.rtrSave(LINES);
  ok('the second load adds nothing', again.added === 0 && again.already === 2 && Object.keys(G.store).length === 2 && G.getDB().fab.length === 2, JSON.stringify(again));
  const monika = await G.rtrSave(NEW, ['Monika Dyeing']);
  ok('saving adds the vendor once and then its row', monika.added === 1 && monika.vendors === 1 && G.getDB().ven.filter(v => v.name === 'Monika Dyeing').length === 1);
  const monikaAgain = await G.rtrSave(NEW, ['Monika Dyeing']);
  ok('...and loading it again adds neither', monikaAgain.added === 0 && monikaAgain.vendors === 0 && G.getDB().ven.filter(v => v.name === 'Monika Dyeing').length === 1);
  const dry = G.rtrPlan(LINES);
  ok('the dry run after loading says: nothing to add, 2 already there', dry.rows.length === 0 && dry.already === 2, dry.rows.length + ' / ' + dry.already);
  const e = line(G, 'Sheeting 112');
  ok('what was loaded shows as RFD to receive under the right fabric: Sheeting 112 owes 294 + 1,801', e && e.toReceive === 2095, e && e.toReceive);
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
