/* PHOTOSHOOT PIECES (3 Dec): the pieces each SKU keeps for the photo shoot, given out first on the India store stock list.
 *   node tests/photoshoot-test.js     (teeth/teeth-photoshoot.js breaks the rules on purpose; the suite must fail each time)
 * Loads src/app/inventory/fg-photoshoot.js into the made-up India store of the store-alloc suite. */
const { same, whole, appFile, NOW, iso, row, store, split, counts, check: ok } = require('./india-store-harness');

const fs = require('fs'), path = require('path');
const DAY = 24 * 3600000;
/* masters: { SKU: Master Database row }; node: the saved list; opts go to the store. */
function shootStore(o) {
  o = o || {};
  const S = store(Object.assign({ testSite: true, web: 0, lines: [], need: { SP: [0, 0, 0], CPC: [0, 0, 0] }, rows: [row('O', 'OPENING', 10)] }, o));
  const masters = o.masters || {};
  S.ctx.fgiMaster = sku => masters[String(sku).toUpperCase()] || {};
  S.ctx.fgiNum = n => Number(n) || 0;
  S.run(appFile('inventory/fg-photoshoot-list.js'));
  S.run(appFile('inventory/fg-photoshoot.js'));
  if (o.list) S.ctx.FGI.set._photoshoot = o.list;
  if (o.allot) S.ctx.FGI.set._photoshootAllot = Object.fromEntries(Object.entries(o.allot).map(([k, pcs]) => [k, { pcs, at: iso(NOW - DAY), by: 'staff@test' }]));
  /* the database holds what the screen holds, so a save that reads them again finds the same */
  S.db._photoshoot = S.ctx.FGI.set._photoshoot;
  S.db._photoshootAllot = S.ctx.FGI.set._photoshootAllot;
  return S;
}
const list = (skus, at) => ({ at: iso(at || NOW - 30 * DAY), by: 'admin@test', skus });

(async () => {
  console.log('== the switch ==');
  {
    const on = o => shootStore(o).run('shootOn()');
    ok('on by itself on the test website', on({ ls: null }) === true);
    ok('on away from the test website too (5 Dec: on for everybody)', on({ testSite: false }) === true);
    ok('turned off for one computer', (() => { const S = shootStore({}); S.saved.shootHold = '0'; return S.run('shootOn()'); })() === false);
    ok('turned on for one computer', (() => { const S = shootStore({ testSite: false }); S.saved.shootHold = '1'; return S.run('shootOn()'); })() === true);
    ok('needs the store shares on', on({ ls: '0' }) === false);
    ok('on by default on the real live site (5 Dec)', on({ testSite: false, mode: 'live' }) === true);
    ok('live, a computer that says 0 keeps it off', (() => { const S = shootStore({ testSite: false, mode: 'live' }); S.saved.shootHold = '0'; return S.run('shootOn()'); })() === false);
    ok('live, a computer that says 1 has it on', (() => { const S = shootStore({ testSite: false, mode: 'live' }); S.saved.shootHold = '1'; return S.run('shootOn()'); })() === true);
    ok('live, still needs the store shares on', on({ testSite: false, mode: 'live', ls: '0' }) === false);
    ok('on on a non-live site such as UAT, same as the test website', on({ testSite: false, mode: 'uat' }) === true);
    ok('a browser that blocks saved settings uses the default, and says so', (() => { const S = shootStore({ lsBlocked: true }); return S.run('shootOn()') === true && S.warns.some(w => /Photoshoot pieces/.test(w)); })());
    ok('off: no pieces are kept', shootStore({ ls: '0', list: list({ A: 2 }), allot: { A: 2 } }).run('shootPcs("A")') === 0);
    const same10 = { ls: '0', web: 0, lines: [], need: { SP: [0, 0, 0], CPC: [0, 0, 0] }, rows: [row('O', 'OPENING', 10)] };
    ok('off: the stock list is as before', same(shootStore(Object.assign({ list: list({ A: 2 }), allot: { A: 2 } }, same10)).shares(), store(same10).shares()));
  }

  console.log('== which products are shot ==');
  {
    const S = shootStore({});
    const shot = (articleType, subtype, size) => S.run(`shootProductOf(${JSON.stringify({ articleType, subtype, size })})`);
    ok('rectangle tablecloth 60x90 and 70x108', shot('Tablecloth', 'Rectangular Tablecloth', '60x90') && shot('Tablecloth', 'Rectangular Tablecloth', '70x108'));
    ok('…not the other sizes', !shot('Tablecloth', 'Rectangular Tablecloth', '60x120') && !shot('Tablecloth', 'Rectangular Tablecloth', '72x160'));
    ok('a round tablecloth only in 90', shot('Tablecloth', 'Ruffle Round Tablecloth', '90 Round') && !shot('Tablecloth', 'Round Tablecloth', '60 Round'));
    ok('a pillow in 20x20, and 12x20 written either way round', shot('Pillow', 'Ruffle Pillow Cover', '20x20') && shot('Pillow', 'Ruffle Pillow Cover', '20X12') && !shot('Pillow', 'Piping Pillow Cover', '18x18'));
    ok('runner 16x90, napkin 18x18, placemat 15 round, tree skirt 60 round',
      shot('Table Runner', '', '16x90') && shot('Napkin', 'Plain Napkin', '18x18') && shot('Placemat', 'Embroidery Placemat', '15 Round') && shot('Tree Skirt', 'Round Tree Skirt', '60 Round'));
    ok('Dish Cloth, Kitchen Towel, Border Napkin and lampshades in every size',
      shot('Dish Cloth', '', '12x12') && shot('Kitchen Towel', '', '16x28') && shot('Napkin', 'Border Napkin', '20x20') && shot('Lamp Shades', 'Small Lampshade', '4x6x5') && shot('', 'Big Lampshade', '7x10x13'));
    ok('a product that is not shot', !shot('Quilt', 'King Quilt', '96x106') && !shot('', '', ''));
  }

  console.log('== the cap ==');
  {
    const cap = (key, node, master, now) => shootStore({}).run(`shootCap(${JSON.stringify(key)}, ${JSON.stringify(node)}, ${JSON.stringify(master)}, ${now})`);
    const cloth = added => ({ articleType: 'Tablecloth', subtype: 'Rectangular Tablecloth', size: '60x90', addedAt: added === undefined ? undefined : iso(added) });
    const l = list({ A: 2 });
    ok('on the list: the most it says', cap('A', l, {}, NOW) === 2 && cap('A', list({ A: 3 }), {}, NOW) === 3);
    ok('not on the list and not new: no cap', cap('B', l, {}, NOW) === 0);
    ok('a new shoot-size product: 4 for its first 3 months', cap('B', l, cloth(NOW - 10 * DAY), NOW) === 4 && cap('B', l, cloth(NOW - 89 * DAY), NOW) === 4);
    ok('…then 2, from the 91st day', cap('B', l, cloth(NOW - 91 * DAY), NOW) === 2);
    ok('…also when it is on the list at 2', cap('A', l, cloth(NOW - 10 * DAY), NOW) === 4 && cap('A', l, cloth(NOW - 120 * DAY), NOW) === 2);
    ok('a new product that is not shot has no cap', cap('B', l, { articleType: 'Quilt', subtype: 'King Quilt', size: '96x106', addedAt: iso(NOW) }, NOW) === 0);
    ok('a new Dish Cloth has 4, any size', cap('B', l, { articleType: 'Dish Cloth', size: '12x12', addedAt: iso(NOW - DAY) }, NOW) === 4);
    ok('a SKU with no date added is not new', cap('B', l, cloth(), NOW) === 0);
    ok('an unreadable date is not new', cap('B', l, Object.assign(cloth(), { addedAt: 'soon' }), NOW) === 0);
    ok('no list at all: no cap', cap('A', undefined, {}, NOW) === 0);
  }

  console.log('== pieces already used ==');
  {
    const S = shootStore({});
    const used = (rows, since) => S.run(`shootUsed("A", ${JSON.stringify(rows)}, ${since})`);
    const shoot = (qty, over) => row('S', 'ISSUE', qty, Object.assign({ forShoot: true }, over));
    ok('issued for the shoot comes off', used([shoot(1), shoot(1)], 0) === 2);
    ok('an ordinary issue does not', used([row('I', 'ISSUE', 5), row('F', 'FBA', 5, { forShoot: true })], 0) === 0);
    ok('another SKU does not', used([shoot(1, { sku: 'B' })], 0) === 0);
    ok('before the pieces were allotted does not', used([shoot(1, { createdAt: iso(NOW - 40 * DAY) })], NOW - 30 * DAY) === 0);
    ok('on the day they were allotted does', used([shoot(1, { createdAt: iso(NOW - 30 * DAY) })], NOW - 30 * DAY) === 1);
  }

  console.log('== on an open FBA list (5 Dec, CPCN003) ==');
  {
    /* 60 pieces in stock, all of them on one open FBA list; the SKU is on the Photoshoot list at 2 */
    const withList = qty => {
      const S = shootStore({ list: list({ A: 2 }), rows: [row('O', 'OPENING', 60)] });
      if (qty) {
        S.run(appFile('inventory/fba-lists.js')); S.saved.fbaList = '1';
        const L = { L: { store: 'CPC', lane: 'air', status: 'open', lines: { A: { sku: 'A', qty, packed: 0 } } } };
        S.db._fbaLists = JSON.parse(JSON.stringify(L)); S.ctx.FGI.set._fbaLists = JSON.parse(JSON.stringify(L));
      }
      return S.shares();
    };
    const none = withList(0), all = withList(60), part = withList(30);
    ok('no list: the shoot gets its 2', none.photo === 2, JSON.stringify(none));
    ok('every piece on an open list: the shoot still gets its 2 (it used to get 0)', all.photo === 2, JSON.stringify(all));
    ok('…and the list keeps the rest, 58', all.listed === 58, JSON.stringify(all));
    ok('half on a list: the shoot gets 2, the list 30', part.photo === 2 && part.listed === 30, JSON.stringify(part));
    ok('the shares still add up to the stock', [none, all, part].every(x => x.photo + x.custom + x.air + x.sea + x.awd + x.excess + (x.listed || 0) === 60));
  }

  console.log('== on the stock list ==');
  {
    const L = list({ A: 2 }), got = (o, current) => shootStore(Object.assign({ list: L }, o));
    ok('a listed SKU is allotted its cap by itself', same(got({}).shares(), split(2, 0, 0, 0, 0, 8)) && got({}).run('shootPcs("A")') === 2);
    ok('a listed SKU with no stock shows nothing, and fills first when stock comes', same(got({}).shares(0), split(0, 0, 0, 0, 0, 0)) && same(got({}).shares(1), split(1, 0, 0, 0, 0, 0)));
    ok('auto: issued for the shoot since the list was loaded comes off', got({ rows: [row('O', 'OPENING', 10), row('S', 'ISSUE', 1, { forShoot: true, createdAt: iso(NOW - 3 * DAY) })] }).run('shootPcs("A")') === 1);
    ok('auto: issued before the list was loaded does not', got({ rows: [row('O', 'OPENING', 10), row('S', 'ISSUE', 2, { forShoot: true, createdAt: iso(NOW - 40 * DAY) })] }).run('shootPcs("A")') === 2);
    ok('staff can keep fewer', got({ allot: { A: 1 } }).run('shootPcs("A")') === 1 && same(got({ allot: { A: 1 } }).shares(), split(1, 0, 0, 0, 0, 9)));
    ok('staff can keep none', got({ allot: { A: 0 } }).run('shootPcs("A")') === 0 && same(got({ allot: { A: 0 } }).shares(), split(0, 0, 0, 0, 0, 10)));
    const S = got({ allot: { A: 2 } });
    ok('allotted by staff: Photoshoot first, then the rest as before', same(S.shares(), split(2, 0, 0, 0, 0, 8)), JSON.stringify(S.shares()));
    ok('short stock goes to the shoot first', same(S.shares(1), split(1, 0, 0, 0, 0, 0)));
    ok('no stock, none shown', same(S.shares(0), split(0, 0, 0, 0, 0, 0)));
    ok('stock accepted later fills the allotment first', same(S.shares(1), split(1, 0, 0, 0, 0, 0)) && same(S.shares(2), split(2, 0, 0, 0, 0, 0)) && same(S.shares(3), split(2, 0, 0, 0, 0, 1)));
    ok('the shoot is served before Custom', same(got({ allot: { A: 2 }, lines: [{ orderNo: 'B2B-1', sku: 'A', qty: 9 }] }).shares(), split(2, 8, 0, 0, 0, 0)));
    ok('an allotment above the cap counts only the cap', got({ allot: { A: 9 } }).run('shootPcs("A")') === 2);
    ok('a SKU with no cap shows nothing, allotted or not', shootStore({ allot: { A: 2 } }).run('shootPcs("A")') === 0 && shootStore({}).run('shootPcs("A")') === 0);
    ok('a different SKU being allotted does not change this one', got({ allot: { B: 0 } }).run('shootPcs("A")') === 2);
    const after = got({ allot: { A: 2 }, rows: [row('O', 'OPENING', 10), row('S', 'ISSUE', 1, { forShoot: true })] });
    ok('one issued for the shoot: one piece left', after.run('shootPcs("A")') === 1);
    ok('both issued: nothing left', got({ allot: { A: 2 }, rows: [row('O', 'OPENING', 10), row('S', 'ISSUE', 2, { forShoot: true })] }).run('shootPcs("A")') === 0);
    ok('issued before the allotment does not count against it', got({ allot: { A: 2 }, rows: [row('O', 'OPENING', 10), row('S', 'ISSUE', 2, { forShoot: true, createdAt: iso(NOW - 3 * DAY) })] }).run('shootPcs("A")') === 2);
    const fresh = shootStore({ masters: { A: { articleType: 'Dish Cloth', size: '12x12', addedAt: iso(NOW - 5 * DAY) } } });
    ok('a new product is allotted 4 by itself', fresh.run('shootPcs("A")') === 4);
    const lapsed = shootStore({ masters: { A: { articleType: 'Dish Cloth', size: '12x12', addedAt: iso(NOW - 100 * DAY) } }, allot: { A: 4 } });
    ok('…after its first months the cap falls to 2', lapsed.run('shootPcs("A")') === 2);
    const usedNew = shootStore({ masters: { A: { articleType: 'Dish Cloth', size: '12x12', addedAt: iso(NOW - 5 * DAY) } }, rows: [row('O', 'OPENING', 10), row('S', 'ISSUE', 3, { forShoot: true, createdAt: iso(NOW - 2 * DAY) })] });
    ok('a new product counts issues since it was added', usedNew.run('shootPcs("A")') === 1);
  }

  console.log('== allotting ==');
  {
    const S = shootStore({});
    const why = (want, cap) => S.run(`shootAllotWhy("A", ${want}, ${cap})`);
    ok('up to the cap is fine, 0 too', why(2, 2) === '' && why(1, 2) === '' && why(0, 2) === '');
    ok('above the cap is refused with the cap', /at most 2 piece\(s\) for the photo shoot, not 3/.test(why(3, 2)), why(3, 2));
    ok('a SKU with no cap is refused, saying why', /not on the Photoshoot list/.test(why(1, 0)));
    ok('a half piece or a minus is refused', why(1.5, 2) !== '' && why(-1, 2) !== '' && why(NaN, 2) !== '');
  }
  {
    const allot = async (o, sku, pcs) => {
      const S = shootStore(Object.assign({ list: list({ A: 2 }), masters: { A: { sku: 'A', articleType: 'Pillow', subtype: 'Ruffle Pillow Cover', size: '20x20' } } }, o));
      S.ctx.fgiCanEntry = () => !(o && o.noEntry);
      S.ctx.ptOpenDialog = cfg => { S.dialog = cfg; };
      S.box('fgMsg');
      S.run('shootOpenAllot()');
      if (!S.dialog) return { S, said: 'no dialog' };
      return { S, said: await S.dialog.onSave({ sku, pcs }) };
    };
    const good = await allot({}, 'a', 2);
    ok('store staff allot; it is kept and counts', good.said === '' && good.S.run('shootPcs("A")') === 2 && good.S.ctx.FGI.set._photoshootAllot.A.pcs === 2);
    ok('…saved at its own place, with who and when', !!good.S.writes[0]['pt_fgiSettings/_photoshootAllot/A'] && good.S.ctx.FGI.set._photoshootAllot.A.by === 'store@test');
    ok('above the cap is refused, nothing saved', /at most 2/.test((await allot({}, 'A', 3)).said) && (await allot({}, 'A', 3)).S.writes.length === 0);
    ok('a SKU not in the Master is refused', /not in the Master/.test((await allot({}, 'ZZ', 1)).said));
    ok('a SKU off the list is refused', /not on the Photoshoot list/.test((await allot({ masters: { Q: { sku: 'Q' } } }, 'Q', 1)).said));
    ok('0 keeps a SKU out of the shoot, and is remembered', (await (async () => { const r = await allot({}, 'A', 0); return r.said === '' && r.S.run('shootPcs("A")') === 0 && r.S.ctx.FGI.set._photoshootAllot.A.pcs === 0; })()));
    ok('blank puts a SKU back to its cap', (await (async () => { const r = await allot({ allot: { A: 0 } }, 'A', ''); return r.said === '' && r.S.run('shootPcs("A")') === 2 && r.S.ctx.FGI.set._photoshootAllot.A === undefined && r.S.writes[0]['pt_fgiSettings/_photoshootAllot/A'] === null; })()));
    ok('only store staff: no dialog opens', (await allot({ noEntry: true }, 'A', 1)).said === 'no dialog');
    const offline = await allot({ writeFails: true }, 'A', 2);
    ok('a failed save says nothing was changed and keeps the old state', /Nothing was changed/.test(offline.said) && offline.S.ctx.FGI.set._photoshootAllot === undefined);
  }

  console.log('== issuing for the shoot ==');
  {
    const S = shootStore({ list: list({ A: 2 }), allot: { A: 2 } });
    const why = (qty, shoot) => S.run(`fgaIssueRefusal([{ sku: "A", qty: ${qty}, orders: [], shoot: ${!!shoot} }])`);
    ok('a shoot issue up to its pieces goes through', why(2, true) === '' && why(1, true) === '');
    ok('…more than its pieces is refused, saying how many', /keeps 2 piece\(s\) for the photo shoot, not 3/.test(why(3, true)), why(3, true));
    ok('with the SKU kept out of the shoot, a shoot issue is refused', /keeps 0 piece/.test(shootStore({ list: list({ A: 2 }), allot: { A: 0 } }).run('fgaIssueRefusal([{ sku: "A", qty: 1, orders: [], shoot: true }])')));
    ok('a shoot issue is not stopped by Custom orders', shootStore({ list: list({ A: 2 }), allot: { A: 2 }, lines: [{ orderNo: 'B2B-1', sku: 'A', qty: 9 }] }).run('fgaIssueRefusal([{ sku: "A", qty: 2, orders: [], shoot: true }])') === '');
    ok('an ordinary issue cannot take the shoot pieces', why(9, false) !== '' && why(8, false) === '', why(9, false));
    ok('FBA cannot take them either', S.run('fgaFbaShare("A", 10, fgiHoldNode(), fgaBook())') === 0);
    const out = shootStore({});
    out.run(whole('orders/vendor-holdings.js', 'fgiOutOrderCheck'));
    const r = out.run('fgiOutOrderCheck({ sku: "A", qty: 2, type: "ISSUE", order: "__shoot" })');
    ok('the form marks the row for the shoot, with no order', !r.err && r.fields.forShoot === true && r.fields.noOrderWhy === 'Photo shoot' && !r.fields.orders, JSON.stringify(r));
    const plain = out.run('fgiOutOrderCheck({ sku: "A", qty: 2, type: "ISSUE", order: "__none", why: "sample" })');
    ok('a sample is not marked for the shoot', plain.fields.forShoot === undefined && plain.fields.noOrderWhy === 'sample');
  }

  console.log('== the Issue to photoshoot box ==');
  {
    const give = async (v, o) => {
      const S = shootStore(Object.assign({ list: list({ A: 2 }), masters: { A: { sku: 'A' } } }, o));
      /* o.dbAllot / o.dbList: what another admin saved since this screen was opened (the screen still shows the old figures) */
      if (o && o.dbAllot) S.db._photoshootAllot = Object.fromEntries(Object.entries(o.dbAllot).map(([k, pcs]) => [k, { pcs, at: iso(NOW - DAY), by: 'other@test' }]));
      if (o && o.dbList) S.db._photoshoot = o.dbList;
      S.ctx.FGI_NO_ENTRY = 'no entry';
      S.box('fgMsg');
      S.run(whole('inventory/fg-other-movements.js', 'fgiOutCheck') + whole('orders/vendor-holdings.js', 'fgiOutOrderCheck'));
      const said = await S.run('shootIssueSave(' + JSON.stringify(Object.assign({ sku: 'A', pcs: '2', who: 'Meena', why: 'Winter shoot' }, v)) + ')');
      return { S, said, rec: S.writes.map(w => w['pt_fgiLedger/ISS-new']).filter(Boolean)[0] };
    };
    const good = await give({});
    ok('pieces up to what is kept are issued, with one ledger row', good.said === '' && good.S.writes.length === 1, good.said);
    ok('…marked for the shoot, with who took it and why, and no order', good.rec.forShoot === true && good.rec.txnType === 'ISSUE' && good.rec.issuedFor === 'Meena'
      && good.rec.reason === 'Winter shoot' && good.rec.qty === 2 && !good.rec.orders && good.rec.noOrderWhy === 'Photo shoot', JSON.stringify(good.rec));
    ok('…and they come off the pieces kept', good.S.run('shootPcs("A")') === 0);
    const more = await give({ pcs: '3' });
    ok('more than are kept is refused, nothing saved', /keeps 2 piece/.test(more.said) && more.S.writes.length === 0, more.said);
    ok('pieces must be a whole number of 1 or more', /how many pieces/.test((await give({ pcs: '0' })).said) && /how many pieces/.test((await give({ pcs: '' })).said));
    const fraction = await give({ pcs: '2.5' }), junk = await give({ pcs: '1abc' });
    ok('2.5 or 1abc pieces are refused with a clear message, not read as 2 or 1', /whole number/.test(fraction.said) && /whole number/.test(junk.said) && !fraction.S.writes.length && !junk.S.writes.length, fraction.said + ' | ' + junk.said);
    ok('somebody must take them', /Say who/.test((await give({ who: ' ' })).said));
    ok('a purpose is needed', /which shoot or why/.test((await give({ why: '' })).said));
    ok('a SKU outside the Master Database is refused', /not in the Master Database/.test((await give({ sku: 'ZZ' })).said));
    ok('a SKU with its pieces allotted to 0 is refused', /keeps 0 piece/.test((await give({}, { allot: { A: 0 } })).said));
    const other = [row('O', 'OPENING', 10), row('S', 'ISSUE', 2, { forShoot: true, createdAt: iso(NOW - 1000) })];
    const busy = await give({}, { lineHold: true, later: other });
    ok('another PC issued the same shoot pieces at the same moment: told so, its row taken away', /Another PC issued the same pieces first/.test(busy.said) && busy.S.patches.some(p => p['pt_fgiLedger/ISS-new'] === null), busy.said);
    const alone = await give({}, { lineHold: true, later: [row('O', 'OPENING', 10)] });
    ok('nobody else: the issue stands', alone.said === '' && !alone.S.patches.some(p => p['pt_fgiLedger/ISS-new'] === null), alone.said);
    const reserved = await give({}, { dbAllot: { A: 0 } });
    ok('another admin kept the pieces out of the shoot since this screen was opened: the save reads that again and refuses', /keeps 0 piece/.test(reserved.said) && reserved.S.writes.length === 0, reserved.said);
    const cut = await give({}, { dbList: list({ A: 1 }) });
    ok('…and a list another admin replaced counts too', /keeps 1 piece/.test(cut.said) && cut.S.writes.length === 0, cut.said);
    const quiet = shootStore({ ls: '0', list: list({ A: 2 }), allot: { A: 2 } });
    quiet.db._photoshootAllot = { A: { pcs: 0, at: iso(NOW - DAY), by: 'other@test' } };
    await quiet.run('shootReread()');
    ok('switch off: nothing is read again, the screen keeps its figures', quiet.ctx.FGI.set._photoshootAllot.A.pcs === 2);
    const down = await give({}, { unread: '_photoshoot' });
    ok('the list cannot be read again: nothing is saved, and it says why', /could not be checked/.test(down.said) && down.S.writes.length === 0, down.said);
    const offline = await give({}, { writeFails: true });
    ok('a failed save says nothing was changed and keeps no row', /Nothing was changed/.test(offline.said) && !offline.S.ctx.FGI.rows.some(r => r.forShoot));
    ok('only somebody who may enter stock', await (async () => { const S = shootStore({ list: list({ A: 2 }), masters: { A: { sku: 'A' } } }); S.ctx.fgiCanEntry = () => false; S.ctx.FGI_NO_ENTRY = 'no entry'; return S.run('shootIssueSave({ sku: "A", pcs: "1", who: "M", why: "w" })'); })() === 'no entry');
    ok('the Stock entry box no longer has a Photo shoot choice', !/__shoot/.test(fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'inventory', 'fg-other-movements.js'), 'utf8')));
    ok('the button is on the Issue tab', /key: 'issue'[^]*?'fgShootIssue'[^]*?key: 'send'/.test(fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'inventory', 'fg-tabs.js'), 'utf8'))
      && /id="fgShootIssue"/.test(fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8')));
  }

  console.log('== the list ==');
  {
    const S = shootStore({});
    const parse = t => JSON.parse(JSON.stringify(S.run(`shootParse(${JSON.stringify(t)})`)));
    ok('SKU and pieces, tab or comma', same(parse('rcne508\t3\nCPC-01,2').skus, { RCNE508: 3, 'CPC-01': 2 }) || same(Object.values(parse('rcne508\t3\nCPC-01,2').skus), [3, 2]));
    ok('"2 Units" as the sheet writes it', Object.values(parse('A\t2 Units').skus)[0] === 2);
    ok('pieces left out: the usual 2', Object.values(parse('A').skus)[0] === 2);
    ok('the header line and blank lines are skipped', Object.keys(parse('SKU\tInv\n\nA\t2\n').skus).length === 1);
    ok('a line it cannot read is named', same(parse('A B\t2').bad, ['A B\t2']) && same(parse('A\t-1').bad, ['A\t-1']));
    ok('a SKU twice keeps the last', Object.values(parse('A\t2\nA\t5').skus)[0] === 5);
  }
  {
    const save = async o => {
      const S = shootStore(o);
      S.ctx.ptOpenDialog = cfg => { S.dialog = cfg; };
      S.box('fgMsg');
      S.run('shootOpenList()');
      if (!S.dialog) return { S, said: 'no dialog' };
      S.box('shootText').value = (o && o.text) || 'A\t2\nB\t2';
      return { S, said: await S.dialog.onSave() };
    };
    const good = await save({});
    ok('an admin saves the list; it is kept and used', good.said === '' && good.S.writes.length === 1 && Object.keys(good.S.ctx.FGI.set._photoshoot.skus).length === 2);
    ok('…at its own place, with who and when', !!good.S.writes[0]['pt_fgiSettings/_photoshoot'] && good.S.ctx.FGI.set._photoshoot.by === 'store@test');
    const notAdmin = await save({ admin: false });
    ok('only an admin: no dialog opens', notAdmin.said === 'no dialog' && notAdmin.S.writes.length === 0);
    const offline = await save({ writeFails: true });
    ok('a failed save says nothing was changed, and keeps the old list', /Nothing was changed/.test(offline.said) && offline.S.ctx.FGI.set._photoshoot === undefined);
    ok('an unreadable line is refused, nothing saved', /Could not read 1 line/.test((await save({ text: 'A B\t2' })).said));
    ok('an empty paste is refused', /empty/.test((await save({ text: '\n' })).said));
  }
  console.log('== the caps fixed in the code ==');
  {
    const cap = (sku, o) => shootStore(o).run('shootCap(shpHoldKey("' + sku + '"), shootListNode(), {}, Date.now())');
    ok('the sheet\x27s SKUs are capped with no list saved', cap('RCNE508') === 2 && cap('CPC011-06') === 2);
    ok('a SKU not on the sheet has no cap', cap('NOT-ON-THE-SHEET') === 0);
    ok('the sheet has 1,302 SKUs, 2 pieces each', shootStore({}).run('Object.keys(SHOOT_FIXED_SKUS).length') === 1302
      && shootStore({}).run('Object.values(SHOOT_FIXED_SKUS).every(n => n === 2)') === true);
    ok('the two sheet rows with a space are left out', shootStore({}).run('Object.keys(SHOOT_FIXED_SKUS).every(k => !/\s/.test(k))') === true);
    ok('a list an admin saved replaces the fixed one', cap('RCNE508', { list: list({ ZZ: 3 }) }) === 0 && cap('ZZ', { list: list({ ZZ: 3 }) }) === 3);
    ok('the stock list keeps 2 of a sheet SKU with no list saved', shootStore({ masters: { RCNE508: {} } }).run('shootPcs("RCNE508")') === 2);
  }
  const { pass, fail } = counts();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('  FAIL the suite stopped - ' + e.stack); process.exit(1); });
