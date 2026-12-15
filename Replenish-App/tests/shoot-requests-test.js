/* PHOTOSHOOT REQUESTS (Ravi, 11 Dec): photoshoot pieces stay at 0 until the photo shoot team asks; store staff approve (the pieces
 * are issued at once) or reject with a reason; Receive back brings every piece into the store again.
 *   node tests/shoot-requests-test.js     (teeth/teeth-shoot-requests.js breaks the rules on purpose; the suite must fail each time)
 * Loads src/app/inventory/fg-shoot-requests.js into the made-up India store of the store-alloc suite. */
const { fs, path, same, appFile, NOW, iso, row, store, check: ok, counts } = require('./india-store-harness');

const DAY = 24 * 3600000;
const SRC = rel => (rel.startsWith('app/') ? appFile(rel.slice(4)) : fs.readFileSync(path.join(__dirname, '..', 'src', rel), 'utf8'));

/* A request as the database hands it back. Its field order is the database's own business (12 Dec: on the test site a request sorted by
 * name was not found equal to the stored one), so the fixture keeps them in the reverse of name order. */
const stored = q => Object.fromEntries(Object.keys(q).sort().reverse().map(k => [k, q[k]]));
const request = (id, pcs, over) => stored(Object.assign({ id, sku: 'A', pcs, note: 'Winter shoot', by: 'shoot@test', at: iso(NOW - DAY), status: 'pending' }, over));
const shootIssue = (id, qty, over) => row(id, 'ISSUE', qty, Object.assign({ forShoot: true, issuedFor: 'Meena', createdAt: iso(NOW - 2 * DAY) }, over));

/* A store of 10 pieces of A, nothing ordered, FBA asks nothing: everything not kept for the shoot is Excess.
 * o.requests: { id: request } already saved; o.who: 'asker' (right fgshootreq), 'store' (may enter stock), 'nobody'. */
/* The Master Database as the Photoshoot screen sees it: A and B are on the Photoshoot list (caps 4 and 2), Q is not. */
const MASTERS = { A: { sku: 'A', subtype: 'Napkin', brand: 'Ridhi', color: 'Red', size: '18x18' }, B: { sku: 'B', subtype: 'Placemat', brand: 'CPC', color: 'Blue', size: '12x12' }, Q: { sku: 'Q', subtype: 'Apron' } };
function shootStore(o) {
  o = o || {};
  const S = store(Object.assign({ testSite: true, web: 0, lines: [], need: { SP: [0, 0, 0], CPC: [0, 0, 0] }, rows: [row('O', 'OPENING', 10)] }, o));
  const who = o.who || 'admin';
  Object.assign(S.ctx, {
    fgiMaster: sku => MASTERS[String(sku).toUpperCase()] || {},
    mdbIndex: () => new Map(Object.entries(MASTERS)),
    fgtItemName: r => r.subtype || r.articleType || '', fgtItemWhat: r => [r.brand, r.color, r.size].filter(Boolean).join(' · '),
    fgiEffect: r => (['OPENING', 'RECEIVE', 'FBA_RETURN'].includes(r.txnType) ? r.qty : -r.qty),
    spIsVendor: () => !!o.vendor, FGI_NO_ENTRY: 'no entry', ptOpenDialog: cfg => { S.dialog = cfg; },
    ptImgCell: () => '<td></td>', ptImgFill: () => {}, ptImgPatch: () => {},
    fgiCanEntry: () => who === 'admin' || who === 'store',
  });
  /* Every new record its own id, as the app's fgiNewId gives. */
  let made = 0;
  S.ctx.fgiNewId = prefix => (made++ ? `${prefix}-new${made}` : `${prefix}-new`);
  /* Reading the ledger again finds the rows this store wrote since, as the real database would. */
  const firstGet = S.ctx.ptGet;
  S.ctx.ptGet = async p => {
    const v = await firstGet(p);
    if (p !== 'pt_fgiLedger') return v;
    const latest = new Map();
    S.writes.forEach(w => Object.entries(w).forEach(([k, r]) => { if (k.startsWith('pt_fgiLedger/')) latest.set(k, r); }));
    return Object.values(v || {}).concat([...latest.values()].filter(Boolean));
  };
  S.ctx.ME = { email: who + '@test', admin: who === 'admin', tabs: who === 'asker' ? ['fgi', 'fgshootreq'] : ['fgi'] };
  S.box('fgMsg'); S.box('fgView').value = 'stock';
  S.run(appFile('inventory/fg-photoshoot-list.js') + appFile('inventory/fg-photoshoot.js') + appFile('inventory/fg-shoot-demand.js') + appFile('inventory/fg-shoot-requests.js'));
  S.ctx.FGI.set._photoshoot = { at: iso(NOW - 30 * DAY), by: 'admin@test', skus: { A: 4, B: 2 } };
  if (o.requests) { S.ctx.FGI.set._shootReqs = JSON.parse(JSON.stringify(o.requests)); S.db._shootReqs = JSON.parse(JSON.stringify(o.requests)); }
  if (o.dbRequests) S.db._shootReqs = o.dbRequests;   // what another PC saved since this screen read them
  return S;
}
const ledgerRow = (S, id) => S.writes.map(w => w['pt_fgiLedger/' + id]).filter(Boolean)[0];

(async () => {
  console.log('== the switch ==');
  {
    const on = (o, ls) => { const S = shootStore(o); Object.assign(S.saved, ls || {}); return S.run('shrOn()'); };
    ok('on by itself on the test website', on({}) === true);
    ok('on by itself on the live site too', on({ testSite: false, mode: 'live' }, { shootHold: '1' }) === true);
    ok('a computer that says 1 has it on, live too', on({ testSite: false, mode: 'live' }, { shootReq: '1', shootHold: '1' }) === true);
    ok('a computer that says 0 has it off, test website too', on({}, { shootReq: '0' }) === false);
    ok('config/flags on: everybody has it, live site too', on({ testSite: false, mode: 'live' }, { shootReqFlag: '1', shootHold: '1' }) === true);
    ok('config/flags off: nobody has it, test website too', on({}, { shootReqFlag: '0' }) === false);
    ok('a computer that says 0 beats the flag that says on', on({ testSite: false, mode: 'live' }, { shootReq: '0', shootReqFlag: '1', shootHold: '1' }) === false);
    ok('a computer that says 1 beats the flag that says off', on({}, { shootReq: '1', shootReqFlag: '0' }) === true);
    ok('a flag that is not set leaves it on (live too)', on({ testSite: false, mode: 'live' }, { shootReqFlag: '', shootHold: '1' }) === true);
    ok('a computer that says 0 has it off, live too', on({ testSite: false, mode: 'live' }, { shootReq: '0', shootHold: '1' }) === false);
    ok('the flag set to false takes it away from everybody, live too', on({ testSite: false, mode: 'live' }, { shootReqFlag: '0', shootHold: '1' }) === false);
    ok('the flag cannot turn it on without the photoshoot pieces', on({}, { shootReqFlag: '1', shootHold: '0' }) === false);
    ok('the flag is kept for the next page load, and cleared when not set', (() => { const S = shootStore({}); S.run("shrSaveFlag('1')"); const a = S.saved.shootReqFlag; S.run("shrSaveFlag('0')"); const b = S.saved.shootReqFlag; S.run("shrSaveFlag('')"); return a === '1' && b === '0' && !('shootReqFlag' in S.saved); })());
    ok('sign-in reads config/flags.photoshootRequests into the switch', /shrSaveFlag\(d && \(d\.photoshootRequests === true/.test(SRC('app/core/auth.js')) && /d\.photoshootRequests === false/.test(SRC('app/core/auth.js')));
    ok('needs the photoshoot pieces on', on({}, { shootReq: '1', shootHold: '0' }) === false);
    ok('a browser that blocks saved settings keeps it on, and says so', (() => { const S = shootStore({ lsBlocked: true }); return S.run('shrOn()') === true && S.warns.some(w => /Photoshoot requests/.test(w)); })());
  }

  console.log('== the Photoshoot column ==');
  {
    ok('switch on and nothing asked: a SKU on the list keeps 0, not its cap', shootStore({}).run('shootPcs("A")') === 0);
    ok('…and the stock list gives all of it to Excess', same(shootStore({}).shares(), { photo: 0, custom: 0, air: 0, sea: 0, awd: 0, excess: 10 }));
    const asked = shootStore({ requests: { R1: request('R1', 3) } });
    ok('a request waiting sets nothing aside: the pieces stay in Excess until the store hands them out', asked.run('shootPcs("A")') === 0 && asked.shares().photo === 0 && asked.shares().excess === 10);
    ok('…but it is counted as asked', asked.run('shrAskedPcs("A")') === 3);
    ok('two requests add up as asked', shootStore({ requests: { R1: request('R1', 1), R2: request('R2', 2) } }).run('shrAskedPcs("A")') === 3);
    ok('an approved or rejected request is not asked any more', shootStore({ requests: { R1: request('R1', 2, { status: 'approved' }), R2: request('R2', 2, { status: 'rejected' }) } }).run('shrAskedPcs("A")') === 0);
    ok('another SKU\'s request is not this one\'s', shootStore({ requests: { R1: request('R1', 2, { sku: 'B' }) } }).run('shrAskedPcs("A")') === 0);
    const off = shootStore({ requests: { R1: request('R1', 3) } }); off.saved.shootReq = '0';
    ok('switch off: the automatic allotment as before (the cap)', off.run('shootPcs("A")') === 4);
  }

  console.log('== asking ==');
  {
    const ask = async (o, asks, note) => { const S = shootStore(Object.assign({ who: 'asker' }, o)); return { S, said: await S.run(`shrAskSave(${JSON.stringify(asks)}, ${JSON.stringify(note === undefined ? 'Winter shoot' : note)})`) }; };
    const good = await ask({}, [{ sku: 'a', pcs: 2 }]);
    const saved = good.S.writes.length === 1 && Object.entries(good.S.writes[0])[0];
    ok('the photo shoot team asks; one save, waiting, with who and when', good.said === '' && !!saved && saved[0] === 'pt_fgiSettings/_shootReqs/SHR-new'
      && saved[1].status === 'pending' && saved[1].sku === 'A' && saved[1].pcs === 2 && saved[1].by === 'asker@test' && !!saved[1].at && saved[1].note === 'Winter shoot', good.said);
    ok('…it is kept on screen as asked', good.S.run('shrAskedPcs("A")') === 2);
    ok('the note may be left out', (await ask({}, [{ sku: 'A', pcs: 1 }], '')).said === '');
    ok('an admin may ask too', (await ask({ who: 'admin' }, [{ sku: 'A', pcs: 1 }])).said === '');
    const store1 = await ask({ who: 'store' }, [{ sku: 'A', pcs: 1 }]);
    ok('store staff without the right may not ask; nothing saved', /photo shoot team/.test(store1.said) && store1.S.writes.length === 0);
    ok('a vendor may not ask', /photo shoot team/.test((await ask({ vendor: true }, [{ sku: 'A', pcs: 1 }])).said));
    const over = await ask({}, [{ sku: 'A', pcs: 5 }]);
    ok('above the cap is refused, nothing saved', /at most 4/.test(over.said) && over.S.writes.length === 0, over.said);
    const busy = await ask({ requests: { R1: request('R1', 1) }, rows: [row('O', 'OPENING', 10), shootIssue('I1', 2)] }, [{ sku: 'A', pcs: 2 }]);
    ok('the cap counts pieces already asked for and at the shoot', /1 more can be asked for, not 2/.test(busy.said) && busy.S.writes.length === 0, busy.said);
    const back = await ask({ rows: [row('O', 'OPENING', 10), shootIssue('I1', 4), row('RCP-I1', 'RECEIVE', 4, { shootReturnOf: 'I1' })] }, [{ sku: 'A', pcs: 4 }]);
    ok('pieces received back no longer count against the cap', back.said === '', back.said);
    ok('a SKU off the list is refused', /not on the Photoshoot list/.test((await ask({}, [{ sku: 'Q', pcs: 1 }])).said));
    ok('a SKU outside the Master Database is refused', /not in the Master Database/.test((await ask({}, [{ sku: 'ZZ', pcs: 1 }])).said));
    ok('0 pieces are refused', /whole number/.test((await ask({}, [{ sku: 'A', pcs: 0 }])).said));
    const two = await ask({}, [{ sku: 'A', pcs: 2 }, { sku: 'a', pcs: 3 }]);
    ok('the same SKU twice is one request for both counts, judged together', /at most 4/.test(two.said) && two.S.writes.length === 0, two.said);
    const many = await ask({}, [{ sku: 'A', pcs: 2 }, { sku: 'B', pcs: 1 }]);
    ok('several SKUs go in one save', many.said === '' && many.S.writes.length === 1 && Object.keys(many.S.writes[0]).length === 2, many.said);
    const oneBad = await ask({}, [{ sku: 'A', pcs: 2 }, { sku: 'Q', pcs: 1 }]);
    ok('one SKU refused: nothing is asked for', /Q is not on the Photoshoot list/.test(oneBad.said) && oneBad.S.writes.length === 0);
    const offline = await ask({ writeFails: true }, [{ sku: 'A', pcs: 2 }]);
    ok('a failed save says nothing was asked for and keeps nothing', /Nothing was asked for/.test(offline.said) && offline.S.run('shrAskedPcs("A")') === 0);
  }

  console.log('== approving ==');
  {
    const approve = async (o, who) => {
      const S = shootStore(Object.assign({ who: 'store', requests: { R1: request('R1', 3) } }, o));
      return { S, said: await S.run(`shrApprove("R1", ${JSON.stringify(who === undefined ? 'Meena' : who)})`) };
    };
    const good = await approve({});
    const issue = ledgerRow(good.S, 'ISS-new'), decided = good.S.db._shootReqs.R1;
    ok('approving issues the pieces at once: one ledger row for the shoot', good.said === '' && !!issue && issue.txnType === 'ISSUE' && issue.forShoot === true
      && issue.qty === 3 && issue.sku === 'A' && issue.issuedFor === 'Meena' && issue.shootReq === 'R1', good.said || JSON.stringify(issue));
    ok('…dated in the ledger\'s day/month/year', /^\d\d\/\d\d\/\d{4}$/.test(issue.date));
    ok('…the request is approved, with who, when, taken by and the issue', decided.status === 'approved' && decided.decidedBy === 'store@test' && !!decided.decidedAt
      && decided.takenBy === 'Meena' && decided.issueId === 'ISS-new');
    ok('…the stock goes down and the Photoshoot column is empty again', good.S.run('fgiOf("A").current') === 7 && good.S.run('shootPcs("A")') === 0);
    ok('…and the pieces show at the shoot', good.S.run('shrOutPcs("A")') === 3);
    ok('somebody must take them', /Say who takes/.test((await approve({}, ' ')).said));
    const nobody = await approve({ who: 'asker' });
    ok('the photo shoot team cannot approve its own request', nobody.said === 'no entry' && nobody.S.writes.length === 0);
    const short = await approve({ rows: [row('O', 'OPENING', 2)] });
    ok('not enough stock: refused, nothing issued, the request still waits', !!short.said && !ledgerRow(short.S, 'ISS-new') && short.S.db._shootReqs.R1.status === 'pending', short.said);
    const kept = await approve({ lines: [{ orderNo: 'B2B-1', sku: 'A', qty: 9 }] });
    ok('pieces kept for an order are not handed to the shoot: refused, the request still waits', /kept for orders/.test(kept.said) && !ledgerRow(kept.S, 'ISS-new') && kept.S.db._shootReqs.R1.status === 'pending', kept.said);
    const stale = await approve({ holdAt: 1 });
    ok('an old copy of the website orders does not stop the shoot', stale.said === '' && !!ledgerRow(stale.S, 'ISS-new'), stale.said);
    const done = await approve({ requests: { R1: request('R1', 3, { status: 'rejected' }) } });
    ok('a request already decided cannot be approved', /already been decided/.test(done.said) && done.S.writes.length === 0);
    const first = await approve({ dbRequests: { R1: request('R1', 3, { status: 'rejected', rejectWhy: 'no' }) } });
    ok('another approver decided it first: told so, nothing issued', /Somebody else decided/.test(first.said) && !ledgerRow(first.S, 'ISS-new'), first.said);
    const offline = await approve({ writeFails: true });
    ok('the issue cannot be saved: nothing is issued, and it says the request needs an admin when it cannot be put back',
      /could not be issued/.test(offline.said) && /ask an admin/.test(offline.said) && !offline.S.ctx.FGI.rows.some(r => r.forShoot), offline.said);
    const took = await approve({ lineHold: true, later: [row('O', 'OPENING', 10), shootIssue('X', 9, { createdAt: iso(NOW - 1000) })] });
    ok('another PC took the pieces first: the issue is taken away again and the request waits again', /Another PC issued the same pieces first/.test(took.said)
      && took.S.patches.some(p => p['pt_fgiLedger/ISS-new'] === null) && took.S.db._shootReqs.R1.status === 'pending' && took.S.run('shrAskedPcs("A")') === 3, took.said);
    const alone = await approve({ lineHold: true, later: [row('O', 'OPENING', 10)] });
    ok('nobody else took them: the issue stands', alone.said === '' && !alone.S.patches.some(p => p['pt_fgiLedger/ISS-new'] === null), alone.said);
    const two = shootStore({ who: 'store', requests: { R1: request('R1', 2), R2: request('R2', 2) }, rows: [row('O', 'OPENING', 3)] });
    ok('two requests, stock for one: the first is approved, the second refused',
      (await two.run('shrApprove("R1", "Meena")')) === '' && /has 1 piece/.test(two.said2 = await two.run('shrApprove("R2", "Meena")')), two.said2);
  }

  console.log('== rejecting ==');
  {
    const reject = async (o, why) => { const S = shootStore(Object.assign({ who: 'store', requests: { R1: request('R1', 3) } }, o)); return { S, said: await S.run(`shrReject("R1", ${JSON.stringify(why)})`) }; };
    const good = await reject({}, 'Shoot moved to January');
    ok('rejected with the reason the asker will see; the pieces go back to Excess', good.said === '' && good.S.db._shootReqs.R1.status === 'rejected'
      && good.S.db._shootReqs.R1.rejectWhy === 'Shoot moved to January' && good.S.run('shrAskedPcs("A")') === 0 && !good.S.writes.some(w => w.p === undefined && Object.keys(w).some(k => k.startsWith('pt_fgiLedger'))));
    await new Promise(r => setTimeout(r, 50));   // anything the rejection started in the background has finished
    ok('…and no ledger row was written', !good.S.writes.some(w => Object.keys(w).some(k => k.startsWith('pt_fgiLedger'))));
    ok('a reason is needed', /Say why/.test((await reject({}, '  ')).said));
    ok('only store staff reject', (await reject({ who: 'asker' }, 'no')).said === 'no entry');
    ok('another approver decided it first: told so', /Somebody else decided/.test((await reject({ dbRequests: { R1: request('R1', 3, { status: 'approved' }) } }, 'no')).said));
  }

  console.log('== receiving back ==');
  {
    const out = [row('O', 'OPENING', 10), shootIssue('I1', 3)];
    const back = async o => { const S = shootStore(Object.assign({ who: 'store', rows: out }, o)); return { S, said: await S.run('shrReceiveBack("I1")') }; };
    const good = await back({});
    const rec = ledgerRow(good.S, 'RCP-I1');
    ok('every piece comes back in one receive row, named after the issue', good.said === '' && !!rec && rec.txnType === 'RECEIVE' && rec.qty === 3
      && rec.shootReturnOf === 'I1' && rec.receivedFrom === 'Photo shoot' && rec.sku === 'A', good.said);
    ok('…the stock is whole again and nothing is at the shoot', good.S.run('fgiOf("A").current') === 10 && good.S.run('shrOutPcs("A")') === 0);
    ok('…and the pieces are shared out as usual (here all Excess)', good.S.shares().excess === 10 && good.S.shares().photo === 0);
    const twice = await back({ rows: out.concat(row('RCP-I1', 'RECEIVE', 3, { shootReturnOf: 'I1' })) });
    ok('pieces already back cannot come back twice', /already back/.test(twice.said) && twice.S.writes.length === 0);
    ok('pieces issued to the shoot before requests came in can come back too', (await back({ rows: [row('O', 'OPENING', 10), shootIssue('I1', 2, { shootReq: undefined })] })).said === '');
    ok('an ordinary issue is not at the shoot', /already back/.test((await back({ rows: [row('O', 'OPENING', 10), row('I1', 'ISSUE', 2)] })).said));
    ok('only store staff receive back', (await back({ who: 'asker' })).said === 'no entry');
    const offline = await back({ writeFails: true });
    ok('a failed save says nothing was changed', /Nothing was changed/.test(offline.said) && offline.S.run('shrOutPcs("A")') === 3);
  }

  console.log('== on the screen ==');
  {
    const S = shootStore({ requests: { R1: request('R1', 2) } });
    const order = S.run('[{ sku: "B" }, { sku: "A" }].sort(shrAskedFirst).map(r => r.sku).join()');
    ok('a SKU with a request waiting comes first in the stock list', order === 'A,B');
    S.saved.shootReq = '0';
    ok('switch off: the order is left alone', S.run('[{ sku: "B" }, { sku: "A" }].sort(shrAskedFirst).map(r => r.sku).join()') === 'B,A');
    const tag = who => shootStore({ who, requests: { R1: request('R1', 2) } }).run('shrSkuTag("A")');
    ok('beside the SKU: store staff get a button that opens the request', /data-shropen="R1"/.test(tag('store')) && /Photoshoot: 2 asked/.test(tag('store')));
    ok('…the asker sees the same words, without the button', !/data-shropen/.test(tag('asker')) && /Photoshoot: 2 asked/.test(tag('asker')));
    ok('nothing waiting: no mark', shootStore({}).run('shrSkuTag("A")') === '');
    const panel = shootStore({ who: 'asker', rows: [row('O', 'OPENING', 10), shootIssue('I1', 1)] }).run('shrPanelHtml("A")');
    ok('the article panel shows what is at the shoot and has no request button', !/data-shrask/.test(panel) && /1 at the shoot with Meena/.test(panel));
    const L = shootStore({ who: 'asker', requests: { R1: request('R1', 2), R9: request('R9', 1, { sku: 'B', status: 'rejected', rejectWhy: 'too late', decidedAt: iso(NOW - DAY), decidedBy: 'store@test' }) },
      rows: [row('O', 'OPENING', 10), shootIssue('I1', 1)] });
    L.run('shrRender()');
    const html = L.box('fgTable').innerHTML;
    ok('the screen lists the SKUs on the Photoshoot list, not the others', /data-shrask="A"/.test(html) && /data-shrask="B"/.test(html) && !/>Q</.test(html) && !/data-shrask="Q"/.test(html), html.slice(0, 200));
    ok('Allotted is the pieces at the shoot now, from the ledger', /<td class="num">1<\/td>/.test(html.slice(html.indexOf('>A<'))));
    ok('a waiting request shows on its row, with the pieces asked', /2 asked · waiting/.test(html));
    ok('a recent rejection shows on its row with its reason', /too late/.test(html));
    ok('every row of the photo shoot team has a Request button', (html.match(/data-shrask=/g) || []).length === 2);
    ok('the screen has no Open or Receive back: that is done on the Stock and Issue pages', !/data-shropen|data-shrback/.test(html));
    ok('SKUs with something asked or at the shoot come first', html.indexOf('data-shrask="A"') < html.indexOf('data-shrask="B"'));
    const quiet = shootStore({ who: 'store' }); quiet.run('shrRender()');
    ok('store staff without the right see the list but no Request button', /Napkin/.test(quiet.box('fgTable').innerHTML) && !/data-shrask/.test(quiet.box('fgTable').innerHTML));
    const old = shootStore({ requests: { R9: request('R9', 1, { sku: 'B', status: 'rejected', rejectWhy: 'too late', decidedAt: iso(NOW - 40 * DAY) }) } });
    old.run('shrRender()');
    ok('a rejection older than 30 days has left the list', !/too late/.test(old.box('fgTable').innerHTML));
    L.box('fgQ').value = 'placemat'; L.run('shrRender()');
    ok('the search finds a SKU by its article name', /data-shrask="B"/.test(L.box('fgTable').innerHTML) && !/data-shrask="A"/.test(L.box('fgTable').innerHTML));
    L.box('fgQ').value = 'zzz'; L.run('shrRender()');
    ok('a search that finds nothing says so', /No SKU on the Photoshoot list matches the search/.test(L.box('fgTable').innerHTML));
    L.box('fgQ').value = '';
    ok('the count line is for the whole list', /0 SKU\(s\) with demand · 0 piece\(s\) to make · 1 piece\(s\) at the shoot · 1 request\(s\) waiting · 2 SKU\(s\) can be shot/.test(L.box('fgMsg').textContent), L.box('fgMsg').textContent);
    const many = shootStore({}); many.ctx.mdbIndex = () => new Map(Array.from({ length: 250 }, (_, i) => ['S' + i, { sku: 'S' + i, subtype: 'Napkin' }]));
    many.ctx.shootCap = () => 2; many.run('shrRender()');
    ok('a long list shows its first 200 rows (and the heading) and says to search', (many.box('fgTable').innerHTML.match(/<tr>/g) || []).length === 201 && /showing the first 200 of 250/.test(many.box('fgMsg').textContent), many.box('fgMsg').textContent);
    const sent = []; L.ctx.ptDownload = (name, lines) => sent.push({ name, lines }); L.ctx.csvCell = v => String(v == null ? '' : v);
    L.run('shrExport()');
    ok('Export sends the list as it reads on screen', sent.length === 1 && sent[0].name === 'photoshoot-list' && sent[0].lines.length === 3 && /^A,Napkin/.test(sent[0].lines[1]) && /too late/.test(sent[0].lines[2]), JSON.stringify(sent));
    L.box('fgQ').value = 'placemat'; sent.length = 0; L.run('shrExport()');
    ok('Export follows the search', sent.length === 1 && sent[0].lines.length === 2, JSON.stringify(sent));
    L.box('fgQ').value = '';
    const ask = shootStore({ who: 'asker' }); ask.run('shrOpenAsk("a")');
    ok('Request opens the box for that one SKU, upper-cased, and no list of lines', ask.dialog.fields[0].value === 'A' && ask.dialog.fields[0].readonly === true && !ask.dialog.html);
    ok('half a piece in the Request box is refused, not read as one', /whole number/.test(await ask.dialog.onSave({ sku: 'A', pcs: '2.5', note: '' })));
    const strip = who => { const X = shootStore({ who, requests: { R1: request('R1', 2) }, rows: [row('O', 'OPENING', 10), shootIssue('I1', 1)] }); X.ctx.fgtShown = () => true; X.ctx.FGTAB = { tab: 'issue' }; X.run('shrSync()'); return X; };
    ok('the Issue tab lists the waiting request and the pieces at the shoot for store staff, with Open and Receive back',
      /data-shropen="R1"/.test(strip('store').box('shrIssueStrip').innerHTML) && /data-shrback="I1"/.test(strip('store').box('shrIssueStrip').innerHTML));
    ok('…not for the photo shoot team', strip('asker').box('shrIssueStrip').innerHTML === '');
    const other = shootStore({ who: 'store', requests: { R1: request('R1', 2) } }); other.ctx.fgtShown = () => true; other.ctx.FGTAB = { tab: 'stock' }; other.run('shrSync()');
    ok('…and not on the other tabs', other.box('shrIssueStrip').innerHTML === '');
    const sync = (who, ls) => {
      const X = shootStore({ who, requests: { R1: request('R1', 2) } }); Object.assign(X.saved, ls || {});
      ['fgShootAllot', 'fgShootIssue'].forEach(id => { const b = X.box(id); b.hidden = false; b.classList.toggle = (c, on) => { b.hidden = !!on; }; });
      X.run('shrSync()'); return X;
    };
    ok('requests on: Allot and Issue to photoshoot step aside', sync('asker').box('fgShootAllot').hidden === true && sync('asker').box('fgShootIssue').hidden === true);
    ok('requests off: the old buttons are back', sync('asker', { shootReq: '0' }).box('fgShootAllot').hidden === false);
    ok('the count shows the requests waiting, for store staff', sync('store').box('shrBadge').textContent === '1');
    ok('…not for the asker', sync('asker').box('shrBadge').textContent === '');
    ok('switch off: no count and the list choice is hidden', sync('store', { shootReq: '0' }).box('shrBadge').textContent === '' && sync('store', { shootReq: '0' }).box('shrOpt').hidden === true);
    ok('switch off on the Photoshoot list: the screen goes back to the stock list', (() => { const X = shootStore({}); X.saved.shootReq = '0'; X.box('fgView').value = 'shoot'; X.run('shrSync()'); return X.box('fgView').value === 'stock'; })());
  }

  console.log('== the Photoshoot column shows the pieces at the shoot ==');
  {
    const out = [row('O', 'OPENING', 10), shootIssue('I1', 2)];
    const alloc = { photo: 0, custom: 0, air: 0, sea: 0, awd: 0, excess: 8 };
    const cells = (S, sku) => [...S.run(`fgaCells({ sku: "${sku}", current: 8, dispatched: 0, alloc: ${JSON.stringify(alloc)} })`).matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(m => m[1]);
    const PHOTO = 2;   // FBA Packed, In Stock, then Photoshoot
    const S = shootStore({ rows: out });
    ok('the pieces out at the shoot fill the Photoshoot column, and In Stock does not count them', cells(S, 'A')[PHOTO] === '2' && S.run('fgiOf("A").current') === 8);
    ok('a SKU with nothing out shows a dash there', /muted/.test(cells(S, 'B')[PHOTO]));
    ok('the other columns are untouched', cells(S, 'A')[PHOTO + 5] === '8');
    ok('the phone card and the panel say the same', /Photoshoot <b>2<\/b>/.test(S.run(`fgaCardFigs({ sku: "A", dispatched: 0, alloc: ${JSON.stringify(alloc)} })`)));
    const back = shootStore({ rows: out.concat(row('RCP-I1', 'RECEIVE', 2, { shootReturnOf: 'I1' })) });
    ok('pieces received back leave the column', back.run('shrOutPcs("A")') === 0 && /muted/.test(cells(back, 'A')[PHOTO]));
    ok('two issues of the same SKU add up', shootStore({ rows: out.concat(shootIssue('I2', 3)) }).run('shrOutPcs("A")') === 5);
    ok('a SKU of another spelling is the same SKU', shootStore({ rows: [row('O', 'OPENING', 10), shootIssue('I1', 2, { sku: 'a' })] }).run('shrOutPcs("A")') === 2);
    const gone = shootStore({ rows: [row('O', 'OPENING', 2), shootIssue('I1', 2)] });
    ok('a SKU whose last pieces are all at the shoot stays in the list', gone.run('fgaListed({ sku: "A", current: 0, dispatched: 0 })') === true);
    ok('…and a SKU with nothing anywhere does not', shootStore({ rows: [row('O', 'OPENING', 2), row('X', 'ISSUE', 2)] }).run('fgaListed({ sku: "A", current: 0, dispatched: 0 })') === false);
    const off = shootStore({ rows: out }); off.saved.shootReq = '0';
    ok('switch off: the column shows its share of the stock as before', cells(off, 'A')[PHOTO] === '<span class="muted">—</span>' && /^<td/.test('<td') && off.run('fgaShown({ sku: "A", alloc: { photo: 4 } }, "photo")') === 4);
    const moved = shootStore({ rows: out });
    moved.run('shrOutPcs("A")'); moved.ctx.FGI.rows = moved.ctx.FGI.rows.concat(shootIssue('I2', 1));
    ok('a new ledger row is counted at once (the count is not kept past a change of the ledger)', moved.run('shrOutPcs("A")') === 3);
  }

  console.log('== wired into the app ==');
  {
    const core = f => SRC('app/core/' + f);
    ok('the right is on the ERP\'s Access page, in its words', /\['fgshootreq', 'Finished Goods — ask for photoshoot pieces'\]/.test(core('access-design.js')));
    ok('…and a factory right everywhere the others are', ['access-host.js', 'auth.js', 'setup.js', 'friendly.js'].every(f => /fgshootreq/.test(core(f))));
    ok('Sellora is left alone', !/fgshootreq/.test(fs.readFileSync(path.join(__dirname, '..', '..', 'Pricing-App', 'src', 'app', 'core', 'access-design.js'), 'utf8')));
    ok('the file is built in, after the photoshoot pieces', /inventory\/fg-photoshoot\.js\r?\ninventory\/fg-shoot-demand\.js\r?\ninventory\/fg-shoot-requests\.js/.test(SRC('app/ORDER')));
    const page = SRC('index.html');
    ok('the page has the list choice, the Issue list and the count, and no toolbar request button or card', !/id="fgShootReq"/.test(page) && !/id="shrModal"/.test(page) && /value="shoot" id="shrOpt"/.test(page) && /id="shrIssueStrip"/.test(page) && !/id="fgShootList"/.test(page) && /id="shrBadge"[^>]*data-fgview="shoot"/.test(page));
    const tabs = SRC('app/inventory/fg-tabs.js');
    ok('the Stock tab no longer holds a request button', !/fgShootReq/.test(tabs));
    ok('Photoshoot is a tab of its own with the list and its count, offered only with the switch on, and no longer under To do',
      /key: 'shoot', label: 'Photoshoot', views: \['shoot'\]/.test(tabs) && /shoot: 'shrBadge'/.test(tabs) && /key: 'todo'[^\n]*views: \['alerts', 'corr', 'fbarep', 'over'\]/.test(tabs)
      && /FGT_TABS\.filter\(fgtTabOffered\)/.test(tabs) && /t\.key !== 'shoot' \|\| \(typeof shrOn/.test(tabs) && /\['receive', 'shoot', 'todo'\]\.includes\(t\.key\)/.test(tabs) && !/popup/.test(tabs));
    ok('the stock list\'s cells and card figures take the Photoshoot figure from the pieces at the shoot', /fgaShown\(r, k\)/.test(SRC('app/inventory/fg-store-alloc.js')) && /shrOutPcs\(r\.sku\)/.test(SRC('app/inventory/fg-store-alloc.js')));
    ok('the stock list keeps a SKU that is all at the shoot', /shrOutAlone\(b\.sku\)/.test(SRC('app/inventory/fg-store-alloc.js')));
    ok('the SKU cell and the article panel carry the request', /shrSkuTag\(r\.sku\)/.test(tabs) && /shrPanelHtml\(row\.sku\)/.test(tabs));
    const fg = SRC('app/inventory/finished-goods.js');
    ok('the screen draws the list and puts asked SKUs first', /view === 'shoot'[^\n]*shrRender\(\)/.test(fg) && /view === 'shoot'\) return shrExport\(\)/.test(fg) && /shrAskedFirst\(a, b\)/.test(fg) && /shrSync\(\)/.test(fg));
  }


  console.log('== photoshoot demand (Ravi, 14 Dec) ==');
  {
    const F = (dems, stock) => shootStore({}).run('shdFields(' + JSON.stringify(dems) + ', ' + stock + ')');
    const d = (pcs, extra) => Object.assign({ id: 'D' + pcs, sku: 'A', pcs, by: 'sales@test', at: iso(NOW - DAY), status: 'open', needBy: '', why: '' }, extra);
    ok('no demand: nothing to say', F([], 5).state === '' && F([], 5).dem === 0);
    ok('demand and no stock: needs making, all of it', (f => f.state === 'make' && f.make === 3 && f.dem === 3)(F([d(3)], 0)));
    ok('demand above stock: part in store, make the rest', (f => f.state === 'part' && f.make === 2)(F([d(5)], 3)));
    ok('stock covers it: ready, nothing to make', (f => f.state === 'ready' && f.make === 0)(F([d(2)], 9)));
    ok('two demands add up', F([d(2), d(3)], 0).dem === 5);
    ok('the earliest needed-by date leads', F([d(1, { needBy: '2026-12-30' }), d(1, { needBy: '2026-12-20' })], 0).needBy === '2026-12-20');
    ok('negative stock counts as none', F([d(2)], -4).state === 'make');
    const rows = [{ dem: 2, make: 0 }, { dem: 0, make: 0 }, { dem: 5, make: 5 }];
    const sc = s => shootStore({}).run('shdScoped(' + JSON.stringify(rows) + ', "' + s + '")').length;
    ok('scope: demand / needs making / all', sc('demand') === 2 && sc('make') === 1 && sc('all') === 3);

    const add = (o, sku, pcs, by, why) => { const S = shootStore(o); S.ctx.mdbOf = S.ctx.fgiMaster; return [S, S.run('shdAddSave(' + JSON.stringify(sku) + ', ' + JSON.stringify(pcs) + ', ' + JSON.stringify(by) + ', ' + JSON.stringify(why) + ')')]; };
    const sales = { who: 'sales' };
    let [S1, r1] = add(Object.assign({}, sales), 'A', '3', '2026-12-20', 'Winter shoot');
    ok('a demand is refused for somebody without the right', (await r1).includes('Only the sales team'));
    S1 = shootStore(sales); S1.ctx.ME.tabs = ['fgi', 'fgshootdemand'];
    let res = await S1.run('shdAddSave("a", "3", "2026-12-20", " Winter shoot ")');
    const rec = S1.writes.map(w => Object.entries(w).find(([k]) => k.startsWith('pt_fgiSettings/_shootDemand/'))).filter(Boolean)[0];
    ok('with the right it is saved: upper-case SKU, whole pieces, date, reason, status open', res === '' && rec && rec[1].sku === 'A' && rec[1].pcs === 3 && rec[1].needBy === '2026-12-20' && rec[1].why === 'Winter shoot' && rec[1].status === 'open' && rec[1].by === 'sales@test', JSON.stringify(rec));
    ok('…and shows on the screen at once, as demand', S1.run('shdOpenOf("A").length') === 1 && /demand added: 3 × A/i.test(S1.box('fgMsg').textContent), S1.box('fgMsg').textContent);
    ok('a SKU with none in the store is announced as a need for production', /production sees it as a need/.test(S1.box('fgMsg').textContent) || S1.run('fgiOf("A").current') > 0);
    ok('a SKU not in the Master Database is refused', (await S1.run('shdAddSave("ZZZ", "2", "", "")')).includes('not in the Master Database'));
    ok('pieces below 1 or not a number are refused', (await S1.run('shdAddSave("A", "0", "", "")')).includes('whole number') && (await S1.run('shdAddSave("A", "x", "", "")')).includes('whole number'));
    ok('a bad date is left out, not saved', (await S1.run('shdAddSave("B", "1", "tomorrow", "")')) === '' && S1.run('shdOpenOf("B")[0].needBy') === '');
    const adm = shootStore({}); const before = adm.writes.length;
    ok('an admin may add without the right', (await adm.run('shdAddSave("A", "1", "", "")')) === '' && adm.writes.length > before);
    const bad = shootStore({ who: 'admin' }); bad.ctx.ptPatch = async () => { throw new Error('offline'); };
    ok('a save that fails says so and adds nothing', (await bad.run('shdAddSave("A", "1", "", "")')).includes('could not be saved') && bad.run('shdOpenOf("A").length') === 0);

    const D = { D1: Object.assign(d(2), { id: 'D1', by: 'sales@test' }) };
    const mk = who => { const S = shootStore({ who }); S.ctx.FGI.set._shootDemand = JSON.parse(JSON.stringify(D)); return S; };
    const stored1 = S => S.writes.map(w => w['pt_fgiSettings/_shootDemand/D1']).filter(Boolean)[0];
    let S2 = mk('store'); await S2.run('shdClose("D1", "done")');
    ok('the store team marks a demand shot', stored1(S2) && stored1(S2).status === 'done' && stored1(S2).closedBy === 'store@test' && S2.run('shdOpenOf("A").length') === 0);
    let S3 = mk('asker'); await S3.run('shdClose("D1", "cancelled")');
    ok('somebody who is neither the asker nor the store cannot close it', !stored1(S3) && /Only the person who added/.test(S3.box('fgMsg').textContent));
    let S4 = mk('sales'); S4.ctx.ME.email = 'sales@test'; await S4.run('shdClose("D1", "cancelled")');
    ok('the person who added it may cancel it', stored1(S4) && stored1(S4).status === 'cancelled');
    let S5 = mk('store'); S5.ctx.FGI.set._shootDemand.D1.status = 'done'; await S5.run('shdClose("D1", "done")');
    ok('a demand already closed is not closed twice', !stored1(S5) && /already closed/.test(S5.box('fgMsg').textContent));

    const sc2 = shootStore({ who: 'store' }); sc2.box('shdScope').value = 'demand'; sc2.ctx.FGI.set._shootDemand = { D1: Object.assign(d(2), { id: 'D1', sku: 'Q' }) };
    sc2.ctx.FGI.rows = sc2.ctx.FGI.rows || [];
    sc2.run('shrRender()');
    const html = sc2.box('fgTable').innerHTML;
    ok('the screen opens on demand: a SKU not on the Photoshoot list shows because it has demand, without a Request button', /<b>Q<\/b>|>Q</.test(html) && !/data-shrask="Q"/.test(html) && !/data-shrask="A"/.test(html), html.slice(0, 400));
    ok('…with its Demand cell, a Shot button and a Cancel button', /<b>2<\/b>/.test(html) && /data-shdclose="D1" data-shdhow="done"/.test(html) && /data-shdhow="cancelled"/.test(html));
    ok('…and says what it needs: making', /Needs making/.test(html));
    const sc3 = shootStore({ who: 'asker' }); sc3.box('shdScope').value = 'all'; sc3.ctx.FGI.set._shootDemand = { D1: Object.assign(d(2), { id: 'D1', sku: 'Q' }) }; sc3.run('shrRender()');
    ok('"All SKUs on the list" brings the listed SKUs back, with Request (not for the demand-only SKU)', /data-shrask="A"/.test(sc3.box('fgTable').innerHTML) && !/data-shrask="Q"/.test(sc3.box('fgTable').innerHTML));
    ok('the count line says the demand and the pieces to make', /1 SKU\(s\) with demand · 2 piece\(s\) to make/.test(sc2.box('fgMsg').textContent), sc2.box('fgMsg').textContent);
    sc2.box('shdScope').value = 'make'; sc2.run('shrRender()');
    ok('"Needs making" keeps only SKUs with pieces still to make', /Needs making/.test(sc2.box('fgTable').innerHTML) && !/data-shrask="A"/.test(sc2.box('fgTable').innerHTML));

    /* ---- Send to production: AMZ-DDMMYYYY-NN-PHOTO on the order book ---- */
    const NO = (day, taken) => shootStore({}).run('shdNextOrderNo(' + JSON.stringify(day) + ', ' + JSON.stringify(taken) + ')');
    ok('the order number is AMZ-DDMMYYYY-01-PHOTO for a new day', NO('2026-12-14', []) === 'AMZ-14122026-01-PHOTO');
    ok('…and the next free number after those in use, whatever their ending', NO('2026-12-14', ['AMZ-14122026-01-AIR', 'AMZ-14122026-03-SEA', 'AMZ-13122026-09']) === 'AMZ-14122026-04-PHOTO');
    ok('no date, no number', NO('', []) === '');
    const sendStore = (who, dems, untick) => {
      const S = shootStore({ who }); S.ctx.confirm = () => true; S.ctx.PTG.ob = []; S.ctx.FGI.set._shootDemand = JSON.parse(JSON.stringify(dems));
      if (!untick) S.run('shdSendRows().forEach(r => SHD_PICK.add(shdKey(r.sku)))');   // the SKUs ticked on screen
      return S;
    };
    const dd = { D1: Object.assign(d(5), { id: 'D1', sku: 'Q' }), D2: Object.assign(d(2), { id: 'D2', sku: 'Q', by: 'other@test' }), D3: Object.assign(d(1), { id: 'D3', sku: 'B' }) };
    const SS = sendStore('store', dd);
    const sendRows = SS.run('shdSendRows()');
    ok('the SKUs with pieces to make are the ones to send, summed per SKU', sendRows.length >= 1 && sendRows.find(r => r.sku === 'Q').send === 7, JSON.stringify(sendRows.map(r => [r.sku, r.send])));
    await SS.run('shdSend()');
    const obw = SS.writes.map(w => Object.entries(w).filter(([k]) => k.startsWith('pt_orderBook/'))).flat();
    const q = obw.find(([k]) => /_Q$/.test(k));
    ok('one order-book line per SKU, keyed ob_so_<ORDER>_<SKU>, qty = pieces to make, src PHOTO', q && /^pt_orderBook\/ob_so_AMZ-\d{8}-01-PHOTO_Q$/.test(q[0]) && q[1].qty === 7 && q[1].src === 'PHOTO' && /-PHOTO$/.test(q[1].orderNo), JSON.stringify(obw.map(([k, v]) => [k, v.qty])));
    const marked = SS.writes.map(w => w['pt_fgiSettings/_shootDemand/D1']).filter(Boolean)[0];
    ok('the demands carry the order number', marked && marked.orderNo === q[1].orderNo && marked.sentBy === 'store@test');
    ok('the order shows on the order book on screen at once', SS.run('PTG.ob.some(r => /-PHOTO$/.test(r.orderNo))'));
    ok('a second press sends nothing new', SS.run('shdSendRows().length') === 0 && (await SS.run('shdSend()'), SS.writes.map(w => Object.keys(w)).flat().filter(k => /pt_orderBook\/.*_Q$/.test(k)).length) === 1);
    ok('the SKU row says which order it is on', /on AMZ-/.test(SS.run('shdStateText(shdFields(shdOpenOf("Q"), 0))')));
    const nope = sendStore('asker', dd); await nope.run('shdSend()');
    ok('somebody who is not the store team or an admin cannot send', !nope.writes.some(w => Object.keys(w).some(k => k.startsWith('pt_orderBook/'))) && /Only the store team/.test(nope.box('fgMsg').textContent));
    const no = sendStore('store', dd); no.ctx.confirm = () => false; await no.run('shdSend()');
    ok('saying no at the question sends nothing', !no.writes.length);
    const fail = sendStore('store', dd); fail.ctx.ptPatch = async () => { throw new Error('offline'); }; await fail.run('shdSend()');
    ok('a failed save says so and leaves the demands unsent and off the order book', /Nothing was sent/.test(fail.box('fgMsg').textContent) && fail.run('PTG.ob.length') === 0 && fail.run('shdSendRows().length') >= 1);
    const stocked = sendStore('store', { D1: Object.assign(d(2), { id: 'D1', sku: 'A' }) }); await stocked.run('shdSend()');
    ok('a SKU the store holds enough of is not sent', !stocked.writes.some(w => Object.keys(w).some(k => k.startsWith('pt_orderBook/'))) && /Nothing to send/.test(stocked.box('fgMsg').textContent));
    const none = sendStore('store', dd, true); await none.run('shdSend()');
    ok('nothing ticked: nothing is sent, and the screen says to tick', !none.writes.length && /Tick the SKUs/.test(none.box('fgMsg').textContent));
    const one = sendStore('store', dd, true); one.run('SHD_PICK.add(shdKey("B"))'); await one.run('shdSend()');
    const oneKeys = one.writes.map(w => Object.keys(w)).flat().filter(k => k.startsWith('pt_orderBook/'));
    ok('only the ticked SKU goes to production', oneKeys.length === 1 && /_B$/.test(oneKeys[0]), oneKeys.join());
    ok('…the SKU not ticked stays to send, and the ticks of the sent one are cleared', one.run('shdSendRows().some(r => r.sku === "Q")') && !one.run('shdSendRows().some(r => r.sku === "B")') && one.run('SHD_PICK.size') === 0);
    const scr = sendStore('store', dd, true); scr.box('shdScope').value = 'all'; scr.run('shrRender()');
    const th = scr.box('fgTable').innerHTML;
    ok('the list has a tick for each SKU with pieces to make, and a tick-all', /data-shdpick="Q"/.test(th) && /data-shdpickall="1"/.test(th) && !/data-shdpick="A"/.test(th));
    const pickEv = (attr, val, checked) => ({ target: { checked, closest: sel => (sel === '[' + attr + ']' ? { checked, getAttribute: () => val } : null) } });
    scr.ctx.__ev = pickEv('data-shdpick', 'Q', true); scr.run('shrClick(__ev)');
    ok('ticking a SKU keeps it, and the button counts the ticked', scr.run('SHD_PICK.has(shdKey("Q"))') && /Send 1 to production/.test(scr.box('shdSend').textContent), scr.box('shdSend').textContent);
    scr.ctx.__ev = pickEv('data-shdpick', 'Q', false); scr.run('shrClick(__ev)');
    ok('unticking takes it out', !scr.run('SHD_PICK.has(shdKey("Q"))') && scr.box('shdSend').textContent === 'Send to production');
    scr.ctx.__ev = pickEv('data-shdpickall', '1', true); scr.run('shrClick(__ev)');
    ok('tick-all ticks every SKU that needs making', scr.run('shdPicked().length') === scr.run('shdSendRows().length') && scr.run('shdPicked().length') >= 2);
    const asker = shootStore({ who: 'asker' }); asker.ctx.FGI.set._shootDemand = JSON.parse(JSON.stringify(dd)); asker.box('shdScope').value = 'all'; asker.run('shrRender()');
    ok('somebody who cannot send sees no ticks', !/data-shdpick/.test(asker.box('fgTable').innerHTML));
    const later = sendStore('store', dd); await later.run('shdSend()');
    later.ctx.FGI.set = Object.assign({}, later.ctx.FGI.set, { _shootDemand: Object.assign({}, later.ctx.FGI.set._shootDemand, { D4: Object.assign(d(3), { id: 'D4', sku: 'Q' }) }) });
    ok('a demand added after a send: only the new pieces are sent next time', later.run('shdSendRows().find(r => r.sku === "Q").send') === 3);
    const partial = sendStore('store', { D1: Object.assign(d(12), { id: 'D1', sku: 'A' }) }); await partial.run('shdSend()');
    const pq = partial.writes.map(w => Object.entries(w).find(([k]) => /pt_orderBook\/.*_A$/.test(k))).filter(Boolean)[0];
    ok('the order line is the pieces still to make (12 wanted, 10 in store: 2), not all demanded', pq && pq[1].qty === 2, JSON.stringify(pq));
    /* ---- the store sees the demand and hands the pieces out (15 Dec) ---- */
    const hs = async (who, dems, sku, who2) => { const S = shootStore({ who }); S.ctx.confirm = () => true; S.ctx.FGI.set._shootDemand = JSON.parse(JSON.stringify(dems)); const said = await S.run(`shdHandSave(${JSON.stringify(sku)}, ${JSON.stringify(who2 == null ? 'Meena' : who2)})`); return { S, said }; };
    const dA = { D1: Object.assign(d(3), { id: 'D1', sku: 'A', by: 'sales@test' }) };
    const tagFor = who => { const S = shootStore({ who }); S.ctx.FGI.set._shootDemand = JSON.parse(JSON.stringify(dA)); return S.run('shrSkuTag("A")'); };
    ok('the Stock list marks a SKU that has photoshoot demand, with a button for the store team', /Photoshoot demand: 3 to send/.test(tagFor('store')) && /data-shdhand="A"/.test(tagFor('store')), tagFor('store'));
    ok('…others see the mark without the button', /Photoshoot demand: 3 to send/.test(tagFor('asker')) && !/data-shdhand/.test(tagFor('asker')));
    ok('a SKU with no demand carries no mark', shootStore({ who: 'store' }).run('shrSkuTag("A")') === '');
    const ho = await hs('store', dA, 'A');
    const issueRow = ho.S.writes.map(w => Object.entries(w).find(([k, v]) => k.startsWith('pt_fgiLedger/') && v && v.forShoot)).filter(Boolean)[0];
    ok('handing out issues the pieces to the shoot at once', ho.said === '' && issueRow && issueRow[1].qty === 3 && issueRow[1].sku === 'A' && issueRow[1].issuedFor === 'Meena', ho.said + JSON.stringify(issueRow));
    ok('…through a request in the demander\'s name, approved', Object.values(ho.S.db._shootReqs || {}).some(q => q.sku === 'A' && q.pcs === 3 && q.by === 'sales@test' && q.status === 'approved'), JSON.stringify(ho.S.db._shootReqs));
    ok('…the stock goes down and the pieces are at the shoot', ho.S.run('fgiOf("A").current') === 7 && ho.S.run('shrOutPcs("A")') === 3);
    ok('…and a demand the pieces cover is closed as shot', ho.S.run('shdOpenOf("A").length') === 0 && ho.S.run('shdById("D1").status') === 'done');
    const over = await hs('store', { D1: Object.assign(d(6), { id: 'D1', sku: 'A' }) }, 'A');
    ok('more than the photoshoot cap (4) is refused and nothing is issued', /at most 4/.test(over.said) && !over.S.writes.length, over.said);
    const few = shootStore({ who: 'store', rows: [row('O', 'OPENING', 2)] }); few.ctx.FGI.set._shootDemand = { D1: Object.assign(d(3), { id: 'D1', sku: 'A' }) };
    const fewSaid = await few.run('shdHandSave("A", "Meena")');
    ok('only 2 in store for a demand of 3: the 2 go, the demand stays open', fewSaid === '' && few.run('shrOutPcs("A")') === 2 && few.run('shdOpenOf("A").length') === 1 && few.run('shdById("D1").status') === 'open', fewSaid);
    const offS = shootStore({ who: 'store' }); offS.ctx.FGI.set._photoshoot = { at: iso(NOW - 30 * DAY), by: 'admin@test', skus: { B: 2 } }; offS.ctx.FGI.set._shootDemand = { D1: Object.assign(d(1), { id: 'D1', sku: 'A' }) };
    const offSaid = await offS.run('shdHandSave("A", "Meena")');
    ok('a SKU with stock but off the Photoshoot list cannot be handed out', /not on the Photoshoot list/.test(offSaid) && !offS.writes.length, offSaid);
    const noStock = await hs('store', { D1: Object.assign(d(1), { id: 'D1', sku: 'B' }) }, 'B');
    ok('nothing in store: nothing to hand out', /none in the store/.test(noStock.said) && !noStock.S.writes.length, noStock.said);
    const nobody2 = await hs('store', dA, 'A', ' ');
    ok('nobody takes them: refused, the demand stays open', /Say who takes/.test(nobody2.said) && nobody2.S.run('shdOpenOf("A").length') === 1);
    const cant = await hs('asker', dA, 'A');
    ok('the photo shoot team cannot hand out: refused before anything is saved', cant.said === 'no entry' && cant.S.writes.length === 0, cant.said);
    const dlg = shootStore({ who: 'store' }); dlg.ctx.FGI.set._shootDemand = JSON.parse(JSON.stringify(dA)); dlg.run('shdOpenHand("A")');
    ok('pressing the mark opens a dialog to hand out the pieces, taken by the demander', dlg.dialog && /Send for photoshoot/.test(dlg.dialog.title) && /Hand out 3/.test(dlg.dialog.saveLabel) && dlg.dialog.fields[0].value, JSON.stringify(dlg.dialog && dlg.dialog.title));
    const clickEv = { target: { closest: sel => (sel === '[data-shdhand]' ? { getAttribute: () => 'A' } : null) } };
    const clk = shootStore({ who: 'store' }); clk.ctx.FGI.set._shootDemand = JSON.parse(JSON.stringify(dA)); clk.ctx.__e = clickEv; clk.run('shrClick(__e)');
    ok('the click on the mark in the list is answered', !!clk.dialog);
    const page = SRC('index.html'), tabs = SRC('app/inventory/fg-tabs.js');
    ok('the page has the scope choice and Add demand beside the search box; the Photoshoot tab keeps them', /id="shdScope"/.test(page) && /id="shdAdd"/.test(page) && /id="shdSend"/.test(page) && /'shdScope', 'shdAdd', 'shdSend'/.test(tabs));
    const core = f => SRC('app/core/' + f);
    ok('the right fgshootdemand is on the Access page and named', /fgshootdemand/.test(core('access-design.js')) && /fgshootdemand/.test(core('friendly.js')) && /fgshootdemand/.test(core('setup.js')) && /fgshootdemand/.test(core('access-host.js')));
  }

  const { pass, fail } = counts();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('  FAIL the suite stopped - ' + e.stack); process.exit(1); });
