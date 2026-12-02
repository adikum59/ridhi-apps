/* PRINTED FABRIC ON THE ORDER CONSOLE (Ravi, 2 Dec: an Agate Green tablecloth ordered 30 pieces needs the metres per piece
 * from the master data × 30). One column, after Pcs, on every board (AMZ, SHP, B2B, SPY); red "fabric not set" when the
 * master has no metres. The same figure the PPC plan raises.
 *   node tests/order-fabric-test.js
 * The real flowFabricFor (src/app/flow/flow-ppc.js) and shpbFabric (src/app/orders/shp-board.js) are cut out of the
 * source and run against a made-up product master. */
const fs = require('fs'), path = require('path');
const rd = f => fs.readFileSync(path.join(__dirname, '..', 'src', 'app', ...f.split('/')), 'utf8').replace(/\r\n/g, '\n');
const PPC = rd('flow/flow-ppc.js'), BOARD = rd('orders/shp-board.js');
const cut = (src, name) => { const i = src.indexOf('function ' + name + '('); if (i < 0) throw new Error(name + ' not found'); return src.slice(i, src.indexOf('\n}', i) + 2); };
const line = (src, head) => { const i = src.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return src.slice(i, src.indexOf('\n', i)) + '\n'; };
const PARTS = [line(PPC, 'const flowR2 ='), cut(PPC, 'flowFabricFor'), cut(BOARD, 'shpbFabric')].join('\n');

let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); } };

/* A board with a made-up product master; cloth per piece and the recipe answer only when a test says so. */
function makeBoard({ master = [], clothPerPiece = {}, recipe = {} } = {}) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const nf = v => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US'));
  const cutSkuOf = sku => master.find(m => m.sku === sku) || null;
  const ptConsPlan = m => { if (!clothPerPiece[m.sku]) throw new Error('no widths'); return clothPerPiece[m.sku]; };
  const recipeValue = (m, field) => (recipe[m.sku] || {})[field];
  return new Function('esc', 'nf', 'cutSkuOf', 'ptConsPlan', 'recipeValue', 'SHPB_PAD',
    PARTS + '\nreturn { flowFabricFor, shpbFabric };')(esc, nf, cutSkuOf, ptConsPlan, recipeValue, 'padding:4px;');
}
const orderLine = (sku, qty) => ({ orderNo: 'AMZ-01122026-01-SEA', sku, qty });
const metresShown = html => { const m = html.match(/<b>([\d.,]+) m<\/b>/); return m ? m[1] : ''; };
const perPcShown = html => { const m = html.match(/>([\d.,]+) m\/pc</); return m ? m[1] : ''; };
const agateGreen = { sku: 'CPC-02', fabric: 'Cotton Duck 60"', consumption: 1.85 };

/* metres = master metres per piece × pieces */
{
  const B = makeBoard({ master: [agateGreen] });
  const html = B.shpbFabric(orderLine('CPC-02', 30));
  ok('30 Agate Green tablecloths at 1.85 m a piece need 55.5 m', metresShown(html) === '55.5', html);
  ok('the metres per piece from the master show under the total', perPcShown(html) === '1.85', html);
  ok('the fabric name and where the figure came from show on hover', html.includes('title="Cotton Duck 60&quot; · from master data"'), html);
  ok('a line of 177 pieces: 327.45 m, no floating-point drift', metresShown(B.shpbFabric(orderLine('CPC-02', 177))) === '327.45');
  ok('a line of 1 piece shows the per-piece figure as the total', metresShown(B.shpbFabric(orderLine('CPC-02', 1))) === '1.85');
  ok('a line of 0 pieces needs 0 m (not "fabric not set")', metresShown(B.shpbFabric(orderLine('CPC-02', 0))) === '0');
}

/* the same figure as the PPC plan, including its fallbacks */
{
  const B = makeBoard({ master: [{ sku: 'RTC-1', fabric: 'Sheeting 82', consumption: 0 }], clothPerPiece: { 'RTC-1': { metres: 2.4, fabric: '' } } });
  const f = B.flowFabricFor({ sku: 'RTC-1', fabric: 'Sheeting 82', consumption: 0 }, 10);
  ok('no consumption on the master: cloth per piece is used, as the PPC plan does', f.metres === 24 && f.perPc === 2.4 && f.name === 'Sheeting 82', JSON.stringify(f));
  ok('…and the board shows that same 24 m', metresShown(B.shpbFabric(orderLine('RTC-1', 10))) === '24');
}
{
  const B = makeBoard({ master: [{ sku: 'RTC-2' }], recipe: { 'RTC-2': { consumption: 1.5, fabric: 'Canvas' } } });
  const f = B.flowFabricFor({ sku: 'RTC-2' }, 4);
  ok('nothing on the master row or cloth per piece: the recipe consumption is used', f.metres === 6 && f.how === 'recipe consumption' && !f.why, JSON.stringify(f));
}
{
  const B = makeBoard();
  const f = B.flowFabricFor(agateGreen, 30);
  ok('the master row wins over cloth per piece and the recipe', f.how === 'master data' && f.metres === 55.5 && !('why' in f), JSON.stringify(f));
}

/* fabric not set */
{
  const B = makeBoard({ master: [{ sku: 'NEW-1', fabric: '', consumption: '' }] });
  const html = B.shpbFabric(orderLine('NEW-1', 12));
  ok('no metres anywhere: a red "fabric not set"', html.includes('color:#b91c1c') && html.includes('fabric not set'), html);
  ok('…which says why on hover', html.includes('no cloth per piece or consumption for this SKU'), html);
  ok('…and shows no made-up metres', metresShown(html) === '');
  ok('a SKU missing from the master entirely also shows "fabric not set" (no crash)', makeBoard().shpbFabric(orderLine('NOT-IN-MASTER', 5)).includes('fabric not set'));
  const f = B.flowFabricFor({ sku: 'NEW-1' }, 12);
  ok('the PPC plan still gets the same gap line it always did', f.why === 'no cloth per piece or consumption for this SKU', JSON.stringify(f));
}

/* fabric names are shown as text, never as page code */
{
  const B = makeBoard({ master: [{ sku: 'X-1', fabric: '<img src=x onerror=alert(1)>', consumption: 1 }] });
  const html = B.shpbFabric(orderLine('X-1', 2));
  ok('a fabric name with page code in it is shown as plain text', !html.includes('<img') && html.includes('&lt;img'), html);
}

/* the column sits after Pcs on every pending board, and the row matches the heading */
{
  const head = line(BOARD, "+ '<th class=\"num\" style=\"' + SHPB_PAD + '\">Pcs</th>");
  ok('the heading has "Printed fabric" right after Pcs, before Printer', /Pcs<\/th><th[^>]*>Printed fabric<\/th><th[^>]*>Printer<\/th>/.test(head.replace(/' \+ SHPB_PAD \+ '/g, '')), head);
  const row = cut(BOARD, 'shpbRow');
  ok('each line draws the fabric cell right after its pieces', /<b>\$\{nf\(r\.qty\)\}<\/b><\/td>`\n\s*\+ shpbFabric\(r\)/.test(row));
  ok('the group and "show more" rows span one more column (12, or 15 with quilts)', BOARD.includes('cols = SHPB_FILLCOL ? 15 : 12') && !BOARD.includes('SHPB_FILLCOL ? 14 : 11'));
  ok('the PPC plan reads its fabric from the same flowFabricFor', cut(PPC, 'flowSuggest').includes('flowFabricFor(m, qty)'));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
