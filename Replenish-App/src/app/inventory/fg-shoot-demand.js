/* ================= FINISHED GOODS: PHOTOSHOOT DEMAND (Ravi, 14 Dec) =================
 * Ravi: "jis sku me mujhe photoshoot ke liye product chahiye uske liye sales team apni demand add kar sake — abhi jo data h wo kam ka nahi h".
 * The Photoshoot screen (fg-shoot-requests.js) listed every SKU that can be shot, 1,269 of them, nearly all with nothing to do. Now the
 * sales team says WHICH SKUs it needs a product for, how many pieces, by when and why — Add demand on that screen — and the screen opens on
 * those SKUs. A demand is a wish, not a movement: nothing is issued by it. The photo shoot team still asks for the pieces with Request and
 * the store still approves, as before.
 *
 * A demand for a SKU with NO stock (Ravi, 14 Dec: "yes") is a need for production: the line says "Needs making", with the pieces still to
 * make (demand less what the store holds). The "Needs making" view and Export give production that list.
 *   pt_fgiSettings/_shootDemand/<id> = { id, sku, pcs, needBy (yyyy-mm-dd or ''), why, by, at, status: open | done | cancelled,
 *                                        closedBy, closedAt }
 * Who: the right fgshootdemand (Access page: "Finished Goods — add photoshoot demand") or an admin adds. The person who added a demand,
 * anyone who may enter stock, or an admin closes it: Shot (done) or Cancel. Several demands for one SKU add up.
 *
 * WHEN SOMETHING GOES WRONG: loud, to the user — a demand that cannot be saved (nothing changes), a SKU not in the Master Database, a
 * close that cannot be saved, a demand somebody else already closed.
 * Needs the photoshoot-requests switch (shrOn): without it the screen, and so this, is not offered. */
const SHD_PATH = 'pt_fgiSettings/_shootDemand';
const SHD_RIGHT = 'fgshootdemand';
const SHD_SAVE_MS = 30 * 1000;
const SHD_NO_ADD = 'Only the sales team can add photoshoot demand. Ask an admin to tick "Finished Goods — add photoshoot demand" on the Access page.';

const shdCanAdd = () => !spIsVendor() && !!(ME.admin || (ME.tabs || []).includes(SHD_RIGHT));
const shdAll = () => Object.values((FGI.set || {})._shootDemand || {}).filter(q => q && q.id && q.sku);
const shdById = id => shdAll().find(q => q.id === id) || null;
const shdOpen = () => shdAll().filter(q => q.status === 'open');
const shdOpenOf = sku => shdOpen().filter(q => shpHoldKey(q.sku) === shpHoldKey(sku));
const shdDmy = iso => /^\d{4}-\d{2}-\d{2}$/.test(String(iso || '')) ? String(iso).split('-').reverse().join('-') : '';

/** What the screen says about one SKU's open demands and the pieces the store holds. dems: its open demands; stock: pieces in the store.
 *  pcs: all demanded; make: pieces still to make (never below 0); state: '' with no demand, 'make' with nothing in store, 'part', 'ready'. */
function shdFields(dems, stock) {
  const pcs = (dems || []).reduce((n, q) => n + (Number(q.pcs) || 0), 0), held = Math.max(0, Number(stock) || 0);
  const make = Math.max(0, pcs - held);
  const state = !pcs ? '' : (held <= 0 ? 'make' : (make > 0 ? 'part' : 'ready'));
  const needBy = (dems || []).map(q => String(q.needBy || '')).filter(Boolean).sort()[0] || '';
  /* Pieces already sent to production on an order (orderNo on the demand) are not sent twice: send = what is still to hand over. */
  const sentPcs = (dems || []).filter(q => q.orderNo).reduce((n, q) => n + (Number(q.pcs) || 0), 0);
  const unsent = (dems || []).some(q => !q.orderNo);
  const orderNos = [...new Set((dems || []).map(q => q.orderNo).filter(Boolean))];
  return { dem: pcs, make, state, needBy, demands: dems || [], send: unsent ? Math.max(0, make - sentPcs) : 0, orderNos };
}
const shdStateText = f => ({ make: `Needs making · ${nf(f.make)} pcs`, part: `${nf(f.dem - f.make)} in store · make ${nf(f.make)} more`, ready: 'In store · ready' }[f.state] || '')
  + (f.state && f.state !== 'ready' && f.orderNos && f.orderNos.length ? ` · on ${f.orderNos.join(', ')}` : '');

/** The scope choice on screen; a screen without the box (the old page) lists every SKU on the list, as before. */
const shdScope = () => { const el = $('shdScope'); return el && el.value ? el.value : 'all'; };
/** The rows the scope choice leaves in: SKUs with demand (the default), those that need making, or every SKU on the list. */
function shdScoped(rows, scope) {
  if (scope === 'all') return rows;
  if (scope === 'make') return rows.filter(r => r.make > 0);
  return rows.filter(r => r.dem > 0);
}

/* ---- adding ---- */
function shdOpenAdd() {
  if (!shdCanAdd()) return shrSay(SHD_NO_ADD, true);
  ptOpenDialog({
    title: 'Photoshoot demand',
    note: 'Which SKU do you need a product for, for a photoshoot? The photo team and the store see it. If the store has none, it goes to production as a need to make.',
    fields: [{ key: 'sku', label: 'SKU', list: [...mdbIndex().values()].map(m => m.sku), span: true },
      { key: 'pcs', label: 'Pieces needed', type: 'number', min: 1, step: 1, value: '1' },
      { key: 'needBy', label: 'Needed by (optional)', type: 'date' },
      { key: 'why', label: 'Why / which shoot (optional)', span: true }],
    saveLabel: 'Add demand',
    onSave: v => shdAddSave(v.sku, v.pcs, v.needBy, v.why),
  });
}
async function shdAddSave(skuIn, pcsIn, needBy, why) {
  if (!shdCanAdd()) return SHD_NO_ADD;
  const sku = obUC(skuIn), pcs = Math.floor(Number(pcsIn));
  if (!sku) return 'Say which SKU you need.';
  if (!fgiMaster(sku).sku) return `${sku} is not in the Master Database.`;
  if (!(pcs >= 1)) return `${sku}: pieces must be a whole number, 1 or more.`;
  const by = /^\d{4}-\d{2}-\d{2}$/.test(String(needBy || '')) ? String(needBy) : '';
  const rec = { id: fgiNewId('SHD'), sku, pcs, needBy: by, why: String(why || '').trim(), by: ME.email, at: new Date().toISOString(), status: 'open' };
  try { await ptPatch({ [SHD_PATH + '/' + rec.id]: rec }, { timeoutMs: SHD_SAVE_MS }); }
  catch (e) { console.warn('Photoshoot demand: save failed for ' + sku + ' —', e); return 'The demand could not be saved. Nothing was added. Try again.'; }
  shdKeep(rec);
  renderFgi();
  shrSay(`Demand added: ${nf(pcs)} × ${sku}${fgiOf(sku).current > 0 ? '' : ' — none in store, so production sees it as a need to make'}.`);
  return '';
}
/** Keep a saved demand on screen without reading the settings again. */
function shdKeep(rec) {
  const next = Object.assign({}, (FGI.set || {})._shootDemand); next[rec.id] = rec;
  FGI.set = Object.assign({}, FGI.set, { _shootDemand: next });
}

/* ---- closing ---- */
const shdMayClose = q => !!(q && (ME.admin || shrCanDecide() || (q.by && q.by === ME.email)));
/** Shot = the demand is met; Cancel = not needed any more. '' when done. */
async function shdClose(id, status) {
  const q = shdById(id);
  if (!q) return shrSay('That demand is not on the list any more. Refresh the screen.', true);
  if (q.status !== 'open') return shrSay('That demand was already closed. Refresh the screen to see it.', true);
  if (!shdMayClose(q)) return shrSay('Only the person who added it, the store team or an admin can close a demand.', true);
  const next = Object.assign({}, q, { status, closedBy: ME.email, closedAt: new Date().toISOString() });
  try { await ptPatch({ [SHD_PATH + '/' + id]: next }, { timeoutMs: SHD_SAVE_MS }); }
  catch (e) { console.warn('Photoshoot demand: close failed for ' + q.sku + ' —', e); return shrSay('The demand could not be closed. Nothing changed. Try again.', true); }
  shdKeep(next);
  renderFgi();
  shrSay(`${q.sku}: demand of ${nf(q.pcs)} ${status === 'done' ? 'marked as shot' : 'cancelled'}.`);
}

/** The Demand cell of a SKU's row: each open demand with who, by when, why, and its close buttons. */
function shdCellHtml(f) {
  if (!f.demands.length) return '<span class="muted">—</span>';
  const sku = f.demands[0].sku, hand = shdCanSend() && fgiOf(sku).current > 0
    ? `<button type="button" class="ghost" data-shdhand="${esc(sku)}" title="Issue the pieces to the photoshoot now" style="padding:1px 8px;font-size:11.5px">Send for photoshoot</button>` : '';
  return f.demands.map(q => `<div style="white-space:normal;margin:0 0 3px"><b>${nf(q.pcs)}</b> <span class="muted" style="font-size:11.5px">${esc(shrWho(q.by))}`
    + `${q.needBy ? ' · by ' + esc(shdDmy(q.needBy)) : ''}${q.why ? ' · ' + esc(q.why) : ''}</span>`
    + (shdMayClose(q) ? ` <button type="button" class="ghost" data-shdclose="${esc(q.id)}" data-shdhow="done" title="The photoshoot is done — close this demand" style="padding:0 6px;font-size:11px">Shot</button>`
      + `<button type="button" class="ghost" data-shdclose="${esc(q.id)}" data-shdhow="cancelled" title="Not needed any more" style="padding:0 6px;font-size:11px">✕</button>` : '') + '</div>').join('') + hand;
}

/* ---- sending the pieces to make to production (Ravi, 14 Dec: "AMZ board par photoshoot order id ke name se") ----
 * The store team or an admin presses Send to production: every SKU with pieces still to make becomes a line of ONE new order,
 * AMZ-DDMMYYYY-NN-PHOTO, written to the order book like an approved sales order (key ob_so_<ORDER>_<SKU>), so the AMZ board and
 * PPC pick it up. The demands carry that order number, so a second press sends only what is new. */
const SHD_PHOTO = 'PHOTO';
/** The next free AMZ-DDMMYYYY-NN-PHOTO for this day, given every order number in use. */
function shdNextOrderNo(dayIso, taken) {
  const m = String(dayIso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); if (!m) return '';
  const prefix = 'AMZ-' + m[3] + m[2] + m[1] + '-', used = new Set([...(taken || [])].map(x => String(x || '').toUpperCase()));
  let n = 1; used.forEach(id => { if (id.indexOf(prefix) === 0) { const s = parseInt(id.slice(prefix.length), 10); if (s >= n) n = s + 1; } });
  return prefix + String(n).padStart(2, '0') + '-' + SHD_PHOTO;
}
const shdCanSend = () => !spIsVendor() && !!(ME.admin || shrCanDecide());
const shdSendRows = () => shrListRows().filter(r => r.send > 0);
/** The SKUs ticked on the screen (Ravi, 14 Dec: pick which items production should make, then send). */
const SHD_PICK = new Set();
const shdKey = sku => shpHoldKey(sku);
/** The ticked SKUs that still have pieces to send. */
const shdPicked = () => shdSendRows().filter(r => SHD_PICK.has(shdKey(r.sku)));
function shdSyncSend() {
  const el = $('shdSend'); if (!el) return;
  const n = shdPicked().length; el.textContent = n ? `Send ${nf(n)} to production` : 'Send to production';
}
async function shdSend() {
  if (!shdCanSend()) return shrSay('Only the store team or an admin can send photoshoot demand to production.', true);
  const rows = shdPicked();
  if (!rows.length) return shrSay(shdSendRows().length ? 'Tick the SKUs production should make (the box at the start of the row), then press Send to production.' : 'Nothing to send: every SKU with demand is in store, or already on an order.', true);
  const now = new Date().toISOString(), day = now.slice(0, 10);
  const taken = new Set((PTG.ob || []).map(r => r && r.orderNo).filter(Boolean));
  (typeof SOX !== 'undefined' && SOX.rows || []).forEach(o => { if (o && o._id) taken.add(o._id); });
  const orderNo = shdNextOrderNo(day, taken);
  if (!orderNo) return shrSay('The order number could not be made. Nothing was sent.', true);
  const total = rows.reduce((n, r) => n + r.send, 0);
  if (!confirm(`Send ${nf(total)} piece(s) of ${nf(rows.length)} SKU(s) to production as order ${orderNo}?`)) return;
  const patch = {}, recs = [];
  rows.forEach(r => {
    const m = r.master || {}, id = 'ob_so_' + orderNo.toUpperCase() + '_' + obUC(r.sku);
    const rec = { id, orderNo, orderDate: day, sku: obUC(r.sku), articleType: String(m.articleType || ''), articleSubtype: String(m.subtype || ''),
      color: String(m.color || ''), size: String(m.size || ''), qty: r.send,
      remarks: 'Photoshoot demand · ' + [...new Set(r.demands.map(q => shrWho(q.by)))].join(', '), src: SHD_PHOTO, uploadedBy: ME.email, uploadedAt: now };
    patch['pt_orderBook/' + id] = rec; recs.push(rec);
    r.demands.filter(q => !q.orderNo).forEach(q => { patch[SHD_PATH + '/' + q.id] = Object.assign({}, q, { orderNo, sentBy: ME.email, sentAt: now }); });
  });
  try { await ptPatch(patch, { timeoutMs: SHD_SAVE_MS }); }
  catch (e) { console.warn('Photoshoot demand: send to production failed —', e); return shrSay('Could not send to production. Nothing was sent. Try again.', true); }
  recs.forEach(r => { if (!(PTG.ob || []).some(x => x && x.id === r.id)) PTG.ob.push(r); });
  Object.keys(patch).filter(k => k.startsWith(SHD_PATH + '/')).forEach(k => shdKeep(patch[k]));
  rows.forEach(r => SHD_PICK.delete(shdKey(r.sku)));
  renderFgi();
  shrSay(`${orderNo}: ${nf(total)} piece(s) of ${nf(rows.length)} SKU(s) sent to production. It shows on the AMZ board of the Order Console.`);
}

/* ---- handing the pieces out for the photoshoot (Ravi, 15 Dec: "jese hi me photoshoot ki demand raise karu to wo stock me show kare ki ye piece tumko photoshoot ke liye bhejne h") ----
 * The store sees a demand on the SKU in the Stock list (a pill) and on the Photoshoot screen, and presses it to hand the pieces out: the
 * demand becomes an ordinary photoshoot request and is approved at once, so the pieces are ISSUED to the shoot the way Approve does it
 * (same stock check, cap and Issue row). When the pieces handed out cover the whole demand, the demand is closed as shot. */
/** The pill a SKU carries in the Stock list: "Photoshoot demand: N · send". '' with no open demand. */
function shdTagHtml(sku) {
  const dems = shdOpenOf(sku); if (!dems.length) return '';
  const pcs = dems.reduce((n, q) => n + (Number(q.pcs) || 0), 0), text = `Photoshoot demand: ${nf(pcs)} to send`;
  const title = dems.map(q => `${nf(q.pcs)} by ${shrWho(q.by)}${q.needBy ? ' by ' + shdDmy(q.needBy) : ''}${q.why ? ' for ' + q.why : ''}`).join(' · ');
  return shdCanSend() && fgiOf(sku).current > 0
    ? ` <button type="button" class="pill pill-low" data-shdhand="${esc(sku)}" title="${esc(title)} — send these pieces to the photoshoot">${text}</button>`
    : ` <span class="pill pill-low" title="${esc(title)}">${text}</span>`;
}
function shdOpenHand(sku) {
  if (!shdCanSend()) return shrSay(FGI_NO_ENTRY, true);
  const dems = shdOpenOf(sku); if (!dems.length) return shrSay(`${sku}: no photoshoot demand is open. Refresh the screen.`, true);
  const dem = dems.reduce((n, q) => n + (Number(q.pcs) || 0), 0), held = Math.max(0, fgiOf(sku).current), pcs = Math.min(dem, held);
  if (pcs < 1) return shrSay(`${sku}: none in the store to send. Use Send to production for it.`, true);
  const why = shrAskWhy(sku, pcs); if (why) return shrSay(why, true);
  ptOpenDialog({
    title: 'Send for photoshoot · ' + sku,
    note: `${nf(dem)} piece(s) wanted by ${[...new Set(dems.map(q => shrWho(q.by)))].join(', ')}. In store ${nf(held)}. `
      + (pcs < dem ? `Only ${nf(pcs)} can go now; the demand stays open for the rest. ` : '') + 'The pieces are issued to the shoot at once.',
    fields: [{ key: 'who', label: 'Taken by', value: shrWho(dems[0].by) }],
    saveLabel: `Hand out ${nf(pcs)}`,
    onSave: v => shdHandSave(sku, v.who),
  });
}
async function shdHandSave(sku, who) {
  if (!shdCanSend()) return FGI_NO_ENTRY;
  const dems = shdOpenOf(sku); if (!dems.length) return 'That demand was closed meanwhile. Refresh the screen.';
  const dem = dems.reduce((n, q) => n + (Number(q.pcs) || 0), 0), pcs = Math.min(dem, Math.max(0, fgiOf(sku).current));
  if (pcs < 1) return `${sku}: none in the store to send.`;
  const why = shrAskWhy(sku, pcs); if (why) return why;
  const at = new Date().toISOString(), req = { id: fgiNewId('SHR'), sku, pcs, note: 'Demand: ' + (dems.map(q => q.why).filter(Boolean).join(' / ') || 'photoshoot'), by: dems[0].by, at, status: 'pending' };
  try { await ptPatch({ [SHR_PATH + '/' + req.id]: req }, { timeoutMs: SHD_SAVE_MS }); }
  catch (e) { console.warn('Photoshoot demand: hand-out failed for ' + sku + ' —', e); return 'Could not save the hand-out. Nothing was sent. Try again.'; }
  shrKeep([req]);
  const err = await shrApprove(req.id, who);
  if (err) return err + ' (The request is left waiting on the Photoshoot screen.)';
  if (pcs >= dem) {
    const closed = {}; dems.forEach(q => { closed[SHD_PATH + '/' + q.id] = Object.assign({}, q, { status: 'done', closedBy: ME.email, closedAt: at }); });
    try { await ptPatch(closed, { timeoutMs: SHD_SAVE_MS }); Object.values(closed).forEach(shdKeep); }
    catch (e) { console.warn('Photoshoot demand: the pieces went out but the demand could not be closed for ' + sku + ' —', e); shrSay(`${sku}: the pieces were issued, but its demand could not be closed. Press Shot on it.`, true); }
  }
  renderFgi();
  return '';
}
