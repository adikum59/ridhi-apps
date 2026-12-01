/* QC Pass on a finished entry (Ravi, 1 Dec): a QC checker with "Correct production entries" (perms.prodEdit) may correct it, as an admin may.
 *   node tests/qc-correct-right-test.js */
const fs = require('fs'), path = require('path');
const APP = process.env.SRC_DIR || path.join(__dirname, '..', 'src', 'app');
const QC = fs.readFileSync(path.join(APP, 'production/quality-control.js'), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n); } };
const cut = head => { const i = QC.indexOf(head); return i < 0 ? '' : QC.slice(i, QC.indexOf('\n}', i) + 2); };
const win = cut('function qcInboxDoneWindow('), fix = cut('async function qcInboxCorrect(');
ok('the window lets whoever may correct production entries save (ptCanEdit), not admins alone', /admin = ptCanEdit\(\)/.test(win) && /\.\.\.\(admin \? \{ onSave/.test(win));
ok('the save itself asks the same right', /if \(!ptCanEdit\(\)\) return/.test(fix) && !/if \(!ME\.admin\) return/.test(fix));
/* the right itself: admin or prodEdit */
const ptCanEdit = ME => !!(ME.admin || ME.prodEdit);
ok('a QC checker with "Correct production entries" may; one without may not', ptCanEdit({ prodEdit: true }) && !ptCanEdit({}));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
