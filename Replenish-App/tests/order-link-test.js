/* AN ORDER FROM A LINK — core/nav.js navHashOrder + orders/order-ticker.js ordOpenOrder, run on a fake page.
 *   node tests/order-link-test.js
 * Ravi, 17 Nov 2026: the report mail's PDFs should be actionable — a click on an order number opens the Order Console
 * searched to that order. What must hold: "#ord?q=<order>" names the Order Console AND the order; a plain "#ord" or any
 * other screen names no order; odd characters are refused; opening fills the console's search; sign-in reads the order
 * before showTab rewrites the address; and a broken copy of the rule makes this suite fail. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const rd = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const APP = path.join(__dirname, '..', 'src', 'app');
const NAV = rd(path.join(APP, 'core', 'nav.js'));
const TICKER = rd(path.join(APP, 'orders', 'order-ticker.js'));
const AUTH = rd(path.join(APP, 'core', 'auth.js'));

let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); } };

/** One top-level function's source, by name. */
function fnSrc(src, name) {
  const at = src.indexOf('\nfunction ' + name + '(');
  if (at < 0) throw new Error('no function ' + name);
  const end = src.indexOf('\n}\n', at);
  return src.slice(at, end + 3);
}
/** The address rules, loaded on a fake page whose address is `hash`. */
function linkRules(hash, navSrc) {
  const s = navSrc || NAV;
  const ctx = { location: { hash }, URLSearchParams, TAB_NAV_IDS: ['ord', 'fab', 'rep', 'vend'] };
  vm.createContext(ctx);
  vm.runInContext(['navHashParts', 'navHashTab', 'navHashOrder', 'navHashPrinter'].map(n => fnSrc(s, n)).join('\n'), ctx);
  return ctx;
}

console.log('== the address names the screen and the order ==');
{
  const p = linkRules('#ord?q=AMZ-01092026-01');
  ok('"#ord?q=AMZ-01092026-01" opens the Order Console', p.navHashTab() === 'ord', p.navHashTab());
  ok('…searched to that order', p.navHashOrder() === 'AMZ-01092026-01', p.navHashOrder());
  ok('a Shopify number with # in it (sent as %23) is kept', linkRules('#ord?q=%237441').navHashOrder() === '#7441');
  ok('a plain "#ord" names no order', linkRules('#ord').navHashOrder() === '');
  ok('another screen names no order', linkRules('#rep?q=AMZ-1').navHashOrder() === '');
  ok('another screen still opens as before', linkRules('#fab').navHashTab() === 'fab');
  ok('odd characters are refused', linkRules('#ord?q=%3Cscript%3E').navHashOrder() === '');
  ok('a screen this app does not have is refused', linkRules('#xyz?q=AMZ-1').navHashTab() === '');
}

console.log('\n== opening the order ==');
{
  const tabs = [], fired = [];
  const box = { value: '', dispatchEvent: e => fired.push(e.type) };
  const ctx = { showTab: t => tabs.push(t), $: id => (id === 'odQ' ? box : null), setTimeout: f => f(),
    Event: function (type) { this.type = type; }, ordClearFilters: () => {}, SHOP_ONLY: () => false, ORD: {} };
  vm.createContext(ctx);
  vm.runInContext(fnSrc(TICKER, 'ordOpenOrder'), ctx);
  ctx.ordOpenOrder('B2B-26082026-01');
  ok('it shows the Order Console', tabs.join() === 'ord', tabs.join());
  ok('…and puts the order in its search', box.value === 'B2B-26082026-01', box.value);
  ok('…and tells the search it changed', fired.join() === 'input', fired.join());
  ok('the red strip opens orders the same way', /ordOpenOrder\(b\.dataset\.otkno\)/.test(TICKER));
  ok('sign-in reads the order before showTab rewrites the address',
     /const linkOrder = navHashOrder\(\), linkPrinter = navHashPrinter\(\);\s*if \(linkPrinter && typeof flowVpLinkPrepare === 'function'\) flowVpLinkPrepare\(linkPrinter\);\s*showTab\(navHashTab\(\) \|\| ME\.tabs\[0\]\);\s*if \(linkOrder\) ordOpenOrder\(linkOrder\);/.test(AUTH));
  ok('a link followed while the app is open opens the order', /if \(no\) \{ ordOpenOrder\(no\); return; \}/.test(NAV));
}

console.log('\n== the linked order shows whatever was selected before (28 Nov) ==');
{
  const BULK = rd(path.join(APP, 'shopify', 'bulk-entry.js'));
  /* a console left on Shopify with filters set, and a made-up order book */
  const console_ = (lines, o) => {
    o = o || {};
    const boxes = { odView: 'shopsku', odSrc: 'SHP', odStatus: 'open', odOrd: 'SHP-1', odD1: '2026-11-01', odQ: 'old' };
    const els = {};
    const ctx = { showTab: () => {}, setTimeout: f => f(), Event: function (type) { this.type = type; }, SHOP_ONLY: () => !!o.shopOnly, ORD: {}, ORD_KPI: 'cut',
      obUC: s => String(s || '').trim().toUpperCase(), ordLines: () => lines,
      $: id => els[id] || (els[id] = { value: boxes[id] || '', dispatchEvent: () => {} }) };
    vm.createContext(ctx);
    const clear = BULK.slice(BULK.indexOf('\nfunction ordClearFilters('), BULK.indexOf('\n}\n', BULK.indexOf('\nfunction ordClearFilters(')) + 3);
    vm.runInContext(clear + fnSrc(TICKER, 'ordOpenOrder') + fnSrc(TICKER, 'ordLinkView'), ctx);
    ctx.ordOpenOrder(o.no || 'B2B-1'); ctx.ordLinkView();
    return { ctx, v: id => ctx.$(id).value };
  };
  const open = [{ orderNo: 'B2B-1', open: true }, { orderNo: 'B2B-1', open: false }, { orderNo: 'AMZ-2', open: false, shopOrderNo: '#77' }];
  const a = console_(open);
  ok('the order book opens, searched to the order', a.v('odView') === 'book' && a.v('odQ') === 'B2B-1', a.v('odView') + ' ' + a.v('odQ'));
  ok('…with every filter and tile cleared', ['odSrc', 'odStatus', 'odOrd', 'odD1'].every(id => !a.v(id)) && a.ctx.ORD_KPI === '');
  a.ctx.$('odView').value = 'shopsku'; a.ctx.ordLinkView();
  ok('…and the next choice of view is the person\'s own', a.v('odView') === 'shopsku' && !a.ctx.ORD.linkNo);
  ok('an order with nothing open is shown under complete & handed over', console_(open, { no: 'AMZ-2' }).v('odView') === 'bookdone');
  ok('…also when the link carries the shop\'s own number', console_(open, { no: '#77' }).v('odView') === 'bookdone');
  const early = console_([]);
  ok('the book not read yet: the choice waits for it', early.v('odView') === 'book' && early.ctx.ORD.linkNo === 'B2B-1');
  ok('a Shopify-only account keeps its own view', console_(open, { shopOnly: true }).v('odView') === 'shopsku');
  const asks = BULK.indexOf('\n  ordLinkView();'), reads = BULK.indexOf('\n  let v = ordView();');
  ok('the console asks on every draw, before it reads the view', asks > 0 && asks < reads);
}

console.log('\n== a linked screen stays: My work today does not open over it (28 Nov) ==');
{
  const FRIENDLY = rd(path.join(APP, 'core', 'friendly.js'));
  const step = (AUTH.match(/\n  (if \(navHashTab\(\) && typeof frStayOnLink === 'function'\) frStayOnLink\(\);)\n/) || [])[1] || '';
  const atSignIn = (FRIENDLY.match(/\n    (if \(!FR\.touched\) frHomeShow\(\);)\n/) || [])[1] || '';
  const keeps = (FRIENDLY.match(/\nfunction frStayOnLink\(\) \{[^\n]*\}\n/) || [])[0] || '';
  /* sign-in on a fake page: is My work today opened? */
  const homeOpens = hash => {
    const ctx = linkRules(hash);
    let opened = false;
    ctx.FR = { touched: false }; ctx.frHomeShow = () => { opened = true; };
    vm.runInContext(keeps + step + atSignIn, ctx);
    return opened;
  };
  ok('the app opened with no screen named starts on My work today', atSignIn && homeOpens('') && homeOpens('#'));
  ok('a screen link or reload stays on its screen', !homeOpens('#fab') && !homeOpens('#ord?q=AMZ-1') && !homeOpens('#vend?printer=VND004'));
  ok('an address that is no screen starts on My work today', homeOpens('#xyz'));
  ok('the linked screen is read before showTab rewrites the address', AUTH.indexOf(step) > 0 && AUTH.indexOf(step) < AUTH.indexOf('showTab(navHashTab() || ME.tabs[0]);'));
  const ids = JSON.parse((NAV.match(/const TAB_NAV_IDS = (\[[^\]]*\]);/) || [])[1] || '[]');
  const menu = [...new Set((rd(path.join(APP, '..', 'index.html')).match(/<a [^>]*class="nav[^"]*"[^>]*>|<a [^>]*>/g) || [])
    .map(a => (a.match(/href="#([a-z]+)"/) || [])[1]).filter(Boolean))];
  const lost = ['flow', 'gdesk', 'dash', 'access', 'fab', 'ord', 'pbase'].filter(k => menu.includes(k) && !ids.includes(k));
  ok('a link to PPC, Greige Desk, Dashboard and Access names its screen too', menu.includes('flow') && !lost.length, 'not recognised: ' + lost.join(' '));
}

console.log('\n== a printer from a link (the printer delay mail) ==');
{
  const p = linkRules('#vend?printer=VND004&late=1');
  ok('"#vend?printer=VND004&late=1" opens the Vendor Portal', p.navHashTab() === 'vend', p.navHashTab());
  ok('…as that printer, late only', JSON.stringify(p.navHashPrinter()) === '{"code":"VND004","late":true}', JSON.stringify(p.navHashPrinter()));
  ok('without late=1 it shows every line', linkRules('#vend?printer=VND004').navHashPrinter().late === false);
  ok('odd characters in the printer are refused', linkRules('#vend?printer=%3Cb%3E').navHashPrinter() === null);
  ok('another screen names no printer', linkRules('#ord?printer=VND004').navHashPrinter() === null);
  const FLOW = rd(path.join(APP, 'flow', 'flow-vendor.js'));
  const ctx = { VP: { dueOnly: '', rows: [1] }, FLOW_VP_AS: null, $: () => null };
  vm.createContext(ctx);
  vm.runInContext('var FLOW_VP_AS = null;' + fnSrc(FLOW, 'flowVpLinkPrepare') + '; this.get = () => FLOW_VP_AS;', ctx);
  ctx.flowVpLinkPrepare({ code: 'VND004', late: true });
  ok('the portal is set to look as that printer', ctx.get() && ctx.get().code === 'VND004');
  ok('…with late only on and a fresh read', ctx.VP.dueOnly === 'late' && ctx.VP.rows === null);
  ok('a link followed while the app is open opens the printer', /if \(printer && typeof flowVpLinkPrepare === 'function'\) \{ flowVpLinkPrepare\(printer\); showTab\('vend'\); return; \}/.test(NAV));
  ok('the printer picker shows the printer the link asked for', /if \(FLOW_VP_AS\) \{ sel\.value = FLOW_VP_AS\.code;/.test(FLOW));
  const loose = NAV.replace("return /^[A-Za-z0-9_-]{1,20}$/.test(code) ? { code, late: q.get('late') === '1' } : null;", "return { code, late: q.get('late') === '1' };");
  ok('teeth: a copy without the printer check lets <b> through', loose !== NAV && linkRules('#vend?printer=%3Cb%3E', loose).navHashPrinter().code === '<b>');
}

console.log('\n== the link\'s screen, not My work today ==');
{
  ok('a link to an order or a printer stops My work today opening on top', /if \(\(linkOrder \|\| linkPrinter\) && typeof FR !== 'undefined'\) FR\.touched = true;/.test(AUTH));
  const FRIENDLY = rd(path.join(APP, 'core', 'friendly.js'));
  ok('My work today still opens on top only when nobody went anywhere (FR.touched)', /if \(!FR\.touched\) frHomeShow\(\);/.test(FRIENDLY));
  ok('the link is read before My work today decides', AUTH.indexOf('FR.touched = true') > AUTH.indexOf('navHashPrinter()') && AUTH.indexOf('FR.touched = true') < AUTH.indexOf('Somebody who approves requests'));
}

console.log('\n== teeth ==');
{
  const loose = NAV.replace(/return \/\^\[A-Za-z0-9#\]\[A-Za-z0-9#_\\-\]\{0,59\}\$\/\.test\(no\) \? no : '';/, "return no;");
  ok('teeth: the copy really is broken', loose !== NAV);
  ok('teeth: a copy without the character check lets <script> through', linkRules('#ord?q=%3Cscript%3E', loose).navHashOrder() === '<script>');
  const noSplit = NAV.replace("return at < 0 ? { tab: h, query: '' } : { tab: h.slice(0, at), query: h.slice(at + 1) };", "return { tab: h, query: '' };");
  ok('teeth: a copy that does not split at "?" loses the screen', linkRules('#ord?q=AMZ-1', noSplit).navHashTab() === '');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
