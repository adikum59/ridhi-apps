/* ================= JOB WORK CORRECTION REQUESTS =================
 *
 * Ravi, 2026-09-22: "same correction request jo job work me entry karne wala h uska bhi ho" — the
 * Finished Goods pattern, for the Job Work Register. Somebody who may ENTER job work but not change an
 * entry asks; somebody who may change entries ("Can edit production entries") answers.
 *
 * THE SAME RULES AS THE EDIT BOX, because an approved request IS an edit: issued at least 1, received
 * and rejected not more than issued, the order's cap, and a SKU that exists. A SKU or a date is an
 * admin's to change there, so a request that changes one is an admin's to approve here.
 *
 * APPROVAL READS THE ROW AS IT IS NOW, not as it was when somebody asked — it may have been corrected
 * in the meantime, and the request is re-checked against that.
 */
let JWC = { rows: null };                       // null = never read
const JWC_FIELDS = [['empName', 'Karigar'], ['issuePieces', 'Issued'], ['receivedPieces', 'Received'],
  ['rejectionPieces', 'Rejected'], ['remarks', 'Remarks'], ['sku', 'SKU'], ['issueDate', 'Issue date'], ['receivingDate', 'Receiving date']];
const JWC_ADMIN_ONLY = ['sku', 'issueDate', 'receivingDate'];

async function jwCorrLoad() {
  try { const v = await ptGet('pt_jwCorrReqs'); JWC.rows = v && typeof v === 'object' ? v : {}; JWC.full = true; }
  catch (e) { JWC.rows = JWC.rows || {}; }
  jwCorrBadge();
}
const jwCorrPending = () => Object.values(JWC.rows || {}).filter(q => q && q.status === 'pending');
const jwCorrOfRow = rowId => jwCorrPending().find(q => q.rowId === rowId) || null;
/* Everybody on the Job Work Register except an admin may ASK — an editor too, for what the Edit box does not let them
 * change (a SKU, a date, a completed row). An admin just edits. */
const jwCanAsk = () => (ME.tabs || []).includes('pbase') && !ME.admin;

/** What a row would become with these changes, checked the way the Edit box checks it. { err } or { next }.
 *  `by`: who is rejecting any newly rejected pieces, when it is not the person saving. */
function jwCorrPlan(r, change, by) {
  const c = change || {};
  const has = k => c[k] !== undefined && c[k] !== null && String(c[k]).trim() !== '';
  const name = has('empName') ? String(c.empName).trim() : (r.empName || '');
  const issued = has('issuePieces') ? parseInt(c.issuePieces, 10) : ptNum(r.issuePieces);
  const recv = has('receivedPieces') ? parseInt(c.receivedPieces, 10) : ptNum(r.receivedPieces);
  const rej = has('rejectionPieces') ? parseInt(c.rejectionPieces, 10) : ptNum(r.rejectionPieces);
  const sku = has('sku') ? obUC(c.sku) : obUC(r.sku || '');
  /* ONE DATE RULE (fix 7, 26 Nov; switch lineHold): a corrected date is never ahead of today, and receiving never before issue. */
  if (lineHoldOn()) {
    const iss = has('issueDate') ? String(c.issueDate).trim() : ptIsoDate(r.issueDate), rcv = has('receivingDate') ? String(c.receivingDate).trim() : ptIsoDate(r.receivingDate);
    const dateErr = (has('issueDate') ? ptDateErr(iss, 'Issue date', 'fixed') : '') || (has('receivingDate') ? ptDateErr(rcv, 'Receiving date', 'fixed') : '')
      || ((has('issueDate') || has('receivingDate')) ? ptDateOrderErr([['Issue', iss], ['Receiving', rcv]]) : '');
    if (dateErr) return { err: dateErr };
  }
  if (!name) return { err: 'Enter the karigar\'s name.' };
  /* ONE NUMBER RULE (fix 6, 26 Nov; switch lineHold): a changed figure is whole pieces, never cut down to a whole number. */
  if (lineHoldOn()) {
    const numErr = [['issuePieces', 'Issued pieces', false], ['receivedPieces', 'Received pieces', true], ['rejectionPieces', 'Rejected pieces', true]]
      .map(([k, label, zeroOk]) => has(k) ? ptNumErr(c[k], label, 'pcs', zeroOk) : '').find(Boolean);
    if (numErr) return { err: numErr };
  }
  if (!isFinite(issued) || issued < 1) return { err: 'Issued pieces must be at least 1.' };
  if (!isFinite(recv) || recv < 0) return { err: 'Received pieces cannot be negative.' };
  if (!isFinite(rej) || rej < 0) return { err: 'Rejected pieces cannot be negative.' };
  if (recv + rej > issued) return { err: `Received ${recv} plus rejected ${rej} is more than the ${issued} issued.` };
  const reason = Object.assign(rejWhyOf(c), { by });
  const whyErr = rejWhyErr(rej - ptNum(r.rejectionPieces), reason);
  if (whyErr) return { err: whyErr };
  let at = r.articleType, sub = r.articleSubtype, col = r.color, sz = r.size;
  if (sku !== obUC(r.sku || '')) {
    const m = cutSkuOf(sku);
    if (!m) return { err: `SKU ${sku} is not in the master database.` };
    at = m.articleType || ''; sub = m.subtype || ''; col = m.color || ''; sz = m.size || '';
  }
  if (r.orderNo && issued !== ptNum(r.issuePieces)) {
    const gErr = bdGuard(r.orderNo, sku, issued, r.id);
    if (gErr) return { err: gErr };
  }
  const pending = Math.max(0, issued - recv - rej);
  const next = Object.assign({}, r, {
    empName: name, sku, articleType: at, articleSubtype: sub, color: col, size: sz,
    issuePieces: issued, receivedPieces: recv, rejectionPieces: rej, pendingPieces: pending, frozen: pending <= 0,
    remarks: c.remarks !== undefined ? String(c.remarks || '').trim() : (r.remarks || ''),
  }, rejLogFor(r, rej, reason));
  if (has('issueDate')) next.issueDate = ptStampFrom(r.issueDate, c.issueDate);
  if (c.receivingDate !== undefined) next.receivingDate = String(c.receivingDate || '').trim() ? ptStampFrom(r.receivingDate, c.receivingDate) : '';
  if (next.frozen && !next.receivingDate) next.receivingDate = ptNow();
  delete next._key;
  return { next };
}

/** The fields a request would actually change, as [field, from, to]. */
function jwCorrDiff(r, change) {
  const out = [];
  JWC_FIELDS.forEach(([k]) => {
    if (!change || change[k] === undefined) return;
    const now = ['issueDate', 'receivingDate'].indexOf(k) >= 0 ? ptIsoDate(r[k]) : String(r[k] == null ? '' : r[k]);
    const to = String(change[k] == null ? '' : change[k]).trim();
    const same = ['issuePieces', 'receivedPieces', 'rejectionPieces'].indexOf(k) >= 0 ? ptNum(now) === ptNum(to)
      : k === 'sku' ? obUC(now) === obUC(to) : String(now).trim() === to;
    if (!same) out.push([k, now, to]);
  });
  return out;
}

async function jwCorrAsk(rowId, change, why, kind) {
  if (!(ME.tabs || []).includes('pbase')) return 'This screen is not open to your account.';
  const r = (PT.base || []).find(x => x && x.id === rowId);
  if (!r) return 'That entry is gone — press Refresh.';
  if (!String(why || '').trim()) return 'Say what is wrong — the person approving it has to know.';
  if (jwCorrOfRow(rowId)) return 'A change to this entry is already waiting for approval.';
  /* DELETE AS A CORRECTION (Ravi, 19 Nov: "correction me entry delete correction bhi jodo"): the whole entry goes, approved by an admin. */
  const del = kind === 'delete';
  const clean = {};
  if (!del) {
    const diff = jwCorrDiff(r, change);
    if (!diff.length) return 'Nothing is different from what the entry already says.';
    diff.forEach(([k, , to]) => { clean[k] = to; });
    /* newly rejected pieces carry their reason to the approver */
    Object.assign(clean, rejWhySaved(ptNum(clean.rejectionPieces) - ptNum(r.rejectionPieces), rejWhyOf(change)));
    const plan = jwCorrPlan(r, clean);
    if (plan.err) return plan.err;
  }
  const now = new Date().toISOString();
  const id = 'jwc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const rec = { id, rowId, sku: r.sku || '', empName: r.empName || '', orderNo: r.orderNo || '',
    snapshot: Object.assign({}, r, { _key: undefined }), change: clean, why: String(why).trim(),
    by: ME.email, at: now, status: 'pending', ...(del ? { kind: 'delete' } : {}) };
  delete rec.snapshot._key;
  try { await ptPut('pt_jwCorrReqs/' + id, rec); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  JWC.rows = Object.assign({}, JWC.rows || {}, { [id]: rec });
  jwCorrBadge();
  return '';
}

/** Approve: the row is changed and the request closed in ONE write. */
async function jwCorrApprove(id) {
  if (!ptCanEdit()) return PT_NO_EDIT;
  const q = (JWC.rows || {})[id];
  if (!q || q.status !== 'pending') return 'That request has already been answered.';
  /* Nobody approves their own request, or asking would be a way round the Edit box's limits. */
  if (q.by === ME.email && !ME.admin) return 'You asked for this change — somebody else has to approve it.';
  if (Object.keys(q.change || {}).some(k => JWC_ADMIN_ONLY.indexOf(k) >= 0) && !ME.admin)
    return 'It changes the SKU or a date, which only an admin may change — an admin has to approve it.';
  const r = (PT.base || []).find(x => x && x.id === q.rowId);
  if (!r) return 'The entry it is about has been deleted — reject the request.';
  if (q.kind === 'delete') {
    if (!ME.admin) return 'Deleting an entry is an admin\'s to approve.';
    if (qcTookOf(r.id) > 0) return `QC has already taken ${nf(qcTookOf(r.id))} piece(s) of this entry — it cannot be deleted. Use Close (debit) instead.`;
    const at = new Date().toISOString();
    /* ONE SAVE (27 Nov, ERP backend E2): the entry, its zipper and ruffle stock and the request go in ONE ptPatch, so ERP data
     * saves all four or none. Before, four saves one after another: a failure in the middle left the entry deleted with the
     * stock not given back, or the request still "pending". ptPatch finds a completed entry where it lives and copies it to
     * the recycle bin first, as ptDelete did. A ledger line that was never posted is simply nothing to delete. */
    try {
      await ptPatch({
        ['pt_baseData/' + r.id]: null,
        ['pt_accLedger/acc_auto_' + r.id]: null,
        ['pt_fabInvLedger/fab_ruf_' + r.id]: null,
        ['pt_jwCorrReqs/' + id]: Object.assign({}, q, { status: 'approved', answeredBy: ME.email, answeredAt: at }),
      });
    } catch (e) { return 'Not deleted: ' + (e.message || e); }
    if (typeof ACC !== 'undefined' && ACC && ACC.ledger) { ACC.ledger = ACC.ledger.filter(x => x._id !== 'acc_auto_' + r.id); if (typeof PTE !== 'undefined') PTE.accLedger = ACC.ledger; }
    else if (typeof PTE !== 'undefined' && PTE.accLedger) PTE.accLedger = PTE.accLedger.filter(x => x._id !== 'acc_auto_' + r.id);
    if (typeof FAB !== 'undefined' && FAB && FAB.rows) FAB.rows = FAB.rows.filter(x => x._id !== 'fab_ruf_' + r.id);
    PT.base = (PT.base || []).filter(x => x && x.id !== r.id);
    JWC.rows = Object.assign({}, JWC.rows, { [id]: Object.assign({}, q, { status: 'approved', answeredBy: ME.email, answeredAt: at }) });
    jwCorrBadge();
    return '';
  }
  if (rejWhyNeeded(ptNum((q.change || {}).rejectionPieces) - ptNum(r.rejectionPieces)) && !rejWhyOf(q.change).why)
    return `This request was sent before a reason was asked for rejected pieces — reject it and ask ${whoShort(q.by)} to send it again with the reason.`;
  const plan = jwCorrPlan(r, q.change, q.by);
  if (plan.err) return 'Cannot be applied as it stands now: ' + plan.err;
  if (ptNum(plan.next.receivedPieces) < qcTookOf(r.id))
    return `Cannot be applied: QC has already taken ${nf(qcTookOf(r.id))} piece(s) of this entry — received cannot be less than that.`;
  const now = new Date().toISOString();
  const next = Object.assign(plan.next, { editedBy: ME.email, editedAt: now, correctedBy: q.by, correctionId: id });
  const done = Object.assign({}, q, { status: 'approved', answeredBy: ME.email, answeredAt: now });
  try { await ptPatch({ ['pt_baseData/' + r.id]: next, ['pt_jwCorrReqs/' + id]: done }); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  PT.base = (PT.base || []).map(x => (x && x.id === r.id ? Object.assign({ _key: r.id }, next) : x));
  JWC.rows = Object.assign({}, JWC.rows, { [id]: done });
  jwCorrBadge();
  return '';
}

async function jwCorrReject(id, note) {
  if (!ptCanEdit()) return PT_NO_EDIT;
  const q = (JWC.rows || {})[id];
  if (!q || q.status !== 'pending') return 'That request has already been answered.';
  if (!String(note || '').trim()) return 'Say why it is refused — the person who asked will see it.';
  const done = Object.assign({}, q, { status: 'rejected', answeredBy: ME.email, answeredAt: new Date().toISOString(), answerNote: String(note).trim() });
  try { await ptPut('pt_jwCorrReqs/' + id, done); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  JWC.rows = Object.assign({}, JWC.rows, { [id]: done });
  jwCorrBadge();
  return '';
}

/* CLOSE, AND SETTLE THE MONEY (Ravi, 19 Nov: "inka aage process ho chuka h is bajah se entry edit nahi ho rhi h and kisi ka payment bhi
 * ho chuka h … pending correction entry close ho jay … jiska payment ho chuka h usko next bill me se debit ho jay but bill me likha aay ki
 * iska payment jyada ho chuka tha"). A request that can no longer be applied — QC has already checked the pieces, the order moved on — is
 * CLOSED: the entry stays as it is, and the pay it got wrong is put right on the karigar's next bill. The difference is
 * (received asked − received on the entry) × that work's job work rate, dated the day it is closed, so it lands in the open fortnight:
 * paid already → it comes off the next bill; not paid yet → it cancels out in the same month. Only the request is written; a later
 * correction of the same entry is asked and answered as usual. */
let JWC_RATES = null;
async function jwCorrRates() {
  if (typeof HR !== 'undefined' && Array.isArray(HR.rate) && HR.rate.length) return HR.rate;
  if (!JWC_RATES) JWC_RATES = ptList(await ptGet('pt_rateList')).map(r => (Array.isArray(r) ? r : (r && Array.isArray(r.value) ? r.value : []))).filter(x => x.length && x[1]);
  return JWC_RATES;
}
function jwCorrRateOf(L, r) {
  const N = x => String(x == null ? '' : x).trim().toLowerCase(), ap = N(r.empType);
  const x = L.find(x => N(x[0]) === N(r.articleType) && N(x[1]) === N(r.articleSubtype) && N(x[2]) === N(r.size) && N(x[3]) === ap)
    || L.find(x => N(x[1]) === N(r.articleSubtype) && N(x[2]) === N(r.size) && N(x[3]) === ap) || L.find(x => N(x[1]) === N(r.articleSubtype) && N(x[3]) === ap);
  return x ? (parseFloat(x[4]) || 0) : 0;
}
/** What closing would put on the bill: { pcs, rate, amount, oldRecv, newRecv } (amount below 0 is a debit). */
function jwCorrMoney(q, r, L) {
  const oldRecv = ptNum(r.receivedPieces);
  const newRecv = q.kind === 'delete' ? 0 : (q.change && q.change.receivedPieces !== undefined && String(q.change.receivedPieces).trim() !== '' ? ptNum(q.change.receivedPieces) : oldRecv);
  const rate = jwCorrRateOf(L, r), pcs = newRecv - oldRecv;
  return { pcs, rate, amount: pcs * rate, oldRecv, newRecv };
}
async function jwCorrClose(id) {
  if (!ptCanEdit()) return PT_NO_EDIT;
  const q = (JWC.rows || {})[id];
  if (!q || q.status !== 'pending') return 'That request has already been answered.';
  if (q.by === ME.email && !ME.admin) return 'You asked for this change — somebody else has to close it.';
  const r = (PT.base || []).find(x => x && x.id === q.rowId);
  let L; try { L = await jwCorrRates(); } catch (e) { return 'The job work rates could not be read, so the debit cannot be worked out: ' + (e.message || e); }
  const now = new Date().toISOString();
  const m = r ? jwCorrMoney(q, r, L) : null;
  const debit = m && m.pcs ? { empName: r.empName || q.empName, empType: r.empType || '', sku: r.sku || q.sku, articleType: r.articleType || '',
    subtype: r.articleSubtype || '', size: r.size || '', pcs: m.pcs, rate: m.rate, amount: m.amount, oldRecv: m.oldRecv, newRecv: m.newRecv,
    rowRecvDate: r.receivingDate || '' } : null;
  const done = Object.assign({}, q, { status: 'closed', answeredBy: ME.email, answeredAt: now, closedAt: now,
    answerNote: 'Closed — the entry had moved on (QC / later steps), so it was left as it is' + (debit ? '; the pay difference goes on the next bill' : ''), ...(debit ? { debit } : {}) });
  try { await ptPut('pt_jwCorrReqs/' + id, done); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  JWC.rows = Object.assign({}, JWC.rows, { [id]: done });
  jwCorrBadge();
  return '';
}

function jwCorrBadge() {
  /* The screen's own list wins once it is loaded; until then, the count the sign-in asked for (core/pending-badges.js). */
  const n = ptCanEdit() ? (JWC.rows === null ? pbCount('jwc') : jwCorrPending().length) : 0;
  const el = $('jwCorrBadge');
  if (el) { el.textContent = n ? String(n) : ''; el.classList.toggle('hide', !n); }
  const b = $('pbCorr');
  if (b) { b.classList.toggle('hide', !n); b.textContent = n === 1 ? '1 correction request' : nf(n) + ' correction requests'; }
}

function jwCorrAskOpen(rowId) {
  const r = (PT.base || []).find(x => x && x.id === rowId); if (!r) return;
  ptOpenDialog({
    title: 'Ask to change this entry',
    subtitle: `${r.empName || ''} · ${r.sku || ''} · issued ${r.issueDate || ''}`,
    note: 'Change only what is wrong and say why. Wrong size or colour? Type the SKU of the right item — the article, colour '
      + 'and size come from it. Somebody who may edit production entries approves it; a change of SKU or date needs an admin.',
    fields: [
      { key: 'act', label: 'What to ask', type: 'select', span: true, value: 'change', options: [['change', 'Change the figures below'], ['delete', 'Delete this whole entry']] },
      { key: 'empName', label: 'Karigar', value: r.empName || '' },
      { key: 'issuePieces', label: 'Issued', type: 'number', step: 1, value: ptNum(r.issuePieces) },
      { key: 'receivedPieces', label: 'Received', type: 'number', step: 1, value: ptNum(r.receivedPieces) },
      { key: 'rejectionPieces', label: 'Rejected', type: 'number', step: 1, value: ptNum(r.rejectionPieces) },
      ...rejWhyFields(),
      { key: 'sku', label: 'SKU', value: r.sku || '' },
      { key: 'issueDate', label: 'Issue date', type: 'date', value: ptIsoDate(r.issueDate) },
      { key: 'receivingDate', label: 'Receiving date', type: 'date', value: ptIsoDate(r.receivingDate) },
      { key: 'remarks', label: 'Remarks', span: true, value: r.remarks || '' },
      { key: 'why', label: 'What is wrong (required)', span: true, value: '' },
    ],
    saveLabel: 'Send for approval',
    onSave: async v => {
      const change = { rejWhy: v.rejWhy, rejNote: v.rejNote }; JWC_FIELDS.forEach(([k]) => { if (v[k] !== undefined) change[k] = v[k]; });
      const err = await jwCorrAsk(rowId, change, v.why, v.act === 'delete' ? 'delete' : '');
      if (!err) { renderPbase(); $('pbMsg').className = 'muted'; $('pbMsg').textContent = 'Sent for approval. The entry changes once it is approved.'; }
      return err;
    },
  });
}

async function jwCorrListOpen() {
  const list = jwCorrPending().sort((a, b) => String(a.at).localeCompare(String(b.at)));
  let L = null; try { L = await jwCorrRates(); } catch (e) { L = null; }
  const label = k => (JWC_FIELDS.find(f => f[0] === k) || [k, k])[1];
  const body = list.map(q => {
    const live = (PT.base || []).find(x => x && x.id === q.rowId);
    const diff = live ? jwCorrDiff(live, q.change) : Object.entries(q.change || {}).map(([k, v]) => [k, '', v]);
    const adminOnly = q.kind === 'delete' || Object.keys(q.change || {}).some(k => JWC_ADMIN_ONLY.indexOf(k) >= 0);
    const m = live && L ? jwCorrMoney(q, live, L) : null;
    const money = m && m.amount ? `<div style="font-size:11px;color:${m.amount < 0 ? 'var(--bad)' : '#166534'}">close = ${m.amount < 0 ? 'debit' : 'credit'} ${rs(Math.abs(m.amount))} on the next bill</div>` : '';
    return `<tr><td style="text-align:left">${esc(ptIsoDate(q.at) || '')}<div class="muted" style="font-size:11px">${esc(String(q.by || '').split('@')[0])}</div></td>`
      + `<td style="text-align:left;font-size:12px">${esc(q.empName)}<div class="muted" style="font-family:ui-monospace,monospace;font-size:11px">${esc(q.sku)}</div></td>`
      + `<td style="text-align:left;font-size:12px;white-space:normal">${q.kind === 'delete' ? '<b style="color:var(--bad)">Delete the whole entry</b>' : diff.length ? diff.map(([k, a, b]) => `${esc(label(k))}: ${esc(a || '—')} → <b>${esc(b || '—')}</b>`).join('<br>') : '<span class="muted">already as asked</span>'}${money}`
      + (adminOnly ? '<div class="muted" style="font-size:11px">needs an admin</div>' : '') + (live ? '' : '<div class="err" style="font-size:11px">entry deleted</div>') + '</td>'
      + `<td style="text-align:left;font-size:12px;white-space:normal;max-width:220px">${esc(q.why || '')}</td>`
      + `<td style="white-space:nowrap"><button data-jwy="${esc(q.id)}" style="padding:2px 9px;font-size:12px"${(adminOnly || q.by === ME.email) && !ME.admin ? ' disabled' : ''}>Approve</button> `
      + `<button class="ghost" data-jwn="${esc(q.id)}" style="padding:2px 9px;font-size:12px">Reject</button> `
      + `<button class="ghost" data-jwc="${esc(q.id)}" style="padding:2px 9px;font-size:12px"${q.by === ME.email && !ME.admin ? ' disabled' : ''} title="Leave the entry as it is, close the request, and put the pay difference on the next bill">Close (debit)</button></td></tr>`;
  }).join('');
  ptOpenDialog({
    title: 'Correction requests',
    subtitle: list.length ? `${nf(list.length)} waiting` : 'Nothing waiting',
    note: 'Approving changes the entry exactly as shown — and with it the order balance, the weekly report and the karigar\'s pay.',
    html: list.length ? (ptCanEdit() ? `<div style="display:flex;gap:10px;align-items:center;margin-bottom:8px"><button class="ghost" id="jwcAll" style="font-size:12px">Close all ${nf(list.length)} (debit)</button>`
      + `<span class="muted" style="font-size:12px">Each entry stays as it is; the pay difference goes on the karigar's next bill, marked as paid more earlier.</span></div>` : '')
      + `<div class="xlwrap" style="max-height:56vh;border:1px solid var(--line);border-radius:10px"><table class="xl"><thead><tr>`
      + ['Asked', 'Karigar / SKU', 'Change', 'Why', ''].map(h => `<th>${h}</th>`).join('') + `</tr></thead><tbody>${body}</tbody></table></div>`
      : '<div class="muted" style="padding:22px;text-align:center">Nothing is waiting to be answered.</div>',
    saveLabel: '',
  });
  const again = async (fn) => { const err = await fn(); if (err) return ptDlgMsg(err, true); ptDlgClose(); renderPbase(); jwCorrListOpen(); };
  $('ptDlgBody').querySelectorAll('[data-jwy]').forEach(b => { b.onclick = () => again(() => jwCorrApprove(b.getAttribute('data-jwy'))); });
  $('ptDlgBody').querySelectorAll('[data-jwc]').forEach(b => { b.onclick = () => {
    if (!confirm('Close this request?\n\nThe entry stays as it is. The pay difference goes on the karigar\'s next bill.')) return;
    again(() => jwCorrClose(b.getAttribute('data-jwc')));
  }; });
  if ($('jwcAll')) $('jwcAll').onclick = async () => {
    const mine = list.filter(q => !(q.by === ME.email && !ME.admin));
    const tot = mine.reduce((s, q) => { const live = (PT.base || []).find(x => x && x.id === q.rowId); const m = live && L ? jwCorrMoney(q, live, L) : null; return s + (m ? m.amount : 0); }, 0);
    if (!confirm(`Close ${nf(mine.length)} request(s)?\n\nNo entry is changed. Pay difference on the next bills: ${tot < 0 ? 'debit' : 'credit'} ${rs(Math.abs(tot))}.`)) return;
    let bad = [];
    for (const q of mine) { const err = await jwCorrClose(q.id); if (err) bad.push(q.empName + ' ' + q.sku + ': ' + err); }
    if (bad.length) return ptDlgMsg(bad.join(' · '), true);
    ptDlgClose(); renderPbase(); jwCorrListOpen();
  };
  $('ptDlgBody').querySelectorAll('[data-jwn]').forEach(b => { b.onclick = () => {
    const note = prompt('Why is it refused? The person who asked will see this.');
    if (note === null) return;
    again(() => jwCorrReject(b.getAttribute('data-jwn'), note));
  }; });
}
$('pbCorr').onclick = jwCorrListOpen;


/**
 * Put the waiting count on the button, and take the button away when nothing is waiting.
 *
 * A queue somebody has to remember to open is a queue that fills up: eight requests sat unanswered
 * for a week in the tool this replaces, and nothing on any screen said so.
 */
function apvPaint() {
  const b = $('pbApv'); if (!b) return;
  const n = ME.admin ? apvOpen().length : 0;
  b.classList.toggle('hide', !n);
  if (n) {
    b.textContent = n === 1 ? '1 deletion request' : nf(n) + ' deletion requests';
    b.style.color = 'var(--bad)';
    b.style.fontWeight = '600';
  }
}

$('bdmClose').onclick = bdModalClose;
$('bdmCancel').onclick = bdModalClose;
$('bdModal').addEventListener('click', e => { if (e.target === $('bdModal')) bdModalClose(); });

$('bdmRej').addEventListener('input', () => rejWhyBoxes('bdm', ptNum($('bdmRej').value) - ptNum(BD_M && BD_M.rejectionPieces)));

$('bdmSave').onclick = async () => {
  const r = BD_M; if (!r) return;
  /* A page left open while the right is withdrawn still has the dialog on it. The lock is here. */
  if (!ptCanEdit()) return bdModalMsg(PT_NO_EDIT, true);
  const admin = !!ME.admin;
  const name = $('bdmName').value.trim();
  const type = $('bdmType').value.trim();
  const issued = parseInt($('bdmIssue').value, 10);
  const recv = parseInt($('bdmRecv').value, 10);
  const rej = parseInt($('bdmRej').value, 10);
  const sku = admin ? $('bdmSku').value.trim() : (r.sku || '');

  if (!name) return bdModalMsg('Enter the employee name.', true);
  if (!type) return bdModalMsg('Select the employment type.', true);
  /* ONE NUMBER RULE (fix 6, 26 Nov; switch lineHold): 2.5 pieces was saved as 2. Issued is above 0; received and rejected may be 0. */
  if (lineHoldOn()) {
    const numErr = ptNumErr($('bdmIssue').value, 'Issue pieces', 'pcs') || ptNumErr($('bdmRecv').value, 'Received pieces', 'pcs', true)
      || ptNumErr($('bdmRej').value, 'Rejection pieces', 'pcs', true);
    if (numErr) return bdModalMsg(numErr, true);
  }
  if (!isFinite(issued) || issued < 1) return bdModalMsg('Issue pieces must be at least 1.', true);
  if (!isFinite(recv) || recv < 0) return bdModalMsg('Received pieces cannot be negative.', true);
  if (!isFinite(rej) || rej < 0) return bdModalMsg('Rejection pieces cannot be negative.', true);
  if (recv + rej > issued)
    return bdModalMsg(`Received ${recv} plus rejected ${rej} is more than the ${issued} issued.`, true);
  const reason = rejWhyTyped('bdm'), whyErr = rejWhyErr(rej - ptNum(r.rejectionPieces), reason);
  if (whyErr) return bdModalMsg(whyErr, true);

  /* A changed SKU re-derives the item from the master database, exactly as the dialog promises.
   * A custom SKU that is not in the master database is left alone — it never was in there. */
  let at = r.articleType, sub = r.articleSubtype, col = r.color, sz = r.size;
  if (admin && obUC(sku) !== obUC(r.sku)) {
    let m = cutSkuOf(sku);
    /* Not in this page's copy: ask the database before refusing — it may have been added since the copy was read. */
    if (!m) { bdModalMsg('Checking the master database…'); m = await mdbFetchSku(sku); }
    if (!m) return bdModalMsg(`SKU ${sku} is not in the master database — it cannot be changed to one that does not exist.`, true);
    at = m.articleType || ''; sub = m.subtype || ''; col = m.color || ''; sz = m.size || '';
  }

  /* The order cap still applies to a changed issue quantity — with this row excluded, or it would
   * refuse to save the number it is already holding. Custom entries have no order to check against. */
  if (r.orderNo && issued !== ptNum(r.issuePieces)) {
    const gErr = bdGuard(r.orderNo, sku, issued, r.id);
    if (gErr) return bdModalMsg(gErr, true);
  }

  /* QC'S PIECES STAY ON THEIR ENTRY (27 Oct): received cannot drop below what QC has already taken off this entry — the
   * checks would point at pieces nobody received, and the order would read made with nothing back. */
  if (recv < qcTookOf(r.id))
    return bdModalMsg(`QC has already taken ${nf(qcTookOf(r.id))} piece(s) of this entry — received cannot be less than that.`, true);
  const pending = Math.max(0, issued - recv - rej);
  /* MORE RECEIVED THROUGH EDIT IS A RECEIPT TOO (2026-10-08): dated now, so Waiting for QC and the weekly reports see it
   * on the day it came back, exactly as if Receive had been pressed. A lower figure logs nothing — the reports cap the
   * receipts at what the row says came back. */
  const recvAdd = recv - ptNum(r.receivedPieces);
  const receipts = recvAdd > 0
    ? (Array.isArray(r.receipts) ? r.receipts : Object.values(r.receipts || {})).filter(Boolean).concat([{ at: ptNow(), qty: recvAdd, via: 'edit' }])
    : r.receipts;
  const next = Object.assign({}, r, {
    empName: name, empType: type, sku: obUC(sku), ...(receipts ? { receipts } : {}),
    articleType: at, articleSubtype: sub, color: col, size: sz,
    issuePieces: issued, receivedPieces: recv, rejectionPieces: rej,
    pendingPieces: pending, frozen: pending <= 0,
    remarks: $('bdmRemarks').value.trim(),
    editedBy: ME.email, editedAt: new Date().toISOString(),
  }, rejLogFor(r, rej, reason));
  if (admin) {
    if ($('bdmIssueDate').value) next.issueDate = ptStampFrom(r.issueDate, $('bdmIssueDate').value);
    /* ONE DATE RULE (fix 7, 26 Nov; switch lineHold): an admin's correction may go back any distance, never ahead, and the
     * receiving date is never before the issue date. A date left as it was is not checked. */
    if (lineHoldOn()) {
      const iss = $('bdmIssueDate').value || ptIsoDate(r.issueDate), rcv = $('bdmRecvDate').value;
      const dateErr = ptDateErr(iss, 'Issue date', 'fixed', ptIsoDate(r.issueDate)) || ptDateErr(rcv, 'Receiving date', 'fixed', ptIsoDate(r.receivingDate))
        || ptDateOrderErr([['Issue', iss], ['Receiving', rcv]]);
      if (dateErr) return bdModalMsg(dateErr, true);
    }
    next.receivingDate = $('bdmRecvDate').value ? ptStampFrom(r.receivingDate, $('bdmRecvDate').value) : '';
  }
  // Completing the row here still has to stamp a receiving date, or a finished row has no date at all.
  if (next.frozen && !next.receivingDate) next.receivingDate = ptNow();
  if (!next.frozen && pending > 0 && !recv && !rej) next.receivingDate = next.receivingDate || '';
  delete next._key;

  $('bdmSave').disabled = true;
  bdModalMsg('Saving…');
  try {
    await ptPut('pt_baseData/' + next.id, next);
    PT.base = (PT.base || []).map(x => (x.id === next.id ? Object.assign({ _key: next.id }, next) : x));
    bdModalClose();
    renderPbase();
    $('pbMsg').className = 'muted';
    $('pbMsg').textContent = `Updated ${obUC(next.sku)} · ${next.empName} — `
      + (next.frozen ? 'complete, nothing pending.' : `${nf(pending)} still pending.`);
  } catch (e) {
    bdModalMsg('Not saved: ' + (e.message || e), true);
  }
  $('bdmSave').disabled = false;
};

/** Keep the time of day that was already on the record; only the day changes. */
function ptStampFrom(existing, yyyymmdd) {
  const [y, mo, d] = String(yyyymmdd).split('-').map(Number);
  const old = ptDtMs(existing);
  const t = old ? new Date(old) : new Date();
  const p = n => String(n).padStart(2, '0');
  return `${p(d || 1)}/${p(mo || 1)}/${y}, ${p(t.getHours())}:${p(t.getMinutes())}`;
}

/* ---- asking for a deletion, and answering it ----
 *
 * Deleting a production row moves the order balance, the cutting cap, the weekly report and a
 * worker's pay at once, so it stays admin-only. What was missing is the other half: somebody who may
 * correct a row but not delete it had no way to ASK. In the old tool they could, and eight requests
 * are sitting in pt_approvals unanswered — the oldest from 4 September.
 *
 * Stored where the old tool stored them, in the same shape, so the eight already waiting are read as
 * they stand and nothing anybody asked for is lost.
 */
let APV = null;                         // null = never read

async function apvLoad(force) {
  if (APV && !force) return APV;
  try { APV = ptList(await ptGet('pt_approvals')); } catch (e) { APV = APV || []; }
  return APV;
}
/** Open requests, newest first — an answered one is deleted, so everything here is waiting. */
const apvOpen = () => (APV || []).filter(r => r && r.id && r.type === 'del_entry');

/**
 * Where a request is STORED, which is not always the id of the row it is about.
 *
 * Of the eight waiting when this was built, one is filed under a key ending "_dup1": the old tool met
 * a second request for a row somebody had already asked about and parked it beside the first. An
 * answer addressed to the row id would clear the wrong one and leave that dup waiting for ever.
 */
const apvKey = r => String((r && (r._key || r.id)) || '');

/**
 * Ask for a Base Data row to be deleted.
 *
 * THE ROW ITSELF TRAVELS WITH THE REQUEST. An admin answering it a week later needs to see what they
 * are agreeing to, and by then the row may have been edited — or the person who asked may have
 * forgotten why. The old tool carried the whole row alongside the request for the same reason, so this keeps it.
 */
async function apvAsk(r, why) {
  if (!ptCanEdit()) return PT_NO_EDIT;
  if (!r || !r.id) return 'That entry is gone.';
  if (ME.admin) return 'You can delete it yourself — there is nobody to ask.';
  await apvLoad();
  if (apvOpen().some(x => x.id === r.id)) return 'Somebody has already asked for this one.';
  const rec = { id: r.id, type: 'del_entry', at: new Date().toISOString(), by: ME.email,
    why: String(why || '').trim(),
    label: `Delete Job Work Register entry — ${r.empName || '?'} / ${r.sku || '?'}`,
    data: Object.assign({}, r) };
  delete rec.data._key;
  try { await ptPut('pt_approvals/' + r.id, rec); }
  catch (e) { return 'Not sent: ' + (e.message || e); }
  /* Filed under the row id, so a second ask for the same row replaces the first rather than
   * doubling it — which is how the old tool ended up with a dup. */
  APV = (APV || []).filter(x => x && x.id !== r.id).concat([Object.assign({ _key: r.id }, rec)]);
  return '';
}

/**
 * Answer one. Approving DELETES the row it is about; refusing only closes the request.
 *
 * The row is re-read at the moment of approval rather than taken from the request's snapshot: a week
 * is long enough for somebody to have corrected it instead, and deleting what the snapshot said
 * would throw away work nobody asked to lose.
 */
async function apvAnswer(key, approve, note) {
  if (!ME.admin) return 'Only an admin can answer a deletion request.';
  await apvLoad();
  const req = apvOpen().find(x => apvKey(x) === key);
  if (!req) return 'That request is no longer waiting.';
  const id = req.id;                       // the row it is about, not where the request is filed
  if (approve) {
    const live = (PT.base || []).find(x => x && x.id === id);
    if (!live) { await apvDrop(key); return 'That entry is already gone. The request has been cleared.'; }
    if (qcTookOf(id) > 0) return `QC has already taken ${nf(qcTookOf(id))} piece(s) of this entry — it cannot be deleted. Correct its figures instead.`;
    try {
      await ptDelete('pt_baseData/' + id);
      // Same as the Delete button: the zippers and ruffle cloth it spent go back to stock with it.
      await ptUnconsumeZippers(id);
      await ptUnconsumeRuffle(id);
    }
    catch (e) { return 'Not deleted: ' + (e.message || e); }
    PT.base = (PT.base || []).filter(x => x && x.id !== id);
  }
  await apvDrop(key);
  renderPbase();
  return '';
}

/** An answered request is removed: the queue is what is still waiting, and nothing else. */
async function apvDrop(key) {
  try { await ptDelete('pt_approvals/' + key); } catch (e) { /* it may already be gone */ }
  APV = (APV || []).filter(x => apvKey(x) !== key);
}

$('bdmAsk').onclick = async () => {
  const r = BD_M; if (!r) return;
  const why = prompt(`Ask for this entry to be deleted?\n\n${nf(ptNum(r.issuePieces))} piece(s) of ${r.sku} `
    + `issued to ${r.empName} on ${r.issueDate}.\n\nSay why, so whoever answers knows what happened.`, '');
  if (why === null) return;                        // Cancel is not a request
  $('bdmAsk').disabled = true;
  const err = await apvAsk(r, why);
  bdModalMsg(err || 'Asked. It is waiting for an admin, and stays in the register until one answers.', !!err);
  $('bdmAsk').disabled = false;
};

$('bdmDelete').onclick = async () => {
  const r = BD_M; if (!r || !ME.admin) return;
  if (qcTookOf(r.id) > 0) return bdModalMsg(`QC has already taken ${nf(qcTookOf(r.id))} piece(s) of this entry — it cannot be deleted. Correct its figures instead.`, true);
  /* Deleting a production record removes pieces from every count built on it — payroll included —
   * so the confirmation says exactly what is going, not "are you sure?". */
  const what = `${nf(ptNum(r.issuePieces))} piece(s) of ${r.sku} issued to ${r.empName}`
    + (r.orderNo ? ` against ${r.orderNo}` : '') + ` on ${r.issueDate}`;
  if (!confirm(`Delete this entry?\n\n${what}\n\nThis cannot be undone, and every figure counted off `
    + 'this row changes with it.')) return;
  $('bdmDelete').disabled = true;
  bdModalMsg('Deleting…');
  try {
    await ptDelete('pt_baseData/' + r.id);
    // Its zipper consumption goes with it, or the stock stays spent on an entry that no longer exists.
    await ptUnconsumeZippers(r.id);
    await ptUnconsumeRuffle(r.id);
    PT.base = (PT.base || []).filter(x => x.id !== r.id);
    bdModalClose();
    renderPbase();
    $('pbMsg').className = 'muted';
    $('pbMsg').textContent = `Deleted — ${what}.`;
  } catch (e) {
    bdModalMsg('Not deleted: ' + (e.message || e), true);
  }
  $('bdmDelete').disabled = false;
};

