/* ================= CUT TO SIZE FROM THE SEND TO PRINTER CARD (Vishesh, 27 Nov) =================
 *
 * Cutting is allotted from the order list of the Send to printer card, its "Cut pieces" tab: no challan is made and there
 * is no separate Send to cutting button. Ticked lines show under RFD on shelf on the Greige Desk as "yet to be cut":
 * Waiting to cut → (Cut done), then in the Cut to size column, on screen and as a download. No approval. The cloth leaves RFD on shelf when the lines are allotted.
 *   - a printed line (printed on the SKU itself) then goes: (Send to printer) → in transit, until the printer presses
 *     "Cloth received". Its printer challan (ch.fromCut) takes nothing more from the shelf.
 *   - a line with no printing is finished at Cut done. Allotting marks its fabric ready (as Send to cutting did), so it
 *     shows on Cutting Data with its lot.
 *
 * ONE RECORD PER ORDER LINE, so a product can never be in cutting twice: pt_flowDemand/<line>/cutPc =
 *   { no, status, orderNo, orderDate, sku, article, item, fabric, size, pcs, perPc, metres, printer, noPrint, was, at, by,
 *     ready, cutAt, challan }
 * `no` marks one allotment and its stock rows (GD.cutIssue / GD.cutReturn); it is not shown to anyone.
 *
 * On for everybody, no switch (Vishesh, 27 Nov).
 * Errors: every save is stock, so a refusal or failure is said in words and nothing is guessed. The priority reads are quiet
 * (console line; lines then show "No priority"). */
/* THE APP'S OWN YES / NO BOX (Vishesh, 3 Dec: pressing "Make cutting list" gave "No cutting list was made." with no box to answer):
 * the browser's own confirm box can be blocked by the browser or the window the ERP sits in, and then answers "no" without
 * showing anything. Every question and notice of the cutting list is asked in a box the app draws itself. Resolves true on the
 * yes button, false on no / Escape; with no: '' it is a notice with one button and always resolves true.
 * Errors: if the page cannot draw (no document) it resolves false, which only ever means "do nothing". */
function flowAskBox(text, o) {
  const opt = Object.assign({ yes: 'Yes', no: 'No' }, o);
  if (typeof document === 'undefined' || !document.body || !document.createElement) return Promise.resolve(false);
  return new Promise(resolve => {
    const shade = document.createElement('div'), box = document.createElement('div'), msg = document.createElement('div'), row = document.createElement('div');
    shade.setAttribute('role', 'alertdialog'); shade.setAttribute('aria-modal', 'true');
    shade.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px';
    box.style.cssText = 'background:#fff;color:#0f172a;border-radius:12px;padding:18px 20px;max-width:460px;width:100%;box-shadow:0 10px 40px rgba(0,0,0,.3);font:14px/1.5 system-ui,sans-serif';
    msg.style.cssText = 'white-space:pre-wrap;margin-bottom:16px'; msg.textContent = String(text);
    row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
    const done = yes => { document.removeEventListener('keydown', key, true); shade.remove(); resolve(yes); };
    const key = ev => { if (ev.key === 'Escape') { ev.stopPropagation(); done(!opt.no); } };
    const button = (words, yes, primary) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = words; b.onclick = () => done(yes);
      b.style.cssText = 'padding:8px 16px;border-radius:8px;border:1px solid #cbd5e1;cursor:pointer;font:inherit;' + (primary ? 'background:#0f172a;color:#fff;border-color:#0f172a' : 'background:#fff;color:#0f172a');
      return b;
    };
    if (opt.no) row.appendChild(button(opt.no, false, false));
    const yes = button(opt.yes, true, true); row.appendChild(yes);
    box.appendChild(msg); box.appendChild(row); shade.appendChild(box); document.body.appendChild(shade);
    document.addEventListener('keydown', key, true); yes.focus();
  });
}
/** A notice with one button. */
const flowSayBox = text => flowAskBox(text, { yes: 'OK', no: '' });

/* ---- priority: the order line's own P1–P4, else the SKU's tag, else none (which goes last) ---- */
async function flowPriLoad() {
  try {
    if (typeof SOX !== 'undefined' && !SOX.rows) SOX.rows = ptList(await ptGet('pt_salesOrders'));
    if (!PTE.priority) PTE.priority = (await ptGet('pt_skuPriority')) || {};
  } catch (e) { console.warn(`Priority could not be read (${e.message || e}) — lines show "No priority".`); }
}
const flowPriClean = v => { const s = String((v && typeof v === 'object' ? v.priority || v.value : v) || '').trim().toUpperCase(); return /^P[1-4]$/.test(s) ? s : ''; };
function flowPri(orderNo, sku) {
  const no = obUC(orderNo), code = obUC(sku);
  const so = ((typeof SOX !== 'undefined' && SOX.rows) || []).find(o => o && obUC(o._id) === no);
  const own = ((so && so.lines) || []).filter(l => l && obUC(l.sku) === code).map(l => flowPriClean(l.priority)).filter(Boolean).sort()[0];
  return own || flowPriClean(((typeof PTE !== 'undefined' && PTE.priority) || {})[code]);
}
const flowPriRank = p => (p ? +p.slice(1) : 9);
const flowPriText = p => p || 'No priority';
/** P1 → P4 → none; inside one priority the oldest order first; an order's lines stay together, placed by its most urgent. */
function flowPriSort(list, of) {
  const best = new Map();
  list.forEach(x => { const o = of(x), k = String(o.orderNo), r = flowPriRank(o.priority); if (!best.has(k) || r < best.get(k)) best.set(k, r); });
  return list.slice().sort((a, b) => {
    const x = of(a), y = of(b);
    return best.get(String(x.orderNo)) - best.get(String(y.orderNo))
      || String(x.orderDate || '').localeCompare(String(y.orderDate || '')) || String(x.orderNo).localeCompare(String(y.orderNo))
      || flowPriRank(x.priority) - flowPriRank(y.priority);
  });
}

/* ---- the records ---- */
/* 'ready' is a step removed on 27 Nov; a record saved with it is simply still waiting to be cut */
const FLOW_CP_LABEL = { wait: 'Waiting to cut', ready: 'Waiting to cut', cut: 'Cut done', sending: 'Going to the printer', sent: 'Sent to printer' };
/** The line's record while it is still in cutting: null once it has gone to a printer (unless that challan was cancelled),
 *  or once a line with no printing is cut (Cut done here, or its pieces recorded on Cutting Data). */
function flowCpActive(key) {
  const r = (((typeof FLOW !== 'undefined' && FLOW.dem) || {})[key] || {}).cutPc;
  if (!r || (r.noPrint && (r.status === 'cut' || flowCpLineCut(key)))) return null;
  if (r.status === 'sending') return flowCpSending(key, r);
  if (r.status !== 'sent') return r;
  const ch = (FLOW.ch || {})[r.challan];
  return ch && ch.cancelled ? Object.assign({}, r, { status: 'cut' }) : null;
}
/** Cutting Data already holds cut pieces for the line. */
function flowCpLineCut(key) {
  const x = flowRows().find(y => y.s.key === key);
  return !!(x && x.s.cut);
}
/** A send that was cut short (page closed): gone if its challan was written, else 'cut' again after ten minutes. */
const FLOW_CP_SEND_MS = 600e3;
function flowCpSending(key, r) {
  const written = Object.values(FLOW.ch || {}).some(c => c && !c.cancelled && (c.fromCut === r.no || (c.fromCutNos || []).includes(r.no)) && c.at >= r.sendingAt && (c.lines || []).some(l => l.key === key));
  if (written) return null;
  return Date.now() - Date.parse(r.sendingAt) > FLOW_CP_SEND_MS ? Object.assign({}, r, { status: 'cut' }) : r;
}
/** The pieces of one fabric in Cut to size, most urgent first. */
function flowCpList(fabric) {
  const F = flowFabKey(fabric);
  const list = Object.keys((typeof FLOW !== 'undefined' && FLOW.dem) || {}).map(key => ({ key, rec: flowCpActive(key) }))
    .filter(x => x.rec && flowFabKey(x.rec.fabric) === F)
    .map(x => Object.assign({}, x.rec, { key: x.key, priority: flowPri(x.rec.orderNo, x.rec.sku) }));
  return flowPriSort(list, x => x);
}
/** Writes a line's record only if it is still what this screen read. '' when saved, else why not. */
async function flowCpPut(key, next) {
  const seen = ((FLOW.dem || {})[key] || {}).cutPc || null;
  const path = `pt_flowDemand/${key}/cutPc`, moved = 'Somebody changed this line meanwhile — press Refresh.';
  try {
    /* compared field by field, then swapped against the database's own copy: its field order is not this screen's */
    const fresh = await ptGetFresh(path);
    if (!ptSame(fresh, seen) || (await ptCas(path, fresh, next))) return moved;
  } catch (e) { return 'Could not save: ' + (e.message || e); }
  FLOW.dem = Object.assign({}, FLOW.dem, { [key]: Object.assign({}, (FLOW.dem || {})[key], { cutPc: next }) });
  return '';
}

/* ---- what one line says, on the card, in Cut to size and in the downloads ---- */
function flowCpDetail(l) {
  const sku = obUC(l.x.r.sku);
  let m = null; try { m = cutSkuOf(l.x.r.sku); } catch (e) { m = null; }
  m = m || {};
  return { orderNo: String(l.x.r.orderNo || ''), orderDate: String(ptIsoDate(l.x.r.orderDate) || ''), sku,
    article: [m.articleType || l.x.r.articleType, m.articleSubtype || m.subtype || l.x.r.articleSubtype].filter(Boolean).join(' · '),
    item: flowChItem(l.x.r), fabric: ((l.x.s.plan || {}).fabric || {}).name || '', size: String(l.x.r.size || m.size || '').trim(),
    pcs: l.pcs, perPc: l.perPc, metres: l.metres, priority: l.priority || '' };
}
const FLOW_CP_COLS = [['Priority', x => flowPriText(x.priority), 11], ['Order no', x => x.orderNo, 22], ['Order date', x => x.orderDate, 12],
  ['SKU / article no', x => x.sku, 16], ['Article details', x => x.article, 24], ['Product name', x => x.item, 36], ['Fabric', x => x.fabric, 14],
  ['Piece size', x => x.size, 14], ['Pieces to cut', x => x.pcs, 13], ['Length of each piece (m)', x => x.perPc, 22], ['Total length (m)', x => x.metres, 16],
  ['Cutting', x => x.cutting || 'Cut to size', 18], ['Printer', x => x.printerName || '', 22], ['Allotted on', x => x.allotted || '', 13], ['Status', x => x.status, 22]];
function flowCpXlsx(name, rows) {
  const head = { b: 1, fill: 'F1EFE8' };
  const sheet = [FLOW_CP_COLS.map(c => ({ v: c[0], st: head }))].concat(rows.map(r => FLOW_CP_COLS.map(c => ({ v: c[1](r), st: {} }))));
  try {
    const bytes = flowRepXlsx([{ name: 'List', rows: sheet, freeze: { x: 0, y: 1 }, widths: FLOW_CP_COLS.map(c => c[2]), merges: [], filter: 'A1:O' + sheet.length, heights: {} }]);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    a.download = name.replace(/[^A-Za-z0-9._-]+/g, '-') + '.xlsx';
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    return '';
  } catch (e) { console.error(`Download ${name} failed:`, e); return 'The Excel file could not be made. Nothing was downloaded.'; }
}
/** The Send to printer card's list, every line in the card's own order: cut pieces first, then running cloth. */
function flowCpCardRows(S) {
  return FLOW_SH_KINDS.flatMap(([kind, label]) => S.lines.filter(l => flowShKind(l) === kind).map(l => {
    const as = flowShAs(S, l), why = flowShWhyNot(S, l);
    return Object.assign(flowCpDetail(as), { cutting: kind === 'cut' ? 'Cutting required' : label,
      printerName: l.noPrint ? 'No printing' : flowShVname(flowShPrn(S, l)),
      status: why || 'Waiting on Demand → RFD' });
  }));
}

/* ---- allotting from the card ---- */
/** The no-printing lines of a fabric that cloth off the shelf may go for, shaped like the card's own lines. */
function flowCpNoPrintLines(fabric) {
  return flowCutLines(fabric).map(c => {
    const x = flowRows().find(y => y.s.key === c.key);
    return { x, key: c.key, pcs: c.pcs, perPc: c.pcs ? flowR2(c.metres / c.pcs) : 0, metres: c.metres, printer: '', printerName: '',
      print: null, printKey: '', priority: flowPri(c.orderNo, c.sku), noPrint: true, ready: c.ready, was: c.was };
  }).filter(l => l.x && l.pcs > 0);
}
/** The ticked cut lines as they will be allotted; `err` in words when this tick cannot go to Cut to size. */
function flowCpPicked(S) {
  const go = flowShGoing(S), cut = go.filter(l => flowShKind(l) === 'cut');
  if (!cut.length) return { err: 'Tick at least one cut-pieces line.' };
  if (cut.length !== go.length) return { err: 'Running cloth is ticked too. Send the cut pieces and the running cloth separately.' };
  if (cut.some(l => !!l.x.r.__t) && cut.some(l => !l.x.r.__t)) return { err: 'A test order and a real one cannot be allotted together.' };
  return { lines: cut };
}
/** Removes the records of an allotment whose cloth could not be taken; says which could not be removed. */
async function flowCpUndo(made) {
  const stuck = [];
  for (const r of made) if (await flowCpPut(r.key, null)) stuck.push(r.sku);
  if (!stuck.length) return '';
  console.error(`Cut pieces: records without cloth left behind for ${stuck.join(', ')}`);
  return ` These still show in Cut to size without their cloth — take them back: ${stuck.join(', ')}.`;
}
function flowCpRecord(l, no, note) {
  const rec = Object.assign(flowCpDetail(l), { no, status: 'wait', note: note || '', at: new Date().toISOString(), by: ME.email || '',
    printer: { code: String(l.to || ''), name: l.noPrint ? '' : flowShVname(l.to) } });
  delete rec.priority;
  /* the database keeps no empty values, so "was" is written only when the line had a mark before */
  if (l.noPrint) { rec.noPrint = true; if (l.was) rec.was = l.was; }
  return rec;
}
/** A no-printing line is marked fabric ready by the allotment, so its mark must still be what the card read. */
async function flowCpMarkMoved(l) {
  if (!l.noPrint) return '';
  try {
    if (ptSame(await ptGetFresh(`pt_flowDemand/${l.key}/fabricReady`), l.was)) return '';
  } catch (e) { return 'could not be checked: ' + (e.message || e); }
  return 'somebody changed this line meanwhile — press Refresh';
}
/** Each line claimed, then the cloth taken off the shelf for the lines that were claimed. { err } or { no, rows, said }. */
async function flowCpAllot(fabric, lines, note) {
  const metres = flowR2(lines.reduce((a, l) => a + l.metres, 0));
  await GD.cutFresh();   // another PC may have taken cloth since this one read the desk
  const short = GD.cutCheck(fabric, metres); if (short) return { err: short };
  const no = 'cut-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  const made = [], errs = [];
  for (const l of lines) {
    const rec = Object.assign(flowCpRecord(l, no, note), { fabric });
    const er = flowCpActive(l.key) ? 'already in Cut to size' : (await flowCpMarkMoved(l)) || (await flowCpPut(l.key, rec));
    if (er) errs.push(`${rec.sku}: ${er}`); else made.push(Object.assign({ key: l.key }, rec));
  }
  if (!made.length) return { err: errs.join(' ') || 'Nothing was saved.' };
  const stock = await GD.cutIssue(fabric, no, made);
  if (stock) return { err: stock + (await flowCpUndo(made)) };
  return { no, rows: made, said: errs.join(' ') };
}

/** Send to Cut to size pressed on the card: allots, then shows the list. '' closes the card. */
async function flowCpCardSave(S) {
  const picked = flowCpPicked(S); if (picked.err) return picked.err;
  /* "Use fabric at printer" (Printer ledger): the pieces a printer already holds are not cut again -- a held challan tells the
   * printer to use them (flow-challan.js plcHoldAll); only the rest goes on the cutting list. With the switch off all of it does. */
  const parts = plcParts(plcCovers(S), picked.lines);
  if (!(await flowAskBox(flowCpCardQuestion(parts), { yes: parts.shelf.length ? 'Yes, make the cutting list' : 'Yes, tell the printers', no: 'Cancel' }))) return 'No cutting list was made — you pressed Cancel.';
  const held = await plcHoldAll(S, parts.held, S.note);
  /* a printer whose held challan failed has its shelf part wait too (as the Send window does): otherwise the line drops out of the window, half cut */
  const shelf = parts.shelf.filter(l => !held.failed.has(l.to));
  const made = shelf.length ? await flowCpAllot(S.fabric, shelf, S.note) : { rows: [], said: '' };
  if (!held.made.length && made.err) return [made.err].concat(held.errs).join(' ');
  if (parts.held.length && !held.made.length && !made.rows.length) return held.errs.join(' ') || 'Nothing was saved.';
  FLOW_SH = null;
  const showsList = !parts.held.length || made.rows.length > 0;   // nothing held for printers: the result opens as it always did
  const said = [made.err ? `The cutting list was not made: ${made.err}` : showsList ? `${made.rows.length} product(s) are yet to be cut.` : '',
    ...held.made.map(h => `Challan ${h.no} to ${h.to}.`), ...held.errs, ...held.made.map(h => flowChallanPrint(h.no))].filter(Boolean).join(' ');
  setTimeout(() => {
    if (typeof S.after === 'function') S.after('', said);
    if (showsList) flowCpResultOpen(S.fabric, made.no, made.said, S.after);
  }, 0);   // the card closes when this returns
  return '';
}
/** The question before anything is saved: what goes on the cutting list, and what the printers are told to use from their own stock. */
function flowCpCardQuestion(parts) {
  const pcs = parts.shelf.reduce((a, l) => a + l.pcs, 0), m = flowR2(parts.shelf.reduce((a, l) => a + l.metres, 0));
  const heldPcs = parts.held.reduce((a, l) => a + l.pcs, 0);
  const forPrinters = heldPcs ? `${nf(heldPcs)} pcs use the fabric the printer already holds: it gets a challan telling it to use it.` : '';
  if (!parts.shelf.length) return `${forPrinters} Nothing goes on the cutting list and nothing leaves RFD on shelf.`;
  return `Put ${parts.shelf.length} product(s), ${nf(pcs)} pcs, ${nf(m)} m on the cutting list? The cloth leaves RFD on shelf now.${forPrinters ? ' ' + forPrinters : ''}`;
}

/* ---- the presses on a listed line ---- */
async function flowCpCutDone(key) {
  const r = flowCpActive(key);
  if (!r || !flowCpUncut(r)) return 'This piece has moved on — press Refresh.';
  return flowCpPut(key, Object.assign({}, r, { status: 'cut', cutAt: { at: new Date().toISOString(), by: ME.email || '' } }));
}
/** Allotted by mistake: allowed until the piece is cut. The cloth goes back on the shelf, and a no-printing line goes back
 *  to what it was before. */
async function flowCpTakeBack(key) {
  const r = flowCpActive(key);
  if (!r || !flowCpUncut(r)) return 'Only a piece not yet cut can be taken back.';
  await GD.cutFresh();
  if (GD.state() !== 'ok') return 'The Greige Desk could not be read, so nothing was taken back.';
  const er = await flowCpPut(key, null);
  return er || GD.cutReturn(r.no, key, r.noPrint ? { was: r.was || null } : null);
}
/** One cut piece goes to its printer on the usual RFD challan. */
async function flowCpSend(key) {
  const sent = await flowCpSendMany([key]);
  return sent.errs.length ? { err: sent.errs[0] } : { no: sent.made[0].no };
}
/* ONE CHALLAN FOR MANY CUT PIECES (Vishesh, 3 Dec: "give an option of make challan after cutting list was made and send to printer
 * from the cut to size list"): the pieces ticked in Cut to size go on ONE RFD challan to each printer they belong to (a challan
 * has one printer). Each piece is claimed first (status 'sending'), so two people cannot both send it; the challan takes no more
 * cloth (ch.fromCut), and a piece leaves Cut to size when its challan is written.
 * Errors: a refusal is said in words per printer and nothing of that printer's is left half-claimed; a challan that was saved
 * counts as sent even if marking a piece failed (sending again would make a second one), and that is said. */
async function flowCpSendMany(keys) {
  await flowEnsureData();
  const made = [], errs = [], byPrinter = new Map();
  [...new Set(keys)].forEach(key => {
    const r = flowCpActive(key);
    if (!r || r.status !== 'cut') { errs.push('Only a cut piece can be sent — press Refresh.'); return; }
    const x = flowRows().find(y => y.s.key === key);
    if (!x) { errs.push(`${r.orderNo} ${r.sku}: the order line is no longer open, so no challan was made.`); return; }
    const code = String((r.printer || {}).code || '');
    if (!flowShVen(code)) { errs.push(`${(r.printer || {}).name || 'The printer'} is not a printer in the vendor master any more.`); return; }
    if (!byPrinter.has(code)) byPrinter.set(code, []);
    byPrinter.get(code).push({ key, r, x });
  });
  for (const [code, pieces] of byPrinter) {
    const sent = await flowCpSendTo(code, pieces);
    if (sent.err) errs.push(sent.err); else made.push(sent);
  }
  return { made, errs };
}
/** The pieces of one printer: claimed, on one challan, marked sent. { no, printer, pieces } or { err }. */
async function flowCpSendTo(code, pieces) {
  const v = flowShVen(code), claimed = [], stamp = new Date().toISOString();
  for (const p of pieces) {
    const claim = await flowCpPut(p.key, Object.assign({}, p.r, { status: 'sending', sendingAt: stamp }));
    if (claim) { await flowCpRelease(claimed); return { err: claim }; }
    claimed.push(p);
  }
  const lines = pieces.map(p => Object.assign(flowShLine(p.x), { pcs: p.r.pcs, metres: p.r.metres, to: code }));
  const nos = [...new Set(pieces.map(p => p.r.no))];
  const made = await flowShMake(v, lines, 'Cut pieces', pieces[0].r.fabric, { fromCut: nos[0], fromCutNos: nos });
  /* a challan that was saved counts as sent even if marking the lines failed: sending again would make a second one */
  const no = made.no || made.claimed;
  if (!no) await flowCpRelease(claimed);
  const failed = [];
  for (const p of (no ? pieces : [])) {
    const now = (FLOW.dem[p.key] || {}).cutPc;
    const er = await flowCpPut(p.key, Object.assign({}, now, { status: 'sent', challan: no }));
    if (er) failed.push(`${p.r.sku}: ${er}`);
  }
  if (made.err) return { err: made.err };
  return failed.length ? { err: `Challan ${no} is made, but these pieces could not be marked sent: ${failed.join(' ')}` } : { no, printer: (pieces[0].r.printer || {}).name || '', pieces };
}
/** Puts claimed pieces back to Cut done (the challan was not made). Quiet: the next Refresh shows the truth. */
async function flowCpRelease(claimed) {
  for (const p of claimed) {
    const now = (FLOW.dem[p.key] || {}).cutPc;
    if (now && now.status === 'sending') await flowCpPut(p.key, Object.assign({}, now, { status: 'cut' }));
  }
}

/* ---- yet to be cut, and cut: the two lists of the desk ---- */
const flowCpUncut = r => r.status === 'wait' || r.status === 'ready';
const flowCpYetToCut = list => (list || []).filter(flowCpUncut);
const flowCpAlreadyCut = list => (list || []).filter(r => r.status === 'cut' || r.status === 'sending');

/* ---- the list with its buttons: after allotting, and in the desk's Cut to size drop-down ---- */
function flowCpButtons(r) {
  const b = (act, words, cls) => `<button type="button" class="${cls || 'jw-btn jw-primary'}" data-cp="${act}" data-cpkey="${esc(r.key)}">${words}</button>`;
  if (flowCpUncut(r)) return b('cut', 'Cut done') + ' ' + b('back', 'Take back', 'jw-btn ghost');
  if (r.status === 'cut') return b('send', 'Send to printer');
  return '';
}
/** The day a line was allotted, in India. */
const flowCpDay = at => (at ? new Date(at).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '');
const FLOW_CP_FILTERS = [['', 'All'], ['wait', 'Waiting'], ['cut', 'Cut done']];
function flowCpRowHtml(r) {
  const sub = t => `<div class="muted" style="font-size:11px">${esc(t)}</div>`;
  const tick = r.status === 'cut' ? `<input type="checkbox" data-cptick="${esc(r.key)}" aria-label="Tick ${esc(r.sku)} to send to its printer">` : '';
  return `<tr data-cprow="1" data-cpkey="${esc(r.key)}" data-cpst="${flowCpUncut(r) ? 'wait' : 'cut'}"><td>${tick}</td><td><b>${esc(flowPriText(r.priority))}</b></td>`
    + `<td class="gdx-keep">${esc(r.orderNo)}${sub(r.orderDate || '')}</td><td class="gdx-wrap"><b>${esc(r.sku)}</b>${sub([r.article, r.item].filter(Boolean).join(' · '))}</td>`
    + `<td>${esc(r.size || '—')}</td><td class="num">${nf(r.pcs)}</td><td class="num">${nf(r.perPc)} m</td><td class="num">${nf(r.metres)} m</td>`
    + `<td>${esc(r.noPrint ? 'No printing' : (r.printer || {}).name || '')}</td><td class="gdx-keep">${esc(flowCpDay(r.at))}</td><td>${esc(FLOW_CP_LABEL[r.status] || r.status)}</td>`
    + `<td>${flowCpButtons(r)}</td></tr>`;
}
function flowCpTableHtml(rows) {
  const anyCut = rows.some(r => r.status === 'cut');
  const heads = [anyCut ? '<input type="checkbox" data-cptickall="1" aria-label="Tick every cut piece">' : '', 'Priority', 'Order', 'SKU / product', 'Piece size', 'Pieces to cut', 'Length of each piece', 'Total length', 'Printer', 'Allotted', 'Status', 'Next step'];
  const filters = FLOW_CP_FILTERS.filter(([k]) => !k || rows.some(r => (k === 'wait') === flowCpUncut(r)));
  const total = flowR2(rows.reduce((a, r) => a + r.metres, 0)), pcs = rows.reduce((a, r) => a + r.pcs, 0);
  return `<div data-cpwrap="${esc((rows[0] || {}).fabric || '')}"><div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 6px">`
    + '<button type="button" class="jw-btn" data-cpdl="1" style="width:auto">Download List</button>'
    + (anyCut ? '<button type="button" class="jw-btn jw-primary" data-cp="many" style="width:auto" title="One challan to each printer for the cut pieces ticked">Make challan for ticked</button><span class="muted" data-cpsel="1" style="font-size:12px"></span>' : '')
    + (filters.length > 2 ? filters : []).map(([k, words]) => `<button type="button" class="jw-btn${k ? '' : ' jw-primary'}" data-cpf="${k}" aria-pressed="${!k}" style="width:auto">${words}</button>`).join('')
    + '<input type="search" data-cpq="1" placeholder="Search order, SKU or printer" aria-label="Search cut to size" style="width:auto;flex:0 1 280px"></div>'
    + `<div class="box scroll"><table class="ct li"><thead><tr>${heads.map(h => `<th${/^(Pieces|Length|Total)/i.test(h) ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>`
    + rows.map(flowCpRowHtml).join('')
    + `<tr><td colspan="5"><b>Total · ${nf(rows.length)} product${rows.length === 1 ? '' : 's'}</b></td><td class="num"><b>${nf(pcs)}</b></td><td></td><td class="num"><b>${nf(total)} m</b></td><td colspan="4"></td></tr>`
    + '</tbody></table></div></div>';
}
/** Shows the rows that match the status picked and every word typed. */
function flowCpFilter(wrap) {
  const words = String(wrap.querySelector('[data-cpq]').value || '').toLowerCase().split(/\s+/).filter(Boolean);
  const status = (wrap.querySelector('[data-cpf][aria-pressed="true"]') || { getAttribute: () => '' }).getAttribute('data-cpf');
  wrap.querySelectorAll('[data-cprow]').forEach(tr => {
    const t = tr.textContent.toLowerCase();
    tr.hidden = !((!status || tr.getAttribute('data-cpst') === status) && words.every(w => t.includes(w)));
  });
}
function flowCpPickStatus(button) {
  const wrap = button.closest('[data-cpwrap]');
  wrap.querySelectorAll('[data-cpf]').forEach(b => { b.setAttribute('aria-pressed', String(b === button)); b.classList.toggle('jw-primary', b === button); });
  flowCpFilter(wrap);
}
const flowCpSheetRows = rows => rows.map(r => Object.assign({}, r, { printerName: r.noPrint ? 'No printing' : (r.printer || {}).name || '',
  allotted: flowCpDay(r.at), status: FLOW_CP_LABEL[r.status] || r.status }));
/** Downloads the rows on screen, in the order shown. */
function flowCpDownload(wrap) {
  const fabric = wrap.getAttribute('data-cpwrap');
  const shown = new Set([...wrap.querySelectorAll('[data-cprow]')].filter(tr => !tr.hidden).map(tr => tr.getAttribute('data-cpkey')));
  const rows = flowCpList(fabric).filter(r => shown.has(r.key));
  return rows.length ? flowCpXlsx(`cut-to-size-${fabric}-${dToday()}`, flowCpSheetRows(rows)) : 'No row is on screen to download.';
}

/* The list shown after allotting: { fabric, no, after }. */
let FLOW_CP = null;
const flowCpShownRows = () => flowCpList(FLOW_CP.fabric).filter(r => r.no === FLOW_CP.no);
function flowCpResultOpen(fabric, no, said, after) {
  FLOW_CP = { fabric, no, after };
  flowCpWire();
  ptOpenDialog({
    title: 'Yet to be cut', wide: true,
    subtitle: `${fabric} · saved. Find these under RFD on shelf on the Greige Desk.${said ? ' ' + said : ''}`,
    html: '<div id="flcpBody"></div>',
    saveLabel: 'Done', onSave: async () => '',
  });
  flowCpDraw();
}
function flowCpDraw() { const box = $('flcpBody'); if (box && FLOW_CP) box.innerHTML = flowCpTableHtml(flowCpShownRows()); }

/** One press of a Cut to size button. Returns { ok, text } to say; null when the person said no. */
/** Ticks: the header box ticks or clears every cut piece on screen; the line beside the buttons says what is ticked. */
function flowCpTick(box) {
  const wrap = box.closest('[data-cpwrap]'); if (!wrap) return;
  if (box.hasAttribute('data-cptickall')) wrap.querySelectorAll('[data-cprow]:not([hidden]) [data-cptick]').forEach(b => { b.checked = box.checked; });
  const keys = [...wrap.querySelectorAll('[data-cptick]:checked')].map(b => b.getAttribute('data-cptick'));
  const rows = keys.map(k => flowCpActive(k)).filter(Boolean), say = wrap.querySelector('[data-cpsel]');
  if (say) say.textContent = rows.length ? ` ${nf(rows.length)} ticked · ${nf(rows.reduce((a, r) => a + r.pcs, 0))} pcs · ${nf(flowR2(rows.reduce((a, r) => a + r.metres, 0)))} m` : '';
}
/** Make challan for the ticked pieces: asks first, then one challan per printer, each opened to print. null when the person said no. */
async function flowCpPressMany(wrap) {
  const keys = wrap ? [...wrap.querySelectorAll('[data-cptick]:checked')].map(b => b.getAttribute('data-cptick')) : [];
  const rows = keys.map(k => flowCpActive(k)).filter(r => r && r.status === 'cut');
  if (!rows.length) return { ok: false, text: 'Tick the cut pieces to send first.' };
  const by = new Map(); rows.forEach(r => { const n = (r.printer || {}).name || '—'; by.set(n, (by.get(n) || []).concat(r)); });
  const lines = [...by].map(([n, rs]) => `• ${n}: ${nf(rs.length)} product(s) · ${nf(rs.reduce((a, r) => a + r.pcs, 0))} pcs · ${nf(flowR2(rs.reduce((a, r) => a + r.metres, 0)))} m`);
  if (!(await flowAskBox(`Make ${by.size > 1 ? by.size + ' challans, one to each printer' : 'the challan'}?\n\n${lines.join('\n')}\n\nThe pieces go to the printer and show as in transit until it presses "Cloth received".`, { yes: 'Yes, make the challan', no: 'Cancel' }))) return null;
  const sent = await flowCpSendMany(keys);
  const made = sent.made.map(m => { const pe = flowChallanPrint(m.no); return `Challan ${m.no} made: ${nf(m.pieces.length)} piece(s) in transit to ${m.printer}. ${pe}`.trim(); });
  return { ok: !sent.errs.length, text: made.concat(sent.errs).join(' ') };
}
async function flowCpPress(act, key, wrap) {
  if (!flowScreenAllowed().some(b => b[0] === 'drfd')) return { ok: false, text: 'Cut to size needs Demand → RFD access.' };
  if (act === 'many') return flowCpPressMany(wrap);
  const r = flowCpActive(key) || {}, what = `${r.orderNo || ''} · ${r.sku || ''} · ${nf(r.pcs || 0)} pcs ${r.size || ''}`;
  if (act === 'send' && !(await flowAskBox(`Send ${what} to ${(r.printer || {}).name}?`, { yes: 'Yes, make the challan', no: 'Cancel' }))) return null;
  if (act === 'back' && !(await flowAskBox(`Take back ${what} from Cut to size? The cloth goes back on RFD on shelf.`, { yes: 'Yes, take it back', no: 'Cancel' }))) return null;
  if (act === 'send') {
    const sent = await flowCpSend(key);
    if (sent.err) return { ok: false, text: sent.err };
    const pe = flowChallanPrint(sent.no);
    return { ok: !pe, text: `Challan ${sent.no} made: ${what} is in transit to ${r.printer.name}. ${pe}` };
  }
  const er = act === 'back' ? await flowCpTakeBack(key) : await flowCpCutDone(key);
  const done = { cut: r.noPrint ? 'is cut — it has no printing, so it is finished here' : 'is cut', back: 'is taken back' }[act];
  return { ok: !er, text: er || `${what} · ${nf(r.metres)} m · ${flowPriText(flowPri(r.orderNo, r.sku))} ${done}.` };
}
let FLOW_CP_WIRED = false;
/** The list after allotting lives in the app's own dialog, so its buttons are heard on the page (the desk hears its own). */
function flowCpWire() {
  if (FLOW_CP_WIRED) return; FLOW_CP_WIRED = true;
  document.addEventListener('input', ev => { if (ev.target && ev.target.matches && ev.target.matches('[data-cpq]')) flowCpFilter(ev.target.closest('[data-cpwrap]')); });
  document.addEventListener('change', ev => { if (ev.target && ev.target.matches && ev.target.matches('[data-cptick],[data-cptickall]')) flowCpTick(ev.target); });
  document.addEventListener('click', async ev => {
    const t = ev.target && ev.target.closest ? ev.target.closest('[data-cp],[data-cpf],[data-cpdl]') : null; if (!t || !FLOW_CP) return;
    if (t.hasAttribute('data-cpf')) { flowCpPickStatus(t); return; }
    if (t.hasAttribute('data-cpdl')) { const er = flowCpDownload(t.closest('[data-cpwrap]')); if (er) flowSayBox(er); return; }
    t.disabled = true;
    const said = await flowCpPress(t.dataset.cp, t.dataset.cpkey, t.closest('[data-cpwrap]'));
    if (said && !said.ok) await flowSayBox(said.text);
    flowCpDraw();
    if (typeof FLOW_CP.after === 'function') FLOW_CP.after('', said ? said.text : '');
  });
}
