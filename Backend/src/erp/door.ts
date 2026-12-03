/* THE ERP DOOR: the one place an ERP page's saves and reads go through, instead of the page calling Supabase itself.
 *
 *   POST /erp/save   body (JSON as text): { idToken, changes: [{k,p,v,t}...], screen? }   →  { ok, saved }
 *   POST /erp/read   body (JSON as text): { idToken, path, orderBy?, equalTo?, limitLast? } →  { ok, value }
 *
 * Step 1 (now): the server checks the Firebase sign-in itself, then asks the database AS THAT PERSON (their token is
 * passed on), so the database's own rights checks and the "who saved" email keep working exactly as today.
 * Later: the rules move into this file and the server talks to the database with its own key; then the database is
 * closed to browsers. Nothing here changes the ERP until a page is switched to send through the door (layer.js). */

import { checkSave } from './rules/check.ts';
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

/* actions that need ONE database transaction as the person (the direct link); without it they say they are off */
const TX_ACTIONS: Record<string, (email: string, p: any, deps: any) => Promise<any>> = {
  'ppc-plan': savePpcPlan, 'place-vendor-order': placeVendorOrder, 'accept-printer-delivery': acceptPrinterDelivery,
  'qc-pass': qcPass, 'job-work-correction': jobWorkCorrection, 'freeze-payout': freezePayout,
};
export const TX_ACTION_NAMES = Object.keys(TX_ACTIONS);

/** sections an old "repl: true, no list" account gets; only the ones a server action checks matter here */
const ERP_ALL_SECTIONS = ['qc', 'pbase'] as const;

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
  return { ...flags, tabs, admin: p?.admin === true, soApprove: p?.soApprove === true, vreqApprove: p?.vreqApprove === true, vendor };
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
  fetch?: typeof fetch;
  /** remembers action answers by requestId so a repeated request writes nothing twice */
  repeat?: RepeatGuard;
  /** a speed limit per signed-in person (requests a minute) */
  perPerson?: RateLimiter;
  url?: string;
  /** one database transaction as the signed-in person (PgDb.tx); actions that must be all-or-nothing need it */
  tx?: <T>(work: (sql: import('../lib/pg.ts').Sql) => Promise<T>, asEmail: string) => Promise<T>;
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

  // RULES, NOTES ONLY: look before saving (the old record is needed), at most 2 s, and never stop the save.
  const noteRules = async (changes: any[], screen: unknown) => {
    if (!d.rules) return;
    const check = checkSave(email, changes, { ...d.rules, now: now() })
      .then(notes => notes.forEach(n => d.log?.({ ruleNote: n.rule, who: email, path: n.path, detail: n.detail, screen })))
      .catch(e => d.log?.({ ruleNote: 'checker_error', who: email, detail: String((e as Error)?.message || e).slice(0, 200) }));
    await Promise.race([check, new Promise(r => setTimeout(r, 2000))]);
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
            ...(name === 'job-work-correction' ? jobWorkDeps(email, now) : {}) })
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
      await noteRules(p.changes, p.screen);
      const saved = await asPerson(d, token, 'rt_save', { p_changes: p.changes, p_screen: p.screen ? String(p.screen).slice(0, 60) : null });
      out = { ok: true, saved };
    } else if (action === 'read') {
      if (typeof p.path !== 'string' || !p.path.trim()) return { ok: false, error: 'Which list? (path is missing)' };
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
