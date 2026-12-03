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
