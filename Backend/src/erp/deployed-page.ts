/* WHICH ERP PAGE IS LIVE (30 Nov). The server must run the same page code the staff run, or the two disagree after every
 * release (30 Nov: 75 order lines differed only because today's release was on main but not yet live).
 * The ERP's deploy job marks the commit it put live with the git tag `live-site` (.github/workflows/replenish-hosting.yml).
 * This reads that tag from GitHub, takes Replenish-App/public/index.html of THAT commit, and keeps it in a cache folder
 * named by the commit, so a new release is picked up by itself and an unchanged one costs one small fetch. Read only. */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE = 'Replenish-App/public/index.html';
const SHA = /^[0-9a-f]{40}$/;

export interface LivePage { sha: string; path: string }

/** git, run in the repository, without a pager; throws with git's own words. */
function git(repo: string, args: string[], maxBuffer = 64e6): Buffer {
  return execFileSync('git', ['--no-pager', ...args], { cwd: repo, maxBuffer, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
}

/** The live commit and its page file. fetch=false skips asking GitHub (tests, or no network): the tag as already known. */
export function livePage(repo: string, cacheDir: string, o: { fetch?: boolean } = {}): LivePage {
  if (o.fetch !== false) git(repo, ['fetch', '-q', 'origin', '+refs/tags/live-site:refs/tags/live-site']);
  const sha = git(repo, ['rev-parse', 'live-site^{commit}']).toString().trim();
  if (!SHA.test(sha)) throw new Error(`deployed-page: the live-site tag gave "${sha.slice(0, 50)}"`);
  mkdirSync(cacheDir, { recursive: true });
  const path = join(cacheDir, `erp-page-${sha.slice(0, 12)}.html`);
  if (!existsSync(path)) {
    const html = git(repo, ['show', `${sha}:${PAGE}`]);
    if (html.length < 100_000 || !html.includes('<script type="module">')) throw new Error(`deployed-page: ${PAGE} at ${sha.slice(0, 12)} does not look like the ERP page`);
    writeFileSync(path + '.part', html);
    renameSync(path + '.part', path);   // the finished file appears only when whole
  }
  return { sha, path };
}

/* THE SAME, WITHOUT GIT (2 Dec): the Droplet container has no git and no repository, so it reads over HTTPS from GitHub
 * (the repository is public: no key). The tag gives the commit, raw.githubusercontent.com gives the page at that commit.
 * Pages are cached by commit as above. */
export interface HttpPageOpts { repo?: string; fetch?: typeof fetch; timeoutMs?: number }
const GH_REPO = 'ravikumar7357/ridhi-apps';

async function ghJson(url: string, f: typeof fetch, ms: number): Promise<any> {
  const r = await f(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'r-one-backend' }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`deployed-page: GitHub answered ${r.status} for ${url}`);
  return r.json();
}

/** The live commit and its page file, over HTTPS. */
export async function livePageHttp(cacheDir: string, o: HttpPageOpts = {}): Promise<LivePage> {
  const f = o.fetch || fetch, ms = o.timeoutMs ?? 30_000, repo = o.repo || GH_REPO;
  const ref = await ghJson(`https://api.github.com/repos/${repo}/git/ref/tags/live-site`, f, ms);
  let sha = String(ref?.object?.sha || ''), type = String(ref?.object?.type || '');
  if (type === 'tag') sha = String((await ghJson(`https://api.github.com/repos/${repo}/git/tags/${sha}`, f, ms))?.object?.sha || '');   // an annotated tag points at a tag object first
  if (!SHA.test(sha)) throw new Error(`deployed-page: the live-site tag gave "${sha.slice(0, 50)}"`);
  mkdirSync(cacheDir, { recursive: true });
  const path = join(cacheDir, `erp-page-${sha.slice(0, 12)}.html`);
  if (!existsSync(path)) {
    const r = await f(`https://raw.githubusercontent.com/${repo}/${sha}/${PAGE}`, { headers: { 'User-Agent': 'r-one-backend' }, signal: AbortSignal.timeout(ms * 2) });
    if (!r.ok) throw new Error(`deployed-page: GitHub answered ${r.status} for ${PAGE} at ${sha.slice(0, 12)}`);
    const html = Buffer.from(await r.arrayBuffer());
    if (html.length < 100_000 || !html.includes('<script type="module">')) throw new Error(`deployed-page: ${PAGE} at ${sha.slice(0, 12)} does not look like the ERP page`);
    writeFileSync(path + '.part', html);
    renameSync(path + '.part', path);
  }
  return { sha, path };
}

/** Like livePageSource, over HTTPS: the answer is kept up to date in the background (every `everyMs`, default 10 min), so
 *  callers get it at once. Await `ready` before the first use; until a first good answer, calling it throws. */
export function livePageHttpSource(cacheDir: string, o: HttpPageOpts & { everyMs?: number; onError?: (e: unknown) => void } = {}) {
  let last: LivePage | null = null, firstError: unknown = null;
  const ask = async () => {
    try { last = await livePageHttp(cacheDir, o); }
    catch (e) { if (last) o.onError?.(e); else firstError = e; }
  };
  const ready = ask();
  const timer = setInterval(ask, o.everyMs ?? 600_000); timer.unref?.();
  const get = (): LivePage => {
    if (last) return last;
    throw firstError instanceof Error ? firstError : new Error('deployed-page: the live ERP page is not read yet — try again in a minute');
  };
  return Object.assign(get, { ready, stop: () => clearInterval(timer) });
}

/** The live page, asking GitHub at most every `everyMs` (default 10 min); between asks the last answer is used. If asking
 *  fails, the last good answer stays in use (and the failure is passed to `onError`); with no good answer yet it throws. */
export function livePageSource(repo: string, cacheDir: string, o: { everyMs?: number; now?: () => number; onError?: (e: unknown) => void } = {}) {
  const every = o.everyMs ?? 600_000, now = o.now || Date.now;
  let last: LivePage | null = null, askedAt = -Infinity;
  return (): LivePage => {
    if (last && now() - askedAt < every) return last;
    askedAt = now();
    try { last = livePage(repo, cacheDir); }
    catch (e) { if (!last) throw e; o.onError?.(e); }
    return last;
  };
}
