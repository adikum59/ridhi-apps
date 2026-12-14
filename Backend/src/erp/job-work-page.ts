/* THE JOB WORK ISSUE'S PAGE LOOKUPS, FROM THE PAGE'S OWN CODE (9 Dec). Not a copy of the rules: the same cut-out of the built page
 * that the flow and order-alert reads run (reads/flow.ts loadFlowPage) answers
 *   skuOf        cutSkuOf          the master row of a SKU, or the Custom SKUs list's (with its look-alike fill)
 *   orderCapErr  bdGuard           ordered cap, printed-back, cut pieces, the store's acceptance, press / QC made
 *   materials    ptZipCheck + what ptConsumeZippers / ptConsumeRuffle post — the stock lines the issue writes with itself
 * so a rule changed in the ERP changes here with the next page release.
 *
 * FRESHNESS. The big registers (order book, master, cutting, QC, the flow's) come from the registers cache, at most `maxAgeMs`
 * old (30 s). What an issue changes — the Job Work rows of THIS SKU — and the accessories ledger are read again inside the
 * action's own transaction, so two issues one after the other see each other. A cutting entry made in the last 30 s is not
 * seen yet: the issue is then refused a little early, never allowed a little late.
 * The server's clock must be India time for dates the page builds with local time (as the other page reads). */

import { statSync } from 'node:fs';
import type { Sql } from '../lib/pg.ts';
import type { PageApp } from './page-code.ts';
import { loadFlowPage, FLOW_OWN_SOURCES } from './reads/flow.ts';
import { SOURCES, CONSOLE_SOURCES, mergeBase } from './order-alerts.ts';
import type { RegistersCache } from './registers-cache.ts';
import type { Materials } from './actions/job-work.ts';
import { txKit, valuesOf } from './actions/tx-kit.ts';

/** Registers the issue's checks are worked out from: the flow's, plus what the store has accepted. */
export const jobWorkPageSources: string[] = [...new Set([...SOURCES, ...CONSOLE_SOURCES, ...FLOW_OWN_SOURCES].map(s => s.path).concat('pt_baseDone', 'pt_storeAccept'))];

export interface JobWorkPageDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  page: () => { path: string; sha?: string };
  storage?: Record<string, string>;
  maxAgeMs?: number;
  now?: () => number;
  load?: (path: string, storage: Record<string, string>) => PageApp;
}

const q = async (sql: Sql, text: string, p: unknown[]) => (await sql.query(text, p))[0]?.v ?? null;
const asRows = (v: any): any[] => (v && typeof v === 'object' ? (Array.isArray(v) ? v : Object.values(v)) : []).filter(Boolean);
const upper = (s: unknown) => String(s == null ? '' : s).trim().toUpperCase();
const r2 = (n: number) => Math.round(n * 100) / 100;

export class JobWorkPage {
  private d: JobWorkPageDeps;
  private app: { app: PageApp; key: string } | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  constructor(d: JobWorkPageDeps) { this.d = d; }

  private pageNow() {
    const src = this.d.page();
    let key = src.path;
    try { key += '|' + statSync(src.path).mtimeMs; } catch { /* a test page */ }
    if (!this.app || this.app.key !== key) {
      this.app = { app: (this.d.load || loadFlowPage)(src.path, { lineHold: '1', ...(this.d.storage || {}) }), key };
      this.at = 0;
    }
    return this.app.app;
  }

  /** The registers, from the cache, worked into the page — as the flow read does after reading. */
  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    const app = this.pageNow();
    const data: Record<string, unknown> = { ...this.d.cache.data };
    if (!('pt_storeAccept' in data)) throw new Error('what the store has accepted is not kept on this server yet');
    data.pt_baseData = mergeBase(data.pt_baseData, data.pt_baseDone);
    for (const s of SOURCES) s.put(app, data[s.path] ?? null);
    for (const s of CONSOLE_SOURCES) if (s.path in data) s.put(app, data[s.path] ?? null);
    for (const s of FLOW_OWN_SOURCES) s.put(app, data[s.path] ?? null);
    if (app.has('flowEmbSplit')) app.call('flowEmbSplit');
    if (app.has('flowTestsOn') && !app.call('flowTestsOn') && app.has('flowDropTests')) app.call('flowDropTests');
    if (app.get('FLOW_REAL') === false && app.has('flowDropReal')) app.call('flowDropReal');
    app.set('FLOW_C' as any, { rows: null });
    app.set('ST_ACC' as any, (data.pt_storeAccept && typeof data.pt_storeAccept === 'object') ? data.pt_storeAccept as object : {});
    for (const n of ['bdGuard', 'cutSkuOf', 'ptZipCheck']) if (!app.has(n)) throw new Error(`this release of the page has no ${n}`);
    this.at = (this.d.now || Date.now)();
  }

  /** The page with the registers worked in (at most `maxAgeMs` old). Shared with the Finished Goods entry checks. */
  async ready(): Promise<PageApp> {
    const app = this.pageNow(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.at || (this.d.now || Date.now)() - this.at > max) {
      if (!this.running) this.running = this.refresh().finally(() => { this.running = null; });
      await this.running;
    }
    return app;
  }

  /** The Job Work rows of one SKU read again, put into the page in place of the cached ones (completed rows never gain pieces). */
  private async freshBase(app: PageApp, sql: Sql, sku: string) {
    const fresh = await q(sql, 'select core.rt_get($1, $2, $3::jsonb, null) as v', ['pt_baseData', 'sku', JSON.stringify(sku)]);
    const open: Record<string, any> = { ...((this.d.cache.data.pt_baseData as Record<string, any>) || {}) };
    for (const [id, r] of Object.entries(open)) if (r && upper(r.sku) === upper(sku)) delete open[id];
    for (const r of asRows(fresh)) if (r.id) open[r.id] = r;
    app.set('PT', { base: app.list(mergeBase(open, this.d.cache.data.pt_baseDone)) });
  }

  /** This SKU's cutting rows read again, put into the page in place of the cached ones (a cut made a moment ago counts). */
  private async freshCut(app: PageApp, sql: Sql, sku: string) {
    const fresh = await q(sql, 'select core.rt_get($1, $2, $3::jsonb, null) as v', ['pt_cuttingData', 'sku', JSON.stringify(sku)]);
    const rows: Record<string, any> = { ...((this.d.cache.data.pt_cuttingData as Record<string, any>) || {}) };
    for (const [id, r] of Object.entries(rows)) if (r && upper(r.sku) === upper(sku)) delete rows[id];
    for (const r of asRows(fresh)) if (r.id) rows[r.id] = r;
    app.set('PT', { cut: app.list(rows) });
  }

  private need(app: PageApp, fn: string) {
    if (!app.has(fn)) throw new Error(`this release of the page has no ${fn}`);
  }

  /** The Cutting entry's ordered cap (cutGuard): '' = room for `pieces` more, the entry `exclId` left out; else the page's sentence. */
  cutGuard = async (sql: Sql, orderNo: string, sku: string, pieces: number, exclId: string) => {
    const app = await this.ready();
    this.need(app, 'cutGuard');
    await this.freshCut(app, sql, sku);
    return String(app.call('cutGuard', orderNo, sku, pieces, exclId || undefined, false) || '');
  };

  /** Shopify bulk cut: the same cap, with the "extra, reason given" way past it (cutGuard's 5th argument). */
  cutGuardExtra = async (sql: Sql, orderNo: string, sku: string, pieces: number, extra: boolean) => {
    const app = await this.ready();
    this.need(app, 'cutGuard');
    await this.freshCut(app, sql, sku);
    return String(app.call('cutGuard', orderNo, sku, pieces, undefined, !!extra) || '');
  };

  /** cutBelowIssued: '' = the line keeps at least what was issued once this entry has `pcs` good pieces (0 = it leaves the line). */
  belowIssued = async (sql: Sql, orderNo: string, sku: string, exclId: string, pcs: number) => {
    const app = await this.ready();
    this.need(app, 'cutBelowIssued');
    await this.freshCut(app, sql, sku);
    await this.freshBase(app, sql, sku);
    return String(app.call('cutBelowIssued', orderNo, sku, exclId || undefined, pcs) || '');
  };

  /** Shopify bulk issue: the Job Work issue's ordered cap, with the "extra" way past it. */
  issueGuard = async (sql: Sql, orderNo: string, sku: string, pieces: number, extra: boolean) => {
    const app = await this.ready();
    this.need(app, 'bdGuard');
    await this.freshBase(app, sql, sku);
    return String(app.call('bdGuard', orderNo, sku, pieces, undefined, !!extra) || '');
  };

  /** spBulkState's figures for ONE order line (Shopify bulk): the page's own counters, this SKU's cutting and Job Work rows read fresh,
   *  and what the Shopify team has received on the line from its pt_shopProd record. */
  lineState = async (sql: Sql, orderNo: string, sku: string) => {
    const app = await this.ready();
    for (const n of ['obOrderedQty', 'obCutQty', 'flowRejOf', 'obIssueOfOrder', 'obIssueOfCut', 'obPressQty']) this.need(app, n);
    await this.freshCut(app, sql, sku);
    await this.freshBase(app, sql, sku);
    const no = String(orderNo || '').trim().toUpperCase(), s = upper(sku);
    const sp: any = await txKit(sql).get('pt_shopProd/' + no + '__' + s);
    const n = (v: unknown) => Number(v) || 0;
    return {
      ordered: n(app.call('obOrderedQty', no, s)), cut: n(app.call('obCutQty', no, s)), scrap: n((app.call<any>('flowRejOf', no, s) || {}).scrap),
      used: n(app.call('obIssueOfOrder', no, s)), cutUsed: n(app.call('obIssueOfCut', no, s)), pressed: n(app.call('obPressQty', no, s)),
      received: n(sp && sp.received),
    };
  };

  /** stPrinterSku: is this SKU made by a printer (a live cut line on a printer's order)? */
  printerSku = async (_sql: Sql, sku: string) => {
    const app = await this.ready();
    this.need(app, 'stPrinterSku');
    return app.call<boolean>('stPrinterSku', sku) === true;
  };

  /** qcScrapOrderOf: the SKU's oldest unfinished order, '' when none. */
  scrapOrderOf = async (_sql: Sql, sku: string) => {
    const app = await this.ready();
    this.need(app, 'qcScrapOrderOf');
    return String(app.call('qcScrapOrderOf', sku) || '');
  };

  /** The order line as the page's ordLines() has it (the Order Console's line), from the registers cache; null = no such line. */
  orderLine = async (orderNo: string, sku: string) => {
    const app = await this.ready();
    this.need(app, 'ordLines');
    const no = upper(orderNo), s = upper(sku);
    const l = (app.call<any[]>('ordLines') || []).find((x: any) => x && upper(x.orderNo) === no && upper(x.sku) === s);
    return l || null;
  };

  /** The order lines a packing list is packed against: the page's packOrderLines, step by step with the page's own functions
   *  (a typed plan with the store's figure; the Order Console lines of the listed orders with what each may take for FBA; the
   *  website-hold cap). The ledger is the cached one (≤30 s old); the SKUs involved are then read again, fresh, and the lines worked
   *  out a second time, so pieces issued a moment ago are not counted as still there. */
  orderLines = async (sql: Sql, scan: any) => {
    const app = await this.ready();
    for (const n of ['ordLines', 'fgiOf', 'fgiOutOrders', 'fgiHoldCap', 'shpHoldOn']) this.need(app, n);
    const settings = await txKit(sql).get('pt_fgiSettings');
    const set = settings && typeof settings === 'object' ? settings : {};
    const all = valuesOf(this.d.cache.data.pt_fgiLedger);
    app.set('FGA_SALES' as any, { rows: valuesOf(this.d.cache.data.pt_salesOrders), err: '' });
    const work = (rows: any[]) => {
      app.set('FGI', { rows, set });
      const out: any[] = [];
      for (const l of Array.isArray(scan?.plan) ? scan.plan : [])
        out.push({ sku: upper(l.sku), orderNo: scan.planNo, qty: l.qty, store: app.call<any>('fgiOf', l.sku)?.current ?? 0, plan: true });
      const want = new Set((Array.isArray(scan?.orders) ? scan.orders : []).map(upper).filter(Boolean));
      if (want.size) {
        const seen = new Set<string>();
        for (const l of app.call<any[]>('ordLines') || []) {
          if (!l || !want.has(upper(l.orderNo)) || seen.has(upper(l.orderNo) + '|' + upper(l.sku))) continue;
          seen.add(upper(l.orderNo) + '|' + upper(l.sku));
          const c = (app.call<any[]>('fgiOutOrders', l.sku, 'FBA') || []).find((x: any) => upper(x.orderNo) === upper(l.orderNo));
          out.push({ sku: l.sku, orderNo: l.orderNo, qty: l.qty, store: c ? c.store : 0 });
        }
      }
      return app.call<boolean>('shpHoldOn') ? (app.call<any[]>('fgiHoldCap', out) || []) : out;
    };
    const first = work(all);
    const skus = new Set(first.map(l => upper(l.sku)));
    if (!skus.size) return first;
    const fresh: any[] = [];
    for (const sku of skus) fresh.push(...valuesOf(await q(sql, 'select core.rt_get($1, $2, $3::jsonb, null) as v', ['pt_fgiLedger', 'sku', JSON.stringify(sku)])));
    return work(all.filter(r => r && !skus.has(upper(r.sku))).concat(fresh));
  };

  /** Is there an OPEN line for this SKU on this order (the Custom issue is refused then: it must go through the order). */
  lineOpen = async (_sql: Sql, orderNo: string, sku: string) => {
    const l: any = await this.orderLine(orderNo, sku);
    return !!(l && l.open);
  };

  /** soGuessOf: what a SKU the master lacks probably is, from the SKUs it looks like. */
  guessOf = async (_sql: Sql, sku: string) => {
    const app = await this.ready();
    this.need(app, 'soGuessOf');
    return app.call<{ articleType?: string; subtype?: string; color?: string; size?: string }>('soGuessOf', sku) || null;
  };

  /** fsBuiltSkus: the fabric SKUs the printer's catalogue builds itself from the master database's colour codes (a hand-added one is
   *  not among them). Worked out by the page's own code from the master database in the registers cache. */
  builtSkus = async () => {
    const app = await this.ready();
    this.need(app, 'fsBuiltSkus');
    return app.call<Set<string>>('fsBuiltSkus');
  };

  private lst: { idx: unknown; map: Map<string, unknown> } | null = null;
  /** "On FBA" = the SKU is in the Amazon listings register the server keeps (any row, listed or inactive). False while that register is
   *  not read, so a creator order for a SKU the master lacks is refused, never let through on a guess. */
  fbaHas = async (_sql: Sql, sku: string) => {
    const app = await this.ready();
    this.need(app, 'lstParse');
    const idx = this.d.cache.data.pt_amzListings;
    if (!idx || typeof idx !== 'object') return false;
    if (!this.lst || this.lst.idx !== idx) this.lst = { idx, map: app.call<Map<string, unknown>>('lstParse', idx) };
    return this.lst.map.has(upper(sku));
  };

  /** The employee as the list spells them (pt_empList row [type, name, …]), or null when not on that type's list. */
  employeeOf = async (sql: Sql, type: string, name: string) => {
    const list = valuesOf(await txKit(sql).get('pt_empList'));
    const e = list.find((r: any) => Array.isArray(r) && String(r[1]).trim().toLowerCase() === String(name).trim().toLowerCase() && String(r[0] || '').trim() === String(type).trim());
    return e ? String(e[1]).trim() : null;
  };

  /** flowPlanQcDirect: an embroidered line goes straight to QC (from PPC's plan in the cache). */
  qcDirect = async (_sql: Sql, orderNo: string, sku: string) => {
    const app = await this.ready();
    this.need(app, 'flowPlanQcDirect');
    return app.call<boolean>('flowPlanQcDirect', orderNo, sku) === true;
  };

  skuOf = async (sql: Sql, sku: string) => {
    const app = await this.ready();
    let m = app.call<any>('cutSkuOf', sku);
    if (!m) {
      // added to the master after the cache was read: ask the database itself, as mdbFetchSku does
      const row = await q(sql, 'select core.rt_get($1, $2, $3::jsonb, null) as v', ['pt_masterDB', 'sku', JSON.stringify(upper(sku))]);
      const found = asRows(row).find((r: any) => upper(r.sku) === upper(sku));
      if (found) {
        const fixed = app.has('mdbYnFix') ? app.call<any>('mdbYnFix', found) : found;
        app.set('PTG', { mdb: [...(app.get('PTG')?.mdb || []), fixed] });
        m = app.call<any>('cutSkuOf', sku);
      }
    }
    return m || null;
  };

  orderCapErr = async (sql: Sql, orderNo: string, sku: string, issued: number, rowId: string) => {
    const app = await this.ready();
    await this.freshBase(app, sql, sku);
    return String(app.call('bdGuard', orderNo, sku, issued, rowId || undefined, false) || '');
  };

  /** The zipper check and the zipper / ruffle lines the issue posts (ptZipCheck, ptConsumeZippers, ptConsumeRuffle), as writes. */
  materials = async (sql: Sql, entry: any, m: any): Promise<Materials> => {
    const app = await this.ready();
    const ledger = await q(sql, 'select core.rt_get($1, null, null, null) as v', ['pt_accLedger']);
    app.set('PTE' as any, { acc: app.list((app.get('PTG')?.masters || {}).accessories), accLedger: asRows(ledger) });
    const writes: { p: string; v: unknown }[] = [];
    const notes: string[] = [];
    const typedZip = entry.zipsIssued === undefined ? null : Number(entry.zipsIssued);
    const zErr = String(app.call('ptZipCheck', entry.sku, entry.issuePieces, typedZip) || '');
    if (zErr) return { error: zErr, writes: [] };

    // ptConsumeZippers
    if (m.isZip === true && m.chainLength != null && !isNaN(parseFloat(m.chainLength))) {
      const said = parseFloat(entry.zipsIssued);
      const need = isFinite(said) && said >= 0 ? said : (parseInt(entry.issuePieces, 10) || 0) * app.call<number>('mdbZipQty', m);
      if (need > 0) {
        const item = app.call<any[]>('accListNow').find(it => upper(it.code) === upper(m.chainLength));
        if (!item) return { error: `Zipper "${m.chainLength}" is not on the accessories list. Add it in Accessories and enter what is on the shelf before issuing this SKU.`, writes: [] };
        const id = 'acc_auto_' + entry.id;
        writes.push({ p: 'pt_accLedger/' + id, v: { _id: id, txnType: 'OUT', itemCode: item.code, qty: need,
          date: String(entry.issueDate || '').slice(0, 10), issuedTo: String(entry.empName || '').trim(), ref: 'AUTO · ' + entry.sku,
          remarks: `Automatic zipper consumption — ${Number(entry.issuePieces).toLocaleString('en-IN')} piece(s) issued to ${entry.empName || ''}`,
          auto: true, srcEntryId: entry.id, createdBy: entry.addedBy, createdAt: entry.addedAt } });
      }
    }

    // ptConsumeRuffle
    if (app.call<boolean>('ptIsRuffle', m)) {
      const pcs = parseInt(entry.issuePieces, 10) || 0;
      const saidM = parseFloat(entry.ruffleMetres), saidF = String(entry.ruffleFabricUsed || '').trim();
      const r = app.call<any>('ptRuffleOf', m);
      if (pcs > 0 && !(isFinite(saidM) && saidM <= 0)) {
        if (!r && !(isFinite(saidM) && saidM > 0 && saidF)) {
          notes.push(`Ruffle fabric was NOT deducted: neither the SKU, its recipe nor a ruffle rule gives metres for ${m.subtype || '?'} ${m.size || '?'}, and no fabric and metres were entered on the issue. Fill Ruffle metres and Ruffle fabric in its recipe.`);
        } else {
          const qty = isFinite(saidM) && saidM > 0 ? r2(saidM) : r2(pcs * r.meters), id = 'fab_ruf_' + entry.id;
          writes.push({ p: 'pt_fabInvLedger/' + id, v: { _id: id, id, date: String(entry.issueDate || '').slice(0, 10), txnType: 'ISSUE_TO_STITCHERS',
            fabricType: saidF || r.fabric, colour: '', qty, form: 'RUNNING', state: 'RFD', counterparty: 'STITCHING', counterpartyName: entry.empName || '',
            orderNo: entry.orderNo || '', remarks: `Ruffle for ${pcs.toLocaleString('en-IN')} × ${entry.sku} ` + (isFinite(saidM) && saidM > 0 ? '(entered on the issue)' : `(${r.meters} m each)`),
            status: 'CLOSED', auto: true, srcEntryId: entry.id, createdBy: entry.addedBy, createdAt: entry.addedAt } });
        }
      }
    }
    return { writes, ...(notes.length ? { note: notes.join(' ') } : {}) };
  };
}
