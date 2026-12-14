/* runTransaction on ERP data (shared/erp-data/build.js): node shared/erp-data/tests/run-transaction-test.js
 * Builds a tiny page that imports runTransaction, runs the shim with stand-ins for ERP data, and checks the reads and the one save. */
'use strict';
const path = require('path'), fs = require('fs'), os = require('os');
const { sellora } = require('../build.js');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? ' — ' + x : '')); } };

const page = `<!doctype html><html><head><title>t</title></head><body><script type="module">
import { getFirestore, doc, getDoc, setDoc, runTransaction }
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
</script></body></html>`;
const out = sellora(page);
const mod = out.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
ok('the Firestore import keeps the real runTransaction under another name', /runTransaction as __real_runTransaction/.test(mod));
ok('…and the page gets the ERP data runTransaction', /const runTransaction = async \(db, fn\)/.test(mod));
ok('writeBatch is still refused', (() => { try { sellora(page.replace('runTransaction }', 'runTransaction, writeBatch }')); return false; } catch (e) { return /writeBatch/.test(e.message); } })());

/* run the shim: drop the import line, keep the helpers, with stand-ins for window.__R1 */
const body = mod.replace(/import \{[^}]*\}\s*from "[^"]+";/, '');
const rpcCalls = [], saves = [];
const store = { 'history/T1': { status: 'open', hist: [] } };
const window = { __R1: {
  reads: 0,
  rpc: async (fn, b) => { rpcCalls.push([fn, b]); return store[b.p_coll + '/' + b.p_id] ?? null; },
  sbSave: async ch => { saves.push(ch); },
  origFetch: null,
} };
const run = new Function('window', 'auth', body + '\nreturn { runTransaction };');
const { runTransaction } = run(window, undefined);
const ref = (c, id) => ({ id, path: c + '/' + id, parent: { id: c, path: c } });

(async () => {
  const r1 = await runTransaction({}, async tx => {
    const s = await tx.get(ref('history', 'T1'));
    if (!s.exists()) throw new Error('gone');
    const n = Object.assign({}, s.data(), { status: 'done' });
    tx.set(ref('history', 'T1'), n);
    return n;
  });
  ok('tx.get reads the document from ERP data (fs_get)', rpcCalls.length === 1 && rpcCalls[0][0] === 'fs_get' && rpcCalls[0][1].p_coll === 'history' && rpcCalls[0][1].p_id === 'T1');
  ok('the function\'s answer is returned', r1 && r1.status === 'done');
  ok('the write goes in ONE save, as a put of the whole document', saves.length === 1 && saves[0].length === 1 && saves[0][0].k === 'put' && saves[0][0].p === 'fs/history/T1' && saves[0][0].v.status === 'done');

  const r2 = await runTransaction({}, async tx => { const s = await tx.get(ref('history', 'NOPE')); return s.exists() ? 'x' : 'it is no longer in the list'; });
  ok('a missing document: exists() is false, nothing is saved', r2 === 'it is no longer in the list' && saves.length === 1);

  await runTransaction({}, async tx => { tx.update(ref('adsActions', 'A1'), { 'a.b': 1, c: 2 }); tx.delete(ref('adsActions', 'A2')); tx.set(ref('adsActions', 'A3'), { x: { y: 1 } }, { merge: true }); });
  const last = saves[saves.length - 1].map(c => c.k + ' ' + c.p).join(', ');
  ok('update / delete / set-merge become patch / delete / patch, all in one save', last === 'patch fs/adsActions/A1/a/b, patch fs/adsActions/A1/c, delete fs/adsActions/A2, patch fs/adsActions/A3/x/y', last);

  let threw = '';
  try { await runTransaction({}, async tx => { await tx.get(ref('config', 'api')); }); } catch (e) { threw = e.message; }
  ok('config/* (the API keys) is refused inside a transaction', /config/.test(threw));

  const before = saves.length; threw = '';
  try { await runTransaction({}, async tx => { tx.set(ref('history', 'T9'), { a: 1 }); throw new Error('stop'); }); } catch (e) { threw = e.message; }
  ok('the function throws → nothing is saved, the error reaches the screen', threw === 'stop' && saves.length === before);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
