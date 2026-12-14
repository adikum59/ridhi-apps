/* ACTION · VENDOR MASTER, EDIT THE LIST / ADD A VENDOR / GIVE A LOGIN / MARK A PIN CHANGED (9 Dec, masters phase part 3).
 *
 * Pages: Replenish-App/src/app/vendors/portal/vendor-master.js (vmSave, vmAddPrinter) and vendors/portal/phone-pin.js (pinLink, pinGrant, the
 * "PIN changed" marker of pinChange). vendors/printing/fabric-catalogue.js has no vendor-side save; printed-on-what.js only writes the recipe
 * sheet (another agent's). Today the page checks and writes by itself (ptPatch / ptPut); here, as the signed-in person, in ONE transaction each,
 * under a lock on the vendor master:
 *   save    the list's boxes (name, kind, email, cellphone) of any number of rows, ALL or NOTHING. Each field goes on its OWN path, so what the
 *           production tool changed a second ago is not overwritten. A name is never blank (every screen would fall back to the code); an email
 *           must look like one; a cellphone is ten digits (blank clears it); the kind is one of the list (or what the row already has). A
 *           renamed vendor's name is copied to its login rows (pt_vendorMap, pt_loginDir, pt_vendorByEmail) ONLY when that login's cellphone is
 *           this vendor's own (a row left by another firm under the same code is not theirs). modifiedAt / modifiedBy on every touched row.
 *   add     a new vendor: code (A-Z 0-9 _ -), name, kind, cellphone / email as the page checks; a printer needs a cellphone or an email. Key r<n+1>
 *           when every key is r<number>, else v_<request> (a wrong guess would overwrite a vendor). The same person sending the same vendor again
 *           (a double press) is told it is already there and nothing is written.
 *   link    "Link email": point the vendor's own email at the vendor (pt_vendorByEmail, pt_vendorMap, pt_loginDir) and set that account's access
 *           to the Vendor Portal ALONE (deps.grantPortalOnly). Refused for an address that is an admin, or already belongs to another vendor.
 *   grant   "Set up" phone login: the same three login rows built on the cellphone (p<phone>@vendors-tfr.app); the account itself is made first.
 *   pin     the "PIN changed" marker pt_vendorPin/<own email key> = { changedAt } — only for the signed-in person's OWN key. Nothing secret.
 * Rights: admin for save / add / link / grant (the page shows these to an admin only). "pin" is for any signed-in person with an account,
 * a vendor included, and only for their own key. A vendor never edits another vendor.
 * NOT PORTED: making the sign-in account and choosing / showing the PIN (Firebase identity service, browser-side; the PIN is never in a log
 * or a return value here, and nothing stores it — if the server is to make accounts later it must do it with the Admin SDK and never write
 * the PIN to the database); the PIN change itself (done in Firebase by the vendor); the cached copy on the page (the page refreshes). */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey } from './tx-kit.ts';

export const VM_NO_ADMIN = 'Only an admin can change the vendor master or give a vendor a login.';
export const VM_NO_GRANT = 'Giving a vendor portal-only access cannot be done from the server yet — nothing was changed.';
export interface VmPerms { admin?: boolean; vendor?: boolean }
export interface VmDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<VmPerms | null>;
  now: () => number;
  /** sets perms/<email> to the Vendor Portal alone (page: fsSetDoc(perms, replTabs ['vend'] …)). OPTIONAL: link / grant refuse in words without it. */
  grantPortalOnly?: (email: string, by: string) => Promise<void>;
}
export interface VmRow { key: string; name?: string; category?: string; email?: string; phone?: string }
export interface VmInput {
  requestId: string; op: 'save' | 'add' | 'link' | 'grant' | 'pin';
  rows?: VmRow[];
  code?: string; name?: string; category?: string; email?: string; phone?: string;
  confirmed?: boolean; accountReady?: boolean;
}

const PLACEHOLDER = '@vendors-tfr.app';
export const VENDOR_CATS = ['Printer', 'Digital printer', 'Screen printer', 'Marble printer', 'Embroidery', 'Fabricator', 'Filling', 'Mill', 'Processor'];
const s = (v: unknown) => String(v == null ? '' : v).trim();
const nf = (n: number) => Number(n).toLocaleString('en-US');
export const vpPhone = (p: unknown) => { const d = String(p == null ? '' : p).replace(/\D/g, ''); return d.length > 10 ? d.slice(-10) : d; };
export const vpEmailKey = (e: unknown) => s(e).toLowerCase().replace(/\./g, ',');
export const vmValid = (e: unknown) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s(e).toLowerCase());
export const vmReal = (e: unknown) => vmValid(e) && s(e).toLowerCase().indexOf(PLACEHOLDER) < 0;
const isObj = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v);
const entriesOf = (v: any): [string, any][] => (v && typeof v === 'object' ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object') as [string, any][];

export function checkVm(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['save', 'add', 'link', 'grant', 'pin'].includes(x.op)) return 'Say whether to save the list, add a vendor, link an email, set up a phone login or mark a PIN changed.';
  const long = (...v: unknown[]) => v.some(f => typeof f === 'string' && f.length > 300);
  if (x.op === 'save') {
    if (!Array.isArray(x.rows) || !x.rows.length) return 'There are no rows to save.';
    if (x.rows.length > 500) return 'Too many rows in one save.';
    const seen = new Set<string>();
    for (const r of x.rows) {
      if (!isObj(r) || !s(r.key) || s(r.key).includes('/') || s(r.key).length > 100) return 'A row has no valid key.';
      if (seen.has(s(r.key))) return 'The same vendor row came twice.';
      seen.add(s(r.key));
      if (long(r.name, r.category, r.email, r.phone)) return 'A box is too long.';
    }
  }
  if (x.op === 'add' && long(x.code, x.name, x.category, x.email, x.phone)) return 'A box is too long.';
  if ((x.op === 'link' || x.op === 'grant') && (!s(x.code) || s(x.code).includes('/') || s(x.code).length > 100)) return 'Which vendor? (code)';
  return '';
}

export async function vendorMaster(email: string, x: VmInput, d: VmDeps): Promise<any> {
  const bad = checkVm(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p) throw new Error(VM_NO_ADMIN);
  if (x.op === 'pin') { /* any signed-in person, for their own key only */ }
  else if (p.vendor || p.admin !== true) throw new Error(VM_NO_ADMIN);
  const nowIso = new Date(d.now()).toISOString();
  const me = s(email).toLowerCase();

  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('vendor-master');

    if (x.op === 'pin') {
      const path = 'pt_vendorPin/' + vpEmailKey(me);
      const had: any = await t.get(path);
      if (had && had.changedAt) return { ok: true, repeat: true };       // already marked: the portal has stopped asking
      await t.save([{ k: 'put', p: path, v: { changedAt: nowIso }, t: nowIso }], 'server · vendor PIN changed');
      return { ok: true, repeat: false };
    }

    const master = await t.get('pt_masters/vendor');
    const rows: [string, any][] = entriesOf(master);
    const byCode = (c: string) => rows.map(([, r]) => r).find(r => s(r.code) === c) || null;

    /* ---------- save the list ---------- */
    if (x.op === 'save') {
      const out: object[] = [], problems: string[] = [], touched = new Set<string>();
      const put = (path: string, v: unknown) => out.push({ k: 'put', p: path, v, t: nowIso });
      for (const inp of x.rows!) {
        const key = s(inp.key), cur = rows.find(([k]) => k === key)?.[1];
        if (!cur) throw new Error(`Vendor row "${key}" is not in the vendor master any more — press Refresh.`);
        const code = s(cur.code);
        const was = s(cur.desc || cur.name);
        const name = inp.name === undefined ? was : s(inp.name);
        if (!name) { problems.push(`${code}: a vendor needs a name. Type it, or press Cancel.`); continue; }
        if (name !== was) {
          put(`pt_masters/vendor/${key}/desc`, name); touched.add(key);
          const cached: any = code ? await t.get('pt_vendorMap/' + code) : null;
          const cph = vpPhone(cached && cached.phone);
          if (cph && cph === vpPhone(cur.phone)) {       // only this vendor's own login rows
            put(`pt_vendorMap/${code}/name`, name);
            put(`pt_loginDir/${cph}/name`, name);
            if (vmValid(cached.email)) put(`pt_vendorByEmail/${vpEmailKey(cached.email)}/name`, name);
          }
        }
        if (inp.category !== undefined && s(inp.category) !== s(cur.category)) {
          if (VENDOR_CATS.indexOf(s(inp.category)) < 0) { problems.push(`${name}: pick what kind of firm this is.`); continue; }
          put(`pt_masters/vendor/${key}/category`, s(inp.category)); touched.add(key);
        }
        const em = inp.email === undefined ? s(cur.email).toLowerCase() : s(inp.email).toLowerCase();
        const ph = inp.phone === undefined ? vpPhone(cur.phone) : vpPhone(inp.phone);
        if (em && !vmValid(em)) { problems.push(`${name}: "${em}" is not an email address.`); continue; }
        if (inp.phone !== undefined && s(inp.phone) && ph.length < 10) problems.push(`${name}: "${s(inp.phone)}" is not a ten-digit cellphone.`);
        if (em !== s(cur.email).toLowerCase()) { put(`pt_masters/vendor/${key}/email`, em); touched.add(key); }
        if (ph !== vpPhone(cur.phone)) { put(`pt_masters/vendor/${key}/phone`, ph); touched.add(key); }
      }
      if (problems.length) throw new Error(problems.slice(0, 4).join(' ') + (problems.length > 4 ? ` And ${problems.length - 4} more.` : ''));
      if (!out.length) return { ok: true, repeat: false, touched: 0, message: 'Nothing was changed.' };
      for (const k of touched) { put(`pt_masters/vendor/${k}/modifiedAt`, nowIso); put(`pt_masters/vendor/${k}/modifiedBy`, me); }
      await t.save(out, 'server · vendor master save');
      return { ok: true, repeat: false, touched: touched.size, message: `Vendor master updated for ${nf(touched.size)} printer(s).` };
    }

    /* ---------- add a vendor ---------- */
    if (x.op === 'add') {
      const code = s(x.code).toUpperCase(), name = s(x.name), phone = vpPhone(x.phone), em = s(x.email).toLowerCase();
      const cat = s(x.category) || 'Printer';
      if (!code) throw new Error('Give the printer a code.');
      if (!/^[A-Z0-9_-]+$/.test(code)) throw new Error('A code is letters, digits, - and _ only — it becomes part of a database key.');
      const dup = rows.map(([, r]) => r).find(r => s(r.code).toUpperCase() === code);
      if (dup) {
        if (s(dup.createdBy).toLowerCase() === me && s(dup.desc || dup.name) === name && vpPhone(dup.phone) === phone && s(dup.email).toLowerCase() === em && s(dup.category) === cat)
          return { ok: true, repeat: true, code };                         // the same press sent twice
        throw new Error(`${code} is already in the vendor master.`);
      }
      if (!name) throw new Error('Give the printer a name.');
      if (em && !vmValid(em)) throw new Error(`"${em}" is not an email address.`);
      if (s(x.phone) && phone.length < 10) throw new Error('A cellphone is ten digits.');
      if (!phone && !em && cat === 'Printer') throw new Error('A printer needs a cellphone or an email — one of them is what their portal login is built on.');
      if (VENDOR_CATS.indexOf(cat) < 0) throw new Error('Pick what kind of firm this is.');
      const keys = rows.map(([k]) => k), ns = keys.map(k => (/^r(\d+)$/.test(k) ? +k.slice(1) : -1));
      let key = keys.length && ns.every(n => n >= 0) ? 'r' + (Math.max(...ns) + 1) : 'v_' + requestKey(me, 'vendor-master', x.requestId);
      if (keys.includes(key)) throw new Error('That vendor key is taken — press Refresh and try again.');
      const row = { code, name, phone, email: em, category: cat, active: true, address: '', gstin: '', poc: '', state: '', stateCode: '',
        createdAt: nowIso, createdBy: me, modifiedAt: nowIso, modifiedBy: me };
      await t.save([{ k: 'put', p: 'pt_masters/vendor/' + key, v: row, t: nowIso }], 'server · vendor master add');
      return { ok: true, repeat: false, code, key };
    }

    /* ---------- link an email / set up a phone login ---------- */
    const code = s(x.code);
    const v = byCode(code);
    if (!v) throw new Error('That vendor is not in the vendor master.');
    const name = s(v.desc || v.name) || code;
    const ph = vpPhone(v.phone);
    let target: string;
    if (x.op === 'link') {
      target = s(v.email).toLowerCase();
      if (!vmReal(target)) throw new Error(`${name} has no email address of their own on the master record.`);
    } else {
      if (!ph || ph.length < 10) throw new Error(`${name} has neither a ten-digit cellphone nor an email address of their own. A cellphone gets them a PIN login; their own address can be linked to an account you make in Firebase. Add one of the two above.`);
      target = 'p' + ph + PLACEHOLDER;
      if (x.accountReady !== true) throw new Error('The login account has not been made yet — make it first, then save the login rows.');
    }
    if (x.confirmed !== true && x.op === 'link') throw new Error(`Link ${target} to ${name} (${code})? Please confirm — their access is set to the Vendor Portal alone, replacing whatever it is now.`);
    if (!d.grantPortalOnly) throw new Error(VM_NO_GRANT);
    const tp = await d.perms(target);
    if (tp && tp.admin === true) throw new Error(`${target} is an admin account — it cannot be turned into a vendor login.`);
    const mine: any = await t.get('pt_vendorByEmail/' + vpEmailKey(target));
    if (mine && mine.code && s(mine.code) !== code) throw new Error(`${target} already belongs to vendor ${s(mine.code)}. It was not changed.`);
    const dir: any = ph ? await t.get('pt_loginDir/' + ph) : null;
    const curMap: any = await t.get('pt_vendorMap/' + code);
    if (dir && dir.email && s(dir.email).toLowerCase() !== target && s(dir.email).toLowerCase() !== s(curMap && curMap.email).toLowerCase()
      && s(dir.email).toLowerCase() !== 'p' + ph + PLACEHOLDER)
      throw new Error(`The cellphone ${ph} already belongs to a different login. It was not changed.`);
    const sameMap = curMap && s(curMap.email).toLowerCase() === target && vpPhone(curMap.phone) === ph && s(curMap.name) === name;
    const sameBy = mine && s(mine.code) === code && s(mine.name) === name && vpPhone(mine.phone) === ph;
    const sameDir = !ph || (dir && s(dir.email).toLowerCase() === target && s(dir.name) === name);
    if (sameMap && sameBy && sameDir) return { ok: true, repeat: true, code, login: target };
    await d.grantPortalOnly(target, me);       // the Vendor Portal and nothing else (replaces what it was)
    const ch: object[] = [
      { k: 'put', p: 'pt_vendorByEmail/' + vpEmailKey(target), v: { code, name, phone: ph }, t: nowIso },
      { k: 'put', p: 'pt_vendorMap/' + code, v: { email: target, phone: ph, name }, t: nowIso },
    ];
    if (ph) ch.push({ k: 'put', p: 'pt_loginDir/' + ph, v: { email: target, name, updatedAt: nowIso }, t: nowIso });
    await t.save(ch, x.op === 'link' ? 'server · vendor link email' : 'server · vendor phone login');
    return { ok: true, repeat: false, code, login: target, name };
  }, email);
}
