import type { Group } from './types.ts';

/* ORDERS, VENDORS, PAY AND REPORTS: ppc-plan, place-vendor-order, accept-printer-delivery, approve-sales-order, approve-vendor-order,
 * due-receive, freeze-payout, decide-printer-rate, approve-all-printer-rates, delete-printer-rate, save-pay-rate, edit-extra-hours,
 * rfd-challan, repl-status (the other ops), proj-overrides, purchase-orders, shopify-marks, report-saves-a, report-saves-b, report-reads.
 * NOT creator-orders (Umesh, 10 Dec: do not touch anything creator-related).
 *
 * The lab's pretend database now has the number counter (core.next_no), so new VPO / print order numbers are handed out.
 * LAB LIMIT that remains: the pretend database does not filter a list by a field, so rfd-challan's "was this request saved
 * before?" look sees the challans seeded for due-receive and would answer "repeat" instead of saving. Its buttons are refusals only. */

const rid = '{rid}', today = '{today}';
const G1 = 'Sales and vendor orders', G2 = 'Printer rates and pay', G3 = 'Purchase orders', G4 = 'Replenishment', G5 = 'Shopify marks', G6 = 'Reports';

/** a PPC plan as the Flow page builds it (one line, printed fabric, in-house) */
const ppcPlan = (over: object = {}) => ({
  orderNo: 'PO-1', sku: 'SKU.A', qty: 10, route: 'inhouse', emb: null, outVendor: '',
  printer: { code: 'P1', name: 'Printer One', why: '' }, rufflePrinter: null,
  fabric: { name: 'Cotton', perPc: 2.5, metres: 0, how: 'master data' },
  acc: [{ code: 'BTN', what: 'Button', qty: 4 }], extra: [{ what: 'Lace', qty: 1, unit: 'm' }],
  print: { need: true, as: 'fabric' }, dates: { cut: '2026-12-14', qc: '2026-12-18', ready: '2026-12-22' }, note: '', gaps: [], ...over,
});
const ppcLine = (over: object = {}) => ({
  key: 'PO-1__SKU_A', orderNo: 'PO-1', sku: 'sku.a', qty: 10, plan: ppcPlan(), expectAt: null,
  cover: { fab: 3, unit: 'm', extra: { 0: 0.5 } }, prints: { body: true }, masterFabric: { name: 'Cotton', perPc: 2.5 }, ...over,
});
const OLD_AT = '2026-12-02T00:00:00.000Z';

const cutLine = (sku: string, qty: number, extra: object = {}) => ({ lineId: 'ln_1_' + sku, kind: 'cut', sku, articleType: 'Cushion', articleSubtype: '', color: 'Red', size: '16x16', brand: 'R', qty, deliveryDate: '2026-12-20', priority: 'P2', notes: '', dispatchedQty: 0, ...extra });
const runLine = (color: string, meters: number) => ({ lineId: 'ln_2_' + color, kind: 'running', fabricType: 'Cotton', color, printDirection: 'Straight', meters, deliveryDate: '', priority: '', notes: '', dispatchedQty: 0 });

const FREIGHT_HEAD = ['Date', 'Order / Shipment No', 'Mode', 'Carrier', 'Cartons', 'Weight kg', 'Pieces', 'Freight', 'Currency', 'Notes'];

export const ordersGroup: Group = {
  people: [
    { email: 'ppc@lab.test', label: 'PPC person (section Flow / PPC)', perms: { replTabs: ['flppc'] } },
    { email: 'vorder@lab.test', label: 'Vendor-order approver (Approve vendor order requests)', perms: { vreqApprove: true } },
    { email: 'sales@lab.test', label: 'Sales-order approver (Can approve sales orders)', perms: { soApprove: true } },
    { email: 'accept@lab.test', label: 'Delivery acceptor (Can accept printer deliveries)', perms: { vlogAccept: true } },
    { email: 'rates@lab.test', label: 'Rate approver (Approve vendor rates)', perms: { rateApprove: true } },
    { email: 'prod@lab.test', label: 'Production editor (Can edit production entries)', perms: { prodEdit: true } },
    { email: 'proj@lab.test', label: 'Projection editor (Change monthly projections)', perms: { replProj: true } },
    { email: 'shop@lab.test', label: 'Shopify orders person (section Shopify Orders)', perms: { replTabs: ['shop'] } },
    { email: 'article@lab.test', label: 'Article Review + Top ASIN person (sections article, top)', perms: { replTabs: ['article', 'top'] } },
    { email: 'pa@lab.test', label: 'Production / Karigar Analysis person (section pa)', perms: { replTabs: ['pa'] } },
    { email: 'reports@lab.test', label: 'Reports person (section rep only: pieces, no rupees)', perms: { replTabs: ['rep'] } },
  ],
  seed: {
    // PPC plans
    'pt_ppc/PO-2__SKU-B': { ...ppcPlan({ orderNo: 'PO-2', sku: 'SKU-B', fabric: { name: 'Silk', perPc: 2.5, metres: 25 } }), at: OLD_AT, firstAt: OLD_AT, lotAt: OLD_AT, by: 'other@lab.test' },

    // vendors (one record each, so a list of them is rebuilt as the real one is) and vendor orders
    'pt_masters/vendor/labv1': { code: 'V1', name: 'Shree Prints', desc: 'Shree Prints Jaipur', email: 'Shree@Mail.com', active: true },
    'pt_masters/vendor/labv9': { code: 'V9', name: 'Old Printer', active: false },
    'pt_salesOrders/so1': { status: 'approved', lines: [{ sku: 'CUS-1', qty: 10 }] },
    'pt_vendorOrders/V2/vpo_old': { id: 'vpo_old', orderNo: 'VPO-261201-001', vendorName: 'Other', service: 'Block print', orderType: 'cut', status: 'Placed',
      lines: [{ kind: 'cut', sku: 'CUS-1', qty: 4 }, { kind: 'cut', sku: 'CUS-1', qty: 99, cancelled: true }] },
    'pt_vendorOrders/V3/vpo_blue': { id: 'vpo_blue', orderNo: 'VPO-261202-001', vendorName: 'Blue House', service: 'Block print', orderType: 'running', status: 'Placed',
      lines: [{ kind: 'running', fabricType: 'Cotton', color: 'Blue', printDirection: 'Straight', meters: 5 }] },

    // accept printer delivery: an ordinary order (10 pcs ordered, 6 + 5 claimed) and a Production-flow one
    'pt_vendorOrders/V1/vpo_1': { id: 'vpo_1', orderNo: 'VPO-261201-002', vendorCode: 'V1', status: 'Placed', vendorSent: true,
      lines: [{ sku: 'S1', qty: 10, kind: 'cut', shopOrderNo: 'shp-9', deliveries: [{ qty: 6, at: 'x' }, { qty: 5, at: 'y' }] }] },
    'pt_vendorOrders/V1/vpo_2': { id: 'vpo_2', orderNo: 'VPO-261201-003', vendorCode: 'V1', status: 'Placed', demandSource: 'ppc',
      lines: [{ sku: 'S1', qty: 10, kind: 'cut', deliveries: [{ qty: 6, at: 'x' }] }] },

    // approve a vendor request: one waiting normally, one whose order was already sent by an earlier try, one cancelled, one for a retired printer
    'pt_vendorOrderReqs/vrq2': { id: 'vrq2', reqNo: 'VRQ-12', status: 'pending', vendorCode: 'V1', vendorName: 'Shree Prints', service: 'Block print', orderType: 'cut', requestedBy: 'buyer@lab.test', notes: 'rush',
      lines: [{ sku: 'RPC1', qty: 10 }, { sku: 'RPC3', qty: 7 }] },
    'pt_vendorOrders/V1/vpo_vrq2': { id: 'vpo_vrq2', orderNo: 'VPO-261120-ABC', vendorCode: 'V1', status: 'Placed', orderType: 'cut', lines: [{ sku: 'RPC1', qty: 10 }, { sku: 'RPC3', qty: 7 }] },
    'pt_vendorOrderReqs/vrq3': { id: 'vrq3', reqNo: 'VRQ-13', status: 'cancelled', vendorCode: 'V1', service: 'Block print', orderType: 'cut', lines: [{ sku: 'RPC1', qty: 3 }] },
    'pt_vendorOrderReqs/vrq4': { id: 'vrq4', reqNo: 'VRQ-14', status: 'pending', vendorCode: 'V9', service: 'Block print', orderType: 'cut', lines: [{ sku: 'RPC1', qty: 3 }] },
    'pt_vendorOrderReqs/vrq5': { id: 'vrq5', reqNo: 'VRQ-15', status: 'pending', vendorCode: 'V1', vendorName: 'Shree Prints', service: 'Block print', orderType: 'cut', requestedBy: 'buyer@lab.test', notes: 'new',
      lines: [{ sku: 'RPC1', qty: 10 }, { sku: 'RPC3', qty: 7 }] },
    'pt_vendorOrderReqs/vrq6': { id: 'vrq6', reqNo: 'VRQ-16', status: 'pending', vendorCode: 'V9', service: 'Block print', orderType: 'cut', lines: [{ sku: 'RPC1', qty: 3 }] },
    'pt_vendorOrderReqs/vrq7': { id: 'vrq7', reqNo: 'VRQ-17', status: 'pending', vendorCode: 'V1', service: 'Block print', orderType: 'cut', lines: [{ sku: 'RPC1', qty: 3, cancelled: true }] },
    'pt_vendorOrders/V9/vpo_vrq4':{ id: 'vpo_vrq4', orderNo: 'VPO-261110-XYZ', vendorCode: 'V9', status: 'Placed', lines: [{ sku: 'RPC1', qty: 3 }] },

    // sales orders: one waiting, one cancelled, one with a line that has no delivery date
    'pt_salesOrders/SO-101': { _id: 'SO-101', channel: 'ONL', buyerName: 'Meera', orderDate: '2026-11-20', status: 'pending',
      lines: [{ sku: 'rpc1', qty: 10, deliveryDate: '2026-12-10' }, { sku: 'RPC1', qty: 5, deliveryDate: '2026-12-12' }, { sku: 'RPC2', qty: 4 }] },
    'pt_salesOrders/SO-102': { _id: 'SO-102', channel: 'ONL', buyerName: 'Kiran', orderDate: '2026-11-21', status: 'cancelled', lines: [{ sku: 'RPC1', qty: 2, deliveryDate: '2026-12-10' }] },
    'pt_salesOrders/SO-103': { _id: 'SO-103', channel: 'ONL', buyerName: 'Dev', orderDate: '2026-11-22', status: 'pending', lines: [{ sku: 'RPC1', qty: 6 }, { sku: 'RPC2', qty: 3 }] },
    'pt_masterDB/lab_rpc1': { sku: 'RPC1', articleType: 'Cushion', subtype: 'Square', color: 'Blue', size: '16x16' },

    // due receive: a challan with 20 pieces out, and one already closed
    'pt_flowChallans/RFD-202612-001': { no: 'RFD-202612-001', date: '2026-12-02', orderNo: 'PO-1', orders: ['PO-1'], vendor: { code: 'P1', name: 'Printer One' }, at: OLD_AT, by: 'ppc@lab.test',
      lines: [{ key: 'PO-1__SKU_A', sku: 'SKU-A', item: '', print: { kind: 'sku' }, extras: [], fabric: 'Cotton', pcs: 20, metres: 50 }] },
    'pt_flowChallans/RFD-202612-002': { no: 'RFD-202612-002', date: '2026-12-01', orderNo: 'PO-9', orders: ['PO-9'], vendor: { code: 'P1', name: 'Printer One' }, at: OLD_AT, by: 'ppc@lab.test',
      closed: { at: OLD_AT, by: 'ppc@lab.test', why: 'all received' },
      lines: [{ key: 'PO-9__SKU_Z', sku: 'SKU-Z', item: '', print: { kind: 'sku' }, extras: [], fabric: 'Cotton', pcs: 5, metres: 10 }] },

    // freeze a payout: October's first half already frozen (so it can be re-opened)
    'pt_payoutFreezes/Company Contractor|2026-10': { frozen: { '1': true }, periods: { '1': [{ empName: 'Asha', articleType: 'Bedsheet', subtype: 'Fitted', size: 'K', recvPcs: 3, rate: 10, amount: 30 }] },
      meta: { '1': { by: 'admin@lab.test', at: OLD_AT, lines: 1, pieces: 3, amount: 30 } } },

    // printer rates: four waiting, one approved already
    'pt_printerRates/1': { vendor: 'VND001', service: 'Stitching', rate: 12, status: 'Pending', addedAt: 't' },
    'pt_printerRates/2': { vendor: 'VND001', service: 'Printing', rate: 8, status: 'Pending', addedAt: 't' },
    'pt_printerRates/3': { vendor: 'VND002', service: 'Printing', rate: 9.5, status: 'Pending', addedAt: 't' },
    'pt_printerRates/4': { vendor: 'VND002', service: 'Stitching', rate: 11, status: 'Approved', addedAt: 't', approvedBy: 'admin@lab.test', approvedAt: OLD_AT },
    'pt_printerRates/5': { vendor: 'VND003', service: 'Printing', rate: 99, status: 'Pending', addedAt: 't' },

    // pay rates (article, subtype, size, applies to, rate, commission); a rate list is what the reports use too
    pt_rateList: [['Bedsheet', 'Fitted', 'K', 'Company Contractor', 5.5, 'NA']],

    // extra hours: a November entry in a month that is frozen
    'pt_extraHours/eh_lab_nov': { id: 'eh_lab_nov', date: '2026-11-10', empName: 'Asha', department: 'Stitching', hours: 2, fromTime: '18:00', toTime: '20:00', remarks: 'sample',
      status: 'pending', enteredBy: 'hr@lab.test', enteredByName: 'hr@lab.test', enteredAt: '2026-11-10T13:00:00.000Z', authorizedBy: '', authorizedByName: '', authorizedAt: '' },
    'pt_ehFreezes/2026-11': { at: OLD_AT, by: 'admin@lab.test' },

    // projections
    'rp_projOverride/RPC1|2026-11': { value: 100, by: 'x@lab.test', at: OLD_AT },
    'rp_projOverride/RPC2|2026-11': { value: 40, by: 'x@lab.test', at: OLD_AT },

    // purchase order
    'rp_po/po_seed1': { brand: 'SP', supplier: 'Sun Textiles', mode: 'sea', orderDate: '2026-11-20', eta: '2026-12-30', priority: 'medium', status: 'ordered', note: '',
      lines: [{ sku: 'RPC1', subcat: '', color: '', size: '', airQty: 0, seaQty: 100, qty: 100 }], by: 'x@lab.test', at: '2026-11-20T06:00:00.000Z', req: 'seedreq' },

    // replenishment
    'rp_hidden/OLD-1': { value: true, by: 'x@lab.test', at: OLD_AT },
    'rp_hidden/OLD-2': { value: true, by: 'x@lab.test', at: OLD_AT },

    // Shopify marks
    'so_marks/555': { mcfId: 'MCF-1', mcfAt: 'earlier', s: 'packed' },
    'so_skumeta/Q-1': { loc: 'A.1', hs: '63014000', by: 'z@lab.test', at: OLD_AT },

    // the Job Work Register for the reports: Asha issued 20 on 2 Dec, 18 came back on 4 Dec (2 rejected)
    'pt_baseData/bd_lab1': { id: 'bd_lab1', empName: 'Asha', empType: 'Company Contractor', articleType: 'Bedsheet', articleSubtype: 'Fitted', size: 'K',
      issueDate: '02/12/2026, 10:00', issuePieces: 20, receivingDate: '04/12/2026, 17:00', receivedPieces: 18, rejectionPieces: 2 },
    'pt_baseData/bd_lab2': { id: 'bd_lab2', empName: 'Ravi', empType: 'Company Contractor', articleType: 'Bedsheet', articleSubtype: 'Fitted', size: 'K',
      issueDate: '03/12/2026, 10:00', issuePieces: 12, receivingDate: '', receivedPieces: 0, rejectionPieces: 0 },
    'pt_cuttingData/cd_lab1': { cutDate: '01/12/2026, 11:00', pieces: 40 },
    'pt_pressInventory/pi_lab1': { entryDate: '05/12/2026, 12:00', pieces: 15 },
  },
  presets: [
    /* ───────── Sales and vendor orders ───────── */
    { g: G1, t: 'PPC plan — raise one line', a: 'ppc-plan', who: 'ppc@lab.test', d: 'Plan line PO-1 / SKU.A (cotton, printer P1, ready 22 Dec) and reserve 40 buttons. Should save the plan and the reservation. (A print order with it needs the number counter, which the lab does not have, so none is sent.)',
      b: { requestId: rid, lines: [ppcLine({ reserve: { BTN: 40 } })] } },
    { g: G1, t: 'PPC plan — raise a line with a NEW print order', a: 'ppc-plan', who: 'ppc@lab.test', d: 'Plan PO-1 / SKU.A and send 25 m to printer P1 as a new print order. Should save the plan and a print order numbered PRN-…-001.',
      b: { requestId: rid, lines: [ppcLine()], printNew: [{ orderNo: 'PO-1', printer: { code: 'P1', name: 'Printer One' }, items: { 'PO-1__SKU_A': { sku: 'SKU.A', unit: 'm', metres: 25 } } }] } },
    { g: G1, t: 'PPC plan — re-plan a line (fabric changed)', a: 'ppc-plan', who: 'ppc@lab.test', d: 'PO-2 / SKU-B was planned in Silk by somebody else; the page showed that plan, you change it to Cotton. Should save and record the change.',
      b: { requestId: rid, lines: [ppcLine({ key: 'PO-2__SKU-B', orderNo: 'PO-2', sku: 'sku-b', plan: ppcPlan({ orderNo: 'PO-2', sku: 'SKU-B' }), expectAt: OLD_AT })] } },
    { g: G1, t: 'PPC plan — somebody saved it meanwhile', a: 'ppc-plan', who: 'ppc@lab.test', d: 'The page thought PO-2 / SKU-B had no plan, but another person saved one. Must be refused: “changed by someone else”, nothing written.',
      b: { requestId: rid, lines: [ppcLine({ key: 'PO-2__SKU-B', orderNo: 'PO-2', sku: 'sku-b', plan: ppcPlan({ orderNo: 'PO-2', sku: 'SKU-B' }), expectAt: null })] } },
    { g: G1, t: 'PPC plan — no Ready date', a: 'ppc-plan', who: 'ppc@lab.test', d: 'A plan with no Ready date. Must be refused with “When is it ready?”.',
      b: { requestId: rid, lines: [ppcLine({ plan: ppcPlan({ dates: {} }) })] } },
    { g: G1, t: 'PPC plan — a person without the PPC page', a: 'ppc-plan', who: 'hr@lab.test', d: 'HR has no Flow / PPC section. Must be refused for the missing right.',
      b: { requestId: rid, lines: [ppcLine()] } },

    { g: G1, t: 'Place a vendor order', a: 'place-vendor-order', who: 'vorder@lab.test', d: 'Send 2 pieces of CUS-1 and a brand-new custom SKU NEW-9 for stitching to Shree Prints. Should take the next VPO number, save the order, the vendor login and the custom SKU.',
      b: { requestId: rid, vendorCode: 'V1', channel: 'Amazon', service: 'Stitching', kind: 'cut', notes: 'rush', lines: [cutLine('CUS-1', 2), cutLine('NEW-9', 1, { customNew: true })] } },
    { g: G1, t: 'Place a vendor order — printer cap exceeded', a: 'place-vendor-order', who: 'vorder@lab.test', d: 'Cut pieces of CUS-1 for a printer: 4 already with printers, approved demand is 10, so 8 more goes over the 10% cap. Must be refused. (A good order needs the number counter, which the lab does not have.)',
      b: { requestId: rid, vendorCode: 'V1', channel: 'Amazon', service: 'Block print', kind: 'cut', notes: 'rush', lines: [cutLine('CUS-1', 8)] } },
    { g: G1, t: 'Place a vendor order — same colour already out', a: 'place-vendor-order', who: 'vorder@lab.test', d: 'Blue cotton is already on an open printing order at another printer. Must be refused until you say yes to place it again.',
      b: { requestId: rid, vendorCode: 'V1', channel: 'Amazon', service: 'Block print', kind: 'running', lines: [runLine('blue', 3)] } },
    { g: G1, t: 'Place a vendor order — retired printer', a: 'place-vendor-order', who: 'vorder@lab.test', d: 'V9 is not active in the vendor master. Must be refused.',
      b: { requestId: rid, vendorCode: 'V9', channel: 'Amazon', service: 'Stitching', kind: 'cut', lines: [cutLine('CUS-2', 1)] } },
    { g: G1, t: 'Place a vendor order — no right', a: 'place-vendor-order', who: 'hr@lab.test', d: 'HR may not place vendor orders (needs “Approve vendor order requests”). Must be refused.',
      b: { requestId: rid, vendorCode: 'V1', channel: 'Amazon', service: 'Stitching', kind: 'cut', lines: [cutLine('CUS-2', 1)] } },

    { g: G1, t: 'Accept a printer delivery', a: 'accept-printer-delivery', who: 'accept@lab.test', d: 'Accept the first delivery (6 pieces) of order vpo_1: the line is recounted (11 so far) and the sales order SHP-9 is stamped on it.',
      b: { requestId: rid, items: [{ vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 0, kept: 6 }] } },
    { g: G1, t: 'Accept a delivery — more came than claimed, no note', a: 'accept-printer-delivery', who: 'accept@lab.test', d: '6 were claimed and 9 came in. Must be refused until the challan number or reason is written in the note.',
      b: { requestId: rid, items: [{ vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 0, kept: 9 }] } },
    { g: G1, t: 'Accept a delivery — Production-flow order', a: 'accept-printer-delivery', who: 'accept@lab.test', d: 'vpo_2 is a Production-flow order: it is received on its RFD challan, not here. Must be refused.',
      b: { requestId: rid, items: [{ vendorCode: 'V1', orderId: 'vpo_2', li: 0, di: 0, kept: 6 }] } },
    { g: G1, t: 'Accept a delivery — no right', a: 'accept-printer-delivery', who: 'hr@lab.test', d: 'HR has no “Can accept printer deliveries”. Must be refused.',
      b: { requestId: rid, items: [{ vendorCode: 'V1', orderId: 'vpo_1', li: 0, di: 0, kept: 6 }] } },

    { g: G1, t: 'Approve a sales order', a: 'approve-sales-order', who: 'sales@lab.test', d: 'Approve SO-101 with one delivery date, 15 Dec. Should mark it approved and add two order-book rows (RPC1 = 15, RPC2 = 4).',
      b: { requestId: rid, orderId: 'SO-101', mode: 'complete', date: '2026-12-15', remarks: 'ok' } },
    { g: G1, t: 'Approve a sales order — a cancelled one', a: 'approve-sales-order', who: 'sales@lab.test', d: 'SO-102 is cancelled. Must be refused.',
      b: { requestId: rid, orderId: 'SO-102', mode: 'complete', date: '2026-12-15' } },
    { g: G1, t: 'Approve a sales order — lines without dates', a: 'approve-sales-order', who: 'sales@lab.test', d: 'Using “the date on each line”, but SO-103 has lines with no date. Must be refused.',
      b: { requestId: rid, orderId: 'SO-103', mode: 'lines' } },
    { g: G1, t: 'Approve a sales order — no right', a: 'approve-sales-order', who: 'hr@lab.test', d: 'HR cannot approve sales orders. Must be refused.',
      b: { requestId: rid, orderId: 'SO-101', mode: 'complete', date: '2026-12-15' } },

    { g: G1, t: 'Approve a vendor request (new order)', a: 'approve-vendor-order', who: 'vorder@lab.test', d: 'Request vrq5 is waiting. Approve it: takes the next VPO number, writes the order, the vendor login and marks the request approved.',
      b: { requestId: rid, reqId: 'vrq5', note: 'ok' } },
    { g: G1, t: 'Approve a vendor request — retired printer (nothing sent yet)', a: 'approve-vendor-order', who: 'vorder@lab.test', d: 'Request vrq6 asks for printer V9, who is not active, and no order exists. Must be refused (a number may be used up, nothing is saved).',
      b: { requestId: rid, reqId: 'vrq6' } },
    { g: G1, t: 'Approve a vendor request — no lines left', a: 'approve-vendor-order', who: 'vorder@lab.test', d: 'Request vrq7 has only a cancelled line. Must be refused.',
      b: { requestId: rid, reqId: 'vrq7' } },
    { g: G1, t: 'Approve a vendor request (order already sent once)', a: 'approve-vendor-order', who: 'vorder@lab.test', d: 'Request vrq2 is still “pending” but its order VPO-261120-ABC was already sent by an earlier try. Should only mark the request approved; the order keeps its number. (A brand-new order needs the number counter, which the lab does not have.)',
      b: { requestId: rid, reqId: 'vrq2', note: 'ok' } },
    { g: G1, t: 'Approve a vendor request — already cancelled', a: 'approve-vendor-order', who: 'vorder@lab.test', d: 'Request vrq3 is cancelled, not waiting. Must be refused.',
      b: { requestId: rid, reqId: 'vrq3' } },
    { g: G1, t: 'Approve a vendor request — retired printer', a: 'approve-vendor-order', who: 'vorder@lab.test', d: 'Request vrq4 was asked for printer V9, who is not active any more. Must be refused.',
      b: { requestId: rid, reqId: 'vrq4' } },
    { g: G1, t: 'Approve a vendor request — no right', a: 'approve-vendor-order', who: 'hr@lab.test', d: 'HR has no “Approve vendor order requests”. Must be refused.',
      b: { requestId: rid, reqId: 'vrq2' } },

    { g: G1, t: 'Make an RFD challan', a: 'rfd-challan', who: 'ppc@lab.test', d: 'A challan to Printer One for 10 pieces / 25 m of PO-1 SKU-A. Should take the next RFD number and write the challan and the line mark. Press it twice with the same request (Reset not pressed, same request id): the second answer must be the same challan, nothing written twice.',
      b: { requestId: rid, date: today, orderNo: 'PO-1', vendor: { code: 'P1', name: 'Printer One' }, lines: [{ key: 'PO-1__SKU_A', sku: 'SKU-A', pcs: 10, metres: 25, fabric: 'Cotton' }] } },
    { g: G1, t: 'Make an RFD challan — dated in the future', a: 'rfd-challan', who: 'ppc@lab.test', d: 'A challan dated 2099-01-01. Must be refused: not after today. (A good challan needs the number counter, which the lab does not have.)',
      b: { requestId: rid, date: '2099-01-01', orderNo: 'PO-1', vendor: { code: 'P1', name: 'Printer One' }, lines: [{ key: 'PO-1__SKU_A', sku: 'SKU-A', pcs: 10, metres: 25, fabric: 'Cotton' }] } },
    { g: G1, t: 'Make an RFD challan — nothing to send', a: 'rfd-challan', who: 'ppc@lab.test', d: 'A line with 0 pieces and 0 metres. Must be refused.',
      b: { requestId: rid, date: today, orderNo: 'PO-1', vendor: { code: 'P1', name: 'Printer One' }, lines: [{ key: 'PO-1__SKU_A', sku: 'SKU-A', pcs: 0, metres: 0 }] } },

    { g: G1, t: 'Due receive — printed goods back', a: 'due-receive', who: 'ppc@lab.test', d: '10 of the 20 pieces on challan RFD-202612-001 come back today. Should add a receipt; the challan stays open.',
      b: { requestId: rid, typedDate: today, note: 'first lot', receipts: [{ no: 'RFD-202612-001', items: { 'PO-1__SKU_A': 10 } }] } },
    { g: G1, t: 'Due receive — more than was given', a: 'due-receive', who: 'ppc@lab.test', d: '99 pieces on a challan that gave 20. Must be refused.',
      b: { requestId: rid, typedDate: today, receipts: [{ no: 'RFD-202612-001', items: { 'PO-1__SKU_A': 99 } }] } },
    { g: G1, t: 'Due receive — challan already closed', a: 'due-receive', who: 'ppc@lab.test', d: 'RFD-202612-002 is closed (everything is in). Must be refused.',
      b: { requestId: rid, typedDate: today, receipts: [{ no: 'RFD-202612-002', items: { 'PO-9__SKU_Z': 1 } }] } },

    /* ───────── Printer rates and pay ───────── */
    { g: G2, t: 'Freeze a payout half', a: 'freeze-payout', who: 'admin@lab.test', d: 'Freeze the first half of November for Company Contractors with two live rows. Should write the frozen record with its totals (5 pieces, 41).',
      b: { requestId: rid, kind: 'cc', yr: 2026, mo: 11, per: 1, on: true, rows: [
        { empName: 'Asha', articleType: 'Bedsheet', subtype: 'Fitted', size: 'K', recvPcs: 3, rate: 10, amount: 30 },
        { empName: 'Ravi', articleType: 'Bedsheet', subtype: 'Fitted', size: 'K', recvPcs: 2, rate: 5.5, amount: 11 }] } },
    { g: G2, t: 'Re-open a frozen half', a: 'freeze-payout', who: 'admin@lab.test', d: 'Re-open the first half of October (the only frozen half). The frozen record goes away.',
      b: { requestId: rid, kind: 'cc', yr: 2026, mo: 10, per: 1, on: false } },
    { g: G2, t: 'Freeze — vendor lines with no rate', a: 'freeze-payout', who: 'admin@lab.test', d: 'A vendor line has no approved rate; freezing it would settle the work at nothing. Must be refused.',
      b: { requestId: rid, kind: 'vpay', yr: 2026, mo: 11, per: 2, on: true, rows: [{ key: 'k1', vendorCode: 'V1', vendor: 'Vend', run: 'R1', unit: 'pcs', what: 'Stitch', rate: null, amount: 0 }] } },
    { g: G2, t: 'Freeze — not an admin', a: 'freeze-payout', who: 'hr@lab.test', d: 'Only an admin may freeze a period. Must be refused.',
      b: { requestId: rid, kind: 'cc', yr: 2026, mo: 11, per: 1, on: true, rows: [{ empName: 'Asha', articleType: 'Bedsheet', subtype: 'Fitted', size: 'K', recvPcs: 3, rate: 10, amount: 30 }] } },

    { g: G2, t: 'Approve a printer rate', a: 'decide-printer-rate', who: 'rates@lab.test', d: 'Rate 1 (VND001, Stitching, 12) is waiting. Approve it: status Approved, your name and time on it.',
      b: { requestId: rid, key: '1', ok: true } },
    { g: G2, t: 'Refuse a printer rate with a reason', a: 'decide-printer-rate', who: 'rates@lab.test', d: 'Rate 2 refused with the reason “too high”. Status Refused, reason kept.',
      b: { requestId: rid, key: '2', ok: false, why: 'too high' } },
    { g: G2, t: 'Decide a rate that is already approved', a: 'decide-printer-rate', who: 'rates@lab.test', d: 'Rate 4 is already approved. Must be refused: “already approved”.',
      b: { requestId: rid, key: '4', ok: true } },
    { g: G2, t: 'Decide a rate — no right', a: 'decide-printer-rate', who: 'hr@lab.test', d: 'HR cannot approve vendor rates. Must be refused.',
      b: { requestId: rid, key: '1', ok: true } },

    { g: G2, t: 'Approve all waiting printer rates', a: 'approve-all-printer-rates', who: 'rates@lab.test', d: 'Approve rates 2 and 3 together, and 4 which is already approved. Should approve 2 and 3 and skip 4.',
      b: { requestId: rid, keys: ['2', '3', '4'] } },
    { g: G2, t: 'Approve all — nothing listed', a: 'approve-all-printer-rates', who: 'rates@lab.test', d: 'An empty list. Must be refused.',
      b: { requestId: rid, keys: [] } },
    { g: G2, t: 'Delete a printer rate', a: 'delete-printer-rate', who: 'rates@lab.test', d: 'Delete rate 5. The row goes away.',
      b: { requestId: rid, key: '5' } },
    { g: G2, t: 'Delete a rate that is gone', a: 'delete-printer-rate', who: 'rates@lab.test', d: 'Rate 99 is not in the list. Must be refused.',
      b: { requestId: rid, key: '99' } },

    { g: G2, t: 'Add a pay rate', a: 'save-pay-rate', who: 'admin@lab.test', d: 'A new Company Contractor rate: Cushion / Square / 16x16 at 3.25. Should append it to the rate list.',
      b: { requestId: rid, op: 'add', at: 'Cushion', sub: 'Square', size: '16x16', for: 'Company Contractor', rate: 3.25, comm: '' } },
    { g: G2, t: 'Add a pay rate — one already exists', a: 'save-pay-rate', who: 'admin@lab.test', d: 'Bedsheet / Fitted / K for Company Contractor already has a rate. Must be refused (a second one would never be used).',
      b: { requestId: rid, op: 'add', at: 'Bedsheet', sub: 'Fitted', size: 'K', for: 'Company Contractor', rate: 6 } },
    { g: G2, t: 'Add a pay rate — not an admin', a: 'save-pay-rate', who: 'hr@lab.test', d: 'Pay rates are admin only. Must be refused for HR.',
      b: { requestId: rid, op: 'add', at: 'Cushion', sub: 'Square', size: '16x16', for: 'Company Contractor', rate: 3.25 } },

    { g: G2, t: 'Edit extra hours', a: 'edit-extra-hours', who: 'hr@lab.test', d: 'Ravi’s extra hours eh_seed1 become 18:00–21:00 (3 hours). Should save with your name as editor.',
      b: { requestId: rid, id: 'eh_seed1', from: '18:00', to: '21:00', remarks: 'ran late' } },
    { g: G2, t: 'Edit extra hours — frozen month', a: 'edit-extra-hours', who: 'hr@lab.test', d: 'Asha’s November entry sits in a frozen month. Must be refused.',
      b: { requestId: rid, id: 'eh_lab_nov', from: '18:00', to: '21:00' } },
    { g: G2, t: 'Edit extra hours — no HR screen', a: 'edit-extra-hours', who: 'store@lab.test', d: 'The Store person has no Finance & HR screen. Must be refused.',
      b: { requestId: rid, id: 'eh_seed1', from: '18:00', to: '21:00' } },

    /* ───────── Purchase orders ───────── */
    { g: G3, t: 'Add a purchase order', a: 'purchase-orders', who: 'repl@lab.test', d: 'A new PO to Maple Mills (air, high priority, 50 pieces of RPC2). Should add one record.',
      b: { requestId: rid, op: 'add', values: { brand: 'SP', supplier: 'Maple Mills', mode: 'air', orderDate: '2026-12-05', eta: '2026-12-20', priority: 'high', status: 'ordered', note: '', lines: [{ sku: 'RPC2', airQty: 50, seaQty: 0 }] } } },
    { g: G3, t: 'Log a follow-up on a purchase order', a: 'purchase-orders', who: 'repl@lab.test', d: 'A follow-up note on Sun Textiles’ PO. Saved on its own line; the PO itself is not rewritten.',
      b: { requestId: rid, op: 'followup', id: 'po_seed1', date: '2026-12-10', note: 'asked for a new ship date' } },
    { g: G3, t: 'Edit a purchase order — somebody changed it', a: 'purchase-orders', who: 'repl@lab.test', d: 'You opened the PO when it was saved on 1 Nov, but it was saved again on 20 Nov. Must be refused: “changed by someone else”.',
      b: { requestId: rid, op: 'edit', id: 'po_seed1', was: '2026-11-01T00:00:00.000Z', values: { brand: 'SP', supplier: 'Sun Textiles', mode: 'sea', orderDate: '2026-11-20', eta: '2026-12-30', priority: 'high', status: 'ordered', lines: [{ sku: 'RPC1', seaQty: 100 }] } } },
    { g: G3, t: 'Add a purchase order — no Replenishment section', a: 'purchase-orders', who: 'hr@lab.test', d: 'HR has no Replenishment section. Must be refused.',
      b: { requestId: rid, op: 'add', values: { brand: 'SP', supplier: 'Maple Mills', mode: 'air', orderDate: '2026-12-05', eta: '2026-12-20', priority: 'high', status: 'ordered', lines: [{ sku: 'RPC2', airQty: 50 }] } } },
    { g: G3, t: 'Add a purchase order — delivery before order', a: 'purchase-orders', who: 'repl@lab.test', d: 'Delivery date 1 Dec is before the order date 5 Dec. Must be refused.',
      b: { requestId: rid, op: 'add', values: { brand: 'SP', supplier: 'Maple Mills', mode: 'air', orderDate: '2026-12-05', eta: '2026-12-01', priority: 'high', status: 'ordered', lines: [{ sku: 'RPC2', airQty: 50 }] } } },

    { g: G3, t: 'Projection — set one cell', a: 'proj-overrides', who: 'proj@lab.test', d: 'Type 500 as the December projection of RPC1. Should write one row.',
      b: { requestId: rid, op: 'set-cell', sku: 'rpc1', month: '2026-12', value: 500 } },
    { g: G3, t: 'Projection — upload several cells', a: 'proj-overrides', who: 'proj@lab.test', d: 'An upload of two cells. Should write both.',
      b: { requestId: rid, op: 'set-many', cells: [{ sku: 'RPC1', month: '2026-12', value: 300 }, { sku: 'RPC3', month: '2026-12', value: 120 }] } },
    { g: G3, t: 'Projection — clear a month', a: 'proj-overrides', who: 'proj@lab.test', d: 'Clear every typed projection of November (two rows go).',
      b: { requestId: rid, op: 'clear-month', month: '2026-11' } },
    { g: G3, t: 'Projection upload — a fraction', a: 'proj-overrides', who: 'proj@lab.test', d: '12.5 pieces. Must be refused with the bad line named, nothing saved.',
      b: { requestId: rid, op: 'set-many', cells: [{ sku: 'RPC1', month: '2026-12', value: 12.5 }] } },
    { g: G3, t: 'Projection — no right', a: 'proj-overrides', who: 'repl@lab.test', d: 'The Replenishment person lacks “Change monthly projections”. Must be refused.',
      b: { requestId: rid, op: 'set-cell', sku: 'RPC1', month: '2026-12', value: 500 } },

    /* ───────── Replenishment (other ops of repl-status) ───────── */
    { g: G4, t: 'Production log note', a: 'repl-status', who: 'article@lab.test', d: 'Add a dated note to the production log of SKU AB-1 (newest first, your name on it).',
      b: { requestId: rid, op: 'prod-log', sku: 'ab-1', note: 'printing done, stitching started' } },
    { g: G4, t: 'Minutes-of-meeting note', a: 'repl-status', who: 'article@lab.test', d: 'Add a dated, timed note to the minutes of meeting of SKU AB-1.',
      b: { requestId: rid, op: 'mom-log', sku: 'ab-1', note: 'agreed to push 200 pieces' } },
    { g: G4, t: 'Remark', a: 'repl-status', who: 'article@lab.test', d: 'Set the remark of AB-1 (stored under the upper-case SKU).',
      b: { requestId: rid, op: 'remark', sku: 'ab-1', value: 'check zip colour' } },
    { g: G4, t: 'Priority', a: 'repl-status', who: 'article@lab.test', d: 'Set the priority of AB-1 to P2 (“2” is read as P2).',
      b: { requestId: rid, op: 'priority', sku: 'ab-1', value: '2' } },
    { g: G4, t: 'Required quantity', a: 'repl-status', who: 'article@lab.test', d: 'Type 250 as the required quantity of AB-1.',
      b: { requestId: rid, op: 'req-qty', sku: 'ab-1', value: '250' } },
    { g: G4, t: 'Hide SKUs', a: 'repl-status', who: 'repl@lab.test', d: 'Hide two SKUs (one is pasted twice, one is already hidden). Should hide the new one only.',
      b: { requestId: rid, op: 'hide', skus: ['new-1', 'NEW-1', 'old-1'] } },
    { g: G4, t: 'Unhide all', a: 'repl-status', who: 'repl@lab.test', d: 'Bring back every hidden SKU (two are hidden).',
      b: { requestId: rid, op: 'unhide-all' } },
    { g: G4, t: 'Priority — wrong screen', a: 'repl-status', who: 'repl@lab.test', d: 'The Replenishment person has the “repl” section, but priority belongs to Article Review. Must be refused.',
      b: { requestId: rid, op: 'priority', sku: 'ab-1', value: 'P1' } },
    { g: G4, t: 'Required quantity — not a whole number', a: 'repl-status', who: 'article@lab.test', d: '“lots” is not a quantity. Must be refused.',
      b: { requestId: rid, op: 'req-qty', sku: 'ab-1', value: 'lots' } },

    /* ───────── Shopify marks ───────── */
    { g: G5, t: 'Units to send for an order line', a: 'shopify-marks', who: 'shop@lab.test', d: 'Order 555, SKU Q-1: ordered 4 but send 2. Saved on the order’s row; the Amazon mark already there stays.',
      b: { requestId: rid, op: 'qty', orderId: '555', sku: 'q-1', value: 2, ordered: 4 } },
    { g: G5, t: 'SKU note — GST', a: 'shopify-marks', who: 'shop@lab.test', d: 'Set GST 5 for Q-1; its bin and HS code stay.',
      b: { requestId: rid, op: 'skuMeta', sku: 'q-1', field: 'gst', value: '5' } },
    { g: G5, t: 'Amazon stock report', a: 'shopify-marks', who: 'shop@lab.test', d: 'Save Ridhi’s Amazon stock: two SKUs. Each SKU gets its own row.',
      b: { requestId: rid, op: 'stock', brand: 'SP', map: { RCNBmix: 5, 'A-1': 0 } } },
    { g: G5, t: 'Shopify marks — no Shopify screen', a: 'shopify-marks', who: 'hr@lab.test', d: 'HR has none of the Shopify screens. Must be refused.',
      b: { requestId: rid, op: 'qty', orderId: '555', sku: 'q-1', value: 2, ordered: 4 } },
    { g: G5, t: 'SKU note — GST out of range', a: 'shopify-marks', who: 'shop@lab.test', d: 'GST 40 is not between 0 and 28. Must be refused.',
      b: { requestId: rid, op: 'skuMeta', sku: 'q-1', field: 'gst', value: 40 } },

    /* ───────── Reports ───────── */
    { g: G6, t: 'Headcount box (week)', a: 'report-saves-a', who: 'prod@lab.test', d: 'Type 12 as the headcount of “Asha Team” for the week of 7 Dec.',
      b: { requestId: rid, op: 'heads', week: '2026-12-07', name: 'Asha Team', value: 12 } },
    { g: G6, t: 'Team size from a date', a: 'report-saves-a', who: 'prod@lab.test', d: '3 people work under Asha from 7 Dec on.',
      b: { requestId: rid, op: 'team-size', name: 'Asha', n: 3, from: '2026-12-07' } },
    { g: G6, t: 'Monthly targets (admin only)', a: 'report-saves-a', who: 'admin@lab.test', d: 'Set 50,000 a person a month, and 60,000 for Asha.',
      b: { requestId: rid, op: 'ka-targets', perPerson: 50000, by: { asha: 60000 } } },
    { g: G6, t: 'Monthly targets — not an admin', a: 'report-saves-a', who: 'prod@lab.test', d: 'A production editor may not set the targets. Must be refused: “Only an admin”.',
      b: { requestId: rid, op: 'ka-targets', perPerson: 50000, by: {} } },
    { g: G6, t: 'Headcount — no right', a: 'report-saves-a', who: 'hr@lab.test', d: 'HR lacks “Can edit production entries”. Must be refused.',
      b: { requestId: rid, op: 'heads', week: '2026-12-07', name: 'Asha Team', value: 12 } },

    { g: G6, t: 'Article levels', a: 'report-saves-b', who: 'prod@lab.test', d: 'Mark Bedsheet / Fitted easy and Cushion / Square hard. Two rows saved.',
      b: { requestId: rid, op: 'article-levels', picks: [{ articleType: 'Bedsheet', subtype: 'Fitted', level: 'easy' }, { articleType: 'Cushion', subtype: 'Square', level: 'hard' }] } },
    { g: G6, t: 'Meeting note', a: 'report-saves-b', who: 'prod@lab.test', d: 'Save the “prod” note of the meeting of the week of 7 Dec.',
      b: { requestId: rid, op: 'meeting-note', week: '2026-12-07', key: 'prod', text: 'Stitching is 2 days behind; push cutting.' } },
    { g: G6, t: 'Freight sheet upload', a: 'report-saves-b', who: 'prod@lab.test', d: 'A sheet with one sea shipment (SHP-1001). Saved as one freight line.',
      b: { requestId: rid, op: 'freight-sheet', rows: [FREIGHT_HEAD, ['2026-12-03', 'SHP-1001', 'Sea', 'DHL', 4, 52, 400, 18500, 'INR', 'sample']] } },
    { g: G6, t: 'Freight sheet — unknown mode', a: 'report-saves-b', who: 'prod@lab.test', d: 'Mode “Rail” is not Sea, Air, Shop or LC Air. Must be refused with the line named, nothing saved.',
      b: { requestId: rid, op: 'freight-sheet', rows: [FREIGHT_HEAD, ['2026-12-03', 'SHP-1001', 'Rail', 'DHL', 4, 52, 400, 18500, 'INR', '']] } },
    { g: G6, t: 'Report saves B — no right', a: 'report-saves-b', who: 'hr@lab.test', d: 'HR lacks “Can edit production entries”. Must be refused.',
      b: { requestId: rid, op: 'meeting-note', week: '2026-12-07', key: 'prod', text: 'x' } },

    { g: G6, t: 'Karigar report (a READ: nothing is written)', a: 'report-reads', who: 'pa@lab.test', d: 'Karigar totals for 1–7 Dec: Asha made 18 of 20 issued (2 rejected). A read only: “records touched 0” is right.',
      b: { op: 'karigar', from: '2026-12-01', to: '2026-12-07' } },
    { g: G6, t: 'Production report (a READ: nothing is written)', a: 'report-reads', who: 'pa@lab.test', d: 'Factory totals for 1–7 Dec: 40 cut, 32 issued, 18 received, 15 pressed. A read only.',
      b: { op: 'production', from: '2026-12-01', to: '2026-12-07' } },
    { g: G6, t: 'Karigar report — Reports section only', a: 'report-reads', who: 'reports@lab.test', d: 'The “rep” section sees factory pieces but not karigar pay. Must be refused for the karigar report.',
      b: { op: 'karigar', from: '2026-12-01', to: '2026-12-07' } },
    { g: G6, t: 'Report — no screen', a: 'report-reads', who: 'repl@lab.test', d: 'The Replenishment person has none of the report screens. Must be refused.',
      b: { op: 'production', from: '2026-12-01', to: '2026-12-07' } },
  ],
};
