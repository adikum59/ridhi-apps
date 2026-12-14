/* The front door as a plain Node web server, for running the backend outside Google (this PC, DigitalOcean).
 * The same router answers as on Google, so pages see no difference:
 *
 *   /  or /api   the Apps Script routes (src/routes)
 *   /save        saves that must reach an outside service (src/saves)
 *   /erp/action/rfd-challan   make an RFD challan in one step (src/erp/actions)
 *   /erp/save, /erp/read   the ERP door (src/erp/door.ts): sign-in checked here, then the database
 *   /health      is it up, and how is the queue doing (no key needed; says nothing private)
 *
 * GET parameters come from the query string (first value of each); POST bodies are text, at most 1 MB. */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { handle, type Answer, type Deps, type Route } from './router.ts';
import { erpDoor, TX_ACTION_NAMES, type DoorDeps } from '../erp/door.ts';
import { RepeatGuard } from '../erp/actions/rfd-challan.ts';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { allowedOrigin, RateLimiter, callerAddress, publicError } from './guard.ts';

export interface ServerDeps extends Omit<Deps, 'routes'> {
  apiRoutes: Route[];
  saveRoutes: Route[];
  /** Extra facts for /health: queue counts, timers running. */
  health?: () => object;
  /** Tests only: stands in for the database behind the ERP door. */
  erpFetch?: typeof fetch;
  /** The ERP rules' look at ERP data (server key). Without it the door saves with no rule notes. */
  erpRules?: DoorDeps['rules'];
  /** ERP_RULES (notes by default, or enforce) and ERP_ACCESS (off by default, notes, enforce): see DoorDeps. */
  erpRuleMode?: DoorDeps['ruleMode'];
  erpAccessMode?: DoorDeps['accessMode'];
  /** ERP_ACTIONS_OPEN=on: every registered server save has its /erp/action/<name> route. Off = only the first eleven. */
  erpActionsOpen?: boolean;
  /** One database transaction as the signed-in person, for all-or-nothing actions (PgDb.tx). */
  erpTx?: DoorDeps['tx'];
  /** The page's own lookups for the server saves (Job Work, Finished Goods entry, FBA lists). Without them those saves refuse in plain words. */
  erpPages?: Pick<DoorDeps, 'jobWorkPage' | 'fgEntry' | 'fbaLists'>;
  /** The Order Console's lines worked out on the server (erp/order-lines.ts). Without it the route says it is off. */
  orderLines?: { query(raw: unknown): Promise<{ ok: boolean; [k: string]: unknown }>; book?(raw: unknown): Promise<{ ok: boolean; [k: string]: unknown }> };
  /** The fast screen reads (erp/reads/*), by screen name; a screen not in here says it is switched off. */
  screenReads?: Record<string, { query(raw: unknown, who?: string): Promise<{ ok: boolean; [k: string]: unknown }> }>;
}

// 3 Dec (security review): no '*' any more — each answer names the ERP site that asked, or no site at all (guard.ts)
const JSON_HEADERS: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const MAX_BODY = 1_000_000;
const MAX_ERP_BODY = 2_000_000;   // was 8 MB; a page's biggest save is far under this (the server's own saves are not bodies)

/** CORS for one request, kept on its own response (never shared between requests): only an ERP site gets its own origin
 *  back; any other site gets nothing, and the browser then keeps the answer from that page. */
const CORS = Symbol('cors');
const corsOf = (res: ServerResponse): Record<string, string> => (res as any)[CORS] || {};
function send(res: ServerResponse, a: Answer): void {
  const h: Record<string, string> = { ...a.headers };
  delete h['Access-Control-Allow-Origin'];          // the old '*' from the Apps-Script-style router
  res.writeHead(a.status, { ...h, ...corsOf(res) });
  res.end(a.body);
}

class TooLarge extends Error {}

function readBody(req: IncomingMessage, max = MAX_BODY): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) { reject(new TooLarge()); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** POST /erp/read/order-lines  { idToken, filters?, sort?, offset?, limit? }  →  { ok, release, at, total, offset, rows }
 *  A signed-in ERP person only; never a vendor (the Order Console is the office's screen). Never throws. */
export async function orderLinesRead(d: ServerDeps, method: string, raw: string): Promise<object> {
  if (method !== 'POST') return { ok: false, error: 'Order lines take POST only.' };
  if (!d.orderLines || !d.verifyIdToken) return { ok: false, error: 'Order lines are not switched on on this server.' };
  let p: any;
  try { p = JSON.parse(raw || '{}'); } catch { return { ok: false, error: 'Body was not JSON.' }; }
  const token = String(p?.idToken || '');
  const email = token ? await d.verifyIdToken(token).catch(() => null) : null;
  if (!email) return { ok: false, error: 'Sign in again — the server could not confirm who you are.' };
  try {
    if (d.erpRules?.isVendor && await d.erpRules.isVendor(email)) return { ok: false, error: 'The Order Console is not open to vendor logins.' };
  } catch { return { ok: false, error: 'Could not check your access — try again.' }; }
  const t0 = Date.now();
  try {
    // { book: true } = the whole book view (columns, dropdowns, tiles); otherwise plain lines
    const out = p && p.book === true && d.orderLines.book ? await d.orderLines.book(p) : await d.orderLines.query(p);
    d.log?.({ read: 'order-lines', who: email, ok: out.ok, total: (out as any).total, ms: Date.now() - t0 });
    return out;
  } catch (e) {
    const full = String((e as Error)?.message || e).slice(0, 500), shown = publicError(full);
    d.log?.({ read: 'order-lines', who: email, ok: false, error: full, ref: shown.ref });
    return { ok: false, error: shown.error };
  }
}

/** POST /erp/read/<screen>  { idToken, ...the screen's query }  →  the screen's rows worked out on the server (erp/reads/*).
 *  The same door as the Order Console read: a signed-in ERP person only, never a vendor; never throws. */
export async function screenRead(d: ServerDeps, name: string, method: string, raw: string): Promise<object> {
  if (method !== 'POST') return { ok: false, error: 'This read takes POST only.' };
  const svc = d.screenReads?.[name];
  if (!svc || !d.verifyIdToken) return { ok: false, error: `The ${name} read is not switched on on this server.` };
  let p: any;
  try { p = JSON.parse(raw || '{}'); } catch { return { ok: false, error: 'Body was not JSON.' }; }
  const token = String(p?.idToken || '');
  const email = token ? await d.verifyIdToken(token).catch(() => null) : null;
  if (!email) return { ok: false, error: 'Sign in again — the server could not confirm who you are.' };
  try {
    if (d.erpRules?.isVendor && await d.erpRules.isVendor(email)) return { ok: false, error: 'This screen is not open to vendor logins.' };
  } catch { return { ok: false, error: 'Could not check your access — try again.' }; }
  const t0 = Date.now();
  try {
    delete p.idToken;
    const out = await svc.query(p, email);
    d.log?.({ read: name, who: email, ok: out.ok, total: (out as any).total, ms: Date.now() - t0 });
    return out;
  } catch (e) {
    const full = String((e as Error)?.message || e).slice(0, 500), shown = publicError(full);
    d.log?.({ read: name, who: email, ok: false, error: full, ref: shown.ref });
    return { ok: false, error: shown.error };
  }
}

/** Send a read's answer as JSON, gzipped when the browser takes it and it is worth it. */
function sendJson(req: IncomingMessage, res: ServerResponse, out: object): void {
  const body = JSON.stringify(out);
  if (/\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) && body.length > 2048) {
    res.writeHead(200, { ...JSON_HEADERS, ...corsOf(res), 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding, Origin' });
    res.end(gzipSync(body));
  } else send(res, { status: 200, headers: JSON_HEADERS, body });
}

export function requestHandler(d: ServerDeps) {
  const repeat = new RepeatGuard();   // one per running server: a repeated action request writes nothing twice
  const setting = (k: string) => { try { return d.env ? d.env(k) : ''; } catch { return ''; } };
  // speed limits (requests a minute). An office shares one address, so the address limit is generous; the person limit
  // is the real one. 0 = off.
  const perIp = new RateLimiter(Number(setting('RATE_PER_MIN_IP') || 1200));
  const perPerson = new RateLimiter(Number(setting('RATE_PER_MIN_PERSON') || 300));
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const path = url.pathname.replace(/\/+$/, '') || '/';
      const origin = allowedOrigin(req.headers.origin, setting('ERP_ORIGINS'));
      (res as any)[CORS] = origin ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' } : {};
      const preflight = (methods: string) => send(res, { status: 204, headers: { ...JSON_HEADERS, 'Access-Control-Allow-Methods': methods,
        'Access-Control-Allow-Headers': 'Content-Type',
        // a page on our own https site may call this backend on the same PC (127.0.0.1): only our sites get this yes
        ...(origin ? { 'Access-Control-Allow-Private-Network': 'true' } : {}) }, body: '' });
      if (path !== '/health' && !perIp.take(callerAddress(req.socket.remoteAddress, req.headers['x-forwarded-for']))) {
        send(res, { status: 429, headers: { ...JSON_HEADERS, 'Retry-After': '60' }, body: JSON.stringify({ ok: false, error: 'Too many requests from this address — wait a minute and try again.' }) });
        return;
      }
      if (path === '/health') {
        // 503 when the server says it is not healthy, so an outside monitor or the deploy check sees it from the status alone
        const h: any = { ok: true, ...(d.health ? d.health() : {}) };
        send(res, { status: h.ok === false ? 503 : 200, headers: JSON_HEADERS, body: JSON.stringify(h) });
        return;
      }
      if (path === '/erp/try' && /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress || '')) {
        // a test page for the door, answered only to this same computer (never on the Droplet's public address)
        const html = await readFile(new URL('../../tools/erp-door-try.html', import.meta.url), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }
      if (path === '/erp/read/order-lines') {
        if (req.method === 'OPTIONS') { preflight('POST'); return; }
        const out = await orderLinesRead(d, req.method || 'GET', req.method === 'POST' ? await readBody(req) : '');
        const body = JSON.stringify(out);
        // ~500 KB of JSON per 600 lines shrinks to a fraction gzipped; every browser asks for it
        if (/\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) && body.length > 2048) {
          const z = gzipSync(body);
          res.writeHead(200, { ...JSON_HEADERS, ...corsOf(res), 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding, Origin' });
          res.end(z);
        } else send(res, { status: 200, headers: JSON_HEADERS, body });
        return;
      }
      // the six first reads always answer (with "not switched on" while their switch is off); a newer read has a route only when its switch is on
      const read = path.match(/^\/erp\/read\/(flow|finished-goods|quality-control|sales-orders|reserve|ppc)$/)
        || (() => { const m = path.match(/^\/erp\/read\/([a-z][a-z0-9-]{0,40})$/); return m && d.screenReads && Object.prototype.hasOwnProperty.call(d.screenReads, m[1]) ? m : null; })();
      if (read) {
        if (req.method === 'OPTIONS') { preflight('POST'); return; }
        sendJson(req, res, await screenRead(d, read[1], req.method || 'GET', req.method === 'POST' ? await readBody(req) : ''));
        return;
      }
      const door = path.match(/^\/erp\/(save|read|action\/rfd-challan|action\/receive-challan|action\/approve-sales-order|action\/approve-vendor-order|action\/due-receive|action\/ppc-plan|action\/place-vendor-order|action\/accept-printer-delivery|action\/qc-pass|action\/job-work-correction|action\/freeze-payout)$/)
        // ERP_ACTIONS_OPEN=on: every registered save action has its route (the door still checks sign-in, rights and its own switches); off = only the ones above
        || (() => { const m = d.erpActionsOpen ? path.match(/^\/erp\/action\/([a-z][a-z0-9-]{0,60})$/) : null; return m && TX_ACTION_NAMES.includes(m[1]) ? [m[0], 'action/' + m[1]] : null; })();
      if (door) {
        if (req.method === 'OPTIONS') { preflight('POST'); return; }
        if (req.method !== 'POST' || !d.verifyIdToken) { send(res, { status: 200, headers: JSON_HEADERS, body: JSON.stringify({ ok: false, error: 'The ERP door takes POST only.' }) }); return; }
        const raw = await readBody(req, MAX_ERP_BODY);
        const out = await erpDoor({ verifyIdToken: d.verifyIdToken, rules: d.erpRules, ruleMode: d.erpRuleMode, accessMode: d.erpAccessMode, repeat, perPerson, log: d.log, now: d.now, fetch: d.erpFetch, tx: d.erpTx, ...(d.erpPages || {}) }, door[1], raw);
        send(res, { status: 200, headers: JSON_HEADERS, body: JSON.stringify(out) });
        return;
      }
      const routes = path === '/'|| path === '/api' ? d.apiRoutes : path === '/save' ? d.saveRoutes : null;
      if (!routes) {
        send(res, { status: 404, headers: JSON_HEADERS, body: JSON.stringify({ ok: false, error: 'Not found.' }) });
        return;
      }
      const query: Record<string, string> = {};
      url.searchParams.forEach((v, k) => { if (!(k in query)) query[k] = v; });
      const raw = req.method === 'POST' ? await readBody(req) : '';
      const deps: Deps = { env: d.env, db: d.db, routes, verifyIdToken: d.verifyIdToken, gateway: d.gateway, now: d.now, log: d.log };
      send(res, await handle(deps, req.method || 'GET', query, raw));
    } catch (e) {
      const big = e instanceof TooLarge;
      if (!res.headersSent) send(res, { status: 200, headers: JSON_HEADERS, body: JSON.stringify({ ok: false, error: big ? 'Body too large.' : 'Server error.' }) });
    }
  };
}

/** Start listening; answers the running server (port 0 = any free port, for tests). */
export function startServer(d: ServerDeps, port: number, host: string): Promise<Server> {
  const s = createServer(requestHandler(d));
  return new Promise((resolve, reject) => {
    s.once('error', reject);
    s.listen(port, host, () => resolve(s));
  });
}
