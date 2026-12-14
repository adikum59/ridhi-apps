/* ==== PRINTER STOCK ON LINES ==== */
/* PRINTER STOCK ON LINES (Ravi, 3 Dec): under an order line on the PPC list, on the Shopify Orders list and in the Order Console's
 * Shopify lines, one grey sentence says what the printers already hold for that line, from the Printer Ledger:
 * "Held at printer: 120 pcs · 85 m (bagru, Ar Textile)" or "Not in printer ledger". Show only: no button, and nothing here writes.
 * One job here: draw the empty sentence under a line and fill it from one read of the ledger. The wording, the fabric of a line and the
 * ledger read are the B2B order dialog's own (orders/b2b-printer-stock.js: b2bpsLineText, b2bpsFabricOf, b2bpsBooks), so a line says the
 * same thing on every screen. The ledger's rules sit in inventory/printer-ledger-core.js.
 * A red note joins the sentence when stock is still set aside at a printer that the line no longer needs: the line was cancelled, or made
 * smaller than what is set aside, and the challan still stands (so the ledger will not release it): "Stock still set aside at Ar Textile
 * (30 pcs, challan C1) — tell store to cancel the challan." Which stock that is comes from b2bpsFreedGroups, the same answer the B2B release
 * uses. A challan that is cancelled, or was never made, gets no note: the ledger frees that stock itself. Nothing is released from here.
 *
 * The screens only call the two hooks below: pslSlot / pslOrderSlots where a line is drawn, pslFill once after the table is drawn.
 * PPC (core/ppc-one.js), the Order Console (orders/order-console-table.js) and the Greige Desk's Custom orders (flow/greige-desk.js) show
 * one line each; the Shopify Orders list (shopify/shopify-orders.js) shows one sentence per item of an order that is still open, each
 * starting with its SKU, and for a cancelled or charged-back order only the red note, and only when stock is still set aside.
 * The pieces a line is "short" by are counted against what the line still needs: on PPC its balance, elsewhere what was ordered.
 *
 * Switch and rights: config/flags.printerLedgerLines, ON unless false (Ravi, 5 Dec). core/auth.js reads it at sign-in (pslSaveFlag) and it applies
 * from the NEXT page load; localStorage printerLedgerLines '1' / '0' overrides on one device. OFF = the screens are exactly as before,
 * nothing is read. The sentence shows only to admins and people holding pled (the same right as the B2B dialog).
 * Shopify marks (SHOP_META) are never touched from here: this file has no write of any kind, so a screen redraw cannot lose a saved mark.
 *
 * Errors, one strategy: every failure falls back quietly. This is a meter, never a save. A failed ledger read (the core marks the
 * book failed: true) leaves the sentences empty with a console line saying why, and never says "Not in printer ledger", because
 * that would claim the printers hold nothing when the truth is that we could not look. Nothing here throws into a screen.
 * Reading is cheap: one ledger read per printer, shared by every sentence on the screen, kept for a minute by b2bpsBooks; two draws
 * that overlap wait for the same read. */
const PSL_FLAG = 'printerLedgerLines';
const PSL_ITEMS_SHOWN = 4;   // the Shopify list draws at most this many items of an order, as its one-page table does
let PSL_READING = null;      // the ledger read in progress, so overlapping draws share it

/* ---------- switch and rights ---------- */
function pslOn() { return plFlagOnDefault(PSL_FLAG); }
function pslSaveFlag(on) { plFlagSaveDefault(PSL_FLAG, on); }
const pslShows = () => pslOn() && b2bpsMay();

/* ---------- the two hooks where a line is drawn ---------- */
/** The empty sentence under one line, then the empty red note after it: line = { orderNo, sku, size, qty, prefix, closed }.
 *  A closed line (cancelled) has no sentence, only the note. '' unless the switch is on and the person may see it. */
function pslSlot(line) {
  if (!pslShows() || !line.sku) return '';
  return `<span class="muted" data-psl-sku="${esc(line.sku)}" data-psl-order="${esc(line.orderNo)}" data-psl-size="${esc(line.size)}" data-psl-qty="${esc(line.qty)}"`
    + ` data-psl-prefix="${esc(line.prefix)}"${line.closed ? ' data-psl-closed="1"' : ''} style="display:${line.closed ? 'none' : 'block'};font-size:11px;margin-top:2px;white-space:normal;max-width:260px"></span>`
    + '<span data-psl-note style="display:block;font-size:11px;color:var(--bad);white-space:normal;max-width:260px"></span>';
}
/** A Shopify order is still open until it is cancelled, charged back, shipped or MCF done; the printers' stock matters only until then. */
const pslOrderOpen = o => !o.cancelled && !o.chargeback && !o.shippedAt && !o.mcfDone;
/** A cancelled or charged-back order that never shipped: the stock set aside for it may still stand at a printer. A shipped order shows nothing. */
const pslOrderCancelled = o => !!(o.cancelled || o.chargeback) && !o.shippedAt && !o.mcfDone;
/** One empty sentence per item of an open Shopify order (o = a row of the Shopify Orders list), each starting with its SKU and keyed by the
 *  order's production number (SHP-<no>, shpOrderNo) -- the number its set-asides carry, not the shop's own #1001 (4 Dec review);
 *  for a cancelled order the same items with only the empty red note. */
function pslOrderSlots(o) {
  const closed = pslOrderCancelled(o);
  if (!pslShows() || !(pslOrderOpen(o) || closed)) return '';
  return o.items.slice(0, PSL_ITEMS_SHOWN).map(i => pslSlot({ orderNo: shpOrderNo(o.no), sku: i.sku, size: '', qty: i.qty, prefix: i.sku + ': ', closed })).join('');
}

/* ---------- filling them ---------- */
/** After a table is drawn: fills every empty sentence under root from one read of the ledger. Never throws. */
async function pslFill(root) {
  if (!pslShows()) return;
  try {
    const slots = [...root.querySelectorAll('[data-psl-sku]')];
    if (!slots.length) return;
    const books = await pslBooks();
    if (books.some(b => b.book.failed)) { console.warn('[Printer stock on lines] the printer ledger could not be read; the sentences stay empty.'); return; }
    slots.forEach(el => pslFillOne(books, el));
  } catch (e) {
    console.warn('[Printer stock on lines] could not show the printer stock:', e && e.message || e);
  }
}
/** The ledger books of every printer; draws that overlap share one read. */
function pslBooks() {
  if (!PSL_READING) PSL_READING = b2bpsBooks().finally(() => { PSL_READING = null; });
  return PSL_READING;
}
/** One slot: its sentence (a closed line has none) and, in the red note after it, the stock that still stands for a line it no longer needs. */
function pslFillOne(books, el) {
  el.textContent = el.dataset.pslClosed ? '' : pslTextOf(books, el.dataset);
  const note = el.nextElementSibling;   // the screens draw the note right after the sentence (pslSlot)
  if (note) note.textContent = pslNoteOf(books, el.dataset);
}
const pslSizeOf = slot => GD.lineSize({ r: { sku: slot.pslSku, size: slot.pslSize } });
/** The sentence of one empty slot, from its own data: prefix + what the printers hold for this SKU, fabric and size. */
function pslTextOf(books, slot) {
  const held = b2bpsLineText(books, { fabric: b2bpsFabricOf(slot.pslOrder, slot.pslSku), size: pslSizeOf(slot), qty: +slot.pslQty || 0 });
  return (slot.pslPrefix || '') + held;
}
/** The red note of one slot, '' when nothing stands. A cancelled line keeps nothing; an open line keeps its quantity (a line with no
 *  quantity is never judged: a missing figure must not look like a cancelled line). Only a live challan counts: the ledger frees the rest. */
function pslNoteOf(books, slot) {
  const keep = slot.pslClosed ? 0 : +slot.pslQty || 0;
  if (!slot.pslClosed && !(keep > 0)) return '';
  const line = { orderNo: slot.pslOrder, sku: slot.pslSku, size: pslSizeOf(slot) };
  const standing = books.flatMap(b => b2bpsFreedGroups(b, line, keep).filter(g => g.live).map(g => `${b.name} (${nf(g.pieces)} pcs, challan ${g.challan})`));
  return standing.length ? `${slot.pslPrefix || ''}Stock still set aside at ${standing.join(', ')} — tell store to cancel the challan.` : '';
}
