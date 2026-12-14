/* A PART-SENT LINE SHOWS IN BOTH TABS (Ravi, 7 Dec: a printer sent a few of an order and the whole line went to Vendor sent).
 *   node tests/vendor-part-sent-test.js
 *   VP_FILE=<broken vendor-portal.js> node tests/vendor-part-sent-test.js   (must FAIL: the teeth run)
 * The real vpPendingRecv / vpLineIsVs / vpStillToSend / vpLineIsOpen are cut out of src/ and run against stubs for what is ordered,
 * sent and received. Made-up figures only. What must hold, for a line of 10:
 *   8 sent, none received   -> Vendor sent (the 8 wait) AND Bulk (2 left to send, Send box)
 *   10 sent, none received  -> Vendor sent only
 *   8 sent, 8 received      -> Bulk only (2 left)
 *   nothing sent            -> Bulk only
 *   a rejected batch        -> back in Bulk for what the printer must send again
 *   done or history         -> neither */
const fs = require('fs'), path = require('path');
const file = process.env.VP_FILE ? path.resolve(process.env.VP_FILE) : path.join(__dirname, '..', 'src', 'app', 'vendors', 'portal', 'vendor-portal.js');
const VP = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const line = head => { const i = VP.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return VP.slice(i, VP.indexOf('\n', i)) + '\n'; };
const PARTS = [line('const vpVsRound ='), line('const vpPendingRecv ='), line('const vpLineIsVs ='), line('const vpStillToSend ='), line('const vpLineIsOpen =')].join('\n');
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' -- ' + d : '')); } };

/** One line of 10: how much the printer sent (kept), how much we received, and whether it is done or history. */
function lineOf(sent, recv, flags) {
  const f = flags || {}, l = { sent, recv };
  const ctx = {
    vpQty: () => 10, vpOrdOf: () => 10, vpSentKept: (o, x) => x.sent, vpRecvOf: (x) => ({ qty: x.recv }),
    vpLineIsDone: () => !!f.done, vpLineIsHist: () => !!f.hist,
  };
  const names = Object.keys(ctx);
  const R = new Function(...names, PARTS + '\nreturn { vpLineIsVs, vpLineIsOpen, vpStillToSend };')(...names.map(k => ctx[k]));
  return { inVs: R.vpLineIsVs({}, l), inBulk: R.vpLineIsOpen({}, l), left: R.vpStillToSend({}, l) };
}

const part = lineOf(8, 0);
ok('8 of 10 sent, none received: in Vendor sent', part.inVs);
ok('…and still in Bulk, with 2 left to send', part.inBulk && part.left === 2, JSON.stringify(part));
const full = lineOf(10, 0);
ok('10 of 10 sent, none received: in Vendor sent only', full.inVs && !full.inBulk && full.left === 0, JSON.stringify(full));
const got = lineOf(8, 8);
ok('8 sent and all 8 received: out of Vendor sent, in Bulk for the 2 left', !got.inVs && got.inBulk && got.left === 2, JSON.stringify(got));
const none = lineOf(0, 0);
ok('nothing sent: Bulk only', !none.inVs && none.inBulk && none.left === 10, JSON.stringify(none));
const rej = lineOf(5, 5);
ok('a batch we rejected leaves less sent: back in Bulk for what must be sent again (10 - 5)', rej.inBulk && rej.left === 5, JSON.stringify(rej));
const done = lineOf(8, 0, { done: true }), hist = lineOf(10, 10, { hist: true });
ok('a done line is in neither tab', !done.inVs && !done.inBulk);
ok('a history line is in neither tab', !hist.inVs && !hist.inBulk);
ok('sent more than ordered (approved extra): nothing left to send, not in Bulk', !lineOf(12, 0).inBulk && lineOf(12, 0).left === 0);
/* the wiring: both tab filters ask the one rule, so the tab and its count agree */
const partOk = VP.slice(VP.indexOf('const vpPartOk ='), VP.indexOf('const vpOnPin'));
ok('the Bulk / Custom filter asks vpLineIsOpen', /: vpLineIsOpen\(o, l\)\)/.test(partOk));
ok('the tab count (hasOpen) asks vpLineIsOpen too, so the tab is drawn for a part-sent line', /const hasOpen = o => voLines\(o\)\.some\(l => l && vpLineIsOpen\(o, l\)\)/.test(VP));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
