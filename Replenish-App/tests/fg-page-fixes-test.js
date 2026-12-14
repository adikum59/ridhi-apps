/* FINISHED GOODS PAGE FIXES (4 Dec): ten holes found in a review of the stock list, corrections, change/remove and opening stock.
 *   node tests/fg-page-fixes-test.js     (teeth/teeth-fg-page-fixes.js breaks each fix on purpose; the suite must fail every time)
 * Two or more PCs are made-up pages reading ONE made-up database, each running the app's own functions from src/app/inventory:
 * a PC that read the ledger early is a PC with an old copy, which is exactly how these bugs happened. */
const { whole, line, cut, appFile, check: ok, counts } = require('./india-store-harness');
const vm = require('vm');

const KINDS = { ISSUE: { dir: -1, label: 'Issue', who: 'Issued to' }, FBA: { dir: -1, label: 'FBA', who: 'Account' }, RECEIVE: { dir: 1, label: 'Receive', who: 'Received from' } };
const copy = v => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const CR = 'inventory/fg-change-remove.js', CO = 'inventory/fg-corrections.js', FG = 'inventory/finished-goods.js';

/* The one database every PC shares. Like the real one: a list written to with a key becomes a keyed record. */
function shelf(initial) {
  const db = copy(initial || {});
  const at = p => p.split('/').reduce((v, k) => (v == null ? v : v[k]), db);
  const set = (p, v) => {
    const seg = p.split('/'); let n = db;
    seg.slice(0, -1).forEach(k => {
      if (Array.isArray(n[k])) n[k] = Object.assign({}, n[k]);
      if (n[k] == null || typeof n[k] !== 'object') n[k] = {};
      n = n[k];
    });
    const last = seg[seg.length - 1];
    if (v === null || v === undefined) delete n[last]; else n[last] = copy(v);
  };
  return { db, at, set, patchLog: [], failWrites: false };
}

/* Ledger rows, oldest first. */
let CLOCK = Date.UTC(2026, 11, 1);
const row = (id, txnType, qty, extra) => Object.assign({ _id: id, txnType, sku: 'A', qty, createdAt: new Date(CLOCK += 60000).toISOString(), createdBy: 'x@test' }, extra);
const ledger = (...rows) => Object.fromEntries(rows.map(r => [r._id, r]));

/* One PC: the page's own copy of the ledger (FGI.rows) taken when it last read, and the app's functions running on it. */
function pc(S, o) {
  o = o || {};
  const boxes = {}, warns = [];
  const box = id => boxes[id] || (boxes[id] = { value: '', textContent: '', className: '', dataset: {}, classList: { toggle() {}, add() {}, remove() {} } });
  let seq = 0;
  const ctx = {
    console: { warn: (...a) => warns.push(a.join(' ')), log() {} }, $: box, nf: String, esc: String, Math, JSON, Date, Object, Array, Set, Map, Number, String, parseInt, parseFloat, isFinite,
    ME: { email: o.email || 'a@test', admin: true }, FGI: { rows: [], set: {}, err: '' }, PTG: { mdb: o.mdb || [{ sku: 'A' }, { sku: 'B' }], press: [] }, PTG_ALL: [],
    FGI_KINDS: KINDS, FGI_PICK: { stock: new Set(), ledger: new Set() }, FGI_NO_EDIT: 'no right', fgiCanEdit: () => true,
    lineHoldOn: () => o.lineHold !== false, fgaOn: () => false,
    ptGet: async p => { if (o.readFails) throw new Error('no signal'); return copy(S.at(p)); },
    ptPatch: async u => { if (S.failWrites) throw new Error('offline'); S.patchLog.push(u); Object.entries(u).forEach(([p, v]) => S.set(p, v)); },
    ptPut: async (p, v) => ctx.ptPatch({ [p]: v }),
    ptNeed: async () => { if (o.masterArrivesOnNeed) ctx.PTG.mdb = o.masterArrivesOnNeed; },
    ptStamp: () => 'now', ptReadReg: async () => {}, renderFgi() {}, fgiCorrBadge() {}, fgiOverBadge() {}, dToday: () => '2026-12-04',
    fgiNewId: p => p + '-' + (o.name || 'pc') + '-' + (++seq),
    ptIsoDate: v => { const m = String(v || '').match(/^(\d\d)\/(\d\d)\/(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; },
    ordLines: () => o.orders || [], flowFgOwns: () => false, flowFgOwnsMsg: () => '',
  };
  vm.createContext(ctx);
  const code = [
    line('core/gates.js', 'const obUC'), whole('core/database-read.js', 'ptList'), line(FG, 'const fgiNum'),
    whole(FG, 'fgiStock'), line(FG, 'const fgiOf'), whole(FG, 'fgiStockReread'), whole(FG, 'fgiNeedMaster'),
    whole(FG, 'fgiReturnSave'), whole(FG, 'fgiOpeningParse'), whole(FG, 'fgiOpeningQty'), whole(FG, 'fgiOpeningShort'), whole(FG, 'fgiOpeningSave'),
    whole(FG, 'fgiSay'), whole(FG, 'fgiButtonFailed'), whole(FG, 'fgiTableClick'), whole(FG, 'fgiRefresh'),
    line(FG, 'const FGI_SRV'), whole(FG, 'fgiSrvAsk'), whole(FG, 'fgiSrvStale'),
    whole(CR, 'fgiEffect'), line(CR, 'const fgiIsMarker'), line(CR, 'const fgiRowId'), line(CR, 'const fgiDmy'),
    cut(appFile(CO), "/** A row's edit history as a list", '/* ---- the one path every edit takes'),
    line(CR, 'const FGI_ON_FBA_LIST'), line(CR, 'const fgiOnFbaList'), whole(CR, 'fgiDeletePlan'), whole(CR, 'fgiDeleteRun'), whole(CR, 'fgiSkuEditSave'), whole(CR, 'fgiBulkEditSave'), whole(CR, 'fgiEditLocked'),
    line(CO, 'let FGC'), line(CO, 'const FGC_MOVED_SEEN'), line(CO, 'const fgiCorrOf'), whole(CO, 'fgiCorrLoad'), whole(CO, 'fgiCorrApprove'),
    whole(CO, 'fgiEditApply'), whole(CO, 'fgiEditOverFlag'),
    cut(appFile('inventory/fg-entry-access.js'), 'const fgiRecvOnOrder', '/** The Order Console'), whole('inventory/fg-entry-access.js', 'fgiOrdersFor'), whole('inventory/fg-entry-access.js', 'fgiOrderKnown'),
    whole('inventory/fg-external-orders.js', 'fgiExtOrder'), whole('inventory/fg-external-orders.js', 'fgiExtNewNo'), whole('inventory/fg-external-orders.js', 'fgiExtNewNoFresh'),
    whole('inventory/fg-other-movements.js', 'fgiRecvOrderCheck'), whole('inventory/fg-over-order.js', 'fgiOverReview'),
  ].join('\n');
  vm.runInContext(code, ctx);
  const run = c => vm.runInContext(c, ctx);
  const me = {
    ctx, run, box, warns, name: o.name || 'pc',
    /* the page reads the ledger and press list now */
    load() { ctx.FGI.rows = ctx.ptList(S.at('pt_fgiLedger')); ctx.PTG.press = ctx.ptList(S.at('pt_pressInventory')); return me; },
    stock: sku => run(`fgiOf(${JSON.stringify(sku)}).current`),
    say: () => box('fgMsg').textContent,
  };
  return me.load();
}
const dbRows = S => Object.values(S.at('pt_fgiLedger') || {});
const dbStock = (S, sku) => dbRows(S).reduce((t, r) => t + (r.sku === sku ? ({ OPENING: 1, RECEIVE: 1, FBA_RETURN: 1, ISSUE: -1, FBA: -1 }[r.txnType] || (r.txnType === 'TRANSFER_IN' && r.confirmed === true && r.reversed !== true ? 1 : 0)) * r.qty : 0), 0);

(async () => {
  console.log('== deleting on an old copy of the ledger ==');
  {
    /* A: the FBA team added a return for dispatch X after PC A read the ledger. */
    const S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 20), row('X', 'FBA', 5, { issuedFor: 'Ridhi FBA' })) });
    const A = pc(S, { name: 'A' });
    S.set('pt_fgiLedger/R', row('R', 'FBA_RETURN', 2, { linkedFbaId: 'X' }));
    const plan = A.run('fgiDeletePlan(["X"])');
    ok('PC A planned the delete without seeing the return', plan.gone.length === 1);
    const said = await A.ctx.fgiDeleteRun(plan);
    ok('the dispatch is deleted', said === '' && !S.at('pt_fgiLedger/X'), said);
    ok('…and the return that came back from it goes with it, not left behind with no dispatch', !S.at('pt_fgiLedger/R'));
    ok('…so the stock reads what it did before the dispatch', dbStock(S, 'A') === 20);
    ok('the message afterwards counts what really went', plan.gone.length === 2);
  }
  {
    /* B: a transfer was counted in on another PC, and 6 pieces then went out; PC A still shows it waiting. */
    const S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 2), row('T', 'TRANSFER_IN', 5, { confirmed: false, fromPress: 'P1' })) });
    const A = pc(S, { name: 'A' });
    S.set('pt_fgiLedger/T/confirmed', true);
    S.set('pt_fgiLedger/I', row('I', 'ISSUE', 6, { issuedFor: 'Shop' }));
    const said = await A.ctx.fgiDeleteRun(A.run('fgiDeletePlan(["T"])'));
    ok('deleting a transfer counted in elsewhere is refused when its pieces have gone out', /below zero/.test(said), said);
    ok('…and nothing was written', !!S.at('pt_fgiLedger/T') && S.patchLog.length === 0);
  }
  {
    const S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 2), row('T', 'TRANSFER_IN', 5, { confirmed: false })) });
    const A = pc(S, { name: 'A', lineHold: false });
    S.set('pt_fgiLedger/T/confirmed', true);
    S.set('pt_fgiLedger/I', row('I', 'ISSUE', 6, { issuedFor: 'Shop' }));
    const said = await A.ctx.fgiDeleteRun(A.run('fgiDeletePlan(["T"])'));
    ok('with the switch off the delete runs as it always did, on the page copy', said === '');
  }
  {
    const S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 9)) });
    const A = pc(S, { name: 'A', readFails: true });
    const said = await A.ctx.fgiDeleteRun(A.run('fgiDeletePlan(["O"])'));
    ok('a ledger that cannot be read stops the delete and says so', /could not be read/.test(said) && !!S.at('pt_fgiLedger/O'), said);
  }
  {
    /* an edit on an old copy */
    const S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 10), row('I', 'ISSUE', 4, { issuedFor: 'Shop', date: '01/12/2026' })) });
    const A = pc(S, { name: 'A' });
    S.set('pt_fgiLedger/J', row('J', 'ISSUE', 5, { issuedFor: 'Shop' }));
    const said = await A.ctx.fgiEditApply('I', { qty: 9 });
    ok('an edit that would take the stock below zero on the real ledger is refused', /below zero/.test(said), said);
    ok('…and the issue is as it was', S.at('pt_fgiLedger/I/qty') === 4);
    ok('an edit the real ledger allows goes through', (await A.ctx.fgiEditApply('I', { qty: 5 })) === '' && S.at('pt_fgiLedger/I/qty') === 5);
  }

  console.log('== a count correction on an old copy ==');
  {
    const count = async (issuedElsewhere, entered) => {
      const S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 10)) });
      const A = pc(S, { name: 'A' });
      S.set('pt_fgiLedger/I', row('I', 'ISSUE', issuedElsewhere, { issuedFor: 'Shop' }));
      A.box('fgkCount').value = String(entered); A.box('fgkReason').value = 'physical count';
      return { S, A, said: await A.ctx.fgiSkuEditSave('A') };
    };
    let r = await count(5, 5);
    ok('PC A says 10, another PC issued 5, the shelf holds 5 and 5 is entered: nothing to correct', r.said === 'Nothing was changed.', r.said);
    ok('…no −5 row is written', dbRows(r.S).every(x => !x.adjust));
    r = await count(5, 3);
    const adj = dbRows(r.S).find(x => x.adjust);
    ok('the difference is taken from the live ledger: 5 in the books, 3 counted, so −2', !!adj && adj.qty === -2 && /ledger said 5/.test(adj.remarks), JSON.stringify(adj));
    ok('…and the stock then reads what was counted', dbStock(r.S, 'A') === 3);
  }

  console.log('== sending a transfer back to press ==');
  {
    const world = () => shelf({ pt_fgiLedger: ledger(row('T', 'TRANSFER_IN', 4, { confirmed: false, fromPress: 'P1' })), pt_pressInventory: { P1: { id: 'P1', pieces: 10, transferredQty: 4 } } });
    const back = async S => { const A = pc(S, { name: 'A' }); A.box('fgrRemarks').value = 'wrong print'; return { A, said: await A.ctx.fgiReturnSave('T') }; };
    let S = world();
    let r = await back(S);
    ok('a waiting transfer goes back to press', r.said === '' && S.at('pt_fgiLedger/T/reversed') === true);
    ok('…its pieces are available on the press entry again', S.at('pt_pressInventory/P1/transferredQty') === 0);

    S = world();
    const A = pc(S, { name: 'A' });
    S.set('pt_fgiLedger/T/confirmed', true);
    A.box('fgrRemarks').value = 'wrong print';
    const said = await A.ctx.fgiReturnSave('T');
    ok('a transfer counted in on another PC cannot be sent back', /already counted into the store/.test(said), said);
    ok('…it stays stock and the press entry is untouched', S.at('pt_fgiLedger/T/reversed') === undefined && S.at('pt_pressInventory/P1/transferredQty') === 4 && dbStock(S, 'A') === 4);

    S = world();
    const B = pc(S, { name: 'B' });
    S.set('pt_fgiLedger/T/reversed', true);
    B.box('fgrRemarks').value = 'wrong print';
    ok('a transfer already sent back is not sent back twice', /already been sent back/.test(await B.ctx.fgiReturnSave('T')) && S.at('pt_pressInventory/P1/transferredQty') === 4);

    S = world();
    const C = pc(S, { name: 'C' });
    S.set('pt_fgiLedger/T', null);
    C.box('fgrRemarks').value = 'wrong print';
    ok('a transfer deleted meanwhile is said to be gone', /gone/.test(await C.ctx.fgiReturnSave('T')));
  }

  console.log('== opening stock: reading the pieces ==');
  {
    const P = pc(shelf({}));
    const parse = t => P.run(`fgiOpeningParse(${JSON.stringify(t)})`);
    const q = t => { const r = parse(t); return r.bad.length ? 'bad' : r.out[0].qty; };
    ok('a comma after the SKU, then thousands: RPC165-2020, 1,200 is 1200', q('RPC165-2020, 1,200') === 1200);
    ok('a tab, then thousands, is 1200', q('RPC165-2020\t1,200') === 1200);
    ok('spaces, then thousands, is 1200', q('RPC165-2020  1,200') === 1200);
    ok('1,200,000 is read as a million', q('RPC165-2020, 1,200,000') === 1200000);
    ok('plain numbers are as before: 120, -8', q('RPC165-2020, 120') === 120 && q('RPC165-2020\t-8') === -8);
    const odd = parse('RPC165-2020, 5\nRPC165-2020, 1,20\nRPC166-2020, 2.5\nRPC167-2020, 0');
    ok('1,20 is refused, naming the line', odd.bad.some(b => /^Line 2: "1,20"/.test(b)), JSON.stringify(odd.bad));
    ok('2.5 pieces is refused, naming the line', odd.bad.some(b => /^Line 3: "2.5"/.test(b)));
    ok('zero is still not a movement', odd.bad.some(b => /^Line 4/.test(b)));
    ok('the good line is still read', odd.out.length === 1 && odd.out[0].qty === 5);
    ok('a SKU with no quantity is refused with its line', /^Line 2/.test(parse('A, 1\nJUSTASKU').bad[0]));
  }

  console.log('== opening stock: below zero ==');
  {
    const save = async (S, text, o) => { const A = pc(S, Object.assign({ name: 'A' }, o)); A.box('fgoText').value = text; return { A, said: await A.ctx.fgiOpeningSave() }; };
    let S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 10)) });
    let r = await save(S, 'A, -15');
    ok('a negative opening line that takes a SKU below zero is refused', /A to -5/.test(r.said) && /below zero/.test(r.said), r.said);
    ok('…and nothing was written', dbRows(S).length === 1);
    r = await save(S, 'A, -6\nA, -6');
    ok('two lines for one SKU are judged together', /below zero/.test(r.said), r.said);
    r = await save(S, 'A, -4');
    ok('taking away what the store holds is fine', r.said === '' && dbStock(S, 'A') === 6);
    S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 10)) });
    const stale = pc(S, { name: 'old' });
    S.set('pt_fgiLedger/I', row('I', 'ISSUE', 8, { issuedFor: 'Shop' }));
    stale.box('fgoText').value = 'A, -5';
    ok('a count on an old copy is judged on the live ledger', /below zero/.test(await stale.ctx.fgiOpeningSave()));
    S = shelf({ pt_fgiLedger: ledger(row('I', 'ISSUE', 3, { issuedFor: 'Shop' })) });
    r = await save(S, 'A, 1');
    ok('a count that puts a SKU already below zero nearer to zero is allowed', r.said === '' && dbStock(S, 'A') === -2, r.said);
    r = await save(S, 'A, -1');
    ok('…one that takes it further down is not', /below zero/.test(r.said));
    S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 10)) });
    r = await save(S, 'A, 1,200\nB, 3');
    ok('thousands arrive as 1200 pieces, not 200', r.said === '' && dbRows(S).some(x => x.sku === 'A' && x.qty === 1200));
  }

  console.log('== the buttons that used to fail without a word ==');
  {
    const S = shelf({ pt_fgiLedger: ledger(row('R1', 'RECEIVE', 120, { orderNo: 'ORD-1', overQty: 20, overOrdered: 100, overStatus: 'open', overReason: 'extra' })) });
    const A = pc(S, { name: 'A' });
    S.failWrites = true;
    const click = attr => A.ctx.fgiTableClick({ target: { closest: sel => (sel === `[${attr}]` ? { getAttribute: () => (attr === 'data-fgoverok' ? 'R1' : 'Q1') } : null) } });
    let thrown = false;
    try { await click('data-fgoverok'); } catch (e) { thrown = true; }
    ok('Mark reviewed with a failed save does not end in an uncaught error', !thrown);
    ok('…the screen says it did not go through', A.box('fgMsg').className === 'err' && /did not go through/.test(A.say()) && /reviewed/.test(A.say()), A.say());
    ok('…and the console has a line for it', A.warns.some(w => /Marking that receipt reviewed/.test(w)));

    const B = pc(shelf({ pt_fgiLedger: ledger(row('I1', 'ISSUE', 1, { issuedFor: 'Shop' })), pt_fgiCorrReqs: { I1: { id: 'I1', status: 'pending', kind: 'delete', sku: 'A', txnType: 'ISSUE', qty: 1, snapshot: { txnType: 'ISSUE', sku: 'A', qty: 1 } } } }), { name: 'B' });
    B.ctx.ptPatch = async () => { throw new Error('offline'); };
    thrown = false;
    try { await B.ctx.fgiTableClick({ target: { closest: sel => (sel === '[data-fgcok]' ? { getAttribute: () => 'I1' } : null) } }); } catch (e) { thrown = true; }
    ok('Approve with a failed save does not end in an uncaught error', !thrown);
    ok('…the screen says the approval did not go through', B.box('fgMsg').className === 'err' && /Approving that correction did not go through/.test(B.say()), B.say());
    ok('…and the console has a line for it', B.warns.some(w => /Approving that correction/.test(w)));
    B.ctx.ptPatch = async () => {};
    ok('a button that worked leaves the message box alone', (B.box('fgMsg').textContent = 'x', B.run('fgiSay("")'), B.say() === 'x'));
  }

  console.log('== one "changed since asked" warning per request ==');
  {
    const asked = id => ({ id, status: 'pending', kind: 'delete', sku: 'A', txnType: 'ISSUE', qty: 2, by: 'req@test', snapshot: { txnType: 'ISSUE', sku: 'A', qty: 2 } });
    const S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 50), row('I1', 'ISSUE', 3, { issuedFor: 'Shop' }), row('I2', 'ISSUE', 3, { issuedFor: 'Shop' })), pt_fgiCorrReqs: { I1: asked('I1'), I2: asked('I2') } });
    const A = pc(S, { name: 'A' });
    ok('the first request is warned about', /changed since/.test(await A.ctx.fgiCorrApprove('I1')));
    ok('the second request is warned about too — the first warning does not cover it', /changed since/.test(await A.ctx.fgiCorrApprove('I2')) && !!S.at('pt_fgiLedger/I2'));
    ok('pressing Approve again on the first one applies it', (await A.ctx.fgiCorrApprove('I1')) === '' && !S.at('pt_fgiLedger/I1'));
    ok('…and the second still waits for its own second press', !!S.at('pt_fgiLedger/I2') && S.at('pt_fgiCorrReqs/I2/status') === 'pending');
    ok('…which then applies it', (await A.ctx.fgiCorrApprove('I2')) === '' && !S.at('pt_fgiLedger/I2'));
    /* a delete the store refuses still used up its warning, so the next press warns again */
    const T = shelf({ pt_fgiLedger: ledger(row('R', 'RECEIVE', 5, { receivedFrom: 'Press' }), row('I', 'ISSUE', 5, { issuedFor: 'Shop' })), pt_fgiCorrReqs: { R: asked('R') } });
    const B = pc(T, { name: 'B' });
    await B.ctx.fgiCorrApprove('R');
    ok('a request the store cannot take is refused on the second press', /below zero/.test(await B.ctx.fgiCorrApprove('R')));
    ok('…and on the third press the warning comes again', /changed since/.test(await B.ctx.fgiCorrApprove('R')));
    ok('approving a delete writes the answer in the same step as the delete', S.at('pt_fgiCorrReqs/I1/status') === 'approved');
  }

  console.log('== the server list ==');
  {
    const A = pc(shelf({}), { name: 'A' });
    A.run(`var loads = []; async function fgiSrvLoad(f, key) { loads.push(key); FGI_SRV.key = key; FGI_SRV.busy = false; }`);
    A.box('fgView').value = 'stock';
    const ask = () => A.run('fgiSrvAsk({ q: "" })');
    ask(); await new Promise(r => setTimeout(r, 5));
    ask(); await new Promise(r => setTimeout(r, 5));
    ok('the same question twice is asked once', A.run('loads.length') === 1);
    A.run('fgiSrvStale()'); ask(); await new Promise(r => setTimeout(r, 5));
    ok('after a save, the list asks the server again', A.run('loads.length') === 2);
    A.ctx.FGI.rows.push(row('N', 'OPENING', 1)); ask(); await new Promise(r => setTimeout(r, 5));
    ok('a row added by any screen makes the answer old too', A.run('loads.length') === 3);
    const gen = A.run('FGI_SRV.gen'); await A.ctx.fgiRefresh();
    ok('Refresh makes the server answer old', A.run('FGI_SRV.gen') === gen + 1);

    const S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 10)) });
    const late = pc(S, { name: 'late', mdb: [], masterArrivesOnNeed: [{ sku: 'A' }] });
    late.box('fgoText').value = 'A, 5';
    ok('opening stock asks for the master database itself, so a SKU is not refused as unknown', (await late.ctx.fgiOpeningSave()) === '' && dbStock(S, 'A') === 15);
    const none = pc(shelf({}), { name: 'none', mdb: [] });
    none.box('fgoText').value = 'A, 5';
    ok('a master that cannot be had says so, rather than calling the SKU unknown', /master database could not be read/.test(await none.ctx.fgiOpeningSave()));
    const edit = pc(shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 10), row('OB', 'OPENING', 10, { sku: 'B' }), row('I', 'ISSUE', 2, { issuedFor: 'Shop' })) }), { name: 'edit', mdb: [], masterArrivesOnNeed: [{ sku: 'A' }, { sku: 'B' }] });
    ok('changing the SKU of a movement also asks for the master', (await edit.ctx.fgiEditApply('I', { sku: 'B' })) === '');
  }

  console.log('== editing a receipt that came in over its order ==');
  {
    const orders = [{ orderNo: 'ORD-1', sku: 'A', qty: 100, orderDate: '' }];
    const world = extra => shelf({ pt_fgiLedger: ledger(row('R', 'RECEIVE', 120, Object.assign({ receivedFrom: 'Press', orderNo: 'ORD-1', orderSource: 'console', overQty: 20, overOrdered: 100, overReason: 'extra cloth', overStatus: 'open', date: '01/12/2026' }, extra))) });
    let S = world();
    let A = pc(S, { name: 'A', orders });
    ok('received 120 against 100, edited to 100: saved', (await A.ctx.fgiEditApply('R', { qty: 100 })) === '');
    ok('…the "Extra 20" flag is gone', S.at('pt_fgiLedger/R/overQty') === 0 && S.at('pt_fgiLedger/R/qty') === 100);
    ok('…and what it said before is kept in the history', Object.values(S.at('pt_fgiLedger/R/edits')).some(e => e.was.overQty === 20));
    ok('…so the receipt no longer shows in "received more than ordered"', A.run('FGI.rows.filter(r => fgiNum(r.overQty) > 0).length') === 0);

    S = world();
    A = pc(S, { name: 'A', orders });
    ok('edited to 110: still over', (await A.ctx.fgiEditApply('R', { qty: 110 })) === '' && S.at('pt_fgiLedger/R/overQty') === 10);

    S = world({ overQty: 5, overStatus: 'reviewed', qty: 105 });
    A = pc(S, { name: 'A', orders });
    ok('a reviewed flag that grows is opened for review again', (await A.ctx.fgiEditApply('R', { qty: 115 })) === '' && S.at('pt_fgiLedger/R/overQty') === 15 && S.at('pt_fgiLedger/R/overStatus') === 'open');

    S = world();
    A = pc(S, { name: 'A', orders });
    ok('a change of note alone leaves the flag as it is', (await A.ctx.fgiEditApply('R', { remarks: 'checked' })) === '' && S.at('pt_fgiLedger/R/overQty') === 20);

    S = shelf({ pt_fgiLedger: ledger(row('R', 'RECEIVE', 60, { receivedFrom: 'Press', orderNo: 'ORD-1', orderSource: 'console', date: '01/12/2026' }), row('R2', 'RECEIVE', 30, { receivedFrom: 'Press', orderNo: 'ORD-1', orderSource: 'console' })) });
    A = pc(S, { name: 'A', orders });
    const said = await A.ctx.fgiEditApply('R', { qty: 80 });
    ok('raising a receipt past its order needs a reason, so it is refused', /past what it ordered/.test(said) && S.at('pt_fgiLedger/R/qty') === 60, said);
    S = shelf({ pt_fgiLedger: ledger(row('R', 'RECEIVE', 60, { receivedFrom: 'Press', orderNo: 'ORD-1', orderSource: 'console', date: '01/12/2026' }), row('R2', 'RECEIVE', 50, { receivedFrom: 'Press', orderNo: 'ORD-1', orderSource: 'console' })) });
    A = pc(S, { name: 'A', orders });
    ok('changing only the note of a receipt does not re-judge it against other people\'s receipts', (await A.ctx.fgiEditApply('R', { remarks: 'checked' })) === '' && S.at('pt_fgiLedger/R/remarks') === 'checked');
    S = shelf({ pt_fgiLedger: ledger(row('R', 'RECEIVE', 60, { receivedFrom: 'Press', orderNo: 'ORD-1', orderSource: 'console', date: '01/12/2026' }), row('R2', 'RECEIVE', 30, { receivedFrom: 'Press', orderNo: 'ORD-1', orderSource: 'console' })) });
    A = pc(S, { name: 'A', orders });
    ok('raising it to exactly the order is fine', (await A.ctx.fgiEditApply('R', { qty: 70 })) === '' && !S.at('pt_fgiLedger/R/overQty'));
  }

  console.log('== two PCs making an external order number ==');
  {
    const S = shelf({ pt_fgiLedger: ledger(row('OLD', 'OPENING', 1)) });
    const A = pc(S, { name: 'A' }), B = pc(S, { name: 'B' });
    const C = pc(S, { name: 'C', readFails: true });
    S.set('pt_fgiLedger/E1', row('E1', 'RECEIVE', 5, { orderNo: 'EXT-04122026-01', orderSource: 'external' }));
    ok('on its own copy PC A would pick the number B just used', A.run('fgiExtNewNo("2026-12-04")') === 'EXT-04122026-01');
    ok('read afresh, PC A takes the next free one', (await A.ctx.fgiExtNewNoFresh('2026-12-04')) === 'EXT-04122026-02');
    ok('…fresh with a failed read falls back to the page copy', (await C.ctx.fgiExtNewNoFresh('2026-12-04')) === 'EXT-04122026-01' && C.warns.some(w => /numbered from this page/.test(w)));
    ok('a first number of the day is -01', B.run('fgiExtNewNo("2026-12-05")') === 'EXT-05122026-01');
  }

  console.log('== two people editing at once ==');
  {
    const S = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 10), row('F', 'ISSUE', 2, { issuedFor: 'Shop', date: '01/12/2026' })) });
    const A = pc(S, { name: 'A', email: 'a@test', lineHold: false }), B = pc(S, { name: 'B', email: 'b@test', lineHold: false });
    ok('PC A changes the reason', (await A.ctx.fgiEditApply('F', { reason: 'wrong shop' })) === '');
    ok('PC B, on an old copy, changes the note', (await B.ctx.fgiEditApply('F', { remarks: 'recount' })) === '');
    const hist = A.run(`fgiEditsOf(${JSON.stringify(S.at('pt_fgiLedger/F'))})`);
    ok('both people are in the history — neither line was lost', hist.length === 2 && hist.some(e => e.by === 'a@test') && hist.some(e => e.by === 'b@test'), JSON.stringify(hist));
    ok('…the row on screen shows its own change', A.run('fgiEditsOf(FGI.rows.find(r => r._id === "F")).length') === 1);

    /* older rows hold a list */
    const old = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 10), row('F', 'ISSUE', 2, { issuedFor: 'Shop', date: '01/12/2026', edits: [{ at: '2026-11-01T00:00:00.000Z', by: 'old@test', was: { qty: 1 } }] })) });
    const C = pc(old, { name: 'C', lineHold: false });
    ok('a row with the old list of edits can still be edited', (await C.ctx.fgiEditApply('F', { reason: 'again' })) === '');
    const list = C.run(`fgiEditsOf(${JSON.stringify(old.at('pt_fgiLedger/F'))})`);
    ok('…the old line is kept and the new one follows it', list.length === 2 && list[0].by === 'old@test' && list[1].by === 'a@test', JSON.stringify(list));
    ok('the screen counts old and new lines together', C.run('fgiEditsOf(FGI.rows.find(r => r._id === "F")).length') === 2);

    /* many rows at once */
    const bulk = shelf({ pt_fgiLedger: ledger(row('O', 'OPENING', 10), row('F', 'ISSUE', 2, { issuedFor: 'Shop' }), row('G', 'ISSUE', 1, { issuedFor: 'Shop' })) });
    const D = pc(bulk, { name: 'D', email: 'd@test' }), E = pc(bulk, { name: 'E', email: 'e@test' });
    [D, E].forEach((p, i) => { p.run('FGI_PICK.ledger = new Set(["F", "G"])'); p.box('fgbReason').value = 'tidy ' + i; });
    await D.ctx.fgiBulkEditSave(); await E.ctx.fgiBulkEditSave();
    ok('two people changing the same rows in bulk both stay in each row\'s history', ['F', 'G'].every(id => D.run(`fgiEditsOf(${JSON.stringify(bulk.at('pt_fgiLedger/' + id))})`).length === 2));
  }

  const c = counts();
  console.log(`\n${c.pass} passed, ${c.fail} failed`);
  process.exit(c.fail ? 1 : 0);
})().catch(e => { console.log('CRASH ' + (e && e.stack || e)); process.exit(2); });
