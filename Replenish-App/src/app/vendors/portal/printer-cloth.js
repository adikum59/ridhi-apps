/* ================= PRINTER'S PORTAL · CLOTH SENT TO YOU — the RFD challans we sent this printer =================
 * Vishesh, 23 Nov: "when I open the printer portal and search for that order I should be able to see that order under that
 * printer"; "under printer portal it should be visible"; the printer presses received.
 * Each RFD challan to a printer leaves a copy in the printer's own branch, pt_vendorChallans/<code>/<no> with kind 'cloth'
 * (flow-challan.js, CLOTH ON ITS WAY TO THE PRINTER). Above the Bulk orders the portal lists them: challan, date, our orders
 * and SKUs, metres, and In transit / Received. With nothing searched only the ones in transit show; a search (order no., SKU,
 * challan no., fabric) shows every match, received ones too.
 * "Cloth received" is pressed by the printer's own sign-in ONLY (Ravi, 8 Dec: "cloth received vendor ke liye h, mere portal par
 * show ho rha h" — whether the cloth has actually reached the printer's own door is something only the printer knows, unlike
 * "Receive" on what the printer sends back to us, which is ours to confirm); it writes received = { at, by } on the copy, and
 * the Greige Desk then stops counting those metres as in transit.
 * A HELD copy (kind 'held', Ravi 3 Dec) is an instruction instead of a delivery: "Use the fabric you already hold: 8 pcs 60×90 · <challan no>".
 * It has the same Received button; pressing it is what the Printer ledger counts as that fabric used. It is never in transit.
 * Once the store cancels the challan its copy carries `cancelled`: it shows "Cancelled", has no button, and pressing Received is refused.
 * Errors: reading is a view -- a failed read says so in the list's place and the orders below still show. Pressing "Cloth
 * received" is stock: a refusal is said on screen and nothing is marked; the button is off while it saves, and a copy already
 * received is never written again (safe to press twice). */
const PCL = { code: null, rows: null, err: '', busy: '' };   // rows: this printer's copies, newest first; busy: the challan being saved

/* ON THE ORDER'S OWN ROW (Ravi, 24 Nov: "printer portal par jab fabric bhej de idhar se to order neeche … aise show hone chahiye as it
 * is, isme hi fabric / cut pcs receive ka option de do"): the separate "Cloth sent to you" list is gone. The copies are still read
 * here, and each order line shows under its order number what we sent for it, with "Cloth received" (pclLineHtml, below). */
let PCL_LIST_SHOWN = false;   // the tests switch the old list back on to check it
/** Reads the copies for the printer on screen; the old list above the Bulk orders only when PCL_LIST_SHOWN. */
function pclSection(q) {
  if (!VP.code) return '';
  if (PCL.code !== VP.code) { pclLoad(VP.code); return ''; }
  if (!PCL_LIST_SHOWN) return '';
  if (PCL.err) return `<div class="card muted" style="padding:10px 14px;margin-bottom:10px;font-size:12.5px">Cloth sent to you: ${esc(PCL.err)}</div>`;
  const list = pclShown(PCL.rows || [], q);
  if (!list.length) return '';
  const may = pclMayReceive();
  return `<div class="card" style="padding:12px 14px;margin-bottom:12px"><div style="font-weight:700;margin-bottom:6px">Cloth sent to you`
    + ` <span class="muted" style="font-weight:400;font-size:12px">· ${q ? 'matching your search' : 'still on its way'}</span></div>`
    + `<div class="ff-grid"><table class="xl" style="width:100%"><thead><tr><th style="text-align:left">Challan</th><th style="text-align:left">Our order</th>`
    + `<th style="text-align:left">SKUs</th><th>Sent</th><th style="text-align:left">Status</th><th></th></tr></thead><tbody>`
    + list.map(c => pclRow(c, may)).join('') + '</tbody></table></div></div>';
}
/** In transit ones when nothing is searched; every match when something is. A cancelled copy is not on its way. */
function pclShown(rows, q) {
  return rows.filter(c => (q ? pclHay(c).includes(q) : !c.received && !c.cancelled));
}
const pclHay = c => [c.no, c.date, ...(c.lines || []).flatMap(l => [l.orderNo, l.sku, l.fabric])].filter(Boolean).join(' ').toLowerCase();
function pclRow(c, may) {
  const orders = [...new Set((c.lines || []).map(l => l.orderNo).filter(Boolean))], skus = (c.lines || []).map(l => l.sku).filter(Boolean);
  const fabrics = [...new Set((c.lines || []).map(l => l.fabric).filter(Boolean))].join(', ');
  const status = c.cancelled
    ? '<span style="background:#f3f4f6;color:#4b5563;border-radius:6px;padding:2px 8px;font-size:12px;font-weight:600">Cancelled</span>'
    : c.received
      ? `<span style="background:#dcfce7;color:#166534;border-radius:6px;padding:2px 8px;font-size:12px;font-weight:600">Received ${esc(String(c.received.at || '').slice(0, 10))}</span>`
      : `<span style="background:#fef3c7;color:#92400e;border-radius:6px;padding:2px 8px;font-size:12px;font-weight:600">${pclIsHeld(c) ? 'Use what you hold' : 'In transit'}</span>`;
  const btn = !c.received && !c.cancelled && may
    ? `<button type="button" data-pclrecv="${esc(c.no)}"${PCL.busy === c.no ? ' disabled' : ''}>${PCL.busy === c.no ? 'Saving…' : 'Cloth received'}</button>` : '';
  return `<tr><td style="text-align:left"><b class="mono">${esc(c.no)}</b><div class="muted" style="font-size:11.5px">${esc(c.date || '')}${fabrics ? ' · ' + esc(fabrics) : ''}</div></td>`
    + `<td style="text-align:left" class="mono">${esc(orders.join(', '))}</td><td style="text-align:left;font-size:12px">${esc(skus.join(', '))}</td>`
    + `<td class="num">${esc(pclSentTxt(c))}</td><td style="text-align:left">${status}</td><td>${btn}</td></tr>`;
}
/* CUT PIECES IN PIECES (Ravi, 24 Nov: "running h to same aise hi dikhe but cut pcs me h to pcs me show ho"): a copy says per line
 * what the printer got — unit 'pcs' (cut pieces, printed on the SKU itself) or 'm' (running cloth); a copy made before carries no
 * unit and is metres. Both kinds on one challan: "20 pcs · 31.6 m". */
function pclSentTxt(c) {
  if (pclIsHeld(c)) return pclHeldTxt(c.lines || []);
  const ls = c.lines || [], pcs = ls.filter(l => l.unit === 'pcs').reduce((a, l) => a + (+l.pcs || 0), 0);
  const m = ls.filter(l => l.unit !== 'pcs').reduce((a, l) => a + (+l.metres || 0), 0);
  if (!ls.length || !ls.some(l => l.unit)) return `${nf(+c.metres || 0)} m`;   // a copy from before 24 Nov: metres, as it always said
  return [pcs > 0 ? `${nf(pcs)} pcs` : '', m > 0.005 ? `${nf(Math.round(m * 100) / 100)} m` : ''].filter(Boolean).join(' · ') || '—';
}
/** The challan copies that carried cloth or cut pieces for one Vendor Order line: its parts (flowPart "<order>__<sku>|<what>")
 *  matched to the copy lines by the same key. [{ c, qty, unit }] — qty in the unit the printer got. */
function pclForLine(o, l) {
  if (!PCL.rows || PCL.code !== VP.code || !l) return [];
  const parts = Array.isArray(l.parts) ? l.parts : String(l.flowPart || '').split('+').filter(Boolean);
  const keys = new Set(parts.map(p => String(p).split('|')[0]).filter(Boolean));
  if (!keys.size || typeof flowKey !== 'function') return [];
  const out = [];
  PCL.rows.forEach(c => {
    if (!c || c.cancelled) return;
    const ls = (c.lines || []).filter(x => x && keys.has(flowKey(x.orderNo, x.sku)));
    if (!ls.length) return;
    const pcs = ls.filter(x => x.unit === 'pcs').reduce((a, x) => a + (+x.pcs || 0), 0), m = ls.filter(x => x.unit !== 'pcs').reduce((a, x) => a + (+x.metres || 0), 0);
    const sent = [pcs > 0 ? nf(pcs) + ' pcs' : '', m > 0.005 ? nf(Math.round(m * 100) / 100) + ' m' : ''].filter(Boolean).join(' · ') || '—';
    out.push({ c, txt: pclIsHeld(c) ? pclHeldTxt(ls) : sent });
  });
  return out;
}
const pclIsHeld = c => !!c && c.kind === 'held';
/** What a held copy says the printer owns, per line: "8 pcs 60×90 (5.2 m)". */
const pclHeldTxt = ls => ls.map(x => `${nf(+x.pcs || 0)} pcs${x.sizeKey ? ' ' + x.sizeKey : ''}${+x.metres > 0 ? ` (${nf(Math.round(x.metres * 100) / 100)} m)` : ''}`).join(' · ');
/** The "Cloth received" button of a challan on an order line. */
const pclRecvButton = c => `<button type="button" data-pclrecv="${esc(c.no)}"${PCL.busy === c.no ? ' disabled' : ''} style="width:auto;height:28px;padding:0 10px;font-size:11.5px;margin-top:3px">${PCL.busy === c.no ? 'Saving…' : 'Cloth received'}</button>`;
/** Under the order number on the order sheet: each challan that brought this line's cloth / cut pieces — in transit with
 *  "Cloth received", or received with its date. '' when we sent nothing for it (an older order, or the copies not read). */
function pclLineHtml(o, l) {
  const may = pclMayReceive();
  return pclForLine(o, l).map(({ c, txt }) => {
    const done = c.received ? esc(String(c.received.at || '').slice(0, 10)) : '';
    if (pclIsHeld(c)) return c.received
      ? `<div style="font-size:10.5px;font-weight:600;color:#166534;margin-top:3px">✓ Used the fabric you hold: ${esc(txt)} · ${esc(c.no)} · received ${done}</div>`
      : `<div style="font-size:10.5px;font-weight:600;color:#92400e;margin-top:3px">You own ${esc(txt)} of this fabric · ${esc(c.no)}</div>` + (may ? pclRecvButton(c) : '');
    return c.received
      ? `<div style="font-size:10.5px;font-weight:600;color:#166534;margin-top:3px">✓ ${esc(txt)} received · ${esc(c.no)} · ${done}</div>`
      : `<div style="font-size:10.5px;font-weight:600;color:#92400e;margin-top:3px">${esc(txt)} sent to you · ${esc(c.no)} · ${esc(c.date || '')} · in transit</div>` + (may ? pclRecvButton(c) : '');
  }).join('');
}
/** The printer's own sign-in only — not an admin looking at the portal as that printer (8 Dec: only the printer knows whether the
 *  cloth has actually reached them). "Only the printer marks cloth received" below is said to anyone else, admin included. */
const pclMayReceive = () => !!(typeof NAV_IS_VENDOR !== 'undefined' && NAV_IS_VENDOR);

/** Reads this printer's copies once, then draws the portal again. Never throws. */
async function pclLoad(code) {
  PCL.code = code; PCL.rows = []; PCL.err = '';
  try { PCL.rows = pclCopies(await ptGet('pt_vendorChallans/' + code)); }
  catch (e) { PCL.err = /permission|denied/i.test(String(e.message || e)) ? 'not readable from this sign-in yet.' : 'could not be read (' + (e.message || e) + ').'; console.warn(`Cloth sent to ${code}: ${PCL.err}`); }
  if (VP.code === code) renderVp();
}
/** The 'cloth' and 'held' copies of a branch, newest first. */
function pclCopies(branch) {
  return ptList(branch || {}).filter(c => c && (c.kind === 'cloth' || c.kind === 'held')).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.no).localeCompare(String(a.no)));
}

/** "Cloth received": marks the copy received. Returns '' when saved, else what went wrong in words. */
async function pclReceive(no) {
  const code = VP.code, c = (PCL.rows || []).find(x => x.no === no);
  if (!c) return `Challan ${no} is not in your list — press Refresh.`;
  if (c.cancelled) return `Challan ${no} was cancelled — it cannot be marked received.`;
  if (c.received) return '';
  if (!pclMayReceive()) return 'Only the printer marks cloth received.';
  const rec = { at: new Date().toISOString(), by: ME.email || '' };
  /* check and write in one step on a fresh read: if the store cancelled the challan a moment ago, the cancel wins (plCopyMark) */
  try { const refused = await plCopyMark(code, no, 'received', rec); if (refused) return refused; }
  catch (e) { return `Challan ${no} was not marked received: ${e.message || e}. Try again.`; }
  PCL.rows = PCL.rows.map(x => (x.no === no ? Object.assign({}, x, { received: rec }) : x));
  if (typeof FLOW !== 'undefined' && FLOW && FLOW.cloth && FLOW.cloth[code] && FLOW.cloth[code][no]) FLOW.cloth[code][no] = Object.assign({}, FLOW.cloth[code][no], { received: rec });
  return '';
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('click', async e => {
  const t = e.target && e.target.closest && e.target.closest('[data-pclrecv]'); if (!t || PCL.busy) return;
  const no = t.dataset.pclrecv;
  PCL.busy = no; renderVp();
  const er = await pclReceive(no);
  PCL.busy = '';
  if (er) toast(er);
  renderVp();
});
