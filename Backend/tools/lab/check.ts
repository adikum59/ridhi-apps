/* Run every Save Lab button once and print what happened:   node tools/lab/check.ts [text to match in the group or title]
 * Each button runs from a fresh pretend database, so one button never depends on another. A button that CRASHES, or that is
 * refused only because a page lookup is missing, is a gap in the lab, not a result. */
import { makeLab } from './index.ts';
import { fill } from './core.ts';

const only = (process.argv[2] || '').toLowerCase();
const lab = makeLab();
let n = 0, saved = 0, refused = 0;
for (const p of lab.presets) {
  if (only && !(p.g + ' ' + p.t + ' ' + p.a).toLowerCase().includes(only)) continue;
  lab.reset();
  const j = await lab.run({ action: p.a, as: p.who, body: fill(p.b) });
  const r: any = j.result, full = (j.log as any[]).map(l => l.error).filter(Boolean)[0];
  n++; r.ok ? saved++ : refused++;
  const touched = Object.keys(j.added).length + Object.keys(j.changed).length + Object.keys(j.removed).length;
  console.log(`${r.ok ? 'SAVED  ' : 'REFUSED'} [${p.g}] ${p.t} (${p.a}, as ${p.who}) — ${r.ok ? 'records touched ' + touched : String(full || r.error).slice(0, 160)}`);
}
console.log(`\n${n} buttons: ${saved} saved, ${refused} refused`);
