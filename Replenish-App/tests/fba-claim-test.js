/* FBA DISPATCH: Return, Ship and Ship from Excel on the same dispatch (fba-ship-excel.js, fba-dispatch.js).
 *   - two PCs acting on the same open pieces: only one wins (a hold taken with a compare-and-set before the decision);
 *   - a Return pressed again after its answer was lost does not return the pieces twice;
 *   - a typed piece count must be a whole number: 2.7 or 3abc is refused, not cut down;
 *   - a shipment file with a real Excel date is read, not refused.
 *   node tests/fba-claim-test.js      (teeth: node tests/teeth/teeth-fgfix.js) */
const vm = require('vm');
const { whole, line, between, suite, copy, tick, DATE_RULES } = require('./fgfix-load');
const { ok, done } = suite();

const CODE = () => DATE_RULES()
  + line('inventory/fg-change-remove.js', 'const fgiRowId') + line('inventory/fg-change-remove.js', 'const fgiDmy') + line('inventory/finished-goods.js', 'const fgiNum')
  + line('core/gates.js', 'const obUC') + line('inventory/amazon-listing-status.js', 'const lstKey') + whole('core/history.js', 'ptSame')
  + line('inventory/fba-dispatch.js', 'const fbaLegacy') + between('inventory/fba-dispatch.js', 'const FBA_PILL = ', 'const FBA_PILL_ON') + whole('inventory/fba-dispatch.js', 'fbaState')
  + whole('inventory/fba-dispatch.js', 'fbaSkipText') + whole('inventory/fba-dispatch.js', 'fbaForget') + whole('inventory/fba-dispatch.js', 'fbaMerge')
  + between('inventory/fba-dispatch.js', 'const FBA_LEDGER', '/** Accept these dispatches')
  + whole('inventory/fg-receive-excel.js', 'fgsDate') + whole('inventory/fg-receive-excel.js', 'fgsRealDay')
  + whole('inventory/fba-ship-excel.js', 'fbaShipOpen')
  + between('inventory/fba-ship-excel.js', '/* One key for each Ship or Return box', '/** A shipment an FBA list made')
  + whole('inventory/fba-ship-excel.js', 'fbaReturnSave') + whole('inventory/fba-ship-excel.js', 'fbaReturnPlan') + whole('inventory/fba-ship-excel.js', 'fbaFirstPressStands')
  + between('inventory/fba-ship-excel.js', '/** A shipment-file date as YYYY-MM-DD', 'async function fbaShipXlFile(')
  + '({ fbaShipOpen, fbaShipSave, fbaReturnOpen, fbaReturnSave, fbaShipXlRun, fbaShipXlIso, fbaReturnRec });';

/* The database: a path → record map, with the same compare-and-set the real one gives (the answer is a tick later, the check and the write are one step). */
function database(rows) {
  const map = new Map(rows.map(r => [r._id ? 'pt_fgiLedger/' + r._id : '', r]));
  const db = { map, patches: [], lostReply: false };
  db.get = async path => { await tick(); return map.has(path) ? copy(map.get(path)) : null; };
  db.cas = async (path, expect, next) => {
    await tick();
    if (JSON.stringify(map.has(path) ? map.get(path) : null) !== JSON.stringify(expect == null ? null : expect)) return 'changed';
    map.set(path, copy(next)); return '';
  };
  db.patch = async updates => {
    await tick();
    db.patches.push(copy(updates));
    Object.entries(updates).forEach(([k, v]) => {
      const m = k.match(/^(pt_fgiLedger\/[^/]+)(?:\/(.+))?$/);
      if (!m[2]) { map.set(m[1], copy(v)); return; }
      const rec = map.get(m[1]) || {};
      if (v === null || v === undefined) delete rec[m[2]]; else rec[m[2]] = v;
      map.set(m[1], rec);
    });
    if (db.lostReply) { db.lostReply = false; throw new Error('the answer was lost'); }
    return {};
  };
  db.rec = id => map.get('pt_fgiLedger/' + id);
  db.returns = () => [...map.values()].filter(r => r.txnType === 'FBA_RETURN');
  db.returnedPcs = () => db.returns().reduce((t, r) => t + r.qty, 0);
  return db;
}

/* One PC: its own screen state (rows as it last loaded them, its own boxes) on the shared database. */
function pc(db, email) {
  const boxes = {}, box = id => boxes[id] || (boxes[id] = { value: '', textContent: '', className: '' });
  let n = 0;
  const ctx = {
    console: { warn() {} }, $: box, nf: String, esc: String, ME: { email, admin: true }, FBA_PICK: new Set(), renderFba() {}, wpRefuse: why => why,
    fbaCan: () => true, fgiOf: () => ({ current: 0 }), fgiNewId: p => p + '-' + (++n), ptOpenDialog() {}, fbaListRecordRemoved: async () => false,
    FGI: { rows: [...db.map.values()].map(copy) },
    ptGetFresh: db.get, ptCas: db.cas, ptPatch: db.patch,
  };
  vm.createContext(ctx);
  const api = vm.runInContext(CODE(), ctx);
  const fill = (o) => Object.entries(o).forEach(([k, v]) => { box(k).value = v; });
  return Object.assign({ ctx, box, fill, msg: () => box('fbaMsg').textContent }, api);
}

const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const dispatch = (over) => Object.assign({ _id: 'd1', txnType: 'FBA', sku: 'SKU-A', qty: 10, issuedFor: 'CPC FBA', date: '10/09/2026',
  createdAt: '2026-09-10T05:00:00Z', fbaAcceptedAt: '2026-09-11T05:00:00Z', fbaAcceptedBy: 'fba@test' }, over);
const noHold = rec => !('fbaHoldAt' in rec) && !('fbaHoldBy' in rec);

(async () => {
  console.log('== a Return on one PC and a Ship on another, the same 10 pieces ==');
  {
    const db = database([dispatch()]);
    const A = pc(db, 'anil@test'), B = pc(db, 'bela@test');
    A.fbaReturnOpen(['d1']); A.fill({ fbrQty: '10', fbrReason: 'not in the plan', fbrRemarks: '' });
    B.fbaShipOpen(['d1']); B.fill({ fbsShipment: 'FBA15AAA', fbsDate: today(), fbsQty: '10', fbsReason: '', fbsRemarks: '' });
    const [said, saidB] = await Promise.all([A.fbaReturnSave(['d1']), B.fbaShipSave(['d1'])]);
    const d = db.rec('d1'), shipped = !!d.fbaShippedAt, back = db.returnedPcs();
    ok('either the 10 pieces go back to the store or they ship, never both', (shipped && back === 0) || (!shipped && back === 10), JSON.stringify({ shipped, back, said, saidB }));
    ok('the dispatch agrees with the store: returned pieces on the dispatch = return rows', (d.fbaReturned || 0) === back);
    ok('the PC that lost says why, and no hold is left on the record', noHold(d) && /left alone|already|Nothing/.test(A.msg() + B.msg() + said + saidB), A.msg() + ' | ' + B.msg());
  }

  console.log('== two people returning the same dispatch at once ==');
  {
    const db = database([dispatch()]);
    const A = pc(db, 'anil@test'), B = pc(db, 'bela@test');
    [A, B].forEach(P => { P.fbaReturnOpen(['d1']); P.fill({ fbrQty: '10', fbrReason: 'wrong colour', fbrRemarks: '' }); });
    await Promise.all([A.fbaReturnSave(['d1']), B.fbaReturnSave(['d1'])]);
    ok('one return row, not two, and the dispatch says the same quantity', db.returns().length === 1 && db.returnedPcs() === 10 && db.rec('d1').fbaReturned === 10, JSON.stringify(db.returns()));
  }

  console.log('== a hold that nobody finished ==');
  {
    const ago = ms => new Date(Date.now() - ms).toISOString();
    let db = database([dispatch({ fbaHoldAt: ago(30000), fbaHoldBy: 'cara@test' })]);
    let A = pc(db, 'anil@test'); A.fbaReturnOpen(['d1']); A.fill({ fbrQty: '10', fbrReason: 'x', fbrRemarks: '' });
    const said = await A.fbaReturnSave(['d1']);
    ok('somebody holding it a moment ago: it is left alone and named', /Nothing was returned.*being changed by cara/.test(said) && db.returns().length === 0, said);
    db = database([dispatch({ fbaHoldAt: ago(3 * 60000), fbaHoldBy: 'cara@test' })]);
    A = pc(db, 'anil@test'); A.fbaReturnOpen(['d1']); A.fill({ fbrQty: '10', fbrReason: 'x', fbrRemarks: '' });
    ok('a hold older than 2 minutes frees itself', (await A.fbaReturnSave(['d1'])) === '' && db.returnedPcs() === 10 && noHold(db.rec('d1')));
  }

  console.log('== refused or nothing to do: the hold goes and the record is as it was ==');
  {
    const db = database([dispatch()]);
    const before = JSON.stringify(db.rec('d1'));
    const A = pc(db, 'anil@test'); A.fbaReturnOpen(['d1']); A.fill({ fbrQty: '11', fbrReason: 'x', fbrRemarks: '' });
    ok('more than is open is refused', /Only 10 piece/.test(await A.fbaReturnSave(['d1'])));
    ok('…and the record is exactly as it was', JSON.stringify(db.rec('d1')) === before);
    const S = pc(db, 'anil@test'); S.fbaShipOpen(['d1']); S.fill({ fbsShipment: 'FBA1', fbsDate: today(), fbsQty: '6', fbsReason: '', fbsRemarks: '' });
    ok('shipping fewer with no reason is refused, and nothing is held', /would come back/.test(await S.fbaShipSave(['d1'])) && JSON.stringify(db.rec('d1')) === before);
    db.map.set('pt_fgiLedger/d1', dispatch({ fbaShippedAt: '2026-09-12T00:00:00Z', fbaShipment: 'FBA9' }));
    A.fbaReturnOpen(['d1']); A.fill({ fbrQty: '', fbrReason: 'x', fbrRemarks: '' });
    ok('an already shipped one is left alone, with no hold left', /Nothing was returned.*already shipped/.test(await A.fbaReturnSave(['d1'])) && noHold(db.rec('d1')));
  }

  console.log('== the return row is the same row for the same return ==');
  {
    const db = database([dispatch()]);
    const A = pc(db, 'anil@test'); A.fbaReturnOpen(['d1']); A.fill({ fbrQty: '4', fbrReason: 'damaged', fbrRemarks: '' });
    await A.fbaReturnSave(['d1']);
    const first = db.returns()[0];
    ok('its id is made of the dispatch and what had come back before (none)', first && first._id === 'FBR-D1-0' && first.qty === 4 && db.rec('d1').fbaReturned === 4, JSON.stringify(first));
    A.fbaReturnOpen(['d1']); A.fill({ fbrQty: '3', fbrReason: 'damaged', fbrRemarks: '' });
    await A.fbaReturnSave(['d1']);
    ok('the next return of it starts from 4, so it is another row', db.returns().map(r => r._id).sort().join() === 'FBR-D1-0,FBR-D1-4' && db.returnedPcs() === 7 && db.rec('d1').fbaReturned === 7);
  }

  console.log('== a return whose answer was lost, pressed again ==');
  {
    const db = database([dispatch()]);
    const A = pc(db, 'anil@test'); A.fbaReturnOpen(['d1']); A.fill({ fbrQty: '4', fbrReason: 'damaged', fbrRemarks: '' });
    db.lostReply = true;
    let first = ''; try { first = await A.fbaReturnSave(['d1']); } catch (e) { first = 'threw: ' + e.message; }
    ok('the first press saved, but the person was told it did not', /threw/.test(first) && db.returnedPcs() === 4);
    const again = await A.fbaReturnSave(['d1']);
    ok('pressing again in the same box adds nothing, and says the first press stands', again === '' && db.returns().length === 1 && db.rec('d1').fbaReturned === 4 && /first press already saved/.test(A.msg()), A.msg());
    A.fbaReturnOpen(['d1']); A.fill({ fbrQty: '4', fbrReason: 'damaged', fbrRemarks: '' });
    await A.fbaReturnSave(['d1']);
    ok('a new box opened afterwards is a new return of its own', db.returnedPcs() === 8 && db.returns().length === 2);
  }

  console.log('== shipping fewer: the rest goes back as one row ==');
  {
    const db = database([dispatch()]);
    const A = pc(db, 'anil@test'); A.fbaShipOpen(['d1']); A.fill({ fbsShipment: 'FBA15ZZZ', fbsDate: today(), fbsQty: '7', fbsReason: 'damaged', fbsRemarks: '' });
    ok('it ships', (await A.fbaShipSave(['d1'])) === '');
    const d = db.rec('d1'), back = db.returns();
    ok('3 come back in one row written with the shipment, and the dispatch counts them', back.length === 1 && back[0].qty === 3 && back[0].fbaShipBack === 'FBA15ZZZ' && d.fbaReturned === 3 && d.fbaShipment === 'FBA15ZZZ' && noHold(d), JSON.stringify(back));
  }

  console.log('== a typed piece count must be a whole number ==');
  {
    for (const typed of ['2.7', '3abc', '0', '-1', '1e1', 'abc', '4.0']) {
      const db = database([dispatch()]);
      const before = JSON.stringify(db.rec('d1'));
      const S = pc(db, 'anil@test'); S.fbaShipOpen(['d1']); S.fill({ fbsShipment: 'FBA1', fbsDate: today(), fbsQty: typed, fbsReason: 'because', fbsRemarks: '' });
      const R = pc(db, 'anil@test'); R.fbaReturnOpen(['d1']); R.fill({ fbrQty: typed, fbrReason: 'because', fbrRemarks: '' });
      const s = await S.fbaShipSave(['d1']), r = await R.fbaReturnSave(['d1']);
      ok(`"${typed}" pieces: both boxes refuse it in words, and nothing is written`, /whole number/.test(s) && /whole number/.test(r) && JSON.stringify(db.rec('d1')) === before && db.returns().length === 0, s + ' | ' + r);
    }
    const db = database([dispatch()]);
    const S = pc(db, 'anil@test'); S.fbaShipOpen(['d1']); S.fill({ fbsShipment: 'FBA1', fbsDate: today(), fbsQty: ' 10 ', fbsReason: '', fbsRemarks: '' });
    ok('a whole number with spaces round it is fine', (await S.fbaShipSave(['d1'])) === '' && !!db.rec('d1').fbaShippedAt);
  }

  console.log('== the shipment file: a real Excel date is read ==');
  {
    const serial = Math.floor(Date.now() / 864e5) + 25569 - 3;   // Excel keeps a date as days since 1899-12-30
    const day = new Date((serial - 25569) * 864e5);
    const dmy = [day.getUTCDate(), day.getUTCMonth() + 1, day.getUTCFullYear()].map((x, i) => String(x).padStart(i < 2 ? 2 : 4, '0')).join('/');
    const A = pc(database([]), 'anil@test');
    ok('the day number becomes the day', A.fbaShipXlIso(String(serial)) === day.toISOString().slice(0, 10) && A.fbaShipXlIso('2026-09-05') === '2026-09-05' && A.fbaShipXlIso('05/09/2026') === '2026-09-05');
    ok('text that is no date is left as typed, so the rule can name it', A.fbaShipXlIso('soon') === 'soon' && A.fbaShipXlIso('31/02/2026') === '31/02/2026');
    const db = database([dispatch()]);
    const X = pc(db, 'anil@test');
    const plan = date => ({ items: [{ picks: [{ _id: 'd1' }], e: { row: 4, date, shipment: 'FBA15XL' } }] });
    ok('a file whose Ship date is an Excel number ships', (await X.fbaShipXlRun(plan(String(serial)))) === '' && db.rec('d1').fbaShipDate === dmy && db.rec('d1').fbaShipVia === 'excel' && noHold(db.rec('d1')), JSON.stringify(db.rec('d1')));
    const db2 = database([dispatch()]);
    const Y = pc(db2, 'anil@test');
    ok('a date that is not a date still refuses the whole file, naming the row', /Row 4 ship date.*not a date/.test(await Y.fbaShipXlRun(plan('soon'))) && !db2.rec('d1').fbaShippedAt);
    const db3 = database([dispatch()]);
    const Z = pc(db3, 'anil@test'), W = pc(db3, 'bela@test');
    W.fbaReturnOpen(['d1']); W.fill({ fbrQty: '', fbrReason: 'x', fbrRemarks: '' });
    await Promise.all([Z.fbaShipXlRun(plan('')), W.fbaReturnSave(['d1'])]);
    ok('the file and a Return on the same dispatch cannot both win', (!!db3.rec('d1').fbaShippedAt) !== (db3.returnedPcs() === 10));
  }

  done();
})().catch(e => { console.error(e); process.exit(1); });
