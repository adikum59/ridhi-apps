/* Shared by the MCF tests: a fake gateway (it records what would be sent and answers what the test says), a good order, and the way a
 * request is asked of the front door. No network, no keys. */

import { handle, type Route } from '../src/lib/router.ts';
import { NotOwnerError, type AmazonGateway } from '../src/lib/gateway.ts';
import { FakeDb, ENV, envFrom } from './fakes.ts';

export interface Sent { op: string; brand: string; method: string; pathQuery: string; body?: any; ctx: { dataset: string; job?: string } }

/** The query part exactly as the .gs wrote it into the path (encodeURIComponent, in the order given, nothing for an empty value). */
export function pathQuery(req: { path: string; query?: Record<string, string | number | undefined> }): string {
  const q = Object.entries(req.query || {}).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => k + '=' + encodeURIComponent(String(v)));
  return req.path + (q.length ? '?' + q.join('&') : '');
}

export class FakeGw {
  sent: Sent[] = [];
  flushes = 0;
  /** false = the dataset belongs to Apps Script: every call is refused, nothing is recorded as sent */
  owned = true;
  refused = 0;
  answer: (s: Sent) => unknown | Promise<unknown>;
  constructor(answer: (s: Sent) => unknown | Promise<unknown>) { this.answer = answer; }
  async call(op: string, brand: string, req: { method?: string; path: string; query?: Record<string, string | number | undefined>; body?: unknown }, ctx: { dataset: string; job?: string }): Promise<any> {
    if (!this.owned) { this.refused++; throw new NotOwnerError(ctx.dataset, 'apps-script'); }
    const s: Sent = { op, brand, method: req.method || 'GET', pathQuery: pathQuery(req), body: req.body === undefined ? undefined : JSON.parse(JSON.stringify(req.body)), ctx };
    this.sent.push(s);
    return this.answer(s);
  }
  async flush(): Promise<void> { this.flushes++; }
  asGateway(): AmazonGateway { return this as unknown as AmazonGateway; }
}

export const goodOrder = (): any => ({
  no: '#1042', id: '6012345678901', at: '2026-12-10', brand: 'SP', shop: '', speed: 'Standard', comment: 'Thank you!',
  ship: { name: 'Ann Lee', a1: '1 Main St', a2: 'Apt 2', city: 'Town', state: 'NY', zip: '10001', country: 'US', phone: '555-0100' },
  items: [{ sku: 'KUR-RED-M', qty: 2 }, { sku: 'PNT-BLU-S', qty: 1 }],
});

export interface AskOpts {
  routes: Route[];
  /** setting values on top of the test environment (API_KEY and the logins are always there) */
  env?: Record<string, string>;
  gateway?: (() => Promise<AmazonGateway>) | null;
  db?: FakeDb;
  now?: () => number;
}

/** One POST through the real front door (key check, routing, answer JSON). */
export async function post(body: Record<string, unknown>, o: AskOpts): Promise<any> {
  const env = envFrom({ ...ENV, ...(o.env || {}) });
  const gateway = o.gateway === null ? undefined : o.gateway;
  const res = await handle({ env, db: o.db || new FakeDb(), routes: o.routes, gateway, now: o.now }, 'POST', {}, JSON.stringify({ key: 'secret-key', ...body }));
  return JSON.parse(res.body);
}
