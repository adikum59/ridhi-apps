/* RAVI'S AMAZON PROJECTION METHOD (1 Dec 2026) — replenishment/projection-method.js.   node tests/proj-method-test.js
 * The fixture is a slice of his two workbooks (RIDHI_ / CPC_Amazon_SKU_Projection_Dec26-Jun27.xlsx): every SKU of a few whole categories (peers are
 * per category, so a whole category gives the same peers), with its last 12 months' sales as the snapshot's lym and the workbook's Dec-26 … Jun-27.
 * What must hold, on 1 Dec 2026: established SKUs and Not projected come out exactly as the workbook (±1 for rounding); new launches and
 * listed-no-sales mostly so; Jan 2027 is a whole month; the running month counts the days left; replForecast uses it in view 'a'. */
const fs = require('fs'), path = require('path');
const rd = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const SRC = rd('src/app/replenishment/projection-method.js'), MS = rd('src/app/core/multi-select-filter.js');
/* the fixture holds sales numbers, so it stays out of git (tests/*.json is ignored): without it only the wiring is checked */
const FXF = path.join(__dirname, 'proj-method-fixture.json'), HAVE = fs.existsSync(FXF), FX = HAVE ? JSON.parse(fs.readFileSync(FXF, 'utf8')) : null;
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' - ' + d : '')); } };
const RealDate = Date;
if (HAVE) {
global.Date = class extends RealDate { constructor(...a) { if (!a.length) super(2026, 11, 1, 10); else super(...a); } static now() { return new RealDate(2026, 11, 1, 10).getTime(); } };
const REPL = { SP: { rows: FX.SP }, CPC: { rows: FX.CPC } };
const X = new Function('REPL', 'nf', SRC + '\nreturn { xmProj, xmIndex };')(REPL, v => String(v));
const months = [11, 0, 1, 2, 3, 4, 5].map((m, i) => ({ y: i ? 2027 : 2026, m, days: new RealDate(i ? 2027 : 2026, m + 1, 0).getDate(), dim: new RealDate(i ? 2027 : 2026, m + 1, 0).getDate() }));
const tally = {}, bad = [];
['SP', 'CPC'].forEach(br => FX[br].forEach(r => {
  const t = tally[r.type] = tally[r.type] || [0, 0];
  months.forEach((p, i) => {
    const got = X.xmProj(r, p); t[0]++;
    if (got && Math.abs(got.q - r.xl[i]) <= 1) t[1]++; else if (r.type === 'Established' && bad.length < 8) bad.push(r.sku + ' ' + i + ' ' + (got && got.q) + ' vs ' + r.xl[i]);
  });
}));
const share = k => tally[k] ? tally[k][1] / tally[k][0] : 1;
ok('established SKUs: as the workbook (±1), 99% or more of SKU-months (one odd Amazon.Found SKU the workbook zeroes)', share('Established') >= 0.99, JSON.stringify(tally.Established) + ' ' + bad.join('; '));
ok('Not projected (Ridhi Discontinue / Need Listing): 0 as the workbook', share('Not projected') === 1, JSON.stringify(tally['Not projected']));
ok('new launches: at least 90% of SKU-months as the workbook', share('New launch') >= 0.9, JSON.stringify(tally['New launch']));
ok('listed, no sales yet: at least 90% as the workbook', share('New - no sales yet') >= 0.9, JSON.stringify(tally['New - no sales yet']));
console.log('    (' + Object.entries(tally).map(([k, v]) => k + ' ' + v[1] + '/' + v[0]).join(', ') + ')');
/* the weights and peers, on two SKUs worked out by hand from the workbook */
const one = sku => ['SP', 'CPC'].map(b => FX[b].find(r => r.sku === sku)).find(Boolean);
const tb = X.xmProj(one('CPCTBXRU004'), months[1]);
ok('CPCTBXRU004 (launched Jun): 70% own + 30% peers of the same category & size (its colour has fewer than 3 peers)', /70% own/.test(tb.how) && /same category & size/.test(tb.how) && Math.abs(tb.base - 124.22) < 0.05, tb.how);
const pm = X.xmProj(one('RTME-S-003'), months[1]);
ok('RTME-S-003 (launched Oct): 50/50, own run-rate from November only (the launch month left out)', /50% own/.test(pm.how) && /92 sold Nov ÷/.test(pm.how) && Math.abs(pm.base - 60.0) < 0.05, pm.how);
/* the running month counts the days left, like a typed Proj */
const part = X.xmProj(one('CPCTBXRU004'), Object.assign({}, months[0], { days: 10, partial: true }));
ok('running month: the whole-month number × days left ÷ days in the month', part.whole === one('CPCTBXRU004').xl[0] && part.q === Math.round(part.whole * 10 / 31) && part.part, JSON.stringify(part));
ok('spring only in Mar–May', X.xmProj(one('CPCTBXRU004'), months[3]).sp > 1 && X.xmProj(one('CPCTBXRU004'), months[1]).sp === 1);
ok('a SKU in neither list gives null (replForecast falls back)', X.xmProj({ sku: 'NOPE-1' }, months[1]) === null);
global.Date = RealDate;
} else console.log('  (no proj-method-fixture.json here: the workbook comparison is skipped)');
/* wiring */
ok('replForecast uses xmProj in the default view, the older article × colour only as a fallback', /typeof xmProj === 'function' \? xmProj\(r, p\) : null\) \|\| acProj\(r, p\)/.test(MS));
ok('the hover line explains base × category × colour × trend', /f\.ac && f\.ac\.xm/.test(MS) && /category \$\{a\.cat\}/.test(MS));
ok('ORDER carries projection-method.js and no longer the upload', /replenishment\/projection-method\.js/.test(rd('src/app/ORDER')) && !/projection-excel/.test(rd('src/app/ORDER')));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
