/* ================= FINISHED GOODS: PHOTOSHOOT REQUESTS (Ravi, 11 Dec) =================
 * Ravi: photoshoot pieces stay at 0 until somebody asks for them. The photo shoot team (right fgshootreq, "Finished Goods — ask
 * for photoshoot pieces" on the ERP's Access page) asks for pieces from the Photoshoot screen (the Photoshoot tab, or the Photoshoot
 * choice of list on the old page): it lists every SKU that can be shot, the pieces at the shoot now (Allotted), and a Request button on
 * each row (Ravi, 12 Dec: asking happens only there). The request waits beside the SKU on the Stock page, whose line goes to the top
 * of the stock list, and on the Issue tab, where it is counted. Somebody who may enter stock (Can add stock entries, Can edit finished goods, or an admin) opens it and
 * approves it — the pieces are issued to the shoot at once — or rejects it with a reason the asker sees. Receive back returns
 * every piece that went to the shoot; the stock list's Photoshoot column shows the pieces out there until then (In Stock does not
 * count them, they have left the store); back in the store they are shared out again in the usual order (Custom, FBA, Excess).
 *
 * With this switch on, nothing is set aside from stock any more (shootPcs, fg-photoshoot.js; Ravi, 12 Dec: the Photoshoot column
 * is the pieces at the shoot): the automatic allotment, Allot to photoshoot and Issue to photoshoot step aside. The Photoshoot list stays as the cap: a SKU
 * may have at most its cap asked for or at the shoot, and a SKU not on the list cannot be asked for.
 *   pt_fgiSettings/_shootReqs/<id> = { id, sku, pcs, note, by, at, status: pending | approved | rejected,
 *                                      decidedBy, decidedAt, takenBy, issueId, rejectWhy }
 *   Approving writes the shoot ISSUE row (forShoot, shootReq: the request's id). Receive back writes a RECEIVE row
 *   (receivedFrom 'Photo shoot', shootReturnOf: the issue's id) whose id is made from the issue's, so pressing it twice writes once.
 *   Pieces issued to the shoot before this switch came on can be received back the same way.
 *
 * WHEN SOMETHING GOES WRONG:
 *   loud, to the user — a request, a decision or a receive back that cannot be saved (nothing changes); a request above the cap or
 *   for a SKU off the list; approving with too little stock, or when another PC took the pieces first (fg-issue-guard.js); a
 *   request somebody else decided first; pieces already received back.
 *   quiet, with a console line — the switch (storage blocked: off).
 *
 * ON FOR EVERYBODY (Ravi, 14 Dec: "make it on permanent, not the Firebase thing"), live site included, as long as
 * shootHold is on (it is). Two ways back, neither needed to switch it on: one computer's localStorage shootReq = '0',
 * or config/flags.photoshootRequests = false for everybody (read once at sign-in by core/auth.js, kept in shootReqFlag
 * for the NEXT page load): the automatic allotment of 2 per SKU returns. */
const SHR_PATH = 'pt_fgiSettings/_shootReqs';
const SHR_RIGHT = 'fgshootreq';
const SHR_FROM = 'Photo shoot';
const SHR_FLAG_KEY = 'shootReqFlag';
const SHR_SAVE_MS = 30 * 1000;
const SHR_REJECTED_DAYS = 30;   // how long a rejected request stays on the list, so the asker sees why
const SHR_DAY_MS = 24 * 60 * 60 * 1000;
const SHR_LIST_MAX = 200;   // rows the screen draws at once: 1,302 SKUs can be shot, so the search narrows the rest
const SHR_NO_ASK = 'Only the photo shoot team can ask for photoshoot pieces. Ask an admin to tick "Finished Goods — ask for photoshoot pieces" on the Access page.';

function shrOn() {
  if (typeof shootOn !== 'function' || !shootOn()) return false;
  try {
    const own = localStorage.getItem('shootReq'); if (own === '1') return true; if (own === '0') return false;
    const everybody = localStorage.getItem(SHR_FLAG_KEY); if (everybody === '1') return true; if (everybody === '0') return false;
  } catch (e) { console.warn('Photoshoot requests: this browser blocks saved settings, so the switch uses its default (on).'); }
  return true;
}
/** Keep config/flags.photoshootRequests for the next page load: '1' on, '0' off, '' = not set (the default above). */
function shrSaveFlag(state) {
  try { if (state) localStorage.setItem(SHR_FLAG_KEY, state); else localStorage.removeItem(SHR_FLAG_KEY); }
  catch (e) { console.warn('Photoshoot requests: the switch could not be kept for the next page load; the default stays.'); }
}

const shrCanAsk = () => !spIsVendor() && !!(ME.admin || (ME.tabs || []).includes(SHR_RIGHT));
const shrCanDecide = () => fgiCanEntry();

/* ---- the requests and the pieces at the shoot ---- */
const shrAll = () => Object.values((FGI.set || {})._shootReqs || {}).filter(q => q && q.id);
const shrById = id => shrAll().find(q => q.id === id) || null;
const shrSameSku = (a, b) => shpHoldKey(a) === shpHoldKey(b);
/** A SKU's requests still waiting for a decision, oldest first. None with the switch off. */
function shrPendingOf(sku) {
  if (!shrOn()) return [];
  return shrAll().filter(q => q.status === 'pending' && shrSameSku(q.sku, sku)).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
/** The pieces a SKU keeps in its Photoshoot column: what is asked for and not yet decided. */
const shrAskedPcs = sku => shrPendingOf(sku).reduce((n, q) => n + fgiNum(q.pcs), 0);
/** For the stock list's order: a SKU with a request waiting comes first. */
const shrAskedFirst = (a, b) => (shrPendingOf(b.sku).length > 0) - (shrPendingOf(a.sku).length > 0);

/** The shoot issues whose pieces have not come back yet, and how many pieces each SKU has out. The stock list asks for every SKU on
 *  every redraw, so the ledger is read once per copy of it (a reload or a new row makes a new array) and not once per SKU. */
let SHR_OUT = { rows: null, list: [], by: new Map() };
function shrOutNow() {
  const rows = FGI.rows || [];
  if (SHR_OUT.rows === rows) return SHR_OUT;
  const back = new Set(rows.filter(r => r && r.txnType === 'RECEIVE' && r.shootReturnOf).map(r => r.shootReturnOf));
  const list = rows.filter(r => r && r.txnType === 'ISSUE' && r.forShoot === true && !back.has(fgiRowId(r)));
  const by = new Map();
  list.forEach(r => by.set(shpHoldKey(r.sku), (by.get(shpHoldKey(r.sku)) || 0) + fgiNum(r.qty)));
  SHR_OUT = { rows, list, by };
  return SHR_OUT;
}
const shrAtShoot = () => shrOutNow().list;
const shrOutPcs = sku => shrOutNow().by.get(shpHoldKey(sku)) || 0;

/* ---- asking ---- */
/** Why this many pieces of a SKU cannot be asked for, or ''. */
function shrAskWhy(sku, pcs) {
  if (!sku || !fgiMaster(sku).sku) return `${sku || 'That SKU'} is not in the Master Database.`;
  if (!(pcs >= 1)) return `${sku}: ${FGIG_PIECES_WHY}`;
  const cap = shootCap(shpHoldKey(sku), shootListNode(), fgiMaster(sku), Date.now());
  if (cap <= 0) return `${sku} is not on the Photoshoot list, so it cannot be asked for. Ask an admin to add it to the list.`;
  const taken = shrAskedPcs(sku) + shrOutPcs(sku), room = Math.max(0, cap - taken);
  if (pcs <= room) return '';
  return `${sku} may have at most ${nf(cap)} piece(s) for the photo shoot. ${nf(taken)} are already asked for or at the shoot, `
    + `so ${nf(room)} more can be asked for, not ${nf(pcs)}.`;
}

/** Save one request per SKU. asks: [{ sku, pcs }] — a SKU written twice is one request for both counts. '' when saved. */
async function shrAskSave(asks, note) {
  if (!shrCanAsk()) return SHR_NO_ASK;
  const bySku = shrMergeAsks(asks);
  if (!bySku.length) return 'Put in at least one SKU and how many pieces.';
  const refused = bySku.map(a => shrAskWhy(a.sku, a.pcs)).find(Boolean);
  if (refused) return refused;
  const at = new Date().toISOString(), said = String(note || '').trim();
  const recs = bySku.map(a => ({ id: fgiNewId('SHR'), sku: a.sku, pcs: a.pcs, note: said, by: ME.email, at, status: 'pending' }));
  try { await ptPatch(Object.fromEntries(recs.map(q => [SHR_PATH + '/' + q.id, q])), { timeoutMs: SHR_SAVE_MS }); }
  catch (e) { console.warn('Photoshoot request: save failed for ' + bySku.map(a => a.sku).join(', ') + ' —', e); return 'The request could not be saved. Nothing was asked for. Try again.'; }
  shrKeep(recs);
  renderFgi();
  shrSay(`${nf(recs.length)} photoshoot request(s) sent: ${recs.map(q => nf(q.pcs) + ' × ' + q.sku).join(', ')}.`);
  return '';
}
function shrMergeAsks(asks) {
  const by = new Map();
  (asks || []).forEach(a => {
    const sku = obUC(a.sku); if (!sku) return;
    const had = by.get(shpHoldKey(sku)) || { sku, pcs: 0 };
    had.pcs += a.pcs;
    by.set(shpHoldKey(sku), had);
  });
  return [...by.values()];
}
/** Keep saved requests on screen without reading the settings again. */
function shrKeep(recs) {
  const next = Object.assign({}, (FGI.set || {})._shootReqs);
  recs.forEach(q => { next[q.id] = q; });
  FGI.set = Object.assign({}, FGI.set, { _shootReqs: next });
}

/* ---- deciding ---- */
/** Approve: the pieces asked for are issued to the shoot at once. takenBy: who takes them. '' when done. */
async function shrApprove(id, takenBy) {
  if (!shrCanDecide()) return FGI_NO_ENTRY;
  const q = shrById(id);
  if (!q || q.status !== 'pending') return 'This request has already been decided. Refresh the screen to see it.';
  const who = String(takenBy || '').trim();
  if (!who) return 'Say who takes the pieces — an issue with nobody on it cannot be traced.';
  const unread = await fgiStockReread(); if (unread) return unread;
  const short = fgiOutCheck(q.sku, fgiNum(q.pcs), 'ISSUE'); if (short) return short;
  const refused = fgaIssueRefusal([{ sku: q.sku, qty: fgiNum(q.pcs), orders: [], shoot: true }]); if (refused) return refused;
  const rec = shrIssueRow(q, who);
  const next = Object.assign({}, q, { status: 'approved', decidedBy: ME.email, decidedAt: rec.createdAt, takenBy: who, issueId: rec._id });
  const claimed = await shrClaim(q, next); if (claimed) return claimed;
  /* The request is claimed in the database, but this screen keeps it waiting until the issue stands: the issue guard judges the
   * Photoshoot column with these pieces still in it. */
  let lost;
  try { lost = await fgigIssue(rec, fgigRowSaves(rec, () => ptPut('pt_fgiLedger/' + rec._id, rec))); }
  catch (e) { console.warn('Photoshoot request ' + q.id + ': the issue of ' + q.sku + ' could not be saved —', e); lost = 'The pieces could not be issued. Nothing was changed.'; }
  if (lost) return lost + await shrUnclaim(q, next);
  FGI.rows = (FGI.rows || []).concat(rec);
  shrKeep([next]);
  renderFgi();
  shrSay(`${nf(rec.qty)} piece(s) of ${q.sku} issued to ${who} for the photo shoot.`);
  return '';
}
function shrIssueRow(q, who) {
  const d = new Date(), out = fgiOutOrderCheck({ sku: q.sku, qty: q.pcs, type: 'ISSUE', order: '__shoot' });
  return { _id: fgiNewId('ISS'), txnType: 'ISSUE', sku: obUC(q.sku), qty: fgiNum(q.pcs), date: shrLedgerDay(d), reason: q.note || 'Photoshoot request',
    ...out.fields, forShoot: true, shootReq: q.id, issuedFor: who, remarks: '', createdAt: d.toISOString(), createdBy: ME.email };
}
const shrLedgerDay = d => [d.getDate(), d.getMonth() + 1].map(n => String(n).padStart(2, '0')).join('/') + '/' + d.getFullYear();

/** Reject, with the reason the asker will see. '' when done. */
async function shrReject(id, why) {
  if (!shrCanDecide()) return FGI_NO_ENTRY;
  const q = shrById(id);
  if (!q || q.status !== 'pending') return 'This request has already been decided. Refresh the screen to see it.';
  const reason = String(why || '').trim();
  if (!reason) return 'Say why the request is rejected — the person who asked will see it.';
  const next = Object.assign({}, q, { status: 'rejected', decidedBy: ME.email, decidedAt: new Date().toISOString(), rejectWhy: reason });
  const claimed = await shrClaim(q, next); if (claimed) return claimed;
  shrKeep([next]);
  renderFgi();
  shrSay(`The photoshoot request for ${q.sku} was rejected.`);
  return '';
}

/** Change a waiting request only if nobody decided it since this screen read it (two approvers, one request). '' when changed. */
async function shrClaim(q, next) {
  let said;
  try { said = await shrCasFresh(SHR_PATH + '/' + q.id, q, next); }
  catch (e) { console.warn('Photoshoot request ' + q.id + ': the decision could not be saved —', e); return 'The decision could not be saved. Nothing was changed. Try again.'; }
  return said ? 'Somebody else decided this request first. Refresh the screen to see what they did.' : '';
}
/** The check-and-write compares the stored record with the one it is given as text, and the database may hand a record back with its
 *  fields in any order (12 Dec: on the test site every approval said "Somebody else decided this first"). So the record is read
 *  again from the database and that copy is what is given; if it no longer says what this screen holds, somebody else decided first. */
async function shrCasFresh(path, seen, next) {
  const fresh = await ptGetFresh(path);
  if (!fresh || !ptSame(fresh, seen)) return 'changed';
  return ptCas(path, fresh, next);
}
/** Put a claimed request back to waiting after its issue failed. '' when back; else what an admin has to do. */
async function shrUnclaim(q, claimed) {
  try { await ptPatch({ [SHR_PATH + '/' + q.id]: q }, { timeoutMs: SHR_SAVE_MS }); return ' The request still waits.'; }
  catch (e) {
    console.warn('Photoshoot request ' + q.id + ': could not be put back to waiting —', e);
    shrKeep([claimed]);
    return ' The request shows as approved but no pieces went out: ask an admin to check it.';
  }
}

/* ---- receiving back ---- */
/** Every piece of one shoot issue comes back into the store. '' when done. */
async function shrReceiveBack(issueId) {
  if (!shrCanDecide()) return FGI_NO_ENTRY;
  const unread = await fgiStockReread(); if (unread) return unread;
  const issue = shrAtShoot().find(r => fgiRowId(r) === issueId);
  if (!issue) return 'These pieces are already back in the store, or the issue was removed. Refresh the screen to see it.';
  const rec = shrReturnRow(issue);
  try { await ptPut('pt_fgiLedger/' + rec._id, rec); }
  catch (e) { console.warn('Photoshoot: receiving back ' + issueId + ' failed —', e); return 'The pieces could not be received back. Nothing was changed. Try again.'; }
  FGI.rows = (FGI.rows || []).concat(rec);
  renderFgi();
  shrSay(`${nf(rec.qty)} piece(s) of ${rec.sku} are back in the store from the photo shoot.`);
  return '';
}
function shrReturnRow(issue) {
  const d = new Date();
  return { _id: 'RCP-' + fgiRowId(issue), txnType: 'RECEIVE', sku: obUC(issue.sku), qty: fgiNum(issue.qty), date: shrLedgerDay(d),
    receivedFrom: SHR_FROM, shootReturnOf: fgiRowId(issue), remarks: 'Back from the photo shoot', createdAt: d.toISOString(), createdBy: ME.email };
}

/* ---- boxes ---- */
const shrSay = (text, bad) => { $('fgMsg').className = bad ? 'err' : 'muted'; $('fgMsg').textContent = text; };
const shrWho = email => String(email || '').split('@')[0];
const shrWhen = at => String(at || '').slice(0, 16).replace('T', ' ');

/** The Photoshoot request box: one SKU (from its article panel), or several pasted as "SKU, pieces" lines (from the toolbar). */
function shrOpenAsk(sku) {
  if (!shrCanAsk()) return shrSay(SHR_NO_ASK, true);
  const one = obUC(sku);
  ptOpenDialog({
    title: 'Photoshoot request',
    note: 'Ask for pieces for the photo shoot. Store staff approve and hand them out; you see here if they say no, and why. '
      + 'A SKU may have at most its Photoshoot list cap asked for or at the shoot.',
    fields: [{ key: 'sku', label: 'SKU', value: one, readonly: true }, { key: 'pcs', label: 'Pieces', type: 'number', min: 1, step: 1, value: '1' },
      { key: 'note', label: 'Which shoot (optional)', span: true }],
    saveLabel: 'Send the request',
    onSave: v => shrAskSave([{ sku: one, pcs: fgigPieces(v.pcs) }], v.note),
  });
}

/** The approver's box for one waiting request: Approve hands the pieces out, Reject needs a reason. */
function shrOpenDecide(id) {
  const q = shrById(id);
  if (!q || q.status !== 'pending') return shrSay('This request has already been decided. Refresh the screen to see it.', true);
  if (!shrCanDecide()) return shrSay(FGI_NO_ENTRY, true);
  const cap = shootCap(shpHoldKey(q.sku), shootListNode(), fgiMaster(q.sku), Date.now());
  ptOpenDialog({
    title: 'Photoshoot request · ' + q.sku,
    note: `${shrWho(q.by)} asked for ${nf(q.pcs)} piece(s) on ${shrWhen(q.at)}${q.note ? ' for ' + q.note : ''}. `
      + `In stock now ${nf(Math.max(0, fgiOf(q.sku).current))} · at the shoot already ${nf(shrOutPcs(q.sku))} · photoshoot cap ${nf(cap)}. `
      + 'Approve issues the pieces to the shoot at once. To reject, write why — the person who asked will see it.',
    fields: [{ key: 'who', label: 'Taken by', value: shrWho(q.by) }, { key: 'why', label: 'Reason, only if you reject', span: true }],
    saveLabel: `Approve and hand out ${nf(q.pcs)}`,
    onSave: v => shrApprove(q.id, v.who),
    alt: { label: 'Reject', run: v => shrReject(q.id, v.why) },
  });
}

/** Ask before receiving pieces back: it is stock, so the count is shown first. */
function shrOpenBack(issueId) {
  const issue = shrAtShoot().find(r => fgiRowId(r) === issueId);
  if (!issue) return shrSay('These pieces are already back in the store. Refresh the screen to see it.', true);
  if (!shrCanDecide()) return shrSay(FGI_NO_ENTRY, true);
  ptOpenDialog({
    title: 'Receive back from the photo shoot',
    note: `${nf(fgiNum(issue.qty))} piece(s) of ${obUC(issue.sku)} went to ${issue.issuedFor || 'the shoot'} on ${shrWhen(issue.createdAt)}. `
      + 'All of them come back into the store, and are shared out again: Custom first, then FBA, then Excess.',
    saveLabel: `Receive back ${nf(fgiNum(issue.qty))}`,
    onSave: () => shrReceiveBack(issueId),
  });
}

/* ---- on the screen ---- */
/** A SKU whose last pieces are all at the shoot has none in the store, and still belongs in the list. */
const shrOutAlone = sku => shrOn() && shrOutPcs(sku) > 0;

/** The mark beside a SKU with a request waiting: approvers open it, everybody else reads it. '' when nothing waits. */
function shrSkuTag(sku) {
  const waiting = shrPendingOf(sku), dTag = typeof shdTagHtml === 'function' ? shdTagHtml(sku) : '';
  if (!waiting.length) return dTag;
  const pcs = waiting.reduce((n, q) => n + fgiNum(q.pcs), 0), text = `Photoshoot: ${nf(pcs)} asked`;
  const title = waiting.map(q => `${nf(q.pcs)} by ${shrWho(q.by)}${q.note ? ' for ' + q.note : ''}`).join(' · ');
  return (shrCanDecide()
    ? ` <button type="button" class="pill pill-low" data-shropen="${esc(waiting[0].id)}" title="${esc(title)} — open it">${text}</button>`
    : ` <span class="pill pill-low" title="${esc(title)}">${text}</span>`) + dTag;
}

/** The article panel's Photoshoot part: what waits and what is at the shoot, with Open and Receive back for those who decide. '' with the switch off. */
function shrPanelHtml(sku) {
  if (!shrOn()) return '';
  const waiting = shrPendingOf(sku).map(q => `<div>${nf(q.pcs)} asked by ${esc(shrWho(q.by))}${q.note ? ' for ' + esc(q.note) : ''} `
    + (shrCanDecide() ? `<button type="button" class="ghost" data-shropen="${esc(q.id)}">Open</button>` : '<span class="muted">waiting</span>') + '</div>');
  const out = shrAtShoot().filter(r => shrSameSku(r.sku, sku)).map(r => `<div>${nf(fgiNum(r.qty))} at the shoot with ${esc(r.issuedFor || '')} `
    + (shrCanDecide() ? `<button type="button" class="ghost" data-shrback="${esc(fgiRowId(r))}">Receive back</button>` : '') + '</div>');
  return `<h4>Photoshoot</h4>${waiting.concat(out).join('') || '<div class="muted">Nothing asked for or at the shoot.</div>'}`;
}

/** The Photoshoot screen (12 Dec, Ravi): every SKU that can be shot, the pieces at the shoot now
 *  (Allotted) and what the photo shoot team has asked for. Asked and at-the-shoot SKUs come first, then the rest by SKU. One row
 *  per SKU, so the list, the search and Export all read the same rows. */
function shrListRows() {
  const node = shootListNode(), now = Date.now(), cutoff = now - SHR_REJECTED_DAYS * SHR_DAY_MS;
  const rejections = new Map();
  shrAll().filter(q => q.status === 'rejected' && Date.parse(q.decidedAt) >= cutoff)
    .sort((a, b) => String(a.decidedAt).localeCompare(String(b.decidedAt))).forEach(q => rejections.set(shpHoldKey(q.sku), q));
  /* The SKUs on the Photoshoot list, and any SKU the sales team has asked for that is not on it (Ravi, 14 Dec: fg-shoot-demand.js). */
  const listed = [...mdbIndex().values()].filter(m => shootCap(shpHoldKey(m.sku), node, m, now) > 0), seen = new Set(listed.map(m => shpHoldKey(m.sku)));
  const extra = []; shdOpen().forEach(q => { const k = shpHoldKey(q.sku); if (!seen.has(k)) { seen.add(k); const m = fgiMaster(q.sku); if (m && m.sku) extra.push(m); } });
  const rows = listed.concat(extra).map(m => {
    const refused = rejections.get(shpHoldKey(m.sku));
    return Object.assign({ sku: m.sku, master: m, allotted: shrOutPcs(m.sku), asked: shrAskedPcs(m.sku), onList: !extra.includes(m),
      stock: Math.max(0, fgiOf(m.sku).current),
      why: refused ? `${refused.rejectWhy || ''} — ${shrWho(refused.decidedBy)}` : '' }, shdFields(shdOpenOf(m.sku), fgiOf(m.sku).current));
  });
  const busy = r => (r.dem > 0 || r.allotted > 0 || r.asked > 0 || r.why !== '') ? 0 : 1;
  return rows.sort((a, b) => busy(a) - busy(b) || (a.needBy || '9').localeCompare(b.needBy || '9') || String(a.sku).localeCompare(String(b.sku)));
}
const shrArticleText = r => [fgtItemName(r.master), fgtItemWhat(r.master)].join(' ');
/** What the Status cell says: waiting pieces, else the latest rejection and its reason, else nothing. */
const shrStatusOf = r => (r.asked > 0 ? { text: `${nf(r.asked)} asked · waiting`, pill: 'pill-out' } : (r.why ? { text: 'rejected', pill: '' } : null));
/** The rows the search box leaves in: it looks at the SKU and the article's name, brand, colour and size. */
const shrSought = rows => {
  const text = ($('fgQ').value || '').trim().toLowerCase();
  const words = r => [r.sku, r.master.subtype, r.master.articleType, r.master.brand, r.master.color, r.master.size].join(' ').toLowerCase();
  return rows.filter(r => !text || words(r).includes(text));
};

function shrRender() {
  const all = shrListRows(), scope = shdScope(), found = shdScoped(shrSought(all), scope), rows = found.slice(0, SHR_LIST_MAX), ask = shrCanAsk();
  const status = r => {
    const st = shrStatusOf(r);
    if (!st) return '';
    return `<span class="pill ${st.pill}">${esc(st.text)}</span>` + (st.pill ? '' : `<div class="muted" style="font-size:11px;white-space:normal">${esc(r.why)}</div>`);
  };
  const tick = shdCanSend();
  const line = r => '<tr>' + (tick ? `<td>${r.send > 0 ? `<input type="checkbox" data-shdpick="${esc(r.sku)}"${SHD_PICK.has(shdKey(r.sku)) ? ' checked' : ''} aria-label="Send ${esc(r.sku)} to production">` : ''}</td>` : '')
    + `<td class="frz" style="font-family:ui-monospace,monospace;text-align:left">${esc(obUC(r.sku))}</td>` + ptImgCell(r.sku)
    + `<td style="text-align:left">${fgtItemName(r.master)}<span class="muted"> ${fgtItemWhat(r.master)}</span></td>`
    + `<td>${shdCellHtml(r)}</td><td class="num">${nf(r.stock)}</td><td class="num">${nf(r.allotted)}</td>`
    + `<td>${r.state ? `<span class="pill ${r.state === 'ready' ? '' : 'pill-low'}">${esc(shdStateText(r))}</span> ` : ''}${status(r)}</td>`
    + `<td>${ask && r.onList ? `<button class="ghost" data-shrask="${esc(r.sku)}" style="padding:2px 9px;font-size:12px">Request</button>` : ''}</td></tr>`;
  const num = new Set([3, 4, 5]), sendable = rows.filter(r => r.send > 0);
  const head = '<thead><tr>' + (tick ? `<th title="Tick all the SKUs that need making">${sendable.length ? `<input type="checkbox" data-shdpickall="1"${sendable.every(r => SHD_PICK.has(shdKey(r.sku))) ? ' checked' : ''} aria-label="Tick all">` : ''}</th>` : '') + ['SKU', 'Image', 'Article', 'Demand', 'In store', 'Allotted', 'Status', ''].map((h, i) => `<th${i === 0 ? ' class="frz"' : (num.has(i) ? ' class="num"' : '')}>${h}</th>`).join('') + '</tr></thead>';
  const none = scope === 'demand' && !all.some(r => r.dem > 0) ? 'No demand yet. Sales adds one with Add demand; choose "All SKUs on the list" to see every SKU that can be shot.'
    : (all.length ? (scope === 'all' ? 'No SKU on the Photoshoot list matches the search.' : 'Nothing here matches. Choose "All SKUs on the list" for the rest.') : 'No SKU is on the Photoshoot list.');
  $('fgTable').innerHTML = head + '<tbody>' + (rows.map(line).join('') || `<tr><td colspan="9" class="muted" style="padding:16px">${none}</td></tr>`) + '</tbody>';
  FGI.shown = rows;
  const atShoot = all.reduce((n, r) => n + r.allotted, 0), waiting = shrAll().filter(q => q.status === 'pending').length;
  const dSkus = all.filter(r => r.dem > 0), toMake = all.reduce((n, r) => n + r.make, 0);
  shdSyncSend();
  shrSay(`${nf(dSkus.length)} SKU(s) with demand · ${nf(toMake)} piece(s) to make · ${nf(atShoot)} piece(s) at the shoot · ${nf(waiting)} request(s) waiting · ${nf(all.length)} SKU(s) can be shot`
    + (found.length > rows.length ? ` · showing the first ${nf(rows.length)} of ${nf(found.length)}: search to find the others` : ''));
  ptImgFill(rows.map(r => r.sku), false, ptImgPatch);
}

/** Export: every SKU the search leaves in (not only the rows drawn), the same words as on screen. */
function shrExport() {
  const rows = shdScoped(shrSought(shrListRows()), shdScope()); if (!rows.length) return;
  ptDownload('photoshoot-list', [['SKU', 'Article', 'Demand pcs', 'Needed by', 'Asked by', 'Why', 'In store', 'To make', 'Allotted', 'Asked, waiting', 'Rejected because']]
    .concat(rows.map(r => [r.sku, `${r.master.subtype || r.master.articleType || ''} ${[r.master.brand, r.master.color, r.master.size].filter(Boolean).join(' · ')}`.trim(),
      r.dem, shdDmy(r.needBy), r.demands.map(q => shrWho(q.by)).join(' / '), r.demands.map(q => q.why || '').filter(Boolean).join(' / '), r.stock, r.make,
      r.allotted, r.asked, r.why])).map(line => line.map(csvCell).join(',')));
}

/** The Issue tab's list for the people who decide (Ravi, 12 Dec): the requests waiting and the pieces at the shoot, with Open and
 *  Receive back. Hidden when there is nothing, on other tabs, and for the photo shoot team, who only ask. */
function shrIssueStripHtml() {
  if (!shrCanDecide()) return '';
  const waiting = shrAll().filter(q => q.status === 'pending').sort((a, b) => String(a.at).localeCompare(String(b.at)))
    .map(q => `<div>${nf(fgiNum(q.pcs))} × <b>${esc(obUC(q.sku))}</b> asked by ${esc(shrWho(q.by))}${q.note ? ' for ' + esc(q.note) : ''} `
      + `<button type="button" class="ghost" data-shropen="${esc(q.id)}">Open</button></div>`);
  const out = shrAtShoot().map(r => `<div>${nf(fgiNum(r.qty))} × <b>${esc(obUC(r.sku))}</b> at the shoot with ${esc(r.issuedFor || '')} `
    + `<button type="button" class="ghost" data-shrback="${esc(fgiRowId(r))}">Receive back</button></div>`);
  if (!waiting.length && !out.length) return '';
  const part = (title, lines) => (lines.length ? `<h4>${title}</h4>${lines.join('')}` : '');
  return part('Photoshoot requests waiting', waiting) + part('Pieces at the shoot', out);
}
function shrDrawIssueStrip(on) {
  const box = $('shrIssueStrip'); if (!box) return;
  const here = on && typeof fgtShown === 'function' && fgtShown() && FGTAB.tab === 'issue';
  const html = here ? shrIssueStripHtml() : '';
  box.innerHTML = html;
  box.classList.toggle('hide', !html);
}

/** On every redraw: the buttons, the list choice and the count follow the switch and the rights. */
function shrSync() {
  const on = shrOn();
  const opt = $('shrOpt');
  if (opt) { opt.hidden = !on; opt.disabled = !on; }
  if (!on && $('fgView').value === 'shoot') $('fgView').value = 'stock';
  ['fgShootAllot', 'fgShootIssue'].forEach(id => { if ($(id)) $(id).classList.toggle('hide', on); });
  /* Add demand and its scope choice belong to the Photoshoot screen only (Ravi, 14 Dec). */
  const here = on && $('fgView').value === 'shoot';
  if ($('shdAdd')) $('shdAdd').classList.toggle('hide', !(here && shdCanAdd()));
  if ($('shdScope')) $('shdScope').classList.toggle('hide', !here);
  if ($('shdSend')) $('shdSend').classList.toggle('hide', !(here && shdCanSend()));
  const n = on && shrCanDecide() ? shrAll().filter(q => q.status === 'pending').length + shdOpen().length : 0;
  if ($('shrBadge')) { $('shrBadge').textContent = n ? String(n) : ''; $('shrBadge').classList.toggle('hide', !n); }
  shrDrawIssueStrip(on);
}

/** A press on a request, a Receive back or a Request button, on the Photoshoot screen, the Issue tab's list or the article panel. */
function shrClick(e) {
  const hit = attr => { const b = e.target && e.target.closest ? e.target.closest(`[${attr}]`) : null; return b ? b.getAttribute(attr) : null; };
  const open = hit('data-shropen'); if (open) return shrOpenDecide(open);
  const back = hit('data-shrback'); if (back) return shrOpenBack(back);
  const ask = hit('data-shrask'); if (ask) return shrOpenAsk(ask);
  const pk = e.target && e.target.closest ? e.target.closest('[data-shdpick]') : null;
  if (pk) { const k = shdKey(pk.getAttribute('data-shdpick')); if (pk.checked) SHD_PICK.add(k); else SHD_PICK.delete(k); return shdSyncSend(); }
  if (hit('data-shdpickall')) {
    const on = !!e.target.checked, rowsNow = shdScoped(shrSought(shrListRows()), shdScope()).filter(r => r.send > 0);
    rowsNow.forEach(r => (on ? SHD_PICK.add(shdKey(r.sku)) : SHD_PICK.delete(shdKey(r.sku)))); return renderFgi();
  }
  const hand = hit('data-shdhand'); if (hand) return shdOpenHand(hand);
  const dc = hit('data-shdclose'); if (dc) { const b = e.target.closest('[data-shdclose]'); return shdClose(dc, b.getAttribute('data-shdhow') === 'done' ? 'done' : 'cancelled'); }
}

if ($('shdAdd')) $('shdAdd').onclick = shdOpenAdd;
if ($('shdSend')) $('shdSend').onclick = shdSend;
if ($('shdScope')) $('shdScope').onchange = () => renderFgi();
['fgTable', 'fgtPanel', 'shrIssueStrip'].forEach(id => { if ($(id) && $(id).addEventListener) $(id).addEventListener('click', shrClick); });
