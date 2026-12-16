/* ---------- auth + access ---------- */
$('loginBtn').onclick = async () => {
  $('loginErr').classList.add('hide'); $('loginBtn').disabled = true;
  try { await signInWithEmailAndPassword(auth, $('email').value.trim(), $('pass').value); }
  catch (e) {
    $('loginErr').textContent = /invalid|wrong|not-found/i.test(e.code || '') ? 'Wrong email or password.' : (e.message || String(e));
    $('loginErr').classList.remove('hide');
  }
  $('loginBtn').disabled = false;
};
$('pass').addEventListener('keydown', e => { if (e.key === 'Enter') $('loginBtn').click(); });

/* Sets a password by email rather than by somebody handing one out. Firebase deliberately answers the
 * same way whether or not the address has an account, so the message says "if there is an account"
 * rather than claiming one was found — which would be a guess dressed up as a fact. */
$('resetLink').onclick = async () => {
  const em = $('email').value.trim();
  const msg = $('resetMsg');
  msg.classList.remove('hide');
  if (!em) { msg.textContent = 'Type your email address above first, then press this again.'; return; }
  $('resetLink').disabled = true;
  msg.textContent = 'Sending…';
  try {
    await sendPasswordResetEmail(auth, em);
    msg.textContent = 'If there is an account for ' + em + ', a link to set a new password is on its way. Check the spam folder too.';
  } catch (e) {
    msg.textContent = /invalid-email/.test(e.code || '')
      ? 'That does not look like an email address.'
      : 'Could not send it: ' + (e.message || e);
  }
  $('resetLink').disabled = false;
};
/* Sign out wipes this device's copy of the Shopify orders first (shopify/shopify-copy.js) — customer details included. */
$('logoutBtn').onclick = async () => {
  try { await soCopyWipe(); } catch (e) { /* nothing kept */ }
  /* On a shared computer, the downloaded factory data goes too (core/delta-sync.js deltaWipe). */
  try { if (authSharedOn() && typeof deltaWipe === 'function') await deltaWipe('shared sign-out'); } catch (e) { /* nothing kept */ }
  signOut(auth);
};
/* Shared computer tick on the sign-in form: remembered per device. Ticked, the downloaded copy is deleted at sign-out. */
function authSharedOn() { try { return localStorage.getItem('sharedDevice') === '1'; } catch (e) { return false; } }
{
  const sh = $('sharedDevice');
  if (sh) {
    sh.checked = authSharedOn();
    sh.onchange = () => { try { if (sh.checked) localStorage.setItem('sharedDevice', '1'); else localStorage.removeItem('sharedDevice'); } catch (e) { /* not kept */ } };
  }
}

let AUTH_SEEN = false;
let ASH_DOC = null, ASH_MS = null;   // access shadow test (core/access-shadow.js) — test ERP only
onAuthStateChanged(auth, async user => {
  $('loginView').classList.toggle('hide', !!user);
  $('appView').classList.toggle('hide', !user);
  /* SIGNING OUT WIPES THE PAGE. Everything the last person loaded is still in memory and in the
   * hidden screens; the next person to sign in on this tab must start from nothing. */
  if (!user) { if (AUTH_SEEN) { location.reload(); return; } document.body.classList.remove('gating'); return; }
  AUTH_SEEN = true;
  /* Raised BEFORE the perms read, lowered by ungate() on every path out of the gating — including
   * the no-access one, and including a throw. A cover that can stick is worse than no cover. */
  document.body.classList.add('gating');
  /* NO SCREEN IS SHOWN UNTIL THIS ACCOUNT'S OWN FIRST SCREEN IS CHOSEN — showTab() below opens it.
   * The data loads that come first (config, the Replenishment snapshot) happen behind hidden screens. */
  document.querySelectorAll('[id^="pane"]').forEach(el => el.classList.add('hide'));
  $('pageTitle').textContent = 'Loading…';
  ME = { email: (user.email || '').toLowerCase(), admin: false, repl: false, tabs: [], tabsExplicit: false, projEdit: false, prodEdit: false, rateApprove: false, shopAssign: false, b2bAssign: false,
    accEntry: false, accEdit: false, vlogAccept: false, soApprove: false, mdbEdit: false,
    attendMark: false, vreqApprove: false, rfdApprove: false, rfdSend: false, fgiEdit: false, fgiEntry: false, empEdit: false, hrEmpOnly: false };
  /* A downloaded copy kept by ANOTHER account (or by nobody we know) is deleted before this one is used (core/delta-sync.js). */
  try { if (typeof deltaSignedIn === 'function') await deltaSignedIn(ME.email); } catch (e) { /* nothing kept */ }
  try {
    ASH_DOC = null; ASH_MS = null; const ashT0 = performance.now();
    const ashSb = typeof accessFromSupabase === 'function' ? await accessFromSupabase(user) : null;   // test ERP: Supabase only, Firebase not waited for (null = use Firebase)
    const s = ashSb ? null : await getDoc(doc(db, 'perms', ME.email));
    if (s) { ASH_DOC = s.exists() ? s.data() : null; ASH_MS = Math.round(performance.now() - ashT0); }
    if (ashSb || (s && s.exists())) { const d = ashSb || s.data(); ME.admin = d.admin === true; ME.repl = d.repl === true;
      // Per-section access: perms.replTabs = ['repl','follow','top']. Empty but repl=true → all (legacy).
      const rt = Array.isArray(d.replTabs) ? d.replTabs.filter(t => REPL_TABS.includes(t)) : [];
      /* Whether these sections were CHOSEN for this account or inherited as "all of them". A tab that
       * somebody deliberately ticked should explain itself when it cannot work; one that arrived as
       * part of a blanket grant should just not be there. */
      ME.tabsExplicit = rt.length > 0;
      ME.tabs = rt.length ? rt : (ME.repl ? REPL_TABS.slice() : []);
      ME.projEdit = d.replProj === true;     // separate right: may change the monthly projections
      // …and another: may CHANGE a production entry someone has already made. Entering is not editing.
      ME.prodEdit = d.prodEdit === true;
      /* THE BOARD'S OWN BUTTONS (Ravi, 4 Nov: "jisko jis cheej ka access du wo hi kar pay — cut, issue, receive, qc, press"): one right
       * per step of the SHP / AMZ / B2B / SPY boards (orders/shp-board.js shpbMay). */
      (typeof SHPB_BD_RIGHTS !== 'undefined' ? SHPB_BD_RIGHTS : []).forEach(k => { ME[k] = d[k] === true; });
      /* THE BOARDS' REPORT (Ravi, 25 Nov: "ye report har kisi ko show n ho, me jisko access du usi ko dikhe or report bhej sake"): its own right,
       * apart from the step buttons above — ticking it does not narrow what steps a person may do (orders/board-report.js brMay). */
      ME.bdReport = d.bdReport === true;
      /* …and another: may make a proposed VENDOR RATE count. A rate prices every order line it
       * matches, so proposing one and approving one are separate rights. */
      ME.rateApprove = d.rateApprove === true;
      /* …and another: may decide WHICH PRINTER a Shopify line goes to. On its own it is the whole
       * job — the person who hands work out does not need to be able to delete an entry or see
       * anybody's pay to do it. */
      ME.shopAssign = d.shopAssign === true;
      ME.b2bAssign = d.b2bAssign === true;
      ME.accEntry = d.accEntry === true;
      ME.accEdit = d.accEdit === true;
      ME.vlogAccept = d.vlogAccept === true;
      ME.soApprove = d.soApprove === true;
      ME.mdbEdit = d.mdbEdit === true;
      /* …and one more: may mark the attendance register. The person who takes attendance every
       * morning needs nothing else, and giving them everything else to do it is how a factory ends
       * up with five admins. */
      ME.attendMark = d.attendMark === true;
      /* …and: may APPROVE a vendor order request, which is what sends work to a vendor. Raising one
       * needs nothing beyond the tab. */
      ME.vreqApprove = d.vreqApprove === true;
      /* Answering an RFD requirement and handing the cloth over are two jobs. The store hands out
       * fabric; whether a printer may have more than the order covers is somebody else's call. */
      ME.rfdApprove = d.rfdApprove === true;
      ME.rfdSend = d.rfdSend === true;
      /* …and: may CHANGE the finished-goods store — make an entry, edit one, delete one or many. The
       * Finished Goods tab without it is view only. */
      ME.fgiEdit = d.fgiEdit === true;
      /* …and a narrower one: may ADD a stock entry — receive, issue, send to FBA — and nothing more. */
      ME.fgiEntry = d.fgiEntry === true;
      /* …and: may approve a repeat FBA dispatch of a SKU sent in the past 7 days (inventory/fg-fba-repeat.js, the shipping head). */
      ME.fbaRepeatApprove = d.fbaRepeatApprove === true;
      /* …and: may add, change and DELETE people on the employee list. It opens the Employee list on
       * its own — pay, rates and slips stay shut unless Finance & HR is granted as well. */
      ME.empEdit = d.empEdit === true;
      /* …and: may SEE the Access page (who can open what) and change nothing (core/access-host.js). */
      ME.accessView = d.accessView === true;
      /* The role this person is given in the Access page, which decides the parts of a page they see (core/page-parts.js). */
      ME.accessRole = String(d.accessRole || ''); }
  } catch (e) { /* no perms = no access */ }
  if (typeof accessShadow === 'function') accessShadow(user, ASH_DOC, ASH_MS);   // test ERP only (core/access-shadow.js): never waits, never throws
  /* A perms read that fails leaves ME.tabs empty, which is the correct answer — but the cover still
   * has to come off, or a denied account sits looking at nothing at all. */
  if (ME.empEdit && !ME.tabs.includes('hr')) { ME.tabs = ME.tabs.concat('hr'); ME.hrEmpOnly = true; }
  if (ME.email === 'ravi@thefabricrush.com') ME.admin = true;
  if (ME.admin) (typeof SHPB_BD_RIGHTS !== 'undefined' ? SHPB_BD_RIGHTS : []).forEach(k => { ME[k] = true; });
  if (ME.admin) ME.bdReport = true;
  if (ME.admin) { ME.tabs = REPL_TABS.slice(); ME.projEdit = true; ME.prodEdit = true; ME.rateApprove = true; ME.shopAssign = true; ME.b2bAssign = true;
    ME.accEntry = true; ME.accEdit = true; ME.vlogAccept = true; ME.soApprove = true; ME.mdbEdit = true; ME.attendMark = true; ME.vreqApprove = true; ME.rfdApprove = true; ME.rfdSend = true; ME.fgiEdit = true; ME.fgiEntry = true; ME.empEdit = true; ME.hrEmpOnly = false; }
  /* COLOUR TREND (22 Nov): part of Replenishment — whoever has Replenishment has it; it reads nothing more. */
  if (ME.tabs.includes('repl') && !ME.tabs.includes('ctrend')) ME.tabs = ME.tabs.concat('ctrend');
  /* THE ACCESS PAGE (4 Nov): admins, and Access viewers, see it; it is not a box anybody is given */
  if ((ME.admin || ME.accessView) && !ME.tabs.includes('access')) ME.tabs = ME.tabs.concat('access');
  /* FROM QC — TO ACCEPT (Ravi, 27 Oct: "From QC — to accept - access me jodo"): its own box in Access, for whoever accepts what
   * passed QC into the India store and does nothing else there. A grant, not a screen: on its own it opens Finished Goods on that
   * one list (ME.fgAccOnly, finished-goods.js); with Finished Goods ticked as well it adds nothing. */
  ME.fgAccOnly = false;
  if (ME.tabs.includes('fgacc')) {
    const only = !ME.admin && !ME.tabs.includes('fgi');
    ME.tabs = ME.tabs.filter(t => t !== 'fgacc');
    if (only) { ME.tabs = ME.tabs.concat('fgi'); ME.fgAccOnly = true; }
  }

  /* SHIPPING TO ACCEPT (Ravi, 30 Oct): its own box in Access, for the shipping team member who accepts what production pressed and does
   * nothing else in the Order Console. A grant, not a screen: on its own it opens the Order Console on the SHP board's "Shipping to
   * accept" list (ME.shpAccOnly, orders/shp-board.js); with the Order Console ticked as well it adds nothing. */
  ME.shpAccOnly = false; ME.shpBoardOnly = false;
  if (ME.tabs.includes('shpacc')) {
    const only = !ME.admin && !ME.tabs.includes('ord');
    ME.tabs = ME.tabs.filter(t => t !== 'shpacc');
    /* THE SHP BOARD ALONE (Ravi, 18 Nov: "shp board show nhi ho rha h bas replenish show ho rha h but me replenish access dena nahi
     * chahta"). The same box, with any of the board's buttons (Cut / Issue / Receive / QC / Press / Filler) ticked as well, opens the
     * whole SHP board — every stage — and nothing else of the Order Console (ME.shpBoardOnly). Without a board button it stays the
     * "Shipping to accept" list. The data it reads is what that box already reads, so no database rule changes. */
    const bd = (typeof SHPB_BD_RIGHTS !== 'undefined' ? SHPB_BD_RIGHTS : []).some(k => ME[k]);
    if (only) { ME.tabs = ME.tabs.concat('ord'); if (bd) ME.shpBoardOnly = true; else ME.shpAccOnly = true; }
  }

  /* PRINTER'S PORTAL, VIEW ONLY (Ravi, 30 Oct): its own box in Access. It adds the portal's tab so the screen can open, and ME.vpView, which
   * shows the "Printer's portal (view)" link and the printer picker (flow/flow-vendor.js) to this account as it does to an admin. The portal
   * stays view only: nothing is typed there while a printer is picked. 'vpview' stays in the list so the Production heading is shown. */
  ME.vpView = false;
  if (ME.tabs.includes('vpview') && !ME.admin) { ME.vpView = true; ME.tabs = ME.tabs.filter(t => t !== 'vpview' && t !== 'vend').concat('vend', 'vpview'); }   // both last, so the first tab is always a screen
  /* PRINTED GOODS ARE TAKEN IN ON THE PRINTER'S VIEW (Ravi, 19 Nov: "the user which was seeing from his access at the printer fabric in page
   * will work on this page and receive from this page"). The "Printed fabric in" right opens the printer's portal the way the view-only box
   * does, and may receive there (vendors/portal/printer-receive.js). */
  ME.vpRecv = false;
  if (ME.tabs.includes('flchl') && !ME.admin) { ME.vpRecv = true; if (!ME.tabs.includes('vend')) ME.tabs = ME.tabs.concat('vend'); }

  /* THE SHOPIFY VIEW OF REPLENISHMENT (Ravi, 2026-10-14). An account that works the Shopify screens and holds no planning
   * screen — and is not an admin — gets Replenishment too, but only as the Shopify view: what a SKU is and what Amazon
   * holds of it (replenishment.js → renderReplShop). Admins and planners keep the full screen. */
  ME.replShopView = !ME.admin && ME.tabs.some(t => REPL_SHOP_TABS.includes(t)) && !ME.tabs.some(t => REPL_FULL_TABS.includes(t));
  /* …and an account whose sections are ALL Shopify ones reads no copy with sales in it at all — not even the slim one
   * the production screens share. It is the same test the database rules make (firestore.rules → shopDataOnly), so the
   * app never asks for something it would be refused. */
  ME.shopDataOnly = !ME.admin && ME.tabsExplicit && ME.tabs.filter(t => t !== 'hr').length > 0
    && ME.tabs.filter(t => t !== 'hr').every(t => SHOP_DATA_TABS.includes(t));
  if (ME.replShopView) ME.tabs = ME.tabs.concat('repl');

  /* AN UNANSWERED ADDRESS OPENS NOTHING. Emptying the tabs is the whole enforcement: every pane is
   * hidden by the map below and no screen loads, so nothing is read on the way past.
   *
   * An admin is warned instead. The account that grants access must not be the one that cannot get
   * in — a confirmation mail that goes astray would lock the owner out of the only tool that could
   * put it right. */
  const vfWanted = vfNeeded(user);
  const vfBlocked = vfWanted && !ME.admin && ME.tabs.length > 0;
  if (vfBlocked) ME.tabs = [];
  /* Shown to somebody who has access, to somebody who just lost it to this rule, and to an admin.
   * Somebody with no access at all is not shown it: being unconfirmed is not why they cannot get in,
   * and saying so would send them off to fix the wrong thing. */
  const vfShow = vfWanted && (vfBlocked || ME.admin || ME.tabs.length > 0);
  $('verifyBox').classList.toggle('hide', !vfShow);
  if (vfShow) {
    $('verifyWho').textContent = ME.email;
    $('verifyHead').textContent = ME.admin
      ? 'Your own email address is not confirmed'
      : 'Confirm your email address';
  }
  const allowed = ME.tabs.length > 0;

  /* One message, not two: somebody with no access at all is told THAT, because being unconfirmed is
   * not the reason they cannot get in. */
  $('noAccess').classList.toggle('hide', allowed || vfBlocked);
  // EVERY section belongs here. `article` was missing, so its button was never hidden — it sat in the
  // sidebar for accounts that could not open it, and clicking it fell through to showTab's guard,
  // which quietly sends you to your first allowed tab. A button that does nothing reads as a broken
  // app, not as a permission you were never given.
  Object.entries(NAV_MAP).forEach(([t, id]) => { const el = $(id); if (el) el.style.display = ME.tabs.includes(t) ? '' : 'none'; });
  /* The press is gone from the floor (2026-10-05): its screen stays reachable by link for the old entries, never in the menu. */
  if ($('tabPpress')) $('tabPpress').style.display = 'none';
  /* One button, three grants — any of them opens it, and the picker inside decides what it holds. */
  if ($('tabQc')) $('tabQc').style.display = qcViewsAllowed().length ? '' : 'none';
  flowNavShow();
  if (typeof plgNavShow === 'function') plgNavShow();   // the Printer Ledger link: its switch, then its right

  /* THE VENDOR PORTAL IS THE VENDOR'S OWN SCREEN. To anybody else it can only say "you are not
   * linked to a vendor", which is the broken-button problem the note above this map describes.
   * Hidden until this account is known to BE a vendor — never on "is an admin", because a vendor
   * given a real email address one day must still get their portal. */
  if (ME.tabs.includes('vend')) hideVendTabUnlessVendor();
  /* SHOPIFY-ONLY ACCESS. 'shopprod' opens the Order Console at its Shopify views and nothing else:
   * same screen, same code, but the order book — every AMZ and B2B order the factory has — is not
   * offered and cannot be reached. One pane, so there is no second copy to keep in step; the
   * difference is what the view picker holds. */
  if (SHOP_ONLY()) {
    const b = $('tabOrd');
    /* The name only — setting the whole item's text took its icon and its count with it. */
    if (b) { b.style.display = ''; const t = b.querySelector && b.querySelector('.nav-t'); (t || b).textContent = 'Shopify Orders'; }
    ['book', 'bookdone'].forEach(k => { const o = $('odView') && $('odView').querySelector('option[value="' + k + '"]'); if (o) o.remove(); });
    if ($('odView')) $('odView').value = 'shpboard';   // the Shopify combined view is gone (28 Nov): Shopify is worked on the SHP board
  }
  /* THE SHOPIFY RETURNS TEAM (15 Oct): its one screen is Shopify Orders in the narrow form (returns-team.js). */
  if (typeof SHOP_RET_ONLY === 'function' && SHOP_RET_ONLY()) {
    const b = $('tabShop');
    if (b) { b.style.display = ''; const t = b.querySelector && b.querySelector('.nav-t'); (t || b).textContent = 'Returns & delivery'; }
  }
  /* THE SHOPIFY PRODUCTION BUCKET (2 Nov): the production team's one screen is Shopify Orders in the bucket form (bucket-team.js). */
  if (typeof SHOP_BKT_ONLY === 'function' && SHOP_BKT_ONLY()) {
    const b = $('tabShop');
    if (b) { b.style.display = ''; const t = b.querySelector && b.querySelector('.nav-t'); (t || b).textContent = 'Production bucket'; }
  }
  syncNavGroups();
  /* The sidebar is now telling the truth, so it can be seen. The data loads below take their own
   * time behind it. */
  ungate();
  if (!allowed) { ['paneRepl', 'paneArticle', 'paneTarget', 'paneFollow', 'paneTop', 'paneIndia', 'paneShopify', 'paneProd', 'panePack', 'paneAtt', 'panePmdb', 'paneMst', 'panePbase', 'panePcut', 'panePpress', 'paneQc', 'paneOrd', 'paneSo', 'paneVord', 'paneVend', 'paneVlog', 'paneCx', 'paneFgi', 'paneFab', 'paneAcc', 'paneRep', 'panePa', 'paneKa', 'paneHr', 'paneShop', 'paneAdj'].forEach(p => $(p).classList.add('hide')); $('noAccessWho').textContent = ME.email; $('pageTitle').textContent = ''; return; }
  // Changing the monthly projections is its own right (perms.replProj) — everyone else sees them
  // read-only. Guarded: this is pure cosmetics, and it sits in front of the config + snapshot loads,
  // so it must never be able to abort them. (A throw here once left the whole app with no data while
  // the tabs still rendered, which looked exactly like a permissions problem.)
  try {
    const pb = $('rProj'); if (pb) pb.classList.toggle('hide', !ME.projEdit);
    document.body.classList.toggle('noproj', !ME.projEdit);
  } catch (e) { console.warn('[repl] projection gating skipped:', e); }

  /* The factory sections need NOTHING from this project — the framed tool is on its own project
   * with its own sign-in, and the three read-only views read the factory's database over REST. An
   * account holding only those would otherwise spend its login on reads the rules must refuse, and
   * land on a red "ask an admin for perms.repl" message about a permission it does not need. */
  const FACTORY_TABS = ['access', 'dash', 'att', 'pmdb', 'mst', 'pbase', 'pcut', 'ppress', 'qc', 'qcalt', 'qcret', 'ord', 'so', 'vord', 'vreq', 'rfd', 'vend', 'palloc', 'fgi', 'fba', 'fab', 'acc', 'rep', 'pa', 'ka', 'hr',
    /* History and Customer Orders are factory screens too; missing here, a login holding History loaded
     * the Replenishment snapshot at sign-in — a vendor's among them. */
    'vlog', 'cx', ...FLOW_TABS,
    /* The Greige Desk's four rights (2026-10-13) are factory screens too. */
    'gdesk', 'gdled', 'gdledit', 'gdappr', 'gdcut', 'gdpo', 'gdpoappr',
    /* The Printer Ledger's three rights (3 Dec) are factory screens too. */
    'pled', 'pledadd', 'pledfix',
    /* Approving a change of printer on an RFD challan is a factory right too (Vishesh, 23 Nov). */
    'flprn', 'flppccancel', 'flppcback',
    /* Asking for photoshoot pieces in Finished Goods (Ravi, 11 Dec) is a factory right too. */
    'fgshootreq'];
  const FACTORY_ONLY = ME.tabs.every(t => FACTORY_TABS.includes(t));
  /* DATA METER (Step 0): remember what kind of user this is, ask the Firestore flag config/flags.dataMeter in the
   * background and keep its answer for the NEXT page load. Never waits, never blocks sign-in; a missing document or a
   * refused read leaves the meter off. */
  try {
    const dmKind = ME.admin ? 'admin' : FACTORY_ONLY ? 'factory' : 'office';
    if (typeof dmSaveFlag === 'function') {
      getDoc(doc(db, 'config', 'flags')).then(f => {
        const d = f.exists() ? f.data() : null;
        dmSaveFlag(!!d && (d.dataMeter === true || d.dataMeter === 1 || d.dataMeter === '1' || d.dataMeter === 'on'), dmKind);
        /* The same single read also answers the pending-badges switch (core/pending-badges.js); it applies from the next page load. */
        if (typeof pbSaveFlag === 'function') pbSaveFlag(!!d && (d.pendingBadges === true || d.pendingBadges === 1 || d.pendingBadges === '1' || d.pendingBadges === 'on'));
        /* ...and the order strip's plain-line switch (orders/order-ticker.js), also from the next page load. */
        if (typeof otkSaveFlag === 'function') otkSaveFlag(!!d && (d.tickerPlain === true || d.tickerPlain === 1 || d.tickerPlain === '1' || d.tickerPlain === 'on'));
        /* ...and the order alert list's build switch (orders/order-alerts.js), also from the next page load. */
        if (typeof oalSaveFlag === 'function') oalSaveFlag(!!d && (d.alertListBuild === true || d.alertListBuild === 1 || d.alertListBuild === '1' || d.alertListBuild === 'on'));
        /* ...and the order strip's alert-list switch (orders/order-ticker.js), also from the next page load. */
        if (typeof otkListSaveFlag === 'function') otkListSaveFlag(!!d && (d.alertList === true || d.alertList === 1 || d.alertList === '1' || d.alertList === 'on'));
        /* ...and the page registers switch (core/gates.js), also from the next page load. */
        if (typeof prSaveFlag === 'function') prSaveFlag(!!d && (d.pageRegisters === true || d.pageRegisters === 1 || d.pageRegisters === '1' || d.pageRegisters === 'on'));
        /* ...and the one-request-with-its-note switch (core/history.js), also from the next page load. */
        if (typeof saSaveFlag === 'function') saSaveFlag(!!d && (d.syncAtomic === true || d.syncAtomic === 1 || d.syncAtomic === '1' || d.syncAtomic === 'on'));
        /* ...and the downloaded-copy switch (core/delta-sync.js), also from the next page load. */
        if (typeof deltaSaveFlag === 'function') deltaSaveFlag(!!d && (d.deltaUse === true || d.deltaUse === 1 || d.deltaUse === '1' || d.deltaUse === 'on'));
        /* ...and the Finished Goods light-open switch (inventory/finished-goods.js), also from the next page load. */
        if (typeof fgLiteSaveFlag === 'function') fgLiteSaveFlag(!!d && (d.fgLite === true || d.fgLite === 1 || d.fgLite === '1' || d.fgLite === 'on'));
        /* ...and the Shopify order marks save-only-what-changed switch (shopify/shopify-orders.js), asked at every save. */
        if (typeof smmSaveFlag === 'function') smmSaveFlag(!!d && (d.shopMetaMerge === true || d.shopMetaMerge === 1 || d.shopMetaMerge === '1' || d.shopMetaMerge === 'on'));
        /* ...and the Shopify Orders Amazon MCF list switch (shopify/shopify-orders.js), from the next page load. */
        if (typeof smlSaveFlag === 'function') smlSaveFlag(!!d && (d.mcfAmazonList === true || d.mcfAmazonList === 1 || d.mcfAmazonList === '1' || d.mcfAmazonList === 'on'));
        /* ...and the printer's hold switch (flow/flow-printorder.js: a new plan's Vendor Order waits for its RFD challan), also from the next page load. */
        if (typeof flowHoldSaveFlag === 'function') flowHoldSaveFlag(!(d && (d.printerHold === false || d.printerHold === 0 || d.printerHold === '0' || d.printerHold === 'off')));   // on unless switched off (24 Nov)
        /* ...and the new Finished Goods page with its stock rules (inventory/fg-shop-hold.js), also from the next page load. */
        if (typeof fgNewPageSaveFlag === 'function') fgNewPageSaveFlag(!(d && (d.fgNewPage === false || d.fgNewPage === 0 || d.fgNewPage === '0' || d.fgNewPage === 'off')));   // on unless switched off (1 Dec)
        /* ...and the Printer Ledger screen's switch (inventory/printer-ledger.js), also from the next page load; on unless config/flags.printerLedger is explicitly false (Ravi, 3 Dec). */
        if (typeof plgSaveFlag === 'function') plgSaveFlag(!(d && d.printerLedger === false));
        /* ...and the Photoshoot requests switch for everybody (inventory/fg-shoot-requests.js), also from the next page load: true on, false off, missing = the default (on for the test website, off on live) (Ravi, 14 Dec). */
        if (typeof shrSaveFlag === 'function') shrSaveFlag(d && (d.photoshootRequests === true || d.photoshootRequests === 1 || d.photoshootRequests === '1' || d.photoshootRequests === 'on') ? '1' : d && (d.photoshootRequests === false || d.photoshootRequests === 0 || d.photoshootRequests === '0' || d.photoshootRequests === 'off') ? '0' : '');
        if (typeof plcSaveFlag === 'function') plcSaveFlag(!(d && d.printerLedgerCard === false));   // on unless explicitly false (Ravi, 3 Dec)
        if (typeof b2bpsSaveFlag === 'function') b2bpsSaveFlag(!(d && d.printerLedgerOrders === false));   // on unless explicitly false (Ravi, 5 Dec)
        if (typeof pslSaveFlag === 'function') pslSaveFlag(!(d && d.printerLedgerLines === false));   // on unless explicitly false (Ravi, 5 Dec)
        if (typeof psaSaveFlag === 'function') psaSaveFlag(!(d && d.printerStockAlloc === false));   // Inventory counts cloth at printers: on unless explicitly false (Ravi, 7 Dec)
      })
        .catch(() => { dmSaveFlag(false, dmKind); if (typeof flowHoldSaveFlag === 'function') flowHoldSaveFlag(true); if (typeof fgLiteSaveFlag === 'function') fgLiteSaveFlag(false); if (typeof pbSaveFlag === 'function') pbSaveFlag(false); if (typeof otkSaveFlag === 'function') otkSaveFlag(false); if (typeof prSaveFlag === 'function') prSaveFlag(false); if (typeof oalSaveFlag === 'function') oalSaveFlag(false); if (typeof otkListSaveFlag === 'function') otkListSaveFlag(false); if (typeof saSaveFlag === 'function') saSaveFlag(false); if (typeof deltaSaveFlag === 'function') deltaSaveFlag(false); if (typeof smmSaveFlag === 'function') smmSaveFlag(false); if (typeof smlSaveFlag === 'function') smlSaveFlag(false); if (typeof b2bpsSaveFlag === 'function') b2bpsSaveFlag(false); if (typeof pslSaveFlag === 'function') pslSaveFlag(false); });
    }
    if (typeof dmStart === 'function') dmStart();
  } catch (e) { console.warn('[data meter]', e); }

  /* The cached snapshot, which every tab EXCEPT the factory ones is built on — started now, read while the two
   * backend addresses are, since it needs neither. Awaited below, where it always was. */
  const slim = FACTORY_ONLY ? null : ensureReplSlim();
  if (!FACTORY_ONLY) try {
    /* Both addresses at once. The second is separate, and allowed to fail on its own, so a denial there does not
     * look like the whole app having no backend. India stock and the Shopify tab both depend on it. */
    const [c, p] = await Promise.all([getDoc(doc(db, 'config', 'replapi')), getDoc(doc(db, 'config', 'api')).catch(() => false)]);
    if (c.exists()) { const d = c.data(); API = { url: String(d.url || '').trim(), key: String(d.key || '').trim() }; }
    else rMsg('⚠️ Backend not configured — create Firestore doc config/replapi with {url, key}.', true);
    if (p === false) PRAPI = null;
    else if (p.exists()) { const d = p.data(); PRAPI = { url: String(d.url || '').trim(), key: String(d.key || '').trim(), writeKey: String(d.writeKey || '').trim() }; }
  } catch (e) {
    // Distinguish "the rules said no" from anything else — a denied read here means this account does
    // not satisfy canRepl() in firestore.rules (perms/<email>.repl must be true, or admin), even though
    // the menu was built from replTabs. That mismatch is exactly what this message has to name.
    ACCESS_ERR = /permission|insufficient/i.test(e.code || e.message || '')
      ? `Firestore denied this account (${ME.email}). The tabs come from perms.replTabs, but every READ needs perms.replTabs AND perms.repl = true (or admin). Ask an admin to re-save your access in Sellora → Settings → Access.`
      : 'Could not read config: ' + (e.message || e);
    rMsg(ACCESS_ERR, true);
  }

  if (slim) await slim;
  /* Which parts of a page this person sees (core/page-parts.js): read before the first screen shows; never throws, falls back to everything shown. */
  if (typeof apxLoad === 'function') await apxLoad();
  /* The screen the address names, when this account may open it — a tab opened from a menu link, or a
   * reload. showTab itself sends anything else to the first screen this account has. A report link to one order
   * ("#ord?q=…") is read first, because showTab rewrites the address to the bare screen. */
  /* …and it stays there: My work today does not open over a linked screen (28 Nov). */
  if (navHashTab() && typeof frStayOnLink === 'function') frStayOnLink();
  const linkOrder = navHashOrder(), linkPrinter = navHashPrinter();
  if (linkPrinter && typeof flowVpLinkPrepare === 'function') flowVpLinkPrepare(linkPrinter);
  showTab(navHashTab() || ME.tabs[0]);
  if (linkOrder) ordOpenOrder(linkOrder);
  if (typeof fgaSignInCheck === 'function') fgaSignInCheck();   // an old FBA need for the India store asks for fresh figures; never throws
  /* A REPORT LINK OPENS ITS SCREEN, NOT MY WORK TODAY (18 Nov: the printer delay mail's link "still the same"): My work
   * today opens on top at sign-in unless the person already went somewhere (core/friendly.js FR.touched) — a link that
   * names an order or a printer has. */
  if ((linkOrder || linkPrinter) && typeof FR !== 'undefined') FR.touched = true;
  /* Somebody who approves requests is told how many are waiting without having to open the tab. */
  /* With the pending-badges switch on (core/pending-badges.js) the four request counts below come from asking the database
   * for the pending rows only; the screens' own lists are not filled here and load in full when each screen is opened.
   * Switched off, or if that question fails, each one reads its whole list exactly as before. */
  if (ME.tabs.includes('vreq') && vrqCanApprove()) pbLogin('vrq', vrqBadge, () => ptGet('pt_vendorOrderReqs')
    .then(v => { if (VRQ.rows === null) VRQ.rows = ptList(v).filter(r => r && r.id); vrqBadge(); })).catch(() => {});
  /* The RFD count needs the orders as well as the decisions, because the requirements live inside
   * the orders — so it is filled when the screen is opened, not on the way in. */
  if (ME.tabs.includes('rfd') && rfdCanApprove() && RFD.decisions === null && !pbSkipRfdRead()) ptGet('pt_rfdDecisions')
    .then(v => { if (RFD.decisions === null) RFD.decisions = v || {}; rfdBadge(); }).catch(() => {});
  if (ME.tabs.includes('so') && odrCanAnswer()) pbLogin('odr', odrBadge, () => odrLoad()).catch(() => {});
  if (ME.tabs.includes('fgi') && (ME.admin || ME.fgiEdit)) pbLogin('fgc', fgiCorrBadge, () => fgiCorrLoad()).catch(() => {});
  /* Job Work corrections waiting: the badge is for whoever may answer them. */
  if (ME.tabs.includes('pbase') && ptCanEdit()) pbLogin('jwc', jwCorrBadge, () => jwCorrLoad()).catch(() => {});
  if (ME.tabs.includes('fgi')) ptGet('pt_amzListings').then(idx => { LST.map = lstParse(idx); LST.at = (idx && idx.at) || ''; return lstLoadAlerts(); }).catch(() => {});
  // Background-load POs once so the Follow-ups nav badge shows without opening the tab.
  /* Purchase orders are the planners' (firestore.rules → po, 2026-10-14); anybody else would only be refused. */
  if (!FACTORY_ONLY && replFull()) loadPo().then(() => { PO_LOADED = true; updateFollowBadge(); }).catch(() => {});
});

