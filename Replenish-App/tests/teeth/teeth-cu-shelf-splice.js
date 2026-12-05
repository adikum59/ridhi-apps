/* TEETH for the cc346f3d/92c05940 splice in greige-desk.js (cuWhyNot/cuMake): break the cut-piece redirect and the
 * running-cloth shelf check on purpose and tests/greige-custom-orders-test.js must fail every time.
 *   node tests/teeth/teeth-cu-shelf-splice.js */
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const FILE = path.join(__dirname, '..', '..', 'src', 'app', 'flow', 'greige-desk.js');
const src = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
const breaks = {
  'a ticked cut piece no longer reaches cuCutGo': s => s.replace(
    "  if (cut.length) {\n    if (typeof flowCpCardSave !== 'function') { alert('The cutting list is not in this app.'); return; }\n    cuCutGo(cut); return;\n  }\n",
    ''),
  'a running-cloth fabric ticked beyond the shelf is no longer refused': s => s.replace(
    "  if (over.length) { lmSay('err', over.map(function (o) { return o.fabric + ': ' + m1(o.ticked) + ' m ticked, the shelf holds ' + m1(o.shelf) + ' m'; }).join(' · ') + ' — untick lines first.'); return; }\n",
    ''),
};
let bad = 0;
for (const [name, f] of Object.entries(breaks)) {
  const t = f(src);
  if (t === src) { console.log('  COULD NOT BREAK IT (anchor missing): ' + name); bad++; continue; }
  const tmp = path.join(require('os').tmpdir(), 'teeth-cu-shelf-splice.js');
  fs.writeFileSync(tmp, t);
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'greige-custom-orders-test.js')], { env: Object.assign({}, process.env, { GD_FILE: tmp }), encoding: 'utf8' });
  const caught = r.status !== 0;
  console.log((caught ? '  BITES  ' : '  MISSED ') + name + (caught ? '' : ' — the suite still passed'));
  if (!caught) bad++;
}
console.log(bad ? `\n${bad} break(s) not caught` : '\nevery break was caught');
process.exit(bad ? 1 : 0);
