/* INDIA STORE: FBA LISTS ON SCREEN (28 Nov): ticking and listing on Finished Goods, the "FBA lists" panel on FBA Dispatch.
 *   node tests/fba-lists-view-test.js
 *   FGA_MUT_FILE=<path under src/app> FGA_MUT_SRC=<file> runs it against a broken copy (the part at the end does this). */
const { fs, path, appFile, line, whole, NOW, iso, row, sent, store, counts, check: ok } = require('./india-store-harness');

/** A screen: 20 of A (Air share 3, Sea 4 for Ridhi). The list rules are replaced by recorders. */
function screen(o = {}) {
  const S = store(Object.assign({ admin: false }, o));
  const calls = [], dialogs = [];
  S.made = 0;
  S.ctx.ME = { email: o.email || 'team@test', admin: !!o.admin, repl: o.repl !== false, tabs: o.tabs || ['fba', 'fgi'] };
  Object.assign(S.ctx, {
    spIsVendor: () => false, ptDtMs: () => 0, FGI_PICK: { stock: new Set(o.picked || []), ledger: new Set() },
    ptOpenDialog: cfg => dialogs.push(cfg), renderFba: () => calls.push(['renderFba']), renderFgi: () => calls.push(['renderFgi']),
    pkvOpenFbaList: async id => calls.push(['pack', id]),
    fgiNewId: p => p + '-' + (++S.made), lstOf: () => ({ st: 'unknown' }), LST_PILL: {}, ptImgInner: () => '', esc: s => String(s).replace(/</g, '&lt;').replace(/"/g, '&quot;'),
  });
  S.run(line('core/helpers.js', 'const dTodayIndia') + line('core/helpers.js', 'const dAdd') + line('core/helpers.js', 'const ptDayWords')
    + line('inventory/fg-change-remove.js', 'const fgiDmy') + line('inventory/fba-dispatch.js', 'const fbaCan')
    + ['const packFbaMayPack', 'const PACK_NO_RIGHT'].map(start => line('replenishment/pack-core.js', start)).join('')
    + whole('inventory/finished-goods.js', 'fgiCard') + whole('inventory/finished-goods.js', 'fgiCardTop') + 'const ptIsoDate = d => String(d || "").split("/").reverse().join("-");\n'
    + appFile('inventory/fg-fba-repeat.js') + appFile('inventory/fba-lists.js') + appFile('inventory/fba-lists-view.js'));
  S.saved.fbaList = o.switch || '1';
  Object.assign(S.ctx, {
    fgiStockReread: async () => o.stockDown || '',
    fblReadOne: async id => ({ open: S.ctx.FGI.set._fbaLists[id] || null, done: (S.ctx.FGI.set._fbaListsDone || {})[id] || null }),
  });
  ['fblMake', 'fblShip', 'fblCancel', 'fblUndoShip'].forEach(name => {
    S.ctx[name] = async (...a) => { calls.push([name, ...JSON.parse(JSON.stringify(a))]); return o.says || ''; };
  });
  S.ctx.packFbaMarkStatus = async (id, status) => { calls.push(['mark', id, status]); return o.notMarked || ''; };
  S.ctx.FGI.set._fbaLists = o.lists || {};
  S.ctx.FGI.set._fbaListsDone = o.done || {};
  S.db._fbaLists = o.lists || {};
  Object.assign(S, { calls, dialogs });
  S.shown = id => { let hidden; S.box(id).classList.toggle = (c, on) => { hidden = on; }; return () => hidden === false; };
  return S;
}
const list = (status, over) => Object.assign({ account: 'Ridhi FBA', store: 'SP', lane: 'sea', status, by: 'team@test', at: iso(NOW),
  lines: { A: { sku: 'A', qty: 4, packed: 3 } } }, over);
const shippedList = (over) => list('shipped', Object.assign({ shipment: 'FBA9', shipDate: '28/11/2026', shippedAt: iso(NOW), shippedBy: 'team@test',
  lines: { A: { sku: 'A', qty: 4, packed: 3, shipped: 3 } } }, over));
const panel = o => { const S = screen(o); const pack = S.shown('fbaPackBtn'); S.ctx.fblvRender(); return { S, html: S.box('fbaLists').innerHTML, pack: pack() }; };
const actions = html => (html.match(/data-fbl="\w+"/g) || []).map(m => m.slice(10, -1)).join(',');

(async () => {
  console.log('== Finished Goods ==');
  {
    const S = screen({ picked: ['A'] }), seen = S.shown('fgFbaList');
    S.box('fgView').value = 'stock'; S.ctx.fblvPickCount();
    ok('button shown with the ticks counted', seen() && S.box('fgFbaList').disabled === false && /\(1\)/.test(S.box('fgFbaList').textContent));
    S.box('fgView').value = 'ledger'; S.ctx.fblvPickCount();
    ok('not on the movements view', !seen());
    for (const [name, o] of [['switch off', { switch: '0' }], ['without the FBA tab', { tabs: ['fgi'] }]]) {
      const T = screen(Object.assign({ picked: ['A'] }, o)), t = T.shown('fgFbaList');
      T.box('fgView').value = 'stock'; T.ctx.fblvPickCount(); await T.ctx.fblvMakeOpen();
      ok(name + ': no button, no form', !t() && T.dialogs.length === 0);
    }
    const card = S.run('fgiCard({ sku: "A", current: 1, pending: 0, alloc: {} }, false, true)');
    ok('a phone card ticks for the FBA team without Edit or Delete', /data-fgpick/.test(card) && !/data-fgskued|data-fgskudel/.test(card));
    ok('a phone card without the right has no tick', !/data-fgpick/.test(S.run('fgiCard({ sku: "A", current: 1, pending: 0, alloc: {} }, false)')));
  }
  console.log('== the form ==');
  {
    const S = screen({ picked: ['A'] });
    await S.ctx.fblvMakeOpen();
    const d = S.dialogs[0];
    ok('account and lane asked, every box labelled', /<label>FBA account<select/.test(d.html) && /<label>Lane<select/.test(d.html) && /<label[^>]*><b>A<\/b>[\s\S]*<input id="fblvQty0"/.test(d.html));
    ok('pieces default to the lane share, which is the most', S.box('fblvQty0').value === '3' && S.box('fblvQty0').max === '3', S.box('fblvQty0').value);
    ok('the most is what the list rules accept', S.run('fblCapWhy({ sku: "A", qty: 3, store: "SP", lane: "air" }, fgaBook())') === ''
      && S.run('fblCapWhy({ sku: "A", qty: 4, store: "SP", lane: "air" }, fgaBook())') !== '');
    S.box('fblvLane').value = 'sea'; S.box('fblvLane').onchange();
    ok('another lane, another most', S.box('fblvQty0').value === '4');
    await d.onSave(); await d.onSave();
    const made = S.calls.filter(c => c[0] === 'fblMake');
    ok('one id per form', made.length === 2 && /^FBL/.test(made[0][1].id) && made[0][1].id === made[1][1].id);
    ok('what was picked is sent', made[0][1].lane === 'sea' && made[0][1].account === 'Ridhi FBA' && made[0][1].lines[0].qty === '4');
    ok('ticks cleared after saving', S.ctx.FGI_PICK.stock.size === 0);
    S.box('fblvQty0').value = '0';
    ok('all zero: refused, nothing sent', /at least one/.test(await d.onSave()) && S.calls.filter(c => c[0] === 'fblMake').length === 2);
  }
  {
    const lists = { X: list('open', { lane: 'air', lines: { A: { sku: 'A', qty: 18, packed: 0 } } }) };
    const S = screen({ picked: ['A'], lists, releases: { R: { sku: 'A', pcs: 9, left: 9, at: iso(NOW) } } });
    ok('never more than the stock no other list has', S.run('fblvCap("A", "Ridhi FBA", "sea", fgaBook())') === 2);
    const R = screen({ releases: { R: { sku: 'A', pcs: 5, left: 5, at: iso(NOW) } } });
    ok('an open release adds to the share', R.run('fblvCap("A", "Ridhi FBA", "air", fgaBook())') === 8);
  }
  {
    const rows = [row('O', 'OPENING', 20), sent('F', 1, { createdAt: iso(NOW) })];
    const S = screen({ picked: ['A'], rows });
    await S.ctx.fblvMakeOpen();
    ok('a repeat is noticed', /past 7 days/.test(S.dialogs[0].html) && /approver or an admin/.test(S.dialogs[0].html));
    const A = screen({ picked: ['A'] }); await A.ctx.fblvMakeOpen();
    ok('no notice without a repeat', !/past 7 days/.test(A.dialogs[0].html));
    const D = screen({ picked: ['A'], stockDown: 'no signal' }); await D.ctx.fblvMakeOpen();
    ok('stock unreadable: said, no form', D.dialogs.length === 0 && D.box('fgMsg').textContent === 'no signal');
    const R = screen({ picked: ['A'], says: 'Nothing was saved â€” short.' }); await R.ctx.fblvMakeOpen();
    ok('a refusal stays on the form and keeps the ticks', /short/.test(await R.dialogs[0].onSave()) && R.ctx.FGI_PICK.stock.size === 1);
  }
  {
    const sales = [{ _id: 'AMZ-1', orderTypeKey: 'newdev', lines: [{ sku: 'A', qty: 2 }] }];
    const S = screen({ picked: ['A'], sales, lines: [{ orderNo: 'AMZ-1', sku: 'A', qty: 2, orderDate: '2026-11-01' }] });
    await S.ctx.fblvMakeOpen();
    ok('a New development article whose listing cannot be checked says so on the form', /listing of A could not be checked/.test(S.dialogs[0].html), S.dialogs[0].html);
  }
  console.log('== the lane the form opens on ==');
  {
    const opened = async o => { const S = screen(Object.assign({ picked: ['A'] }, o)); await S.ctx.fblvMakeOpen(); return { S, note: S.dialogs[0].note }; };
    const usual = await opened({});
    ok('Air has pieces: it opens on Air for Ridhi, with nothing to explain', usual.S.box('fblvLane').value === 'air'
      && usual.S.box('fblvAccount').value === 'Ridhi FBA' && !/It opened on/.test(usual.note), usual.note);
    const sea = await opened({ need: { SP: [0, 5, 0], CPC: [0, 0, 2] } });
    ok('only Sea has pieces: it opens on Sea, fills its pieces and says so', sea.S.box('fblvLane').value === 'sea' && sea.S.box('fblvQty0').value === '5'
      && /It opened on Sea for Ridhi FBA/.test(sea.note), sea.note);
    const cpc = await opened({ need: { SP: [0, 0, 0], CPC: [0, 0, 2] } });
    ok('only the other account has pieces: it opens on that account and its lane, and says so', cpc.S.box('fblvAccount').value === 'CPC FBA'
      && cpc.S.box('fblvLane').value === 'awd' && cpc.S.box('fblvQty0').value === '2' && /AWD for CPC FBA/.test(cpc.note), cpc.note);
    const none = await opened({ need: { SP: [0, 0, 0], CPC: [0, 0, 0] } });
    ok('no lane has pieces: Air for Ridhi as before', none.S.box('fblvLane').value === 'air' && none.S.box('fblvAccount').value === 'Ridhi FBA' && !/It opened on/.test(none.note));
    const pick = (caps, fn = 'fblvStartLane(["X", "Y"], "Ridhi FBA", null)') => {
      const S = screen();
      S.ctx.fblvCap = (sku, account, lane) => (account === 'Ridhi FBA' || caps.both ? caps[sku][lane] : 0);
      return S.run(fn);
    };
    ok('SKUs that agree on their first lane open on it, whatever a later lane holds',
      pick({ X: { air: 0, sea: 2, awd: 9 }, Y: { air: 0, sea: 3, awd: 0 } }) === 'sea');
    ok('SKUs that disagree: the lane with most pieces', pick({ X: { air: 1, sea: 0, awd: 0 }, Y: { air: 0, sea: 9, awd: 0 } }) === 'sea');
    ok('a tie goes to the earlier lane', pick({ X: { air: 4, sea: 0, awd: 0 }, Y: { air: 0, sea: 0, awd: 4 } }) === 'air');
    ok('a SKU with nothing does not hold the others back', pick({ X: { air: 0, sea: 0, awd: 0 }, Y: { air: 0, sea: 0, awd: 3 } }) === 'awd');
    ok('both accounts have pieces: the first account', pick({ both: true, X: { air: 1, sea: 1, awd: 1 } }, 'fblvStart(["X"], null).account') === 'Ridhi FBA');
  }
  console.log('== the panel ==');
  {
    const off = panel({ switch: '0', lists: { L: list('packed') } });
    ok('switch off: nothing', off.html === '' && !off.pack);
    const B = screen({ lists: { L: list("open") } }); B.ctx.FGI.busy = true; B.ctx.fblvRender();
    ok("still reading: no panel yet", B.box("fbaLists").innerHTML === "");
    const open = panel({ lists: { L: list('open') } });
    ok('open: pack and cancel', actions(open.html) === 'pack,cancel' && open.pack, actions(open.html));
    ok('packed: pack, ship, cancel', actions(panel({ lists: { L: list('packed') } }).html) === 'pack,ship,cancel');
    ok("somebody else's list cannot be cancelled", actions(panel({ email: 'bee@test', lists: { L: list('open') } }).html) === 'pack');
    ok('an admin can', actions(panel({ admin: true, email: 'boss@test', lists: { L: list('open') } }).html) === 'pack,cancel');
    ok('being shipped now: no buttons', actions(panel({ lists: { L: list('shipping', { claimAt: iso(Date.now()) }) } }).html) === '');
    ok('an unfinished shipment can be done again', /ship/.test(actions(panel({ lists: { L: list('shipping', { claimAt: iso(Date.now() - 6 * 60000) }) } }).html)));
    ok('recently shipped: undo', actions(panel({ done: { L: shippedList() } }).html) === 'undo');
    ok('old or cancelled ones are left out', actions(panel({ done: { L: shippedList({ shippedAt: iso(NOW - 31 * 864e5) }), C: list('cancelled') } }).html) === '');
    const T = panel({ tabs: ['fgi'], lists: { L: list('packed') }, done: { D: shippedList() } });
    ok('without the FBA tab: no buttons', actions(T.html) === '' && !T.pack);
    const X = panel({ lists: { L: list('open', { lines: { A: { sku: '<img src=x>', qty: 1, packed: 0 } } }) } });
    ok('text is escaped', !/<img/.test(X.html) && /&lt;img/.test(X.html));
  }
  {
    const N = panel({ repl: false, lists: { L: list('packed') } });
    ok('cannot save packing lists: no Pack, and told what to ask for', actions(N.html) === 'ship,cancel' && !N.pack && /ask an admin to give you the Packing List tab/.test(N.html), N.html);
    const E = screen({ repl: false }); E.ctx.ME.fgiEntry = true;
    ok('a stock-entry right can pack', E.run('packFbaMayPack()') === true);
    ok('nothing said to those who can', !/ask an admin to give/.test(panel({ lists: { L: list('open') } }).html));
  }
  console.log('== pack ==');
  {
    const S = screen({ lists: { L: list('open') } });
    await S.ctx.fblvPackPress();
    ok('one list: straight into it', JSON.stringify(S.calls) === '[["pack","L"]]');
    const T = screen({ lists: { L: list('open'), M: list('open') } });
    await T.ctx.fblvPackPress();
    ok('several: asked which', T.calls.length === 0 && /Press Pack/.test(T.box('fbaMsg').textContent));
    S.ctx.pkvOpenFbaList = async () => { throw new Error('no camera'); };
    await S.ctx.fblvPack('L');
    ok('a failure is said', /no camera/.test(S.box('fbaMsg').textContent) && S.box('fbaMsg').className === 'err');
  }
  console.log('== ship, cancel, undo ==');
  {
    const S = screen({ lists: { L: list('packed') } });
    await S.ctx.fblvShipOpen('L');
    const d = S.dialogs[0];
    ok('the packed pieces are shown, not typed, and sending fewer is explained', /3 shipping \(4 on the list\)/.test(d.html) && !/fblvShipQty/.test(d.html)
      && /exactly the packed pieces/.test(d.note) && /take the pieces out of the boxes/.test(d.note) && /freed/.test(d.note) && !/ask an admin/.test(d.note), d.html);
    S.box('fblvShipment').value = 'FBA1'; S.box('fblvDate').value = '2026-11-28';
    ok('shipment, date and the shown packing are sent', await d.onSave() === '' && JSON.stringify(S.calls[0]) === '["fblShip","L",{"shipment":"FBA1","date":"2026-11-28","packed":{"A":3}}]', JSON.stringify(S.calls[0]));
    ok('shipped: its packing list is marked Completed', JSON.stringify(S.calls.filter(c => c[0] === 'mark')) === '[["mark","L","done"]]', JSON.stringify(S.calls));
    const X = screen({ lists: { L: list('packed') }, says: 'Not shipped — short.' }); await X.ctx.fblvShipOpen('L');
    X.box('fblvShipment').value = 'FBA1';
    ok('a refused shipment leaves its packing list alone, and stays on the form', await X.dialogs[0].onSave() === 'Not shipped — short.' && !X.calls.some(c => c[0] === 'mark'));
    const M = screen({ lists: { L: list('packed') }, notMarked: 'The packing list was not marked Completed (offline) — change its Status on the Packing List tab.' });
    await M.ctx.fblvShipOpen('L'); M.box('fblvShipment').value = 'FBA1';
    ok('shipped but not marked: the form closes and the screen says what to do', await M.dialogs[0].onSave() === '' && /not marked Completed/.test(M.box('fbaMsg').textContent), M.box('fbaMsg').textContent);
    const P = screen({ repl: false, lists: { L: list('packed') } }); await P.ctx.fblvShipOpen('L');
    ok('who cannot pack is told what to ask for', /ask an admin to give you the Packing List tab/.test(P.dialogs[0].note));
    const R = screen(); await R.run('fblvUndoAsk("GONE")');
    ok('undo of a removed record says to use Return', R.dialogs.length === 0 && /use Return/.test(R.box('fbaMsg').textContent));
    const O = screen({ lists: { L: list('open') } }); await O.ctx.fblvShipOpen('L');
    ok('an unpacked list has no ship form', O.dialogs.length === 0);
    const W = screen({ says: 'Shipped. 2 released piece(s) were NOT given back.' });
    ok('shipped with a warning: form closes, warning shown', W.ctx.fblvAfter(await W.ctx.fblShip(), 'Shipped.', 'ok') === '' && /NOT given back/.test(W.box('fbaMsg').textContent));
    ok('a refusal stays on the form', W.ctx.fblvAfter('Not shipped â€” short.', 'Shipped.', 'ok') === 'Not shipped â€” short.');
    const C = screen({ lists: { L: list('open') } }); await C.run('fblvCancelAsk("L")');
    ok('cancel asks first', C.calls.length === 0 && C.dialogs.length === 1);
    await C.dialogs[0].onSave();
    ok('then cancels', C.calls[0][0] === 'fblCancel' && C.calls[0][1] === 'L');
    const U = screen({ done: { L: shippedList() } }); await U.run('fblvUndoAsk("L")');
    ok('undo asks first', U.calls.length === 0 && U.dialogs.length === 1);
    await U.dialogs[0].onSave();
    ok('then undoes', U.calls[0][0] === 'fblUndoShip' && U.calls[0][1] === 'L');
    ok('undone: its packing list is In progress again', JSON.stringify(U.calls.filter(c => c[0] === 'mark')) === '[["mark","L","progress"]]', JSON.stringify(U.calls));
    const V = screen({ done: { L: shippedList() }, says: 'This FBA list is not shipped — press Refresh.' }); await V.run('fblvUndoAsk("L")');
    ok('a refused undo leaves its packing list alone', await V.dialogs[0].onSave() === 'This FBA list is not shipped — press Refresh.' && !V.calls.some(c => c[0] === 'mark'));
  }
  console.log('== a row a list shipped ==');
  {
    const rows = [sent('F', 3, { fbaListId: 'L', fbaShippedAt: iso(NOW), fbaShipment: 'FBA9' })];
    const undo = async sw => {
      const S = screen({ switch: sw, rows, done: { L: shippedList() } });
      Object.assign(S.ctx, { fgaReread: async () => '', fbaFresh: async () => [{ id: 'F', row: rows[0] }] });
      S.run(whole('inventory/fba-ship-excel.js', 'fbaUndo'));
      return { S, said: await S.ctx.fbaUndo('F') };
    };
    for (const sw of ['1', '0']) {
      const got = await undo(sw);
      ok(`switch ${sw}: goes to the list's Undo ship, nothing written`, got.said === '' && got.S.dialogs.length === 1
        && got.S.dialogs[0].title === 'Undo ship' && got.S.writes.length === 0, got.said);
    }
  }
  console.log('== Return of a shipment whose record is removed ==');
  for (const [name, done, expected] of [['removed', {}, true], ['still there', { L: shippedList() }, false]]) {
    const S = screen({ done });
    S.run(whole('inventory/fba-ship-excel.js', 'fbaListRecordRemoved'));
    ok('record ' + name, await S.ctx.fbaListRecordRemoved({ fbaListId: 'L' }) === expected && await S.ctx.fbaListRecordRemoved({}) === false);
  }
  console.log('== wiring ==');
  {
    const has = (f, text) => appFile(f).includes(text);
    ok('scanners hidden when lists are on', has('inventory/finished-goods.js', "const scanners = fgiCanEntry() && !(typeof fblOn === 'function' && fblOn());")
      && has('inventory/finished-goods.js', "$('fgPack').classList.toggle('hide', !scanners)") && has('inventory/finished-goods.js', "$('fgScan').classList.toggle('hide', !scanners)"));
    ok('the stock list ticks for the FBA team', has('inventory/finished-goods.js', "const canTick = canEd || (typeof fblOn === 'function' && fblOn() && fbaCan());")
      && has('inventory/finished-goods.js', "(canTick ? `<td><input type=\"checkbox\" data-fgpick"));
    ok('a shipped row has Undo ship, or Return once its list record is removed', has('inventory/fba-dispatch.js', "fblRecordGone(r)")
      && has('inventory/fba-dispatch.js', "? btn('data-fba-ret', id, 'Return', true) : btn('data-fba-undo', id, 'Undo ship')"));
    const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
    ok('the buttons and panel are on the page', ['fgFbaList', 'fbaPackBtn', 'fbaLists', 'fgScan', 'fgPack'].every(id => html.includes(`id="${id}"`)));
  }

  const { pass, fail } = counts();
  console.log(`\n${pass} passed, ${fail} failed`);
  if (!fail && !process.env.FGA_MUT_FILE) teeth();
  process.exit(process.exitCode || (fail ? 1 : 0));
})().catch(e => { console.log('suite stopped: ' + (e.stack || e)); process.exit(1); });

/** Each broken copy of the screen code must make this suite fail. */
function teeth() {
  const { spawnSync } = require('child_process'), os = require('os');
  const view = 'inventory/fba-lists-view.js';
  const broken = [
    [view, 'const fblvMayList = () => fblOn() && fbaCan();', 'const fblvMayList = () => true;'],
    [view, 'Math.min(unlisted, allowed)', 'allowed'],
    [view, '+ fgiReleased(sku);', ';'],
    [view, 'onSave: () => fblvMakeSave(id, skus),', "onSave: () => fblvMakeSave(fgiNewId('FBL'), skus),"],
    [view, ".filter(l => l.qty !== '' && Number(l.qty) !== 0)", ''],
    [view, 'lines.forEach(l => { packed[l.sku] = l.packed; });', ''],
    [view, "fblvPackable(list) && packFbaMayPack() ?", 'fblvPackable(list) ?'],
    [view, "return noRight ? ", 'return false ? '],
    [view, "+ (packFbaMayPack() ? '' : ' ' + PACK_NO_RIGHT);", ';'],
    [view, "const fblvUndoAsk = id => fblvConfirm(id, { title: 'Undo ship', gone: FBL_RECORD_GONE,", "const fblvUndoAsk = id => fblvConfirm(id, { title: 'Undo ship',"],
    ['inventory/fba-ship-excel.js', 'return !open && !done;', 'return true;'],
    [view, 'if (said && !said.startsWith(doneStart)) return said;', 'if (said) return said;'],
    [view, "await fblvPackingFollows(said, 'Shipped.', id, 'done')", 'said'],
    [view, "await fblvPackingFollows(await fblUndoShip(id), 'Undone.', id, 'progress')", 'await fblUndoShip(id)'],
    [view, 'const notMarked = await packFbaMarkStatus(id, status);', "const notMarked = '';"],
    [view, "return notMarked ? (said || doneStart) + ' ' + notMarked : said;", 'return said;'],
    [view, '<b style="font-family:ui-monospace,monospace">${esc(l.sku)}</b>', '<b>${l.sku}</b>'],
    [view, 'if (!fbaCan()) return \'\';', ''],
    [view, ', fgaNewDevWhy(sku)].filter', '].filter'],
    [view, 'FBL_LANES.find(lane => cap(sku, lane) > 0)', 'FBL_LANES.find(lane => cap(sku, lane) >= 0)'],
    [view, 'if (firsts.size === 1) return [...firsts][0];', ''],
    [view, '(total(lane) > total(best) ? lane : best)', '(total(lane) < total(best) ? lane : best)'],
    [view, '(total(lane) > total(best) ? lane : best)', '(total(lane) >= total(best) ? lane : best)'],
    [view, 'withRoom.length === 1 ? withRoom[0] : accounts[0]', 'accounts[0]'],
    [view, "$('fblvLane').value = start.lane;", "$('fblvLane').value = FBL_LANES[0];"],
    [view, "$('fblvAccount').value = start.account;", "$('fblvAccount').value = Object.keys(FGA_STORE_OF)[0];"],
    [view, "Put 0 to leave a SKU off.' + fblvStartNote(start),", "Put 0 to leave a SKU off.',"],
    [view, "if (start.account === Object.keys(FGA_STORE_OF)[0] && start.lane === FBL_LANES[0]) return '';", ''],
    ['inventory/fba-dispatch.js', "? btn('data-fba-ret', id, 'Return', true) : btn(", "? '' : btn("],
    ['inventory/fba-ship-excel.js', 'await fblvUndoAsk(row.fbaListId);', ''],
  ];
  const tmp = path.join(os.tmpdir(), `fblv-broken-${process.pid}.js`);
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
