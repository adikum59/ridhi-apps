/* ================= RAISING A SALES ORDER =================
 *
 * The whole life of an order, run from here: raise it, place it, have it reviewed, and — on
 * approval — have it written into the order book, which is the moment production is told about it.
 *
 * WHO MAY DO WHAT. The production tool has three roles; this app has two. Anyone who can see this
 * section may raise an order and edit THEIR OWN while it is a draft or has been returned to them.
 * An admin here stands in for the Super Admin: review, approve, return, and edit or delete anything.
 * That is stated on the form rather than left to be discovered.
 *
 * THE ORDER NUMBER IS ONE SERIES: CHANNEL-DDMMYYYY-SEQ, e.g. AMZ-01092026-01. The sequence is taken
 * across sales orders AND the order book together, so it can never land on a number the book already
 * uses. A draft renumbers if its channel or date changes; once placed the number is frozen, because
 * by then it is written on cutting slips and press entries.
 *
 * APPROVAL IS THE ONLY THING THAT WRITES THE ORDER BOOK, and it writes ONE ROW PER SKU with a
 * deterministic key — ob_so_{ORDER}_{SKU}. Two people approving at once, or a double-click, land on
 * the same key and the second write simply repeats the first. The old tool learnt this the hard way:
 * random row ids duplicated production lines. Same key here, for the same reason.
 */

const SO_RESERVED_PREFIXES = ['LEG', 'PRD', 'ADJ', 'SO', 'ORD', 'SHP'];

/** " — the master has RTCR296-110R", or " — the master has RTC296 in 5270, 6060…", or "" — for a SKU the master lacks. */
function soSkuHint(sku, known) {
  const s = obUC(sku), near = [s + 'R', s.replace(/R$/, ''), s.replace(/\s+/g, '')].filter(x => x && x !== s && known.has(x));
  if (near.length) return ` — the master has ${near[0]}`;
  const cut = s.lastIndexOf('-'); if (cut <= 0) return '';
  const base = s.slice(0, cut + 1), sizes = [...known].filter(k => k.startsWith(base)).map(k => k.slice(base.length)).sort();
  return sizes.length ? ` — the master has ${s.slice(0, cut)} in ${sizes.slice(0, 8).join(', ')}${sizes.length > 8 ? '…' : ''}` : '';
}

/** The channels an order can be raised on. The master is empty today, so the tool's own fallback. */
function soChannels() {
  const rows = ((PTG.masters && PTG.masters.orderChannel) || []).filter(r => r && r.active !== false && (r.code || r.desc));
  let list = rows.map(r => ({ code: String(r.code || r.desc).trim().toUpperCase(), name: String(r.desc || r.code).trim() }));
  if (!list.length) list = [{ code: 'AMZ', name: 'Amazon' }, { code: 'SPY', name: 'Shopify' },
    { code: 'ONL', name: 'Online' }, { code: 'B2B', name: 'B2B' }];
  const seen = new Set();
  // LEG-, PRD-, ADJ- belong to other order namespaces; a channel using one would collide with them.
  return list.filter(c => c.code && SO_RESERVED_PREFIXES.indexOf(c.code) < 0 && !seen.has(c.code) && seen.add(c.code));
}

const soDateTag = iso => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[3] + m[2] + m[1] : ''; };

/* AIR OR SEA ON AN AMAZON ORDER (Ravi, 16 Oct: "order number me AIR / SEA bhi add krna h" → AMZ-16102026-01-AIR, Amazon
 * only). The mode rides at the END, so the channel stays the number's first part (every screen reads the platform from
 * it), and the serial is one count for the channel and day whatever the mode: -01-AIR, then -02-SEA. */
const SO_MODES = ['AIR', 'SEA'];
/** "2027-01" → "Jan 2027" (the sale month an order is for); '' for none. */
const soMonthTxt = ym => { const m = String(ym || '').match(/^(\d{4})-(\d{2})$/); return m ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1] + ' ' + m[1] : ''; };
const soNeedsMode = ch => String(ch || '').trim().toUpperCase() === 'AMZ';
/** The mode a number carries ('AIR' / 'SEA'), '' for none. */
const soModeOf = id => { const m = String(id || '').toUpperCase().match(/-(AIR|SEA)$/); return m ? m[1] : ''; };

/** The next free number for this channel and date, checked against every order number in use. */
function soGenId(channel, dateISO, ignoreId, mode) {
  const ch = String(channel || '').trim().toUpperCase(), tag = soDateTag(dateISO);
  if (!ch || !tag) return '';
  const prefix = ch + '-' + tag + '-', suffix = soNeedsMode(ch) && SO_MODES.includes(String(mode || '').toUpperCase()) ? '-' + String(mode).toUpperCase() : '';
  const taken = new Set();
  (SOX.rows || []).forEach(s => { if (s && s._id && s._id !== ignoreId) taken.add(obUC(s._id)); });
  (PTG.ob || []).forEach(r => { if (r && r.orderNo) taken.add(obUC(r.orderNo)); });
  let n = 1;
  taken.forEach(id => { if (id.indexOf(prefix) === 0) { const s = parseInt(id.slice(prefix.length), 10); if (s >= n) n = s + 1; } });
  let id;
  do { id = prefix + String(n).padStart(2, '0') + suffix; n++; } while (taken.has(id));
  return id;
}

/**
 * THE NUMBER, CHECKED AGAINST THE DATABASE AND NOT ONLY THIS SCREEN'S COPY (2026-10-01). soGenId counts the orders
 * this page read when it opened, so two people raising the same channel on the same day both got "-01", and the
 * second save replaced the first order without a word. One fresh read of that number moves to the next free one.
 * A failed read keeps the number, as before — it never blocks a save.
 */
async function soFreeId(id, channel, orderDate, ignoreId, mode) {
  for (let i = 0; i < 20 && id; i++) {
    let there = null;
    try { there = await ptGet('pt_salesOrders/' + id); } catch (e) { return id; }
    if (!there || typeof there !== 'object' || !Object.keys(there).length) return id;
    SOX.rows = SOX.rows || [];
    if (!SOX.rows.some(o => o && o._id === id)) SOX.rows.push(Object.assign({}, there, { _id: id }));
    id = soGenId(channel, orderDate, ignoreId, mode);
  }
  return id;
}

/** What is on order for a SKU today. A negative line is a correction and needs something to subtract from. */
/**
 * WHAT HAS ALREADY BEEN DONE against one order and one SKU, and the number the order may not go
 * below.
 *
 * THE LARGEST OF THE THREE, NOT THE SUM: they are three views of the same pieces walking through
 * the factory, and adding them would say 300 pieces exist where 100 do.
 *
 * Finished goods are deliberately not a fourth. A piece reaches the store by being pressed, so
 * pressed already covers it — and the finished-goods ledger would have to be loaded on a screen that
 * does not otherwise need it, to change an answer it cannot change.
 */
function soDoneOn(orderNo, sku) {
  const cut = obCutQty(orderNo, sku);
  const b = obBaseIndex().get(obKeyOf(orderNo, sku));
  const made = b ? b.received : 0;
  const pressed = obPressQty(orderNo, sku);
  return { cut, made, pressed, floor: Math.max(cut, made, pressed) };
}

/** The lines of one order that carry one SKU, with where each sits in the stored array. */
const soLinesOf = (o, sku) => soLines(o)
  .map((l, i) => ({ l, i }))
  .filter(x => obUC(x.l.sku) === obUC(sku));

/** What this order says it wants of one SKU today. */
const soQtyOf = (o, sku) => soLinesOf(o, sku).reduce((a, x) => a + (parseFloat(x.l.qty) || 0), 0);

/** AN APPROVED ORDER'S QUANTITIES MOVE ONLY WITH THE ORDER BOOK (Ravi, 26 Nov). Its lines are on the order book, where PPC and the
 *  floor work to them; Save writes the sales order alone. '' when `lines` ask for the same SKUs in the same quantities as the
 *  order already does, else the SKUs that differ. */
function soQtyDrift(o, lines) {
  const want = new Map();
  lines.forEach(l => want.set(obUC(l.sku), (want.get(obUC(l.sku)) || 0) + (parseFloat(l.qty) || 0)));
  const skus = new Set([...want.keys(), ...soLines(o).map(l => obUC(l.sku))]);
  return [...skus].filter(k => Math.abs((want.get(k) || 0) - soQtyOf(o, k)) > 1e-9).join(', ');
}

/** The order-book row an approved sales order writes for one SKU — the id soApproveRun uses. */
const soBookId = (orderNo, sku) => 'ob_so_' + obUC(orderNo) + '_' + obUC(sku);

/** Pieces of a SKU and type on approved orders, leaving out the order `skipId` (the one being saved). */
function soCurrentNetQty(sku, typeKey, skipId) {
  const S = obUC(sku), tk = typeKey === 'newdev' ? 'newdev' : 'regular';
  let net = 0;
  (SOX.rows || []).filter(s => s.status === 'approved' && !(skipId && s._id === skipId)).forEach(s => {
    const headerKey = s.orderTypeKey === 'newdev' ? 'newdev' : 'regular';
    soLines(s).forEach(l => {
      if (obUC(l.sku) !== S) return;
      const ltk = (l.orderTypeKey === 'newdev' || l.orderTypeKey === 'regular') ? l.orderTypeKey : headerKey;
      if (ltk === tk) net += parseFloat(l.qty) || 0;
    });
  });
  return net;
}

const soMine = o => String(o.buyerEmail || '').toLowerCase() === String(ME.email || '').toLowerCase();
/** A buyer edits their own order only while it is a draft or has come back to them. */
const soCanEdit = o => !o || ME.admin || (soMine(o) && (soStatus(o) === 'draft' || soStatus(o) === 'returned'));

/**
 * Where a change has got to. A record written before this existed applied on the spot, so it is
 * applied — reading those as pending would ask the floor to approve what is already on a machine.
 */
const soQtyStage = a => String((a && a.stage) || 'applied');

/**
 * MOVE A SKU'S QUANTITY ON AN ORDER THAT IS ALREADY OUT — the sales order and the order book together.
 *
 * Returns a plan rather than writing, so the dialog can show exactly what would happen before it
 * happens: which lines move, what the book row becomes, and why it is refused when it is.
 */
function soQtyPlan(o, sku, want, exceptId) {
  if (!o) return { err: 'That order is gone.' };
  if (soStatus(o) !== 'approved') return { err: 'Only an approved order has anything in the order book to change. Edit a draft on the order itself.' };
  const mine = soLinesOf(o, sku);
  if (!mine.length) return { err: 'That SKU is not on this order.' };
  const now = soQtyOf(o, sku);
  const n = parseFloat(want);
  if (!isFinite(n) || n < 0) return { err: 'What should the new quantity be?' };
  if (Math.round(n) !== n) return { err: 'Pieces have to be a whole number.' };
  if (n === now) return { err: 'That is what it already says.' };
  /* ONE ASK AT A TIME PER LINE. Two requests waiting on the same SKU, one saying 80 and one saying
   * 120, is two different answers and whichever is approved second would quietly undo the first. */
  /* NOT COUNTING THE ONE BEING ANSWERED. Approving re-runs this plan, and a request that refused
   * itself for being a request is a request nobody can ever grant. */
  const waiting = Object.values(o.qtyAdjustments || {})
    .find(a => a && a.id !== exceptId && obUC(a.sku) === obUC(sku) && soQtyStage(a) === 'pending');
  if (waiting) return { err: 'A change to ' + nf(waiting.to) + ' is already waiting for production to approve. '
    + 'They have to answer that one first.' };
  const done = soDoneOn(o._id, sku);
  /* THE FLOOR. Reducing below what is already made does not un-make it — it leaves the registers
   * describing pieces on the floor as pieces nobody ordered. */
  if (n < done.floor) {
    const which = [done.cut === done.floor && 'cut', done.made === done.floor && 'received',
      done.pressed === done.floor && 'pressed'].filter(Boolean).join(' / ');
    return { err: nf(done.floor) + ' piece(s) have already been ' + which + ' against this order, so it '
      + 'cannot go below ' + nf(done.floor) + '. Set it to ' + nf(done.floor) + ' to close it at what was made.' };
  }
  /* WHERE IT LANDS. Extra onto the latest promise; a cut off the latest first, so the earliest
   * delivery date keeps its pieces. */
  const order = mine.slice().sort((a, b) =>
    String(a.l.deliveryDate || '').localeCompare(String(b.l.deliveryDate || '')) || a.i - b.i);
  const moves = [];
  let delta = n - now;
  if (delta > 0) {
    const last = order[order.length - 1];
    moves.push({ i: last.i, from: parseFloat(last.l.qty) || 0, to: (parseFloat(last.l.qty) || 0) + delta });
  } else {
    let cut = -delta;
    for (let j = order.length - 1; j >= 0 && cut > 0; j--) {
      const q = parseFloat(order[j].l.qty) || 0;
      const take = Math.min(q, cut);
      if (!take) continue;
      cut -= take;
      moves.push({ i: order[j].i, from: q, to: q - take });
    }
  }
  const book = (PTG.ob || []).find(r => r && r.id === soBookId(o._id, sku));
  return { err: '', sku: obUC(sku), from: now, to: n, delta: n - now, done, moves,
    book: book ? (parseFloat(book.qty) || 0) : null };
}

/**
 * ASK FOR A QUANTITY TO CHANGE. It does not change anything.
 *
 * The sales-order line and the order book both stay exactly where they are until somebody on the
 * floor approves it — the same way a sales order does nothing until it is approved. The plan is run
 * here only to refuse an ask that could never be granted, so nobody waits on an answer of no.
 */
async function soQtyRun(o, sku, want, why) {
  if (!soCanApprove()) return SO_NO_APPROVE;
  const plan = soQtyPlan(o, sku, want);
  if (plan.err) return plan.err;
  const reason = String(why || '').trim();
  /* A CHANGE WITH NO REASON IS THE ONE NOBODY CAN EXPLAIN LATER. */
  if (!reason) return 'Say why it is changing — it goes on the order beside the figure.';
  /* A big new quantity is asked about (the number rule, Ravi 27 Nov; for everybody since 28 Nov). */
  const big = ptNumBig(plan.to, plan.sku, 'pcs');
  if (big && !confirm(big)) return 'Not asked — change the quantity.';
  if (typeof VO !== 'undefined' && VO.rows == null && typeof ensureVo === 'function') {
    try { await ensureVo(); }
    catch (e) { console.warn('[printer holds more] the printers\' orders could not be read; the quantity is changed without the question:', e); }
  }
  const held = soPrinterAsk(o._id, plan.sku, plan.to);
  if (held && !confirm(held)) return 'Not asked — the quantity stays as it is.';
  const now = new Date().toISOString();
  /* PADDED SO IT SORTS AS A NUMBER, and strictly after everything the order already holds. Two asks
   * in one millisecond tie on `at`, and then five random characters decide which reads as the later
   * one — which is the order somebody answers them in. The bulk writer has always done this. */
  const logId = 'adj_' + Date.now() + '_'
    + String(Object.keys(o.qtyAdjustments || {}).length).padStart(4, '0') + '_'
    + Math.random().toString(36).slice(2, 6);
  const log = { id: logId, sku: plan.sku, from: plan.from, to: plan.to, why: reason,
    by: ME.email, at: now, stage: 'pending' };
  const base = 'pt_salesOrders/' + o._id + '/';
  const patch = { [base + 'qtyAdjustments/' + logId]: log, [base + 'updatedAt']: now };
  try { await ptPatch(patch); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  const adj = Object.assign({}, o.qtyAdjustments || {});
  adj[logId] = patch[base + 'qtyAdjustments/' + logId];
  SOX.rows = (SOX.rows || []).map(x => (x._id === o._id
    ? Object.assign({}, x, { qtyAdjustments: adj, updatedAt: patch[base + 'updatedAt'] }) : x));
  return '';
}

/* ---- B2B ---- */
const soIsB2B = ch => String(ch || '').trim().toUpperCase() === 'B2B';
/* ONLINE takes a SKU the master does not have: it goes on the Custom SKUs list when the order is saved (2026-09-30). */
const soIsOnl = ch => String(ch || '').trim().toUpperCase() === 'ONL';
/** What a SKU the master lacks probably is, from the master SKUs it looks like: { articleType, subtype, color, size }. */
function soGuessOf(sku) {
  const g = (typeof skuLookalike === 'function' ? skuLookalike(sku) : null) || {};
  const pa = !g.articleType && typeof ptCustomPrefixArt === 'function' ? ptCustomPrefixArt(sku) : null;
  return { articleType: g.articleType || (pa && pa.articleType) || '', subtype: g.subtype || (pa && pa.subtype) || '',
    color: g.color || '', size: g.size || '' };
}
/** What a B2B line carries beyond SKU and quantity. */
const SO_B2B_KEYS = ['brand', 'img', 'itemName', 'subtype', 'color', 'label', 'material', 'size', 'customization', 'extra'];
/** Ravi's sheet, column by column, with the names people actually type. 19 Oct: "Item Name" is now "Article", and the
 * colour name has a column of its own (Brand Name · Image Link · SKU · Article · Color · Size · LABEL · Material · Qty ·
 * Customization · Delivery Date). An old sheet with Item Name still reads. */
const SO_B2B_COLS = [
  { k: 'brand', t: 'Brand Name', alias: ['brand name', 'brand'] },
  { k: 'img', t: 'Image Link', alias: ['image link', 'image', 'image url', 'photo', 'picture'] },
  { k: 'sku', t: 'SKU', alias: ['sku'] },
  { k: 'itemName', t: 'Article', alias: ['article', 'article name', 'item name', 'item', 'product name', 'product'] },
  { k: 'subtype', t: 'Subtype', alias: ['subtype', 'sub type', 'sub-type', 'article subtype', 'shape'] },
  { k: 'color', t: 'Color', alias: ['color', 'colour', 'color name', 'colour name'] },
  { k: 'size', t: 'Size', alias: ['size'] },
  { k: 'label', t: 'LABEL', alias: ['label', 'label details'] },
  { k: 'material', t: 'Material', alias: ['material', 'fabric'] },
  { k: 'qty', t: 'Qty', alias: ['qty', 'quantity'] },
  { k: 'customization', t: 'Customization', alias: ['customization', 'customisation', 'custom', 'customization details', 'customisation details'] },
  { k: 'deliveryDate', t: 'Delivery Date', alias: ['delivery date'] },
];
/* A PICTURE LINK THAT IS A PAGE (Ravi, 19 Oct: kommodo.ai/i/… links showed no picture). A share link opens a web page
 * with the picture on it, and a page cannot be drawn as a picture. Google Drive and Dropbox share links are turned into
 * their picture address here; a page that cannot be turned (kommodo, imgur, Google Photos, ibb) is said to be one, so
 * whoever uploads knows to copy the picture's own address (right-click the picture → Copy image address) or paste the
 * picture into the sheet. Returns { url, page }. */
function soImgLink(u) {
  const s = String(u || '').trim();
  if (!s) return { url: '', page: false };
  let m = s.match(/^https?:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=)([A-Za-z0-9_-]{10,})/);
  if (m) return { url: 'https://drive.google.com/thumbnail?id=' + m[1] + '&sz=w800', page: false };
  if (/^https?:\/\/(www\.)?dropbox\.com\//i.test(s)) {
    const t = s.replace(/([?&])dl=0\b/, '$1raw=1');
    return { url: /[?&](raw=1|dl=1)\b/.test(t) ? t : t + (t.includes('?') ? '&' : '?') + 'raw=1', page: false };
  }
  const page = /^https?:\/\/(www\.)?kommodo\.ai\/i\//i.test(s) || /^https?:\/\/(www\.)?imgur\.com\/(?!.*\.(png|jpe?g|gif|webp)$)/i.test(s)
    || /^https?:\/\/(photos\.app\.goo\.gl|photos\.google\.com)\//i.test(s) || /^https?:\/\/(www\.)?ibb\.co\//i.test(s);
  return { url: s, page };
}
/** A code for a B2B item that has none: the brand's initials, CUST, the date, a free number. */
function soB2BMint(brand, taken) {
  const words = String(brand || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  const p = (words.length > 1 ? words.map(w => w[0]).join('') : (words[0] || '')).slice(0, 4) || 'B2B';
  const d = new Date();
  const tag = String(d.getFullYear()).slice(2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  const pre = p + '-CUST-' + tag + '-';
  const used = new Set([...(PTG.mdb || []).map(r => obUC(r && r.sku)), ...(taken || [])].filter(Boolean));
  let n = 1;
  used.forEach(s => { if (s.indexOf(pre) === 0) { const k = parseInt(s.slice(pre.length), 10); if (k >= n) n = k + 1; } });
  let sku;
  do { sku = pre + String(n).padStart(2, '0'); n++; } while (used.has(sku));
  return sku;
}
/** What the form says under a B2B SKU. */
function soB2BMeta(sku) {
  const s = obUC(sku);
  if (!s) return '<span class="muted">a code is given on save — Custom SKUs list</span>';
  const m = (PTG.mdb || []).find(r => r && obUC(r.sku) === s);
  return m ? esc([m.articleType, m.color, m.size].filter(Boolean).join(' · ')) || '<span class="muted">in the master DB</span>'
    : '<span style="color:#7f6000;font-weight:600">new — goes on the Custom SKUs list</span>';
}

/* ---- the form ---- */
let SOF = { id: null, lines: [], page: 0 };
const SOF_PAGE = 200;
/* The order form's line columns: heading → page part (core/page-parts.js). #, Product, SKU, Article, Colour, Size and Qty are always there.
 * A hidden column keeps what the line already holds; it is only not shown. */
const SOF_COL_PART = { 'Type': 'so.dlg.form.col.type', 'Priority': 'so.dlg.form.col.priority', 'Delivery': 'so.dlg.form.col.lineDelivery',
  'Image': 'so.dlg.form.col.image', 'Brand': 'so.dlg.form.col.brand', 'Label': 'so.dlg.form.col.label', 'Material': 'so.dlg.form.col.material',
  'Customization': 'so.dlg.form.col.customization' };
const sofColPart = h => (SOF_COL_PART[h] ? soPart(SOF_COL_PART[h]) : '');

function soSkuMeta(sku) {
  const s = obUC(sku);
  if (!s) return { html: '<span class="muted">—</span>', ok: false };
  const m = (PTG.mdb || []).find(r => r && obUC(r.sku) === s);
  if (!m && soIsOnl(($('sof_channel') || {}).value)) {
    const g = soGuessOf(s), what = [g.subtype || g.articleType, g.color, g.size].filter(Boolean).join(' · ');
    return { html: '<span style="color:#7f6000;font-weight:600">new — goes on the Custom SKUs list</span>' + (what ? ' · ' + esc(what) : ''), ok: true };
  }
  return m
    ? { html: esc([m.subtype || m.articleType, m.color, m.size].filter(Boolean).join(' · ')) || '<span class="muted">in the master DB</span>', ok: true }
    : { html: '<span class="miss">not in master</span>', ok: false };
}

function soFormOpen(id) {
  if (!soPopupAllowed('so.dlg.form')) return;
  const editing = (SOX.rows || []).find(x => x._id === id) || null;
  if (id && !editing) return;
  const canEdit = soCanEdit(editing);
  const today = dToday();
  const o = editing || { _id: '', orderDate: today, orderTypeKey: 'regular', deliveryMode: 'complete', deliveryDate: '', lines: [], status: 'draft' };
  SOF = { id: editing ? editing._id : null, page: 0, deliveryAuto: null,
    lines: soLines(o).map(l => Object.assign({ sku: l.sku || '', qty: l.qty == null ? '' : l.qty, deliveryDate: l.deliveryDate || '',
      orderTypeKey: l.orderTypeKey || o.orderTypeKey || 'regular', priority: l.priority || '' },
      SO_B2B_KEYS.reduce((a, k) => { if (l[k] != null && l[k] !== '') a[k] = l[k]; return a; }, {}))) };
  if (!SOF.lines.length) SOF.lines = [{ sku: '', qty: '', deliveryDate: '', orderTypeKey: 'regular', priority: '' }];

  const ro = canEdit ? '' : ' disabled';
  const chans = soChannels();
  const nd = o.orderTypeKey === 'newdev';
  /* ONE ROW: channel, date, type, delivery, reference. Order type is two buttons — there are only two
   * answers — with the value kept in sof_type, which is what the save reads. A <div>, not a <label>:
   * a label forwards every click inside it to its first button. */
  const head = `<div class="sof-grid">
    <label>Channel<select id="sof_channel"${ro}>
      <option value="">— pick one —</option>
      ${chans.map(c => `<option value="${esc(c.code)}"${o.channel === c.code ? ' selected' : ''}>${esc(c.code)} — ${esc(c.name)}</option>`).join('')}
    </select></label>
    <label id="sof_modeL"${soNeedsMode(o.channel) ? '' : ' style="display:none"'}${o._id && !['draft', 'returned'].includes(soStatus(o)) ? ' title="Placed: the number is fixed, and AIR / SEA with it"' : ''}>Shipping<select id="sof_mode"${o._id && !['draft', 'returned'].includes(soStatus(o)) ? ' disabled' : ro}>
      <option value="">— AIR or SEA —</option>${SO_MODES.map(m => `<option${(o.shipMode || soModeOf(o._id)) === m ? ' selected' : ''}>${m}</option>`).join('')}
    </select></label>
    <label>Order date<input id="sof_date" type="date" value="${esc(o.orderDate || today)}"${ro}></label>
    <label data-part="so.dlg.form.fld.saleMonth" title="The month this order is meant to sell in — the sales projection it answers (e.g. January 2027)">Sale month<input id="sof_smonth" type="month" value="${esc(o.saleMonth || '')}"${ro}></label>
    <div class="sof-f" data-part="so.dlg.form.fld.orderType">Order type<input id="sof_type" type="hidden" value="${nd ? 'newdev' : 'regular'}">
      <div class="sof-seg" role="group" aria-label="Order type">
        <button type="button" data-softype="regular" class="${nd ? '' : 'on'}"${ro}>Regular</button>
        <button type="button" data-softype="newdev" class="${nd ? 'on' : ''}"${ro}>New development</button>
      </div></div>
    <label data-part="so.dlg.form.fld.delivery">Delivery<input id="sof_delivery" type="date" value="${esc(o.deliveryDate || '')}"${ro}></label>
    <label data-part="so.dlg.form.fld.reference">Reference<input id="sof_legacy" type="text" value="${esc(o.legacyOrderId || '')}" placeholder="optional"${ro}></label>
  </div>`;

  /* What the paragraph beside these buttons used to say is their tooltip now. */
  const tools = `<div class="sof-bar"><span class="sof-h">Order lines</span><span style="flex:1"></span>${canEdit ? `
      <button id="sof_add" data-part="so.dlg.form.btn.addLine" class="ghost" type="button">+ Add line</button>
      <button id="sof_tmpl" data-part="so.dlg.form.btn.template" class="ghost" type="button" title="A file to fill in: SKU, quantity, delivery date.">Template</button>
      <button id="sof_up" data-part="so.dlg.form.btn.upload" class="ghost" type="button" title="A file replaces or adds to the lines below. A row with a problem (an unknown SKU included) is left out and named in a downloaded error file; the rest still load. A negative quantity subtracts from what is already on order.">Upload</button>
      <input id="sof_file" type="file" accept=".csv,.xlsx,text/csv" style="display:none">` : ''}
    </div>`;

  ptOpenDialog({
    title: editing ? (canEdit ? 'Edit order' : 'Order') : 'New sales order',
    wide: true,
    titleExtra: '<span id="sof_id" class="sof-no none">—</span>',
    footLeft: '<span id="sof_tot" class="sof-tot"></span>',
    altPrimary: true,
    memory: editing ? '' : 'salesOrder',  // my previous entry in grey (core/form-memory.js)
    saveLabel: canEdit ? 'Save draft' : '',
    /* Only what is true of THIS order. The standing sentence about drafts and approval is gone. */
    subtitle: editing
      ? `${(SO_STATUS[soStatus(editing)] || {}).label || soStatus(editing)}`
        + `${editing.buyerName ? '  ·  raised by ' + editing.buyerName : ''}`
      : '',
    note: !canEdit
      ? 'This order is not yours to change: a buyer may edit their own order only while it is a draft or has been returned to them.'
      : (editing && soStatus(editing) === 'returned' && editing.saRemarks
        ? 'Returned to you: ' + editing.saRemarks
        : ''),
    html: head + tools
      + `<div class="sof-lines"><table class="sof-t" id="sof_table"></table></div>`
      + `<div id="sof_pager" class="muted" style="margin-top:8px;font-size:12px"></div>`,
    onSave: canEdit ? (() => soFormSave(false)) : null,
    alt: canEdit ? { label: editing && soStatus(editing) === 'draft' ? 'Place order' : (editing ? 'Place order' : 'Place order'),
      run: () => soFormSave(true) } : null,
    onDelete: editing && ME.admin ? (() => soDeleteOrder(editing._id)) : null,
    deleteWhat: editing ? `Sales order ${editing._id} · ${nf(soLines(editing).length)} line(s)`
      + (soStatus(editing) === 'approved' ? ' · its order-book lines are NOT removed with it' : '') : '',
  });
  soDlgButtonOff('ptDlgSave', 'so.dlg.form.btn.saveDraft');
  soDlgButtonOff('ptDlgDelete', 'so.dlg.form.btn.delete');
  soFormLines();
  soIdPreview();
  if (canEdit) {
    ['sof_channel', 'sof_date', 'sof_mode'].forEach(i => { if ($(i)) $(i).addEventListener('change', soIdPreview); });
    /* Shipping shows for an Amazon order only. */
    $('sof_channel').addEventListener('change', () => { if ($('sof_modeL') && $('sof_modeL').style) $('sof_modeL').style.display = soNeedsMode($('sof_channel').value) ? '' : 'none'; });
    /* B2B lines have their own columns: the table follows the channel. */
    $('sof_channel').addEventListener('change', () => soFormLines());
    ['sof_mode', 'sof_smonth'].forEach(i => { if ($(i)) $(i).addEventListener('change', soAutoDelivery); });
    $('sof_add').onclick = () => { SOF.lines.push({ sku: '', qty: '', deliveryDate: '', orderTypeKey: $('sof_type').value, priority: '' });
      SOF.page = Math.floor((SOF.lines.length - 1) / SOF_PAGE); soFormLines(); };
    $('sof_tmpl').onclick = soTemplate;
    $('sof_up').onclick = () => $('sof_file').click();
    $('sof_file').onchange = e => { const f = e.target.files && e.target.files[0]; if (f) soBulkFile(f); e.target.value = ''; };
  }
}

function soIdPreview() {
  const el = $('sof_id'); if (!el) return;
  const o = (SOX.rows || []).find(x => x._id === SOF.id);
  // Once an order is placed its number is on cutting slips and press entries. It never moves again.
  /* A CHIP BESIDE THE TITLE. What each state means is its tooltip, not a sentence on the form. */
  const put = (txt, tip, none) => { el.textContent = txt; el.title = tip; el.className = 'sof-no' + (none ? ' none' : ''); };
  if (o && soStatus(o) !== 'draft' && soStatus(o) !== 'returned')
    return put(o._id, 'Fixed now that the order has been placed.');
  const ch = ($('sof_channel') || {}).value || '', dt = ($('sof_date') || {}).value || '', mode = ($('sof_mode') || {}).value || '';
  if (!ch || !dt) return put('Order no. —', 'Pick a channel and an order date.', true);
  if (soNeedsMode(ch) && !mode) return put('Order no. — pick AIR or SEA', 'An Amazon order says how it ships: AIR or SEA. It goes at the end of the number.', true);
  const cur = o ? o._id : '';
  const pfx = ch.toUpperCase() + '-' + soDateTag(dt) + '-';
  if (cur && obUC(cur).indexOf(pfx) === 0 && soModeOf(cur) === (soNeedsMode(ch) ? mode : '')) return put(cur, 'This order\'s number.');
  put(soGenId(ch, dt, cur, mode), 'Claimed when you save.');
}

/* AUTO DELIVERY DATE FOR AN AMAZON ORDER (Ravi, 1 Dec: "amazon ke liye sales month march 27 select karu and sea select
 * karu to auto delivery date march 2027 se 90 din pahle ki auto fill ho and manually bhi add kar sakoon, air select
 * karu to one month pahle ka auto select ho"). Fills the Delivery box the moment Sale month and Shipping (AIR/SEA) are
 * both known. A typed delivery date is never overwritten — only an empty box, or one this same rule filled before, is
 * replaced when the sale month or shipping changes again. */
const SO_SEA_DAYS = 90;
/** 1st of the sale month, less 90 days (SEA) or one calendar month (AIR). '' when either is missing. */
function soAutoDeliveryDate(saleMonth, mode) {
  const m = String(saleMonth || '').match(/^(\d{4})-(\d{2})$/);
  if (!m || (mode !== 'SEA' && mode !== 'AIR')) return '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, 1));
  if (mode === 'SEA') d.setUTCDate(d.getUTCDate() - SO_SEA_DAYS); else d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 10);
}
function soAutoDelivery() {
  const el = $('sof_delivery'); if (!el) return;
  if (!soNeedsMode(($('sof_channel') || {}).value)) return;
  const want = soAutoDeliveryDate(($('sof_smonth') || {}).value, ($('sof_mode') || {}).value);
  if (want && (!el.value || el.value === SOF.deliveryAuto)) { el.value = want; SOF.deliveryAuto = want; }
}

function soFormLines() {
  const total = SOF.lines.length;
  const pages = Math.max(1, Math.ceil(total / SOF_PAGE));
  if (SOF.page > pages - 1) SOF.page = pages - 1;
  const from = SOF.page * SOF_PAGE, slice = SOF.lines.slice(from, from + SOF_PAGE);
  const ro = !soCanEdit((SOX.rows || []).find(x => x._id === SOF.id) || null);
  const d = ro ? ' disabled' : '';
  if ($('sof_up')) $('sof_up').title = soIsB2B(($('sof_channel') || {}).value)
    ? 'B2B: Template gives the buyer columns (Excel). No image link? Paste the picture into its row in the .xlsx — it is read and kept. A SKU not in the Master Database, or a blank one, goes on the Custom SKUs list with its brand. Any extra column in the file is kept on the line.'
    : 'A file replaces or adds to the lines below. A row with a problem (an unknown SKU included) is left out and named in a downloaded error file; the rest still load. A negative quantity subtracts from what is already on order.';
  soFormTotals();
  if (soIsB2B(($('sof_channel') || {}).value)) {
    const inp = (i, f, l, w, ph) => `<input data-sof="${f}" data-i="${i}" value="${esc(l[f] == null ? '' : l[f])}" placeholder="${ph || ''}"${d} style="width:${w}px">`;
    $('sof_table').innerHTML = '<thead><tr>'
      + ['#', 'Image', 'Brand', 'SKU', 'Article', 'Subtype', 'Color', 'Size', 'Label', 'Material', 'Qty', 'Customization', 'Delivery', ''].map((h, i) =>
        `<th${i === 10 ? ' class="num"' : ''}${sofColPart(h)}>${h}</th>`).join('') + '</tr></thead><tbody>'
      + slice.map((l, k) => {
        const i = from + k;
        const extra = l.extra && Object.keys(l.extra).length ? Object.entries(l.extra).map(([a, b]) => a + ': ' + b).join(' · ') : '';
        return `<tr><td class="muted">${i + 1}</td>`
          + `<td${sofColPart('Image')} style="padding:3px 6px">${(() => { const pic = String(l.img || '').trim() || l.imgData || B2BIMG.map[obUC(l.sku)] || '';
            return pic ? `<img src="${esc(pic)}" alt="" loading="lazy" style="width:40px;height:40px;object-fit:cover;border-radius:6px;display:block;margin-bottom:2px">` : ''; })()}`
          + `${!String(l.img || '').trim() && (l.imgData || B2BIMG.map[obUC(l.sku)]) ? '<div class="muted" style="font-size:10px">picture from the sheet</div>' : ''}`
          + `${soImgLink(l.img).page ? '<div style="font-size:10px;color:var(--bad);max-width:120px;white-space:normal">a page link, not a picture — copy the picture\'s own address</div>' : ''}${inp(i, 'img', l, 110, 'image link')}</td>`
          + `<td${sofColPart('Brand')}>${inp(i, 'brand', l, 110, 'brand')}</td>`
          + `<td><input data-sof="sku" data-i="${i}" value="${esc(l.sku)}" placeholder="blank = new code"${d} style="width:140px;font-family:ui-monospace,monospace;text-transform:uppercase">`
          + `<div id="sof_meta_${i}" style="font-size:10.5px;text-align:left">${soB2BMeta(l.sku)}</div></td>`
          + `<td>${inp(i, 'itemName', l, 160, 'article')}</td>`
          + `<td>${inp(i, 'subtype', l, 110, 'subtype / shape')}</td>`
          + `<td>${inp(i, 'color', l, 110, 'color name')}</td>`
          + `<td>${inp(i, 'size', l, 80, 'size')}</td>`
          + `<td${sofColPart('Label')}>${inp(i, 'label', l, 120, 'No, or the details')}</td>`
          + `<td${sofColPart('Material')}>${inp(i, 'material', l, 100, 'material')}</td>`
          + `<td class="num"><input data-sof="qty" data-i="${i}" type="number" step="1" min="0" value="${esc(l.qty)}"${d} style="width:80px;text-align:right"></td>`
          + `<td${sofColPart('Customization')}>${inp(i, 'customization', l, 140, 'No, or the details')}${extra ? `<div class="muted" style="font-size:10.5px;max-width:160px;white-space:normal">${esc(extra)}</div>` : ''}</td>`
          + `<td${sofColPart('Delivery')}><input data-sof="deliveryDate" data-i="${i}" type="date" value="${esc(l.deliveryDate)}"${d}></td>`
          + `<td>${ro ? '' : `<button class="ghost" data-sofdel="${i}" style="padding:2px 8px;color:var(--bad)">✕</button>`}</td></tr>`;
      }).join('') + '</tbody>';
    $('sof_pager').innerHTML = pages > 1 ? `Showing ${nf(from + 1)}–${nf(Math.min(total, from + SOF_PAGE))} of ${nf(total)}
          <button class="ghost" data-sofpg="-1" style="padding:2px 10px"${SOF.page ? '' : ' disabled'}>Back</button>
          <button class="ghost" data-sofpg="1" style="padding:2px 10px"${SOF.page >= pages - 1 ? ' disabled' : ''}>Next</button>` : '';
    /* a saved order opened again: its pictures from the sheet come from Firestore, once each */
    b2bImgLoad(slice.map(l => l.sku)).then(n => { if (n && $('sof_table')) soFormLines(); }).catch(() => {});
    return;
  }
  /* ONE ROW PER LINE THAT FITS: the picture, the SKU and what it is share a cell, so nothing is left
   * off the right-hand edge — the old table scrolled sideways and hid Qty and Delivery. */
  $('sof_table').innerHTML = '<thead><tr>'
    + ['#', 'Product', 'Type', 'Priority', 'Qty', 'Delivery', ''].map((h, i) =>
      `<th${i === 4 ? ' class="num"' : ''}${sofColPart(h)}${i === 0 ? ' style="width:36px"' : ''}>${h}</th>`).join('') + '</tr></thead><tbody>'
    + slice.map((l, k) => {
      const i = from + k, meta = soSkuMeta(l.sku);
      return `<tr${obUC(l.sku) && !meta.ok ? ' class="bad"' : ''}><td class="muted">${i + 1}</td>`
        + `<td><div class="sof-prod"><span id="sof_img_${i}">${soThumb(l.sku)}</span><div style="min-width:0">`
        + `<input class="sof-sku" data-sof="sku" data-i="${i}" value="${esc(l.sku)}" placeholder="SKU"${d}>`
        + `<div id="sof_meta_${i}" class="sof-meta">${meta.html}</div></div></div></td>`
        + `<td${sofColPart('Type')}><select data-sof="orderTypeKey" data-i="${i}"${d}>`
        + `<option value="regular"${l.orderTypeKey !== 'newdev' ? ' selected' : ''}>Regular</option>`
        + `<option value="newdev"${l.orderTypeKey === 'newdev' ? ' selected' : ''}>New dev</option></select></td>`
        + `<td${sofColPart('Priority')}><select data-sof="priority" data-i="${i}"${d}><option value="">—</option>`
        + ['P1', 'P2', 'P3', 'P4'].map(p => `<option value="${p}"${l.priority === p ? ' selected' : ''}>${p}</option>`).join('')
        + `</select></td>`
        + `<td class="num"><input class="sof-qty" data-sof="qty" data-i="${i}" type="number" step="1" value="${esc(l.qty)}"${d}`
        + ` title="Positive adds. Negative subtracts from what is already on order."></td>`
        + `<td${sofColPart('Delivery')}><input data-sof="deliveryDate" data-i="${i}" type="date" value="${esc(l.deliveryDate)}"${d}></td>`
        + `<td>${ro ? '' : `<button class="sof-del" type="button" data-sofdel="${i}" aria-label="Remove line ${i + 1}" title="Remove this line">×</button>`}</td></tr>`;
    }).join('') + '</tbody>';

  $('sof_pager').innerHTML = pages > 1 ? `Showing ${nf(from + 1)}–${nf(Math.min(total, from + SOF_PAGE))} of ${nf(total)}
        <button class="ghost" data-sofpg="-1" style="padding:2px 10px"${SOF.page ? '' : ' disabled'}>Back</button>
        <button class="ghost" data-sofpg="1" style="padding:2px 10px"${SOF.page >= pages - 1 ? ' disabled' : ''}>Next</button>` : '';
}

/** The product's picture, or an empty tile of the same size — never a word where a picture goes. */
function soThumb(sku) {
  const u = obUC(sku) ? ptImgOf(sku) : '';
  return u ? `<img class="sof-th" src="${esc(ptImgSrc(u, 44))}" alt="" loading="lazy">` : '<span class="sof-th"></span>';
}

/** Lines and pieces, in the footer, as they are typed. A line counts once anything is on it — a B2B
 * line may have no SKU yet (it is given one), but it has a quantity or a name. */
function soFormTotals() {
  const el = $('sof_tot'); if (!el || !SOF) return;
  const lines = (SOF.lines || []).filter(l => obUC(l.sku) || String(l.qty == null ? '' : l.qty).trim() || String(l.itemName || '').trim());
  const pcs = lines.reduce((a, l) => a + (parseFloat(l.qty) || 0), 0);
  el.innerHTML = `<span>${nf(lines.length)} line${lines.length === 1 ? '' : 's'}</span><span>${nf(pcs)} pcs</span>`;
}

/* One listener on the dialog body, so re-rendering the table never leaves a dead handler behind. */
$('ptDlgBody').addEventListener('input', e => {
  const el = e.target.closest('[data-sof]'); if (!el) return;
  const i = +el.getAttribute('data-i'), f = el.getAttribute('data-sof');
  SOF.lines[i][f] = el.value;
  // Only this row's meta cell is redrawn — redrawing the table would take the focus out of the box.
  if (f === 'sku' && $('sof_meta_' + i)) {
    const b2b = soIsB2B(($('sof_channel') || {}).value), meta = b2b ? null : soSkuMeta(el.value);
    $('sof_meta_' + i).innerHTML = b2b ? soB2BMeta(el.value) : meta.html;
    if (!b2b && $('sof_img_' + i)) $('sof_img_' + i).innerHTML = soThumb(el.value);
    const tr = el.closest && el.closest('tr');
    if (tr && !b2b) tr.classList.toggle('bad', !!obUC(el.value) && !meta.ok);
  }
  if (f === 'sku' || f === 'qty') soFormTotals();
});
$('ptDlgBody').addEventListener('change', e => {
  const el = e.target.closest('[data-sof]'); if (!el) return;
  SOF.lines[+el.getAttribute('data-i')][el.getAttribute('data-sof')] = el.value;
});
$('ptDlgBody').addEventListener('click', e => {
  /* Order type is two buttons; the value the save reads is kept in sof_type. */
  const ty = e.target.closest('[data-softype]');
  if (ty && !ty.disabled) {
    if ($('sof_type')) $('sof_type').value = ty.getAttribute('data-softype');
    [...ty.parentNode.children].forEach(b => b.classList.toggle('on', b === ty));
    return;
  }
  /* The SKU table lives inside the order's own dialog, so this one replaces it with the quantity
   * dialog and the order is reopened underneath when that is done with. */
  const q = e.target.closest('[data-so-qty]');
  if (q) { const [id, sku] = q.getAttribute('data-so-qty').split('|'); return soQtyOpen(id, sku); }
  const del = e.target.closest('[data-sofdel]');
  if (del) {
    SOF.lines.splice(+del.getAttribute('data-sofdel'), 1);
    if (!SOF.lines.length) SOF.lines = [{ sku: '', qty: '', deliveryDate: '', orderTypeKey: 'regular', priority: '' }];
    soFormLines(); return;
  }
  const pg = e.target.closest('[data-sofpg]');
  if (pg) { SOF.page += +pg.getAttribute('data-sofpg'); soFormLines(); }
});

/* ---- lines from a file ---- */
function soTemplate() {
  if (soIsB2B(($('sof_channel') || {}).value)) {
    /* AN EXCEL FILE (19 Oct), so a picture can be pasted straight into the Image Link cell of its row — CSV holds no
     * pictures. The two example rows are examples: replace them. A blank SKU is given a code; Label and Customization
     * are No or the details; Delivery Date is DD-MM-YYYY. */
    const bytes = recipeXlsx([SO_B2B_COLS.map(c => c.t),
      ['Crate & Barrel', 'https://example.com/photo.jpg', 'RTC23-6060', 'Square Tablecloth', 'Indigo', '60x60', 'Yes - woven brand label at hem', 'Cotton cambric', 120, 'No', '10-11-2026'],
      ['Crate & Barrel', '(paste the picture here)', '', 'Napkin set of 4 with embroidery', 'Natural', '20x20', 'No', 'Linen', 300, 'Yes - logo embroidered in corner', '']],
      { name: 'B2B order', freeze: 3, cols: {} });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    a.download = 'b2b-order-lines.xlsx';
    a.click(); URL.revokeObjectURL(a.href);
    return;
  }
  ptDownload('sales-order-lines', [
    ['SKU', 'Qty', 'Priority', 'Order Type', 'Order Date', 'Delivery Date', 'Legacy Order ID'].map(csvCell).join(','),
    ['RPC72-1818', 100, 'P1', 'Regular', '25-05-2026', '10-06-2026', 'OLD-SYS-2041'].map(csvCell).join(','),
    ['CPCC004', 50, 'P3', 'New Development', '25-05-2026', '25-06-2026', ''].map(csvCell).join(','),
    [].join(','),
    ['Order Date must be the SAME on every row, and both dates are DD-MM-YYYY.'].map(csvCell).join(','),
    ['Order Type is "Regular" or "New Development". Priority is blank or P1-P4.'].map(csvCell).join(','),
    ['Legacy Order ID is your own reference only — this app always assigns the real order number.'].map(csvCell).join(','),
  ]);
}

const soNormType = v => {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return null;
  if (['regular', 'reg', 'r'].indexOf(s) >= 0) return 'regular';
  if (['new development', 'new dev', 'newdev', 'development', 'dev', 'nd'].indexOf(s) >= 0) return 'newdev';
  return null;
};

/** A file's priority cell: '' or P1 to P4; anything else null. */
function soFilePriority(raw) {
  const p = String(raw || '').trim().toUpperCase();
  return !p || /^P[1-4]$/.test(p) ? p : null;
}
/** A file's quantity cell: whole pieces, with or without thousands commas (1,000 · 1,00,000). Blank is 0; anything else null. */
function soFileQty(raw) {
  const t = String(raw == null ? '' : raw).trim();
  if (!t) return 0;
  return /^-?(\d+|\d{1,3}(,\d{2,3})*,\d{3})(\.0+)?$/.test(t) ? Number(t.replace(/,/g, '')) : null;
}

/** A file's date cell: DD-MM-YYYY, or the day count an .xlsx keeps a date as. ISO date, or null. */
const soFileDate = v => soParseDMY(/^\d{5}(\.\d+)?$/.test(String(v == null ? '' : v).trim()) ? spBulkDate(v, '') : v);

/** DD-MM-YYYY to ISO, with a real calendar check — 31-02-2026 is not a date. */
function soParseDMY(v) {
  if (v == null || String(v).trim() === '') return null;
  const s = String(v).trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const m = iso ? [s, iso[3], iso[2], iso[1]] : s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})$/);
  if (!m) return null;
  let d = +m[1], mo = +m[2], y = +m[3];
  if (m[3].length === 2) y += 2000;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

async function soBulkFile(file) {
  ptDlgMsg('Reading ' + file.name + '…');
  let rows;
  try { rows = await pkReadFile(file); }
  catch (e) { ptDlgMsg('Could not read that file: ' + (e.message || e), true); return; }
  if (soIsB2B(($('sof_channel') || {}).value)) return soB2BFile(file, rows);
  const head = (rows[0] || []).map(h => String(h || '').trim());
  const ix = {
    sku: colIdx(head.map(h => h.toLowerCase()), ['sku']),
    qty: colIdx(head.map(h => h.toLowerCase()), ['qty', 'quantity']),
    pr: colIdx(head.map(h => h.toLowerCase()), ['priority', 'priority tier']),
    ot: colIdx(head.map(h => h.toLowerCase()), ['order type', 'ordertype', 'type']),
    od: colIdx(head.map(h => h.toLowerCase()), ['order date', 'orderdate']),
    dd: colIdx(head.map(h => h.toLowerCase()), ['delivery date', 'deliverydate']),
    lg: colIdx(head.map(h => h.toLowerCase()), ['legacy order id', 'legacy order Id', 'legacy id']),
  };
  if (ix.sku < 0 || ix.qty < 0) { ptDlgMsg('That file has no SKU and Qty columns. Download the template to see the shape.', true); return; }

  const known = new Set((PTG.mdb || []).map(r => obUC(r.sku)));
  const onl = soIsOnl(($('sof_channel') || {}).value), newSkus = new Set();
  const parsed = [], errors = [], dates = new Set();
  let legacy = '';
  rows.slice(1).forEach((r, n) => {
    const at = i => (i >= 0 ? String(r[i] == null ? '' : r[i]).trim() : '');
    const sku = obUC(at(ix.sku)), qtyRaw = at(ix.qty), otRaw = at(ix.ot), odRaw = at(ix.od), ddRaw = at(ix.dd);
    if (!sku && !qtyRaw && !otRaw && !odRaw && !ddRaw) return;          // a blank row is not an error
    const row = 'Row ' + (n + 2) + ': ';
    if (at(ix.lg) && !legacy) legacy = at(ix.lg);
    if (!sku) { errors.push(row + 'no SKU.'); return; }
    const qty = soFileQty(qtyRaw);
    if (qty === null) { errors.push(row + 'the quantity for ' + sku + ' must be whole pieces, not "' + qtyRaw + '".'); return; }
    if (!qty) { errors.push(row + 'the quantity is zero or missing for ' + sku + '. Positive adds, negative subtracts.'); return; }
    const ot = soNormType(otRaw);
    if (!ot) { errors.push(row + 'order type must be "Regular" or "New Development" for ' + sku + (otRaw ? ', not "' + otRaw + '".' : ', and it is blank.')); return; }
    const od = soFileDate(odRaw);
    if (!od) { errors.push(row + 'the order date must be DD-MM-YYYY for ' + sku + (odRaw ? ', not "' + odRaw + '".' : ', and it is blank.')); return; }
    const dd = soFileDate(ddRaw);
    if (!dd) { errors.push(row + 'the delivery date must be DD-MM-YYYY for ' + sku + (ddRaw ? ', not "' + ddRaw + '".' : ', and it is blank.')); return; }
    /* ONLINE takes a SKU the master lacks — it goes on the Custom SKUs list when the order is saved (2026-09-30). */
    /* SAY WHAT THE MASTER HAS INSTEAD (Ravi, 24 Oct: "ye sabhi sku master data me h but it's showing not available" — the sheet
     * had RTCR296-110, the master RTCR296-110R; a round cloth's SKU ends in R). The near spelling is named, or the product's
     * sizes that are there; nothing is changed by itself — a wrong guess would order the wrong product. */
    if (!known.has(sku) && !onl) { errors.push(row + sku + ' is not in the master database' + soSkuHint(sku, known) + '.'); return; }
    if (!known.has(sku)) newSkus.add(sku);
    if (qty < 0 && soCurrentNetQty(sku, ot) <= 0) { errors.push(row + sku + ' has nothing on order to subtract from.'); return; }
    dates.add(od);
    const pr = soFilePriority(at(ix.pr));
    if (pr === null) { errors.push(row + 'priority for ' + sku + ' must be blank or P1 to P4, not "' + at(ix.pr) + '".'); return; }
    parsed.push({ sku, qty, deliveryDate: dd, orderTypeKey: ot, priority: pr });
  });
  /* MIXED ORDER DATES still reject the whole file — one order cannot carry two order dates, so there is no telling
   * which rows to keep. Every OTHER problem, a SKU the master lacks included, is now a PER-ROW problem: that row is
   * left out and named in a downloaded error file, and every row that did pass still loads as the order (Ravi, 1 Dec:
   * "jo masterdata me available h unka sales order create ho jay" — a part-loaded order, with the misses named in a
   * file to fix and re-upload, beats none at all). */
  if (dates.size > 1) { ptDlgMsg('Nothing was loaded. Every row must carry the same order date. This file has ' + dates.size + ': ' + [...dates].sort().join(', ') + '.', true); return; }
  if (errors.length) soDownloadUploadErrors(errors);
  if (!parsed.length) { ptDlgMsg(errors.length ? `Nothing was loaded — every row had a problem (${nf(errors.length)}), downloaded as an error file.` : 'That file has no usable rows.', true); return; }

  if (dates.size === 1) $('sof_date').value = [...dates][0];
  if (legacy) $('sof_legacy').value = legacy;
  const real = SOF.lines.filter(l => String(l.sku || '').trim()).length;
  SOF.lines = real && confirm(`Add ${nf(parsed.length)} line(s) to the ${nf(real)} already here?\n\nOK adds them. Cancel replaces everything.`)
    ? SOF.lines.filter(l => String(l.sku || '').trim()).concat(parsed)
    : parsed;
  SOF.page = 0;
  soFormLines(); soIdPreview();
  ptDlgMsg(`Loaded ${nf(parsed.length)} line(s) from ${file.name}.`
    + (errors.length ? ` ${nf(errors.length)} row(s) had a problem and were left out — downloaded as an error file.` : '')
    + (newSkus.size ? ` ${nf(newSkus.size)} SKU(s) are not in the master — they go on the Custom SKUs list when the order is saved.` : ''));
}
/** The rows an upload left out, as a CSV: Row, Problem (the same wording shown on screen, one row of the file per line). */
function soDownloadUploadErrors(errors) {
  const rows = [['Row', 'Problem'].map(csvCell).join(',')];
  errors.forEach(e => { const m = /^Row (\d+): ([\s\S]*)$/.exec(e); rows.push([m ? m[1] : '', m ? m[2] : e].map(csvCell).join(',')); });
  ptDownload('sales-order-upload-errors', rows);
}

/**
 * Read a B2B sheet into lines. Columns by name; anything the sheet has beyond them is kept on the line.
 * One bad row rejects the file, as every other upload here does.
 */
function soB2BRows(rows) {
  const head = (rows[0] || []).map(h => String(h == null ? '' : h).trim());
  const low = head.map(h => h.toLowerCase());
  const at = {};
  SO_B2B_COLS.forEach(c => {
    let i = low.indexOf(c.t.toLowerCase());
    if (i < 0) for (const a of c.alias) { i = low.indexOf(a); if (i >= 0) break; }
    if (i < 0 && c.k === 'customization') i = low.findIndex(h => h.indexOf('custom') === 0);
    if (i >= 0) at[c.k] = i;
  });
  if (at.qty == null || (at.sku == null && at.itemName == null))
    return { err: 'That file needs a Qty column and a SKU or Article column. Download the B2B template to see the shape.' };
  const used = new Set(Object.values(at));
  const extraCols = head.map((h, i) => [h, i]).filter(([h, i]) => h && !used.has(i));
  const lines = [], errors = [];
  rows.slice(1).forEach((r, n) => {
    const cell = k => (at[k] == null ? '' : String(r[at[k]] == null ? '' : r[at[k]]).trim());
    if (!r.some(v => String(v == null ? '' : v).trim())) return;
    const where = 'Row ' + (n + 2) + ': ';
    const sku = obUC(cell('sku')), item = cell('itemName'), qtyRaw = cell('qty');
    if (!sku && !item) { errors.push(where + 'no SKU and no item name.'); return; }
    const qty = Number(qtyRaw);
    if (!(qty > 0) || !Number.isInteger(qty)) { errors.push(where + `the quantity for ${sku || item} must be a whole number above 0${qtyRaw ? ', not "' + qtyRaw + '"' : ''}.`); return; }
    let dd = '';
    if (cell('deliveryDate')) { dd = soFileDate(cell('deliveryDate')); if (!dd) { errors.push(where + `the delivery date for ${sku || item} must be DD-MM-YYYY, not "${cell('deliveryDate')}".`); return; } }
    const extra = {};
    extraCols.forEach(([h, i]) => { const v = String(r[i] == null ? '' : r[i]).trim(); if (v) extra[h] = v; });
    const line = { sku, qty, deliveryDate: dd || '', orderTypeKey: ($('sof_type') || {}).value || 'regular', priority: '' };
    if (r.r) line.__row = r.r;          // the sheet's row number: a picture in that row belongs to this line
    ['brand', 'img', 'itemName', 'subtype', 'color', 'label', 'material', 'size', 'customization'].forEach(k => { const v = cell(k); if (v) line[k] = v; });
    if (line.img && !/^(https?:|data:)/i.test(line.img)) delete line.img;    // words in the picture cell are not a link
    if (line.img) { const lk = soImgLink(line.img); line.img = lk.url; if (lk.page) line.imgPage = true; }
    if (Object.keys(extra).length) line.extra = extra;
    lines.push(line);
  });
  return { lines, errors, imgCol: at.img };
}
async function soB2BFile(file, rows) {
  const got = soB2BRows(rows);
  if (got.err) { ptDlgMsg(got.err, true); return; }
  if (got.errors.length) { ptDlgMsg('Nothing was loaded. ' + got.errors.slice(0, 6).join(' ') + (got.errors.length > 6 ? ' …and ' + nf(got.errors.length - 6) + ' more problem(s).' : ''), true); return; }
  if (!got.lines.length) { ptDlgMsg('That file has no usable rows.', true); return; }
  /* PICTURES PASTED IN THE SHEET (Ravi, 19 Oct): a line with no Image Link takes the picture in its own row. One per
   * row; two in a row, the one in the Image Link column wins. They are saved with the order (b2bImgSave). */
  let picN = 0, picBad = 0, picLoose = 0;
  if (/\.xlsx$/i.test(file.name || '') && typeof pkXlsxPictures === 'function' && file.arrayBuffer) {
    let pics = [];
    try { pics = await pkXlsxPictures(new Uint8Array(await file.arrayBuffer())); } catch (e) { pics = []; }
    if (pics.length) {
      ptDlgMsg(`Reading ${nf(pics.length)} picture(s) from the sheet…`);
      const byRow = new Map();
      pics.forEach(p => { const was = byRow.get(p.row); if (!was || (got.imgCol != null && p.col === got.imgCol && was.col !== got.imgCol)) byRow.set(p.row, p); });
      const lineRows = new Set(got.lines.map(l => l.__row));
      picLoose = [...byRow.keys()].filter(r => !lineRows.has(r)).length;
      for (const l of got.lines) {
        const p = l.__row && byRow.get(l.__row);
        if (!p || (String(l.img || '').trim() && !l.imgPage)) continue;     // a real link wins; a page link gives way to the picture
        const d = await soImgShrink(p.bytes, p.ext);
        if (d) { l.imgData = d; picN++; if (l.imgPage) { l.img = ''; delete l.imgPage; } } else picBad++;
      }
    }
  }
  /* PAGE LINKS → PICTURES (19 Oct): the backend reads a kommodo / imgur / ibb page and hands back the picture on it. */
  let pageFixed = 0;
  const pages = [...new Set(got.lines.filter(l => l.imgPage && l.img).map(l => l.img))];
  if (pages.length && typeof prGet === 'function' && typeof PRAPI !== 'undefined' && PRAPI && PRAPI.url) {
    ptDlgMsg(`Finding the pictures behind ${nf(pages.length)} page link(s)…`);
    for (let i = 0; i < pages.length; i += 40) {
      try {
        const d = await prGet({ piclinks: pages.slice(i, i + 40).join('|') });
        got.lines.forEach(l => { const to = l.imgPage && d && d.d && d.d[l.img]; if (to) { l.img = to; delete l.imgPage; pageFixed++; } });
      } catch (e) { /* left as page links; the message below says so */ }
    }
  }
  const real = SOF.lines.filter(l => String(l.sku || l.itemName || '').trim()).length;
  SOF.lines = real && confirm(`Add ${nf(got.lines.length)} line(s) to the ${nf(real)} already here?\n\nOK adds them. Cancel replaces everything.`)
    ? SOF.lines.filter(l => String(l.sku || l.itemName || '').trim()).concat(got.lines) : got.lines;
  SOF.page = 0;
  soFormLines(); soIdPreview();
  const known = new Set((PTG.mdb || []).map(r => obUC(r.sku)));
  const fresh = got.lines.filter(l => !l.sku || !known.has(l.sku)).length;
  ptDlgMsg(`Loaded ${nf(got.lines.length)} line(s) from ${file.name}.` + (fresh ? ` ${nf(fresh)} are not in the Master Database and go on the Custom SKUs list when you save.` : '')
    + (picN ? ` ${nf(picN)} picture(s) taken from the sheet — they are kept when you save.` : '')
    + (picBad ? ` ${nf(picBad)} picture(s) could not be read — paste them as JPG or PNG.` : '')
    + (picLoose ? ` ${nf(picLoose)} picture(s) sit on a row with no order line and were left out.` : '')
    + (pageFixed ? ` ${nf(pageFixed)} page link(s) were turned into their picture.` : '')
    + (got.lines.some(l => l.imgPage) ? ` ${nf(got.lines.filter(l => l.imgPage).length)} Image Link(s) open a web page, not a picture (e.g. kommodo.ai/i/…) — they will show no picture. Open one, right-click the picture → Copy image address, and put that in the sheet instead (or paste the picture itself into the row).` : ''),
    !!picBad || got.lines.some(l => l.imgPage));
}

/* ---- saving ---- */
/* WRONG ENTRIES ON THE ORDER FORM (28 Nov 2026, "test all the possible errors of this screen"). Errors: loud — the form says
 * what is wrong and nothing is saved; the two questions (a very big line, the same line twice) save on OK. */
/** A line with something on it but no SKU or no quantity used to be left out of the saved order without a word. An empty row
 *  is still ignored. A B2B line may have a name instead of a SKU (it is given one once it has a quantity). A 0 the order
 *  already holds (Change quantity cuts a line to 0) passes. */
function soHalfLineErr(rawLines, b2b, existing) {
  const held = new Set(soLines(existing || {}).map(l => obUC(l.sku)));
  return rawLines.map((l, i) => {
    const sku = obUC(l.sku), name = String(l.itemName || '').trim(), typed = String(l.qty == null ? '' : l.qty).trim(), qty = parseFloat(typed) || 0;
    if (!sku && !typed && !name) return '';
    if (!sku && !(b2b && name)) return `Line ${i + 1}: the quantity ${typed} has no SKU. Type the SKU, or remove the line.`;
    if (!sku && qty < 0) return `Line ${i + 1} (${name}): a B2B line is a quantity to make — type a quantity above 0.`;   // 4
    return qty || (typed && Number(typed) === 0 && held.has(sku)) ? '' : `Line ${i + 1} (${sku || name}): type a quantity, or remove the line.`;
  }).find(Boolean) || '';
}
/** The sale month cannot be before the month of the order. One the order already had is left alone. */
function soSaleMonthErr(month, orderDate, existing) {
  const m = String(month || '').trim();
  if (!m || (existing && existing.saleMonth === m) || m >= String(orderDate).slice(0, 7)) return '';
  const words = x => `${x.slice(5, 7)}-${x.slice(0, 4)}`;
  return `Sale month ${words(m)} is before the order's month ${words(String(orderDate))}. Pick that month or a later one.`;
}
/** Minus lines may take off no more than is on approved orders for that SKU and type (-9,99,999 was saved on a few pieces). */
function soTakeErr(lines, skipId) {
  const take = new Map();
  lines.filter(l => l.qty < 0).forEach(l => { const k = l.sku + '|' + l.orderTypeKey; take.set(k, (take.get(k) || 0) - l.qty); });
  for (const [k, n] of take) {
    const [sku, type] = k.split('|'), on = soCurrentNetQty(sku, type, skipId);
    if (n > on) return `${sku}: ${nf(n)} pieces cannot be taken off — only ${nf(Math.max(0, on))} are on approved orders.`;
  }
  return '';
}
/** A question when one SKU sits on two lines of the same type and delivery date, or ''. */
function soTwiceAsk(lines) {
  const seen = new Set(), twice = new Set();
  lines.forEach(l => { const k = [l.sku, l.orderTypeKey, l.deliveryDate].join('|'); if (seen.has(k)) twice.add(l.sku); seen.add(k); });
  return twice.size ? `${[...twice].slice(0, 5).join(', ')} is on more than one line with the same delivery date. Save both lines?` : '';
}

/** The question before an order is cut below what a printer was already asked for (28 Nov: cut to 5, the printer's order
 *  stayed at 998). Nothing is changed at the printer: PPC does that. '' when no printer holds more. */
function soPrinterAsk(orderNo, sku, to) {
  const v = typeof ordVendorOf === 'function' ? ordVendorOf(orderNo, sku) : null;
  if (!v && (typeof VO === 'undefined' || VO.rows == null)) console.warn('[printer holds more] no printer figures read for ' + sku + ' on ' + orderNo);
  return v && v.given > to ? `The printer already has an order for ${nf(v.given)} pcs of ${sku}, and this makes the order ${nf(to)}. The printer's order does not change by itself: tell PPC. Go on?` : '';
}

/* THE NUMBER AND DATE RULES, WHERE AN ORDER STARTS (Ravi, 27 Nov 2026: a draft saved with the year 0008, delivery in 2099 and
 * 2.5 pieces — PPC plans from these orders). For everybody since 28 Nov, with the same words as the PPC forms: pieces whole (a
 * minus line, which takes from an existing order, stays allowed); the order date today or up to 60 days back; delivery dates
 * from today to a year ahead. A date the order already had is left alone. '' or what to fix. */
function soEntryErr(rawLines, existing, orderDate, delivery) {
  const had = existing || {}, oldDates = new Set(soLines(had).map(l => l.deliveryDate).concat(had.deliveryDate).filter(Boolean));
  const dateErr = ptDateErr(orderDate, 'Order date', 'done', had.orderDate);
  if (dateErr) return dateErr;
  const deliveryErr = (d, label) => (!d || oldDates.has(d)) ? '' : ptDateErr(d, label, 'plan');   // from today on, so never before the order date
  const headErr = deliveryErr(delivery, 'Delivery date');
  if (headErr) return headErr;
  return rawLines.map((l, i) => {
    const qty = String(l.qty == null ? '' : l.qty).trim(), name = obUC(l.sku) || String(l.itemName || '').trim() || `Line ${i + 1}`;
    return (qty ? ptNumErr(qty.replace(/^-/, ''), `${name} · Quantity`, 'pcs', true) : '') || deliveryErr(l.deliveryDate, `${name} · Delivery date`);
  }).find(Boolean) || '';
}
/** One "is that right?" for the whole order, naming the first big line; '' when no line is above the big figure. */
function soBigAsk(lines) {
  const big = lines.filter(l => ptNumBig(Math.abs(l.qty), l.sku, 'pcs'));
  if (!big.length) return '';
  return ptNumBig(Math.abs(big[0].qty), big[0].sku, 'pcs') + (big.length > 1 ? ` (${big.length - 1} more line(s) are as big.)` : '');
}
async function soFormSave(place) {
  const orderDate = $('sof_date').value || '';
  if (!orderDate) return 'Pick the order date.';
  const channel = String($('sof_channel').value || '').trim().toUpperCase();
  if (!channel) return 'Pick the channel this order came in on.';
  const headerType = $('sof_type').value || 'regular';

  const b2b = soIsB2B(channel);
  const known = new Set((PTG.mdb || []).map(r => obUC(r.sku)));
  /* A B2B LINE WITH NO CODE IS GIVEN ONE, and keeps it: it is written back onto the form, so saving
   * twice does not mint twice. */
  if (b2b) {
    const minted = new Set();
    SOF.lines.forEach(l => {
      if (obUC(l.sku) || !String(l.itemName || '').trim() || !(parseFloat(l.qty) > 0)) return;
      l.sku = soB2BMint(l.brand, [...minted, ...SOF.lines.map(x => obUC(x.sku))]);
      minted.add(l.sku);
    });
  }
  const existing = (SOX.rows || []).find(x => x._id === SOF.id) || null;
  if (existing && !soCanEdit(existing)) return 'This order is no longer yours to change.';
  const halfDone = soHalfLineErr(SOF.lines, b2b, existing);
  if (halfDone) return halfDone;
  const lines = SOF.lines.map(l => Object.assign({
    sku: obUC(l.sku), qty: parseFloat(l.qty) || 0, deliveryDate: l.deliveryDate || '',
    orderTypeKey: (l.orderTypeKey === 'newdev' || l.orderTypeKey === 'regular') ? l.orderTypeKey : headerType,
    priority: /^P[1-4]$/.test(l.priority || '') ? l.priority : '',
  }, b2b ? SO_B2B_KEYS.reduce((a, k) => { if (l[k] != null && l[k] !== '' && !(k === 'extra' && !Object.keys(l[k] || {}).length)) a[k] = k === 'extra' ? l[k] : String(l[k]).trim(); return a; }, {}) : {}))
    .filter(l => l.sku && l.qty !== 0);
  if (!lines.length) return b2b ? 'Add at least one line with a SKU or an item name, and a quantity.' : 'Add at least one line with a SKU and a quantity that is not zero.';
  if (b2b && lines.some(l => l.qty < 0)) return 'A B2B line is a quantity to make — it cannot be negative.';

  /* B2B: a code the master does not know is a new item for the Custom SKUs list, not a mistake. */
  const onl = soIsOnl(channel);
  const bad = (b2b || onl) ? [] : [...new Set(lines.filter(l => !known.has(l.sku)).map(l => l.sku))];
  if (bad.length) return `Not in the master database: ${bad.slice(0, 8).join(', ')}${bad.length > 8 ? ` and ${bad.length - 8} more` : ''}. Fix or remove those lines.`;
  /* A key with a dot or a slash in it cannot be written to this database at all. Better said here
   * than as a failed write halfway through the order book. */
  const unwritable = [...new Set(lines.filter(l => /[.$#\[\]\/]/.test(l.sku)).map(l => l.sku))];
  if (unwritable.length) return `These SKUs contain a character the production database cannot use in a key: ${unwritable.join(', ')}.`;
  const negBad = [...new Set(lines.filter(l => l.qty < 0 && soCurrentNetQty(l.sku, l.orderTypeKey, existing && existing._id) <= 0).map(l => l.sku))];
  if (negBad.length) return `A negative line subtracts from an existing order, and these have nothing on order: ${negBad.join(', ')}.`;

  const entryErr = soEntryErr(SOF.lines, existing, orderDate, $('sof_delivery').value || '')
    || soSaleMonthErr(($('sof_smonth') || {}).value, orderDate, existing) || soTakeErr(lines, existing && existing._id);
  if (entryErr) return entryErr;
  const ask = [soBigAsk(lines), soTwiceAsk(lines)].filter(Boolean).join('\n');
  if (ask && !confirm(ask)) return 'Not saved — change the lines, then save.';
  const now = new Date().toISOString();
  const rec = existing ? Object.assign({}, existing) : { _id: '', createdAt: now, createdBy: ME.email };

  const oldId = existing ? existing._id : '';
  const mayRenumber = !existing || soStatus(existing) === 'draft' || soStatus(existing) === 'returned';
  /* AIR or SEA: asked of an Amazon order before it gets a number (16 Oct). */
  /* A placed order keeps the mode its number carries — the number does not move, so neither does AIR / SEA (17 Oct: an
   * approved -AIR order edited to SEA kept -AIR in its number but said SEA beside it). */
  const mode = !soNeedsMode(channel) ? '' : !mayRenumber ? (soModeOf(oldId) || String(existing.shipMode || '').toUpperCase())
    : String(($('sof_mode') || {}).value || '').toUpperCase();
  if (soNeedsMode(channel) && !SO_MODES.includes(mode) && mayRenumber) return 'Pick how this Amazon order ships — AIR or SEA. It goes at the end of the order number.';
  const wantPfx = channel + '-' + soDateTag(orderDate) + '-';
  if (!existing) rec._id = soGenId(channel, orderDate, '', mode);
  else if (mayRenumber && (obUC(oldId).indexOf(wantPfx) !== 0 || soModeOf(oldId) !== mode)) rec._id = soGenId(channel, orderDate, oldId, mode);
  if (!rec._id) return 'Could not work out the order number — check the channel and the order date.';
  /* ON THE ORDER BOOK, THE NUMBER STAYS (17 Oct: AMZ-17102026-02-AIR became -SEA while its 12 PPC plans, 3 print orders and
   * 3 vendor orders kept -AIR — every one of them is keyed by the order number). Once any line is on the order book, PPC,
   * printers and the floor may be working to it; a new number would leave their papers behind. */
  if (existing && rec._id !== oldId && (PTG.ob || []).some(r => r && obUC(r.orderNo) === obUC(oldId)))
    return `${oldId} is already on the order book — PPC, the printers and the floor work to that number, so it cannot change now (AIR / SEA, channel and date stay as they are). Ask an admin to move the order and its plans together.`;
  if (rec._id !== oldId) rec._id = await soFreeId(rec._id, channel, orderDate, oldId, mode);
  if (mode) rec.shipMode = mode; else if (mayRenumber) delete rec.shipMode;

  rec.channel = channel;
  rec.orderDate = orderDate;
  rec.legacyOrderId = String($('sof_legacy').value || '').trim();
  rec.orderTypeKey = headerType;
  rec.deliveryDate = $('sof_delivery').value || '';
  /* SALE MONTH (Ravi, 18 Oct: "kis mahine ke liye sale projection kar rahe h wo bhi add kar sake"): YYYY-MM, or none. */
  { const sm = String(($('sof_smonth') || {}).value || '').trim(); if (/^\d{4}-\d{2}$/.test(sm)) rec.saleMonth = sm; else delete rec.saleMonth; }
  // A date on any line makes the whole order per-line; the approver confirms it either way.
  rec.deliveryMode = lines.some(l => l.deliveryDate) ? 'lines' : (existing && existing.deliveryMode ? existing.deliveryMode : 'complete');
  rec.lines = lines;
  rec.buyerEmail = existing ? existing.buyerEmail : ME.email;
  rec.buyerName = existing ? existing.buyerName : (ME.email || '').split('@')[0];
  /* A PLACED ORDER STAYS PLACED (Ravi, 26 Nov, PPC test: an admin's Save on an approved order turned it back into a Draft, silently,
   * while PPC and the floor worked to it). Save keeps its status; Return to buyer is the way back. For everybody since 28 Nov. */
  const keepPlaced = !place && existing && !['draft', 'returned'].includes(soStatus(existing));
  const drift = keepPlaced && soStatus(existing) === 'approved' ? soQtyDrift(existing, lines) : '';
  if (drift) return `${existing._id} is approved and on the order book — Save cannot change its quantities or SKUs (${drift}). Use Change quantity on the order, which moves the order book with it, or Return to buyer.`;
  rec.status = place ? 'submitted' : (keepPlaced ? existing.status : 'draft');
  if (place) { rec.submittedAt = now; rec.saRemarks = ''; }
  rec.updatedAt = now;

  /* ONE SAVE (28 Nov, ERP backend E2): the order, the removal of its old number (a renumbered draft) and its lines'
   * priority tags go in ONE ptPatch, so ERP data saves all of them or none. Before, three saves one after another: a
   * failure between them left the same order under two numbers, or the tags lost. ptPatch copies the old-numbered
   * record to the recycle bin first, as ptDelete did. Priority tags are a SKU-wide master, not a property of the line. */
  const renumbered = !!(oldId && oldId !== rec._id);
  const one = { ['pt_salesOrders/' + rec._id]: rec };
  if (renumbered) one['pt_salesOrders/' + oldId] = null;
  lines.forEach(l => { if (l.priority) one['pt_skuPriority/' + l.sku] = l.priority; });
  await ptPatch(one);
  if (renumbered) SOX.rows = (SOX.rows || []).filter(s => s._id !== oldId);
  const i = (SOX.rows || []).findIndex(s => s._id === rec._id);
  if (i >= 0) SOX.rows[i] = rec; else SOX.rows = (SOX.rows || []).concat(rec);
  SOF.id = rec._id;
  /* NEW B2B ITEMS go on the Custom SKUs list, once each, with what the buyer said about them. One
   * already on the list is left as it is — somebody may have completed it. */
  /* customUnread (2026-10-01): a SKU whose Custom SKUs entry could not be READ is not written — writing blind put
   * blank fields over an entry somebody else had just completed. The order still saves; the message says to retry. */
  let customAdded = 0, customUnread = 0;
  if (b2b) {
    const fresh = new Map();
    lines.forEach(l => { if (!known.has(l.sku) && !fresh.has(l.sku)) fresh.set(l.sku, l); });
    if (fresh.size) {
      const patch = {};
      const nowIso = new Date().toISOString();
      for (const [sku, l] of fresh) {
        let was = null;
        try { was = await ptGet('pt_customSkus/' + sku); } catch (e) { customUnread++; continue; }
        if (was && typeof was === 'object' && Object.keys(was).length) continue;
        /* THE MATCH IS ONLY A GUESS. A buyer's Article text that matches nothing yet in the master (a product
         * line this app has never carried before, e.g. "Tote Bag") used to leave articleType blank — worse than
         * useless, since the rest of production keys off it. The buyer's own words are what the article and
         * subtype actually are, so they are kept as typed when nothing in the master already matches (Ravi,
         * 9 Dec: "b2b template se custom sku me data feed hona chahiye" — RTBE327-40X38X18 and its siblings,
         * a Tote Bag the master had never seen, went on the list with both fields empty). */
        const art = (typeof ptArticleNamed === 'function' ? ptArticleNamed(l.itemName) : '') || String(l.itemName || '').trim();
        const subtype = String(l.subtype || '').trim();
        const tcCut = typeof ptTcCutReq === 'function' ? ptTcCutReq(art, subtype || l.itemName) : null;
        patch['pt_customSkus/' + sku] = {
          sku, articleType: art, subtype, color: l.color || '', size: l.size || '',
          brand: l.brand || '', packOf: '', fabric: '', cuttingRequired: tcCut == null ? true : tcCut, consumption: 0,
          isZip: false, chainLength: null, zipQty: null, isRuffle: false, ruffleMeters: null, ruffleFabric: '',
          fillerFabricRequired: false, standardFillingQty: null, inventoryValuationPrice: 0,
          imageUrl: l.img || '', isCustom: true,
          fromB2B: true, b2bOrder: rec._id, shopName: l.itemName || '', material: l.material || '',
          label: l.label || '', customization: l.customization || '',
          addedBy: ME.email, addedAt: nowIso,
        };
      }
      if (Object.keys(patch).length) {
        try { await ptPatch(patch); customAdded = Object.keys(patch).length; }
        catch (e) { /* the order is saved; say so below rather than lose it */ customAdded = -1; }
      }
    }
  }
  /* PICTURES FROM THE SHEET (19 Oct): kept once per SKU in Firestore (b2bImgSave). A line with an Image Link keeps its link. */
  let picSaved = 0, picFail = 0;
  if (b2b) {
    const inOrder = new Set(lines.map(l => l.sku));
    const todo = SOF.lines.filter(l => l.imgData && !l.imgSaved && inOrder.has(obUC(l.sku)) && !String(l.img || '').trim());
    if (todo.length) {
      const r = await b2bImgSave(todo.map(l => ({ sku: obUC(l.sku), d: l.imgData })), rec._id);
      picSaved = r.saved; picFail = r.failed;
      todo.forEach(l => { if (r.ok.has(obUC(l.sku))) l.imgSaved = true; });
    }
  }
  /* NEW ONLINE ITEMS go on the Custom SKUs list the same way, described by their look-alikes. */
  if (onl) {
    const fresh = [...new Set(lines.filter(l => !known.has(l.sku)).map(l => l.sku))];
    const patch = {}, nowIso = new Date().toISOString();
    for (const sku of fresh) {
      let was = null;
      try { was = await ptGet('pt_customSkus/' + sku); } catch (e) { customUnread++; continue; }
      if (was && typeof was === 'object' && Object.keys(was).length) continue;
      const g = soGuessOf(sku);
      patch['pt_customSkus/' + sku] = {
        sku, articleType: g.articleType, subtype: g.subtype, color: g.color, size: g.size,
        brand: '', packOf: '', fabric: '', cuttingRequired: true, consumption: 0,
        isZip: false, chainLength: null, zipQty: null, isRuffle: false, ruffleMeters: null, ruffleFabric: '',
        fillerFabricRequired: false, standardFillingQty: null, inventoryValuationPrice: 0, imageUrl: '', isCustom: true,
        fromOnline: true, onlineOrder: rec._id, addedBy: ME.email, addedAt: nowIso,
      };
    }
    if (Object.keys(patch).length) {
      try { await ptPatch(patch); customAdded = Object.keys(patch).length; }
      catch (e) { customAdded = -1; }
    }
  }
  renderSox();
  $('sxMsg').className = 'muted';
  $('sxMsg').textContent = place
    ? `${rec._id} placed — it is now waiting for approval, and nothing is in the order book until then.`
    : keepPlaced ? `${rec._id} saved — it stays ${soStatus(rec)}, as it was.`
    : `${rec._id} saved as a draft. It is not in production until it is placed and approved.`;
  if (customAdded > 0) $('sxMsg').textContent += ` ${nf(customAdded)} new item(s) went on the Custom SKUs list${onl ? '' : ' with their brand'} — complete them in Master Database → Custom SKUs.`;
  if (customAdded < 0 || customUnread) { $('sxMsg').className = 'err'; $('sxMsg').textContent += ' The new items could NOT be put on the Custom SKUs list — save again to retry.'; }
  if (picSaved) $('sxMsg').textContent += ` ${nf(picSaved)} picture(s) from the sheet kept.`;
  if (picFail) { $('sxMsg').className = 'err'; $('sxMsg').textContent += ` ${nf(picFail)} picture(s) could NOT be kept — save again to retry.`; }
  return '';
}

async function soDeleteOrder(id) {
  const o = (SOX.rows || []).find(x => x._id === id); if (!o) return 'That order is gone already.';
  if (!ME.admin) return 'Only an admin can delete a sales order.';
  await ptDelete('pt_salesOrders/' + id);
  SOX.rows = (SOX.rows || []).filter(s => s._id !== id);
  renderSox();
  $('sxMsg').className = soStatus(o) === 'approved' ? 'err' : 'muted';
  /* Deleting the order does NOT unwind the order book. Saying so is the difference between a
   * tidy-up and a silent hole in the caps. */
  $('sxMsg').textContent = `${id} deleted.` + (soStatus(o) === 'approved'
    ? ' It was approved, so its order-book lines are still there and production can still work against them — remove those in the Order Console if that is what you meant.'
    : '');
  return '';
}

/* ---- review: approve into production, or send it back ---- */
function soReview(id) {
  const o = (SOX.rows || []).find(x => x._id === id); if (!o) return;
  if (!ME.admin) return;
  if (!soPopupAllowed('so.dlg.review')) return;
  const w = soWork(), s = soSummary(o, w);
  const perLine = o.deliveryMode === 'lines' || o.deliveryMode === 'partial';
  ptOpenDialog({
    title: 'Review ' + o._id,
    subtitle: `${o.channel || ''}  ·  ${o.buyerName || o.buyerEmail || ''}  ·  raised ${o.orderDate || '—'}`,
    note: `${nf(s.skus)} SKU(s) · ${nf(s.qty)} piece(s). Approving writes one order-book line per SKU, `
      + 'and from that moment every cap in this app measures against them.'
      + (soStatus(o) === 'approved' ? ' This order is already approved; approving again only fills in lines that are missing.' : ''),
    html: `<div class="ptgrid" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">
        <label>Delivery<select id="sor_mode">
          <option value="complete"${perLine ? '' : ' selected'}>One date for the whole order</option>
          <option value="lines"${perLine ? ' selected' : ''}>The date already on each line</option>
        </select></label>
        <label>That date<input id="sor_date" type="date" value="${esc(o.deliveryDate || '')}"></label>
        <label style="grid-column:1/-1">Remarks<input id="sor_remarks" type="text"
          value="${esc(o.saRemarks || '')}" placeholder="Required to send it back; optional to approve"></label>
      </div>
      <div class="xlwrap" style="max-height:34vh;border:1px solid var(--line);border-radius:10px;margin-top:10px">
        <table class="xl"><thead><tr><th>SKU</th><th${soPart('so.dlg.review.col.image')}>Image</th>${soIsB2B(o.channel) ? '<th>Brand</th><th>Article</th><th>Subtype</th><th>Color</th><th>Size</th><th>Label</th><th>Material</th><th>Customization</th>' : ''}<th class="num">Qty</th><th>Delivery</th><th${soPart('so.dlg.review.col.inBook')}>In order book</th></tr></thead>
        <tbody>${s.groups.slice(0, 300).map(g => { const bl = soIsB2B(o.channel) ? (soLines(o).find(x => obUC(x.sku) === obUC(g.sku)) || {}) : null; return `<tr><td style="font-family:ui-monospace,monospace;text-align:left">${esc(g.sku)}${bl && !(PTG.mdb || []).some(m => obUC(m.sku) === obUC(g.sku)) ? '<div style="font-size:10px;color:#7f6000">custom SKU</div>' : ''}</td>`
          + soMarkTd(bl && bl.img ? ptImgCellSrc(g.sku, bl.img) : ptImgCell(g.sku), 'so.dlg.review.col.image')
          + (bl ? ['brand', 'itemName', 'subtype', 'color', 'size', 'label', 'material', 'customization'].map(k => `<td style="text-align:left;white-space:normal;max-width:180px;font-size:12px">${esc(bl[k] || '') || '<span class="muted">—</span>'}</td>`).join('') : '')
          + `<td class="num" style="font-weight:700">${nf(g.qty)}</td>`
          + `<td>${esc(g.delivery) || '<span class="muted">—</span>'}</td>`
          + `<td${soPart('so.dlg.review.col.inBook')}>${g.inBook ? '<span class="pill pill-ok">already</span>' : '<span class="muted">will be added</span>'}</td></tr>`; }).join('')}</tbody>
      </table></div>`
      + (s.groups.length > 300 ? `<div class="muted" style="margin-top:8px;font-size:12px">Showing the first 300 of ${nf(s.groups.length)} SKUs. All of them are approved.</div>` : ''),
    onSave: () => soApproveAsk(o._id),
    saveLabel: 'Approve into production',
    alt: { label: 'Send back to the buyer', run: () => soReturnRun(o._id) },
  });
  soDlgButtonOff('ptDlgSave', 'so.dlg.review.btn.approve');
  soDlgButtonOff('ptDlgAlt', 'so.dlg.review.btn.sendBack');
  ptImgFill(s.groups.slice(0, 300).map(g => g.sku), false, ptImgPatch);
}

async function soReturnRun(id) {
  /* Sending an approved order back takes work off the floor, which is the same decision as putting
   * it there. One grant for both. */
  if (!soCanApprove()) return SO_NO_APPROVE;
  const o = (SOX.rows || []).find(x => x._id === id); if (!o) return 'That order is gone.';
  const remarks = String($('sor_remarks').value || '').trim();
  if (!remarks) return 'Say what the buyer needs to change — that remark is the whole point of sending it back.';
  const now = new Date().toISOString();
  const next = Object.assign({}, o, { status: 'returned', saRemarks: remarks, reviewedAt: now, reviewedBy: ME.email });
  await ptPut('pt_salesOrders/' + id, next);
  SOX.rows = (SOX.rows || []).map(s => (s._id === id ? next : s));
  renderSox();
  $('sxMsg').className = 'muted';
  $('sxMsg').textContent = `${id} sent back to ${next.buyerName || next.buyerEmail || 'the buyer'}. Nothing has gone into production.`;
  return '';
}

/** What the review window says, read once: the stock pop-up (approve-stock-check.js) opens over it before the order is approved. */
const soApproveForm = () => ({ mode: $('sor_mode').value, date: $('sor_date').value, remarks: String($('sor_remarks').value || '').trim() });

/** The order's lines with the delivery dates they are approved with: { lines } or { err }. form: soApproveForm(). */
function soApproveLines(o, form) {
  const lines = soLines(o).slice();
  if (form.mode !== 'complete') {
    const missing = lines.filter(l => !l.deliveryDate).length;
    return missing ? { err: `${nf(missing)} line(s) have no delivery date, so there is nothing to approve them against.` } : { lines };
  }
  if (!form.date) return { err: 'Set the delivery date for the order, or switch to the date already on each line.' };
  /* The date rule at approval (Ravi, 27 Nov; for everybody since 28 Nov): a delivery date newly set here is from today on. */
  const dateErr = ptDateErr(form.date, 'Delivery date', 'plan', o.deliveryDate);
  if (dateErr) return { err: dateErr };
  return { lines: lines.map(l => Object.assign({}, l, { deliveryDate: form.date })) };
}

/** The SKUs approving adds to the order book, one per SKU with its pieces summed: [{ sku, qty }]. A SKU the book already has
 *  for this order is left out, so approving twice adds nothing. */
function soBookAdds(o, lines) {
  const per = new Map();
  lines.forEach(l => { const s = obUC(l.sku); if (!s) return; per.set(s, (per.get(s) || 0) + (parseFloat(l.qty) || 0)); });
  const have = new Set((PTG.ob || []).filter(r => r && obUC(r.orderNo) === obUC(o._id)).map(r => obUC(r.sku)));
  return [...per].map(([sku, v]) => ({ sku, qty: Math.round(v) })).filter(x => x.qty > 0 && !have.has(x.sku));
}

async function soApproveRun(id, form = soApproveForm()) {
  if (!soCanApprove()) return SO_NO_APPROVE;
  const o = (SOX.rows || []).find(x => x._id === id); if (!o) return 'That order is gone.';
  const { lines, err } = soApproveLines(o, form);
  if (err) return err;
  const now = new Date().toISOString(), whole = form.mode === 'complete';
  const next = Object.assign({}, o, {
    lines, status: 'approved', saRemarks: form.remarks,
    approvedAt: now, approvedBy: ME.email,
    deliveryMode: whole ? 'complete' : 'partial',
    deliveryDate: whole ? form.date : '',
  });

  /* The order book, one row per SKU, at a key derived from the order and the SKU. Approve twice and
   * the second write lands on the same keys and changes nothing — which is exactly what stopped the
   * old tool duplicating production lines. */
  /* A B2B line's own description, for the order-book row — the first line of each SKU speaks for it. */
  const firstOf = new Map();
  lines.forEach(l => { const s = obUC(l.sku); if (s && !firstOf.has(s)) firstOf.set(s, l); });
  const mdbBy = new Map((PTG.mdb || []).map(r => [obUC(r.sku), r]));
  const recs = [];
  soBookAdds(o, lines).forEach(({ sku: s, qty }) => {
    const m = mdbBy.get(s) || {};
    const l = firstOf.get(s) || {};
    const b2bBits = soIsB2B(o.channel) ? [l.brand, l.itemName, l.material && 'Material: ' + l.material,
      l.label && !/^no$/i.test(l.label) && 'Label: ' + l.label,
      l.customization && !/^no$/i.test(l.customization) && 'Customization: ' + l.customization].filter(Boolean) : [];
    recs.push(Object.assign({ id: 'ob_so_' + obUC(o._id) + '_' + s, orderNo: o._id, orderDate: o.orderDate || now.slice(0, 10),
      sku: s, articleType: String(m.articleType || ''), articleSubtype: String(m.subtype || ''),
      color: String(m.color || (soIsB2B(o.channel) ? l.color : '') || ''), size: String(m.size || l.size || ''), qty,
      remarks: 'From approved Sales Order' + (o.buyerName ? ' · ' + o.buyerName : '') + (b2bBits.length ? ' · ' + b2bBits.join(' · ') : ''), src: 'SO',
      uploadedBy: ME.email, uploadedAt: now }, o.saleMonth ? { saleMonth: o.saleMonth } : {},
      soIsB2B(o.channel) ? { needsSku: !mdbBy.has(s), shopImg: String(l.img || ''), brand: String(l.brand || ''),
        itemName: String(l.itemName || ''), label: String(l.label || ''), material: String(l.material || ''), customization: String(l.customization || '') } : {}));
  });

  await ptPut('pt_salesOrders/' + id, next);
  SOX.rows = (SOX.rows || []).map(s => (s._id === id ? next : s));

  let added = 0, stopped = null;
  // 200 at a time: one order can carry 1,200 SKUs, and a row-at-a-time write took minutes.
  for (let i = 0; i < recs.length; i += 200) {
    const batch = recs.slice(i, i + 200);
    const patch = {};
    batch.forEach(r => { patch['pt_orderBook/' + r.id] = r; });
    try { await ptPatch(patch); }
    catch (e) { stopped = e; break; }
    batch.forEach(r => { if (!(PTG.ob || []).some(x => x && x.id === r.id)) { PTG.ob.push(r); added++; } });
    ptDlgMsg(`Approving… ${nf(Math.min(i + 200, recs.length))} of ${nf(recs.length)} line(s) written.`);
  }
  renderSox();
  if (stopped) {
    /* The order IS approved and part of it IS in the book. Saying "failed" would be a lie, and would
     * make someone re-approve blind — which is safe here, but only because the keys are fixed. */
    $('sxMsg').className = 'err';
    $('sxMsg').textContent = `${id} is approved, but the order book stopped after ${nf(added)} of ${nf(recs.length)} line(s): `
      + (stopped.message || stopped) + ' Approving it again is safe — the lines already written are skipped.';
    return 'Approved, but the order book was only part-written: ' + (stopped.message || stopped);
  }
  $('sxMsg').className = 'muted';
  $('sxMsg').textContent = `${id} approved · ${nf(added)} order-book line(s) written`
    + (recs.length !== added ? '' : '') + '. Production can now cut, issue and press against it.';
  return '';
}

/* ---- the way in ---- */
$('sxNew').onclick = async () => { if (SOX.rows === null) await ensureSox(); soFormOpen(null); };

