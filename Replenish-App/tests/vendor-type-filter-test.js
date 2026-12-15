/* CUT / RUNNING IS A FILTER IN THE FILTERS PANEL (Ravi, 15 Dec: "where is the cutting and running filter" - then "put that filter in the filter option").
 * On the Vendor Portal the office's printer view had no Cut / Running choice at all (vendor-portal.js hid it with the View choice), and where it
 * was shown it sat loose on the bar while every other filter lives behind the Filters button (filter-by.js).
 *   node tests/vendor-type-filter-test.js
 * The real code is cut out of src/ and run: the markup, the rule for which controls a tab leaves out, what the bar asks for, and the Filters
 * panel's own test for "is this select one of mine". */
const fs = require('fs'), path = require('path');
const rd = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const SRC = path.join(__dirname, '..', 'src');
const HTML = rd(path.join(SRC, 'index.html'));
const VPS = rd(path.join(SRC, 'app/vendors/portal/vendor-portal.js'));
const FBY = rd(path.join(SRC, 'app/core/filter-by.js'));
const stmt = (src, head, end) => { const i = src.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return src.slice(i, src.indexOf(end || ';\n', i) + (end || ';\n').length); };
const fn = (src, name) => { const i = src.indexOf('function ' + name + '('); if (i < 0) throw new Error(name + ' not found'); return src.slice(i, src.indexOf('\n}', i) + 2); };
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' - ' + d : '')); } };

/* ---- the markup: the select is marked for the Filters panel, and sits directly in the toolbar the panel reads ---- */
{
  const bar = HTML.slice(HTML.indexOf('<div class="toolbar" id="vpBar1">'), HTML.indexOf('<div class="toolbar" id="vpBar2"'));
  const tag = (bar.match(/<select id="vpType"[^>]*>/) || [''])[0];
  ok('the Cut / Running select is in the first toolbar', !!tag);
  ok('it is marked data-ftf="Order type" so the Filters panel takes it', /data-ftf="Order type"/.test(tag), tag);
  ok('its first option still means "no filter" (empty value)', /<select id="vpType"[^>]*>\s*<option value="">Cut and running<\/option>/.test(bar));
}

/* ---- the Filters panel picks it up, and names it ---- */
{
  const ctx = { MS: {} };
  const F = new Function(...Object.keys(ctx), [stmt(FBY, 'const ftIsSelectFilter ='), stmt(FBY, 'const ftIsMs ='), fn(FBY, 'ftLabel')].join('\n')
    + '\nreturn { ftIsSelectFilter, ftLabel };')(...Object.values(ctx));
  const sel = (attrs, first) => ({ tagName: 'SELECT', options: [{ value: '', text: first }, { value: 'cut', text: 'Cut - pieces' }],
    hasAttribute: n => n in attrs, getAttribute: n => attrs[n] });
  const type = sel({ 'data-ftf': 'Order type' }, 'Cut and running');
  ok('the panel takes a select marked data-ftf, whatever its first option says', !!F.ftIsSelectFilter(type));
  ok('without the mark "Cut and running" is not one of the panel\'s filters (why it stayed loose before)', !F.ftIsSelectFilter(sel({}, 'Cut and running')));
  ok('the chip and the label read "Order type"', F.ftLabel(type) === 'Order type');
}

/* ---- which controls a tab leaves out ---- */
{
  const F = new Function(stmt(VPS, 'const vpBarHides =') + '\nreturn { vpBarHides };')();
  const hides = (id, tab, office) => F.vpBarHides(id, tab, office);
  ok('Cut / Running on Bulk orders, a printer\'s own sign-in: shown', hides('vpType', 'bulk', false) === false);
  ok('Cut / Running on Bulk orders, the office\'s printer view: SHOWN (it was hidden)', hides('vpType', 'bulk', true) === false);
  ok('Cut / Running on Vendor sent, the office\'s printer view: shown', hides('vpType', 'vsent', true) === false);
  ok('Cut / Running on Completed: shown', hides('vpType', 'done', false) === false);
  ok('Cut / Running on Custom orders: hidden (all of them are cut pieces)', hides('vpType', 'shop', false) === true && hides('vpType', 'shop', true) === true);
  ok('Cut / Running on RFD and Daily challan: hidden, nothing to narrow', hides('vpType', 'rfd', false) === true && hides('vpType', 'dch', true) === true);
  ok('the View choice stays out of the office\'s one table', hides('vpView', 'bulk', true) === true && hides('vpView', 'vsent', true) === true);
  ok('the View choice stays on a printer\'s own Bulk tab, and out of Custom', hides('vpView', 'bulk', false) === false && hides('vpView', 'shop', false) === true);
  ok('Status, search and Excel are only left out of RFD and Daily challan',
    ['vpStatus', 'vpQ', 'vpExport'].every(id => hides(id, 'bulk', true) === false && hides(id, 'shop', true) === false && hides(id, 'rfd', false) === true && hides(id, 'dch', false) === true));
}

/* ---- what the bar asks for ---- */
{
  const mk = tab => {
    const vals = { vpStatus: 'Placed', vpType: 'running', vpQ: '  Red ', vpAt: '', vpSub: '', vpCol: '', vpSz: '', vpPri: '', vpFrom: '', vpTo: '' };
    const ctx = { VP: { tab }, $: id => ({ value: vals[id] }) };
    return new Function(...Object.keys(ctx), stmt(VPS, 'const vpF = () => ({', '\n});\n') + '\nreturn vpF;')(...Object.values(ctx))();
  };
  ok('on Bulk the pick narrows by order type', mk('bulk').type === 'running');
  ok('in the office view on Vendor sent it narrows too', mk('vsent').type === 'running');
  ok('on Custom orders a pick made elsewhere is ignored (no control there to undo it)', mk('shop').type === '');
  ok('the other fields are read as before', mk('shop').status === 'Placed' && mk('shop').q === 'red');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
