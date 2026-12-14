/* Shopify Admin GraphQL, WRITE side, for ONE thing only: telling Shopify an order's fulfilment order is being worked on
 * (fulfillmentOrderReportProgress), which the MCF route does after Amazon has accepted a parcel (Pricing-API/Mcf.gs shopifyGql_ +
 * shopifyMarkInProgress_). The read side (the fulfilment orders list) is the existing client in shopify.ts.
 *
 * Kept narrow on purpose: the query is a fixed text, the only thing the caller supplies is a fulfilment order id, and it must be a number.
 * GraphQL answers "200 OK" with the failure inside the body, so the body is always read: `errors`, `userErrors` and a missing result are
 * all errors here (the .gs treated a missing result as success with an empty status; a write that quietly did nothing is the worst outcome).
 *
 * SETTINGS (names only; values live in the server's secrets):
 *   SHOPIFY_SP_DOMAIN / SHOPIFY_CPC_DOMAIN     the same as the read client
 *   SHOPIFY_SP_WRITE_TOKEN / SHOPIFY_CPC_WRITE_TOKEN   OPTIONAL: a token that may WRITE fulfilment orders (scope
 *       write_merchant_managed_fulfillment_orders plus the fulfill_and_ship_orders permission). When absent, SHOPIFY_SP_TOKEN / SHOPIFY_CPC_TOKEN
 *       is used, as Apps Script used its one token; if that one is read-only, Shopify answers 401/403 and the step reports it as data.
 *   SHOPIFY_GQL_VERSION  optional "YYYY-MM", default 2026-07 (the version the mutation lives in; the read side stays on 2024-10).
 *
 * One try, no retry (a write is not repeated behind anyone's back), a time limit, a size limit, redirects refused, secrets scrubbed. */

import type { Env } from './env.ts';
import { ShopifyError, checkToken, normalizeDomain, scrub, type ShopifyStore } from './shopify.ts';

export const GQL_VERSION = '2026-07';
export const REPORT_PROGRESS_QUERY = 'mutation($id: ID!) {  fulfillmentOrderReportProgress(id: $id) {    fulfillmentOrder { id status }    userErrors { field message }  }}';

export interface ProgressResult { id: string; status: string }
export interface ShopifyProgress {
  /** Move one fulfilment order (its numeric id) to "in progress". Throws ShopifyError. */
  reportProgress(store: ShopifyStore, fulfillmentOrderId: string): Promise<ProgressResult>;
}

export interface ProgressOptions {
  env: Env;
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxBodyChars?: number;
}

const NUMERIC_ID = /^\d{1,20}$/;

export function createShopifyProgress(o: ProgressOptions): ShopifyProgress {
  const f = o.fetch || fetch;
  const timeoutMs = o.timeoutMs ?? 15_000;
  const maxBody = o.maxBodyChars ?? 1_000_000;
  const version = (() => { const v = o.env('SHOPIFY_GQL_VERSION'); return /^\d{4}-\d{2}$/.test(v) ? v : GQL_VERSION; })();

  return {
    async reportProgress(store, fulfillmentOrderId) {
      if (store !== 'SP' && store !== 'CPC') throw new ShopifyError('request', `Unknown store "${String(store)}".`);
      if (typeof fulfillmentOrderId !== 'string' || !NUMERIC_ID.test(fulfillmentOrderId)) throw new ShopifyError('request', 'The fulfilment order id must be a number.', { store });
      let domain: string, token: string;
      try {
        domain = normalizeDomain(o.env(`SHOPIFY_${store}_DOMAIN`));
        token = checkToken(o.env(`SHOPIFY_${store}_WRITE_TOKEN`) || o.env(`SHOPIFY_${store}_TOKEN`));
      } catch (e) {
        throw new ShopifyError('config', `${store}: ${e instanceof ShopifyError ? e.message : 'the Shopify settings could not be read.'}`, { store });
      }
      const url = `https://${domain}/admin/api/${version}/graphql.json`;
      let r: Response;
      try {
        r = await f(url, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
          headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: REPORT_PROGRESS_QUERY, variables: { id: 'gid://shopify/FulfillmentOrder/' + fulfillmentOrderId } }),
        });
      } catch (e) {
        const name = String((e as { name?: unknown })?.name || '');
        throw name === 'TimeoutError' || name === 'AbortError'
          ? new ShopifyError('timeout', `Shopify ${store}: no answer within ${Math.round(timeoutMs / 1000)} s.`, { store })
          : new ShopifyError('network', `Shopify ${store}: the connection failed.`, { store });
      }
      let text: string;
      try { text = await r.text(); } catch { throw new ShopifyError('network', `Shopify ${store}: the answer could not be read.`, { store }); }
      if (r.status === 401 || r.status === 403) {
        throw new ShopifyError('auth', `Shopify ${r.status}: this token cannot write fulfilment orders. It needs write_merchant_managed_fulfillment_orders and fulfill_and_ship_orders, and a token issued before those scopes were added will not have them.`, { status: r.status, store });
      }
      if (r.status === 429) throw new ShopifyError('rate', `Shopify ${store}: too many requests (429); nothing was changed.`, { status: 429, store });
      if (r.status >= 300) throw new ShopifyError('http', `Shopify ${r.status}: ${scrub(text, token).slice(0, 200)}`, { status: r.status, store });
      if (text.length > maxBody) throw new ShopifyError('body', `Shopify ${store}: the answer is larger than ${maxBody} characters.`, { store });
      let d: any;
      try { d = JSON.parse(text || '{}'); } catch { throw new ShopifyError('body', `Shopify ${store}: the answer is not JSON.`, { store }); }
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw new ShopifyError('body', `Shopify ${store}: the answer is not an object.`, { store });
      if (Array.isArray(d.errors) && d.errors.length) {
        throw new ShopifyError('request', 'Shopify GraphQL: ' + scrub(String(d.errors[0]?.message || ''), token).slice(0, 200), { store });
      }
      const p = d.data && typeof d.data === 'object' ? d.data.fulfillmentOrderReportProgress : undefined;
      if (!p || typeof p !== 'object') throw new ShopifyError('body', `Shopify ${store}: the answer holds no progress result, so it is not known what happened.`, { store });
      const errs = (Array.isArray(p.userErrors) ? p.userErrors : []).map((e: any) => e?.message).filter(Boolean);
      if (errs.length) throw new ShopifyError('request', scrub(errs.join('; '), token).slice(0, 200), { store });
      const fo = p.fulfillmentOrder && typeof p.fulfillmentOrder === 'object' ? p.fulfillmentOrder : {};
      // What Shopify SAYS it is now — not what this code hoped it would be.
      return { id: String(fo.id || 'gid://shopify/FulfillmentOrder/' + fulfillmentOrderId), status: String(fo.status || '') };
    },
  };
}
