/* SAVE LAB — try the ERP server saves in a browser, with no real database.
 *
 *   cd Backend && node tools/save-lab.ts        then open  http://127.0.0.1:8899
 *
 * What runs is the REAL door (src/erp/door.ts) and the REAL save code (src/erp/actions/*). What does not: the database.
 * Records live in memory (the same fake the tests use, test/fake-tx-db.ts), so nothing here can reach Supabase, Firebase,
 * the dev test link or main. It listens on 127.0.0.1 only. Stop it with Ctrl-C; every restart (or the Reset button) starts
 * again from the sample records. The buttons live in tools/lab/group-*.ts. The same lab, with no server at all, is built into
 * ONE page by  node tools/build-test-html.mjs  (Replenish-App/public/test.html).
 *
 * What it can NOT show: the real database's own functions (sync, cache, rights tables). Those need a real copy. */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { makeLab } from './lab/index.ts';

const PORT = Number(process.env.LAB_PORT || 8899);
const lab = makeLab();

const send = (res: any, code: number, type: string, body: string) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
const readBody = (req: any) => new Promise<string>((ok, no) => { let b = ''; req.on('data', (c: Buffer) => { b += c; if (b.length > 1_000_000) { no(new Error('too big')); req.destroy(); } }); req.on('end', () => ok(b)); req.on('error', no); });

const server = createServer(async (req, res) => {
  try {
    const url = String(req.url || '/').split('?')[0];
    if (req.method === 'GET' && (url === '/' || url === '/index.html')) return send(res, 200, 'text/html; charset=utf-8', await readFile(new URL('./save-lab.html', import.meta.url), 'utf8'));
    if (req.method === 'GET' && url === '/api/state') return send(res, 200, 'application/json', JSON.stringify(lab.state()));
    if (req.method === 'POST' && url === '/api/reset') return send(res, 200, 'application/json', JSON.stringify(lab.reset()));
    if (req.method === 'POST' && url === '/api/run') return send(res, 200, 'application/json', JSON.stringify(await lab.run(JSON.parse(await readBody(req) || '{}'))));
    send(res, 404, 'text/plain', 'not found');
  } catch (e) { send(res, 200, 'application/json', JSON.stringify({ result: { ok: false, error: String((e as Error)?.message || e) } })); }
});
server.listen(PORT, '127.0.0.1', () => console.log(`SAVE LAB on http://127.0.0.1:${PORT}  (in-memory only — no real database)`));
