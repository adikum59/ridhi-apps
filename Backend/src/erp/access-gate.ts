/* THE ACCESS GATE: the ERP access rules (rules-biz/access.ts, a copy of database.rules.json and firestore.rules) asked about
 * one save or one read, by the door, BEFORE the database is called.
 *
 * Today the database (core.rt_can_save / core.fs_can) already says no as the signed-in person; this is the server's own look,
 * so the door can say no first, in plain words, and so the two answers can be compared in the log (mode "notes") before the
 * server's answer is allowed to refuse anything (mode "enforce"). Off by default (ERP_ACCESS).
 *
 * Safe by construction: any surprise (a record that cannot be read, too many records in one save, a rule that throws) is a NO in
 * enforce mode ("never allow on a surprise") and a note in notes mode; it never lets a save through that the rules refuse. */

import { canRead, canSave, emailKeys, type AccessCtx } from './rules-biz/access.ts';
import { withAt } from './rules/month-lock.ts';

export type AccessMode = 'off' | 'notes' | 'enforce';
/** ERP_ACCESS value → mode (anything unknown is off). */
export const accessModeOf = (v: unknown): AccessMode => (v === 'notes' || v === 'enforce' ? v : 'off');

export interface GateDeps {
  /** a record as ERP data holds it now (server key) */
  getRecord: (path: string) => Promise<unknown>;
  /** one Firestore-style document (perms/<email>) */
  fsDoc?: (coll: string, id: string) => Promise<unknown>;
}
export interface Change { k: string; p: string; v?: unknown }
export interface AccessRefusal { path: string; why: string }

/** most distinct records one save may touch while the gate is on (a bigger one is refused in enforce mode, as the gate cannot look at it all) */
export const MAX_GATE_RECORDS = 300;
const READ_TIMEOUT_MS = 4000;

const withTimeout = <T>(p: Promise<T>, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what} timed out`)), READ_TIMEOUT_MS))]);
const segsOf = (p: unknown): string[] => String(p == null ? '' : p).replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);

/** The three documents the rules look at, read once for one request. null = could not tell (the caller refuses). */
export async function contextOf(email: string, d: GateDeps): Promise<AccessCtx | null> {
  const keys = emailKeys(email);
  if (!keys) return null;
  try {
    const [rtPerms, vendor, fsPerms] = await withTimeout(Promise.all([
      d.getRecord('pt_perms/' + keys.k), d.getRecord('pt_vendorByEmail/' + keys.vk), d.fsDoc ? d.fsDoc('perms', keys.em) : Promise.resolve(null),
    ]), 'reading the access records');
    return { email, rtPerms: rtPerms ?? null, vendor: vendor ?? null, fsPerms: fsPerms ?? null };
  } catch { return null; }
}

/** Every change of one save, asked of the access rules. [] = the rules allow all of it. A "could not tell" is one refusal. */
export async function accessRefusals(email: string, changes: Change[], d: GateDeps): Promise<AccessRefusal[]> {
  const ctx = await contextOf(email, d);
  if (!ctx) return [{ path: '', why: 'Your access could not be checked just now.' }];
  const out: AccessRefusal[] = [];
  const old = new Map<string, unknown>();
  const records = new Set<string>();
  for (const c of changes) { const s = segsOf(c.p); if (s.length) records.add(s.slice(0, 2).join('/')); }
  if (records.size > MAX_GATE_RECORDS) return [{ path: '', why: `This save touches ${records.size} records; the access check looks at ${MAX_GATE_RECORDS} at most.` }];
  const oldOf = async (path: string): Promise<unknown> => {
    if (old.has(path)) return old.get(path);
    const s = segsOf(path);
    let v: unknown = null;
    try { v = (s[0] && !s[0].startsWith('pt_') && s.length === 2 && d.fsDoc) ? await withTimeout(d.fsDoc(s[0], s[1]), 'reading a document') : await withTimeout(d.getRecord(path), 'reading a record'); }
    catch { v = undefined; }               // undefined = could not read: refused below
    old.set(path, v);
    return v;
  };
  for (const c of changes) {
    const s = segsOf(c.p);
    if (!s.length) { out.push({ path: '', why: 'A change has no path.' }); continue; }
    const second = s.slice(0, 2).join('/');
    const before = await oldOf(second);
    if (before === undefined) { out.push({ path: second, why: 'The record could not be read to check your access.' }); continue; }
    const kindDelete = c.k === 'delete' || c.v === null || c.v === undefined;
    // Firestore-style documents have two segments: pass the document before and after; Realtime lists: the record at the second level before, the value at the exact path after
    const isFs = !s[0].startsWith('pt_');
    const after = isFs ? (kindDelete ? null : withAt(before, s.slice(2), c.v, c.k)) : (kindDelete ? null : c.v);
    const a = canSave(ctx, c.p, before, after);
    if (!a.ok) out.push({ path: s.join('/'), why: a.why });
  }
  return out;
}

/** May this person read this path? '' = yes, else the plain reason. */
export async function accessReadRefusal(email: string, path: string, d: GateDeps): Promise<string> {
  const ctx = await contextOf(email, d);
  if (!ctx) return 'Your access could not be checked just now.';
  const a = canRead(ctx, path);
  return a.ok ? '' : a.why;
}

/** One sentence for a list of refusals (first two, each path once). */
export function accessRefusalText(r: AccessRefusal[]): string {
  const seen = new Set<string>(), parts: string[] = [];
  for (const x of r) { if (seen.has(x.why) || seen.size >= 2) continue; seen.add(x.why); parts.push(x.why); }
  return parts.join(' ') + ' Nothing was saved.';
}
