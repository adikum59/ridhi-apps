/* Shared by the vendor read tests (read-vendor-*.test.ts): runs the PAGE's own functions (Replenish-App/src/app/**) in a vm so the
 * server's answer can be compared with them on the same data. Not a test file itself (the runner only takes test/*.test.ts). */
import vm from 'node:vm';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const APP = join(import.meta.dirname, '..', '..', 'Replenish-App', 'src', 'app');
export const PAGE_FILES = {
  dbread: 'core/database-read.js', gates: 'core/gates.js', lookups: 'core/lookups.js', vo: 'vendors/orders/vendor-orders.js',
  accept: 'vendors/orders/accept-delivery.js', place: 'vendors/orders/place-vendor-order.js', day: 'vendors/orders/day-by-day.js',
  change: 'vendors/orders/change-remove.js', vrq: 'vendors/orders/vendor-order-requests.js', portal: 'vendors/portal/vendor-portal.js',
} as const;
export const havePage = (...keys: (keyof typeof PAGE_FILES)[]): boolean => keys.every(k => existsSync(join(APP, PAGE_FILES[k])));

/** The text of the named top-level declarations of a page file (function NAME, const NAME, let NAME), in the order asked. A
 *  declaration runs to the next line that starts in column 0 with something other than } ) ] or a dot. */
export function extract(key: keyof typeof PAGE_FILES, names: string[]): string {
  const lines = readFileSync(join(APP, PAGE_FILES[key]), 'utf8').split('\n');
  const seen = new Set<number>(), out: string[] = [];
  for (const n of names) {
    const re = new RegExp(`^(?:async\\s+)?(?:function\\s+${n}\\s*\\(|(?:const|let)\\s+${n}\\b)`);
    const i = lines.findIndex(l => re.test(l));
    if (i < 0) throw new Error(`page symbol not found: ${n} in ${PAGE_FILES[key]}`);
    if (seen.has(i)) continue;
    seen.add(i);
    let j = i + 1;
    while (j < lines.length && (lines[j] === '' || /^[\s})\].]/.test(lines[j]!) || lines[j]!.startsWith('\r'))) j++;
    // drop trailing blank lines
    let end = j; while (end > i + 1 && lines[end - 1]!.trim() === '') end--;
    out.push(lines.slice(i, end).join('\n'));
  }
  return out.join('\n');
}

/** A context holding the given page code. `preamble` runs first (globals the page expects). */
export function pageContext(preamble: string, ...chunks: string[]): vm.Context {
  const ctx = vm.createContext({ console });
  vm.runInContext(preamble, ctx);
  for (const c of chunks) vm.runInContext(c, ctx);
  return ctx;
}

/** Run a function body inside the context with D = the data (as JSON); the result comes back as plain JSON. */
export function run<T = any>(ctx: vm.Context, data: unknown, body: string): T {
  (ctx as any).__d = JSON.stringify(data ?? null);
  const out = vm.runInContext(`(function(){ const D = JSON.parse(__d); const r = (function(D){ ${body} })(D); return r === undefined ? 'null' : JSON.stringify(r); })()`, ctx) as string;
  return JSON.parse(out);
}
/** What the server gives, as the same kind of plain JSON (undefined keys gone, NaN null). */
export const plain = <T = any>(x: unknown): T => JSON.parse(JSON.stringify(x === undefined ? null : x));

/* ---- a small seeded random, and random vendor orders full of the odd shapes the data really has ---- */
export const rng = (seed: number) => {
  let s = seed;
  const n = (k: number): number => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >>> 8) % k; };
  const pick = <T>(a: readonly T[]): T => a[n(a.length)]!;
  return { n, pick, chance: (k: number) => n(k) === 0 };
};
type R = ReturnType<typeof rng>;

export const TODAY = '2026-12-15';
const DAYS = ['2026-12-01', '2026-12-10', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2027-01-20', '', 'abc', '2026-13-45', undefined];
const SKUS = ['S1', 's1', 'S2', 'S3', 'S4', ' s5 ', 'X9', ''];

function genDelivery(r: R): any {
  const d: any = { qty: r.pick([0, 5, 10, '12', 7.5, 'x', undefined, 20, 30]), date: r.pick(['2026-12-10', '10/12/2026', '4/09/2026', '31/08//2026', '', 'junk', undefined, '2026-12-14T10:00']), by: r.pick(['a@x.com', 'b@x.com', '']), at: r.pick(['2026-12-10T10:00:00Z', '2026-12-11T08:00:00Z', '']) };
  const k = r.n(6);
  if (k === 0) d.ok = { qty: r.pick([5, '10', 0, 12, 'z']), rej: r.pick([0, 1, 2, undefined]), beyond: r.pick([0, 0, 3]), by: 'c@x.com', at: '2026-12-12T10:00:00Z', note: r.pick(['', 'ok']), orders: r.pick([undefined, [{ orderNo: 'AMZ-1', qty: 2 }]]), was: r.pick([undefined, [{ qty: 1 }]]) };
  else if (k === 1) d.no = { by: 'c@x.com', note: 'never came', at: '2026-12-12T10:00:00Z' };
  else if (k === 2) { d.ok = { qty: 4, rej: 1 }; d.no = { by: 'z' }; }
  return d;
}
function genLine(r: R, run: boolean, i: number): any {
  const l: any = { lineId: r.chance(5) ? undefined : 'ln' + i, sku: r.pick(SKUS), color: r.pick(['Red', 'blue', 'Green', '']), articleType: r.pick(['Tablecloth', 'Runner', 'Cushion', '']), articleSubtype: r.pick(['Round', '', 'Plain']),
    size: r.pick(['60x90', '110 Round', '', '40x40']), priority: r.pick(['P1', 'p2', 'P3', '', undefined]) };
  if (run) { l.meters = r.pick([100, '250', 0, 'x', 40.5]); l.fabricType = r.pick(['Sheeting 62', 'Cambric', 'Canvas 48', '', 'Polyester']); l.printDirection = r.pick(['', 'Length', 'width']); }
  else l.qty = r.pick([100, 50, '30', 0, 'abc', 12.5, 200]);
  if (r.chance(8)) l.kind = r.pick(['running', 'custom', 'cut']);
  if (r.chance(7)) l.cancelled = true;
  l.deliveryDate = r.pick(DAYS); l.vendorDate = r.pick(DAYS); if (r.chance(3)) l.vendorDateFirst = r.pick(DAYS);
  if (r.chance(4)) l.vendorDateLog = r.pick([[1, 2], [], 'x']);
  if (r.chance(4)) l.vendorQty = r.pick([10, '20', 'x', 0]);
  if (r.chance(5)) l.dispatchedQty = r.pick([10, 5, 0]);
  const dk = r.n(5);
  if (dk === 0) l.deliveries = Array.from({ length: r.n(4) }, () => genDelivery(r));
  else if (dk === 1) { l.deliveries = {}; for (let j = r.n(3); j > 0; j--) l.deliveries['d' + j] = genDelivery(r); }
  else if (dk === 2) l.deliveries = [null, genDelivery(r)];
  if (r.chance(4)) l.parts = r.pick([['k1'], ['k1', 'k2|ruffle'], ['k2']]);
  else if (r.chance(5)) l.flowPart = r.pick(['k1+k2', 'k2', 'k3|ruffle']);
  if (r.chance(6)) l.flowKey = r.pick(['k1', 'k2']);
  if (r.chance(5)) l.orderedTotal = r.pick([300, '120', 50]);
  if (r.chance(4)) l.forOrders = r.pick([[{ orderNo: 'AMZ-17102026-02', qty: 5 }], [{ orderNo: 'SHP-1', qty: 2 }], [{ orderNo: 'ONL-7' }], []]);
  return l;
}
export function genOrder(r: R, code: string, idx: number): any {
  const run = r.chance(4);
  const o: any = { id: 'o' + idx, orderNo: r.chance(6) ? undefined : 'VPO-' + (idx % 7 === 0 ? 'DUP' : idx), orderType: run ? 'running' : r.pick(['cut', undefined, 'cut']),
    status: r.pick(['Placed', 'Acknowledged', 'In Production', 'Partially Dispatched', 'Received', 'Cancelled', 'Pending Approval', 'Placed']),
    orderDate: r.pick(['12/09/2026', '5/12/2026', '2026-12-01', '', '01/12/2026, 10:30', undefined]), notes: r.pick(['', 'rush', 'for AMZ-17102026-02']) };
  if (r.chance(3)) o.createdAt = r.pick(['2026-12-01T10:00:00Z', '2026-11-20T10:00:00Z', 'junk']);
  if (r.chance(8)) o.vendorCode = r.pick(['VND009', code]);
  if (r.chance(5)) o.service = r.pick(['Block print', 'Cutting', 'Digital print', 'Filling']);
  if (r.chance(5)) o.demandSource = r.pick(['shopify', 'ppc', 'bulk']);
  if (r.chance(6)) o.channel = r.pick(['Shopify', 'Amazon']);
  if (r.chance(10)) o.portalHidden = true;
  if (r.chance(10)) o.id = 'vpo_shop_' + code;
  if (r.chance(10)) o.staffUpdatedAt = r.pick(['2026-12-12T10:00:00Z', 'junk']);
  if (r.chance(4)) o.flowProg = r.pick([{ items: { k1: { given: 40, back: 10, v: 8 }, k2: { given: 5, back: 5 }, constructor: { back: 3 } } }, { given: 0, back: 0 }, { given: 5 }, { items: {} }]);
  if (r.chance(2)) { o.vSent = {}; for (let j = r.n(4); j > 0; j--) o.vSent['b' + j] = { qty: r.pick([5, 10, '8', 0, 20]), at: '2026-12-0' + (1 + r.n(9)), sku: r.pick(SKUS), lineId: r.pick([undefined, 'ln0', 'ln1', 'ln2', 'nope']),
    ...(r.chance(3) ? { ask: true } : {}), ...(r.chance(4) ? { approved: { by: 'a' } } : {}), ...(r.chance(5) ? { rejected: { by: 'a' } } : {}), ...(r.chance(6) ? { removed: true } : {}),
    fabricType: r.pick(['Sheeting 62', 'Cambric']), color: r.pick(['Red', 'Green']), printDirection: r.pick(['', 'Length']) }; }
  if (r.chance(5)) { o.vRej = {}; for (let j = r.n(3); j > 0; j--) o.vRej['r' + j] = { qty: r.pick([2, 5, 0, '3']), at: '2026-12-0' + (1 + r.n(9)), sku: r.pick(SKUS), lineId: r.pick([undefined, 'ln0', 'ln2']), reason: 'bad' }; }
  const n = r.n(6) === 0 ? 0 : 1 + r.n(5), lines = Array.from({ length: n }, (_, i) => genLine(r, run, i));
  if (r.chance(5)) o.lines = Object.fromEntries(lines.map((l, i) => ['l' + i, l]));
  else { o.lines = lines; if (r.chance(8)) o.lines.push(null); }
  return o;
}
/** { vendorOrders: code → id → order, masters: { vendor, fabricType }, vendorMap, masterDB } */
export function genRegisters(r: R, orders = 8) {
  const codes = ['VND001', 'VND002', 'VND003', 'VND004'];
  const vendorOrders: any = {};
  for (let i = 0; i < orders; i++) {
    const code = r.pick(codes);
    (vendorOrders[code] = vendorOrders[code] || {})['k' + i] = genOrder(r, code, i);
  }
  if (r.chance(4)) vendorOrders.VND001 = [genOrder(r, 'VND001', 90)];
  const masters = {
    vendor: { a: { code: 'VND001', desc: ' Alpha Prints ', category: 'Printer' }, b: { code: 'VND002', name: 'Beta', category: 'Filling' }, c: { code: 'VND003', desc: '', name: '', category: 'Digital printer' }, d: { code: 'VND001', desc: 'Dup' } },
    fabricType: { x: { desc: 'Cambric', code: 'CAM', widthIn: '58' }, y: { desc: 'Canvas 48', widthIn: 0 }, z: { code: 'poly', desc: 'Polyester', widthIn: 44 } },
  };
  const vendorMap = { VND001: { name: 'Alpha Old', email: 'alpha@v.com', phone: '9876543210' }, VND004: { name: 'Delta', email: 'delta@v.com' }, VND002: { email: 'beta@v.com' } };
  const masterDB = { m1: { sku: 'S1', articleType: 'Tablecloth', size: '60x90', fabric: 'Cambric' }, m2: { sku: 'S2', articleType: 'Tablecloth', subtype: 'Round', size: '110 Round' },
    m3: { sku: 'S3', articleType: 'Cushion', consumption: '1.5', fabric: 'Sheeting 62' }, m4: { sku: 's1', articleType: 'X' }, m5: { sku: 'S4', consumption: 'x', fabric: 'Canvas 48' } };
  return { vendorOrders, masters, vendorMap, masterDB };
}

/** A fake RegistersCache for the services. */
export const fakeCache = (data: any, o: { failed?: string[]; complete?: boolean } = {}) => {
  const c: any = { data, complete: o.complete ?? true, failed: o.failed ?? [], calls: 0 };
  c.refresh = async () => { c.calls++; return c.failed; };
  return c;
};

/** The globals most page files expect, as a vm preamble. Today is fixed. */
export const PREAMBLE = `
  const $ = id => ({ value: (typeof __F !== 'undefined' && __F[id]) || '', addEventListener() {}, classList: { toggle() {}, add() {}, remove() {} } });
  const ptDebounce = () => {};
  let PTG = { masters: {}, mdb: [] }, VO = { rows: [], map: {} }, VRQ = { rows: [] }, VP = { rows: [], dueOnly: '', tab: 'bulk' }, ME = { email: '' }, VRQ_KPI = '';
  let VP_PART = '';
  const dToday = () => '${TODAY}';
  const FLOW = undefined;
`;
