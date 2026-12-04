/* ==== PRINTER LEDGER IMPORT ==== */
/* PRINTER LEDGER IMPORT: the opening balances, read from the stock sheet the store keeps of what stands at each printer
 * (Ravi, 3 Dec). One job: turn that sheet into receipts dated the opening day, and save them once.
 *
 * The sheet ("Sheet1") has the header  Fabric Name | Size | Average | Stock | <printer> | <printer> | Total.
 *   - Every column that is not one of those named ones is a printer (today "bagru" and "Ar Textile"); each is matched to the
 *     Vendor master. Our own shelf column "Stock" and the "Total" column are NOT read: the ledger holds only what is at printers.
 *   - The fabric name is written on the first row of a group and carries down. A group written as a width (62") is cut pieces
 *     of "Sheeting 62\"" (sizes such as 60*90, or round 60-R). Under Sheeting / Voil / Cambric / Canvas a size that is just a
 *     width (Voil 92") is running metres of "<group> <width>". The Runner group is pieces. '-' and blanks mean zero.
 *   - Average is the metres of cloth in one piece of that size; a value such as 3.42+.80 is two pieces of cloth sewn into
 *     one size, so it is ADDED (4.22 m). A '-' there means no Average.
 *   - A row that only has a Stock number (Duck, Lilan, Gija, Parcel) has nothing at printers and is counted as skipped.
 *
 * Errors, one strategy (as in printer-ledger-core.js): the sheet is read as a pure function that never writes; anything it
 * cannot place (an unknown printer or fabric, an odd number, a size it cannot read, two Averages for one size) is a
 * problem line naming the row, and while any problem stands nothing may be saved. Saving fails loudly, in words, and is
 * for admins only. Run twice, the second save adds nothing: opening ids are stable and ids already saved are skipped. */
const PL_OPENING_NOTE = 'Opening balance';
const PL_OPENING_NO = 'OPENING';
const PL_OPENING_DAY = '2026-12-03';   // the day counting began; every opening receipt carries it
const PL_SHEET_STATIC_HEADS = ['fabric name', 'size', 'average', 'stock', 'total'];
const PL_WIDTH_ONLY = /^\d+(?:\.\d+)?\s*"$/;
const PL_CUT_GROUP = /^\d+(?:\.\d+)?\s*"$/;

const plCell = v => String(v == null ? '' : v).replace(/[″”]/g, '"').trim();
const plNorm = s => plCell(s).toLowerCase().replace(/\s+/g, ' ');
const plAdminOnly = () => { if (!(typeof ME !== 'undefined' && ME && ME.admin)) throw new Error('Only an admin may import the printer opening balances.'); };

/** A number from a sheet cell: '-' and blank are 0, '3.42+.80' is 4.22 (see the header), anything else unreadable is NaN. */
function plNum(cell) {
  const t = plCell(cell);
  if (t === '' || t === '-') return 0;
  const parts = t.split('+').map(p => p.trim());
  if (!parts.every(p => /^\d*\.?\d+$/.test(p))) return NaN;
  return plR2(parts.reduce((s, p) => s + parseFloat(p), 0));
}

/** The Vendor master printer a sheet heading stands for: its name or code, in any case; null when none or more than one. */
function plPrinterFor(heading, printers) {
  const h = plNorm(heading);
  const hits = printers.filter(p => plNorm(p.name) === h || plNorm(p.code) === h);
  return hits.length === 1 ? hits[0] : null;
}

/** Where each column is: { fabric, size, average } and the printers [{ col, heading }]; null when this is not the header row. */
function plHeaderColumns(row) {
  const at = name => row.findIndex(c => plNorm(c) === name);
  if (at('fabric name') < 0 || at('size') < 0) return null;
  const printers = row.map((c, col) => ({ col, heading: plCell(c) })).filter(h => h.heading && !PL_SHEET_STATIC_HEADS.includes(plNorm(h.heading)));
  return { fabric: at('fabric name'), size: at('size'), average: at('average'), printers };
}

/** What one data row is: the fabric, the unit and the size key; or a problem line for it. */
function plRowKind(group, sizeText, ownFabric) {
  // a fabric with no width in its name and no size (Duck, Wuffle ...) is running metres of that cloth (Ravi, 3 Dec)
  if (!sizeText) return ownFabric && !PL_CUT_GROUP.test(group) ? { fabric: group, unit: 'm', sizeKey: '' } : { empty: true };
  if (PL_WIDTH_ONLY.test(sizeText)) return { fabric: `${group} ${sizeText.replace(/\s+/g, '')}`, unit: 'm', sizeKey: '' };
  const sizeKey = plSizeKey(sizeText);
  if (!sizeKey) return { problem: `size "${sizeText}" cannot be read` };
  return { fabric: PL_CUT_GROUP.test(group) ? `Sheeting ${group.replace(/\s+/g, '')}` : group, unit: 'pcs', sizeKey };
}

/**
 * The whole sheet as opening receipts. grid = the sheet's rows as arrays of cells. opts = { date, printers: [{ code, name }],
 * fabricKnown? (a fabric name -> true when the Master data has it; left out, fabrics are not checked) }.
 * Answers { moves, sizes: { size key: { metresPerPc } }, problems: [text], counts: { receipts, pcs, metres, sizes, skipped } }. */
function plOpeningFromGrid(grid, opts) {
  const out = { moves: [], sizes: {}, problems: [], counts: { receipts: 0, pcs: 0, metres: 0, sizes: 0, skipped: 0 } };
  const headerAt = grid.findIndex(r => plHeaderColumns(r));
  if (headerAt < 0) { out.problems.push('The sheet has no "Fabric Name | Size" heading row.'); return out; }
  const cols = plHeaderColumns(grid[headerAt]);
  const printers = cols.printers.map(h => ({ h, p: plPrinterFor(h.heading, opts.printers) }));
  printers.filter(x => !x.p).forEach(x => out.problems.push(`Printer "${x.h.heading}" is not in the Vendor master.`));
  if (out.problems.length) return out;

  let group = '';
  grid.slice(headerAt + 1).forEach((row, i) => {
    const rowNo = headerAt + i + 2;   // the sheet's own row number, for the problem lines
    if (plCell(row[cols.fabric])) group = plCell(row[cols.fabric]);
    const sizeText = plCell(row[cols.size]);
    const qtys = printers.map(x => ({ x, qty: plNum(row[x.h.col]) }));
    if (!sizeText && !plCell(row[cols.fabric]) && !qtys.some(q => q.qty || Number.isNaN(q.qty))) return;   // a blank spacer row: nothing at any printer
    const bad = qtys.find(q => Number.isNaN(q.qty));
    if (bad) return void out.problems.push(`Row ${rowNo} (${group} ${sizeText}): "${plCell(row[bad.x.h.col])}" under ${bad.x.h.heading} is not a number.`);
    const kind = plRowKind(group, sizeText, !!plCell(row[cols.fabric]));
    if (kind.empty) return void (qtys.some(q => q.qty) ? out.problems.push(`Row ${rowNo} (${group}): pieces or metres at a printer but no size.`) : out.counts.skipped++);
    if (kind.problem) return void out.problems.push(`Row ${rowNo} (${group}): ${kind.problem}.`);
    plTakeAverage(out, row[cols.average], kind, rowNo);
    if (!qtys.some(q => q.qty)) return void out.counts.skipped++;
    qtys.filter(q => q.qty).forEach(q => plTakeReceipt(out, q, kind, { date: opts.date, rowNo, fabricKnown: opts.fabricKnown, fabricName: opts.fabricName }));
  });
  out.counts.sizes = Object.keys(out.sizes).length;
  return out;
}

/** Notes the Average of a piece size; two different Averages for one size are a problem (the ledger keeps one per size). */
function plTakeAverage(out, cell, kind, rowNo) {
  const avg = plNum(cell);
  if (kind.unit !== 'pcs') return;   // running metres have no Average
  if (Number.isNaN(avg)) return void out.problems.push(`Row ${rowNo}: Average "${plCell(cell)}" is not a number.`);
  if (!avg) return;   // '-' or blank: this size has no Average
  const had = out.sizes[kind.sizeKey];
  if (had && had.metresPerPc !== avg) out.problems.push(`Row ${rowNo}: size ${kind.sizeKey} has two Averages (${had.metresPerPc} and ${avg}).`);
  else out.sizes[kind.sizeKey] = { metresPerPc: avg };
}

/** Adds one printer's opening receipt, or the problem that stops it. */
function plTakeReceipt(out, q, kind, ctx) {
  const where = `Row ${ctx.rowNo} (${kind.fabric} ${kind.sizeKey}, ${q.x.p.name})`;
  const fabric = ctx.fabricName ? ctx.fabricName(kind.fabric) : kind.fabric;   // saved under Master's own spelling
  if (ctx.fabricKnown && !ctx.fabricKnown(kind.fabric)) return void out.problems.push(`${where}: fabric "${kind.fabric}" is not in the Master data.`);
  if (!fabric) return void out.problems.push(`${where}: fabric "${kind.fabric}" is not in the Master data.`);
  const move = plMove('receipt', { id: plOpeningId(q.x.p.code, plFabSame(fabric), kind.sizeKey, kind.unit), no: PL_OPENING_NO, date: ctx.date,
    vendor: { code: q.x.p.code, name: q.x.p.name }, fabric, sizeKey: kind.sizeKey, unit: kind.unit, qty: q.qty, note: PL_OPENING_NOTE });
  const problem = plCheckShape(move) || (out.moves.some(m => m.id === move.id) ? 'the same fabric and size appears twice for this printer' : '');
  if (problem) return void out.problems.push(`${where}: ${problem}.`);
  out.moves.push(move);
  out.counts.receipts++;
  const total = kind.unit === 'm' ? 'metres' : 'pcs';
  out.counts[total] = plR2(out.counts[total] + q.qty);
}

/* ---------- admin: look, then save ---------- */
/** The name Master data holds a sheet's fabric under: "Sheeting 62\"" or, when Master leaves the inch mark off, "Sheeting 62"; '' when it has neither (Ravi, 3 Dec). */
function plMasterFabric(name) {
  const m = GD.master(name) || GD.master(String(name).replace(/"\s*$/, ''));
  return m ? String(m.rfd || '') : '';
}

/** What importing this sheet would do, from the live Vendor and Master data. Reads nothing from the ledger and writes nothing. */
async function plImportDryRun(grid) {
  plAdminOnly();
  if (!await plMasterLoaded()) return plMasterMissingResult();
  const printers = flowPrinters().map(v => ({ code: v.code, name: v.desc || v.name }));
  const unlisted = new Set();
  // Ravi, 3 Dec: a fabric Master does not list (Sheeting 58, Canvas, Runner ...) is loaded as the sheet writes it, without the inch mark,
  // the way the Send to printers window names that cloth; the dry run says which ones.
  const fabricName = name => plMasterFabric(name) || (unlisted.add(name), name.replace(/"\s*$/, ''));
  const res = plOpeningFromGrid(grid, { date: PL_OPENING_DAY, printers, fabricName });
  return Object.assign(await plSortAgainstLedger(res), { unlisted: [...unlisted].sort() });
}
/** The sheet's receipts set against what each printer's ledger already holds. The id is the same for the same printer, fabric (any case,
 *  inch mark or spacing: plFabSame), size and unit, so a reload after Master changed a spelling finds its own lines. Adds to the result:
 *  { already: receipts the ledger holds with the same quantity, different: [words] for ids held with ANOTHER quantity -- those are left as
 *  they are, never overwritten }. A ledger that cannot be read is a problem line (never taken for an empty ledger), so nothing is saved. */
async function plSortAgainstLedger(res) {
  const held = new Map();
  for (const code of new Set(res.moves.map(m => m.vendor.code))) {
    const book = await plLoad(code);
    if (book.failed) return Object.assign(res, { already: 0, different: [], fresh: res.moves, problems: res.problems.concat(`The Printer Ledger of ${code} could not be read, so what is already loaded cannot be checked. Press Refresh and try again.`) });
    book.moves.filter(m => !m.void).forEach(m => held.set(m.id, m));
  }
  const old = res.moves.map(m => ({ m, was: held.get(m.id) })).filter(x => x.was);
  const different = old.filter(x => x.was.qty !== x.m.qty).map(x => `${x.m.vendor.name}, ${x.m.fabric} ${x.m.sizeKey || '(running cloth)'}: the ledger holds ${x.was.qty} ${x.m.unit}, the sheet says ${x.m.qty} — left as it is (correct it with Adjust).`);
  return Object.assign(res, { already: old.length - different.length, different, fresh: res.moves.filter(m => !held.has(m.id)) });
}
/** True once the Greige Desk has the fabric Master. A failed read is logged and answers false: the dry run then stops with a
 * plain problem line, so unknown fabrics are never passed just because the Master was not there to check them. */
async function plMasterLoaded() {
  try { await GD.ensure(); } catch (e) { console.warn('[Printer ledger] the fabric Master could not be loaded:', e && e.message || e); }
  return GD.state() === 'ok';
}
function plMasterMissingResult() {
  return { moves: [], sizes: {}, counts: { receipts: 0, pcs: 0, metres: 0, sizes: 0, skipped: 0 },
    problems: ['The fabric Master data could not be loaded, so the fabrics cannot be checked. Open the Greige Desk once, then try again.'] };
}
/** Saves a dry run's result: receipts per printer (ids already saved are skipped) and the Averages not yet held. Refuses while problems stand. */
async function plImportSave(result) {
  plAdminOnly();
  if (result.problems.length) throw new Error(`The sheet still has ${result.problems.length} problem(s); nothing was saved.`);
  const codes = [...new Set(result.moves.map(m => m.vendor.code))];
  let added = 0, saved = 0;
  for (const code of codes) {
    try { added += await plSave(code, () => ({ add: result.moves.filter(m => m.vendor.code === code) })); saved++; }
    catch (e) { throw Object.assign(new Error(`${saved} of ${codes.length} printers saved before it stopped (${code}: ${e && e.message || e}). Press Save again to save the rest; lines already saved are skipped.`), { partial: true }); }
  }
  return { added, sizesAdded: await plSaveSizes(result.sizes) };
}

/** Writes each size's Average only where none is held; a size somebody else wrote first is left as theirs. */
async function plSaveSizes(sizes) {
  const stamp = { at: new Date().toISOString(), by: plWho() };
  let added = 0;
  for (const key of Object.keys(sizes)) {
    const said = await ptCas(`${PL_ROOT}/sizes/${plKey(key)}`, null, Object.assign({}, sizes[key], stamp));
    if (!said) added++;
  }
  return added;
}
