import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAnalytics, TABLES, HISTORY_DAYS } from '../src/analytics.ts';

const NOW = Date.parse('2026-11-30T12:00:00Z');          // finalEnd = 2026-11-26, refresh window 2026-11-27..2026-11-30
const pick = (...names: string[]) => TABLES.filter(t => names.includes(t.table));

function fakeDb(cursor: Record<string, any> = {}) {
  const saved: { table: string; rows: any[] }[] = [], finished: any[] = [];
  return {
    saved, finished,
    jobStart: async () => ({ ok: true, job_id: 'job', run_id: 'run', cursor }),
    jobFinish: async (_j: string, _r: string, _o: string, status: string, cur: any, _read: number, written: number, _calls: number, err: string | null) => {
      finished.push({ status, cursor: cur, written, err });
    },
    sqIngest: async (_s: string, table: string, rows: any[]) => { saved.push({ table, rows }); return rows.length; },
  } as any;
}
function fakeShop(script: (ql: string) => any[]) {
  const asked: string[] = [];
  return { asked, cred: { code: 'RBP' }, calls: 0, currency: async () => 'USD',
    shopifyql: async (ql: string) => { asked.push(ql); return script(ql); } } as any;
}

test('first run reads 13 months of history up to 4 days ago, then the last days as not final', async () => {
  const db = fakeDb();
  const shop = fakeShop(ql => {
    if (/FROM sales/.test(ql)) return [{ day: '2026-11-01', order_referrer_source: null, orders: '3', gross_sales: '300.5', net_sales: '280', discounts: '20.5' },
                                       { day: '2026-11-28', order_referrer_source: 'direct', orders: '1', gross_sales: '10', net_sales: '9' }];
    return [];
  });
  const r = await runAnalytics(db, shop, 'owner', 120_000, 'schedule', () => NOW, pick('sq_sales_daily'));
  assert.equal(r.ok, true);
  assert.match(shop.asked[0], /SINCE 2025-10-30 UNTIL 2025-11-29/);            // 396 days back, 31-day chunk
  assert.match(shop.asked.at(-1), /SINCE 2026-11-27 UNTIL 2026-11-30/);         // the refresh window
  const old = db.saved.flatMap((s: any) => s.rows).find((x: any) => x.day === '2026-11-01');
  assert.equal(old.is_final, true);
  assert.equal(old.referrer_source, '');                                        // an empty key value is ''
  assert.equal(old.gross_sales, 300.5);
  assert.equal(old.currency, 'USD');
  const recent = db.saved.flatMap((s: any) => s.rows).find((x: any) => x.day === '2026-11-28');
  assert.equal(recent.is_final, false);
  const st = db.finished[0].cursor.tables.sq_sales_daily;
  assert.equal(st.done, '2026-11-26');
  assert.ok(st.refreshed_at);
  assert.equal(db.finished[0].status, 'ok');
  assert.equal(HISTORY_DAYS, 396);
});

test('a second run right after asks Shopify nothing', async () => {
  const first = fakeDb();
  const shop1 = fakeShop(() => []);
  await runAnalytics(first, shop1, 'owner', 120_000, 'schedule', () => NOW, pick('sq_sales_daily'));
  const db = fakeDb(first.finished[0].cursor);
  const shop = fakeShop(() => { throw new Error('should not be asked'); });
  const r = await runAnalytics(db, shop, 'owner', 120_000, 'schedule', () => NOW + 60_000, pick('sq_sales_daily'));
  assert.equal(shop.asked.length, 0);
  assert.equal(r.caughtUp, true);
  assert.equal(db.finished[0].status, 'ok');
});

test('six hours later it reads the last days again, and a day that has aged out becomes final', async () => {
  const first = fakeDb();
  await runAnalytics(first, fakeShop(() => []), 'owner', 120_000, 'schedule', () => NOW, pick('sq_sales_daily'));
  const db = fakeDb(first.finished[0].cursor);
  const shop = fakeShop(ql => /SINCE 2026-11-27/.test(ql) ? [{ day: '2026-11-27', orders: '2' }] : []);
  await runAnalytics(db, shop, 'owner', 120_000, 'schedule', () => NOW + 24 * 3_600_000 + 6 * 3_600_000, pick('sq_sales_daily'));
  // one day later: 27 Nov is now the 4th day back, so history picks it up as final
  const rows = db.saved.flatMap((s: any) => s.rows);
  assert.ok(rows.some((x: any) => x.day === '2026-11-27' && x.is_final === true));
});

test('an optional table that Shopify refuses does not stop the run and is not asked again for 24 hours', async () => {
  const db = fakeDb();
  const shop = fakeShop(ql => { if (/FROM payment_attempts/.test(ql)) throw new Error('ShopifyQL: dataset payment_attempts does not exist'); return []; });
  const r = await runAnalytics(db, shop, 'owner', 120_000, 'schedule', () => NOW, pick('sq_sales_daily', 'sq_payments_daily'));
  assert.equal(r.ok, true);
  assert.match(r.tables.sq_payments_daily.error!, /payment_attempts does not exist/);
  const st = db.finished[0].cursor.tables.sq_payments_daily;
  assert.ok(st.failed_at);
  const asked = shop.asked.length;
  const db2 = fakeDb(db.finished[0].cursor);
  await runAnalytics(db2, shop, 'owner', 120_000, 'schedule', () => NOW + 3_600_000, pick('sq_sales_daily', 'sq_payments_daily'));
  assert.ok(!shop.asked.slice(asked).some((q: string) => /FROM payment_attempts/.test(q)));
});

test('a table Shopify throttled is asked again after 20 minutes, not 24 hours', async () => {
  const db = fakeDb();
  const shop = fakeShop(() => { throw new Error('Shopify: still throttled after 6 tries'); });
  await runAnalytics(db, shop, 'owner', 120_000, 'schedule', () => NOW, pick('sq_payments_daily'));
  const cur = db.finished[0].cursor;
  const early = fakeShop(() => []);
  await runAnalytics(fakeDb(cur), early, 'owner', 120_000, 'schedule', () => NOW + 10 * 60_000, pick('sq_payments_daily'));
  assert.equal(early.asked.length, 0);                                    // 10 minutes: still waiting
  const later = fakeShop(() => []);
  await runAnalytics(fakeDb(cur), later, 'owner', 120_000, 'schedule', () => NOW + 25 * 60_000, pick('sq_payments_daily'));
  assert.ok(later.asked.length > 0);                                      // 25 minutes: asks again
});

test('a required table that Shopify refuses makes the run fail with Shopify\'s own words', async () => {
  const db = fakeDb();
  const shop = fakeShop(() => { throw new Error('ShopifyQL: column device_type not found'); });
  const r = await runAnalytics(db, shop, 'owner', 120_000, 'schedule', () => NOW, pick('sq_sessions_daily'));
  assert.equal(r.ok, false);
  assert.match(r.error!, /sq_sessions_daily: ShopifyQL: column device_type not found/);
  assert.equal(db.finished[0].status, 'failed');
});

test('mapping: customer type, landing page rate, hour, and rows with the same key are merged', async () => {
  const db = fakeDb();
  const shop = fakeShop(ql => {
    if (/new_or_returning_customer/.test(ql)) return [{ day: '2026-11-01', new_or_returning_customer: 'First-time', orders: '5' }, { day: '2026-11-01', new_or_returning_customer: 'Returning', orders: '2' }, { day: '2026-11-01', new_or_returning_customer: 'Other' }];
    if (/GROUP BY hour/.test(ql)) return [{ hour: '2026-11-01T10:00:00-05:00', sessions: '40' }];
    if (/landing_page_path/.test(ql)) return [{ day: '2026-11-01', landing_page_path: '/', landing_page_type: 'home', referrer_source: 'direct', session_device_type: 'mobile', sessions: '200', sessions_with_cart_additions: '20', conversion_rate: 0.02 }];
    if (/FROM sales/.test(ql)) return [{ day: '2026-11-01', order_referrer_source: 'x', orders: '1' }, { day: '2026-11-01', order_referrer_source: 'x', orders: '9' }];
    return [];
  });
  await runAnalytics(db, shop, 'owner', 120_000, 'schedule', () => NOW, pick('sq_customer_type_daily', 'sq_sessions_hourly', 'sq_landing_page_daily', 'sq_sales_daily'));
  const by = (t: string) => db.saved.filter((s: any) => s.table === t).flatMap((s: any) => s.rows);
  assert.deepEqual([...new Set(by('sq_customer_type_daily').map((x: any) => x.customer_type))].sort(), ['new', 'returning']);   // 'Other' is dropped
  assert.equal(by('sq_sessions_hourly')[0].hour_start, '2026-11-01T15:00:00.000Z');
  assert.equal(by('sq_landing_page_daily')[0].add_to_cart_rate, 0.1);
  assert.equal(by('sq_landing_page_daily')[0].device, 'mobile');
  assert.ok(by('sq_sales_daily').every((x: any) => x.orders === 9 || x.referrer_source !== 'x'), 'the last of two rows with one key wins');
});

test('sessions count humans only, with the spelling Shopify answers to, and that spelling is remembered', async () => {
  const db = fakeDb();
  const shop = fakeShop(ql => {
    if (/human_or_bot_session = 'human'/.test(ql)) return [];                              // wrong case: no rows
    if (/human_or_bot_session = 'Human'/.test(ql)) return [{ day: '2026-11-01', hour: '2026-11-01T10:00:00Z', sessions: '5' }];
    return [];
  });
  await runAnalytics(db, shop, 'owner', 120_000, 'schedule', () => NOW, pick('sq_sessions_daily', 'sq_sessions_hourly'));
  const sessionQueries = shop.asked.filter((x: string) => /FROM sessions SHOW sessions(,| WHERE)/.test(x) && !/SINCE 2026-11-2[3-9]/.test(x));
  assert.ok(shop.asked.some((x: string) => /WHERE human_or_bot_session = 'Human' GROUP BY/.test(x)));
  assert.ok(!shop.asked.some((x: string) => /WHERE human_or_bot_session = 'human' GROUP BY/.test(x)));
  assert.equal(db.finished[0].cursor.human, 'Human');
  assert.ok(sessionQueries.length > 0);
});

test('landing pages carry orders from the visits and sales from the sales report, on the busiest row of each page and day', async () => {
  const db = fakeDb();
  const shop = fakeShop(ql => {
    if (/human_or_bot_session = 'human' SINCE/.test(ql)) return [{ sessions: '9' }];       // probe
    if (/FROM sales SHOW orders, total_sales/.test(ql)) return [{ day: '2026-11-01', order_landing_page_path: 'https://shop.example/products/a?x=1', orders: '4', total_sales: '150.5' }];
    if (/landing_page_path/.test(ql)) return [
      { day: '2026-11-01', landing_page_path: '/products/a', landing_page_type: 'product', referrer_source: 'direct', session_device_type: 'mobile', sessions: '100' },
      { day: '2026-11-01', landing_page_path: '/products/a', landing_page_type: 'product', referrer_source: 'direct', session_device_type: 'desktop', sessions: '20' }];
    return [];
  });
  await runAnalytics(db, shop, 'owner', 120_000, 'schedule', () => NOW, pick('sq_landing_page_daily'));
  const rows = db.saved.flatMap((s: any) => s.rows).filter((x: any) => x.day === '2026-11-01');
  const mobile = rows.find((x: any) => x.device === 'mobile'), desktop = rows.find((x: any) => x.device === 'desktop');
  assert.equal(mobile.orders, 4);
  assert.equal(mobile.sales, 150.5);
  assert.equal(desktop.orders, 0);                                                        // the page's orders and sales are counted once
  assert.equal(desktop.sales, 0);
  assert.equal(shop.asked.some((x: string) => /FROM sales SHOW orders, total_sales/.test(x)), true);
});

test('a job that is switched off does nothing', async () => {
  const db = fakeDb(); db.jobStart = async () => ({ ok: false, reason: 'job is switched off' });
  const shop = fakeShop(() => { throw new Error('no'); });
  const r = await runAnalytics(db, shop, 'owner', 120_000, 'schedule', () => NOW);
  assert.equal(r.skipped, 'job is switched off');
  assert.equal(shop.asked.length, 0);
});
