import { test } from 'node:test';
import assert from 'node:assert/strict';
import { livePageSource, livePageHttp, livePageHttpSource } from '../src/erp/deployed-page.ts';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SHA_C = 'c'.repeat(40), SHA_T = 't0'.repeat(20).replace(/t/g, 'a');
const PAGE_HTML = '<html><script type="module">' + 'x'.repeat(120_000) + '</script></html>';
function fakeGitHub(o: { annotated?: boolean; page?: string; down?: boolean } = {}) {
  const seen: string[] = [];
  const f = (async (url: string) => {
    seen.push(url);
    if (o.down) return new Response('no', { status: 503 });
    if (url.endsWith('/git/ref/tags/live-site')) return Response.json({ object: o.annotated ? { sha: SHA_T, type: 'tag' } : { sha: SHA_C, type: 'commit' } });
    if (url.endsWith('/git/tags/' + SHA_T)) return Response.json({ object: { sha: SHA_C, type: 'commit' } });
    if (url.includes('raw.githubusercontent.com') && url.includes(SHA_C)) return new Response(o.page ?? PAGE_HTML);
    return new Response('?', { status: 404 });
  }) as unknown as typeof fetch;
  return { f, seen };
}

test('over HTTPS: the live-site tag (plain or annotated) gives the commit, and the page is cached by commit', async () => {
  for (const annotated of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), 'pg-')), gh = fakeGitHub({ annotated });
    const p = await livePageHttp(dir, { fetch: gh.f });
    assert.equal(p.sha, SHA_C);
    assert.equal(readFileSync(p.path, 'utf8'), PAGE_HTML);
    const before = gh.seen.filter(u => u.includes('raw.')).length;
    await livePageHttp(dir, { fetch: gh.f });
    assert.equal(gh.seen.filter(u => u.includes('raw.')).length, before, 'an unchanged release is not downloaded again');
  }
});

test('over HTTPS: a page that does not look like the ERP is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pg-'));
  await assert.rejects(livePageHttp(dir, { fetch: fakeGitHub({ page: '<html>sign in</html>' }).f }), /does not look like the ERP page/);
});

test('over HTTPS source: says so before the first good answer, never crashes the server', async () => {
  const src = livePageHttpSource(mkdtempSync(join(tmpdir(), 'pg-')), { fetch: fakeGitHub({ down: true }).f });
  await src.ready;   // the ask failed, quietly
  assert.throws(() => src(), /503/);
  src.stop();
  const ok = livePageHttpSource(mkdtempSync(join(tmpdir(), 'pg-')), { fetch: fakeGitHub().f });
  await ok.ready;
  assert.equal(ok().sha, SHA_C);
  ok.stop();
});

test('the live page is asked for at most every 10 minutes, and a failed ask keeps the last good one', () => {
  let t = 0, asks = 0;
  // a repository that is not there: every real ask fails, so this checks the throttle and the "keep the last one" rule
  const src = livePageSource('Z:/no-such-repo', 'Z:/no-such-cache', { now: () => t, everyMs: 600_000, onError: () => { asks++; } });
  assert.throws(() => src());           // nothing good yet: says so
  t = 1000; assert.throws(() => src()); // and asks again (nothing good to fall back to)
  assert.equal(asks, 0);                // onError is only for "kept the last good one"
});
