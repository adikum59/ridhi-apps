/* THE PRINTER'S FIGURE BOXES (Ravi, 12 Dec: "it does not look good and nothing to view from here … also it is not actionable").
 * Each box on the Vendor Portal strip shows only its lines when pressed, downloads those lines as Excel, and past the due date
 * also sends the late list to the printer on WhatsApp (office only).
 *   node tests/vendor-fig-boxes-test.js
 * The real functions are cut out of src/ (vendor-portal.js) and run against a made-up printer with made-up orders, today = 12 Dec 2026. */
const fs = require('fs'), path = require('path');
const rd = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const APP = path.join(__dirname, '..', 'src', 'app');
const VPS = rd(path.join(APP, 'vendors/portal/vendor-portal.js'));
const CSS = rd(path.join(__dirname, '..', 'src', 'styles.css'));
const cut = (src, name) => { const i = src.indexOf('function ' + name + '('); if (i < 0) throw new Error(name + ' not found'); return src.slice(i, src.indexOf('\n}', i) + 2); };
const line = (src, head) => { const i = src.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return src.slice(i, src.indexOf('\n', i)) + '\n'; };
const block = (src, head) => { const i = src.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return src.slice(i, src.indexOf('\n};', i) + 3); };
const PARTS = [block(VPS, 'const VP_DUE_ONLY ='), cut(VPS, 'vpDueLines'), line(VPS, 'const VP_DUE_FILE ='), cut(VPS, 'vpDueExcel'),
  cut(VPS, 'vpLateWaText'), cut(VPS, 'vpLateWaUrl')].join('\n');
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); } };

/* A made-up printer: one order, four lines — late, due soon, waiting for our cloth, cancelled. */
const lateLine = (sku, due, days, left) => ({ sku, fabricType: 'Cambric', color: 'Red', x: { st: 'late', due, days, left, ord: 10, back: 10 - left, unit: 'pcs' } });
function setup(o) {
  o = o || {};
  const order = { id: 'o1', orderNo: 'VPO-101', lines: o.lines || [
    lateLine('SKU-A', '2026-12-01', 11, 6),
    { sku: 'SKU-B', x: { st: 'soon', due: '2026-12-14', left: 4, ord: 4, back: 0, unit: 'pcs' } },
    { sku: 'SKU-C', x: { st: 'wait', due: '2026-12-05', left: 8, ord: 8, back: 0, unit: 'pcs' } },
    Object.assign(lateLine('SKU-D', '2026-11-20', 22, 5), { cancelled: true }),
  ] };
  const files = [];
  const ctx = {
    VP: { code: 'VND 001', name: 'Test Printer', shown: [order], dueOnly: '' },
    vprFabricOf: (x, l) => ({ cloth: l.fabricType || (l.sku === 'SKU-B' ? 'Sheeting 62' : '') }),   // a cut-piece line has no fabricType: the SKU master says
    vpF: () => ({}), voLines: x => x.lines, vpPartOk: () => true, vpQOk: () => true,
    voDueOf: (x, l) => (l.cancelled ? null : l.x), voProm: l => l.prom || '',
    dShow: iso => iso.split('-').reverse().join('/'), nf: n => String(n),
    csvCell: v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; },
    ptDownload: (name, lines) => files.push({ name, lines }),
    voVendors: () => o.vendors || [{ code: 'VND 001', phone: '98765 43210' }],
    waNum: raw => { const s = String(raw || '').replace(/\D/g, ''); return s.length === 10 ? '91' + s : ''; },
  };
  const F = new Function(...Object.keys(ctx), PARTS + '\nreturn { vpDueLines, vpDueExcel, vpLateWaText, vpLateWaUrl };')(...Object.values(ctx));
  return Object.assign(F, { files, ctx });
}

/* ---- which lines a box stands for ---- */
{
  const F = setup();
  ok('past the due date: only the late line, not the cancelled one', F.vpDueLines('late').map(r => r.l.sku).join() === 'SKU-A');
  ok('due in the next days: only that line', F.vpDueLines('soon').map(r => r.l.sku).join() === 'SKU-B');
  ok('waiting for cloth from us: only that line', F.vpDueLines('wait').map(r => r.l.sku).join() === 'SKU-C');
  ok('left to send: every live line still owed', F.vpDueLines('left').map(r => r.l.sku).join() === 'SKU-A,SKU-B,SKU-C');
  F.ctx.VP.shown = [];
  ok('no orders on screen: an empty list, not an error', F.vpDueLines('late').length === 0);
}

/* ---- Excel of one box ---- */
{
  const F = setup();
  F.vpDueExcel('late');
  const f = F.files[0];
  ok('one file, named for the box and the printer', F.files.length === 1 && f.name === 'past-due-VND001', f && f.name);
  ok('heading row says what each column is', f.lines[0] === 'Order no,SKU,Fabric,Colour,Ordered,Back,Left,Unit,Due date,Days late,Printer date', f.lines[0]);
  ok('one row per late line, with what is left and how late', f.lines.length === 2 && f.lines[1] === 'VPO-101,SKU-A,Cambric,Red,10,4,6,pcs,01/12/2026,11,', f.lines[1]);
  F.vpDueExcel('left');
  ok('a cut-piece line (no fabric of its own) shows its master fabric, not a blank', F.files[1].lines.some(r => r.startsWith('VPO-101,SKU-B,Sheeting 62,')), F.files[1].lines.join(' | '));
  ok('left to send gives every line still owed', F.files[1].name === 'left-to-send-VND001' && F.files[1].lines.length === 4);
  const E = setup({ lines: [] });
  E.vpDueExcel('late');
  ok('a box with no lines downloads nothing', E.files.length === 0);
}

/* ---- WhatsApp of the late list ---- */
{
  const F = setup({ lines: [lateLine('SKU-A', '2026-12-01', 11, 6), lateLine('SKU-E', '2026-12-11', 1, 2)] });
  const t = F.vpLateWaText(F.vpDueLines('late'));
  ok('the message names the printer and how many lines are late', /^Test Printer — 2 lines past the due date:/.test(t), t);
  ok('…one numbered line per late line, with order, SKU, what is left and how late', /\n1\. VPO-101 · SKU-A · 6 pcs left · due 01\/12\/2026 \(11 days late\)/.test(t) && /\n2\. VPO-101 · SKU-E · 2 pcs left · due 11\/12\/2026 \(1 day late\)/.test(t), t);
  ok('…and ends with what we ask for', /Please send these, or give us a new date\.$/.test(t));
  const u = F.vpLateWaUrl();
  ok('it opens WhatsApp on the printer\'s number from the vendor master', u.indexOf('https://wa.me/919876543210?text=') === 0, u.slice(0, 50));
  ok('…with the message written in', decodeURIComponent(u.split('?text=')[1]) === t);
  const N = setup({ vendors: [] });
  ok('a printer with no number: WhatsApp opens and asks whom to send it to', N.vpLateWaUrl().indexOf('https://wa.me/?text=') === 0);
  const one = setup({ lines: [lateLine('SKU-A', '2026-12-01', 11, 6)] });
  ok('one late line reads "1 line"', /— 1 line past the due date:/.test(one.vpLateWaText(one.vpDueLines('late'))));
}

/* ---- the strip is a row of boxes ---- */
{
  ok('the strip draws its figures as boxes, not plain text', /vpFigBox\('late'/.test(VPS) && /vpFigBox\('left'/.test(VPS) && !/function vpDueChip/.test(VPS));
  ok('nothing sent yet reads "0 pcs", not a dash', /\.join\(' · '\) \|\| '0 pcs'/.test(VPS));
  ok('pressing a box\'s Excel downloads it', /\[data-vpduexl\][\s\S]{0,120}vpDueExcel\(/.test(VPS));
  ok('boxes that can be pressed look pressable (hover, marked when on)', /\.vpfig:not\(\.vpfig-info\):hover/.test(CSS) && /\.vpfig\.on\{/.test(CSS));
}

/* ---- Custom orders and changing tab (12 Dec: "its not on this page") ---- */
{
  ok('a pressed box narrows Custom orders too, but never its History', /VP\.dueOnly && VP_PART !== 'hist' && !vpDueOnlyOk/.test(VPS) && !/VP\.tab !== 'shop' && !vpDueOnlyOk/.test(VPS));
  ok('Custom orders draws the due boxes', /function vpCustKpis[\s\S]{0,1500}vpFigBox\('soon'[\s\S]{0,200}vpFigBox\('wait'/.test(VPS));
  const tabs = ['vpTabBulk', 'vpTabShop', 'vpTabDone', 'vpTabVs', 'vpTabHist', 'vpTabRfd'];
  ok('every tab button clears a pressed box', /const vpShowTab = tab => \{ VP\.tab = tab; VP\.dueOnly = ''; renderVp\(\); \}/.test(VPS)
    && tabs.every(t => new RegExp("\\$\\('" + t + "'\\)\\)?\\.onclick = \\(\\) => vpShowTab\\(").test(VPS)));
  ok('…and so does going in or out of History', /VP\.shopHist = !VP\.shopHist; VP\.dueOnly = '';/.test(VPS));
}

/* ---- Vendor sent: the strip counts what that tab lists (14 Dec: "0 pcs sent" above lines the printer had sent) ---- */
{
  ok('Vendor sent counts goods sent and not yet received, and what Ridhi accepted', /if \(vsTab\) \{ const onWay = vpPendingRecv\(o, l\), got = vpRecvOf\(l, o\)\.qty;/.test(VPS)
    && /tot\.onWayM \+= onWay; tot\.recvM \+= got;[\s\S]{0,40}tot\.onWayPcs \+= onWay; tot\.recvPcs \+= got;/.test(VPS));
  ok('…its strip says "sent, waiting to be received" and "received by Ridhi"', /vsTab \? vpFigInfo\(amt\(tot\.onWayPcs, tot\.onWayM\), 'sent, waiting to be received'/.test(VPS) && /vpFigInfo\(amt\(tot\.recvPcs, tot\.recvM\), 'received by Ridhi'/.test(VPS));
  ok('…and the other tabs keep "sent" and "left to send" (a box that filters)', /: vpFigInfo\(amt\(tot\.sentPcs, tot\.sentM\), 'sent', 'good'\) \+ vpFigBox\('left'/.test(VPS));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
