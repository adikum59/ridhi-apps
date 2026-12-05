/* ================= SHIP FROM EXCEL ================= */
const FBA_STALE_DAYS = 3;
/** Accepted this many days ago or more and still not shipped. */
const fbaStale = r => { const s = fbaState(r); if (s.st !== 'accepted') return 0;
  const ms = Date.parse(r.fbaAcceptedAt || ''); return ms ? Math.floor((Date.now() - ms) / 864e5) : 0; };

/**
 * The rows of a shipment file, read into { row, shipment, sku, qty, date }. Two shapes:
 *   Seller Central's shipment contents — "Shipment ID" beside its value somewhere above a table that has
 *   "Merchant SKU" and "Shipped" (or "Units expected");
 *   our template — Shipment ID, SKU, Pieces, Ship date as columns.
 */
function fbaShipXlRead(rows) {
  const cells = r => (r || []).map(c => String(c == null ? '' : c).replace(/^\uFEFF/, '').trim());
  const R = (rows || []).map(cells);
  const hi = R.findIndex(r => r.some(c => /^(merchant sku|sku|seller sku)$/i.test(c)));
  if (hi < 0) return { err: 'No SKU column was found — the file needs a "SKU" or "Merchant SKU" column.' };
  const H = R[hi].map(c => c.toLowerCase());
  const col = names => { for (const n of names) { const i = H.indexOf(n); if (i >= 0) return i; } return -1; };
  const iSku = col(['merchant sku', 'sku', 'seller sku']);
  const iQty = col(['shipped', 'units shipped', 'pieces', 'pcs', 'qty', 'quantity', 'units expected', 'units', 'boxed quantity']);
  const iShp = col(['shipment id', 'shipment', 'fba shipment id']);
  const iDate = col(['ship date', 'date', 'shipped on']);
  if (iQty < 0) return { err: 'No pieces column was found — the file needs "Shipped", "Units expected" or "Pieces".' };
  /* A Seller Central file names its shipment once, above the table. */
  let fileShp = '';
  for (let i = 0; i < hi; i++) { const r = R[i]; const k = r.findIndex(c => /^shipment id$/i.test(c)); if (k >= 0 && r[k + 1]) { fileShp = r[k + 1]; break; } }
  if (iShp < 0 && !fileShp) return { err: 'No shipment id was found — put a "Shipment ID" column, or use the file Seller Central gives for the shipment.' };
  const out = [];
  for (let i = hi + 1; i < R.length; i++) {
    const r = R[i], sku = obUC(r[iSku] || '');
    if (!sku) continue;
    out.push({ row: i + 1, sku, qty: r[iQty] || '', shipment: String((iShp >= 0 ? r[iShp] : '') || fileShp).trim(), date: iDate >= 0 ? r[iDate] || '' : '' });
  }
  if (!out.length) return { err: 'The file has no rows under its headings.' };
  return { entries: out };
}

/** What the file would ship: each row matched to its SKU's open dispatches, oldest first, whole dispatches only. */
function fbaShipXlPlan(entries) {
  const taken = new Set();
  const open = sku => fbaAll().filter(r => obUC(r.sku) === sku && ['waiting', 'accepted'].indexOf(fbaState(r).st) >= 0 && !taken.has(fgiRowId(r)))
    .sort((a, b) => (ptDtMs(a.date) || Date.parse(a.createdAt || '') || 0) - (ptDtMs(b.date) || Date.parse(b.createdAt || '') || 0)
      || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const items = (entries || []).map(e => {
    const it = { e, picks: [], pcs: 0, left: 0, err: '', note: '' };
    const qty = Number(String(e.qty).replace(/,/g, ''));
    if (!e.shipment) { it.err = 'no shipment id'; return it; }
    if (!(qty > 0) || Math.round(qty) !== qty) { it.err = `pieces "${e.qty}" is not a whole number`; return it; }
    let left = qty;
    const list = open(e.sku);
    for (const r of list) {
      const o = fbaState(r).open;
      if (o > left) { if (left > 0) it.note = `the next dispatch of ${e.sku} has ${nf(o)} open — more than the ${nf(left)} left, so it is not split; ship it on its row`; break; }
      it.picks.push(r); taken.add(fgiRowId(r)); it.pcs += o; left -= o;
      if (!left) break;
    }
    it.left = left;
    if (!list.length) it.err = `no open dispatch of ${e.sku} — nothing the store sent is waiting to ship`;
    return it;
  });
  return { items, ids: items.flatMap(it => it.picks.map(fgiRowId)) };
}

/** A shipment-file date as YYYY-MM-DD. Excel's own day number, DD-MM-YYYY text and ISO text are all read the way the Receive
 *  sheet reads them (fgsDate); text that is no date stays as typed, so the date rule can name it. */
function fbaShipXlIso(raw) {
  const dmy = fgsDate(raw);
  return dmy ? ptIsoDate(dmy) : String(raw);
}

/** Write it: every matched dispatch shipped under its row's shipment id, in one patch, each held and read first. */
async function fbaShipXlRun(plan) {
  if (!fbaCan()) return 'Only the FBA team (the FBA Dispatch tab) can ship a dispatch.';
  const pairs = plan.items.flatMap(it => it.picks.map(r => [fgiRowId(r), it.e]));
  if (!pairs.length) return 'Nothing in the file matches an open dispatch.';
  /* the typed box's date rule, for the file too (28 Nov): one wrong date refuses the whole file */
  const dateWhy = plan.items.map(it => it.e).filter(e => e.date).map(e => ptDateErr(fbaShipXlIso(e.date), 'Row ' + e.row + ' ship date', ME.admin ? 'fixed' : 'done')).find(Boolean);
  if (dateWhy) return wpRefuse(dateWhy);
  const entryOf = new Map(pairs);
  const saved = await fbaSaveHeld(pairs.map(p => p[0]), held => fbaShipXlWrites(held, entryOf));
  fbaForget(saved.held);
  if (!saved.done.length) { renderFba(); return 'Nothing was shipped' + fbaSkipText(saved.skipped) + '.'; }
  saved.done.forEach(([r, set]) => Object.assign(r, set));
  renderFba();
  const shp = [...new Set(saved.done.map(([, set]) => set.fbaShipment))];
  $('fbaMsg').className = 'muted';
  $('fbaMsg').textContent = `${nf(saved.done.length)} dispatch(es) · ${nf(saved.done.reduce((t, [r]) => t + fbaState(r).open, 0))} piece(s) shipped as ${shp.join(', ')}` + fbaSkipText(saved.skipped) + '.';
  return '';
}
/** What shipping the file changes on the dispatches held: { updates, done: [[row, fields]], skipped }. entryOf: dispatch id → its file row. */
function fbaShipXlWrites(held, entryOf) {
  const now = new Date().toISOString(), updates = {}, done = [], skipped = [];
  held.forEach(({ id, row, busy }) => {
    if (!row) return skipped.push({ id, why: 'deleted from the store' });
    if (busy) return skipped.push({ id, why: busy });
    const st = fbaState(row).st;
    if (st !== 'waiting' && st !== 'accepted') return skipped.push({ id, why: 'already ' + FBA_PILL[st][1] });
    const e = entryOf.get(id);
    const iso = e.date ? fbaShipXlIso(e.date) : '';
    const set = { fbaShippedAt: now, fbaShippedBy: ME.email, fbaShipment: e.shipment, fbaShipDate: fgiDmy(iso || dToday()) || fgiDmy(dToday()), fbaShipVia: 'excel' };
    if (!row.fbaAcceptedAt) { set.fbaAcceptedAt = now; set.fbaAcceptedBy = ME.email; }
    Object.keys(set).forEach(f => { updates[FBA_LEDGER + id + '/' + f] = set[f]; });
    done.push([row, set]);
  });
  return { updates, done, skipped };
}

async function fbaShipXlFile(file) {
  if (!file) return;
  try {
    const rows = /\.xlsx$/i.test(file.name) ? await pkReadXlsx(new Uint8Array(await file.arrayBuffer()))
      : ((t => parseCsv(t, /\t/.test(t.split('\n').slice(0, 12).join('\n')) ? '\t' : undefined))(await file.text()));
    const read = fbaShipXlRead(rows);
    if (read.err) { $('fbaMsg').className = 'err'; $('fbaMsg').textContent = read.err; return; }
    const plan = fbaShipXlPlan(read.entries);
    const ok = plan.items.filter(it => it.picks.length), bad = plan.items.filter(it => !it.picks.length || it.left);
    const pcs = ok.reduce((t, it) => t + it.pcs, 0);
    ptOpenDialog({
      title: 'Ship from Excel',
      subtitle: `${nf(plan.ids.length)} dispatch(es) · ${nf(pcs)} piece(s) · shipment ${[...new Set(ok.map(it => it.e.shipment))].join(', ') || '—'}`,
      wide: true,
      note: 'Each SKU in the file is matched to the dispatches the store sent of it and are still open, oldest first — whole dispatches only. '
        + 'Nothing is split and nothing goes back to the store from here; what does not match is listed below, to ship on its own row.',
      html: '<div class="xlwrap" style="max-height:48vh;border:1px solid var(--line);border-radius:10px"><table class="xl"><thead><tr>'
        + '<th>Row</th><th>Shipment</th><th>SKU</th><th class="num">In file</th><th class="num">Matched</th><th class="num">Dispatches</th><th>Left over</th></tr></thead><tbody>'
        + plan.items.map(it => `<tr><td>${it.e.row}</td><td style="font-family:ui-monospace,monospace">${esc(it.e.shipment)}</td>`
          + `<td style="font-family:ui-monospace,monospace;text-align:left">${esc(it.e.sku)}</td><td class="num">${esc(String(it.e.qty))}</td>`
          + `<td class="num">${it.pcs ? '<b>' + nf(it.pcs) + '</b>' : '—'}</td><td class="num">${nf(it.picks.length)}</td>`
          + `<td style="text-align:left;font-size:12px${it.err || it.left ? ';color:var(--bad)' : ''}">${it.err ? esc(it.err) : (it.left ? nf(it.left) + ' not matched' + (it.note ? ' — ' + esc(it.note) : '') : '<span class="muted">—</span>')}</td></tr>`).join('')
        + '</tbody></table></div>'
        + (bad.length ? `<div class="err" style="margin-top:8px;font-size:12.5px">${nf(bad.length)} row(s) not fully matched — the matched part still ships.</div>` : ''),
      saveLabel: plan.ids.length ? `Ship ${nf(plan.ids.length)} dispatch(es)` : 'Nothing to ship',
      onSave: () => fbaShipXlRun(plan),
    });
  } catch (e) { $('fbaMsg').className = 'err'; $('fbaMsg').textContent = 'Could not read the file: ' + (e.message || e); }
}

function fbaShipOpen(ids) {
  if (!fbaCan() || !ids.length) return;
  FBA_PRESS = fgiNewId('FBP');
  const rows = ids.map(id => (FGI.rows || []).find(x => fgiRowId(x) === id)).filter(Boolean);
  const one = rows.length === 1 ? rows[0] : null;
  const open = rows.reduce((t, r) => t + fbaState(r).open, 0);
  ptOpenDialog({
    title: one ? `Ship ${obUC(one.sku)}` : `Ship ${nf(rows.length)} dispatch(es)`,
    subtitle: `${nf(open)} piece(s) open`,
    note: one
      ? 'Put in the Amazon shipment id. If fewer pieces are going than are open, the rest go back to the store — say why.'
      : 'Every ticked dispatch ships in full under the same shipment id. To ship part of one, use Ship on its row.',
    html: `<div class="ptgrid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
        <label>Shipment id<input id="fbsShipment" type="text" placeholder="FBA15…" style="font-family:ui-monospace,monospace"></label>
        <label>Ship date<input id="fbsDate" type="date" value="${esc(dToday())}"></label>
        ${one ? `<label>Pieces shipped<input id="fbsQty" type="number" min="1" step="1" value="${esc(fbaState(one).open)}"></label>
        <label>If fewer — why the rest come back<input id="fbsReason" type="text" placeholder="e.g. damaged, not in the plan"></label>` : ''}
        <label style="grid-column:1/-1">Note<input id="fbsRemarks" type="text" placeholder="optional"></label>
      </div>`,
    onSave: () => fbaShipSave(ids),
    saveLabel: 'Mark shipped',
  });
}

/* One key for each Ship or Return box that is opened. The dispatch keeps the key of the press that changed it (fbaPress), so pressing
 * the same box again after its answer was lost finds the first press on the dispatch and does not return or ship the pieces twice. */
let FBA_PRESS = '';
/** A typed piece count that is a whole number of 1 or more, else 0: "2.7" or "3abc" is refused, never cut down to 2 or 3. */
const fbaWholePcs = text => (/^\d+$/.test(String(text).trim()) ? Number(String(text).trim()) : 0);

async function fbaShipSave(ids) {
  if (!fbaCan()) return 'Only the FBA team (the FBA Dispatch tab) can ship a dispatch.';
  const v = id => String((($(id) || {}).value) || '').trim();
  const shipment = v('fbsShipment');
  if (!shipment) return 'Put in the shipment id — a shipment nobody can trace is not a shipment.';
  const dateWhy = ptDateErr(v('fbsDate'), 'Ship date', ME.admin ? 'fixed' : 'done');   // 28 Nov: a date a year back was taken
  if (dateWhy) return wpRefuse(dateWhy);
  const typedQty = ids.length === 1 ? v('fbsQty') : '';
  if (typedQty !== '' && !fbaWholePcs(typedQty)) return 'Put in how many pieces are shipping — a whole number, 1 or more.';
  const ship = { shipment, shipDate: fgiDmy(v('fbsDate')) || fgiDmy(dToday()), note: v('fbsRemarks'), qty: fbaWholePcs(typedQty), reason: v('fbsReason'), press: FBA_PRESS };
  const saved = await fbaSaveHeld(ids, held => fbaShipPlan(held, ship));
  fbaForget(saved.held);
  if (saved.refuse) return saved.refuse;
  if (!saved.done.length && saved.again.length) return fbaFirstPressStands(saved);
  if (!saved.done.length) { renderFba(); return 'Nothing was shipped' + fbaSkipText(saved.skipped) + '.'; }
  saved.done.forEach(([r, set]) => Object.assign(r, set));
  if (saved.backs.length) FGI.rows = (FGI.rows || []).concat(saved.backs);
  ids.forEach(id => FBA_PICK.delete(id));
  renderFba();
  $('fbaMsg').className = 'muted';
  $('fbaMsg').textContent = `${nf(saved.done.length)} dispatch(es) shipped as ${shipment}`
    + ` · ${nf(saved.done.reduce((t, [r]) => t + fbaState(r).open, 0))} piece(s)`
    + (saved.backs.length ? ` · ${nf(saved.backs.reduce((t, b) => t + b.qty, 0))} piece(s) back in the store` : '')
    + fbaSkipText(saved.skipped) + '.';
  return '';
}
/** What shipping changes on the dispatches held. ship: { shipment, shipDate, note, qty (0 = all that is open), reason }.
 *  { refuse } for a count the dispatch cannot give, else { updates, done: [[row, fields]], skipped, again (ids this same press already shipped), backs: [return rows] }. */
function fbaShipPlan(held, ship) {
  const now = new Date().toISOString(), updates = {}, done = [], skipped = [], again = [], backs = [];
  for (const { id, row, busy } of held) {
    if (!row) { skipped.push({ id, why: 'deleted from the store' }); continue; }
    if (busy) { skipped.push({ id, why: busy }); continue; }
    if (ship.press && row.fbaPress === ship.press) { again.push(id); continue; }
    const s = fbaState(row);
    if (s.st !== 'waiting' && s.st !== 'accepted') { skipped.push({ id, why: 'already ' + FBA_PILL[s.st][1] }); continue; }
    const shipQty = ship.qty || s.open;
    if (shipQty > s.open) return { refuse: `Only ${nf(s.open)} piece(s) of this dispatch are open.` };
    if (shipQty < s.open && !ship.reason) return { refuse: `${nf(s.open - shipQty)} piece(s) would come back to the store — say why.` };
    const set = { fbaShippedAt: now, fbaShippedBy: ME.email, fbaShipment: ship.shipment, fbaShipDate: ship.shipDate };
    if (ship.press) set.fbaPress = ship.press;
    if (!row.fbaAcceptedAt) { set.fbaAcceptedAt = now; set.fbaAcceptedBy = ME.email; }
    if (ship.note) set.fbaNote = ship.note;
    if (shipQty < s.open) {
      const rec = fbaReturnRec(row, s.open - shipQty, ship.reason, 'not shipped in ' + ship.shipment);
      rec.fbaShipBack = ship.shipment;   // the shipment that left these behind — undoing it takes this row back out
      updates[FBA_LEDGER + rec._id] = rec;
      set.fbaReturned = s.returned + rec.qty;
      backs.push(rec);
    }
    Object.keys(set).forEach(f => { updates[FBA_LEDGER + id + '/' + f] = set[f]; });
    done.push([row, set]);
  }
  return { updates, done, skipped, again, backs };
}

/** The return row for pieces coming back. Its id is the dispatch's own id and how much of it had come back before, so the
 *  same return can never be written as two rows — only one press at a time gets that figure, and the next return of the same
 *  dispatch starts from a bigger one. */
function fbaReturnRec(row, qty, reason, remarks) {
  return { _id: 'FBR-' + lstKey(fgiRowId(row)) + '-' + fbaState(row).returned, txnType: 'FBA_RETURN', sku: obUC(row.sku), qty,
    date: fgiDmy(dToday()), linkedFbaId: fgiRowId(row), receivedFrom: 'FBA team', reason: reason || '',
    remarks: remarks || '', createdAt: new Date().toISOString(), createdBy: ME.email };
}

function fbaReturnOpen(ids) {
  if (!fbaCan() || !ids.length) return;
  FBA_PRESS = fgiNewId('FBP');
  const rows = ids.map(id => (FGI.rows || []).find(x => fgiRowId(x) === id)).filter(Boolean);
  const one = rows.length === 1 ? rows[0] : null;
  const open = rows.reduce((t, r) => t + fbaState(r).open, 0);
  ptOpenDialog({
    title: one ? `Return ${obUC(one.sku)} to the store` : `Return ${nf(rows.length)} dispatch(es) to the store`,
    subtitle: `${nf(open)} piece(s) open`,
    note: 'Returned pieces go back into Finished Goods stock straight away, as a movement of their own. '
      + (one ? 'Return fewer than are open and the rest stay with the FBA team.' : 'Every ticked dispatch is returned in full.'),
    html: `<div class="ptgrid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
        ${one ? `<label>Pieces coming back<input id="fbrQty" type="number" min="1" step="1" value="${esc(fbaState(one).open)}"></label>` : ''}
        <label>Why they are not going<input id="fbrReason" type="text" placeholder="e.g. not in the shipment plan"></label>
        <label style="grid-column:1/-1">Note<input id="fbrRemarks" type="text" placeholder="optional"></label>
      </div>`,
    onSave: () => fbaReturnSave(ids),
    saveLabel: 'Return to the store',
  });
}

/** A shipment an FBA list made whose record has been removed (fba-lists.js), read now: it is returned, as it cannot be undone. */
async function fbaListRecordRemoved(row) {
  if (!row.fbaListId || typeof fblReadOne !== 'function') return false;
  const { open, done } = await fblReadOne(row.fbaListId);
  return !open && !done;
}
async function fbaReturnSave(ids) {
  if (!fbaCan()) return 'Only the FBA team (the FBA Dispatch tab) can return a dispatch.';
  const v = id => String((($(id) || {}).value) || '').trim();
  const reason = v('fbrReason');
  if (!reason) return 'Say why these are not going to Amazon.';
  const typedQty = ids.length === 1 ? v('fbrQty') : '';
  if (typedQty !== '' && !fbaWholePcs(typedQty)) return 'Put in how many pieces are coming back — a whole number, 1 or more.';
  const back = { reason, remarks: v('fbrRemarks'), qty: fbaWholePcs(typedQty), press: FBA_PRESS };
  const saved = await fbaSaveHeld(ids, held => fbaReturnPlan(held, back));
  fbaForget(saved.held);
  if (saved.refuse) return saved.refuse;
  if (!saved.done.length && saved.again.length) return fbaFirstPressStands(saved);
  if (!saved.done.length) { renderFba(); return 'Nothing was returned' + fbaSkipText(saved.skipped) + '.'; }
  saved.done.forEach(([r, rec, tot]) => { r.fbaReturned = tot; r.fbaReturnedAt = saved.now; r.fbaReturnedBy = ME.email; });
  FGI.rows = (FGI.rows || []).concat(saved.done.map(d => d[1]));
  ids.forEach(id => FBA_PICK.delete(id));
  renderFba();
  const pcs = saved.done.reduce((t, d) => t + d[1].qty, 0);
  $('fbaMsg').className = 'muted';
  $('fbaMsg').textContent = `${nf(pcs)} piece(s) from ${nf(saved.done.length)} dispatch(es) returned to the store`
    + (saved.done.length === 1 ? ` · ${saved.done[0][1].sku} now reads ${nf(fgiOf(saved.done[0][1].sku).current)} in Finished Goods` : '')
    + fbaSkipText(saved.skipped) + '.';
  return '';
}
/** What returning changes on the dispatches held. back: { reason, remarks, qty (0 = all that is open) }.
 *  { refuse } for a count the dispatch cannot give, else { updates, done: [[row, return row, new returned total]], skipped, again (ids this
 *  same press already returned), now }. */
async function fbaReturnPlan(held, back) {
  const now = new Date().toISOString(), updates = {}, done = [], skipped = [], again = [];
  for (const { id, row, busy } of held) {
    if (!row) { skipped.push({ id, why: 'deleted from the store' }); continue; }
    if (busy) { skipped.push({ id, why: busy }); continue; }
    if (back.press && row.fbaPress === back.press) { again.push(id); continue; }
    const s = fbaState(row);
    const returnable = s.st === 'waiting' || s.st === 'accepted' || (s.st === 'shipped' && await fbaListRecordRemoved(row));
    if (!returnable) { skipped.push({ id, why: 'already ' + FBA_PILL[s.st][1] }); continue; }
    const q = back.qty || s.open;
    if (q > s.open) return { refuse: `Only ${nf(s.open)} piece(s) of this dispatch are open.` };
    const rec = fbaReturnRec(row, q, back.reason, back.remarks);
    updates[FBA_LEDGER + rec._id] = rec;
    updates[FBA_LEDGER + id + '/fbaReturned'] = s.returned + q;
    updates[FBA_LEDGER + id + '/fbaReturnedAt'] = now;
    updates[FBA_LEDGER + id + '/fbaReturnedBy'] = ME.email;
    if (back.press) updates[FBA_LEDGER + id + '/fbaPress'] = back.press;
    done.push([row, rec, s.returned + q]);
  }
  return { updates, done, skipped, again, now };
}
/** The first press of this box already took effect (its answer was lost): say so and finish, rather than act twice. */
function fbaFirstPressStands(saved) {
  renderFba();
  $('fbaMsg').className = 'muted';
  $('fbaMsg').textContent = `Your first press already saved this for ${nf(saved.again.length)} dispatch(es) — press Refresh to see the stock as it is now.`;
  return '';
}

/** One step back: shipped → accepted, accepted → waiting. A return is undone by deleting it in Finished Goods. */
async function fbaUndo(id) {
  if (!fbaCan()) return 'Only the FBA team (the FBA Dispatch tab) can change a dispatch.';
  /* Undoing a part shipment sends pieces to FBA again, so a shared-out store (fg-store-alloc.js) is read afresh. */
  if (typeof fgaOn === 'function' && fgaOn()) { const unread = await fgaReread(); if (unread) return unread; }
  const [{ row }] = await fbaFresh([id]);
  if (!row) { fbaForget([{ id, row: null }]); renderFba(); return 'That dispatch was deleted from the store.'; }
  const s = fbaState(row), updates = {};
  /* a movement an FBA list shipped is undone with its whole list */
  if (s.st === 'shipped' && row.fbaListId) {
    await fblvUndoAsk(row.fbaListId);
    return '';
  }
  let what = '', backs = [];
  if (s.st === 'shipped') {
    /* A PART-SHIPMENT TAKES ITS LEFTOVER RETURN WITH IT. Shipping fewer pieces than were open wrote a
     * return row for the rest; undoing the shipment without it left those pieces back in the store and
     * the dispatch short by the same figure. Rows written before the tag are known by their note. */
    const ship = String(row.fbaShipment || '');
    backs = (FGI.rows || []).filter(x => x && x.txnType === 'FBA_RETURN' && x.linkedFbaId === id
      && (x.fbaShipBack != null ? x.fbaShipBack === ship : x.remarks === 'not shipped in ' + ship));
    const back = backs.reduce((t, x) => t + fgiNum(x.qty), 0);
    if (back) {
      const left = fgiOf(row.sku).current - back;
      if (left < 0) return `${obUC(row.sku)}: the ${nf(back)} piece(s) that came back when this shipment went have left the store `
        + `since (it would read ${nf(left)}). Take out the movement that sent them away first.`;
      backs.forEach(x => { updates['pt_fgiLedger/' + fgiRowId(x)] = null; });
      updates['pt_fgiLedger/' + id + '/fbaReturned'] = Math.max(0, fgiNum(row.fbaReturned) - back);
    }
    ['fbaShippedAt', 'fbaShippedBy', 'fbaShipment', 'fbaShipDate'].forEach(f => { updates['pt_fgiLedger/' + id + '/' + f] = null; });
    what = 'no longer shipped — back to accepted' + (back ? `, and the ${nf(back)} piece(s) it left behind are with the FBA team again` : '');
  } else if (s.st === 'accepted') {
    ['fbaAcceptedAt', 'fbaAcceptedBy'].forEach(f => { updates['pt_fgiLedger/' + id + '/' + f] = null; });
    what = 'no longer accepted — back to waiting';
  } else return `This dispatch is ${FBA_PILL[s.st][1]}; there is no step to undo here.`;
  const write = () => ptPatch(updates);
  if (typeof shpHoldOn === 'function' && shpHoldOn()) {
    const refused = await fgiFbaWrite(fgiFbaReturnWants(backs), write);
    if (refused) return refused;
  } else await write();
  Object.keys(updates).forEach(p => {
    const k = p.split('/');
    if (k.length === 3 && k[1] === id) { if (updates[p] == null) delete row[k[2]]; else row[k[2]] = updates[p]; }
  });
  if (backs.length) { const gone = new Set(backs.map(fgiRowId)); FGI.rows = (FGI.rows || []).filter(x => !gone.has(fgiRowId(x))); }
  renderFba();
  $('fbaMsg').className = 'muted';
  $('fbaMsg').textContent = `${obUC(row.sku)}: ${what}.`;
  return '';
}

$('fbaTable').addEventListener('click', e => {
  const p = e.target.closest('[data-fba-pick]');
  if (p) { const id = p.getAttribute('data-fba-pick'); if (p.checked) FBA_PICK.add(id); else FBA_PICK.delete(id); renderFba(); return; }
  const a = e.target.closest('[data-fba-all]');
  if (a) {
    fbaTickable(FBA.shown || [])
      .forEach(x => { if (a.checked) FBA_PICK.add(fgiRowId(x.r)); else FBA_PICK.delete(fgiRowId(x.r)); });
    renderFba(); return;
  }
  const ok = e.target.closest('[data-fba-ok]'); if (ok) return fbaAccept([ok.getAttribute('data-fba-ok')]);
  const sh = e.target.closest('[data-fba-ship]'); if (sh) return fbaShipOpen([sh.getAttribute('data-fba-ship')]);
  const rt = e.target.closest('[data-fba-ret]'); if (rt) return fbaReturnOpen([rt.getAttribute('data-fba-ret')]);
  const un = e.target.closest('[data-fba-undo]');
  if (un) return fbaUndo(un.getAttribute('data-fba-undo')).then(why => { if (why) { $('fbaMsg').className = 'err'; $('fbaMsg').textContent = why; } });
});
$('fbaAccept').onclick = () => fbaAccept([...FBA_PICK]);
$('fbaShip').onclick = () => fbaShipOpen([...FBA_PICK]);
if ($('fbaShipXl')) $('fbaShipXl').onclick = () => $('fbaShipFile').click();
if ($('fbaShipFile')) $('fbaShipFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; fbaShipXlFile(f); };
$('fbaReturn').onclick = () => fbaReturnOpen([...FBA_PICK]);
$('fbaGo').onclick = () => { FGI.rows = null; ensureFba(); };
['fbaStatus', 'fbaD1', 'fbaD2'].forEach(id => $(id).addEventListener('change', renderFba));
ptDebounce('fbaQ', renderFba);
$('fbaExport').onclick = () => {
  const rows = FBA.shown || []; if (!rows.length) return;
  const on = typeof fbvOn === 'function' && fbvOn();
  if (on && fbvByArticle()) return fbvExport(rows);
  const sales = on ? fbvSalesByNo() : null;
  ptDownload('fba-dispatch', [['Sent', 'SKU', 'Item', 'Colour', 'Size', 'Pieces', 'Returned', 'Open', 'FBA account', 'Handover to / reason',
    'Sent by', 'Status', 'Accepted by', 'Accepted at', 'Shipment', 'Ship date', 'Shipped by', 'Id', ...(on ? [FBV_LANE_HEAD] : [])].map(csvCell).join(',')]
    .concat(rows.map(({ r, s }) => {
      const m = fgiMaster(r.sku);
      return [r.date || '', obUC(r.sku), m.subtype || m.articleType || '', m.color || '', m.size || '', s.qty, s.returned, s.open,
        r.issuedFor || '', r.handoverTo || r.reason || '', r.createdBy || '', FBA_PILL[s.st][1], r.fbaAcceptedBy || '', r.fbaAcceptedAt || '',
        r.fbaShipment || '', r.fbaShipDate || '', r.fbaShippedBy || '', fgiRowId(r),
        ...(on ? [fbvLanesOf(r, sales).join(', ')] : [])].map(csvCell).join(',');
    })));
};

