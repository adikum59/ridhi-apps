/* ================= PRODUCTION FLOW · CORRECTIONS — a wrong plan, a wrong challan, a wrong receipt =================
 * Ravi, 10 Oct: "yadi mere se galat demand generate ho gya ya kuch bhi data galat select ho gya and want to edit,
 * please give me option for this". Every step that writes can be put right:
 *   the plan        "edit plan" on any planned line — the PPC form again; or undo it: the line goes back to PPC
 *                   (its fabric-ready and reservation go with it). Locked parts are said, never silently ignored:
 *                   a line whose fabric is on a challan keeps its fabric/route/printer until the challan is
 *                   cancelled; a changed accessory list lets go of the old reservation; changed cloth undoes
 *                   "fabric ready" (it was ready for the OLD plan).
 *   a challan       Edit (vendor, date, metres, note; untick a line to take it off) or Cancel with a reason —
 *                   only while nothing has been received against it. A cancelled challan keeps its number and
 *                   shows as cancelled; its lines go back to Demand · RFD.
 *                   A HELD challan (fabric the printer already holds, Printer ledger) is never edited and never moved to another
 *                   printer -- it is cancelled and made again -- and is not cancelled once the printer has used the fabric.
 *   a receipt       Undo the last receipt (re-opens a challan it closed); Reopen a challan closed by hand. */

/** Why a planned line's fabric cannot change: it already left on a challan that is not cancelled. */
const flowFabLocked = s => !!(s && s.challan);

/** Applied by the PPC form's save when it re-plans a line that already had a plan (flow-ppc.js calls it). Returns the
 *  extra writes and what was said about them. */
function flowReplanSide(old, nu, s) {
  const patch = {}, said = [];
  if (!old || !s) return { patch, said };
  const accSig = p => JSON.stringify(((p && p.acc) || []).filter(a => a.code && +a.qty > 0).map(a => [accCode(a.code), +a.qty]).sort());
  if (s.res && accSig(old) !== accSig(nu)) { patch['pt_accReserve/' + s.key] = null; said.push('accessories changed — the old reservation was let go; reserve again'); }
  const fr = s.demand && s.demand.fabricReady;
  const fabSig = p => [p && p.fabric && flowFabKey(p.fabric.name), p && p.fabric && flowR2(p.fabric.metres), flowRouteOf(p)].join('|');
  if (fr && !fr.challan && fabSig(old) !== fabSig(nu)) { patch[`pt_flowDemand/${s.key}/fabricReady`] = null; said.push('fabric changed — "fabric ready" was undone; mark it again'); }
  return { patch, said };
}

/* RESYNC THE PRINTER'S PAPERS (20 Oct). The print order and the printer's Vendor Order(s) are written when a plan is
 * saved. When a plan is changed outside the form, or a rule changes what a line is (19 Oct: plain tablecloths became cut
 * pieces), the papers can lag behind the plan. This rebuilds them for one order from its plans as they are now, through
 * the same code the PPC form's save uses, and asks before the printer's Vendor Order changes. Admins only. */
async function flowPoResync(orderNo) {
  if (!ME.admin) return 'Only an admin can resync printer orders.';
  const rows = flowRows().filter(x => !x.r.__t && x.r.orderNo === orderNo && x.s.plan);
  if (!rows.length) return `Nothing is planned on ${orderNo}.`;
  const pos = flowPoSync(rows.map(x => ({ r: x.r, p: x.s.plan })), dToday());
  const patch = Object.assign({}, pos.patch);
  const vop = await flowVoPrepare(pos.local, patch, key => (FLOW.ppc || {})[key]);
  if (!Object.keys(patch).length) { vop.undo(); flowPoResync.said = `${orderNo}: the papers already matched the plans.`; return ''; }
  if (vop.ask && !confirm(vop.ask)) { vop.undo(); return 'Not changed — the Vendor Order was left as it is.'; }
  for (const k of Object.keys(patch).filter(k => /^pt_flowPrintOrders\/[^/]+$/.test(k) && !(FLOW.po || {})[k.split('/')[1]])) {
    let er = ''; try { er = await flowClaim(k, patch[k]); } catch (e) { er = e.message || String(e); }
    if (er) { vop.undo(); return `Print order ${k.split('/')[1]} was raised by somebody else at the same moment — press Resync again.`; }
  }
  try { await ptPatch(patch); } catch (e) { vop.undo(); return 'Could not save: ' + (e.message || e); }
  FLOW.po = pos.local; flowVoAfter(vop.placed);
  flowPoResync.said = `${orderNo}: printer orders resynced — ${[...pos.said, ...vop.said].join('; ') || 'the papers already matched the plans'}.`;
  return '';
}
/* ---- CHANGE THE PRINTER OF A LINE WHOSE FABRIC ALREADY WENT (Ravi, 22 Oct: "me yaha printer change kar saku and but uske
 * baha rfd fabric bolega uske liye provision" — then "us fabric ko stand dikhay ki ye order diya tha ab cancel ho gya but
 * fabric abhi stand h", and the old printer's papers move to the new one). The line comes off every challan it is on
 * (moved), the cloth it took stands with the old printer (Printed fabric in → Standing with printers), the line goes back
 * to Demand · RFD for the new printer, and its print order and Vendor Order move to the new printer. Not once printed cloth
 * has come back for it on those challans — that is closed short instead. ---- */
function flowChangePrinterPlan(key, code) {
  const x = flowRows().find(y => y.s.key === key);
  if (!x || !x.s.plan) return { err: 'That line is not planned any more — press Refresh.' };
  const inCut = typeof flowCpActive === 'function' ? flowCpActive(key) : null;
  if (inCut) return { err: 'This line is in Cut to size — finish it there or take it back first.' };
  if (!flowPrinted(x.s.route)) return { err: 'This line is not printed — it has no printer to change.' };
  const v = flowChVendors().find(y => String(y.code) === String(code));
  if (!v) return { err: 'Pick the new printer.' };
  const old = x.s.plan.printer || {};
  if (String(old.code || '') === String(v.code)) return { err: `${obUC(x.r.sku)} is already with ${v.desc || v.name || v.code}.` };
  const chs = Object.values(FLOW.ch || {}).filter(c => c && !c.cancelled && (c.lines || []).some(l => l.key === key && !l.ruffleOnly && !flowChMoved(c, l)));
  const held = chs.find(c => !flowChFromShelf(c));
  if (held) return { err: `${obUC(x.r.sku)} is on challan ${held.no}, which uses fabric the printer already holds — cancel that challan first, then change the printer.` };
  const back = chs.filter(c => (flowChRecv(c)[key] || 0) > 0);
  if (back.length) return { err: `Printed cloth for ${obUC(x.r.sku)} has come back on ${back.map(c => c.no).join(', ')} — close that challan short instead of changing the printer.` };
  return { x, v, old, chs };
}
async function flowChangePrinterSave(key, code, why) {
  const pl = flowChangePrinterPlan(key, code); if (pl.err) return pl.err;
  const { x, v, old, chs } = pl, now = new Date().toISOString(), vname = v.desc || v.name || v.code, to = { code: String(v.code), name: vname };
  const patch = {}, said = [];
  chs.forEach(c => {
    const l = (c.lines || []).find(y => y.key === key && !y.ruffleOnly);
    patch[`pt_flowChallans/${c.no}/moved/${key}`] = { at: now, by: ME.email || '', from: c.vendor || {}, to, metres: flowChSent(l), unit: flowChUnit(l), fabric: l.fabric || '', sku: obUC(x.r.sku), orderNo: x.r.orderNo, why: why || 'printer changed' };
    /* nothing left to come on the challan → it closes, the moved cloth standing with the printer */
    const recv = flowChRecv(c), rest = (c.lines || []).filter(y => y !== l && !flowChMoved(c, y));
    if (!c.closed && rest.every(y => (recv[y.key] || 0) >= flowChSent(y) - 0.01)) patch[`pt_flowChallans/${c.no}/closed`] = { at: now, by: ME.email || '', why: 'all received or moved to another printer' };
    said.push(`${flowQtyTxt(flowChSent(l), flowChUnit(l))} on ${c.no} stands with ${(c.vendor && c.vendor.name) || old.name || 'the old printer'}`);
  });
  const nu = Object.assign({}, x.s.plan, { printer: { code: to.code, name: vname, why: `changed from ${old.name || old.code || '—'} on ${dToday()}${why ? ' — ' + why : ''}` } });
  patch[`pt_ppc/${key}/printer`] = nu.printer;
  if (x.s.demand && x.s.demand.fabricReady && x.s.demand.fabricReady.challan) patch[`pt_flowDemand/${key}/fabricReady`] = null;
  /* the print order and the Vendor Order move with it — through the same code the PPC form's save uses */
  const pos = flowPoSync([{ r: x.r, p: nu }], dToday());
  Object.assign(patch, pos.patch);
  const vop = await flowVoPrepare(pos.local, patch, k => (k === key ? nu : (FLOW.ppc || {})[k]));
  if (vop.ask && !confirm(vop.ask)) { vop.undo(); return 'Not changed — the Vendor Order was left as it is.'; }
  for (const k of Object.keys(patch).filter(k => /^pt_flowPrintOrders\/[^/]+$/.test(k) && !(FLOW.po || {})[k.split('/')[1]])) {
    let er = ''; try { er = await flowClaim(k, patch[k]); } catch (e) { er = e.message || String(e); }
    if (er) { vop.undo(); return `Print order ${k.split('/')[1]} was raised by somebody else at the same moment — try again.`; }
  }
  try { await ptPatch(patch); } catch (e) { vop.undo(); return 'Could not save: ' + (e.message || e); }
  FLOW.po = pos.local; flowVoAfter(vop.placed);
  FLOW.ppc = Object.assign({}, FLOW.ppc, { [key]: nu });
  if (patch[`pt_flowDemand/${key}/fabricReady`] === null) FLOW.dem = Object.assign({}, FLOW.dem, { [key]: Object.assign({}, (FLOW.dem || {})[key], { fabricReady: null }) });
  const ch = Object.assign({}, FLOW.ch);
  chs.forEach(c => { ch[c.no] = Object.assign({}, c, { moved: Object.assign({}, c.moved, { [key]: patch[`pt_flowChallans/${c.no}/moved/${key}`] }) },
    patch[`pt_flowChallans/${c.no}/closed`] ? { closed: patch[`pt_flowChallans/${c.no}/closed`] } : {}); });
  FLOW.ch = ch;
  flowChangePrinterSave.said = `${x.r.orderNo} · ${obUC(x.r.sku)} → ${vname}: ${said.join('; ')}. The line is back in Demand · RFD for ${vname}${vop.said.length ? ' · ' + vop.said.join('; ') : ''}.`;
  return '';
}
function flowChangePrinterOpen(key) {
  const x = flowRows().find(y => y.s.key === key); if (!x || !x.s.plan) return;
  const chs = Object.values(FLOW.ch || {}).filter(c => c && !c.cancelled && (c.lines || []).some(l => l.key === key && !l.ruffleOnly && !flowChMoved(c, l)));
  const vens = flowChVendors(), cur = (x.s.plan.printer || {}).code || '';
  ptOpenDialog({
    title: `Change printer — ${x.r.orderNo} · ${obUC(x.r.sku)}`,
    subtitle: `Now with ${(x.s.plan.printer || {}).name || '—'}. The cloth already given ${chs.map(c => { const l = c.lines.find(y => y.key === key && !y.ruffleOnly); return `on ${c.no} (${flowQtyTxt(flowChSent(l), flowChUnit(l))})`; }).join(', ')} stays with that printer and shows as standing in Printed fabric in. The line goes back to Demand · RFD for the new printer, and its print order and Vendor Order move to it.`,
    html: `<div class="ptgrid" style="grid-template-columns:1fr 1fr"><label>New printer<select id="flcpVen"><option value="">— pick —</option>${vens.filter(v => String(v.code) !== String(cur)).map(v => `<option value="${esc(v.code)}">${esc((v.desc || v.name || v.code) + (v.category ? ' · ' + v.category : ''))}</option>`).join('')}</select></label>
      <label>Why<input id="flcpWhy" placeholder="e.g. RBP-Bagru has no capacity"></label></div>`,
    saveLabel: 'Change printer',
    onSave: async () => { const er = await flowChangePrinterSave(key, $('flcpVen').value, ($('flcpWhy').value || '').trim()); if (er) return er;
      renderFlow(); $('flMsg').className = 'muted'; $('flMsg').textContent = flowChangePrinterSave.said; return ''; },
  });
}
/** Undo a plan: the line goes back to PPC. Not while its fabric is on a challan. */
async function flowUnplan(s) {
  const inCut = typeof flowCpActive === 'function' ? flowCpActive(s.key) : null;
  if (inCut) return 'This line is in Cut to size — finish it there or take it back first.';
  if (flowFabLocked(s)) return `Its fabric is on challan ${s.challan.no} — cancel that challan first (Demand history).`;
  const patch = { ['pt_ppc/' + s.key]: null, ['pt_flowDemand/' + s.key]: null, ['pt_accReserve/' + s.key]: null };
  const row = flowRows().find(x => x.s.key === s.key), pos = row ? flowPoSync([{ r: row.r, p: null }], dToday()) : { patch: {}, local: FLOW.po };
  Object.assign(patch, pos.patch);
  const vop = await flowVoPrepare(pos.local, patch, () => null);
  if (vop.ask && !confirm(vop.ask)) { vop.undo(); return 'Not undone — the Vendor Order was left as it is.'; }
  try { await ptPatch(patch); } catch (e) { vop.undo(); return 'Could not save: ' + (e.message || e); }
  FLOW.po = pos.local; flowVoAfter(vop.placed);
  const drop = (o) => { const n = Object.assign({}, o); delete n[s.key]; return n; };
  FLOW.ppc = drop(FLOW.ppc); FLOW.dem = drop(FLOW.dem); FLOW.res = drop(FLOW.res);
  return '';
}

/* ---- challans ---- */
const flowChHasRecv = c => Object.keys(c.receipts || {}).length > 0;
/** A quick hint, from the printers' copies the page read earlier (an unread list answers "not used"): the cancel window is not even opened
 *  for a held challan whose copy shows received. The real check is plCopyMark, on a fresh read, when Cancel is pressed. */
const flowChHeldUsed = c => !flowChFromShelf(c) && !!(((FLOW.cloth || {})[(c.vendor || {}).code] || {})[c.no] || {}).received;

/** The most pieces a challan line can say: what it holds now and what its order line still owes besides. */
function flowChEditMaxPcs(l) {
  let x = null; try { x = flowRows().find(y => y.s.key === l.key); } catch (e) { x = null; }
  const left = x ? (+flowFabOwed(x.r, x.s).left || 0) : 0;
  return Math.max(+l.pcs || 0, (+l.pcs || 0) + left);
}
function flowChallanEditOpen(no) {
  const c = (FLOW.ch || {})[no]; if (!c) return;
  if (flowChHasRecv(c)) { $('flMsg').className = 'err'; $('flMsg').textContent = `${no} has fabric received against it — undo the receipt first.`; return; }
  if (!flowChFromShelf(c)) { $('flMsg').className = 'err'; $('flMsg').textContent = 'A challan that uses fabric at the printer cannot be edited — cancel it and make it again.'; return; }
  const vens = flowChVendors();
  ptOpenDialog({
    title: `Edit ${no}`,
    subtitle: `${c.orderNo}. Nothing has come back against it yet, so it can still change. Untick a line to take it off — it goes back to Demand · RFD fabric.`,
    html: `<div class="ptgrid" style="grid-template-columns:2fr 1fr">
        <label>Vendor<select id="flceVen">${vens.map(v => `<option value="${esc(v.code)}"${String(v.code) === String(c.vendor && c.vendor.code) ? ' selected' : ''}>${esc((v.desc || v.name || v.code) + (v.category ? ' · ' + v.category : ''))}</option>`).join('')}</select></label>
        <label>Date<input id="flceDate" type="date" value="${esc(c.date || dToday())}"></label></div>
      <table class="xl" style="margin-top:10px;width:100%"><thead><tr><th></th><th style="text-align:left">SKU</th><th style="text-align:left">Fabric</th><th>Pcs</th><th>Metres</th></tr></thead><tbody>
      ${(c.lines || []).map((l, i) => `<tr><td><input type="checkbox" data-cek="${i}" checked style="width:auto"></td><td style="text-align:left"><b>${esc(l.sku)}</b></td><td style="text-align:left">${esc(l.fabric)}</td>
        <td class="num">${flowChUnit(l) === 'pcs' && !l.ruffleOnly
          /* PART OF IT (Ravi, 15 Oct): a challan already made for all the pieces can be cut down to what really went; the rest
           * goes back to Demand → RFD, marked Partly sent. At most what the line still owes plus what this challan holds. */
          ? `<input data-cep="${i}" type="number" min="1" step="1" max="${flowChEditMaxPcs(l)}" value="${esc(l.pcs)}" title="Pieces that really went on this challan" style="width:84px;padding:3px 6px;font-size:12px">`
          : (l.pcs ? nf(l.pcs) : '—')}</td>
        <td class="num"><input data-cem="${i}" type="number" step="0.01" value="${esc(l.metres)}" style="width:90px;padding:3px 6px;font-size:12px"></td></tr>`).join('')}
      </tbody></table><label style="display:block;margin-top:8px">Note<input id="flceNote" value="${esc(c.note || '')}"></label>`,
    saveLabel: 'Save the challan',
    onSave: async () => {
      const v = vens.find(x => String(x.code) === String($('flceVen').value)); if (!v) return 'Pick the vendor.';
      const keep = [], drop = [];
      const badP = [];
      (c.lines || []).forEach((l, i) => { const on = (document.querySelector(`[data-cek="${i}"]`) || {}).checked;
        const m = flowR2(+((document.querySelector(`[data-cem="${i}"]`) || {}).value || 0));
        const pe = document.querySelector(`[data-cep="${i}"]`), pc = pe ? +pe.value : null;
        if (on && pc != null && !(pc >= 1 && pc === Math.round(pc) && pc <= flowChEditMaxPcs(l))) badP.push(`${l.sku}: pieces are whole, 1 to ${nf(flowChEditMaxPcs(l))}`);
        (on ? keep : drop).push(Object.assign({}, l, { metres: on ? m : l.metres }, on && pc != null ? { pcs: pc } : {})); });
      if (badP.length) return badP.join(' · ');
      if (!keep.length) return 'Every line is unticked — use Cancel to cancel the whole challan.';
      /* Same rule as making it: a line goes to the printer PPC planned for it. */
      const pOf = l => { const pl = (FLOW.ppc || {})[l.key]; return l.ruffleOnly ? flowRufflePrinter(pl) : (pl && pl.printer); };
      const other = keep.filter(l => { const pp = pOf(l), pc = pp && pp.code; return pc && String(pc) !== String(v.code); });
      if (other.length) return `${other.map(l => `${l.sku}${l.ruffleOnly ? '\'s ruffle' : ''} is planned for ${pOf(l).name}`).join(' · ')} — untick it, or change its printer with "edit plan" first.`;
      const noM = keep.filter(l => !(l.metres > 0)).map(l => l.sku); if (noM.length) return `How many metres for ${noM.join(', ')}?`;
      const vname = v.desc || v.name || v.code, now = new Date().toISOString();
      const nc = Object.assign({}, c, { vendor: { code: v.code, name: vname }, date: $('flceDate').value || c.date, note: $('flceNote').value.trim(), lines: keep, editedAt: now, editedBy: ME.email || '' });
      const g = await flowGuard('ch_' + no); if (g) return g;
      /* field by field — never the whole challan, so nothing saved on it meanwhile is written over */
      const patch = { [`pt_flowChallans/${no}/vendor`]: nc.vendor, [`pt_flowChallans/${no}/date`]: nc.date, [`pt_flowChallans/${no}/note`]: nc.note,
        [`pt_flowChallans/${no}/lines`]: nc.lines, [`pt_flowChallans/${no}/editedAt`]: now, [`pt_flowChallans/${no}/editedBy`]: ME.email || '' };
      keep.filter(l => !l.ruffleOnly).forEach(l => { patch[`pt_flowDemand/${l.key}/fabricReady`] = { at: now, by: ME.email || '', what: l.fabric, metres: l.metres, note: `Challan ${no} to ${vname}`, challan: no, vendor: vname }; });
      drop.filter(l => !l.ruffleOnly).forEach(l => { patch[`pt_flowDemand/${l.key}/fabricReady`] = null; });
      try { await ptPatch(patch); } catch (e) { return 'Could not save: ' + (e.message || e); }
      FLOW.ch = Object.assign({}, FLOW.ch, { [no]: nc });
      const dem = Object.assign({}, FLOW.dem);
      keep.concat(drop).filter(l => !l.ruffleOnly).forEach(l => { dem[l.key] = Object.assign({}, dem[l.key] || {}, { fabricReady: patch[`pt_flowDemand/${l.key}/fabricReady`] }); });
      FLOW.dem = dem;
      renderFlow();
      return '';
    },
  });
  /* Fewer pieces → the cloth for those pieces, in the same proportion (the metres box can still be typed over). */
  (c.lines || []).forEach((l, i) => {
    const pi = document.querySelector(`[data-cep="${i}"]`), mi = document.querySelector(`[data-cem="${i}"]`);
    if (!pi || !mi || !pi.addEventListener || !(+l.pcs > 0)) return;
    pi.addEventListener('input', () => { const n = Math.max(0, +pi.value || 0); mi.value = flowR2((+l.metres || 0) * n / (+l.pcs)); });
  });
}

function flowChallanCancelOpen(no) {
  const c = (FLOW.ch || {})[no]; if (!c) return;
  if (flowChHasRecv(c)) { $('flMsg').className = 'err'; $('flMsg').textContent = `${no} has fabric received against it — undo the receipt first, or close it short.`; return; }
  if (flowChHeldUsed(c)) { $('flMsg').className = 'err'; $('flMsg').textContent = `${no} cannot be cancelled: the printer has already used the fabric it tells it to use.`; return; }
  ptOpenDialog({
    title: `Cancel ${no}`,
    subtitle: `The challan keeps its number and shows as cancelled. Its ${nf((c.lines || []).length)} line(s) go back to Demand · RFD fabric.`,
    html: '<label>Why (wrong vendor, wrong order, made twice…)<input id="flccWhy"></label>',
    saveLabel: 'Cancel the challan',
    onSave: async () => {
      const why = $('flccWhy').value.trim(); if (!why) return 'Say why it is cancelled.';
      const g = await flowGuard('ch_' + no); if (g) return g;
      const val = { at: new Date().toISOString(), by: ME.email || '', why };
      const patch = { [`pt_flowChallans/${no}/cancelled`]: val };
      /* a held challan's copy at the printer is cancelled FIRST, on a fresh read in one check-and-write (plCopyMark): if the printer pressed
       * Received meanwhile it refuses, and the challan stays. That cancelled copy is what sets the fabric free again in the Printer ledger (plReleased) */
      if (!flowChFromShelf(c) && c.vendor && c.vendor.code) {
        try { const refused = await plCopyMark(c.vendor.code, no, 'cancelled', val); if (refused) return refused; }
        catch (e) { return `Could not check the printer's copy of ${no}, so nothing was cancelled: ${e.message || e}`; }
      }
      (c.lines || []).filter(l => !l.ruffleOnly).forEach(l => { const fr = FLOW.dem && FLOW.dem[l.key] && FLOW.dem[l.key].fabricReady;
        if (fr && fr.challan === no) patch[`pt_flowDemand/${l.key}/fabricReady`] = null; });
      try { await ptPatch(patch); } catch (e) { return 'Could not save: ' + (e.message || e); }
      FLOW.ch = Object.assign({}, FLOW.ch, { [no]: Object.assign({}, c, { cancelled: val }) });
      const dem = Object.assign({}, FLOW.dem);
      Object.keys(patch).filter(k => k.startsWith('pt_flowDemand/')).forEach(k => { const key = k.split('/')[1]; dem[key] = Object.assign({}, dem[key], { fabricReady: null }); });
      FLOW.dem = dem;
      renderFlow();
      return '';
    },
  });
}

/** Take back the newest receipt — typed wrong. A challan it closed opens again. */
async function flowUndoReceipt(no) {
  const c = (FLOW.ch || {})[no]; if (!c || !flowChHasRecv(c)) return 'Nothing received on it to undo.';
  const [id, rc] = Object.entries(c.receipts).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at)))[0];
  const g0 = (FLOW.rev || {})['ch_' + no];
  if (!confirm(`Undo the receipt of ${flowMixTxt(Object.entries(rc.items || {}).map(([k, q]) => [q, flowChUnit((c.lines || []).find(l => l.key === k))]))} on ${rc.date} against ${no}?`)) return '';
  if ((FLOW.rev || {})['ch_' + no] !== g0) return 'Somebody else saved on this challan just now — look again.';
  const g = await flowGuard('ch_' + no); if (g) return g;
  const patch = { [`pt_flowChallans/${no}/receipts/${id}`]: null };
  if (c.closed && !c.closed.short) patch[`pt_flowChallans/${no}/closed`] = null;
  try { await ptPatch(patch); } catch (e) { return 'Could not save: ' + (e.message || e); }
  const receipts = Object.assign({}, c.receipts); delete receipts[id];
  const nc = Object.assign({}, c, { receipts }); if (patch[`pt_flowChallans/${no}/closed`] === null) delete nc.closed;
  FLOW.ch = Object.assign({}, FLOW.ch, { [no]: nc });
  return '';
}
/** Open a challan closed by hand (closed short) again. */
async function flowReopen(no) {
  const c = (FLOW.ch || {})[no]; if (!c || !c.closed) return '';
  const g = await flowGuard('ch_' + no); if (g) return g;
  try { await ptPatch({ [`pt_flowChallans/${no}/closed`]: null }); } catch (e) { return 'Could not save: ' + (e.message || e); }
  const nc = Object.assign({}, c); delete nc.closed;
  FLOW.ch = Object.assign({}, FLOW.ch, { [no]: nc });
  return '';
}
