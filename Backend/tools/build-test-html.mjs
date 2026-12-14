// Builds ONE self-contained page — the Save Lab with the real door and save code inside it, no server —
// into Replenish-App/public/test.html.      cd Backend && node tools/build-test-html.mjs
// Needs esbuild (npm install in Replenish-App). Nothing is deployed; the file only goes live if the ERP hosting is deployed.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const repl = path.resolve(here, '..', '..', 'Replenish-App');
const esbuild = createRequire(path.join(repl, 'package.json'))('esbuild');

const r = await esbuild.build({
  entryPoints: [path.join(here, 'lab', 'browser-entry.ts')],
  bundle: true, platform: 'browser', format: 'iife', target: 'es2022', write: false, logLevel: 'warning', minify: true,
  alias: { 'node:crypto': path.join(here, 'lab', 'crypto-shim.ts') },
});
const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const page = readFileSync(path.join(here, 'save-lab.html'), 'utf8');
if (!page.includes('<!--LAB_BUNDLE-->')) throw new Error('save-lab.html has lost its <!--LAB_BUNDLE--> marker');
const out = page.replace('<!--LAB_BUNDLE-->', () => '<script>' + js + '</script>');
const to = path.join(repl, 'public', 'test.html');
writeFileSync(to, out);
console.log(`test.html built: ${(out.length / 1024).toFixed(0)} KB -> ${to}`);
