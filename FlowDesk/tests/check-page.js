#!/usr/bin/env node
/* Checks the Flowdesk page BEFORE it is sent anywhere (runs on every pull request touching FlowDesk/ and before every deploy).
 * Nothing is executed and no network is used. It fails (exit 1) when:
 *   - a <script> in index.html does not parse;
 *   - Firebase or the old Supabase-Auth calls came back into the page;
 *   - supabase-config.js does not point at the Ridhi Apps project or is missing the roles list;
 *   - the page calls a database function that 03_table_auth.sql does not create (the two drifting apart is the likely mistake);
 *   - the page is too small to be Flowdesk.
 * Run by hand:  node FlowDesk/tests/check-page.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('index.html'), cfg = read('supabase-config.js'), sql = read('03_table_auth.sql');

const problems = [];
const need = (ok, msg) => { if (!ok) problems.push(msg); };

// 1. every inline script parses (including the text/plain "app" script that the page runs after login)
const re = /<script([^>]*)>([\s\S]*?)<\/script>/g;
let m, n = 0;
while ((m = re.exec(html))) {
  if (/\bsrc=/.test(m[1])) continue;
  n++;
  try { new vm.Script(m[2], { filename: 'inline-script-' + n }); }
  catch (e) { problems.push('inline script ' + n + ' does not parse: ' + e.message); }
}
need(n >= 2, 'expected at least 2 inline scripts, found ' + n);

// 2. the old logins must not return
need(!/firebase/i.test(html), 'index.html mentions firebase');
need(!/sb\.auth|supabase\.createClient|supabase-js/i.test(html), 'index.html uses Supabase Auth / supabase-js; Flowdesk has its own login');
need(!/gstatic\.com|cdn\./i.test(html), 'index.html loads something from an outside address');

// 3. the config
need(/xkpktnsdmpkwaingvdbd\.supabase\.co/.test(cfg), 'supabase-config.js does not point at the Ridhi Apps project');
need(/key:\s*"sb_publishable_[A-Za-z0-9_]+"/.test(cfg), 'supabase-config.js has no publishable key');
need(!/service_role|sb_secret_/i.test(cfg + html), 'a secret key is in the page');
need(/window\.ROLES\s*=\s*\[/.test(cfg), 'supabase-config.js has no ROLES list');

// 4. every function the page calls exists in the SQL
// direct calls fdRpc('x', ...) and the People screen's helper act('x', ...)
const called = new Set([...html.matchAll(/\b(?:fdRpc|act)\('([a-z_]+)'/g)].map(x => x[1]));
const made = new Set([...sql.matchAll(/create (?:or replace )?function flowdesk\.([a-z_]+)\(/gi)].map(x => x[1]));
need(called.size >= 11,'found only ' + called.size + ' database calls in the page');
for (const f of called) need(made.has(f), 'the page calls flowdesk.' + f + '() but 03_table_auth.sql does not create it');

// 5. size
need(html.length >= 20000, 'index.html is only ' + html.length + ' bytes; too small to be Flowdesk');

if (problems.length) {
  console.error('FlowDesk page check FAILED:\n - ' + problems.join('\n - '));
  process.exit(1);
}
console.log('FlowDesk page check ok: ' + n + ' scripts parse, ' + called.size + ' database calls all exist (' + [...called].sort().join(', ') + ')');
