/* THE PRINTER'S COPY OF A HELD CHALLAN: Received and Cancel must not both win (independent review, 4 Dec).
 *   - plCopyMark marks the copy received or cancelled in ONE check-and-write on a fresh read; the two exclude each other
 *   - the printer's Received press (portal, pclReceive) goes through it, so a cancel that landed a moment ago is not overwritten
 *   - a copy that somehow carries both is a conflict: its fabric is neither gone nor free, and it still counts as standing
 *   - a failed read is loud (it throws); it is never taken for "not used"
 * Loads the real printer-ledger-core.js and printer-cloth.js with an in-memory database. Made-up printers only.
 *   node tests/printer-copy-race-test.js
 *   PL_FILE=<broken printer-ledger-core.js> / PCL_FILE=<broken printer-cloth.js> node tests/printer-copy-race-test.js   (must FAIL: the teeth run) */
const fs = require('fs'), vm = require('vm'), path = require('path');
const APP = path.join(__dirname, '..', 'src', 'app');
const read = (env, rel) => fs.readFileSync(process.env[env] ? path.resolve(process.env[env]) : path.join(APP, rel), 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -- ' + info : '')); } };

const NO = 'RFD-202612-009', COPY = `pt_vendorChallans/P1/${NO}`;
const held = () => ({ kind: 'held', no: NO, date: '2026-12-03', vendor: { code: 'P1', name: 'Bagru Prints' }, lines: [{ orderNo: 'AMZ-1', sku: 'A', fabric: 'Sheeting 62"', sizeKey: '60×90', pcs: 8, metres: 2 }] });
const STAMP = { at: '2026-12-04T10:00:00Z', by: 'someone@test' };

/** An in-memory Firebase: ptCas answers '' written / 'changed' lost, like the real one. `beforeCas(path)` lets a test make somebody else write first. */
function makeWorld() {
  const db = { [COPY]: held() }, w = { db, puts: [], cas: 0, beforeCas: null, readFails: false };
  const ctx = {
    console: { warn() {}, log() {}, error() {} }, ME: { admin: true, email: 'p1@test' }, NAV_IS_VENDOR: true, VP: { code: 'P1' }, document: undefined,
    esc: s => String(s == null ? '' : s), nf: n => String(+n || 0), toast() {}, renderVp() {}, ptList: o => Object.values(o || {}),
    flowKey: (o, s) => (String(o).toUpperCase() + '__' + String(s).toUpperCase()), flowFabKey: s => String(s || '').trim().toUpperCase(),
    dToday: () => '2026-12-04', GD: { parseSize: () => null, sizeKey: s => s.w + '×' + s.l },
    ptGet: async p => { if (w.readFails) throw new Error('network down'); return db[p] === undefined ? null : JSON.parse(JSON.stringify(db[p])); },
    ptPut: async (p, v) => { w.puts.push(p); db[p] = v; },
    ptCas: async (p, expect, next) => {
      w.cas++; if (w.beforeCas) { const f = w.beforeCas; w.beforeCas = null; f(p); }
      if (JSON.stringify(db[p] === undefined ? null : db[p]) !== JSON.stringify(expect == null ? null : expect)) return 'changed';
      db[p] = JSON.parse(JSON.stringify(next)); return '';
    },
  };
  vm.createContext(ctx);
  vm.runInContext(read('PL_FILE', 'inventory/printer-ledger-core.js') + '\n' + read('PCL_FILE', 'vendors/portal/printer-cloth.js') + '\n;globalThis.__X = { plCopyMark, plCopyConflict, plDispatched, plReleased, plReserved, plOnHand, plChallanStands, plMove, pclReceive, PCL };', ctx);
  w.X = ctx.__X; w.ctx = ctx;
  return w;
}
const alloc = X => X.plMove('allocate', { id: 'AL-' + NO + '-A', vendor: { code: 'P1', name: 'Bagru Prints' }, fabric: 'Sheeting 62"', sizeKey: '60×90', unit: 'pcs', qty: 8, date: '2026-12-03', ref: { challan: NO, lineKey: 'A' } });
const receipt = X => X.plMove('receipt', { id: 'R-1', vendor: { code: 'P1', name: 'Bagru Prints' }, fabric: 'Sheeting 62"', sizeKey: '60×90', unit: 'pcs', qty: 8, date: '2026-12-02' });

(async () => {
  console.log('== Received and Cancel exclude each other ==');
  {
    const w = makeWorld(), X = w.X;
    ok('cancel on a copy nobody touched marks it cancelled', await X.plCopyMark('P1', NO, 'cancelled', STAMP) === '' && !!w.db[COPY].cancelled && !w.db[COPY].received);
    const er = await X.plCopyMark('P1', NO, 'received', STAMP);
    ok('…then Received is refused in words, and the copy is not marked received', /was cancelled — it cannot be marked received/.test(er) && !w.db[COPY].received, er);
  }
  {
    const w = makeWorld(), X = w.X;
    ok('Received on a copy nobody touched marks it received', await X.plCopyMark('P1', NO, 'received', STAMP) === '' && !!w.db[COPY].received);
    const er = await X.plCopyMark('P1', NO, 'cancelled', STAMP);
    ok('…then Cancel is refused in words: the printer already used the fabric, and the copy is not cancelled', /already used the fabric/.test(er) && !w.db[COPY].cancelled, er);
  }
  {
    const w = makeWorld(), X = w.X;
    ok('the same mark twice is the same result (and writes once)', await X.plCopyMark('P1', NO, 'received', STAMP) === '' && (w.cas = 0, await X.plCopyMark('P1', NO, 'received', { at: 'later', by: 'x' })) === '' && w.cas === 0 && w.db[COPY].received.at === STAMP.at);
  }

  console.log('\n== the two presses cross ==');
  {
    const w = makeWorld(), X = w.X;
    w.beforeCas = p => { w.db[p] = Object.assign({}, w.db[p], { received: { at: 'just now', by: 'p1@test' } }); };   // the printer's Received lands between the store's read and write
    const er = await X.plCopyMark('P1', NO, 'cancelled', STAMP);
    ok('the store read the copy, the printer pressed Received first: Cancel is refused, the copy is not cancelled', /already used the fabric/.test(er) && !w.db[COPY].cancelled && !!w.db[COPY].received, er + JSON.stringify(w.db[COPY]));
  }
  {
    const w = makeWorld(), X = w.X;
    w.beforeCas = p => { w.db[p] = Object.assign({}, w.db[p], { cancelled: { at: 'just now', by: 'store@test', why: 'wrong printer' } }); };
    const er = await X.plCopyMark('P1', NO, 'received', STAMP);
    ok('the printer read the copy, the store cancelled first: Received is refused, the copy is not received', /was cancelled/.test(er) && !w.db[COPY].received, er);
  }
  {
    const w = makeWorld(), X = w.X; let n = 0;
    w.ctx.ptCas = async (p, e, next) => { n++; return 'changed'; };   // somebody else is always first
    const er = await X.plCopyMark('P1', NO, 'cancelled', STAMP);
    ok('somebody else keeps winning: it gives up after a few tries, saying so, and writes nothing', /at the same moment/.test(er) && n === 3 && !w.db[COPY].cancelled, er + n);
  }

  console.log('\n== a read that fails is not "not used" ==');
  {
    const w = makeWorld(), X = w.X; w.readFails = true;
    let threw = ''; try { await X.plCopyMark('P1', NO, 'cancelled', STAMP); } catch (e) { threw = e.message; }
    ok('Cancel with an unreadable copy throws, so nothing is cancelled on a guess', /network down/.test(threw) && !w.db[COPY].cancelled, threw);
  }
  {
    const w = makeWorld(), X = w.X; delete w.db[COPY];
    ok('a challan whose copy never saved: Cancel has nothing to do (no stub written); Received says it is not in the list', await X.plCopyMark('P1', NO, 'cancelled', STAMP) === '' && !(COPY in w.db) && /not in your list/.test(await X.plCopyMark('P1', NO, 'received', STAMP)));
  }

  console.log('\n== the printer\'s portal press goes through the same check ==');
  {
    const w = makeWorld(), X = w.X;
    X.PCL.rows = [Object.assign(held(), { id: NO })];   // the portal's list was read before the store cancelled
    w.db[COPY].cancelled = { at: 'now', by: 'store@test', why: 'wrong printer' };
    const er = await X.pclReceive(NO);
    ok('the portal still shows it live, but the fresh read says cancelled: refused in words, nothing written', /was cancelled/.test(er) && !w.db[COPY].received && w.puts.length === 0 && !X.PCL.rows[0].received, er);
  }
  {
    const w = makeWorld(), X = w.X; X.PCL.rows = [Object.assign(held(), { id: NO })];
    ok('an untouched copy: Received saves, in one check-and-write, and the list shows it', await X.pclReceive(NO) === '' && !!w.db[COPY].received && w.puts.length === 0 && !!X.PCL.rows[0].received);
  }

  console.log('\n== a copy carrying both is a conflict, never freed quietly ==');
  {
    const w = makeWorld(), X = w.X;
    const both = Object.assign(held(), { received: { at: 'a' }, cancelled: { at: 'b', why: 'x' } }), copies = { [NO]: both }, moves = [receipt(X), alloc(X)];
    const bucket = 'P1|SHEETING 62|60×90|pcs';
    ok('it is a conflict', X.plCopyConflict(both) === true && X.plCopyConflict({ received: {} }) === false);
    ok('its fabric is not counted as gone', X.plDispatched([moves[1]], copies).length === 0);
    ok('…and not freed either: 8 stay set aside, 8 stay on hand, 0 free', X.plReleased([moves[1]], [], copies).length === 0 && X.plReserved(moves, bucket, copies) === 8 && X.plOnHand(moves, bucket, copies) === 8);
    ok('…and the challan still counts as standing, so the set-aside cannot be released by hand either', X.plChallanStands(copies, NO) === true);
    ok('a plainly cancelled copy still frees its fabric', X.plReserved(moves, bucket, { [NO]: Object.assign(held(), { cancelled: { at: 'b' } }) }) === 0);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('  FAIL threw ' + (e.stack || e)); process.exit(1); });
