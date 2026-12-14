/* THE REPLENISHMENT SNAPSHOT: THE RULES (port of Pricing-API/ReplSnap.gs, 12 Dec 2026).
 *
 * Pure logic, no network, no clock of its own (the caller passes `now`): from what InvSync keeps for a brand (inventory sheet rows,
 * STAR-* shipments, catalogue, stored orders) it works out one row per SKU — category A/B/C/D, out-of-stock correction, the
 * 90/120/150-day keep-level ladder netted by a forward projection, the AWD transfer flag, the inflow summary — and cuts the
 * documents the Replenish page and the server's reader (erp/reads/repl-feed.ts) expect:
 *
 *   repl/<B>      header { chunks, n, recCols, catalogSkus, rows: null, at, source, histDiag }   replrows/<B>_<i> { r: [row…] }
 *   replslim/<B>  header { chunks, n, catalogSkus, at }                                         replslimrows/<B>_<i> { r: [slim…] }
 *   replshop/<B>  header { chunks, n, at, dataAt, ful }                                         replshoprows/<B>_<i> { r: [shop…] }
 *
 * QUIRKS KEPT ON PURPOSE (the .gs does them, the screens live with them; the node:vm test proves identical output):
 *  - A row shorter than the column list gives the text "undefined" for a text field (String(undefined)), 0 for numbers.
 *  - Header names are matched case-insensitively; when a name occurs twice the LAST column wins.
 *  - A SKU is skipped when empty, "TOTAL", or starting "amzn" (any case) — a sheet total row / Amazon placeholders.
 *  - "Listed on Amazon, not stocked in India" is the sub-category "Women" / "Dress(es)": status 'Discontinued', stopped true.
 *  - The year history counts an order on its PURCHASE time (r[1]); when that cannot be read, on its date (r[2]) at 12:00 UTC.
 *    MCF orders (r[9] === 1 or "MCF") and cancelled ones are left out. Units 0 are left out.
 *  - Arrivals of a future "<Mon> '<yy> Rec." column are placed on the 1st of that month (UTC); the current month counts as
 *    immediate stock. AWD in transit is matched to STAR-* shipments (qty, ETA; ship date + 80 days when there is no ETA); what no
 *    shipment explains lands on day 80.
 *  - invSettings_ (air/sea/awd/cutoff/safety/growth) is read by the .gs but never used for the figures: not read here.
 *  DIFFERENCES (deliberate, noted in the report): the year history is always built fresh (the .gs cached it for 20 hours in
 *  work/replhist_<B>); stale chunks are deleted AFTER the header is written (the .gs deleted them before, so a reader could meet
 *  a header pointing at a deleted chunk). */

export type Brand = 'SP' | 'CPC';
export type Row = Record<string, any>;
type Cell = unknown;

const DAY = 86_400_000;
export const REPL = {
  chunk: 700, slimChunk: 2500, shopChunk: 1500,
  slimFields: ['sku', 'category', 'subcat', 'color', 'size', 'totalStock', 'awdAvail', 'awdTransit', 'last90', 'last30', 'asin', 'parent'],
  shopFields: ['sku', 'image', 'asin', 'parent', 'color', 'size', 'subcat', 'status', 'warehouse', 'fulfillable'],
  awdFallbackDays: 80,
  tz: 'Asia/Kolkata',
  /** limits: a larger input is refused, not half-processed */
  maxInvRows: 200_000, maxShipRows: 500_000, maxCatRows: 500_000, maxOrderRows: 5_000_000, maxRows: 100_000,
  /** one document stays under this many characters (Firestore's own limit is a little over 1 MB) */
  maxDocChars: 1_000_000,
} as const;
const STOP_SUBCATS = /^\s*(women|dress(es)?)\s*$/i;
const EXCLUDED_SUBCAT = /lamp ?shade|quilt|chair ?pad|seat ?cushion|insert/i;

/* ---------- inputs: what the InvSync port must provide (see jobs/repl-snap-job.ts) ---------- */
export interface InvTable { cols: string[]; rows: Cell[][]; at: number }
export interface OrderSource { at: number; months: string[]; read(ym: string): Promise<Cell[][]> }
export interface BrandInputs {
  /** inv/<B>_<i> rows + idx/inv_<B> { cols, at } — null when nothing is stored yet */
  inv: InvTable | null;
  /** ship_<B> rows: [shipDateMs, etaMs, sellingMonth, fbaId, sku, qty, mode, status, transitDays, shipmentName, dateFrom] */
  ships: Cell[][];
  /** cat_<B> rows: column 0 is the SKU */
  cat: Cell[][];
  /** the stored orders: idx/ord_<B> { months, at } and ord/<B>_<YYYY-MM> rows */
  orders: OrderSource;
}
export interface SnapshotInputs { forBrand(brand: Brand): Promise<BrandInputs> }

/* ---------- small helpers ---------- */
/** rsNum_: text → number, commas and spaces dropped, anything unreadable 0. */
export function num(v: unknown): number { const f = parseFloat(String(v == null ? '' : v).replace(/[, ]/g, '')); return isNaN(f) ? 0 : f; }

const ymFormatters = new Map<string, Intl.DateTimeFormat>();
/** "yyyy-MM" of an instant in a zone (Utilities.formatDate(date, tz, 'yyyy-MM')). */
export function ymIn(tz: string, ms: number): string {
  let f = ymFormatters.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit' }); ymFormatters.set(tz, f); }
  const p = f.formatToParts(ms);
  return p.find(x => x.type === 'year')!.value + '-' + p.find(x => x.type === 'month')!.value;
}

const ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** rsRecYM_: "Jan '27 Rec." → "2027-01"; null when it is not a month label. */
export function recYM(label: unknown): string | null {
  const m = String(label).match(/([A-Za-z]{3})\s*'?(\d{2})/);
  if (!m) return null;
  const mi = ABBR.indexOf(m[1].toLowerCase());
  if (mi < 0) return null;
  return (2000 + parseInt(m[2], 10)) + '-' + (mi + 1 < 10 ? '0' : '') + (mi + 1);
}
export function daysToMonth(ym: string, nowMs: number): number { const p = ym.split('-'); return Math.round((Date.UTC(Number(p[0]), Number(p[1]) - 1, 1) - nowMs) / DAY); }

export interface Arrival { day: number; qty: number }
/** rsProjShort_: the units short at the lowest point of the stock, going `target` days forward at `ads` a day with the arrivals. */
export function projShort(immediate: number, ads: number, arrivals: Arrival[] | null | undefined, target: number): number {
  if (!(ads > 0)) return 0;
  const evts = (arrivals || []).filter(x => x.day > 0 && x.day <= target).sort((a, b) => a.day - b.day);
  let onHand = immediate, day = 0, minOnHand = immediate;
  for (const e of evts) {
    onHand -= ads * (e.day - day);
    if (onHand < minOnHand) minOnHand = onHand;
    onHand += e.qty;
    day = e.day;
  }
  onHand -= ads * (target - day);
  if (onHand < minOnHand) minOnHand = onHand;
  return minOnHand < 0 ? Math.round(-minOnHand) : 0;
}

/* ---------- the year history (rsHist_) ---------- */
export interface HistEntry { flat: number; recon: number; months: number; lastMs: number; lym?: number[]; lw90?: number; lw30?: number }
export interface Hist { map: Record<string, HistEntry>; diag: { cached: false; builtAt: string; scanned: number; skus: number; ordersAt: number } }

/** The order months worth reading: those from the month the 90 days that ended a year ago began in (rsHist_'s filter), sorted. */
export function histMonths(months: readonly string[], now: number): string[] {
  const fromYM = ymIn('UTC', now - 365 * DAY - 90 * DAY);
  return months.filter(ym => ym >= fromYM).sort();
}

export function buildHist(monthRows: ReadonlyArray<{ ym: string; rows: Cell[][] }>, ordersAt: number, now: number): Hist {
  const yearAgo = now - 365 * DAY, win90From = yearAgo - 90 * DAY, win30From = yearAgo - 30 * DAY;
  const curYM = ymIn(REPL.tz, now);
  const lymFrom = (Number(curYM.slice(0, 4)) - 1) + curYM.slice(4);          // same month last year .. last month
  const total: Record<string, number> = {}, byMonth: Record<string, Record<string, 1>> = {}, lastMs: Record<string, number> = {};
  const lym: Record<string, number[]> = {}, lw30: Record<string, number> = {}, lw90: Record<string, number> = {};
  let scanned = 0;
  for (const { rows } of [...monthRows].sort((a, b) => (a.ym < b.ym ? -1 : a.ym > b.ym ? 1 : 0))) {
    for (const r of rows) {
      scanned++;
      const sku = String(r[3] || '').trim(); if (!sku) continue;
      if (r[9] === 1 || String(r[9]).toUpperCase() === 'MCF') continue;       // MCF is 1 here ('MCF' in the old sheet)
      if (String(r[7] || '').toLowerCase() === 'cancelled') continue;
      const units = Number(r[5]) || 0; if (!units) continue;
      const dMs = Date.parse(r[1] as string) || Date.parse(String(r[2] || '') + 'T12:00:00Z') || 0;
      if (!dMs) continue;
      const ymS = String(r[2] || '').slice(0, 7) || ymIn(REPL.tz, dMs);
      if (ymS >= lymFrom && ymS < curYM) { const L = lym[sku] = lym[sku] || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; L[Number(ymS.slice(5, 7)) - 1] += units; }
      if (dMs >= win90From && dMs < yearAgo) { lw90[sku] = (lw90[sku] || 0) + units; if (dMs >= win30From) lw30[sku] = (lw30[sku] || 0) + units; }
      if (dMs < yearAgo) continue;
      total[sku] = (total[sku] || 0) + units;
      if (!lastMs[sku] || dMs > lastMs[sku]) lastMs[sku] = dMs;
      const mk = String(r[2] || '').slice(0, 7) || ymIn(REPL.tz, dMs);
      (byMonth[sku] = byMonth[sku] || {})[mk] = 1;
    }
  }
  const map: Record<string, HistEntry> = {};
  for (const s of Object.keys(total)) {
    const months = Object.keys(byMonth[s] || {}).length;
    map[s] = { flat: total[s] / 365, recon: months > 0 ? total[s] / (months * 30.4) : 0, months, lastMs: lastMs[s] || 0 };
    if (lym[s]) map[s].lym = lym[s];
    if (lw90[s]) map[s].lw90 = lw90[s];
    if (lw30[s]) map[s].lw30 = lw30[s];
  }
  return { map, diag: { cached: false, builtAt: new Date(now).toISOString(), scanned, skus: Object.keys(map).length, ordersAt: ordersAt || 0 } };
}

/* ---------- one brand's rows (replSnapRows_) ---------- */
export interface BrandRows { rows: Row[]; recCols: string[]; catalogSkus: string[]; histDiag: Row; invAt: number; stoppedN: number }

const isTable = (x: unknown): x is Cell[][] => Array.isArray(x) && x.every(r => Array.isArray(r));

/** Input guards: refuse what is not the shape InvSync stores, rather than build a snapshot out of rubbish. */
export function checkInputs(b: string, i: BrandInputs): void {
  if (!i || typeof i !== 'object') throw new Error(`${b}: no snapshot inputs.`);
  if (!i.inv || !Array.isArray(i.inv.cols) || !isTable(i.inv.rows) || !i.inv.rows.length) throw new Error(`no inventory stored for ${b} yet`);
  if (i.inv.rows.length > REPL.maxInvRows) throw new Error(`${b}: ${i.inv.rows.length} inventory rows is over the limit of ${REPL.maxInvRows}.`);
  if (!isTable(i.ships) || i.ships.length > REPL.maxShipRows) throw new Error(`${b}: the shipments are not a list of rows (or too many).`);
  if (!isTable(i.cat) || i.cat.length > REPL.maxCatRows) throw new Error(`${b}: the catalogue is not a list of rows (or too many).`);
  if (!i.orders || !Array.isArray(i.orders.months) || typeof i.orders.read !== 'function') throw new Error(`${b}: the stored orders are not readable.`);
}

/** Everything but the order reading: pure, sync. `hist` comes from buildHist. */
export function buildRows(b: string, inv: InvTable, ships: Cell[][], cat: Cell[][], hist: Hist, now: number): BrandRows {
  const cols = inv.cols || [], ix: Record<string, number> = {};
  cols.forEach((h, i) => { ix[String(h).toLowerCase()] = i; });
  const get = (row: Cell[], names: string[]): any => { for (const n of names) { const k = n.toLowerCase(); if (ix[k] !== undefined) return row[ix[k]]; } return ''; };
  const recCols = cols.filter(h => /rec\.?\s*$/i.test(String(h).trim()) && !/^rec/i.test(String(h).trim()));

  const out: Row[] = [];
  for (const row of inv.rows) {
    const sku = String(get(row, ['sku'])).trim();
    if (!sku || sku.toUpperCase() === 'TOTAL' || sku.toLowerCase().indexOf('amzn') === 0) continue;
    const rec: Record<string, number> = {};
    recCols.forEach(h => { rec[h] = num(row[ix[h.toLowerCase()]]); });
    const subcatV = String(get(row, ['sub-category', 'sub category'])).trim();
    const stopSub = STOP_SUBCATS.test(subcatV);
    out.push({
      sku, image: String(get(row, ['image']) || ''),
      status: stopSub ? 'Discontinued' : '', stopped: stopSub, stopReason: stopSub ? ('"' + subcatV + '" is listed on Amazon but not stocked in India') : '',
      asin: String(get(row, ['asin'])).trim(), parent: String(get(row, ['parent asin'])).trim(),
      color: String(get(row, ['color'])).trim(), size: String(get(row, ['size'])).trim(), subcat: subcatV,
      totalStock: num(get(row, ['total stock'])), warehouse: num(get(row, ['warehouse'])), fulfillable: num(get(row, ['fulfillable'])),
      unsellable: num(get(row, ['unsellable'])), resOrders: num(get(row, ['reserved_orders', 'reserved orders'])),
      inbReceiving: num(get(row, ['inbound_receiving', 'inbound receiving'])),
      awdAvail: num(get(row, ['awd available'])), awdTransit: num(get(row, ['awd transit'])),
      rec,
      last7: num(get(row, ['last 7 days'])),
      last14: num(get(row, ['last 14 days'])),
      last30: num(get(row, ['last 30 days'])), last90: num(get(row, ['last 90 days'])), l90amt: num(get(row, ['last 90 days $'])),
      airDos: num(get(row, ['air dos'])), airQty: num(get(row, ['air qty'])), airIndia: 0,
      seaDos: num(get(row, ['sea dos'])), seaQty: num(get(row, ['sea qty'])), seaIndia: 0,
    });
  }

  const histMap = hist.map;
  let histEnd = 0;
  for (const k of Object.keys(histMap)) if (histMap[k] && histMap[k].lastMs > histEnd) histEnd = histMap[k].lastMs;
  const histCurrent = histEnd > 0 && (now - histEnd) <= 3 * DAY;
  const histDiag: Row = Object.assign({}, hist.diag, { histEnd: histEnd ? new Date(histEnd).toISOString() : '', histCurrent, source: 'fabricrush-inventory orders' });
  const curYM = ymIn(REPL.tz, now);

  // AWD transit arrivals with their real days, from the STAR-* shipments (InvSync keeps ETA / ship date as ms)
  const awdArr: Record<string, Arrival[]> = {};
  for (const r of ships) {
    const sku = String(r[4] || '').trim(), qty = Number(r[5]) || 0;
    if (!sku || !qty) continue;
    if (!/^\s*STAR-/i.test(String(r[9] || '')) && !/^\s*STAR-/i.test(String(r[3] || ''))) continue;
    const eta = Number(r[1]) || (Number(r[0]) ? Number(r[0]) + REPL.awdFallbackDays * DAY : 0);
    if (!eta) continue;
    (awdArr[sku] = awdArr[sku] || []).push({ day: Math.max(0, Math.round((eta - now) / DAY)), qty });
  }
  Object.keys(awdArr).forEach(s => { awdArr[s].sort((x, y) => x.day - y.day); });

  for (const o of out) {
    const ads30 = (o.last30 || 0) / 30, ads90 = (o.last90 || 0) / 90;
    const price = (o.last90 || 0) > 0 ? (o.l90amt || 0) / o.last90 : 0;
    const monthlyAmt = Math.max((o.last30 || 0) * price, (o.l90amt || 0) / 3);
    let cat2: string, a: number;
    const H: HistEntry = histMap[o.sku] || { flat: 0, recon: 0, months: 0, lastMs: 0 };
    if (H.lym) o.lym = H.lym;
    if (H.lw90) o.lyw90 = H.lw90;
    if (H.lw30) o.lyw30 = H.lw30;
    o.avgHist = false; o.oosLong = false;
    if (ads30 <= 0 && ads90 <= 0) { cat2 = 'D'; a = Math.max(H.recon, H.flat); o.avgHist = true; }
    else if (monthlyAmt >= 3000) { cat2 = 'A'; a = Math.max(ads30, ads90); }
    else if (monthlyAmt >= 1500) { cat2 = 'B'; a = Math.max(ads30, ads90); }
    else { cat2 = 'C'; a = ads90; }
    const oosNow = !(o.totalStock > 0) && !(o.awdAvail > 0);
    o.inStockDays = null; o.oosYear = false;
    if (oosNow) {
      const daysSince = histCurrent && H.lastMs ? Math.floor((now - H.lastMs) / DAY) : null;
      const longOut = ads30 <= 0 && (daysSince === null || daysSince >= 30);
      if (longOut) {
        if (H.months > 0 && H.recon > 0) {
          a = H.recon; o.avgHist = true; o.oosLong = true; o.oosYear = true;
          o.yrUnits = Math.round((H.flat || 0) * 365); o.yrMonths = H.months;
          if (daysSince !== null) o.oosDays = daysSince;
        }
      } else if (daysSince !== null && daysSince < 30 && (o.last90 || 0) > 0) {
        const inDays = 90 - daysSince, vel = o.last90 / inDays;
        if (vel > a) { a = vel; o.avgHist = true; o.oosLong = true; o.inStockDays = inDays; o.oosDays = daysSince; }
      }
    }
    o.category = cat2; o.monthlyAmt = Math.round(monthlyAmt); o.avgSale = Math.round(a * 100) / 100;

    const pipe = (o.totalStock || 0) + (o.awdAvail || 0) + (o.awdTransit || 0) - (o.unsellable || 0) - (o.resOrders || 0);
    const run = o.avgSale || 0, dos = run > 0 ? pipe / run : null;
    const excluded = EXCLUDED_SUBCAT.test(String(o.subcat || ''));
    let imm = (o.warehouse || 0) + (o.inbReceiving || 0) + (o.awdAvail || 0), recThisMonth = 0;
    const arr: Arrival[] = [], futureRec: { l: string; q: number; d: number }[] = [];
    for (const label of Object.keys(o.rec || {})) {
      const q = o.rec[label]; if (!q) continue;
      const ym = recYM(label); if (!ym) continue;
      if (ym === curYM) { imm += q; recThisMonth += q; }
      else if (ym > curYM) {
        const day = daysToMonth(ym, now);
        arr.push({ day, qty: q });
        if (day <= 150) futureRec.push({ l: String(label).replace(/\s*rec\.?\s*$/i, '').trim(), q, d: day });
      }
    }
    let tLeft = o.awdTransit || 0, awdSoonDay: number | null = null;
    if (tLeft > 0) {
      for (const s of (awdArr[o.sku] || [])) {
        if (tLeft <= 0) continue;
        const q = Math.min(s.qty, tLeft);
        arr.push({ day: s.day, qty: q });
        if (awdSoonDay === null) awdSoonDay = s.day;
        tLeft -= q;
      }
      if (tLeft > 0) { arr.push({ day: REPL.awdFallbackDays, qty: tLeft }); if (awdSoonDay === null) awdSoonDay = REPL.awdFallbackDays; }
    }
    const month = Math.round(30 * run);
    const s90 = projShort(imm, run, arr, 90), s120 = projShort(imm, run, arr, 120), s150 = projShort(imm, run, arr, 150);
    let airReq = 0, seaReq = 0, awdReq = 0;
    if (dos !== null && dos < 150) {
      if (dos < 90) {
        if (excluded) { seaReq = s120; }
        else { airReq = s90; seaReq = Math.min(Math.max(0, s120 - s90), month); }
      } else if (dos < 120) { seaReq = Math.min(s120, month); }
      else { awdReq = Math.min(s150, month); }
    }
    o.decision = airReq > 0 && seaReq > 0 ? 'Air+Sea' : airReq > 0 ? 'Air' : seaReq > 0 ? 'Sea' : awdReq > 0 ? 'AWD' : 'OK';
    const fbaSide = (o.warehouse || 0) + (o.inbReceiving || 0);
    o.awdTransfer = (o.awdAvail || 0) > 0 && run > 0 && fbaSide < 30 * run;
    o.coverDos = dos === null ? null : Math.round(dos);
    o.airExcluded = excluded;
    o.airReq = airReq; o.seaReq = seaReq; o.awdReq = awdReq;
    o.inflow = { m: recThisMonth, awd: o.awdTransit || 0, awdDay: awdSoonDay, fut: futureRec };
  }

  const catalogSkus: string[] = [], seen = new Set<string>();
  for (const r of cat) { const s = String(r[0] || '').trim().toUpperCase(); if (s && !seen.has(s)) { seen.add(s); catalogSkus.push(s); } }
  return { rows: out, recCols, catalogSkus, histDiag, invAt: inv.at || 0, stoppedN: out.filter(o => o.stopped).length };
}

/** Read the stored orders (only the months that matter) and build one brand's rows. */
export async function buildBrandSnapshot(b: Brand, i: BrandInputs, now: number): Promise<BrandRows> {
  checkInputs(b, i);
  const want = histMonths(i.orders.months, now), monthRows: { ym: string; rows: Cell[][] }[] = [];
  let seen = 0;
  for (const ym of want) {
    const rows = await i.orders.read(ym);
    if (!isTable(rows)) throw new Error(`${b}: orders of ${ym} are not a list of rows.`);
    seen += rows.length;
    if (seen > REPL.maxOrderRows) throw new Error(`${b}: more than ${REPL.maxOrderRows} stored orders to read — refused.`);
    monthRows.push({ ym, rows });
  }
  const d = buildRows(b, i.inv!, i.ships, i.cat, buildHist(monthRows, i.orders.at, now), now);
  if (d.rows.length > REPL.maxRows) throw new Error(`${b}: ${d.rows.length} rows is over the limit of ${REPL.maxRows}.`);
  return d;
}

/* ---------- the documents (replSnapWrite_) ---------- */
export interface SnapDoc { p: string; v: Row }
export interface SnapshotDocs { rowDocs: SnapDoc[]; headerDocs: SnapDoc[]; counts: { full: number; slim: number; shop: number }; n: number }

const plain = (x: unknown) => JSON.parse(JSON.stringify(x === undefined ? null : x));
export function chunked(coll: string, b: string, list: unknown[], size: number): SnapDoc[] {
  const n = Math.ceil(list.length / size) || 1, out: SnapDoc[] = [];
  for (let i = 0; i < n; i++) out.push({ p: `${coll}/${b}_${i}`, v: { r: plain(list.slice(i * size, (i + 1) * size)) } });
  return out;
}
const sizeOk = (docs: SnapDoc[]) => { for (const d of docs) { const n = JSON.stringify(d.v).length; if (n > REPL.maxDocChars) throw new Error(`${d.p} would be ${n} characters — too big for one document (limit ${REPL.maxDocChars}).`); } };

/** The three copies of one brand: rows chunks (written first) and headers (written last). Dates become ISO text, as ERP data holds them. */
export function snapshotDocs(b: string, d: BrandRows, now: number): SnapshotDocs {
  const rows = d.rows;
  const slim = rows.map(r => { const o: Row = {}; REPL.slimFields.forEach(k => { if (r[k] != null) o[k] = r[k]; }); return o; });
  const shop = rows.map(r => { const o: Row = {}; REPL.shopFields.forEach(k => { if (r[k] != null && r[k] !== '') o[k] = r[k]; }); return o; });
  const ful: Record<string, number> = {};
  shop.forEach(r => { if (r.sku) ful[r.sku] = Number(r.fulfillable) || 0; });
  const full = chunked('replrows', b, rows, REPL.chunk), sl = chunked('replslimrows', b, slim, REPL.slimChunk), sh = chunked('replshoprows', b, shop, REPL.shopChunk);
  const dataMs = Number.isFinite(d.invAt) && !Number.isNaN(new Date(d.invAt).getTime()) ? d.invAt : 0;
  const at = new Date(now).toISOString(), dataAt = new Date(dataMs || now).toISOString();
  const headerDocs: SnapDoc[] = [
    { p: `repl/${b}`, v: plain({ chunks: full.length, n: rows.length, recCols: d.recCols || [], catalogSkus: d.catalogSkus || [], rows: null, at, source: 'fabricrush-inventory', histDiag: d.histDiag || {} }) },
    { p: `replslim/${b}`, v: plain({ chunks: sl.length, n: slim.length, catalogSkus: d.catalogSkus || [], at }) },
    { p: `replshop/${b}`, v: plain({ chunks: sh.length, n: shop.length, at, dataAt, ful }) },
  ];
  const rowDocs = [...full, ...sl, ...sh];
  sizeOk(rowDocs); sizeOk(headerDocs);
  return { rowDocs, headerDocs, counts: { full: full.length, slim: sl.length, shop: sh.length }, n: rows.length };
}

/** The chunks a smaller snapshot no longer uses: [oldN, newN) of each collection (deleted after the header is in). */
export function staleChunkPaths(b: string, now: { full: number; slim: number; shop: number }, old: { full: number; slim: number; shop: number }): string[] {
  const out: string[] = [];
  const add = (coll: string, from: number, to: number) => { for (let j = from; j < to; j++) out.push(`${coll}/${b}_${j}`); };
  add('replrows', now.full, old.full); add('replslimrows', now.slim, old.slim); add('replshoprows', now.shop, old.shop);
  return out;
}

/* ---------- the plausibility rule ---------- */
/** A new snapshot is written only when it is plausible: NOT empty, and — when a current snapshot exists — not fewer than
 *  80% of its rows (a feed that lost a fifth of the SKUs is a broken feed, not a quiet week). `force` (an explicit task argument)
 *  lifts the 80% rule only; an empty snapshot is never written. Returns the reason to refuse, or null. */
export const MIN_KEEP_RATIO = 0.8;
export function implausible(newN: number, currentN: number | null, force = false): string | null {
  if (!Number.isInteger(newN) || newN < 1) return 'the new snapshot is empty';
  if (force || currentN == null || !(currentN > 0)) return null;
  if (newN < Math.ceil(currentN * MIN_KEEP_RATIO)) return `the new snapshot has ${newN} rows, fewer than ${Math.round(MIN_KEEP_RATIO * 100)}% of the current ${currentN} (use force to write it anyway)`;
  return null;
}

/* ---------- dry mode: compare with what ERP data holds ---------- */
export interface RowDiff { sku: string; fields: string[] }
export interface SnapshotDiff { newRows: number; storedRows: number; same: number; changed: number; onlyNewCount: number; onlyStoredCount: number; onlyNew: string[]; onlyStored: string[]; byField: Record<string, number>; samples: RowDiff[] }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Row by row, matched on SKU (the n-th row of a repeated SKU with the n-th stored one). Time-dependent figures (days, projections)
 *  differ a little from a copy built hours ago: that is why the report names the FIELDS that differ, most frequent first. */
export function diffRows(next: readonly Row[], stored: readonly Row[], sampleMax = 10, listMax = 25): SnapshotDiff {
  const key = (r: Row, seen: Map<string, number>) => { const s = String(r?.sku ?? ''); const n = (seen.get(s) || 0) + 1; seen.set(s, n); return s + '#' + n; };
  const sMap = new Map<string, Row>(), sk = new Map<string, number>();
  for (const r of stored) sMap.set(key(r, sk), r);
  const nk = new Map<string, number>(), used = new Set<string>();
  const byField: Record<string, number> = {}, samples: RowDiff[] = [], onlyNew: string[] = [];
  let sameN = 0, changed = 0;
  for (const r0 of next) {
    const r = plain(r0) as Row, k = key(r, nk), o = sMap.get(k);
    if (!o) { onlyNew.push(String(r.sku)); continue; }
    used.add(k);
    const fields = [...new Set([...Object.keys(r), ...Object.keys(o)])].filter(f => !same(r[f], o[f]));
    if (!fields.length) { sameN++; continue; }
    changed++;
    fields.forEach(f => { byField[f] = (byField[f] || 0) + 1; });
    if (samples.length < sampleMax) samples.push({ sku: String(r.sku), fields });
  }
  const onlyStored = [...sMap.keys()].filter(k => !used.has(k)).map(k => k.replace(/#\d+$/, ''));
  return { newRows: next.length, storedRows: stored.length, same: sameN, changed, onlyNewCount: onlyNew.length, onlyStoredCount: onlyStored.length, onlyNew: onlyNew.slice(0, listMax), onlyStored: onlyStored.slice(0, listMax),
    byField: Object.fromEntries(Object.entries(byField).sort((a, b) => b[1] - a[1]).slice(0, 15)), samples };
}
