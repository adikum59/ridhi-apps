import type { Group, Preset } from './types.ts';

/* MASTERS AND GREIGE: master-database, recipes, sku-codes, master-import, sku-rename, asin-consumption, fabric-master, master-lists,
 * custom-skus, vendor-master, printer-rate-edit, greige-po / store / cut / ledger, save-accessory-item, import-accessories.
 * Sample records are keyed "lab_..." so they never collide with another group's records. */

const M = 'masters@lab.test', PROD = 'prodedit@lab.test', SALES = 'solines@lab.test', RATEHR = 'ratehr@lab.test', ADMIN = 'admin@lab.test';
const GD = 'greige@lab.test', GDACC = 'gdaccounts@lab.test', GDLED = 'gdledger@lab.test', GDCUT = 'gdcutter@lab.test', GDAPPR = 'gdappr@lab.test', GDHEAD = 'gdhead@lab.test';
const ACCEDIT = 'accedit@lab.test', ACCCLERK = 'accclerk@lab.test';
const PO1 = 'RIDHI/PO/GREIG/001', PO2 = 'RIDHI/PO/GREIG/002';
const rid = '{rid}', today = '{today}';

/** one sample master SKU */
const sku = (code: string, color: string, o: Record<string, unknown> = {}) => ({ sku: code, articleType: 'Cushion', subtype: 'Square', color, size: '16x16', brand: 'Ridhi', isCustom: false, ...o });

const p = (g: string, t: string, a: string, who: string, d: string, b: Record<string, unknown>): Preset => ({ g, t, a, who, d, b: { requestId: rid, ...b } });

export const mastersGroup: Group = {
  people: [
    { email: M, label: 'Masters editor (can edit the master database)', perms: { mdbEdit: true } },
    { email: PROD, label: 'Production editor (can edit production entries only)', perms: { prodEdit: true } },
    { email: SALES, label: 'Sales orders person (section so)', perms: { replTabs: ['so'] } },
    { email: RATEHR, label: 'People and pay person (section hr)', perms: { replTabs: ['hr'] } },
    { email: GD, label: 'Greige store person (section gdesk)', perms: { replTabs: ['gdesk'] } },
    { email: GDACC, label: 'Greige accounts (gdesk + gdpo)', perms: { replTabs: ['gdesk', 'gdpo'] } },
    { email: GDLED, label: 'Greige ledger corrector (gdledit)', perms: { replTabs: ['gdledit'] } },
    { email: GDCUT, label: 'Production head (gdcut: approves cut to size)', perms: { replTabs: ['gdcut'] } },
    { email: GDAPPR, label: 'Shrinkage approver (gdappr)', perms: { replTabs: ['gdappr'] } },
    { email: GDHEAD, label: 'Accounts head (gdpoappr)', perms: { replTabs: ['gdpoappr'] } },
    { email: ACCEDIT, label: 'Accessories editor (accEdit)', perms: { accEdit: true } },
    { email: ACCCLERK, label: 'Accessories clerk (accEntry only)', perms: { accEntry: true } },
  ],

  /* page lookups the real server gets from the page code: the SKUs the catalogue builds (fabric-master) and the look-alike guess (custom-skus) */
  deps: {
    jobWorkPage: {
      builtSkus: async () => ['RTC327-6060', 'RTC327-7070'],
      guessOf: async (_sql: unknown, code: string) => (String(code).toUpperCase().startsWith('LAB-ONL') ? { articleType: 'Cushion', subtype: 'Square', color: 'Red', size: '16x16' } : null),
    },
  },

  seed: {
    /* ---- the master database and its neighbours ---- */
    'pt_masterDB/lab_m1': sku('RTC-6060', 'Blue', { articleType: 'Tablecloth', size: '60x60', consumption: 2.5, cuttingRequired: true, fabric: '', asin: '' }),
    'pt_masterDB/lab_m2': sku('LAB-DEL-1', 'Red'),
    'pt_masterDB/lab_m3': sku('LAB-USED-1', 'Green'),
    'pt_masterDB/lab_m4': sku('LAB-REN-OLD', 'Yellow'),
    'pt_cuttingData/lab_cd1': { sku: 'LAB-USED-1', orderNo: 'ORD-77', pieces: 10 },
    'pt_baseData/lab_b1': { sku: 'ACME-CUST-261201-01', orderNo: 'ORD-9', qty: 5 },
    'pt_baseData/lab_b2': { sku: 'LAB-REN-OLD', orderNo: 'ORD-10', qty: 8 },
    'pt_customSkus/lab_cs1': { sku: 'ACME-CUST-261201-01', articleType: 'Cushion', subtype: 'Square', color: 'Red', size: '16x16', isCustom: true },
    'pt_masters/recipe/tablecloth|square|60x60': { articleType: 'Tablecloth', subtype: 'Square', size: '60x60', fabric: 'Sheeting 90', packOf: '2', cuttingRequired: 'yes' },
    'pt_masters/fabricType/lab_f1': { code: 'SHEET90', desc: 'Sheeting 90', widthIn: 90, active: true },
    'pt_masters/colour/lab_c1': { code: 'BLUE', desc: 'Blue', active: true },
    'pt_masters/colour/lab_c2': { code: 'RED', desc: 'Red', active: true },
    'pt_masters/skuCode/lab_s1': { article: 'Tablecloth', subtype: 'Square', size: '60x60', base: 'RTC-6060' },
    'pt_amzListings': { list: 'RTC-6060\tActive\tDefault\tB0CHW5KTPB\n' },
    /* ---- fabric and vendor books ---- */
    'pt_masters/greigeRfd/g01': { order: 1, rfd: 'Sheeting 90', greige: 'Greige Sheeting 90', count: '', constr: '', gw: 110, rw: 105, gsm: '', hsn: '5208', gr: '', rr: '' },
    'pt_masters/vendorBook/v01': { order: 1, name: 'Shri Balaji Mills', type: 'greige', phone: '', city: 'Surat', gstin: '', pan: '', note: '' },
    'pt_masters/vendor/r0': { code: 'PRT1', desc: 'Printwell Prints', phone: '9876543210', email: '', category: 'Printer', active: true },
    /* ---- the Greige Desk (pt_gdTest) ---- */
    'pt_gdTest/co': { name: 'RIDHI', poPrefix: 'RIDHI/PO/GREIG/', poNext: 1, rfdPrefix: 'RIDHI/RFD/' },
    'pt_gdTest/mst': [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', active: true, rfdWidth: '62' }, { rfd: 'Poplin 44', greige: 'Greige Poplin 48', active: true, rfdWidth: '44' }],
    'pt_gdTest/ven': [{ name: 'Shri Balaji Mills', kind: 'Supplier', active: true }, { name: 'Old Mill', kind: 'Supplier', active: false }, { name: 'Bright RFD', kind: 'RFD Processor', active: true }],
    'pt_gdTest/gpo/p1': { id: 'p1', poNo: PO1, date: '2026-12-01', mill: 'Shri Balaji Mills', sent: { at: '2026-12-01' },
      lines: [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', desc: 'RFD ready: Sheeting 62', due: '2026-12-20', metres: 1000, rate: 50 }] },
    'pt_gdTest/gpo/p2': { id: 'p2', poNo: PO2, date: '2026-12-01', mill: 'Shri Balaji Mills', sent: { at: '2026-12-01' },
      lines: [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', desc: 'RFD ready: Sheeting 62', due: '2026-12-20', metres: 5000, rate: 50 }] },
    /* LOT-001: 1,000 m greige, 700 sent, 680 back as two thans (A 300, B 380): 680 m RFD on the shelf */
    'pt_gdTest/fab/lab_r1': { id: 'lab_r1', lot: 'LOT-001', fabricType: 'Greige Sheeting 67', txnType: 'RECEIVE_GREIGE', qty: 1000, party: 'M', bill: 'B1', orderNo: 'PO1', date: '2026-12-02' },
    'pt_gdTest/fab/lab_r2': { id: 'lab_r2', lot: 'LOT-001', fabricType: 'Greige Sheeting 67', txnType: 'ISSUE_TO_RFD', qty: 700, party: 'Bright RFD', bill: 'RIDHI/RFD/001', orderNo: 'PO1', date: '2026-12-03' },
    'pt_gdTest/fab/lab_r3': { id: 'lab_r3', lot: 'LOT-001', fabricType: 'Sheeting 62', txnType: 'RECEIVE_RFD', qty: 680, party: 'Bright RFD', bill: 'BR/1', orderNo: 'PO1', final: true, date: '2026-12-06',
      pieces: [{ than: 'A', m: 300 }, { than: 'B', m: 380 }] },
    /* a cut to size waiting for the production head */
    'pt_gdTest/fab/lab_cts1': { id: 'lab_cts1', lot: 'LOT-001', fabricType: 'Sheeting 62', txnType: 'ISSUE_TO_CUTTING', qty: 50, party: 'Cutting', bill: '', orderNo: 'PO1', done: false, date: '2026-12-08',
      size: { w: 60, l: 30 }, pcs: 65, cutToSize: true, approval: { status: 'pending', ask: 'Cut 65 pcs of 60 × 30 (49.53 m) from RFD Sheeting 62, lot LOT-001', by: GD, at: '2026-12-08T05:00:00.000Z' } },
    /* LOT-002: 1,000 m greige in 3 bales, nothing sent yet (issue to RFD) */
    'pt_gdTest/fab/lab_g2': { id: 'lab_g2', lot: 'LOT-002', fabricType: 'Greige Sheeting 67', txnType: 'RECEIVE_GREIGE', qty: 1000, party: 'Shri Balaji Mills', bill: 'SBM/20', orderNo: PO2, date: '2026-12-02',
      pieces: [{ than: '001', m: 400 }, { than: '002', m: 400 }, { than: '003', m: 200 }] },
    /* LOT-003: 1,000 m greige, 700 m out at the processor (receive RFD back) */
    'pt_gdTest/fab/lab_g3a': { id: 'lab_g3a', lot: 'LOT-003', fabricType: 'Greige Sheeting 67', txnType: 'RECEIVE_GREIGE', qty: 1000, party: 'Shri Balaji Mills', bill: 'SBM/21', orderNo: PO2, date: '2026-12-02',
      pieces: [{ than: '001', m: 500 }, { than: '002', m: 500 }] },
    'pt_gdTest/fab/lab_g3b': { id: 'lab_g3b', lot: 'LOT-003', fabricType: 'Greige Sheeting 67', txnType: 'ISSUE_TO_RFD', qty: 700, party: 'Bright RFD', bill: 'RIDHI/RFD/002', orderNo: PO2, date: '2026-12-03',
      bales: ['001', '002'], baleM: { '001': 500, '002': 200 } },
    /* LOT-004: RFD back with a big shrinkage, waiting for approval */
    'pt_gdTest/fab/lab_g4a': { id: 'lab_g4a', lot: 'LOT-004', fabricType: 'Greige Sheeting 67', txnType: 'RECEIVE_GREIGE', qty: 1000, party: 'Shri Balaji Mills', bill: 'SBM/22', orderNo: PO2, date: '2026-12-02' },
    'pt_gdTest/fab/lab_g4b': { id: 'lab_g4b', lot: 'LOT-004', fabricType: 'Greige Sheeting 67', txnType: 'ISSUE_TO_RFD', qty: 700, party: 'Bright RFD', bill: 'RIDHI/RFD/003', orderNo: PO2, date: '2026-12-03' },
    'pt_gdTest/fab/lab_g4c': { id: 'lab_g4c', lot: 'LOT-004', fabricType: 'Sheeting 62', txnType: 'RECEIVE_RFD', qty: 600, party: 'Bright RFD', bill: 'BR/9', orderNo: PO2, final: true, date: '2026-12-08',
      pieces: [{ than: 'A', m: 600 }], done: false, approval: { status: 'pending', pct: 14.3, askedBy: GD, at: '2026-12-08' } },
    /* LOT-005: a greige receipt whose typed date waits for the accounts head */
    'pt_gdTest/fab/lab_g5': { id: 'lab_g5', lot: 'LOT-005', fabricType: 'Greige Sheeting 67', txnType: 'RECEIVE_GREIGE', qty: 100, party: 'Shri Balaji Mills', bill: 'SBM/23', orderNo: PO2, date: '2026-12-09', chId: 'CH-lab5',
      dateAsk: { at: '2026-12-09T05:00:00.000Z', by: GD, date: '2026-12-05', status: 'waiting' } },
    'pt_flowDemand/lab_L1': { orderNo: 'ORD-1' },
    'pt_flowDemand/lab_L3': { orderNo: 'ORD-3', fabricReady: { challan: 'CH-9' } },
    /* ---- accessories (same sample as the People group: compatible values) ---- */
    'pt_masters/accessories': [{ code: '30', name: 'Zipper 30', category: 'Zipper', unit: 'pcs', reorderLevel: 10 }, { code: 'CUT-1', name: 'Cutter', category: 'Tool', unit: 'pcs', reorderLevel: null }],
    'pt_accLedger/seed1': { _id: 'seed1', txnType: 'OPENING', itemCode: '30', qty: 10, date: '2026-12-01', issuedTo: '' },
  },

  presets: [
    /* ======================= Masters: master database ======================= */
    p('Masters', 'Add a SKU to the master database', 'master-database', M, 'New SKU LAB-RTC-9090 (Tablecloth, Square, 60x60, Green). The recipe for that article fills the blanks (cloth, pack of). Should save one new row.',
      { op: 'add', values: { sku: 'lab-rtc-9090', articleType: 'Tablecloth', subtype: 'Square', color: 'Green', size: '60x60', brand: 'Ridhi' } }),
    p('Masters', 'Add a SKU that is already there', 'master-database', M, 'RTC-6060 is already in the master. Must be refused, nothing written.',
      { op: 'add', values: { sku: 'RTC-6060', articleType: 'Tablecloth', subtype: 'Square', color: 'Blue', size: '60x60', brand: 'Ridhi' } }),
    p('Masters', 'Edit a SKU (colour)', 'master-database', M, 'Row lab_m1 (RTC-6060) gets the colour Navy. Fields the form does not show are kept. Switch to Production editor: refused (needs the master database right).',
      { op: 'edit', key: 'lab_m1', values: { sku: 'RTC-6060', articleType: 'Tablecloth', subtype: 'Square', color: 'Navy', size: '60x60', brand: 'Ridhi' } }),
    p('Masters', 'Delete a SKU nobody uses', 'master-database', M, 'LAB-DEL-1 is in no register, so its row goes.',
      { op: 'delete', sku: 'LAB-DEL-1' }),
    p('Masters', 'Delete a SKU that is in use', 'master-database', M, 'LAB-USED-1 is in the Cutting register. Must be refused, said by name and count.',
      { op: 'delete', sku: 'LAB-USED-1' }),

    /* ======================= Masters: recipes ======================= */
    p('Masters', 'Save a recipe', 'recipes', M, 'Recipe for Cushion + Square + 16x16: Sheeting 90, 0.5 m, no zip. Then the blanks of the cushion SKUs are filled from it.',
      { op: 'save', rec: { articleType: 'Cushion', subtype: 'Square', size: '16x16', fabric: 'Sheeting 90', consumption: '0.5', isZip: 'no' } }),
    p('Masters', 'Save a recipe with an unknown fabric', 'recipes', M, '“Mystery Cloth” is not in the Fabric Type master. Must be refused.',
      { op: 'save', rec: { articleType: 'Cushion', subtype: 'Square', size: '16x16', fabric: 'Mystery Cloth' } }),
    p('Masters', 'Apply recipes to the SKUs', 'recipes', M, 'The Tablecloth 60x60 recipe (Sheeting 90, pack of 2) fills the blanks on RTC-6060.',
      { op: 'apply', blanksOnly: true }),
    p('Masters', 'Save a recipe without the right', 'recipes', PROD, 'A production editor has no right to the master database. Must be refused.',
      { op: 'save', rec: { articleType: 'Cushion', subtype: 'Square', size: '16x16', fabric: 'Sheeting 90' } }),

    /* ======================= Masters: master lists ======================= */
    p('Masters', 'Add a colour to the Colour master', 'master-lists', ADMIN, 'Adds the colour Teal (code TEAL). Only an admin may change a master list.',
      { op: 'save', list: 'colour', values: { code: 'TEAL', desc: 'Teal' } }),
    p('Masters', 'Add a colour with a code already used', 'master-lists', ADMIN, 'BLUE is already the code of “Blue”. Must be refused.',
      { op: 'save', list: 'colour', values: { code: 'blue', desc: 'Bright Blue' } }),
    p('Masters', 'Add a colour as a non-admin', 'master-lists', M, 'Having the master database right is not enough for a master list. Must be refused: only an admin.',
      { op: 'save', list: 'colour', values: { code: 'TEAL', desc: 'Teal' } }),
    p('Masters', 'Set a printing rule', 'master-lists', PROD, 'Tablecloth + Square is printed by width, laid Horizontal. A production editor may set the two rule lists.',
      { op: 'print-rule', key: 'tablecloth|square', patch: { fabric: '*', dir: 'Horizontal' } }),

    /* ======================= Masters: ASIN, cloth, pictures ======================= */
    p('Masters', 'Write ASINs from the Amazon listings', 'asin-consumption', M, 'Amazon’s listings report gives RTC-6060 the ASIN B0CHW5KTPB; its master row is blank, so it is filled (the Amazon parent lookup is not on this lab server).',
      { op: 'asin-write', fix: false }),
    p('Masters', 'Work out the cloth per piece', 'asin-consumption', PROD, 'RTC-6060 is 60x60: a 62" x 62" cut on the 90" Sheeting 90 is 1.57 m, replacing the stored 2.5. A production editor may do this one.',
      { op: 'consumption-apply', keys: ['lab_m1'] }),
    p('Masters', 'Set a picture link', 'asin-consumption', M, 'RTC-6060 gets a picture address.',
      { op: 'image-link', items: [{ key: 'lab_m1', url: 'https://images.example.com/rtc-6060.jpg' }] }),
    p('Masters', 'Set a picture link that is not a web address', 'asin-consumption', M, '“ftp://...” is not http/https. Must be refused.',
      { op: 'image-link', items: [{ key: 'lab_m1', url: 'ftp://images.example.com/rtc-6060.jpg' }] }),
    p('Masters', 'Write ASINs without the master right', 'asin-consumption', PROD, 'A production editor may only apply the cloth and the picture cache, not write ASINs. Must be refused.',
      { op: 'asin-write', fix: false }),

    /* ======================= Masters: fabric master ======================= */
    p('Masters', 'Change a fabric’s GSM', 'fabric-master', ADMIN, 'Fabric g01 gets GSM 120. The fabric and vendor lists are admin only.',
      { op: 'field', list: 'greigeRfd', id: 'g01', field: 'gsm', value: '120' }),
    p('Masters', 'Wrong phone number on a vendor', 'fabric-master', ADMIN, 'A phone number is 10 digits. Must be refused.',
      { op: 'field', list: 'vendorBook', id: 'v01', field: 'phone', value: '12345' }),
    p('Masters', 'Add a fabric to the fabric list', 'fabric-master', ADMIN, 'Adds Poplin 44 / Greige Poplin 48 as the next code (g02).',
      { op: 'addFabric', values: { rfd: 'Poplin 44', greige: 'Greige Poplin 48', count: '60x60', constr: '', gw: '110', rw: '105', gsm: '120', hsn: '5208' } }),
    p('Masters', 'Change the fabric list as a non-admin', 'fabric-master', M, 'The fabric list is admin only. Must be refused.',
      { op: 'addFabric', values: { rfd: 'Poplin 44', greige: 'Greige Poplin 48' } }),
    p('Masters', 'Add a fabric SKU by hand', 'fabric-master', M, 'LAB-FAB-1 (CPC, Red, Sheeting 90, Vertical, Front) is not one the catalogue builds. Saved on the fabric SKU list.',
      { op: 'skuAdd', values: { sku: 'LAB-FAB-1', brand: 'CPC', colour: 'Red', fabric: 'Sheeting 90', dir: 'Vertical', side: 'Front' } }),
    p('Masters', 'Add a fabric SKU the catalogue already builds', 'fabric-master', M, 'RTC327-6060 is built from the master database. Must be refused.',
      { op: 'skuAdd', values: { sku: 'RTC327-6060', brand: 'Ridhi', colour: 'Red', fabric: 'Sheeting 90' } }),

    /* ======================= Masters: vendor master ======================= */
    p('Masters', 'Rename a printer in the vendor master', 'vendor-master', ADMIN, 'Printwell Prints becomes “Printwell Prints Pvt Ltd”. Admin only.',
      { op: 'save', rows: [{ key: 'r0', name: 'Printwell Prints Pvt Ltd' }] }),
    p('Masters', 'Add a printer', 'vendor-master', ADMIN, 'New printer PRT2 “Colour Craft” with a cellphone.',
      { op: 'add', code: 'PRT2', name: 'Colour Craft', category: 'Printer', phone: '9123456780', email: '' }),
    p('Masters', 'Add a printer with no phone or email', 'vendor-master', ADMIN, 'A printer needs a cellphone or an email. Must be refused.',
      { op: 'add', code: 'PRT3', name: 'No Contact Prints', category: 'Printer', phone: '', email: '' }),
    p('Masters', 'Add a printer as a non-admin', 'vendor-master', M, 'Only an admin may change the vendor master. Must be refused.',
      { op: 'add', code: 'PRT2', name: 'Colour Craft', category: 'Printer', phone: '9123456780', email: '' }),

    /* ======================= Masters: printer rates ======================= */
    p('Masters', 'Add a printer rate (admin)', 'printer-rate-edit', ADMIN, 'Printwell: Block print, Sheeting 90, Horizontal, ₹12.50 a metre. An admin saves it Approved.',
      { op: 'add', values: { vendor: ['PRT1'], service: 'Block print', kind: 'running', fabric: 'Sheeting 90', print: 'Horizontal', colours: '', rate: 12.5, notes: '' } }),
    p('Masters', 'Propose a printer rate (People & pay)', 'printer-rate-edit', RATEHR, 'The same rate from a People & pay person is saved Pending: it prices nothing until an approver says so.',
      { op: 'add', values: { vendor: ['PRT1'], service: 'Block print', kind: 'running', fabric: 'Sheeting 90', print: 'Horizontal', colours: '', rate: 12.5, notes: '' } }),
    p('Masters', 'Printer rate of zero', 'printer-rate-edit', ADMIN, 'The rate must be more than zero. Must be refused.',
      { op: 'add', values: { vendor: ['PRT1'], service: 'Block print', kind: 'running', fabric: 'Sheeting 90', print: 'Horizontal', colours: '', rate: 0 } }),
    p('Masters', 'Import printer rates from a file', 'printer-rate-edit', ADMIN, 'A one-row file for Printwell, Block print, Sheeting 90, Horizontal, rate 11. Admin only.',
      { op: 'import', sheet: [['Vendor', 'Work', 'Fabric', 'Print direction', 'Rate'], ['PRT1', 'Block print', 'Sheeting 90', 'Horizontal', '11']] }),
    p('Masters', 'Import printer rates as People & pay', 'printer-rate-edit', RATEHR, 'Importing a file is admin only. Must be refused.',
      { op: 'import', sheet: [['Vendor', 'Work', 'Fabric', 'Print direction', 'Rate'], ['PRT1', 'Block print', 'Sheeting 90', 'Horizontal', '11']] }),

    /* ======================= SKUs ======================= */
    p('SKUs', 'Save a base code', 'sku-codes', M, 'Base code RTX-7070 for Tablecloth · Square · 70x70.',
      { op: 'save', values: { article: 'Tablecloth', subtype: 'Square', size: '70x70', base: 'RTX-7070' } }),
    p('SKUs', 'Save a base code already on another row', 'sku-codes', M, 'RTC-6060 is already the base of Tablecloth · Square · 60x60. Must be refused.',
      { op: 'save', values: { article: 'Tablecloth', subtype: 'Cushion', size: '16x16', base: 'RTC-6060' } }),
    p('SKUs', 'Save a base code that looks like a full SKU', 'sku-codes', M, 'RTC327-6060 already has a colour code in it. Must be refused.',
      { op: 'save', values: { article: 'Tablecloth', subtype: 'Square', size: '60x60', base: 'RTC327-6060' } }),
    p('SKUs', 'Create a new colour’s SKUs', 'sku-codes', M, 'Colour Teal, code 555, brand Ridhi: RTC555-6060 is made from the base code, copied from its sibling. Teal joins the Colour master.',
      { op: 'create', colour: 'Teal', code: '555', brand: 'Ridhi' }),

    p('SKUs', 'Import SKUs from a file', 'master-import', M, 'A one-row file adds LAB-IMP-1 (Cushion, Square, Teal, 16x16).',
      { rows: [['SKU', 'Article', 'Subtype', 'Color', 'Size'], ['LAB-IMP-1', 'Cushion', 'Square', 'Teal', '16x16']], fileName: 'skus.csv' }),
    p('SKUs', 'Import SKUs, one row has no size', 'master-import', M, 'Row 3 has no size, so the whole file is refused and nothing is saved.',
      { rows: [['SKU', 'Article', 'Subtype', 'Color', 'Size'], ['LAB-IMP-1', 'Cushion', 'Square', 'Teal', '16x16'], ['LAB-IMP-2', 'Cushion', 'Square', 'Teal', '']], fileName: 'skus.csv' }),
    p('SKUs', 'Import a file with no SKU column', 'master-import', M, 'The header has no SKU column. Must be refused, saying what the header must carry.',
      { rows: [['Item', 'Size'], ['x', '16x16']] }),

    p('SKUs', 'Rename a SKU code', 'sku-rename', M, 'LAB-REN-OLD becomes LAB-REN-NEW in the master and in the Job Work register (one write, all or nothing).',
      { op: 'rename', pairs: [{ from: 'LAB-REN-OLD', to: 'LAB-REN-NEW' }] }),
    p('SKUs', 'Rename a SKU to a code that exists', 'sku-rename', M, 'RTC-6060 is already in the master. Must be refused, nothing changed.',
      { op: 'rename', pairs: [{ from: 'LAB-REN-OLD', to: 'RTC-6060' }] }),
    p('SKUs', 'Merge a custom-order code onto a real SKU', 'sku-rename', M, 'ACME-CUST-261201-01 is merged into RTC-6060: its register rows move (old code kept as skuWas).',
      { op: 'merge', pairs: [{ from: 'ACME-CUST-261201-01', to: 'RTC-6060' }] }),
    p('SKUs', 'Rename a SKU without the right', 'sku-rename', PROD, 'A production editor may not change a SKU code. Must be refused.',
      { op: 'rename', pairs: [{ from: 'LAB-REN-OLD', to: 'LAB-REN-NEW' }] }),

    p('SKUs', 'New B2B item on an order', 'custom-skus', SALES, 'A B2B line with an item name and no code gets a made-up code (AH-CUST-date-01) and goes on the Custom SKUs list.',
      { op: 'newItems', channel: 'B2B', orderId: 'B2B-1001', lines: [{ brand: 'Acme Home', itemName: 'Cushion', qty: 12, color: 'Red', size: '16x16' }] }),
    p('SKUs', 'New online item on an order', 'custom-skus', SALES, 'An online line with a code the master lacks goes on the Custom SKUs list as what its look-alikes say (page lookup stood in by the lab).',
      { op: 'newItems', channel: 'ONL', orderId: 'ONL-2002', lines: [{ sku: 'LAB-ONL-9', qty: 3 }] }),
    p('SKUs', 'Move a custom code onto a real SKU', 'custom-skus', M, 'ACME-CUST-261201-01 → RTC-6060: every register row moves to the real SKU (a merge).',
      { op: 'fix', rows: [{ from: 'ACME-CUST-261201-01', to: 'RTC-6060' }] }),
    p('SKUs', 'Move a code that is not a custom code', 'custom-skus', M, 'RTC-6060 is not a custom-order code. Must be refused.',
      { op: 'fix', rows: [{ from: 'RTC-6060', to: 'RTC-6161' }] }),

    /* ======================= Greige ======================= */
    p('Greige', 'Raise a greige PO', 'greige-po', GD, 'PO on Shri Balaji Mills for 500 m of Greige Sheeting 67 at ₹48. The PO number and date are the server’s (RIDHI/PO/GREIG/003).',
      { op: 'save', mill: 'shri balaji mills', pay: '30 days', lines: [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', due: '2026-12-31', metres: 500, rate: 48 }] }),
    p('Greige', 'Raise a PO on a supplier that is not in Master data', 'greige-po', GD, '“Old Mill” is switched off in Master data. Must be refused.',
      { op: 'save', mill: 'Old Mill', lines: [{ rfd: 'Sheeting 62', greige: 'Greige Sheeting 67', due: '2026-12-31', metres: 500, rate: 48 }] }),
    p('Greige', 'Receive a greige challan', 'greige-po', GD, 'Challan SBM/90: two bales (300 m + 250 m) against PO 001. A ledger row with its own new lot is written.',
      { op: 'receive', poNo: PO1, no: 'SBM/90', date: today, lines: [{ li: 0, pieces: [{ than: '001', m: 300 }, { than: '002', m: 250 }] }] }),
    p('Greige', 'Receive too much greige', 'greige-po', GD, '1,200 m on a 1,000 m PO is over the 10% allowance. Must be refused.',
      { op: 'receive', poNo: PO1, no: 'SBM/91', date: today, lines: [{ li: 0, pieces: [{ m: 1200 }] }] }),
    p('Greige', 'Close a PO (accounts)', 'greige-po', GDACC, 'Accounts close PO 001 by hand: 1,000 m was not supplied. The Greige store person is refused this.',
      { op: 'close', poNo: PO1 }),
    p('Greige', 'Close a PO (store person)', 'greige-po', GD, 'Closing a PO is for the accounts department. Must be refused.',
      { op: 'close', poNo: PO1 }),

    p('Greige', 'Issue greige to the RFD processor', 'greige-store', GD, 'LOT-002: bale 001 whole and 300 m of bale 002 go to Bright RFD. Our RFD challan number is given by the server.',
      { op: 'issue', poNo: PO2, processor: 'bright rfd', lr: 'LR9', lots: [{ lot: 'LOT-002', bales: [{ than: '001' }, { than: '002', m: 300 }] }] }),
    p('Greige', 'Issue greige to a processor that is not one', 'greige-store', GD, 'Shri Balaji Mills is a supplier, not an RFD processor. Must be refused.',
      { op: 'issue', poNo: PO2, processor: 'Shri Balaji Mills', lots: [{ lot: 'LOT-002', bales: [{ than: '001' }] }] }),
    p('Greige', 'Receive RFD back from the processor', 'greige-store', GD, 'LOT-003 has 700 m out. 600 m comes back as one than: inside the limits, so it goes straight into stock.',
      { op: 'rfd-receive', poNo: PO2, no: 'BR/55', date: today, lots: [{ lot: 'LOT-003', thans: [{ than: 'A', m: 600 }] }] }),
    p('Greige', 'More RFD back than went out', 'greige-store', GD, 'Only 700 m of LOT-003 is out; 701 m came back. Must be refused.',
      { op: 'rfd-receive', poNo: PO2, no: 'BR/56', date: today, lots: [{ lot: 'LOT-003', thans: [{ than: 'A', m: 701 }] }] }),
    p('Greige', 'Approve a shrinkage receipt', 'greige-store', GDAPPR, 'The LOT-004 receipt shrank 14.3% and waits. The shrinkage approver says yes; its 600 m now counts. Anyone else is refused.',
      { op: 'rfd-decide', id: 'lab_g4c', approve: true }),
    p('Greige', 'Decide a changed receive date', 'greige-store', GDHEAD, 'A challan was typed with 5 Dec instead of today. The accounts head approves it: the receipt takes the date asked.',
      { op: 'date-decide', id: 'lab_g5', approve: true }),

    p('Greige', 'Send RFD to cutting for a product line', 'greige-cut', GD, 'Than A (300 m) of LOT-001 goes to cutting for line lab_L1 (250 m). The ledger row and the line’s “cloth ready” mark are written together.',
      { op: 'cut', lot: 'LOT-001', thans: ['A'], to: 'Cutting master', lines: [{ key: 'lab_L1', orderNo: 'ORD-1', metres: 250 }] }),
    p('Greige', 'Send RFD to cutting for a line that already has cloth', 'greige-cut', GD, 'Line lab_L3 already has RFD challan CH-9. Must be refused.',
      { op: 'cut', lot: 'LOT-001', thans: ['A'], lines: [{ key: 'lab_L3', orderNo: 'ORD-3', metres: 100 }] }),
    p('Greige', 'Ask to cut to size', 'greige-cut', GD, '100 pieces of 60 × 90 inches off LOT-001 (228.6 m). It waits for the production head and counts nowhere until decided.',
      { op: 'size', lot: 'LOT-001', w: 60, l: 90, pcs: 100 }),
    p('Greige', 'Cut to size, piece wider than the cloth', 'greige-cut', GD, 'Sheeting 62 is 62 inches wide; a 70-inch piece can’t be cut. Must be refused.',
      { op: 'size', lot: 'LOT-001', w: 70, l: 90, pcs: 10 }),
    p('Greige', 'Approve a cut to size', 'greige-cut', GDCUT, 'The waiting cut (65 pcs of 60 × 30) is approved by the production head: the metres leave the RFD shelf.',
      { op: 'size-decide', id: 'lab_cts1', approve: true }),

    p('Greige', 'Write off damaged RFD', 'greige-ledger', GDLED, '20 m of Sheeting 62 in LOT-001 is stained: a write-off row with its reason.',
      { op: 'add', kind: 'DAMAGE', date: today, lot: 'LOT-001', fabric: 'Sheeting 62', qty: 20, remark: 'stain on 20 m' }),
    p('Greige', 'Write-off without a reason', 'greige-ledger', GDLED, 'A write-off needs a reason. Must be refused.',
      { op: 'add', kind: 'DAMAGE', date: today, lot: 'LOT-001', fabric: 'Sheeting 62', qty: 20, remark: ' ' }),
    p('Greige', 'Write-off by the store person', 'greige-ledger', GD, 'Correcting the ledger needs its own right. Must be refused.',
      { op: 'add', kind: 'DAMAGE', date: today, lot: 'LOT-001', fabric: 'Sheeting 62', qty: 20, remark: 'stain' }),
    p('Greige', 'Tick a ledger row “fulfilled”', 'greige-ledger', GDLED, 'Ticks the RFD receipt on LOT-001 as fulfilled, with who and when.',
      { op: 'done', id: 'lab_r3', done: true }),

    /* ======================= Accessories (items) ======================= */
    p('Accessories (items)', 'Add an accessory item', 'save-accessory-item', ACCEDIT, 'New item ZIP-18 “Zipper 18” (Zipper, pcs, re-order at 20) on the accessories list.',
      { op: 'add', code: 'ZIP-18', name: 'Zipper 18', category: 'Zipper', unit: 'pcs', reorderLevel: 20 }),
    p('Accessories (items)', 'Add an item whose code exists', 'save-accessory-item', ACCEDIT, 'Code 30 is already on the list. Must be refused.',
      { op: 'add', code: '30', name: 'Another zipper', category: 'Zipper', unit: 'pcs' }),
    p('Accessories (items)', 'Add an item as a clerk', 'save-accessory-item', ACCCLERK, 'A clerk may record movements but not change the item list. Must be refused.',
      { op: 'add', code: 'ZIP-18', name: 'Zipper 18', category: 'Zipper', unit: 'pcs' }),
    p('Accessories (items)', 'Delete an item nobody has moved', 'save-accessory-item', ACCEDIT, 'CUT-1 “Cutter” has no movements, so it comes off the list.',
      { op: 'delete', code: 'CUT-1' }),
    p('Accessories (items)', 'Delete an item with movements', 'save-accessory-item', ACCEDIT, 'Item 30 has a movement in the ledger. Must be refused.',
      { op: 'delete', code: '30' }),
    p('Accessories (items)', 'Import accessories from a file', 'import-accessories', ACCEDIT, 'A file line adds item 45 “Zipper 45” with 25 pcs coming IN today.',
      { rows: [{ code: '45', name: 'Zipper 45', category: 'Zipper', unit: 'pcs', txnType: 'IN', qty: 25, date: today }] }),
    p('Accessories (items)', 'Import a file that takes more than is on the shelf', 'import-accessories', ACCEDIT, 'Item 30 has 10 on the shelf; the file issues 99. Must be refused, nothing saved.',
      { rows: [{ code: '30', txnType: 'OUT', qty: 99, issuedTo: 'Asha', date: today }] }),
  ],
};
