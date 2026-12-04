/* ---------- the sidebar: collapsible groups + a hamburger ---------- */
/**
 * PRODUCTION IS THE SHOP FLOOR ONLY (Ravi, 14 Oct, design A: "production se related option hi sirf production me
 * dikhne chahiye — PPC, QC and printer"). Four numbered columns: 1 PPC · Planning, 2 Printing, 3 Cutting & stitching,
 * 4 Quality Control. What is not making goes to its own menu: Orders (sales orders, console, customers), Store (fabric,
 * greige, accessories, finished goods, FBA), Setup (the masters). Vendors keeps only the portal a printer signs in to.
 *
 * TEST ONLY, on the same switch as FLOW_ON (a preview link, or localStorage flow = '1'): the page markup is left as the
 * live app has it and the links are moved here, before the groups below are read from it. The links keep their ids, so
 * every badge, right and click handler finds them where it always did.
 */
const NAV_PROD_ONLY = (function navProductionOnly() {
  /* On everywhere since 14 Oct, the live app too (same switch as FLOW_ON); localStorage flow = '0' keeps the old menu. */
  let on = true;
  try { if (localStorage.getItem('flow') === '0') on = false; } catch (e) { /* storage blocked: the new menu */ }
  const side = document.querySelector('.side'), prodWrap = $('grpProd') && $('grpProd').parentNode;
  if (!on || !side || !prodWrap) return false;
  if ($('grpOrders')) return true;
  const SVG = d => '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
    + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  const ICON = {
    tabPalloc: SVG('<path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>'),
    tabVreq: SVG('<path d="M4 4h16v12H8l-4 4z"/><path d="M8 9h8M8 12h5"/>'),
    tabVord: SVG('<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 13h8M9 17h6"/>'),
    tabRfd: SVG('<ellipse cx="7" cy="12" rx="3" ry="8"/><path d="M7 4h11a3 8 0 0 1 0 16H7"/>'),
    tabVlog: SVG('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  };
  /* A Vendors link is plain text with its count after it; in a column it gets the icon, name and count line the
   * Production links have, and the count says what it counts. */
  const dress = (id, name, what) => {
    const a = $(id); if (!a || a.querySelector('.nav-t')) return a;
    const badge = a.querySelector('.navbadge');
    a.textContent = '';
    a.insertAdjacentHTML('beforeend', '<span class="nav-ic">' + (ICON[id] || '') + '</span><span class="nav-t"></span>');
    a.querySelector('.nav-t').textContent = name;
    if (badge) {
      if (what) badge.setAttribute('data-what', what);
      const bd = document.createElement('span'); bd.className = 'nav-bd'; bd.appendChild(badge); a.appendChild(bd);
    }
    return a;
  };
  const col = (head, ids) => {
    const c = document.createElement('div'); c.className = 'mg-col';
    const h = document.createElement('div'); h.className = 'mg-h'; h.textContent = head; c.appendChild(h);
    ids.forEach(id => { const a = $(id); if (a) c.appendChild(a); });
    return c;
  };
  /* A new heading with its own section; the section's id is what NAV_GROUPS looks it up by ('sec' + Key). */
  const group = (key, label, tabs, kids, mega) => {
    const w = document.createElement('div'); w.className = 'navwrap';
    const b = document.createElement('button');
    b.className = 'navgrp'; b.id = 'grp' + key; b.type = 'button';
    b.dataset.grp = key.toLowerCase(); b.dataset.tabs = tabs;
    b.innerHTML = '<span class="caret">&#9656;</span> ';
    b.appendChild(document.createTextNode(label));
    const s = document.createElement('div'); s.className = 'navsec' + (mega ? ' navmega ' + mega : ''); s.id = 'sec' + key;
    kids.forEach(k => k && s.appendChild(k));
    w.appendChild(b); w.appendChild(s);
    return w;
  };
  dress('tabPalloc', 'Printer Allocation');
  dress('tabVreq', 'Vendor Order Requests', 'to approve');
  dress('tabVord', 'Vendor Orders');
  dress('tabRfd', 'RFD Requirements', 'asked');
  dress('tabVlog', 'History · printed in');

  const orders = group('Orders', 'Orders', 'so,ord,cx', [$('tabSo'), $('tabOrd'), $('tabCx')]);
  const store = group('Store', 'Store', 'fab,gdesk,pled,acc,fgi,fba',
    [col('Materials', ['tabFab', 'tabGdesk', 'tabPled', 'tabAcc']), col('Finished & dispatch', ['tabFgi', 'tabFba'])], 'mg-2');
  /* PO SETTINGS IN SETUP (Ravi, 15 Oct: "haan PO settings setup me laga do"). Its old button sat in the Fabric tab, hidden
   * since the store went by hand. Not a tab of its own: it opens the same dialog (greige-po.js gpoSettingsOpen). Admins only,
   * as before. */
  const poSet = document.createElement('a');
  poSet.id = 'tabPoSet'; poSet.className = 'nav'; poSet.href = '#poset';
  poSet.title = 'Company name, address, GSTIN and default terms printed on every PO';
  poSet.innerHTML = '<span class="nav-ic">' + SVG('<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6"/><circle cx="12" cy="14" r="2.5"/><path d="M12 10.5v1M12 16.5v1M8.5 14h1M14.5 14h1"/>')
    + '</span><span class="nav-t">PO settings</span>';
  poSet.onclick = async e => {
    e.preventDefault();
    if (!ME || !ME.admin) { ptOpenDialog({ title: 'PO settings', note: 'Only an admin can change what every PO says about the company.' }); return; }
    if (typeof ensureGpo === 'function') await ensureGpo();
    gpoSettingsOpen();
  };
  const setup = group('Setup', 'Setup', 'pmdb,mst', [$('tabPmdb'), $('tabMst'), poSet]);

  /* The columns are built while the links are still in the page — a link cleared out first can no longer be found. */
  /* THE OLD PRINTING SCREENS ARE OFF THE MENU (Ravi, 15 Oct: "jo hame PPC me chahiye wo hi tab rakho, baki ke delete kardo,
   * printer allocation rakhna h"). PPC raises the printer order, the RFD goes on its challan and the printed cloth comes
   * back on it, so Vendor Order Requests, Vendor Orders, RFD Requirements and History · printed in have no work left.
   * Their links stay in the page, hidden, so code that badges or opens them still finds them; the data is untouched
   * (backup: Backups/rtdb-full-2026-10-15.json). Printer Allocation moves into the Printing column. */
  const off = document.createElement('div'); off.hidden = true; off.className = 'nav-off';
  ['tabVreq', 'tabVord', 'tabRfd', 'tabVlog', 'tabPbase'].forEach(id => { const x = $(id); if (x) off.appendChild(x); });   /* Job Work Register is the Job Work tab of the Store Desk now (Ravi, 29 Nov); its link stays in the page, hidden, so showTab('pbase') and the rights keep working */
  /* THE PRINTER'S VIEW, FOR AN ADMIN (Ravi, 15 Oct: "test order place kiya but vendor ko uske portal par show nahi hua").
   * The Vendors heading is a printer's own since 14 Oct, so an admin had no way left to the portal's "See the portal as
   * printer". This opens it; syncNavGroups shows it to admins only. */
  const vpAs = document.createElement('a');
  vpAs.id = 'tabVpAs'; vpAs.className = 'nav'; vpAs.href = '#vend'; vpAs.style.display = 'none';
  vpAs.title = 'What a printer sees on its portal — pick the printer at the top (test orders show here too)';
  vpAs.innerHTML = '<span class="nav-ic">' + SVG('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>') + '</span><span class="nav-t">Printer\'s portal (view)</span>';
  vpAs.onclick = e => { e.preventDefault(); showTab('vend'); };
  const cols = [col('1 · PPC · Planning', ['tabFlow']),
    col('2 · Printing', ['tabPalloc']),
    col('3 · Cutting & stitching', ['tabPcut', 'tabPpress']),
    col('4 · Quality Control', ['tabQc'])];
  const sec = $('secProd');
  sec.textContent = '';
  cols.forEach(c => sec.appendChild(c));
  cols[1].appendChild(vpAs);
  sec.appendChild(off);
  $('grpProd').dataset.tabs = 'flow,flppc,fldem,flacc,flchl,flcut,flraw,flwip,palloc,pcut,pbase,ppress,qc,vpview';

  const vend = $('grpVendors');
  if (vend) { vend.dataset.tabs = 'vend'; vend.lastChild.textContent = ' Vendors'; }

  side.insertBefore(orders, prodWrap);
  side.insertBefore(store, prodWrap.nextSibling);
  const people = $('grpPeople') && $('grpPeople').parentNode;
  if (people) side.insertBefore(setup, people.nextSibling);
  return true;
})();
/* NO VENDORS HEADING FOR STAFF (Ravi, 14 Oct: "vendor bucket remove karo yadi koi action hi nahi h usme"). All it holds is the
 * portal a printer signs in to; the printers' own work is under Production → Printing. A printer's sign-in still gets it —
 * vendorOnlyTabs sets this — and nothing else. */
let NAV_IS_VENDOR = false;
const NAV_GROUPS =[...document.querySelectorAll('.navgrp')].map(head => ({
  key: head.dataset.grp,
  head,
  sec: $('sec' + head.dataset.grp.charAt(0).toUpperCase() + head.dataset.grp.slice(1)),
  tabs: (head.dataset.tabs || '').split(',').filter(Boolean),
}));
function setGroupOpen(g, open) {
  g.head.classList.toggle('open', open);
  g.head.setAttribute('aria-expanded', String(open));
  g.sec.classList.toggle('open', open);
  /* The mega menu hangs from the bar, not from its heading: the bar can wrap to two rows. */
  if (open && g.sec.classList.contains('navmega') && g.head.getBoundingClientRect)
    g.sec.style.top = Math.round(g.head.getBoundingClientRect().bottom + 7) + 'px';
}
/* A MENU IS NOT A SHAPE TO REMEMBER. A sidebar's open group was worth keeping between visits; a
 * dropdown that opened by itself on load would be a panel over the work nobody asked for. */
function saveGroups() { /* nothing to remember: menus open on a click and close on the next one */ }
/* ONE GROUP OPEN AT A TIME (Ravi, 2026-09-22: "grid bahut lamba h — kam se kam show ho"). Opening a
 * heading folds the others; the group of the screen you are on opens by itself. */
NAV_GROUPS.forEach(g => g.head.onclick = () => {
  const opening = !g.head.classList.contains('open');
  NAV_GROUPS.forEach(x => setGroupOpen(x, x === g ? opening : false));
  saveGroups();
});
/**
 * Say which menu the screen you are on belongs to — and close every menu.
 *
 * On a sidebar this opened the group so its items stayed visible. A menu bar is the other way
 * round: the panel is in front of the work, so it goes as soon as a screen is picked, and the
 * heading is marked instead.
 */
/**
 * The row under the menu, kept only while something is actually in it.
 *
 * A flex row with nothing visible inside is still a margin, and on thirty screens that was thirty
 * empty gaps. Whoever puts something up there — a screen's own line, its own button — gets the row
 * back by having put something in it.
 */
function topbarSync() {
  const bar = document.querySelector('.topbar');
  if (!bar) return;
  const alive = [...bar.children].some(el => el.id !== 'pageTitle' && el.id !== 'hambBtn'
    && !el.classList.contains('hide') && (el.textContent.trim() || el.querySelector('button:not(.hide)')));
  bar.classList.toggle('hide', !alive);
}

/** The address after "#", split at "?": "ord?q=AMZ-1" → { tab: 'ord', query: 'q=AMZ-1' }. */
function navHashParts() {
  const h = String((typeof location !== 'undefined' && location.hash) || '').replace(/^#\/?/, '').trim();
  const at = h.indexOf('?');
  return at < 0 ? { tab: h, query: '' } : { tab: h.slice(0, at), query: h.slice(at + 1) };
}
/** The screen named in the address ("#fab", or "#ord?q=…" from a report link), or '' — only a screen this app has. */
function navHashTab() {
  const h = navHashParts().tab;
  return /^[a-z]+$/.test(h) && (typeof TAB_NAV_IDS === 'undefined' || TAB_NAV_IDS.indexOf(h) >= 0 || h === 'shopprod') ? h : '';
}
/* AN ORDER FROM A LINK (Ravi, 17 Nov: the report mail's PDFs "actionable"): "#ord?q=AMZ-01092026-01" opens the Order
 * Console searched to that order, as a click on the red order strip does. Only order-number characters are taken. */
/** The order a link asks for, or ''. */
function navHashOrder() {
  const p = navHashParts();
  if (p.tab !== 'ord' || !p.query) return '';
  let no = '';
  try { no = new URLSearchParams(p.query).get('q') || ''; } catch (e) { return ''; }
  no = no.trim();
  return /^[A-Za-z0-9#][A-Za-z0-9#_\-]{0,59}$/.test(no) ? no : '';
}
/* A PRINTER FROM A LINK (Ravi, 18 Nov: "Designs pending" in the printer delay mail): "#vend?printer=VND004&late=1" opens the
 * printer's portal as that printer — view only, for those who may look as a printer — with "Show late only" on. */
/** { code, late } a link asks for, or null. Only vendor-code characters are taken. */
function navHashPrinter() {
  const p = navHashParts();
  if (p.tab !== 'vend' || !p.query) return null;
  let q;
  try { q = new URLSearchParams(p.query); } catch (e) { return null; }
  const code = String(q.get('printer') || '').trim();
  return /^[A-Za-z0-9_-]{1,20}$/.test(code) ? { code, late: q.get('late') === '1' } : null;
}
/* Every screen key with a menu link — the same list showTab keys its table on. */
const TAB_NAV_IDS = ["repl","article","target","follow","top","india","shopify","prod","pack","att","pmdb","mst","pbase","pcut","ppress","qc","ord","so","vord","vreq","rfd","vend","vlog","cx","palloc","fgi","fba","fab","acc","rep","pa","ka","hr","shop","adj","flow","gdesk","pled","dash","access"];

/* A Ctrl/Cmd/Shift click opens the link in a new tab or window; it must not ALSO switch this one. The
 * item's own click handler is on the link, so it is stopped here, on the way down. */
document.querySelector('.side') && document.querySelector('.side').addEventListener('click', e => {
  const a = e.target.closest && e.target.closest('a.nav');
  if (a && (e.ctrlKey || e.metaKey || e.shiftKey || e.button > 0)) e.stopPropagation();
}, true);
/* The address changed by hand, or by Back: follow it, once. NAV_FROM_HISTORY tells showTab not to add a step of its own. */
let NAV_FROM_HISTORY = false;
window.addEventListener('hashchange', () => {
  const t = navHashTab(), no = navHashOrder(), printer = navHashPrinter();
  if (!(ME && ME.tabs && ME.tabs.length)) return;
  if (no) { ordOpenOrder(no); return; }
  if (printer && typeof flowVpLinkPrepare === 'function') { flowVpLinkPrepare(printer); showTab('vend'); return; }
  if (t && t !== TAB_NOW) { NAV_FROM_HISTORY = true; try { showTab(t); } finally { NAV_FROM_HISTORY = false; } }
});

/* ---- BACK GOES TO WHERE YOU WERE (Ravi, 14 Oct: "back karta hu to app se bahar aa jata hu — back karne par me last
 * action jo kar raha tha waha jana chahiye; ye common h"). Two halves:
 *   1. a screen picked from the menu is a step of its own (showTab pushes it), so Back returns to the screen before;
 *   2. an open window — an order, the Production bucket, Returns, any form — adds one step while it is open, so Back
 *      closes the window first, exactly as its ✕ / Cancel would, and leaves you on the screen under it.
 * A window closed any other way takes its step back off, so Back never "does nothing" once. ---- */
const NAV_POPS = () => [...document.querySelectorAll('#ptDlg, .modal, .ptmodal, [id$="Modal"]')];
const navPopOpen = el => !!el && !el.classList.contains('hide') && el.offsetWidth > 0;
/** The window on top: the shared dialog first (it opens over the others), else the last one open. */
function navTopPop() {
  const open = NAV_POPS().filter(navPopOpen);
  return open.find(el => el.id === 'ptDlg') || open[open.length - 1] || null;
}
/** Close a window the way its own button would. */
function navClosePop(el) {
  if (!el) return;
  if (el.id === 'ptDlg' && typeof ptDlgCancel === 'function') { ptDlgCancel(); return; }
  const btn = [...el.querySelectorAll('button')].find(b => /(Cancel|Close|X)$/.test(b.id || '') || b.classList.contains('close')
    || /^(✕|×|x|close|cancel)$/i.test(String(b.textContent || '').trim()));
  if (btn) btn.click(); else el.classList.add('hide');
}
let NAV_POP_SKIP = 0, NAV_POP_Q = false;
/** Keep exactly one extra step while a window is open, and none when none is. */
function navPopSync() {
  NAV_POP_Q = false;
  const open = !!navTopPop(), marked = !!(history.state && history.state.appPop);
  if (open && !marked) { try { history.pushState({ appPop: 1 }, '', location.href); } catch (e) { /* Back just leaves, as before */ } }
  else if (!open && marked) { NAV_POP_SKIP++; try { history.back(); } catch (e) { NAV_POP_SKIP--; } }
}
const navPopSoon = () => { if (!NAV_POP_Q) { NAV_POP_Q = true; setTimeout(navPopSync, 0); } };
window.addEventListener('popstate', () => {
  if (NAV_POP_SKIP > 0) { NAV_POP_SKIP--; return; }   // our own step being taken back off
  const top = navTopPop();
  if (top) { navClosePop(top); navPopSoon(); }        // Back with a window open: close it, stay on the screen
});
try {
  new MutationObserver(navPopSoon).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
} catch (e) { /* no observer: Back behaves as it always did */ }

function navOpenFor(tab) {
  const g = NAV_GROUPS.find(x => x.tabs.includes(tab));
  NAV_GROUPS.forEach(x => {
    setGroupOpen(x, false);
    x.head.classList.toggle('here', !!g && x === g);
  });
}
/* A menu closes when something is picked from it, when the page is clicked, and on Escape. */
NAV_GROUPS.forEach(g => g.sec.addEventListener('click', e => {
  if (e.target.closest('.nav')) NAV_GROUPS.forEach(x => setGroupOpen(x, false));
}));
document.addEventListener('click', e => {
  if (e.target.closest('.navgrp') || e.target.closest('.navsec')) return;
  NAV_GROUPS.forEach(x => setGroupOpen(x, false));
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') NAV_GROUPS.forEach(x => setGroupOpen(x, false));
});
NAV_GROUPS.forEach(g => setGroupOpen(g, false));
/** Drop a heading whose whole section this account cannot reach. */
function syncNavGroups() {
  const may = t => !ME.tabs || !ME.tabs.length || ME.tabs.includes(t);
  NAV_GROUPS.forEach(g => {
    const dead = !g.tabs.some(may) || (g.key === 'vendors' && NAV_PROD_ONLY && !NAV_IS_VENDOR && (ME.tabs || []).some(t => t !== 'vend'));
    g.head.classList.toggle('hide', dead);
    g.sec.classList.toggle('hide', dead);
  });
  if ($('tabVpAs')) $('tabVpAs').style.display = ME && (ME.admin || ME.vpView || ME.vpRecv) && !NAV_IS_VENDOR ? '' : 'none';   // the printer's view: admins, the 'vpview' box, and Printed fabric in (receives there)
}

/* The hamburger hides the sidebar outright on a wide screen and slides it over the page on a narrow
 * one — same button, and the CSS decides which. Only the wide-screen choice is worth remembering. */
const NARROW = () => window.matchMedia('(max-width:900px)').matches;
function setNavOpen(open, remember) {
  $('appView').classList.toggle('navshut', !open);
  $('hambBtn').setAttribute('aria-expanded', String(open));
  if (remember !== false && !NARROW()) {
    try { localStorage.setItem('replNavShut', open ? '0' : '1'); } catch (e) {}
  }
}
$('hambBtn').onclick = () => setNavOpen($('appView').classList.contains('navshut'));
$('navClose').onclick = () => setNavOpen(false);
$('navScrim').onclick = () => setNavOpen(false);
(() => {
  /* ALWAYS OPEN (Ravi, 2026-09-25). The menu is the bar across the top and nothing on screen can bring it
   * back once shut, so it is never shut: not by a "closed" remembered from the old sidebar — which is what
   * hid it on a store account's phone — and not by a narrow screen. The stale memory is cleared. */
  try { localStorage.removeItem('replNavShut'); } catch (e) {}
  setNavOpen(true, false);
})();

/**
 * The only section a vendor can actually use.
 *
 * Everything else reads a node the rules refuse them — History reads every printer's orders, Base
 * Data and the rest read the factory's registers — so granting one produces a screen that can only
 * say "permission denied". Their own work, their own orders and their own delivery history are all
 * in the portal, on its three tabs.
 */
const VENDOR_TABS = ['vend'];

/**
 * Take the sections a vendor cannot use off their screen, and move them somewhere that works.
 *
 * Called once the database has confirmed this sign-in really is a printer. It changes what is on
 * screen, never what is stored.
 */
function vendorOnlyTabs() {
  NAV_IS_VENDOR = true;
  const keep = (ME.tabs || []).filter(t => VENDOR_TABS.indexOf(t) >= 0);
  ME.tabs = keep.length ? keep : VENDOR_TABS.slice();
  Object.entries(NAV_MAP).forEach(([t, id]) => {
    const el = $(id);
    if (el) el.style.display = ME.tabs.indexOf(t) >= 0 ? '' : 'none';
  });
  /* If they are already reading a refusal on one of those screens, move them off it. */
  if (TAB_NOW && ME.tabs.indexOf(TAB_NOW) < 0) showTab(ME.tabs[0]);
  syncNavGroups();
}

/**
 * Is this sign-in a vendor? Hides the Vendor Portal until it is known to be one.
 *
 * EXCEPT WHEN SOMEBODY DELIBERATELY GRANTED IT. Being allowed to open the portal and being a vendor
 * are two different things: the first is ticked in Sellora, the second is a row written by "Set up"
 * on the Printers screen. An account with the first and not the second used to lose the tab without
 * a word and get bounced to whatever screen came first — which is how a printer ended up looking at
 * the Replenishment planning board. The portal's own message explains this properly; hiding the tab
 * is what stopped anyone reading it.
 */
async function hideVendTabUnlessVendor() {
  const el = $('tabVend');
  if (!el) return;
  // A cellphone-and-PIN sign-in is a vendor by construction — no read needed.
  if (vpOnPin()) { if (!ME.admin) vendorOnlyTabs(); return; }
  el.style.display = 'none';
  try {
    const own = await ptGet('pt_vendorByEmail/' + vpEmailKey(ME.email));
    const isVendor = !!(own && own.code);
    const rule = vendTabRule(isVendor);
    if (rule !== 'no') el.style.display = '';     // 'ask' lets them in, so the pane can explain itself
    else if (VEND_WAS_ON) showTab(ME.tabs[0]);
    /* AND NOTHING ELSE. A staff screen granted to a printer cannot read what it needs, so it can
     * only ever show them a permission error with their name on it. */
    if (isVendor && !ME.admin) vendorOnlyTabs();
  } catch (e) {
    /* Could not tell. Left hidden: a portal that cannot say whose orders it is showing is worse
     * than a missing tab. */
  }
  syncNavGroups();
}
/* Whether the portal was the tab on screen when the check finished — if it was, and this account is
 * not a vendor, it has to be moved off it rather than left looking at an error. */
let VEND_WAS_ON = false;

/** Uncover the app. Safe to call more than once, and called on every way out of the gating. */
function ungate() { try { document.body.classList.remove('gating'); } catch (e) { /* nothing to do */ } }

$('verifyOut').onclick = () => signOut(auth);
$('verifySend').onclick = async () => {
  const u = auth.currentUser; if (!u) return;
  const msg = $('verifyMsg');
  $('verifySend').disabled = true; msg.className = 'muted'; msg.textContent = 'Sending…';
  try {
    await sendEmailVerification(u);
    msg.textContent = 'Sent to ' + u.email + '. Open the link, then press "I have confirmed it". '
      + 'Look in the spam folder too — it arrives from Firebase, not from us.';
  } catch (e) {
    /* Firebase refuses a flood of these, and "nothing happened" would read as a broken button. */
    msg.className = 'err';
    msg.textContent = /too-many-requests/.test(e.code || '')
      ? 'One has already gone out. Wait a minute, then look again — including in the spam folder.'
      : 'Could not send it: ' + (e.message || e);
  }
  $('verifySend').disabled = false;
};
$('verifyAgain').onclick = async () => {
  const u = auth.currentUser; if (!u) return;
  const msg = $('verifyMsg');
  $('verifyAgain').disabled = true; msg.className = 'muted'; msg.textContent = 'Checking…';
  try {
    /* The flag is on the token this page is holding, and confirming happens in a different tab. A
     * reload is the only thing that brings the new answer back. */
    await u.reload();
    if (auth.currentUser && auth.currentUser.emailVerified) { location.reload(); return; }
    msg.className = 'err';
    msg.textContent = 'Not confirmed yet. Open the link in the email first — then press this again.';
  } catch (e) { msg.className = 'err'; msg.textContent = 'Could not check: ' + (e.message || e); }
  $('verifyAgain').disabled = false;
};

/* ---------- tabs ---------- */
/** Every section, and the sidebar button that opens it. One map, used wherever buttons are shown. */
const NAV_MAP = { repl: 'tabRepl', article: 'tabArticle', ctrend: 'tabCtrend', target: 'tabTarget', follow: 'tabFollow',
  top: 'tabTop', india: 'tabIndia', shopify: 'tabShopify', prod: 'tabProd', pack: 'tabPack',
  pmdb: 'tabPmdb', mst: 'tabMst', pbase: 'tabPbase', pcut: 'tabPcut', ppress: 'tabPpress', qc: 'tabQc',
  ord: 'tabOrd', so: 'tabSo', vord: 'tabVord', vreq: 'tabVreq', rfd: 'tabRfd', vend: 'tabVend', vlog: 'tabVlog', cx: 'tabCx',
  palloc: 'tabPalloc', fgi: 'tabFgi', fba: 'tabFba', fab: 'tabFab', acc: 'tabAcc', rep: 'tabRep', pa: 'tabPa', ka: 'tabKa', att: 'tabAtt', hr: 'tabHr',
  shop: 'tabShop', adj: 'tabAdj', gdesk: 'tabGdesk', pled: 'tabPled', access: 'tabAccess' };

/** What is on screen right now — so a check that finishes late knows whether to move anybody. */
let TAB_NOW = '';

/**
 * The big tables, and the tab each one belongs to — emptied when that tab is left.
 *
 * EVERY TAB IN HERE MUST REDRAW WHEN IT IS OPENED. showTab calls an ensure* or a render* for each of
 * them on the way in; a prod-test rule checks that, because a tab added here without one would open
 * to a blank table and look broken. The Replenishment screen is deliberately absent: it draws once,
 * at sign-in, and has nothing to draw it again.
 */
const TAB_TABLES = {
  ord: ['odTable'], pbase: ['pbTable'], pcut: ['pcTable'], ppress: ['ppTable'], qc: ['qcTable'],
  fgi: ['fgTable'], fba: ['fbaTable'], vlog: ['vlTable'], so: ['soTable'], pmdb: ['pmTable'],
  acc: ['acTable'], vord: ['voTable'], fab: ['fbTable'], palloc: ['palTable'], mst: ['mstTable'], flow: ['flTable'],
};
/** Give the page back the megabyte the screen you just left was holding. */
function tabShed(prev) {
  /* The Store window may be holding the Job Work pane (inventory/store-ops.js): give it back before another screen shows it. */
  if (prev === 'fab' && typeof stJwRelease === 'function') stJwRelease();
  (TAB_TABLES[prev] || []).forEach(id => { const el = $(id); if (el && el.innerHTML) el.innerHTML = ''; });
}

/** Holds the Shopify view of the order book, but not the order book itself. */
const SHOP_ONLY = () => !!(ME.tabs && ME.tabs.includes('shopprod') && !ME.tabs.includes('ord') && !ME.admin);

function showTab(which) {
  // 'shopprod' is not a pane of its own — it is the Order Console, opened at its Shopify views.
  if (which === 'shopprod') which = 'ord';
  /* 'shopret' (the Shopify returns team, 15 Oct) is the Shopify Orders screen in its narrow form (returns-team.js). */
  if (which === 'shopret') which = 'shop';
  /* 'shopbkt' (the Shopify production bucket, 2 Nov) is the same screen in the production team's narrow form (bucket-team.js). */
  if (which === 'shopbkt') which = 'shop';
  /* A production-flow bucket right opens the one flow screen; the guard below lets it in for any bucket held. */
  if (FLOW_TABS.includes(which)) which = 'flow';
  /* JOB WORK LIVES IN THE STORE DESK (Ravi, 29 Nov: "Job Work ko Store Desk me hi move karo"): every way to the Job Work Register - a button, a link, an old address - opens the Store Desk on its Job Work tab. */
  if (which === 'pbase' && typeof stJwRedirect === 'function' && stJwRedirect()) which = 'fab';
  if (ME.tabs && ME.tabs.length && !ME.tabs.includes(which)
      && !(which === 'ord' && ME.tabs.includes('shopprod'))
      && !(which === 'shop' && (ME.tabs.includes('shopret') || ME.tabs.includes('shopbkt')))
      && !(which === 'flow' && FLOW_ON && flowBucketsAllowed().length)
      && !(which === 'gdesk' && FLOW_ON && gdAllowed())) which = FLOW_TABS.includes(ME.tabs[0]) ? 'flow' : ME.tabs[0];
  if (which === 'shopret') which = 'shop';   // the returns team's only screen, when it is the first one they hold
  if (which === 'shopbkt') which = 'shop';   // the production team's only screen, likewise
  if (which === 'shopprod') which = 'ord';
  const panes = { access: 'paneAccess', dash: 'paneDash', repl: 'paneRepl', article: 'paneArticle', ctrend: 'paneCtrend', target: 'paneTarget', follow: 'paneFollow', top: 'paneTop', india: 'paneIndia', shopify: 'paneShopify', prod: 'paneProd', pack: 'panePack', att: 'paneAtt', pmdb: 'panePmdb', mst: 'paneMst', pbase: 'panePbase', pcut: 'panePcut', ppress: 'panePpress', qc: 'paneQc', ord: 'paneOrd', so: 'paneSo', vord: 'paneVord', vreq: 'paneVreq', rfd: 'paneRfd', vend: 'paneVend', vlog: 'paneVlog', cx: 'paneCx', palloc: 'panePalloc', fgi: 'paneFgi', fba: 'paneFba', fab: 'paneFab', acc: 'paneAcc', rep: 'paneRep', pa: 'panePa', ka: 'paneKa', hr: 'paneHr', shop: 'paneShop', adj: 'paneAdj', flow: 'paneFlow', gdesk: 'paneGdesk', pled: 'panePled' };
  const navs = { access: 'tabAccess', dash: 'tabDash', repl: 'tabRepl', article: 'tabArticle', target: 'tabTarget', follow: 'tabFollow', top: 'tabTop', india: 'tabIndia', shopify: 'tabShopify', prod: 'tabProd', pack: 'tabPack', att: 'tabAtt', pmdb: 'tabPmdb', mst: 'tabMst', pbase: 'tabPbase', pcut: 'tabPcut', ppress: 'tabPpress', qc: 'tabQc', ord: 'tabOrd', so: 'tabSo', vord: 'tabVord', vreq: 'tabVreq', rfd: 'tabRfd', vend: 'tabVend', vlog: 'tabVlog', cx: 'tabCx', palloc: 'tabPalloc', fgi: 'tabFgi', fba: 'tabFba', fab: 'tabFab', acc: 'tabAcc', rep: 'tabRep', pa: 'tabPa', ka: 'tabKa', hr: 'tabHr', shop: 'tabShop', adj: 'tabAdj', flow: 'tabFlow', gdesk: 'tabGdesk', pled: 'tabPled' };
  /* Before anything is shown: hand back what the screen being left was holding. */
  if (TAB_NOW && TAB_NOW !== which) tabShed(TAB_NOW);
  Object.entries(panes).forEach(([k, id]) => $(id).classList.toggle('hide', which !== k));
  Object.entries(navs).forEach(([k, id]) => $(id).classList.toggle('on', which === k));
  if (SHOP_ONLY() && which === 'ord') { $('pageTitle').textContent = 'Shopify Orders'; }
  const TITLES = { dash: 'Dashboard', repl: 'Replenishment', article: 'Article Review', target: 'Revenue Target', follow: 'Ongoing Purchase Order', top: 'Top ASIN Status', india: 'India Stock', shopify: 'Shopify Stock', prod: 'In Production', pack: 'Packing List', plan: 'Action Plan',
    att: 'Attendance', pmdb: 'Master Database', mst: 'Masters', pbase: 'Job Work Register', pcut: 'Cutting Data', ppress: 'Press Inventory', qc: 'Quality Control', ord: 'Order Console', so: 'Sales Orders', vord: 'Vendor Orders', vreq: 'Vendor Order Requests', rfd: 'RFD Requirements', vend: 'Vendor Portal', vlog: 'History — what printers have sent', cx: 'Customer Orders', palloc: 'Printer Allocation', fgi: 'Finished Goods', fba: 'FBA Dispatch', fab: 'Store Desk', acc: 'Accessories', rep: 'Reports', pa: 'Production Analysis', ka: 'Karigar Analysis', hr: 'Finance & HR', shop: 'Shopify Orders', adj: 'Adjustments', flow: 'Production flow', gdesk: 'Greige Desk (test)', pled: 'Printer Ledger' };
  $('pageTitle').textContent = TITLES[which] || 'Replenishment';
  /* The line under a title, and the button that starts work, for the screens that have them. */
  const SUBS = { pbase: 'Track job work issued to karigars and manage receipts' };
  if ($('topSub')) { $('topSub').textContent = SUBS[which] || ''; $('topSub').classList.toggle('hide', !SUBS[which]); }
  if ($('bwToggle')) $('bwToggle').classList.toggle('hide', which !== 'pbase');
  VEND_WAS_ON = (which === 'vend');
  const TAB_PREV = TAB_NOW;
  TAB_NOW = which;
  if (typeof monScreen === 'function') monScreen(which);
  /* THE ADDRESS SAYS THE SCREEN, so a link to it — a new tab, a reload — opens here again. Since 14 Oct it is pushed when
   * you move from one screen to another, so Back goes to the screen before instead of out of the app. */
  /* Back returns to the screen before (14 Oct): a screen picked here is a new step — except the first one shown, and one
   * reached by Back/Forward itself, which only say where you are. */
  try {
    if (location.hash !== '#' + which) {
      if (!NAV_FROM_HISTORY && TAB_PREV) history.pushState(null, '', '#' + which);
      else history.replaceState(null, '', '#' + which);
    }
  } catch (e) { /* only the address */ }
  navOpenFor(which);
  /* Nothing left up there on most screens — so there is no row. The ones that put their own line or
   * their own button there keep it. */
  topbarSync();
  /* On a phone: the tab bar lights this screen, and the header carries its name (core/mobile.js). */
  if (typeof mobSync === 'function') mobSync(which);
  try { meeraBridgeEmit('screen', which); } catch (e) { /* Meera (through her bridge) is not on the page yet — the screen still opens */ }
  /* The screen's name where a name belongs when it is not on the page: the browser tab. */
  try { document.title = ($('pageTitle').textContent || '') + ($('pageTitle').textContent ? ' · ' : '') + 'Ridhi Operations'; } catch (e) { /* nothing depends on it */ }
  /* There is no drawer to close any more: the menu is the bar across the top, on every width. */
  if (which === 'dash') ensureDash();
  /* THE REPLENISHMENT SCREENS READ THEIR OWN SNAPSHOT (2026-09-26). Sign-in used to read the full copy and draw the
   * table for them; since it reads only the slim one, a screen that did not ask for its data opened blank — Ravi:
   * "abhi bhi data blank hi show ho rha h". Each one asks here, and draws when it lands. */
  if (which === 'repl') ensureRepl();
  if (which === 'article') ensureReplData().then(renderArticle, renderArticle);
  if (which === 'ctrend') ensureReplData().then(renderCtrend, renderCtrend);
  if (which === 'target') ensureTarget();
  if (which === 'follow') ensureFollow();
  /* Top and Shopify: what they need besides the snapshot is STARTED here, read while the snapshot is — each screen
   * then finds it under way (both reads share a promise) instead of starting it after the snapshot lands. */
  if (which === 'top') loadIndiaStock();
  if (which === 'shopify') { shopifyStart(); ptNeed(PTG_ALL, { why: 'shopify', has: 'mdb' }).catch(() => {}); }
  if (which === 'top') ensureReplData().then(ensureTop, ensureTop);
  if (which === 'india') ensureIndia();
  if (which === 'shopify') ensureReplData().then(ensureShopify, ensureShopify);
  if (which === 'prod') ensureProd();
  if (which === 'pack') ensurePack();
  if (which === 'att') ensureAtt();
  if (which === 'pmdb') ensurePmdb();
  if (which === 'mst') ensureMst();
  if (which === 'pbase') ptOpenFresh('pbase', ensurePbase);
  if (which === 'pcut') ptOpenFresh('pcut', ensurePcut);
  if (which === 'ppress') ptOpenFresh('ppress', ensurePpress);
  if (which === 'qc') ensureQc();
  if (which === 'ord') ptOpenFresh('ord', ensureOrd);
  if (which === 'so') ensureSox();
  if (which === 'vord') ensureVo();
  if (which === 'vreq') ensureVrq();
  if (which === 'rfd') ensureRfd();
  if (which === 'vend') ensureVp();
  if (which === 'vlog') ensureVlog();
  if (which === 'cx') ensureCx();
  if (which === 'palloc') ensurePal();
  /* The register is re-read every time the tab is opened — Refresh used to do this, and two people
   * entering stock on the same afternoon have to be able to see each other's work. Within two minutes of the last
   * read it is drawn at once and read again behind the screen (fgiOpen, finished-goods.js). */
  if (which === 'fgi') fgiOpen('fgi');
  if (which === 'fba') fgiOpen('fba');
  if (which === 'rep') ensureRep();
  if (which === 'pa' || which === 'ka') ensurePa();
  if (which === 'fab') ensureFab();
  if (which === 'acc') ensureAcc();
  if (which === 'hr') ensureHr();
  if (which === 'access') ensureAccess();
  if (which === 'shop') ensureShop();
  if (which === 'adj') ensureAdj();
  /* PPC re-reads the registers when it is opened and they are over ten minutes old (ptOpenFresh), as Job Work does: a line issued
   * from the Job Work Register on another computer shows on PPC without a Refresh (27 Oct). */
  if (which === 'flow') ptOpenFresh('flow', ensureFlow);
  if (which === 'gdesk' && FLOW_ON) GD.open();
  if (which === 'pled') plgOpen();
}
$('tabDash').onclick = () => showTab('dash');
$('tabRepl').onclick = () => showTab('repl');
$('tabArticle').onclick = () => showTab('article');
$('tabCtrend').onclick = () => showTab('ctrend');
$('tabTarget').onclick = () => showTab('target');
$('tabFollow').onclick = () => showTab('follow');
$('tabTop').onclick = () => showTab('top');
$('tabIndia').onclick = () => showTab('india');
$('tabShopify').onclick = () => showTab('shopify');
$('tabProd').onclick = () => showTab('prod');
$('tabPack').onclick = () => showTab('pack');
$('tabAtt').onclick = () => showTab('att');
$('tabPmdb').onclick = () => showTab('pmdb');
$('tabMst').onclick = () => showTab('mst');
$('tabPbase').onclick = () => showTab('pbase');
$('tabPcut').onclick = () => showTab('pcut');
$('tabPpress').onclick = () => showTab('ppress');
$('tabQc').onclick = () => showTab('qc');
$('tabOrd').onclick = () => showTab('ord');
$('tabFlow').onclick = () => showTab('flow');
$('tabGdesk').onclick = e => { e.preventDefault(); showTab('gdesk'); };
$('tabPled').onclick = e => { e.preventDefault(); showTab('pled'); };
$('tabSo').onclick = () => showTab('so');
$('tabVord').onclick = () => showTab('vord');
$('tabVreq').onclick = () => showTab('vreq');
$('tabRfd').onclick = () => showTab('rfd');
$('tabVend').onclick = () => showTab('vend');
$('tabVlog').onclick = () => showTab('vlog');
$('tabCx').onclick = () => showTab('cx');
$('tabPalloc').onclick = () => showTab('palloc');
$('tabFgi').onclick = () => showTab('fgi');
$('tabFba').onclick = () => showTab('fba');
$('tabRep').onclick = () => showTab('rep');
$('tabPa').onclick = () => showTab('pa');
$('tabKa').onclick = () => showTab('ka');
$('tabFab').onclick = () => showTab('fab');
$('tabAcc').onclick = () => showTab('acc');
$('tabHr').onclick = () => showTab('hr');
$('tabAccess').onclick = () => showTab('access');
$('tabShop').onclick = () => showTab('shop');
$('tabAdj').onclick = () => showTab('adj');

