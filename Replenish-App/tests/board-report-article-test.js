/* BOARD REPORT, BY ARTICLE (Ravi, 2 Dec: "is report me article wise report bhi add krdo like embroider wale orders ki 1 report same for others").
 * src/app/orders/board-report.js: brArticleSections groups every pending piece by subtype (articleType when a line has none), whatever step it is
 * at, so one PDF covers (say) every Embroidery Pillow Cover order no matter where each piece sits — the same way Printer receive already reaches
 * each printer as one list. The toggle (By step / By article) sits over the same table; a line's total pending is the sum of EVERY stage's
 * waiting count, so part cut + part issued is not missed or doubled.
 *   node tests/board-report-article-test.js */
const fs = require('fs'), path = require('path');
const rd = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const BR = rd('src/app/orders/board-report.js'), SB = rd('src/app/orders/shp-board.js');
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' - ' + d : '')); } };
const cut = (src, re) => { const i = src.search(re); if (i < 0) throw new Error(re + ' not found'); return src.slice(i, src.indexOf('\n}', i) + 2); };
const line = (src, re) => { const i = src.search(re); if (i < 0) throw new Error(re + ' not found'); return src.slice(i, src.indexOf('\n', i)) + '\n'; };

/* shpbStages, cut out of shp-board.js (real logic, not a stand-in), so the W-sum is checked against the app's own stage math. */
const STAGES_SRC = cut(SB, /^function shpbStages\(/m);
const CONST_SRC = line(SB, /^const SHPB_STAGE_BG/m);
const STUBS = {
  shpbStockOf: () => 0, shpbScrapOf: () => ({ scrap: 0, qc: 0 }), spOf: () => null, shpbIsQuilt: () => false,
  shpbFillSum: () => 0, shpbFillOf: () => null, shpbGated: () => false, shpbFlowOf: () => null, shpbKey: (o, s) => o + '|' + s,
  SHPB: { pressBy: {} },
};
function callArticleSections(pend) {
  const keys = Object.keys(STUBS);
  const stagesFn = new Function(...keys, CONST_SRC + STAGES_SRC + '\nreturn shpbStages;')(...keys.map(k => STUBS[k]));
  const BLK = cut(BR, /^const BR_W_KEYS/m) + '\n' + cut(BR, /^function brArticleSections\(/m);
  return new Function('shpbStages', BLK + '\nreturn brArticleSections;')(stagesFn)(pend);
}

console.log('== brLinePend: every stage\'s own queue, added - a piece not yet RECEIVED is still pending somewhere, never double-counted ==');
{
  // qty 10, cut 10, issued 4, nothing received yet: 6 still have to be issued, and the 4 already issued are still pending (with the
  // karigar, waiting to be received) - every one of the 10 is still outstanding, split across two different stages' own queues.
  const r = { qty: 10, cutReq: true, cut: 10, issued: 4, rejected: 0, received: 0, pressed: 0 };
  const keys = Object.keys(STUBS);
  const shpbStages = new Function(...keys, CONST_SRC + STAGES_SRC + '\nreturn shpbStages;')(...keys.map(k => STUBS[k]));
  const s = shpbStages([r]);
  ok('cut is done (cutW 0); issue (6) and receive (4) are both still waiting', s.cutW === 0 && s.issW === 6 && s.recW === 4, JSON.stringify({ cutW: s.cutW, issW: s.issW, recW: s.recW }));
  const BLK = cut(BR, /^const BR_W_KEYS/m) + '\n' + cut(BR, /^function brArticleSections\(/m);
  const { brLinePend } = new Function('shpbStages', BLK + '\nreturn { brLinePend };')(shpbStages);
  ok('brLinePend sums every stage: all 10 are still outstanding, none double-counted', brLinePend(r) === 10, brLinePend(r));
}

console.log('== brArticleSections: grouped by subtype, every pending piece whatever step it is at ==');
{
  const lineOf = (sub, at, qty, cut_, issued) => ({ qty, articleSubtype: sub, articleType: at, cutReq: true, cut: cut_, issued, rejected: 0, received: 0, pressed: 0 });
  const pend = [
    lineOf('Embroidery Pillow Cover', 'Pillow Cover', 10, 10, 4),   // 10 outstanding (6 to issue, 4 to receive) - see above
    lineOf('Embroidery Napkin', 'Napkin', 5, 0, 0),                 // 5 outstanding (all still to cut) - a different subtype, its own section
    lineOf('Embroidery Pillow Cover', 'Pillow Cover', 0, 0, 0),     // a zero-qty line - nothing outstanding, left out entirely
    lineOf('Square Tablecloth', 'Tablecloth', 8, 2, 0),             // 8 outstanding - a non-embroidery subtype, its own section
  ];
  const secs = callArticleSections(pend);
  const names = secs.map(s => s.title);
  ok('one section per subtype, sorted, a zero-qty line adds nothing', JSON.stringify(names) === JSON.stringify(['Embroidery Napkin', 'Embroidery Pillow Cover', 'Square Tablecloth']), JSON.stringify(names));
  const emb = secs.find(s => s.title === 'Embroidery Pillow Cover');
  ok('"Embroidery Pillow Cover" carries only its one real line, at 10 pcs (the zero-qty line is not in it)', emb.lines.length === 1 && emb.lines[0].pcs === 10, JSON.stringify(emb.lines));
  const nap = secs.find(s => s.title === 'Embroidery Napkin');
  ok('"Embroidery Napkin" is its own section (not merged into "Embroidery Pillow Cover")', nap.lines.length === 1 && nap.lines[0].pcs === 5);
  const tc = secs.find(s => s.title === 'Square Tablecloth');
  ok('a non-embroidery subtype gets the same treatment', tc.lines.length === 1 && tc.lines[0].pcs === 8);
  ok('every section has id/step/title set the way the row renderer (and PDF filename) expects, with no "who"', secs.every(s => s.id === 'art:' + s.title && s.step === s.title && s.who === ''));
}

console.log('== wired on the page: the toggle, and the table switches source by it ==');
{
  ok('renderShpBoardReport reads SHPB.reportBy and calls brArticleSections for "article"', /const by = SHPB\.reportBy === 'article' \? 'article' : 'step';\n  const secs = by === 'article' \? brArticleSections\(pend\) : brSections\(pend, done\);/.test(BR));
  ok('the toggle buttons are drawn over the table (By step / By article)', /bySeg\('step', 'By step'\)/.test(BR) && /bySeg\('article', 'By article'\)/.test(BR));
  ok('clicking one sets SHPB.reportBy and redraws', /const by = e\.target\.closest && e\.target\.closest\('\[data-br-by\]'\); if \(by\) \{ SHPB\.reportBy = by\.getAttribute\('data-br-by'\); renderShpBoard\(\); return; \}/.test(BR));
  ok('the first column header says "Article" in that mode, "Step - who has it" otherwise', /th\(0, by === 'article' \? 'Article' : 'Step · who has it', 'left'\)/.test(BR));
  ok('an empty article list says so, rather than an empty table', /Nothing pending\.<\/td><\/tr>/.test(BR));
  ok('PDF, WhatsApp and mail still read the same way for an article section (brFileName / brSummary use sec.title, unchanged)', /brFileName = sec => \(brBoardName\(\) \+ ' ' \+ sec\.title/.test(BR));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
