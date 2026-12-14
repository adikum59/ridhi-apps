/* ==== B2B PRINTER STOCK ==== */
/* B2B PRINTER STOCK (Ravi, 3 Dec): on a B2B order, each line says what the printers already hold for it, from the Printer Ledger,
 * and when a line is cancelled or made smaller, the stock that was set aside for it goes back to the printer's free stock.
 * One job here: read the ledger for the order dialog, and give back what a changed line had set aside. The ledger's own
 * rules and saving sit in inventory/printer-ledger-core.js; the order dialog (orders/sales-orders.js) only calls the two
 * hooks below, and the quantity answer and line delete (orders/quantity-changes.js, orders/delete-requests.js) call the third.
 *
 * What the screen shows (show only, no button): under a line's SKU, "Held at printer: 120 pcs · 85 m (bagru, Ar Textile)", or
 * "Not in printer ledger". The fabric is PPC's plan for the line, else the master row's; the size is the line's own, else the
 * master's (GD.lineSize); free stock is plFreeFor, which turns metres into pieces only where the size has an Average. Where it
 * has none the metres stay metres and the shortfall is said instead.
 *
 * What a change gives back: the allocations booked against that order and SKU (ref.orderNo, ref.lineKey) that have not gone to the
 * printer yet. Newest first, WHOLE allocations (the ledger undoes an allocation as a whole), until what is still booked is no more
 * than the line's new quantity less the pieces the printer has already used. Cancelled or deleted = new quantity 0 = all of it. The
 * release is the ledger's own RL-<allocation> move, so doing it twice changes nothing. The order gets a history line
 * (pt_salesOrders/<no>/printerStock/<id>), in words.
 * A quantity still on a LIVE challan (the printer's copy stands, not cancelled) is never released from here: the ledger refuses that
 * (the same fabric would be promised twice). The order's history line says so in red instead -- "Challan X still asks <printer> to use
 * N pcs -- cancel it to free them." -- and the store cancels the challan; the quantity is free from then on, with nothing to undo.
 *
 * Switch and rights: config/flags.printerLedgerOrders, ON unless false (Ravi, 5 Dec). core/auth.js reads it at sign-in (b2bpsSaveFlag) and it applies
 * from the NEXT page load; localStorage printerLedgerOrders '1' / '0' overrides on one device. OFF = the dialog is exactly as before,
 * nothing is read, nothing is released. The indicator shows only to admins and people holding pled.
 *
 * Errors, one strategy:
 *   - A failed ledger READ for the indicator falls back quietly: the slot stays empty and the console says why. It never throws.
 *   - A failed RELEASE never blocks the cancel or the smaller quantity (that was saved before this runs). The console says why AND
 *     the order gets a visible line, "stock at printer not released, tell store", so somebody does it by hand.
 *   - A failed write of the history line only goes to the console: the ledger and the order are already right.
 * Reading is cheap: one ledger read per printer for the whole dialog, kept for B2BPS_FRESH_MS so redrawing after an edit does not read again. */
const B2BPS_FLAG = 'printerLedgerOrders';
const B2BPS_RIGHT = 'pled';
const B2BPS_FRESH_MS = 60000;
let B2BPS = { at: 0, books: null };

/* ---------- switch and rights ---------- */
function b2bpsOn() { return plFlagOnDefault(B2BPS_FLAG); }
function b2bpsSaveFlag(on) { plFlagSaveDefault(B2BPS_FLAG, on); }
const b2bpsMay = () => !!(ME && (ME.admin || (ME.tabs || []).includes(B2BPS_RIGHT)));
const b2bpsShows = () => b2bpsOn() && b2bpsMay();

/* ---------- reading the ledger, once for the dialog ---------- */
/** Every printer's book: [{ code, name, book }]. plLoad never throws; a book that could not be read says so (book.failed). */
async function b2bpsLoadBooks() {
  const printers = flowPrinters().map(v => ({ code: v.code, name: v.desc || v.name || v.code }));
  return Promise.all(printers.map(async p => Object.assign({}, p, { book: await plLoad(p.code) })));
}
async function b2bpsBooks() {
  if (B2BPS.books && Date.now() - B2BPS.at < B2BPS_FRESH_MS) return B2BPS.books;
  const books = await b2bpsLoadBooks();
  B2BPS = { at: Date.now(), books };
  return books;
}
const b2bpsForget = () => { B2BPS = { at: 0, books: null }; };

/* ---------- what a line holds (pure) ---------- */
/** The fabric of an order line: PPC's plan for it, else the master row's own. '' when neither is known. */
function b2bpsFabricOf(orderNo, sku) {
  const row = flowRows().find(x => obUC(x.r.orderNo) === obUC(orderNo) && obUC(x.r.sku) === obUC(sku));
  const m = cutSkuOf(sku) || {};
  return ((row && (row.s.plan || {}).fabric || {}).name) || m.fabric || '';
}
const b2bpsHeldText = free => [free.pcs > 0 ? nf(free.pcs) + ' pcs' : '', free.metres > 0 ? nf(free.metres) + ' m' : ''].filter(Boolean).join(' · ');

/** The sentence under a line: line = { fabric, size, qty }. */
function b2bpsLineText(books, line) {
  const held = books.map(b => ({ b, free: plFreeFor(b.book, b.code, line.fabric, line.size) })).filter(h => h.free.pcs > 0 || h.free.metres > 0);
  if (!line.fabric || !held.length) return 'Not in printer ledger';
  const where = held.map(h => `${b2bpsHeldText(h.free)} (${line.fabric}, ${h.b.name})`).join(' | ');
  const short = plShortfall({ total: held.reduce((n, h) => n + h.free.total, 0) }, line.qty);
  const noAverage = held.some(h => h.free.metres > 0 && !h.free.avg) ? ' · metres are not counted as pieces: this size has no Average' : '';
  return 'Held at printer: ' + where + noAverage + (short > 0 ? ` · short ${nf(short)} pcs` : '');
}

/* ---------- the two screen hooks ---------- */
/** The empty line under a SKU in the order dialog, filled by b2bpsFill. '' unless the switch is on and the person may see it. */
function b2bpsSlot(o, g) {
  if (!b2bpsShows() || !soIsB2B(o.channel)) return '';
  return `<div class="muted" data-b2bps-sku="${esc(g.sku)}" data-b2bps-qty="${esc(g.qty)}" style="font-size:11px;margin-top:2px;white-space:normal"></div>`;
}
/** After the order dialog is drawn: fill the slots from one read of the ledger, and show what was given back or could not be. */
async function b2bpsFill(o) {
  if (!b2bpsOn() || !soIsB2B(o.channel)) return;
  try {
    b2bpsShowHistory(o);
    const slots = [...document.querySelectorAll('[data-b2bps-sku]')];
    if (!slots.length) return;
    const books = await b2bpsBooks();
    if (books.some(b => b.book.failed)) return;   // the read failed (plLoad said why on the console): show nothing rather than "Not in printer ledger"
    slots.forEach(el => {
      const sku = el.dataset.b2bpsSku, size = GD.lineSize({ r: { sku, size: soDetailOf(o, sku).size } });
      el.textContent = b2bpsLineText(books, { fabric: b2bpsFabricOf(o._id, sku), size, qty: +el.dataset.b2bpsQty || 0 });
    });
  } catch (e) {
    console.warn(`[B2B printer stock] order ${o && o._id}: could not show the printer stock:`, e && e.message || e);
  }
}
/** The history lines of stock given back (or not), under the order's table. Text only. */
function b2bpsShowHistory(o) {
  const lines = Object.values(o.printerStock || {}).filter(Boolean).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const table = document.getElementById('sxDlgTable');
  if (!lines.length || !table || !table.parentNode) return;
  const box = document.createElement('div');
  box.style.cssText = 'margin-top:8px;font-size:12px';
  lines.slice(0, 20).forEach(l => {
    const row = document.createElement('div');
    row.textContent = `${String(l.at || '').slice(0, 10)} · ${l.sku}: ${l.text}`;
    if (!l.ok) row.style.color = 'var(--bad)';
    box.appendChild(row);
  });
  table.parentNode.parentNode.insertBefore(box, table.parentNode.nextSibling);
}

/* ---------- giving stock back when a line shrinks or goes ---------- */
const b2bpsLineBase = key => String(key || '').replace(/-m$/, '');   // a metres allocation of a line is kept as <line key>-m

/** The allocations booked against one order SKU on one printer (live moves only). */
function b2bpsAllocsOf(b, line) {
  const key = flowKey(line.orderNo, line.sku);
  return plLive(b.book.moves).filter(m => m.type === 'allocate' && obUC(m.ref.orderNo) === obUC(line.orderNo) && b2bpsLineBase(m.ref.lineKey) === key);
}
/** Pieces in a list of allocations: pieces as they are, metres turned into pieces only where the size has an Average. */
function b2bpsPieces(allocs, line, book) {
  const avg = plAverageOf(book.sizes, plSizeKey(line.size));
  return allocs.reduce((n, a) => n + (a.unit === 'pcs' ? a.qty : (avg ? Math.floor(a.qty / avg + 1e-9) : 0)), 0);
}
/** The pieces of one order SKU the printer has already used: the challan copy was received. */
const b2bpsUsedPcs = (b, line) => b2bpsPieces(plDispatched(b2bpsAllocsOf(b, line), b.book.copies), line, b.book);

/** The allocations still standing for one order SKU on one printer, grouped by challan line:
 *  [{ challan, allocs, pieces, date, at, live }]. live = the challan's copy at the printer stands, so the ledger will not release it. */
function b2bpsStandingGroups(b, line) {
  const copies = b.book.copies, mine = b2bpsAllocsOf(b, line);
  const releases = plLive(b.book.moves).filter(m => m.type === 'release');
  const done = new Set(plReleased(mine, releases, copies).concat(plDispatched(mine, copies)).map(a => a.id));
  const groups = new Map();
  mine.filter(a => !done.has(a.id)).forEach(a => {
    const id = a.ref.challan + '|' + b2bpsLineBase(a.ref.lineKey);
    const g = groups.get(id) || { challan: a.ref.challan, allocs: [], date: a.date, at: a.at || '', live: plChallanStands(copies, a.ref.challan) };
    g.allocs.push(a);
    groups.set(id, g);
  });
  return [...groups.values()].map(g => Object.assign(g, { pieces: b2bpsPieces(g.allocs, line, b.book) }));
}
/** Which standing groups to give back so that no more than keepPcs stays booked: newest first, whole groups. */
function b2bpsPickGroups(groups, keepPcs) {
  let booked = groups.reduce((n, g) => n + g.pieces, 0);
  const newest = groups.slice().sort((x, y) => String(y.at || y.date).localeCompare(String(x.at || x.date)) || String(y.challan).localeCompare(String(x.challan)));
  const pick = [];
  for (const g of newest) {
    if (booked <= keepPcs) break;
    pick.push(g);
    booked -= g.pieces;
  }
  return pick;
}
/** The standing groups a line no longer needs on one printer once it is down to newQty (0 = cancelled): what the release gives back,
 *  and what the screens warn about when the challan still stands. */
const b2bpsFreedGroups = (b, line, newQty) => b2bpsPickGroups(b2bpsStandingGroups(b, line), Math.max(0, newQty - b2bpsUsedPcs(b, line)));
const b2bpsWhy = c => (c.to > 0 ? `quantity reduced from ${nf(c.from)} to ${nf(c.to)}` : 'line cancelled');
const b2bpsReleaseMoves = (groups, why) => groups.flatMap(g => g.allocs.map(a => Object.assign(plcReleaseMove(a), { reason: why })));

/** Gives the stock back for one changed line: c = { orderNo, sku, from, to, size }. Answers { released, waiting }: the history sentence for what
 *  was released ('' when nothing was), and one sentence per live challan that still holds a quantity the change frees. Throws when the ledger refuses. */
async function b2bpsRelease(c) {
  const books = await b2bpsLoadBooks();
  /* a book that could not be read is not "nothing set aside": stop, so b2bpsReleaseQuietly writes the red "tell store" line (4 Dec review) */
  const unread = books.filter(b => b.book.failed).map(b => b.name);
  if (unread.length) throw new Error(`the printer ledger of ${unread.join(', ')} could not be read`);
  const fabric = b2bpsFabricOf(c.orderNo, c.sku), why = b2bpsWhy(c);
  let pieces = 0;
  const where = [], waiting = [];
  for (const b of books) {
    const picked = b2bpsFreedGroups(b, c, c.to);
    picked.filter(g => g.live).forEach(g => waiting.push(b2bpsWaitingText(g, b)));
    const giveBack = picked.filter(g => !g.live);
    if (!giveBack.length) continue;
    await plSave(b.code, () => ({ add: b2bpsReleaseMoves(giveBack, why) }));
    pieces += giveBack.reduce((n, g) => n + g.pieces, 0);
    where.push(b.name);
  }
  b2bpsForget();
  return { released: where.length ? `Released ${nf(pieces)} pcs at ${fabric || 'the printer'} (${where.join(', ')}): ${why}` : '', waiting };
}
const b2bpsWaitingText = (g, b) => `Challan ${g.challan} still asks ${b.name} to use ${nf(g.pieces)} pcs — cancel it to free them.`;

/** Called once after a B2B line was cancelled or made smaller and that was saved. Never throws and never undoes the change. */
async function b2bpsReleaseOnChange(c) {
  if (!b2bpsOn() || !(c.to < c.from)) return;
  const o = (SOX.rows || []).find(x => x && obUC(x._id) === obUC(c.orderNo));
  if (!o || !soIsB2B(o.channel)) return;
  const done = await b2bpsReleaseQuietly(Object.assign({ size: soDetailOf(o, c.sku).size }, c));
  if (done.text) await b2bpsWriteHistory(o, c, done);
}
async function b2bpsReleaseQuietly(c) {
  try {
    const done = await b2bpsRelease(c);
    return { ok: !done.waiting.length, text: [done.released].concat(done.waiting).filter(Boolean).join(' ') };   // a challan still asking for the fabric shows red: tell store
  } catch (e) {
    console.warn(`[B2B printer stock] order ${c.orderNo}, SKU ${c.sku}: stock at the printer was not released:`, e && e.message || e);
    return { ok: false, text: `Stock at printer not released (${b2bpsWhy(c)}), tell store.` };
  }
}
/** The history line on the order; the same change written twice lands on the same id. */
async function b2bpsWriteHistory(o, c, done) {
  const id = String(c.sku + '-' + c.from + '-' + c.to).replace(/[.#$\[\]\/]/g, '_');
  const rec = { sku: obUC(c.sku), from: c.from, to: c.to, ok: done.ok, text: done.text, at: new Date().toISOString(), by: (ME && ME.email) || '' };
  try {
    await ptPatch({ ['pt_salesOrders/' + o._id + '/printerStock/' + id]: rec });
    SOX.rows = (SOX.rows || []).map(x => (x === o ? Object.assign({}, o, { printerStock: Object.assign({}, o.printerStock, { [id]: rec }) }) : x));
  } catch (e) {
    console.warn(`[B2B printer stock] order ${o._id}: could not write the history line "${done.text}":`, e && e.message || e);
  }
}
