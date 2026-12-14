/* ISSUING FROM THE INDIA STORE: two PCs, typed numbers, and the pieces an order still holds (fg-issue-guard.js and the saves that use it).
 *   node tests/issue-guard-test.js     (teeth/teeth-issue-guard.js breaks the code on purpose; the suite must fail each time)
 * Runs the app's own save functions inside the made-up India store of tests/india-store-harness.js. Cases are made up. */
const { vm, appFile, same, whole, NOW, iso, row, ordLine, store, WAYS, counts, check: ok } = require('./india-store-harness');

const lost = /Another PC issued the same pieces first\. Nothing was issued\./;
const OTHER_PC = row('X', 'ISSUE', 5, { issuedFor: 'other PC' });   // what a second PC wrote in between
const NO_FBA_NEED = { SP: [0, 0, 0], CPC: [0, 0, 0] };

/** The guard alone, with the outside calls faked. */
function guardWorld() {
  const warns = [], calls = [], ctx = { console: { warn: (...a) => warns.push(a.join(' ')) }, fgiRowId: r => r._id, ptPatch: async u => { calls.push(u); } };
  vm.createContext(ctx);
  vm.runInContext(appFile('inventory/fg-issue-guard.js'), ctx);
  return { ctx, warns, calls };
}
/** Two PCs, one shelf: each write adds to the ledger; "over-taken" = the others' rows leave fewer pieces than this issue takes. */
function shelf(pieces) {
  const ledger = [{ _id: 'OPEN', qty: pieces, in: true }], log = [];
  const outside = { on: () => true, readLedger: async () => ledger.slice(),
    overTaken: (rec, without) => without.reduce((n, r) => n + (r.in ? r.qty : -r.qty), 0) < rec.qty };
  const issue = id => { const rec = { _id: id, sku: 'A', qty: pieces };
    return { rec, saves: { write: async () => { ledger.push(rec); log.push('write ' + id); }, undo: async () => { ledger.splice(ledger.indexOf(rec), 1); log.push('undo ' + id); } } }; };
  return { ledger, log, outside, issue };
}

(async () => {
  console.log('== two PCs issue the same pieces ==');
  {
    const g = guardWorld(), s = shelf(5), a = s.issue('ISS-A'), b = s.issue('ISS-B');
    await a.saves.write();                                   // PC A has written; PC B checked the shelf before that, and writes too
    const b1 = await g.ctx.fgigIssue(b.rec, b.saves, s.outside);
    ok('stock 5, two PCs issue 5: the one that wrote second is told, SKU named', lost.test(b1) && /^A: /.test(b1), b1);
    ok('only its own row is taken away', same(s.ledger.map(r => r._id), ['OPEN', 'ISS-A']) && s.log.includes('undo ISS-B') && !s.log.includes('undo ISS-A'), JSON.stringify(s.log));
    const a1 = await g.ctx.fgigIssue(a.rec, { write: async () => {}, undo: a.saves.undo }, s.outside);
    ok('the first PC, checking after, finds the shelf as it was: its issue stands', a1 === '' && s.ledger.some(r => r._id === 'ISS-A'), a1);
  }
  {
    const g = guardWorld(), s = shelf(5), a = s.issue('ISS-A'), b = s.issue('ISS-B');
    await a.saves.write(); await b.saves.write();            // both wrote before either looked
    const [ra, rb] = [await g.ctx.fgigIssue(a.rec, { write: async () => {}, undo: a.saves.undo }, s.outside), await g.ctx.fgigIssue(b.rec, { write: async () => {}, undo: b.saves.undo }, s.outside)];
    ok('both wrote before either looked: pieces are never oversold, and whoever was told may press save again', s.ledger.length <= 2 && [ra, rb].some(r => lost.test(r)), JSON.stringify([ra, rb, s.ledger]));
  }
  {
    const g = guardWorld(), s = shelf(5), a = s.issue('ISS-A');
    ok('alone on the shelf: the issue stands', await g.ctx.fgigIssue(a.rec, a.saves, s.outside) === '' && s.ledger.length === 2);
    const b = s.issue('ISS-B'), said = await g.ctx.fgigIssue(b.rec, b.saves, s.outside);
    await a.saves.undo();                                    // the first issue is taken back; the second person presses save again
    const again = await g.ctx.fgigIssue(b.rec, b.saves, s.outside);
    ok('told once, pressing save again with the same row id: issued, and only one row of it exists', lost.test(said) && again === '' && s.ledger.filter(r => r._id === 'ISS-B').length === 1, JSON.stringify([said, again, s.ledger]));
  }
  {
    const g = guardWorld(), s = shelf(5), a = s.issue('ISS-A');
    const said = await g.ctx.fgigIssue(a.rec, a.saves, Object.assign({}, s.outside, { on: () => false, overTaken: () => true }));
    ok('switch off: written as it always was, nothing checked', said === '' && s.ledger.length === 2);
  }
  {
    const g = guardWorld(), s = shelf(5), a = s.issue('ISS-A');
    const said = await g.ctx.fgigIssue(a.rec, a.saves, Object.assign({}, s.outside, { readLedger: async () => { throw new Error('offline'); } }));
    ok('the check cannot read the ledger: the issue stands, with a console line saying why', said === '' && s.ledger.length === 2 && g.warns.some(w => /ISS|A/.test(w) && /offline/.test(w)), JSON.stringify(g.warns));
  }
  {
    const g = guardWorld(), s = shelf(5);
    await s.issue('ISS-A').saves.write();
    const b = s.issue('ISS-B'), said = await g.ctx.fgigIssue(b.rec, Object.assign({}, b.saves, { undo: async () => { throw new Error('refused'); } }), s.outside);
    ok('the row cannot be taken away again: says so and names the issue for an admin', /could not be taken away again/.test(said) && /ISS-B/.test(said) && /refused/.test(said), said);
  }
  {
    const g = guardWorld(), s = shelf(5), checked = [];
    const said = await g.ctx.fgigIssue({ _id: 'ISS-A', sku: 'A', qty: 1 }, { write: async () => { throw new Error('offline'); }, undo: async () => {} },
      Object.assign({}, s.outside, { readLedger: async () => { checked.push(1); return []; } })).catch(e => e.message);
    ok('a write that fails is the caller\'s to report: nothing is checked, nothing undone', said === 'offline' && !checked.length);
  }
  {
    const g = guardWorld(), s = shelf(5), a = s.issue('ISS-A'), b = Object.assign(s.issue('ISS-B').rec, { sku: 'B', qty: 9 }), writes = [];
    await a.saves.write();
    const said = await g.ctx.fgigIssueAll([b, { _id: 'ISS-A2', sku: 'A', qty: 5 }], { write: async () => { writes.push('batch'); }, undo: async () => { writes.push('undo batch'); } },
      Object.assign({}, s.outside, { overTaken: rec => rec.sku === 'A' }));
    ok('a scanned batch: if any SKU lost its pieces, none of the batch stands, and the SKU is named', lost.test(said) && /^A: /.test(said) && same(writes, ['batch', 'undo batch']), JSON.stringify([said, writes]));
  }
  {
    const g = guardWorld(), s = shelf(5), seen = [];
    await g.ctx.fgigIssue({ _id: 'ISS-A', sku: 'A', qty: 2 }, { write: async () => {}, undo: async () => {}, before: rows => { seen.push(rows.length); return ['custom']; } },
      Object.assign({}, s.outside, { overTaken: (rec, without) => { seen.push(without[0]); return false; } }));
    ok('an issue that adds pieces to a row already there says what the ledger was without them', same(seen, [1, 'custom']), JSON.stringify(seen));
  }

  console.log('== the real check: stock and the bucket the pieces came from ==');
  {
    const S = store({ lineHold: true, rows: [row('O', 'OPENING', 5)], lines: [], web: 0, need: NO_FBA_NEED });
    const over = (rec, ledger) => { S.ctx.ledger = ledger; S.ctx.rec = rec; return S.run('fgigOverTaken(rec, ledger)'); };
    const mine = { _id: 'ISS-1', txnType: 'ISSUE', sku: 'A', qty: 5 };
    ok('the others leave enough: not over-taken', over(mine, [row('O', 'OPENING', 5)]) === false);
    ok('another PC took them first: over-taken', over(mine, [row('O', 'OPENING', 5), OTHER_PC]) === true);
    const shown = S.ctx.FGI.rows;
    over(mine, []);
    ok('the screen\'s own ledger is put back after the check', S.ctx.FGI.rows === shown);
  }
  {
    const S = store({ lineHold: true, rows: [row('O', 'OPENING', 20)] });   // 20 in stock; Excess is 5 (order 4 + website 2 Custom, FBA asks 9)
    S.ctx.mine = { _id: 'ISS-1', txnType: 'ISSUE', sku: 'A', qty: 5, issuedFor: 'sample' };
    S.ctx.ledger = [row('O', 'OPENING', 20)];
    ok('stock is plenty, and the Excess is there: fine', S.run('fgigOverTaken(mine, ledger)') === false);
    S.ctx.ledger = [row('O', 'OPENING', 20), row('X', 'ISSUE', 5, { issuedFor: 'other PC' })];
    ok('stock is plenty but another PC took the Excess: over-taken', S.run('fgigOverTaken(mine, ledger)') === true);
  }

  {
    const S = store({ lineHold: true, ls: '0', rows: [row('O', 'OPENING', 5)] });   // stock shares off: the stock itself is all there is to check
    S.ctx.mine = { _id: 'ISS-1', txnType: 'ISSUE', sku: 'A', qty: 5 };
    S.ctx.ledger = [row('O', 'OPENING', 5)];
    ok('shares off, the others leave enough: fine', S.run('fgigOverTaken(mine, ledger)') === false);
    S.ctx.ledger = [row('O', 'OPENING', 5), OTHER_PC];
    ok('shares off, another PC took the pieces: over-taken', S.run('fgigOverTaken(mine, ledger)') === true);
  }

  console.log('== every way out of the store, with another PC in between ==');
  const issueWays = Object.entries(WAYS).filter(([name, w]) => w.types.includes('ISSUE') && !/Excel|packing/.test(name));
  const stock = [row('O', 'OPENING', 5)], taken = stock.concat(OTHER_PC);
  const shelfFor = way => ({ rows: stock, lines: way.order ? [ordLine(way.order, 5)] : [], web: 0, need: NO_FBA_NEED, alloc: way.order ? [{ orderNo: way.order, qty: 5 }] : undefined });
  const idsOf = S => S.writes.concat(S.patches).flatMap(w => Object.entries(w).filter(([k, v]) => /^pt_fgiLedger\/[^/]+$/.test(k) && v !== null).map(([k]) => k));
  const goneIds = S => S.patches.flatMap(w => Object.entries(w).filter(([k, v]) => /^pt_fgiLedger\/[^/]+$/.test(k) && v === null).map(([k]) => k));
  for (const [name, way] of issueWays) {
    const busy = await way.go(Object.assign(shelfFor(way), { lineHold: true, later: taken }), 5, 'ISSUE');
    ok(`${name}: another PC took the pieces first: told so, its row taken away`, lost.test(busy.said) && goneIds(busy.S).length === 1 && idsOf(busy.S).includes(goneIds(busy.S)[0]), busy.said);
    const alone = await way.go(Object.assign(shelfFor(way), { lineHold: true, later: stock }), 5, 'ISSUE');
    ok(`${name}: nobody else: issued, nothing taken away`, alone.said === '' && goneIds(alone.S).length === 0 && idsOf(alone.S).length >= 1, alone.said);
    const off = await way.go(Object.assign(shelfFor(way), { later: taken }), 5, 'ISSUE');
    ok(`${name}: switch off: as it always was`, off.said === '' && goneIds(off.S).length === 0, off.said);
  }

  console.log('== whole pieces only ==');
  {
    const S = store({});
    const pieces = typed => S.run(`fgigPieces(${JSON.stringify(typed)})`);
    ok('3 and " 12 " are whole numbers', pieces('3') === 3 && pieces(' 12 ') === 12 && pieces(7) === 7);
    ok('2.5, 3abc, -1, 1e3, blank and nothing are not', [pieces('2.5'), pieces('3abc'), pieces('-1'), pieces('1e3'), pieces(''), pieces(null)].every(n => n === 0));
    const entry = async qty => {
      const E = store({ rows: [row('O', 'OPENING', 20)] });
      E.ctx.FGI_KINDS = { ISSUE: { dir: -1 }, FBA: { dir: -1 }, RECEIVE: { dir: 1 } };
      E.run(whole('inventory/fg-other-movements.js', 'fgiOutCheck') + whole('inventory/fg-other-movements.js', 'fgiEntrySave'));
      Object.entries({ fgmType: 'ISSUE', fgmSku: 'A', fgmQty: qty, fgmWho: 'x' }).forEach(([k, v]) => { E.box(k).value = v; });
      return { E, said: await E.ctx.fgiEntrySave() };
    };
    const half = await entry('2.5'), junk = await entry('3abc'), good = await entry('3');
    ok('Stock entry: 2.5 pieces is refused, nothing written', /whole number/.test(half.said) && !half.E.writes.length, half.said);
    ok('Stock entry: 3abc is refused too, not read as 3', /whole number/.test(junk.said) && !junk.E.writes.length, junk.said);
    ok('Stock entry: 3 is issued as 3', good.said === '' && Object.values(good.E.writes[0])[0].qty === 3, good.said);
  }

  console.log('== "Not for an order" only when it is picked (Stock entry) ==');
  {
    const entry = async (order, why) => {
      const E = store({ rows: [row('O', 'OPENING', 20)] });
      E.ctx.FGI_KINDS = { ISSUE: { dir: -1 }, FBA: { dir: -1 }, RECEIVE: { dir: 1 } };
      E.run(whole('inventory/fg-other-movements.js', 'fgiOutCheck') + whole('inventory/fg-other-movements.js', 'fgiEntrySave'));
      E.run(whole('orders/vendor-holdings.js', 'fgiOutOrderCheck'));   // the app's own check, not the harness's stand-in
      E.ctx.fgiOutAlloc = () => ({ orders: [{ orderNo: 'B2B-1', qty: 2 }], loose: 0 });
      Object.entries({ fgmType: 'ISSUE', fgmSku: 'A', fgmQty: '2', fgmWho: 'x', fgmOutOrd: order, fgmOutWhy: why }).forEach(([k, v]) => { E.box(k).value = v; });
      const said = await E.ctx.fgiEntrySave();
      return { said, rec: (E.writes.map(w => Object.values(w)[0])[0]) || {} };
    };
    const left = await entry('', 'sample');
    ok('picked "Not for an order", typed "sample", switched back to Auto: it is an order issue, the leftover text is not kept', left.said === '' && !left.rec.noOrderWhy && !!left.rec.orders, JSON.stringify(left));
    const none = await entry('__none', 'sample');
    ok('"Not for an order" picked: the why is kept and no order is named', none.said === '' && none.rec.noOrderWhy === 'sample' && !none.rec.orders, JSON.stringify(none));
    const bare = await entry('__none', '');
    ok('"Not for an order" with no why is still refused', /why these pieces are not for an order/.test(bare.said), bare.said);
  }

  console.log('== a website order with no production number (Custom box) ==');
  {
    const S = store({});
    const claims = [{ orderNo: '', ref: '#1001', sku: 'A', sets: 2, perSet: 1, on: '2026-12-01' }];
    const left = ledger => S.run(`shpHoldLeft(${JSON.stringify(claims)}, ${JSON.stringify(ledger)})`).map(n => n.pieces);
    const web = qty => ({ txnType: 'ISSUE', sku: 'A', qty, shpOrderNo: '#1001' });
    ok('nothing issued: it holds its 2', same(left([]), [2]));
    ok('issued from the Custom box under its Shopify name: those pieces are no longer held', same(left([web(2)]), []) && same(left([web(1)]), [1]));
    ok('pieces issued to some other order do not count', same(left([Object.assign(web(2), { shpOrderNo: '#1002' })]), [2]));
    const numbered = [{ orderNo: 'SHP-5', ref: '#1001', sku: 'A', sets: 2, perSet: 1 }];
    const both = ledger => S.run(`shpHoldLeft(${JSON.stringify(numbered)}, ${JSON.stringify(ledger)})`).map(n => n.pieces);
    ok('an order with a production number is still found by that number', same(both([Object.assign(web(1), { shpOrderNo: 'SHP-5' })]), [1]) && same(both([]), [2]));
  }

  console.log('== pieces stay held for a website order only until they are issued ==');
  {
    const noted = NOW - 3600000, after = iso(NOW - 600000), before = iso(NOW - 2 * 3600000);
    const world = rows => {
      const S = store({ rows: [row('O', 'OPENING', 20)].concat(rows), lines: [], web: 3, holdAt: noted, need: { SP: [0, 0, 0], CPC: [0, 0, 0] } });
      S.ctx.FGI.set._shopHold.SP.orders = { A: { a: { no: 'SHP-9', pcs: 3 } } };
      return S;
    };
    const issue = (qty, at, no) => row('W', 'ISSUE', qty, { shpOrderNo: no || 'SHP-9', createdAt: at });
    ok('before anything is issued: the 3 are held for Custom', world([]).shares().custom === 3);
    ok('2 issued to that order after the figure was noted: only 1 is still held', world([issue(2, after)]).shares().custom === 1);
    ok('all 3 issued: nothing is held, the stock goes back to Excess', (s => s.custom === 0 && s.excess === 17)(world([issue(3, after)]).shares()));
    ok('issued before the figure was noted: already in it, not taken off twice', world([issue(2, before)]).shares().custom === 3);
    ok('issued to another order: the held pieces stay', world([issue(2, after, 'SHP-77')]).shares().custom === 3);
  }

  console.log('== a scan that fails must not stop the scans after it ==');
  {
    const world = () => {
      const S = store({ rows: [row('O', 'OPENING', 20)] }), ran = [];
      let n = 0;
      Object.assign(S.ctx, { FGS: { q: undefined, last: '', rows: new Map([['A', { sku: 'A', qty: 3 }]]) }, fgiScanRender: () => { ran.push('render'); }, fgiNewId: p => p + '-' + (++n) });
      S.run(['fgiScanQueue', 'fgiScanFailed'].map(f => whole('inventory/fg-scanning.js', f)).join(''));
      return { S, ran };
    };
    const { S, ran } = world(), did = [];
    S.ctx.job = async () => { throw new Error('offline'); };
    S.ctx.next = async () => { did.push('next'); };
    S.run('fgiScanQueue(job)'); S.run('fgiScanQueue(next)');
    await S.ctx.FGS.q;
    ok('the first job failed, the second still ran', same(did, ['next']));
    ok('the failure is said on the dialog, with why, and in the console', /not entered/.test(S.ctx.FGS.last) && /offline/.test(S.ctx.FGS.last) && S.warns.some(w => /offline/.test(w)), S.ctx.FGS.last);
    ok('the list is drawn again after each', ran.length === 2);
    ok('the queue is never left rejected', await S.ctx.FGS.q === undefined);
  }
  {
    const scan = async ({ landsButFails }) => {
      const S = store({ rows: [row('O', 'OPENING', 20)] }), ids = [];
      let n = 0, failed = false;
      Object.assign(S.ctx, { FGS: { rows: new Map([['A', { sku: 'A', qty: 3 }]]) }, fgiScanAuto: () => false, fgiScanHead: () => ({ t: 'ISSUE', k: { dir: -1 }, err: '', date: '04/12/2026', who: 'x', hand: '', orderNo: '', orderSource: '', extFrom: '' }),
        fgiNewId: p => p + '-' + (++n), fgiOutAlloc: () => ({ orders: [], loose: 3 }),
        ptPatch: async u => { ids.push(Object.keys(u)[0]); if (!failed) { failed = true; throw new Error('no answer'); } } });
      S.run(['fgiScanFlush', 'fgiScanAdopt', 'fgiScanIssueMore'].map(f => whole('inventory/fg-scanning.js', f)).join(''));
      const first = await S.ctx.fgiScanFlush('A').catch(e => 'threw ' + e.message);
      const second = await S.ctx.fgiScanFlush('A');
      return { first, second, ids, S };
    };
    const r = await scan({});
    ok('a write that threw: the next try goes through', r.first === 'threw no answer' && r.second === '', JSON.stringify(r.first));
    ok('…and writes the same row id again, so a write that did land is overwritten, not doubled', r.ids.length === 2 && r.ids[0] === r.ids[1], JSON.stringify(r.ids));
  }
  {
    /* the first write landed (the other PCs and this screen can see the row) but its answer was lost */
    const S = store({ rows: [row('O', 'OPENING', 20), row('ISS-1', 'ISSUE', 3, { scanned: true })] });
    const rowOfBatch = { sku: 'A', qty: 3, draftId: 'ISS-1' };
    Object.assign(S.ctx, { FGS: { rows: new Map([['A', rowOfBatch]]) }, fgiScanAuto: () => false, fgiScanHead: () => ({ t: 'ISSUE', k: { dir: -1 }, err: '', date: '04/12/2026', who: 'x', hand: '', orderNo: '', orderSource: '', extFrom: '' }) });
    S.run(['fgiScanFlush', 'fgiScanAdopt', 'fgiScanIssueMore'].map(f => whole('inventory/fg-scanning.js', f)).join(''));
    const said = await S.ctx.fgiScanFlush('A');
    ok('the row that landed is taken as this batch\'s own: Save all does not write the same pieces again', said === '' && !S.writes.length && !S.patches.length && rowOfBatch.id === 'ISS-1' && rowOfBatch.saved === 3, JSON.stringify([said, S.patches]));
  }

  {
    /* more scans added to this batch's own issue row: 2 of 5 pieces are already in it, 3 are added; `later` is the ledger as the write left it */
    const added = async otherTakes => {
      const first = row('ISS-1', 'ISSUE', 2, { scanned: true }), ledger = [row('O', 'OPENING', 5), first];
      const later = [row('O', 'OPENING', 5), Object.assign({}, first, { qty: 5 })].concat(otherTakes ? [row('X', 'ISSUE', 3)] : []);
      const S = store({ lineHold: true, rows: ledger, later, lines: [], web: 0, need: NO_FBA_NEED });
      Object.assign(S.ctx, { FGS: { rows: new Map([['A', { sku: 'A', qty: 5, saved: 2, id: 'ISS-1' }]]) }, fgiScanAuto: () => false,
        fgiScanHead: () => ({ t: 'ISSUE', k: { dir: -1 }, err: '', date: '04/12/2026', who: 'x', hand: '', orderNo: '', orderSource: '', extFrom: '' }) });
      S.run(['fgiScanFlush', 'fgiScanAdopt', 'fgiScanIssueMore'].map(f => whole('inventory/fg-scanning.js', f)).join(''));
      return { S, said: await S.ctx.fgiScanFlush('A') };
    };
    const busy = await added(true), alone = await added(false);
    ok('pieces added to the row of this batch that another PC also took: told so, the row goes back to its 2 pieces',
      lost.test(busy.said) && same(busy.S.patches.map(p => p['pt_fgiLedger/ISS-1/qty']), [5, 2]) && busy.S.ctx.FGS.rows.get('A').saved === 2, JSON.stringify([busy.said, busy.S.patches]));
    ok('nobody else took them: the added pieces stand, and the 2 already in the row are not counted twice',
      alone.said === '' && same(alone.S.patches.map(p => p['pt_fgiLedger/ISS-1/qty']), [5]) && alone.S.ctx.FGS.rows.get('A').saved === 5, JSON.stringify([alone.said, alone.S.patches]));
  }

  console.log('== a Customer Orders line: no quantity, and two admins ==');
  {
    const none = await WAYS['Customer Orders'].go({ lineHold: true, rows: [row('O', 'OPENING', 20)] }, 0, 'ISSUE');
    ok('a line with no quantity is not issued', /no quantity/.test(none.said) && !none.S.writes.length && !none.S.patches.length, none.said);
    const fresh = await WAYS['Customer Orders'].go({ rows: [row('O', 'OPENING', 20)] }, 4, 'ISSUE');
    ok('a line with a quantity is issued, and then claimed as Fulfilled-India in the database', fresh.said === '' && fresh.S.db.c.status === 'Fulfilled-India' && /^CXO-/.test(fresh.S.db.c.fgiIssueId) && fresh.S.db.c.qty === 4, JSON.stringify(fresh.S.db.c));
    const decided = await WAYS['Customer Orders'].go({ rows: [row('O', 'OPENING', 20)], before: set => set('pt_cxOrders/c', { id: 'c', sku: 'A', qty: 4, orderNo: 'B2B-1', status: 'Fulfilled-India' }) }, 4, 'ISSUE');
    ok('another admin claimed the line between the read and the write: refused, and the issue is taken away again', /changed by someone else/.test(decided.said) && /Nothing was issued/.test(decided.said) && decided.S.patches.some(p => Object.values(p).includes(null)), decided.said);
  }

  console.log('\n' + counts().pass + ' passed, ' + counts().fail + ' failed');
  process.exit(counts().fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
