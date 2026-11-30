/* ================= CORE · NAV: the tab list, the sidebar menu and switching screens =================
 * Screens: the sidebar (tab buttons in collapsible groups, the hamburger button, the guide button) and
 * the page title; every screen is opened through showTab.
 * Does: names every tab (TABS, TAB_TITLE, HIDDEN_TABS, TAB_INHERIT); reads the menu groups off the markup
 * (NAV_GROUPS) and opens and closes them; shows and hides the sidebar (setNavOpen); and switches screens
 * (showTab), which also calls each screen's ensure… loader so a screen loads when first opened.
 * Main functions: capId, setGroupOpen, syncNavGroups, setNavOpen, showTab. */

/* ---------- tabs ---------- */
// Every tab by key. Button id = 'tab' + capId(key), pane id = 'pane' + capId(key). The order matters only
// for which tab opens first: the first one the account is allowed.
// 'dash' (20 Nov 2026) is the Dashboard (core/dashboard.js): first, so it is the screen that opens after sign-in.
// 'reimb' (24 Nov 2026): Reimbursement › Overview (reimb/reimb-overview.js), its own menu group and its own right;
// 'rbclaim': Reimbursement › To Claim (reimb/reimb-claim.js), with the same right (TAB_INHERIT).
const TABS = ['dash', 'link', 'new', 'pr', 'sales', 'yoy', 'profit', 'sa', 'plaudit', 'ncheck', 'salert', 'fcast', 'atrack', 'shop', 'adj', 'kw', 'ba', 'age', 'reimb', 'rbclaim', 'health',
  'lrules', 'audit', 'bsr', 'weekly', 'ppcn', 'trends', 'st', 'ngram', 'plc', 'ppch', 'deals', 'tiktok', 'carousel', 'opt', 'img',
  'lerr', 'basket', 'lhist', 'fam', 'aplus', 'ipg', 'create'];
// 'health' → 'Health': a tab key as it appears inside element ids.
const capId = t => t[0].toUpperCase() + t.slice(1);
// The title shown at the top of the page for each tab.
const TAB_TITLE = { dash: 'Dashboard', link: 'By Amazon Link', new: 'New Product', pr: 'Product Research', kw: 'Keywords', ba: 'Analytics',
  age: 'Inventory Age', reimb: 'Reimbursement · Overview', rbclaim: 'Reimbursement · To Claim', health: 'Listing Health', lrules: 'Listing Rules', audit: 'Listing Audit', bsr: 'BSR Audit',
  weekly: 'PPC & Organic (old view)', ppcn: 'Product Performance',
  trends: 'Overview', st: 'Search Term Analysis', ngram: 'N-Gram Analysis', plc: 'Placement', ppch: 'PPC History', deals: 'Deal Calendar', sales: 'Sales Dashboard', yoy: 'Live vs Last Year',
  profit: 'Profit & Margin', sa: 'Sales Analysis', plaudit: 'Parent Listing Review', ncheck: 'Numbers Check', salert: 'Sales Alerts', fcast: 'Forecast', atrack: 'Action Tracker', shop: 'Shopify Orders',
  adj: 'Adjustments', tiktok: 'TikTok Toolkit', carousel: 'Carousel Builder', opt: 'Listing Optimiser',
  img: 'Image Manager', lerr: 'Listing Errors', basket: 'Bought Together', lhist: 'Listing History',
  fam: 'Family & Category Check', aplus: 'A+ Content', ipg: 'IP & Trademark Guard', create: 'Create Listing' };

// Tabs hidden from the sidebar. Everything (panes, JS, backend) stays wired up — take a name out of
// this list and that tab is back, no other change needed.
/* 'weekly' (12 Nov): the old PPC & Organic screen is retired from the menu — Product Performance ('ppcn') replaces
 * it. Its KEY stays: it is the permission everybody holds (perms/{email}.tabs, the Firestore rules on the weekly
 * store, TAB_INHERIT below), and its code still runs so Product Performance's "Old view" link can open it during
 * the change-over. */
const HIDDEN_TABS = ['link', 'kw', 'ba', 'weekly'];
HIDDEN_TABS.forEach(t => $('tab' + capId(t)).classList.add('hide'));

// Tabs nobody is granted on their own: they come with another tab. Product Performance reads exactly
// the documents PPC & Organic reads, and the Firestore rules gate those on `weekly` — so granting the
// new tab by itself would only ever open an empty screen. Kept out of the Access form for that reason.
const TAB_INHERIT = { ppcn: 'weekly', yoy: ['weekly', 'sales'], lhist: 'health', fam: 'health', aplus: 'health', ipg: 'health', create: 'health', ppch: 'st', ngram: 'st', ncheck: 'sales', salert: 'sales', fcast: 'sales', atrack: 'sales', rbclaim: 'reimb' };   // Listing History: with Listing Health (Image Manager, Listing Errors, Listing Rules: listing/listing-history.js); Family & Category Check: with Listing Health (listing/family-check.js); A+ Content: with Listing Health (listing/aplus-audit.js); PPC History and N-Gram Analysis: with Search Term Analysis (ads/ppc-history.js, ads/ngram.js); Numbers Check, Sales Alerts, Forecast and Action Tracker: with the Sales Dashboard (sales/sales-check.js, sales/sales-alerts.js, sales/forecast.js, sales/tasks.js); Reimbursement › To Claim: with Reimbursement › Overview (reimb/reimb-claim.js)

/* ---------- sidebar: collapsible groups + the 3-line menu button ---------- */
// Read straight off the markup, so adding a group is an HTML edit and nothing here changes.
// (That note is about NAV_GROUPS below.) The guide button opens the guide in a new tab, at the screen on view.
$('guideBtn').onclick = () => window.open('/guide/' + (TAB_NOW ? '#' + TAB_NOW : ''), '_blank');

// The menu groups: one entry per .navgrp heading button in the sidebar, with its section of tab buttons.
const NAV_GROUPS = [...document.querySelectorAll('.navgrp')].map(heading => ({
  key: heading.dataset.grp,                          // 'research', 'sales', 'listing', …
  head: heading,                                     // the heading button
  sec: $('sec' + capId(heading.dataset.grp)),        // the section under it, holding the tab buttons
  tabs: heading.dataset.tabs.split(',') }));         // the tab keys inside the group

// Open or close one menu group (the heading and its section together).
function setGroupOpen(g, open) {
  g.head.classList.toggle('open', open);
  g.head.setAttribute('aria-expanded', String(open));
  g.sec.classList.toggle('open', open);
  fitNavPanel(g.sec);
}
/* PANELS LINED UP WITH THEIR BUTTON (21 Nov 2026). The Sales panel opens just under the bar, like Listing's, with its left
 * edge under the Sales button (styles.css #secSales.open uses --nav-left). When that would run past the right edge of the screen
 * it moves left just enough, and never past the left edge. Only the panels named here: every other menu places itself as before.
 * Nothing to do in the phone drawer, where the panel is a plain list. */
const NAV_FIT = ['secSales'];
function fitNavPanel(sec) {
  if (!NAV_FIT.includes(sec.id)) return;
  sec.style.removeProperty('--nav-left');
  if (!sec.classList.contains('open') || window.matchMedia('(max-width:860px)').matches) return;
  const head = document.querySelector('[aria-controls="' + sec.id + '"]'), bar = sec.offsetParent;   // its button; the top bar it hangs from
  if (!head || !bar) return;
  const room = document.documentElement.clientWidth - 16, width = sec.getBoundingClientRect().width;
  const left = Math.max(16, Math.min(head.getBoundingClientRect().left, room - width));                 // screen position wanted
  sec.style.setProperty('--nav-left', Math.round(left - bar.getBoundingClientRect().left - bar.clientLeft) + 'px');
}
// A window made narrower (or wider) while the panel is open: place it again.
window.addEventListener('resize', () => document.querySelectorAll('.navsec.open').forEach(fitNavPanel));
// Empty on purpose: the open groups were once remembered across visits and are not any more. Nothing calls it.
function saveGroups() { /* a menu is not a shape to remember */ }
/* ONE MENU OPEN AT A TIME, and it closes as soon as something is picked, the page is clicked, or
 * Escape is pressed. A panel hangs over the work, so it does not linger. */
// Click a heading: open its group (closing the others), or close it when it was the open one.
NAV_GROUPS.forEach(g => g.head.onclick = e => {
  e.stopPropagation();
  const opening = !g.head.classList.contains('open');
  NAV_GROUPS.forEach(grp => setGroupOpen(grp, grp === g ? opening : false));
});
// Picking a tab inside a group closes every group.
NAV_GROUPS.forEach(g => g.sec.addEventListener('click', e => {
  if (e.target.closest('.nav')) NAV_GROUPS.forEach(grp => setGroupOpen(grp, false));
}));
// So does a click anywhere else on the page …
document.addEventListener('click', e => {
  if (e.target.closest('.navgrp') || e.target.closest('.navsec')) return;
  NAV_GROUPS.forEach(grp => setGroupOpen(grp, false));
});
// … and the Escape key.
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') NAV_GROUPS.forEach(grp => setGroupOpen(grp, false));
});
/* NOTHING IS RESTORED ON LOAD. A sidebar's open groups were worth remembering; a dropdown that
 * opened by itself would be a panel over the work nobody asked for. */
NAV_GROUPS.forEach(g => setGroupOpen(g, false));

// Drop a heading and its section once nothing inside them can be reached. Called with no argument
// for the HIDDEN_TABS pass, and again from applyPerms once the account's tabs are known.
function syncNavGroups(allowed) {
  NAV_GROUPS.forEach(g => {
    const dead = !g.tabs.some(t => !HIDDEN_TABS.includes(t) && (!allowed || allowed(t)));
    g.head.classList.toggle('hide', dead);
    g.sec.classList.toggle('hide', dead);
  });
}
syncNavGroups(null);

// The hamburger hides the sidebar outright on a wide screen and slides it over the page on a narrow
// one — same button, and the CSS decides which. Only the wide-screen choice is worth remembering.
// Is this the narrow (phone) layout, where the sidebar slides over the page?
const NARROW = () => window.matchMedia('(max-width:860px)').matches;
// Show or hide the sidebar. On a wide screen the choice is remembered (localStorage navShut) unless remember is false.
function setNavOpen(open, remember) {
  $('appView').classList.toggle('navshut', !open);
  $('hambBtn').setAttribute('aria-expanded', String(open));
  if (remember !== false && !NARROW()) {
    try { localStorage.setItem('navShut', open ? '0' : '1'); } catch (e) {}
  }
}
// The hamburger toggles the sidebar; the close button and the scrim (the shade over the page on a phone) close it.
$('hambBtn').onclick = () => setNavOpen($('appView').classList.contains('navshut'));
$('navClose').onclick = () => setNavOpen(false);
$('navScrim').onclick = () => setNavOpen(false);
// On load: closed on a phone; on a wide screen, as it was left (open unless navShut was saved as '1').
(() => {
  let shut = null;
  try { shut = localStorage.getItem('navShut'); } catch (e) {}
  setNavOpen(NARROW() ? false : shut !== '1', false);
})();

/* ---------- switching screens ---------- */
const FIRST_TAB = TABS.find(t => !HIDDEN_TABS.includes(t)) || 'new';
showTab(FIRST_TAB);                       // open on the first tab that's actually visible

// Settings is a PANE of its own, not a card wedged above the content — so nothing ever shifts or
// overlaps when it opens.
/* var, not let: showTab runs while the page is still being set up, before a let would exist. */
var TAB_NOW = '';
/* THE ADDRESS KEEPS THE SCREEN (#img). 'off' until the account's tabs are known (core/access.js applyPerms), so the load-time showTab
 * above and the sign-in screen never overwrite a deep link; 'replace' while applyPerms opens the first screen; then 'push' — every
 * screen opened is one Back / Forward step. TAB_OK(t): may this account open t from the address (set by applyPerms). */
var TAB_HASH = 'off';
var TAB_OK = () => false;
const tabFromHash = () => { try { return decodeURIComponent(String(location.hash || '').slice(1)); } catch (e) { return ''; } };
// Back / Forward (or a typed #tab): open that screen when this account may see it.
window.addEventListener('hashchange', () => {
  const t = tabFromHash();
  if (TAB_HASH === 'push' && t !== TAB_NOW && TAB_OK(t)) showTab(t);
});
// Open one tab: mark its button, show its pane and hide every other pane and panel, set the page title,
// mark the menu group it sits in, and call its ensure… loader (each screen's own file) so it fills itself.
// The address points at a place inside the page (#someId that is not a screen, and is on the page): leave the scroll to it.
// A function, not a const: showTab runs once while the page is still being set up (above).
function navAnchorHash() {
  let h = '';
  try { h = decodeURIComponent(String(location.hash || '').slice(1)); } catch (e) { h = ''; }
  return !!h && !TABS.includes(h) && !!document.getElementById(h);
}
function showTab(which) {
  // A new screen opens at the top (22 Nov review: it opened at the old screen's scroll); the same screen drawn again keeps
  // its place, and so does an address pointing inside the page.
  const changed = TAB_NOW !== which;
  TAB_NOW = which;
  if (changed && !navAnchorHash() && typeof window.scrollTo === 'function') window.scrollTo(0, 0);
  // (TAB_HASH is still undefined during the load-time showTab above: only 'replace' / 'push' write the address)
  if ((TAB_HASH === 'replace' || TAB_HASH === 'push') && location.hash !== '#' + which) history[TAB_HASH === 'push' ? 'pushState' : 'replaceState'](null, '', '#' + which);
  // --- buttons and panes ---
  TABS.forEach(t => {
    $('tab' + capId(t)).classList.toggle('on', which === t);
    $('pane' + capId(t)).classList.toggle('hide', which !== t);
  });
  $('settingsCard').classList.add('hide');
  $('accessCard').classList.add('hide');
  $('noAccess').classList.add('hide');
  $('toggleSettings').classList.remove('on');
  if ($('setMenu')) $('setMenu').classList.remove('open');
  $('pageTitle').textContent = TAB_TITLE[which] || '';
  // --- the menu ---
  // Never leave the open tab sitting inside a collapsed group, and on a phone get the drawer out of
  // the way now that a choice has been made.
  /* The menu that holds this screen is MARKED, not opened: opening it would drop a panel over the
   * screen somebody has just asked for. */
  const grp = NAV_GROUPS.find(g => g.tabs.includes(which));
  NAV_GROUPS.forEach(g => {
    setGroupOpen(g, false);
    g.head.classList.toggle('here', g === grp);
  });
  if (NARROW()) setNavOpen(false, false);
  // --- the screen's own loader: each ensure… lives in that screen's file and loads it on the first visit ---
  if (which === 'dash') ensureDash();     // the Dashboard: what the other screens already hold, no Amazon call
  if (which === 'kw') loadNiches();       // lazy-load the niche list the first time
  if (which === 'age') ensureAge();       // show the cached snapshot without hitting Amazon
  if (which === 'reimb') ensureReimb();   // Reimbursement › Overview: the backend caches, else the uploaded reports (the sample only with ?sample=1)
  if (which === 'rbclaim') ensureRbclaim();   // Reimbursement › To Claim: the same data and case records as Overview
  if (which === 'health') ensureHealth();
  if (which === 'lrules') ensureLrules();
  if (which === 'audit') ensureAudit();
  if (which === 'bsr') ensureBsr();
  if (which === 'weekly') ensureWeekly();
  if (which === 'ppcn') ensurePpcn();
  if (which === 'trends') ensureTrends();
  if (which === 'st') ensureSt();
  if (which === 'ngram') ensureNgram();
  if (which === 'plc') ensurePlc();
  if (which === 'ppch') ensurePpch();
  if (which === 'deals') ensureDeals();
  if (which === 'sales') ensureSales();
  if (which === 'yoy') ensureYoy();
  if (which === 'profit') ensureProfit();
  if (which === 'sa') ensureSa();
  if (which === 'plaudit') ensurePlaudit();
  if (which === 'ncheck') ensureNcheck();   // Numbers Check (sales/sales-check.js): only what is already loaded or cached, read-only
  if (which === 'salert') ensureSalert();   // Sales Alerts (sales/sales-alerts.js): cache reads only; writes only Dismiss / Snooze / settings
  if (which === 'fcast') ensureFcast();     // Forecast (sales/forecast.js): cache reads only; writes only the lead-time settings
  if (which === 'atrack') ensureAtrack();   // Action Tracker (sales/tasks.js): writes only task records, the names list and seen marks
  if (which === 'opt') ensureOpt();
  if (which === 'img') ensureImg();
  if (which === 'lerr') ensureLerr();
  if (which === 'basket') ensureBasket();
  if (which === 'tiktok') ensureTiktok();
  if (which === 'carousel') ensureCarousel();
}
/* BOUND FROM THE TAB LIST, not one line per tab.
 *
 * These were fifteen hand-written lines, and adding a tab meant remembering to add a sixteenth. The
 * Adjustments tab shipped without one: the button was there, styled and permitted, and did nothing
 * at all — which reads as a broken app rather than a missing line. Driving it off TABS makes a new
 * tab clickable by existing. */
TABS.forEach(t => { $('tab' + capId(t)).onclick = () => showTab(t); });

