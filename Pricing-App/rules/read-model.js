/* WHO MAY READ EACH NODE — one model, used by build-rules.js to write the rules and by rules-tool.js to
 * say what every account should be able to read. Two copies of this would be two chances to disagree.
 *
 * The tabs come from read-map.json, which read-audit.js derives from the app's own call graph. What
 * that cannot see is added BY HAND below, each line with the reason — a reader reached from a button
 * rather than from opening a tab, or a node name passed as a variable.
 */
const fs = require('fs'), pathm = require('path');
const MAP = JSON.parse(fs.readFileSync(pathm.join(__dirname, 'read-map.json'), 'utf8'));

const BY_HAND = {
  /* CHANGE SKU (mdbRenameLoadAll) reads every register that carries a SKU, and SWALLOWS a refused read —
   * so a holder of "Can edit the master database" who could not read one of these would rename a SKU
   * in some registers and not in others. They are granted by the RIGHT, wherever the person's tabs are. */
  pt_qcChecks: { rights: ['mdbEdit'], tabs: ['rep'] },          // rep: the report's own Refresh and view switch
  pt_qcIssuance: { rights: ['mdbEdit'] },
  pt_fgiLedger: { rights: ['mdbEdit'] },
  pt_accLedger: { rights: ['mdbEdit'] },
  pt_skuPriority: { rights: ['mdbEdit'] },
  pt_customSkus: { rights: ['mdbEdit'], tabs: ['so', 'pmdb'] }, // soFormSave; the master database's view switch
  /* Vendor Orders' "Reserve" and "+ New order" read the sales orders; approving a request does too. */
  pt_salesOrders: { rights: ['mdbEdit'], tabs: ['vord', 'vreq'] },
  /* Assigning a Shopify line to a printer (spMirror) reads that printer's order from the Order Console. */
  pt_vendorOrders: { rights: ['mdbEdit'], tabs: ['ord', 'shopprod'] },
  /* The order alert list (Replenish-App orders/order-alerts.js): the three screens that show the order strip read it. */
  pt_orderAlerts: { tabs: ['ord', 'shopprod', 'so'] },
  /* KEPT, NOT DERIVED. These four could read the approval requests while the audit still followed the tab
   * switcher into every tab; with that fixed the call graph no longer reaches it from them. Taking a read
   * AWAY is the direction that breaks a screen, and a list of pending approvals is not a secret — so the
   * grant stays until somebody has watched those four screens work without it. */
  pt_approvals: { tabs: ['ka', 'pa', 'palloc', 'shop'] },
  /* The printers' daily challans (4 Nov): the office sees them, and the lines sent outside any order, through the printer's portal
   * as the printer (vpview) and from the printed-fabric and vendor screens. */
  pt_vendorChallans: { tabs: ['vpview', 'flchl', 'vord', 'vlog'] },
};

/* THE PRODUCTION FLOW AND THE GREIGE DESK (test link, 2026-10-13). Their rights are steps of one screen, not tabs the
 * audit can see: the seven flow rights open 'flow', the four Greige Desk rights open the desk (sealed, flow/greige-desk.js),
 * and the desk's "Greige for PPC" reads everything the flow reads. Re-running read-audit.js today is NOT the way to add
 * them: the flow's hooks in shared code make it hand flow and vendor-order nodes to almost every tab, the vendor portal
 * included, and take the masters away from five screens. So they are named here, from the 'flow' row of that run. */
const FLOW_RIGHTS = ['flppc', 'fldem', 'flacc', 'flchl', 'flcut', 'flraw', 'flwip'];
const GD_RIGHTS = ['gdesk', 'gdled', 'gdledit', 'gdappr'];
const FLOW_NODES = ['pt_accLedger', 'pt_accReserve', 'pt_amzListings', 'pt_approvals', 'pt_baseData', 'pt_blockHave', 'pt_blockNeed',
  'pt_colorGroups', 'pt_customSkus', 'pt_cuttingData', 'pt_cuttingFreezes', 'pt_empList', 'pt_fabInvLedger', 'pt_fgiCorrReqs',
  'pt_fgiLedger', 'pt_fgiSettings', 'pt_flowChallans', 'pt_flowDemand', 'pt_flowFgSend', 'pt_flowPrintOrders', 'pt_flowRev',
  'pt_flowTest', 'pt_fnskuMap', 'pt_greigePOs', 'pt_issueRecipients', 'pt_jwCorrReqs', 'pt_listingAlerts', 'pt_masterDB',
  'pt_masters', 'pt_orderBook', 'pt_poSettings', 'pt_ppc', 'pt_pressInventory', 'pt_printers', 'pt_qcChecks', 'pt_qcIssuance',
  'pt_qcReturns', 'pt_rfdDecisions', 'pt_rfdStock', 'pt_shopProd', 'pt_skuImages', 'pt_storeAccept', 'pt_storeChecks', 'pt_storeLedger',
  'pt_vendorMap', 'pt_vendorOrders'];
FLOW_NODES.forEach(n => { const h = BY_HAND[n] || (BY_HAND[n] = {}); h.tabs = (h.tabs || []).concat(FLOW_RIGHTS, GD_RIGHTS); });
BY_HAND.pt_printerLedger = { tabs: ['pled', 'pledadd', 'pledfix'].concat(FLOW_RIGHTS, GD_RIGHTS) };
BY_HAND.pt_vendorChallans.tabs = BY_HAND.pt_vendorChallans.tabs.concat(['pled', 'pledadd', 'pledfix'], FLOW_RIGHTS, GD_RIGHTS);
/* The Greige Desk's records: read by its four rights — and, since 16 Oct, by the Production flow's rights too: PPC and
 * Demand show the RFD stock as the desk's count (Replenish flow/flow-demand.js flowRfdStock), and Vikram (PPC, no Greige
 * Desk right) saw "stock not read". Reading only — the Greige Desk menu stays with its own rights. Written by staff through
 * $other, as every register is. */
BY_HAND.pt_gdTest = { tabs: GD_RIGHTS.concat(FLOW_RIGHTS) };

/* FROM QC — TO ACCEPT (Ravi, 27 Oct: "From QC — to accept - access me jodo"). Its own box: on its own it opens Finished Goods
 * on the "From QC — to accept" list (Replenish core/auth.js → ME.fgAccOnly). That screen reads what Finished Goods reads, and
 * the list itself is built from the flow's records (flowEnsureData) and the QC checks — so 'fgacc' reads both. */
const FGACC_NODES = [...new Set(Object.keys(MAP.nodes).filter(n => ((MAP.nodes[n] || {}).tabs || []).indexOf('fgi') >= 0).concat(FLOW_NODES))];
FGACC_NODES.forEach(n => { const h = BY_HAND[n] || (BY_HAND[n] = {}); h.tabs = (h.tabs || []).concat('fgacc'); });

/* THE SHP BOARD (28 Oct, live): the Shopify orders' board in the Order Console keeps its own records — each order's ready date
 * (pt_shpBoardTest), the press entries with the pressman (pt_shpBoardPress) and shipping's "not received" notes (pt_shpBoardShip).
 * Read by whoever has the Order Console (ord), its Shopify view (shopprod) or the Shopify tab that accepts at shipping (shopify);
 * written by staff through "$other", as every register is. */
['pt_shpBoardTest', 'pt_shpBoardPress', 'pt_shpBoardShip'].forEach(n => { BY_HAND[n] = { tabs: ['ord', 'shopprod', 'shopify'] }; });
/* SHIPPING TO ACCEPT (Ravi, 30 Oct): its own box — on its own it opens the Order Console on the SHP board's "Shipping to accept" list
 * (Replenish core/auth.js → ME.shpAccOnly). The list is worked out from what the Order Console reads and from the flow's records, so
 * 'shpacc' reads both, and the board's own three. */
const SHPACC_NODES = [...new Set(Object.keys(MAP.nodes).filter(n => ((MAP.nodes[n] || {}).tabs || []).indexOf('ord') >= 0)
  .concat(FLOW_NODES, ['pt_shpBoardTest', 'pt_shpBoardPress', 'pt_shpBoardShip']))];
SHPACC_NODES.forEach(n => { const h = BY_HAND[n] || (BY_HAND[n] = {}); h.tabs = (h.tabs || []).concat('shpacc'); });
/* PRINTER'S PORTAL, VIEW ONLY (Ravi, 30 Oct): an admin-only link until now. The box 'vpview' reads what the portal reads, every printer's orders
 * (the printer picked from pt_vendorMap), and the flow's records the portal's "as printer" view loads. Writing stays a staff matter through "$other";
 * the screen itself is view only. */
const VPVIEW_NODES = [...new Set(Object.keys(MAP.nodes).filter(n => ((MAP.nodes[n] || {}).tabs || []).indexOf('vend') >= 0)
  .concat(FLOW_NODES, ['pt_vendorOrders', 'pt_vendorMap']))];
VPVIEW_NODES.forEach(n => { const h = BY_HAND[n] || (BY_HAND[n] = {}); h.tabs = (h.tabs || []).concat('vpview'); });

/* "CAN ADD AND DELETE EMPLOYEES" OPENS FINANCE & HR WITHOUT THE TAB (hrEmpOnly): the employee list, the extra
 * hours that count where a name is used, and the shared plumbing every factory screen loads. ensureHr
 * deliberately SKIPS the rest for such an account — so the right is given every node the hr tab reaches
 * EXCEPT these, which are exactly the ones that account must not see. */
const EMP_ONLY_NEVER = ['pt_rateList', 'pt_printerRates', 'pt_ehFreezes', 'pt_payoutFreezes', 'pt_advances', 'pt_vendorOrders', 'pt_vendorMap'];

/** { tabs: [...], rights: [...] } for one node — empty lists mean admins only. */
function readersOf(node) {
  /* JOB WORK'S COMPLETED ENTRIES (2026-10-01) are the same register kept in two places: whoever may read
   * pt_baseData may read pt_baseDone, and nobody else. The app reads it through a variable, so the call graph cannot see it. */
  if (node === 'pt_baseDone') return readersOf('pt_baseData');
  const a = (MAP.nodes[node] || {}).tabs || [], h = BY_HAND[node] || {};
  const rights = (h.rights || []).slice();
  if (a.indexOf('hr') >= 0 && EMP_ONLY_NEVER.indexOf(node) < 0) rights.push('empEdit');
  return { tabs: [...new Set(a.concat(h.tabs || []))].sort(), rights: [...new Set(rights)].sort() };
}
/** Every node the app reads, plus the ones named only in the rules. */
const NODES = [...new Set(Object.keys(MAP.nodes).concat(Object.keys(BY_HAND), ['pt_baseDone']))].sort();

/** May this person (as Firestore describes them) read this node? Vendors and strangers never do here. */
function mayRead(p, node) {
  if (!p) return false;
  if (p.admin) return true;
  const r = readersOf(node);
  return r.tabs.some(t => p.t && p.t[t]) || r.rights.some(x => p.r && p.r[x]);
}
module.exports = { readersOf, NODES, mayRead, BY_HAND };
