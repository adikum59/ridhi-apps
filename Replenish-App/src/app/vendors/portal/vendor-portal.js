/* ================= THE VENDOR'S OWN PORTAL =================
 *
 * What a printer sees when they sign in: their own orders, and nothing else. They acknowledge an
 * order, start production, and then record what they are actually sending — as many rounds as it
 * takes — until the balance is nil.
 *
 * A DELIVERY IS AN EVENT, NOT A FIELD. Each round is appended to the line's `deliveries[]` with the
 * date, who recorded it and when. `vendorQty` and `dispatchedQty` are then rewritten from that sum,
 * because the staff screens read them — but the array is the record, and it is what the Vendor
 * Orders screen totals.
 *
 * A ROUND IS CAPPED AT THE BALANCE. Typing 500 against a line with 40 left records 40 and says so,
 * rather than letting a vendor book more than was ordered.
 *
 * SCOPE IS BY EMAIL, THROUGH pt_vendorMap. Only that one vendor's branch is ever read — the whole
 * node is never fetched. NOTE, and this is worth saying plainly: that scoping is done HERE, in the
 * app. The database this reads today is open to anyone with no sign-in at all, and even after the
 * move the rules say "signed in = may work". A vendor who went around this screen could read another
 * vendor's branch. Closing that needs a rule on pt_vendorOrders/$code keyed to the vendor's email,
 * which can only be written once the data is in this project.
 */
let VP = { code: null, name: '', rows: null, err: '', busy: false, at: '', sent: {}, pinFresh: true,
  tab: 'bulk' };

/**
 * Every delivery this printer has recorded, newest first.
 *
 * One row per delivery, carrying both sides of it: what they said they sent, and what the factory
 * accepted. The difference is the shortfall — and "not answered yet" is kept apart from "none kept",
 * because those are very different things to be told.
 */
function vpHistRows() {
  const out = [];
  (VP.rows || []).forEach(o => {
    const run = voRunning(o);
    voLines(o).forEach(l => {
      voDels(l).forEach(d => {
        const sent = parseFloat(d && d.qty) || 0;
        if (!sent) return;
        const ok = vlOk(d), no = vlNo(d);
        const kept = no ? 0 : (ok ? (parseFloat(ok.qty) || 0) : null);   // null = nobody has answered
        const beyond = ok ? (parseFloat(ok.beyond) || 0) : 0;            // sent past the order: recorded, not credited
        out.push({
          date: String((d && d.date) || ''), day: voDayOf(d && d.date),
          orderNo: o.orderNo || o.id, run, unit: run ? 'm' : 'pcs',
          sku: run ? (l.fabricType || '') : (l.sku || ''),
          what: run ? [l.fabricType, l.color, l.printDirection].filter(Boolean).join(' · ')
                    : [l.articleSubtype || l.articleType, l.color, l.size].filter(Boolean).join(' · '),
          sent, kept, no: !!no, ok: !!ok, beyond,
          short: kept === null ? 0 : Math.max(0, sent - kept - beyond),
          note: String((ok && ok.note) || (no && no.note) || ''),
          at: String((ok && ok.at) || (no && no.at) || (d && d.at) || ''),
        });
      });
    });
  });
  /* Oldest first, like the orders above it: this is a ledger of what has gone out, and a ledger is
   * read from the beginning. */
  return out.sort((a, b) => String(a.day || a.date).localeCompare(String(b.day || b.date)));
}

/** Shopify work, which the buyer's side writes as one standing order per printer. */
const vpIsShop = o => String((o && o.demandSource) || '') === 'shopify';
/* A PPC ORDER FOR A SHOPIFY / ONLINE ORDER IS CUSTOM WORK TOO (Ravi, 15 Oct: "shopify wale order custom field me dikhne
 * chahiye"): it sits under Custom orders, not Bulk — drawn the way every PPC order is (colour board, table or cards).
 * AN ORDER PLACED BY HAND IS THE SAME (Ravi, 7 Dec: "custom orders me dikhe yadi me shopify select karu to") — the
 * Vendor Portal's own "+ New order" always marks a cut order demandSource 'bulk' (reserve.js voPlace), whoever placed
 * it, so the channel picked on the form, or a line typed with a Shopify/online order number, decides it here instead. */
const vpIsPpcShop = o => ['ppc', 'bulk'].indexOf(String((o && o.demandSource) || '')) >= 0 && (/shopify/i.test(String(o.channel || ''))
  || voLines(o).some(l => (l && l.forOrders || []).some(x => /^(SHP|ONL)-/i.test(String((x && x.orderNo) || '')))));
const vpIsCustom = o => vpIsShop(o) || vpIsPpcShop(o);
/* COMPLETED (Ravi, 2026-09-28): a line sent in full, or cancelled, or on an order closed as Received or Cancelled, is
 * done. The Bulk and Custom tabs draw only the lines still to do; the Completed tab draws the rest. VP_PART is set by
 * renderVp for the tab on screen and read by every table and the export, so they always agree.
 * ALL IN (21 Nov): a bulk line whose goods have all reached us on the Receive button (vpRecvAll) is done too, whether or not the printer
 * entered what it sent. A custom line received in full goes to Custom → History instead (vpLineIsHist), as before. */
let VP_PART = '';
const vpLineIsDone = (o, l) => !!(l && (l.cancelled || ['Received', 'Cancelled'].indexOf((o && o.status) || '') >= 0
  || (vpQty(o, l) > 0 && vpFullOf(o, l) - vpDone(l) <= 0) || (!vpIsCustom(o) && vpRecvAll(o, l))));
/** THE WHOLE ORDER, NOT THE FABRIC GIVEN SO FAR (Ravi, 25 Nov: completed only when all 100 are in): a line shown only for what the RFD challans gave (rfdGate) carries the full
 * quantity as orderedTotal. Done means that whole quantity — the 10 given and received do not finish a 100 order. */
const vpFullOf = (o, l) => Math.max(vpQty(o, l), +(l && l.orderedTotal) || 0);
/* SENT BY THE PRINTER (Ravi, 14 Nov: "vendor apni qty enter vendor sent me to uske bad wo order vendor ko pending order list me show
 * nahi hona chahiye — wo vendor sent me show hona chahiye"): a line the printer has said is sent in full (Vendor sent ≥ ordered) and
 * that is not done yet leaves Bulk / Custom orders for its own tab, "Vendor sent", until it is received. Part-sent stays pending.
 * PART-SENT TOO (Ravi, 24 Nov: "jese bagru se mal bheja to ye bulk orders me nhi dikhna chahiye — vendor sent me jo item receive nhi hue
 * abhi receive ke liye pending h top me dikhne chahiye"): ANY line with goods sent that we have not taken in yet (sent − received > 0) is in
 * Vendor sent — 8 of 10 sent: the 8 wait there until received (the 2 still to send also stay in Bulk, see vpLineIsOpen). */
const vpPendingRecv = (o, l) => vpVsRound(Math.max(0, vpSentKept(o, l) - vpRecvOf(l, o).qty));
const vpLineIsVs = (o, l) => !!(l && !vpLineIsDone(o, l) && !vpLineIsHist(o, l) && vpQty(o, l) > 0 && vpPendingRecv(o, l) > 0.01);
/* PART-SENT STAYS IN BULK TOO (Ravi, 7 Dec: a printer sent a few of an order and the whole line went to Vendor sent, hiding what was still to send):
 * a line with goods waiting to be received shows in Vendor sent, and ALSO stays in Bulk / Custom while the printer still has some to send —
 * 8 of 10 sent: the 8 wait in Vendor sent, the 2 left keep their Send box in Bulk. Sent in full, it leaves Bulk as before. */
const vpStillToSend = (o, l) => Math.max(0, vpVsRound(vpOrdOf(o, l) - vpSentKept(o, l)));
const vpLineIsOpen = (o, l) => !!(l && !vpLineIsDone(o, l) && !vpLineIsHist(o, l) && (!vpLineIsVs(o, l) || vpStillToSend(o, l) > 0.01));
/* 'hist' (16 Nov): Custom orders → History, every line received in full (vpLineIsHist). */
const vpPartOk = (o, l) => !VP_PART || (VP_PART === 'done' ? vpLineIsDone(o, l)
  : VP_PART === 'vsent' ? vpLineIsVs(o, l) : VP_PART === 'hist' ? vpLineIsHist(o, l)
  : vpLineIsOpen(o, l));
/** True when this account signs in with a cellphone and a PIN rather than a real email address. */
const vpOnPin = () => String(ME.email || '').toLowerCase().indexOf('@vendors-tfr.app') >= 0;

const VP_CAN_DELIVER = ['Acknowledged', 'In Production', 'Partially Dispatched'];
const VP_FLOW = { Placed: 'Acknowledged', Acknowledged: 'In Production' };

/**
 * Whether the Vendor Portal tab belongs in front of this account, once the index has answered.
 *
 *   'yes'  a known vendor — their own orders are there to show
 *   'ask'  not a vendor, but somebody ticked this section for them deliberately: let them in, so the
 *          pane can say which step was missed. Taking the tab away instead is how a printer ended up
 *          bounced onto the Replenishment planning board.
 *   'no'   hide it — the account never asked for this screen, or has every tab anyway
 */
function vendTabRule(isVendor) {
  if (isVendor) return 'yes';
  const asked = !!(ME.tabsExplicit && !ME.admin && !ME.vpView && !ME.vpRecv && (ME.tabs || []).indexOf('vend') >= 0);   // the view-only box and Printed fabric in open the portal by its own link, not the Vendors heading
  return asked ? 'ask' : 'no';
}

/* OFF THE PRINTER'S PORTAL, NOT OFF THE BOOKS (Ravi, 30 Nov: "sirf printer portal se delete karne the, apne order console se nahi"). A vendor order
 * marked portalHidden stays everywhere in the office (Order Console, PPC, boards, challans) and is only left out of the printer's own list. */
const vpPortalRows = rows => (rows || []).filter(o => !(o && o.portalHidden === true));
async function ensureVp() {
  if (typeof flowVpBar === 'function') flowVpBar();   // Production flow (preview only): view as a printer
  if (VP.rows === null) {
    VP.busy = true; renderVp();
    try {
      /* One direct read of this account's own entry. Reading pt_vendorMap whole would mean every
       * vendor could see every other vendor's contact details, and once the rules are on it, a
       * vendor will not be allowed that read at all. The scan is the fallback for the database as it
       * stands today, where the index has not been written yet. */
      let code = null, name = '';
      try {
        const own = await ptGet('pt_vendorByEmail/' + vpEmailKey(ME.email));
        if (own && own.code) { code = own.code; name = own.name || own.code; }
      } catch (e) { /* not written yet — fall through to the scan */ }
      /* THE WIDER SCAN IS A FALLBACK FOR A ROW THAT WAS NEVER WRITTEN, and a vendor is not allowed
       * it — pt_vendorMap holds every printer's contact details, which is exactly why. Trying it
       * anyway is how a printer whose own row is missing was shown "permission denied" instead of
       * being told what is actually wrong. */
      if (!code) {
        let map = null;
        try { map = await ptGet('pt_vendorMap'); }
        catch (e) {
          VP.code = null; VP.name = '';
          VP.rows = [];
          VP.err = 'This sign-in is not linked to any printer yet, so there are no orders to show. '
            + 'Ask the office to link ' + (ME.email || 'this account') + ' to your firm on the Printers screen.';
          VP.at = ptStamp(); VP.busy = false;
          renderVp();
          return;
        }
        map = map || {};
        const e = String(ME.email || '').toLowerCase();
        // Email first, then cellphone — the same two ways the tool identifies a vendor.
        code = Object.keys(map).find(k => map[k] && String(map[k].email || '').trim().toLowerCase() === e) || null;
        if (!code) {
          const ph = vpPhone(e.split('@')[0]);
          if (ph.length >= 10) code = Object.keys(map).find(k => map[k] && vpPhone(map[k].phone) === ph) || null;
        }
        if (code) name = map[code].name || code;
      }
      VP.code = code;
      VP.name = name;
      // Only this vendor's branch is ever asked for. Reading the node would hand over every vendor.
      VP.rows = code ? vpPortalRows(ptList(await ptGet('pt_vendorOrders/' + code))) : [];
      if (typeof flowVpAfterLoad === 'function') { await flowVpAfterLoad(); code = VP.code; }   // Production flow (preview only)
      /* WHAT THIS PRINTER HAS SAID IS ON THEIR FLOOR. Their branch and nobody else's, for the same
       * reason. A failed read leaves the boxes empty and the requirement at its full size, which is
       * the safe way round — it asks for cloth that may not be needed rather than skipping cloth
       * that is. */
      if (code) {
        try { RFD.stock = Object.assign({}, RFD.stock || {}, { [obUC(code)]: (await ptGet('pt_rfdStock/' + code)) || {} }); }
        catch (e) { RFD.stock = RFD.stock || {}; }
      }
      /* The pictures. This account cannot reach the backend that finds them, so it reads the ones
       * somebody with that access has already looked up. */
      try { await ptImgShared(); } catch (e) { /* the portal works without them */ }
      /* Has this account ever changed the PIN it was handed? Only the fact is stored, never the PIN. */
      if (vpOnPin()) {
        try { const p = await ptGet('pt_vendorPin/' + vpEmailKey(ME.email));
          VP.pinFresh = !!(p && p.changedAt); } catch (e) { VP.pinFresh = false; }
      } else VP.pinFresh = true;
      VP.err = '';
    } catch (e) { VP.err = e.message || String(e); VP.rows = VP.rows || []; }
    VP.at = ptStamp(); VP.busy = false;
    if (VP.code && spIsVendor() && !VP.viewAs) vpLiveWatch(VP.code);
  }
  renderVp();
}
/* THE PRINTER SEES A RECEIPT AT ONCE (Ravi, 16 Nov: "when the pieces are clicked received they should immediately reflect on the vendor
 * portal too"). A printer's own sign-in listens to its own branch of pt_vendorOrders — the only branch the rules let it read — so when the
 * office's copy of what came back (flowProg) or an approval lands there, the screen redraws by itself. While a figure is being typed the
 * redraw waits until the box is left, so nothing typed is lost. Errors: if the live connection cannot be made the screen works as it always
 * did (Refresh) and the reason goes to the console; it never stops the portal. */
const VP_LIVE = { code: '', off: null, wait: false };
function vpLiveWatch(code) {
  if (!code || VP_LIVE.code === code || typeof ptLiveDb !== 'function') return;
  try { if (VP_LIVE.off) VP_LIVE.off(); } catch (e) { /* the old listener is already closed */ }
  Object.assign(VP_LIVE, { code, off: null, wait: false });
  ptLiveDb().then(({ m, db }) => {
    if (VP_LIVE.code !== code) return;
    VP_LIVE.off = m.onValue(m.ref(db, 'pt_vendorOrders/' + code), sn => {
      if (VP.code !== code || VP.busy) return;
      VP.rows = vpPortalRows(ptList(sn.val())); VP.at = ptStamp(); vpLiveDraw();
    }, e => console.warn('[vendor portal] live updates off:', e && e.message));
  }).catch(e => console.warn('[vendor portal] live updates off:', e && e.message));
}
function vpLiveDraw() {
  const a = typeof document !== 'undefined' ? document.activeElement : null;
  if (a && a.closest && a.closest('#vpBody, #vpKpis') && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) { VP_LIVE.wait = true; return; }
  VP_LIVE.wait = false; renderVp();
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('focusout', () => {
  if (VP_LIVE.wait) setTimeout(vpLiveDraw, 0);
});

/* A key the rules can build for themselves. Firebase rule strings have replace(), so
 * auth.token.email.replace('.', ',') lands on exactly this key — which is what lets the DATABASE
 * decide whether a signed-in account is a vendor, without the app being asked. */
const vpEmailKey = e => String(e || '').trim().toLowerCase().replace(/\./g, ',');

const vpPhone = p => { let d = String(p == null ? '' : p).replace(/\D/g, ''); return d.length > 10 ? d.slice(-10) : d; };
const vpQty = (o, l) => { const n = parseFloat(o.orderType === 'running' ? l.meters : l.qty); return isFinite(n) ? n : 0; };
const vpDone = l => {
  const d = (Array.isArray(l.deliveries) ? l.deliveries : Object.values((l && l.deliveries) || {})).filter(Boolean);
  /* The printer sees the same answer as we do. If eighteen of a claimed nineteen were accepted, their
   * balance says eighteen — telling them otherwise is how a dispute starts two months later. */
  if (d.length) return d.reduce((s, x) => s + vlQtyOf(x), 0);
  const c = parseFloat(l.vendorQty != null ? l.vendorQty : l.dispatchedQty);
  return isFinite(c) ? c : 0;
};

/**
 * The orders this vendor may see, before any filter is touched.
 *
 * A CANCELLED ORDER IS NOT WORK. The vendor has nothing to do with it and never will, and leaving it
 * on the screen with a red pill is an invitation to read it and wonder. One waiting for approval is
 * not theirs to see either — it is not an order yet.
 *
 * Unique by ORDER NUMBER, cut and running together in one list: an order is one thing however it is
 * measured, and two rows carrying the same number would be a puzzle nobody can solve from here.
 */
/**
 * When an order was raised, as a number that sorts.
 *
 * createdAt is ISO and would sort as text, but plenty of orders carry only orderDate — "12/09/2026",
 * day first, which as text puts the 1st of December before the 2nd of January. Read properly, both.
 */
function voWhenMs(o) {
  const iso = String((o && o.createdAt) || '').trim();
  if (iso) { const t = Date.parse(iso); if (isFinite(t)) return t; }
  const d = ptDtMs((o && o.orderDate) || '');
  return isFinite(d) && d ? d : 0;
}

/**
 * The orders a printer is shown, OLDEST FIRST — the order the pile is worked in.
 *
 * The de-duplication is done first and on its own: two rows under one order number mean the order was
 * written twice, and the later one is the truth. That used to ride on the sort being newest-first, so
 * turning the sort around would have started showing the stale copy of every duplicated order.
 */
function vpVisible(rows) {
  const seen = new Set(), kept = [];
  (rows || [])
    .filter(o => o && o.status !== 'Pending Approval' && o.status !== 'Cancelled')
    .slice()
    .sort((a, b) => voWhenMs(b) - voWhenMs(a))   // newest first, for picking the winner only
    .forEach(o => {
      const k = String(o.orderNo || o.id || '').trim().toUpperCase();
      if (k && seen.has(k)) return;              // the newest wins; the sort put it first
      if (k) seen.add(k);
      kept.push(o);
    });
  /* …and then read the other way round: oldest at the top, because that is the one due first. */
  return kept.sort((a, b) => voWhenMs(a) - voWhenMs(b)
    || String(a.orderNo || '').localeCompare(String(b.orderNo || '')));
}

/**
 * Fill the pickers from what this vendor actually has.
 *
 * Built from their OWN orders and nothing else — a list of every colour the factory buys would tell
 * a printer what the others are printing. A choice already made is kept, so the list does not reset
 * itself under somebody mid-filter.
 */
function vpFillFilters(rows) {
  const uniq = f => [...new Set(rows.flatMap(o => voLines(o).map(f)).map(v => String(v || '').trim()).filter(Boolean))]
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  const fill = (id, vals, blank) => {
    const el = $(id); if (!el) return;
    const keep = el.value;
    el.innerHTML = `<option value="">${esc(blank)}</option>`
      + vals.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    /* A choice that no longer exists is dropped rather than silently ignored. */
    el.value = vals.indexOf(keep) >= 0 ? keep : '';
  };
  fill('vpStatus', [...new Set(rows.map(o => String(o.status || 'Placed')))].sort(), 'All statuses');
  fill('vpAt', uniq(l => l.articleType), 'All article types');
  fill('vpSub', uniq(l => l.articleSubtype), 'All subtypes');
  fill('vpCol', uniq(l => l.color), 'All colours');
  fill('vpSz', uniq(l => l.size), 'All sizes');
  fill('vpPri', uniq(l => l.priority), 'All priorities');
}

/** Which of the filter bar's controls a tab leaves out (the controls themselves sit in the Filters panel, filter-by.js).
 *  RFD and Daily challan have no table to narrow. The View choice is the buyer's own: the Custom tab and the office's one table
 *  (printer-receive.js) have none. Cut / Running is offered wherever orders can be either: everywhere but Custom, which is all cut
 *  pieces. (15 Dec, Ravi: "put that filter in the filter option" - it was gone from the office's printer view altogether.) */
const vpBarHides = (id, tab, office) => tab === 'rfd' || tab === 'dch'
  || (id === 'vpView' && (tab === 'shop' || !!office)) || (id === 'vpType' && tab === 'shop');
/** What the filter bar is asking for. */
const vpF = () => ({
  status: ($('vpStatus') || {}).value || '',
  /* The Custom tab has no Cut / Running choice (vpBarHides), so a pick made on another tab must not narrow it from out of sight. */
  type: VP.tab === 'shop' ? '' : (($('vpType') || {}).value || ''),
  q: String(($('vpQ') || {}).value || '').trim().toLowerCase(),
  at: ($('vpAt') || {}).value || '', sub: ($('vpSub') || {}).value || '',
  col: ($('vpCol') || {}).value || '', sz: ($('vpSz') || {}).value || '',
  pri: ($('vpPri') || {}).value || '',
  /* ORDER DATE FROM – TO (Ravi, 14 Nov: "vendor date range laga kar dekhna chahe ki kis date ke order pending h") */
  from: ($('vpFrom') || {}).value || '', to: ($('vpTo') || {}).value || '',
});
/** An order's date (dd/mm/yyyy as written) as yyyy-mm-dd, or ''. */
const vpOrderIso = o => { const m = String((o && o.orderDate) || '').match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  return m ? m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0') : (/^\d{4}-\d{2}-\d{2}/.test(String((o && o.orderDate) || '')) ? String(o.orderDate).slice(0, 10) : ''); };
const vpLineOn = f => !!(f.at || f.sub || f.col || f.sz || f.pri);
/* A SEARCH NARROWS THE LINES TOO (Ravi, 22 Oct: "mene particular sku search kiya but result me bahut kuch dikha rha h" —
 * CPC007-5454 found 2 orders and showed all 65 of their products). When the words are found in some lines of an order, only
 * those lines are shown and counted; an order found by its own number or note shows all of its lines. */
const vpLineHay = l => [l.sku, l.fabricType, l.color, l.printDirection, l.articleType, l.articleSubtype, l.size, ...vpForOrders(l)].filter(Boolean).join(' ').toLowerCase();
/* SEARCH BY OUR ORDER NUMBER (Vishesh, 23 Nov: "when I open the printer portal and search for that order I should be able to see that
 * order under that printer"): a line placed from PPC names the sales orders it is for (forOrders), so AMZ-17102026-02-SEA finds it. */
const vpForOrders = l => ((l && l.forOrders) || []).map(x => x && x.orderNo).filter(Boolean);
let VP_QX = { q: null, map: new WeakMap() };
function vpQOk(o, l, f, everyDue) {
  /* "Show late only" (3 Nov) narrows every view to lines past their due date with the cloth already given; the strip counts all. */
  /* Custom orders has the boxes too since 12 Dec; only its History, lines already all in, is never narrowed. */
  if (!everyDue && VP.dueOnly && VP_PART !== 'hist' && !vpDueOnlyOk(o, l)) return false;
  const q = f && f.q; if (!q || !o) return true;
  if (VP_QX.q !== q) VP_QX = { q, map: new WeakMap() };
  let hits = VP_QX.map.get(o);
  if (!hits) { hits = new Set(voLines(o).filter(x => x && vpLineHay(x).includes(q))); VP_QX.map.set(o, hits); }
  return !hits.size || hits.has(l);
}
/* THE STRIP'S FIGURES ARE BUTTONS (Ravi, 19 Nov: "make them actionable"): past the due date, due in the next days, waiting for our cloth and
 * no date given each show only their lines; pressed again, every line comes back. VP.dueOnly holds which ('' = all). */
const VP_DUE_ONLY = {
  late: x => x.st === 'late',
  soon: x => x.st === 'today' || x.st === 'soon',
  wait: x => x.st === 'wait',
  nodate: (x, l) => x.st !== 'wait' && !voProm(l),
  /* voDueOf gives nothing for a line with nothing left, so every line it does give is still to be sent. */
  left: () => true,
};
function vpDueOnlyOk(o, l) {
  const x = voDueOf(o, l), ok = VP_DUE_ONLY[VP.dueOnly];
  return !ok || !!(x && ok(x, l));
}
/* THE STRIP AS FIGURE BOXES (Ravi, 12 Dec: "it does not look good and nothing to view from here … also it is not actionable").
 * The figures were already buttons, but drawn as plain text nobody thought to press. Each is now a box that looks pressable:
 * pressing it shows only its lines (VP.dueOnly), and it carries its own Excel of those lines. Past the due date also carries a
 * WhatsApp of the late list to the printer, in the office's Printer's view only; a printer has no one to send it to.
 * Downloads and the WhatsApp link only read what is on screen, so nothing here can fail a save; a box with no lines is not drawn. */
function vpFigBox(kind, n, big, label, tone) {
  if (!n && VP.dueOnly !== kind) return '';
  const on = VP.dueOnly === kind;
  const wa = kind === 'late' && vpViewAll() ? `<a class="vpfig-act" href="${esc(vpLateWaUrl())}" target="_blank" rel="noopener" title="Send this late list to the printer on WhatsApp">WhatsApp</a>` : '';
  return `<div class="vpfig vpfig-${tone}${on ? ' on' : ''}">`
    + `<button type="button" data-vpdue="${kind}" title="${on ? 'Show every line' : 'Show only these lines'}"><b>${big}</b><span>${label}${on ? ' ✕' : ' ▸'}</span></button>`
    + `<span class="vpfig-acts"><button type="button" class="vpfig-act" data-vpduexl="${kind}" title="Download these lines (Excel)">Excel</button>${wa}</span></div>`;
}
/** A box that only tells: the printer's name, how many orders are open, what has been sent. */
const vpFigInfo = (big, label, tone) => `<div class="vpfig vpfig-${tone} vpfig-info"><b>${big}</b><span>${label}</span></div>`;
/** The lines one box stands for, on the orders on screen and counted the way the strip counts them: [{ o, l, x }]. */
function vpDueLines(kind) {
  const fq = vpF(), ok = VP_DUE_ONLY[kind], out = [];
  (VP.shown || []).forEach(o => voLines(o).forEach(l => {
    if (!vpPartOk(o, l) || !vpQOk(o, l, fq, true)) return;   // voDueOf gives nothing for a cancelled line
    const x = voDueOf(o, l);
    if (x && ok(x, l)) out.push({ o, l, x });
  }));
  return out;
}
const VP_DUE_FILE = { late: 'past-due', soon: 'due-soon', wait: 'waiting-for-cloth', nodate: 'no-date', left: 'left-to-send' };
/** One box's lines as an Excel file (the CSV every Download Excel on this app makes). */
function vpDueExcel(kind) {
  const lines = vpDueLines(kind);
  if (!lines.length) return;   // a box with no lines is not drawn, so only a click from a stale screen lands here
  const head = ['Order no', 'SKU', 'Fabric', 'Colour', 'Ordered', 'Back', 'Left', 'Unit', 'Due date', 'Days late', 'Printer date'];
  /* Fabric as the order sheet shows it: a cut-piece line has no fabric of its own, so it comes from the SKU's master row (Ravi, 14 Dec: Sheeting 62 was blank). */
  const rows = lines.map(({ o, l, x }) => [o.orderNo || o.id, l.sku, vprFabricOf(o, l).cloth, l.color, x.ord, x.back, x.left, x.unit,
    x.due ? dShow(x.due) : '', x.days || '', voProm(l) ? dShow(voProm(l)) : '']);
  ptDownload(VP_DUE_FILE[kind] + '-' + String(VP.code || 'all').replace(/[^\w-]+/g, ''), [head, ...rows].map(r => r.map(csvCell).join(',')));
}
/** The late list as a WhatsApp message, one line per order line, ending with what we ask for. */
function vpLateWaText(lines) {
  const NL = '\n';
  return `${VP.name} — ${nf(lines.length)} line${lines.length === 1 ? '' : 's'} past the due date:` + NL
    + lines.map(({ o, l, x }, i) => `${i + 1}. ${o.orderNo || o.id} · ${l.sku || ''} · ${nf(x.left)} ${x.unit} left · due ${dShow(x.due)} (${nf(x.days)} day${x.days === 1 ? '' : 's'} late)`).join(NL)
    + NL + NL + 'Please send these, or give us a new date.';
}
/** wa.me on the printer's number from the vendor master; with no number WhatsApp asks whom to send it to. */
function vpLateWaUrl() {
  const v = voVendors().find(r => r && r.code === VP.code);
  return 'https://wa.me/' + waNum(v && v.phone) + '?text=' + encodeURIComponent(vpLateWaText(vpDueLines('late')));
}
/** Does this order survive the order-level filters? */
function vpOrderMatches(o, f) {
  if (f.from || f.to) { const d = vpOrderIso(o); if (!d || (f.from && d < f.from) || (f.to && d > f.to)) return false; }
  if (f.status && String(o.status || 'Placed') !== f.status) return false;
  if (f.type && (o.orderType || 'cut') !== f.type) return false;
  if (f.q) {
    const hay = [o.orderNo, o.id, o.status, o.notes,
      ...voLines(o).flatMap(l => [l.sku, l.fabricType, l.color, l.printDirection, l.articleType, l.articleSubtype, l.size, ...vpForOrders(l)])]
      .filter(Boolean).join(' ').toLowerCase();
    if (hay.indexOf(f.q) < 0) return false;
  }
  /* A line filter narrows the LINES; an order with nothing left is not worth drawing. */
  if (vpLineOn(f) && !voLines(o).some(l => voLineMatches(l, f))) return false;
  return true;
}

function renderVp() {
  const body = $('vpBody');
  $('vpPinBtn').classList.toggle('hide', !vpOnPin());
  if (VP.busy) { $('vpMsg').className = 'muted'; $('vpMsg').textContent = 'Reading your orders…'; body.innerHTML = ''; return; }
  if (VP.err) { $('vpMsg').className = 'err'; $('vpMsg').textContent = 'Could not read them: ' + VP.err; body.innerHTML = ''; return; }
  /* The office picks a printer first (Ravi, 19 Nov: the "my own sign-in" choice removed — an office sign-in has no orders of its own). */
  if (!VP.code && typeof flowVpMayLook === 'function' && flowVpMayLook() && !NAV_IS_VENDOR) {
    $('vpMsg').className = 'muted'; $('vpMsg').textContent = '';
    $('vpKpis').innerHTML = '';
    body.innerHTML = '<div class="card" style="padding:34px;text-align:center;color:var(--muted)">Pick a printer above to see its orders.</div>';
    return;
  }
  if (!VP.code) {
    $('vpMsg').className = 'err';
    $('vpMsg').textContent = `${ME.email} is not linked to a vendor yet.`;
    /* Being ALLOWED to open this screen and BEING a vendor are two different things, and only the
     * second one decides whose orders appear here. The message says which step is missing, because
     * the person reading it is usually the one who has to ask for it. */
    body.innerHTML = `<div class="card" style="padding:26px;max-width:560px;margin:0 auto">`
      + `<div style="font-weight:600;margin-bottom:8px">This sign-in is not linked to a vendor yet.</div>`
      + `<div class="muted" style="font-size:13px;line-height:1.6">Being allowed to open this screen is `
      + `one thing; being a vendor is another, and only the second decides whose orders show up here.`
      + `<br><br>The link is made in <b>Vendor Orders → Printers</b>, with the <b>Set up</b> button on `
      + `that vendor's row — or in one go with <b>Vendor access</b>. Granting sections does not do it.`
      + `<br><br>Ask Ridhi Home & Living to do that for <b>${esc(ME.email)}</b>.</div></div>`;
    $('vpKpis').innerHTML = '';
    return;
  }

  const all = vpVisible(VP.rows);
  vpFillFilters(all);
  const f = vpF();
  const matched = all.filter(o => vpOrderMatches(o, f));
  /* THE TABS ARE COUNTED BEFORE THE SPLIT, so a printer can see there is Shopify work waiting even
   * while they are looking at the bulk orders. A tab with nothing behind it is not drawn at all. */
  const hasOpen = o => voLines(o).some(l => l && vpLineIsOpen(o, l));
  const hasDone = o => voLines(o).some(l => l && vpLineIsDone(o, l));
  const hasVs = o => voLines(o).some(l => l && vpLineIsVs(o, l));
  const hasHist = o => voLines(o).some(l => l && vpLineIsHist(o, l));
  const vsN = matched.reduce((t, o) => t + voLines(o).filter(l => l && vpLineIsVs(o, l)).length, 0);
  const openOrders = matched.filter(hasOpen);
  const shopN = openOrders.filter(vpIsCustom).length, bulkN = openOrders.length - shopN;
  const histOrders = matched.filter(o => vpIsCustom(o) && hasHist(o));
  const doneN = matched.reduce((t, o) => t + voLines(o).filter(l => l && vpLineIsDone(o, l)).length, 0);
  const tabs = $('vpTabs');
  if (tabs) {
    tabs.classList.toggle('hide', false);
    if (!shopN && !histOrders.length && VP.tab === 'shop') VP.tab = 'bulk';
    $('vpTabDone').classList.toggle('hide', !doneN);
    if (!doneN && VP.tab === 'done') VP.tab = 'bulk';
    if ($('vpTabVs')) $('vpTabVs').classList.toggle('hide', !vsN && VP.tab !== 'vsent');
    $('vpTabShop').classList.toggle('hide', !shopN && !histOrders.length);
    /* WHAT I HAVE SENT (Ravi, 20 Nov): gone from the office's printer's view (History covers what came in); a printer's own sign-in keeps
     * it only while it has old "Sending now" deliveries to show. */
    const histN = vpHistRows().length, histShown = !vprOn() && histN > 0;
    if (!histShown && VP.tab === 'hist') VP.tab = 'bulk';
    const paint = (id, on, label, n) => {
      const b = $(id); if (!b) return;
      b.textContent = n ? label + ' (' + nf(n) + ')' : label;
      b.className = on ? '' : 'ghost';
    };
    paint('vpTabBulk', VP.tab === 'bulk', 'Bulk orders', bulkN);
    paint('vpTabShop', VP.tab === 'shop', 'Custom orders', shopN);
    paint('vpTabVs', VP.tab === 'vsent', 'Vendor sent', vsN);
    paint('vpTabDone', VP.tab === 'done', 'Completed', doneN);
    paint('vpTabHist', VP.tab === 'hist', 'What I have sent', histN);
    if ($('vpTabHist')) $('vpTabHist').classList.toggle('hide', !histShown);   // after paint, which sets the whole class
    /* Counted as things still to hear about, not as things ever asked — a printer wants to know what
     * is outstanding, and a number that only goes up stops being read after a fortnight. */
    paint('vpTabRfd', VP.tab === 'rfd', 'RFD fabric I need',
      vpRfdRows().filter(r => r.stage === 'pending' || r.stage === 'approved').length);
    paint('vpTabDch', VP.tab === 'dch', 'Daily challan', 0);   // daily-challan.js
  }
  const doneTab = VP.tab === 'done', vsTab = VP.tab === 'vsent', histOn = VP.tab === 'shop' && !!VP.shopHist;
  VP_PART = doneTab ? 'done' : vsTab ? 'vsent' : histOn ? 'hist' : 'open';
  const rows = doneTab ? matched.filter(hasDone) : vsTab ? matched.filter(hasVs) : histOn ? histOrders : openOrders.filter(o => (VP.tab === 'shop') === vpIsCustom(o));
  VP.shown = rows;
  const open = rows.filter(o => ['Received', 'Dispatched'].indexOf(o.status || 'Placed') < 0).length;
  /* Over the live lines of the orders on screen, in one pass: what is still owed, and — the thing
   * this strip never said — what has already gone out. A printer wants to know what they have got
   * through as much as what is left. */
  const tot = { owedPcs: 0, owedM: 0, sentPcs: 0, sentM: 0, onWayPcs: 0, onWayM: 0, recvPcs: 0, recvM: 0, late: 0, soon: 0, wait: 0, noDate: 0 }, fq = vpF();
  rows.forEach(o => {
    const run = o.orderType === 'running';
    voLines(o).filter(l => !l.cancelled && vpPartOk(o, l) && vpQOk(o, l, fq, true)).forEach(l => {
      const left = Math.max(0, vpQty(o, l) - vpDone(l));
      if (run) { tot.owedM += left; tot.sentM += vpDone(l); }
      else { tot.owedPcs += left; tot.sentPcs += vpDone(l); }
      /* VENDOR SENT (Ravi, 14 Dec: the strip said "0 pcs sent" above lines the printer had sent): there every line is goods already sent and not yet
       * received, so the strip counts those, and what Ridhi has accepted, instead of Bulk's sent and left to send. */
      if (vsTab) { const onWay = vpPendingRecv(o, l), got = vpRecvOf(l, o).qty; if (run) { tot.onWayM += onWay; tot.recvM += got; } else { tot.onWayPcs += onWay; tot.recvPcs += got; } }
      /* THE DUE DATE, TO THE PRINTER TOO (Ravi, 3 Nov): what is past it, what falls due in the next days, and what waits for our cloth. */
      const x = voDueOf(o, l);
      if (x) {
        if (x.st === 'late') tot.late++;
        else if (x.st === 'today' || x.st === 'soon') tot.soon++;
        else if (x.st === 'wait') tot.wait++;
        if (x.st !== 'wait' && !voProm(l)) tot.noDate++;
      }
    });
  });
  const done = rows.length - open;

  /* One strip, not a card of four nineteen-pixel figures. Everything a printer needs to know about
   * where they stand, in the space the old heading alone used to take. */
  /* "0 pcs" rather than a dash (Ravi, 12 Dec): nothing sent yet is a figure, not a blank. */
  const amt = (p, m) => [p ? nf(p) + ' pcs' : '', m ? nf(m) + ' m' : ''].filter(Boolean).join(' · ') || '0 pcs';
  /* CUSTOM ORDERS: Sent, Received, Waiting approval and History (Ravi, 16 Nov, the mockup), over every custom order line. */
  if (VP.tab === 'shop') $('vpKpis').innerHTML = vpCustKpis(matched.filter(vpIsCustom), histOrders, histOn); else $('vpKpis').innerHTML = `<div class="vpbar vpfigs">
    ${vpFigInfo(esc(VP.name), esc(VP.code), 'name')}
    ${vpFigInfo(`${nf(open)} of ${nf(rows.length)}`, 'open' + (done ? ' · ' + nf(done) + ' done' : ''), 'plain')}
    ${vsTab ? vpFigInfo(amt(tot.onWayPcs, tot.onWayM), 'sent, waiting to be received', 'warn') + vpFigInfo(amt(tot.recvPcs, tot.recvM), 'received by Ridhi', 'good')
      : vpFigInfo(amt(tot.sentPcs, tot.sentM), 'sent', 'good') + vpFigBox('left', tot.owedPcs + tot.owedM, amt(tot.owedPcs, tot.owedM), 'left to send', 'bad')}
    ${tot.late || VP.dueOnly === 'late' ? vpFigBox('late', tot.late, nf(tot.late), 'past the due date', 'bad') : vpFigInfo('0', 'past the due date', 'good')}
    ${vpFigBox('soon', tot.soon, nf(tot.soon), `due in the next ${VO_SOON} days`, 'warn')}
    ${vpFigBox('wait', tot.wait, nf(tot.wait), 'waiting for cloth from us', 'warn')}
    ${vpViewAll() ? '' : vpFigBox('nodate', tot.noDate, nf(tot.noDate), 'with no date from you', 'warn')}
    <span style="flex:1"></span>
    ${!doneTab && vpVsCan() ? `<button type="button" id="vpVsAll" style="width:auto;padding:4px 14px;font-size:12.5px" title="Type pcs/m into any Send now boxes below, then press this once to send all of them">Send all</button>` : ''}
    <span class="muted" style="font-size:11px">your orders only${VP.at ? ' · ' + esc(VP.at) : ''}</span>
  </div>`;

  /* A PIN somebody else chose and read out is not a password yet. Said once, at the top, with the
   * button right there — not buried in a settings screen a printer will never open. */
  const nag = (vpOnPin() && !VP.pinFresh)
    ? `<div class="err" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
        <span style="flex:1 1 260px">You are still using the PIN you were given. Somebody else chose it and
        somebody else knows it — change it to one only you know.</span>
        <button id="vpPin">Change my PIN</button></div>`
    : '';
  /* THEIR OWN HISTORY. A different question from "what am I making" — what went out, and what was
   * kept — so it gets the screen to itself rather than another column on a full table. */
  /* THE RFD TAB SHOWS ONLY WHAT IT USES (Ravi, 2026-09-26: "data too much lag rha h do neet and clean"). */
  /* A vendor's browser is marked, so the full guide at /guide/ sends them to theirs. */
  if (spIsVendor()) { try { localStorage.setItem('guideRole', 'vendor'); } catch (e) { /* nothing to mark */ } }
  /* View only: no asking for RFD cloth and nothing to record or date — the tab and the bar go (vpViewAll()). */
  if (vpViewAll() && VP.tab === 'rfd') VP.tab = 'bulk';
  if ($('vpTabRfd')) $('vpTabRfd').classList.toggle('hide', vpViewAll());
  const rfdTab = VP.tab === 'rfd', dchTab = VP.tab === 'dch';
  ['vpBar2', 'vpBar3'].forEach(id => { if ($(id)) $(id).classList.toggle('hide', rfdTab || dchTab || (id === 'vpBar3' && vpViewAll())); });
  /* The office's one table on every tab (printer-receive.js): no choice of view there. */
  const office = vprOn() && VPR_TABS.includes(VP.tab);
  ['vpView', 'vpStatus', 'vpType', 'vpQ', 'vpExport'].forEach(id => { if ($(id)) $(id).classList.toggle('hide', vpBarHides(id, VP.tab, office)); });
  vprBarSync(); vprTabSync();
  if (typeof vsxSync === 'function') vsxSync();   // Sent sheet / Upload sent sheet (vendor-sent-excel.js)
  if (typeof prpSync === 'function') prpSync();   // Printer report, the office's Excel (printer-report.js)
  if (rfdTab) { vpRfdRender(matched, nag); return; }
  /* DAILY CHALLAN (4 Nov, daily-challan.js): the printer's own delivery challan, and theirs by date */
  if (dchTab && typeof vpDchRender === 'function') { vpDchRender(); return; }

  if (VP.tab === 'hist') {
    const q = f.q;
    const hist = vpHistRows().filter(r => !q
      || [r.orderNo, r.sku, r.what, r.date].join(' ').toLowerCase().indexOf(q) >= 0);
    VP.hist = hist;
    const sum = (fn, run) => hist.filter(r => !!r.run === run).reduce((a, r) => a + fn(r), 0);
    const amt = (fn) => [sum(fn, false) ? nf(sum(fn, false)) + ' pcs' : '',
      sum(fn, true) ? nf(sum(fn, true)) + ' m' : ''].filter(Boolean).join(' · ') || '—';
    const waiting = hist.filter(r => r.kept === null).length;
    $('vpKpis').innerHTML = `<div class="vpbar">
      <span><b>${esc(VP.name)}</b> <span class="muted">· what I have sent</span></span>
      <span class="sep"></span>
      <span><b>${nf(hist.length)}</b> delivery(s)</span>
      <span class="sep"></span>
      <span class="muted">Sent</span> <span style="font-weight:700">${amt(r => r.sent)}</span>
      <span class="sep"></span>
      <span class="muted">Accepted</span> <span style="color:#166534;font-weight:700">${amt(r => r.kept || 0)}</span>
      <span class="sep"></span>
      <span class="muted">Short</span> <span style="color:var(--bad);font-weight:700">${amt(r => r.short)}</span>
      ${waiting ? `<span class="sep"></span><span style="color:#7f6000;font-weight:600">${nf(waiting)} not checked yet</span>` : ''}
      <span style="flex:1"></span>
      <span class="muted" style="font-size:11px">your deliveries only${VP.at ? ' · ' + esc(VP.at) : ''}</span>
    </div>`;
    body.innerHTML = nag + (hist.length ? vpHistTable(hist)
      : '<div class="card" style="padding:34px;text-align:center;color:var(--muted)">You have not recorded anything sent yet.</div>');
    if ($('vpPin')) $('vpPin').onclick = pinOpenChange;
    $('vpMsg').className = 'muted';
    $('vpMsg').textContent = `${nf(hist.length)} delivery(s)`;
    ptImgFill([], false, ptImgPatch);
    return;
  }

  const vpViewOf = (rs, f) => (($('vpView') || {}).value === 'sheet' ? vpOrderSheet(rs, f)
    : ($('vpView') || {}).value === 'orders' ? rs.map(o => vpCard(o, f)).join('')
    : ($('vpView') || {}).value === 'product' ? vpProductBoard(rs, f)
    : ($('vpView') || {}).value === 'board' ? vpBoard(rs, f) : vpTable(rs, f));
  const empty = `<div class="card" style="padding:34px;text-align:center;color:var(--muted)">${
    all.length ? 'No order matches those filters.' : 'No orders yet.'}</div>`;
  if (office) vprEnsure();
  /* COMPLETED AS CARDS (Ravi, 21 Nov): finished bulk orders follow the View box like the Bulk tab (colour board, orders,
   * product or table), for the office and the printer alike; finished custom lines keep their own table below. */
  /* the cloth we sent, above the Bulk orders (printer-cloth.js) */
  const cloth = VP.tab === 'bulk' && typeof pclSection === 'function' ? pclSection(f.q) : '';
  body.innerHTML = nag + cloth + (rows.length
    ? office ? vprSheet(rows, f)
    : doneTab ? (rows.some(o => !vpIsShop(o)) ? vpViewOf(rows.filter(o => !vpIsShop(o)), f) + (vpViewDropsCancelled() ? vpCancelledTable(rows.filter(o => !vpIsShop(o)), f) : '') : '') + (rows.some(vpIsShop) ? vpShopTable(rows.filter(vpIsShop), f) : '')
    : (VP.tab === 'shop' ? vpCustomSheet(rows, f)
      : vpViewOf(rows, f))
    : empty);
  if ($('vpPin')) $('vpPin').onclick = pinOpenChange;
  /* The count, and nothing else. The two paragraphs that used to sit here were written for somebody
   * opening this screen for the first time, and are read by people who have used it for weeks. */
  $('vpMsg').className = 'muted';
  $('vpMsg').textContent = rows.length === all.length
    ? `${nf(all.length)} order(s)`
    : `${nf(rows.length)} of ${nf(all.length)} order(s)`;
  ptImgFill(rows.flatMap(o => voLines(o).map(l => l.sku)).filter(Boolean), false, ptImgPatch);
}

/**
 * Every order's lines in one table, an order at a time.
 *
 * The bar row is the order: its number, what it is, where it has got to, and the buttons that belong
 * to it. Its lines follow. Cut and running sit in the same table because they are the same job to the
 * person doing them — the bar says which is which, and the unit travels with each number.
 *
 * There is deliberately no max-height here. A box that scrolls inside a page that also scrolls is two
 * scrollbars to fight, and it was showing four lines at a time.
 */
/** P1 first, P4 last, and a line with no priority after all of them. */
const vpPriRank = l => { const m = String((l && l.priority) || '').match(/^P([1-4])$/i); return m ? +m[1] : 9; };
const vpColour = l => String((l && l.color) || '').trim();

/**
 * A vendor's lines, grouped the way the work is actually done: one colour at a time, most urgent
 * first, every size of that colour together.
 *
 * The ORIGINAL index travels with each line. Everything a vendor types is addressed by it, so a row
 * that moved on screen must still write to the line it came from.
 */
function vpGroups(lines) {
  const sorted = lines.slice().sort((a, b) =>
    vpPriRank(a.l) - vpPriRank(b.l)
    || vpColour(a.l).toLowerCase().localeCompare(vpColour(b.l).toLowerCase())
    || String(a.l.size || '').localeCompare(String(b.l.size || ''), undefined, { numeric: true })
    || a.i - b.i);
  const out = [];
  sorted.forEach(x => {
    const key = String((x.l.priority || '')).toUpperCase() + '|' + vpColour(x.l).toLowerCase();
    const last = out[out.length - 1];
    if (last && last.key === key) last.items.push(x);
    else out.push({ key, priority: String(x.l.priority || '').toUpperCase(), colour: vpColour(x.l), items: [x] });
  });
  return out;
}

/**
 * One row per product, every customer order on it.
 *
 * THE COMBINING IS FOR PRINTING; THE LINES UNDERNEATH ARE FOR TRACKING. Five orders for the same
 * tablecloth are one thing to print and five things to deliver, so the row adds the quantities up and
 * carries the order numbers, while what is typed against it is split back across the real lines.
 */
/**
 * The history table: what went out, what was kept, and what is still unanswered.
 *
 * A shortfall is shown in red because it is money — but only once somebody has actually answered the
 * delivery. Until then the row says "waiting", which is the truth and is not an accusation.
 */
function vpHistTable(rows) {
  const COLS = ['Date', 'Order', 'SKU / fabric', 'What', 'Sent', 'Accepted', 'Short', 'Status'];
  const head = COLS.map(h => `<th${['Sent', 'Accepted', 'Short'].indexOf(h) >= 0 ? ' class="num"' : ''}>${esc(h)}</th>`).join('');
  const body = rows.map(r => {
    const status = r.no ? '<span class="pill pill-out">did not arrive</span>'
      : r.ok && r.beyond > 0 ? `<span class="pill pill-low" title="Only what the order asked for is accepted.">${nf(r.beyond)} more than the order — not accepted</span>`
      : r.ok ? (r.short > 0 ? `<span class="pill pill-low">${nf(r.short)} short</span>`
                            : '<span class="pill pill-ok">accepted in full</span>')
      : '<span class="pill">waiting to be checked</span>';
    return '<tr>'
      + `<td style="text-align:left">${esc(r.date) || '<span class="muted">—</span>'}</td>`
      + `<td style="text-align:left;font-size:12px">${esc(r.orderNo)}</td>`
      + `<td style="text-align:left;font-family:ui-monospace,monospace;font-size:12px">${esc(r.sku)}</td>`
      + `<td style="text-align:left;font-size:12px">${esc(r.what)}</td>`
      + `<td class="num" style="font-weight:700">${nf(r.sent)} <span class="muted" style="font-weight:400;font-size:10px">${r.unit}</span></td>`
      + `<td class="num"${r.kept === null ? ' class="num"' : ''}>${r.kept === null ? '<span class="muted">—</span>'
          : `<span style="color:#166534;font-weight:700">${nf(r.kept)}</span>`}</td>`
      + `<td class="num">${r.short > 0 ? `<span style="color:var(--bad);font-weight:700">${nf(r.short)}</span>` : '<span class="muted">—</span>'}</td>`
      + `<td style="text-align:left">${status}${r.note ? `<div class="muted" style="font-size:10px;white-space:normal;max-width:220px">${esc(r.note)}</div>` : ''}</td>`
      + '</tr>';
  }).join('');
  return `<div class="xlwrap"><table class="xl"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/**
 * THE CUSTOM ORDERS SHEET (Ravi, 30 Oct: "custom order ka view aise chahiye — neat and clean, koi other information nahi"): one row per line,
 * nine columns and nothing else — Date, Order Number, Image, Article, Size, Ordered, Vendor Sent, Received (by us, 2 Nov), Vendor Date. Vendor Sent is the printer's
 * own word (the same batches vpVsHtml keeps; the box to add one is theirs alone) and Vendor Date is the date they promise it — the same
 * promise date every other view writes (data-vpprom).
 */
/** RECEIVED BY US (Ravi, 2 Nov: "yaha apna challan banda receive karta h uska column show nahi ho rha h"): what our challan man took in for
 *  this line — a PPC line is received on its RFD challan (flowChIndex: what came back on every challan of the line), which the vendor order
 *  never hears of; any other line by the vendor order's own deliveries (voDone). { qty, how } — how names the challan(s). */
/* THE PRINTER'S OWN SIGN-IN SAW "—" (Ravi, 12 Nov: VPO-261021-I24 — 1 pc received on its challan, the office's printer's view said 1,
 * the printer's own screen said nothing). A printer's sign-in may not read the RFD challans, so it reads the copy the office writes
 * onto its vendor order (flowProg.items, flow-printorder.js — the same copy its Due date reads). Each part of the line counts, shared
 * over the order's lines that stand for it: every SKU of a combined line, the ruffle cloth, a quilt's Front and Back half each. The
 * office, which reads the challans, counts them as they are now. */
const VP_RECV_CNT = new WeakMap();
const vpRecvKey = p => { const [k, part] = String(p || '').split('|'); return part === 'ruffle' ? k + (typeof FLOW_RUF !== 'undefined' ? FLOW_RUF : '~ruffle') : k; };
function vpRecvCnt(o, l) {
  const ls = o ? voLines(o) : [l], c = o && VP_RECV_CNT.get(o);
  if (c && c.lines === o.lines) return c.cnt;
  const cnt = {}; ls.forEach(x => voParts(x).forEach(p => { const k = vpRecvKey(p); cnt[k] = (cnt[k] || 0) + 1; }));
  if (o) VP_RECV_CNT.set(o, { lines: o.lines, cnt });
  return cnt;
}
function vpRecvOf(l, o) {
  const vo = voDone(l) || 0;
  const parts = l ? (voParts(l).length ? voParts(l) : (l.flowKey ? [l.flowKey] : [])) : [];
  const share = items => { let q = 0, hit = false; const cnt = vpRecvCnt(o, l), nos = [];
    parts.forEach(p => { const k = vpRecvKey(p), e = items[k]; if (!e) return; hit = true; q += (+e.v || 0) / (cnt[k] || 1); if (e.no) nos.push(e.no); });
    return hit ? { qty: Math.round(q * 100) / 100, nos: [...new Set(nos)] } : null; };
  let got = null;
  if (parts.length && typeof flowChIndex === 'function' && typeof FLOW !== 'undefined' && FLOW && FLOW.ch) {
    const ix = flowChIndex(), items = {}; parts.forEach(p => { const k = vpRecvKey(p); if (ix[k]) items[k] = { v: ix[k].recv, no: ix[k].no }; });
    got = share(items); if (got) got.how = 'on challan ' + got.nos.join(', ');
  }
  if (!got && parts.length && o && o.flowProg && o.flowProg.items) {
    const items = {}; Object.entries(o.flowProg.items).forEach(([k, e]) => { if (e) items[k] = { v: e.back }; });
    got = share(items); if (got) got.how = 'on our challan';
  }
  if (got && got.qty > vo) return { qty: got.qty, how: got.how };
  return { qty: vo, how: vo ? 'on the vendor order' : '' };
}
/** Everything ordered on the line has reached us — nothing is left for the printer to say it sent. */
const vpRecvAll = (o, l) => { const ord = Math.max(vpOrdOf(o, l), +(l && l.orderedTotal) || 0); return ord > 0 && vpRecvOf(l, o).qty >= ord - 0.01; };
/* HISTORY (Ravi, 16 Nov: "when all the orders show all received add a button named History which shows all the orders the vendor has
 * completed and are all received"). A line is history once everything ordered has reached us, the printer has recorded all of it as
 * sent, and no extra waits for approval. Until the printer has recorded it, the line stays with its Send box (Ravi, 14 Nov: the printer
 * must still be able to enter what it sent after we received it). */
const vpLineIsHist = (o, l) => !!(l && !l.cancelled && vpIsCustom(o) && vpRecvAll(o, l) && vpVsSum(vpVsOf(o, l)) >= vpOrdOf(o, l) - 0.01 && !vpVsWait(vpVsOf(o, l)));
/* THE CLEARER SHEET (Ravi, 16 Nov, the mockup he approved): Order, Item, Size, Ordered, Sent by you, Received by Ridhi, Status, and the
 * Send box on the line itself. Status says in words where the line stands; the due date (3 Nov) sits under it. History drops the box. */
/** "5 m rejected by Ridhi — Print fault · send again": under what the printer sent, on every one of its screens. */
function vpRejNote(o, l, unit) {
  const list = vpRejOf(o, l); if (!list.length) return '';
  const why = [...new Set(list.map(r => r.reason).filter(Boolean))].join(', ');
  return `<div style="font-size:11px;color:var(--bad);white-space:normal">${esc(nf(vpRejSum(list)) + ' ' + unit)} rejected by Ridhi${why ? ' — ' + esc(why) : ''} · send again</div>`;
}
function vpCustStatus(o, l) {
  const list = vpVsOf(o, l), ord = vpOrdOf(o, l), sent = vpSentKept(o, l), recv = vpRecvOf(l, o).qty, wait = vpVsWait(list), no = vpVsRejected(list);
  const unit = o.orderType === 'running' ? 'm' : 'pcs', q = n => nf(vpVsRound(n)) + ' ' + unit, out = [];
  if (recv >= ord - 0.01 && ord > 0) out.push('<span class="pill pill-ok">All received</span>');
  if (wait > 0) out.push(`<span class="pill pill-low">+${q(wait)} waiting Ridhi's approval</span>`);
  if (no > 0) out.push(`<span class="pill pill-out">${q(no)} extra not accepted</span>`);
  const rej = vpRejSum(vpRejOf(o, l));
  if (rej > 0) out.push(`<span class="pill pill-out">${q(rej)} rejected by Ridhi — send again</span>`);
  if (sent - recv > 0.01) out.push(`<span class="pill" style="background:var(--bg,#f1f5f9);color:var(--muted)">${q(sent - recv)} on the way</span>`);
  if (!sent && !wait && !recv) out.push('<span class="pill" style="background:var(--bg,#f1f5f9);color:var(--muted)">Not sent yet</span>');
  return out.join(' ');
}
function vpCustSentCell(o, l, unit) {
  const list = vpVsOf(o, l), vs = vpVsSum(list), q = n => nf(vpVsRound(+n || 0)), me = String(ME.email || '').toLowerCase();
  const batches = list.map(b => `<div class="vpb-vsb${b.removed ? ' off' : ''}"><span>${esc(vpVsWhen(b.at))}</span><b>${q(b.qty)} ${unit}</b>${vpVsTag(b)}`
    + (b.removed ? '<span class="muted">struck off</span>' : vpVsCan() && String(b.by || '').toLowerCase() === me && !b.approved ? `<a href="#" data-vsdel="${esc(o.id)}" data-k="${esc(b.key)}">strike off</a>` : '') + '</div>').join('');
  return `<td class="vpvs-td"><b>${vs > 0 ? q(vs) : '<span class="muted">—</span>'}</b>${list.length ? ` <details><summary>${nf(list.filter(b => !b.removed).length)} batch(es)</summary>${batches}</details>` : ''}${vpRejNote(o, l, unit)}</td>`;
}
function vpCustSendCell(o, l, i, unit) {
  if (!vpVsCan() || l.cancelled) return '<td><span class="muted">—</span></td>';
  return `<td class="vpvs-td"><span class="vpvs-add"><input data-vsq="${esc(o.id)}" data-i="${i}" type="number" min="0" step="${unit === 'm' ? '0.01' : '1'}" placeholder="${unit}" aria-label="Quantity sent">`
    + `<button data-vsadd="${esc(o.id)}" data-i="${i}">Send</button></span></td>`;
}
/** The strip over Custom orders: what this printer has sent, what reached us, what waits for approval — and History. */
function vpCustKpis(orders, histOrders, histOn) {
  const t = { sent: [0, 0], recv: [0, 0], wait: [0, 0] };
  orders.forEach(o => { const k = o.orderType === 'running' ? 1 : 0;
    voLines(o).forEach(l => { if (!l || l.cancelled) return; const list = vpVsOf(o, l);
      t.sent[k] += vpVsSum(list); t.recv[k] += vpRecvOf(l, o).qty; t.wait[k] += vpVsWait(list); }); });
  const amt = ([p, m]) => [p ? nf(vpVsRound(p)) + ' pcs' : '', m ? nf(vpVsRound(m)) + ' m' : ''].filter(Boolean).join(' · ') || '0 pcs';
  const nHist = histOrders.reduce((a, o) => a + voLines(o).filter(l => l && vpLineIsHist(o, l)).length, 0);
  /* THE SAME BOXES AS BULK ORDERS (Ravi, 12 Dec: "its not on this page"): its own figures, then past the due date, due soon and
   * waiting for cloth from us, each pressable with its Excel. Not in History: every line there is already all in. */
  const n = kind => vpDueLines(kind).length, late = n('late');
  const due = histOn ? '' : (late || VP.dueOnly === 'late' ? vpFigBox('late', late, nf(late), 'past the due date', 'bad') : vpFigInfo('0', 'past the due date', 'good'))
    + vpFigBox('soon', n('soon'), nf(n('soon')), `due in the next ${VO_SOON} days`, 'warn')
    + vpFigBox('wait', n('wait'), nf(n('wait')), 'waiting for cloth from us', 'warn');
  const hist = `<div class="vpfig vpfig-plain${histOn ? ' on' : ''}"><button type="button" data-vphist="1" title="${histOn ? 'Back to the orders still open' : 'Every line that has reached Ridhi in full'}">`
    + (histOn ? '<b>History</b><span>back to my orders ✕</span>' : `<b>${nf(nHist)}</b><span>in History ▸</span>`) + '</button></div>';
  return `<div class="vpbar vpfigs">${vpFigInfo(amt(t.sent), 'sent', 'good')}${vpFigInfo(amt(t.recv), 'received by Ridhi', 'plain')}`
    + `${vpFigInfo(amt(t.wait), 'waiting approval', 'warn')}${due}<span style="flex:1"></span>${!histOn && vpVsCan() ? `<button type="button" id="vpVsAll" style="width:auto;padding:4px 14px;font-size:12.5px" title="Type pcs/m into any Send now boxes below, then press this once to send all of them">Send all</button>` : ''}${hist}</div>`;
}
/** A row's colour for its due date (voDueTone, vendor-orders.js): 'vo-late' red, 'vo-near' yellow, '' white. */
const vpDueClass = x => { const t = voDueTone(x); return t ? 'vo-' + t : ''; };
function vpCustomSheet(rows, f) {
  const hist = VP_PART === 'hist';
  const COLS = ['Order', 'Image', 'Item', 'Size', 'Ordered', 'Sent by you', 'Received by Ridhi', 'Status'].concat(hist ? ['Vendor date'] : ['Send now', 'Vendor date']);
  const on = !!(f && vpLineOn(f)), seen = new Set(), items = [];
  /* ONE LIST, A TO Z BY COLOUR (Ravi, 30 Oct: "1 a-z series me dikhe color wise"): every line of every order in one run, colour A→Z, then
   * article and size, then the oldest order first; a line with no colour goes last. */
  rows.forEach(o => voLines(o).forEach((l, i) => {
    if (!l || l.cancelled || !vpPartOk(o, l) || !vpQOk(o, l, f) || (on && !voLineMatches(l, f))) return;
    items.push({ o, l, i });
  }));
  const col = x => String(x.l.color || '').trim().toLowerCase(), art = x => String(x.o.orderType === 'running' ? (x.l.fabricType || '') : (x.l.articleSubtype || x.l.articleType || '')).toLowerCase();
  items.sort((a, b) => (!col(a) - !col(b)) || col(a).localeCompare(col(b)) || art(a).localeCompare(art(b))
    || String(a.l.size || '').localeCompare(String(b.l.size || ''), undefined, { numeric: true })
    || String(a.o.orderDate || '').localeCompare(String(b.o.orderDate || '')) || String(a.o.orderNo || a.o.id).localeCompare(String(b.o.orderNo || b.o.id)));
  const out = items.map(({ o, l, i }) => {
    const run = o.orderType === 'running', unit = run ? 'm' : 'pcs';
    const ord = vpOrdOf(o, l), first = !seen.has(o.id); seen.add(o.id);
    /* WHAT IT IS: a cut line is its article; a running (cloth) line is its fabric and print. The colour and the SKU sit under it, small. */
    const what = run ? [l.fabricType, l.printDirection].filter(Boolean).join(' · ') : (l.articleSubtype || l.articleType || '');
    const sub = [l.color, run ? (l.sku || '') : l.sku].filter(Boolean).join(' · ');
    const pic = l.img ? ptImgCellSrc(l.sku, l.img) : (run ? vpRunPic(l, 38, true) : ptImgCell(l.sku));
    const extra = vpVsApproved(vpVsOf(o, l));
    const due = voDueOf(o, l);
    return `<tr class="${vpDueClass(due)}">`
      + `<td style="text-align:left;font-weight:700;font-size:12.5px">${esc(vpIsShop(o) && (l.shopRef || l.shopOrderNo) ? (l.shopRef || l.shopOrderNo) : (o.orderNo || o.id))}<div class="muted" style="font-size:11px;font-weight:400">${esc(o.orderDate || '')}</div>${first ? `<div data-vpmsg="${esc(o.id)}" class="muted" style="font-size:11px;font-weight:400"></div>` : ''}</td>`
      + pic
      + `<td style="text-align:left;font-size:12.5px;line-height:1.35">${esc(what) || '<span class="muted">—</span>'}${sub ? `<div class="muted" style="font-size:11px">${esc(sub)}</div>` : ''}</td>`
      + `<td style="font-size:12.5px">${esc(run ? '' : (l.size || '')) || '<span class="muted">—</span>'}</td>`
      + `<td class="num" style="font-weight:700">${nf(ord)} <span class="muted" style="font-weight:400;font-size:10px">${unit}</span>${extra > 0 ? `<div class="muted" style="font-size:10.5px;font-weight:400">incl. +${nf(extra)} approved</div>` : ''}</td>`
      + vpCustSentCell(o, l, unit)
      + (rc => `<td class="num" title="${esc(rc.how)}">${rc.qty > 0 ? `<b style="color:#166534">${nf(rc.qty)}</b> <span class="muted" style="font-size:10px">${unit}</span>` : '<span class="muted">—</span>'}</td>`)(vpRecvOf(l, o))
      + `<td style="text-align:left;font-size:12px;line-height:1.7">${vpCustStatus(o, l)}<div style="white-space:nowrap">${voDueHtml(due, voWant(l))}</div></td>`
      + (hist ? vpPromTd(l) : vpCustSendCell(o, l, i, unit) + vpYourDateCell(o, l, i))
      + '</tr>';
  });
  if (!out.length) return `<div class="card" style="padding:34px;text-align:center;color:var(--muted)">${hist ? 'No order is fully received yet.' : 'No custom order line to show.'}</div>`;
  return `<div class="card xlwrap" style="padding:0"><table class="xl"><thead><tr>${COLS.map(h => `<th${['Ordered', 'Sent by you', 'Received by Ridhi'].includes(h) ? ' class="num"' : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${out.join('')}</tbody></table></div>`;
}

/* THE ORDER SHEET (21 Nov, the sketch: Date, Image, Order Number, Item, Ordered, Sent by printer, Received, Due Date). One row a line, the
 * same eight columns for the office's Printer's view (vprSheet adds Receive) and the printer's own sign-in (vpOrderSheet adds Send now
 * and Your date), so both sides talk about the same figures. The oldest due date first; late lines red, due-soon yellow. */
const VP_SHEET_COLS = ['Date', 'Image', 'Order Number', 'Item', 'Ordered', 'Sent by printer', 'To receive', 'Due Date'];
const VP_SHEET_NUM = ['Ordered', 'Sent by printer', 'To receive', 'Pending with you'];
const VP_SHEET_EMPTY = '<div class="card" style="padding:34px;text-align:center;color:var(--muted)">No line to show.</div>';
/** Every line of these orders that belongs on the tab on screen, oldest due date first. */
function vpSheetLines(rows, f) {
  const on = !!(f && vpLineOn(f)), items = [];
  rows.forEach(o => voLines(o).forEach((l, i) => {
    if (!l || l.cancelled || !vpPartOk(o, l) || !vpQOk(o, l, f) || (on && !voLineMatches(l, f))) return;
    items.push({ o, l, i, due: voDueOf(o, l) });
  }));
  const dueIso = x => (x.due && x.due.due) || voWant(x.l) || '9999';
  /* VENDOR SENT: every line there is waiting to be received — the one sent longest ago first */
  if (VP_PART === 'vsent') {
    const sentAt = x => vpVsOf(x.o, x.l).filter(vpVsCounts).map(b => String(b.at || '')).filter(Boolean).sort()[0] || '9999';
    return items.sort((a, b) => sentAt(a).localeCompare(sentAt(b)) || dueIso(a).localeCompare(dueIso(b)) || String(a.o.orderNo || a.o.id).localeCompare(String(b.o.orderNo || b.o.id)));
  }
  return items.sort((a, b) => dueIso(a).localeCompare(dueIso(b)) || String(a.o.orderNo || a.o.id).localeCompare(String(b.o.orderNo || b.o.id)));
}
/** The eight cells of the sketch for one line; note goes under the order number (where a save on that order is answered). */
function vpSheetCells(o, l, note) {
  const run = o.orderType === 'running', unit = run ? 'm' : 'pcs', due = voDueOf(o, l), ord = vpOrdOf(o, l), rc = vpRecvOf(l, o);
  const what = run ? [l.fabricType, l.printDirection].filter(Boolean).join(' · ') : (l.articleSubtype || l.articleType || '');
  const sub = [l.color, l.sku, run ? '' : l.size].filter(Boolean).join(' · ');
  const pic = l.img ? ptImgCellSrc(l.sku, l.img) : (run ? vpRunPic(l, 38, true) : ptImgCell(l.sku));
  const extra = vpVsApproved(vpVsOf(o, l));
  return `<td style="font-size:12px;white-space:nowrap">${esc(o.orderDate || '') || '<span class="muted">—</span>'}</td>`
    + pic
    + `<td style="text-align:left;font-weight:700;font-size:12.5px">${vpOrderLabel(o, l)}${note || ''}${typeof pclLineHtml === 'function' ? pclLineHtml(o, l) : ''}</td>`
    + `<td style="text-align:left;font-size:12.5px;line-height:1.35">${esc(what) || '<span class="muted">—</span>'}${sub ? `<div class="muted" style="font-size:11px">${esc(sub)}</div>` : ''}</td>`
    + `<td class="num" style="font-weight:700">${nf(ord)} <span class="muted" style="font-weight:400;font-size:10px">${unit}</span>${extra > 0 ? `<div class="muted" style="font-size:10.5px;font-weight:400">incl. +${nf(extra)} approved</div>` : ''}${vpTotalNote(l, ord, unit)}${vpFabricPendingNote(l)}</td>`
    + (sent => `<td class="num">${nf(sent)}${sent > rc.qty + 0.01 && rc.qty > 0 ? `<div class="muted" style="font-size:10.5px;font-weight:400">${nf(vpOnTheWay(sent, rc.qty))} on the way</div>` : ''}</td>`)(vpSentKept(o, l))
    + vpToReceiveCell(ord, rc, unit)
    + `<td style="text-align:left;font-size:12px;white-space:nowrap">${voDueHtml(due, voWant(l))}</td>`;
}
/** THE WHOLE ORDER UNDER WHAT IS ORDERED SO FAR (Ravi, 25 Nov: "ordered ke 10 ke neeche 100 show ho meaning total order"): a line shown only for the fabric given so far
 * (rfdGate, flowVpGate) carries the full quantity as orderedTotal; the sheet says it under the figure, so 10 pcs reads "of 100 pcs total". */
function vpTotalNote(l, ord, unit) {
  const full = l && +l.orderedTotal;
  return full > ord + 0.01 ? `<div title="The whole order is ${nf(Math.round(full * 100) / 100)} ${unit}; the fabric for ${nf(ord)} ${unit} has come so far" style="font-size:10.5px;font-weight:700;color:#B45309;margin-top:2px;white-space:nowrap">of ${nf(Math.round(full * 100) / 100)} ${unit} total</div>` : '';
}
/* THE ORDER SHOWS, BUT SAYS THE FABRIC HASN'T COME (Ravi, 6 Dec): a line still waiting on its RFD challan (awaitRfd — flow-printorder.js
 * hold(), flow-vendor.js flowVpGate) shows its full ordered quantity as always, with this note alongside it instead of being hidden. */
const vpFabricPendingNote = l => (l && l.awaitRfd ? '<div style="font-size:10.5px;color:#92400e">fabric not received yet for this</div>' : '');
/** THE REAL ORDER FIRST (Ravi, 25 Nov: "vendor portal par real order show hona chahiye like AMZ-24112026-AIR not VPO-261124-IB6"): a line placed from PPC names
 * the sales orders it is for (forOrders); those are the order number on the sheet and the VPO is the small line under it. A Shopify line keeps its own reference. */
function vpOrderLabel(o, l) {
  if (vpIsShop(o) && (l.shopRef || l.shopOrderNo)) return esc(l.shopRef || l.shopOrderNo);
  const so = [...new Set(vpForOrders(l))], vpo = o.orderNo || o.id;
  if (!so.length) return esc(vpo);
  return esc(so.slice(0, 2).join(', ') + (so.length > 2 ? ' +' + (so.length - 2) : '')) + `<div class="muted" style="font-size:10.5px;font-weight:400">${esc(vpo)}</div>`;
}
/* TO RECEIVE (Ravi, 21 Nov: "the amount which is actually pending with the printer and has to be received in the coming time"): what was
 * ordered (with approved extra) less what came in — rejected goods are still owed. What came in is the small line under it; "all in" once
 * nothing is owed. Kept on the order sheet instead of a plain Received column (21 Nov). */
function vpToReceiveCell(ord, rc, unit) {
  const left = vpToReceive(ord, rc.qty);
  const got = rc.qty > 0 ? `<div style="font-size:10.5px;color:#166534">${nf(rc.qty)} ${unit} received</div>` : '';
  return `<td class="num" title="${esc(rc.how)}">${left > 0 ? `<b style="color:var(--bad)">${nf(left)}</b> <span class="muted" style="font-size:10px">${unit}</span>` : '<span class="pill pill-ok">all in</span>'}${got}</td>`;
}
const vpToReceive = (ordered, received) => Math.round(Math.max(0, ordered - received) * 100) / 100;
/* SENT BY PRINTER (21 Nov: "only show how many has he sent currently"; 25 Nov, Ravi: "sent by printer me 0 aa rha h jabki printer mujhe 8 pcs bhej chuka h"):
 * the column now shows all the printer sent (8), and "on the way" — what has not reached us yet — is the small line under it. vpOnTheWay is that figure:
 * what the printer entered as sent less what has already reached us. The batches, approvals and strike-off stay on the other views. */
const vpOnTheWay = (sent, received) => Math.round(Math.max(0, sent - received) * 100) / 100;
function vpSheetTable(cols, body) {
  return `<div class="card xlwrap" style="padding:0"><table class="xl"><thead><tr>${cols.map(h => `<th${VP_SHEET_NUM.includes(h) ? ' class="num"' : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}
/** The printer's own sign-in: the sheet, and on an open line their Send box and their date. Completed lines have nothing left to send. */
function vpOrderSheet(rows, f) {
  const items = vpSheetLines(rows, f), done = VP_PART === 'done', seen = new Set();
  if (!items.length) return VP_SHEET_EMPTY;
  const body = items.map(({ o, l, i, due }) => {
    const unit = o.orderType === 'running' ? 'm' : 'pcs', first = !seen.has(o.id); seen.add(o.id);
    const note = first ? `<div data-vpmsg="${esc(o.id)}" class="muted" style="font-size:11px;font-weight:400"></div>` : '';
    return `<tr class="${vpDueClass(due)}">` + vpSheetCells(o, l, note)
      + (done ? '' : vpCustSendCell(o, l, i, unit) + vpYourDateCell(o, l, i)) + '</tr>';
  }).join('');
  /* on the printer's own screen the "to receive" is what the printer still owes: Pending with you (Ravi, 25 Nov: "wo vendor ke liye pending order h") */
  const cols = VP_SHEET_COLS.map(c => (c === 'To receive' ? 'Pending with you' : c));
  vpPartPop(rows);
  return vpPartBox(rows) + vpSheetTable(cols.concat(done ? [] : ['Send now', 'Your date']), body);
}
/** The date the printer promises: a box while there is something left to send and they may write, else the date as text. */
function vpYourDateCell(o, l, i) {
  if (vpViewAll() || flowVpViewOnly(o) || vpOrdOf(o, l) - vpDone(l) <= 0) return vpPromTd(l);
  return `<td><input data-vpprom="${esc(o.id)}" data-i="${i}" type="date" value="${esc(voProm(l))}" style="width:146px"></td>`;
}
const vpPromTd = l => `<td><span style="font-size:12px">${esc(voProm(l) ? dShow(voProm(l)) : '') || '<span class="muted">—</span>'}</span></td>`;

function vpShopTable(rows, f) {
  const COLS = ['SKU', 'Image', 'Article', 'Size', 'Customer orders', 'Ordered', 'Sent so far',
    'Balance', 'Your date', 'Sending now'];
  const head = COLS
    .map(h => `<th${['Ordered', 'Sent so far', 'Vendor sent', 'Balance', 'Sending now'].indexOf(h) >= 0 ? ' class="num"' : ''}>${esc(h)}</th>`).join('');

  const body = rows.map(o => {
    const st = o.status || 'Placed';
    const can = !flowVpViewOnly(o) && VP_CAN_DELIVER.indexOf(st) >= 0;
    const on = !!(f && vpLineOn(f));
    const keep = voLines(o).map((l, i) => ({ l, i })).filter(({ l }) => (!on || voLineMatches(l, f)) && vpPartOk(o, l) && vpQOk(o, l, f));
    if (!keep.length) return '';
    const flow = flowVpViewOnly(o) ? null : VP_FLOW[st];
    const cls = st === 'Cancelled' ? 'pill-out' : (st === 'Dispatched' || st === 'Received' ? 'pill-ok' : 'pill-low');

    /* One product, its lines, and the orders they came from. */
    const bySku = new Map();
    keep.forEach(({ l, i }) => {
      const k = obUC(l.sku);
      let g = bySku.get(k);
      if (!g) { g = { sku: l.sku, l, items: [] }; bySku.set(k, g); }
      g.items.push({ l, i });
    });
    /* Grouped by priority and colour, exactly as the bulk table groups, so both tabs read the same
     * way: a colour at a time, most urgent first. */
    const groups = vpGroups([...bySku.values()].map(g => ({ l: g.l, i: g.items[0].i, g })));

    const bar = `<tr data-vporder="${esc(o.id)}" style="background:var(--hover,#f1f5f9)">
      <td colspan="${COLS.length}" style="text-align:left;padding:7px 10px">
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <b style="font-size:14px">${esc(o.orderNo || o.id)}</b>${o.channel ? ` <span class="pill" style="background:#E9EFF6;color:#3A5573">For ${esc(o.channel)}</span>` : ''}
          <span class="pill">Customer orders${(m => m.size ? ' — ' + esc([...m].map(([k, n]) => k + ' ' + nf(n)).join(' · ')) : '')(
            keep.reduce((m, { l }) => { const k = vpPlatformOf(l) || 'not known'; m.set(k, (m.get(k) || 0) + 1); return m; }, new Map()))}</span>
          <span class="muted" style="font-size:12px">${nf(bySku.size)} product(s) · ${nf(keep.length)} customer order line(s)</span>
          <span style="flex:1"></span>
          <span class="pill ${cls}">${esc(st)}</span>
        </div>
        ${flow ? `<div style="margin-top:7px">
          <button data-vpflow="${esc(o.id)}">${flow === 'Acknowledged' ? 'Acknowledge this order' : 'Start production'}</button>
        </div>` : ''}
        <div data-vpmsg="${esc(o.id)}" class="muted" style="font-size:12.5px"></div>
      </td></tr>`;

    const lines = groups.map(grp => {
      const gHead = `<tr style="background:var(--line-2,#f8fafc)">
        <td colspan="${COLS.length}" style="text-align:left;padding:6px 10px;font-size:12.5px">
          ${grp.priority ? `<b style="color:var(--accent)">${esc(grp.priority)}</b> · ` : ''}
          <b>${esc(grp.colour) || 'no colour'}</b>
          <span class="muted">· ${nf(grp.items.length)} product(s)</span>
        </td></tr>`;
      return gHead + grp.items.map(({ g }) => {
        /* Oldest customer order first, so a part delivery fills the order that has waited longest
         * rather than whichever line happens to sit first in the list. */
        const items = g.items.slice().sort((a, b) =>
          String(a.l.shopOrderNo || '').localeCompare(String(b.l.shopOrderNo || ''), undefined, { numeric: true }));
        const live = items.filter(({ l }) => !l.cancelled);
        const ord = live.reduce((s, { l }) => s + vpQty(o, l), 0);
        const done = live.reduce((s, { l }) => s + vpDone(l), 0);
        const bal = Math.max(0, ord - done);
        const ix = live.map(({ i }) => i).join(',');
        const chips = items.map(({ l }) => {
          const left = Math.max(0, vpQty(o, l) - vpDone(l));
          const no = String(l.shopOrderNo || '').trim() || '?';
          const ref = String(l.shopRef || '').trim();
          const plat = vpPlatformOf(l);
          return `<span class="pill${left ? '' : ' pill-ok'}" title="${plat ? esc(plat) + ' order ' : ''}${esc(no)}${ref ? ' · ' + esc(ref) : ''} — ${
            left ? nf(left) + ' still to send' : 'done'}" style="font-size:11px">${esc(ref || no)}`
            + `<span class="muted">&times;${nf(vpQty(o, l))}</span></span>`;
        }).join(' ')
          /* WHERE THE ORDERS CAME FROM, under them (2026-09-28). */
          + (p => p ? `<div class="muted" style="font-size:11px;line-height:1.3">${esc(p)}</div>` : '')(
            [...new Set(items.map(({ l }) => vpPlatformOf(l) + (vpBuyerOf(l) ? ' · for ' + vpBuyerOf(l) : '')).filter(Boolean))].join(' / '));
        const l0 = g.items[0].l;
        /* One date for the product: every customer order for the same cloth is printed together, so
         * they are finished together too. */
        const dateVal = live.map(({ l }) => voProm(l)).find(Boolean) || '';
        return '<tr>'
          + `<td style="text-align:left;font-family:ui-monospace,monospace;font-size:12px">${esc(g.sku)}</td>`
          + ptImgCellSrc(g.sku, l0.img)
          + `<td style="text-align:left;font-size:12px">${esc(l0.articleSubtype || l0.articleType || '')}</td>`
          + `<td style="font-size:12px">${esc(l0.size || '') || '<span class="muted">—</span>'}</td>`
          + `<td style="text-align:left;white-space:normal;max-width:280px;line-height:1.9">${chips}</td>`
          + `<td class="num" style="font-weight:700">${nf(ord)} <span class="muted" style="font-weight:400;font-size:10px">pcs</span></td>`
          + `<td class="num" style="color:#166534">${done ? nf(done) : '<span class="muted">—</span>'}</td>`
          + `<td class="num">${bal > 0 ? `<span style="font-weight:700;color:var(--bad)">${nf(bal)}</span>`
              : '<span class="pill pill-ok">done</span>'}</td>`
          + `<td>${flowVpViewOnly(o) || bal <= 0 ? '<span class="muted">—</span>'
              : `<input data-vppromg="${esc(o.id)}" data-ix="${esc(ix)}" type="date" value="${esc(dateVal)}" style="width:146px">`}</td>`
          + `<td class="num">${!can || bal <= 0 ? '<span class="muted">—</span>'
              : `<input data-vpsendg="${esc(o.id)}" data-ix="${esc(ix)}" type="number" min="0" max="${bal}" step="1"
                   placeholder="0" style="width:82px;text-align:right">`}</td>`
          + '</tr>';
      }).join('');
    }).join('');
    return bar + lines;
  }).join('');

  return `<div class="xlwrap"><table class="xl"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Where a customer order came from, for a printer who cannot read the order book: "Shopify · Ridhi". */
function vpPlatformOf(l) {
  const no = obUC(l && l.shopOrderNo);
  const src = /^SHP-/.test(no) || /shopify/i.test(String((l && l.notes) || '')) ? 'Shopify'
    : /^AMZ-/.test(no) ? 'Amazon' : /^B2B-/.test(no) ? 'B2B' : /^ONL-/.test(no) ? 'Online' : /^SPY-/.test(no) ? 'Shopify' : '';
  const sku = obUC(l && l.sku);
  /* Only a real brand counts: on a B2B line the brand box holds the BUYER ("Daina"), and RBP is Ridhi's code. */
  const own = VP_BRANDS[obUC(l && l.brand)] || '';
  const brand = own || (/^CPC/.test(sku) ? 'CPC' : /^R/.test(sku) ? 'Ridhi' : '');
  return [src, brand].filter(Boolean).join(' · ');
}
const VP_BRANDS = { RIDHI: 'Ridhi', RBP: 'Ridhi', CPC: 'CPC' };
/** The buyer of a B2B line, when its brand box holds one. */
const vpBuyerOf = l => (/^B2B-/.test(obUC(l && l.shopOrderNo)) && String((l && l.brand) || '').trim() && !VP_BRANDS[obUC(l.brand)]) ? String(l.brand).trim() : '';

/** What Ridhi Home & Living gave the printer for this order and what came back — the office's entries, written onto the
 * order as flowProg (flow-printorder.js). Nothing for an order the flow did not make. */
/* THE WHOLE ORDER, WHILE PART OF THE CLOTH HAS COME (Ravi, 24 Nov: "printer ko ek notify ho jay ki total 400 pcs ka order h but abhi 100
 * ka fabric mila h jisase printer 1 bar me color bana lega"). A line shown only for what the RFD challans gave so far (flow-vendor.js
 * flowVpGate: rfdGate) is named here, on top of the order, in amber: the full quantity, what came so far, and to make the colour for
 * all of it in one go. The office's "View as printer" sees the same box. */
function vpPartItems(o) {
  const ls = voLines(o).filter(l => l && l.rfdGate && !l.awaitRfd);
  if (!ls.length) return [];
  const ctx = vpRawCtx(o), out = [];
  ls.forEach(l => {
    const f = l.meters != null && l.qty == null ? 'meters' : 'qty', u = f === 'meters' ? 'm' : 'pcs';
    const full = +(l.orderedTotal != null ? l.orderedTotal : l[f]) || 0, given = +((vpLineRaw(o, l, ctx) || {}).raw || 0);
    if (!(full > 0) || given >= full - 0.01) return;
    out.push({ o, l, u, full: Math.round(full * 100) / 100, given: Math.round(given * 100) / 100, so: [...new Set(vpForOrders(l))],
      what: [l.sku, l.fabricType, l.color].filter(Boolean).join(' · ') || 'this line' });
  });
  return out;
}
const vpPartLi = (x, withOrder) => `<li>${withOrder ? `<b>${esc(x.so.length ? x.so.join(', ') : (x.o.orderNo || x.o.id))}</b> · ` : ''}<b>${esc(x.what)}</b>: full order <b>${nf(x.full)} ${x.u}</b> — ${x.u === 'm' ? 'fabric' : 'pieces'} for <b>${nf(x.given)} ${x.u}</b> given so far</li>`;
const vpPartWrap = (inner, mt) => `<div style="margin-top:${mt}px;padding:9px 12px;border-radius:10px;background:#FFF4E0;border:1px solid #F5C77E;color:#7A3A0C;font-size:13px;white-space:normal">`
  + `<b>Part of the fabric has come.</b> Make the colour for the FULL order in one go — the rest of the fabric comes with the next challan.`
  + `<ul style="margin:6px 0 0 18px;padding:0">${inner}</ul></div>`;
function vpPartNotice(o) {
  const it = vpPartItems(o);
  return it.length ? vpPartWrap(it.map(x => vpPartLi(x, false)).join(''), 8) : '';
}
/** The same amber box above the order sheet (the default view), for every order on screen, with the real order number. */
function vpPartBox(rows) {
  const it = (rows || []).reduce((a, o) => a.concat(vpPartItems(o)), []);
  return it.length ? vpPartWrap(it.map(x => vpPartLi(x, true)).join(''), 0).replace('margin-top:0px;', 'margin:0 0 10px;') : '';
}
/* A POP-UP, ONCE (Ravi, 25 Nov: "vendor portal par ye pop pop aay ki isme total 100 pcs ka order h jisase wo printer color 1 bar me bana le"): the printer's own
 * sign-in is told, when the portal opens, that the order is bigger than the fabric it has so far. Once for each (order, full, given) — a new challan changes
 * "given", so it comes again; opening the portal twice does not. The office's "View as printer" is not interrupted: it has the box. */
const VP_PART_SEEN = new Set();
function vpPartPop(rows) {
  if ((typeof vprOn === 'function' && vprOn()) || typeof ptOpenDialog !== 'function') return;
  const it = (rows || []).reduce((a, o) => a.concat(vpPartItems(o)), []), key = x => [x.o.id, x.l.lineId || x.l.sku, x.full, x.given].join('|');
  let seen = {}; try { seen = JSON.parse(localStorage.getItem('vpPartSeen') || '{}') || {}; } catch (e) { seen = {}; }
  const fresh = it.filter(x => !VP_PART_SEEN.has(key(x)) && !seen[key(x)]);
  if (!fresh.length) return;
  fresh.forEach(x => { VP_PART_SEEN.add(key(x)); seen[key(x)] = 1; });
  try { localStorage.setItem('vpPartSeen', JSON.stringify(seen)); } catch (e) { /* the box above the sheet still says it */ }
  setTimeout(() => ptOpenDialog({
    title: 'The full order is bigger than the fabric you have',
    subtitle: 'Make the colour for the FULL order in one go — the rest of the fabric comes with the next challan.',
    html: `<ul style="margin:0 0 0 18px;padding:0;font-size:14px;line-height:1.6">${fresh.map(x => vpPartLi(x, true)).join('')}</ul>`,
  }), 0);
}
function vpProgHtml(o) {
  const p = o && o.flowProg; if (!p) return '';
  const u = p.unit === 'pcs' ? 'pcs' : 'm', q = n => nf(Math.round((+n || 0) * 100) / 100) + ' ' + u;
  const ch = ptList(p.challans), rc = ptList(p.receipts), given = +p.given || 0, back = +p.back || 0;
  const day = d => (d ? ' (' + esc(typeof dShow === 'function' ? dShow(d) : d) + ')' : '');
  return `<div style="margin-top:7px;display:grid;grid-template-columns:auto 1fr;gap:3px 12px;font-size:12.5px;align-items:baseline">
    <span class="muted">${u === 'pcs' ? 'Cut pieces given to you' : 'Fabric given to you'}</span>
    <span>${given > 0 ? `<b style="color:#1d4ed8">${q(given)}</b>` : '<b style="color:#92400e">not yet</b>'}${ch.length ? ` <span class="muted">· ${ch.map(c => esc(c.no) + day(c.date)).join(', ')}</span>` : ''}</span>
    <span class="muted">Received from you</span>
    <span>${back > 0 ? `<b style="color:#166534">${q(back)}</b>` : '<b class="muted">nothing yet</b>'}${rc.length ? ` <span class="muted">· ${rc.map(r => q(r.qty) + day(r.date)).join(', ')}</span>` : ''}</span>
    ${given > 0 ? `<span class="muted">Still with you</span><span><b>${q(Math.max(0, given - back))}</b></span>` : ''}</div>`;
}
/* ---- THE COLOUR BOARD (Ravi, 15 Oct: design D, "one card per colour", "need picture") ----
 * The printer's default view: each order, then a card per colour — the way the work is printed — with every SKU's
 * picture, what was ordered, the RAW cloth or cut pieces Ridhi Home & Living gave for it, what came back, and the balance.
 * Raw comes from two places: a PPC order's challans (flowProg.items, shared over the vendor-order lines that stand for
 * each print-order line), or an older order's RFD sends (rfdReqs: a cut order's by SKU; a running order's by fabric, for
 * the whole order, so it is said once on the order rather than guessed per line). */
function vpRawCtx(o) {
  const ctx = { flow: null, bySku: {}, byFab: {} };
  const items = o && o.flowProg && o.flowProg.items;
  if (items) {
    const cnt = {}, keyOf = p => { const [k, part] = String(p || '').split('|'); return part === 'ruffle' ? k + FLOW_RUF : k; };
    voLines(o).forEach(l => voParts(l).forEach(p => { const k = keyOf(p); cnt[k] = (cnt[k] || 0) + 1; }));
    ctx.flow = { items, cnt, keyOf };
  }
  (typeof rfdReqsOf === 'function' ? rfdReqsOf(o) : []).forEach(r => {
    const sh = r.shown || {}, sends = (Array.isArray(sh.sends) ? sh.sends : []).filter(x => x && +x.qty > 0);
    const given = sends.length ? sends.reduce((a, x) => a + (+x.qty || 0), 0) : (+sh.sent || 0);
    if (!(given > 0)) return;
    const e = { given, dates: sends.map(x => x.date).filter(Boolean) };
    const add = (map, k) => { if (!k) return; const m = map[k] || (map[k] = { given: 0, dates: [] }); m.given += e.given; m.dates = m.dates.concat(e.dates); };
    if (r.unit === 'pcs' || r.sku) add(ctx.bySku, obUC(r.sku)); else add(ctx.byFab, String(r.fabric || '').trim());
  });
  return ctx;
}
/** What a line was given (raw) and what came back. raw null = nothing on record for this line by itself. */
function vpLineRaw(o, l, ctx) {
  if (ctx.flow) {
    let given = 0, back = 0;
    /* A line that stands for several sizes keeps them in flowPart joined by "+" (4 Dec, Vishesh: a held challan for the 20x20 of a
     * four-size cloth line showed the printer nothing — only the first size was ever looked up). */
    voParts(l).forEach(p => {
      const k = ctx.flow.keyOf(p), it = ctx.flow.items[k], n = ctx.flow.cnt[k] || 1;
      if (it) { given += (+it.given || 0) / n; back += (+it.back || 0) / n; }
    });
    return { raw: Math.round(given * 100) / 100, sent: Math.round(back * 100) / 100 };
  }
  const s = ctx.bySku[obUC(l.sku)];
  return { raw: s ? s.given : (o.orderType === 'running' ? null : 0), sent: vpDone(l), dates: s ? s.dates : [] };
}
/* WHAT THE PRINTER SAYS IT SENT (Ravi, 26 Oct: "sent ki side me 1 column or add ho vendor sent ka jisme vendor apni qty
 * mention kar sake and date and time and qty batch dekh saku or download kare"). The printer's own word, kept apart from
 * Sent (what the office received) and from deliveries[] (which a PPC re-plan respects as "started"): every entry is a
 * batch with its date and time, on the order itself —
 *   pt_vendorOrders/<code>/<id>/vSent/<key> = { lineId, sku, color, fabricType, printDirection, qty, unit, at, by, removed? }
 * A printer's sign-in may write its own branch, so the rules need nothing new; the office writes an order it already
 * placed field by field (voFieldWrites), so a re-plan never wipes a batch. A batch finds its line by lineId, else by what
 * the line is — a re-plan that merges another SKU onto a cloth line gives that line a new id. Capped at what was ordered,
 * like a delivery. A wrong batch is struck off (removed), never deleted, so the download still shows it. */
const vpVsKey = (run, l) => run ? [obUC(l.sku), fabKey(l.fabricType), String(l.printDirection || '').toLowerCase(), fabKey(l.color)].join('|') : obUC(l.sku);
const vpVsAll = o => Object.entries((o && o.vSent) || {}).filter(([, b]) => b && +b.qty > 0).map(([key, b]) => Object.assign({ key }, b))
  .sort((a, b) => String(a.at).localeCompare(String(b.at)));
function vpVsOf(o, l) {
  const run = o.orderType === 'running', ids = new Set(voLines(o).map(x => x && x.lineId).filter(Boolean)), k = vpVsKey(run, l);
  return vpVsAll(o).filter(b => (b.lineId && b.lineId === l.lineId) || (!ids.has(b.lineId) && vpVsKey(run, b) === k));
}
/* EXTRA PIECES WAIT FOR APPROVAL (Ravi, 16 Nov: "the vendor puts the pieces — less than or equal to what we asked; if it's more, don't
 * count them until approved by Ravi"). What a printer enters beyond what is ordered is a batch of its own marked ask. It does not count
 * as sent — so it cannot be received — until an admin approves it on the printer's view (approved: {at, by}); then it counts and the line's
 * order grows by it. A rejected one (rejected: {at, by}) never counts. Every batch stays on the order, so the download still shows it. */
const vpVsRound = n => Math.round(n * 100) / 100;
const vpVsCounts = b => !b.removed && !b.rejected && (!b.ask || !!b.approved);
const vpVsWaits = b => !!(b.ask && !b.approved && !b.rejected && !b.removed);
const vpVsSum = list => vpVsRound(list.filter(vpVsCounts).reduce((a, b) => a + (+b.qty || 0), 0));
const vpVsWait = list => vpVsRound(list.filter(vpVsWaits).reduce((a, b) => a + (+b.qty || 0), 0));
const vpVsRejected = list => vpVsRound(list.filter(b => b.ask && b.rejected && !b.removed).reduce((a, b) => a + (+b.qty || 0), 0));
const vpVsApproved = list => vpVsRound(list.filter(b => b.ask && b.approved && !b.rejected && !b.removed).reduce((a, b) => a + (+b.qty || 0), 0));
/** What is ordered on the line, with any extra an admin has approved. */
const vpOrdOf = (o, l) => vpVsRound(vpQty(o, l) + vpVsApproved(vpVsOf(o, l)));
/* REJECTED ON RECEIVE (Ravi, 19 Nov: "give them a reject option" — bad goods; "printer must send again … and ravi must be informed").
 * What the challan person turned away is a record on the printer's own order (vRej: qty, reason, note, who, when), so the printer sees it.
 * It no longer counts as sent: the line still owes it, the printer's Send box opens for it again and the office is offered nothing for it. */
const vpRejAll = o => Object.entries((o && o.vRej) || {}).filter(([, r]) => r && +r.qty > 0).map(([key, r]) => Object.assign({ key }, r))
  .sort((a, b) => String(a.at).localeCompare(String(b.at)));
const vpRejOf = (o, l) => vpRejAll(o).filter(r => (r.lineId ? r.lineId === l.lineId : obUC(r.sku) === obUC(l.sku)));
const vpRejSum = list => vpVsRound(list.reduce((a, r) => a + (+r.qty || 0), 0));
/** What the printer sent that still counts: its batches, less what we rejected. */
const vpSentKept = (o, l) => vpVsRound(Math.max(0, vpVsSum(vpVsOf(o, l)) - vpRejSum(vpRejOf(o, l))));
/** What one batch is, said the same way on every view: waiting, approved or not accepted. */
const vpVsTag = b => b.ask ? (b.rejected ? ' <span class="pill pill-out">not accepted</span>'
  : b.approved ? ' <span class="pill pill-ok">extra, approved</span>' : ' <span class="pill pill-low">extra, waiting approval</span>') : '';
/** Only the printer's own sign-in records — an admin looking "as printer" sees it, view only. */
const vpVsCan = () => !!(VP.code && !VP.viewAs && spIsVendor());
const vpVsWhen = (iso, year) => { const d = new Date(iso); if (isNaN(d)) return String(iso || '');
  return d.toLocaleDateString('en-GB', Object.assign({ day: '2-digit', month: 'short' }, year ? { year: 'numeric' } : {})) + ', ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); };
/** What the printer said it sent for a line, its batches, and (their own sign-in) a box to add one. shape: '' a strip under
 * a board line · 'td' a table cell (table and cards views) · 'flat' a strip with no picture beside it (By product). */
function vpVsHtml(o, l, i, ord, unit, shape) {
  const list = vpVsOf(o, l), vs = vpVsSum(list), left = Math.max(0, Math.round((ord - vpSentKept(o, l)) * 100) / 100), q = n => nf(Math.round((+n || 0) * 100) / 100);
  const me = String(ME.email || '').toLowerCase();
  const batches = list.map(b => `<div class="vpb-vsb${b.removed ? ' off' : ''}"><span>${esc(vpVsWhen(b.at))}</span><b>${q(b.qty)} ${unit}</b>${vpVsTag(b)}`
    + (b.removed ? '<span class="muted">struck off</span>' : vpVsCan() && String(b.by || '').toLowerCase() === me ? `<a href="#" data-vsdel="${esc(o.id)}" data-k="${esc(b.key)}">strike off</a>` : '')
    + '</div>').join('');
  const live = list.filter(b => !b.removed).length, td = shape === 'td';
  return (td ? '<td class="vpvs-td">' : `<div class="vpb-vs${shape === 'flat' ? ' flat' : ''}">`)
    + (td ? `<b>${vs > 0 ? q(vs) : '<span class="muted">—</span>'}</b>` : `<span class="muted">Vendor sent</span> <b>${vs > 0 ? q(vs) + ' ' + unit : '—'}</b>`)
    + (list.length ? ` <details><summary>${nf(live)} batch${live === 1 ? '' : 'es'}</summary>${batches}</details>` : '')
    + vpRejNote(o, l, unit)
    /* THE BOX STAYS AFTER WE RECEIVE (Ravi, 14 Nov: "challan wale bande ne receive kar liye but vendor apni sent qty enter nahi kar pa
     * rha h — isko bhi vendor apni entry kar paye"). Was hidden once received in full (12 Nov); now the printer can still record what
     * it sent, up to what was ordered, whether or not it has reached us. */
    + (vpVsCan() && left > 0 && !l.cancelled ?`${td ? '' : '<span style="flex:1"></span>'}<span class="vpvs-add"><input data-vsq="${esc(o.id)}" data-i="${i}" type="number" min="0" max="${left}" step="${unit === 'm' ? '0.01' : '1'}" placeholder="qty" aria-label="Quantity sent">`
      + `<button class="ghost" data-vsadd="${esc(o.id)}" data-i="${i}">Add</button></span>` : '') + (td ? '</td>' : '</div>');
}
async function vpVsAdd(id, i) {
  const o = (VP.rows || []).find(x => x && x.id === id), l = o && voLines(o)[+i];
  const el = document.querySelector(`[data-vsq="${id}"][data-i="${i}"]`);
  if (!o || !l || !el || !vpVsCan()) return;
  const run = o.orderType === 'running', unit = run ? 'm' : 'pcs', typed = run ? vpVsRound(parseFloat(el.value)) : Math.floor(parseFloat(el.value));
  if (!(typed > 0)) return vpSay(id, run ? 'Type how much you are sending first.' : 'Type how many pieces you are sending — 1 or more.', true);
  /* Up to what is ordered counts at once; the rest is one batch that waits for approval (16 Nov, see vpVsCounts). */
  const list = vpVsOf(o, l), room = Math.max(0, vpVsRound(vpOrdOf(o, l) - vpSentKept(o, l) - vpVsWait(list)));   // what we rejected may be sent again
  const now = vpVsSplit(typed, room), at = new Date().toISOString();
  const base = { lineId: l.lineId || '', sku: l.sku || '', color: l.color || '', fabricType: l.fabricType || '', printDirection: l.printDirection || '', unit, at, by: ME.email || '' };
  const recs = [now.counts > 0 && Object.assign({ qty: now.counts }, base), now.extra > 0 && Object.assign({ qty: now.extra, ask: true }, base)].filter(Boolean);
  el.disabled = true;
  for (const rec of recs) {
    const key = 'vs_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    try { await ptPut('pt_vendorOrders/' + VP.code + '/' + o.id + '/vSent/' + key, rec); }
    catch (e) { el.disabled = false; renderVp(); return vpSay(id, 'Could not save: ' + (e.message || e), true); }
    o.vSent = Object.assign({}, o.vSent, { [key]: rec });
  }
  renderVp();
  vpSay(id, [now.counts > 0 ? `${nf(now.counts)} ${unit} of ${l.sku || l.fabricType} recorded as sent, ${vpVsWhen(at)}.` : '',
    now.extra > 0 ? `${nf(now.extra)} ${unit} more than the order — sent to Ridhi for approval. It counts once approved.` : ''].filter(Boolean).join(' '));
}
/** How a typed figure divides: what fits in what is still open on the order counts now; the rest is extra, waiting for approval. */
const vpVsSplit = (typed, room) => { const counts = vpVsRound(Math.min(typed, Math.max(0, room))); return { counts, extra: vpVsRound(typed - counts) }; };
let VP_VS_RECORDING = false;
/** SEND ALL AT ONCE (Ravi, 8 Dec: "1 1 pcs sent me add krke one time me sabhi ko sent me bhej sake") — type into several rows'
 *  boxes on the Custom orders sheet, then one click saves every one of them, instead of a Send click per row. Every box is read
 *  before the first write, so an earlier row's save (and the redraw after it all) cannot lose a later row's typed figure. */
async function vpVsAddAll() {
  if (VP_VS_RECORDING) return;
  const plan = Array.from(document.querySelectorAll('[data-vsq]')).map(el => ({
    id: el.getAttribute('data-vsq'), i: el.getAttribute('data-i'), raw: el.value,
  })).filter(p => parseFloat(p.raw) > 0);
  if (!plan.length) return vpSay('', 'Type how much in at least one row\'s box first.', true);
  VP_VS_RECORDING = true;
  plan.forEach(p => { const el = document.querySelector(`[data-vsq="${p.id}"][data-i="${p.i}"]`); if (el) el.disabled = true; });
  const done = [], bad = [];
  try {
    for (const p of plan) {
      const o = (VP.rows || []).find(x => x && x.id === p.id), l = o && voLines(o)[+p.i];
      if (!o || !l || l.cancelled || !vpVsCan()) continue;
      const run = o.orderType === 'running', unit = run ? 'm' : 'pcs';
      const typed = run ? vpVsRound(parseFloat(p.raw)) : Math.floor(parseFloat(p.raw));
      if (!(typed > 0)) continue;
      const list = vpVsOf(o, l), room = Math.max(0, vpVsRound(vpOrdOf(o, l) - vpSentKept(o, l) - vpVsWait(list)));
      const now = vpVsSplit(typed, room), at = new Date().toISOString();
      const base = { lineId: l.lineId || '', sku: l.sku || '', color: l.color || '', fabricType: l.fabricType || '', printDirection: l.printDirection || '', unit, at, by: ME.email || '' };
      const recs = [now.counts > 0 && Object.assign({ qty: now.counts }, base), now.extra > 0 && Object.assign({ qty: now.extra, ask: true }, base)].filter(Boolean);
      let ok = true;
      for (const rec of recs) {
        const key = 'vs_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
        try { await ptPut('pt_vendorOrders/' + VP.code + '/' + o.id + '/vSent/' + key, rec); }
        catch (e) { ok = false; bad.push(`${l.sku || l.fabricType || o.orderNo || o.id}: ${e.message || e}`); break; }
        o.vSent = Object.assign({}, o.vSent, { [key]: rec });
      }
      if (ok) done.push(`${nf(typed)} ${unit} of ${l.sku || l.fabricType || ''}`.trim());
    }
  } finally { VP_VS_RECORDING = false; }
  renderVp();
  vpSay('', [done.length ? `Sent: ${done.join(', ')}.` : '', bad.length ? `Not saved — ${bad.join(' · ')}` : ''].filter(Boolean).join(' ') || 'Nothing to send.', !done.length || !!bad.length);
}
async function vpVsDel(id, key) {
  const o = (VP.rows || []).find(x => x && x.id === id), b = o && o.vSent && o.vSent[key];
  if (!b || b.removed || !vpVsCan() || !confirm(`Strike off ${nf(+b.qty || 0)} ${b.unit || ''} of ${b.sku || ''} sent ${vpVsWhen(b.at)}?`)) return;
  const removed = { at: new Date().toISOString(), by: ME.email || '' };
  try { await ptPut('pt_vendorOrders/' + VP.code + '/' + o.id + '/vSent/' + key + '/removed', removed); }
  catch (e) { return vpSay(id, 'Could not save: ' + (e.message || e), true); }
  o.vSent = Object.assign({}, o.vSent, { [key]: Object.assign({}, b, { removed }) });
  renderVp(); vpSay(id, 'Struck off — it stays in the download, marked.');
}
/** Every batch of the orders given, one row each — the download. */
function vpVsRows(rows) {
  const out = [['Order', 'For order(s)', 'SKU / fabric', 'Fabric', 'Direction', 'Colour', 'Size', 'Date', 'Time', 'Qty', 'Unit', 'Entered by', 'Struck off']];
  rows.forEach(o => {
    const ls = voLines(o);
    vpVsAll(o).forEach(b => {
      const l = ls.find(x => x && vpVsOf(o, x).some(y => y.key === b.key)) || b, d = new Date(b.at), ok = !isNaN(d);
      out.push([o.orderNo || o.id, [...new Set((l.forOrders || []).map(f => f && f.orderNo).filter(Boolean))].join(' '), b.sku || '', b.fabricType || '', b.printDirection || '',
        b.color || '', l.size || '', ok ? d.toLocaleDateString('en-GB') : '', ok ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '', +b.qty || 0, b.unit || '',
        b.by || '', b.removed ? 'yes, ' + vpVsWhen(b.removed.at, true) : '']);
    });
  });
  return out;
}
function vpVsDownload(id) {
  const rows = id ? (VP.rows || []).filter(o => o && o.id === id) : (VP.shown || []);
  const out = vpVsRows(rows);
  if (out.length < 2) return id ? vpSay(id, 'Nothing recorded as sent on this order yet.') : null;
  ptDownload('vendor-sent-' + String(id ? (rows[0].orderNo || id) : (VP.code || 'all')).replace(/[^\w-]+/g, ''), out.map(r => r.map(csvCell).join(',')));
}
/* THE SWATCH ON A RUNNING LINE (Ravi, 17 Oct: "us fabric swatch laga do jisase pata rhe"). A fabric SKU (CPCF002, APB) has
 * no photo of its own; what the printer needs to see is the design, and the product being made from that cloth shows it.
 * The line's own picture first; else the product it is for — picSku, or the SKU in its flow key (ORDER__SKU, every PPC
 * line has one); else the product the catalogue built that fabric SKU from. */
function vpPicSku(l) {
  if (!l) return '';
  if (l.picSku) return obUC(l.picSku);
  const fk = String(l.flowKey || ''), i = fk.lastIndexOf('__');
  if (i > 0) return obUC(fk.slice(i + 2));
  try { const c = voFabricCatalogue().get(obUC(String(l.sku || '').split(' ')[0])); if (c && c.imageFrom && !c.manual) return obUC(c.imageFrom); } catch (e) { /* no catalogue on this sign-in */ }
  return '';
}
/** The picture for a running line: as a span (board) or a table cell. */
function vpRunPic(l, px, cell) {
  if (l.img) return cell ? ptImgCellSrc(l.sku, l.img) : `<img src="${esc(ptImgSrc(l.img, px))}" alt="" loading="lazy" class="vpb-pic">`;
  const s = vpPicSku(l);
  if (s) return cell ? ptImgCell(s, px) : ptImgSpan(s, px);
  return cell ? '<td class="muted">—</td>' : ptImgSpan(l.sku, px);
}
function vpBoard(rows, f) {
  const day = d => esc(typeof dShow === 'function' ? dShow(d) : d);
  return rows.map(o => {
    const st = o.status || 'Placed', run = o.orderType === 'running', unit = run ? 'm' : 'pcs';
    const on = !!(f && vpLineOn(f));
    const keep = voLines(o).map((l, i) => ({ l, i })).filter(({ l }) => !l.cancelled && (!on || voLineMatches(l, f)) && vpPartOk(o, l) && vpQOk(o, l, f));
    if (!keep.length) return '';
    const ctx = vpRawCtx(o), q = n => nf(Math.round((+n || 0) * 100) / 100);
    const wants = keep.map(({ l }) => voWant(l)).filter(Boolean).sort();
    const late = keep.map(({ l }) => voDueOf(o, l)).filter(x => x && x.st === 'late'), lateMax = late.reduce((m, x) => Math.max(m, x.days || 0), 0);
    const cls = st === 'Dispatched' || st === 'Received' ? 'pill-ok' : 'pill-low';
    const fabPool = Object.entries(ctx.byFab);
    const head = `<div class="vpb-order"><b style="font-size:15px">${esc(o.orderNo || o.id)}</b>
      <span class="pill">${run ? 'Running fabric — metres' : 'Cut fabric — pieces'}</span>${o.channel ? ` <span class="pill" style="background:#E9EFF6;color:#3A5573">For ${esc(o.channel)}</span>` : ''}
      <span class="muted" style="font-size:12px">raised ${esc(o.orderDate) || '—'}${wants.length ? ' · due ' + day(wants[0]) : ''}${o.lastDispatchDate ? ' · last sent ' + esc(o.lastDispatchDate) : ''}</span>
      ${late.length ? `<b style="color:var(--bad);font-size:12.5px">${nf(late.length)} line${late.length === 1 ? '' : 's'} past the due date · up to ${nf(lateMax)} day${lateMax === 1 ? '' : 's'} late</b>` : ''}
      <span style="flex:1"></span>${vpVsAll(o).length ? `<button class="ghost" data-vsdl="${esc(o.id)}" style="width:auto;padding:2px 10px;font-size:12px" title="Every batch the printer recorded as sent on this order, with date and time">Download vendor sent</button>` : ''}<span class="pill ${cls}">${esc(st)}</span></div>
      <div data-vpmsg="${esc(o.id)}" class="muted" style="font-size:12.5px"></div>
      ${fabPool.length ? `<div class="muted" style="font-size:12.5px;margin:-4px 0 8px">Raw fabric for this whole order: ${fabPool.map(([fab, v]) => `<b style="color:#3A5573">${esc(fab)} ${q(v.given)} m</b>${v.dates.length ? ' (' + v.dates.map(day).join(', ') + ')' : ''}`).join(' · ')}</div>` : ''}`;
    const cards = vpGroups(keep).map(g => {
      const lines = g.items.map(({ l, i }) => Object.assign({ l, i, ord: vpQty(o, l), vs: vpVsSum(vpVsOf(o, l)) }, vpLineRaw(o, l, ctx)));
      const sum = k => lines.reduce((a, x) => a + (+x[k] || 0), 0);
      const ord = sum('ord'), sent = sum('sent'), vs = sum('vs'), rawKnown = lines.some(x => x.raw != null), raw = sum('raw');
      const dates = [...new Set(lines.flatMap(x => x.dates || []))];
      const sends = [...new Set(lines.flatMap(x => (Array.isArray(x.l.deliveries) ? x.l.deliveries : Object.values(x.l.deliveries || {})).filter(Boolean)
        .map(d => q(parseFloat(d.qty) || 0) + (d.date ? ' on ' + esc(d.date) : ''))))];
      const rows2 = lines.map(x => {
        const chip = x.raw == null ? '<span class="muted">—</span>'
          : x.raw <= 0 ? '<span class="vpb-no">no raw yet</span>'
          : `<span class="vpb-raw">raw ${q(x.raw)}${x.raw >= x.ord - 0.01 ? ' ✓' : ''}</span>`;
        const pic = run ? vpRunPic(x.l, 44) : ptImgSpan(x.l.sku, 44);
        return `<div class="vpb-line ${vpDueClass(voDueOf(o, x.l))}">${pic}<div class="vpb-what"><span class="vpb-sku">${esc(run ? (x.l.sku || x.l.fabricType) : x.l.sku)}</span>
          <span class="muted">${esc(run ? [x.l.fabricType, x.l.printDirection].filter(Boolean).join(' · ') : [x.l.articleSubtype || x.l.articleType, x.l.size].filter(Boolean).join(' · '))}</span></div>
          <div class="vpb-n"><b>${q(x.ord)}</b><span class="muted">ordered</span></div><div class="vpb-n">${chip}<span class="muted">${x.sent > 0 ? 'sent ' + q(x.sent) : 'none sent'}</span></div>
          ${voWant(x.l) ? `<div class="vpb-n" style="font-size:12px">${voDueHtml(voDueOf(o, x.l), voWant(x.l))}<span class="muted">due date</span></div>` : ''}</div>${vpVsHtml(o, x.l, x.i, x.ord, unit)}`;
      }).join('');
      return `<div class="vpb-card"><div class="vpb-head"><b>${esc(g.colour) || 'no colour'}</b><span style="flex:1"></span>${g.priority ? `<span class="vpb-pri">${esc(g.priority)}</span>` : ''}</div>
        <div class="vpb-tot"><div><span>Ordered</span><b>${q(ord)}</b></div><div class="r"><span>Raw</span><b>${rawKnown ? q(raw) : '—'}</b></div>
          <div class="s"><span>Sent</span><b>${q(sent)}</b></div><div class="v"><span>Vendor sent</span><b>${q(vs)}</b></div><div class="b"><span>Balance</span><b>${q(Math.max(0, ord - sent))}</b></div></div>
        ${rows2}
        <div class="muted vpb-foot">${unit} · Raw: ${dates.length ? dates.map(day).join(', ') : (rawKnown && raw > 0 ? 'given' : 'not given yet')} · Sent: ${sends.length ? sends.slice(-4).join(', ') + (sends.length > 4 ? ' +' + (sends.length - 4) + ' more' : '') : 'nothing yet'}</div></div>`;
    }).join('');
    return `<div class="card vpb-wrap">${head}${vpProgHtml(o)}<div class="vpb-grid">${cards}</div></div>`;
  }).join('');
}
/* BY PRODUCT — ONE CARD PER SKU (Ravi, 17 Oct: "1 sku alag alag order me h but wo dikhe 1 jagah combine hokar dropdown me aa
 * jay ki kis kis order ke against h"). Every open vendor order's lines for the same thing — the SKU for cut pieces; the
 * fabric SKU, direction and colour for running cloth — make one card: what it is, Ordered / Raw / Sent / Balance added up,
 * and a dropdown of the vendor orders it stands for (each with its customer order, dates, quantity, raw and sent). Nothing is
 * merged in the data: every vendor order keeps its own lines, deliveries and payout. Sending stays on By order / Every line. */
/** Done / Not sent / Partial, the same pill classes and wording the rest of this screen already uses for a
 * line's balance (vpTable's Balance column, the order bar's Placed/Dispatched pill) — no new colour scheme. */
const vpSentStatus = (ord, sent) => Math.max(0, ord - sent) <= 0 ? '<span class="pill pill-ok">Done</span>'
  : sent > 0 ? '<span class="pill pill-low">Partial</span>' : '<span class="pill pill-low">Not sent</span>';
function vpProductBoard(rows, f) {
  const day = d => esc(typeof dShow === 'function' ? dShow(d) : d), q = n => nf(Math.round((+n || 0) * 100) / 100);
  const groups = new Map();
  rows.forEach(o => {
    const st = o.status || 'Placed', run = o.orderType === 'running', on = !!(f && vpLineOn(f));
    const keep = voLines(o).map((l, i) => ({ l, i })).filter(({ l }) => !l.cancelled && (!on || voLineMatches(l, f)) && vpPartOk(o, l) && vpQOk(o, l, f));
    if (!keep.length) return;
    const ctx = vpRawCtx(o);
    keep.forEach(({ l, i }) => {
      const key = (run ? 'R|' + [obUC(l.fabricType || l.sku), String(l.printDirection || '').toLowerCase(), vpColour(l).toLowerCase()].join('|') : 'C|' + obUC(l.sku));
      const g = groups.get(key) || { key, run, l, items: [], pri: 9, want: '' };
      const rw = vpLineRaw(o, l, ctx), w = voWant(l);
      g.items.push({ o, l, i, st, ord: vpQty(o, l), raw: rw.raw, sent: rw.sent, vs: vpVsSum(vpVsOf(o, l)), want: w, due: voDueOf(o, l) });
      g.pri = Math.min(g.pri, vpPriRank(l));
      if (w && (!g.want || w < g.want)) g.want = w;
      groups.set(key, g);
    });
  });
  if (!groups.size) return '';
  const list = [...groups.values()].sort((a, b) => a.pri - b.pri || String(a.want || '9').localeCompare(String(b.want || '9')) || a.key.localeCompare(b.key));
  const cards = list.map(g => {
    const l = g.l, run = g.run, unit = run ? 'm' : 'pcs';
    const sum = k => g.items.reduce((t, x) => t + (+x[k] || 0), 0), ord = sum('ord'), sent = sum('sent'), vs = sum('vs'), rawKnown = g.items.some(x => x.raw != null), raw = sum('raw');
    const orders = [...new Set(g.items.map(x => x.o.orderNo || x.o.id))];
    const skus = [...new Set(g.items.map(x => obUC(x.l.sku)))];
    const pic = run ? vpRunPic(l, 44) : ptImgSpan(l.sku, 44);
    const what = run ? [l.fabricType, l.printDirection].filter(Boolean).join(' · ') : [l.articleSubtype || l.articleType, l.size].filter(Boolean).join(' · ');
    const pri = String(l.priority || '').toUpperCase();
    const forOf = x => [...new Set((x.l.forOrders || []).map(fo => fo && fo.orderNo).filter(Boolean))].join(', ') || (x.o.channel ? 'For ' + x.o.channel : '');
    /* SAME SKU ACROSS ORDERS, ONE ROW (Ravi, 11 Dec: "same sku... wo 1 sath dikhe"): within this fabric card, items for the
     * same SKU are grouped again. A SKU with one order renders exactly as before (the per-order line, with its own "record a
     * send" box). A SKU with several gets a combined totals line above its own order lines — nothing is merged in the data,
     * "record a send" stays on each order's own line so it is never ambiguous which order it is recorded against. */
    const bySku = new Map();
    g.items.forEach(x => { const k = obUC(x.l.sku); if (!bySku.has(k)) bySku.set(k, []); bySku.get(k).push(x); });
    const orderLine = x => {
      const chip = x.raw == null ? '' : x.raw <= 0 ? '<span class="vpb-no">no raw yet</span>' : `<span class="vpb-raw">raw ${q(x.raw)}</span>`;
      return `<div class="vpb-line ${vpDueClass(x.due)}" style="align-items:flex-start"><div class="vpb-what"><b style="font-size:12.5px">${esc(x.o.orderNo || x.o.id)}</b>`
        + `<span class="muted">${esc(forOf(x))}${forOf(x) ? ' · ' : ''}raised ${esc(x.o.orderDate || '—')}</span></div>`
        + (x.want ? `<div class="vpb-n" style="font-size:12px">${voDueHtml(x.due, x.want)}<span class="muted">due date</span></div>` : '')
        + `<div class="vpb-n"><b>${q(x.ord)}</b><span class="muted">${x.sent > 0 ? 'sent ' + q(x.sent) : 'none sent'}</span><span class="muted">remaining ${q(Math.max(0, x.ord - x.sent))}</span>${chip}</div>`
        + `<div class="vpb-n">${vpSentStatus(x.ord, x.sent)}</div></div>`
        + vpVsHtml(x.o, x.l, x.i, x.ord, unit, 'flat');
    };
    const rowsH = [...bySku.values()].sort((a, b) => String(a[0].want || '9').localeCompare(String(b[0].want || '9')) || String(a[0].o.orderNo).localeCompare(String(b[0].o.orderNo))).map(items => {
      const sorted = items.slice().sort((a, b) => String(a.want || '9').localeCompare(String(b.want || '9')) || String(a.o.orderNo).localeCompare(String(b.o.orderNo)));
      if (sorted.length === 1) return orderLine(sorted[0]);
      const sOrd = sorted.reduce((t, x) => t + x.ord, 0), sSent = sorted.reduce((t, x) => t + x.sent, 0);
      const skuOrders = [...new Set(sorted.map(x => x.o.orderNo || x.o.id))].join(', ');
      const head = skus.length > 1 ? `<div class="vpb-line" style="align-items:flex-start;padding-top:2px"><div class="vpb-what"><b style="font-size:12.5px">${esc(sorted[0].l.sku || '')}</b>`
        + `<span class="muted">${esc(skuOrders)}</span></div><div class="vpb-n"><b>${q(sOrd)}</b><span class="muted">${sSent > 0 ? 'sent ' + q(sSent) : 'none sent'}</span>`
        + `<span class="muted">remaining ${q(Math.max(0, sOrd - sSent))}</span></div><div class="vpb-n">${vpSentStatus(sOrd, sSent)}</div></div>` : '';
      return head + sorted.map(orderLine).join('');
    }).join('');
    return `<div class="vpb-card"><div class="vpb-line" style="border-top:0;padding-top:0">${pic}<div class="vpb-what"><span class="vpb-sku">${skus.length > 1 ? nf(skus.length) + ' SKUs' : esc(run ? (l.sku || l.fabricType) : l.sku)}</span>`
      + `<span class="muted">${esc(what)}</span><b style="font-size:13.5px">${esc(vpColour(l) || '')}</b></div>${pri ? `<span class="vpb-pri">${esc(pri)}</span>` : ''}${vpSentStatus(ord, sent)}</div>`
      + `<div class="vpb-tot"><div><span>Ordered</span><b>${q(ord)}</b></div><div class="r"><span>Raw</span><b>${rawKnown ? q(raw) : '—'}</b></div>`
      + `<div class="s"><span>Sent</span><b>${q(sent)}</b></div><div class="v"><span>Vendor sent</span><b>${q(vs)}</b></div><div class="b"><span>Remaining</span><b>${q(Math.max(0, ord - sent))}</b></div></div>`
      + `<details${orders.length === 1 ? '' : ''}><summary style="cursor:pointer;font-size:12.5px;font-weight:600;color:var(--brand)">${nf(skus.length)} SKU${skus.length === 1 ? '' : 's'} · ${nf(orders.length)} order${orders.length === 1 ? '' : 's'} · ${unit}${g.want ? ' · first due ' + day(g.want) : ''}${(n => n ? ` · <span style="color:var(--bad)">${nf(n)} late</span>` : '')(g.items.filter(x => x.due && x.due.st === 'late').length)}</summary>${rowsH}</details></div>`;
  }).join('');
  return `<div class="card vpb-wrap"><div class="vpb-order"><b style="font-size:15px">By product</b><span class="muted" style="font-size:12px">${nf(list.length)} product(s) across ${nf(rows.length)} order(s) — open a card's list to see which orders it is for.${vpViewAll() ? '' : ' Record a send on "By order" or "Every line".'}</span></div><div class="vpb-grid">${cards}</div></div>`;
}
/* CANCELLED LINES, IN EVERY VIEW OF COMPLETED (Ravi, 14 Dec: A R Textile Printer's Completed tab counted one cancelled line and drew
 * nothing, because the order sheet, By product and Colour board all leave cancelled lines out). Completed counts them as finished
 * (vpLineIsDone), so these three views end with a plain list of them; By order and Every line already show them in place. */
const VP_VIEWS_WITHOUT_CANCELLED = ['sheet', 'product', 'board'];
const vpViewDropsCancelled = () => VP_VIEWS_WITHOUT_CANCELLED.includes(($('vpView') || {}).value);
function vpCancelledTable(rows, f) {
  const on = !!(f && vpLineOn(f)), items = [];
  rows.forEach(o => voLines(o).forEach(l => {
    if (l && l.cancelled && (!on || voLineMatches(l, f)) && vpQOk(o, l, f)) items.push({ o, l });
  }));
  if (!items.length) return '';
  const body = items.map(({ o, l }) => {
    const run = o.orderType === 'running';
    return `<tr style="opacity:.6"><td>${esc(o.orderNo || o.id)}</td><td>${esc(run ? (l.sku || l.fabricType) : l.sku)}</td><td>${esc(vpColour(l))}</td>`
      + `<td>${esc(run ? (l.printDirection || '') : [l.articleSubtype || l.articleType, l.size].filter(Boolean).join(' · '))}</td>`
      + `<td class="num">${nf(vpQty(o, l))} ${run ? 'm' : 'pcs'}</td><td>${esc(voWant(l) ? dShow(voWant(l)) : '')}</td><td><span class="pill pill-out">cancelled</span></td></tr>`;
  }).join('');
  return `<div class="muted" style="margin:12px 2px 6px;font-size:12.5px"><b>${nf(items.length)} cancelled line${items.length === 1 ? '' : 's'}</b> — nothing more to send on these</div>`
    + vpSheetTable(['Order', 'SKU / fabric', 'Colour', 'Article / direction', 'Ordered', 'Due date', 'Status'], body);
}
function vpTable(rows, f) {
  /* Ten columns, not thirteen. The colour and the priority moved up into the group heading, and the
   * order number was on every row of an order whose bar already named it. View only (vpViewAll()): eight — no date of
   * the printer's own, nothing being sent. */
  const COLS = ['SKU / fabric', 'Image', 'Article', 'Size', 'Ordered', 'Sent so far', 'Vendor sent',
    'Balance', 'Due date'].concat(vpViewAll() ? [] : ['Your date', 'Sending now']);
  const head = COLS
    .map(h => `<th${['Ordered', 'Sent so far', 'Vendor sent', 'Balance', 'Sending now'].indexOf(h) >= 0 ? ' class="num"' : ''}>${esc(h)}</th>`).join('');

  const body = rows.map(o => {
    const st = o.status || 'Placed';
    const can = !flowVpViewOnly(o) && VP_CAN_DELIVER.indexOf(st) >= 0;
    const run = o.orderType === 'running';
    const unit = run ? 'm' : 'pcs';
    const all = voLines(o);
    const on = !!(f && vpLineOn(f));
    const keep = all.map((l, i) => ({ l, i })).filter(({ l }) => (!on || voLineMatches(l, f)) && vpPartOk(o, l) && vpQOk(o, l, f));
    if (!keep.length) return '';
    const flow = flowVpViewOnly(o) ? null : VP_FLOW[st];
    const cls = st === 'Cancelled' ? 'pill-out' : (st === 'Dispatched' || st === 'Received' ? 'pill-ok' : 'pill-low');

    /* The order itself, as one row across the table. Everything that belongs to the WHOLE order lives
     * here — there is nowhere else for it to go once the cards are gone. */
    /* COMPACT (Ravi, 4 Nov: "need compact view for this"): the order's and the colour's rows across the table WRAP — one long unbroken
     * line of challans there was setting the table's width, and every column was spread out to fill it. */
    const bar = `<tr data-vporder="${esc(o.id)}" style="background:var(--hover,#f1f5f9)">
      <td colspan="${COLS.length}" style="text-align:left;padding:6px 10px;white-space:normal">
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <b style="font-size:14px">${esc(o.orderNo || o.id)}</b>${o.channel ? ` <span class="pill" style="background:#E9EFF6;color:#3A5573">For ${esc(o.channel)}</span>` : ''}
          <span class="pill">${esc(run ? 'Running fabric — metres' : 'Cut fabric — pieces')}</span>
          <span class="muted" style="font-size:12px">raised ${esc(o.orderDate) || '—'}${
            o.lastDispatchDate ? ' · last sent ' + esc(o.lastDispatchDate) : ''}${
            on && keep.length < all.length ? ' · ' + nf(all.length - keep.length) + ' line(s) filtered out' : ''}</span>
          <span style="flex:1"></span>
          <span class="pill ${cls}">${esc(st)}</span>
        </div>
        ${o.notes ? `<div class="ptnote" style="margin-top:7px">From the buyer: ${esc(o.notes)}</div>` : ''}
        ${vpPartNotice(o)}${vpProgHtml(o)}
        ${flow ? `<div style="margin-top:7px">
          <button data-vpflow="${esc(o.id)}">${flow === 'Acknowledged' ? 'Acknowledge this order' : 'Start production'}</button>
        </div>` : ''}
        <div data-vpmsg="${esc(o.id)}" class="muted" style="font-size:12.5px"></div>
      </td></tr>`;

    const lines = vpGroups(keep).map(g => {
      /* THE COLOUR, ONCE, WITH ITS PRIORITY — and how much of it there is, because that is the
       * question a printer asks before starting a colour. */
      const gQty = g.items.filter(({ l }) => !l.cancelled).reduce((s, { l }) => s + vpQty(o, l), 0);
      const gLeft = g.items.filter(({ l }) => !l.cancelled)
        .reduce((s, { l }) => s + Math.max(0, vpQty(o, l) - vpDone(l)), 0);
      const gHead = `<tr style="background:var(--line-2,#f8fafc)">
        <td colspan="${COLS.length}" style="text-align:left;padding:5px 10px;font-size:12.5px;white-space:normal">
          ${g.priority ? `<b style="color:var(--accent)">${esc(g.priority)}</b> · ` : ''}
          <b>${esc(g.colour) || 'no colour'}</b>
          <span class="muted">· ${nf(g.items.length)} line(s) · ${nf(gQty)} ${unit}${
            gLeft ? ' · ' + nf(gLeft) + ' still to send' : ' · done'}</span>
        </td></tr>`;
      return gHead + g.items.map(({ l, i }) => {
      const ord = vpQty(o, l), done = vpDone(l), bal = Math.max(0, ord - done);
      const dead = l.cancelled === true;
      const dels = (Array.isArray(l.deliveries) ? l.deliveries : Object.values(l.deliveries || {})).filter(Boolean);
      return `<tr${dead ? ' style="opacity:.5"' : ` class="${vpDueClass(voDueOf(o, l))}"`}>`
        + `<td style="text-align:left;font-family:ui-monospace,monospace;font-size:12px">${esc(run ? (l.sku || l.fabricType) : l.sku)}${run && l.sku ? `<div class="muted" style="font-size:10.5px;font-family:inherit">${esc(l.fabricType)}</div>` : ''}</td>`
        + (run ? vpRunPic(l, 30, true) : ptImgCell(l.sku, 30))
        + `<td style="text-align:left;font-size:12px">${esc(run
            ? (l.printDirection || '')
            : (l.articleSubtype || l.articleType || ''))}</td>`
        + `<td style="font-size:12px">${esc(run ? '' : (l.size || '')) || '<span class="muted">—</span>'}</td>`
        + `<td class="num" style="font-weight:700">${nf(ord)} <span class="muted" style="font-weight:400;font-size:10px">${unit}</span></td>`
        + `<td class="num" style="color:#166534">${done ? nf(done) : '<span class="muted">—</span>'}`
          + `${dels.length ? `<div class="muted" style="font-size:10px">${dels.map(d => nf(parseFloat(d.qty) || 0) + (d.date ? ' @ ' + esc(d.date) : '')).join(' · ')}</div>` : ''}</td>`
        + vpVsHtml(o, l, i, ord, unit, 'td')
        + `<td class="num">${dead ? '<span class="pill pill-out">cancelled</span>'
            : (bal > 0 ? `<span style="font-weight:700;color:var(--bad)">${nf(bal)}</span>` : '<span class="pill pill-ok">done</span>')}</td>`
        + `<td style="font-size:12px;text-align:left">${voDueHtml(dead ? null : voDueOf(o, l), voWant(l))}</td>`
        + (vpViewAll() ? '</tr>' : `<td>${flowVpViewOnly(o) || dead || bal <= 0 ? '<span class="muted">—</span>'
            : `<input data-vpprom="${esc(o.id)}" data-i="${i}" type="date" value="${esc(voProm(l))}" style="width:146px">`
              + (voMoves(l) ? `<div class="muted" style="font-size:10px">first said ${esc(dShow(voPromFirst(l)))}</div>` : '')}</td>`
        + `<td class="num">${!can || dead || bal <= 0 ? '<span class="muted">—</span>'
            : `<input data-vpsend="${esc(o.id)}" data-i="${i}" type="number" min="0" max="${bal}" step="${run ? '0.01' : '1'}"
                 placeholder="0" style="width:82px;text-align:right">`}</td>`
        + '</tr>');
      }).join('');
    }).join('');
    return bar + lines;
  }).join('');

  /* No max-height: one scrollbar on the page beats two fighting each other, and the box this
   * replaces was showing four lines at a time. */
  return `<div class="card xlwrap" style="padding:0">
    <table class="xl xl-dense vp-lines"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function vpCard(o, f) {
  const st = o.status || 'Placed';
  const can = !flowVpViewOnly(o) && VP_CAN_DELIVER.indexOf(st) >= 0;
  const run = o.orderType === 'running';
  const unit = run ? 'm' : 'pcs';
  const all = voLines(o);
  /* The filters narrow the LINES, so a printer looking for one colour sees that colour — but the row
   * index has to stay the real one, or what they type lands on a different line. */
  const on = !!(f && vpLineOn(f));
  const keep = all.map((l, i) => ({ l, i })).filter(({ l }) => (!on || voLineMatches(l, f)) && vpPartOk(o, l) && vpQOk(o, l, f));
  const lines = all;
  /* WANTED BY was not on this screen at all — the vendor was being asked to hit a date nobody had
   * shown them. It is here now, next to the box where they answer it. */
  const head = (run ? ['Fabric', 'Colour', 'Print'] : ['SKU', 'Image', 'Item'])
    .concat(['Priority', 'Ordered', 'Sent so far', 'Vendor sent', 'Balance', 'Due date', 'Your date'])
    .concat(can ? ['Sending now'] : [])
    .map(h => `<th${['Ordered', 'Sent so far', 'Vendor sent', 'Balance', 'Sending now'].indexOf(h) >= 0 ? ' class="num"' : ''}>${h}</th>`).join('');
  const body = keep.map(({ l, i }) => {
    const ord = vpQty(o, l), done = vpDone(l), bal = Math.max(0, ord - done);
    const dead = l.cancelled === true;
    const dels = (Array.isArray(l.deliveries) ? l.deliveries : Object.values(l.deliveries || {})).filter(Boolean);
    const lead = run
      ? `<td style="text-align:left">${esc(l.fabricType)}${l.sku ? `<div class="muted" style="font-family:ui-monospace,monospace;font-size:11px">${esc(l.sku)}</div>` : ''}</td><td>${esc(l.color)}</td><td>${esc(l.printDirection)}</td>`
      : `<td style="font-family:ui-monospace,monospace;text-align:left">${esc(l.sku)}</td>${ptImgCell(l.sku)}`
        + `<td style="text-align:left;font-size:11.5px">${esc([l.articleType, l.articleSubtype, l.color, l.size].filter(Boolean).join(' · '))}</td>`;
    return `<tr${dead ? ' style="opacity:.5"' : ` class="${vpDueClass(voDueOf(o, l))}"`}>` + lead
      + `<td>${esc(l.priority) || '<span class="muted">—</span>'}</td>`
      + `<td class="num" style="font-weight:700">${nf(ord)}${vpFabricPendingNote(l)}</td>`
      + `<td class="num" style="color:#166534">${done ? nf(done) : '<span class="muted">—</span>'}`
      /* The rounds themselves, so a vendor can see what they have already told us. */
      + `${dels.length ? `<div class="muted" style="font-size:10px">${dels.map(d => nf(parseFloat(d.qty) || 0) + (d.date ? ' @ ' + esc(d.date) : '')).join(' · ')}</div>` : ''}</td>`
      + vpVsHtml(o, l, i, ord, unit, 'td')
      + `<td class="num">${dead ? '<span class="pill pill-out">cancelled</span>'
        : (bal > 0 ? `<span style="font-weight:700;color:var(--bad)">${nf(bal)}</span>` : '<span class="pill pill-ok">done</span>')}</td>`
      /* What the buyer asked for, and the box where this vendor says what they can really do. */
      + `<td style="font-size:12px;text-align:left">${voDueHtml(dead ? null : voDueOf(o, l), voWant(l))}</td>`
      + `<td>${flowVpViewOnly(o) || dead || bal <= 0 ? '<span class="muted">—</span>'
        : `<input data-vpprom="${esc(o.id)}" data-i="${i}" type="date" value="${esc(voProm(l))}" style="width:148px">`
          + (voMoves(l) ? `<div class="muted" style="font-size:10px">first said ${esc(dShow(voPromFirst(l)))}</div>` : '')}</td>`
      + (can ? `<td class="num">${dead || bal <= 0 ? '<span class="muted">—</span>'
        : `<input data-vpsend="${esc(o.id)}" data-i="${i}" type="number" min="0" max="${bal}" step="${run ? '0.01' : '1'}"
             placeholder="0" style="width:82px;text-align:right">`}</td>` : '')
      + '</tr>';
  }).join('');

  const flow = flowVpViewOnly(o) ? null : VP_FLOW[st];
  const cls = st === 'Cancelled' ? 'pill-out' : (st === 'Dispatched' || st === 'Received' ? 'pill-ok' : 'pill-low');
  return `<div class="card" style="padding:14px 16px;margin-bottom:12px">
    <div class="toolbar" style="align-items:baseline">
      <b style="font-size:15px">${esc(o.orderNo || o.id)}</b>
      <span class="muted" style="font-size:12px">${esc(run ? 'running fabric — metres' : 'cut fabric — pieces')}
        · raised ${esc(o.orderDate) || '—'}${o.lastDispatchDate ? ' · last sent ' + esc(o.lastDispatchDate) : ''}</span>
      <span style="flex:1"></span><span class="pill ${cls}">${esc(st)}</span>
    </div>
    ${o.notes ? `<div class="ptnote" style="margin-top:8px">From the buyer: ${esc(o.notes)}</div>` : ''}
    ${vpPartNotice(o)}${vpProgHtml(o)}
    <div class="xlwrap" style="border:1px solid var(--line);border-radius:10px;margin-top:8px">
      <table class="xl"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
    ${on && keep.length < all.length ? `<div class="muted" style="font-size:12px;margin-top:6px">${
      nf(all.length - keep.length)} of this order's line(s) are filtered out.</div>` : ''}
    ${flow ? `<div class="toolbar" style="margin-top:10px">
      <button data-vpflow="${esc(o.id)}">${flow === 'Acknowledged' ? 'Acknowledge this order' : 'Start production'}</button>
    </div>` : ''}
    <div data-vpmsg="${esc(o.id)}" class="muted" style="margin-top:8px;font-size:12.5px"></div>
  </div>`;
}

const vpSay = (id, msg, bad) => { const el = document.querySelector(`[data-vpmsg="${id}"]`) || $('vpMsg');   // By product has no line of its own per order
  if (el) { el.className = bad ? 'err' : 'muted'; el.textContent = msg; } };

/** Write the order back to its own branch, and keep the copy this screen holds in step. */
async function vpSave(o, note) {
  const rec = Object.assign({}, o);
  delete rec.vendorCode;                    // this app's own bookkeeping, never stored
  rec.vendorUpdatedAt = new Date().toISOString();
  await ptPut('pt_vendorOrders/' + VP.code + '/' + o.id, rec);
  VP.rows = (VP.rows || []).map(x => (x.id === o.id ? rec : x));
  renderVp();
  if (note) vpSay(o.id, note);
  return '';
}

async function vpFlow(id) {
  const o = (VP.rows || []).find(x => x.id === id); if (!o || flowVpViewOnly(o)) return;
  const next = VP_FLOW[o.status || 'Placed'];
  if (!next) return;
  try { await vpSave(Object.assign({}, o, { status: next }), `Marked as ${next}.`); }
  catch (e) { vpSay(id, 'Not saved: ' + (e.message || e), true); }
}

/**
 * Record a round against one order, from quantities ALREADY READ off the screen.
 *
 * No DOM in here on purpose. Writing calls vpSave, which re-renders — so a loop that read each order
 * as it went would wipe the boxes the vendor had typed into on the orders it had not reached yet.
 * Reading happens first, all of it; this only writes.
 *
 * The typed map is { lineIndex: quantity }. Returns a message, empty when it went through.
 */
/** The first typed quantity on a cut (pieces) order that is not a whole number, or null. A rounding speck (3.0000001) is a whole number. */
function vpFractionOfPiece(o, typed) {
  if (!o || o.orderType === 'running') return null;
  for (const v of Object.values(typed || {})) { const n = parseFloat(v); if (isFinite(n) && n > 0 && Math.abs(n - Math.round(n)) > 1e-6) return n; }
  return null;
}
async function vpDeliverWith(o, typed, iso) {
  if (!o) return 'That order is no longer here.';
  if (!iso) return 'Put the date you are sending on.';
  // This database keeps dates day-first. Writing the input's YYYY-MM-DD would break every reader.
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const date = m ? `${m[3]}/${m[2]}/${m[1]}` : iso;

  const lines = voLines(o).map(l => Object.assign({}, l));
  /* PIECES ARE WHOLE (test cycle 1 Dec, F11): the box's step="1" was the only guard, so a typed or pasted 2.5 reached the save. Checked before anything
   * is written; running metres keep their decimals. */
  const frac = vpFractionOfPiece(o, typed);
  if (frac != null) return `Pieces must be whole numbers — ${frac} is not. Nothing was saved.`;
  let any = false, capped = 0;
  const now = new Date().toISOString();
  lines.forEach((l, i) => {
    if (l.cancelled) return;                                  // a cancelled line can never take a delivery
    let q = parseFloat(typed && typed[i]) || 0;
    if (q <= 0) return;
    const bal = Math.max(0, vpQty(o, l) - vpDone(l));
    if (bal <= 0) return;
    if (q > bal) { q = bal; capped++; }                       // a round can never exceed what is left
    const d = (Array.isArray(l.deliveries) ? l.deliveries : Object.values(l.deliveries || {})).filter(Boolean);
    l.deliveries = d.concat([{ qty: q, date, by: ME.email, at: now }]);
    // The staff screens read these two; they are rewritten from the array, never added to.
    l.vendorQty = l.deliveries.reduce((s, x) => s + (parseFloat(x.qty) || 0), 0);
    l.dispatchedQty = l.vendorQty;
    any = true;
  });
  if (!any) return 'Put a quantity against at least one line you are sending now.';

  const allDone = lines.every(l => l.cancelled || vpDone(l) >= vpQty(o, l));
  const next = Object.assign({}, o, { lines, status: allDone ? 'Dispatched' : 'Partially Dispatched',
    lastDispatchDate: date, dispatchDate: o.dispatchDate || date });
  try {
    await vpSave(next, '');
    VP.lastNote = `${o.orderNo || o.id}: recorded, dated ${date}.`
      + (capped ? ` ${nf(capped)} line(s) trimmed to the balance left.` : '')
      + (allDone ? ' That completes it.' : '');
    return '';
  } catch (e) { return 'Not saved: ' + (e.message || e); }
}

/**
 * Record every quantity typed anywhere in the table, whichever order each line belongs to.
 *
 * EVERYTHING IS READ FIRST. The first write re-renders the table, and anything not yet read would be
 * gone — so the plan is built from the screen in one pass, and only then written, order by order.
 */
/* ONE SAVE AT A TIME (test cycle 1 Dec, F12): a double-click on "Record what I am sending" ran the save twice on the same stale copy. */
let VP_RECORDING = false;
async function vpRecordAll() {
  if (VP_RECORDING) return;
  VP_RECORDING = true;
  try { return await vpRecordAllRun(); } finally { VP_RECORDING = false; }
}
async function vpRecordAllRun() {
  const say = (t, bad) => { const el = $('vpActMsg');
    if (el) { el.className = bad ? 'err' : 'muted'; el.textContent = t; } };
  const iso = String(($('vpSendDate') || {}).value || '').trim();
  if (!iso) return say('Put the date you are sending on.', true);

  const plan = [];
  (VP.shown || []).forEach(o => {
    if (VP_CAN_DELIVER.indexOf(o.status || 'Placed') < 0 || flowVpViewOnly(o)) return;   // not an order you can send against
    const typed = {};
    let n = 0;
    voLines(o).forEach((l, i) => {
      const el = document.querySelector(`[data-vpsend="${o.id}"][data-i="${i}"]`);
      const q = parseFloat(el && el.value) || 0;
      if (q > 0) { typed[i] = q; n++; }
    });
    /* A COMBINED ROW IS SPLIT BACK ACROSS ITS CUSTOMER ORDERS, oldest first. Five orders for the same
     * cloth are printed together and delivered one order at a time — putting the whole quantity on
     * the first line would leave four orders open and one over-delivered. */
    document.querySelectorAll(`[data-vpsendg="${o.id}"]`).forEach(el => {
      let q = parseFloat(el && el.value) || 0;
      if (!(q > 0)) return;
      const lines = voLines(o);
      String(el.getAttribute('data-ix') || '').split(',').forEach(s => {
        const i = parseInt(s, 10);
        const l = lines[i];
        if (!l || !(q > 0)) return;
        const room = Math.max(0, vpQty(o, l) - vpDone(l) - (typed[i] || 0));
        if (room <= 0) return;
        const take = Math.min(room, q);
        typed[i] = (typed[i] || 0) + take;
        q -= take; n++;
      });
    });
    if (n) plan.push({ o, typed, n });
  });
  if (!plan.length) return say('Put a quantity against at least one line you are sending now.', true);

  say('Recording…');
  const notes = [], bad = [];
  for (const p of plan) {
    /* The order is re-read from VP.rows each time: the write before this one replaced it. */
    const fresh = (VP.rows || []).find(x => x.id === p.o.id) || p.o;
    const err = await vpDeliverWith(fresh, p.typed, iso);
    if (err) bad.push((p.o.orderNo || p.o.id) + ': ' + err); else notes.push(VP.lastNote);
  }
  say(bad.length ? bad.join(' ') : notes.join('  '), bad.length > 0);
}

/** The per-order button, for anywhere it is still drawn: read this order's boxes, then write. */
async function vpDeliver(id) {
  const o = (VP.rows || []).find(x => x.id === id); if (!o || flowVpViewOnly(o)) return;
  const dEl = document.querySelector(`[data-vpdate="${id}"]`);
  const iso = (dEl ? dEl.value : '') || String(($('vpSendDate') || {}).value || '');
  const typed = {};
  voLines(o).forEach((l, i) => {
    const el = document.querySelector(`[data-vpsend="${id}"][data-i="${i}"]`);
    const q = parseFloat(el && el.value) || 0;
    if (q > 0) typed[i] = q;
  });
  const err = await vpDeliverWith(o, typed, iso);
  vpSay(id, err || VP.lastNote || 'Recorded.', !!err);
}

/**
 * The vendor's own delivery dates.
 *
 * THEIR FIRST PROMISE IS KEPT. Without that, a vendor who slips a week every week edits the date each
 * time and is permanently on schedule — the record would show nothing, which is worse than no record
 * at all. vendorDateFirst is written once; every later change is added to the log instead.
 */
async function vpPromise(id, bulkIn, typedIn) {
  const o = (VP.rows || []).find(x => x.id === id); if (!o || flowVpViewOnly(o)) return '';
  const all = document.querySelector(`[data-vpallprom="${id}"]`);
  /* The bulk date now lives in the toolbar, one for the whole screen. A per-order box is still read
   * first for anywhere one is still drawn. */
  const bulk = bulkIn !== undefined ? String(bulkIn || '').trim()
    : (all ? String(all.value || '').trim() : String(($('vpPromDate') || {}).value || '').trim());
  const now = new Date().toISOString();
  const lines = voLines(o).map(l => Object.assign({}, l));
  let changed = 0, bad = 0;
  lines.forEach((l, i) => {
    if (l.cancelled || vpQty(o, l) - vpDone(l) <= 0) return;     // nothing owed, nothing to promise
    /* Read from the plan when there is one — a write re-renders, and a later order's boxes would be
     * gone by the time this reached them. */
    const el = typedIn ? null : document.querySelector(`[data-vpprom="${id}"][data-i="${i}"]`);
    const typed = typedIn ? String(typedIn[i] || '').trim() : (el ? String(el.value || '').trim() : '');
    const want = bulk || typed;
    if (!want) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(want)) { bad++; return; }
    if (want === voProm(l)) return;                              // unchanged is not a promise moved
    const was = voProm(l);
    l.vendorDate = want;
    if (!l.vendorDateFirst) l.vendorDateFirst = want;            // written once, never again
    else l.vendorDateLog = (Array.isArray(l.vendorDateLog) ? l.vendorDateLog : [])
      .concat([{ from: was, to: want, at: now }]);
    l.vendorDateAt = now;
    changed++;
  });
  if (bad) return `${nf(bad)} date(s) could not be read. Pick them from the calendar.`;
  if (!changed) { VP.lastNote = ''; return ''; }
  try {
    await vpSave(Object.assign({}, o, { lines }), '');
    if (all) all.value = '';
    VP.lastNote = `${o.orderNo || o.id}: ${nf(changed)} date(s) saved.`;
    return '';
  } catch (e) { return 'Not saved: ' + (e.message || e); }
}

/**
 * Save every delivery date typed anywhere in the table, across every order shown.
 *
 * Read first, write after — a save re-renders, and the dates on the orders below would be gone
 * before they were read.
 */
async function vpPromiseAll() {
  const say = (t, bad) => { const el = $('vpActMsg');
    if (el) { el.className = bad ? 'err' : 'muted'; el.textContent = t; } };
  const bulk = String(($('vpPromDate') || {}).value || '').trim();
  const plan = [];
  (VP.shown || []).forEach(o => {
    const typed = {};
    let n = 0;
    voLines(o).forEach((l, i) => {
      const el = document.querySelector(`[data-vpprom="${o.id}"][data-i="${i}"]`);
      const v = el ? String(el.value || '').trim() : '';
      if (v) { typed[i] = v; n++; }
    });
    /* One date on a combined row is the date for every customer order on it: they are printed
     * together, so they are finished together. */
    document.querySelectorAll(`[data-vppromg="${o.id}"]`).forEach(el => {
      const v = String(el.value || '').trim();
      if (!v) return;
      String(el.getAttribute('data-ix') || '').split(',').forEach(s => {
        const i = parseInt(s, 10);
        if (i >= 0) { typed[i] = v; n++; }
      });
    });
    if (n || bulk) plan.push({ o, typed });
  });
  if (!plan.length) return say('Pick a date first — one for everything, or one on a line.', true);

  say('Saving…');
  const notes = [], bad = [];
  for (const p of plan) {
    const err = await vpPromise(p.o.id, bulk, p.typed);
    if (err) bad.push((p.o.orderNo || p.o.id) + ': ' + err);
    else if (VP.lastNote) notes.push(VP.lastNote);
  }
  if (!bad.length && !notes.length) return say('Nothing to save — those are already your dates.');
  say(bad.length ? bad.join(' ')
    : notes.join('  ') + '  The buyer plans on these now, so tell us here if one moves.', bad.length > 0);
}

$('vpBody').addEventListener('click', e => {
  const va = e.target.closest('[data-vsadd]'); if (va) return vpVsAdd(va.getAttribute('data-vsadd'), va.getAttribute('data-i'));
  const vd = e.target.closest('[data-vsdel]'); if (vd) { e.preventDefault(); return vpVsDel(vd.getAttribute('data-vsdel'), vd.getAttribute('data-k')); }
  const vl = e.target.closest('[data-vsdl]'); if (vl) return vpVsDownload(vl.getAttribute('data-vsdl'));
  const f = e.target.closest('[data-vpflow]'); if (f) return vpFlow(f.getAttribute('data-vpflow'));
  const d = e.target.closest('[data-vpdeliver]'); if (d) return vpDeliver(d.getAttribute('data-vpdeliver'));
  const p = e.target.closest('[data-vpsaveprom]'); if (p) return vpPromise(p.getAttribute('data-vpsaveprom'));
});
if ($('vpKpis') && typeof $('vpKpis').addEventListener === 'function') $('vpKpis').addEventListener('click', e => {
  const h = e.target && e.target.closest && e.target.closest('[data-vphist]');
  if (h) { e.preventDefault(); VP.shopHist = !VP.shopHist; VP.dueOnly = ''; renderVp(); return; }
  if (e.target && e.target.closest && e.target.closest('#vpVsAll')) { e.preventDefault(); return vpVsAddAll(); }
  const xl = e.target && e.target.closest && e.target.closest('[data-vpduexl]');
  if (xl) { e.preventDefault(); return vpDueExcel(xl.dataset.vpduexl); }
  const b = e.target && e.target.closest && e.target.closest('[data-vpdue]'); if (!b) return;
  e.preventDefault(); VP.dueOnly = VP.dueOnly === b.dataset.vpdue ? '' : b.dataset.vpdue; renderVp();
});
['vpView', 'vpStatus', 'vpType', 'vpAt', 'vpSub', 'vpCol', 'vpSz', 'vpPri'].forEach(id => {
  const el = $(id); if (el) el.onchange = renderVp;
});
$('vpQ').oninput = renderVp;
$('vpRecordAll').onclick = vpRecordAll;
$('vpSaveProm').onclick = vpPromiseAll;
/* Today, because that is the day a vendor is almost always recording. */
if ($('vpSendDate') && !$('vpSendDate').value) $('vpSendDate').value = dToday();
$('vpClear').onclick = () => {
  ['vpStatus', 'vpType', 'vpAt', 'vpSub', 'vpCol', 'vpSz', 'vpPri', 'vpQ', 'vpFrom', 'vpTo'].forEach(id => {
    const el = $(id); if (el) el.value = '';
  });
  renderVp();
};
/* A pressed box belongs to the tab it was pressed on (12 Dec): changing tab shows every line again, so no list is
 * narrowed by a box that is not on screen. */
const vpShowTab = tab => { VP.tab = tab; VP.dueOnly = ''; renderVp(); };
$('vpTabBulk').onclick = () => vpShowTab('bulk');
$('vpTabShop').onclick = () => vpShowTab('shop');
$('vpTabDone').onclick = () => vpShowTab('done');
if ($('vpTabVs')) $('vpTabVs').onclick = () => vpShowTab('vsent');
['vpFrom', 'vpTo'].forEach(id => { if ($(id)) $(id).onchange = renderVp; });
$('vpTabHist').onclick = () => vpShowTab('hist');
$('vpTabRfd').onclick = () => vpShowTab('rfd');
$('vpGo').onclick = async () => { VP.rows = null; if (typeof PCL !== 'undefined') PCL.code = null; vprRefresh(); await ensureVp(); };
// Only an account that signs in with a PIN has one to change.
$('vpPinBtn').onclick = pinOpenChange;
/**
 * The rows a download carries: what is on the screen, in the order the screen puts it.
 *
 * ONE THING PER COLUMN. SKU, article, colour and size shared a cell before, which is fine to read and
 * useless to sort, filter or total by — the whole reason for opening it in Excel. Priority was not
 * there at all, so the one thing the file could not tell you was the order to work in.
 *
 * Grouped colour by colour inside each order, exactly as the screen groups them, so the file and the
 * screen can be read side by side.
 */
function vpExportRows(rows, f) {
  const out = [['Order', 'Type', 'Raised', 'Status', 'Priority', 'SKU / fabric', 'Article', 'Colour',
    'Size', 'Line', 'Ordered', 'Unit', 'Sent so far', 'Balance', 'Wanted by', 'Your date', 'Rounds', 'Vendor sent', 'Vendor sent batches']];
  const on = !!(f && vpLineOn(f));
  rows.forEach(o => {
    const run = o.orderType === 'running';
    const keep = voLines(o).map((l, i) => ({ l, i })).filter(({ l }) => (!on || voLineMatches(l, f)) && vpPartOk(o, l) && vpQOk(o, l, f));
    vpGroups(keep).forEach(g => g.items.forEach(({ l }) => {
      const ord = vpQty(o, l), done = vpDone(l);
      const dels = (Array.isArray(l.deliveries) ? l.deliveries : Object.values(l.deliveries || {})).filter(Boolean);
      out.push([o.orderNo || o.id, run ? 'running' : 'cut', o.orderDate, o.status,
        l.priority || '',
        run ? (l.sku ? l.sku + ' · ' : '') + (l.fabricType || '') : (l.sku || ''),
        run ? (l.printDirection || '') : (l.articleSubtype || l.articleType || ''),
        l.color || '',
        run ? '' : (l.size || ''),
        l.cancelled ? 'cancelled' : 'active', ord, run ? 'm' : 'pcs',
        done, l.cancelled ? 0 : Math.max(0, ord - done),
        voWant(l), voProm(l),
        dels.map(x => x.date + ':' + x.qty).join(' | '),
        vpVsSum(vpVsOf(o, l)), vpVsOf(o, l).filter(b => !b.removed).map(b => vpVsWhen(b.at, true) + ' = ' + b.qty).join(' | ')]);
    }));
  });
  return out;
}

$('vpExport').onclick = () => {
  /* WHAT IS ON SCREEN, filters and all — downloading the whole book while looking at one colour is
   * the surest way to end up working from the wrong list. */
  /* The history is a different list with different columns, so the file follows the tab rather than
   * handing somebody their orders when they are looking at what they sent. */
  if (VP.tab === 'hist') {
    const hist = VP.hist || vpHistRows();
    if (!hist.length) return;
    const out = [['Date', 'Order', 'SKU / fabric', 'What', 'Sent', 'Unit', 'Accepted', 'Short', 'Status', 'Note']];
    hist.forEach(r => out.push([r.date, r.orderNo, r.sku, r.what, r.sent, r.unit,
      r.kept === null ? '' : r.kept, r.short || '',
      r.no ? 'did not arrive' : (r.ok ? (r.short > 0 ? 'short' : 'accepted in full') : 'waiting to be checked'),
      r.note]));
    return ptDownload('what-i-have-sent', out.map(r => r.map(csvCell).join(',')));
  }
  const rows = VP.shown || vpVisible(VP.rows); if (!rows.length) return;
  const out = vpExportRows(rows, vpF());
  if (out.length < 2) return;
  ptDownload('my-vendor-orders', out.map(r => r.map(csvCell).join(',')));
};

/* ---- staff side: giving a printer their login ----
 *
 * A vendor can only be recognised by an email or a cellphone that is written into pt_vendorMap, and
 * the map is also what pt_loginDir turns a phone number into. This is the only thing that connects
 * a person signing in to the orders they are allowed to see.
 */
async function voSyncAccess() {
  if (!ME.admin) return 'Only an admin can give a vendor portal access.';
  const vendors = voAllVendors();
  /* A vendor can be mapped on either a real email OR a cellphone. Neither means there is nothing
   * to identify them by at all, and they are named rather than quietly skipped. */
  const mappable = vendors.filter(v => vmValid(v.email) || vpPhone(v.phone).length >= 10
    || vmValid(((VO.map || {})[v.code] || {}).email));
  if (!mappable.length) return 'No vendor in the vendor master has an email address or a cellphone, so there is nothing to map.';
  const updates = {}, made = [];
  /* Built from every vendor, not from the ones that survived the filter — a vendor with nothing to
   * identify them by is the one who most needs to be named. */
  const unreachable = vendors.filter(v => mappable.indexOf(v) < 0).map(v => v.desc || v.name || v.code);
  mappable.forEach(v => {
    const ph = vpPhone(v.phone);
    const had = (VO.map && VO.map[v.code]) || {};
    /* THE PRINTER'S OWN ADDRESS COMES FIRST. It is the only one a password link can reach, so a
     * real address on the master beats anything already mapped — including the made-up
     * @vendors-tfr.app one the old tool invents, which no mailbox exists for.
     * An already-mapped REAL address is kept: changing it would lock out a printer using it.
     * VND001 is mapped to "sonu@the fabricrush.com"; the space means that address can never sign in,
     * so keeping it would preserve the lockout. */
    const clean = String(v.email || '').trim().toLowerCase();
    const mapped = String(had.email || '').trim().toLowerCase();
    const email = vmReal(clean) ? clean
      : (vmReal(mapped) ? mapped
        : (vmValid(mapped) ? mapped : (ph ? 'p' + ph + '@vendors-tfr.app' : '')));
    if (!email) { unreachable.push(v.desc || v.name || v.code); return; }
    const mended = !!mapped && mapped !== email;
    const placeholder = !vmReal(email);
    /* desc is what a master row calls a vendor; name is the login cache's own field. Reading v.name
     * off a master row is always undefined, so every row written here was named after its code. */
    updates['pt_vendorMap/' + v.code] = { email, phone: ph, name: v.desc || v.name || v.code };
    // The phone directory is the old tool's PIN login. It is kept working while both run.
    if (ph) updates['pt_loginDir/' + ph] = { email, name: v.desc || v.name || v.code, updatedAt: new Date().toISOString() };
    /* The index the database rules read. Without it a vendor's isolation is only this app's good
     * behaviour; with it, the rules can refuse a vendor everything outside their own branch. */
    updates['pt_vendorByEmail/' + vpEmailKey(email)] = { code: v.code, name: v.desc || v.name || v.code, phone: ph };
    made.push({ code: v.code, name: v.desc || v.name || v.code, email, isNew: !had.email, mended, placeholder });
  });
  await ptPatch(updates);
  made.forEach(x => { VO.map[x.code] = { email: x.email, phone: vpPhone(x.email), name: x.name }; });
  renderVo();
  const fresh = made.filter(x => x.isNew), mendedOnes = made.filter(x => x.mended);
  const noMailbox = made.filter(x => x.placeholder);
  $('voMsg').className = 'muted';
  $('voMsg').textContent = `${nf(made.length)} printer(s) mapped. `
    + (fresh.length ? `New: ${fresh.map(x => x.name + ' → ' + x.email).join(', ')}. ` : '')
    + (mendedOnes.length ? `Changed: ${mendedOnes.map(x => x.name + ' → ' + x.email).join(', ')}. ` : '')
    + (noMailbox.length ? `${nf(noMailbox.length)} printer(s) are on an address no mailbox exists for, so a `
      + `password link cannot reach them — put their own email on the master under "Printers": `
      + `${noMailbox.map(x => x.name).join(', ')}. ` : '')
    + (unreachable.length ? `${nf(unreachable.length)} printer(s) have neither an email nor a cellphone and `
      + `could not be mapped at all: ${unreachable.join(', ')}. ` : '')
    + 'A mapping is not a login: each of these emails still needs an account in this app before that '
    + 'vendor can sign in, and they set their own password with "Forgot password?".';
  return '';
}

$('voSync').onclick = async () => {
  if (!ME.admin) { $('voMsg').className = 'err'; $('voMsg').textContent = 'Only an admin can give a vendor portal access.'; return; }
  /* Page registers on: the master is read first, because the vendor orders are drawn with its names and pictures. */
  if (prOn()) await ptNeed(PTG_MASTER, { why: 'vendor-portal', has: 'masters' });
  if (VO.rows === null) await ensureVo();
  await ptNeed(PTG_MASTER, { why: 'vendor-portal', has: 'masters' });
  /* This writes to the vendor list the portal reads, so it says what it will do before doing it —
   * and it must count the same vendors voSyncAccess will map, or it offers 6 and does 9. */
  const n = voAllVendors().filter(v => vpPhone(v.phone).length >= 10).length;
  if (!confirm('Map portal access for ' + n + ' vendor(s) from the cellphone on their master record?\n\n'
    + 'Each vendor will only ever see their own orders. An email already mapped is left alone.')) return;
  $('voMsg').className = 'muted'; $('voMsg').textContent = 'Mapping…';
  try { const err = await voSyncAccess(); if (err) { $('voMsg').className = 'err'; $('voMsg').textContent = err; } }
  catch (e) { $('voMsg').className = 'err'; $('voMsg').textContent = 'Not saved: ' + (e.message || e); }
};


/* ---- RFD: what this printer needs in cloth ----
 *
 * The same sum the office sees, on the printer's own screen, before they ask — so an ask that is
 * going to need somebody's approval says so at the keyboard rather than after two days of silence.
 *
 * Only orders still being worked on. Cloth for an order already sent back is not a requirement, it
 * is a question about last month.
 */
const vpRfdOrders = () => (VP.rows || []).filter(o => o && !flowVpViewOnly(o)
  && ['Received', 'Cancelled'].indexOf(o.status || 'Placed') < 0
  /* Either kind counts. An order that is entirely Tablecloths has no cloth to ask for at all and is
   * still an order whose pieces have to be asked for. */
  && (rfdFabrics(o).length > 0 || rfdPieceLines(o).length > 0))
  /* THE ORDERS THE STORE SENDS COME FIRST, NEWEST FIRST (2026-09-27): the tab opens on the first one, and it used to be
   * the oldest — the new way of working sat at the bottom of the list and "nothing changed" on screen. */
  .sort((a, b) => (rfdTracked(b) - rfdTracked(a)) || (voWhenMs(b) - voWhenMs(a)));

/** Every ask this printer has made, newest first, with where it stands. */
function vpRfdRows() {
  const out = [];
  (VP.rows || []).forEach(o => rfdReqsOf(o).forEach(r => out.push(Object.assign({}, r, {
    _order: o, orderNo: r.orderNo || o.orderNo || o.id,
    /* THE PRINTER'S COPY, which is all they can read — the real decision lives where they cannot
     * write it. Until somebody answers, the stage is the one this end would work out anyway: inside
     * the order is already agreed, beyond it is waiting. */
    stage: (r.shown && r.shown.stage) || (rfdAuto(r, o) ? 'approved' : 'pending'),
    answer: (r.shown && r.shown.note) || '',
    sent: (r.shown && parseFloat(r.shown.sent)) || 0,
  }))));
  return out.sort((a, b) => String(b.raisedAt || '').localeCompare(String(a.raisedAt || '')));
}

/**
 * Every lot that has reached this printer, newest first — read off the copy left for them, which is
 * all a vendor can see.
 */
function vpRfdSends(o) {
  const out = [];
  rfdReqsOf(o).forEach(r => {
    const list = (r.shown && Array.isArray(r.shown.sends)) ? r.shown.sends : [];
    list.forEach((x, i) => out.push({
      qty: parseFloat(x.qty) || 0, date: x.date || '', at: x.at || '', seq: i, reqId: r.id, got: rfdRecvLot(r, x.at),
      unit: rfdUnit(r), what: rfdUnit(r) === 'pcs' ? (r.size || r.sku || 'pieces') : (r.fabric || 'cloth'),
    }));
  });
  /* Newest first, and the position in the list breaks a tie — two lots recorded in the same second
   * are still one after the other, and the later one is the one further down the array. */
  return out.filter(x => x.qty > 0)
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')) || (b.seq - a.seq));
}

/** The order the printer is looking at, defaulting to the first one they can ask against. */
function vpRfdOrder() {
  const list = vpRfdOrders();
  if (!list.length) return null;
  return list.find(o => o.id === VP.rfdOrder) || list[0];
}

function vpRfdRender(matched, nag) {
  const body = $('vpBody');
  const orders = vpRfdOrders();
  const mine = vpRfdRows();
  const waiting = mine.filter(r => r.stage === 'pending');
  const okNotSent = mine.filter(r => r.stage === 'approved');
  /* Counted in each requirement's own unit and said as two figures, never added together — pieces
   * and metres make no sense as one number. */
  const m = rows => [
    rfdRound(rows.filter(r => rfdUnit(r) === 'pcs').reduce((a, r) => a + rfdWant(r), 0)),
    rfdRound(rows.filter(r => rfdUnit(r) === 'm').reduce((a, r) => a + rfdWant(r), 0)),
  ].map((v, i) => v ? nf(v) + (i ? ' m' : ' pcs') : '').filter(Boolean).join(' · ');
  /* HOW MANY ORDERS CANNOT BE STARTED. Counted on what has actually arrived, not on what has been
   * agreed — an approved requirement still sitting in the store prints nothing. */
  const shortOrders = orders.filter(o =>
    rfdFabrics(o).some(x => rfdSentFor(o, x.fabric) < rfdAllowed(o, x.fabric).need)
    || rfdPieceLines(o).some(x => rfdSentPcsFor(o, x.sku) < x.pieces)).length;

  $('vpKpis').innerHTML = `<div class="vpbar">
    <span><b>${esc(VP.name)}</b> <span class="muted">· RFD</span></span>
    <span class="sep"></span>
    <span><b>${nf(orders.length)}</b> order(s)${(n => n ? ` · <b>${nf(n)}</b> sent by the store` : '')(orders.filter(rfdTracked).length)}</span>
    ${(n => n ? `<span class="sep"></span><span class="muted">Lots to confirm</span> <span style="font-weight:700;color:#166534">${nf(n)}</span>` : '')(orders.filter(rfdTracked).reduce((a, x) => a + vpRfdSends(x).filter(l => !l.got && l.at).length, 0))}
    <span class="sep"></span>
    <span class="muted">Waiting for approval</span> <span style="color:#7f6000;font-weight:700">${nf(waiting.length)}${m(waiting) ? ' · ' + m(waiting) : ''}</span>
    <span class="sep"></span>
    <span class="muted">Agreed, not yet with you</span> <span style="font-weight:700">${nf(okNotSent.length)}${m(okNotSent) ? ' · ' + m(okNotSent) : ''}</span>
    <span class="sep"></span>
    <span class="muted">Orders still short</span> <span style="font-weight:700;color:${shortOrders ? 'var(--bad)' : '#166534'}">${nf(shortOrders)}</span>
    <span style="flex:1"></span>
    <span class="muted" style="font-size:11px">your orders only${VP.at ? ' · ' + esc(VP.at) : ''}</span>
  </div>`;

  if (!orders.length) {
    body.innerHTML = nag + '<div class="card" style="padding:34px;text-align:center;color:var(--muted)">'
      + 'Nothing to ask for yet. Cloth and cut pieces are asked for against an order — when one is '
      + 'placed with you, it shows up here.</div>';
    if ($('vpPin')) $('vpPin').onclick = pinOpenChange;
    $('vpMsg').className = 'muted'; $('vpMsg').textContent = '';
    return;
  }

  /* ---- ONE ORDER AT A TIME ----
   *
   * Six orders stacked, 113 rows on the first of them, was a screen nobody could find their way
   * through. A printer works one order at a time and this now asks which one. */
  /* The picker answers with a fallback of its own, and this keeps one anyway: a screen that
   * throws is a screen a printer cannot use, and the order list right here is a perfectly good
   * answer to "which one". */
  const o = vpRfdOrder() || orders[0];
  const pick = orders.map(x => {
    const short = rfdPieceLines(x).some(p => rfdSentPcsFor(x, p.sku) < p.pieces)
      || rfdFabrics(x).some(f => rfdSentFor(x, f.fabric) < rfdAllowed(x, f.fabric).need);
    return `<option value="${esc(x.id)}"${x.id === o.id ? ' selected' : ''}>`
      + `${esc(x.orderNo || x.id)} — ${esc(x.status || 'Placed')}${rfdTracked(x) ? ' · sent by the store' : ''}${short ? ' · short of goods' : ' · all here'}</option>`;
  }).join('');

  const pcsLines = rfdPieceLines(o);
  const fabLines = rfdFabrics(o);
  const need = rfdOrderNeed(o);

  /* THE NEW FLOW, AS THE PRINTER SEES IT (Ravi, 2026-09-27: "vendor ke page par kaise reflect hoga"). An order placed
   * from RFD_TRACK_FROM is sent by the store as it is needed — the printer asks for nothing. Their card says what is
   * coming, what reached them, what is on the way, and lists every lot waiting for their Received; their own count
   * stays. Asking is kept only for MORE than the order needs, below, and goes for approval as before. */
  const tracked = rfdTracked(o);
  let trackHtml = '';
  if (tracked) {
    const led = rfdOrderLedger(o);
    const toConfirm = vpRfdSends(o).filter(x => !x.got && x.at);
    const z = (n, u) => (n ? nf(n) + ' ' + u : '<span class="z">—</span>');
    trackHtml = (toConfirm.length ? `<div class="vr-pop-h" style="margin:4px 0 6px">Lots to confirm — press Received when they reach you</div>
      <div class="xlwrap" style="margin-bottom:12px"><table class="vrs"><thead><tr><th>Sent on</th><th>What</th><th>How much</th><th></th></tr></thead><tbody>${
        toConfirm.map(x => `<tr><td>${esc(x.date || '—')}</td><td><b>${esc(x.what)}</b></td><td style="font-weight:700;color:#166534">${nf(rfdRound(x.qty))} ${esc(x.unit)}</td>`
          + `<td><button type="button" class="jw-btn jw-primary" data-vprfd-recv="${esc(o.id)}|${esc(x.reqId)}|${esc(x.at)}" style="padding:4px 12px;font-size:12.5px">Received</button></td></tr>`).join('')
      }</tbody></table></div>` : '')
      + `<div class="xlwrap"><table class="vrs"><caption style="text-align:left;font-size:12px;color:var(--muted);padding:4px 0 6px;caption-side:top">The store sends this order as it is needed — nothing to ask for. Confirm each lot when it arrives.</caption>
        <thead><tr><th>Size / cloth</th><th>Item</th><th>On order</th><th>Sent to you</th><th>You confirmed</th><th>On the way</th><th>Still to come</th><th title="What you already have for this order — saves by itself">With you</th></tr></thead><tbody>${
        led.map(x => `<tr><td><b>${esc(x.what)}</b></td><td>${esc(x.item)}<span class="sub muted">${x.unit === 'pcs' ? 'cut pieces' : 'metres'}</span></td>`
          + `<td><b>${nf(x.need)}</b></td><td style="color:#166534">${z(x.sent, x.unit)}</td><td>${z(x.recv, x.unit)}</td>`
          + `<td style="color:#7f6000">${z(x.onWay, x.unit)}</td><td style="color:var(--bad);font-weight:700">${z(x.toSend, x.unit)}</td>`
          + `<td><input data-vprfd-stock="${esc(o.id)}|${esc(x.key)}" type="number" min="0" step="${x.unit === 'pcs' ? '1' : '0.1'}" value="${x.withYou || ''}" placeholder="0" title="What you already have for THIS order — the store sends that much less."></td></tr>`).join('')
      }</tbody></table></div>`;
  }

  /* What one press of the button would ask for, worked out before it is offered — a button that
   * says what it will do is a button somebody can trust. */
  const leftPcs = rfdRound(pcsLines.reduce((a, x) => a + rfdPcsAllowed(o, x.sku).left, 0));
  const leftM = rfdRound(fabLines.reduce((a, x) => a + rfdAllowed(o, x.fabric).left, 0));
  const leftTxt = [leftPcs ? nf(leftPcs) + ' pcs' : '', leftM ? nf(leftM) + ' m' : ''].filter(Boolean).join(' · ');

  /* ---- THE RECEIPT ----
   *
   * "jese hi rfd wala banda goods bhej de yaha bhi confirmation aa jay." Every lot the store sends,
   * with its date, at the top where it is read — not only as a figure in a column. */
  const sends = vpRfdSends(o);
  const gotTxt = u => { const t = rfdRound(sends.filter(x => x.unit === u).reduce((a, x) => a + x.qty, 0));
    return t ? nf(t) + ' ' + u : ''; };
  /* UP TOP, BESIDE THE ORDER (Ravi, 2026-09-26: "sent to you ko upar shift krdo"): a green chip that opens the lots. */
  const sentTxt = [gotTxt('pcs'), gotTxt('m')].filter(Boolean).join(' · ');
  const lotsHtml = sends.length ? `<div class="vr-pop-h">Sent to you — ${sentTxt} on ${nf(sends.length)} lot(s)</div>
    <table class="xl"><thead><tr><th>Sent on</th><th>What</th><th class="num">How much</th><th>Received</th></tr></thead><tbody>${
      sends.slice(0, 12).map(x => `<tr><td style="text-align:left">${esc(x.date) || '<span class="muted">no date</span>'}</td>`
        + `<td style="text-align:left">${esc(x.what)}</td>`
        + `<td class="num" style="font-weight:700;color:#166534">${nf(rfdRound(x.qty))} ${esc(x.unit)}</td>`
        /* CONFIRM IT ARRIVED (2026-09-26): once, per lot; the office reads it from here. */
        + `<td style="white-space:nowrap">${x.got
          ? `<span class="pill pill-ok">✓ ${nf(rfdRound(x.got.qty))} ${esc(x.unit)}</span><span class="sub muted">${esc(x.got.date || '')}</span>`
          : (x.at ? `<button class="ghost" data-vprfd-recv="${esc(o.id)}|${esc(x.reqId)}|${esc(x.at)}" style="padding:3px 10px;font-size:12px">Received</button>` : '<span class="muted">—</span>')}</td></tr>`).join('')
    }</tbody></table>
    ${sends.length > 12 ? `<div class="muted" style="font-size:12px;margin-top:6px">…and ${nf(sends.length - 12)} earlier lot(s).</div>` : ''}` : '';

  /* ---- THE SIZES ----
   *
   * FOUR COLUMNS. The three that were a dash on every row are gone: what has been asked for is said
   * under the size when there is something to say, and nowhere when there is not. */
  /* ONE ROW PER SIZE. Thirteen colours of a 60X60 tablecloth are thirteen sums to answer one
   * question, and the answer is the same cloth — the colour is printed on afterwards. */
  const sizes = rfdSizeGroups(o);
  const rowsP = sizes.map(g => {
    const got = g.sent;
    /* WHAT THEIR OWN COUNT COVERS on this order, whether or not it was typed before the ask. A count
     * typed after everything was asked for still means that much of the ask is not needed. */
    const counted = g.own ? Math.min(g.pool, g.pieces) : g.stock;
    const shortOf = rfdRound(Math.max(0, g.pieces - got - counted));
    const elsewhere = g.own ? 0 : rfdRound(Math.max(0, g.pool - g.stock));
    /* ASKED PAST WHAT IS WITH THEM: an ask raised before the count was typed still stands, and the
     * two together can be more than the order needs. Said, so it can be taken back. */
    const overAsked = rfdRound(Math.max(0, g.used + counted - g.pieces));
    const spare = g.own ? rfdRound(Math.max(0, g.pool - g.stock - overAsked)) : 0;
    const said = rfdStockRow(rfdVendorOf(o), g.stockKey, o);
    const onWay = rfdRound(Math.max(0, shortOf - g.left));
    const z = n => n ? nf(n) : '<span class="z">—</span>';
    return '<tr>'
      + `<td><b>${esc(g.size || g.key)}</b>`
      + (g.used ? `<span class="sub" style="color:#7f6000">${nf(g.used)} pcs asked for</span>` : '')
      + (overAsked ? `<span class="sub" style="color:var(--bad)" title="What you asked for and what you said is with you add up to more than this order needs.">${nf(overAsked)} pcs more than the order needs</span>` : '')
      + '</td>'
      + `<td>${esc(g.what)}<span class="sub muted">${g.colours.length ? '<span title="' + esc(g.colours.join(', ')) + '">' + nf(g.colours.length) + ' colour' + (g.colours.length > 1 ? 's' : '') + '</span>' : ''}${g.fabrics.length ? ' · ' + esc(g.fabrics.join(' / ')) : ''}</span></td>`
      + `<td><b>${nf(g.pieces)}</b></td>`
      + `<td style="color:#166534">${z(got)}</td>`
      + `<td style="color:#7f6000">${z(onWay)}</td>`
      + `<td style="color:var(--bad);font-weight:700">${z(g.left)}</td>`
      + '<td>'
      + `<input data-vprfd-stock="${esc(o.id)}|${esc(g.stockKey)}" type="number" min="0" step="1" value="${g.pool || ''}" placeholder="0"`
      + ` title="How many of these you already have for THIS order. It comes off what is left to ask for on this order.">`
      + (elsewhere ? `<span class="sub" style="color:#7f6000">${nf(elsewhere)} counted elsewhere</span>` : '')
      + (spare ? `<span class="sub" style="color:#7f6000">${nf(spare)} more than this order still needs</span>` : '')
      + (said && said.at ? `<span class="sub muted">you said, ${esc(ptIsoDate(said.at) || '')}</span>` : '')
      + '</td>'
      + vpRfdAskCell(o, g.stockKey, 'pcs', g.left) + '</tr>';
  }).join('');

  const rowsF = fabLines.map(x => {
    const cap = rfdAllowed(o, x.fabric);
    const key = rfdFabKey(x.fabric);
    const got = rfdSentFor(o, x.fabric);
    const shortOf = rfdRound(Math.max(0, cap.need - got - cap.stock));
    const pool = rfdStockOf(rfdVendorOf(o), key, o);
    const own = rfdStockOwn(o, key) > 0;
    const elsewhere = own ? 0 : rfdRound(Math.max(0, pool - cap.stock));
    const spare = own ? rfdRound(Math.max(0, pool - cap.stock)) : 0;
    const said = rfdStockRow(rfdVendorOf(o), key, o);
    const onWay = rfdRound(Math.max(0, shortOf - cap.left));
    const z = n => n ? nf(n) : '<span class="z">—</span>';
    return '<tr>'
      + `<td><b>${esc(x.fabric)}</b>${cap.used ? `<span class="sub" style="color:#7f6000">${nf(cap.used)} m asked for</span>` : ''}</td>`
      + '<td>Running cloth<span class="sub muted">metres</span></td>'
      + `<td><b>${nf(cap.need)}</b></td>`
      + `<td style="color:#166534">${z(got)}</td>`
      + `<td style="color:#7f6000">${z(onWay)}</td>`
      + `<td style="color:var(--bad);font-weight:700">${z(cap.left)}</td>`
      + '<td>'
      + `<input data-vprfd-stock="${esc(o.id)}|${esc(key)}" type="number" min="0" step="0.1" value="${pool || ''}" placeholder="0"`
      + ` title="How many metres of this you already have for THIS order. It comes off what is left to ask for on this order.">`
      + (elsewhere ? `<span class="sub" style="color:#7f6000">${nf(elsewhere)} m counted elsewhere</span>` : '')
      + (spare ? `<span class="sub" style="color:#7f6000">${nf(spare)} m more than this order still needs</span>` : '')
      + (said && said.at ? `<span class="sub muted">you said, ${esc(ptIsoDate(said.at) || '')}</span>` : '')
      + '</td>'
      + vpRfdAskCell(o, key, 'm', cap.left) + '</tr>';
  }).join('');

  /* The sheet's header: what, item, on order, sent, on the way, to ask, with you, ask for now. */
  const vrsHead = (what, cap) => `<div class="xlwrap"><table class="vrs"><caption style="text-align:left;font-size:12px;color:var(--muted);padding:4px 0 6px;caption-side:top">${cap} · up to "Still to ask for" is agreed at once, more goes for approval</caption><thead><tr>
    <th>${what}</th><th>Item</th><th>On order</th><th>Sent</th><th>On the way</th><th>Still to ask for</th><th title="What you already have for this order — saves by itself">With you</th><th title="What you need now — press Raise requirement">Ask for now</th></tr></thead><tbody>`;
  const head = (what, unit) => `<table class="xl" style="margin-bottom:10px"><thead><tr>
    <th>${what}</th><th class="num">On this order</th>
    <th class="num" title="What you already have. Type it in — it comes off what is left to ask for, here and on your later orders. Sent against this order is shown underneath.">With you</th>
    <th class="num" title="What is left to ask for, or what has been asked for and is still to arrive.">Still to ask for</th>
    <th class="num" title="Type how much you need now. Up to what is left is agreed at once; anything more goes to Ridhi Home & Living to approve. Press Raise requirement to send.">Ask for now</th>
  </tr></thead><tbody>`;

  const unruled = pcsLines.filter(x => !x.ruled);
  const pcsOpts = sizes.map(g => `<option value="${esc(g.stockKey)}">`
    + `${esc(g.size || g.key)} · ${esc(g.what)}${g.left > 0 ? ' — ' + nf(g.left) + ' left' : ''}</option>`).join('');
  const fabOpts = fabLines.map(x => `<option value="${esc(x.fabric)}">${esc(x.fabric)}</option>`).join('');

  /* What has been asked, and where each one has got to. Only drawn once there is something in it. */
  const asks = rfdReqsOf(o).slice().sort((x, y) => String(y.raisedAt || '').localeCompare(String(x.raisedAt || '')))
    .map(r => {
      const st = (r.shown && r.shown.stage) || (rfdAuto(r, o) ? 'approved' : 'pending');
      const lab = RFD_STAGE[st] || { label: st, pill: 'pill-low' };
      const sent = (r.shown && parseFloat(r.shown.sent)) || 0;
      return `<tr><td style="text-align:left">${esc(rfdUnit(r) === 'pcs' ? (r.size || r.sku) : r.fabric)}</td>`
        + `<td class="num">${esc(rfdQtyTxt(r))}</td>`
        + `<td><span class="pill ${lab.pill}">${esc(lab.label)}</span>`
        + (r.shown && r.shown.note ? `<div class="muted" style="font-size:10.5px">${esc(r.shown.note)}</div>` : '')
        + '</td>'
        + `<td class="num">${sent ? nf(rfdRound(sent)) + ' ' + rfdUnit(r) : '<span class="muted">&mdash;</span>'}</td>`
        + `<td>${!r.shown ? `<button class="ghost" data-vprfd-del="${esc(o.id)}|${esc(r.id)}" style="padding:3px 10px;font-size:12px">Take back</button>` : '<span class="muted">&mdash;</span>'}</td></tr>`;
    }).join('');

  /* THE COMPANY'S CLOTH ON THEIR FLOOR (2026-09-26), on the orders tracked from RFD_TRACK_FROM: what they said they
   * had, plus what they confirmed received, less what they delivered back. Drawn only once there is something in it. */
  /* ONLY WHAT HAS MOVED (Ravi, 2026-09-27, crossing out a table of zeros): nothing sent yet is not a stock to show —
   * the order's own table below already says what is coming. A row appears once cloth has been had, received, is on
   * the way or has come back printed. */
  const store = rfdStoreOf(rfdVendorOf(o), VP.rows).filter(x => x.had || x.recv || x.onWay || x.used || x.inHand);
  const storeHtml = store.length ? `<div class="xlwrap" style="margin-bottom:10px"><table class="vrs"><caption style="text-align:left;font-size:12px;color:var(--muted);padding:4px 0 6px;caption-side:top">Company cloth with you — orders from ${esc(RFD_TRACK_FROM)} · what you had + what you confirmed received − what you delivered back</caption>
    <thead><tr><th>What</th><th>Item</th><th>Orders</th><th>Had</th><th>Received</th><th>On the way</th><th>Delivered back</th><th>With you now</th></tr></thead><tbody>${
      store.map(x => `<tr><td><b>${esc(x.what)}</b></td><td>${esc(x.item || (x.unit === 'm' ? 'Running cloth' : ''))}</td><td>${nf(x.orders)}</td>`
        + `<td>${nf(x.had)}</td><td style="color:#166534">${nf(x.recv)}</td><td style="color:#7f6000">${nf(x.onWay)}</td><td>${nf(x.used)}</td>`
        + `<td style="font-weight:700${x.inHand < 0 ? ';color:var(--bad)' : ''}">${nf(x.inHand)} ${esc(x.unit)}</td></tr>`).join('')
    }</tbody></table></div>` : '';
  /* ONE DROPDOWN AT THE TOP: what was sent, then everything asked for with its stage and Take back. */
  const nAsk = rfdReqsOf(o).length;
  const receipt = (sends.length || asks) ? `<details id="vpRfdSent" class="vr-sent"${VP.rfdSentOpen ? ' open' : ''}><summary>${sends.length ? 'Sent to you — ' + sentTxt : 'Nothing sent yet'}${nAsk ? ' · ' + nf(nAsk) + ' asked' : ''}</summary>
    <div class="vr-sent-pop">${lotsHtml}${asks ? `<div class="vr-pop-h" style="margin-top:${sends.length ? 12 : 0}px">What you have asked for on ${esc(o.orderNo || o.id)} (${nf(nAsk)})</div>
      <table class="xl"><thead><tr><th>What</th><th class="num">Asked</th><th>Stage</th><th class="num">Sent to you</th><th></th></tr></thead><tbody>${asks}</tbody></table>` : ''}</div></details>` : '';
  body.innerHTML = nag
    + `<div class="card" style="padding:12px 14px;margin-top:12px">
      <div class="toolbar" style="margin-bottom:10px">
        <label for="vpRfdPick" class="lb" style="flex:0 0 auto">Change order</label>
        <select id="vpRfdPick" style="flex:0 0 380px">${pick}</select>
        <span class="pill">${esc(o.orderType === 'running' ? 'running — metres' : 'cut — pieces')}</span>
        ${voAckOf(o) ? '' : '<span class="pill pill-low" title="Acknowledge it on your Orders tab, so the store knows you have it">not acknowledged yet</span>'}
        ${receipt}
        <span style="flex:1"></span>
        ${tracked ? '<span class="pill pill-ok" title="Placed from ' + esc(RFD_TRACK_FROM) + ': the store sends what this order needs by itself.">The store sends this order</span>'
          : leftTxt
          ? `<button id="vpRfdAll" class="ghost" title="Raises a requirement for everything this order still needs, in one go. You are asked to confirm first.">Ask for the whole order (${esc(leftTxt)})…</button>`
          : '<span class="muted" style="font-size:12.5px">Everything this order needs has been asked for.</span>'}
      </div>
      ${storeHtml}
      ${tracked ? trackHtml : (rowsP ? vrsHead('Size', 'Cut pieces · pcs') + rowsP + '</tbody></table></div>' : '')}
      ${unruled.length ? `<div class="muted" style="font-size:12px;margin-bottom:8px">${nf(unruled.length)} of these have no printing rule set — ${esc(unruled.map(x => x.what || x.sku).filter((v, i, a) => a.indexOf(v) === i).join(', '))}. They are being treated as cut pieces because the order line is in pieces. Ask the office to set the rule.</div>` : ''}

      ${!tracked && rowsF ? vrsHead('Fabric', 'Running cloth · metres') + rowsF + '</tbody></table></div>' : ''}
      ${need.unknown.length ? `<div class="muted" style="font-size:12px;margin-bottom:8px">${nf(need.unknown.length)} line(s) on this order could not be worked out, so their cloth is not in the figures above. Ask the office.</div>` : ''}

      <details style="margin-top:6px">
        <summary class="muted" style="font-size:12px;cursor:pointer">${tracked ? 'Need MORE than this order? Ask for extra — it goes for approval' : 'Ask for one size or one fabric only'}</summary>
        <div class="muted" style="font-size:11.5px;margin-top:6px">A size is asked for once. It is shared out over that size's colours for you, in proportion to what each still needs.</div>
        <div style="margin-top:8px">
          ${pcsOpts ? `<div class="toolbar" style="margin-bottom:6px">
            <select data-vprfd-sku="${esc(o.id)}" style="flex:0 0 260px">${pcsOpts}</select>
            <input data-vprfd-p="${esc(o.id)}" type="number" min="0" step="1" placeholder="Pieces" style="flex:0 0 120px">
            <input data-vprfd-pn="${esc(o.id)}" placeholder="Why, if it is more than the order covers" style="flex:1 1 200px;min-width:0">
            <button class="ghost" data-vprfd-askp="${esc(o.id)}">Ask</button>
          </div>` : ''}
          ${fabOpts ? `<div class="toolbar">
            <select data-vprfd-fab="${esc(o.id)}" style="flex:0 0 190px">${fabOpts}</select>
            <input data-vprfd-m="${esc(o.id)}" type="number" min="0" step="0.1" placeholder="Metres" style="flex:0 0 130px">
            <input data-vprfd-n="${esc(o.id)}" placeholder="Why, if it is more than the order covers" style="flex:1 1 220px;min-width:0">
            <button class="ghost" data-vprfd-ask="${esc(o.id)}">Ask</button>
          </div>` : ''}
        </div>
      </details>
      ${tracked ? '' : `<div class="vrb-foot"><span id="vpRfdRaiseTxt" style="font-size:14px">${vpRfdRaiseTxt(o)}</span><span style="flex:1"></span>
        <button type="button" id="vpRfdClear" class="ghost">Clear</button>
        <button type="button" id="vpRfdRaise" title="Sends every row where you typed in Ask for now">Raise requirement</button></div>`}
    </div>`
    ;

  if ($('vpPin')) $('vpPin').onclick = pinOpenChange;
  if ($('vpRfdPick')) $('vpRfdPick').onchange = () => { VP.rfdOrder = $('vpRfdPick').value; renderVp(); };
  if ($('vpRfdRaise')) $('vpRfdRaise').onclick = () => vpRfdRaiseOpen(o);
  /* The asks list stays open across a redraw (a Take back redraws the screen) once somebody has opened it. */
  if ($('vpRfdSent')) $('vpRfdSent').addEventListener('toggle', () => { VP.rfdSentOpen = $('vpRfdSent').open; });
  if ($('vpRfdClear')) $('vpRfdClear').onclick = () => { (VP.rfdDraft || {})[o.id] = {}; renderVp(); };
  if ($('vpRfdAll')) $('vpRfdAll').onclick = () => ptOpenDialog({
    title: 'Ask for the whole of ' + (o.orderNo || o.id) + '?',
    subtitle: leftTxt + ' — every size and fabric this order still needs',
    note: 'This raises a requirement for EVERYTHING left on the order, in one go. '
      + 'If you only want to tell us what is already with you, you do not need this — those boxes save by themselves.',
    fields: [],
    saveLabel: 'Yes, ask for all of it',
    onSave: async () => {
      const r = await vpRfdAllRun(o);
      return r.err || '';
    },
  });
  async function vpRfdAllRun(o) {
    const r = await rfdSubmitOrder(o, '');
    if (r.err) { $('vpMsg').className = 'err'; $('vpMsg').textContent = r.err; return r; }
    VP.lastNote = `${nf(r.n)} requirement(s) raised on ${o.orderNo || o.id}`
      + ([r.pcs ? nf(r.pcs) + ' pcs' : '', r.mtr ? nf(r.mtr) + ' m' : ''].filter(Boolean).join(' · ')
        ? ' — ' + [r.pcs ? nf(r.pcs) + ' pcs' : '', r.mtr ? nf(r.mtr) + ' m' : ''].filter(Boolean).join(' · ') : '')
      + '. All of it is within what the order covers, so it is already agreed.';
    renderVp();
    $('vpMsg').className = 'muted'; $('vpMsg').textContent = VP.lastNote;
    return r;
  }
  $('vpMsg').className = 'muted';
  $('vpMsg').textContent = '';
  ptImgFill([], false, ptImgPatch);
}

/* ---- ASK FOR NOW: the boxes hold a draft (not saved) until Raise requirement ---- */
const vpRfdDraftOf = o => ((VP.rfdDraft = VP.rfdDraft || {})[o.id] = (VP.rfdDraft || {})[o.id] || {});
const vpRfdDrafts = o => Object.entries(vpRfdDraftOf(o)).filter(([, q]) => parseFloat(q) > 0).map(([key, qty]) => ({ key, qty }));
function vpRfdRaiseLabel(o) {
  const d = vpRfdDrafts(o);
  return d.length ? `Raise requirement (${nf(d.length)})` : 'Raise requirement';
}
function vpRfdAskCell(o, key, unit, left, asBox) {
  const v = vpRfdDraftOf(o)[key] || '';
  const over = parseFloat(v) > left ? rfdRound(parseFloat(v) - Math.max(0, left)) : 0;
  return (asBox ? '<div class="vrb-box"><span class="lb">Ask for now</span>' : '<td class="num">')
    + `<input data-vprfd-need="${esc(o.id)}|${esc(key)}" type="number" min="0" step="${unit === 'm' ? '0.1' : '1'}" value="${esc(v)}" placeholder="0"${asBox ? ' style="width:88px;text-align:right"' : ''}`
    + ` title="How much you need now. Up to ${nf(Math.max(0, left))} ${unit} is agreed at once; more goes for approval.">`
    + (over ? `<span class="sub" style="color:#7f6000">${nf(over)} over — needs approval</span>` : '')
    + (asBox ? '</div>' : '</td>');
}
/** The raise bar's words: rows, how much, and how much of it goes for approval. */
function vpRfdRaiseTxt(o) {
  const rows = vpRfdRaisePlan(o, vpRfdDrafts(o)).filter(r => !r.err);
  if (!rows.length) return '<span class="muted">Type how much you need in Ask for now, then raise it here.</span>';
  const sum = u => rfdRound(rows.filter(r => r.unit === u).reduce((t, r) => t + r.want, 0));
  const over = u => rfdRound(rows.filter(r => r.unit === u).reduce((t, r) => t + r.over, 0));
  const both = f => [f('pcs') ? nf(f('pcs')) + ' pcs' : '', f('m') ? nf(f('m')) + ' m' : ''].filter(Boolean).join(' · ');
  return `<b>${nf(rows.length)} row${rows.length === 1 ? '' : 's'} to ask</b> <span class="muted">· ${both(sum)}`
    + (both(over) ? ` · <span style="color:#7f6000;font-weight:700">${both(over)} over the order go for approval</span>` : '') + '</span>';
}
function vpRfdRaiseOpen(o) {
  const rows = vpRfdRaisePlan(o, vpRfdDrafts(o));
  if (!rows.length) { $('vpMsg').className = 'err'; $('vpMsg').textContent = 'Type how much you need in "Ask for now" on the rows you want, then press Raise requirement.'; return; }
  const anyOver = rows.some(r => r.over > 0);
  ptOpenDialog({
    title: 'Raise requirement on ' + (o.orderNo || o.id),
    subtitle: `${nf(rows.length)} row(s)`,
    note: 'What fits inside the order is agreed at once. Anything more than the order needs is sent separately and waits for Ridhi Home & Living to approve.',
    html: '<table class="xl"><thead><tr><th>What</th><th class="num">Asked</th><th class="num">Agreed at once</th><th class="num">Needs approval</th></tr></thead><tbody>'
      + rows.map(r => `<tr><td style="text-align:left">${esc(r.label)}${r.err ? '<div class="err" style="font-size:11px">' + esc(r.err) + '</div>' : ''}</td>`
        + `<td class="num">${r.err ? '—' : nf(r.want) + ' ' + r.unit}</td><td class="num" style="color:#166534;font-weight:700">${r.within ? nf(r.within) + ' ' + r.unit : '—'}</td>`
        + `<td class="num" style="color:#7f6000;font-weight:700">${r.over ? nf(r.over) + ' ' + r.unit : '—'}</td></tr>`).join('') + '</tbody></table>'
      + (anyOver ? '<label style="display:block;margin-top:10px">Why do you need more than the order? <b style="color:var(--bad)">*</b><input id="vpRfdWhy" placeholder="e.g. rejects in printing, extra for shrinkage"></label>' : ''),
    saveLabel: 'Raise requirement',
    onSave: async () => {
      const r = await vpRfdRaiseRun(o, vpRfdDrafts(o), ($('vpRfdWhy') || {}).value);
      if (r.err) return r.err;
      VP.rfdDraft[o.id] = {};
      renderVp();
      $('vpMsg').className = 'muted';
      $('vpMsg').textContent = `Raised on ${o.orderNo || o.id}: ${nf(r.agreed)} agreed at once${r.waiting ? ` · ${nf(r.waiting)} waiting for approval` : ''}.`;
      return '';
    },
  });
}
$('vpBody').addEventListener('input', e => {
  const need = e.target.closest && e.target.closest('[data-vprfd-need]');
  if (!need) return;
  const [oid, key] = need.getAttribute('data-vprfd-need').split('|');
  const o = (VP.rows || []).find(x => x && x.id === oid); if (!o) return;
  vpRfdDraftOf(o)[key] = String(need.value).trim();
  if ($('vpRfdRaiseTxt')) $('vpRfdRaiseTxt').innerHTML = vpRfdRaiseTxt(o);
});

/* WHAT IS ALREADY WITH YOU, saved the moment the printer tabs out of the box. A button beside every
 * size would be another thing to forget to press, and forgetting this one means the factory keeps
 * sending cloth they already have. */
$('vpBody').addEventListener('change', async e => {
  const stock = e.target.closest('[data-vprfd-stock]');
  if (!stock) return;
  const [oid, key] = stock.getAttribute('data-vprfd-stock').split('|');
  const o = (VP.rows || []).find(x => x && x.id === oid); if (!o) return;
  const err = await rfdStockSave(o, key, String(stock.value).trim());
  $('vpMsg').className = err ? 'err' : 'muted';
  $('vpMsg').textContent = err || 'Saved — nothing else to press. It comes off what is left to ask for, here and on your other orders. '
    + 'Nothing has been asked for.';
  if (!err) renderVp();
});

$('vpBody').addEventListener('click', async e => {
  const ask = e.target.closest('[data-vprfd-ask]');
  if (ask) {
    const id = ask.getAttribute('data-vprfd-ask');
    const o = (VP.rows || []).find(x => x && x.id === id); if (!o) return;
    const g = k => document.querySelector('[data-vprfd-' + k + '="' + id + '"]');
    const err = await rfdSubmit(o, (g('fab') || {}).value, (g('m') || {}).value, (g('n') || {}).value);
    if (err) { $('vpMsg').className = 'err'; $('vpMsg').textContent = err; return; }
    renderVp();
    const box = document.querySelector('[data-vprfd-m="' + id + '"]'); if (box) box.value = '';
    return;
  }
  const askp = e.target.closest('[data-vprfd-askp]');
  if (askp) {
    const id = askp.getAttribute('data-vprfd-askp');
    const o = (VP.rows || []).find(x => x && x.id === id); if (!o) return;
    const g = k => document.querySelector('[data-vprfd-' + k + '="' + id + '"]');
    const err = await rfdSubmitSize(o, (g('sku') || {}).value, (g('p') || {}).value, (g('pn') || {}).value);
    if (err) { $('vpMsg').className = 'err'; $('vpMsg').textContent = err; return; }
    renderVp();
    const box = document.querySelector('[data-vprfd-p="' + id + '"]'); if (box) box.value = '';
    return;
  }
  const rcv = e.target.closest('[data-vprfd-recv]');
  if (rcv) {
    const [oid, rid, at] = rcv.getAttribute('data-vprfd-recv').split('|');
    const o = (VP.rows || []).find(x => x && x.id === oid); if (!o) return;
    const r = (o.rfdReqs || {})[rid];
    const lot = r && ((r.shown && Array.isArray(r.shown.sends)) ? r.shown.sends : []).find(x => x && x.at === at);
    if (!lot) return;
    const u = rfdUnit(r);
    return ptOpenDialog({
      title: 'Received ' + (u === 'pcs' ? (r.size || r.sku) : r.fabric),
      subtitle: nf(rfdRound(lot.qty)) + ' ' + u + ' sent on ' + (lot.date || '—') + ' against ' + (o.orderNo || o.id),
      note: 'Say what actually arrived. Short of what was sent is fine — the store sees the difference.',
      fields: [{ key: 'qty', label: (u === 'pcs' ? 'Pieces' : 'Metres') + ' that arrived', type: 'number', min: 0, step: u === 'pcs' ? '1' : '0.1', value: rfdRound(lot.qty) },
               { key: 'date', label: 'Date it arrived', type: 'date', value: ptIsoDate(new Date().toISOString()) }],
      saveLabel: 'Confirm',
      onSave: async v => { const err = await rfdRecvSave(o, rid, at, v.qty, v.date); if (!err) renderVp(); return err; },
    });
  }
  const del = e.target.closest('[data-vprfd-del]');
  if (del) {
    const [oid, rid] = del.getAttribute('data-vprfd-del').split('|');
    const o = (VP.rows || []).find(x => x && x.id === oid); if (!o) return;
    if (!confirm('Take this requirement back?')) return;
    const err = await rfdWithdraw(o, rid);
    if (err) { $('vpMsg').className = 'err'; $('vpMsg').textContent = err; return; }
    renderVp();
  }
});

