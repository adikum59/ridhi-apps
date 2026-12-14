/* THE FBA LISTS' LIMITS, FROM THE PAGE'S OWN CODE (9 Dec). Not a copy of the rules: the page's own
 *   fgiFbaAgeWhy / fapRecent / fblCapWhy / fgiReleasePlan / fgiHoldRefusal   what a new list may take (the lane's share, the releases,
 *                                                                           the 7-day repeat rule, the figures' age)
 *   fblStockWhy / fblListingShipWhy / fgiOutAlloc / fblReleaseSplit          what a list may ship, which orders its pieces leave for,
 *                                                                           which released pieces go back
 * run on THIS transaction's figures: the settings document pt_fgiSettings read fresh (website-hold, Replenishment's need, the lists, the
 * releases), the ledger of the SKUs concerned read fresh (every other SKU's rows from the registers cache, at most 30 s old), the
 * sales orders and Amazon listings from the cache. A rule changed in the ERP changes here with the next page release.
 *
 * WHAT THE SERVER CANNOT KNOW (said, not hidden): the page's per-PC switches (default ON is what runs here, as for the issue check) and
 * the Amazon listings when the cache does not hold them: then a New development article counts as "could not be checked" and its
 * pieces may go only as far as Replenishment asks, exactly as on the page. */

import type { Sql } from '../lib/pg.ts';
import type { PageApp } from './page-code.ts';
import { txKit, valuesOf } from './actions/tx-kit.ts';

const uc = (v: unknown) => String(v == null ? '' : v).trim().toUpperCase();

export interface NewListCheck { err?: string; lines?: Record<string, any>; wants?: any[]; plan?: { next: any; used: Record<string, number> } }
export interface ShipCheck { err?: string; orders?: Record<string, any[]>; split?: { back: Record<string, number>; kept: Record<string, number> }; releasesNext?: any }

export interface BackCheck { err?: string; plan?: { next: any; used: Record<string, number> } }

export interface FbaChecks {
  /** pieces going BACK to the FBA team (undoing a part shipment): the page's release rules (fgiFbaReturnWants → fgiFbaWrite) */
  backCheck: (sql: Sql, freshRows: any[], backs: { sku: string; qty: number }[], x: { email: string; nowIso: string }) => Promise<BackCheck>;
  makeCheck: (sql: Sql, freshRows: any[], x: { store: string; lane: string; lines: { sku: string; qty: number }[]; mayRepeat: boolean; email: string; nowIso: string }) => Promise<NewListCheck>;
  shipCheck: (sql: Sql, freshRows: any[], x: { id: string; list: any; qty: Record<string, number>; email: string; nowIso: string }) => Promise<ShipCheck>;
}

export class FbaListPage implements FbaChecks {
  private base: { ready(): Promise<PageApp> };
  private data: () => Record<string, any>;
  constructor(base: { ready(): Promise<PageApp> }, data: () => Record<string, any> = () => ({})) { this.base = base; this.data = data; }

  private async figures(sql: Sql, freshRows: any[]): Promise<{ app: PageApp; settings: any }> {
    const app = await this.base.ready();
    for (const n of ['fblCapWhy', 'fgiReleasePlan', 'fblStockWhy', 'fgiOutAlloc', 'lstParse']) if (!app.has(n)) throw new Error(`this release of the page has no ${n}`);
    const settings = (await txKit(sql).get('pt_fgiSettings')) || {};
    const mine = new Set(freshRows.map(r => uc(r.sku)));
    const rest = valuesOf(this.data().pt_fgiLedger).filter(r => !mine.has(uc(r.sku)));
    app.set('FGI', { rows: rest.concat(freshRows), set: typeof settings === 'object' ? settings : {} });
    app.set('FGA_SALES' as any, { rows: valuesOf(this.data().pt_salesOrders), err: '' });
    const idx = this.data().pt_amzListings;
    if (idx) app.set('LST' as any, { map: app.call('lstParse', idx), err: '' });
    return { app, settings };
  }

  makeCheck: FbaChecks['makeCheck'] = async (sql, freshRows, x) => {
    const { app, settings } = await this.figures(sql, freshRows);
    const old = String(app.call('fgiFbaAgeWhy') || '');
    if (old) return { err: 'Nothing was saved — ' + old };
    const book = app.call('fgaBook');
    const lines: Record<string, any> = {}, wants: any[] = [];
    for (const l of x.lines) {
      const sku = uc(l.sku), key = String(app.call('shpHoldKey', sku));
      lines[key] = { sku, qty: l.qty + (lines[key] ? lines[key].qty : 0), packed: 0 };
    }
    for (const [key, line] of Object.entries<any>(lines)) {
      const want = { sku: line.sku, qty: line.qty, store: x.store, lane: x.lane };
      const repeat = (app.call('fapRecent', line.sku) as any[]).length > 0;
      if (repeat && !x.mayRepeat) return { err: `Nothing was saved — ${line.sku} went to FBA in the past 7 days: the FBA repeat approver or an admin has to make this list, or take that SKU off it.` };
      const why = String(app.call('fblCapWhy', want, book) || '');
      if (why) return { err: 'Nothing was saved — ' + why };
      if (repeat) lines[key] = { ...line, repeatBy: x.email };
      wants.push({ sku: line.sku, qty: line.qty, current: (app.call('fgiOf', line.sku) as any).current, list: true, share: app.call('fblShare', want, book) });
    }
    const hold = (settings as any)._shopHold || {};
    const refusal = String(app.call('fgiHoldRefusal', wants, hold) || '');
    if (refusal) return { err: 'Nothing was saved — ' + refusal };
    const plan: any = app.call('fgiReleasePlan', hold, wants, { by: x.email, at: x.nowIso });
    return { lines, wants, plan: Object.keys(plan.used || {}).length ? { next: plan.next, used: plan.used } : undefined };
  };

  backCheck: FbaChecks['backCheck'] = async (sql, freshRows, backs, x) => {
    const { app, settings } = await this.figures(sql, freshRows);
    const wants = backs.map(b => ({ sku: uc(b.sku), qty: b.qty, current: (app.call('fgiOf', b.sku) as any).current, back: true }));
    const hold = (settings as any)._shopHold || {};
    const refusal = String(app.call('fgiHoldRefusal', wants, hold) || '');
    if (refusal) return { err: refusal };
    const plan: any = app.call('fgiReleasePlan', hold, wants, { by: x.email, at: x.nowIso });
    return Object.keys(plan.used || {}).length ? { plan: { next: plan.next, used: plan.used } } : {};
  };

  shipCheck: FbaChecks['shipCheck'] = async (sql, freshRows, x) => {
    const { app, settings } = await this.figures(sql, freshRows);
    const short = String(app.call('fblStockWhy', x.id, x.list, x.qty) || '');
    if (short) return { err: 'Not shipped — ' + short };
    const unlisted = String(app.call('fblListingShipWhy', x.id, x.list, x.qty) || '');
    if (unlisted) return { err: 'Not shipped — ' + unlisted };
    const orders: Record<string, any[]> = {};
    for (const [key, line] of Object.entries<any>(x.list.lines)) {
      if (!(x.qty[key] > 0)) continue;
      const a: any = app.call('fgiOutAlloc', line.sku, x.qty[key], 'FBA', '');
      orders[key] = a && Array.isArray(a.orders) ? a.orders : [];
    }
    const hold = (settings as any)._shopHold || {};
    const split: any = app.call('fblReleaseSplit', x.list, x.qty, hold.releases);
    const back = split.back || {};
    const releasesNext = Object.keys(back).length ? app.call('fgiReleaseReturned', hold.releases || {}, back, { by: x.email, at: x.nowIso }) : undefined;
    return { orders, split: { back, kept: split.kept || {} }, releasesNext };
  };
}
