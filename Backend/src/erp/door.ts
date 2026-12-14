/* THE ERP DOOR: the one place an ERP page's saves and reads go through, instead of the page calling Supabase itself.
 *
 *   POST /erp/save   body (JSON as text): { idToken, changes: [{k,p,v,t}...], screen? }   →  { ok, saved }
 *   POST /erp/read   body (JSON as text): { idToken, path, orderBy?, equalTo?, limitLast? } →  { ok, value }
 *
 * Step 1 (now): the server checks the Firebase sign-in itself, then asks the database AS THAT PERSON (their token is
 * passed on), so the database's own rights checks and the "who saved" email keep working exactly as today.
 * Later: the rules move into this file and the server talks to the database with its own key; then the database is
 * closed to browsers. Nothing here changes the ERP until a page is switched to send through the door (layer.js). */

import { checkSave, REFUSING, refusalText } from './rules/check.ts';
import { accessRefusals, accessReadRefusal, accessRefusalText, type AccessMode } from './access-gate.ts';
import { publicError, RateLimiter } from '../lib/guard.ts';
import { OWNER_EMAIL } from './rules-biz/access.ts';
import { makeRfdChallan, RepeatGuard } from './actions/rfd-challan.ts';
import { receiveOnChallan } from './actions/receive-challan.ts';
import { approveSalesOrder } from './actions/approve-sales-order.ts';
import { approveVendorOrder } from './actions/approve-vendor-order.ts';
import { dueReceive } from './actions/due-receive.ts';
import { savePpcPlan } from './actions/ppc-plan.ts';
import { placeVendorOrder } from './actions/place-vendor-order.ts';
import { acceptPrinterDelivery } from './actions/accept-printer-delivery.ts';
import { qcPass } from './actions/qc-pass.ts';
import { jobWorkCorrection } from './actions/job-work-correction.ts';
import { freezePayout } from './actions/freeze-payout.ts';
import { jobWorkDeps } from './actions/job-work-deps.ts';
import { logExtraHours, editExtraHours, authoriseExtraHours } from './actions/extra-hours.ts';
import { decidePrinterRate, approveAllPrinterRates, deletePrinterRate } from './actions/printer-rates.ts';
import { saveEmployee, savePayRate, setAdvance } from './actions/hr-lists.ts';
import { markAttendance } from './actions/mark-attendance.ts';
import { issueJobWork, receiveJobWork, editJobWork, deleteJobWork } from './actions/job-work.ts';
import { transferToStore, countOrReturnTransfer, addOpeningStock } from './actions/fg-store.ts';
import { stockEntry } from './actions/fg-entry.ts';
import { fgChange } from './actions/fg-change.ts';
import { fgCorrection } from './actions/fg-correction.ts';
import { fgOverReview } from './actions/fg-over-order.ts';
import { fbaRepeat } from './actions/fg-fba-repeat.ts';
import { issueCustomJobWork } from './actions/job-work-custom.ts';
import { releaseHeld } from './actions/fg-release.ts';
import { fgScan } from './actions/fg-scan.ts';
import { fgExcel } from './actions/fg-excel.ts';
import { issueForWebOrder } from './actions/fg-custom-issue.ts';
import { masterDatabase } from './actions/master-database.ts';
import { recipes } from './actions/recipes.ts';
import { skuCodes } from './actions/sku-codes.ts';
import { masterImport } from './actions/master-import.ts';
import { skuRename } from './actions/sku-rename.ts';
import { asinConsumption } from './actions/asin-consumption.ts';
import { fabricMaster } from './actions/fabric-master.ts';
import { masterLists } from './actions/master-lists.ts';
import { customSkus } from './actions/custom-skus.ts';
import { vendorMaster } from './actions/vendor-master.ts';
import { printerRateEdit } from './actions/printer-rate-edit.ts';
import { cutting } from './actions/cutting.ts';
import { pressEdit } from './actions/press-edit.ts';
import { qcAlteration } from './actions/qc-alteration.ts';
import { shopifyProduction } from './actions/shopify-production.ts';
import { shopifyBulk } from './actions/shopify-bulk.ts';
import { completeFromStock } from './actions/complete-from-stock.ts';
import { replStatus } from './actions/repl-status.ts';
import { projOverrides } from './actions/proj-overrides.ts';
import { purchaseOrders } from './actions/purchase-orders.ts';
import { packingLists } from './actions/packing-lists.ts';
import { shopifyMarks } from './actions/shopify-marks.ts';
import { creatorOrders } from './actions/creator-orders.ts';
import { reportSavesA } from './actions/report-saves-a.ts';
import { reportSavesB } from './actions/report-saves-b.ts';
import { reportReads } from './actions/report-reads.ts';
import { fbaList } from './actions/fba-lists.ts';
import { fbaPlan, boxesChanged } from './fba-pack-page.ts';
import { fbaDispatch } from './actions/fba-dispatch.ts';
import { greigePo } from './actions/greige-po.ts';
import { greigeStore } from './actions/greige-store.ts';
import { greigeCut } from './actions/greige-cut.ts';
import { greigeLedger } from './actions/greige-ledger.ts';
import { accessoryMovement, saveAccessoryItem, importAccessories } from './actions/accessories.ts';
import type { JobWorkPage } from './job-work-page.ts';
type JwDepsPage = Pick<JobWorkPage, 'skuOf' | 'orderCapErr' | 'materials'>;

/* actions that need ONE database transaction as the person (the direct link); without it they say they are off */
const TX_ACTIONS: Record<string, (email: string, p: any, deps: any) => Promise<any>> = {
  'ppc-plan': savePpcPlan, 'place-vendor-order': placeVendorOrder, 'accept-printer-delivery': acceptPrinterDelivery,
  'qc-pass': qcPass, 'job-work-correction': jobWorkCorrection, 'freeze-payout': freezePayout,
  // 8 Dec: people and pay (built, not yet called by any page)
  'log-extra-hours': logExtraHours, 'edit-extra-hours': editExtraHours, 'authorise-extra-hours': authoriseExtraHours,
  'decide-printer-rate': decidePrinterRate, 'approve-all-printer-rates': approveAllPrinterRates, 'delete-printer-rate': deletePrinterRate,
  'save-employee': saveEmployee, 'save-pay-rate': savePayRate, 'set-advance': setAdvance,
  'mark-attendance': markAttendance,
  'fg-transfer-to-store': transferToStore, 'fg-count-transfer': countOrReturnTransfer, 'fg-opening-stock': addOpeningStock,
  'fg-stock-entry': stockEntry, 'fg-change': fgChange, 'fg-correction': fgCorrection, 'fg-over-review': fgOverReview, 'fg-fba-repeat': fbaRepeat, 'issue-custom-job-work': issueCustomJobWork, 'fg-release': releaseHeld, 'fg-scan': fgScan, 'fg-excel': fgExcel, 'fg-custom-issue': issueForWebOrder,
  'master-database': masterDatabase,
  // 9 Dec: masters (built, not yet called by any page)
  'recipes': recipes, 'sku-codes': skuCodes, 'master-import': masterImport, 'sku-rename': skuRename, 'asin-consumption': asinConsumption,
  'fabric-master': fabricMaster, 'master-lists': masterLists, 'custom-skus': customSkus, 'vendor-master': vendorMaster, 'printer-rate-edit': printerRateEdit,
  // 9 Dec: Phase 4 shop floor + Shopify (built, not yet called by any page)
  'cutting': cutting, 'press-edit': pressEdit, 'qc-alteration': qcAlteration, 'shopify-production': shopifyProduction, 'shopify-bulk': shopifyBulk, 'complete-from-stock': completeFromStock,
  // 9 Dec: Phase 5, Firestore-held data moved to ERP registers (built, not yet called by any page, nothing copied)
  'repl-status': replStatus, 'proj-overrides': projOverrides, 'purchase-orders': purchaseOrders, 'packing-lists': packingLists, 'shopify-marks': shopifyMarks, 'creator-orders': creatorOrders,
  // 9 Dec: Phase 6 reports (built, not yet called by any page)
  'report-saves-a': reportSavesA, 'report-saves-b': reportSavesB, 'report-reads': reportReads,
  'fba-list': fbaList,
  'fba-dispatch': fbaDispatch,
  'greige-po': greigePo, 'greige-store': greigeStore, 'greige-cut': greigeCut, 'greige-ledger': greigeLedger,
  'accessory-movement': accessoryMovement, 'save-accessory-item': saveAccessoryItem, 'import-accessories': importAccessories,
  'issue-job-work': issueJobWork, 'receive-job-work': receiveJobWork, 'edit-job-work': editJobWork, 'delete-job-work': deleteJobWork,
};
/** the actions that read the page's lookups through their own transaction (qcTook, recycle; skuOf / orderCapErr / materials not ported) */
const JOB_WORK_DEPS = new Set(['job-work-correction', 'issue-job-work', 'issue-custom-job-work', 'receive-job-work', 'edit-job-work', 'delete-job-work']);
// 9 Dec Phase 4: shop-floor actions that read the page's own lookups (cutGuard, belowIssued, issueGuard, materials, lineState, flowOwns,
// pcsPerPack, scrapOrderOf, employeeOf, qcDirect) from d.jobWorkPage; without them they refuse in plain words
const SHOP_FLOOR_DEPS = new Set(['cutting', 'press-edit', 'qc-alteration', 'shopify-production', 'shopify-bulk', 'packing-lists', 'creator-orders']);
export const TX_ACTION_NAMES = Object.keys(TX_ACTIONS);

/** sections an old "repl: true, no list" account gets; only the ones a server action checks matter here */
const ERP_ALL_SECTIONS = ['qc', 'pbase', 'flppc', 'hr', 'fba', 'gdesk', 'gdled', 'gdledit', 'gdappr', 'gdcut', 'gdpo', 'gdpoappr', 'rep', 'pa', 'ka'] as const;

/** A person's rights, read by the server with its own key — never taken from the page. null = cannot tell. */
export async function permsOf(d: DoorDeps, email: string): Promise<{ admin?: boolean; soApprove?: boolean; vreqApprove?: boolean; vendor?: boolean; [right: string]: unknown } | null> {
  if (!d.rules) return null;
  const e = String(email || '').toLowerCase();
  if (e === SUPERUSER) return { admin: true };
  // the same document the ERP page reads at sign-in (core/auth.js: Firestore perms/<email>, now in ERP data)
  const p: any = d.rules.fsDoc ? await d.rules.fsDoc('perms', e) : null;
  const vendor = d.rules.isVendor ? await d.rules.isVendor(e) : false;
  // every switch in the document as true/false only (an action reads the ones it needs); vendor is always the server's own look
  const flags: Record<string, boolean> = {};
  if (p && typeof p === 'object') for (const [k, v] of Object.entries(p)) if (typeof v === 'boolean') flags[k] = v === true;
  // the ERP sections this person may use, worked out as the ERP page does (core/auth.js:76-83): perms.replTabs; empty
  // list + repl=true → every section (old accounts). NOT perms.tabs — that is the Sellora side's list. (3 Dec review)
  const rt = Array.isArray(p?.replTabs) ? p.replTabs.filter((t: unknown) => typeof t === 'string').slice(0, 200) : [];
  const tabs = rt.length ? rt : (p?.repl === true ? [...ERP_ALL_SECTIONS] : []);
  return { ...flags, tabs, replTabs: rt, admin: p?.admin === true, soApprove: p?.soApprove === true, vreqApprove: p?.vreqApprove === true, vendor };
}
import type { DbLike } from '../lib/db.ts';

/** The owner: always admin, as in the ERP page (core/auth.js) and firestore.rules. ONE name for it in the backend
 *  (rules-biz/access.ts OWNER_EMAIL), so the door and the access rules can never disagree. */
export const SUPERUSER = OWNER_EMAIL;

/** The rules' look at ERP data through the server key: a record as it is now, and "is this person an admin". */
export function rulesFromDb(core: DbLike): NonNullable<DoorDeps['rules']> {
  return {
    getRecord: path => core.rpc('rt_value', { p_path: path }),
    // 3 Dec (review): "admin" comes from ONE place — the perms document the ERP itself reads at sign-in (was: pt_perms
    // here and the perms document in permsOf, which could disagree)
    isAdmin: async email => {
      const e = String(email || '').toLowerCase();
      if (!e) return false;
      if (e === SUPERUSER) return true;
      const perm: any = await core.rpc('fs_get', { p_coll: 'perms', p_id: e });
      return perm?.admin === true;
    },
    fsDoc: (coll, id) => core.rpc('fs_get', { p_coll: coll, p_id: id }),
    isVendor: async email => {
      const e = String(email || '').trim();
      if (!e) return false;
      return (await core.rpc('rt_value', { p_path: 'pt_vendorByEmail/' + e.replace(/\./g, ',') })) != null;
    },
  };
}

export const ERP_SUPABASE_URL = 'https://xkpktnsdmpkwaingvdbd.supabase.co';
/** The publishable key: made for browsers, not a secret (it is in every ERP page today). */
export const ERP_PUBLISHABLE_KEY = 'sb_publishable_niq2DDjeCaqJl3_ccv0vtQ_BS8bqQ2Q';

export interface DoorDeps {
  verifyIdToken: (token: string) => Promise<string | null>;
  /** The server's own look at ERP data, for the rules (needs the server key). Without it, no rules are checked. */
  rules?: { getRecord: (path: string) => Promise<unknown>; isAdmin: (email: string) => Promise<boolean>; isVendor?: (email: string) => Promise<boolean>;
    /** one Firestore-style document as ERP data holds it (perms/<email>), read with the server key */
    fsDoc?: (coll: string, id: string) => Promise<unknown> };
  /** ERP_RULES: 'notes' (default) = the business rules (month lock, required, ranges, add-only …) are logged and never stop a save;
   *  'enforce' = a save they refuse is refused, in plain words, and a rule check that cannot finish refuses too. Needs `rules`. */
  ruleMode?: 'notes' | 'enforce';
  /** ERP_ACCESS: 'off' (default) = the server does not ask the access rules; 'notes' = it asks and logs where it disagrees with
   *  the database; 'enforce' = it refuses first, in plain words. Needs `rules` (its getRecord and fsDoc). */
  accessMode?: AccessMode;
  fetch?: typeof fetch;
  /** remembers action answers by requestId so a repeated request writes nothing twice */
  repeat?: RepeatGuard;
  /** a speed limit per signed-in person (requests a minute) */
  perPerson?: RateLimiter;
  url?: string;
  /** one database transaction as the signed-in person (PgDb.tx); actions that must be all-or-nothing need it */
  tx?: <T>(work: (sql: import('../lib/pg.ts').Sql) => Promise<T>, asEmail: string) => Promise<T>;
  /** the page's own Job Work checks (erp/job-work-page.ts): without it an issue, a raised issued figure or a changed SKU is refused */
  fgEntry?: Partial<import('./fg-entry-page.ts').FgEntryChecks>;
  /** the FBA lists' own limits, from the page's code (fba-list-page.ts); without them a list can be packed and cancelled, not made or shipped */
  fbaLists?: Partial<import('./fba-list-page.ts').FbaChecks>;
  jobWorkPage?: { skuOf: JwDepsPage['skuOf']; orderCapErr: JwDepsPage['orderCapErr']; materials: JwDepsPage['materials'];
    /** step 2b: the cutting entry's checks (cutting) and the Shopify bulk cut / issue (shopify-bulk takes cutGuardExtra as its cutGuard) */
    cutGuard?: (sql: import('../lib/pg.ts').Sql, orderNo: string, sku: string, pieces: number, exclId: string) => Promise<string>;
    cutGuardExtra?: (sql: import('../lib/pg.ts').Sql, orderNo: string, sku: string, pieces: number, extra: boolean) => Promise<string>;
    belowIssued?: (sql: import('../lib/pg.ts').Sql, orderNo: string, sku: string, exclId: string, pcs: number) => Promise<string>;
    issueGuard?: (sql: import('../lib/pg.ts').Sql, orderNo: string, sku: string, pieces: number, extra: boolean) => Promise<string>;
    qcDirect?: (sql: import('../lib/pg.ts').Sql, orderNo: string, sku: string) => Promise<boolean>;
    /** step 2c */
    lineState?: (sql: import('../lib/pg.ts').Sql, orderNo: string, sku: string) => Promise<import('./actions/shopify-bulk.ts').LineState>;
    printerSku?: (sql: import('../lib/pg.ts').Sql, sku: string) => Promise<boolean>;
    /** step 2g: the order lines a packing list is packed against */
    orderLines?: (sql: import('../lib/pg.ts').Sql, scan: any) => Promise<any[]>;
    /** step 2f: the fabric SKUs the catalogue builds (fabric-master) */
    builtSkus?: () => Promise<Iterable<string> | null | undefined>;
    /** step 2e: "the SKU is in the Amazon listings register" (creator orders) */
    fbaHas?: (sql: import('../lib/pg.ts').Sql, sku: string) => Promise<boolean>;
    /** step 2d: the order line (complete-from-stock's lineOf), "an open line exists" (fg-custom-issue's lineOf), and the look-alike guess (custom-skus) */
    orderLine?: (orderNo: string, sku: string) => Promise<import('./actions/complete-from-stock.ts').CfsLine | null>;
    lineOpen?: (sql: import('../lib/pg.ts').Sql, orderNo: string, sku: string) => Promise<boolean>;
    guessOf?: (sql: import('../lib/pg.ts').Sql, sku: string) => Promise<{ articleType?: string; subtype?: string; color?: string; size?: string } | null>;
    scrapOrderOf?: (sql: import('../lib/pg.ts').Sql, sku: string) => Promise<string>;
    employeeOf?: (sql: import('../lib/pg.ts').Sql, type: string, name: string) => Promise<string | null>;
  };
  log?: (line: object) => void;
  now?: () => number;
}

type Out = { ok: true; [k: string]: unknown } | { ok: false; error: string };

async function asPerson(d: DoorDeps, token: string, fn: string, args: object): Promise<unknown> {
  const f = d.fetch || fetch;
  const r = await f(`${d.url || ERP_SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: ERP_PUBLISHABLE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      'Content-Profile': 'core', 'Accept-Profile': 'core' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(15_000),   // a stuck database never holds the request (or its repeat guard) for ever
  });
  const text = await r.text();
  if (!r.ok) {
    let msg = text;
    try { msg = JSON.parse(text).message || text; } catch { /* plain text */ }
    throw new Error(String(msg || `database ${r.status}`).slice(0, 300));
  }
  return text ? JSON.parse(text) : null;
}

/** Handle one door request. Never throws. */
export async function erpDoor(d: DoorDeps, action: string, rawBody: string): Promise<Out> {
  const now = d.now || Date.now;
  const t0 = now();
  let p: any;
  try { p = JSON.parse(rawBody || '{}'); } catch { return { ok: false, error: 'Body was not JSON.' }; }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { ok: false, error: 'Body was not JSON.' };

  const token = String(p.idToken || '');
  const email = token ? await d.verifyIdToken(token).catch(() => null) : null;
  if (!email) return { ok: false, error: 'Sign in again — the server could not confirm who you are.' };
  if (d.perPerson && !d.perPerson.take(email.toLowerCase())) {
    d.log?.({ door: action, who: email, ok: false, error: 'speed limit' });
    return { ok: false, error: 'Too many requests from your account in the last minute — wait a moment and try again.' };
  }

  // RULES: look before saving (the old record is needed). Notes mode (default): at most 2 s, logged, never stops the save.
  // ERP_RULES=enforce: the checker must finish (5 s); a save the rules refuse is refused in plain words, and a checker that
  // fails or times out refuses too (nothing is saved on a guess). Needs d.rules; without it enforce refuses.
  const enforceRules = d.ruleMode === 'enforce';
  const noteRules = async (changes: any[], screen: unknown) => {
    if (!d.rules) { if (enforceRules) throw new Error('The rules cannot be checked on this server, so nothing was saved.'); return; }
    if (!enforceRules) {
      const check = checkSave(email, changes, { ...d.rules, now: now() })
        .then(notes => notes.forEach(n => d.log?.({ ruleNote: n.rule, who: email, path: n.path, detail: n.detail, screen })))
        .catch(e => d.log?.({ ruleNote: 'checker_error', who: email, detail: String((e as Error)?.message || e).slice(0, 200) }));
      await Promise.race([check, new Promise(r => setTimeout(r, 2000))]);
      return;
    }
    let notes;
    try {
      notes = await Promise.race([checkSave(email, changes, { ...d.rules, now: now() }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('the rule check took too long')), 5000))]);
    } catch (e) {
      d.log?.({ ruleNote: 'checker_error', who: email, detail: String((e as Error)?.message || e).slice(0, 200), screen });
      throw new Error('The rules could not be checked just now, so nothing was saved. Try again in a moment.');
    }
    notes.forEach(n => d.log?.({ ruleNote: n.rule, who: email, path: n.path, detail: n.detail, screen, enforced: REFUSING.has(n.rule) }));
    const bad = notes.filter(n => REFUSING.has(n.rule));
    if (bad.length) throw new Error(refusalText(bad));
  };
  // ACCESS: the server's own look at who may save / read this path (access.ts), before the database is asked. See access-gate.ts.
  const accessMode: AccessMode = d.accessMode || 'off';
  const accessSave = async (changes: any[], screen: unknown) => {
    if (accessMode === 'off') return;
    if (!d.rules) { if (accessMode === 'enforce') throw new Error('Your access cannot be checked on this server, so nothing was saved.'); return; }
    const refused = await accessRefusals(email, changes, d.rules).catch(() => [{ path: '', why: 'Your access could not be checked just now.' }]);
    if (!refused.length) return;
    refused.slice(0, 5).forEach(r => d.log?.({ accessNote: 'save', who: email, path: r.path, why: r.why, screen, enforced: accessMode === 'enforce' }));
    if (accessMode === 'enforce') throw new Error(accessRefusalText(refused));
  };

  try {
    let out: Out;
    if (action.startsWith('action/')) {
      const name = action.slice(7);
      const deps = { asPerson: (fn: string, args: object) => asPerson(d, token, fn, args), now, beforeSave: (ch: any[]) => noteRules(ch, 'server · ' + name) };
      const off = () => Promise.reject(new Error(`"${name}" is not switched on on this server.`));
      const txDeps = d.tx ? { tx: d.tx, now, beforeSave: deps.beforeSave, perms: (e: string) => permsOf(d, e) } : null;
      const go = name === 'rfd-challan' ? (txDeps ? () => makeRfdChallan(email, p, txDeps).then(r => ({ ok: true as const, no: r.no, lines: r.lines, repeat: r.repeat })) : off)
        : name === 'receive-challan' ? () => receiveOnChallan(email, p, deps)
        : name === 'approve-sales-order' ? (txDeps ? () => approveSalesOrder(email, p, txDeps) : off)
        : name === 'approve-vendor-order' ? (txDeps ? () => approveVendorOrder(email, p, txDeps) : off)
        // one database transaction as this person (the direct link); without it the action says it is off
        : name === 'due-receive' ? (d.tx ? () => dueReceive(email, p, { tx: d.tx!, now }) : () => Promise.reject(new Error('Due receive is not switched on on this server.')))
        : TX_ACTIONS[name] ? (d.tx ? () => TX_ACTIONS[name](email, p, { tx: d.tx!, now, perms: (e: string) => permsOf(d, e),
            // job-work-correction only: the page lookups it reads through its own transaction (skuOf / orderCapErr not ported)
            ...(JOB_WORK_DEPS.has(name) ? { ...jobWorkDeps(email, now), ...(d.jobWorkPage || {}) } : {}),
            ...(SHOP_FLOOR_DEPS.has(name) ? { ...(d.jobWorkPage || {}), ...(name === 'shopify-bulk' && d.jobWorkPage?.cutGuardExtra ? { cutGuard: d.jobWorkPage.cutGuardExtra } : {}) } : {}),
            // step 2e: the packing list's FBA lookups (read and write the FBA list in its own transaction); with the page lookups only
            ...(name === 'packing-lists' && d.jobWorkPage ? { fbaPlan, boxesChanged, ...(d.jobWorkPage.orderLines ? { orderLines: d.jobWorkPage.orderLines } : {}) } : {}),
            ...(name === 'complete-from-stock' && d.jobWorkPage?.orderLine ? { lineOf: d.jobWorkPage.orderLine } : {}),
            ...(name === 'fg-custom-issue' && d.jobWorkPage?.lineOpen ? { lineOf: d.jobWorkPage.lineOpen } : {}),
            ...(name === 'fabric-master' && d.jobWorkPage?.builtSkus ? { builtSkus: d.jobWorkPage.builtSkus } : {}),
            ...(name === 'custom-skus' && d.jobWorkPage?.guessOf ? { guessOf: d.jobWorkPage.guessOf } : {}),
            // the stock entry's order checks (and, when given, its store-share refusal); without them it refuses in plain words
            ...(name === 'fg-stock-entry' || name === 'fg-change' || name === 'fg-correction' || name === 'fg-fba-repeat' || name === 'fg-scan' || name === 'fg-excel' || name === 'fg-custom-issue' || name === 'complete-from-stock' ? (d.fgEntry || {}) : {}), ...(name === 'fba-list' || name === 'fba-dispatch' ? (d.fbaLists || {}) : {}) })
          : () => Promise.reject(new Error(`"${name}" is not switched on on this server.`)))
        : null;
      if (!go) return { ok: false, error: `The door has no "${action}".` };
      const id = `${email}|${name}|${String(p.requestId || '')}`;
      const first = d.repeat?.get(id, now());
      if (first) { d.log?.({ door: action, who: email, repeat: true }); return (await first) as Out; }
      const run = go();
      if (p.requestId) d.repeat?.set(id, now(), run);
      try { out = await run; } catch (e) { d.repeat?.forget(id); throw e; }   // a failed try may be sent again
    } else if (action === 'save') {
      if (!Array.isArray(p.changes) || !p.changes.length) return { ok: false, error: 'Nothing to save (changes must be a list).' };
      await accessSave(p.changes, p.screen);
      await noteRules(p.changes, p.screen);
      const saved = await asPerson(d, token, 'rt_save', { p_changes: p.changes, p_screen: p.screen ? String(p.screen).slice(0, 60) : null });
      out = { ok: true, saved };
    } else if (action === 'read') {
      if (typeof p.path !== 'string' || !p.path.trim()) return { ok: false, error: 'Which list? (path is missing)' };
      if (accessMode !== 'off' && d.rules) {
        const why = await accessReadRefusal(email, p.path, d.rules).catch(() => 'Your access could not be checked just now.');
        if (why) {
          d.log?.({ accessNote: 'read', who: email, path: String(p.path).slice(0, 120), why, enforced: accessMode === 'enforce' });
          if (accessMode === 'enforce') throw new Error(why);
        }
      } else if (accessMode === 'enforce') throw new Error('Your access cannot be checked on this server.');
      const value = await asPerson(d, token, 'rt_get', {
        p_path: p.path, p_order_by: p.orderBy ?? null, p_equal_to: p.equalTo ?? null, p_limit_last: p.limitLast ?? null,
      });
      out = { ok: true, value };
    } else {
      return { ok: false, error: `The door has no "${action}".` };
    }
    d.log?.({ door: action, who: email, ok: true, ms: now() - t0, n: action === 'save' ? p.changes.length : undefined });
    return out;
  } catch (e) {
    // the full text stays in the log; the browser gets a plain sentence (and, for an inside error, only a reference)
    const full = String((e as Error)?.message || e).slice(0, 500);
    const shown = publicError(full);
    d.log?.({ door: action, who: email, ok: false, ms: now() - t0, error: full, ref: shown.ref });
    return { ok: false, error: shown.error };
  }
}
