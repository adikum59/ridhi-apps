/* ================= PHOTOSHOOT PIECES (Ravi, 3 Dec) =================
 * The Photoshoot column of the Finished Goods stock list: pieces of a SKU kept for the photo shoot. Two things decide it.
 *   The cap      the most a SKU may keep for the shoot. The sheet's caps are fixed in the code (fg-photoshoot-list.js); an admin list
 *                saved in the database replaces them. pt_fgiSettings/_photoshoot = { at, by, skus: { SKU key: pieces } } is
 *                loaded from the shoot sheet by an admin (Photoshoot list button). A SKU added to the Master Database in a shoot
 *                size, or a Dish Cloth, Kitchen Towel, Border Napkin or lampshade, has SHOOT_NEW_PCS for SHOOT_NEW_DAYS days
 *                from the day it was added (addedAt), then SHOOT_PCS. Not on the list and not new: no cap, so nothing to allot.
 *   The allotment every SKU with a cap is allotted its cap by itself (auto allot, Ravi 3 Dec): it is a target, so stock accepted
 *                later fills Photoshoot first up to it (the stock list shares stock in that order, fg-store-alloc.js), then Custom,
 *                FBA, Excess. Staff can change one with the Allot to photoshoot button, never above the cap:
 *                pt_fgiSettings/_photoshootAllot/<SKU key> = { pcs, at, by } — pcs 0 keeps a SKU out of the shoot; no record = auto.
 *   Used up      stock issued with "Photo shoot" (Issue → For which order) is marked forShoot and comes off the allotment,
 *                counted from the day the allotment began: staff's allotment day, else the day the list was loaded or the SKU added.
 *
 *   Issuing    the Issue to photoshoot button on the Issue tab: SKU, pieces (no more than are kept), taken by, purpose.
 *   Requests   with switch shootReq on (fg-shoot-requests.js, Ravi 11 Dec) none of the above: a SKU keeps only the pieces asked for
 *              and not yet decided, and approving a request is the issue. The list above stays as the cap.
 *
 * WHEN SOMETHING GOES WRONG:
 *   loud, to the user — a list, an allotment or an issue that cannot be saved (nothing changes); an allotment above the cap, or for a SKU
 *   with no cap (refused, with the cap); a shoot issue of more pieces than are kept (refused); an issue whose list or allotments cannot
 *   be read again just before it is saved (refused: another admin may have reserved the pieces since this screen was opened); an issue
 *   that another PC took the same pieces for first (its row is taken away again, fg-issue-guard.js); pieces typed that are not a whole number.
 *   quiet, with a console line — the switch (storage blocked: uses its default). Nothing read gives 0 pieces, so the stock list
 *   falls back to today's figures.
 *
 * BEHIND SWITCH shootHold, which needs storeAlloc on. ON for everybody, live site included (Ravi, 5 Dec; it was on the test website only).
 * localStorage shootHold = '1' turns it on for one computer, '0' off. The way back is that same '0'. */
const SHOOT_PATH = 'pt_fgiSettings/_photoshoot';
const SHOOT_ALLOT_PATH = 'pt_fgiSettings/_photoshootAllot';
const SHOOT_PCS = 2;          // pieces a shoot SKU keeps
const SHOOT_NEW_PCS = 4;      // pieces a new product keeps for its first months
const SHOOT_NEW_DAYS = 90;    // "3 months" for a new product
const SHOOT_SAVE_MS = 30 * 1000;
const SHOOT_DAY_MS = 24 * 60 * 60 * 1000;
/* Products that are shot in every size. */
const SHOOT_ANY_SIZE = /dish ?cloth|kitchen towel|border napkin|lamp ?shade/i;
/* The shoot sizes of the other products (the Product Shoot Sizes sheet), each size written smaller side first. */
const SHOOT_SIZES = [
  [/table ?cloth/i, ['60x90', '70x108', '90 round']],
  [/pillow|sham/i, ['12x20', '14x36', '20x20', '20x54']],
  [/runner/i, ['16x90']],
  [/napkin/i, ['18x18']],
  [/place ?mat/i, ['15 round']],
  [/tree skirt/i, ['60 round']],
];

function shootOn() {
  if (!fgaOn()) return false;
  try { const v = localStorage.getItem('shootHold'); if (v === '1') return true; if (v === '0') return false; }
  catch (e) { console.warn('Photoshoot pieces: this browser blocks saved settings, so the switch uses its default.'); }
  return true;   // on for everybody, live site included (Ravi, 5 Dec); a computer's own '0' above is the way back
}

/** "60X90", "90 inch Round" and "20x12" all written the way the table above has them: smaller side first. */
function shootSizeOf(size) {
  const t = String(size || '').toLowerCase().replace(/inch(es)?|["”]/g, '').replace(/\s+/g, ' ').trim();
  const sides = t.match(/^(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)$/);
  if (sides) return [Number(sides[1]), Number(sides[2])].sort((a, b) => a - b).join('x');
  const round = t.match(/^(\d+)\s*round$/) || t.match(/^round\s*(\d+)$/);
  return round ? round[1] + ' round' : t;
}

/** Is a Master Database row a product that is shot? master: { articleType, subtype, size }. */
function shootProductOf(master) {
  const m = master || {}, type = [m.articleType, m.subtype].filter(Boolean).join(' ');
  if (SHOOT_ANY_SIZE.test(type)) return true;
  const size = shootSizeOf(m.size), hit = SHOOT_SIZES.find(([word]) => word.test(type));
  return !!hit && hit[1].includes(size);
}

/** The list in force: the one an admin saved with the Photoshoot list button, else the caps fixed in the code (fg-photoshoot-list.js). */
function shootListNode() {
  const saved = (FGI.set || {})._photoshoot;
  return Object.keys((saved || {}).skus || {}).length ? saved : { at: '', skus: SHOOT_FIXED_SKUS };
}

/** The most a SKU may keep for the shoot at this moment. node: the saved list; master: its Master Database row. */
function shootCap(key, node, master, now) {
  const m = master || {}, added = Date.parse(m.addedAt), product = shootProductOf(m);
  if (product && added > 0 && now - added < SHOOT_NEW_DAYS * SHOOT_DAY_MS) return SHOOT_NEW_PCS;
  const listed = Number(((node || {}).skus || {})[key]) || 0;
  if (listed > 0) return listed;
  /* A new product past its first months is still a shoot product: it has the usual cap. */
  return product && added > 0 ? SHOOT_PCS : 0;
}

/** Pieces issued for the shoot since a moment. rows: the ledger. */
function shootUsed(key, rows, since) {
  return (rows || []).reduce((n, r) => n + (r && r.txnType === 'ISSUE' && r.forShoot === true && shpHoldKey(r.sku) === key
    && !(Date.parse(r.createdAt) < since) ? fgiNum(r.qty) : 0), 0);
}

/** The day an automatic allotment began: the day the list was loaded with the SKU on it, or the day a shoot product was added. */
function shootAutoSince(key, node, master) {
  const onList = Number(((node || {}).skus || {})[key]) > 0, m = master || {};
  return Math.max(onList ? Date.parse((node || {}).at) || 0 : 0, shootProductOf(m) ? Date.parse(m.addedAt) || 0 : 0);
}

/** The pieces a SKU keeps for the shoot: its cap, or what staff set instead (never above the cap), less what was issued for the
 *  shoot since the allotment began. 0 with the switch off. */
function shootPcs(sku) {
  if (!shootOn()) return 0;
  if (typeof shrOn === 'function' && shrOn()) return 0;   // with requests on (fg-shoot-requests.js) nothing is set aside: the Photoshoot column shows the pieces out at the shoot
  const key = shpHoldKey(sku), node = shootListNode(), master = fgiMaster(sku);
  const cap = shootCap(key, node, master, Date.now()), allot = ((FGI.set || {})._photoshootAllot || {})[key];
  const target = allot ? Math.min(fgiNum(allot.pcs), cap) : cap;
  const since = allot ? Date.parse(allot.at) || 0 : shootAutoSince(key, node, master);
  return Math.max(0, target - shootUsed(key, FGI.rows, since));
}

/** Why this many pieces cannot be allotted to a SKU, or ''. cap: shootCap. A blank want (null) is the way back to auto. */
function shootAllotWhy(sku, want, cap) {
  if (want === null) return '';
  if (!(want >= 0) || want !== Math.floor(want)) return 'Put in a whole number of pieces, 0 or more.';
  if (cap <= 0) return `${obUC(sku)} is not on the Photoshoot list, so no pieces can be allotted. Ask an admin to add it to the list.`;
  if (want > cap) return `${obUC(sku)} can have at most ${nf(cap)} piece(s) for the photo shoot, not ${nf(want)}.`;
  return '';
}

/** The list and the allotments as the database holds them now, read before an issue is judged: another admin may have reserved
 *  pieces since this screen was opened. Nothing is read with the switch off. Throws when unreadable: stock saves fail loudly. */
async function shootReread() {
  if (!shootOn()) return;
  const [list, allot] = await Promise.all([ptGetFresh(SHOOT_PATH), ptGetFresh(SHOOT_ALLOT_PATH)]);
  FGI.set = Object.assign({}, FGI.set, { _photoshoot: list || undefined, _photoshootAllot: allot || {} });
}

/** Why a shoot issue of this many pieces cannot be made, or ''. current: the SKU's stock. */
function shootIssueWhy(sku, qty, kept) {
  if (qty <= kept) return '';
  return `${obUC(sku)} keeps ${nf(kept)} piece(s) for the photo shoot, not ${nf(qty)}. Issue fewer, or allot more (up to its cap).`;
}

/* ---- the list: a paste from the sheet ---- */
/** "SKU[tab or comma]pieces" lines → { skus: { KEY: pieces }, bad: [lines it could not read] }. Pieces left out = SHOOT_PCS. */
function shootParse(text) {
  const skus = {}, bad = [];
  String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).forEach(line => {
    const [code, count] = line.split(/[\t,;]+/).map(s => s.trim());
    const pcs = count === undefined || count === '' ? SHOOT_PCS : parseInt(String(count).replace(/units?/i, ''), 10);
    if (!code || /^sku$/i.test(code)) return;
    if (!(pcs >= 0) || /\s/.test(code)) { bad.push(line); return; }
    skus[shpHoldKey(code)] = pcs;
  });
  return { skus, bad };
}

function shootListText() {
  const skus = shootListNode().skus;
  return Object.keys(skus).sort().map(k => k + '\t' + skus[k]).join('\n');
}

/** The Photoshoot list button: an admin pastes the SKU and pieces columns of the sheet; it replaces the list. */
function shootOpenList() {
  if (!ME.admin) { $('fgMsg').className = 'err'; $('fgMsg').textContent = 'Only an admin can change the Photoshoot list.'; return; }
  const node = shootListNode(), count = Object.keys(node.skus || {}).length;
  ptOpenDialog({
    title: 'Photoshoot list',
    note: `${nf(count)} SKU(s) on the list now${node.at ? ' (saved ' + String(node.at).slice(0, 10) + ')' : ''}. Paste one SKU per line, with its pieces after a tab `
      + '(copy the SKU and Inv For PhotoShoot columns from the sheet). Saving replaces the whole list; pieces left out are ' + SHOOT_PCS + '.',
    wide: true,
    html: `<textarea id="shootText" rows="14" style="width:100%;font-family:ui-monospace,monospace" placeholder="RCNE508\t2">${esc(shootListText())}</textarea>`,
    saveLabel: 'Replace the list',
    onSave: async () => {
      const got = shootParse($('shootText').value);
      if (got.bad.length) return `Could not read ${nf(got.bad.length)} line(s), the first is "${got.bad[0]}". A line is a SKU, a tab and the pieces.`;
      if (!Object.keys(got.skus).length) return 'The list is empty. Paste the SKUs first.';
      const next = { at: new Date().toISOString(), by: ME.email, skus: got.skus };
      try { await ptPatch({ [SHOOT_PATH]: next }, { timeoutMs: SHOOT_SAVE_MS }); }
      catch (e) { console.warn('Photoshoot list: save failed —', e); return 'The list could not be saved. Nothing was changed. Try again.'; }
      FGI.set = Object.assign({}, FGI.set, { _photoshoot: next });
      renderFgi();
      return '';
    },
  });
}

/* ---- allotting ---- */
/** The Allot to photoshoot button: staff change how many pieces of a SKU are kept, up to its cap. 0 keeps it out of the shoot;
 *  blank puts it back to automatic (its cap). */
function shootOpenAllot() {
  if (!fgiCanEntry()) { $('fgMsg').className = 'err'; $('fgMsg').textContent = 'Only store staff can allot pieces to the photoshoot.'; return; }
  const onList = Object.keys(shootListNode().skus);
  ptOpenDialog({
    title: 'Allot to photoshoot',
    note: 'Every SKU on the Photoshoot list is allotted its cap by itself; stock that comes in fills it first, then Custom, FBA and Excess. '
      + 'Use this to keep fewer: at most its cap (a new product ' + SHOOT_NEW_PCS + ' for its first ' + SHOOT_NEW_DAYS + ' days). '
      + 'Put 0 to keep a SKU out of the shoot, or leave pieces blank to go back to the cap.',
    fields: [
      { key: 'sku', label: 'SKU', list: onList, span: true },
      { key: 'pcs', label: 'Pieces to keep (blank = its cap)', type: 'number', min: 0, step: 1, value: '' },
    ],
    saveLabel: 'Save',
    onSave: async v => {
      const sku = obUC(v.sku), key = shpHoldKey(sku), want = String(v.pcs).trim() === '' ? null : Number(v.pcs);
      if (!sku || !fgiMaster(sku).sku) return `${sku || 'That SKU'} is not in the Master Database.`;
      const why = shootAllotWhy(sku, want, shootCap(key, shootListNode(), fgiMaster(sku), Date.now()));
      if (why) return why;
      const rec = want === null ? null : { pcs: want, at: new Date().toISOString(), by: ME.email };
      try { await ptPatch({ [SHOOT_ALLOT_PATH + '/' + key]: rec }, { timeoutMs: SHOOT_SAVE_MS }); }
      catch (e) { console.warn('Photoshoot allotment: save failed for ' + sku + ' —', e); return 'The allotment could not be saved. Nothing was changed. Try again.'; }
      const next = Object.assign({}, (FGI.set || {})._photoshootAllot);
      if (rec) next[key] = rec; else delete next[key];
      FGI.set = Object.assign({}, FGI.set, { _photoshootAllot: next });
      renderFgi();
      return '';
    },
  });
}
/* ---- issuing to the photoshoot ---- */
/** The Issue to photoshoot button (Issue tab): one SKU, how many pieces, who took them and what for. Its own box, not a choice
 *  inside Stock entry (Ravi, 3 Dec). It writes the same ISSUE row as any issue, marked forShoot, so the pieces come off Photoshoot. */
function shootOpenIssue() {
  if (!fgiCanEntry()) { $('fgMsg').className = 'err'; $('fgMsg').textContent = FGI_NO_ENTRY; return; }
  ptOpenDialog({
    title: 'Issue to photoshoot',
    note: 'Pieces kept for the photo shoot go to the person who takes them. Only SKUs with pieces left in the Photoshoot column can be issued.',
    fields: [
      { key: 'sku', label: 'SKU', list: Object.keys(shootListNode().skus).filter(k => shootPcs(k) > 0), span: true },
      { key: 'pcs', label: 'Pieces', type: 'number', min: 1, step: 1, value: '1' },
      { key: 'who', label: 'Taken by', placeholder: 'name of the person' },
      { key: 'why', label: 'Shoot / purpose', placeholder: 'which shoot, or why', span: true },
    ],
    saveLabel: 'Issue them',
    onSave: shootIssueSave,
  });
}

/** '' when issued, else why not (nothing saved). v: { sku, pcs, who, why } from the box. */
async function shootIssueSave(v) {
  if (!fgiCanEntry()) return FGI_NO_ENTRY;
  const sku = obUC(v.sku), qty = fgigPieces(v.pcs), who = String(v.who || '').trim(), why = String(v.why || '').trim();
  if (!sku || !fgiMaster(sku).sku) return `${sku || 'That SKU'} is not in the Master Database.`;
  if (!(qty >= 1)) return FGIG_PIECES_WHY;
  if (!who) return 'Say who takes the pieces — an issue with nobody on it cannot be traced.';
  if (!why) return 'Say which shoot or why the pieces are taken.';
  const unread = await fgiStockReread(); if (unread) return unread;
  const kept = shootIssueWhy(sku, qty, shootPcs(sku)); if (kept) return kept;
  const short = fgiOutCheck(sku, qty, 'ISSUE'); if (short) return short;
  const out = fgiOutOrderCheck({ sku, qty, type: 'ISSUE', order: '__shoot' });
  const refused = fgaIssueRefusal([{ sku, qty, orders: out.fields.orders, shoot: true }]); if (refused) return refused;
  const d = new Date(), p2 = x => String(x).padStart(2, '0');
  const rec = { _id: fgiNewId('ISS'), txnType: 'ISSUE', sku, qty, date: p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + d.getFullYear(),
    reason: why, ...out.fields, issuedFor: who, remarks: '', createdAt: d.toISOString(), createdBy: ME.email };
  try {
    const lost = await fgigIssue(rec, fgigRowSaves(rec, () => ptPut('pt_fgiLedger/' + rec._id, rec)));
    if (lost) return lost;
  } catch (e) { console.warn('Photoshoot issue: save failed for ' + sku + ' —', e); return 'The issue could not be saved. Nothing was changed. Try again.'; }
  FGI.rows = (FGI.rows || []).concat(rec);
  renderFgi();
  $('fgMsg').className = 'muted';
  $('fgMsg').textContent = `${nf(qty)} piece(s) of ${sku} issued to ${who} for the photo shoot · ${nf(shootPcs(sku))} still kept.`;
  return '';
}

if ($('fgShoot')) $('fgShoot').onclick = shootOpenList;
if ($('fgShootIssue')) $('fgShootIssue').onclick = shootOpenIssue;
if ($('fgShootAllot')) $('fgShootAllot').onclick = shootOpenAllot;
