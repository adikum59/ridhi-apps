import type { Group } from './types.ts';

/* SHOP FLOOR: Job Work (issue / receive / edit / delete / custom issue / correction), QC pass, Cutting, Press edit, QC alteration,
 * Shopify production + bulk, complete-from-stock.
 *
 * The real server gets a few lookups from the PAGE's own code (the order's room, the SKU master, the zipper stock ...). Here they are
 * small stand-ins (deps.jobWorkPage) that read the same sample records, so a refusal such as "too many pieces" is a real rule here too.
 * All sample records of this group have names starting SF / sf so they never meet another group's. Plain browser-safe code. */

type Sq = { query: (t: string, p: any[]) => Promise<any[]> };
const ucs = (v: unknown) => String(v == null ? '' : v).trim().toUpperCase();
const readList = async (sql: Sq, path: string): Promise<any[]> => {
  const v = (await sql.query('select core.rt_get($1, null, null, null) as v', [path]))[0]?.v;
  return v && typeof v === 'object' ? (Array.isArray(v) ? v : Object.values(v)).filter((r: any) => r && typeof r === 'object') : [];
};
const onLine = (r: any, order: string, sku: string) => ucs(r.orderNo) === ucs(order) && ucs(r.sku) === ucs(sku);
const sum = (rows: any[], key: string, order: string, sku: string, exclId = '') =>
  rows.filter(r => onLine(r, order, sku) && (!exclId || String(r.id) !== exclId)).reduce((a, r) => a + (Number(r[key]) || 0), 0);

/** Pieces an order line asks for. The first few lines are the sample orders of this group; any other line is read from the order book. */
const CAPS: Record<string, number> = {
  'SF-ORD1|SF-BS-K-RED': 20, 'SF-ORD1|SF-ZIP-1': 20,
  'SF-ORD-C1|SF-CUT-1': 100, 'SF-ORD-C2|SF-CUT-1': 50, 'SF-ORD-C3|SF-CUT-1': 100,
  'SF-ORD-ALT|SF-ALT-1': 10, 'SF-ORD-ALT|SF-ALT-2': 10,
};
const orderedOf = async (sql: Sq, order: string, sku: string): Promise<number> => {
  const k = ucs(order) + '|' + ucs(sku);
  if (k in CAPS) return CAPS[k];
  let n = 0;
  for (const r of await readList(sql, 'pt_orderBook')) if (onLine(r, order, sku)) { const q = parseInt(r.qty, 10) || 0, p = parseInt(r.pcs, 10) || 0; n += r.src === 'SHP' && p > 0 ? p : q; }
  return n;
};

const MASTERS: Record<string, any> = {
  'SF-BS-K-RED': { articleType: 'Bedsheet', subtype: 'Flat', color: 'Red', size: 'K' },
  'SF-BS-K-BLUE': { articleType: 'Bedsheet', subtype: 'Flat', color: 'Blue', size: 'K' },
  'SF-ZIP-1': { articleType: 'Cushion', subtype: 'Zip cover', color: 'Red', size: 'M', isZip: true },
  'SF-CUT-1': { articleType: 'Tablecloth', subtype: 'Square', color: 'Blue', size: '60x60', fabric: 'Own Cloth', cuttingRequired: true },
};

const jobWorkPage = {
  /** the master row of a SKU (cutSkuOf) */
  skuOf: async (_sql: Sq, sku: string) => MASTERS[ucs(sku)] || null,
  /** bdGuard: the ordered cap (this entry, when it is an edit, does not count against itself) */
  orderCapErr: async (sql: Sq, orderNo: string, sku: string, issued: number, rowId: string) => {
    const ordered = await orderedOf(sql, orderNo, sku);
    if (!ordered) return `Order ${orderNo} has no line for SKU ${ucs(sku)}.`;
    const already = sum(await readList(sql, 'pt_baseData'), 'issuePieces', orderNo, sku, rowId);
    return already + issued > ordered ? `Order ${orderNo} · ${ucs(sku)}: ordered ${ordered} pcs, already issued ${already} pcs — at most ${Math.max(0, ordered - already)} more allowed. Entry blocked.` : '';
  },
  /** zipper stock gate: a zip item needs its zipper count, and posts the ledger line */
  materials: async (_sql: Sq, entry: any, m: any) => {
    if (m && m.isZip) {
      const n = Number(entry.zipsIssued) || 0;
      if (n <= 0) return { error: 'This item has a zipper: type how many zippers go with it (Zippers issued).', writes: [] };
      return { writes: [{ p: 'pt_accLedger/acc_auto_' + entry.id, v: { _id: 'acc_auto_' + entry.id, txnType: 'OUT', itemCode: '30', qty: n, issuedTo: entry.empName } }], note: `${n} zipper(s) posted` };
    }
    return { writes: [] };
  },
  /** cutGuard: room on the order line for more cut pieces */
  cutGuard: async (sql: Sq, orderNo: string, sku: string, pieces: number, exclId: string) => {
    const ordered = await orderedOf(sql, orderNo, sku);
    if (!ordered) return `Order ${orderNo} has no line for SKU ${ucs(sku)}.`;
    const cut = sum(await readList(sql, 'pt_cuttingData'), 'pieces', orderNo, sku, exclId);
    return cut + pieces > ordered ? `Order ${orderNo} · ${ucs(sku)}: ordered ${ordered} pcs, already cut ${cut} pcs — at most ${Math.max(0, ordered - cut)} more allowed. Entry blocked.` : '';
  },
  /** the same, for the Shopify bulk cut (an "extra" passes) */
  cutGuardExtra: async (sql: Sq, orderNo: string, sku: string, pieces: number, extra: boolean) => {
    const ordered = await orderedOf(sql, orderNo, sku);
    if (!ordered) return `Order ${orderNo} has no line for SKU ${ucs(sku)}.`;
    const cut = sum(await readList(sql, 'pt_cuttingData'), 'pieces', orderNo, sku);
    return !extra && cut + pieces > ordered ? `Order ${orderNo} · ${ucs(sku)}: ordered ${ordered} pcs, already cut ${cut} pcs — at most ${Math.max(0, ordered - cut)} more allowed. Entry blocked.` : '';
  },
  /** cutBelowIssued: the cut on a line never goes below what karigars were already given */
  belowIssued: async (sql: Sq, orderNo: string, sku: string, exclId: string, pcs: number) => {
    const issued = sum(await readList(sql, 'pt_baseData'), 'issuePieces', orderNo, sku);
    const others = sum(await readList(sql, 'pt_cuttingData'), 'pieces', orderNo, sku, exclId);
    return issued > 0 && others + pcs < issued ? `${issued} piece(s) of ${orderNo} · ${ucs(sku)} are already given to karigars — the cut cannot go below that.` : '';
  },
  /** bdGuard for a Shopify issue: ordered cap and enough cut pieces */
  issueGuard: async (sql: Sq, orderNo: string, sku: string, pieces: number, extra: boolean) => {
    const ordered = await orderedOf(sql, orderNo, sku);
    if (!ordered) return `Order ${orderNo} has no line for SKU ${ucs(sku)}.`;
    const issued = sum(await readList(sql, 'pt_baseData'), 'issuePieces', orderNo, sku), cut = sum(await readList(sql, 'pt_cuttingData'), 'pieces', orderNo, sku);
    if (!extra && issued + pieces > ordered) return `Order ${orderNo} · ${ucs(sku)}: ordered ${ordered} pcs, already issued ${issued} pcs — at most ${Math.max(0, ordered - issued)} more allowed. Entry blocked.`;
    return cut - issued < pieces ? `Only ${Math.max(0, cut - issued)} cut piece(s) of ${orderNo} · ${ucs(sku)} are available to issue — cut them first.` : '';
  },
  qcDirect: async () => false,
  /** spBulkState: the figures of one Shopify line */
  lineState: async (sql: Sq, orderNo: string, sku: string) => {
    const issued = sum(await readList(sql, 'pt_baseData'), 'issuePieces', orderNo, sku);
    return { ordered: await orderedOf(sql, orderNo, sku), cut: sum(await readList(sql, 'pt_cuttingData'), 'pieces', orderNo, sku), scrap: 0, used: issued, cutUsed: issued,
      pressed: sum(await readList(sql, 'pt_qcChecks'), 'ok', orderNo, sku), received: sum(await readList(sql, 'pt_baseData'), 'receivedPieces', orderNo, sku) };
  },
  printerSku: async () => false,
  /** the employee as the list spells them, or null when not on the type's list */
  employeeOf: async (sql: Sq, type: string, name: string) => {
    const e = (await readList(sql, 'pt_empList')).find((r: any) => Array.isArray(r) && String(r[0]).trim() === String(type).trim() && String(r[1]).trim().toLowerCase() === String(name).trim().toLowerCase());
    return e ? String(e[1]).trim() : null;
  },
  /** the SKU's unfinished order, where still-wrong pieces are scrapped */
  scrapOrderOf: async (_sql: Sq, sku: string) => (Object.keys(CAPS).find(k => k.endsWith('|' + ucs(sku))) || '').split('|')[0],
  /** the order line as the Order Console has it */
  orderLine: async (orderNo: string, sku: string) => {
    const base = { made: 0, pressed: 0, fromStock: 0, open: true };
    const LINES: Record<string, any> = {
      'SF-SO-100|SF-FG-1': { qty: 5, ...base },
      'SHP-SF-8123|SF-FG-1': { qty: 4, ...base, shopOrderNo: '8123' },
    };
    const l = LINES[ucs(orderNo) + '|' + ucs(sku)];
    return l ? { orderNo: ucs(orderNo), sku: ucs(sku), ...l } : null;
  },
};

const rcv = (at: string, qty: number) => ({ a: { at, qty } });
const jwRow = (id: string, o: Record<string, unknown>) => ({ id, empType: 'Company Contractor', empName: 'Asha', sku: 'SF-BS-K-RED', articleType: 'Bedsheet', articleSubtype: 'Flat', color: 'Red', size: 'K',
  issuePieces: 10, receivedPieces: 0, rejectionPieces: 0, pendingPieces: 10, issueDate: '01/12/2026, 10:15', receivingDate: '', frozen: false, orderNo: '', ...o });

export const shopfloorGroup: Group = {
  people: [
    { email: 'jw@lab.test', label: 'Job Work person (Job Work screen)', perms: { replTabs: ['pbase'] } },
    { email: 'jwboss@lab.test', label: 'Job Work boss (Job Work screen + can edit production entries)', perms: { replTabs: ['pbase'], prodEdit: true } },
    { email: 'pedit@lab.test', label: 'Production editor (can edit production entries)', perms: { prodEdit: true } },
    { email: 'cut@lab.test', label: 'Cutting person (Cutting Data screen)', perms: { replTabs: ['pcut'] } },
    { email: 'cutboss@lab.test', label: 'Cutting boss (Cutting Data screen + can edit production entries)', perms: { replTabs: ['pcut'], prodEdit: true } },
    { email: 'qc@lab.test', label: 'QC person (QC screen)', perms: { replTabs: ['qc'] } },
    { email: 'qcalt@lab.test', label: 'QC alteration person (QC issue-for-alteration screen)', perms: { replTabs: ['qcalt'] } },
    { email: 'shopteam@lab.test', label: 'Shopify team (Shopify screen)', perms: { replTabs: ['shopify'] } },
    { email: 'shopassign@lab.test', label: 'Printer assigner (can assign printers on Shopify orders)', perms: { shopAssign: true } },
    { email: 'ord@lab.test', label: 'Order Console person (Order Console screen)', perms: { replTabs: ['ord'] } },
    { email: 'fgboard@lab.test', label: 'SHP board person (can edit production + Finished Goods screen)', perms: { prodEdit: true, replTabs: ['fgi'] } },
  ],
  seed: {
    /* employees: [type, name, department, phone]. The same list the People buttons use (Asha Stitching, Ravi Cutting), with the type in front */
    pt_empList: [['Company Contractor', 'Asha', 'Stitching', ''], ['External Contractor', 'Ravi', 'Cutting', ''], ['Company Contractor', 'Ramesh', 'Stitching', ''], ['Karigar', 'Pradeep', 'Stitching', '']],
    pt_pressFreezes: { '2026-11': true },
    'pt_cuttingFreezes/2026-11': true,
    /* ---- Job Work ---- */
    'pt_baseData/bd_sf1': jwRow('bd_sf1', { orderNo: 'SF-ORD1' }),                                     // receive / edit
    'pt_baseData/bd_sf2': jwRow('bd_sf2', { orderNo: 'SF-ORD2' }),                                     // delete (with its zipper line)
    'pt_accLedger/acc_auto_bd_sf2': { _id: 'acc_auto_bd_sf2', txnType: 'OUT', itemCode: '30', qty: 5, issuedTo: 'Asha' },
    'pt_baseData/bd_sf3': jwRow('bd_sf3', { orderNo: 'SF-ORD3', receivedPieces: 3, pendingPieces: 7 }),   // QC has taken 3: cannot be deleted
    'pt_qcChecks/sf_qc_jw3': { id: 'sf_qc_jw3', baseId: 'bd_sf3', sku: 'SF-BS-K-RED', checked: 3, ok: 3, date: '02/12/2026, 10:00' },
    'pt_baseData/bd_sf4': jwRow('bd_sf4', { empName: 'Ramesh', receivedPieces: 4, pendingPieces: 6 }),   // correction: ask
    'pt_baseData/bd_sf5': jwRow('bd_sf5', { empName: 'Ramesh', receivedPieces: 4, pendingPieces: 6 }),   // correction: approve
    'pt_jwCorrReqs/jwc_sf1': { id: 'jwc_sf1', rowId: 'bd_sf5', sku: 'SF-BS-K-RED', empName: 'Ramesh', orderNo: '', snapshot: jwRow('bd_sf5', { empName: 'Ramesh', receivedPieces: 4, pendingPieces: 6 }),
      change: { receivedPieces: '6' }, why: 'counted wrong', by: 'jw@lab.test', at: '2026-12-02T05:00:00.000Z', status: 'pending' },
    /* ---- QC pass: 10 pieces came back and wait for QC ---- */
    'pt_baseData/bd_sf_qc': jwRow('bd_sf_qc', { sku: 'SF-QC-1', orderNo: 'SF-ORD-QC', empName: 'Ramesh', articleType: 'Cushion', color: 'Red', size: 'S', receivedPieces: 10, pendingPieces: 0, frozen: true,
      receipts: rcv('01/12/2026, 10:00', 10) }),
    /* ---- Cutting ---- */
    'pt_cuttingData/cut_sf1': { id: 'cut_sf1', sku: 'SF-CUT-1', orderNo: 'SF-ORD-C1', pieces: 10, fabricWidth: 'Own Cloth', cutDate: '05/12/2026, 09:15', addedBy: 'a@lab.test' },
    'pt_cuttingData/cut_sf2': { id: 'cut_sf2', sku: 'SF-CUT-1', orderNo: 'SF-ORD-C2', pieces: 8, fabricWidth: 'Own Cloth', cutDate: '05/12/2026, 09:20', addedBy: 'a@lab.test' },
    'pt_baseData/bd_sf_c1': jwRow('bd_sf_c1', { sku: 'SF-CUT-1', orderNo: 'SF-ORD-C1', issuePieces: 5, pendingPieces: 5 }),     // 5 already given to karigars on cut_sf1's line
    /* ---- Press ---- */
    'pt_orderBook/sf_ob_p1': { id: 'sf_ob_p1', orderNo: 'SF-ORD-P1', sku: 'SF-PR-1', qty: 50 },
    'pt_pressInventory/sf_p1': { id: 'sf_p1', sku: 'SF-PR-1', orderNo: 'SF-ORD-P1', pieces: 10, remarks: 'old', entryDate: '05/12/2026, 14:30', addedBy: 'a@lab.test' },
    'pt_pressInventory/sf_p2': { id: 'sf_p2', sku: 'SF-PR-1', orderNo: 'SF-ORD-P1', pieces: 20, entryDate: '06/12/2026, 10:00' },
    'pt_pressInventory/sf_p4': { id: 'sf_p4', sku: 'SF-PR-1', orderNo: '', pieces: 7, entryDate: '03/11/2026, 09:00' },            // in a frozen month
    /* ---- QC alteration: SF-ALT-1 has 4 pieces flagged, none issued; SF-ALT-2 has 4 flagged and 3 issued ---- */
    'pt_qcChecks/sf_qca1': { id: 'sf_qca1', sku: 'SF-ALT-1', checked: 10, ok: 5, forAlteration: 4, rejected: 1, rejWhy: 'Stain', checkedBy: 'Anil', brand: 'Ridhi', articleType: 'Cushion', subtype: 'Sq', color: 'Red', size: 'S', date: '01/12/2026, 10:20', orderNo: 'SF-ORD-ALT' },
    'pt_baseData/bd_sf_alt1': jwRow('bd_sf_alt1', { sku: 'SF-ALT-1', orderNo: 'SF-ORD-ALT', receivedPieces: 20, pendingPieces: 0, frozen: true }),
    'pt_qcChecks/sf_qca2': { id: 'sf_qca2', sku: 'SF-ALT-2', checked: 10, ok: 5, forAlteration: 4, rejected: 1, rejWhy: 'Stain', checkedBy: 'Anil', brand: 'Ridhi', articleType: 'Cushion', subtype: 'Sq', color: 'Red', size: 'S', date: '01/12/2026, 10:20', orderNo: 'SF-ORD-ALT' },
    'pt_baseData/bd_sf_alt2': jwRow('bd_sf_alt2', { sku: 'SF-ALT-2', orderNo: 'SF-ORD-ALT', receivedPieces: 20, pendingPieces: 0, frozen: true }),
    'pt_qcIssuance/sf_qci1': { id: 'sf_qci1', sku: 'SF-ALT-2', employee: 'Pradeep', employmentType: 'Karigar', pieces: 3, articleType: 'Cushion', subtype: 'Sq', color: 'Red', size: 'S', brand: 'Ridhi', date: '05/12/2026, 09:15', addedBy: 'a@lab.test' },
    /* ---- Shopify production (a quilt line, a pillow line, a printed line, two finished lines) ---- */
    'pt_orderBook/sf_sp1': { id: 'sf_sp1', orderNo: 'SHP-SF-1001', sku: 'SF-SQ-1', qty: 10, src: 'SHP', articleType: 'Quilt', shopOrderNo: '1001' },
    'pt_orderBook/sf_sp2': { id: 'sf_sp2', orderNo: 'SHP-SF-1001', sku: 'SF-SP-2', qty: 4, src: 'SHP', articleType: 'Pillow cover', shopOrderNo: '1001' },
    'pt_orderBook/sf_sp3': { id: 'sf_sp3', orderNo: 'SHP-SF-1002', sku: 'SF-HQ-1', qty: 6, src: 'SHP', articleType: 'Pillow cover', shopOrderNo: '1002' },
    'pt_orderBook/sf_sp4': { id: 'sf_sp4', orderNo: 'SHP-SF-1002', sku: 'SF-HQ-2', qty: 10, src: 'SHP', articleType: 'Pillow cover', shopOrderNo: '1002' },
    'pt_masters/vendor/sf_v1': { code: 'SFV1', desc: 'Lab Print House', category: 'Printing', active: true },
    'pt_masters/vendor/sf_v2': { code: 'SFV2', desc: 'Lab Embro Works', category: 'Embroidery', active: true },
    'pt_vendorByEmail/vendor@lab,test': { code: 'SFV1', name: 'Lab Print House' },
    'pt_shopProd/SHP-SF-1001__SF-SP-2': { orderNo: 'SHP-SF-1001', sku: 'SF-SP-2', printer: 'SFV1', assignedAt: '2026-12-02T05:00:00.000Z', assignedBy: 'a@lab.test' },
    'pt_baseData/bd_sf_h1': jwRow('bd_sf_h1', { sku: 'SF-HQ-1', orderNo: 'SHP-SF-1002', receivedPieces: 6, issuePieces: 6, pendingPieces: 0, frozen: true }),
    'pt_baseData/bd_sf_h2': jwRow('bd_sf_h2', { sku: 'SF-HQ-2', orderNo: 'SHP-SF-1002', receivedPieces: 6, issuePieces: 6, pendingPieces: 0, frozen: true }),
    'pt_qcChecks/sf_qch1': { id: 'sf_qch1', orderNo: 'SHP-SF-1002', sku: 'SF-HQ-1', ok: 6, checked: 6, baseId: 'bd_sf_h1' },
    'pt_qcChecks/sf_qch2': { id: 'sf_qch2', orderNo: 'SHP-SF-1002', sku: 'SF-HQ-2', ok: 6, checked: 6, baseId: 'bd_sf_h2' },
    /* ---- Shopify bulk: three open lines of SF-BK-1; 2002 and 2003 are fully cut, 2002 has 3 out with Ramesh ---- */
    'pt_orderBook/sf_sb1': { id: 'sf_sb1', orderNo: 'SHP-SF-2001', sku: 'SF-BK-1', qty: 10, src: 'SHP', orderDate: '2026-12-01', articleType: 'Quilt', shopOrderNo: '2001' },
    'pt_orderBook/sf_sb2': { id: 'sf_sb2', orderNo: 'SHP-SF-2002', sku: 'SF-BK-1', qty: 5, src: 'SHP', orderDate: '2026-12-02', articleType: 'Quilt', shopOrderNo: '2002' },
    'pt_orderBook/sf_sb3': { id: 'sf_sb3', orderNo: 'SHP-SF-2003', sku: 'SF-BK-1', qty: 5, src: 'SHP', orderDate: '2026-12-03', articleType: 'Quilt', shopOrderNo: '2003' },
    'pt_cuttingData/sf_cut_sb2': { id: 'sf_cut_sb2', sku: 'SF-BK-1', orderNo: 'SHP-SF-2002', pieces: 5, cutDate: '05/12/2026, 09:00' },
    'pt_cuttingData/sf_cut_sb3': { id: 'sf_cut_sb3', sku: 'SF-BK-1', orderNo: 'SHP-SF-2003', pieces: 5, cutDate: '05/12/2026, 09:00' },
    'pt_baseData/bd_sf_sb2': jwRow('bd_sf_sb2', { sku: 'SF-BK-1', orderNo: 'SHP-SF-2002', empName: 'Ramesh', issuePieces: 3, pendingPieces: 3, src: 'SHP' }),
    /* ---- complete from stock: 10 of SF-FG-1 on the India Store shelf; sales order SF-SO-100 wants 5 ---- */
    'pt_masterDB/sf_fg1': { sku: 'SF-FG-1' },
    'pt_fgiLedger/sf_o1': { _id: 'sf_o1', txnType: 'OPENING', sku: 'SF-FG-1', qty: 10 },
    'pt_orderBook/sf_ob_so100': { id: 'sf_ob_so100', orderNo: 'SF-SO-100', sku: 'SF-FG-1', qty: 5 },
  },
  deps: { jobWorkPage, fgEntry: { shareRefusal: async () => '' } },
  presets: [
    /* ======================= Job Work: issue ======================= */
    { g: 'Job Work', t: 'Issue pieces to a karigar', a: 'issue-job-work', who: 'jw@lab.test', d: 'Issue 5 pieces of SF-BS-K-RED on order SF-ORD1 to Asha. 10 are already out on this order of 20, so it fits. Should save one open Job Work entry.',
      b: { requestId: '{rid}', empType: 'Company Contractor', empName: 'asha', sku: 'sf-bs-k-red', orderNo: 'SF-ORD1', pieces: 5, remarks: 'first lot' } },
    { g: 'Job Work', t: 'Issue more than the order allows', a: 'issue-job-work', who: 'jw@lab.test', d: 'The order is for 20 and 10 are out already: 15 more must be refused with the room left (10).',
      b: { requestId: '{rid}', empType: 'Company Contractor', empName: 'Asha', sku: 'SF-BS-K-RED', orderNo: 'SF-ORD1', pieces: 15 } },
    { g: 'Job Work', t: 'Issue to someone not on the list', a: 'issue-job-work', who: 'jw@lab.test', d: 'Nobody is not on the Company Contractor list. Must be refused.',
      b: { requestId: '{rid}', empType: 'Company Contractor', empName: 'Nobody', sku: 'SF-BS-K-RED', orderNo: 'SF-ORD1', pieces: 2 } },
    { g: 'Job Work', t: 'Issue a zipper item with no zipper count', a: 'issue-job-work', who: 'jw@lab.test', d: 'SF-ZIP-1 spends zippers from stock, so the count must be typed. Must be refused, nothing saved.',
      b: { requestId: '{rid}', empType: 'Company Contractor', empName: 'Asha', sku: 'SF-ZIP-1', orderNo: 'SF-ORD1', pieces: 3 } },
    { g: 'Job Work', t: 'Issue — account without the Job Work screen', a: 'issue-job-work', who: 'nobody@lab.test', d: 'A signed-in person with no rights record may not issue. Must be refused.',
      b: { requestId: '{rid}', empType: 'Company Contractor', empName: 'Asha', sku: 'SF-BS-K-RED', orderNo: 'SF-ORD1', pieces: 2 } },
    /* ======================= Job Work: custom order ======================= */
    { g: 'Job Work', t: 'Issue a custom-order item (new code)', a: 'issue-custom-job-work', who: 'jw@lab.test', d: 'A one-off green tablecloth for an Etsy order, 5 pieces to Ramesh. A new SKU code TC-CUST-… is made and listed on the Custom SKUs list together with the issue.',
      b: { requestId: '{rid}', empType: 'Company Contractor', empName: 'ramesh', custOrder: 'ETSY 1234', articleType: 'tablecloth', subtype: 'round', color: 'Green', size: '40x40 cm', pieces: 5 } },
    { g: 'Job Work', t: 'Custom issue — a very large count', a: 'issue-custom-job-work', who: 'jw@lab.test', d: '2,000 pieces is more than 1,500 for one custom order, so it asks first (send "bigOk" if right). Must be refused.',
      b: { requestId: '{rid}', empType: 'Company Contractor', empName: 'Ramesh', custOrder: 'ETSY 1234', articleType: 'Tablecloth', subtype: 'Round', color: 'Green', size: '40x40 cm', pieces: 2000 } },
    { g: 'Job Work', t: 'Custom issue — date too far back', a: 'issue-custom-job-work', who: 'jw@lab.test', d: 'An issue dated 2026-01-01 is more than 60 days back: only an admin may enter it. Must be refused.',
      b: { requestId: '{rid}', empType: 'Company Contractor', empName: 'Ramesh', custOrder: 'ETSY 1234', articleType: 'Tablecloth', subtype: 'Round', color: 'Green', size: '40x40 cm', pieces: 5, date: '2026-01-01' } },
    /* ======================= Job Work: receive ======================= */
    { g: 'Job Work', t: 'Receive pieces back', a: 'receive-job-work', who: 'jw@lab.test', d: 'Asha brings back 4 of the 10 pieces on entry bd_sf1. Should add a dated receipt; 6 stay pending.',
      b: { requestId: '{rid}', id: 'bd_sf1', op: 'receive', pieces: 4 } },
    { g: 'Job Work', t: 'Reject pieces with a reason', a: 'receive-job-work', who: 'jw@lab.test', d: '2 pieces came back spoilt (Stain). Should set rejected to 2 and keep who and why.',
      b: { requestId: '{rid}', id: 'bd_sf1', op: 'reject', pieces: 2, rejWhy: 'Stain' } },
    { g: 'Job Work', t: 'Receive more than was issued', a: 'receive-job-work', who: 'jw@lab.test', d: 'Only 10 were issued. Receiving 11 must be refused.',
      b: { requestId: '{rid}', id: 'bd_sf1', op: 'receive', pieces: 11 } },
    { g: 'Job Work', t: 'Reject with no reason', a: 'receive-job-work', who: 'jw@lab.test', d: 'New rejected pieces always need a reason. Must be refused.',
      b: { requestId: '{rid}', id: 'bd_sf1', op: 'reject', pieces: 2 } },
    /* ======================= Job Work: edit ======================= */
    { g: 'Job Work', t: 'Edit an entry (received and remarks)', a: 'edit-job-work', who: 'jwboss@lab.test', d: 'Correct received to 5 and add a remark on bd_sf1. Should save, count 5 as a receipt, and stamp who edited.',
      b: { requestId: '{rid}', id: 'bd_sf1', change: { receivedPieces: 5, remarks: 'counted again' } } },
    { g: 'Job Work', t: 'Edit — change the issue date (admin only)', a: 'edit-job-work', who: 'jwboss@lab.test', d: 'The SKU and the dates may be changed by an admin only. Must be refused for this person.',
      b: { requestId: '{rid}', id: 'bd_sf1', change: { issueDate: '2026-12-01' } } },
    { g: 'Job Work', t: 'Edit — raise issued above the order', a: 'edit-job-work', who: 'admin@lab.test', d: 'Raising issued to 40 on an order of 20 must be refused with the order cap.',
      b: { requestId: '{rid}', id: 'bd_sf1', change: { issuePieces: 40 } } },
    { g: 'Job Work', t: 'Edit — no "can edit production" right', a: 'edit-job-work', who: 'jw@lab.test', d: 'The Job Work person may add entries but not change them. Must be refused.',
      b: { requestId: '{rid}', id: 'bd_sf1', change: { remarks: 'x' } } },
    /* ======================= Job Work: delete ======================= */
    { g: 'Job Work', t: 'Delete an entry', a: 'delete-job-work', who: 'admin@lab.test', d: 'Admin deletes bd_sf2. A recycle-bin copy is kept and the zipper line it posted goes with it.',
      b: { requestId: '{rid}', id: 'bd_sf2' } },
    { g: 'Job Work', t: 'Delete — QC has taken pieces', a: 'delete-job-work', who: 'admin@lab.test', d: 'QC already took 3 pieces of bd_sf3, so it cannot be deleted. Must be refused.',
      b: { requestId: '{rid}', id: 'bd_sf3' } },
    { g: 'Job Work', t: 'Delete — not an admin', a: 'delete-job-work', who: 'jwboss@lab.test', d: 'Deleting is an admin\'s only, even with "can edit production". Must be refused.',
      b: { requestId: '{rid}', id: 'bd_sf2' } },
    /* ======================= Job Work: correction requests ======================= */
    { g: 'Job Work', t: 'Ask for a correction', a: 'job-work-correction', who: 'jw@lab.test', d: 'Ask to change received on bd_sf4 from 4 to 6, with a reason. Should save one pending request for someone else to approve.',
      b: { requestId: '{rid}', op: 'ask', rowId: 'bd_sf4', why: 'counted wrong', change: { receivedPieces: 6 } } },
    { g: 'Job Work', t: 'Ask for a correction that changes nothing', a: 'job-work-correction', who: 'jw@lab.test', d: 'Received is already 4. Asking for 4 must be refused ("Nothing is different").',
      b: { requestId: '{rid}', op: 'ask', rowId: 'bd_sf4', why: 'check', change: { receivedPieces: 4 } } },
    { g: 'Job Work', t: 'Approve a correction request', a: 'job-work-correction', who: 'jwboss@lab.test', d: 'Approve the waiting request jwc_sf1 (made by the Job Work person). Entry bd_sf5 goes to received 6 and the request is marked approved.',
      b: { requestId: '{rid}', op: 'approve', id: 'jwc_sf1' } },
    { g: 'Job Work', t: 'Approve — no "can edit production" right', a: 'job-work-correction', who: 'jw@lab.test', d: 'Answering a request needs the edit right. Must be refused.',
      b: { requestId: '{rid}', op: 'approve', id: 'jwc_sf1' } },
    /* ======================= QC ======================= */
    { g: 'QC', t: 'Save a QC check', a: 'qc-pass', who: 'qc@lab.test', d: '10 pieces of SF-QC-1 wait for QC: 8 passed, 1 for alteration, 1 rejected (Stain). Should save one QC check.',
      b: { requestId: '{rid}', baseId: 'bd_sf_qc', passed: 8, forAlteration: 1, rejected: 1, rejWhy: 'Stain' } },
    { g: 'QC', t: 'QC check — more than is waiting', a: 'qc-pass', who: 'qc@lab.test', d: 'Only 10 pieces are waiting. Passing 20 must be refused.',
      b: { requestId: '{rid}', baseId: 'bd_sf_qc', passed: 20 } },
    { g: 'QC', t: 'QC check — rejected with no reason', a: 'qc-pass', who: 'qc@lab.test', d: 'Rejected pieces need a reason. Must be refused.',
      b: { requestId: '{rid}', baseId: 'bd_sf_qc', passed: 5, rejected: 2 } },
    { g: 'QC', t: 'QC check — account without the QC screen', a: 'qc-pass', who: 'jw@lab.test', d: 'The Job Work person has no QC right. Must be refused.',
      b: { requestId: '{rid}', baseId: 'bd_sf_qc', passed: 5 } },
    /* ======================= QC alteration ======================= */
    { g: 'QC', t: 'Issue pieces for alteration', a: 'qc-alteration', who: 'qcalt@lab.test', d: 'QC flagged 4 pieces of SF-ALT-1. Issue 3 of them to Pradeep. Should save one alteration issue (1 left).',
      b: { requestId: '{rid}', op: 'issue', sku: 'sf-alt-1', employmentType: 'Karigar', employee: 'Pradeep', pieces: 3 } },
    { g: 'QC', t: 'Issue more for alteration than flagged', a: 'qc-alteration', who: 'qcalt@lab.test', d: 'Only 4 were flagged. Issuing 5 must be refused.',
      b: { requestId: '{rid}', op: 'issue', sku: 'SF-ALT-1', employmentType: 'Karigar', employee: 'Pradeep', pieces: 5 } },
    { g: 'QC', t: 'Receive pieces back from alteration', a: 'qc-alteration', who: 'pedit@lab.test', d: 'Pradeep brings back 2 of the 3 pieces: 1 mended, 1 still wrong (Stitching fault). The return is saved and the still-wrong piece is scrapped on the order, together.',
      b: { requestId: '{rid}', op: 'receive', issuanceId: 'sf_qci1', receivedBy: 'Anil', received: 2, reworkedOk: 1, stillRejected: 1, rejWhy: 'Stitching fault' } },
    { g: 'QC', t: 'Receive back more than is out', a: 'qc-alteration', who: 'pedit@lab.test', d: 'Only 3 are out. Receiving 4 must be refused.',
      b: { requestId: '{rid}', op: 'receive', issuanceId: 'sf_qci1', receivedBy: 'Anil', received: 4, reworkedOk: 4, stillRejected: 0 } },
    { g: 'QC', t: 'Delete an alteration issue — not an admin', a: 'qc-alteration', who: 'pedit@lab.test', d: 'Only an admin can delete a QC entry. Must be refused. (Try it as Admin: it is deleted.)',
      b: { requestId: '{rid}', op: 'delete', target: 'issue', id: 'sf_qci1' } },
    /* ======================= Cutting and Press ======================= */
    { g: 'Cutting and Press', t: 'Add a cutting entry', a: 'cutting', who: 'cut@lab.test', d: '20 pieces of SF-CUT-1 cut today for order SF-ORD-C3 (100 ordered). Should save one cutting entry.',
      b: { requestId: '{rid}', op: 'add', sku: 'sf-cut-1', orderNo: 'SF-ORD-C3', pieces: 20, fabric: 'Own Cloth', cutDate: '{today}', fabricUsed: 30, fabricWaste: 2, remarks: 'morning lot' } },
    { g: 'Cutting and Press', t: 'Cutting — more than the order needs', a: 'cutting', who: 'cut@lab.test', d: 'Only 100 are ordered. Cutting 500 must be refused with the room left.',
      b: { requestId: '{rid}', op: 'add', sku: 'SF-CUT-1', orderNo: 'SF-ORD-C3', pieces: 500, fabric: 'Own Cloth', cutDate: '{today}' } },
    { g: 'Cutting and Press', t: 'Cutting — frozen month', a: 'cutting', who: 'admin@lab.test', d: 'November 2026 is frozen. A cutting entry dated 2026-11-20 must be refused, even for an admin.',
      b: { requestId: '{rid}', op: 'add', sku: 'SF-CUT-1', orderNo: 'SF-ORD-C3', pieces: 5, fabric: 'Own Cloth', cutDate: '2026-11-20' } },
    { g: 'Cutting and Press', t: 'Edit a cutting entry', a: 'cutting', who: 'cutboss@lab.test', d: 'Change cut_sf1 from 10 to 12 pieces. 5 were given to karigars, so it stays above that. Should save.',
      b: { requestId: '{rid}', op: 'edit', id: 'cut_sf1', pieces: 12, fabric: 'Own Cloth' } },
    { g: 'Cutting and Press', t: 'Edit cutting below what was issued', a: 'cutting', who: 'cutboss@lab.test', d: '5 pieces were already given to karigars on this line. Cutting 3 must be refused.',
      b: { requestId: '{rid}', op: 'edit', id: 'cut_sf1', pieces: 3, fabric: 'Own Cloth' } },
    { g: 'Cutting and Press', t: 'Delete a cutting entry', a: 'cutting', who: 'admin@lab.test', d: 'Admin deletes cut_sf2 (nothing was issued on that line). Should remove it.',
      b: { requestId: '{rid}', op: 'delete', id: 'cut_sf2' } },
    { g: 'Cutting and Press', t: 'Delete a cutting entry — not an admin', a: 'cutting', who: 'cutboss@lab.test', d: 'Deleting is an admin\'s only. Must be refused.',
      b: { requestId: '{rid}', op: 'delete', id: 'cut_sf2' } },
    { g: 'Cutting and Press', t: 'Edit a press entry', a: 'press-edit', who: 'pedit@lab.test', d: 'Press entry sf_p1 goes from 10 to 15 pieces (50 ordered, 20 already pressed elsewhere), with a remark. Should save.',
      b: { requestId: '{rid}', op: 'edit', id: 'sf_p1', values: { pieces: 15, remarks: 'recounted' } } },
    { g: 'Cutting and Press', t: 'Press edit — more than the order', a: 'press-edit', who: 'pedit@lab.test', d: '50 ordered and 20 pressed elsewhere: 31 is one too many. Must be refused with "at most 30 more".',
      b: { requestId: '{rid}', op: 'edit', id: 'sf_p1', values: { pieces: 31 } } },
    { g: 'Cutting and Press', t: 'Press edit — frozen month', a: 'press-edit', who: 'pedit@lab.test', d: 'Entry sf_p4 is dated November, which is frozen. Must be refused.',
      b: { requestId: '{rid}', op: 'edit', id: 'sf_p4', values: { pieces: 8 } } },
    { g: 'Cutting and Press', t: 'Delete a press entry', a: 'press-edit', who: 'admin@lab.test', d: 'Admin deletes press entry sf_p2.',
      b: { requestId: '{rid}', op: 'delete', id: 'sf_p2' } },
    { g: 'Cutting and Press', t: 'Delete a press entry — not an admin', a: 'press-edit', who: 'pedit@lab.test', d: 'Deleting a press entry is for an admin only. Must be refused.',
      b: { requestId: '{rid}', op: 'delete', id: 'sf_p2' } },
    /* ======================= Shopify production ======================= */
    { g: 'Shopify production', t: 'Save a quilt line\'s progress', a: 'shopify-production', who: 'pedit@lab.test', d: 'Quilt line SHP-SF-1001 / SF-SQ-1 (10 ordered): cut 5, issued 5, received 5, pressed 3. Should save the line\'s counters.',
      b: { requestId: '{rid}', op: 'progress', orderNo: 'SHP-SF-1001', sku: 'SF-SQ-1', cut: 5, issued: 5, received: 5, pressed: 3, remarks: 'ok' } },
    { g: 'Shopify production', t: 'Progress — pressed more than received', a: 'shopify-production', who: 'pedit@lab.test', d: 'Pressed 6 with only 5 received. Must be refused.',
      b: { requestId: '{rid}', op: 'progress', orderNo: 'SHP-SF-1001', sku: 'SF-SQ-1', cut: 5, issued: 5, received: 5, pressed: 6 } },
    { g: 'Shopify production', t: 'Give a line to a printer', a: 'shopify-production', who: 'shopassign@lab.test', d: 'Give quilt line SF-SQ-1 to printer SFV1 (Lab Print House). Saves the line and the printer\'s own standing order.',
      b: { requestId: '{rid}', op: 'assign', printer: 'SFV1', lines: [{ orderNo: 'SHP-SF-1001', sku: 'SF-SQ-1' }] } },
    { g: 'Shopify production', t: 'Give a line to a non-printer', a: 'shopify-production', who: 'shopassign@lab.test', d: 'SFV2 is an embroidery firm, not a printer. Must be refused.',
      b: { requestId: '{rid}', op: 'assign', printer: 'SFV2', lines: [{ orderNo: 'SHP-SF-1001', sku: 'SF-SQ-1' }] } },
    { g: 'Shopify production', t: 'Printer records what was printed', a: 'shopify-production', who: 'vendor@lab.test', d: 'The printer (Vendor login) records 4 printed on line SF-SP-2, which was given to them. Should save. Try as Admin or a stranger to see the rule.',
      b: { requestId: '{rid}', op: 'printed', orderNo: 'SHP-SF-1001', sku: 'SF-SP-2', printed: 4 } },
    { g: 'Shopify production', t: 'Hand a finished line to shipping', a: 'shopify-production', who: 'pedit@lab.test', d: 'SF-HQ-1: 6 ordered, 6 came back and 6 passed QC. Should mark it handed over.',
      b: { requestId: '{rid}', op: 'handover', orderNo: 'SHP-SF-1002', sku: 'SF-HQ-1' } },
    { g: 'Shopify production', t: 'Hand over a line that is only part done', a: 'shopify-production', who: 'pedit@lab.test', d: 'SF-HQ-2: only 6 of 10 are done. Closing short is an admin\'s, with a reason. Must be refused for this person.',
      b: { requestId: '{rid}', op: 'handover', orderNo: 'SHP-SF-1002', sku: 'SF-HQ-2' } },
    { g: 'Shopify production', t: 'Shipping accepts pieces', a: 'shopify-production', who: 'shopteam@lab.test', d: 'The shipping team takes 4 of the 10 quilt pieces. Should save a receipt on the line (6 still to come).',
      b: { requestId: '{rid}', op: 'accept', items: [{ orderNo: 'SHP-SF-1001', sku: 'SF-SQ-1', qty: 4 }] } },
    { g: 'Shopify production', t: 'Shipping accepts more than is owed', a: 'shopify-production', who: 'shopteam@lab.test', d: 'Only 10 are owed. Accepting 11 must be refused, nothing saved.',
      b: { requestId: '{rid}', op: 'accept', items: [{ orderNo: 'SHP-SF-1001', sku: 'SF-SQ-1', qty: 11 }] } },
    /* ======================= Shopify bulk ======================= */
    { g: 'Shopify production', t: 'Cut pieces for a Shopify line', a: 'shopify-bulk', who: 'pedit@lab.test', d: '4 pieces cut today for SHP-SF-2001 / SF-BK-1 (10 ordered). Should save one cutting entry.',
      b: { requestId: '{rid}', op: 'cut', orderNo: 'SHP-SF-2001', sku: 'SF-BK-1', pieces: 4, date: '{today}' } },
    { g: 'Shopify production', t: 'Cut more than the Shopify line needs', a: 'shopify-bulk', who: 'pedit@lab.test', d: '10 ordered: cutting 40 must be refused with the room left.',
      b: { requestId: '{rid}', op: 'cut', orderNo: 'SHP-SF-2001', sku: 'SF-BK-1', pieces: 40, date: '{today}' } },
    { g: 'Shopify production', t: 'Issue Shopify pieces to a karigar', a: 'shopify-bulk', who: 'pedit@lab.test', d: '3 of the 5 cut pieces of SHP-SF-2003 go to Ramesh. Should save one open Job Work entry.',
      b: { requestId: '{rid}', op: 'issue', orderNo: 'SHP-SF-2003', sku: 'SF-BK-1', pieces: 3, empType: 'Company Contractor', empName: 'Ramesh', date: '{today}' } },
    { g: 'Shopify production', t: 'Receive Shopify pieces back', a: 'shopify-bulk', who: 'pedit@lab.test', d: 'Ramesh brings back 2 of the 3 pieces out on SHP-SF-2002. Should book a receipt on the oldest open issue.',
      b: { requestId: '{rid}', op: 'receive', orderNo: 'SHP-SF-2002', sku: 'SF-BK-1', pieces: 2, from: 'Ramesh', date: '{today}' } },
    { g: 'Shopify production', t: 'Bulk: one cut figure over the open orders', a: 'shopify-bulk', who: 'pedit@lab.test', d: 'Cut 4 of SF-BK-1 in one go: shared over the open Shopify orders, oldest first (it all lands on SHP-SF-2001).',
      b: { requestId: '{rid}', op: 'bulk', entries: [{ sku: 'SF-BK-1', cut: 4 }] } },
    { g: 'Shopify production', t: 'Bulk: a bad figure stops everything', a: 'shopify-bulk', who: 'pedit@lab.test', d: '"abc" is not a number. All or nothing: the whole entry is refused and the bad line named.',
      b: { requestId: '{rid}', op: 'bulk', entries: [{ sku: 'SF-BK-1', cut: 'abc' }] } },
    { g: 'Shopify production', t: 'Open production for a Shopify order', a: 'shopify-bulk', who: 'shopteam@lab.test', d: 'Open Shopify order #3001 (3 pieces of a code not yet in the catalogue). Should write the order-book row, the sales order and a Custom SKUs line.',
      b: { requestId: '{rid}', op: 'open', orders: [{ shopOrderId: '9001', shopOrderNo: '#3001', orderNo: 'SHP-3001', lines: [{ sku: 'SF-NEW-1', qty: 3, pcs: 3, shopQty: 3, name: 'Lab new item' }] }] } },
    { g: 'Shopify production', t: 'Open production — quantity 0', a: 'shopify-bulk', who: 'shopteam@lab.test', d: 'A line must have 1 or more. Must be refused, nothing opened.',
      b: { requestId: '{rid}', op: 'open', orders: [{ shopOrderId: '9001', shopOrderNo: '#3001', orderNo: 'SHP-3001', lines: [{ sku: 'SF-NEW-1', qty: 0 }] }] } },
    /* ======================= Complete from stock ======================= */
    { g: 'Shopify production', t: 'Complete a sales-order line from stock', a: 'complete-from-stock', who: 'ord@lab.test', d: 'Order SF-SO-100 wants 5 of SF-FG-1; take 3 from the India Store shelf (10). Should issue 3 and credit the order line.',
      b: { requestId: '{rid}', op: 'console', orderNo: 'SF-SO-100', sku: 'SF-FG-1', pcs: 3, note: 'ready stock' } },
    { g: 'Shopify production', t: 'Complete from stock — more than the line owes', a: 'complete-from-stock', who: 'ord@lab.test', d: 'The line owes 5. Asking for 6 from the Order Console must be refused.',
      b: { requestId: '{rid}', op: 'console', orderNo: 'SF-SO-100', sku: 'SF-FG-1', pcs: 6 } },
    { g: 'Shopify production', t: 'Complete a Shopify line from stock (SHP board)', a: 'complete-from-stock', who: 'fgboard@lab.test', d: 'Shopify line SHP-SF-8123 needs 4 of SF-FG-1; give 2 from stock. Should issue 2, record it on the board and hand 2 to shipping.',
      b: { requestId: '{rid}', op: 'shpboard', orderNo: 'SHP-SF-8123', sku: 'SF-FG-1', pcs: 2 } },
    { g: 'Shopify production', t: 'Complete from stock — wrong screen right', a: 'complete-from-stock', who: 'ord@lab.test', d: 'The SHP board needs "can edit production" and the Finished Goods screen; the Order Console person has neither. Must be refused.',
      b: { requestId: '{rid}', op: 'shpboard', orderNo: 'SHP-SF-8123', sku: 'SF-FG-1', pcs: 2 } },
  ],
};
