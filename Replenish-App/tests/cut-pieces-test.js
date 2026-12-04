/* CUT PIECES: CHALLAN → CUT TO SIZE → PRINTER (Vishesh, 27 Nov). Pins the business rules of flow/flow-cutpiece.js and the
 * desk's stock side of it:
 *   - priority is the order line's P1–P4, else the SKU's tag, else none (last); inside one priority the oldest order first
 *   - a Cut Pieces Challan takes its cloth off RFD on shelf at once, oldest lot first, and never more than the lots hold
 *   - one product is in one cutting record at a time
 *   - Waiting to cut → Piece Ready for Cut → Cut done → Send to printer, in that order only; take back only before it is cut
 *   - the printer challan of cut pieces takes no more cloth; once sent the piece leaves Cut to size; a cancelled challan brings it back
 * Loads the real source files with a fake database. Made-up fabrics, lots and orders only.
 *   node tests/cut-pieces-test.js
 *   CP_FILE=<a broken flow-cutpiece.js> / CH_FILE=<a broken flow-challan.js> node tests/cut-pieces-test.js   (the teeth check) */
const fs = require('fs'), vm = require('vm'), path = require('path');
const APP = path.join(__dirname, '..', 'src', 'app', 'flow');
const CP = process.env.CP_FILE ? path.resolve(process.env.CP_FILE) : path.join(APP, 'flow-cutpiece.js');
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info !== undefined ? ' -- ' + JSON.stringify(info) : '')); } };

const db = {};   // the fake database: path → value
/* like the real one: records come back with their fields sorted, and the swap compares the text */
const inOrder = v => (v && typeof v === 'object' ? (Array.isArray(v) ? v.map(sorted) : Object.keys(v).sort().reduce((o, k) => { o[k] = inOrder(v[k]); return o; }, {})) : v);
const ptGetFresh = async p => (db[p] ? JSON.parse(JSON.stringify(db[p])) : null);
const ptCas = async (p, expect, next) => { if (JSON.stringify(db[p] || null) !== JSON.stringify(expect || null)) return 'changed'; db[p] = next ? inOrder(next) : null; return ''; };
let stockSays = '', sendSays = '';
const taken = [], returned = [], sent = [];
const ctx = {
  console: { warn() {}, error() {}, log() {} }, ptCas, ptGetFresh,
  ME: { email: 'neha@example.test' }, FLOW: { dem: {}, ch: {} },
  SOX: { rows: [{ _id: 'AMZ-1', lines: [{ sku: 'MAT1', priority: 'P3' }, { sku: 'MAT2', priority: '' }] }] }, PTE: { priority: { MAT2: 'P1', MAT1: 'P1' } },
  obUC: v => String(v || '').trim().toUpperCase(), flowR2: n => Math.round(n * 100) / 100, nf: n => String(n), esc: v => String(v),
  dToday: () => '2026-11-27', ptIsoDate: v => v, flowFabKey: v => String(v || '').trim().toLowerCase(),
  flowClaim: async (p, v) => ((await ptCas(p, null, v)) ? 'taken' : ''),
  flowShVname: c => 'Printer ' + c, flowChItem: r => r.item, cutSkuOf: () => ({ size: '15 Round', articleType: 'Placemat' }),
  flowEnsureData: async () => {}, flowRows: () => [{ s: { key: 'k1' }, r: {} }], flowShVen: c => ({ code: c }), flowShLine: x => ({ x, key: x.s.key }),
  flowShMake: async (v, go, note, fabric, extra) => { if (sendSays) return { err: sendSays }; sent.push({ go, extra }); return { no: 'RFD-1' }; },
  flowScreenAllowed: () => [['drfd']],
  GD: { cutFresh: async () => {}, state: () => 'ok', cutCheck: () => '', cutIssue: async (f, no, rows) => { if (stockSays) return stockSays; taken.push({ no, rows }); return ''; }, cutReturn: async (no, key, back) => { returned.push(no + ' ' + key + (back ? ' back' : '')); return ''; } },
};
vm.createContext(ctx);
const challan0 = fs.readFileSync((process.env.CH_FILE ? path.resolve(process.env.CH_FILE) : path.join(APP, 'flow-challan.js')), 'utf8').replace(/\r\n/g, '\n');
const history = fs.readFileSync(path.join(APP, '..', 'core', 'history.js'), 'utf8');
const slice = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) throw new Error('moved: ' + a); return src.slice(i, j); };
vm.runInContext(slice(history, 'function ptSame(', '/** SAVE A WHOLE RECORD') + fs.readFileSync(CP, 'utf8') + '\nglobalThis.T = { flowPri, flowPriSort, flowCpAllot, flowCpCutDone, flowCpTakeBack, flowCpSend, flowCpSendMany, flowCpPressMany, flowAskBox, flowSayBox, flowCpActive, flowCpList, flowCpPicked };', ctx);
const T = ctx.T;
const line = (key, sku, pcs) => ({ key, pcs, perPc: 0.25, metres: pcs * 0.25, to: 'V1',
  x: { r: { orderNo: 'AMZ-1', orderDate: '2026-10-20', sku, item: 'Round mat' }, s: { plan: { fabric: { name: 'Canvas' } } } } });
const rec = key => ((ctx.FLOW.dem[key] || {}).cutPc) || null;

(async () => {
  console.log('== priority ==');
  ok('the order line\'s own priority beats the SKU tag', T.flowPri('AMZ-1', 'MAT1') === 'P3');
  ok('no priority on the line: the SKU tag', T.flowPri('AMZ-1', 'MAT2') === 'P1');
  ok('neither: none', T.flowPri('AMZ-1', 'OTHER') === '');
  const o = (orderNo, orderDate, priority) => ({ orderNo, orderDate, priority });
  const sorted = T.flowPriSort([o('C', '2026-01-01', ''), o('B', '2026-01-02', 'P2'), o('A', '2026-01-03', 'P1'), o('D', '2026-01-01', 'P2'), o('B', '2026-01-02', 'P4')], x => x);
  ok('P1 → P2 (oldest first) → none, an order\'s lines together', sorted.map(x => x.orderNo + x.priority).join(' ') === 'AP1 DP2 BP2 BP4 C', sorted);

  console.log('== making the challan ==');
  const made = await T.flowCpAllot('Canvas', [line('k1', 'MAT1', 86), line('k2', 'MAT2', 40)], 'tempo');
  ok('allotted, with no challan number made', /^cut-/.test(made.no) && !Object.keys(db).some(p => p.includes('cutch')), made);
  ok('each line waits to be cut, with its order, size, pieces, metres, printer and challan', rec('k1').status === 'wait' && rec('k1').orderNo === 'AMZ-1' && rec('k1').size === '15 Round' && rec('k1').pcs === 86 && rec('k1').metres === 21.5 && rec('k1').printer.code === 'V1' && rec('k1').no === made.no);
  ok('the cloth leaves the shelf for exactly these lines', taken.length === 1 && taken[0].rows.map(r => r.key + ':' + r.metres).join() === 'k1:21.5,k2:10');
  ok('the list is most urgent first', T.flowCpList('canvas').map(r => r.sku).join() === 'MAT2,MAT1');
  const again = await T.flowCpAllot('Canvas', [line('k1', 'MAT1', 86)], '');
  ok('the same product cannot go into a second record', /already in Cut to size/.test(again.err) && rec('k1').no === made.no && taken.length === 1, again);
  stockSays = 'no cloth';
  const short = await T.flowCpAllot('Canvas', [line('k3', 'MAT1', 5)], '');
  ok('cloth cannot be taken: no record is left behind', short.err === 'no cloth' && rec('k3') === null);
  stockSays = '';

  console.log('== the steps ==');
  ok('sending before it is cut is refused', /Only a cut piece/.test((await T.flowCpSend('k1')).err) && sent.length === 0);
  ok('one press: Cut done, with who', (await T.flowCpCutDone('k1')) === '' && rec('k1').status === 'cut' && rec('k1').cutAt.by === 'neha@example.test');
  ok('it cannot be cut twice', (await T.flowCpCutDone('k1')) !== '');
  ok('a cut piece cannot be taken back', (await T.flowCpTakeBack('k1')) !== '' && returned.length === 0);
  ok('one not yet cut can: record gone, cloth returned', (await T.flowCpTakeBack('k2')) === '' && rec('k2') === null && returned[0] === made.no + ' k2');

  console.log('== to the printer ==');
  sendSays = 'refused';
  ok('a refused printer challan leaves the piece cut', (await T.flowCpSend('k1')).err === 'refused' && rec('k1').status === 'cut');
  sendSays = '';
  const go = await T.flowCpSend('k1');
  ok('one challan for the recorded pieces, marked as cut pieces', go.no === 'RFD-1' && sent[0].go[0].pcs === 86 && sent[0].go[0].metres === 21.5 && sent[0].go[0].to === 'V1' && sent[0].extra.fromCut === made.no, sent[0]);
  ok('sent: it leaves Cut to size', rec('k1').status === 'sent' && T.flowCpActive('k1') === null && T.flowCpList('Canvas').length === 0);
  ok('it cannot be sent twice', /Only a cut piece/.test((await T.flowCpSend('k1')).err) && sent.length === 1);
  ctx.FLOW.ch = { 'RFD-1': { cancelled: true } };
  ok('the printer challan cancelled: back in Cut to size as cut', (T.flowCpActive('k1') || {}).status === 'cut');

  console.log('== a send cut short ==');
  ctx.FLOW.ch = {};
  ctx.flowShMake = async () => ({ err: 'saved, lines not marked', claimed: 'RFD-9' });
  db['pt_flowDemand/k1/cutPc'] = inOrder(Object.assign({}, rec('k1'), { status: 'cut' })); ctx.FLOW.dem.k1.cutPc = db['pt_flowDemand/k1/cutPc'];
  const half = await T.flowCpSend('k1');
  ok('a challan that was saved counts as sent, so it cannot be made twice', /saved/.test(half.err) && rec('k1').status === 'sent' && rec('k1').challan === 'RFD-9', rec('k1'));

  console.log('== a line with no printing ==');
  ctx.flowRows = () => [{ s: { key: 'n1' }, r: line('n1', 'MAT1', 4).x.r }];
  const plain = Object.assign(line('n1', 'MAT1', 4), { to: '', noPrint: true, was: null });
  await T.flowCpAllot('Canvas', [plain], '');
  ok('allotted like any other, with no printer', rec('n1').noPrint === true && rec('n1').printer.code === '' && !('was' in rec('n1')));
  await T.flowCpCutDone('n1');
  ok('finished at Cut done: it leaves Cut to size', rec('n1').status === 'cut' && T.flowCpActive('n1') === null);
  ok('…and cannot be sent to a printer', /Only a cut piece/.test((await T.flowCpSend('n1')).err));
  await T.flowCpAllot('Canvas', [Object.assign({}, plain, { key: 'n2', x: line('n2', 'MAT2', 1).x })], '');
  await T.flowCpTakeBack('n2');
  ok('taking it back also puts its fabric-ready mark back', / n2 back$/.test(returned[returned.length - 1]), returned);

  await T.flowCpAllot('Canvas', [Object.assign({}, plain, { key: 'n3', x: line('n3', 'MAT1', 1).x })], '');
  ctx.flowRows = () => [{ s: { key: 'n3', cut: 1 }, r: {} }];
  ok('cut on Cutting Data before Cut done: it leaves Cut to size', rec('n3').status === 'wait' && T.flowCpActive('n3') === null);
  db['pt_flowDemand/n4/fabricReady'] = { cutEntry: 'other' };
  const late = await T.flowCpAllot('Canvas', [Object.assign({}, plain, { key: 'n4', x: line('n4', 'MAT1', 1).x })], '');
  ok('a line somebody marked meanwhile is not allotted', /changed this line/.test(late.err) && rec('n4') === null, late);

  console.log('== the desk\'s stock ==');
  const deskSrc = fs.readFileSync(path.join(APP, 'greige-desk.js'), 'utf8').replace(/\r\n/g, '\n');
  const patches = [];
  const d = { GD_STATE: 'ok', GD_SNAP: { fab: {} }, GD_NODE: 'pt_gdTest', DB: { fab: [] }, r2: ctx.flowR2, ctsN: String, nf: String,
    invChallanOut: () => 0, invLotsLeft: () => ({ OLD: 10, NEW: 20 }), uid: (() => { let n = 0; return () => 'r' + (++n); })(), lmToday: () => '2026-11-27',
    meUser: () => ({ name: 'Neha' }), cutFlowKeep: () => {}, ptPatch: async p => { patches.push(p); } };
  vm.createContext(d);
  vm.runInContext(slice(deskSrc, 'function gdCutLots(', 'function gdRfdShelf(') + '\nglobalThis.S = { gdCutCheck, gdCutIssue, gdCutReturn };', d);
  ok('never more than the lots hold', /hold 30 m/.test(d.S.gdCutCheck('Canvas', 31)) && d.S.gdCutCheck('Canvas', 30) === '');
  await d.S.gdCutIssue('Canvas', 'CP-1', [{ key: 'a', sku: 'MAT1', orderNo: 'AMZ-1', pcs: 48, metres: 12 }, { key: 'b', sku: 'MAT2', orderNo: 'AMZ-1', pcs: 4, metres: 1, noPrint: true }]);
  const marks = Object.keys(patches[0]).filter(p => p.startsWith('pt_flowDemand'));
  ok('only the no-printing line is marked fabric ready, with its lot, in the same save', marks.join() === 'pt_flowDemand/b/fabricReady' && patches[0][marks[0]].lot === 'NEW', marks);
  ok('the oldest lot goes first, then the next', d.DB.fab.map(r => r.lineKey + r.lot + r.qty).join() === 'aOLD10,aNEW2,bNEW1', d.DB.fab.map(r => r.lineKey + r.lot + r.qty));
  await d.S.gdCutReturn('CP-1', 'a');
  ok('take back removes that line\'s rows only', d.DB.fab.map(r => r.lineKey).join() === 'b' && Object.values(patches[1]).every(v => v === null) && Object.keys(patches[1]).length === 2);

  d.DB.fab = [{ id: 'r9', cutNo: 'CP-2', lineKey: 'h' }];
  await d.S.gdCutReturn('CP-2', 'h', { was: { lot: 'L0', metres: 1 } });
  const back = patches[patches.length - 1];
  ok('take back restores the line\'s earlier mark in the same save', JSON.stringify(back['pt_flowDemand/h/fabricReady']) === '{"lot":"L0","metres":1}' && back['pt_gdTest/fab/r9'] === null, back);

  console.log('== the priority filter on the card ==');
  const f = { nf: String };
  vm.createContext(f);
  vm.runInContext(slice(challan0, 'const flowShOfPri =', '/** The pieces that go on a line') + '\nglobalThis.F = { of: flowShOfPri, opts: flowShPriOptions };', f);
  const ls = [{ priority: 'P1' }, { priority: 'P2' }, { priority: '' }];
  ok('P1 shows only P1', ls.filter(l => f.F.of({ pri: 'P1' }, l)).length === 1);
  ok('No priority shows the lines without one', ls.filter(l => f.F.of({ pri: '-' }, l))[0] === ls[2]);
  ok('All shows every line', ls.filter(l => f.F.of({}, l)).length === 3);
  ok('each choice says how many lines it holds', /All priorities \(3\).*P1 \(1\).*P4 \(0\).*No priority \(1\)/.test(f.F.opts({}, ls)));

  console.log('== yet to be cut, under RFD on shelf ==');
  const y = { UI: { invOpen: '' }, r2: ctx.flowR2, esc: ctx.esc, ctsN: String };
  vm.createContext(y);
  vm.runInContext(slice(deskSrc, 'function invYetM(', '/** The metres of a row still on their way') + '\nglobalThis.Y = { m: invYetM, html: invYetHtml };', y);
  const mix = { fabric: 'Canvas', cutCh: [{ status: 'wait', metres: 4.74 }, { status: 'ready', metres: 1.26 }, { status: 'cut', metres: 100 }] };
  ok('only what is not cut yet is counted', y.Y.m(mix) === 6, y.Y.m(mix));
  ok('the line says yet to be cut and opens its list', /data-invd="Canvas\|tocut"[^>]*>\+ 6 m yet to be cut</.test(y.Y.html(mix, 6)));
  ok('nothing to cut: no line', y.Y.html(mix, 0) === '');

  console.log('== no other way to the printer ==');
  const challan = fs.readFileSync(path.join(APP, 'flow-challan.js'), 'utf8').replace(/\r\n/g, '\n');
  const w = { flowCpActive: () => ({ no: 'CP-1' }) };
  w.flowClothOver = () => "";   /* the cloth limit has its own tests (too-much-test) */
  vm.createContext(w);
  vm.runInContext(slice(challan, 'async function flowChallanWrite(', '  let no = how.reservedNo || await flowServerNo(flowChallanNo(') + "return 'went';\n}\nglobalThis.W = flowChallanWrite;", w);
  const line1 = { at: '', vendor: { name: 'V' }, lines: [{ key: 'k1', sku: 'MAT1' }] };
  ok('an ordinary challan refuses a line in Cut to size', /is in Cut to size/.test(await w.W(Object.assign({}, line1), {}, {})));
  ok('its own send goes through', (await w.W(Object.assign({}, line1), {}, { fromCut: 'CP-1' })) === 'went');

  console.log('== ticking ==');
  ctx.flowShGoing = S => S.go; ctx.flowShKind = l => l.kind;
  ok('running cloth ticked with cut pieces is refused', /separately/.test(T.flowCpPicked({ go: [{ kind: 'cut', x: { r: {} } }, { kind: 'run', x: { r: {} } }] }).err));

  console.log('== the shelf is taken once ==');
  const demand = fs.readFileSync(path.join(APP, 'flow-demand.js'), 'utf8');
  const mv = { console, FLOW: { ch: { A: { no: 'A', date: '2026-11-27', fromCut: 'CP-1', lines: [{ fabric: 'Canvas', metres: 20 }] }, B: { no: 'B', date: '2026-11-27', lines: [{ fabric: 'Canvas', metres: 5 }] } } },
    flowFabKey: ctx.flowFabKey, flowR2: ctx.flowR2, ptIsoDate: v => v };
  vm.createContext(mv);
  vm.runInContext(slice(challan0, 'const flowChFromShelf =', '/** The printer\'s copy of a challan'), mv);   // the one rule the moves ask
  const from = demand.indexOf('function flowRfdChallanMoves'), to = demand.indexOf('function flowRfdStock');
  vm.runInContext(demand.slice(from, to) + '\nglobalThis.M = flowRfdChallanMoves;', mv);
  ok('the cut pieces\' printer challan takes no cloth from the shelf', mv.M('Canvas', '').map(x => x.no + x.metres).join() === 'B5', mv.M('Canvas', ''));
  console.log('== one challan for many cut pieces (Vishesh, 3 Dec) ==');
  ctx.FLOW.ch = {}; sent.length = 0; ctx.flowShMake = async (v, go, note, fabric, extra) => { if (sendSays) return { err: sendSays }; sent.push({ v, go, extra }); return { no: 'RFD-' + (100 + sent.length) }; };
  const owners = { m1: 'V1', m2: 'V1', m3: 'V2', m4: 'V1' };
  ctx.flowRows = () => Object.keys(owners).map(k => ({ s: { key: k }, r: line(k, 'MAT1', 10).x.r }));
  for (const k of Object.keys(owners)) { await T.flowCpAllot('Canvas', [Object.assign(line(k, 'MAT1', 10), { to: owners[k] })], ''); }
  for (const k of ['m1', 'm2', 'm3']) await T.flowCpCutDone(k);   // m4 stays waiting to cut
  const many = await T.flowCpSendMany(['m1', 'm2', 'm3', 'm4']);
  ok('two printers: two challans (one each), the waiting piece refused in words',
    many.made.length === 2 && sent.length === 2 && many.errs.length === 1 && /Only a cut piece/.test(many.errs[0]), { made: many.made.length, errs: many.errs });
  const toV1 = sent.find(s => s.v.code === 'V1');
  ok('the printer\'s two pieces are on ONE challan, which takes no more cloth from the shelf', toV1.go.map(l => l.key).join() === 'm1,m2' && !!toV1.extra.fromCut && toV1.extra.fromCutNos.length >= 1, toV1.extra);
  ok('every piece on a challan leaves Cut to size, marked with its challan', ['m1', 'm2', 'm3'].every(k => rec(k).status === 'sent' && /^RFD-/.test(rec(k).challan)) && T.flowCpActive('m1') === null);
  ok('the piece not yet cut is untouched', rec('m4').status === 'wait');
  /* a piece changed by somebody else meanwhile: nothing of that printer is left half-claimed */
  for (const k of ['m5', 'm6']) { owners[k] = 'V1'; await T.flowCpAllot('Canvas', [Object.assign(line(k, 'MAT1', 10), { to: 'V1' })], ''); await T.flowCpCutDone(k); }
  db['pt_flowDemand/m6/cutPc'] = inOrder(Object.assign({}, rec('m6'), { note: 'edited by someone' }));
  const before = sent.length, clash = await T.flowCpSendMany(['m5', 'm6']);
  ok('a piece changed meanwhile: no challan, the other piece goes back to Cut done (not stuck "sending")', clash.made.length === 0 && sent.length === before && /Somebody changed/.test(clash.errs[0]) && rec('m5').status === 'cut', { errs: clash.errs, m5: rec('m5').status });
  ok('a refused challan leaves every claimed piece cut', (sendSays = 'refused', (await T.flowCpSendMany(['m5'])).errs[0] === 'refused') && rec('m5').status === 'cut');
  sendSays = '';

  console.log('== the app\'s own yes / no box ==');
  const mk = tag => { const e = { tag, children: [], style: {}, attrs: {}, set textContent(v) { this._t = v; }, get textContent() { return this._t; }, appendChild(c) { this.children.push(c); return c; }, setAttribute(k, v) { this.attrs[k] = v; }, focus() {}, remove() { this.gone = true; } }; return e; };
  const listeners = [], body = mk('body'), fakeDoc = { body, createElement: mk, addEventListener: (t, f) => listeners.push(f), removeEventListener: (t, f) => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); } };
  ctx.document = fakeDoc;
  const buttons = () => { const out = []; (function walk(e) { e.children.forEach(c => { if (c.tag === 'button') out.push(c); walk(c); }); })(body); return out; };
  let pending = T.flowAskBox('Put 3 products on the cutting list?', { yes: 'Yes, make it', no: 'Cancel' });
  ok('a box is drawn with the question and two buttons, Cancel first', buttons().map(b => b.textContent).join() === 'Cancel,Yes, make it' && body.children.length === 1);
  buttons()[1].onclick(); ok('the yes button answers true and the box goes away', (await pending) === true && body.children[0].gone === true && listeners.length === 0);
  body.children.length = 0;
  pending = T.flowAskBox('Take it back?', { yes: 'Yes', no: 'Cancel' }); buttons()[0].onclick();
  ok('the no button answers false', (await pending) === false);
  body.children.length = 0;
  pending = T.flowAskBox('Take it back?', { yes: 'Yes', no: 'Cancel' }); listeners[0]({ key: 'Escape', stopPropagation() {} });
  ok('Escape answers no', (await pending) === false);
  body.children.length = 0;
  pending = T.flowSayBox('Nothing to send.');
  ok('a notice has one OK button and always answers true (even on Escape)', buttons().map(b => b.textContent).join() === 'OK' && (listeners[0]({ key: 'Escape', stopPropagation() {} }), (await pending) === true));
  ctx.document = undefined;
  ok('a page that cannot draw answers no, so nothing is done', (await T.flowAskBox('Sure?', { yes: 'Yes', no: 'No' })) === false);

  console.log('== Make challan for the ticked pieces ==');
  ctx.document = fakeDoc; body.children.length = 0;
  const tickBox = k => ({ getAttribute: () => k, checked: true });
  const wrap = { querySelectorAll: () => ['m5'].map(tickBox) };
  ctx.flowChallanPrint = () => '';
  const pm = T.flowCpPressMany(wrap);
  await new Promise(r => setTimeout(r, 0));
  ok('it asks first, naming the printer, the pieces and the metres', /Make the challan/.test(buttons().length ? body.children[0].children[0].children[0].textContent : '') && /Printer V1: 1 product\(s\) · 10 pcs · 2\.5 m/.test(body.children[0].children[0].children[0].textContent), body.children[0] && body.children[0].children[0].children[0].textContent);
  const nsent = sent.length; buttons()[1].onclick(); const said = await pm;
  ok('yes: the challan is made and said in words', said.ok === true && sent.length === nsent + 1 && /Challan RFD-\d+ made: 1 piece\(s\) in transit to Printer V1/.test(said.text), said);
  const none = await T.flowCpPressMany({ querySelectorAll: () => [] });
  ok('nothing ticked: it says so and makes nothing', none.ok === false && /Tick the cut pieces/.test(none.text) && sent.length === nsent + 1);

  console.log('== lines on the cutting list leave the Send to printer list ==');
  const shLines = slice(challan0, 'function flowShLines(', '/** The open card');
  ctx.flowInView = () => true; ctx.flowClothOrder = () => 0; ctx.flowShpFirst = l => l; ctx.flowCpNoPrintLines = () => [];
  ctx.flowRows = () => ['q1', 'q2', 'q3'].map(k => ({ s: { key: k, route: 'cut', plan: { fabric: { name: 'Canvas' } } }, r: line(k, 'MAT1', 10).x.r }));
  ctx.flowShLine = x => ({ x, key: x.s.key, pcs: 10, priority: '' });
  vm.runInContext(shLines + '\nglobalThis.shLines = flowShLines;', ctx);
  ok('before any cutting list: every line of the fabric is on the card', ctx.shLines('Canvas').map(l => l.key).join() === 'q1,q2,q3');
  await T.flowCpAllot('Canvas', [Object.assign(line('q2', 'MAT1', 10), { to: 'V1' })], '');
  ok('the line put on the cutting list is gone from the card (it lives in Cut to size now)', ctx.shLines('Canvas').map(l => l.key).join() === 'q1,q3');
  await T.flowCpCutDone('q2');
  ok('…and stays gone once cut, until it is sent', ctx.shLines('Canvas').map(l => l.key).join() === 'q1,q3');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
