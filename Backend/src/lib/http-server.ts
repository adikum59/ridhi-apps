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
import { erpDoor, type DoorDeps } from '../erp/door.ts';
import { RepeatGuard } from '../erp/actions/rfd-challan.ts';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

export interface ServerDeps extends Omit<Deps, 'routes'> {
  apiRoutes: Route[];
  saveRoutes: Route[];
  /** Extra facts for /health: queue counts, timers running. */
  health?: () => object;
  /** Tests only: stands in for the database behind the ERP door. */
  erpFetch?: typeof fetch;
  /** The ERP rules' look at ERP data (server key). Without it the door saves with no rule notes. */
  erpRules?: DoorDeps['rules'];
  /** One database transaction as the signed-in person, for all-or-nothing actions (PgDb.tx). */
  erpTx?: DoorDeps['tx'];
  /** The Order Console's lines worked out on the server (erp/order-lines.ts). Without it the route says it is off. */
  orderLines?: { query(raw: unknown): Promise<{ ok: boolean; [k: string]: unknown }>; book?(raw: unknown): Promise<{ ok: boolean; [k: string]: unknown }> };
}

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
const MAX_BODY = 1_000_000;
const MAX_ERP_BODY = 8_000_000;   // the same cap the database puts on one save

function send(res: ServerResponse, a: Answer): void {
  res.writeHead(a.status, a.headers);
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
    const error = String((e as Error)?.message || e).slice(0, 300);
    d.log?.({ read: 'order-lines', who: email, ok: false, error });
    return { ok: false, error };
  }
}

export function requestHandler(d: ServerDeps) {
  const repeat = new RepeatGuard();   // one per running server: a repeated action request writes nothing twice
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const path = url.pathname.replace(/\/+$/, '') || '/';
      if (path === '/health') {
        send(res, { status: 200, headers: JSON_HEADERS, body: JSON.stringify({ ok: true, ...(d.health ? d.health() : {}) }) });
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
        if (req.method === 'OPTIONS') { send(res, { status: 204, headers: { ...JSON_HEADERS, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Allow-Private-Network': 'true' }, body: '' }); return; }
        const out = await orderLinesRead(d, req.method || 'GET', req.method === 'POST' ? await readBody(req) : '');
        const body = JSON.stringify(out);
        // ~500 KB of JSON per 600 lines shrinks to a fraction gzipped; every browser asks for it
        if (/\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) && body.length > 2048) {
          const z = gzipSync(body);
          res.writeHead(200, { ...JSON_HEADERS, 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' });
          res.end(z);
        } else send(res, { status: 200, headers: JSON_HEADERS, body });
        return;
      }
      const door = path.match(/^\/erp\/(save|read|action\/rfd-challan|action\/receive-challan|action\/approve-sales-order|action\/approve-vendor-order|action\/due-receive)$/);
      if (door) {
        if (req.method === 'OPTIONS') { send(res, { status: 204, headers: { ...JSON_HEADERS, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type',
          // a page on our https site may call this backend on the same PC (127.0.0.1): Chrome asks first, this says yes
          'Access-Control-Allow-Private-Network': 'true' }, body: '' }); return; }
        if (req.method !== 'POST' || !d.verifyIdToken) { send(res, { status: 200, headers: JSON_HEADERS, body: JSON.stringify({ ok: false, error: 'The ERP door takes POST only.' }) }); return; }
        const raw = await readBody(req, MAX_ERP_BODY);
        const out = await erpDoor({ verifyIdToken: d.verifyIdToken, rules: d.erpRules, repeat, log: d.log, now: d.now, fetch: d.erpFetch, tx: d.erpTx }, door[1], raw);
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
