// ACCESS RULES — who may read or save which ERP path. PURE functions: no database, no network.
//
// Two rule sets decide today, and this file copies both exactly:
//   (A) Realtime-DB lists "pt_*/…": Pricing-App/database.rules.json, mirrored in SQL as core.rt_can_save / core.rt_can_read
//       (ERP-DB/sql/rt_rights_refresh.sql). Every rule from the top of the path down to the target is tried; any one
//       that passes allows (Firebase's "a grant cannot be taken back lower down").
//   (B) Firestore "<collection>/<doc>": Pricing-App/firestore.rules, mirrored in SQL as core.fs_can (ERP-DB/sql/fs_rights.sql).
//       Every match block that fits the path is tried; any one that passes allows. Default deny.
// Page checks (r1-roles, perms.t / perms.r in the browser) only hide screens. They are NOT copied here.
//
// The caller fetches the records the rules look at and passes them in ctx:
//   rtPerms = pt_perms/<k>, vendor = pt_vendorByEmail/<vk>, fsPerms = Firestore perms/<email as typed, trimmed>.
// oldValue (Realtime DB) = the record at the SECOND level, "<list>/<id>" — that is what the SQL reads (rt_value(s[1:2])).
// newValue = the value written at the exact path. null/undefined = delete.
// oldValue/newValue (Firestore) = the document before / after. old null = create, new null = delete.

export const OWNER_EMAIL = 'ravi@thefabricrush.com';

export interface AccessCtx {
  email: unknown;
  rtPerms?: unknown;
  fsPerms?: unknown;
  vendor?: unknown;
  /** 'firestore' (default) = firestore.rules as deployed. 'erp-sql' = core.fs_can as installed in ERP data, which has NO rule for creatorOrders (it lists empty there).
   *  (The replTabs value 'shopbkt' is in both since 12 Dec.) */
  fsVariant?: 'firestore' | 'erp-sql';
}

export interface AccessAnswer { ok: boolean; why: string }

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: Json, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);
const absent = (v: unknown): boolean => v === null || v === undefined;

const WHY = {
  signedOut: 'Not signed in.',
  badPath: 'The path is missing or not valid.',
  noRule: 'No rule allows this path.',
  admin: 'Only an admin can change this.',
  adminRead: 'Only an admin can open this.',
  vendorRead: 'Vendors cannot open staff lists.',
  vendorWrite: 'Vendors cannot change staff lists.',
  otherVendor: 'This order belongs to another vendor.',
  notVendorOwner: 'Only the vendor who owns this branch can open it.',
  noRecord: 'Your login has no access record.',
  hrPending: 'Only Pending rate rows may be changed by HR.',
  ownOnly: 'You may open only your own record.',
  pinShape: 'A PIN record must keep its changedAt field.',
  never: 'Nobody may change this from the app.',
  tab: (t: string) => `Your access has no '${t}' screen.`,
  right: (r: string) => `Your access has no '${r}' right.`,
  repl: 'Your Replenishment access does not cover this.',
  creatorCreate: "A new creator order needs reference = its id (ERP-CC-…), source 'team' and status 'New'.",
  creatorUpdate: 'The reference and the source of a creator order cannot change.',
  creatorDelete: 'An order already sent to Amazon cannot be deleted. Set it Cancelled instead.',
};

// ── KEYS (Firebase's own oddity: only the FIRST dot becomes a comma) ─────────────────────────────────────────────
export function emailKeys(email: unknown): { em: string; eml: string; k: string; vk: string } | null {
  if (typeof email !== 'string') return null;
  const em = email.trim();
  if (!em) return null;
  const eml = em.toLowerCase();
  return { em, eml, k: eml.replace('.', ','), vk: em.replace('.', ',') };
}

/** core.rtr_with: the record after writing `val` at `segs` below `base`. An empty object counts as no record. */
export function rtrWith(base: unknown, segs: string[], val: unknown): unknown {
  if (segs.length === 0) return absent(val) ? null : val;
  const b: Json = isObj(base) ? { ...base } : {};
  const head = segs[0] as string;
  const r = rtrWith(b[head], segs.slice(1), val);
  if (absent(r)) delete b[head]; else b[head] = r;
  return Object.keys(b).length === 0 ? null : b;
}

// ═════════════════════════════ (A) REALTIME DATABASE ═════════════════════════════

interface RtState {
  eml: string; k: string; vk: string;
  perm: unknown; vend: unknown;
  owner: boolean; admin: boolean; staff: boolean; isVendor: boolean;
}

type RtCond =
  | { k: 'admin' }
  | { k: 'adminOr'; t: string[]; r: string[] }          // admin || t.x || r.y
  | { k: 'tabRead'; t: string[]; r: string[] }          // !vendor && (admin || t.x || r.y)
  | { k: 'snv' }                                        // staff && !vendor (the "default write")
  | { k: 'snvOr'; r: string[] }                         // snv || admin || r.y  (pt_sync/pt_masterDB, pt_sync/pt_masters)
  | { k: 'vendorCode' }                                 // vendorByEmail.code === $code
  | { k: 'ownVk' }                                      // $emailKey === vk
  | { k: 'ownVkChangedAt' }                             // $emailKey === vk && record after the write has changedAt
  | { k: 'hrPending' }                                  // t.hr && old Pending (or none) && new Pending (or none)
  | { k: 'snvOwnK' };                                   // snv && $emailKey === k

interface RtNode {
  read?: RtCond;
  write?: RtCond;
  children?: Record<string, RtNode>;
  wild?: { name: string; node: RtNode };
}

const words = (s: string): string[] => s.split(/\s+/).filter(Boolean);
const FLOW = 'fgacc flacc flchl flcut fldem flppc flraw flwip gdappr gdesk gdled gdledit';
const WIDE = `acc adj att cx fab fba fgi ${FLOW} hr india ka mst ord pa palloc pbase pcut pmdb ppress prod qc qcalt qcret rep repl rfd shop shopprod shpacc so vlog vord vpview vreq`;

const ADMIN: RtCond = { k: 'admin' };
const SNV: RtCond = { k: 'snv' };
const tr = (tabs: string, rights = ''): RtCond => ({ k: 'tabRead', t: words(tabs), r: words(rights) });
const ao = (tabs: string, rights = ''): RtCond => ({ k: 'adminOr', t: words(tabs), r: words(rights) });
const snvList = (read: RtCond): RtNode => ({ read, write: SNV });
const byCode = (read: RtCond): RtNode => ({ read, write: SNV, wild: { name: '$code', node: { read: { k: 'vendorCode' }, write: { k: 'vendorCode' } } } });

const R_WIDE = tr(WIDE, 'empEdit');
const R_FAB = tr(`fab ${FLOW} shpacc vpview`);
const R_FLOW = tr(`${FLOW} shpacc vpview`);
const R_FLOW_PALLOC = tr(`${FLOW} palloc shpacc vpview`);
const R_FGI = tr(`fba ${FLOW} fgi ord shopprod shpacc vpview`);
const R_QCCHECKS = tr(`${FLOW} ord qc qcalt qcret rep shopprod shpacc vpview`, 'mdbEdit');
const R_SHPBOARD = tr('ord shopify shopprod shpacc');

/** database.rules.json as a tree. Named children win over the $wildcard, as in Firebase. */
export const RT_RULES: RtNode = {
  children: {
    pt_perms: { read: ADMIN, write: ADMIN },
    pt_payoutFreezes: { read: tr('hr'), write: ADMIN },
    pt_poSettings: { read: R_FAB, write: ADMIN },
    pt_kaTargets: { read: tr('ka pa'), write: ADMIN },
    pt_printerRates: { read: tr('hr'), write: ao('', 'rateApprove'), wild: { name: '$id', node: { write: { k: 'hrPending' } } } },
    pt_rateList: { read: tr('hr ka pa'), write: ao('hr') },
    pt_advances: { read: tr('hr'), write: ao('hr') },
    pt_empList: { read: tr(`att ${FLOW} hr ka ord pa pbase qc qcalt qcret shopprod shpacc vpview`, 'empEdit'), write: ao('hr', 'empEdit') },
    pt_masterDB: { read: R_WIDE, write: ao('', 'mdbEdit prodEdit') },
    pt_storeLedger: { read: R_FAB, write: ao('', 'prodEdit') },
    pt_storeChecks: { read: R_FAB, write: ao('', 'prodEdit') },
    pt_masters: {
      read: R_WIDE,
      children: {
        accessories: { write: ao('', 'accEdit') },
        ruffleRule: { write: ao('', 'prodEdit') },
        printRule: { write: ao('', 'prodEdit') },
        recipe: { write: ao('', 'mdbEdit') },
        skuCode: { write: ao('', 'mdbEdit') },
      },
      wild: { name: '$list', node: { write: ADMIN } },
    },
    pt_vendorByEmail: { read: tr('vend vpview'), write: ADMIN, wild: { name: '$emailKey', node: { read: { k: 'ownVk' } } } },
    pt_loginDir: { read: ADMIN, write: ADMIN },
    pt_vendorMap: { read: tr(`adj fab ${FLOW} hr ord rfd shopprod shpacc vend vlog vord vpview vreq`), write: ao('', 'vreqApprove') },
    pt_vendorPin: { read: tr('vend vpview'), write: ADMIN, wild: { name: '$emailKey', node: { read: { k: 'ownVk' }, write: { k: 'ownVkChangedAt' } } } },
    pt_vendorOrders: byCode(tr(`adj fab ${FLOW} hr ka ord pa palloc pmdb rfd shopprod shpacc vend vlog vord vpview vreq`, 'mdbEdit')),
    pt_vendorChallans: byCode(tr('flchl vlog vord vpview')),
    pt_rfdStock: byCode(tr(`${FLOW} rfd shpacc vend vpview`)),
    pt_baseData: snvList(R_WIDE),
    pt_baseDone: snvList(R_WIDE),
    pt_cuttingData: snvList(R_WIDE),
    pt_pressInventory: snvList(R_WIDE),
    pt_orderBook: snvList(R_WIDE),
    pt_customSkus: snvList(tr(`adj ${FLOW} ord pmdb shop shopprod shpacc so vpview`, 'mdbEdit')),
    pt_fabInvLedger: snvList(R_FAB),
    pt_qcChecks: snvList(R_QCCHECKS),
    pt_qcIssuance: snvList(tr(`${FLOW} ord qc qcalt qcret shopprod shpacc vpview`, 'mdbEdit')),
    pt_extraHours: snvList(tr('hr', 'empEdit')),
    pt_salesOrders: snvList(tr('adj india ord prod repl shopprod shpacc so vord vreq', 'mdbEdit')),
    pt_sync: {
      children: {
        pt_orderBook: snvList(R_WIDE),
        pt_masterDB: { read: R_WIDE, write: { k: 'snvOr', r: words('mdbEdit prodEdit') } },
        pt_cuttingData: snvList(R_WIDE),
        pt_pressInventory: snvList(R_WIDE),
        pt_shopProd: snvList(R_WIDE),
        pt_masters: { read: R_WIDE, write: { k: 'snvOr', r: words('accEdit prodEdit mdbEdit') } },
        pt_cuttingFreezes: snvList(R_WIDE),
        pt_qcChecks: snvList(R_QCCHECKS),
        _reset: { read: SNV, write: SNV },
      },
    },
    pt_dataMeter: { read: ADMIN, wild: { name: '$day', node: { wild: { name: '$emailKey', node: { write: { k: 'snvOwnK' } } } } } },
    pt_vendorOrderReqs: snvList(tr('vreq')),
    pt_obDeleteReqs: snvList(tr('adj ord shopprod shpacc so')),
    pt_fgiCorrReqs: snvList(R_FGI),
    pt_jwCorrReqs: snvList(tr(`acc adj att cx fab fba ${FLOW} fgi hr mst ord pbase pcut ppress qc qcalt qcret rep rfd shopprod shpacc so vlog vord vpview vreq`, 'empEdit')),
    pt_accLedger: snvList(tr(`acc att ${FLOW} ka ord pa pbase qc qcalt qcret shopprod shpacc vpview`, 'mdbEdit')),
    pt_accReserve: snvList(R_FLOW),
    pt_amzListings: snvList(R_FGI),
    pt_approvals: snvList(tr(`acc adj att cx fab fba ${FLOW} fgi hr ka mst ord pa palloc pbase pcut ppress qc qcalt qcret rep rfd shop shopprod shpacc so vlog vord vpview vreq`, 'empEdit')),
    pt_articleLevel: snvList(tr('ka pa')),
    pt_attend: snvList(tr('att ka pa')),
    pt_blockHave: snvList(R_FLOW_PALLOC),
    pt_blockNeed: snvList(R_FLOW_PALLOC),
    pt_colorGroups: snvList(R_FLOW_PALLOC),
    pt_cutRequired: snvList(tr('ord shopprod shpacc')),
    pt_cuttingFreezes: snvList(R_WIDE),
    pt_cxOrders: snvList(tr('cx')),
    pt_ehFreezes: snvList(tr('hr')),
    pt_fgiLedger: snvList(tr(`cx fba ${FLOW} fgi ord rep shopprod shpacc vpview`, 'mdbEdit')),
    pt_fgiSettings: snvList(R_FGI),
    pt_flowChallans: snvList(R_FLOW),
    pt_flowDemand: snvList(R_FLOW),
    pt_flowFgSend: snvList(R_FLOW),
    pt_flowPrintOrders: snvList(R_FLOW),
    pt_flowRev: snvList(R_FLOW),
    pt_flowTest: snvList(R_FLOW),
    pt_fnskuMap: snvList(R_FGI),
    pt_gdTest: snvList(tr('flacc flchl flcut fldem flppc flraw flwip gdappr gdesk gdled gdledit')),
    pt_greigePOs: snvList(R_FAB),
    pt_issueRecipients: snvList(R_FGI),
    pt_listingAlerts: snvList(R_FGI),
    pt_orderAlerts: snvList(tr('ord shopprod so')),
    pt_ppc: snvList(R_FLOW),
    pt_pressFreezes: snvList(tr('ppress')),
    pt_printers: snvList(R_FLOW_PALLOC),
    pt_qcReturns: snvList(tr(`${FLOW} qc qcalt qcret shpacc vpview`)),
    pt_rfdDecisions: snvList(tr(`fab ${FLOW} rfd shpacc vpview`)),
    pt_shopProd: snvList(R_WIDE),
    pt_shpBoardPress: snvList(R_SHPBOARD),
    pt_shpBoardShip: snvList(R_SHPBOARD),
    pt_shpBoardTest: snvList(R_SHPBOARD),
    pt_skuImages: snvList(tr(`${WIDE} vend`, 'empEdit')),
    pt_skuPriority: snvList(tr('ord pmdb shopprod shpacc', 'mdbEdit')),
    pt_teamSize: snvList(tr('ka pa')),
    pt_waTemplates: snvList(tr('pbase')),
    pt_whatsappCutoffDate: snvList(tr('pbase')),
  },
  wild: { name: '$other', node: { read: ADMIN, write: SNV } },
};

function rtState(keys: { eml: string; k: string; vk: string }, ctx: AccessCtx): RtState {
  const perm = absent(ctx.rtPerms) ? null : ctx.rtPerms;
  const vend = absent(ctx.vendor) ? null : ctx.vendor;
  const owner = keys.eml === OWNER_EMAIL;
  const admin = owner || (isObj(perm) && perm['admin'] === true);
  return { ...keys, perm, vend, owner, admin, staff: owner || perm !== null, isVendor: vend !== null };
}

const flag = (st: RtState, group: 't' | 'r', name: string): boolean => {
  if (!isObj(st.perm)) return false;
  const g = st.perm[group];
  return isObj(g) && g[name] === true;
};
const anyFlag = (st: RtState, t: string[], r: string[]): boolean => t.some((x) => flag(st, 't', x)) || r.some((x) => flag(st, 'r', x));
const statusPending = (v: unknown): boolean => absent(v) || (isObj(v) && v['status'] === 'Pending');

interface RtEval { segs: string[]; level: number; seg: string; write: boolean; old: unknown; nu: unknown }

function evalRt(c: RtCond, st: RtState, e: RtEval): AccessAnswer {
  const yes: AccessAnswer = { ok: true, why: '' };
  const no = (why: string): AccessAnswer => ({ ok: false, why });
  const snvWhy = (): string => (st.isVendor ? (e.write ? WHY.vendorWrite : WHY.vendorRead) : WHY.noRecord);
  switch (c.k) {
    case 'admin':
      return st.admin ? yes : no(e.write ? WHY.admin : WHY.adminRead);
    case 'adminOr':
      if (st.admin || anyFlag(st, c.t, c.r)) return yes;
      return no(c.t.length ? WHY.tab(c.t[0] as string) : c.r.length ? WHY.right(c.r[0] as string) : WHY.admin);
    case 'tabRead':
      if (st.isVendor) return no(WHY.vendorRead);
      if (st.admin || anyFlag(st, c.t, c.r)) return yes;
      return no(c.t.length ? WHY.tab(c.t[0] as string) : WHY.right(c.r[0] ?? 'admin'));
    case 'snv':
      return st.staff && !st.isVendor ? yes : no(snvWhy());
    case 'snvOr':
      if ((st.staff && !st.isVendor) || st.admin || anyFlag(st, [], c.r)) return yes;
      return no(snvWhy());
    case 'vendorCode': {
      const code = isObj(st.vend) ? st.vend['code'] : undefined;
      if (typeof code === 'string' && code === e.seg) return yes;
      return no(st.isVendor ? WHY.otherVendor : WHY.notVendorOwner);
    }
    case 'ownVk':
      return e.seg === st.vk ? yes : no(WHY.ownOnly);
    case 'ownVkChangedAt': {
      if (e.seg !== st.vk) return no(WHY.ownOnly);
      const after = rtrWith(e.old, e.segs.slice(2), e.nu);
      return isObj(after) && has(after, 'changedAt') ? yes : no(WHY.pinShape);
    }
    case 'hrPending': {
      if (!flag(st, 't', 'hr')) return no(WHY.tab('hr'));
      const after = rtrWith(e.old, e.segs.slice(2), e.nu);
      return statusPending(e.old) && statusPending(after) ? yes : no(WHY.hrPending);
    }
    case 'snvOwnK':
      if (!(st.staff && !st.isVendor)) return no(snvWhy());
      return e.seg === st.k ? yes : no(WHY.ownOnly);
  }
}

function rtCheck(ctx: AccessCtx, keys: { eml: string; k: string; vk: string }, segs: string[], write: boolean, old: unknown, nu: unknown): AccessAnswer {
  if (segs.length === 0) return { ok: false, why: WHY.noRule };
  const st = rtState(keys, ctx);
  let node: RtNode | undefined = RT_RULES.children?.[segs[0] as string] ?? RT_RULES.wild?.node;
  let lastWhy = '';
  for (let i = 0; i < segs.length && node; i++) {
    const cond = write ? node.write : node.read;
    if (cond) {
      const r = evalRt(cond, st, { segs, level: i + 1, seg: segs[i] as string, write, old, nu });
      if (r.ok) return r;
      lastWhy = r.why;
    }
    const next: string | undefined = segs[i + 1];
    if (next === undefined) break;
    const cur: RtNode = node;
    node = (cur.children && has(cur.children, next) ? cur.children[next] : undefined) ?? cur.wild?.node;
  }
  return { ok: false, why: lastWhy || WHY.noRule };
}

// ═════════════════════════════ (B) FIRESTORE ═════════════════════════════

const CAN_ANY_TABS = words('new link age health lrules kw ba weekly trends deals sales plaudit shop st plc profit sa opt img lerr basket');
const REPL_FULL_TABS = words('repl article target top prod follow india');
const REPL_SHOP_TABS = words('shop adj shopify shopret shopbkt');            // 'shopbkt' (production bucket): in firestore.rules since 12 Dec, as in core.fs_can
const SHOP_DATA_TABS = words('shop adj shopify shopprod shopret shopbkt');
const REPL_PRIVATE = words('SP CPC projoverride revtarget');

interface Fs {
  em: string; fp: Json | null; sqlVariant: boolean;
  hasPerms: boolean; isOwner: boolean; isAdmin: boolean; accessView: boolean;
  can: (t: string) => boolean; canAny: boolean; canRepl: boolean; canReplFull: boolean; canReplShop: boolean;
  canReplTab: (t: string) => boolean; shopDataOnly: boolean; canProj: boolean; canPack: boolean; canProd: boolean;
}

function fsState(em: string, ctx: AccessCtx): Fs {
  const sqlVariant = ctx.fsVariant === 'erp-sql';
  // A perms document is a map; anything else is treated as no document (Firestore can only hold maps there).
  const fp: Json | null = isObj(ctx.fsPerms) ? ctx.fsPerms : null;
  const hasPerms = fp !== null;
  const isOwner = em === OWNER_EMAIL;                           // Firestore compares the token email as typed (no lower-casing)
  const isAdmin = isOwner || (fp !== null && fp['admin'] === true);
  const tabs = fp && Array.isArray(fp['tabs']) ? (fp['tabs'] as unknown[]) : null;
  const can = (t: string): boolean => isAdmin || (tabs !== null && tabs.includes(t));
  const repl = fp !== null && fp['repl'] === true;
  const hasRT = fp !== null && has(fp, 'replTabs');
  const rt = fp && Array.isArray(fp['replTabs']) ? (fp['replTabs'] as unknown[]) : null;
  const legacy = !hasRT || rt === null || rt.length === 0;
  const hasAny = (list: string[]): boolean => rt !== null && rt.some((x) => typeof x === 'string' && list.includes(x));
  const shopTabs = REPL_SHOP_TABS;
  const shopDataTabs = SHOP_DATA_TABS;
  const canRepl = isAdmin || repl;
  return {
    em, fp, sqlVariant, hasPerms, isOwner, isAdmin,
    accessView: fp !== null && fp['accessView'] === true,
    can,
    canAny: isAdmin || (tabs !== null && tabs.some((x) => typeof x === 'string' && CAN_ANY_TABS.includes(x))),
    canRepl,
    canReplFull: isAdmin || (repl && (legacy || hasAny(REPL_FULL_TABS))),
    canReplShop: isAdmin || (repl && (legacy || hasAny(shopTabs))),
    canReplTab: (t: string) => isAdmin || (repl && hasRT && rt !== null && rt.includes(t)),
    shopDataOnly: !isAdmin && hasPerms && hasRT && rt !== null && rt.length > 0
      && rt.every((x) => typeof x === 'string' && shopDataTabs.includes(x)),
    canProj: isAdmin || (fp !== null && fp['replProj'] === true),
    canPack: canRepl || (fp !== null && (fp['fgiEntry'] === true || fp['fgiEdit'] === true)),
    canProd: isAdmin || (fp !== null && fp['prod'] === true),
  };
}

type FsPred = (f: Fs, doc: string) => boolean;
type WriteKind = 'create' | 'update' | 'delete';
interface FsRule {
  coll: string;
  doc?: string;                 // undefined = {wildcard}
  read?: FsPred;
  write?: FsPred;               // covers create, update and delete
  /** create / update / delete checked one by one (creatorOrders). Answers ok, or the reason it failed. */
  writeOp?: (f: Fs, doc: string, kind: WriteKind, old: unknown, nu: unknown) => AccessAnswer;
  readWhy: string;
  writeWhy: string;
  readText: string;             // for the table
  writeText: string;
  sqlOnly?: boolean;            // exists only in core.fs_can
  rulesOnly?: boolean;          // exists only in firestore.rules
}

const NEVER: FsPred = () => false;
const anyTab = (...t: string[]): FsPred => (f) => t.some((x) => f.can(x));
const tabWhy = (t: string): string => WHY.tab(t);

function creatorOp(f: Fs, ref: string, kind: WriteKind, old: unknown, nu: unknown): AccessAnswer {
  if (!(f.can('shop') || f.canReplTab('shop'))) return { ok: false, why: tabWhy('shop') };
  if (kind === 'create') {
    const ok = isObj(nu) && nu['reference'] === ref && /^ERP-CC-[A-Z0-9]+$/.test(ref) && nu['source'] === 'team' && nu['status'] === 'New';
    return ok ? { ok: true, why: '' } : { ok: false, why: WHY.creatorCreate };
  }
  if (kind === 'update') {
    // Firestore: a field missing on either side is an error, and an error denies.
    const ok = isObj(nu) && isObj(old) && has(nu, 'reference') && has(old, 'reference') && has(nu, 'source') && has(old, 'source')
      && sameValue(nu['reference'], old['reference']) && sameValue(nu['source'], old['source']);
    return ok ? { ok: true, why: '' } : { ok: false, why: WHY.creatorUpdate };
  }
  // delete: refused when amazon.orderId is present and not ''. A non-map 'amazon' makes the rule fail (deny).
  if (!isObj(old)) return { ok: true, why: '' };
  if (!has(old, 'amazon')) return { ok: true, why: '' };
  const amazon = old['amazon'];
  if (!isObj(amazon)) return { ok: false, why: WHY.creatorDelete };
  if (!has(amazon, 'orderId')) return { ok: true, why: '' };
  return amazon['orderId'] !== '' ? { ok: false, why: WHY.creatorDelete } : { ok: true, why: '' };
}
/** bsrweeks: bsr may create and update a week; nobody may delete one. */
function bsrWeekOp(f: Fs, _doc: string, kind: WriteKind): AccessAnswer {
  if (!f.can('bsr')) return { ok: false, why: tabWhy('bsr') };
  return kind === 'delete' ? { ok: false, why: 'A BSR week cannot be deleted.' } : { ok: true, why: '' };
}
function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

const R = (coll: string, doc: string | undefined, read: FsPred | undefined, write: FsPred | undefined,
  readText: string, writeText: string, readWhy: string, writeWhy: string, extra: Partial<FsRule> = {}): FsRule => {
  const rule: FsRule = { coll, read, write, readText, writeText, readWhy, writeWhy, ...extra };
  if (doc !== undefined) rule.doc = doc;
  return rule;
};
const RW = (coll: string, doc: string | undefined, p: FsPred, text: string, why: string, extra: Partial<FsRule> = {}): FsRule =>
  R(coll, doc, p, p, text, text, why, why, extra);

/** firestore.rules, block by block (matches are OR'd), plus the extra lines only core.fs_can has. */
export const FS_RULES: FsRule[] = [
  R('perms', undefined, (f, d) => d === f.em || f.isAdmin || f.accessView, (f) => f.isAdmin,
    'own record, admin or accessView', 'admin', WHY.ownOnly, WHY.admin),
  R('config', undefined, (f) => f.canAny, NEVER, 'canAny', 'never', WHY.tab('new'), WHY.never),
  R('config', 'accessRoles', (f) => f.isAdmin || f.accessView, (f) => f.isAdmin, 'admin or accessView', 'admin', WHY.adminRead, WHY.admin),
  R('config', 'flags', (f) => f.hasPerms || f.isOwner, NEVER, 'has a perms record, or owner', 'never', WHY.noRecord, WHY.never),
  R('settings', undefined, (f) => f.canAny || f.can('audit'), (f) => f.can('new') || f.isAdmin, 'canAny or audit', 'new or admin', tabWhy('new'), tabWhy('new')),
  RW('history', undefined, (f) => f.canAny, 'canAny', tabWhy('new')),
  RW('age', undefined, anyTab('age', 'health'), 'age or health', tabWhy('age')),
  R('health', undefined, (f) => f.can('health') || f.canRepl, anyTab('health'), 'health or canRepl', 'health', tabWhy('health'), tabWhy('health')),
  RW('listingrules', undefined, anyTab('health', 'lrules'), 'health or lrules', tabWhy('lrules')),
  RW('imgsnap', undefined, anyTab('img', 'lerr'), 'img or lerr', tabWhy('img')),
  RW('imgrows', undefined, anyTab('img', 'lerr'), 'img or lerr', tabWhy('img')),
  R('healthrows', undefined, (f) => f.can('health') || f.canRepl, anyTab('health'), 'health or canRepl', 'health', tabWhy('health'), tabWhy('health')),
  R('stock', undefined, (f) => f.can('health') || f.can('age') || f.can('shop') || f.canReplShop, anyTab('health', 'age'),
    'health, age, shop or canReplShop', 'health or age', tabWhy('health'), tabWhy('health')),
  RW('audit', undefined, anyTab('audit'), 'audit', tabWhy('audit')),
  RW('auditmanual', undefined, anyTab('audit'), 'audit', tabWhy('audit')),
  RW('auditlaunch', undefined, anyTab('audit'), 'audit', tabWhy('audit')),
  RW('parentnames', undefined, anyTab('health', 'audit', 'bsr'), 'health, audit or bsr', tabWhy('health')),
  RW('audit', 'weekly', anyTab('weekly', 'profit', 'audit'), 'weekly, profit or audit', tabWhy('weekly')),
  RW('audit', 'weeklylog', anyTab('weekly', 'audit'), 'weekly or audit', tabWhy('weekly')),
  RW('weeklyrows', undefined, anyTab('weekly', 'profit', 'audit'), 'weekly, profit or audit', tabWhy('weekly')),
  RW('audit', 'trends', anyTab('trends', 'audit'), 'trends or audit', tabWhy('trends')),
  RW('audit', 'costs', anyTab('profit', 'audit'), 'profit or audit', tabWhy('profit')),
  RW('audit', 'deals', anyTab('deals', 'audit'), 'deals or audit', tabWhy('deals')),
  RW('dealrows', undefined, anyTab('deals', 'audit'), 'deals or audit', tabWhy('deals')),
  RW('audit', 'shoporders', anyTab('shop', 'adj', 'audit'), 'shop, adj or audit', tabWhy('shop')),
  RW('audit', 'shoporders', (f) => f.canReplTab('shopret'), 'replTab shopret', tabWhy('shop')),
  RW('audit', 'shoporders', (f) => f.canReplTab('shopbkt'), 'replTab shopbkt', tabWhy('shop')),
  R('shopify_cache', undefined, (f) => f.can('shop') || f.can('adj') || f.can('audit') || f.canReplShop, NEVER,
    'shop, adj, audit or canReplShop', 'never', tabWhy('shop'), WHY.never),
  R('shopify_cache_days', undefined, (f) => f.can('shop') || f.can('adj') || f.can('audit') || f.canReplShop, NEVER,
    'shop, adj, audit or canReplShop', 'never', tabWhy('shop'), WHY.never),
  R('creatorOrders', undefined, (f) => f.can('shop') || f.canReplTab('shop'), undefined,
    'shop or replTab shop', "create: reference = id (ERP-CC-…), source 'team', status 'New'; update: reference and source unchanged; delete: not once sent to Amazon",
    tabWhy('shop'), tabWhy('shop'), { writeOp: creatorOp, rulesOnly: true }),
  R('prod', 'orders', (f) => f.canProd || f.can('shop'), anyTab('shop'), 'prod or shop', 'shop', tabWhy('shop'), tabWhy('shop')),
  R('prodorders', undefined, (f) => f.canProd || f.can('shop'), anyTab('shop'), 'prod or shop', 'shop', tabWhy('shop'), tabWhy('shop')),
  R('prod', 'notes', (f) => f.canProd || f.can('shop') || f.can('adj'), (f) => f.canProd, 'prod, shop or adj', 'prod', tabWhy('shop'), WHY.right('prod')),
  RW('salesanalysis', undefined, anyTab('sa', 'audit'), 'sa or audit', tabWhy('sa')),
  RW('sarows', undefined, anyTab('sa', 'audit'), 'sa or audit', tabWhy('sa')),
  RW('shop', 'imported', anyTab('shop'), 'shop', tabWhy('shop')),
  R('shop', 'imported', (f) => f.canReplTab('shopret'), undefined, 'replTab shopret', '', tabWhy('shop'), tabWhy('shop')),
  R('shop', 'imported', (f) => f.canReplTab('shopbkt'), undefined, 'replTab shopbkt', '', tabWhy('shop'), tabWhy('shop')),
  RW('shopimp', undefined, anyTab('shop'), 'shop', tabWhy('shop')),
  R('shopimp', undefined, (f) => f.canReplTab('shopret'), undefined, 'replTab shopret', '', tabWhy('shop'), tabWhy('shop')),
  R('shopimp', undefined, (f) => f.canReplTab('shopbkt'), undefined, 'replTab shopbkt', '', tabWhy('shop'), tabWhy('shop')),
  RW('audit', 'skumeta', anyTab('shop', 'adj', 'audit'), 'shop, adj or audit', tabWhy('shop')),
  R('audit', 'skumeta', (f) => f.canReplTab('shopret'), undefined, 'replTab shopret', '', tabWhy('shop'), tabWhy('shop')),
  R('audit', 'skumeta', (f) => f.canReplTab('shopbkt'), undefined, 'replTab shopbkt', '', tabWhy('shop'), tabWhy('shop')),
  RW('audit', 'skuloc', anyTab('shop', 'adj', 'audit'), 'shop, adj or audit', tabWhy('shop')),
  RW('bsr', undefined, anyTab('bsr'), 'bsr', tabWhy('bsr')),
  // firestore.rules now names the methods (read, create, update: can('bsr')); delete has no rule, so it is refused. (Before, "allow delete: if false"
  // beside "allow write" took nothing away: Firestore ORs allow rules, so bsr could delete.) Live only once that rule is deployed.
  R('bsrweeks', undefined, anyTab('bsr'), undefined, 'bsr', 'bsr (create, update); delete refused', tabWhy('bsr'), tabWhy('bsr'), { writeOp: bsrWeekOp }),
  R('config', 'replapi', (f) => f.canRepl, NEVER, 'canRepl', 'never', WHY.repl, WHY.never),
  R('config', 'api', (f) => f.canAny || f.canRepl, NEVER, 'canAny or canRepl', 'never', WHY.repl, WHY.never),
  R('repl', undefined,
    (f, d) => (REPL_PRIVATE.includes(d) ? f.canReplFull : f.canRepl || (d === 'packwt' && f.canPack)),
    (f, d) => d !== 'projoverride' && (REPL_PRIVATE.includes(d) ? f.canReplFull : (f.canRepl && !f.shopDataOnly) || (d === 'packwt' && f.canPack)),
    'SP/CPC/projoverride/revtarget: canReplFull; others: canRepl (packwt also canPack)',
    'never projoverride; private: canReplFull; others: canRepl and not shopDataOnly (packwt also canPack)', WHY.repl, WHY.repl),
  R('repl', 'projoverride', (f) => f.canReplFull, (f) => f.canProj, 'canReplFull', 'canProj (perms.replProj)', WHY.repl, WHY.right('replProj')),
  RW('replrows', undefined, (f) => f.canReplFull, 'canReplFull', WHY.repl),
  R('replslim', undefined, (f) => f.canRepl && !f.shopDataOnly, (f) => f.canReplFull, 'canRepl and not shopDataOnly', 'canReplFull', WHY.repl, WHY.repl),
  R('replslimrows', undefined, (f) => f.canRepl && !f.shopDataOnly, (f) => f.canReplFull, 'canRepl and not shopDataOnly', 'canReplFull', WHY.repl, WHY.repl),
  R('replshop', undefined, (f) => f.canRepl || f.canReplShop, (f) => f.canReplFull, 'canRepl or canReplShop', 'canReplFull', WHY.repl, WHY.repl),
  R('replshoprows', undefined, (f) => f.canRepl || f.canReplShop, (f) => f.canReplFull, 'canRepl or canReplShop', 'canReplFull', WHY.repl, WHY.repl),
  R('repl_india', undefined, (f) => f.canRepl && !f.shopDataOnly, (f) => f.canReplFull, 'canRepl and not shopDataOnly', 'canReplFull', WHY.repl, WHY.repl),
  R('repl_inprod', undefined, (f) => f.canRepl && !f.shopDataOnly, (f) => f.canReplFull, 'canRepl and not shopDataOnly', 'canReplFull', WHY.repl, WHY.repl),
  RW('po', undefined, (f) => f.canReplFull, 'canReplFull', WHY.repl),
  RW('packlist', undefined, (f) => f.canPack, 'canPack (repl, fgiEntry or fgiEdit)', WHY.repl),
  R('b2bimg', undefined, (f) => f.hasPerms || f.isAdmin,
    (f) => f.isAdmin || (f.fp !== null && Array.isArray(f.fp['replTabs']) && (f.fp['replTabs'] as unknown[]).includes('so')),
    'has a perms record, or admin', "admin or replTabs has 'so'", WHY.noRecord, WHY.tab('so')),
];

function fsCheck(ctx: AccessCtx, em: string, segs: string[], write: boolean, old: unknown, nu: unknown): AccessAnswer {
  if (segs.length !== 2 || segs.some((s) => s === '')) return { ok: false, why: WHY.noRule };
  const [coll, doc] = segs as [string, string];
  const f = fsState(em, ctx);
  const rules = FS_RULES.filter((r) => r.coll === coll && (r.doc === undefined || r.doc === doc)
    && !(r.sqlOnly && !f.sqlVariant) && !(r.rulesOnly && f.sqlVariant));
  if (rules.length === 0) return { ok: false, why: WHY.noRule };
  const kind: WriteKind = absent(old) ? 'create' : absent(nu) ? 'delete' : 'update';
  let why = '';
  for (const r of rules) {
    if (!write) {
      if (r.read && r.read(f, doc)) return { ok: true, why: '' };
      if (r.read && !why) why = r.readWhy;
      continue;
    }
    if (r.writeOp) {
      const a = r.writeOp(f, doc, kind, old, nu);
      if (a.ok) return a;
      if (!why) why = a.why;
    } else if (r.write) {
      if (r.write(f, doc)) return { ok: true, why: '' };
      if (!why) why = r.write === NEVER ? WHY.never : r.writeWhy;
    }
  }
  return { ok: false, why: why || WHY.noRule };
}

// ═════════════════════════════ PUBLIC ═════════════════════════════

function splitPath(path: unknown): string[] | null {
  if (typeof path !== 'string') return null;
  const trimmed = path.replace(/^\/+|\/+$/g, '');
  return trimmed === '' ? [] : trimmed.split('/');
}
const isRtPath = (segs: string[]): boolean => segs.length > 0 && ((segs[0] as string).startsWith('pt_') || segs[0] === '$other');

function check(ctx: unknown, path: unknown, write: boolean, old: unknown, nu: unknown): AccessAnswer {
  const c: AccessCtx = isObj(ctx) ? (ctx as unknown as AccessCtx) : { email: null };
  const keys = emailKeys(c.email);
  if (!keys) return { ok: false, why: WHY.signedOut };
  const segs = splitPath(path);
  if (segs === null) return { ok: false, why: WHY.badPath };
  if (segs.length === 0) return { ok: false, why: WHY.noRule };
  try {
    return isRtPath(segs) ? rtCheck(c, keys, segs, write, old, nu) : fsCheck(c, keys.em, segs, write, old, nu);
  } catch {
    return { ok: false, why: 'The access check failed, so the answer is no.' };   // never allow on a surprise
  }
}

/** May this login READ the path? */
export function canRead(ctx: AccessCtx, path: string): AccessAnswer {
  return check(ctx, path, false, undefined, undefined);
}

/** May this login SAVE newValue at the path? oldValue: see the top of this file. */
export function canSave(ctx: AccessCtx, path: string, oldValue?: unknown, newValue?: unknown): AccessAnswer {
  return check(ctx, path, true, oldValue, newValue);
}

// ═════════════════════════════ THE TABLE ═════════════════════════════

export interface AccessRow { db: 'realtime' | 'firestore'; path: string; read: string; write: string; note?: string }

function describeRt(c: RtCond | undefined): string {
  if (!c) return '';
  const list = (t: string[], r: string[]): string => [...t.map((x) => `t.${x}`), ...r.map((x) => `r.${x}`)].join(' | ');
  switch (c.k) {
    case 'admin': return 'admin';
    case 'adminOr': return `admin | ${list(c.t, c.r)}`;
    case 'tabRead': return `not vendor & (admin | ${list(c.t, c.r)})`;
    case 'snv': return 'staff & not vendor';
    case 'snvOr': return `(staff & not vendor) | admin | ${list([], c.r)}`;
    case 'vendorCode': return "vendor's code = this key";
    case 'ownVk': return 'own email key (original case)';
    case 'ownVkChangedAt': return 'own email key & record keeps changedAt';
    case 'hrPending': return 't.hr & old status Pending (or none) & new status Pending (or none)';
    case 'snvOwnK': return 'staff & not vendor & own email key (lower case)';
  }
}

function walkRt(node: RtNode, path: string, out: AccessRow[]): void {
  if (path && (node.read || node.write)) out.push({ db: 'realtime', path, read: describeRt(node.read), write: describeRt(node.write) });
  for (const [name, child] of Object.entries(node.children ?? {})) walkRt(child, path ? `${path}/${name}` : name, out);
  if (node.wild) walkRt(node.wild.node, path ? `${path}/${node.wild.name}` : node.wild.name, out);
}

/** Every path rule found, one row each: the Realtime-DB tree, then the Firestore blocks. */
export function accessTable(): AccessRow[] {
  const out: AccessRow[] = [];
  walkRt(RT_RULES, '', out);
  for (const r of FS_RULES) {
    const row: AccessRow = { db: 'firestore', path: `${r.coll}/${r.doc ?? '{doc}'}`, read: r.readText, write: r.writeText };
    if (r.sqlOnly) row.note = 'only in core.fs_can (ERP SQL), not in firestore.rules';
    if (r.rulesOnly) row.note = 'only in firestore.rules; core.fs_can has no rule, so ERP lists it empty';
    out.push(row);
  }
  return out;
}
