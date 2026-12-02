/* Two PCs cannot settle the same store figure twice (inventory/store-ops.js: stHeldSave, soAcceptSave, soIssueSave, stReturnHeld; core/line-hold.js; ptCas in core/history.js).
 * Ravi, 30 Nov: Accept, Fabric issue and Return to printer each checked "how much is left?" and then wrote, so two PCs at the same moment both passed. Switch "lineHold" on:
 * what is being settled (a delivery, a cloth, a receipt) is held by one PC, the book is read again inside the hold, and a second press of Save writes the same entry.
 * Two pretend PCs share one pretend database here. Made-up data only.
 *   node tests/store-hold-test.js      (HOLD_APP=<folder like src/app> tests another copy) */
const fs = require('fs'), path = require('path'), vm = require('vm');
const APP = process.env.HOLD_APP || path.join(__dirname, '..', 'src', 'app');
const src = f => fs.readFileSync(path.join(APP, f), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); } };
const clone = v => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
/** From the line that matches to the first `end` after it ('\n}' = the closing brace at the margin; '\n' = the end of a one-line statement). */
function cut(file, startRe, end, text) {
  const s = text || src(file), i = s.search(startRe);
  if (i < 0) throw new Error(String(startRe) + ' not found in ' + file);
  return s.slice(i, s.indexOf(end || '\n}', i) + (end || '\n}').length);
}
const OPS = 'inventory/store-ops.js', STO = 'inventory/store.js';
/** The code under test. `mutate` (the broken copies at the end) may change the text of one function first. */
function code(mutate) {
  let ops = src(OPS);
  if (mutate) ops = mutate(ops);
  const pure = ops.slice(ops.indexOf('/* SO-PURE-BEGIN */'), ops.indexOf('/* SO-PURE-END */'));
  return [src('core/line-hold.js'), cut('core/history.js', /^async function ptCas\(/m), cut('core/history.js', /^function lineHoldOn\(/m), cut('core/database-read.js', /^function ptList\(/m),
    cut('core/helpers.js', /^const dDiff = /m, ';'), cut('core/helpers.js', /^const PT_DATE_BACK_DAYS/m, ';'), cut('core/helpers.js', /^const dTodayIndia = /m, ';'), cut('core/helpers.js', /^const ptDayWords = /m, ';'),
    cut('core/helpers.js', /^function ptDateErr\(/m), cut('core/helpers.js', /^const PT_NUM_BIG/m, ';'), cut('core/helpers.js', /^function ptNumErr\(/m),
    pure,
    cut(STO, /^const ST_UNITS/m, '\n'), cut(STO, /^const stNum = /m, '\n'), cut(STO, /^const stKey = /m, '\n'), cut(STO, /^const stName = /m, '\n'), cut(STO, /^const ST_MANUAL_ONLY/m, ')();'),
    cut(STO, /^const ST_KINDS/m, ']];'), cut(STO, /^async function stSave\(/m), cut(STO, /^function stFlowMoves\(/m), cut(STO, /^function stStart\(/m), cut(STO, /^function stMoves\(/m), cut(STO, /^function stBalances\(/m),
    cut(STO, /^const ST_ORD_RE/m, '\n'), cut(STO, /^function stIssueOrder\(/m), cut(STO, /^function stIssuedForLine\(/m), cut(STO, /^function stReturnLeft\(/m), cut(STO, /^async function stReturnSave\(/m),
    cut(OPS, /^const SO_DRAFTS/m, '\n', ops), cut(OPS, /^const stHeldWhy/m, '\n', ops), cut(OPS, /^function stHeldSave\(/m, '\n}', ops), cut(OPS, /^async function stHeldBook\(/m, '\n}', ops),
    cut(OPS, /^async function soAcceptSave\(/m, '\n}', ops), cut(OPS, /^async function soIssueSave\(/m, '\n}', ops), cut(OPS, /^async function stReturnHeld\(/m, '\n}', ops),
    cut(OPS, /^async function soAcceptWrite\(/m, '\n}', ops), cut(OPS, /^function soIssueWhy\(/m, '\n}', ops), cut(OPS, /^async function soIssueWrite\(/m, '\n}', ops),
    cut(OPS, /^const SO_OVER/m, '\n', ops), cut(OPS, /^function soIssuedM\(/m, '\n', ops), cut(OPS, /^function soLeftM\(/m, '\n', ops)].join('\n');
}

/** The pretend database: values by path, an ETag per value, and what it refuses. */
function database() {
  const db = { at: {}, refuse: {}, writes: [], now: () => Date.now() };
  db.get = p => {
    if (p in db.at) return clone(db.at[p]);
    const kids = Object.keys(db.at).filter(k => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/'));
    if (!kids.length) return null;
    const out = {}; kids.forEach(k => { out[k.slice(p.length + 1)] = clone(db.at[k]); }); return out;
  };
  db.fetch = async (url, init) => {
    const [p] = url.split('.json'), tag = JSON.stringify(db.get(p));
    if (!init || !init.method) { if (db.refuse.read) return { ok: false, status: 401, headers: { get: () => null } }; return { ok: true, status: 200, headers: { get: () => tag }, json: async () => db.get(p) }; }
    if (init.headers['if-match'] !== tag) return { ok: false, status: 412 };
    const v = JSON.parse(init.body);
    if (v === null) delete db.at[p]; else db.at[p] = v.at && v.at['.sv'] ? Object.assign({}, v, { at: db.now() }) : v;
    if (!p.startsWith('pt_lineHold/')) db.writes.push(p);
    return { ok: true, status: 200 };
  };
  db.holds = () => Object.keys(db.at).filter(k => k.startsWith('pt_lineHold/'));
  db.book = () => Object.keys(db.at).filter(k => k.startsWith('pt_storeLedger/')).map(k => db.at[k]);
  return db;
}
const TODAY = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
/** One PC. `o.off` = the switch off; `o.lost` = the next save reaches the database but the PC is told it failed; `o.slow` = a save takes a moment; `o.mutate` = a broken copy of the code. */
function pc(db, o) {
  o = o || {};
  const log = { warned: [], put: [], rendered: 0 }, up = s => String(s == null ? '' : s).trim().toUpperCase();
  const ctx = {
    console: { warn: m => { log.warned.push(String(m)); }, log: () => {} }, deltaServerNow: async () => db.now(), nf: String, obUC: up, ME: { email: o.email || 'store@test' }, auth: { currentUser: { email: o.email || 'store@test' } },
    localStorage: { getItem: k => (k === 'lineHold' && !o.off ? '1' : null) }, PT_URL: '', ptPath: p => p, ptAuthQuery: async () => '', fetch: async (u, i) => db.fetch(u.replace(/^\//, ''), i),
    ptLiveWrote() {}, ptSaveFailed() {}, ptMirrorEarly: () => null, ptMirrorFix() {}, ptMirror() {}, auditLog() {}, ptSyncNote() {}, oalAfterSave() {},
    ptGetFresh: async p => { if (db.refuse.read) throw new Error('read 401'); return db.get(p); },
    ptPut: async (p, v) => {
      if (o.slow) await new Promise(r => setTimeout(r, 15));
      log.put.push(p);
      if (o.lost) { o.lost = false; db.at[p] = clone(v); db.writes.push(p); throw new Error('the connection dropped'); }
      db.at[p] = clone(v); db.writes.push(p);
    },
    fabKey: s => String(s || '').trim().toLowerCase(), ptIsoDate: at => (String(at || '').match(/^\d{4}-\d{2}-\d{2}/) || [''])[0], attToday: () => TODAY, ptCanEdit: () => true, PT_NO_EDIT: 'no edit',
    renderFab() { log.rendered++; }, stAccPut(k, r) { log.accPut = (log.accPut || []).concat([[k, r]]); },
    soOrdersFor: () => [{ orderNo: 'AMZ-1', sku: 'S1', item: 'Cover', pcs: 10, need: 100 }],
    STORE: { rows: [] }, PT: { cut: [] },
  };
  vm.createContext(ctx);
  vm.runInContext(code(o.mutate), ctx);
  /* what this PC's screen holds: the store book as it was when the screen was last read */
  ctx.read = () => { ctx.STORE.rows = ctx.ptList(db.get('pt_storeLedger')); };
  ctx.log = log;
  return ctx;
}

const CLOTH = { key: 'M|cambric|agate green', unit: 'm', fabric: 'Cambric', colour: 'Agate Green', name: 'Cambric · Agate Green', qty: 100 };
const stock = (db, n) => { db.at['pt_storeLedger/st_open'] = { id: 'st_open', kind: 'OPENING', unit: 'm', qty: n, fabric: 'Cambric', colour: 'Agate Green', date: '2026-11-20', at: '2026-11-20T09:00:00Z', by: 'store@test' }; };
const shelf = db => db.book().reduce((t, r) => t + (r.kind === 'OUT' || r.kind === 'RETURN' ? -r.qty : r.qty), 0);
const issue = (qty, o) => Object.assign({ qty, to: 'Ramesh', art: '', ordSku: '', arts: {}, note: '' }, o || {});
const DELIVERY = { key: 'flow/RFD-1/r1/a', kind: 'print', order: 'AMZ-1', ref: 'RFD-1', material: 'Cambric · Agate Green', unit: 'm', qty: 100, recorded: 100, from: 'Printer · RBP' };
const RECEIPT = { src: 'printer', id: 'flow/RFD-1/r1/a', unit: 'm', qty: 100, fabric: 'Cambric', colour: 'Agate Green', printer: 'RBP', challan: 'RFD-1', orderNo: 'AMZ-1' };
const busy = s => /somebody else is saving/.test(s || '');

/* ---- each clash, as a function that answers "did the store stay right?" so the broken copies below can be asked the same question ---- */
async function acceptClash(mutate) {                       // both PCs opened the same delivery of 100 m; each accepts 70
  const db = database(), a = pc(db, { mutate }), b = pc(db, { mutate });
  const first = await a.soAcceptSave(DELIVERY, null, { a: 70, rt: 0, rj: 0, note: '' });
  const second = await b.soAcceptSave(DELIVERY, null, { a: 70, rt: 0, rj: 0, note: '' });   // b's screen still says 100 m to settle
  const rec = db.get('pt_storeAccept/flow_RFD-1_r1_a');
  return { first, second, rec, good: first === '' && /30 m is still to settle/.test(second) && rec.accepted === 70 && rec.log.length === 1 };
}
async function issueClash(mutate) {                        // both PCs see 100 m on the shelf; each issues 80 m, one after the other (the second screen is stale)
  const db = database(); stock(db, 100);
  const a = pc(db, { mutate }), b = pc(db, { mutate }); a.read(); b.read();
  const first = await a.soIssueSave(CLOTH, issue(80)), second = await b.soIssueSave(CLOTH, issue(80));
  return { first, second, db, good: first === '' && /Only 20 m of Cambric · Agate Green is on the shelf/.test(second) && shelf(db) === 20 };
}
async function issueTogether(mutate) {                     // both PCs press Issue at the very same moment
  const db = database(); stock(db, 100);
  const a = pc(db, { mutate, slow: true }), b = pc(db, { mutate, slow: true }); a.read(); b.read();
  const res = await Promise.all([a.soIssueSave(CLOTH, issue(80)), b.soIssueSave(CLOTH, issue(80))]);
  return { res, db, good: res.filter(x => x === '').length === 1 && res.some(busy) && shelf(db) === 20 && db.holds().length === 0 };
}
async function returnClash(mutate) {                       // both PCs send the whole receipt of 100 m back to the printer
  const db = database(); stock(db, 100);
  const a = pc(db, { mutate }), b = pc(db, { mutate }); a.read(); b.read();
  const v = { qty: '100', reason: 'wrong colour', date: TODAY };
  const first = await a.stReturnHeld(RECEIPT, v), second = await b.stReturnHeld(RECEIPT, v);
  return { first, second, db, good: first === '' && /Only 0 m of this receipt can still go back/.test(second) && db.book().filter(r => r.kind === 'RETURN').length === 1 };
}

(async () => {
  console.log('Accept — two PCs on one delivery');
  let r = await acceptClash();
  ok('the second PC is told how much is still to settle, and nothing of its figure is written', r.good, JSON.stringify([r.first, r.second, r.rec && r.rec.accepted]));
  ok('the screen is given the fresh record to look at (so it shows what is really left)', !!r.rec && (await (async () => { const db = database(), a = pc(db), b = pc(db); await a.soAcceptSave(DELIVERY, null, { a: 70, rt: 0, rj: 0, note: '' }); await b.soAcceptSave(DELIVERY, null, { a: 70, rt: 0, rj: 0, note: '' }); return b.log.accPut && b.log.accPut[0][1].accepted === 70 && b.log.rendered > 0; })()));
  {
    const db = database(), a = pc(db), fig = { a: 40, rt: 0, rj: 0, note: '' };
    ok('the first Accept writes its record under the delivery key and no hold is left behind', (await a.soAcceptSave(DELIVERY, null, fig)) === '' && db.get('pt_storeAccept/flow_RFD-1_r1_a').accepted === 40 && db.holds().length === 0);
    const b = pc(db), rec1 = db.get('pt_storeAccept/flow_RFD-1_r1_a');
    ok('a later accept of what is left adds to the record (70 of 100, then 30 more)', (await b.soAcceptSave(Object.assign({}, DELIVERY, { qty: 60 }), rec1, { a: 60, rt: 0, rj: 0, note: '' })) === '' && db.get('pt_storeAccept/flow_RFD-1_r1_a').accepted === 100 && db.get('pt_storeAccept/flow_RFD-1_r1_a').status === 'accepted');
  }
  {
    const db = database(), a = pc(db), b = pc(db), v = { a: 100, rt: 0, rj: 0, note: '' };
    /* the PC's first press is cut off after the database took the write; the same figures pressed again must not settle it twice */
    let calls = 0; const realFetch = a.fetch;
    a.fetch = async (u, i) => { const res = await realFetch(u, i); if (i && i.method === 'PUT' && /pt_storeAccept/.test(u) && !calls++) throw new Error('the connection dropped'); return res; };
    const one = await a.soAcceptSave(DELIVERY, null, v), two = await a.soAcceptSave(DELIVERY, null, v);
    const rec = db.get('pt_storeAccept/flow_RFD-1_r1_a');
    ok('the first press is cut off after the database took it: shown as not saved', /Not saved/.test(one), one);
    ok('pressing Save again for the same figures settles it once, not twice', two === '' && rec.accepted === 100 && rec.log.length === 1, JSON.stringify([two, rec && rec.accepted, rec && rec.log && rec.log.length]));
  }

  console.log('Fabric issue — two PCs on one cloth');
  r = await issueClash();
  ok('the second PC (stale screen) is refused with what the shelf really holds, and the shelf stays at 20 m', r.good, JSON.stringify([r.first, r.second, shelf(r.db)]));
  r = await issueTogether();
  ok('two PCs pressing Issue at the same moment: one issues, the other is told to press Save again, no hold is left behind', r.good, JSON.stringify([r.res, shelf(r.db), r.db.holds()]));
  {
    const db = database(); stock(db, 100);
    const a = pc(db), b = pc(db); a.read(); b.read();
    const f = issue(60, { ordSku: 'AMZ-1|S1', arts: { Cover: ['S1'] }, art: 'Cover' });
    const one = await a.soIssueSave(CLOTH, f), two = await b.soIssueSave(CLOTH, issue(60, { ordSku: 'AMZ-1|S1', arts: { Cover: ['S1'] }, art: 'Cover' }));
    ok('the order takes 100 m (110 with the 10% allowance): the second 60 m is refused on the fresh book, with what is still needed', one === '' && /Only 50 m more can be issued for AMZ-1/.test(two) && shelf(db) === 40, JSON.stringify([one, two, shelf(db)]));
  }
  {
    const db = database(); stock(db, 100);
    const a = pc(db, { lost: true }); a.read();
    const one = await a.soIssueSave(CLOTH, issue(30)), two = await a.soIssueSave(CLOTH, issue(30));
    ok('Save pressed again after a lost answer writes the same entry: one OUT of 30 m, not two', /Not saved/.test(one) && two === '' && db.book().filter(x => x.kind === 'OUT').length === 1 && shelf(db) === 70, JSON.stringify([one, two, db.book().length]));
    const three = await a.soIssueSave(CLOTH, issue(30));
    ok('the same figures typed again later are a real second issue (the first is settled and forgotten)', three === '' && shelf(db) === 40);
  }
  {
    const db = database(); stock(db, 100);
    const a = pc(db); a.read(); db.refuse.read = true;
    const one = await a.soIssueSave(CLOTH, issue(30));
    ok('the book cannot be read: it fails loudly and writes nothing', /^Nothing was saved/.test(one) && db.writes.length === 0 && db.holds().length === 0, JSON.stringify([one, db.writes]));
  }
  {
    const db = database(); stock(db, 100);
    const a = pc(db, { off: true }), b = pc(db, { off: true }); a.read(); b.read();
    const one = await a.soIssueSave(CLOTH, issue(80)), two = await b.soIssueSave(CLOTH, issue(80));
    ok('switch off: it behaves exactly as before (no hold, no fresh read; a stale screen still passes)', one === '' && two === '' && db.holds().length === 0 && db.writes.every(w => !/lineHold/.test(w)) && shelf(db) === -60);
  }

  console.log('Return to printer — two PCs on one receipt');
  r = await returnClash();
  ok('the second PC is told nothing can still go back, and only one RETURN is written', r.good, JSON.stringify([r.first, r.second]));
  {
    const db = database(); stock(db, 100);
    const a = pc(db, { lost: true }); a.read();
    const v = { qty: '40', reason: 'torn', date: TODAY }, one = await a.stReturnHeld(RECEIPT, v), two = await a.stReturnHeld(RECEIPT, v);
    ok('Save pressed again after a lost answer sends back 40 m once', /Not saved/.test(one) && two === '' && db.book().filter(x => x.kind === 'RETURN').length === 1);
    const bad = await a.stReturnHeld(RECEIPT, { qty: '-5', reason: 'x', date: TODAY });
    ok('the one number rule: a minus figure is refused in the common words', /cannot be below 0/.test(bad), bad);
    const old = await a.stReturnHeld(RECEIPT, { qty: '5', reason: 'x', date: '2020-01-01' });
    ok('the one date rule: a return dated years back is refused', /days back/.test(old), old);
  }

  console.log('Wiring (source checks)');
  const ops = src(OPS), sto = src(STO);
  ok('Accept, Fabric issue and Return all save through the hold', /return soAcceptSave\(r, rec0,/.test(ops) && /await soIssueSave\(z,/.test(ops) && /await stReturnHeld\(mv, v\)/.test(sto));
  ok('the hold is behind the switch lineHold and off means the plain save', /if \(!lineHoldOn\(\)\) return save\(false\)/.test(ops));
  ok('the number rule asks before Accept, Fabric issue, Return and Store entry', /ptNumErr\(v\.accepted, 'Accepted'/.test(ops) && /ptNumErr\(v\.qty, 'Total metres to issue'/.test(ops) && /ptNumErr\(rec\.qty, 'How many go back'/.test(sto) && /ptNumErr\(v\.qty, 'How many'/.test(sto));
  ok('the date rule and the big-figure question ask on Return and Store entry', /ptDateErr\(rec\.date, 'Return date', 'done'\)/.test(sto) && /ptDateErr\(v\.date, 'Date', 'done'\)/.test(sto) && /ptNumBig\(Math\.abs\(parseFloat\(v\.qty\)\)/.test(sto));
  ok('the store book and the acceptance record are written under the id the figures were given (never a random one on a retry)', /id: rec\.id \|\|/.test(sto) && /id: id \|\|/.test(sto) && /Object\.assign\(\{ at, by: ME\.email/.test(ops));

  console.log('Teeth — broken copies of the code must fail the same checks');
  {
    const noHold = t => t.replace("return lineHoldRun({ register, orderNo: key, sku: '', form }, () => save(true));", 'return save(true);');
    ok('without the hold, two PCs at the same moment both issue (the check above would catch it)', !(await issueTogether(noHold)).good);
    const noFresh = t => t.replace("try { STORE.rows = ptList(await ptGetFresh('pt_storeLedger')); }", 'try { /* not read again */ }');
    ok('without the fresh read, the stale screen issues 80 m again', !(await issueClash(noFresh)).good);
    ok('without the fresh read, a whole receipt goes back twice', !(await returnClash(noFresh)).good);
    const noAccFresh = t => t.replace("try { base = (await ptGetFresh(path)) || null; }", 'try { base = rec0; }');
    ok('without the fresh read of the record, the second Accept over-settles the delivery', !(await acceptClash(noAccFresh)).good);
    const noId = t => t.replace("const form = lineHoldDraftId(SO_DRAFTS, 'st_', { cloth: z.key,", "const form = 'st_' + Math.random() + String({ cloth: z.key,").replace("note: f.note });\n  const err = await stHeldSave('storeCloth'", "note: f.note });\n  const err = await stHeldSave('storeCloth'");
    let broke = false; try { const db = database(); stock(db, 100); const a = pc(db, { mutate: noId, lost: true }); a.read(); await a.soIssueSave(CLOTH, issue(30)); await a.soIssueSave(CLOTH, issue(30)); broke = db.book().filter(x => x.kind === 'OUT').length !== 1; } catch (e) { broke = true; }
    ok('with a new id on every press, a retry after a lost answer writes the issue twice', broke);
  }

  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('  FAIL the test itself broke — ' + (e.stack || e)); process.exit(1); });
