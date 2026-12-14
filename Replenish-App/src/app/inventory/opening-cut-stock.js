/* ==== OPENING CUT STOCK ==== */
/* OPENING CUT STOCK: the cut pieces on our own shelf when counting began, read from the store's stock sheet (Ravi, 3 Dec).
 * One job: turn the sheet's "Stock" column of the width groups (58", 62", 72" ...) into lines for the Greige Desk's
 * Cut to size column, show them first, and hand them to the desk to save.
 *
 * The sheet is the one the Printer Ledger opening list reads (printer-ledger-import.js; its heading and cell helpers are reused):
 *   - A group written as a width (62") is cut pieces of "Sheeting 62\"", sizes such as 60*90. Its "Stock" column is the pieces
 *     on our shelf. The printer columns (bagru, Ar Textile ...) belong to the Printer Ledger and are not read here.
 *   - Every other group (Sheeting / Voil / Canvas metres, Duck, Lilan, Gija, Parcel, Runner) is not cut stock: left out.
 *   - A round size (60-R) cannot be held by the cut desk, which works in width x length: those rows are NOT loaded and are
 *     listed on their own in the dry run, so nothing is lost silently.
 *   - '-' and blank mean no pieces: the row is skipped.
 *
 * Errors, one strategy: reading the sheet is a pure function that never writes; anything it cannot place (a fabric not in
 * Master data, a width wider than the cloth, an odd number, a size it cannot read) is a problem line naming the sheet row, and
 * while any problem stands nothing may be saved. Saving is stock: it is admin only and fails loudly, in words. A file that
 * cannot be read falls back to a message and a console line; nothing is written. A save that stops half way says how many lines
 * were saved and to press Load again: lines already saved are skipped.
 *
 * UNDO (an admin, in the database): allowed only while no 'Cut pieces to printer' row has lot OPENING-2026-12-03. In Firebase
 * pt_gdTest/fab remove the children whose key starts OPEN-CUT-, then reload the desk. The in-app Remove button cannot do it:
 * cut-to-size rows are locked. More in docs/printer-ledger/OPENING-CUT-NOTES.md. Run twice, the second load adds nothing:
 * every line has a stable id (OPEN-CUT-<fabric>-<size>) and ids already in the desk are skipped. */
const OCS_PROBLEMS_SHOWN = 12;   // problem lines listed in the dry run; the rest are counted
const OCS = { saving: false };

/** A key safe inside a database path: capitals and digits, the inch mark as IN, anything else a dash. */
const ocsKey = text => plCell(text).toUpperCase().replace(/"/g, 'IN').replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');
/** The id one line is saved under: the same fabric and size always give the same id, however Master spells the fabric (Sheeting 58 and
 *  Sheeting 58" are one cloth, plFabSame): a reload after Master adds the inch mark must not load the stock twice (4 Dec review). */
const ocsId = line => `OPEN-CUT-${ocsKey(plFabSame(line.fabric))}-${ocsKey(`${line.w}x${line.l}`.replace(/\./g, 'p'))}`;
/** An id as it is compared with the desk's: lines loaded on 3 Dec carry the inch mark of the Master spelling (…-62IN-…); it is dropped. */
const ocsIdBase = id => String(id).replace(/(\d)IN(?=-)/g, '$1');

/**
 * The cut stock on the sheet. grid = the sheet's rows as arrays of cells.
 * Answers { rows: [{ rowNo, fabric, w, l, pcs }], rounds: [{ rowNo, fabric, size, pcs }], skipped, problems: [text] }. */
function ocsRowsFromGrid(grid) {
  const out = { rows: [], rounds: [], skipped: 0, problems: [] };
  const headerAt = grid.findIndex(r => plHeaderColumns(r));
  if (headerAt < 0) { out.problems.push('The sheet has no "Fabric Name | Size" heading row.'); return out; }
  const cols = plHeaderColumns(grid[headerAt]);
  const stockCol = grid[headerAt].findIndex(c => plNorm(c) === 'stock');
  if (stockCol < 0) { out.problems.push('The sheet has no "Stock" column.'); return out; }
  let group = '';
  grid.slice(headerAt + 1).forEach((row, i) => {
    if (plCell(row[cols.fabric])) group = plCell(row[cols.fabric]);
    if (PL_CUT_GROUP.test(group)) ocsTakeRow(out, { row, rowNo: headerAt + i + 2, group, cols, stockCol });   // the sheet's own row number
  });
  return out;
}

/** One row of a width group: pieces of a size, a round size set aside, a skip, or a problem line. */
function ocsTakeRow(out, at) {
  const sizeText = plCell(at.row[at.cols.size]), fabric = `Sheeting ${at.group.replace(/\s+/g, '')}`;
  const pcs = plNum(at.row[at.stockCol]), where = `Row ${at.rowNo} (${fabric} ${sizeText})`;
  if (PL_WIDTH_ONLY.test(sizeText)) return;   // a width on its own is running metres, already on the screen
  if (Number.isNaN(pcs)) return void out.problems.push(`${where}: "${plCell(at.row[at.stockCol])}" under Stock is not a number.`);
  if (!pcs) { if (sizeText) out.skipped++; return; }
  if (!sizeText) return void out.problems.push(`Row ${at.rowNo} (${fabric}): pieces in Stock but no size.`);
  if (pcs !== Math.floor(pcs)) return void out.problems.push(`${where}: ${pcs} pieces is not a whole number.`);
  if (PL_ROUND_SIZE.test(sizeText)) return void out.rounds.push({ rowNo: at.rowNo, fabric, size: sizeText, pcs });
  const wl = GD.parseSize(sizeText);
  if (!wl) return void out.problems.push(`${where}: size "${sizeText}" cannot be read.`);
  out.rows.push({ rowNo: at.rowNo, fabric, w: wl[0], l: wl[1], pcs });
}

/**
 * The sheet's lines checked against Master data. look = { rfdName(fabric) -> the name Master data holds it under, '' when it has none, widthOf(fabric) -> the
 * RFD width in inches, 0 when none }. The width is the side that fits the cloth, as the cut desk reads a size (a piece written
 * 90*60 on 62" cloth is 60 wide). Answers { rows: lines with an id, problems: [text] }; the same fabric and size twice is a problem. */
function ocsCheckLines(rows, look) {
  const out = { rows: [], problems: [] };
  rows.forEach(r => {
    const where = `Row ${r.rowNo} (${r.fabric} ${r.w}*${r.l})`, cloth = look.widthOf(r.fabric);
    const master = look.rfdName(r.fabric);
    if (!master) return void out.problems.push(`${where}: fabric "${r.fabric}" is not in the Master data.`);
    // saved under Master's own spelling, so the Inventory line and the id are the same however the sheet writes it
    const line = Object.assign({}, r, { fabric: master }, cloth > 0 && r.w > cloth && r.l <= cloth ? { w: r.l, l: r.w } : {});
    if (cloth > 0 && line.w > cloth) return void out.problems.push(`${where}: ${r.fabric} is ${cloth}" wide, a ${line.w}" piece is wider than the cloth.`);
    line.id = ocsId(line);
    if (out.rows.some(x => x.id === line.id)) return void out.problems.push(`${where}: the same fabric and size appears twice.`);
    out.rows.push(line);
  });
  return out;
}

/* A fabric Master does not list but whose name ends in its width (Sheeting 58) is loaded as written, without the inch mark, the way
 * the desk already names that cloth (Ravi, 3 Dec). A name with no width at the end is still refused. */
const ocsWidthName = name => (/\s\d+(?:\.\d+)?$/.test(String(name).replace(/"\s*$/, '')) ? String(name).replace(/"\s*$/, '') : '');
const ocsWidthIn = name => { const m = ocsWidthName(name).match(/(\d+(?:\.\d+)?)$/); return m ? parseFloat(m[1]) : 0; };

/* ---------- admin: look, then load ---------- */
const ocsAdminOnly = () => { if (!(typeof ME !== 'undefined' && ME && ME.admin)) throw new Error('Only an admin may load the opening cut stock.'); };
const ocsPcs = list => list.reduce((sum, x) => sum + x.pcs, 0);

/** What loading this sheet would do, from the live fabric Master and the desk's own rows. Writes nothing.
 * Answers { rows, fresh (not yet in the desk), rounds, skipped, problems, counts }. */
async function ocsDryRun(grid) {
  ocsAdminOnly();
  const sheet = ocsRowsFromGrid(grid), held = await ocsHeldIds();
  const checked = held === null ? { rows: [], problems: ['The fabric Master data could not be loaded, so the fabrics cannot be checked. Open the Greige Desk once, then try again.'] }
    : ocsCheckLines(sheet.rows, { rfdName: name => plMasterFabric(name) || ocsWidthName(name), widthOf: name => GD.rfdWidth(name) || ocsWidthIn(name) });
  const heldBase = new Set((held || []).map(ocsIdBase));
  const fresh = checked.rows.filter(r => !heldBase.has(ocsIdBase(r.id)));
  return { rows: checked.rows, fresh, rounds: sheet.rounds, skipped: sheet.skipped, problems: sheet.problems.concat(checked.problems),
    counts: { rows: checked.rows.length, pcs: ocsPcs(checked.rows), fresh: fresh.length, freshPcs: ocsPcs(fresh), rounds: sheet.rounds.length, roundPcs: ocsPcs(sheet.rounds) } };
}
/** The ids already in the desk, or null when the desk cannot be read (a read that failed is never taken as an empty desk). */
async function ocsHeldIds() {
  try { await GD.ensure(); } catch (e) { console.warn('[Opening cut stock] the Greige Desk could not be read:', e && e.message || e); }
  return GD.state() === 'ok' ? GD.openingCutHeld() : null;
}

/** Saves a dry run's new lines through the desk. Refuses while problems stand, and while a save is running. Answers { added, already }. */
async function ocsSave(result) {
  ocsAdminOnly();
  if (result.problems.length) throw new Error(`The sheet still has ${result.problems.length} problem(s); nothing was saved.`);
  if (OCS.saving) throw new Error('Still saving. Wait a moment, then look at the Cut to size column before trying again.');
  OCS.saving = true;
  try { return await GD.openingCutSave(result.fresh); }
  finally { OCS.saving = false; }
}

/* ---------- the dialog ---------- */
function ocsDryRunHtml(res) {
  const c = res.counts, list = res.problems.slice(0, OCS_PROBLEMS_SHOWN).map(p => `<li>${esc(p)}</li>`).join('')
    + (res.problems.length > OCS_PROBLEMS_SHOWN ? `<li>…and ${esc(nf(res.problems.length - OCS_PROBLEMS_SHOWN))} more.</li>` : '');
  const already = c.rows - c.fresh;
  return `<div>This sheet has <b>${esc(nf(c.rows))}</b> cut sizes with <b>${esc(nf(c.pcs))}</b> pcs on our shelf. `
    + `<b>${esc(nf(c.fresh))}</b> are new (<b>${esc(nf(c.freshPcs))}</b> pcs); ${esc(nf(already))} are already loaded. `
    + `${esc(nf(res.skipped))} row(s) have no pieces and are left out. Loading puts them in Cut to size, in lot ${esc(GD.openingCutLot)}, and does not touch RFD on the shelf. Nothing is saved yet.</div>`
    + (c.rounds ? `<div class="muted" style="margin-top:10px">Not loaded: round sizes (${esc(nf(c.rounds))} rows, ${esc(nf(c.roundPcs))} pcs). The cut desk holds width × length only.</div>` : '')
    + (res.problems.length ? `<div class="err" style="margin-top:10px"><b>${esc(nf(res.problems.length))} problem(s) to fix first:</b><ul style="margin:6px 0 0 18px">${list}</ul></div>` : '');
}

/** The Load opening cut stock button: a file picker, then the dry run. */
function ocsPick() {
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.xlsx';
  input.onchange = () => { if (input.files[0]) ocsRead(input.files[0]); };
  input.click();
}
async function ocsRead(file) {
  let res;
  try { res = await ocsDryRun(await pkReadXlsx(new Uint8Array(await file.arrayBuffer()))); }
  catch (e) { console.warn('[Opening cut stock] the sheet was not read:', e && e.message || e); return void flowSayBox('The opening cut stock sheet could not be read: ' + (e && e.message || e)); }
  const n = res.counts.fresh;
  ptOpenDialog({ title: 'Opening cut stock: check before loading', subtitle: file.name, html: ocsDryRunHtml(res), wide: true,
    saveLabel: `Load ${nf(n)} rows`, onSave: res.problems.length || !n ? null : () => ocsConfirm(res) });
}
async function ocsConfirm(res) {
  let done;
  try { done = await ocsSave(res); }
  catch (e) {
    console.warn('[Opening cut stock] not finished:', e && e.message || e);
    GD.open();   // lines saved before the stop are already in the desk: draw them
    return 'Not finished. ' + (e && e.message || e);
  }
  GD.open();   // draw the Inventory again with the new pieces
  flowSayBox(`Opening cut stock loaded: ${nf(done.added)} new, ${nf(done.already)} already there. Loading the same sheet again adds nothing.`);
  return '';
}
