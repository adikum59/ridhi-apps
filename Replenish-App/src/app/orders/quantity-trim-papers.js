/* ================= AN ORDER CUT DOWN → THE PRINTERS' PAPERS FOLLOW (Ravi, 15 Dec) =================
 * SPY-08122026-02 was cut to 60% in Sales Orders. The sales order and the order book moved; the PPC plans, the print orders and the printers'
 * Vendor Orders stayed at the old figure, so the vendors kept the full quantity (112 lines, 955 pieces too many) until it was put right by hand.
 *
 * Approving a quantity change that goes DOWN now trims, in the same write:
 *   · the PPC plan of that line (pt_ppc/<order>__<sku>/qty — and its cloth, metres = pieces x per piece, unless the cloth is already on a challan);
 *   · the print order's piece figure for the line;
 *   · the printer's Vendor Order: a cut line to the new quantity, a running (cloth) line in proportion — never below what the printer was already given /
 *     sent / has back, and never a line with deliveries on it (that one is changed on Vendor Orders, and said).
 * Going UP changes nothing here: more pieces are planned in PPC. ordQtyTrimPatch only works out the writes (so it can be tested alone). */
function ordQtyTrimPatch(x) {
  const patch = {}, said = [], key = x.orderNo + '__' + x.sku, to = +x.to, ppc = x.ppc || {}, now = x.now || new Date().toISOString();
  const round2 = n => Math.round(n * 100) / 100;
  const plan = ppc[key];
  if (!plan || !(+plan.qty > to)) return { patch, said };
  const oldQty = k => +((ppc[k] || {}).qty) || 0, newQty = k => (k === key ? to : oldQty(k));
  patch[`pt_ppc/${key}/qty`] = to;
  patch[`pt_ppc/${key}/editedAt`] = now;
  patch[`pt_ppc/${key}/editedBy`] = x.by || '';
  patch[`pt_ppc/${key}/editedWhy`] = 'Order quantity cut to ' + to;
  const onChallan = !!((x.chIndex || {})[key]);
  if (!onChallan && plan.fabric && +plan.fabric.perPc > 0) patch[`pt_ppc/${key}/fabric/metres`] = round2(to * +plan.fabric.perPc);
  said.push(`PPC plan ${oldQty(key)} → ${to}` + (onChallan ? ' (cloth is on a challan, its metres stay)' : ''));
  Object.entries(x.po || {}).forEach(([no, p]) => {
    const it = p && !p.test && p.items && p.items[key];
    if (it && +it.pcs > to) { patch[`pt_flowPrintOrders/${no}/items/${key}/pcs`] = to; said.push(`${no} ${it.pcs} → ${to}`); }
  });
  (x.vo || []).forEach(o => {
    if (!o || o.status === 'Cancelled' || !o.lines) return;
    const lines = o.lines, ids = Array.isArray(lines) ? lines.map((_, i) => i) : Object.keys(lines), prog = (o.flowProg && o.flowProg.items) || {};
    ids.forEach(i => {
      const l = lines[i]; if (!l) return;
      const parts = String(l.flowPart || l.flowKey || '').split('+').map(s => s.split('|')[0]).filter(Boolean);
      if (!parts.includes(key)) return;
      if ((l.deliveries || []).length || +l.dispatchedQty > 0) { said.push(`${o.orderNo} has deliveries — change it on Vendor Orders`); return; }
      const at = `pt_vendorOrders/${o.vendorCode}/${o.id}/lines/${i}/`;
      const forOrders = n => (Array.isArray(l.forOrders) ? l.forOrders : []).map(f => (f && f.orderNo === x.orderNo ? Object.assign({}, f, { qty: n }) : f));
      if (l.kind === 'running' || +l.meters > 0) {
        const oldT = parts.reduce((s, k) => s + oldQty(k), 0), newT = parts.reduce((s, k) => s + newQty(k), 0);
        if (!(oldT > 0) || !(newT < oldT)) return;
        const given = parts.reduce((s, k) => s + (+(prog[k] || {}).given || 0), 0);
        const nm = Math.max(round2((+l.meters || 0) * newT / oldT), given);
        if (nm >= +l.meters) return;
        patch[at + 'meters'] = nm; patch[at + 'forOrders'] = forOrders(newT);
        said.push(`${o.orderNo} ${l.meters} m → ${nm} m`);
      } else if (+l.qty > to) {
        const sent = Object.values(o.vSent || {}).filter(s => s && s.lineId === l.lineId).reduce((s, v) => s + (+v.qty || 0), 0);
        const it = prog[key] || {}, floor = Math.max(sent, +it.given || 0, +it.back || 0), nq = Math.max(to, floor);
        if (nq >= +l.qty) return;
        patch[at + 'qty'] = nq; patch[at + 'forOrders'] = forOrders(nq);
        said.push(`${o.orderNo} ${l.qty} → ${nq}` + (nq > to ? ' (the printer has already worked on ' + nq + ')' : ''));
      }
    });
  });
  return { patch, said };
}
