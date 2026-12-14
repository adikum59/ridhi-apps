/* THE ONE WAY a backend job puts documents into ERP data's live copy of Firestore, and reads them back. (It replaces three
 * look-alike writers that were built side by side on 12 Dec: this one, the Shopify jobs' and ReplSnap's.)
 *
 * Apps Script put documents into Firestore and mirrored them into ERP data with Pricing-API/SbMirror.gs. A backend job is
 * GIVEN a DocSink and a DocSource, so a test (and "dry" mode) needs no database and no job can reach ERP data any other way:
 *
 *   DocSink    put(docs)      the writer
 *   DocSource  get(path)      the same documents read back, as ERP data holds them now (rpc fs_get, as erp/door.ts reads them)
 *
 * SupabaseDocSink is the one real writer. It calls the rpc exactly as SbMirror.gs sbmPost_ does:
 *     POST {project url}/rest/v1/rpc/fs_docs_put   (schema core)   body { p_project, p_docs: [ { k, p, v, t } … ] }
 * through a DbLike built for the "core" schema (new Db(SUPABASE_URL, key, 'core')), which already sends the key, the core
 * profile headers, a timeout per try and its own retries, and never puts the key in an error.
 *
 * Same send rules as SbMirror.gs: at most 300 documents and about 3,000,000 bytes per call; only top-level documents
 * ("collection/id"); in the "config" collection any field whose name looks like a key / secret / token / password is left
 * out. Stricter than SbMirror.gs, on purpose:
 *   - every document is checked BEFORE anything is sent (one bad document cannot leave the others half written);
 *   - `allowed` (optional) names the only collections this writer may touch, so a typo cannot create a stray one;
 *   - one document over the byte limit is refused, and so is a path given twice in one list;
 *   - the number of documents the database says it took must cover every put (SbMirror.gs only added it up; a delete
 *     of a document that is not there takes none, so deletes are not counted);
 *   - the whole send has a time limit, and a piece that fails stops everything after it (a caller writes rows first and the
 *     header last, so a half-written run never shows a header that points at rows that are not there).
 * `t` (the time of the send) is filled in when a document has none. `mirror` (optional) also sends the documents whose path
 * matches to the engine's inbox (rpc `mirror`), as SbMirror.gs did for replshop / replshoprows. */

import type { DbLike } from './db.ts';
import { withTimeout } from './with-timeout.ts';

/** A document as it is sent. */
export interface FsDoc { k: 'put' | 'delete'; p: string; v: Record<string, unknown> | null; t: string }
/** A document as a job hands it over: `t` is filled in by the writer, a delete needs no value. */
export interface FsDocIn { k: 'put' | 'delete'; p: string; v?: Record<string, unknown> | null; t?: string }
export type SinkDoc = FsDocIn;
export interface DocSink { put(docs: FsDocIn[]): Promise<void> }
export interface DocSource { get(path: string): Promise<Record<string, unknown> | null> }

/** SbMirror.gs SBM */
export const SEND_BYTES = 3_000_000;
export const MAX_DOCS = 300;
/** SbMirror.gs SBM_SECRET */
const SECRET = /key|secret|token|pass/i;
const PATH = /^[A-Za-z0-9_-]{1,100}\/[^/\s]{1,200}$/;
const PROJECT = /^[a-z0-9-]{3,40}$/;
/** the Firestore project that ERP data mirrors */
export const DEFAULT_PROJECT = 'price-research-48ff3';

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export interface CleanOpts {
  /** the only collections that may be written (default: any) */
  allowed?: readonly string[];
  /** the `t` given to a document that has none (an ISO time) */
  stamp?: string;
}

/** Check the documents and drop secret-looking fields of config/*. Throws on the first bad document; sends nothing. */
export function cleanDocs(docs: unknown, o: CleanOpts = {}): FsDoc[] {
  if (!Array.isArray(docs)) throw new Error('docs must be a list');
  const out: FsDoc[] = [];
  const seen = new Set<string>();
  for (const d of docs) {
    if (!isPlain(d)) throw new Error('a document was not an object');
    const { k, p, v } = d as { k?: unknown; p?: unknown; v?: unknown };
    const t = (d as { t?: unknown }).t ?? o.stamp;
    if (k !== 'put' && k !== 'delete') throw new Error(`document "${String(p)}": k must be put or delete`);
    if (typeof p !== 'string' || !PATH.test(p)) throw new Error(`document path "${String(p).slice(0, 80)}" is not collection/id`);
    const coll = p.split('/')[0];
    if (o.allowed && !o.allowed.includes(coll)) throw new Error(`collection "${coll}" is not one this writer may touch`);
    if (typeof t !== 'string' || !Number.isFinite(Date.parse(t))) throw new Error(`document "${p}": t must be a time`);
    if (seen.has(p)) throw new Error(`document "${p}" is in the list twice`);
    seen.add(p);
    if (k === 'delete') { out.push({ k, p, v: null, t }); continue; }
    if (!isPlain(v)) throw new Error(`document "${p}": v must be an object`);
    const val: Record<string, unknown> = {};
    for (const key of Object.keys(v)) if (!(coll === 'config' && SECRET.test(key))) val[key] = v[key];
    const doc: FsDoc = { k, p, v: val, t };
    if (JSON.stringify(doc).length > SEND_BYTES) throw new Error(`document "${p}" is larger than ${SEND_BYTES} bytes`);
    out.push(doc);
  }
  return out;
}

/** The pieces a list is sent in: SbMirror.gs sbmPost_'s rule (flush before a document that would pass the limits). */
export function batches(docs: FsDoc[]): FsDoc[][] {
  const out: FsDoc[][] = [];
  let batch: FsDoc[] = [], size = 0;
  for (const c of docs) {
    const s = JSON.stringify(c).length;
    if (batch.length && (size + s > SEND_BYTES || batch.length >= MAX_DOCS)) { out.push(batch); batch = []; size = 0; }
    batch.push(c); size += s;
  }
  if (batch.length) out.push(batch);
  return out;
}

export interface SinkOpts {
  project?: string;
  now?: () => number;
  /** all the pieces together must be sent within this long (default 2 minutes) */
  limitMs?: number;
  /** the only collections this writer may touch (default: any) */
  allowed?: readonly string[];
  /** also send the documents whose path matches to the engine's inbox (rpc `mirror`), as SbMirror.gs did for replshop */
  mirror?: { match: RegExp; screen: string };
}

export class SupabaseDocSink implements DocSink {
  core: Pick<DbLike, 'rpc'>;
  project: string;
  now: () => number;
  limitMs: number;
  allowed?: readonly string[];
  mirror?: { match: RegExp; screen: string };
  constructor(core: Pick<DbLike, 'rpc'>, o: SinkOpts = {}) {
    this.core = core;
    this.project = o.project ?? DEFAULT_PROJECT;
    if (!PROJECT.test(this.project)) throw new Error('the project name is not valid');
    this.now = o.now || Date.now;
    this.limitMs = o.limitMs ?? 120_000;
    this.allowed = o.allowed;
    this.mirror = o.mirror;
  }

  async put(docs: FsDocIn[]): Promise<void> {
    const t0 = this.now();
    const clean = cleanDocs(docs, { allowed: this.allowed, stamp: new Date(t0).toISOString() });
    const late = () => this.now() - t0 > this.limitMs;
    for (const batch of batches(clean)) {
      if (late()) throw new Error('ERP data fs_docs_put: out of time before every document was sent');
      const taken = Number(await this.core.rpc('fs_docs_put', { p_project: this.project, p_docs: batch }));
      const puts = batch.filter(d => d.k === 'put').length;
      if (!Number.isFinite(taken) || taken < puts) throw new Error(`ERP data fs_docs_put took ${Number.isFinite(taken) ? taken : 0} of ${puts} documents`);
    }
    if (this.mirror && this.project === DEFAULT_PROJECT) {
      const m = this.mirror;
      for (const batch of batches(clean.filter(d => m.match.test(d.p)))) {
        if (late()) throw new Error('ERP data mirror: out of time before every document was sent');
        await this.core.rpc('mirror', { p_changes: batch.map(d => ({ k: d.k, p: 'fs/' + d.p, v: d.v, t: d.t })), p_screen: m.screen });
      }
    }
  }
}

export class SupabaseDocSource implements DocSource {
  core: Pick<DbLike, 'rpc'>;
  timeoutMs: number;
  constructor(core: Pick<DbLike, 'rpc'>, timeoutMs = 20_000) { this.core = core; this.timeoutMs = timeoutMs; }

  /** "collection/id" → the document, or null when there is none (or it is not an object). */
  async get(path: string): Promise<Record<string, unknown> | null> {
    if (typeof path !== 'string' || !PATH.test(path)) throw new Error(`document path "${String(path).slice(0, 80)}" is not collection/id`);
    const i = path.indexOf('/');
    const r = await withTimeout(() => this.core.rpc('fs_get', { p_coll: path.slice(0, i), p_id: path.slice(i + 1) }), this.timeoutMs, `ERP data fs_get ${path}`);
    return isPlain(r) ? r : null;
  }
}
