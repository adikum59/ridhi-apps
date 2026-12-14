/* ================= FINISHED GOODS =================
 *
 * Ready stock: what has come off the press, been counted into the store, and not yet gone out.
 *
 * IT IS A LEDGER, NOT A BALANCE. Nothing anywhere holds "current stock" as a number — every movement
 * is a row, and the balance is what those rows add up to. A stored balance is a number that can be
 * wrong on its own; a ledger can only be wrong if a movement is wrong, and then you can see which.
 *
 *   OPENING          what was already in the store the day this started
 *   TRANSFER_IN      pieces sent from Press Inventory — NOT stock yet
 *   RECEIPT_CONFIRM  a marker saying a transfer was counted in. Its quantity is informational and
 *                    is deliberately NOT added: the transfer row itself becomes `confirmed`.
 *   ISSUE            pieces going out, to a shipment or anywhere else
 *   RETURN_TO_PRESS  a marker; the real reversal is `reversed: true` on the transfer
 *
 *   stock = opening + received − issued
 *
 * A TRANSFER IS PENDING UNTIL SOMEBODY COUNTS IT. Pieces in transit are not stock — that gap is
 * where losses show up, and a store that counts them as stock can never find one. Confirming
 * requires the count to MATCH what was sent; a mismatch is refused and has to be looked at, not
 * absorbed.
 *
 * PRESS IS THE SOURCE. A press row carries `transferredQty`, so what is left there is
 * `pieces − transferredQty`. Partial transfers are fine; the remainder stays open in Press.
 */
const FGI_TYPES = ['OPENING', 'RECEIVE', 'TRANSFER_IN', 'RECEIPT_CONFIRM', 'ISSUE', 'FBA', 'RETURN_TO_PRESS', 'FBA_RETURN'];
/* A counter, not just the clock and three random characters. Writing 2,200 opening rows in one
 * go draws 2,200 ids inside the same millisecond, and three base-36 characters is 46,656 values —
 * about 50 of them collide, and a collision here is one row silently overwriting another and the
 * store coming out short. The counter makes that impossible. */
let FGI_SEQ = 0;
const fgiNewId = p => (p || 'FGI') + '-' + Date.now().toString(36).toUpperCase()
  + '-' + (FGI_SEQ++).toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();

let FGI = { rows: null, err: '', busy: false, at: '', view: 'stock', shown: [], recips: null, set: {} };

/** Finished Goods "light open" switch (config/flags.fgLite, read once in core/auth.js and kept in fgFlagLast for the NEXT page load;
 *  localStorage fgLite '1'/'0' overrides on one device). ON: opening this screen no longer reads the whole production flow just to
 *  paint the "From QC" count; the count shows "…" until the flow data is in memory and the full chain is read when "From QC" is opened.
 *  Off by default, never for vendors or test harnesses. Asked only when the screen opens, never while the page loads. */
function fgLiteOn() {
  try {
    const s = localStorage.getItem('fgLite');
    if (s === '0') return false;
    if (typeof AUDIT === 'undefined' || !AUDIT.on) return false;
    if (typeof spIsVendor === 'function' && spIsVendor()) return false;
    if (typeof NAV_IS_VENDOR !== 'undefined' && NAV_IS_VENDOR) return false;
    if (s === '1') return true;
    return localStorage.getItem('fgFlagLast') === '1';
  } catch (e) { return false; }
}
/** Keep the flag's last answer for the next page load. */
function fgLiteSaveFlag(on) {
  try { if (on) localStorage.setItem('fgFlagLast', '1'); else localStorage.removeItem('fgFlagLast'); } catch (e) { /* no storage: stays off */ }
}

/* THE STOCK LIST FROM THE SERVER (3 Dec, like the Order Console's odServer). Off unless THIS browser is switched on:
 *   localStorage.setItem('erpBackend', '<backend address>')        where the R-one backend is (flowBackendUrl)
 *   localStorage.setItem('finished-goodsServer', '1')              the India Store list is drawn from the server's answer and the
 *                                                                  master database is not downloaded when the screen opens
 *   localStorage.setItem('finished-goodsServer', 'compare')        works as today AND asks the server; the status line says whether
 *                                                                  the two agree, the differences go to the console
 *   localStorage.removeItem('finished-goodsServer')                off: exactly as before
 * Only the plain stock list (switch storeAlloc off, the old table, not fgTabs' stock tab); every other view is as before. */
const FGI_SRV = { key: '', data: null, busy: false, err: '', gen: 0 };
function fgiSrvMode() {
  try {
    const m = localStorage.getItem('finished-goodsServer');
    return (m === '1' || m === 'compare') && typeof flowBackendUrl === 'function' && flowBackendUrl() ? m : '';
  } catch (e) { return ''; }
}
/** The question the stock list asks right now (the screen's own filters). */
function fgiSrvQuery() {
  const v = id => ($(id) && $(id).value) || '';
  return { zero: !!($('fgZero') && $('fgZero').checked), brand: v('fgBrand'), stat: v('fgStat'), tag: v('fgTag'), amz: v('fgAmz'),
    q: v('fgQ').trim().toLowerCase() };
}
/** Ask the server for the whole filtered list (600 a call, at most 10 calls). Never throws; FGI_SRV.err says why. */
async function fgiSrvLoad(f, key) {
  FGI_SRV.busy = true; FGI_SRV.err = '';
  try {
    const idToken = auth && auth.currentUser ? await auth.currentUser.getIdToken() : '';
    if (!idToken) throw new Error('Sign in again.');
    const ask = async offset => {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const t = ctl ? setTimeout(() => ctl.abort(), 30000) : 0;
      try {
        const r = await fetch(flowBackendUrl() + '/erp/read/finished-goods', { method: 'POST', headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify({ idToken, filters: f, offset, limit: 600 }), signal: ctl ? ctl.signal : undefined });
        const out = await r.json();
        if (!out || !out.ok) throw new Error((out && out.error) || 'The backend did not answer.');
        return out;
      } finally { if (t) clearTimeout(t); }
    };
    const first = await ask(0);
    const rows = first.rows.slice();
    for (let off = 600; off < Math.min(6000, first.total); off += 600) rows.push(...(await ask(off)).rows);
    FGI_SRV.data = Object.assign({}, first, { rows });
  } catch (e) { FGI_SRV.err = e.message || String(e); FGI_SRV.data = null; }
  FGI_SRV.key = key; FGI_SRV.busy = false;
}
/** COMPARE: the page's list against the server's for the same filters. */
const FGI_SRV_FIELDS = ['opening', 'received', 'issued', 'fba', 'pending', 'current', 'brand', 'remark', 'price'];
function fgiSrvCompare(rows, srv) {
  const diffs = [];
  if (rows.length !== srv.total) diffs.push(`SKUs: page ${rows.length} / server ${srv.total}`);
  (srv.rows || []).forEach((s, i) => {
    const m = rows[i];
    if (!m || m.sku !== s.sku) { diffs.push(`row ${i + 1}: page ${m ? m.sku : '—'} / server ${s.sku}`); return; }
    FGI_SRV_FIELDS.forEach(k => { if (String(m[k]) !== String(s[k])) diffs.push(`${s.sku}: ${k} page ${m[k]} / server ${s[k]}`); });
    if ((m.status || {}).txt !== (s.status || {}).txt) diffs.push(`${s.sku}: status page ${(m.status || {}).txt} / server ${(s.status || {}).txt}`);
  });
  return diffs;
}
/** Start a server read for this question when none has answered it yet; redraw the list when it lands. */
function fgiSrvAsk(f) {
  /* The answer belongs to the question AND to the ledger it was given for: a save or Refresh (fgiSrvStale), or any row added
   * since, makes it old — otherwise the list kept showing the first answer for ever. */
  const key = JSON.stringify([f, FGI_SRV.gen, (FGI.rows || []).length]);
  if (FGI_SRV.key === key || FGI_SRV.busy) return key;
  fgiSrvLoad(f, key).then(() => { try { if ($('fgView').value === 'stock') renderFgi(); } catch (e) { /* screen gone */ } });
  return key;
}

/** The server's last answer is out of date (a save or Refresh happened): the next redraw asks again. */
function fgiSrvStale() { FGI_SRV.gen++; }

async function ensureFgi() {
  if (FGI.rows === null) { FGI.busy = true; renderFgi(); await fgiLoad(); }
  renderFgi();
}

/* OPENING THE TAB AGAIN WITHIN TWO MINUTES draws what was read then, at once, and reads the register again behind it —
 * the table is redrawn when that lands, so two people entering stock the same afternoon still see each other's work
 * a moment later rather than after a blank wait. Older than that, or filled by another screen (which reads the ledger
 * alone — no recipients, no settings), it is read before it is drawn, as it always was. */
const FGI_FRESH_MS = 2 * 60 * 1000;
let FGI_LOADED_MS = 0, FGI_P = null, FGI_LEDGER_IN = false;   // the ledger of the read in flight has landed
function fgiOpen(tab) {
  const draw = tab === 'fba' ? ensureFba : ensureFgi;
  if (FGI.rows !== null && FGI_LOADED_MS && Date.now() - FGI_LOADED_MS < FGI_FRESH_MS) {
    draw();
    /* Not while something is ticked: a read again clears the ticks, and that is not something to do behind somebody. */
    if (!FGI_PICK.stock.size && !FGI_PICK.ledger.size && !FGI_P) {
      fgiLoad(true).then(() => { if (TAB_NOW === tab) (tab === 'fba' ? renderFba : renderFgi)(); }, () => {});
    }
    return;
  }
  FGI.rows = null; draw();
}

/** Read the ledger, the recipients and the settings. Finished Goods and FBA Dispatch both draw from it.
 *  One read at a time — the Order Console, Flow and this tab can ask in the same second. quiet: the table stays on
 *  screen while it reads (the background read above). */
function fgiLoad(quiet) {
  if (FGI_P && !fgiNeedsNewRead()) return FGI_P;
  const p = fgiLoadRun(quiet).finally(() => { if (FGI_P === p) FGI_P = null; });
  return (FGI_P = p);
}
/** A STUCK "READING" SCREEN (fix 9 of the PPC flow test, 26 Nov; switch lineHold): a read still finishing its last small reads
 *  has already cleared "reading". A screen opened again just then marked itself reading and was handed that old read, which
 *  never clears the mark again — only a page reload did. Such a screen now gets a read of its own. */
const fgiNeedsNewRead = () => typeof lineHoldOn === 'function' && lineHoldOn() && FGI_LEDGER_IN && (FGI.busy || FGI.rows === null);
async function fgiLoadRun(quiet) {
  if (!quiet) FGI.busy = true;
  FGI_LEDGER_IN = false;
  try {
    /* The ledger with the order book, not after it — nothing below needs the order book's answer. */
    const [, [led, rec, set]] = await Promise.all([ptNeed(PTG_ALL, { why: 'finished-goods', has: 'mdb' }),
      Promise.all([ptGet('pt_fgiLedger'), ptGet('pt_issueRecipients'), ptGet('pt_fgiSettings')])]);
    FGI.rows = ptList(led);
    FGI.set = set || {};
    FGI.recips = ptList(rec).filter(r => r && r.active !== false).map(r => r.name).filter(Boolean).sort();
    FGI.err = '';
    FGI_LOADED_MS = Date.now();
  } catch (e) { FGI.err = e.message || String(e); FGI.rows = FGI.rows || []; FGI.recips = FGI.recips || []; FGI_LOADED_MS = 0; }
  FGI.at = ptStamp(); FGI.busy = false; FGI_LEDGER_IN = true;
  /* A tick on a row that has just been read again may point at nothing now. */
  FGI_PICK = { stock: new Set(), ledger: new Set() };
  fbaBadge();
  /* Reads that do not wait on each other, read together; a failed one does not stop the rest. */
  await Promise.all([lstLoad(), fgiCorrLoad(), fnLoad(), typeof fgaSalesRead === 'function' ? fgaSalesRead() : null]);
  fgiOverBadge();
  if (typeof fgiHoldNoteOnOpen === 'function') fgiHoldNoteOnOpen();   // test website: note a missing website-hold figure (not waited for)
  if (typeof FLOW_ON !== 'undefined' && FLOW_ON && typeof flowFgBadgeLoad === 'function') { if (fgLiteOn() && typeof flowFgBadgeLite === 'function') flowFgBadgeLite(); else flowFgBadgeLoad(); }
  lstMaybeRefresh();
}

const fgiNum = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };

/** TWO SCREENS, ONE SHELF (Ravi, 26 Nov): a stock-out save checked "enough stock?" against the ledger as this screen read it
 *  earlier, so two PCs could send out the same pieces. Every stock-out save asks here first. Switch "lineHold" off: nothing
 *  changes. On: the ledger is read again (from the live copy, so normally nothing is downloaded). This is stock, so it fails
 *  loudly: when the ledger cannot be read, the sentence returned is shown and nothing is saved. '' = go ahead.
 *  Two saves in the same instant can still both pass; only a hold on the pieces closes that. */
async function fgiStockReread() {
  /* Stock shared between Custom, FBA and Excess (fg-store-alloc.js) needs the order book and the noted figures too. */
  if (typeof fgaOn === 'function' && fgaOn()) return fgaReread();
  if (!lineHoldOn()) return '';
  try { FGI.rows = ptList(await ptGet('pt_fgiLedger')); return ''; }
  catch (e) {
    console.warn('[line hold] could not read the India store just before a stock-out save:', e);
    return 'Nothing was saved — the India store could not be read just now (' + (e.message || e) + '). Check the connection and save again.';
  }
}

/** Every SKU the ledger has ever touched, and what it adds up to. */
function fgiStock() {
  const by = new Map();
  const get = sku => {
    if (!by.has(sku)) by.set(sku, { sku, opening: 0, pending: 0, received: 0, issued: 0, fba: 0, moves: 0, last: '' });
    return by.get(sku);
  };
  (FGI.rows || []).slice()
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .forEach(r => {
      const sku = obUC(r.sku); if (!sku) return;
      const b = get(sku); b.moves++; b.last = r.createdAt || b.last;
      const q = fgiNum(r.qty);
      if (r.txnType === 'OPENING') b.opening += q;
      else if (r.txnType === 'RECEIVE') b.received += q;   // arrived from somewhere that is not the press
      else if (r.txnType === 'TRANSFER_IN') {
        if (r.reversed === true) return;            // sent back to press: neither stock nor pending
        if (r.confirmed === true) b.received += q; else b.pending += q;
      } else if (r.txnType === 'ISSUE') b.issued += q;
      else if (r.txnType === 'FBA') { b.issued += q; b.fba += q; }
      /* Pieces the FBA team did not send, back in the store. They come off what went out, so "To FBA"
       * stays what actually left for Amazon. */
      else if (r.txnType === 'FBA_RETURN') { b.issued -= q; b.fba -= q; }
      // RECEIPT_CONFIRM and RETURN_TO_PRESS are markers. Counting their quantity would double it.
    });
  by.forEach(b => { b.current = b.opening + b.received - b.issued; });
  return by;
}

const fgiOf = sku => fgiStock().get(obUC(sku)) || { current: 0, pending: 0, opening: 0, received: 0, issued: 0, fba: 0 };
/**
 * India stock, from Finished Goods (2026-10-06): { d: sku → [sellable, pieces, recorded pack, ''], at }. Throws when the
 * ledger cannot be read, so the caller says so instead of showing nothing in India.
 */
async function indiaFromFg() {
  await fgiNeedMaster();   // no master: the pack rule still answers
  if (FGI.rows === null || FGI.rows === undefined) FGI.rows = ptList(await ptGet('pt_fgiLedger'));
  const d = {};
  fgiStock().forEach((b, sku) => {
    const pieces = Math.max(0, Math.round(b.current));
    const rec = fgiRecordedPack(sku), pack = fgiPackOf(sku);
    d[sku] = [Math.floor(pieces / pack), pieces, rec, ''];
  });
  return { d, at: ptStamp() };
}
/** The master database, for the places that check a SKU against it. With the server list on (finished-goodsServer = 1) the
 *  page does not download it when it opens, so those places ask here. Quiet when it is already in; a failed read is left in
 *  the console and the caller sees an empty master (opening stock says so instead of calling every SKU unknown). */
async function fgiNeedMaster() {
  try { await ptNeed(PTG_ALL, { why: 'finished-goods', has: 'mdb' }); }
  catch (e) { console.warn('[finished goods] the master database could not be read:', e); }
}
/** The pack the Master Database records for a SKU, 0 when it records none. */
const fgiRecordedPack = sku => parseInt(String((mdbOf(sku) || {}).packOf || '').replace(/[^0-9]/g, ''), 10) || 0;
/** Pieces in one sellable unit: the recorded pack, else the app's own pack rule. */
const fgiPackOf = sku => fgiRecordedPack(sku) || obPcsPerPack(sku) || 1;
const fgiMaster = sku => mdbOf(sku) || {};
/** What is left on a press row after whatever has already gone to the store. */
const fgiPressLeft = r => Math.max(0, (parseInt(r.pieces, 10) || 0) - fgiNum(r.transferredQty));
const fgiPending = () => (FGI.rows || []).filter(r => r && r.txnType === 'TRANSFER_IN' && r.confirmed !== true && r.reversed !== true);

function renderFgi() {
  /* The new page (switch fgTabs, fg-tabs.js) follows every redraw, a read in progress or failed included. */
  if ((FGI.busy || FGI.err) && typeof fgtSync === 'function') fgtSync();
  if (FGI.busy) { $('fgMsg').className = 'muted'; $('fgMsg').textContent = 'Reading the finished-goods ledger…'; ptEmpty('fgTable', 'Loading…'); return; }
  if (FGI.err) { $('fgMsg').className = 'err'; $('fgMsg').textContent = 'Could not read it: ' + FGI.err + (typeof lineHoldOn === 'function' && lineHoldOn() ? ' Press Refresh to try again.' : ''); ptEmpty('fgTable', 'Nothing to show.'); $('fgKpis').innerHTML = ''; return; }

  const stock = fgiStock();
  const all = [...stock.values()];
  const tot = f => all.reduce((s, b) => s + f(b), 0);
  const pend = fgiPending();
  /* A tile stays lit only while the screen still shows what it counted. Changing the view or the
   * tick by hand puts it out — a highlight that claims to be filtering a list it is not is worse
   * than no highlight. */
  const vNow = $('fgView').value, zNow = !!$('fgZero').checked;
  if (FGI_KPI && vNow !== 'ledger') FGI_KPI = '';
  const litOk = { skus: vNow === 'stock' && !zNow, in: vNow === 'stock' && zNow, stock: vNow === 'stock' && zNow,
    press: vNow === 'pending' }[FGI_KPI_ON];
  if (FGI_KPI_ON && (litOk === false || (litOk === undefined && FGI_KPI !== FGI_KPI_ON))) FGI_KPI_ON = '';
  $('fgKpis').innerHTML = `<div class="kpi" style="flex-basis:100%">
    <div class="kpihead"><span class="kpiname">Finished goods</span>
      <span class="kpiwhen">read live${FGI.at ? ' · ' + esc(FGI.at) : ''}</span></div>
    <div class="metrics">
      ${[
        ['skus', nf(all.length), 'SKUs on record', ''],
        ['in', nf(all.filter(b => b.current > 0).length), 'SKUs in stock', ''],
        ['opening', nf(tot(b => b.opening)), 'Opening stock', ''],
        ['received', nf(tot(b => b.received)), 'Came in, all time', ''],
        ['out', nf(tot(b => b.issued)), 'Gone out, all time', ''],
        ['fba', nf(tot(b => b.fba || 0)), 'Of that, to FBA', ''],
        ['press', nf(tot(b => b.pending)), 'Sent from press, not counted in', pend.length ? 'color:#7f6000' : ''],
        ['stock', nf(tot(b => b.current)), 'Pieces in stock', 'color:var(--accent)'],
      ].map(([k, v, label, style]) => `<div class="metric" data-fgkpi="${k}" title="Show the rows behind this figure"
        style="cursor:pointer${FGI_KPI_ON === k ? ';box-shadow:inset 0 -2px 0 var(--accent)' : ''}">
        <div class="v"${style ? ` style="${style}"` : ''}>${v}</div><div class="l">${label}</div></div>`).join('')}
    </div></div>`;
  $('fgPendBadge').textContent = pend.length ? nf(pend.length) : '';
  $('fgPendBadge').classList.toggle('hide', !pend.length);
  /* FROM QC — TO ACCEPT ONLY (core/auth.js, ME.fgAccOnly): the one list this account works, without the store's other views. */
  if (ME.fgAccOnly) {
    $('fgView').value = 'flow'; $('fgKpis').innerHTML = '';
    ['fgView', 'fgPendBadge', 'fgiLstBadge', 'fgiCorrBadge', 'fgiOverBadge', 'fapBadge', 'shrBadge'].forEach(id => { const b = $(id); if (b && b.classList) b.classList.add('hide'); });
  }

  if (typeof fapOfferView === 'function') { fapOfferView(); fapDrawBadge(); }
  if (typeof shrSync === 'function') shrSync();
  if (typeof fgaTrimViews === 'function') fgaTrimViews();
  const view = $('fgView').value;
  if (typeof fgtSync === 'function') fgtSync(stock);
  ['fgD1', 'fgD2'].forEach(i => $(i).classList.toggle('hide', view !== 'ledger'));
  ['fgBrand', 'fgTag', 'fgAmz'].forEach(i => $(i).classList.toggle('hide', view !== 'stock'));
  // Status also narrows Every movement: the movements of the SKUs that are in stock, low or out now.
  $('fgStat').classList.toggle('hide', view !== 'stock' && view !== 'ledger');
  $('fgLstRefresh').classList.toggle('hide', !lstCanRefresh());
  $('fgLstRefresh').disabled = !!LST.busy;
  // The label has its own id rather than being reached through the checkbox's parent — a wrapper
  // that changes shape would otherwise break this silently.
  /* With stock shared (switch storeAlloc) the list picks its own SKUs, so the tick has nothing to choose. */
  $('fgZeroWrap').classList.toggle('hide', view !== 'stock' || (typeof fgaOn === 'function' && fgaOn()));
  if ($('fgaView')) $('fgaView').classList.toggle('hide', view !== 'stock' || !(typeof fgaOn === 'function' && fgaOn()));
  $('fgEntry').classList.toggle('hide', !fgiCanEntry());
  ['fgiLstBadge', 'fgiCorrBadge', 'fgiOverBadge', 'flFgBadge', 'fapBadge', 'shrBadge'].forEach(id => { const b = $(id); if (b && b.dataset) b.classList.toggle('on', b.dataset.fgview === $('fgView').value); });
  ['fgRecvXl', 'fgIssXl'].forEach(id => { if ($(id)) $(id).classList.toggle('hide', !fgiCanEntry()); });
  /* FBA lists (28 Nov): stock goes to FBA by a list, packed on FBA Dispatch, so the two scanners leave this screen. */
  const scanners = fgiCanEntry() && !(typeof fblOn === 'function' && fblOn());
  $('fgScan').classList.toggle('hide', !scanners);
  $('fgPack').classList.toggle('hide', !scanners);
  $('fgOpening').classList.toggle('hide', !fgiCanEdit());
  fgiPickCount();
  if (typeof fblvPickCount === 'function') fblvPickCount();
  /* Cards are drawn by the India Store and the waiting list only; every other view is a table, on a phone too. */
  if ($('fgTable').classList) $('fgTable').classList.remove('fg-cards');
  if (view === 'ledger') return fgiRenderLedger();
  if (view === 'pending') return fgiRenderPending();
  if (view === 'alerts') return lstRenderAlerts();
  if (view === 'fbarep' && typeof fapOn === 'function' && fapOn()) return fapRender();
  if (view === 'corr') return fgiRenderCorr();
  if (view === 'shoot' && typeof shrOn === 'function' && shrOn()) return shrRender();
  if (view === 'over') return fgiRenderOver();
  if (view === 'flow' && typeof flowFgRender === 'function') return flowFgRender();   // Production flow (preview): From QC — to accept
  fgiRenderStock(stock);
}

/** The stock list's columns that line up as figures. */
const FGI_NUM_COLS = ['Opening', 'Received', 'Issued', 'To FBA', 'In stock', 'Shopify held', 'Rate', 'Value',
  'FBA Packed', 'In Stock', 'Photoshoot', 'Custom', 'FBA Air', 'FBA Sea', 'FBA AWD', 'Excess'];

/** The movement and value cells of a stock row (switch storeAlloc off). */
function fgiMovementCells(r, holds) {
  return `<td class="num">${r.opening ? nf(r.opening) : '<span class="muted">—</span>'}</td>`
    + `<td class="num">${r.received ? nf(r.received) : '<span class="muted">—</span>'}</td>`
    + `<td class="num">${r.issued ? nf(r.issued) : '<span class="muted">—</span>'}</td>`
    + `<td class="num">${r.fba ? nf(r.fba) : '<span class="muted">—</span>'}</td>`
    + `<td class="num" style="font-weight:700;color:${r.current > 0 ? 'var(--accent)' : (r.current < 0 ? 'var(--bad)' : 'var(--muted)')}">${nf(r.current)}</td>`
    + (holds ? `<td class="num">${fgiHeldCell(r.sku)}</td>` : '')
    /* "Not counted in" and "Status" were taken off this table on 15 Sept, at Ravi's request. */
    + (st => `<td><span class="pill ${LST_PILL[st.st][0]}"${st.asin ? ` title="${esc(st.asin)}"` : ''}>${LST_PILL[st.st][1]}</span></td>`)(lstOf(r.sku))
    + `<td>${r.remark ? esc(r.remark) : '<span class="muted">—</span>'}</td>`
    /* A missing price is shown as missing. A zero would quietly value the stock at nothing. */
    + `<td class="num">${r.price === null ? '<span class="muted">none</span>' : nf(r.price)}</td>`
    + `<td class="num" style="font-weight:700">${r.value === null ? '<span class="muted">—</span>' : nf(Math.round(r.value))}</td>`;
}

/** The line above the stock list. */
function fgiStockNote(rows, onlyStock, alloc) {
  const neg = rows.filter(r => r.current < 0);
  const low = rows.filter(r => r.status.txt === 'low').length;
  const val = rows.reduce((s, r) => s + (r.value || 0), 0);
  const noPrice = rows.filter(r => r.current > 0 && r.price === null).length;
  $('fgMsg').className = neg.length ? 'err' : 'muted';
  const held = rows.filter(r => r.current !== 0 || r.pending > 0).length;
  $('fgMsg').textContent = `${nf(rows.length)} SKU(s)`
    + (alloc ? fgaCountWords(rows) : (onlyStock ? ' in stock now' : ` on record · ${nf(held)} with pieces left`))
    + (rows.length > 600 ? ' · showing the first 600 · Export covers all of them' : '')
    /* Switch storeAlloc (asked 28 Nov): the list says nothing about rates or value; it says how wide a search reaches. */
    + (alloc && (PTG.mdb || []).length ? ` · search covers all ${nf(PTG.mdb.length)} Master Database SKUs` : '')
    + (val && !alloc ? ` · ${nf(Math.round(val))} rupees of stock` : '')
    + (noPrice && !alloc ? ` · ${nf(noPrice)} in stock have no rate, so they are in the pieces and not in the value` : '')
    + (low ? ` · ${nf(low)} at or below their re-order level` : '')
    + (neg.length ? ` · ${nf(neg.length)} SKU(s) are NEGATIVE, meaning more has gone out than ever came in` : '')
    + ' · stock is opening plus what came in, less what went out — pieces still in transit from press are not stock';
  const old = alloc ? fgiFbaAgeWhy() : '';
  if (old) { $('fgMsg').className = 'err'; $('fgMsg').textContent += ' · The FBA and Excess figures cannot be relied on: ' + old; }
  const unread = alloc ? fgaSalesWhy() : '';
  if (unread) { $('fgMsg').className = 'err'; $('fgMsg').textContent += ' · ' + unread; }
  const copy = typeof shpHoldOn === 'function' && shpHoldOn() ? [fgiHoldOldWarning(), alloc ? fgaNeedOldWarning() : ''].filter(Boolean).join(' · ') : '';
  if (copy) { $('fgMsg').className = 'err'; $('fgMsg').textContent += ' · ' + copy; }
}

/** Does a stock row, or a Master Database row, carry the searched text (in lower case)? */
const fgiMatches = (r, q) => [r.sku, r.articleType, r.subtype, r.color, r.size, r.remark].join(' ').toLowerCase().includes(q);

/** The headings of the stock list, after the cell that heads the tick column (when there is one). */
const fgiStockHead = (labels, lead = '') => '<thead><tr>' + lead
  + labels.map((h, i) => `<th${i === 0 ? ' class="frz"' : (FGI_NUM_COLS.includes(h) ? ' class="num"' : '')}>${h}</th>`).join('') + '</tr></thead>';

/** Put the stock list on the screen: a table on a computer, a card per SKU on a phone, the first 600 either way.
 *  list: { head, row, card, sought } — sought is what a search that found nothing says. */
function fgiDrawRows(rows, list) {
  /* ON A PHONE, A CARD PER SKU (core/mobile.js, 2026-10-16): the same rows and the same buttons, read top to bottom. */
  const phone = typeof mobOn === 'function' && mobOn();
  if ($('fgTable').classList) $('fgTable').classList.toggle('fg-cards', phone);
  const shown = rows.slice(0, 600);
  if (!phone) $('fgTable').innerHTML = list.head + '<tbody>' + shown.map(list.row).join('') + '</tbody>';
  else $('fgTable').innerHTML = '<tbody>' + (rows.length ? shown.map(list.card).join('')
    : `<tr><td class="muted" style="padding:14px">${list.sought ? esc(list.sought) : 'No SKU matches these filters.'}</td></tr>`) + '</tbody>';
}

/** A card without its buttons: what leads it (a tick box or a blank), the picture, the SKU as a button, what it is and
 *  its figures. opens: { attr, title } — what pressing the SKU does. */
function fgiCardTop(r, lead, opens) {
  const tone = r.current > 0 ? 'var(--accent)' : (r.current < 0 ? 'var(--bad)' : 'var(--muted)');
  const st = lstOf(r.sku);
  const holds = typeof shpHoldOn === 'function' && shpHoldOn();
  const alloc = typeof fgaOn === 'function' && fgaOn();
  return lead
    + `<div class="fg-mc-img" data-img="${esc(obUC(r.sku))}" data-imgpx="64">${ptImgInner(r.sku, 64)}</div>`
    + '<div class="fg-mc-main">'
      + `<button class="ghost fg-mc-sku" ${opens.attr}="${esc(r.sku)}" title="${opens.title}">${esc(r.sku)}</button>`
      + `<div class="fg-mc-what">${esc([r.subtype || r.articleType, r.color, r.size].filter(Boolean).join(' · ')) || '<span class="muted">not in the master DB</span>'}</div>`
      + `<div class="fg-mc-tags">${st.st === 'unknown' ? '' : `<span class="pill ${LST_PILL[st.st][0]}">${LST_PILL[st.st][1]}</span>`}`
        + (r.brand ? `<span class="muted">${esc(r.brand)}</span>` : '')
        + (r.remark ? `<span class="pill">${esc(r.remark)}</span>` : '')
        + (r.pending > 0 ? `<span class="pill pill-low">${nf(r.pending)} from press</span>` : '') + '</div>'
    + '</div>'
    + `<div class="fg-mc-qty" style="color:${tone}">${nf(alloc ? Math.max(0, r.current) : r.current)}<small>in stock</small></div>`
    + (alloc ? `<div class="fg-mc-figs">${fgaCardFigs(r)}</div>` : `<div class="fg-mc-figs"><span>In <b>${nf(r.opening + r.received)}</b></span><span>Out <b>${nf(r.issued)}</b></span>`
      + `<span>FBA <b>${nf(r.fba)}</b></span>${holds ? `<span>Shopify held <b>${fgiHeldCell(r.sku)}</b></span>` : ''}${r.value === null ? '' : `<span>₹ <b>${nf(Math.round(r.value))}</b></span>`}</div>`);
}

/** The stock list with its ticks and the buttons on every row. alloc: stock is shared (switch storeAlloc). */
function fgiDrawList(rows, alloc, sought) {
  const canEd = fgiCanEdit();
  const canTick = canEd || (typeof fblOn === 'function' && fblOn() && fbaCan());   // the FBA team ticks SKUs for a list, without Edit or Delete
  const holds = typeof shpHoldOn === 'function' && shpHoldOn();
  const shownSkus = rows.slice(0, 600).map(r => r.sku);
  const allOn = canTick && shownSkus.length > 0 && shownSkus.every(s => FGI_PICK.stock.has(s));
  const head = fgiStockHead(['SKU', 'Image', 'Brand', 'Item', 'Colour', 'Size', ...(alloc ? ['FBA Packed', 'In Stock', ...FGA_SHARES.map(s => s[1])] : ['Opening', 'Received',
    'Issued', 'To FBA', 'In stock', ...(holds ? ['Shopify held'] : []), 'Amazon', 'Tag', 'Rate', 'Value']), ''],
    canTick ? `<th><input type="checkbox" data-fgall="stock"${allOn ? ' checked' : ''} title="Tick every SKU shown"></th>` : '');
  const row = r => '<tr>'
    + (canTick ? `<td><input type="checkbox" data-fgpick="${esc(r.sku)}"${FGI_PICK.stock.has(r.sku) ? ' checked' : ''}></td>` : '')
    + `<td class="frz" style="text-align:left"><button class="ghost" data-fgmoves="${esc(r.sku)}" title="Every movement of this SKU"
        style="font-family:ui-monospace,monospace;padding:2px 7px;font-size:12.5px">${esc(r.sku)}</button></td>`
    + ptImgCell(r.sku)
    + `<td>${esc(r.brand)}</td>`
    + `<td>${esc(r.subtype || r.articleType) || '<span class="muted">not in the master DB</span>'}</td>`
    + `<td>${esc(r.color)}</td><td>${esc(r.size)}</td>`
    + (alloc ? fgaCells(r) : fgiMovementCells(r, holds))
    + `<td style="white-space:nowrap">${holds && fgiMayRelease(r.sku, r.alloc) ? `<button class="ghost" data-fgrel="${esc(r.sku)}" style="padding:3px 9px;font-size:12px">Release held pieces</button> ` : ''}${fgiCanEntry() ? `<button class="ghost" data-fgentry="${esc(r.sku)}" style="padding:3px 9px;font-size:12px">Entry</button>` : ''}${canEd
      ? ` <button class="ghost" data-fgskued="${esc(r.sku)}" style="padding:3px 9px;font-size:12px" title="Correct the count, re-order level and tag">Edit</button>`
        + ` <button class="ghost" data-fgskudel="${esc(r.sku)}" style="padding:3px 9px;font-size:12px;color:var(--bad)" title="Delete every movement of this SKU">Delete</button>` : ''}</td>`
    + '</tr>';
  fgiDrawRows(rows, { head, row, card: r => fgiCard(r, canEd, canTick), sought });
}

function fgiRenderStock(stock) {
  const q = $('fgQ').value.trim().toLowerCase();
  /* Switch storeAlloc (27 Nov): the list shows who each SKU's stock is for, in place of its movement and value columns, and
   * (28 Nov) holds only the SKUs with stock now or with FBA Packed pieces (fgaListed). With FBA lists on, In Stock and FBA Packed
   * also follow the lists (fgaListRows): pieces packed on a list are FBA Packed, not In Stock. */
  const alloc = typeof fgaOn === 'function' && fgaOn();
  /* SWITCH OFF, THE LIST IS THE STORE'S REGISTER, not its shelf. A SKU that came in and went out the
   * same morning still gets its line, with what came in and where it went; ticking the box narrows
   * the list to what is actually left. */
  const onlyStock = alloc || $('fgZero').checked;
  const fBrand = $('fgBrand').value, fStat = $('fgStat').value, fTag = $('fgTag').value;
  const records = alloc ? fgaWithDispatched(stock) : stock;
  const listed = [...records.values()].map(b => {
    const m = fgiMaster(b.sku);
    const st = fgiStatus(b.sku, b.current);
    const set = (FGI.set || {})[b.sku] || {};
    const price = parseFloat(m.inventoryValuationPrice);
    return Object.assign({
      brand: String(m.brand || '').trim(), articleType: m.articleType || '', subtype: m.subtype || '',
      color: m.color || '', size: m.size || '', status: st, remark: set.remark || '',
      reorder: set.reorder == null ? '' : set.reorder,
      price: isFinite(price) ? price : null, value: isFinite(price) ? b.current * price : null,
    }, b);
  })
    /* Negative stock is never hidden. The message below warns about it, and a warning about
     * something the filter has just removed from the table is worse than no warning. */
    .filter(r => !onlyStock || (alloc ? fgaListed(r) : r.current !== 0 || r.pending > 0))
    .filter(r => !fBrand || r.brand === fBrand)
    .filter(r => !fStat || r.status.txt === fStat)
    .filter(r => !fTag || (fTag === '_none' ? !r.remark : r.remark === fTag))
    .filter(r => !$('fgAmz').value || lstOf(r.sku).st === $('fgAmz').value)
    .filter(r => !q || fgiMatches(r, q))
    /* A SKU with a photoshoot request waiting comes first, so the store sees it (Ravi, 11 Dec). */
    .sort((a, b) => (typeof shrAskedFirst === 'function' ? shrAskedFirst(a, b) : 0) || b.current - a.current || a.sku.localeCompare(b.sku));
  const rows = alloc ? fgaListRows(listed) : listed;
  FGI.shown = rows;
  const sought = alloc ? fgaSearchNote($('fgQ').value, rows, records) : '';

  ptFillSelect('fgBrand', [...new Set([...stock.values()].map(b => String(fgiMaster(b.sku).brand || '').trim()).filter(Boolean))]
    .sort().map(b => [b, b]), 'All brands');

  if (typeof fgtStockTab === 'function' && fgtStockTab()) fgtDrawList(rows, sought);
  else fgiDrawList(rows, alloc, sought);
  fgiStockNote(rows, onlyStock, alloc);
  if (sought) $('fgMsg').textContent = sought + ' · ' + $('fgMsg').textContent;
  ptImgFill(rows.slice(0, 600).map(r => r.sku), false, ptImgPatch);
}

/**
 * One SKU of the India Store on a phone: its picture, what it is, the pieces in stock in large type, and the same
 * buttons as the row on a computer (Movements = the SKU itself, Entry, Edit, Delete). The data-* names are the row's
 * own, so the one click handler on #fgTable answers both.
 */
function fgiCard(r, canEd, canTick = canEd) {
  const holds = typeof shpHoldOn === 'function' && shpHoldOn();
  const btn = (attr, label, extra) => `<button class="ghost" ${attr}="${esc(r.sku)}"${extra || ''}>${label}</button>`;
  const tick = canTick ? `<input type="checkbox" data-fgpick="${esc(r.sku)}"${FGI_PICK.stock.has(r.sku) ? ' checked' : ''} aria-label="Tick ${esc(r.sku)}">` : '<span></span>';
  return '<tr><td class="fg-mc">' + fgiCardTop(r, tick, { attr: 'data-fgmoves', title: 'Every movement of this SKU' })
    + ((fgiCanEntry() || canEd) ? '<div class="fg-mc-acts">'
      + (holds && fgiMayRelease(r.sku, r.alloc) ? btn('data-fgrel', 'Release held pieces') : '')
      + (fgiCanEntry() ? btn('data-fgentry', 'Entry') : '')
      + (canEd ? btn('data-fgskued', 'Edit') + btn('data-fgskudel', 'Delete', ' style="color:var(--bad)"') : '') + '</div>' : '')
    + '</td></tr>';
}

/** Which tile is open, and which movements it counts. '' is everything.
 *  A tile is not a second search box — it is the rows behind the figure that was clicked. */
let FGI_KPI = '';
/** The tile that is open. Declared beside the filter it drives, so the render can never read it
 *  before it exists. */
let FGI_KPI_ON = '';
const FGI_KPI_ROWS = {
  opening: { label: 'opening stock', is: r => r.txnType === 'OPENING' && !r.adjust },
  count: { label: 'count corrections', is: r => r.txnType === 'OPENING' && !!r.adjust },
  received: { label: 'what came in', is: r => r.txnType === 'RECEIVE' || (r.txnType === 'TRANSFER_IN' && r.confirmed === true) },
  out: { label: 'what went out', is: r => r.txnType === 'ISSUE' || r.txnType === 'FBA' || r.txnType === 'FBA_RETURN' },
  fba: { label: 'what went to FBA', is: r => r.txnType === 'FBA' || r.txnType === 'FBA_RETURN' },
};

/** What a movement is called on screen. */
const fgiMoveWord = r => (r.txnType === 'OPENING' && r.adjust ? 'count correction'
  : (r.txnType === 'FBA_RETURN' ? 'back from FBA' : String(r.txnType || '').replace(/_/g, ' ').toLowerCase()));

function fgiRenderLedger() {
  const q = $('fgQ').value.trim().toLowerCase();
  const d1 = $('fgD1').value, d2 = $('fgD2').value;
  /* The row's own date is day-first; the pickers are ISO. Compared as milliseconds so neither
   * format has to be trusted to sort as text. */
  const ms = r => ptDtMs(r.date) || ptDtMs(r.createdAt);
  const from = d1 ? new Date(d1 + 'T00:00:00').getTime() : 0;
  const to = d2 ? new Date(d2 + 'T23:59:59').getTime() : Infinity;
  const kpi = FGI_KPI_ROWS[FGI_KPI];
  const fStat = $('fgStat').value;
  const rows = (FGI.rows || [])
    .filter(r => !kpi || kpi.is(r))
    .filter(r => { const m = ms(r); return !m || (m >= from && m <= to); })
    .filter(r => !fStat || fgiStatus(r.sku, fgiOf(r.sku).current).txt === fStat)
    .filter(r => !q || [r.sku, r.txnType, r.issuedFor, r.receivedFrom, r.reason, r.remarks, r.createdBy].join(' ').toLowerCase().includes(q))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  FGI.shown = rows;
  const pill = { OPENING: '', TRANSFER_IN: 'pill-low', RECEIPT_CONFIRM: 'pill-ok', ISSUE: 'pill-out', RETURN_TO_PRESS: 'pill-out', FBA: 'pill-out', FBA_RETURN: 'pill-ok' };
  const canEd = fgiCanEdit();
  const pickable = rows.slice(0, 600).filter(r => !fgiIsMarker(r)).map(fgiRowId);
  const allOn = canEd && pickable.length > 0 && pickable.every(id => FGI_PICK.ledger.has(id));
  const head = '<thead><tr>' + (canEd ? `<th><input type="checkbox" data-fgall="ledger"${allOn ? ' checked' : ''} title="Tick every movement shown"></th>` : '')
    + ['When', 'What', 'SKU', 'Image', 'Qty', 'For / from', 'Reason', 'By', 'Remarks', 'State', '']
    .map((h, i) => `<th${i === 0 ? ' class="frz"' : (i === 4 ? ' class="num"' : '')}>${h}</th>`).join('') + '</tr></thead>';
  $('fgTable').innerHTML = head + '<tbody>' + rows.slice(0, 600).map(r => '<tr>'
    + (canEd ? `<td>${fgiIsMarker(r) ? '' : `<input type="checkbox" data-fgpick="${esc(fgiRowId(r))}"${FGI_PICK.ledger.has(fgiRowId(r)) ? ' checked' : ''}>`}</td>` : '')
    + `<td class="frz">${esc(String(r.createdAt || '').slice(0, 16).replace('T', ' '))}</td>`
    + `<td><span class="pill ${pill[r.txnType] || ''}">${esc(fgiMoveWord(r))}</span>${fgiEditsOf(r).length ? `<div class="muted" style="font-size:10px">edited</div>` : ''}</td>`
    + `<td style="font-family:ui-monospace,monospace;text-align:left">${esc(r.sku)}</td>`
    + ptImgCell(r.sku)
    + `<td class="num" style="font-weight:700">${nf(fgiNum(r.qty))}</td>`
    + `<td style="text-align:left">${esc(r.issuedFor || r.receivedFrom || r.fromPress || '')}${r.orderNo
      ? `<div class="muted" style="font-size:10.5px;font-family:ui-monospace,monospace">${r.orderSource === 'external' ? '<span class="pill" style="font-size:9.5px;padding:0 5px">EXT</span> ' : ''}${esc(r.orderNo)}${r.orderSource === 'external' && r.extOrderFrom ? ' · ' + esc(r.extOrderFrom) : ''}</div>` : ''}</td>`
    + `<td style="text-align:left">${esc(r.reason || (r.handoverTo ? 'handed to ' + r.handoverTo : '')) || '<span class="muted">—</span>'}</td>`
    + `<td>${esc(String(r.createdBy || '').split('@')[0])}</td>`
    + `<td style="text-align:left;font-size:11.5px" class="muted">${esc(r.remarks)}</td>`
    + `<td>${r.txnType === 'FBA'
      ? (s => `<span class="pill ${FBA_PILL[s.st][0]}">${FBA_PILL[s.st][1]}</span>`
          + (s.returned && s.st !== 'returned' ? `<div class="muted" style="font-size:10px">${nf(s.returned)} back</div>` : ''))(fbaState(r))
      : r.txnType !== 'TRANSFER_IN' ? '<span class="muted">—</span>'
      : (r.reversed ? '<span class="pill pill-out">returned</span>'
        : (r.confirmed ? '<span class="pill pill-ok">counted in</span>' : '<span class="pill pill-low">waiting</span>'))}</td>`
    + `<td style="white-space:nowrap">${canEd && !fgiIsMarker(r)
      ? `<button class="ghost" data-fged="${esc(fgiRowId(r))}" style="padding:2px 9px;font-size:12px">Edit</button>`
        + ` <button class="ghost" data-fgdel="${esc(fgiRowId(r))}" style="padding:2px 9px;font-size:12px;color:var(--bad)">Delete</button>` : ''}${fgiCorrCell(r)}</td>`
    + '</tr>').join('') + '</tbody>';
  $('fgMsg').className = 'muted';
  const inn = rows.filter(r => FGI_KINDS[r.txnType] ? FGI_KINDS[r.txnType].dir > 0 : (r.txnType === 'OPENING' || r.txnType === 'FBA_RETURN'))
    .reduce((s, r) => s + fgiNum(r.qty), 0);
  const out = rows.filter(r => FGI_KINDS[r.txnType] && FGI_KINDS[r.txnType].dir < 0).reduce((s, r) => s + fgiNum(r.qty), 0);
  $('fgMsg').textContent = `${nf(rows.length)} movement(s), newest first`
    + (kpi ? ` · ${kpi.label} only${FGI_KPI_ON ? ' — press the same tile again for everything' : ''}` : '')
    + ` · ${nf(inn)} in, ${nf(out)} out`
    + ((d1 || d2) ? ' · in the dates chosen' : '')
    + (rows.length > 600 ? ' · showing the first 600' : '')
    + ' · a receipt row is a marker; its quantity is not added again';
}

function fgiRenderPending() {
  const rows = fgiPending().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  FGI.shown = rows;
  const head = '<thead><tr>' + ['Sent', 'SKU', 'Image', 'Item', 'Pieces sent', 'Sent by', 'Remarks', '']
    .map((h, i) => `<th${i === 0 ? ' class="frz"' : (i === 4 ? ' class="num"' : '')}>${h}</th>`).join('') + '</tr></thead>';
  /* On a phone, a card per transfer with its Count it in button (core/mobile.js). */
  if ($('fgTable').classList) $('fgTable').classList.toggle('fg-cards', (typeof mobOn === 'function' && mobOn()));
  if ((typeof mobOn === 'function' && mobOn())) $('fgTable').innerHTML = '<tbody>' + (rows.length ? rows.map(r => '<tr><td class="fg-mc">'
    + '<span></span>'
    + `<div class="fg-mc-img" data-img="${esc(obUC(r.sku))}" data-imgpx="64">${ptImgInner(r.sku, 64)}</div>`
    + `<div class="fg-mc-main"><div class="fg-mc-sku">${esc(r.sku)}</div>`
      + `<div class="fg-mc-what">${esc([fgiMaster(r.sku).subtype, fgiMaster(r.sku).color, fgiMaster(r.sku).size].filter(Boolean).join(' · '))}</div>`
      + `<div class="fg-mc-what">${esc(String(r.createdAt || '').slice(0, 16).replace('T', ' '))} · ${esc(String(r.createdBy || '').split('@')[0])}</div>`
      + (r.remarks ? `<div class="fg-mc-what">${esc(r.remarks)}</div>` : '') + '</div>'
    + `<div class="fg-mc-qty">${nf(fgiNum(r.qty))}<small>pcs sent</small></div>`
    + (fgiCanEdit() ? `<div class="fg-mc-acts"><button data-fgrcv="${esc(r._id || r.id)}">Count it in</button></div>` : '')
    + '</td></tr>').join('') : '<tr><td class="muted" style="padding:16px">Nothing is waiting to be counted in.</td></tr>') + '</tbody>';
  else $('fgTable').innerHTML = head + '<tbody>' + (rows.length ? rows.map(r => '<tr>'
    + `<td class="frz">${esc(String(r.createdAt || '').slice(0, 16).replace('T', ' '))}</td>`
    + `<td style="font-family:ui-monospace,monospace;text-align:left">${esc(r.sku)}</td>`
    + ptImgCell(r.sku)
    + `<td>${esc([fgiMaster(r.sku).subtype, fgiMaster(r.sku).color, fgiMaster(r.sku).size].filter(Boolean).join(' · '))}</td>`
    + `<td class="num" style="font-weight:700">${nf(fgiNum(r.qty))}</td>`
    + `<td>${esc(String(r.createdBy || '').split('@')[0])}</td>`
    + `<td style="text-align:left;font-size:11.5px" class="muted">${esc(r.remarks)}</td>`
    + `<td>${fgiCanEdit() ? `<button data-fgrcv="${esc(r._id || r.id)}" style="padding:3px 9px;font-size:12px">Count it in</button>` : ''}</td>`
    + '</tr>').join('') : '<tr><td colspan="8" class="muted" style="padding:16px">Nothing is waiting to be counted in.</td></tr>') + '</tbody>';
  $('fgMsg').className = 'muted';
  $('fgMsg').textContent = rows.length
    ? `${nf(rows.length)} transfer(s) sent from press and not yet counted into the store. Until they are, they are not stock.`
    : 'Everything sent from press has been counted in.';
  ptImgFill(rows.map(r => r.sku), false, ptImgPatch);
}

/* ---- press → the store ---- */
let FGT = { picked: new Map() };

async function fgiTransferOpen() {
  if (!ME.admin) return;
  await ptNeed(PTG_ALL, { why: 'finished-goods', has: 'press' });
  FGT = { picked: new Map() };
  const rows = (PTG.press || []).filter(r => r && fgiPressLeft(r) > 0)
    .sort((a, b) => ptDtMs(b.entryDate || b.addedAt) - ptDtMs(a.entryDate || a.addedAt));
  ptOpenDialog({
    title: 'Send finished pieces to the store',
    subtitle: `${nf(rows.length)} press entr${rows.length === 1 ? 'y has' : 'ies have'} pieces still to send`,
    note: 'Put in how many of each you are sending. Less than the whole row is fine — the rest stays '
      + 'open in Press. Nothing becomes stock until somebody counts it in at the store.',
    html: `<input id="fgtQ" type="text" placeholder="Search SKU / order / colour" style="width:100%;margin-bottom:8px">
      <div class="xlwrap" style="max-height:46vh;border:1px solid var(--line);border-radius:10px">
        <table class="xl" id="fgtTable"></table></div>
      <div id="fgtTot" class="muted" style="margin-top:8px;font-size:12.5px"></div>
      <label style="display:block;margin-top:8px">Remarks<input id="fgtRemarks" type="text" placeholder="optional"></label>`,
    onSave: fgiTransferSave,
    memory: 'fgTransfer',  // my previous entry in grey (core/form-memory.js)
    saveLabel: 'Send to the store',
  });
  ptDebounce('fgtQ', () => fgiTransferRows(rows));
  fgiTransferRows(rows);
}

function fgiTransferRows(rows) {
  const q = ($('fgtQ') || {}).value ? $('fgtQ').value.trim().toLowerCase() : '';
  const shown = rows.filter(r => !q || [r.sku, r.orderNo, r.articleType, r.color, r.size].join(' ').toLowerCase().includes(q));
  $('fgtTable').innerHTML = '<thead><tr>'
    + ['SKU', 'Item', 'Order', 'Pressed', 'Already sent', 'Left', 'Sending now'].map((h, i) =>
      `<th${i >= 3 ? ' class="num"' : ''}>${h}</th>`).join('') + '</tr></thead><tbody>'
    + shown.slice(0, 400).map(r => {
      const left = fgiPressLeft(r), id = r.id || r._key;
      return '<tr>'
        + `<td style="font-family:ui-monospace,monospace;text-align:left">${esc(r.sku)}</td>`
        + `<td style="text-align:left;font-size:11.5px">${esc([r.articleSubtype || r.articleType || r.itemName, r.color, r.size].filter(Boolean).join(' · '))}</td>`
        + `<td>${esc(r.orderNo) || '<span class="muted">none</span>'}</td>`
        + `<td class="num">${nf(parseInt(r.pieces, 10) || 0)}</td>`
        + `<td class="num">${fgiNum(r.transferredQty) ? nf(fgiNum(r.transferredQty)) : '<span class="muted">—</span>'}</td>`
        + `<td class="num" style="font-weight:700">${nf(left)}</td>`
        + `<td class="num"><input data-fgt="${esc(id)}" type="number" min="0" max="${left}" step="1"`
        + ` value="${esc(FGT.picked.get(id) || '')}" placeholder="0" style="width:84px;text-align:right"></td></tr>`;
    }).join('') + '</tbody>';
  if (shown.length > 400) $('fgtTot').textContent = `Showing the first 400 of ${nf(shown.length)} rows — narrow the search to reach the rest.`;
  fgiTransferTotal();
}

function fgiTransferTotal() {
  let n = 0, pcs = 0;
  FGT.picked.forEach(v => { const q = parseInt(v, 10) || 0; if (q > 0) { n++; pcs += q; } });
  const el = $('fgtTot'); if (el && !/Showing the first/.test(el.textContent || ''))
    el.textContent = n ? `${nf(n)} row(s) · ${nf(pcs)} piece(s) to send` : 'Nothing entered yet.';
}

async function fgiTransferSave() {
  const picks = [];
  FGT.picked.forEach((v, id) => { const q = parseInt(v, 10) || 0; if (q > 0) picks.push({ id, qty: q }); });
  if (!picks.length) return 'Put a quantity against at least one row.';
  const remarks = String(($('fgtRemarks') || {}).value || '').trim();
  const now = new Date().toISOString();
  const updates = {}, added = [];
  for (const p of picks) {
    const r = (PTG.press || []).find(x => (x.id || x._key) === p.id);
    if (!r) return 'One of those press rows is no longer there — refresh and try again.';
    const left = fgiPressLeft(r);
    /* Checked again at save: the browser could have been open while somebody else sent the same row. */
    if (p.qty > left) return `${obUC(r.sku)} has only ${nf(left)} piece(s) left on that press entry, not ${nf(p.qty)}.`;
    const rec = { _id: fgiNewId('TRF'), txnType: 'TRANSFER_IN', sku: obUC(r.sku), qty: p.qty,
      fromPress: r.id || r._key, orderNo: r.orderNo || '', remarks,
      confirmed: false, createdAt: now, createdBy: ME.email };
    updates['pt_fgiLedger/' + rec._id] = rec;
    // The press row remembers how much of it has gone, so it can never be sent twice.
    updates['pt_pressInventory/' + (r.id || r._key) + '/transferredQty'] = fgiNum(r.transferredQty) + p.qty;
    added.push({ rec, r, qty: p.qty });
  }
  await ptPatch(updates);
  added.forEach(({ rec, r, qty }) => {
    FGI.rows = (FGI.rows || []).concat(rec);
    r.transferredQty = fgiNum(r.transferredQty) + qty;
  });
  renderFgi();
  $('fgMsg').className = 'muted';
  $('fgMsg').textContent = `${nf(picks.length)} transfer(s) sent, ${nf(picks.reduce((s, p) => s + p.qty, 0))} piece(s). `
    + 'They are not stock until they are counted in — see "Waiting to be counted in".';
  return '';
}

/* ---- counting a transfer into the store ---- */
function fgiReceiveOpen(id) {
  const tr = (FGI.rows || []).find(r => (r._id || r.id) === id); if (!tr) return;
  const sent = fgiNum(tr.qty);
  ptOpenDialog({
    title: 'Count in ' + obUC(tr.sku),
    subtitle: `${nf(sent)} piece(s) sent from press on ${String(tr.createdAt || '').slice(0, 10)}`
      + `${tr.createdBy ? ' by ' + String(tr.createdBy).split('@')[0] : ''}`,
    note: 'Count what actually arrived. If it does not match what was sent, this will not go through — '
      + 'a difference is a real thing to look into, not something to write over.',
    html: `<div class="ptgrid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
        <label>Pieces sent<input type="text" value="${nf(sent)}" readonly style="background:var(--hover);color:var(--muted)"></label>
        <label>Pieces counted<input id="fgrGot" type="number" min="0" step="1" placeholder="count them"></label>
        <label style="grid-column:1/-1">Remarks<input id="fgrRemarks" type="text" placeholder="optional"></label>
      </div>`,
    onSave: () => fgiReceiveSave(id),
    memory: 'fgReceive',  // my previous entry in grey (core/form-memory.js)
    saveLabel: 'Count it in',
    alt: { label: 'Send it back to press', run: () => fgiReturnSave(id) },
  });
}

async function fgiReceiveSave(id) {
  if (!fgiCanEdit()) return FGI_NO_EDIT;
  const tr = (FGI.rows || []).find(r => (r._id || r.id) === id); if (!tr) return 'That transfer is gone.';
  const got = parseInt(($('fgrGot') || {}).value, 10);
  if (!isFinite(got) || got < 0) return 'Put in how many pieces you counted.';
  const sent = fgiNum(tr.qty);
  if (got !== sent) return `${nf(sent)} were sent and ${nf(got)} were counted. Find the difference first — `
    + 'send the transfer back to press if it was wrong, or count again.';
  const now = new Date().toISOString();
  const marker = { _id: fgiNewId('RCV'), txnType: 'RECEIPT_CONFIRM', sku: obUC(tr.sku), qty: got,
    linkedTransferId: tr._id || tr.id, remarks: String(($('fgrRemarks') || {}).value || '').trim(),
    receivedBy: ME.email, createdAt: now, createdBy: ME.email };
  /* Both in one PATCH: a confirmed transfer with no marker, or a marker with an unconfirmed
   * transfer, would each leave the ledger telling two different stories. */
  await ptPatch({
    ['pt_fgiLedger/' + (tr._id || tr.id) + '/confirmed']: true,
    ['pt_fgiLedger/' + (tr._id || tr.id) + '/confirmedAt']: now,
    ['pt_fgiLedger/' + (tr._id || tr.id) + '/receivedBy']: ME.email,
    ['pt_fgiLedger/' + (tr._id || tr.id) + '/receivedQty']: got,
    ['pt_fgiLedger/' + marker._id]: marker,
  });
  tr.confirmed = true; tr.confirmedAt = now; tr.receivedBy = ME.email; tr.receivedQty = got;
  FGI.rows = (FGI.rows || []).concat(marker);
  fgiSrvStale();
  renderFgi();
  $('fgMsg').className = 'muted';
  $('fgMsg').textContent = `${nf(got)} piece(s) of ${obUC(tr.sku)} counted into the store. They are stock now.`;
  return '';
}

async function fgiReturnSave(id) {
  if (!fgiCanEdit()) return FGI_NO_EDIT;
  const tr = (FGI.rows || []).find(r => (r._id || r.id) === id); if (!tr) return 'That transfer is gone.';
  const why = String(($('fgrRemarks') || {}).value || '').trim();
  if (!why) return 'Say why it is going back — that remark is the only record of what was wrong.';
  /* Another PC may have counted this transfer in, or sent it back, since this screen read it. Counted in, it is stock and
   * sending it back would take pieces out of the store without a check; sent back, it would be reversed twice. */
  const fresh = await ptGet('pt_fgiLedger/' + id);
  if (!fresh || fresh.txnType !== 'TRANSFER_IN') return 'That transfer is gone.';
  Object.assign(tr, fresh);
  if (tr.confirmed === true) return `${obUC(tr.sku)}: those ${nf(fgiNum(tr.qty))} piece(s) were already counted into the store — they are stock now, `
    + 'so they cannot be sent back to press from here. If the count was wrong, delete the transfer from Every movement.';
  if (tr.reversed === true) return `${obUC(tr.sku)}: that transfer has already been sent back to press.`;
  const now = new Date().toISOString();
  const marker = { _id: fgiNewId('RET'), txnType: 'RETURN_TO_PRESS', sku: obUC(tr.sku), qty: fgiNum(tr.qty),
    linkedTransferId: tr._id || tr.id, remarks: why, createdAt: now, createdBy: ME.email };
  const press = (PTG.press || []).find(x => (x.id || x._key) === tr.fromPress);
  const updates = {
    ['pt_fgiLedger/' + (tr._id || tr.id) + '/reversed']: true,
    ['pt_fgiLedger/' + (tr._id || tr.id) + '/reversedAt']: now,
    ['pt_fgiLedger/' + marker._id]: marker,
  };
  // The pieces become available on the press row again, or they are lost to both sides.
  if (press) updates['pt_pressInventory/' + (press.id || press._key) + '/transferredQty'] = Math.max(0, fgiNum(press.transferredQty) - fgiNum(tr.qty));
  await ptPatch(updates);
  tr.reversed = true; tr.reversedAt = now;
  if (press) press.transferredQty = Math.max(0, fgiNum(press.transferredQty) - fgiNum(tr.qty));
  FGI.rows = (FGI.rows || []).concat(marker);
  fgiSrvStale();
  renderFgi();
  $('fgMsg').className = 'muted';
  $('fgMsg').textContent = `${nf(fgiNum(tr.qty))} piece(s) of ${obUC(tr.sku)} sent back to press`
    + (press ? ' and available there again.' : '. The original press entry could not be found, so nothing was given back to it — check Press Inventory.');
  return '';
}

/* ---- the old two-part issue form is replaced by the one entry form below ---- */
const fgiIssueOpen = sku => fgiEntryOpen('ISSUE', sku);
const fgiFbaOpen = sku => fgiEntryOpen('FBA', sku);
const fgiReceiveNewOpen = () => fgiEntryOpen('RECEIVE', '');

/* ---- opening stock ---- */
function fgiOpeningOpen() {
  ptOpenDialog({
    title: 'Opening stock',
    subtitle: 'What was already in the store before this ledger started',
    note: 'One line per SKU, as "SKU, pieces" — paste it straight out of a spreadsheet if you like. '
      + 'An opening entry is also how a miscount is corrected: a negative number takes stock away.',
    html: `<label style="display:block">SKU and pieces
        <textarea id="fgoText" rows="10" placeholder="RPC165-2020, 120&#10;RTC627-6060, 45"
          style="width:100%;font-family:ui-monospace,monospace;font-size:12.5px"></textarea></label>
      <label style="display:block;margin-top:8px">Remarks<input id="fgoRemarks" type="text" placeholder="what this count was"></label>
      <div id="fgoPrev" class="muted" style="margin-top:8px;font-size:12.5px"></div>`,
    onSave: fgiOpeningSave,
    memory: 'fgOpening',  // my previous entry in grey (core/form-memory.js)
    saveLabel: 'Add to the ledger',
  });
  ptDebounce('fgoText', fgiOpeningPreview);
  fgiNeedMaster().then(fgiOpeningPreview);
}

/** Whole pieces from what was typed: 120, -8, or 1,200 (thousands, groups of exactly three). Anything else is null — 2.5 and
 *  1,20 are refused rather than guessed, because a guessed stock figure is a wrong stock figure. */
function fgiOpeningQty(text) {
  if (/^-?\d{1,3}(,\d{3})+$/.test(text)) return parseInt(text.replace(/,/g, ''), 10);
  if (/^-?\d+$/.test(text)) return parseInt(text, 10);
  return null;
}

/** One line per SKU: the SKU, then the pieces after a comma, tab or spaces, so a paste from anywhere works. */
function fgiOpeningParse(text) {
  const out = [], bad = [];
  String(text || '').split(/\r?\n/).forEach((line, i) => {
    const s = line.trim(); if (!s) return;
    const m = s.match(/^(.+?)(?:\s*[,\t]\s*|\s+)(-?[\d,.]+)$/);
    if (!m) { bad.push(`Line ${i + 1}: "${s}" has no quantity.`); return; }
    const qty = fgiOpeningQty(m[2]);
    if (qty === null) { bad.push(`Line ${i + 1}: "${m[2]}" is not a whole number of pieces — write 1200 or 1,200.`); return; }
    if (qty === 0) { bad.push(`Line ${i + 1}: "${m[2]}" is not a quantity.`); return; }
    out.push({ sku: obUC(m[1]), qty });
  });
  return { out, bad };
}

/** Why these opening lines may not be saved because they take a SKU below zero, or ''. A negative line is how a miscount is
 *  corrected, and it is held to the same rule as every other way stock leaves: not below zero, unless it was already there and
 *  this makes it no worse. */
function fgiOpeningShort(lines) {
  const change = new Map();
  lines.forEach(l => change.set(l.sku, (change.get(l.sku) || 0) + l.qty));
  const stock = fgiStock();
  const below = [...change].map(([sku, d]) => { const before = (stock.get(sku) || { current: 0 }).current; return { sku, before, after: before + d }; })
    .filter(x => x.after < 0 && x.after < x.before);
  if (!below.length) return '';
  return `That would take ${below.slice(0, 6).map(x => `${x.sku} to ${nf(x.after)}`).join(', ')}${below.length > 6 ? ` and ${below.length - 6} more` : ''} below zero. `
    + 'A correction cannot take away pieces the store does not hold.';
}

function fgiOpeningPreview() {
  const { out, bad } = fgiOpeningParse(($('fgoText') || {}).value);
  const known = new Set((PTG.mdb || []).map(r => obUC(r.sku)));
  const unknown = out.filter(r => !known.has(r.sku)).map(r => r.sku);
  const el = $('fgoPrev'); if (!el) return;
  el.className = (bad.length || unknown.length) ? 'err' : 'muted';
  el.textContent = bad.length ? bad.slice(0, 4).join(' ')
    : `${nf(out.length)} line(s) · ${nf(out.reduce((s, r) => s + r.qty, 0))} piece(s)`
      + (unknown.length ? ` · not in the master database: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ` and ${unknown.length - 5} more` : ''}` : '');
}

async function fgiOpeningSave() {
  if (!fgiCanEdit()) return FGI_NO_EDIT;
  const { out, bad } = fgiOpeningParse(($('fgoText') || {}).value);
  if (bad.length) return bad.slice(0, 4).join(' ');
  if (!out.length) return 'Nothing to add.';
  await fgiNeedMaster();
  if (!(PTG.mdb || []).length) return 'Nothing was saved — the master database could not be read just now, so the SKUs cannot be checked. Try again.';
  const known = new Set((PTG.mdb || []).map(r => obUC(r.sku)));
  const unknown = [...new Set(out.filter(r => !known.has(r.sku)).map(r => r.sku))];
  /* A SKU the master does not know would sit in the store with no name, size or picture for ever. */
  if (unknown.length) return `Not in the master database: ${unknown.slice(0, 6).join(', ')}`
    + `${unknown.length > 6 ? ` and ${unknown.length - 6} more` : ''}. Add them there first, or take those lines out.`;
  if (out.some(r => r.qty < 0)) { const unread = await fgiStockReread(); if (unread) return unread; }
  const short = fgiOpeningShort(out); if (short) return short;
  const remarks = String(($('fgoRemarks') || {}).value || '').trim();
  const now = new Date().toISOString();
  const updates = {}, recs = [];
  out.forEach(r => {
    const rec = { _id: fgiNewId('OPN'), txnType: 'OPENING', sku: r.sku, qty: r.qty, remarks,
      createdAt: now, createdBy: ME.email };
    updates['pt_fgiLedger/' + rec._id] = rec; recs.push(rec);
  });
  await ptPatch(updates);
  FGI.rows = (FGI.rows || []).concat(recs);
  fgiSrvStale();
  renderFgi();
  $('fgMsg').className = 'muted';
  $('fgMsg').textContent = `${nf(recs.length)} opening line(s) added, ${nf(out.reduce((s, r) => s + r.qty, 0))} piece(s).`;
  return '';
}

/* ---- wiring ---- */
/** Show a button's answer in the screen's message box: nothing when it went through, the reason when it did not. */
function fgiSay(why) {
  if (!why) return;
  $('fgMsg').className = 'err'; $('fgMsg').textContent = why;
}
/** A button whose save threw (offline, refused): said on the screen and in the console, not left as an uncaught error. */
function fgiButtonFailed(what, e) {
  console.warn('[finished goods] ' + what + ' failed:', e);
  fgiSay(`${what} did not go through (${e.message || e}). Check the connection and press the button again.`);
}
/** Every button of the stock, movement and review lists (and of the article panel, fg-tabs.js). */
function fgiTableClick(e) {
  const pk = e.target.closest('[data-fgpick]');
  if (pk) {
    const set = $('fgView').value === 'stock' ? FGI_PICK.stock : FGI_PICK.ledger;
    const k = pk.getAttribute('data-fgpick');
    if (pk.checked) set.add(k); else set.delete(k);
    fgiPickCount();
    if (typeof fblvPickCount === 'function') fblvPickCount();
    return;
  }
  const al = e.target.closest('[data-fgall]');
  if (al) {
    const stockView = al.getAttribute('data-fgall') === 'stock';
    const set = stockView ? FGI_PICK.stock : FGI_PICK.ledger;
    (FGI.shown || []).slice(0, 600).forEach(r => {
      if (!stockView && fgiIsMarker(r)) return;
      const k = stockView ? r.sku : fgiRowId(r);
      if (al.checked) set.add(k); else set.delete(k);
    });
    renderFgi();
    return;
  }
  const lc = e.target.closest('[data-lstclose]'); if (lc) return lstCloseOpen(lc.getAttribute('data-lstclose'));
  const ov = e.target.closest('[data-fgoverok]');
  if (ov) return fgiOverReview(ov.getAttribute('data-fgoverok')).then(fgiSay).catch(e => fgiButtonFailed('Marking that receipt reviewed', e));
  const cq = e.target.closest('[data-fgcreq]'); if (cq) return fgiCorrOpen(cq.getAttribute('data-fgcreq'));
  const cok = e.target.closest('[data-fgcok]');
  if (cok) return fgiCorrApprove(cok.getAttribute('data-fgcok')).then(fgiSay).catch(e => fgiButtonFailed('Approving that correction', e));
  const cno = e.target.closest('[data-fgcno]'); if (cno) return fgiCorrRejectOpen(cno.getAttribute('data-fgcno'));
  const ed = e.target.closest('[data-fged]'); if (ed) return fgiEditOpen(ed.getAttribute('data-fged'));
  const se = e.target.closest('[data-fgskued]'); if (se) return fgiSkuEditOpen(se.getAttribute('data-fgskued'));
  const sd = e.target.closest('[data-fgskudel]'); if (sd) return fgiSkuDeleteAsk([sd.getAttribute('data-fgskudel')]);
  const mv = e.target.closest('[data-fgmoves]');
  if (mv) {
    /* One SKU, everything that ever happened to it — the question this screen is opened with. */
    $('fgView').value = 'ledger';
    $('fgQ').value = mv.getAttribute('data-fgmoves');
    $('fgD1').value = ''; $('fgD2').value = ''; $('fgStat').value = '';
    return renderFgi();
  }
  const rel = e.target.closest('[data-fgrel]'); if (rel) return fgiReleaseOpen(rel.getAttribute('data-fgrel'));
  const cu = e.target.closest('[data-fgacustom]'); if (cu) return fgaCustomOpen(cu.getAttribute('data-fgacustom'));
  const nd = e.target.closest('[data-fgand]'); if (nd) return fgaNewDevOpen(nd.getAttribute('data-fgand'), nd.getAttribute('data-fgalane'));
  const apOk = e.target.closest('[data-fapok]'); if (apOk) return fapApprovePress(apOk);
  const apNo = e.target.closest('[data-fapno]'); if (apNo) return fapRejectOpen(apNo.getAttribute('data-fapno'));
  const n = e.target.closest('[data-fgentry]'); if (n) return fgiEntryOpen('ISSUE', n.getAttribute('data-fgentry'));
  const s = e.target.closest('[data-fgset]'); if (s) return fgiSetOpen(s.getAttribute('data-fgset'));
  const r = e.target.closest('[data-fgrcv]'); if (r) return fgiReceiveOpen(r.getAttribute('data-fgrcv'));
  const d = e.target.closest('[data-fgdel]'); if (d) return fgiDeleteAsk(d.getAttribute('data-fgdel'));
}
$('fgTable').addEventListener('click', fgiTableClick);
/* On the new page the form opens on the kind of entry its tab is for (fg-tabs.js). */
$('fgEntry').onclick = () => fgiEntryOpen(typeof fgtEntryType === 'function' ? fgtEntryType() : 'RECEIVE', '');
if ($('fgRecvXl')) $('fgRecvXl').onclick = () => fgiRecvXlOpen();
if ($('fgIssXl')) $('fgIssXl').onclick = () => fgiXlOpen('ISSUE');
$('fgScan').onclick = () => fgiScanOpen();
$('fgEditPicked').onclick = () => ($('fgView').value === 'stock' ? fgiSkuBulkEditOpen() : fgiBulkEditOpen());
$('fgDelPicked').onclick = () => ($('fgView').value === 'stock' ? fgiSkuDeleteAsk([...FGI_PICK.stock]) : fgiBulkDeleteAsk());
/* "Fetch live stock", "Start over" and "Send from press" were taken off this screen on 12 Sept: the
 * register is entered here and nowhere else now. fgiSeedOpen, fgiWipeOpen and fgiTransferOpen are
 * left defined on purpose — they are the only written description of how the seeding worked, and a
 * button can be put back in one line if it is ever wanted. */
['fgBrand', 'fgStat', 'fgTag', 'fgAmz', 'fgD1', 'fgD2'].forEach(id => $(id).addEventListener('change', renderFgi));
if ($('fgaView')) $('fgaView').addEventListener('change', renderFgi);
/** Finished Goods Refresh (18 Nov 2026): the screen had none, so the store reloaded the page to see another PC's
 *  receipts. The ledger and the press-pending list are read again from their live copies (nothing downloaded) and
 *  the screen redrawn without going blank. Ticks are cleared, as on any fresh read, since a ticked row may have
 *  changed. A failed read shows on the screen. */
async function fgiRefresh() {
  fgiSrvStale();   // the server's list, when it is on, is asked again
  try {
    const [led] = await Promise.all([ptGet('pt_fgiLedger'), ptReadReg('press')]);
    FGI.rows = ptList(led); FGI.err = ''; FGI.at = ptStamp();
    if (typeof shpHoldOn === 'function' && shpHoldOn()) await fgiHoldReread();   // unread: the list keeps the last figure; every save reads it again
    if (typeof fapOn === 'function' && fapOn()) await fapReread();   // unread: said in the console there
  } catch (e) { FGI.err = e.message || String(e); }
  FGI_PICK = { stock: new Set(), ledger: new Set() };
  renderFgi();
}
$('fgRefresh').onclick = () => ptRefreshButton($('fgRefresh'), fgiRefresh);

$('fgLstRefresh').onclick = async () => {
  $('fgLstRefresh').disabled = true;
  const why = await lstRefresh(t => { $('fgMsg').className = 'muted'; $('fgMsg').textContent = t; });
  $('fgLstRefresh').disabled = false;
  if (why) { $('fgMsg').className = 'err'; $('fgMsg').textContent = why; return; }
  const said = $('fgMsg').textContent;
  renderFgi();
  $('fgMsg').className = 'muted'; $('fgMsg').textContent = said;
};
$('ptDlgBody').addEventListener('input', e => {
  const el = e.target.closest('[data-fgt]');
  if (el) { FGT.picked.set(el.getAttribute('data-fgt'), el.value); fgiTransferTotal(); }
});
$('fgView').addEventListener('change', renderFgi);
$('fgView').addEventListener('change', () => { if (typeof fapViewOpened === 'function') fapViewOpened(); });
if ($('fgAlerts')) $('fgAlerts').addEventListener('click', e => {
  const b = e.target && e.target.closest ? e.target.closest('[data-fgview]') : null;
  if (!b) return;
  $('fgView').value = $('fgView').value === b.dataset.fgview ? 'stock' : b.dataset.fgview;   // pressed again: back to the store
  renderFgi();
  if (typeof fapViewOpened === 'function') fapViewOpened();
});
$('fgKpis').addEventListener('click', e => {
  const t = e.target.closest('[data-fgkpi]');
  if (!t) return;
  const k = t.getAttribute('data-fgkpi');
  /* The same tile again is the way back to everything — no second control to find. */
  const off = FGI_KPI_ON === k;
  FGI_KPI_ON = off ? '' : k;
  FGI_KPI = '';
  $('fgQ').value = '';
  if (off) { $('fgView').value = 'stock'; $('fgZero').checked = false; return renderFgi(); }
  if (k === 'skus') { $('fgView').value = 'stock'; $('fgZero').checked = false; }
  else if (k === 'in' || k === 'stock') { $('fgView').value = 'stock'; $('fgZero').checked = true; }
  else if (k === 'press') { $('fgView').value = 'pending'; }
  else { $('fgView').value = 'ledger'; $('fgD1').value = ''; $('fgD2').value = ''; FGI_KPI = k; }
  renderFgi();
});
$('fgZero').addEventListener('change', renderFgi);
ptDebounce('fgQ', renderFgi);

$('fgOpening').onclick = () => fgiOpeningOpen();
$('fgExport').onclick = () => {
  const view = $('fgView').value;
  if (view === 'shoot') return shrExport();
  if (view === 'stock') {
    const rows = FGI.shown || []; if (!rows.length) return;
    if (rows[0].alloc) return ptDownload('finished-goods-stock', [fgaExportHead(), ...rows.map(fgaExportRow)].map(line => line.map(csvCell).join(',')));
    ptDownload('finished-goods-stock', [['SKU', 'Brand', 'Item', 'Subtype', 'Colour', 'Size', 'Opening', 'Received',
      'Issued', 'To FBA', 'In stock', 'Not counted in', 'Status', 'Re-order level', 'Amazon', 'Tag', 'Rate', 'Value'].map(csvCell).join(',')]
      .concat(rows.map(r => [r.sku, r.brand, r.articleType, r.subtype, r.color, r.size, r.opening, r.received,
        r.issued, r.fba, r.current, r.pending, r.status.txt, r.reorder, LST_PILL[lstOf(r.sku).st][1], r.remark,
        r.price === null ? '' : r.price, r.value === null ? '' : Math.round(r.value)].map(csvCell).join(','))));
    return;
  }
  const rows = FGI.shown || []; if (!rows.length) return;
  ptDownload('finished-goods-ledger', [['When', 'Date', 'What', 'SKU', 'Qty', 'For / from', 'Order No', 'Order source', 'Reason', 'By', 'Remarks', 'Confirmed', 'Reversed', 'FBA status', 'Shipment', 'Edited'].map(csvCell).join(',')]
    .concat(rows.map(r => [r.createdAt, r.date || '', r.adjust ? 'COUNT_CORRECTION' : r.txnType, r.sku, fgiNum(r.qty),
      r.issuedFor || r.receivedFrom || r.fromPress || '', r.orderNo || '', r.orderSource || '', r.reason || '',
      r.createdBy, r.remarks, r.confirmed === true ? 'yes' : '', r.reversed === true ? 'yes' : '',
      r.txnType === 'FBA' ? FBA_PILL[fbaState(r).st][1] : '', r.fbaShipment || '',
      fgiEditsOf(r).length || ''].map(csvCell).join(','))));
};

