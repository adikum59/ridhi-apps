/* Shopify Admin GraphQL: read orders with their lines, parcels (fulfillments), tracking numbers and parcel events.
 * READS ONLY — nothing here ever writes to Shopify.
 *
 * Gentle on Shopify's limits:
 *   · page size starts at 25 orders and halves if Shopify says the query is too expensive (MAX_COST_EXCEEDED)
 *   · waits when the cost bucket runs low (extensions.cost.throttleStatus), and on THROTTLED
 *   · fields that need extra Shopify access (journey/UTM, ship-to address) are dropped by themselves if refused,
 *     so a missing permission never stops the whole job */

import { call, sleep } from './http.ts';
import { SHOPIFY_API_VERSION, type ShopCred } from './config.ts';

const MONEY = (f: string) => `${f} { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }`;

export interface QueryParts { journey: boolean; address: boolean }

export function orderFields(p: QueryParts): string {
  return `
    id name createdAt updatedAt processedAt cancelledAt cancelReason test
    displayFinancialStatus displayFulfillmentStatus tags sourceName note discountCodes
    currencyCode presentmentCurrencyCode
    ${MONEY('subtotalPriceSet')} ${MONEY('totalDiscountsSet')} ${MONEY('totalShippingPriceSet')}
    ${MONEY('totalTaxSet')} ${MONEY('totalPriceSet')} ${MONEY('totalRefundedSet')}
    shippingLine { title }
    ${p.address ? 'shippingAddress { city provinceCode countryCodeV2 }' : ''}
    ${p.journey ? 'customerJourneySummary { firstVisit { landingPage referrerUrl utmParameters { source medium campaign content term } } }' : ''}
    lineItems(first: 50) { nodes {
      id sku title variantTitle quantity currentQuantity unfulfilledQuantity
      originalUnitPriceSet { shopMoney { amount } } totalDiscountSet { shopMoney { amount } }
      product { id productType } variant { id } } }
    fulfillments(first: 10) {
      id status displayStatus createdAt updatedAt inTransitAt estimatedDeliveryAt deliveredAt
      service { serviceName }
      trackingInfo(first: 5) { company number url }
      fulfillmentLineItems(first: 50) { nodes { quantity lineItem { id } } }
      events(first: 20) { nodes { id status happenedAt message city province country } } }`;
}

export class Shopify {
  cred: ShopCred;
  parts: QueryParts = { journey: true, address: true };
  pageSize = 25;
  calls = 0;
  constructor(cred: ShopCred) { this.cred = cred; }

  private async gql(query: string, variables: Record<string, unknown>): Promise<any> {
    for (let attempt = 0; attempt < 6; attempt++) {
      this.calls++;
      const r = await call('Shopify GraphQL', `https://${this.cred.host}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
        method: 'POST',
        headers: { 'X-Shopify-Access-Token': this.cred.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables }),
      }, 4, 2000);
      const j = await r.json() as any;
      const errs: any[] = j.errors || [];
      const codes = errs.map(e => e?.extensions?.code);
      if (codes.includes('THROTTLED')) { await sleep(2000 * (attempt + 1)); continue; }
      if (errs.length) {
        const err = new Error('Shopify: ' + JSON.stringify(errs).slice(0, 400)) as Error & { codes?: string[] };
        err.codes = codes;
        throw err;
      }
      // keep half the bucket free for everything else that uses this store's API (Sellora, the ERP)
      const t = j.extensions?.cost?.throttleStatus;
      if (t && t.currentlyAvailable < t.maximumAvailable / 2) {
        const need = t.maximumAvailable / 2 - t.currentlyAvailable;
        await sleep(Math.min(10_000, Math.ceil(need / Math.max(t.restoreRate, 1)) * 1000));
      }
      return j.data;
    }
    throw new Error('Shopify: still throttled after 6 tries');
  }

  /** Runs a query; on a refused field or a too-expensive query, adjusts and tries again. */
  private async gqlAdaptive(build: () => string, variables: () => Record<string, unknown>): Promise<any> {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        return await this.gql(build(), variables());
      } catch (e) {
        const msg = String((e as Error).message);
        const codes = (e as any).codes || [];
        if ((codes.includes('MAX_COST_EXCEEDED') || /max.?cost|too complex/i.test(msg)) && this.pageSize > 1) {
          this.pageSize = Math.max(1, Math.floor(this.pageSize / 2));
          continue;
        }
        if (this.parts.journey && /customerJourneySummary|journey/i.test(msg)) { this.parts.journey = false; continue; }
        if (this.parts.address && /shippingAddress|protected customer data|ACCESS_DENIED/i.test(msg)) { this.parts.address = false; continue; }
        throw e;
      }
    }
    throw new Error('Shopify: query could not be made to work');
  }

  /** Any query (used by setup.ts for the app's own webhooks). Errors are thrown as they come. */
  query(q: string, variables: Record<string, unknown> = {}): Promise<any> { return this.gql(q, variables); }

  /** The store's currency (e.g. "USD"). */
  async currency(): Promise<string> {
    const d = await this.gql('{ shop { currencyCode } }', {});
    return String(d.shop.currencyCode || 'USD');
  }

  /** A ShopifyQL report (the same language as Shopify's Analytics). Needs the read_reports permission.
   * Returns the rows as objects keyed by column name. Shopify's own parse error is thrown as the message. */
  async shopifyql(ql: string): Promise<Record<string, any>[]> {
    const ask = (pe: string) => this.gql(
      `query($q: String!) { shopifyqlQuery(query: $q) { tableData { columns { name } rows } parseErrors${pe} } }`, { q: ql });
    let d: any;
    try { d = await ask(''); }
    catch (e) {
      if (!/selection|subfield|Object type/i.test(String((e as Error).message))) throw e;
      d = await ask(' { message }');                         // newer schemas return objects instead of strings
    }
    const r = d.shopifyqlQuery;
    const errs: any[] = r.parseErrors || [];
    if (errs.length) throw new Error('ShopifyQL: ' + errs.map(x => (typeof x === 'string' ? x : x.message)).join('; ').slice(0, 400));
    const td = r.tableData || { columns: [], rows: [] };
    const names: string[] = (td.columns || []).map((c: any) => c.name);
    return (td.rows || []).map((row: any) => Array.isArray(row) ? Object.fromEntries(names.map((n, i) => [n, row[i]])) : row);
  }

  // ---- catalog, stock, refunds (READS ONLY; used by catalog.ts) --------------------------------------------------------
  catalogParts = { levels: true, cost: true, returnTracking: true };

  async shopInfo(): Promise<any> {
    const d = await this.gql('{ shop { id name myshopifyDomain primaryDomain { host } ianaTimezone currencyCode plan { displayName } } }', {});
    return d.shop;
  }

  async locations(): Promise<any[]> {
    const d = await this.gql('{ locations(first: 100, includeInactive: true) { nodes { id name isActive address { countryCode } } } }', {});
    return d.locations.nodes;
  }

  async collectionsPage(after: string | null) {
    const d = await this.gql(`query($after: String) { collections(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor } nodes { id handle title seo { title description } ruleSet { appliedDisjunctively } } } }`, { after });
    return d.collections as { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: any[] };
  }

  /** One page of products with variants, pictures, collections and stock. Too expensive → fewer products per page; a field the app may not read → left out. */
  async productsPage(search: string | null, after: string | null) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const p = this.catalogParts;
      const q = `query($n: Int!, $after: String, $q: String) {
        products(first: $n, after: $after, query: $q, sortKey: UPDATED_AT) {
          pageInfo { hasNextPage endCursor }
          nodes { id handle title productType vendor tags status onlineStoreUrl createdAt updatedAt seo { title description }
            featuredMedia { preview { image { url } } }
            media(first: 20) { nodes { ... on MediaImage { id alt image { url } } } }
            collections(first: 40) { nodes { id } }
            variants(first: 100) { nodes { id sku barcode title price compareAtPrice
              inventoryItem { id ${p.cost ? 'unitCost { amount currencyCode }' : ''} measurement { weight { value unit } }
                ${p.levels ? 'inventoryLevels(first: 20) { nodes { location { id } quantities(names: ["available", "on_hand", "committed", "incoming"]) { name quantity } } }' : ''} } } } } } }`;
      try {
        const d = await this.gql(q, { n: this.pageSize, after, q: search });
        return d.products as { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: any[] };
      } catch (e) {
        const msg = String((e as Error).message), codes = (e as any).codes || [];
        if ((codes.includes('MAX_COST_EXCEEDED') || /max.?cost|too complex/i.test(msg)) && this.pageSize > 1) { this.pageSize = Math.max(1, Math.floor(this.pageSize / 2)); continue; }
        if (p.levels && /inventoryLevels|quantities|read_inventory|read_locations/i.test(msg)) { p.levels = false; continue; }
        if (p.cost && /unitCost|read_inventory/i.test(msg)) { p.cost = false; continue; }
        throw e;
      }
    }
    throw new Error('Shopify: the products query could not be made to work');
  }

  /** One page of orders that have a refund or a return, oldest change first. */
  async refundsPage(search: string, after: string | null) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const p = this.catalogParts;
      const q = `query($n: Int!, $after: String, $q: String!) {
        orders(first: $n, after: $after, query: $q, sortKey: UPDATED_AT) {
          pageInfo { hasNextPage endCursor }
          nodes { id updatedAt
            refunds { id createdAt totalRefundedSet { shopMoney { amount currencyCode } }
              refundLineItems(first: 50) { nodes { quantity restockType subtotalSet { shopMoney { amount } } lineItem { id } } } }
            returns(first: 10) { nodes { id status closedAt returnLineItems(first: 3) { nodes { ... on ReturnLineItem { returnReason } } }
              ${p.returnTracking ? 'reverseFulfillmentOrders(first: 3) { nodes { reverseDeliveries(first: 3) { nodes { deliverable { ... on ReverseDeliveryShippingDeliverable { tracking { number carrierName } } } } } } }' : ''} } } } } }`;
      try {
        const d = await this.gql(q, { n: Math.min(this.pageSize, 25), after, q: search });
        return d.orders as { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: any[] };
      } catch (e) {
        const msg = String((e as Error).message), codes = (e as any).codes || [];
        if ((codes.includes('MAX_COST_EXCEEDED') || /max.?cost|too complex/i.test(msg)) && this.pageSize > 1) { this.pageSize = Math.max(1, Math.floor(this.pageSize / 2)); continue; }
        if (p.returnTracking && /reverse|deliverable|tracking/i.test(msg)) { p.returnTracking = false; continue; }
        throw e;
      }
    }
    throw new Error('Shopify: the refunds query could not be made to work');
  }

  /** One page of orders matching a Shopify search (e.g. "updated_at:>='…'"). */
  async ordersPage(search: string, sortKey: 'UPDATED_AT' | 'CREATED_AT', reverse: boolean, after: string | null) {
    const data = await this.gqlAdaptive(
      () => `query($n: Int!, $after: String, $q: String!, $reverse: Boolean!) {
        orders(first: $n, after: $after, query: $q, sortKey: ${sortKey}, reverse: $reverse) {
          pageInfo { hasNextPage endCursor }
          nodes { ${orderFields(this.parts)} } } }`,
      () => ({ n: this.pageSize, after, q: search, reverse }),
    );
    return data.orders as { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: any[] };
  }

  /** One order by its Shopify id (number or gid). */
  async order(id: string | number): Promise<any | null> {
    const gid = String(id).startsWith('gid://') ? String(id) : `gid://shopify/Order/${id}`;
    const data = await this.gqlAdaptive(
      () => `query($id: ID!) { order(id: $id) { ${orderFields(this.parts)} } }`,
      () => ({ id: gid }),
    );
    return data.order || null;
  }
}
