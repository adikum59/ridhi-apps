/* ================= PRODUCTION FLOW · PPC — the plan for a line =================
 * What PPC raises for each order line: the fabric (which, how many metres), the accessories (zippers by their code,
 * which is what Demand reserves), whether it is printed, and the planned dates. Worked out from what the app already
 * knows — cloth per piece (ptConsPlan), the recipe, the print rules, the Job Work materials planner — and shown for PPC
 * to check and change before saving. Saving IS raising: the line leaves PPC for Demand by itself.
 *   pt_ppc/<line> = { orderNo, sku, qty, route (inhouse|emb|stitch|jobwork|outsource), emb:{code, name} (emb only), outVendor, fabric:{name, perPc, metres, how}, extra:[{what, qty, unit}],
 *                     acc:[{code, what, qty}], print:{need, as}, dates:{cut, qc, ready}, note, at, by } */

const flowR2 = n => Math.round((+n || 0) * 100) / 100;
const flowAddDays = (iso, n) => { const d = new Date((iso || dToday()) + 'T00:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };

/** The printed cloth `qty` pieces of this master row need: { name, perPc, metres, how }, plus `why` when no metres are known.
 *  THE MASTER ROW first (Ravi, 10 Oct: "fetch the data correctly from the master data"), its fabric and its consumption.
 *  Only where the master row leaves them blank: cloth per piece (widths, panels), then the recipe. The PPC plan and the
 *  Order Console's Printed fabric column (Ravi, 2 Dec) both read it, so the two always show the same metres. */
function flowFabricFor(m, qty) {
  const mFab = String(m.fabric || '').trim(), mCons = +m.consumption || 0;
  if (mFab && mCons > 0) return { name: mFab, perPc: flowR2(mCons), metres: flowR2(mCons * qty), how: 'master data' };
  let cons = null;
  try { cons = ptConsPlan(m); } catch (e) { cons = null; /* no widths loaded: the recipe is asked next */ }
  if (cons && cons.metres > 0) return { name: mFab || cons.fabric || '', perPc: flowR2(cons.metres), metres: flowR2(cons.metres * qty), how: 'cloth per piece (no consumption on the master row)' };
  const per = +(recipeValue(m, 'consumption') || 0), name = recipeValue(m, 'fabric') || m.fabric || '';
  const fabric = { name, perPc: flowR2(per), metres: flowR2(per * qty), how: per ? 'recipe consumption' : '' };
  return per ? fabric : { ...fabric, why: 'no cloth per piece or consumption for this SKU' + (cons && cons.why ? ' (' + cons.why + ')' : '') };
}

/** The plan the app would raise for this line, from the recipe and the rules. Nothing invented: what is not known is
 *  left blank and named in `gaps`. */
function flowSuggest(r) {
  const m = cutSkuOf(r.sku) || {}, qty = +r.qty || 0, gaps = [];
  const { why, ...fabric } = flowFabricFor(m, qty);
  if (why) gaps.push(why);
  /* Accessories that come off the accessories shelf (zippers, by code) — and other materials, which do not. */
  const acc = [], extra = [];
  (bdMaterialsFor(r.sku, qty) || []).forEach(x => {
    if (x.why) { gaps.push(x.why); return; }
    if (x.kind === 'zip') acc.push({ code: accCode(m.chainLength), what: x.what, qty: x.qty });
    else extra.push({ what: (x.kind === 'ruffle' ? 'Ruffle — ' : '') + x.what, qty: x.qty, unit: x.unit });
  });
  if (recipeValue(m, 'isPiping') === true) {
    const pm = +(recipeValue(m, 'pipingMeters') || 0);
    if (pm) extra.push({ what: 'Piping', qty: flowR2(pm * qty), unit: 'm' }); else gaps.push('piping SKU with no piping metres in its recipe');
  }
  if (recipeValue(m, 'fillerFabricRequired') === true) {
    const fq = +(recipeValue(m, 'standardFillingQty') || 0);
    if (fq) extra.push({ what: 'Filler', qty: flowR2(fq * qty), unit: '' }); else gaps.push('filler SKU with no standard filling quantity in its recipe');
  }
  let need = true, as = '';
  try { need = !!ptPrintNeeded(m); as = ptPrintIssueAs(m) || ''; } catch (e) { /* no print rules loaded: printed, as the rules default */ }
  const t = dToday();
  let printer = { code: '', name: '', why: '' };
  if (need) try { printer = flowPrinterFor(r); } catch (e) { /* no planning read yet */ }
  /* THE CUTTING ROUTE MEANS THE CLOTH IS IN HAND (Ravi, 17 Oct: "direct cutting department me bhej raha hu meaning mujhe RFD ki
   * required nahi h, wo already mere pas print hokar aa gaya h"): a line on it starts ticked "already printed — take no RFD". */
  if (!need) fabric.noRfd = true;
  const emb = need && flowIsEmbSku(m);
  return { orderNo: r.orderNo, sku: obUC(r.sku), qty, route: need ? (emb ? 'emb' : 'inhouse') : 'stitch', ...(emb ? { emb: Object.assign({}, FLOW_EMB_DEPT) } : {}),
    outVendor: '', printer, fabric, acc, extra, print: { need, as },
    dates: { cut: flowAddDays(t, 3), qc: flowAddDays(t, 7), ready: ptIsoDate(r.mtoDue) || flowAddDays(t, 10) }, note: '', gaps };
}
/* A SAVED PLAN THAT NO LONGER MATCHES THE MASTER ROW (Ravi, 10 Oct: "it is only showing Sheeting 82 — is it canvas or
 * what?"). Plans saved before the fabric came from the master row keep what they were saved with; that is never
 * hidden — the master row's fabric and m/pc are shown beside it, in red, with a way to take them. */
function flowMasterDiff(r, p) {
  const m = cutSkuOf(r.sku) || {}, mf = String(m.fabric || '').trim(), mc = +m.consumption || 0;
  if (!p || !p.fabric || flowRouteOf(p) === 'outsource' || !mf) return null;
  const nameOff = flowFabKey(p.fabric.name) !== flowFabKey(mf), perOff = mc > 0 && Math.abs((+p.fabric.perPc || 0) - mc) > 0.005;
  return nameOff || perOff ? { name: mf, perPc: mc, metres: flowR2(mc * (+r.qty || 0)) } : null;
}
const flowMasterDiffTxt = d => d ? `<div style="font-size:11px;color:#b91c1c;font-weight:600">⚑ master data says ${esc(d.name)}${d.perPc ? ` · ${nf(d.perPc)} m/pc → ${nf(d.metres)} m` : ''}</div>` : '';

/** The print direction offered for a line: the directions its fabric is made in (none for Canvas / Cambric). */
function flowDirOpts(r, p) {
  const m = cutSkuOf(r.sku) || {}, fab = String((p.fabric && p.fabric.name) || m.fabric || '').trim();
  /* Cutting required: no → the SKU itself is printed; no printed cloth, so no direction to ask (Ravi, 10 Oct). */
  if (m.cuttingRequired === false) return { dirs: [], cur: '' };
  const dirs = flowFabDirs(fab, String(m.color || r.color || '').trim(), ordColCodeOf(r.sku));
  const cur = (p.print && p.print.dir) || flowDirDefault(m, fab) || (dirs.length === 1 ? dirs[0] : '');
  /* only a piping / ruffle tablecloth is asked (flowDirAsked): any other line takes its way by itself and the form shows no box */
  if (!flowDirAsked(r)) return { dirs: [], cur: cur || flowDirAuto(dirs) };
  return { dirs, cur };
}

/* ---- STOCK SEEN FROM PPC (Ravi, 10 Oct: "yahan current stock visibility show ho … 100 in stock, an earlier order of 40
 * → this order sees 60 available") — shown only, never written ----
 * What the plans of OTHER lines already take, still unused:
 *   accessories  plan qty × the share of that line not yet issued (the zipper leaves the shelf at issue)
 *   fabric (RFD) plan metres, until the line's cloth moves (cut, issued, or back from the printer / given without a challan)
 *   ruffle cloth plan metres until issued (taken off the RFD register at issue, ptConsumeRuffle)
 * Lines in the form itself count in their order, each after the ones above it. */
function flowCommitted(skipKeys, withTest) {
  const skip = new Set(skipKeys || []), acc = {}, fab = {}, extra = {}, printed = {};
  flowRows().forEach(({ r, s }) => {
    const p = s.plan; if (!p || skip.has(s.key) || s.route === 'outsource' || (r.__t && !withTest)) return;   // a test order never eats a real one's stock
    const qty = +r.qty || 0, left = qty > 0 ? Math.max(0, 1 - s.issued / qty) : 0;
    (p.acc || []).forEach(a => { if (!a.code || !(+a.qty > 0)) return; const c = accCode(a.code); acc[c] = (acc[c] || 0) + Math.ceil(+a.qty * left); });
    const fr = s.demand && s.demand.fabricReady;
    const unmoved = !s.cut && !s.issued && (fr && fr.challan ? !s.back : !s.given);
    /* WHAT AN EARLIER PLAN STILL HAS TO TAKE FROM THE RFD (16 Oct, one rule with flowRfdStock). A printed line: what its
     * challans have not sent yet — what they sent is already off the stock. Cutting straight from RFD: all of it until
     * the line is cut or issued. Job Work and outsourced lines take no RFD. */
    if (p.fabric && p.fabric.name && s.route !== 'jobwork' && !flowInHand(p)) {
      /* Only the part of the line still to make (flowRemFrac): pieces already cut took their cloth. */
      const owed = flowPrinted(s.route) ? flowFabOwed({ qty: +r.qty || 0 }, s).metres
        : flowR2((fr && !fr.challan && +fr.metres > 0 ? +fr.metres : flowToPrint(r, p).metres) * flowRemFrac(r, s));
      if (owed > 0) { const k = flowFabKey(p.fabric.name); fab[k] = flowR2((fab[k] || 0) + owed); }
    }
    (p.extra || []).forEach(x => { if (x.unit !== 'm' || !x.what) return; const k = flowFabKey(String(x.what).replace(/^Ruffle — /, ''));
      extra[k] = flowR2((extra[k] || 0) + Math.max(0, (+x.qty || 0) - (+x.fromPrinted || 0)) * left); });
    /* Printed stock an earlier plan took, until that line's cloth moves — unless the store already took it out at the plan
     * (inventory/store.js, since 16 Oct): then it is off the store's own figure, and holding it here would take it twice. */
    if (unmoved && flowPrinted(s.route) && !(typeof stPlanTookOut === 'function' && stPlanTookOut(p))) {
      const m = cutSkuOf(r.sku) || {}, colour = String(m.color || r.color || '').trim();
      if (+(p.fabric && p.fabric.fromPrinted) > 0) { const k = flowPrintedKey(flowPrintWhat(r, p), p.fabric.name, colour); printed[k] = flowR2((printed[k] || 0) + (+p.fabric.fromPrinted)); }
      (p.extra || []).forEach(x => { if (!(+x.fromPrinted > 0)) return; const k = 'M|' + fabKey(String(x.what).replace(/^Ruffle — /, '')) + '|' + fabKey(colour); printed[k] = flowR2((printed[k] || 0) + (+x.fromPrinted)); });
    }
  });
  return { acc, fab, extra, printed };
}
/* STORE STOCK BELONGS TO THE EARLIER ORDERS FIRST (Ravi, 11 Oct: "store me pahle dikha rahe but wo kisi aur order ke h;
 * yadi store me pahle order se jyada piece pade h tab direct yahan show ho, otherwise ye apne system se aane chahiye").
 * Before a new plan may take printed stock, what the OTHER open lines still need from the store comes off it:
 *   pieces of a SKU (P|SKU)   a line no plan covers: what it has still to issue (qty − issued); a planned line whose
 *                             pieces have moved: what is in the store for it, not yet issued (flowIssuable)
 *   printed cloth (M|…)       a line printed on that cloth + colour and cut from it: what it has still to cut, in metres
 * A planned line that has not moved holds only what its plan took from the store (flowCommitted). Shown, never written. */
function flowStoreHold(pk, skipKeys, withTest) {
  const skip = new Set(skipKeys || []), sku = pk.startsWith('P|') ? pk.slice(2) : '';
  let held = 0;
  flowRows().forEach(({ r, s }) => {
    if (skip.has(s.key) || s.bucket === 'done' || (r.__t && !withTest)) return;
    const p = s.plan, qty = +r.qty || 0;
    if (p && s.route === 'outsource') return;
    const fr = s.demand && s.demand.fabricReady;
    if (p && !s.cut && !s.issued && (fr && fr.challan ? !s.back : !s.given)) return;   // unmoved: its plan's own figure counts
    if (sku) {
      if (obUC(r.sku) !== sku) return;
      held += p ? Math.max(0, flowIssuable(r, s)) : Math.max(0, qty - (s.issuedAll != null ? s.issuedAll : s.issued || 0));
      return;
    }
    if (!r.cutReq) return;
    const m = cutSkuOf(r.sku) || {}, colour = String(m.color || r.color || '').trim();
    if (!pk.endsWith('|' + fabKey(colour))) return;   // cheap test first
    if (!p && typeof ptPrintNeeded === 'function' && !ptPrintNeeded(m)) return;
    const pl = p || flowSuggest(r), fab = (pl.fabric && pl.fabric.name) || '';
    if ('M|' + fabKey(fab) + '|' + fabKey(colour) !== pk) return;
    if (p && (!flowPrinted(s.route) || flowPrintWhat(r, p).kind === 'sku')) return;
    held += Math.max(0, qty - (s.cut || 0)) * (+(pl.fabric && pl.fabric.perPc) || 0);
  });
  return flowR2(held);
}
/** One stock line: in stock · planned for earlier orders · available for this line, and whether it is enough. */
/* NEAT AND CLEAN (Ravi, 10 Oct: "neat and clean information … RFD: the main fabric's requirement and availability …
 * after old orders only the balance … and the printed stock of it"). One small table per line: what it needs, the
 * BALANCE left after every earlier plan, enough or short — the stock and what the earlier plans hold are in the tooltip. */
function flowMatRow(what, need, stock, earlier, unit, known) {
  const bal = flowR2(stock - earlier), ok = bal >= need;
  if (known === 'unread') return `<tr><td style="text-align:left">${what}</td><td class="num">${nf(flowR2(need))}${unit}</td><td class="num">—</td>`
    + `<td style="text-align:left"><span class="pill mute" title="The Greige Desk's stock could not be read on this computer — close the form and press Refresh">stock not read — Refresh</span></td></tr>`;
  const st = !(need > 0) ? '<span class="pill mute">not needed</span>'
    : !known ? '<span class="pill mute">stock not kept in the app</span>'
    : ok ? '<span class="pill ok">✓ enough</span>' : `<span class="pill bad">⚑ short ${nf(flowR2(need - Math.max(0, bal)))}${unit}</span>`;
  const tip = known ? `in stock ${nf(flowR2(stock))}${unit}, already planned for earlier orders / lines above ${nf(flowR2(earlier))}${unit}` : '';
  return `<tr><td style="text-align:left">${what}</td><td class="num">${nf(flowR2(need))}${unit}</td>
    <td class="num" title="${esc(tip)}">${known ? `<b>${nf(flowR2(Math.max(0, bal)))}${unit}</b>` : '—'}</td><td style="text-align:left">${st}</td></tr>`;
}
const flowPrintedKey = (w, fabric, colour) => (w.kind === 'sku' ? 'P|' + obUC(w.code) : 'M|' + fabKey(fabric) + '|' + fabKey(colour));
/** Printed stock in the store (Store Stock Balance): cloth by fabric + colour, pieces by SKU. Null while not read. */
let FLOW_STB = { src: null, map: null };
function flowPrintedStock(w, colour) {
  if (typeof STORE === 'undefined' || !STORE.rows) return null;
  if (FLOW_STB.src !== STORE.rows) { try { FLOW_STB = { src: STORE.rows, map: new Map(stBalances(stMoves()).map(e => [e.key, e])) }; } catch (e) { return null; } }
  const key = flowPrintedKey(w, w.fabric, colour);
  const e = FLOW_STB.map.get(key); return e ? Math.max(0, +e.qty || 0) : 0;
}
const flowPrintedRow = (label, qty, unit, use, stock, held, above) => `<tr style="background:rgba(124,58,237,.05)"><td style="text-align:left">Printed in store · ${label}${held > 0 || above > 0 ? `<div class="muted" style="font-size:10.5px">in store ${nf(flowR2(stock || 0))}${unit}${held > 0 ? `, ${nf(flowR2(held))}${unit} of it for earlier orders` : ''}${above > 0 ? `, ${nf(flowR2(above))}${unit} taken by the line(s) above` : ''}</div>` : ''}</td><td class="num">${use ? nf(flowR2(use)) + unit : '—'}</td>
  <td class="num"${stock != null ? ` title="in store ${esc(nf(flowR2(stock)))}${unit}${held > 0 ? `, earlier orders still need ${esc(nf(flowR2(held)))}${unit}` : ''}${above > 0 ? `, the lines above in this order take ${esc(nf(flowR2(above)))}${unit}` : ''}"` : ''}>${qty == null ? '<span class="muted">…</span>' : `<b>${nf(flowR2(Math.max(0, qty)))}${unit}</b>`}</td><td style="text-align:left">${use > 0 ? `<span class="pill ok">✓ covers ${nf(flowR2(use))}${unit}</span>`
    : above > 0 && stock > 0 ? '<span class="pill mute">the line above took it — goes to the printer</span>' : held > 0 && stock > 0 ? '<span class="pill mute">all for earlier orders — goes to the printer</span>' : '<span class="pill mute">none in store</span>'}</td></tr>`;
function flowFabKnown(name) {
  if (!flowRfdKnown()) return 'unread';   // the Greige Desk was not read here: the figure would be the old ledger alone
  const k = flowFabKey(name);
  try { if (flowGdState() === 'ok' && GD.rfdOpened && GD.rfdOpened(name)) return true; } catch (e) { /* the ledger decides */ }
  try { return fabAll().some(r => flowFabKey(r.fabricType) === k); } catch (e) { return false; }
}

/* The line card's look — scoped to .fpc, so nothing else in the app changes. */
const FLOW_PPC_CSS = `<style>
.fpc{border:1px solid var(--line);border-radius:14px;margin-bottom:14px;overflow:hidden;background:var(--card)}
.fpc-h{display:flex;gap:12px;align-items:center;padding:10px 14px;background:rgba(148,163,184,.09);border-bottom:1px solid var(--line)}
.fpc-h img,.fpc-noimg{width:52px;height:52px;object-fit:contain;border-radius:10px;background:#fff;border:1px solid var(--line);flex:none}
.fpc-t{flex:1;min-width:0}.fpc-sku{font-family:ui-monospace,monospace;font-size:14.5px}
.fpc-qty{margin-left:8px;background:rgba(79,70,229,.12);color:#4338ca;border-radius:999px;padding:1px 10px;font-weight:700;font-size:12.5px}
.fpc-sub{color:var(--muted,#64748b);font-size:12px;margin-top:3px}
.fpc-chips{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.fpc-chip{border-radius:999px;padding:3px 11px;font-size:11.5px;font-weight:600;background:rgba(148,163,184,.18);white-space:nowrap}
.fpc-chip.yes{background:rgba(22,163,74,.14);color:#166534}.fpc-chip.bad{background:rgba(220,38,38,.12);color:#b91c1c}.fpc-chip.vio{background:rgba(124,58,237,.12);color:#5b21b6}
.fpc-b{display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:4px 22px;padding:12px 14px 14px}
.fpc-col{min-width:0}
.fpc-sec{font-size:10.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#64748b);margin:12px 0 6px}
.fpc-col>.fpc-sec:first-child{margin-top:2px}.fpc-sec small{text-transform:none;letter-spacing:0;font-weight:500;margin-left:6px}
.fpc-g{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 12px}
.fpc-f{display:flex;flex-direction:column;gap:3px;font-size:11.5px;color:var(--muted,#64748b);margin:0;min-width:0}
.fpc-f input,.fpc-f select{width:100%;padding:6px 9px;font-size:12.5px;color:var(--ink,inherit)}
.fpc-f.w2{grid-column:span 2}.fpc-f.w3{grid-column:1/-1}
.fpc-tot{font-size:13.5px;padding:6px 0;color:var(--ink,inherit)}.fpc-tot small{color:var(--muted,#64748b);font-size:11px;margin-left:4px}
.fpc-why{font-size:10.5px;color:var(--muted,#94a3b8)}
.fpc-pget{background:rgba(124,58,237,.06);border:1px solid rgba(124,58,237,.22);border-radius:10px;padding:8px 11px;font-size:12px;color:#4338ca;min-height:18px}
.fpc-mat{width:100%}.fpc table.fpc-mat td,.fpc table.fpc-mat th{padding:6px 8px;font-size:12px !important}
.fpc-mode{display:inline-block;background:rgba(124,58,237,.14);color:#5b21b6;border-radius:6px;padding:0 7px;font-weight:700;font-size:11px;margin-right:4px}
.fpc-pget>div{margin-top:3px}
.fpc .pill{display:inline-block;border-radius:999px;padding:1px 10px;font-weight:600;font-size:11.5px}
.fpc .pill.ok{background:rgba(22,163,74,.14);color:#166534}.fpc .pill.bad{background:rgba(220,38,38,.12);color:#b91c1c}.fpc .pill.mute{background:rgba(148,163,184,.18);color:var(--muted,#64748b)}
.fpc-gaps{font-size:11.5px;color:#92400e;margin-top:8px}
.fpc-steps{display:flex;flex-wrap:wrap;align-items:center;gap:5px;padding:8px 14px;border-bottom:1px solid var(--line);font-size:12px}
.fpc-steps:empty{display:none}
.fpc-steps-t{font-size:10.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#64748b);margin-right:4px}
.fpc-step{background:rgba(79,70,229,.08);color:#3730a3;border-radius:999px;padding:2px 10px;font-weight:600;white-space:nowrap}
.fpc-step-ar{color:var(--muted,#94a3b8)}
</style>`;

/** A plan line that raises no cloth: outsourced, straight to Job Work, or cloth already in hand. Its metres a piece may stay 0 and
 *  its fabric is never a big figure (fix 6, 26 Nov: a Job Work line with 0 m a piece was refused). */
const flowPpcNoCloth = p => ['outsource', 'jobwork'].includes(flowRouteOf(p)) || flowInHand(p);

/* THE ORDER, COMBINED (Ravi, 11 Oct: "jitna store me pahle order me consume hone ke bad bacha fabric is order me use karne ke
 * bad jo printing se required rahega uska demand dono SKU ke order ka combine karke, jahan jahan demand generate ho"). Under
 * the lines of one PO: what goes to each printer once the store has given what it can, one row per printed fabric / SKU
 * across the lines; the RFD cloth and the accessories the whole order needs against the balance after earlier orders. The
 * print order, its challans and the Vendor Order carry the same totals (flowChPrintGroups, flowVoLines). */
function flowComboPaint(combo, run, com, names, shelf) {
  const box = document.querySelector('[data-combo]'); if (!box) return;
  const byPr = new Map(); combo.forEach(it => { const k = it.printer || ''; byPr.set(k, (byPr.get(k) || []).concat([it])); });
  let vens = []; try { vens = flowChVendors(); } catch (e) { vens = []; }
  const prName = c => { const v = vens.find(x => String(x.code) === String(c)); return v ? (v.desc || v.name || v.code) : (c || 'printer not chosen'); };
  const q = g => g.kind === 'sku' ? nf(g.pcs) + ' pcs' : nf(flowR2(g.metres)) + ' m';
  const prints = [...byPr.entries()].map(([pc, items]) => flowChPrintGroups({ lines: items }).filter(g => (g.kind === 'sku' ? g.pcs : g.metres) > 0)
    .map(g => `<tr><td style="text-align:left"><span class="fpc-mode">${esc(g.mode || '')}</span> <b>${esc(g.code || 'fabric SKU to be confirmed')}</b> <span class="muted">${esc(g.label || '')}</span></td>
      <td class="num"><b>${q(g)}</b></td><td style="text-align:left">🖨 ${esc(prName(pc))}</td></tr>`).join('')).join('');
  const mats = [];
  Object.entries(run.fab).forEach(([k, need]) => { if (need > 0) mats.push(flowMatRow(`RFD · <b>${esc(names['f|' + k] || k)}</b>`, need, flowRfdStock(names['f|' + k] || k), com.fab[k] || 0, ' m', flowFabKnown(names['f|' + k] || k))); });
  Object.entries(run.extra).forEach(([k, need]) => { if (need > 0 && names['x|' + k]) mats.push(flowMatRow(`RFD · <b>${esc(names['x|' + k])}</b> <span class="muted">(ruffle)</span>`, need, flowRfdStock(names['x|' + k]), com.extra[k] || 0, ' m', flowFabKnown(names['x|' + k]))); });
  Object.entries(run.acc).forEach(([c, need]) => { if (need > 0) mats.push(flowMatRow(`${esc(names['a|' + c] || c)} <span class="muted">(code ${esc(c)})</span>`, need, shelf[c] || 0, com.acc[c] || 0, '', c in shelf)); });
  box.innerHTML = `<div class="fpc-sec" style="margin-top:0">This order, combined <small>all its lines together — after what the store gives</small></div>
    <div class="fpc-b" style="padding:0">
      <div class="fpc-col"><div class="fpc-sec">To print</div><table class="xl fpc-mat"><thead><tr><th style="text-align:left">Printed fabric / SKU</th><th>To print</th><th style="text-align:left">Printer</th></tr></thead>
        <tbody>${prints || '<tr><td colspan="3" class="muted" style="text-align:left">nothing to print — all from printed stock</td></tr>'}</tbody></table></div>
      <div class="fpc-col"><div class="fpc-sec">RFD fabric &amp; accessories</div><table class="xl fpc-mat"><thead><tr><th style="text-align:left">Item</th><th>Needs</th><th>Balance</th><th></th></tr></thead>
        <tbody>${mats.join('') || '<tr><td colspan="4" class="muted" style="text-align:left">nothing</td></tr>'}</tbody></table></div></div>`;
}
/** The printers to pick from, the chosen one selected. */
function flowPrinterOpts(code) {
  let vens = []; try { vens = flowChVendors(); } catch (e) { vens = []; }
  return vens.filter(v => /print/i.test(String(v.category || ''))).map(v => `<option value="${esc(v.code)}"${String(v.code) === String(code || '') ? ' selected' : ''}>${esc(v.desc || v.name || v.code)}</option>`).join('');
}
/** PPC's form for every line of one PO that is still in PPC (or one line). */
/* ---- DRAFTS (Ravi, 15 Oct: "mera PO bahut bada h and mene working kar liya aadha but by mistake window cut ho gyi to isme
 * save as draft ka option and auto save bhi") ----
 * What is typed in the PPC form is kept on this computer as it is typed (auto-save), and "Save as draft" keeps it and
 * closes the form. Opening the same lines again puts it all back. Kept per line (its flow key), so a PO opened whole, one
 * line, or combined with another order finds the same draft. Raising the plan clears it; a draft older than 14 days is
 * dropped. localStorage ppcDraft = { <line key>: { at, by, v: { <box>: value } } }. Nothing goes to the database. */
const FLOW_DRAFT_LS = 'ppcDraft', FLOW_DRAFT_DAYS = 14;
/* Read once per change of what is stored: the PPC list asks for every one of up to 800 lines. A copy is handed out, so a
 * caller changing it never changes the cache. */
let FLOW_DRAFT_C = { raw: null, d: {} };
function flowPpcDrafts() {
  let raw = ''; try { raw = localStorage.getItem(FLOW_DRAFT_LS) || ''; } catch (e) { raw = ''; }
  if (raw !== FLOW_DRAFT_C.raw) {
    let d = {}; try { d = JSON.parse(raw || '{}') || {}; } catch (e) { d = {}; }
    const old = new Date(Date.now() - FLOW_DRAFT_DAYS * 864e5).toISOString();
    Object.keys(d).forEach(k => { if (!d[k] || String(d[k].at || '') < old) delete d[k]; });
    FLOW_DRAFT_C = { raw, d };
  }
  return Object.assign({}, FLOW_DRAFT_C.d);
}
const flowPpcHasDraftC = key => { flowPpcDrafts(); return !!FLOW_DRAFT_C.d[key]; };
function flowPpcDraftsPut(d) { try { localStorage.setItem(FLOW_DRAFT_LS, JSON.stringify(d)); return true; } catch (e) { return false; } }
/** Is a draft kept for this line? (the PPC list says so) */
const flowPpcHasDraft = key => flowPpcHasDraftC(key);
/** Every box of the open form, line by line, into the drafts. Returns when it was saved, '' if it could not be. */
function flowPpcDraftSave(keys) {
  const d = flowPpcDrafts(), at = new Date().toISOString(), v = {};
  document.querySelectorAll('[data-fp]').forEach(inp => { const i = +inp.dataset.fp; if (!keys[i] || inp.disabled) return;
    (v[i] = v[i] || {})[inp.dataset.k] = inp.type === 'checkbox' ? !!inp.checked : String(inp.value == null ? '' : inp.value); });
  Object.entries(v).forEach(([i, vals]) => { d[keys[i]] = { at, by: ME.email || '', v: vals }; });
  return flowPpcDraftsPut(d) ? at : '';
}
let FLOW_DRAFT_T = null;
function flowPpcDraftSoon(keys, say) { clearTimeout(FLOW_DRAFT_T); FLOW_DRAFT_T = setTimeout(() => { const at = flowPpcDraftSave(keys); if (say) say(at); }, 600); }
/** Put a kept draft back into the boxes. Returns the newest time restored, '' when there was none. */
function flowPpcDraftApply(keys, plansAt) {
  const d = flowPpcDrafts(); let at = '';
  keys.forEach((key, i) => { const x = d[key]; if (!x || !x.v) return;
    /* A draft from before the plan was raised (or last changed) is stale: the saved plan wins (17 Oct: an old draft
     * unticked "already printed" on a plan that had it). */
    if (plansAt && plansAt[i] && String(plansAt[i]) > String(x.at || '')) return;
    Object.entries(x.v).forEach(([k, val]) => { const el = document.querySelector(`[data-fp="${i}"][data-k="${k}"]`); if (!el || el.disabled) return;
      if (el.type === 'checkbox') el.checked = !!val; else el.value = val; });
    if (String(x.at) > at) at = String(x.at); });
  return at;
}
function flowPpcDraftDrop(keys) { const d = flowPpcDrafts(); keys.forEach(k => { delete d[k]; }); flowPpcDraftsPut(d); }
const flowDraftWhen = at => { const t = new Date(at); return isNaN(t) ? '' : t.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); };

/* RFD stock comes from the Greige Desk's count (flowRfdStock). Where this computer could not read the desk, the figure
 * is the old ledger alone — which reads 0 for most fabrics now — so the form says so rather than show a false "short". */
const flowGdNote = () => { const st = flowGdState();
  return st === 'ok' || st === 'none' ? '' : `<div style="font-size:11.5px;color:#b45309;margin:2px 0 6px">⚠ The Greige Desk's RFD stock ${st ? 'could not be read on this computer' : 'is being read'} — the RFD figures wait for it${st ? '; trying again…' : '…'}</div>`; };

/* ---- THE BOM, WRITTEN FROM PPC (Ravi, 16 Oct: "yadi koi aisa order h jiska master data me BOM nahi h to me uska yanhi se
 * likh saku or masterdata me save ho jay") ----
 * A line whose SKU's own row (the Master Database, or the Custom SKUs list for one that is only there) has no fabric, no
 * cloth per piece, no colour, size, article or subtype gets a "Master data" box on its card: the fabric and m / piece are
 * the plan's own boxes; colour, size, article and subtype are typed there. "Save to master data" (ticked) writes, when the
 * line is raised, ONLY the fields the row has blank — a figure the master already holds is never overwritten here (the
 * red "Use the master data" note is for that). A refused write (no right to the master) does not stop the plan. */
const FLOW_MASTER_FIELDS = [['fabric', 'Fabric'], ['consumption', 'Cloth per piece (m)'], ['color', 'Colour'], ['size', 'Size'], ['articleType', 'Article'], ['subtype', 'Subtype']];
/** The SKU's own row and what it leaves blank: { node, key, row, missing: [field…] } — null when the SKU has no row at all. */
function flowMasterGaps(sku) {
  const u = obUC(sku); let node = '', row = null;
  try { const m = mdbOf(u); if (m && m._key) { node = 'pt_masterDB'; row = m; } } catch (e) { /* no master read */ }
  if (!row) { const list = (typeof MDBX !== 'undefined' && MDBX.custom) || []; const c = list.find(x => x && obUC(x.sku) === u);
    if (c && c._key) { node = 'pt_customSkus'; row = c; } }
  if (!row) return null;
  const blank = f => f === 'consumption' ? !(+row.consumption > 0) : !String(row[f] == null ? '' : row[f]).trim();
  return { node, key: row._key, row, missing: FLOW_MASTER_FIELDS.map(x => x[0]).filter(blank) };
}
/** What PPC itself is missing for this line: the blank fields — less the cloth per piece where PPC worked one out from the
 * size and the roll widths or the recipe (most master rows leave it blank on purpose; that is not a missing BOM). */
function flowMasterNeed(r, p) {
  const g = flowMasterGaps(r.sku); if (!g) return null;
  const worked = p && p.fabric && +p.fabric.perPc > 0 && p.fabric.how && p.fabric.how !== 'master data';
  return Object.assign({}, g, { missing: g.missing.filter(f => !(f === 'consumption' && worked)) });
}
/** The Master data box of one card ('' when the row has everything, or there is no row to write to). */
function flowMasterBox(i, r, p) {
  const g = flowMasterNeed(r, p);
  if (!g) return `<div class="fpc-gaps" style="margin-top:8px">${esc(obUC(r.sku))} is in neither the Master Database nor the Custom SKUs list — add it in Setup → Master Database to keep its BOM.</div>`;
  if (!g.missing.length) return '';
  const typed = g.missing.filter(f => !['fabric', 'consumption'].includes(f));
  const label = f => (FLOW_MASTER_FIELDS.find(x => x[0] === f) || [, f])[1];
  return `<div class="fpc-sec">Master data <small>${esc(g.node === 'pt_customSkus' ? 'Custom SKUs list' : 'Master Database')} has no ${esc(g.missing.map(label).join(', ').toLowerCase())}</small></div>
    <div class="fpc-g">${typed.map(f => `<label class="fpc-f"><span>${esc(label(f))}</span><input data-fpm="${i}" data-mk="${f}" value="${esc(r[f === 'subtype' ? 'articleSubtype' : f] || '')}" placeholder="${esc(label(f))}"></label>`).join('')}
      <label class="fpc-f w3" style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" data-fpms="${i}" checked style="width:auto"> <span style="text-transform:none;letter-spacing:0">Save to master data when this line is raised${g.missing.some(f => ['fabric', 'consumption'].includes(f)) ? ' — the fabric and m / piece above too' : ''}</span></label></div>`;
}
/** What to write to the master for the lines being raised: { patch, said }. Only blank fields, only ticked boxes. */
function flowMasterPatch(rows, plans, pick, need) {
  const patch = {}, said = [], now = new Date().toISOString();
  rows.forEach((x, i) => {
    if (!pick(i)) return;
    const tick = document.querySelector(`[data-fpms="${i}"]`); if (!tick || !tick.checked) return;
    const g = need[i]; if (!g || !g.missing.length) return;
    const p = plans[i], vals = {};
    g.missing.forEach(f => {
      let v = '';
      if (f === 'fabric') v = p.route === 'outsource' ? '' : String((p.fabric && p.fabric.name) || '').trim();
      else if (f === 'consumption') v = p.route === 'outsource' || p.route === 'jobwork' ? 0 : +(p.fabric && p.fabric.perPc) || 0;
      else { const el = document.querySelector(`[data-fpm="${i}"][data-mk="${f}"]`); v = el ? String(el.value || '').trim() : ''; }
      if (f === 'consumption' ? v > 0 : !!v) vals[f] = v;
    });
    if (!Object.keys(vals).length) return;
    Object.entries(vals).forEach(([f, v]) => { patch[`${g.node}/${g.key}/${f}`] = v; });
    patch[`${g.node}/${g.key}/updatedAt`] = now; patch[`${g.node}/${g.key}/updatedBy`] = (ME.email || '') + ' · PPC';
    said.push({ sku: obUC(x.r.sku), node: g.node, row: g.row, vals });
  });
  return { patch, said };
}

/* THE WAY A LINE GOES, in the order the floor does it (Ravi, 24 Nov: "correct the flow" — the plan window said "printed by a
 * vendor, then cut & stitched here" over a tablecloth whose pieces are cut first and printed on the SKU itself). Which way
 * is still the master row's ("Cutting required"), through flowPrintWhat; this only says it. */
const FLOW_STEP_CUT_FIRST = 'cut to size here';
function flowPpcSteps(o) {
  const done = ['QC', 'Finished Goods'], rfd = `RFD ${o.fabric || 'fabric'}${+o.metres ? ' · ' + nf(o.metres) + ' m' : ''}`, prn = o.printer || 'the printer';
  if (o.route === 'outsource') return [`${o.vendor || 'the vendor'} makes it`, 'received into Finished Goods'];
  if (o.route === 'jobwork') return ['raw cutting in store', 'karigar makes it', ...done];
  if (o.route === 'stitch') return [o.noRfd ? 'printed cloth in hand' : rfd, 'cutting', 'karigar stitches', ...done];
  const printed = o.noRfd ? ['printed cloth in hand'] : [rfd, `${prn} prints the cloth`];
  if (o.route === 'emb') return [...printed, ...(o.embDept ? ['cutting', 'embroidery karigar'] : [`embroidery${o.embTo ? ' · ' + o.embTo : ''}`, 'cutting']), ...done];
  if (o.w && o.w.kind === 'sku') return [rfd, FLOW_STEP_CUT_FIRST, `${prn} prints the pieces`, 'karigar finishes', ...done];
  return [...printed, 'cutting', 'karigar stitches', ...done];
}

function flowPpcOpen(orderNo, onlySku, keys) {
  /* SAME SKU, SAME DAY, ONE PLAN (Ravi, 15 Oct: "1 SKU ka same day order aay to wo sare order combine hokar dikhe PPC team
   * ko"): `keys` names lines of several orders, planned in one go — each keeps its own plan, its own print order. */
  /* The SHP board's own lines (bucket 'board', never in PPC) come in too when the board names them — its bulk Plan (2 Nov). */
  const rows = flowRows().filter(x => keys && keys.length ? keys.includes(x.s.key) && (x.s.bucket === 'ppc' || x.s.bucket === 'board')
    : x.r.orderNo === orderNo && (onlySku ? obUC(x.r.sku) === obUC(onlySku) : x.s.bucket === 'ppc'));
  if (!rows.length) return;
  if (keys && keys.length) orderNo = [...new Set(rows.map(x => x.r.orderNo))].join(', ');
  /* AN OLD PLAN OPENS ON THE MASTER DATA (Ravi, 10 Oct: "main fabric galat select kar raha h"). Plans saved before the
   * fabric came from the master row carry the width calculator's answer (RPC327-1818: Sheeting 82 · 0.13 m/pc, where the
   * master row says Canvas · 0.53). Unless PPC typed that fabric on purpose, the form opens with the master row's and
   * says what the old plan had. A line whose fabric is already on a challan keeps it. */
  const plans = rows.map(x => {
    const p = Object.assign(flowSuggest(x.r), x.s.plan ? JSON.parse(JSON.stringify(x.s.plan)) : {});
    const d = x.s.plan && !flowFabLocked(x.s) && p.fabric && p.fabric.how !== 'typed by PPC' ? flowMasterDiff(x.r, p) : null;
    if (d) p.fabric = { name: d.name, perPc: d.perPc, metres: d.metres, how: 'master data', was: `${p.fabric.name || '?'} · ${nf(p.fabric.perPc)} m/pc` };
    return p;
  });
  /* THE LINE CARD (Ravi, 10 Oct: "need more design"). A header with what the line is and, as chips, how it is made,
   * the printer and whether everything is there; then two columns — the plan on the left, what it needs and what is in
   * stock on the right — and the dates last. Every box keeps its data-fp / data-k, so saving is unchanged. */
  const mneed = rows.map((x, i) => { try { return flowMasterNeed(x.r, plans[i]); } catch (e) { return null; } });
  const inp = (i, k, v, type, extra) => `<input data-fp="${i}" data-k="${k}" ${type ? `type="${type}"` : ''} ${type === 'number' ? 'step="0.01"' : ''} value="${esc(v == null ? '' : v)}"${extra || ''}>`;
  const fld = (label, inner, cls) => `<label class="fpc-f${cls ? ' ' + cls : ''}"><span>${label}</span>${inner}</label>`;
  const html = FLOW_PPC_CSS + plans.map((p, i) => {
    const r = rows[i].r, img = (typeof ptImgOf === 'function' && ptImgOf(r.sku)) || '';
    const d = flowDirOpts(r, p), md = flowMasterDiff(r, p);
    return `<div class="fpc">
      <div class="fpc-h">
        ${img ? `<img src="${esc(ptImgSrc ? ptImgSrc(img, 52) : img)}" alt="">` : '<div class="fpc-noimg"></div>'}
        <div class="fpc-t"><div><b class="fpc-sku">${esc(p.sku)}</b><span class="fpc-qty">${nf(p.qty)} pcs</span></div>
          <div class="fpc-sub">${esc([r.articleSubtype || r.articleType, r.color, r.size].filter(Boolean).join(' · '))}</div></div>
        <div class="fpc-chips" data-chips="${i}"></div>
        ${rows.length > 1 && !rows[i].s.plan ? `<label title="Untick to leave this line in PPC for now — what is typed is kept as a draft" style="display:inline-flex;gap:5px;align-items:center;font-size:12.5px;font-weight:600;white-space:nowrap;margin-left:8px"><input type="checkbox" data-fpick="${i}" style="width:auto"> Raise now</label>` : ''}
      </div>
      <div class="fpc-steps" data-steps="${i}"></div>
      <div class="fpc-b">
        <div class="fpc-col">
          <div class="fpc-sec">Fabric</div>
          <div class="fpc-g">
            ${fld('Fabric', inp(i, 'fabric.name', p.fabric.name))}
            ${fld('Metres / piece', inp(i, 'fabric.perPc', p.fabric.perPc, 'number'))}
            ${fld('Total for ' + nf(p.qty) + ' pcs', `<div class="fpc-tot"><b data-fm="${i}">${nf(p.fabric.metres)}</b> m <small>${esc(p.fabric.how || 'not known — type it')}</small>${p.fabric.was ? `<div style="font-size:10.5px;color:#b45309">old plan had ${esc(p.fabric.was)}</div>` : ''}</div>`)}
          </div>
          ${flowMasterBox(i, r, p)}
          ${md ? flowMasterDiffTxt(md).replace('</div>', ` <button type="button" class="ghost" data-usem="${i}" data-n="${esc(md.name)}" data-p="${md.perPc}" style="width:auto;padding:1px 8px;font-size:11px">Use the master data</button></div>`) : ''}
          <div class="fpc-sec">Printing</div>
          <div class="fpc-g">
            ${fld('How it is made', `<select data-fp="${i}" data-k="route">${FLOW_ROUTES.map(([k, l]) => `<option value="${k}"${flowRouteOf(p) === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`, 'w3')}
            ${d.dirs.length > 1 ? fld('Print direction', `<select data-fp="${i}" data-k="print.dir"><option value="">— pick —</option>${d.dirs.map(x => `<option${x === d.cur ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>`) : ''}
            ${fld('Printer', `<select data-fp="${i}" data-k="printer.code"><option value="">— PPC decides —</option>${flowPrinterOpts((p.printer || {}).code)}</select>`
              + `<small class="fpc-why">${esc((p.printer || {}).why || '')}</small>`, 'w2')}
            ${(p.extra || []).some(x => /^Ruffle — /.test(String(x.what || ''))) ? fld('Ruffle printer', `<select data-fp="${i}" data-k="rufflePrinter.code"><option value="">— same as the printer —</option><option value="NOPRINT"${p.ruffleNoPrint ? ' selected' : ''}>— no printing (plain ruffle cloth) —</option>${flowPrinterOpts(p.ruffleNoPrint ? '' : (flowRufflePrinter(p) || {}).code)}</select>`
              + '<small class="fpc-why">the ruffle cloth can go to another printer — its own print order and challan — or not be printed at all</small>', 'w2') : ''}
            ${fld('Embroidery by', `<select data-fp="${i}" data-k="emb.code">${flowEmbOpts((p.emb || {}).code)}</select>`
              + '<small class="fpc-why">our department: cut first, then issued to the embroidery karigar on Job Work, then QC · a vendor: the printed cloth goes on an embroidery challan in metres, back as pieces, then cutting, then QC</small>', 'w2" data-embrow="' + i)}
            ${fld('Outsource vendor', inp(i, 'outVendor', p.outVendor || '', '', ' placeholder="who makes it"') + '<small class="fpc-why">no fabric or accessories are raised for it</small>', 'w2" data-outrow="' + i)}
            ${fld('Fabric', `<span style="display:flex;gap:6px;align-items:center;text-transform:none;letter-spacing:0;font-size:13px;color:var(--ink)"><input type="checkbox" data-fp="${i}" data-k="fabric.noRfd"${p.fabric && p.fabric.noRfd ? ' checked' : ''} style="width:auto;margin:0"> Already printed / in hand — take no RFD</span>`
              + '<small class="fpc-why">the cloth was printed earlier: no RFD is raised or taken, nothing goes to a printer, and the line goes straight to Cutting — or, on Printing + Embroidery, straight to Embroidery</small>', 'w2" data-nordrow="' + i)}
          </div>
          ${(p.acc || []).length ? `<div class="fpc-sec">Accessories</div><div class="fpc-g">${p.acc.map((a, j) => fld(`${esc(a.what)} <small>code ${esc(a.code)}</small>`, inp(i, 'acc.' + j + '.qty', a.qty, 'number'))).join('')}</div>` : ''}
          <div class="fpc-sec">Planned dates</div>
          <div class="fpc-g">
            ${fld(`<span data-cutlbl="${i}">Cut</span>`, inp(i, 'dates.cut', p.dates.cut, 'date'))}${fld('QC', inp(i, 'dates.qc', p.dates.qc, 'date'))}${fld('Ready', inp(i, 'dates.ready', p.dates.ready, 'date'))}
            ${fld('Note', inp(i, 'note', p.note), 'w3')}
          </div>
        </div>
        <div class="fpc-col">
          <div class="fpc-sec">The printer gets</div>
          <div class="fpc-pget" data-pget="${i}"></div>
          <div class="fpc-sec">Requirement &amp; stock <small>balance = what is left after every earlier plan</small></div><div data-gdnote>${flowGdNote()}</div>
          <table class="xl fpc-mat"><thead><tr><th style="text-align:left">Item</th><th>Needs</th><th title="what is left after every earlier plan">Balance</th><th></th></tr></thead><tbody data-mat="${i}"></tbody></table>
          ${(p.gaps || []).length ? `<div class="fpc-gaps">• ${p.gaps.map(esc).join('<br>• ')}</div>` : ''}
        </div>
      </div>
    </div>`;
  }).join('');
  /* EDITING A PLAN ALREADY RAISED (flow-edit.js): the same form, plus "undo — back to PPC"; a line whose fabric is on a
   * challan keeps its fabric, route and printer. */
  const editing = rows.length === 1 && !!rows[0].s.plan, locked = editing && flowFabLocked(rows[0].s);
  ptOpenDialog({
    title: editing ? `Edit plan — ${orderNo} · ${obUC(rows[0].r.sku)}` : `PPC — ${orderNo}`,
    subtitle: editing ? `Change what was planned and save; the line moves to wherever it now belongs.${locked ? ` Its fabric is on challan ${rows[0].s.challan.no}: fabric, route and printer stay as they are until that challan is cancelled (Demand history).` : ''}`
      : `${nf(rows.length)} line${rows.length > 1 ? 's' : ''}, filled in from the master data. Check, change, then raise the plan — the line moves on to Demand.`,
    html: `<div id="flpDraft" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:0 0 10px;font-size:12.5px"><span id="flpDraftSay" class="muted">Auto-save is on: what you type is kept on this computer.</span>`
      + `<button type="button" id="flpDraftBtn" class="ghost" style="width:auto;padding:3px 12px;font-size:12.5px">Save as draft</button>`
      + `<a href="#" id="flpDraftDrop" style="font-size:12px;color:#b91c1c;display:none">Discard draft</a></div>`
      + html + (rows.length > 1 ? '<div class="fpc" data-combo style="padding:12px 14px"></div>' : '') + (editing ? `<label style="display:flex;gap:6px;align-items:center;margin-top:4px;color:#b91c1c"><input id="flpUndo" type="checkbox" style="width:auto"${locked ? ' disabled' : ''}> Undo this plan — send the line back to PPC (its fabric-ready and reservation go too)${locked ? ' · not while its fabric is on a challan' : ''}</label>` : ''),
    wide: true,
    saveLabel: editing ? 'Save the plan' : rows.length > 1 ? `Raise the plan for ${rows.length} lines` : 'Raise the plan',
    onSave: async () => {
      /* PART OF A PO (Ravi, 16 Oct: "ppc wale ne 1 po ke against me half line plan kar liya ho to unko to aage raise kar
       * sake"): only the ticked lines are raised; the others stay in PPC, their typed figures kept as a draft. */
      /* Unticked to start with (Ravi, 16 Oct: "auto raise now tick nahi hona chahiye m khud tick karunga"). */
      const pick = i => { const el = document.querySelector(`[data-fpick="${i}"]`); return !el || !!el.checked; };
      if (rows.length > 1 && !rows.some((x, i) => pick(i))) return 'Tick at least one line to raise — or press Save as draft.';
      if (editing && $('flpUndo') && $('flpUndo').checked) { const er = await flowUnplan(rows[0].s); if (er) return er; flowPpcDraftDrop(rows.map(x => x.s.key)); renderFlow(); return ''; }
      /* ONE NUMBER RULE (fix 6, 26 Nov; switch lineHold): a ticked line's metres a piece and accessory figures are checked
       * before anything is kept — the test raised -5 m a piece, -250 m in all. A line that raises no cloth may keep 0 (flowPpcNoCloth). */
      if (lineHoldOn()) {
        const box = (i, k) => document.querySelector(`[data-fp="${i}"][data-k="${k}"]`) || {};
        const numErr = [...document.querySelectorAll('[data-fp][type="number"]')].filter(inp => pick(+inp.dataset.fp) && !inp.disabled).map(inp => {
          const i = +inp.dataset.fp, fab = inp.dataset.k === 'fabric.perPc';
          const noCloth = flowPpcNoCloth({ route: box(i, 'route').value, fabric: { noRfd: !!box(i, 'fabric.noRfd').checked } });
          return ptNumErr(inp.value, `${rows[i].r.sku} · ${fab ? 'Metres / piece' : 'accessory quantity'}`, 'm', !fab || noCloth);
        }).find(Boolean);
        if (numErr) return numErr;
      }
      /* A box's value into the plan; a part the plan has lost (a refused save can leave printer null) is made again. */
      const set = (o, path, v) => { const ks = path.split('.'); let t = o; ks.slice(0, -1).forEach(k => { const kk = /^\d+$/.test(k) ? +k : k; if (t[kk] == null) t[kk] = {}; t = t[kk]; }); t[ks[ks.length - 1]] = v; };
      document.querySelectorAll('[data-fp]').forEach(inp => {
        const p = plans[+inp.dataset.fp], k = inp.dataset.k;
        set(p, k, inp.type === 'checkbox' ? inp.checked : inp.type === 'number' ? (+inp.value || 0) : inp.value.trim());
      });
      /* The route decides printing; an outsourced line raises no cloth and no accessories, and must name who makes it. */
      plans.forEach(p => { p.route = p.route || 'inhouse'; p.print = Object.assign({}, p.print, { need: flowPrinted(p.route) });
        /* Who embroiders: kept by code and name on an embroidery line, our own department when nobody is picked. */
        p.emb = p.route === 'emb' ? flowEmbWho(p.emb && p.emb.code) : null;
        /* The printer is kept by code and name; a line not printed has none. */
        const v = flowPrinted(p.route) && p.printer && p.printer.code ? flowChVendors().find(x => String(x.code) === String(p.printer.code)) : null;
        p.printer = v ? { code: v.code, name: v.desc || v.name || v.code, why: p.printer.why || '' } : null;
        /* THE RUFFLE MAY BE LEFT UNPRINTED (Ravi, 22 Nov: "ruffle ka printing optional rkho"): its cloth goes to no printer — no print
         * order, no challan — and is cut plain from the store (flow-challan.js flowPrintExtras). */
        p.ruffleNoPrint = !!(flowPrinted(p.route) && p.rufflePrinter && p.rufflePrinter.code === 'NOPRINT');
        const rv = !p.ruffleNoPrint && flowPrinted(p.route) && p.rufflePrinter && p.rufflePrinter.code ? flowChVendors().find(x => String(x.code) === String(p.rufflePrinter.code)) : null;
        p.rufflePrinter = rv && (!p.printer || String(rv.code) !== String(p.printer.code)) ? { code: rv.code, name: rv.desc || rv.name || rv.code } : null; });
      /* A printed line on a fabric made both ways must say which way — the printer cannot print "either". */
      /* The print order goes to the printer now — so a printed line has to say which printer. */
      /* What still goes to a printer once printed stock is taken: the body not covered, or a ruffle cloth not covered. */
      const printsAt = (i, which) => { const c = cover[i] || { fab: 0, unit: 'm', extra: {} }, p = plans[i], qty = +p.qty || 0, m = flowR2((+p.fabric.perPc || 0) * qty);
        /* Cut / issued in full before anything went to a printer (27 Oct): nothing prints, so no printer and no direction is asked
         * for — the same rule as the print order itself (flowPrintsSomething). */
        if (!flowPrintsSomething(rows[i].r, Object.assign({}, p, { fabric: Object.assign({}, p.fabric, { fromPrinted: 0, metres: m }) }))) return which ? '' : false;
        const bodyLeft = c.unit === 'pcs' ? qty - (c.fab || 0) : m - (c.fab || 0);
        const rufLeft = !p.ruffleNoPrint && (p.extra || []).some((x, j) => /^Ruffle — /.test(String(x.what || '')) && (+x.qty || 0) - ((c.extra || {})[j] || 0) > 0.01);
        if (which) return bodyLeft > 0.01 ? 'body' : rufLeft ? 'ruffle' : '';   // only the ruffle prints → the ruffle printer is enough
        return bodyLeft > 0.01 || rufLeft; };
      /* Which way it is printed — asked only where something still goes to the printer (17 Oct: cloth all in the store
       * needs no direction). */
      const inHand = p => (p.route === 'emb' || p.route === 'stitch') && p.fabric && p.fabric.noRfd;
      const noDir = plans.filter((p, i) => pick(i) && flowPrinted(p.route) && !inHand(p) && printsAt(i, true) === 'body' && flowPrintWhat(rows[i].r, p).needDir).map(p => p.sku);
      if (noDir.length) return `Which way is it printed? Pick the print direction for ${noDir.join(', ')}.`;
      const noPr = plans.filter((p, i) => pick(i) && flowPrinted(p.route) && !inHand(p) && printsAt(i) && !(p.printer && p.printer.code) && !(p.rufflePrinter && printsAt(i, true) === 'ruffle')).map(p => p.sku);
      if (noPr.length) return `Which printer? The print order goes to them now — pick it for ${noPr.join(', ')}.`;
      const noVen = plans.filter((p, i) => pick(i) && p.route === 'outsource' && !String(p.outVendor || '').trim()).map(p => p.sku);
      if (noVen.length) return `Who makes it? Type the outsource vendor for ${noVen.join(', ')}.`;
      const patch = {}, now = new Date().toISOString();
      const noFab = plans.filter((p, i) => pick(i) && p.route !== 'outsource' && !String(p.fabric.name || '').trim()).map(p => p.sku);
      if (noFab.length) return `Which fabric? Type it for ${noFab.join(', ')} before raising the plan.`;
      /* READY DATE REQUIRED (28 Oct): the PPC report measures a line's delay against it — a plan without one could never be late. */
      const noReady = plans.filter((p, i) => pick(i) && !String((p.dates || {}).ready || '').trim()).map(p => p.sku);
      if (noReady.length) return `When is it ready? Pick the Ready date for ${noReady.join(', ')}.`;
      /* ONE DATE RULE (fix 7, 26 Nov; switch lineHold): the test raised Ready 03-11-0008. Planned dates are from today to a year
       * ahead and in order; a date an edited plan already had is left alone. */
      if (lineHoldOn()) {
        const dateErr = plans.map((p, i) => {
          if (!pick(i)) return '';
          const d = p.dates || {}, was = ((rows[i].s.plan || {}).dates) || {};
          const each = [['cut', 'Cut'], ['qc', 'QC'], ['ready', 'Ready']].map(([k, label]) => ptDateErr(d[k], `${p.sku} · ${label} date`, 'plan', was[k])).find(Boolean);
          if (each) return each;
          const order = ptDateOrderErr([['Cut', d.cut], ['QC', d.qc], ['Ready', d.ready]]);
          return order ? `${p.sku} · ${order}` : '';
        }).find(Boolean);
        if (dateErr) return dateErr;
      }
      /* A big figure is asked about, not refused (Ravi, 26 Nov: above 3,000 m). Switch lineHold. */
      if (lineHoldOn()) { const big = plans.map((p, i) => pick(i) && !flowPpcNoCloth(p) ? ptNumBig(flowR2((+p.fabric.perPc || 0) * (+p.qty || 0)), p.sku + ' · fabric', 'm') : '').find(Boolean);
        if (big && !confirm(big)) return 'Not raised — change the metres a piece, then raise the plan.'; }
      plans.forEach((p, i) => {
        if (!pick(i)) return;   // left in PPC for now
        p.fabric.metres = flowR2(p.fabric.perPc * p.qty); delete p.fabric.was;
        /* Where the fabric came from: the master row, or PPC typing something else on purpose (kept as PPC's choice). */
        if (String(((cutSkuOf(rows[i].r.sku) || {}).fabric) || '').trim()) p.fabric.how = flowMasterDiff(rows[i].r, p) ? 'typed by PPC' : 'master data';
        /* What printed stock covers (worked out on screen): the challan sends only the rest. */
        const cv0 = cover[i] || { fab: 0, unit: 'm', extra: {} };
        p.fabric.fromPrinted = flowR2(cv0.fab || 0); p.fabric.printedUnit = cv0.unit;
        p.extra = (p.extra || []).map((x, j) => Object.assign({}, x, { fromPrinted: flowR2((cv0.extra || {})[j] || 0) }));
        if (p.route === 'outsource') { p.acc = []; p.fabric = Object.assign({}, p.fabric, { metres: 0 }); }
        if (p.route === 'jobwork') p.fabric = Object.assign({}, p.fabric, { metres: 0, fromPrinted: 0 });   // no cloth raised
        if (p.route !== 'stitch' && p.route !== 'emb' && p.fabric) delete p.fabric.noRfd;   // the tick means something on Cutting and Embroidery only
        /* In hand: no RFD raised — the metres stay, so the cutting table knows what the line takes (16 Oct). */
        if ((p.route === 'stitch' || p.route === 'emb') && p.fabric && p.fabric.noRfd) p.fabric = Object.assign({}, p.fabric, { fromPrinted: 0, noRfd: true });
        if (p.route === 'emb' && p.fabric && p.fabric.noRfd) { p.printer = null; p.rufflePrinter = null; }   // in hand: no printer
        /* THE DAY IT WAS FIRST PLANNED (28 Oct, the PPC report) and THE LOT KEEPS ITS NUMBER (production lots 001-GR…, ppc-one.js):
         * both kept through every re-plan; a plan from before then starts from its last save. */
        const was = rows[i] && rows[i].s && rows[i].s.plan;
        const rec = Object.assign({}, p, { firstAt: (was && (was.firstAt || was.at)) || now, at: now, by: ME.email || '', lotAt: (was && (was.lotAt || was.at)) || now }); delete rec.gaps;
        /* WHAT A RE-PLAN CHANGED (Ravi, 2 Nov: a lot's history on the PPC page): the ready date, the route, the printer, the
         * fabric — each kept as [was, now] with who and when, the last 20 on the plan itself. */
        if (was) { const pn = v => (v && typeof v === 'object' ? (v.name || v.code || '') : String(v || '')).trim(), ch = {};
          const pair = (f, a, b) => { if (String(a || '') !== String(b || '')) ch[f] = [a || '', b || '']; };
          pair('ready', was.dates && was.dates.ready, p.dates && p.dates.ready); pair('route', flowRouteOf(was), flowRouteOf(p));
          pair('printer', pn(was.printer), pn(p.printer)); pair('fabric', was.fabric && was.fabric.name, p.fabric && p.fabric.name);
          const prev = Array.isArray(was.changes) ? was.changes : [];
          rec.changes = Object.keys(ch).length ? prev.concat([Object.assign({ at: now, by: ME.email || '' }, ch)]).slice(-20) : prev;
          if (!rec.changes.length) delete rec.changes; }
        patch['pt_ppc/' + flowKey(p.orderNo, p.sku)] = rec;
      });
      /* A re-plan: what it undoes downstream, written in the same save and said. */
      const said = [];
      rows.forEach((x, i) => { if (!x.s.plan) return;
        const nu = patch['pt_ppc/' + x.s.key];
        if (locked) { ['fabric', 'route', 'printer', 'print'].forEach(k => { nu[k] = x.s.plan[k]; }); nu.ruffleNoPrint = !!x.s.plan.ruffleNoPrint; }   // cloth already sent: printed or not stays
        if (locked && flowChIndex()[x.s.key + FLOW_RUF]) nu.rufflePrinter = x.s.plan.rufflePrinter || null;   // its ruffle is on a challan too
        const side = flowReplanSide(x.s.plan, nu, x.s); Object.assign(patch, side.patch); said.push(...side.said); });
      /* ACCESSORIES RESERVED BY THEMSELVES (Ravi, 10 Oct: "zip available ho to us order ke liye auto reserve ho"). Each
       * line's accessories are held in the same save when the shelf has them free — after every earlier reservation
       * and the lines above in this save. One that is short stays in Demand · Accessories, saying what is short. */
      { const free = flowAccFree(), took = {};
        rows.forEach((x, i) => { const p = patch['pt_ppc/' + x.s.key]; if (!p || p.route === 'outsource') return;
          const items = {}; (p.acc || []).forEach(a => { if (a.code && +a.qty > 0) items[accCode(a.code)] = (items[accCode(a.code)] || 0) + (+a.qty); });
          if (!Object.keys(items).length) return;
          const had = (FLOW.res || {})[x.s.key], dropped = had && patch['pt_accReserve/' + x.s.key] === null;
          if (had && !dropped) return;   // already reserved and the accessories did not change
          if (had) Object.entries(flowHeld(x.s.key, x.s.issued, +x.r.qty || 0)).forEach(([c, n]) => { if (free[c]) free[c].free += n; });   // its own old hold
          /* What the hold really takes: the share of the line not yet issued (flowHeld) — pieces issued already took their zippers. */
          const lq = +x.r.qty || 0, lleft = lq > 0 ? Math.max(0, 1 - (+x.s.issued || 0) / lq) : 0, want = Object.fromEntries(Object.entries(items).map(([c, n]) => [c, Math.ceil(n * lleft)]));
          const short = Object.entries(want).filter(([c, n]) => ((free[c] || {}).free || 0) - (took[c] || 0) < n);
          if (short.length) { said.push(`${x.s.sku || obUC(x.r.sku)}: ${short.map(([c, n]) => `${c} short ${n - Math.max(0, ((free[c] || {}).free || 0) - (took[c] || 0))}`).join(', ')} — waits in Demand · Accessories`); return; }
          Object.entries(want).forEach(([c, n]) => { took[c] = (took[c] || 0) + n; });
          patch['pt_accReserve/' + x.s.key] = { orderNo: x.r.orderNo, sku: obUC(x.r.sku), items, at: now, by: ME.email || '', auto: true };
          said.push(`${obUC(x.r.sku)}: accessories reserved`); }); }
      /* The print orders, in the same write. */
      const pos = flowPoSync(rows.filter((x, i) => pick(i)).map(x => ({ r: x.r, p: patch['pt_ppc/' + x.s.key] })), dToday());
      Object.assign(patch, pos.patch); said.push(...pos.said);
      /* …and for a real order, the Vendor Order(s) the printer sees — asked first, because the printer sees it at once. */
      const vop = await flowVoPrepare(pos.local, patch, key => patch['pt_ppc/' + key]);
      if (vop.ask && !confirm(vop.ask)) { vop.undo(); return 'Not saved — no Vendor Order was placed or changed.'; }
      /* Reservations made here take from the shared shelf: only if nobody else reserved since this screen read it. */
      if (Object.entries(patch).some(([k, v]) => k.startsWith('pt_accReserve/') && v) && await flowGuard('acc')) {
        Object.keys(patch).filter(k => k.startsWith('pt_accReserve/') && patch[k]).forEach(k => { delete patch[k]; });
        said.push('accessories not reserved — somebody else reserved at the same moment; reserve them from Demand · Accessories'); }
      /* A NEW print order is written only where no print order of that number is yet (two plans raised at once). */
      const fresh = Object.keys(patch).filter(k => /^pt_flowPrintOrders\/[^/]+$/.test(k) && !(FLOW.po || {})[k.split('/')[1]]), claimed = [];
      for (const k of fresh) {
        let er = ''; try { er = await flowClaim(k, patch[k]); } catch (e) { er = e.message || String(e); }
        if (er) { vop.undo(); if (claimed.length) { try { await ptPatch(Object.fromEntries(claimed.map(c => [c, null]))); } catch (e) { /* left to Refresh */ } }
          try { await flowLoad(true); } catch (e) { /* the message still stands */ }
          return er === 'taken' ? `Print order ${k.split('/')[1]} was raised by somebody else at the same moment — nothing was saved. Press "${rows.length > 1 ? 'Raise the plan' : 'Save'}" again.` : 'Could not save: ' + er; }
        claimed.push(k);
      }
      try { await ptPatch(patch); } catch (e) { vop.undo(); return 'Could not save: ' + (e.message || e); }
      FLOW.po = pos.local; flowVoAfter(vop.placed); said.push(...vop.said);
      if (Object.keys(patch).some(k => k.startsWith('pt_accReserve/'))) { FLOW.res = Object.assign({}, FLOW.res);
        Object.keys(patch).filter(k => k.startsWith('pt_accReserve/')).forEach(k => { if (patch[k]) FLOW.res[k.slice(14)] = patch[k]; else delete FLOW.res[k.slice(14)]; }); }
      Object.keys(patch).filter(k => k.startsWith('pt_flowDemand/')).forEach(k => { const key = k.split('/')[1]; FLOW.dem = Object.assign({}, FLOW.dem, { [key]: Object.assign({}, (FLOW.dem || {})[key], { fabricReady: null }) }); });
      /* THE BOM INTO THE MASTER (flowMasterPatch): its own write, after the plan — a refusal is said, not a lost plan. */
      { const mp = flowMasterPatch(rows, plans, pick, mneed);
        if (mp.said.length) {
          let er = ''; try { await ptPatch(mp.patch); } catch (e) { er = e.message || String(e); }
          if (er) setTimeout(() => { $('flMsg').className = 'err'; $('flMsg').textContent = `Plan saved, but the master data was NOT updated for ${mp.said.map(x => x.sku).join(', ')} — ${er}. Ask for the Master Database right, or type it in Setup → Master Database.`; }, 50);
          else { mp.said.forEach(x => Object.assign(x.row, x.vals));
            if (typeof CUST_IX !== 'undefined') CUST_IX = { src: null, map: null };
            said.push(`master data saved for ${mp.said.map(x => x.sku + ' (' + Object.keys(x.vals).join(', ') + ')').join('; ')}`); }
        } }
      if (said.length) setTimeout(() => { $('flMsg').className = 'muted'; $('flMsg').textContent = 'Plan saved · ' + said.join(' · ') + ' · the fabric team and the accessories team have their demand.'; }, 0);
      /* A new object, so every cache keyed on it knows it changed. */
      FLOW.ppc = Object.assign({}, FLOW.ppc);
      Object.entries(patch).filter(([path]) => path.startsWith('pt_ppc/')).forEach(([path, rec]) => { FLOW.ppc[path.slice('pt_ppc/'.length)] = rec; });
      const raised = rows.filter((x, i) => pick(i)), left = rows.length - raised.length;
      clearTimeout(FLOW_DRAFT_T);   // an auto-save still waiting must not bring a raised line's draft back
      flowPpcDraftDrop(raised.map(x => x.s.key));   // raised: its draft is done with; the lines left keep theirs
      if (left) { flowPpcDraftSave(rows.map((x, i) => pick(i) ? '' : x.s.key));
        setTimeout(() => { $('flMsg').className = 'muted'; $('flMsg').textContent = `${nf(raised.length)} of ${nf(rows.length)} line(s) raised · ${nf(left)} left in PPC with what was typed kept as a draft — open the PO again to raise them`; }, 0); }
      renderFlow();
      return '';
    },
  });
  if (locked) ['fabric.name', 'fabric.perPc', 'route', 'printer.code'].forEach(k => { const el = document.querySelector(`[data-fp="0"][data-k="${k}"]`); if (el) el.disabled = true; });
  /* "Use the master data": the master row's fabric and m/pc into the boxes (not saved until the plan is). */
  document.querySelectorAll('[data-usem]').forEach(b => { if (locked) { b.remove(); return; } b.onclick = () => {
    const i = b.dataset.usem, n = document.querySelector(`[data-fp="${i}"][data-k="fabric.name"]`), pc = document.querySelector(`[data-fp="${i}"][data-k="fabric.perPc"]`);
    if (n) n.value = b.dataset.n; if (pc && +b.dataset.p) pc.value = b.dataset.p;
    if (pc) pc.dispatchEvent(new Event('input')); b.parentNode.textContent = 'master data taken — save the plan'; }; });
  /* What printed stock covers, per line — worked out by the drawing below, kept on the plan when it is saved. */
  const cover = {};
  /* THE STOCK LINES: worked out again whenever a quantity, a fabric or the route changes, in the form's own order. */
  const com = flowCommitted(rows.map(x => x.s.key), flowIsTest(orderNo));
  const holdC = new Map(), hold = pk => { if (!holdC.has(pk)) { let h = 0; try { h = flowStoreHold(pk, rows.map(x => x.s.key), flowIsTest(orderNo)); } catch (e) { h = 0; } holdC.set(pk, h); } return holdC.get(pk); };
  let shelf = {}; try { (accBalances() || []).forEach(b => { shelf[accCode(b.code)] = +b.qty || 0; }); } catch (e) { shelf = {}; }
  const val = (i, k) => { const el = document.querySelector(`[data-fp="${i}"][data-k="${k}"]`); return el ? el.value : null; };
  const paint = () => {
    const run = { acc: {}, fab: {}, extra: {}, printed: {} }, combo = [], names = {};
    plans.forEach((p, i) => {
      const route = val(i, 'route') || flowRouteOf(p), out = route === 'outsource';
      const fname = (val(i, 'fabric.name') ?? p.fabric.name) || '', per = +(val(i, 'fabric.perPc') ?? p.fabric.perPc) || 0, metres = flowR2(per * p.qty);
      const fm = document.querySelector(`[data-fm="${i}"]`); if (fm) fm.textContent = nf(metres);
      document.querySelectorAll(`[data-outrow="${i}"]`).forEach(el => { if (el.style) el.style.display = out ? '' : 'none'; });
      document.querySelectorAll(`[data-embrow="${i}"]`).forEach(el => { if (el.style) el.style.display = route === 'emb' ? '' : 'none'; });
      /* ALREADY PRINTED, NO RFD (Ravi, 16 Oct: "mene rfd se print kara liya h ab mujhe uski printing required nahi h and rfd
       * fabric bhi kam nahi hoga"): on the Cutting route a tick says the cloth is in hand — nothing is raised or taken. */
      document.querySelectorAll(`[data-nordrow="${i}"]`).forEach(el => { if (el.style) el.style.display = route === 'stitch' || route === 'emb' ? '' : 'none'; });
      const nrEl = document.querySelector(`[data-fp="${i}"][data-k="fabric.noRfd"]`);
      const noRfd = (route === 'stitch' || route === 'emb') && !!(nrEl ? nrEl.checked : (p.fabric && p.fabric.noRfd));
      const r = rows[i].r, colour = String(((cutSkuOf(r.sku) || {}).color) || r.color || '').trim();
      const cur = Object.assign({}, p, { route, fabric: Object.assign({}, p.fabric, { name: fname, metres }),
        print: Object.assign({}, p.print, { dir: val(i, 'print.dir') ?? flowDirOpts(r, p).cur }) });
      const remX = rows[i].s ? flowPoRemOf(rows[i].r, rows[i].s) : 1;   // pieces already made need no ruffle cloth (4 Nov)
      const w = flowPrinted(route) && !noRfd ? flowPrintWhat(r, cur) : null, xw = flowPrinted(route) && !noRfd ? flowPrintExtras(r, cur, remX) : [];
      const pg = document.querySelector(`[data-pget="${i}"]`);
      const embTo = route === 'emb' ? flowEmbWho(val(i, 'emb.code') ?? (p.emb && p.emb.code)).name : '';
      const embDeptOn = route === 'emb' && flowEmbWho(val(i, 'emb.code') ?? (p.emb && p.emb.code)).code === FLOW_EMB_DEPT.code;
      if (pg) pg.innerHTML = w ? `<span class="fpc-mode">${esc(w.mode)}</span> ` + flowPrintTxt(w) + flowExtrasTxt(xw)
        + (embTo ? `<div style="font-size:11.5px;color:#5b21b6;margin-top:3px">${embDeptOn ? 'then cutting → <b>embroidery karigar</b> (Job Work issue / receive) → QC' : `then embroidery → <b>${esc(embTo)}</b> → cutting → QC`}</div>` : '') + '<div data-pcov></div>'
        : `<span class="muted">${route === 'emb' ? (embDeptOn ? 'Nothing — the printed cloth is in hand; it goes to cutting, then to the embroidery karigar (Job Work), then QC.' : `Nothing — the printed cloth is in hand; it goes straight to embroidery${embTo ? ' → ' + esc(embTo) : ''}, then cutting, then QC.`)
          : route === 'stitch' ? 'Nothing — no printing; the RFD goes straight to the cutting department.'
          : route === 'jobwork' ? 'Nothing — no printing, no cutting; the line goes straight to Raw cutting in store, to be issued to a karigar.'
          : 'Nothing — made outside.'}</span>`;
      /* THE WAY THE LINE GOES (Ravi, 24 Nov: the route said "cut & stitched here" while the printer got cut pieces with no
       * cutting after) — drawn again with the route, the printer and the fabric; the master row still decides which way. */
      /* the printer picked in the box (or on the plan), looked up once for the steps and the chip */
      const pc = val(i, 'printer.code') ?? (p.printer && p.printer.code), pv = pc ? flowChVendors().find(v => String(v.code) === String(pc)) : null;
      const pvName = pv ? pv.desc || pv.name || pv.code : '', stp = document.querySelector(`[data-steps="${i}"]`);
      const steps = flowPpcSteps({ route, w, noRfd, fabric: fname, metres, printer: pvName, embTo, embDept: embDeptOn, vendor: val(i, 'outVendor') ?? p.outVendor });
      if (stp) stp.innerHTML = '<span class="fpc-steps-t">The way it goes</span>' + steps.map(s => `<span class="fpc-step">${esc(s)}</span>`).join('<span class="fpc-step-ar">→</span>');
      const cl = document.querySelector(`[data-cutlbl="${i}"]`); if (cl) cl.textContent = steps.includes(FLOW_STEP_CUT_FIRST) ? 'Cut (before printing)' : 'Cut';
      const mat = document.querySelector(`[data-mat="${i}"]`); if (!mat) return;
      if (out) { mat.innerHTML = '<tr><td colspan="4" class="muted" style="text-align:left">Outsourced — nothing is raised from our stock.</td></tr>';
        const ch = document.querySelector(`[data-chips="${i}"]`); if (ch) ch.innerHTML = '<span class="fpc-chip vio">Outsourced</span>'; return; }
      const h = []; cover[i] = { fab: 0, unit: w && w.kind === 'sku' ? 'pcs' : 'm', extra: {} };
      /* WHAT IS STILL TO MAKE (17 Oct): pieces already cut / issued / passed on this line need no cloth again. */
      const qtyP = +p.qty || 0, rem = rows[i].s ? flowRemFrac(rows[i].r, rows[i].s) : 1, doneP = Math.round(qtyP * (1 - rem));
      const remM = flowR2(metres * rem);
      let rfdNeed = remM;
      /* PRINTED STOCK FIRST: what is already printed in the store, less what earlier plans and the lines above took. */
      /* PRINTED CLOTH IS IN THE STORE BY FABRIC AND COLOUR (Ravi, 17 Oct: "store me agate green ka printed sheeting pada h but
       * yaha kanhi show nahi ho rha h"): the row is shown before a print direction is picked — the store's figure does not
       * depend on it. Printed pieces still need their SKU code. */
      if (w && (w.code || w.kind !== 'sku')) {
        const pu = w.kind === 'sku' ? ' pcs' : ' m', pk = flowPrintedKey(w, fname, colour), ps0 = flowPrintedStock(Object.assign({ fabric: fname }, w), colour);
        /* A plan being changed here already took its printed stock out of the store (inventory/store.js): put its own back. */
        const ps = ps0 == null ? null : flowR2(ps0 + rows.reduce((a, x) => { const op = x.s.plan;
          if (!op || typeof stPlanTookOut !== 'function' || !stPlanTookOut(op) || !(+(op.fabric && op.fabric.fromPrinted) > 0)) return a;
          const oc = String(((cutSkuOf(x.r.sku) || {}).color) || x.r.color || '').trim();
          let ok = ''; try { ok = flowPrintedKey(flowPrintWhat(x.r, op), op.fabric.name, oc); } catch (e) { ok = ''; }
          return ok === pk ? a + (+op.fabric.fromPrinted) : a; }, 0));
        const held = ps == null ? 0 : hold(pk), pleft = ps == null ? null : ps - held - (com.printed[pk] || 0) - (run.printed[pk] || 0);
        const want = w.kind === 'sku' ? Math.max(0, qtyP - doneP) : remM, use = pleft == null ? 0 : flowR2(Math.max(0, Math.min(want, pleft)));
        h.push(flowPrintedRow(w.code ? `<b>${esc(w.code)}</b>` : `<b>${esc(fname)}</b> · ${esc(colour)}`, pleft, pu, use, ps, held + (com.printed[pk] || 0), run.printed[pk] || 0));
        run.printed[pk] = flowR2((run.printed[pk] || 0) + use); cover[i].fab = use;
        rfdNeed = w.kind === 'sku' ? flowR2(remM * (1 - (want ? use / want : 0))) : flowR2(remM - use);
      }
      /* Job Work straight away: no cloth is raised for it — accessories only. */
      if (fname && route !== 'jobwork' && !noRfd) { const k = flowFabKey(fname), before = (com.fab[k] || 0) + (run.fab[k] || 0); names['f|' + k] = fname;
        h.push(flowMatRow(`RFD · <b>${esc(fname)}</b>${doneP > 0 ? ` <span class="muted">(${nf(doneP)} pcs already cut or issued — for the other ${nf(qtyP - doneP)})</span>` : rfdNeed < metres ? ' <span class="muted">(the rest)</span>' : ''}`, rfdNeed, flowRfdStock(fname), before, ' m', flowFabKnown(fname)));
        run.fab[k] = flowR2((run.fab[k] || 0) + rfdNeed); }
      (p.extra || []).forEach((x, j) => {
        if (route === 'jobwork' && x.unit === 'm') return;   // no cloth for a line going straight to job work
        if (noRfd && x.unit === 'm') { h.push(`<tr><td colspan="4" class="muted" style="text-align:left">${esc(x.what)} · ${nf(+x.qty || 0)} m — in hand with the printed cloth, no RFD</td></tr>`); return; }
        if (x.unit !== 'm') { h.push(flowMatRow(esc(x.what), +x.qty || 0, 0, 0, ' ' + esc(x.unit || ''), false)); return; }
        const name = String(x.what).replace(/^Ruffle — /, ''), k = flowFabKey(name), ruf = /^Ruffle — /.test(x.what);
        /* a ruffle: only for the pieces still to make (4 Nov) — the cut pieces had theirs */
        let need = ruf ? flowR2((+x.qty || 0) * rem) : (+x.qty || 0);
        if (ruf && w) {
          /* the ruffle cloth: printed stock first too (Ravi, 10 Oct: printed LSB in the store is used — a printed ruffle
           * needs no printer). The store does not yet take ruffle cloth out at the Job Work issue, so its figure can read
           * high — the row says what it takes. */
          const xc = (flowPrintExtras(r, Object.assign({}, cur, { extra: [Object.assign({}, x, { fromPrinted: 0 })] }))[0] || {}).code;
          const pk = 'M|' + fabKey(name) + '|' + fabKey(colour), ps = flowPrintedStock({ kind: 'fabric', fabric: name }, colour);
          const held = ps == null ? 0 : hold(pk), pleft = ps == null ? null : ps - held - (com.printed[pk] || 0) - (run.printed[pk] || 0), use = pleft == null ? 0 : flowR2(Math.max(0, Math.min(need, pleft)));
          h.push(flowPrintedRow(`<b>${esc(xc || name)}</b> <span class="muted">(ruffle)</span>`, pleft, ' m', use, ps, held + (com.printed[pk] || 0), run.printed[pk] || 0));
          run.printed[pk] = flowR2((run.printed[pk] || 0) + use); cover[i].extra[j] = use; need = flowR2(need - use);
        }
        const before = (com.extra[k] || 0) + (run.extra[k] || 0); if (ruf) names['x|' + k] = name;
        h.push(flowMatRow(ruf ? `RFD · <b>${esc(name)}</b> <span class="muted">(ruffle${doneP > 0 ? ` — ${nf(doneP)} pcs already cut or issued, for the other ${nf(qtyP - doneP)}` : need < (+x.qty || 0) ? ', the rest' : ''})</span>` : `<b>${esc(x.what)}</b>`, need, ruf ? flowRfdStock(name) : 0, before, ' m', ruf && flowFabKnown(name)));
        run.extra[k] = flowR2((run.extra[k] || 0) + need); });
      /* ZIPPERS GO OUT WITH THE ISSUE (27 Oct): pieces Job Work has already issued on the line took theirs off the shelf, so the
       * plan holds only the share not yet issued — the same share a reservation holds (flowHeld). */
      const issP = rows[i].s ? +rows[i].s.issued || 0 : 0, qtyL = +rows[i].r.qty || 0, accLeft = qtyL > 0 ? Math.max(0, 1 - issP / qtyL) : 1;
      (p.acc || []).forEach((a, j) => { const c = accCode(a.code), full = +(val(i, 'acc.' + j + '.qty') ?? a.qty) || 0, need = Math.ceil(full * accLeft), before = (com.acc[c] || 0) + (run.acc[c] || 0); names['a|' + c] = a.what;
        h.push(flowMatRow(`${esc(a.what)} <span class="muted">(code ${esc(a.code)}${issP > 0 && need < full ? ` · ${nf(issP)} pcs already issued — for the other ${nf(Math.max(0, qtyL - issP))}` : ''})</span>`, need, shelf[c] || 0, before, '', c in shelf));
        run.acc[c] = (run.acc[c] || 0) + need; });
      mat.innerHTML = h.join('') || '<tr><td colspan="4" class="muted" style="text-align:left">nothing to raise</td></tr>';
      /* What this line sends to the printer once the store has given what it can — for the order's combined demand. */
      if (w) { try { const curC = Object.assign({}, cur, { fabric: Object.assign({}, cur.fabric, { fromPrinted: cover[i].fab }),
          extra: (p.extra || []).map((x, j) => Object.assign({}, x, { fromPrinted: cover[i].extra[j] || 0 })) });
        const pcV = val(i, 'printer.code') ?? (p.printer && p.printer.code) ?? '', rcV = val(i, 'rufflePrinter.code') ?? (p.rufflePrinter && p.rufflePrinter.code) ?? '';
        const rNo = rcV === 'NOPRINT' || (val(i, 'rufflePrinter.code') == null && !!p.ruffleNoPrint);
        Object.assign(curC, { printer: pcV ? { code: pcV } : null, rufflePrinter: rcV && !rNo ? { code: rcV } : null, ruffleNoPrint: rNo });
        flowPoParts(r, curC, remX).forEach(x => combo.push(Object.assign({}, x.item, { printer: (x.printer && x.printer.code) || '' }))); } catch (e) { /* the line's own box still shows it */ } }
      const allPrinted = w && (cover[i].unit === 'pcs' ? cover[i].fab >= (+p.qty || 0) : cover[i].fab >= metres - 0.01)
        && (p.extra || []).every((x, j) => !/^Ruffle — /.test(String(x.what || '')) || (val(i, 'rufflePrinter.code') ?? (p.ruffleNoPrint ? 'NOPRINT' : '')) === 'NOPRINT' || (cover[i].extra[j] || 0) >= (+x.qty || 0) * rem - 0.01);
      if (pg && allPrinted) pg.innerHTML = `<div style="color:#166534;font-weight:600">✓ All already printed, in the store — nothing goes to the printer. The line goes straight to Cutting.</div>`
        + `<div style="font-size:11.5px">${flowPrintTxt(w)}${Object.values(cover[i].extra).some(v => v > 0) ? ' · ruffle ' + nf(Object.values(cover[i].extra).reduce((a, v) => a + v, 0)) + ' m' : ''}</div>`;
      else if (pg && w && (cover[i].fab > 0 || Object.values(cover[i].extra).some(v => v > 0))) {
        const u = cover[i].unit === 'pcs' ? ' pcs' : ' m', left = cover[i].unit === 'pcs' ? Math.max(0, (+p.qty || 0) - cover[i].fab) : flowR2(Math.max(0, metres - cover[i].fab));
        pg.innerHTML += `<div style="color:#166534">✓ ${nf(cover[i].fab)}${u} from printed stock — <b>print ${nf(left)}${u}</b>${Object.values(cover[i].extra).some(v => v > 0) ? ` · ruffle ${nf(Object.values(cover[i].extra).reduce((a, v) => a + v, 0))} m from printed stock` : ''}</div>`; }
      /* The chips: how it is made, the printer, and whether everything is there. */
      const ch = document.querySelector(`[data-chips="${i}"]`);
      if (ch) {
        const short = /pill bad/.test(mat.innerHTML);
        ch.innerHTML = `<span class="fpc-chip vio">${esc((FLOW_ROUTES.find(x => x[0] === route) || [, , route])[2])}</span>`
          + (flowPrinted(route) && !noRfd ? `<span class="fpc-chip">${pvName ? '🖨 ' + esc(pvName) : 'printer not chosen'}</span>` : noRfd ? '<span class="fpc-chip">printed cloth in hand</span>' : '')
          + (route === 'emb' ? `<span class="fpc-chip vio">🧵 ${esc(flowEmbWho(val(i, 'emb.code')).name)}</span>` : '')
          + `<span class="fpc-chip ${short ? 'bad' : 'yes'}">${short ? '⚑ something is short' : '✓ all in stock'}</span>`; }
    });
    flowComboPaint(combo, run, com, names, shelf);
  };
  /* THE GREIGE DESK NOT READ YET (or the read failed): ask for it now, and draw the stock again once it is here. */
  if (!flowRfdKnown() && typeof GD !== 'undefined' && GD.ensure && typeof flowGdReads === 'function' && flowGdReads()) {
    GD.ensure().catch(() => {}).then(() => { if (!PTD) return;
      document.querySelectorAll('[data-gdnote]').forEach(el => { el.innerHTML = flowGdNote(); }); try { paint(); } catch (e) { /* the form was closed */ } });
  }
  /* "Raise now" ticks: the save button says how many lines it will raise. */
  if (rows.length > 1) { const relabel = () => { const n = rows.filter((x, i) => { const el = document.querySelector(`[data-fpick="${i}"]`); return !el || el.checked; }).length;
      if ($('ptDlgSave')) $('ptDlgSave').textContent = !n ? 'Tick the lines to raise' : n === rows.length ? `Raise the plan for ${rows.length} lines` : `Raise ${n} of ${rows.length} lines`; };
    document.querySelectorAll('[data-fpick]').forEach(el => el.addEventListener('change', relabel)); relabel(); }
  /* THE DRAFT: put back before the first drawing, then kept as the boxes change. */
  const dkeys = rows.map(x => x.s.key);
  const sayD = (t, bad) => { const el = $('flpDraftSay'); if (el) { el.textContent = t; el.className = bad ? 'err' : 'muted'; } };
  const dropA = $('flpDraftDrop');
  const restored = flowPpcDraftApply(dkeys, rows.map(x => (x.s.plan && x.s.plan.at) || ''));
  if (restored) { sayD(`Draft put back — saved ${flowDraftWhen(restored)} on this computer. Auto-save is on.`); if (dropA && dropA.style) dropA.style.display = ''; }
  const said = at => { if (at) { sayD(`Draft auto-saved ${flowDraftWhen(at)} — on this computer.`); if (dropA && dropA.style) dropA.style.display = ''; } else sayD('Could not keep a draft on this computer (browser storage is blocked).', true); };
  document.querySelectorAll('[data-fp][data-k="route"]').forEach(sel => sel.addEventListener('change', () => {
    const nr = document.querySelector(`[data-fp="${sel.dataset.fp}"][data-k="fabric.noRfd"]`); if (nr && sel.value === 'stitch') nr.checked = true; }));
  document.querySelectorAll('[data-fp]').forEach(inp => { inp.addEventListener('input', paint); inp.addEventListener('change', paint);
    inp.addEventListener('input', () => flowPpcDraftSoon(dkeys, said)); inp.addEventListener('change', () => flowPpcDraftSoon(dkeys, said)); });
  if ($('flpDraftBtn')) $('flpDraftBtn').onclick = () => { clearTimeout(FLOW_DRAFT_T); const at = flowPpcDraftSave(dkeys);
    if (!at) { sayD('Could not keep a draft on this computer (browser storage is blocked).', true); return; }
    ptDlgClose(); try { renderFlow(); } catch (e) { /* the list redraws on its next read */ }
    if ($('flMsg')) { $('flMsg').className = 'muted'; $('flMsg').textContent = `Draft saved for ${orderNo} (${nf(dkeys.length)} line(s)) — open it again to carry on; it is not raised until you raise it.`; } };
  if (dropA) dropA.onclick = e => { if (e && e.preventDefault) e.preventDefault(); if (!confirm('Throw away the draft and start again from the suggestion?')) return;
    clearTimeout(FLOW_DRAFT_T); flowPpcDraftDrop(dkeys); ptDlgClose(); flowPpcOpen(keys && keys.length ? '' : orderNo, onlySku, keys); };
  paint();
}

/* ================= PPC IN EXCEL (Ravi, 17 Oct: "isme excel se export bhi kar saku or plan bhi import kar saku") =================
 * Export: the PPC lines on screen, one row each, filled with what the form would open with (the master data's suggestion,
 * or the draft kept for it). Import: the same sheet back, rows marked Raise = yes. An imported row is NOT written to the
 * database by itself — it becomes that line's draft (the very draft the form keeps as you type), and the PPC form opens with
 * those lines ticked. Raising them there is the one save that makes the print order, the vendor order, the RFD and the
 * accessories — nothing is planned past its checks (direction, printer, fabric, printed stock, the vendor-order question). */
/* WHICH DEPARTMENT (Ravi, 22 Oct: "is tamplate me mujhe ye decide nahi ho rha h ki ye order kis dapartment me bhejna h like
 * cutting job work … and embroidery"): "How it is made" is a dropdown of the departments (Printing, Embroidery, Cutting, Job
 * Work, Outsourced), the printers and the embroiderer too; "Embroidery by" says who embroiders a line on Embroidery. */
const FLOW_XL_COLS = ['Line ID', 'PO', 'Order date', 'SKU', 'Item', 'Qty', 'How it is made', 'Fabric', 'Metres / piece', 'Total m', 'Print direction',
  'Printer', 'Ruffle printer', 'Embroidery by', 'Outsource vendor', 'Already printed — no RFD (yes/no)', 'Cut date', 'QC date', 'Ready date', 'Note', 'Raise (yes/no)', 'Check'];
/** What the form would open with for one line: the plan or the suggestion, with its kept draft on top. */
function flowXlPlanOf(x) {
  const p = Object.assign(flowSuggest(x.r), x.s.plan ? JSON.parse(JSON.stringify(x.s.plan)) : {});
  const dr = (flowPpcDrafts()[x.s.key] || {}).v || {};
  const set = (path, v) => { const ks = path.split('.'); let t = p; ks.slice(0, -1).forEach(k => { if (t[k] == null || typeof t[k] !== 'object') t[k] = {}; t = t[k]; }); t[ks[ks.length - 1]] = v; };
  Object.entries(dr).forEach(([k, v]) => { if (!/^acc\./.test(k)) set(k, v); });
  return p;
}
const flowVenName = code => { if (!code) return ''; let v = null; try { v = flowChVendors().find(y => String(y.code) === String(code)); } catch (e) { v = null; } return v ? (v.desc || v.name || v.code) : String(code); };
/** The sheet for these lines: [header, ...rows]. */
function flowPpcXlRows(rows) {
  return [FLOW_XL_COLS].concat(rows.map(x => {
    const p = flowXlPlanOf(x), d = flowDirOpts(x.r, p), route = flowRouteOf(p), per = +(p.fabric && p.fabric.perPc) || 0;
    const chk = [].concat(d.dirs.length > 1 ? ['direction: ' + d.dirs.join(' / ')] : [], (p.gaps || []), flowPpcHasDraft(x.s.key) ? ['draft kept'] : []).join(' · ');
    return [x.s.key, x.r.orderNo, ptIsoDate(x.r.orderDate) || '', obUC(x.r.sku), [x.r.articleSubtype || x.r.articleType, x.r.color, x.r.size].filter(Boolean).join(' · '),
      +x.r.qty || 0, (FLOW_ROUTES.find(r => r[0] === route) || [, , route])[2], (p.fabric && p.fabric.name) || '', per, flowR2(per * (+x.r.qty || 0)),
      (p.print && p.print.dir) || d.cur || '', flowVenName(p.printer && p.printer.code), p.ruffleNoPrint ? 'No printing' : flowVenName(p.rufflePrinter && p.rufflePrinter.code),
      route === 'emb' ? flowEmbWho(p.emb && p.emb.code).name : '', p.outVendor || '',
      p.fabric && p.fabric.noRfd ? 'yes' : '', (p.dates || {}).cut || '', (p.dates || {}).qc || '', (p.dates || {}).ready || '', p.note || '', '', chk];
  }));
}
/** A date as the sheet may hold it — 2026-10-20, 20-10-2026, 20/10/2026 or an Excel day number — as 2026-10-20; '' if none, null if unreadable. */
function flowXlDate(v) {
  const s = String(v == null ? '' : v).trim(); if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  let m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (/^\d{5}(\.\d+)?$/.test(s)) return new Date(Math.round((Number(s) - 25569) * 86400000)).toISOString().slice(0, 10);
  return null;
}
/** The filled sheet → { drafts: { key: v }, keys, errs, skipped }. Only rows marked Raise = yes, only lines still in PPC. */
function flowPpcXlRead(sheet) {
  if (!sheet || sheet.length < 2) return { err: 'That file has no rows.' };
  const H = sheet[0].map(h => String(h == null ? '' : h).replace(/^\uFEFF/, '').trim().toLowerCase());
  const at = n => H.indexOf(String(n).toLowerCase()), iK = at('Line ID'), iR = H.findIndex(h => /^raise/.test(h));
  if (iK < 0 || iR < 0) return { err: 'The file needs the "Line ID" and "Raise (yes/no)" columns — download the PPC list as Excel and fill that one.' };
  /* the SHP board's own lines (bucket 'board') are planned from its sheet the same way (2 Nov) */
  const byKey = new Map(flowRows().filter(x => x.s.bucket === 'ppc' || x.s.bucket === 'board').map(x => [x.s.key, x]));
  let vens = []; try { vens = flowChVendors(); } catch (e) { vens = []; }
  const venOf = s => { const t = String(s || '').trim().toLowerCase(); if (!t) return '';
    const v = vens.find(y => String(y.code).toLowerCase() === t) || vens.find(y => String(y.desc || y.name || '').trim().toLowerCase() === t); return v ? String(v.code) : null; };
  const routeOf = s => { const t = String(s || '').trim().toLowerCase(); if (!t) return '';
    const r = FLOW_ROUTES.find(y => y[0] === t || String(y[2]).toLowerCase() === t || String(y[1]).toLowerCase().startsWith(t)); return r ? r[0] : null; };
  const drafts = {}, keys = [], errs = [], skipped = [];
  for (let i = 1; i < sheet.length; i++) {
    const row = sheet[i] || [], c = n => { const j = at(n); return j >= 0 && row[j] != null ? String(row[j]).trim() : ''; };
    const key = c('Line ID'); if (!key || !/^(y|yes|1|true|raise)$/i.test(c('Raise (yes/no)') || String(row[iR] == null ? '' : row[iR]).trim())) continue;
    const x = byKey.get(key), tag = `row ${i + 1} (${c('PO')} ${c('SKU')})`;
    if (!x) { skipped.push(tag + ': not in PPC any more — planned already, or sent back'); continue; }
    const bad = [], v = {};
    const route = routeOf(c('How it is made')); if (route === null) bad.push('"How it is made" must be Printing, Embroidery, Cutting, Job Work or Outsourced'); else v.route = route || flowRouteOf(flowXlPlanOf(x));
    const fab = c('Fabric'); if (fab) v['fabric.name'] = fab;
    const per = c('Metres / piece'); if (per !== '') { if (!(Number(per) >= 0)) bad.push('Metres / piece is not a number'); else v['fabric.perPc'] = String(Number(per)); }
    const dir = c('Print direction'); if (dir) { const d = flowDirOpts(x.r, flowXlPlanOf(x)).dirs, hit = d.find(y => y.toLowerCase() === dir.toLowerCase() || y.toLowerCase()[0] === dir.toLowerCase()[0]);
      if (d.length > 1 && !hit) bad.push('print direction is ' + d.join(' or ')); else if (hit) v['print.dir'] = hit; }
    const pr = venOf(c('Printer')); if (pr === null) bad.push(`no printer called "${c('Printer')}"`); else v['printer.code'] = pr;
    const rp = /^(no|none|no printing|plain)$/i.test(c('Ruffle printer')) ? 'NOPRINT' : venOf(c('Ruffle printer')); if (rp === null) bad.push(`no printer called "${c('Ruffle printer')}"`); else if (rp) v['rufflePrinter.code'] = rp;
    if (c('Outsource vendor')) v.outVendor = c('Outsource vendor');
    const nrTxt = c('Already printed — no RFD (yes/no)');
    /* who embroiders — our department or a vendor, by name or code; blank keeps what the plan has (our department) */
    const embT = c('Embroidery by');
    if (embT && (v.route || '') === 'emb') { const t = embT.toLowerCase(), hit = flowEmbVendors().find(y => String(y.code).toLowerCase() === t || String(y.dept ? y.name : (y.desc || y.name || '')).trim().toLowerCase() === t)
        || (/department|in-?house|dept/i.test(embT) ? flowEmbVendors()[0] : null);
      if (!hit) bad.push(`"Embroidery by" ${embT} is not our department or a vendor`); else v['emb.code'] = String(hit.code); }
    v['fabric.noRfd'] = /^(y|yes|1|true)$/i.test(nrTxt) || (!nrTxt && v.route === 'stitch');   // the Cutting route: in hand unless the sheet says no
    [['Cut date', 'dates.cut'], ['QC date', 'dates.qc'], ['Ready date', 'dates.ready']].forEach(([h, k]) => { const d = flowXlDate(c(h)); if (d === null) bad.push(h + ' is not a date'); else if (d) v[k] = d; });
    if (c('Note')) v.note = c('Note');
    if (bad.length) { errs.push(tag + ': ' + bad.join('; ')); continue; }
    drafts[key] = v; keys.push(key);
  }
  return { drafts, keys, errs, skipped };
}
/* The imported lines still in PPC, opened in the form a batch at a time. */
let FLOW_XL_IMP = [];
const FLOW_XL_BATCH = 40;
const flowXlLeft = () => { const inPpc = new Set(flowRows().filter(x => x.s.bucket === 'ppc' || x.s.bucket === 'board').map(x => x.s.key)); return FLOW_XL_IMP.filter(k => inPpc.has(k)); };
function flowXlOpenNext() {
  const left = flowXlLeft(); if (!left.length) { FLOW_XL_IMP = []; return; }
  const batch = left.slice(0, FLOW_XL_BATCH);
  flowPpcOpen('', null, batch);
  /* the imported lines are ticked "Raise now" — that is what the sheet said */
  document.querySelectorAll('[data-fpick]').forEach(el => { el.checked = true; try { el.dispatchEvent(new Event('change')); } catch (e) { /* no events here */ } });
}
function flowPpcXlOut(rows, fileName) {
  const col = n => FLOW_XL_COLS.indexOf(n);
  let prn = []; try { prn = [...new Set(flowChVendors().map(v => v.desc || v.name || v.code).filter(Boolean))]; } catch (e) { prn = []; }
  let emb = []; try { emb = flowEmbVendors().map(v => v.dept ? v.name : (v.desc || v.name || v.code)); } catch (e) { emb = []; }
  const bytes = recipeXlsx(flowPpcXlRows(rows), { name: 'PPC', freeze: 2, cols: {}, lists: [
    { name: 'YN', values: ['yes', 'no'], cols: [col('Raise (yes/no)'), col('Already printed — no RFD (yes/no)')] },
    { name: 'Department', values: FLOW_ROUTES.map(r => r[2]), cols: [col('How it is made')] },
    { name: 'Printers', values: prn, cols: [col('Printer'), col('Ruffle printer')] },
    { name: 'Embroiderers', values: emb, cols: [col('Embroidery by')] }] });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = (fileName || 'ppc-plan') + '-' + dToday() + '.xlsx';
  a.click(); URL.revokeObjectURL(a.href);
}
async function flowPpcXlIn(file, msgId) {
  if (!file) return;
  const msg = (typeof $ === 'function' && $(msgId || 'flMsg')) || $('flMsg');
  let sheet; try { sheet = /\.xlsx$/i.test(file.name) ? await pkReadXlsx(new Uint8Array(await file.arrayBuffer())) : parseCsv(await file.text()); }
  catch (e) { msg.className = 'err'; msg.textContent = 'Could not read the file: ' + (e.message || e); return; }
  const rd = flowPpcXlRead(sheet);
  if (rd.err) { msg.className = 'err'; msg.textContent = rd.err; return; }
  const list = (a, n) => a.length ? `<div style="margin-top:6px"><b>${nf(a.length)}</b> ${n}:<div class="muted" style="font-size:12px">${a.slice(0, 12).map(esc).join('<br>')}${a.length > 12 ? '<br>…' : ''}</div></div>` : '';
  const pos = new Set(rd.keys.map(k => k.split('__')[0]));
  ptOpenDialog({
    title: 'Import the PPC plan',
    subtitle: `${file.name} · ${nf(rd.keys.length)} line(s) to raise · ${nf(pos.size)} PO(s)`,
    note: 'Nothing is raised from the sheet by itself: each line gets what the sheet says as its draft, and the PPC form opens with those lines ticked — check them and press Raise there. The print orders, vendor orders, RFD and accessories are made by that one save, as always.',
    html: '<div style="font-size:12.5px;line-height:1.6">'
      + (rd.keys.length ? `<div><b>${nf(rd.keys.length)}</b> line(s) ready${rd.keys.length > FLOW_XL_BATCH ? ` — the form opens ${FLOW_XL_BATCH} at a time; "Open imported" on the toolbar brings the next` : ''}.</div>` : '<div>No row says Raise = yes.</div>')
      + list(rd.errs, 'row(s) with a mistake — fix them in the sheet and import again') + list(rd.skipped, 'row(s) left alone') + '</div>',
    saveLabel: rd.keys.length ? `Open the form for ${nf(Math.min(rd.keys.length, FLOW_XL_BATCH))} line(s)` : 'Close',
    onSave: async () => {
      if (!rd.keys.length) return '';
      const d = flowPpcDrafts(), nowIso = new Date().toISOString();
      rd.keys.forEach(k => { d[k] = { at: nowIso, by: ME.email || '', v: rd.drafts[k], from: 'excel' }; });
      if (!flowPpcDraftsPut(d)) return 'This browser would not keep the drafts (storage blocked) — nothing imported.';
      FLOW_XL_IMP = rd.keys.slice();
      setTimeout(() => { flowXlOpenNext(); try { flowXlBtn(); } catch (e) { /* toolbar not drawn */ } }, 0);
      return '';
    },
  });
}
/** The toolbar's "Open imported (N)" — shown while imported lines wait in PPC. */
function flowXlBtn() {
  const b = typeof $ === 'function' ? $('flXlNext') : null; if (!b) return;
  const n = FLOW_XL_IMP.length ? flowXlLeft().length : 0;
  b.textContent = `Open imported (${nf(n)})`; if (b.classList) b.classList.toggle('hide', !n);
}
