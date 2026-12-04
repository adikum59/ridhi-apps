/* ================= PHOTOSHOOT PIECES (Ravi, 3 Dec) =================
 * Each SKU on the shoot list keeps a few pieces in the India store for the photo shoot. On the stock list they show in the
 * Photoshoot column and are given out first, before Custom and FBA (fg-store-alloc.js), so nobody else can take them.
 *   The list     pt_fgiSettings/_photoshoot = { at, by, skus: { SKU key: pieces } } — loaded once from the shoot sheet by an
 *                admin (Photoshoot list button on the stock tab), changed the same way afterwards.
 *   New products A SKU added to the Master Database in a shoot size — or any Dish Cloth, Kitchen Towel, Border Napkin or
 *                lampshade — keeps SHOOT_NEW_PCS pieces for SHOOT_NEW_DAYS days from the day it was added (its addedAt),
 *                then the usual SHOOT_PCS. A SKU added before addedAt existed is not new; it keeps what the list says.
 *   Used up      stock issued with "Photo shoot" (Issue → For which order) is marked forShoot and comes off the SKU's pieces,
 *                counted from the day the pieces were given (the list's date, or the day the SKU was added).
 *   Away from the shoot list and the new-product rule a SKU keeps 0, as before.
 *
 * WHEN SOMETHING GOES WRONG:
 *   loud, to the user — the list cannot be saved (nothing changes); a shoot issue of more pieces than are kept (refused).
 *   quiet, with a console line — the switch (storage blocked: off). A list that cannot be read gives 0 pieces, so the
 *   stock list falls back to today's figures.
 *
 * BEHIND SWITCH shootHold, which needs storeAlloc on. On by itself on the test website only, OFF everywhere else.
 * localStorage shootHold = '1' turns it on for one computer, '0' off. The way back is that same '0'. */
const SHOOT_PATH = 'pt_fgiSettings/_photoshoot';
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
  return typeof window !== 'undefined' && !!window.__TEST_ERP;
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

/** The pieces a SKU keeps for the shoot at this moment, before anything issued. node: the saved list; master: its row. */
function shootGiven(key, node, master, now) {
  const m = master || {}, added = Date.parse(m.addedAt);
  const isNew = shootProductOf(m) && added > 0 && now - added < SHOOT_NEW_DAYS * SHOOT_DAY_MS;
  if (isNew) return { pcs: SHOOT_NEW_PCS, since: added };
  const listed = Number(((node || {}).skus || {})[key]) || 0;
  if (listed > 0) return { pcs: listed, since: Date.parse((node || {}).at) || 0 };
  /* A new product past its first months is still a shoot product: it keeps the usual pieces. */
  if (shootProductOf(m) && added > 0) return { pcs: SHOOT_PCS, since: added + SHOOT_NEW_DAYS * SHOOT_DAY_MS };
  return { pcs: 0, since: 0 };
}

/** Pieces issued for the shoot since a moment. rows: the ledger. */
function shootUsed(key, rows, since) {
  return (rows || []).reduce((n, r) => n + (r && r.txnType === 'ISSUE' && r.forShoot === true && shpHoldKey(r.sku) === key
    && !(Date.parse(r.createdAt) < since) ? fgiNum(r.qty) : 0), 0);
}

/** The pieces a SKU still keeps for the shoot: what was given, less what was issued for it. 0 with the switch off. */
function shootPcs(sku) {
  if (!shootOn()) return 0;
  const key = shpHoldKey(sku), given = shootGiven(key, (FGI.set || {})._photoshoot, fgiMaster(sku), Date.now());
  return Math.max(0, given.pcs - shootUsed(key, FGI.rows, given.since));
}

/** Why a shoot issue of this many pieces cannot be made, or ''. current: the SKU's stock. */
function shootIssueWhy(sku, qty, kept) {
  if (qty <= kept) return '';
  return `${obUC(sku)} keeps ${nf(kept)} piece(s) for the photo shoot, not ${nf(qty)}. Issue fewer, or ask an admin to change the Photoshoot list.`;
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
  const skus = (((FGI.set || {})._photoshoot) || {}).skus || {};
  return Object.keys(skus).sort().map(k => k + '\t' + skus[k]).join('\n');
}

/** The Photoshoot list button: an admin pastes the SKU and pieces columns of the sheet; it replaces the list. */
function shootOpenList() {
  if (!ME.admin) { $('fgMsg').className = 'err'; $('fgMsg').textContent = 'Only an admin can change the Photoshoot list.'; return; }
  const node = (FGI.set || {})._photoshoot || {}, count = Object.keys(node.skus || {}).length;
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
if ($('fgShoot')) $('fgShoot').onclick = shootOpenList;
