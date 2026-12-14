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
  S.run(appFile('inventory/fg-photoshoot-list.js') + appFile('inventory/fg-photoshoot.js') + appFile('inventory/fg-shoot-requests.js'));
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
    ok('the count line is for the whole list', /2 SKU\(s\) can be shot · 1 piece\(s\) at the shoot · 1 request\(s\) waiting/.test(L.box('fgMsg').textContent), L.box('fgMsg').textContent);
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
    ok('the file is built in, after the photoshoot pieces', /inventory\/fg-photoshoot\.js\r?\ninventory\/fg-shoot-requests\.js/.test(SRC('app/ORDER')));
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

  const { pass, fail } = counts();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('  FAIL the suite stopped - ' + e.stack); process.exit(1); });
