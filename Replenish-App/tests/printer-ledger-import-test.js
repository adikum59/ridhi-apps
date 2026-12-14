/* PRINTER LEDGER IMPORT (Ravi, 3 Dec): the store's stock sheet becomes opening receipts at each printer.
 *   - the printer columns are read, our own "Stock" shelf column is not
 *   - cut pieces, running metres and runner rows each become the right receipt; '-' and blanks are zero; Average 3.42+.80 is 4.22
 *   - an unknown printer or fabric, or an unreadable number, stops the whole import with a problem line
 *   - saving the same sheet twice adds nothing the second time; only admins may import
 * Loads the real files with small fakes and a made-up grid (no real data).
 *   node tests/printer-ledger-import-test.js
 *   PLI_FILE=<broken printer-ledger-import.js> node tests/printer-ledger-import-test.js   (must FAIL: the teeth run) */
const fs = require('fs'), vm = require('vm'), path = require('path');
const INV = path.join(__dirname, '..', 'src', 'app', 'inventory');
const IMPORT_FILE = process.env.PLI_FILE ? path.resolve(process.env.PLI_FILE) : path.join(INV, 'printer-ledger-import.js');
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -- ' + info : '')); } };
const throwsLike = async (fn, re) => { try { await fn(); return false; } catch (e) { return re.test(e.message); } };

function makeWorld(admin) {
  const db = {};
  const walk = (p, make) => p.split('/').reduce((n, k) => (n == null ? null : (n[k] == null && make ? (n[k] = {}) : n[k])), db);
  const get = p => { const v = walk(p, false); return v === undefined ? null : JSON.parse(JSON.stringify(v)); };
  const put = (p, v) => { const ks = p.split('/'), last = ks.pop(); (ks.length ? walk(ks.join('/'), true) : db)[last] = JSON.parse(JSON.stringify(v)); };
  const ctx = { console, ME: { email: 'ravi@test', admin }, dToday: () => '2026-12-03', flowFabKey: s => String(s || '').trim().toUpperCase(),
    GD: { parseSize: t => { const m = String(t).match(/\d+(?:\.\d+)?/g); return m && m.length === 2 ? [parseFloat(m[0]), parseFloat(m[1])] : null; },
      sizeKey: s => s.w + '×' + s.l, master: n => (/^(Sheeting|Voil|Runner)/.test(n) ? { rfd: n } : null), ensure: async () => {}, state: () => 'ok' },
    ptGet: async p => get(p),
    ptCas: async (p, expect, next) => { if (JSON.stringify(get(p)) !== JSON.stringify(expect == null ? null : expect)) return 'changed'; put(p, next); return ''; },
    flowPrinters: () => [{ code: 'P1', desc: 'Alpha' }, { code: 'P2', name: 'Beta' }] };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(INV, 'printer-ledger-core.js'), 'utf8') + '\n' + fs.readFileSync(IMPORT_FILE, 'utf8')
    + '\n;globalThis.__PL = { plOpeningFromGrid, plImportDryRun, plImportSave };', ctx);
  return { PL: ctx.__PL, get, db, GD: ctx.GD, ctx };
}

/* The made-up sheet: same layout as the store's, invented numbers. Column A is empty; Stock (E) is deliberately large. */
const HEAD = [null, 'Fabric Name', 'Size', 'Average', 'Stock', 'alpha', 'beta', 'Total'];
const SHEET = () => [[null, null, null, null, null, null, null, null], HEAD.slice(),
  [null, '62"', '60*90', 2.36, 4000, 200, 95, null],
  [null, null, '60-R', 1.6, 8000, 120, '-', null],
  [null, null, '70*108', '3.42+.80', 9999, '-', '-', null],
  [null, null, null, null, null, '-', '-', null],
  [null, 'Sheeting', '62"', '-', 7238, 150, 575, null],
  [null, null, '72"', '-', 5555, '-', '-', null],
  [null, 'Voil', '92"', '-', 13246, 1250, '-', null],
  [null, 'Duck', null, null, 1217, '-', '-', null],
  [null, 'Parcel', null, null, 749, null, null, null],
  [null, 'Runner', '16*90', null, null, null, 1, null],
  [null, null, '98*98', null, null, null, 2, null]];
const PRINTERS = [{ code: 'P1', name: 'Alpha' }, { code: 'P2', name: 'Beta' }];
const read = (grid, extra) => makeWorld(true).PL.plOpeningFromGrid(grid || SHEET(), Object.assign({ date: '2026-12-03', printers: PRINTERS }, extra));
const find = (r, code, fabKey, sizeKey, unit) => r.moves.find(m => m.id === `OPEN-${code}-${fabKey.replace(/"/g, '')}-${sizeKey}-${unit}`);   // the id carries the fabric without its inch mark

(async () => {
  console.log('== reading the sheet ==');
  const r = read();
  ok('no problems on a good sheet', r.problems.length === 0, r.problems.join(' | '));
  ok('8 receipts: 2 + 1 cut-piece rows, 2 metres rows at Sheeting, 1 Voil, 2 runners', r.counts.receipts === 8 && r.moves.length === 8);
  ok('pieces 418 (200+95+120+1+2), metres 1975 (150+575+1250)', r.counts.pcs === 418 && r.counts.metres === 1975, JSON.stringify(r.counts));
  ok('Stock (our shelf) is not read: none of its numbers turns up as a quantity', !r.moves.some(m => [4000, 8000, 9999, 7238, 5555, 13246].includes(m.qty)));
  ok('skipped: the zero row 70*108, Sheeting 72", Duck, Parcel = 4', r.counts.skipped === 4, String(r.counts.skipped));
  const cut = find(r, 'P1', 'SHEETING 62"', '60×90', 'pcs');
  ok('a width group (62") is cut pieces of "Sheeting 62\"": 200 pcs at Alpha, dated the opening day, "Opening balance"',
    cut && cut.fabric === 'Sheeting 62"' && cut.qty === 200 && cut.date === '2026-12-03' && cut.note === 'Opening balance' && cut.type === 'receipt' && cut.vendor.name === 'Alpha');
  ok('the same cut size at the other printer: 95', find(r, 'P2', 'SHEETING 62"', '60×90', 'pcs').qty === 95);
  ok('a round size 60-R is 60R', !!find(r, 'P1', 'SHEETING 62"', '60R', 'pcs'));
  const m = find(r, 'P2', 'SHEETING 62"', '', 'm');
  ok('Sheeting 62" under the Sheeting group is running metres of the same fabric: 575 m at Beta', m && m.unit === 'm' && m.qty === 575 && m.sizeKey === '');
  ok('Voil 92" is running metres: 1250 m at Alpha', find(r, 'P1', 'VOIL 92"', '', 'm').qty === 1250);
  ok('runner rows are pieces at the printer that has them: 16*90 x1, 98*98 x2 at Beta, none at Alpha',
    find(r, 'P2', 'RUNNER', '16×90', 'pcs').qty === 1 && find(r, 'P2', 'RUNNER', '98×98', 'pcs').qty === 2 && !find(r, 'P1', 'RUNNER', '16×90', 'pcs'));
  ok('Averages by size: 60×90 = 2.36, 60R = 1.6, 70×108 = 3.42+.80 added = 4.22; runners and metres rows have none',
    r.sizes['60×90'].metresPerPc === 2.36 && r.sizes['60R'].metresPerPc === 1.6 && r.sizes['70×108'].metresPerPc === 4.22 && r.counts.sizes === 3, JSON.stringify(r.sizes));
  ok('every move passes the ledger\'s own rules (ids stable, no characters Firebase refuses in keys)', r.moves.every(x => !/[.#$\[\]\/]/.test(x.id.replace(/"/g, ''))));

  console.log('\n== what stops the import ==');
  { const g = SHEET(); g[1][6] = 'gamma';
    const x = read(g);
    ok('an unknown printer column stops it with a problem line and no receipts', x.moves.length === 0 && /Printer "gamma" is not in the Vendor master/.test(x.problems[0])); }
  { const x = read(null, { fabricKnown: n => !/^Voil/.test(n) });
    ok('a fabric the Master data lacks is a problem naming the row, the fabric and the printer', x.problems.length === 1 && /Voil 92".*Alpha/.test(x.problems[0]) && /not in the Master data/.test(x.problems[0]), x.problems.join('|')); }
  { const g = SHEET(); g[2][5] = 'abc';
    const x = read(g);
    ok('a number that is not a number is a problem naming the row', x.problems.length === 1 && /Row 3.*"abc".*alpha/.test(x.problems[0]), x.problems.join('|')); }
  { const g = SHEET(); g[2][5] = 2.5;
    ok('half a piece is a problem', /whole/.test(read(g).problems.join())); }
  { const g = SHEET(); g[3][2] = 'wide';
    ok('a size that cannot be read is a problem', /cannot be read/.test(read(g).problems.join())); }
  { const g = SHEET(); g[4][3] = 9.9; g.push([null, '72"', '60*90', 2.5, 0, 1, '-', null]);
    ok('two different Averages for one size are a problem', /two Averages/.test(read(g).problems.join())); }
  { const g = SHEET(); g.push([null, '62"', '60*90', 2.36, 0, 1, '-', null]);
    ok('the same fabric and size twice for one printer is a problem, not a silent merge', /appears twice/.test(read(g).problems.join())); }
  { const g = SHEET(); g.push([null, 'Duck', null, null, 5, 7, '-', null]);
    const r = read(g), duck = r.moves.find(m => m.fabric === 'Duck');
    ok('a fabric with no width and no size (Duck) held at a printer is running metres of that cloth, not a problem', !/no size/.test(r.problems.join()) && duck && duck.unit === 'm' && duck.sizeKey === '' && duck.qty === 7, r.problems.join('|')); }
  { const g = SHEET(); g.push([null, null, null, null, 5, 7, '-', null]);
    ok('a row with no fabric of its own, no size and pieces at a printer is still a problem', /no size/.test(read(g).problems.join())); }
  ok('a sheet with no heading row is a problem', /no "Fabric Name/.test(read([[1, 2]]).problems[0]));

  console.log('\n== one size however it is written ==');
  { const g = SHEET(); g[2][2] = '90*60';
    const x = read(g);
    ok('a size written turned round (90*60) is the same size as 60*90: the same receipt and the same Average', !x.problems.length && find(x, 'P1', 'SHEETING 62"', '60×90', 'pcs').qty === 200 && x.sizes['60×90'].metresPerPc === 2.36, x.problems.join('|')); }
  { const g = SHEET(); g.push([null, '62"', '90*60', 2.36, 0, 1, '-', null]);
    ok('60*90 and 90*60 on two rows of one printer are one size listed twice: a problem, not a silent merge', /appears twice/.test(read(g).problems.join())); }
  { const w = makeWorld(true), g = SHEET(); g.push([null, '62"', '60.5*90', 1.1, 0, 3, '-', null]);
    const res = w.PL.plOpeningFromGrid(g, { date: '2026-12-03', printers: PRINTERS });
    await w.PL.plImportSave(res);
    ok('a size with a decimal keeps its key on the receipt (60.5×90) and its Average is saved under the key Firebase accepts (60_5×90)',
      !res.problems.length && res.moves.some(m => m.sizeKey === '60.5×90' && m.qty === 3) && w.get('pt_printerLedger/sizes/60_5×90').metresPerPc === 1.1, res.problems.join('|')); }

  console.log('\n== saving ==');
  { const w = makeWorld(true), res = w.PL.plOpeningFromGrid(SHEET(), { date: '2026-12-03', printers: PRINTERS });
    const first = await w.PL.plImportSave(res);
    ok('first save: 8 receipts and 3 Averages written', first.added === 8 && first.sizesAdded === 3, JSON.stringify(first));
    ok('stored under each printer, with who and when', Object.keys(w.get('pt_printerLedger/byPrinter/P1/moves')).length === 4 && w.get('pt_printerLedger/sizes/60×90').metresPerPc === 2.36 && w.get('pt_printerLedger/byPrinter/P1/moves').hasOwnProperty('OPEN-P1-SHEETING 62-60×90-pcs'));
    const second = await w.PL.plImportSave(w.PL.plOpeningFromGrid(SHEET(), { date: '2026-12-03', printers: PRINTERS }));
    ok('the same sheet again adds nothing: 0 receipts, 0 Averages', second.added === 0 && second.sizesAdded === 0, JSON.stringify(second));
    ok('nothing doubled: still 4 + 4 receipts', Object.keys(w.get('pt_printerLedger/byPrinter/P1/moves')).length === 4 && Object.keys(w.get('pt_printerLedger/byPrinter/P2/moves')).length === 4);
    const bad = SHEET(); bad[2][5] = 'abc';
    ok('a sheet with problems is refused and writes nothing', await throwsLike(() => makeWorld(true).PL.plImportSave(read(bad)), /problem/)); }
  { const w = makeWorld(false);
    ok('a non-admin cannot save or dry-run', await throwsLike(() => w.PL.plImportSave(read()), /admin/) && await throwsLike(async () => w.PL.plImportDryRun(SHEET()), /admin/)); }
  { const w = makeWorld(true), d = await w.PL.plImportDryRun(SHEET());
    ok('the dry run uses the live printers (name or desc) and Master fabrics: Duck/Parcel need no fabric, and counts match', d.problems.length === 0 && d.counts.receipts === 8, d.problems.join('|')); }
  { const w = makeWorld(true); w.GD.state = () => 'loading'; w.GD.ensure = async () => { throw new Error('offline'); };
    const d = await w.PL.plImportDryRun(SHEET());
    ok('an unloaded Master stops the dry run with a plain problem, not a pass', d.problems.length === 1 && /Master data could not be loaded/.test(d.problems[0]) && d.moves.length === 0, d.problems.join('|')); }

  { const w = makeWorld(true); w.GD.master = n => (/^(Sheeting|Voil|Runner)/.test(n) && !/"$/.test(n) ? { rfd: n } : null);   // Master keeps no inch mark: Sheeting 62
    const d = await w.PL.plImportDryRun(SHEET());
    ok('a Master that leaves the inch mark off still matches, and the receipts are saved under its own spelling',
      d.problems.length === 0 && d.moves.length === 8 && d.moves.every(m => !/"/.test(m.fabric)), d.problems.join('|')); }

  { const w = makeWorld(true); w.GD.master = n => (/^(Sheeting|Voil)/.test(n) ? { rfd: n } : null);   // Master lists no Runner
    const d = await w.PL.plImportDryRun(SHEET());
    ok('a fabric Master does not list loads as the sheet writes it, and the dry run names it', d.problems.length === 0 && d.moves.length === 8 && d.unlisted.join() === 'Runner' && d.moves.some(m => m.fabric === 'Runner'), d.problems.join('|') + d.unlisted); }

  console.log('\n== reload after Master changed a spelling (4 Dec review) ==');
  { const w = makeWorld(true);
    const first = await w.PL.plImportDryRun(SHEET());
    await w.PL.plImportSave(first);
    const before = Object.keys(w.get('pt_printerLedger/byPrinter/P1/moves')).length + Object.keys(w.get('pt_printerLedger/byPrinter/P2/moves')).length;
    w.GD.master = n => (/^(Sheeting|Voil|Runner)/.test(n) && !/"$/.test(n) ? { rfd: n } : null);   // Master now leaves the inch mark off: Sheeting 62 instead of Sheeting 62"
    const again = await w.PL.plImportDryRun(SHEET());
    ok('the ledger is read: every line is "already loaded", none is new, whatever Master calls the fabric now', again.already === 8 && again.fresh.length === 0 && again.different.length === 0 && !again.problems.length, JSON.stringify([again.already, again.fresh.length, again.problems]));
    await w.PL.plImportSave(again);
    ok('saving it again adds nothing: the stock is not doubled', Object.keys(w.get('pt_printerLedger/byPrinter/P1/moves')).length + Object.keys(w.get('pt_printerLedger/byPrinter/P2/moves')).length === before); }
  { const w = makeWorld(true);
    await w.PL.plImportSave(await w.PL.plImportDryRun(SHEET()));
    const g = SHEET(); g[2][5] = 210;   // the sheet now says 210, not 200, for Alpha's Sheeting 62" 60*90
    const d = await w.PL.plImportDryRun(g);
    ok('a line held with ANOTHER quantity is listed, in words, and is not overwritten', d.different.length === 1 && /Alpha, Sheeting 62" 60×90: the ledger holds 200 pcs, the sheet says 210/.test(d.different[0]) && d.already === 7 && d.fresh.length === 0, JSON.stringify([d.different, d.already]));
    await w.PL.plImportSave(d);
    ok('…and the ledger still holds 200', w.get('pt_printerLedger/byPrinter/P1/moves/OPEN-P1-SHEETING 62-60×90-pcs').qty === 200); }
  { const w = makeWorld(true), real = w.ctx.ptGet;
    w.ctx.ptGet = async p => { if (/printerLedger\/byPrinter/.test(p)) throw new Error('permission denied'); return real(p); };
    const d = await w.PL.plImportDryRun(SHEET());
    ok('the ledger cannot be read: a problem line (never taken for an empty ledger), so nothing can be saved', d.problems.some(x => /could not be read, so what is already loaded cannot be checked/.test(x)) && await throwsLike(() => w.PL.plImportSave(d), /problem/)); }

  console.log('\n== a list saved only in part says how far it got (4 Dec review) ==');
  { const w = makeWorld(true), res = w.PL.plOpeningFromGrid(SHEET(), { date: '2026-12-03', printers: PRINTERS });
    const cas = w.ctx.ptCas;
    w.ctx.ptCas = async (p, expect, next) => { if (/byPrinter\/P2/.test(p)) throw new Error('network down'); return cas(p, expect, next); };
    let err = null; try { await w.PL.plImportSave(res); } catch (e) { err = e; }
    ok('Alpha saved, Beta did not: "1 of 2 printers saved", and it says to press Save again', err && /^1 of 2 printers saved before it stopped \(P2: network down\)\. Press Save again/.test(err.message) && err.partial === true, err && err.message);
    ok('…Alpha\'s lines really are in the ledger, and nothing of Beta\'s', Object.keys(w.get('pt_printerLedger/byPrinter/P1/moves')).length === 4 && !w.get('pt_printerLedger/byPrinter/P2')); }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('  FAIL threw ' + (e.stack || e)); process.exit(1); });
