/* The Shopify analytics job, for one store: Shopify's own reports (ShopifyQL, the language behind Analytics) into the 11 sq_* tables,
 * so Flowmerce reads the database instead of asking Shopify on every page view.
 *
 * Per table, every run (in the order of TABLES, until the time budget is used):
 *   HISTORY  13 months back, in chunks, oldest first, up to 4 days ago. Those days are final (is_final = true) and never read again.
 *            The cursor remembers how far each table got, so a run that stops on its time limit carries on next time.
 *   REFRESH  the last 3 days plus today, read again when the last refresh is 5.5 hours old (is_final = false until they age out).
 * Each table fails on its own: Shopify's own parse error is kept in the cursor and the job log. A table that failed is tried again
 * after 24 hours (a missing Shopify dataset must not be asked every 5 minutes). Required tables make the run "partial", optional ones do not.
 * READS ONLY. No customer data: rows are counts and sums by day, page, product and device. */

import type { Db } from './db.ts';
import type { Shopify } from './shopify.ts';

export const HISTORY_DAYS = 396;           // about 13 months
export const FINAL_AFTER_DAYS = 4;         // a day older than this is final
const REFRESH_EVERY_MS = 5.5 * 3_600_000;
const RETRY_FAILED_MS = 24 * 3_600_000;
const RETRY_THROTTLED_MS = 20 * 60_000;              // Shopify said "slow down": that is not a broken query, try again soon
const LIMIT = 10_000;

// ---- small readers ------------------------------------------------------------------------------------------------
export const dayOf = (v: unknown): string | null => { const s = String(v ?? ''); return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null; };
export const num = (v: unknown): number | null => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
export const int = (v: unknown): number | null => { const n = num(v); return n === null ? null : Math.round(n); };
export const txt = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const money = (v: unknown) => { const n = num(v); return n === null ? null : Math.round(n * 100) / 100; };

interface Ctx { currency: string; finalBefore: string; human: string }   // human: how Shopify spells the human value of human_or_bot_session
type Row = Record<string, any>;

export interface Def {
  table: string;
  required: boolean;
  chunkDays: number;                      // days per ShopifyQL call while loading history
  humanOnly?: boolean;                    // the query filters out bots, so it needs ctx.human
  ql: (from: string, to: string, c: Ctx) => string;
  map: (r: Row, c: Ctx) => Row | null;
  key: string[];                          // the columns that make a row unique (the table's primary key, apart from the store)
  enrich?: (shop: Shopify, from: string, to: string, rows: Row[]) => Promise<void>;   // a second Shopify read that adds columns to the mapped rows
}

const q = (dataset: string, show: string, by: string, from: string, to: string, where = '') =>
  `FROM ${dataset} SHOW ${show}${where ? ` WHERE ${where}` : ''} GROUP BY ${by} SINCE ${from} UNTIL ${to} ORDER BY day LIMIT ${LIMIT}`;
const humans = (c: Ctx) => `human_or_bot_session = '${c.human}'`;
const pathOf = (v: unknown) => txt(v).replace(/^https?:\/\/[^/]+/i, '').split('?')[0] || '/';

// Shopify's documentation and its reports disagree on the case of the value ('human' or 'Human'); a wrong guess would return
// nothing at all, so ask for the last week both ways and keep the spelling that returns sessions.
export async function humanValue(shop: Shopify, today: string): Promise<string | null> {
  for (const v of ['human', 'Human']) {
    const rows = await shop.shopifyql(`FROM sessions SHOW sessions WHERE human_or_bot_session = '${v}' SINCE ${addDays(today, -7)} UNTIL ${today}`);
    if (rows.some(r => (int(r.sessions) ?? 0) > 0)) return v;
  }
  return null;
}

// Orders and sales per landing page come from the sales report (by the page the order's visit started on); the sessions report has no
// order count. That report has no device or channel, so each day and page gets its orders and sales on its busiest row; the page total stays right.
async function addLandingSales(shop: Shopify, from: string, to: string, rows: Row[]): Promise<void> {
  const asked = await shop.shopifyql(`FROM sales SHOW orders, total_sales GROUP BY day, order_landing_page_path SINCE ${from} UNTIL ${to} ORDER BY day LIMIT ${LIMIT}`);
  if (asked.length >= LIMIT) throw new Error(`more than ${LIMIT} landing page sales rows in ${from}..${to}`);
  const sales = new Map<string, { orders: number; sales: number }>();
  for (const r of asked) {
    const d = dayOf(r.day); if (!d) continue;
    const k = `${d}|${pathOf(r.order_landing_page_path)}`, cur = sales.get(k) ?? { orders: 0, sales: 0 };
    sales.set(k, { orders: cur.orders + (int(r.orders) ?? 0), sales: cur.sales + (money(r.total_sales) ?? 0) });
  }
  const busiest = new Map<string, Row>();
  for (const r of rows) { const k = `${r.day}|${r.page_path}`; const b = busiest.get(k); if (!b || (r.sessions ?? 0) > (b.sessions ?? 0)) busiest.set(k, r); }
  for (const r of rows) { r.sales = 0; r.orders = 0; }
  for (const [k, r] of busiest) { const s = sales.get(k); r.sales = Math.round((s?.sales ?? 0) * 100) / 100; r.orders = s?.orders ?? 0; }
}
const withDay = (r: Row, c: Ctx, extra: Row): Row | null => {
  const day = dayOf(r.day);
  return day ? { day, is_final: day < c.finalBefore, ...extra } : null;
};

export const TABLES: Def[] = [
  { table: 'sq_sales_daily', required: true, chunkDays: 31, key: ['day', 'referrer_source'],
    ql: (f, t) => q('sales', 'orders, gross_sales, discounts, returns, net_sales, shipping_charges, taxes, total_sales', 'day, order_referrer_source', f, t),
    map: (r, c) => withDay(r, c, { referrer_source: txt(r.order_referrer_source), orders: int(r.orders), gross_sales: money(r.gross_sales), discounts: money(r.discounts),
      returns: money(r.returns), net_sales: money(r.net_sales), shipping: money(r.shipping_charges), taxes: money(r.taxes), total_sales: money(r.total_sales), currency: c.currency }) },

  { table: 'sq_sessions_daily', required: true, chunkDays: 7, humanOnly: true, key: ['day', 'device', 'channel', 'country', 'region'],
    ql: (f, t, c) => q('sessions', 'sessions, bounce_rate, sessions_with_cart_additions, sessions_that_reached_checkout, sessions_that_completed_checkout',
      'day, session_device_type, referrer_source, session_country, session_region', f, t, humans(c)),
    map: (r, c) => withDay(r, c, { device: txt(r.session_device_type), channel: txt(r.referrer_source), country: txt(r.session_country), region: txt(r.session_region),
      sessions: int(r.sessions), sessions_with_cart: int(r.sessions_with_cart_additions), sessions_reached_checkout: int(r.sessions_that_reached_checkout),
      sessions_completed_checkout: int(r.sessions_that_completed_checkout), bounce_rate: num(r.bounce_rate) }) },

  { table: 'sq_sessions_hourly', required: true, chunkDays: 14, humanOnly: true, key: ['hour_start'],
    ql: (f, t, c) => `FROM sessions SHOW sessions, sessions_that_completed_checkout WHERE ${humans(c)} GROUP BY hour SINCE ${f} UNTIL ${t} ORDER BY hour LIMIT ${LIMIT}`,
    map: r => { const t = Date.parse(txt(r.hour)); return Number.isFinite(t) ? { hour_start: new Date(t).toISOString(), sessions: int(r.sessions),
      sessions_completed_checkout: int(r.sessions_that_completed_checkout) } : null; } },

  { table: 'sq_landing_page_daily', required: true, chunkDays: 3, humanOnly: true, key: ['day', 'page_path', 'page_type', 'channel', 'device'],
    enrich: addLandingSales,
    ql: (f, t, c) => q('sessions', 'sessions, bounce_rate, conversion_rate, sessions_with_cart_additions', 'day, landing_page_path, landing_page_type, referrer_source, session_device_type', f, t, humans(c)),
    map: (r, c) => { const s = int(r.sessions); return withDay(r, c, { page_path: pathOf(r.landing_page_path), page_type: txt(r.landing_page_type), channel: txt(r.referrer_source),
      device: txt(r.session_device_type), sessions: s, orders: 0, bounce_rate: num(r.bounce_rate), conversion_rate: num(r.conversion_rate),
      add_to_cart_rate: s ? Math.round((int(r.sessions_with_cart_additions) ?? 0) / s * 10000) / 10000 : null, currency: c.currency }); } },

  { table: 'sq_product_sales_daily', required: true, chunkDays: 7, key: ['day', 'product_external_id'],
    ql: (f, t) => q('sales', 'orders, gross_sales, discounts, returns, net_sales, quantity_ordered', 'day, product_id', f, t),
    map: (r, c) => { const id = txt(r.product_id); return id ? withDay(r, c, { product_external_id: id, gross_sales: money(r.gross_sales), discounts: money(r.discounts),
      returns: money(r.returns), net_sales: money(r.net_sales), items_sold: int(r.quantity_ordered), orders: int(r.orders), currency: c.currency }) : null; } },

  // sq_product_sessions_daily is NOT filled: Shopify's sessions report has no product dimension (checked in the ShopifyQL
  // reference, 30 Nov 2026). Product-level traffic would need Shopify's product analytics, which has no query for it.

  { table: 'sq_discount_sales_daily', required: false, chunkDays: 14, key: ['day', 'discount_code'],
    ql: (f, t) => q('sales', 'orders, gross_sales, discounts, net_sales, average_order_value', 'day, discount_code', f, t),
    map: (r, c) => { const code = txt(r.discount_code); return code ? withDay(r, c, { discount_code: code, orders: int(r.orders), gross_sales: money(r.gross_sales),
      discount_amount: money(r.discounts), net_sales: money(r.net_sales), average_order_value: money(r.average_order_value), currency: c.currency }) : null; } },

  { table: 'sq_customer_type_daily', required: false, chunkDays: 31, key: ['day', 'customer_type'],
    ql: (f, t) => q('sales', 'orders, net_sales, average_order_value', 'day, new_or_returning_customer', f, t),
    map: (r, c) => { const v = txt(r.new_or_returning_customer).toLowerCase(); const type = /new|first/.test(v) ? 'new' : /return/.test(v) ? 'returning' : '';
      return type ? withDay(r, c, { customer_type: type, orders: int(r.orders), net_sales: money(r.net_sales), average_order_value: money(r.average_order_value), currency: c.currency }) : null; } },

  { table: 'sq_payments_daily', required: false, chunkDays: 31, key: ['day', 'payment_method'],
    ql: (f, t) => q('payment_attempts', 'total_payment_attempts, successful_payments, failed_payment_attempts', 'day, payment_method', f, t),
    map: (r, c) => { const m = txt(r.payment_method); return m ? withDay(r, c, { payment_method: m, attempts: int(r.total_payment_attempts),
      successful: int(r.successful_payments), failed: int(r.failed_payment_attempts) }) : null; } },

  // Shopify's search report counts search terms and the ones that got a click; it has no "sessions with search" or "zero result" metric
  { table: 'sq_site_search_daily', required: false, chunkDays: 14, key: ['day', 'search_term'],
    ql: (f, t) => q('search_queries', 'search_queries, search_queries_with_clicks', 'day, search_query', f, t),
    map: (r, c) => { const s = txt(r.search_query); return s ? withDay(r, c, { search_term: s, searches: int(r.search_queries),
      searches_with_clicks: int(r.search_queries_with_clicks) }) : null; } },

  { table: 'sq_web_vitals_daily', required: false, chunkDays: 3, key: ['day', 'device', 'page_type', 'page_path'],
    ql: (f, t) => q('web_performance', `page_loads, lcp_p75_ms, inp_p75_ms, p75_cls, lcp_good_view_count, lcp_okay_view_count, lcp_poor_view_count,
      inp_good_view_count, inp_okay_view_count, inp_poor_view_count, cls_good_view_count, cls_okay_view_count, cls_poor_view_count`.replace(/\s+/g, ' '),
      'day, device_type, page_type, page_path', f, t),
    map: (r, c) => withDay(r, c, { device: txt(r.device_type), page_type: txt(r.page_type), page_path: txt(r.page_path), page_loads: int(r.page_loads),
      lcp_p75_ms: int(r.lcp_p75_ms), inp_p75_ms: int(r.inp_p75_ms), cls_p75: num(r.p75_cls),
      lcp_good: int(r.lcp_good_view_count), lcp_okay: int(r.lcp_okay_view_count), lcp_poor: int(r.lcp_poor_view_count),
      inp_good: int(r.inp_good_view_count), inp_okay: int(r.inp_okay_view_count), inp_poor: int(r.inp_poor_view_count),
      cls_good: int(r.cls_good_view_count), cls_okay: int(r.cls_okay_view_count), cls_poor: int(r.cls_poor_view_count) }) },
];

// ---- the run ------------------------------------------------------------------------------------------------------
export interface AnalyticsResult {
  store: string; ok: boolean; skipped?: string; written: number; calls: number; caughtUp: boolean;
  tables: Record<string, { rows: number; error?: string }>; error?: string;
}

/** Rows with the same key (an empty value counts as a value) are merged into one: the last wins. */
function dedupe(rows: Row[], key: string[]): Row[] {
  const m = new Map<string, Row>();
  for (const r of rows) m.set(key.map(k => String(r[k] ?? '')).join('\u0001'), r);
  return [...m.values()];
}

export async function runAnalytics(db: Db, shop: Shopify, owner: string, budgetMs = 120_000, trigger = 'schedule',
                                   now: () => number = Date.now, defs: Def[] = TABLES): Promise<AnalyticsResult> {
  const store = shop.cred.code;
  const t0 = now();
  const left = () => budgetMs - (now() - t0);
  const res: AnalyticsResult = { store, ok: true, written: 0, calls: 0, caughtUp: false, tables: {} };
  const js = await db.jobStart(store, 'shopify.analytics', 'incremental', owner, trigger);
  if (!js.ok) return { ...res, skipped: js.reason };
  const jobId = js.job_id!, runId = js.run_id!;
  const cursor: Record<string, any> = { ...(js.cursor || {}) };
  const state: Record<string, { done?: string; refreshed_at?: string; failed_at?: string; error?: string }> = { ...(cursor.tables || {}) };
  cursor.tables = state;
  const today = new Date(t0).toISOString().slice(0, 10);
  const finalEnd = addDays(today, -FINAL_AFTER_DAYS);              // history is read up to here
  const ctx: Ctx = { currency: 'USD', finalBefore: addDays(today, -FINAL_AFTER_DAYS + 1), human: (cursor.human as string) || '' };
  const errors: string[] = [];
  let pending = 0;

  try {
    ctx.currency = (cursor.currency as string) || await shop.currency();
    cursor.currency = ctx.currency;

    for (const d of defs) {
      if (left() < 8_000) { pending++; continue; }
      const st = (state[d.table] ||= {});
      const out = (res.tables[d.table] ||= { rows: 0 });
      const wait = /throttled/i.test(st.error || '') ? RETRY_THROTTLED_MS : RETRY_FAILED_MS;
      if (st.failed_at && now() - Date.parse(st.failed_at) < wait) { out.error = st.error; if (d.required) errors.push(`${d.table}: ${st.error}`); continue; }

      const save = async (rows: Row[], from: string, to: string) => {
        const mapped = dedupe(rows.map(r => d.map(r, ctx)).filter((r): r is Row => !!r), d.key);
        if (mapped.length && d.enrich) await d.enrich(shop, from, to, mapped);
        if (mapped.length) { await db.sqIngest(store, d.table, mapped); res.written += mapped.length; out.rows += mapped.length; }
      };
      try {
        if (d.humanOnly && !ctx.human) {
          const v = await humanValue(shop, today);
          if (v) { ctx.human = v; cursor.human = v; } else ctx.human = 'human';     // nothing in the last week either way: use the documented spelling, remember nothing
        }
        // HISTORY, oldest first
        let from = st.done ? addDays(st.done, 1) : addDays(today, -HISTORY_DAYS);
        while (from <= finalEnd && left() > 8_000) {
          const to = [addDays(from, d.chunkDays - 1), finalEnd].sort()[0];
          const rows = await shop.shopifyql(d.ql(from, to, ctx));
          if (rows.length >= LIMIT) throw new Error(`more than ${LIMIT} rows in ${from}..${to}: make the chunk smaller`);
          await save(rows, from, to);
          st.done = to; from = addDays(to, 1);
        }
        if (from <= finalEnd) { pending++; continue; }               // out of time: next run carries on

        // REFRESH: the last days, until they are final
        if (!st.refreshed_at || now() - Date.parse(st.refreshed_at) >= REFRESH_EVERY_MS) {
          if (left() <= 8_000) { pending++; continue; }
          const rf = addDays(finalEnd, 1);
          await save(await shop.shopifyql(d.ql(rf, today, ctx)), rf, today);
          st.refreshed_at = new Date(now()).toISOString();
        }
        delete st.failed_at; delete st.error;
      } catch (e) {
        const msg = String((e as Error).message || e).slice(0, 400);
        st.failed_at = new Date(now()).toISOString(); st.error = msg; out.error = msg;
        if (d.required) errors.push(`${d.table}: ${msg}`);
      }
    }
  } catch (e) {
    errors.push(String((e as Error).message || e).slice(0, 400));
  }

  res.calls = shop.calls;
  res.caughtUp = pending === 0;
  const error = errors.length ? errors.join(' | ').slice(0, 1500) : null;
  if (error) { res.ok = false; res.error = error; }
  const status = error ? (res.written ? 'partial' : 'failed') : (res.caughtUp ? 'ok' : 'partial');
  await db.jobFinish(jobId, runId, owner, status, cursor, res.written, res.written, shop.calls, error);
  return res;
}
