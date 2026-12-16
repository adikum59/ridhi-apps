import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged, sendPasswordResetEmail,
  sendEmailVerification }
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { getFirestore, doc, getDoc, setDoc, deleteDoc, collection, collectionGroup, addDoc, getDocs, getDocsFromServer, serverTimestamp, deleteField, onSnapshot }
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// Same Firebase project as the Sellora app — so the login accounts and the access list
// (perms/{email}) are shared. This app is a separate frontend + its own backend, nothing more.
/* Creating a printer's account, and letting them change their own PIN, both go straight to the
 * identity service: the SDK's createUser would sign the ADMIN out and in as the printer. */
const FB_KEY = "AIzaSyCBHVKB0bXdawmz2dpAncrWonDZjfRjgqM";
const firebaseConfig = {
  apiKey: FB_KEY,
  authDomain: "price-research-48ff3.firebaseapp.com",
  projectId: "price-research-48ff3",
  storageBucket: "price-research-48ff3.firebasestorage.app",
  messagingSenderId: "998139754721",
  appId: "1:998139754721:web:83bc28cd1f7548ab055fa0"
};
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ---- India Stock: now UPLOADED by the user in the "India Stock" tab (Firestore repl/indiastock).
// The old read-only pillow-tracker connection was removed — that project's free read quota was the
// reason, and the user maintains this list themselves now.
let INDIA_STOCK = {}, INDIA_LOADED = false;   // sku↑ → qty
let INDIA_ROWS = [], INDIA_AT = null;         // rows + the moment the warehouse workbook was read
let INDIA_CACHED = false;                     // true while showing the last read rather than a fresh one
let FBA_STOCK = {};   // sku↑ → Total Stock + AWD Available + AWD Transit, built from the Replenishment snapshot
// Lead times in days, used to decide whether a month's shortfall can still be reached by sea or must
// fly. Editable in the Replenishment toolbar. Declared UP HERE because that toolbar wiring runs during
// module evaluation — a `let` further down would be in its temporal dead zone and kill the whole script.
// disp = days to actually get ready goods OUT of India (booking, pickup, gate-in). It applies once the
// goods exist — whether that is India stock on hand today or a production run finishing later.
let LEAD = { prod: 45, disp: 3, air: 15, sea: 80 };
/* YEAR-ON-YEAR GROWTH ON THE PROJECTION (Ravi, 1 Dec: "year on year ki growth bhi consider karni padegi"; he chose the last three months' real growth,
 * Sep–Nov 2026 vs 2025 on Amazon: CPC +61%, Ridhi +55%). Per brand, in % a year; the article × colour projection grows by it month by month from the
 * month its Avg/day was sold in (acProj). Editable beside the lead days, remembered per browser like them. */
let GROWTH = { CPC: 60, SP: 55 };
function loadLead() {
  try {
    const s = JSON.parse(localStorage.getItem('repl_lead') || 'null');
    if (s) ['prod', 'disp', 'air', 'sea'].forEach(k => { const n = Number(s[k]); if (isFinite(n) && n >= 0) LEAD[k] = n; });
  } catch (e) {}
  try {
    const g = JSON.parse(localStorage.getItem('repl_growth') || 'null');
    if (g) ['CPC', 'SP'].forEach(k => { const n = Number(g[k]); if (isFinite(n) && n > -100 && n <= 500) GROWTH[k] = n; });
  } catch (e) {}
}

const $ = id => document.getElementById(id);
const nf = v => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US'));
const esc = s => String(s == null ? '' : s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const BRAND_NAME = { SP: 'Ridhi', CPC: 'CPC' };

let API = null;               // { url, key } from Firestore config/replapi
// The PRICE RESEARCH backend, read separately. Shopify is connected only there — this app's own
// Apps Script has no Shopify at all — so the Shopify tab has to go through it.
let PRAPI = null;             // { url, key } from Firestore config/api
let ACCESS_ERR = '';          // set when Firestore DENIES a read — surfaced instead of "no data yet"
let ME = { email: '', admin: false, repl: false, tabs: [], tabsExplicit: false, prodEdit: false, rateApprove: false, fgiEdit: false, fgiEntry: false, empEdit: false, hrEmpOnly: false };
/* 'follow' (Ongoing Purchase Order) and 'india' (India Stock) were dropped on 08 Sep 2026: the
 * first is not wanted, and India stock now comes from the system rather than an uploaded workbook.
 * The PANES and their code are still in this page but unreachable, because what they READ is not
 * theirs alone — poQtyMap() and INDIA_STOCK feed the forecast, the lane decision, Article Review,
 * Create-PO, Top ASIN Status and Replenishment's own India Stock column, and all of those load
 * through ensureRepl/ensureProd, never through these two tabs. */
/* 'prod' (In Production) was dropped on 22 Sep 2026 — Ravi: "remove in production bucket, there is no
 * need now". Its figures still feed Replenishment's In Production column and the forecast, which load
 * through ensureProd; only the screen is gone. */
const REPL_TABS = ['repl', 'article', 'target', 'top', 'shopify', 'pack',
  /* 'cx' (Customer Orders) was dropped on 08 Sep 2026 — its adjustment and production routes were
   * never built, and pt_cxOrders was never written to. Its pane stays in the page, unreachable. */
  /* Quality Control is three jobs, not one: 'qc' is the checks, 'qcalt' is sending rejects out for
   * alteration, 'qcret' is taking them back. One tab, three grants. */
  'pmdb', 'mst', 'att', 'pbase', 'pcut', 'ppress', 'qc', 'qcalt', 'qcret', 'ord', 'so', 'vord', 'vreq', 'rfd', 'vend', 'vlog', 'palloc', 'fgi', 'fgacc', 'shpacc', 'vpview', 'fba', 'fab', 'acc', 'rep', 'pa', 'ka', 'hr',
  'shop', 'adj', 'shopprod', 'shopret', 'shopbkt', 'dash',
  /* Production flow (test, 2026-10-10): one right per bucket — the same keys as FLOW_BUCKETS in flow/flow-core.js. */
  'flppc', 'fldem', 'flacc', 'flchl', 'flcut', 'flraw', 'flwip',
  /* Approve a change of printer on an RFD challan (Vishesh, 23 Nov): a right, not a screen. */
  'flprn',
  /* Cancel an order that is still waiting for a plan, from PPC's lot history (Ravi, 10 Dec): a right, not a screen. */
  'flppccancel',
  /* Send a line back to the sales team from the boards / PPC, without the PPC screens (Ravi, 16 Dec, for Laxmi): a right, not a screen. */
  'flppcback',
  /* Ask for photoshoot pieces in Finished Goods (Ravi, 11 Dec): a right, not a screen. */
  'fgshootreq', 'fgshootdemand',
  /* Greige Desk (2026-10-13; real since 15 Oct): open it, see the fabric ledger, add to / correct it, approve shrinkage over 5%. */
  'gdesk', 'gdled', 'gdledit', 'gdappr', 'gdcut', 'gdpo', 'gdpoappr',
  /* Printer Ledger (Ravi, 3 Dec): see it, add an entry, return / adjust / void. */
  'pled', 'pledadd', 'pledfix'];   // section keys, gated per-user via perms.replTabs — 'dash' is the admins' dashboard
let REPL = { SP: null, CPC: null };   // brand → { rows, at }
let PO = [];                  // purchase orders

