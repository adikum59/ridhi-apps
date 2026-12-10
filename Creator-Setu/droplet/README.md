# Creator Setu on the shared Droplet (`/setu`): the files and the order of work

Written 7 Dec 2026, memory plan added 8 Dec 2026. **Nothing here is installed yet.** It copies how Flowmerce runs on the same Droplet
(`flowmerce-main/droplet/` in the ridhi-apps repository).

Creator Setu runs as ONE app container, `setu`, next to R-one, the ERP pages, Flowmerce and RidhiHR360, and is reached at
`https://erp.ridhiblockprint.info/setu`. Its scheduler (it replaces Netlify's three scheduled functions) is a timer inside that
same container since 8 Dec 2026 ("Memory", below); there is no second container. The database stays where it is (Supabase): nothing about the data moves.

Until "Switch day" (below) the live site stays on Netlify (`https://creator-growth-engine.netlify.app`) and the team keeps using it.

## The files

| File | What it is | Where on the Droplet |
|---|---|---|
| `docker-compose.yml` | the one app container (capped at 420 MB, no published port, bash health check, the scheduler timer allowed) | `/opt/setu/` |
| `setu-ticks.mjs` | **fallback only, not used**: the old separate scheduler container ("Way back", below) | not copied |
| `deploy-setu.sh` | switches to a new image, waits for healthy, goes back by itself if it isn't (root-owned) | `/opt/setu/` |
| `setup-deploy-setu-user.sh` | makes the `deploy-setu` login whose key can run only the deploy script | `/opt/setu/` |
| `front-door-setu.location` | the nginx rule for `/setu` | `/opt/setu/` |
| `install-front-door.sh` | adds that rule to the live front-door file, tests nginx, puts the old file back if nginx says no | `/opt/setu/` |
| `.env.example` | the list of settings Setu needs (names only, no values) | becomes `/opt/setu/.env` |
| `../Dockerfile`, `../.dockerignore` | how the image is built (no secrets, no build cache inside) | GitHub builds it |
| `.github/workflows/setu-droplet.yml` | test, build the image, wait for approval, deploy | GitHub |
| `.github/workflows/setu-checks.yml` | lint, type check, tests and the `/setu` build on every pull request that touches `Creator-Setu/` | GitHub |

## Memory

The Droplet has 2 GB in total. Setu must fit in what is left: **one container, `mem_limit` = `memswap_limit` = 420m,
`--max-old-space-size=256`**, aiming at a whole peak of about 360 MB.

What was done to get there (memory plan of 8 Dec 2026):

- pages' code loads on first visit instead of all at start; only the Radix parts in use; no image optimizer (`next.config.ts`);
- one database client per server instead of two (`src/lib/db.ts`);
- the AWS S3, Anthropic and email libraries load only when first used (none is used today);
- the health check asks with bash over `/dev/tcp`, not by starting a second Node process every 30 s;
- the scheduler is a timer inside the app (`src/lib/in-app-scheduler.ts`), so the `setu-ticks` container (about 45-50 MB)
  is gone. It runs only when `SETU_IN_APP_SCHEDULER=1` (set in `docker-compose.yml`, never on Netlify) **and**
  `SCHEDULER=on` (in `.env`, only from Switch day);
- `MALLOC_ARENA_MAX=2` (fewer glibc memory pools for Prisma's engine over days).

Measured **before** the Droplet, on the office PC (Windows, Node 24, a local test database with about 2,000 creators, local
stand-ins for every outside service), with the same `/setu` standalone server the image runs:

| | Before | After |
|---|---|---|
| Idle | 176 MB | 85 MB |
| 3 people opening all pages at once | 352 MB | 314 MB |
| CSV import, 1,999 rows / 2.9 MB (the largest allowed) | 394 MB | 357 MB |
| Daily, 10-minute and Monday jobs | 382-383 MB | 325-326 MB |
| Highest heap | 154 MB | 121 MB |

Windows and Node 24 are not Linux and Node 22, and a local database is not Supabase over the network: **the real numbers are
only known from the memory trial on the Droplet** (below).

**Watch the whole Droplet, not only Setu.** The Droplet's caps already add up to more than 2 GB (Flowmerce 1g, HR360 600m,
rone-backend 384m, plus small ones), before Setu's 420m. That is safe only while every container stays well under its cap,
so check the whole Droplet's memory too (DigitalOcean > the Droplet > Insights > Memory, and `free -m`). Run `free -m`
before the first deploy: if "available" is under about 500 MB, resize the Droplet first (2 GB to 4 GB, about $6 a month
more, the owner's yes first), as Flowmerce's README describes.

## Order of work (nothing is public until step 10, nothing runs on a timer until Switch day)

1. **Umesh, sudo:** `sudo install -d -o ridhi -g ridhi /opt/setu`.
2. **Copy the five server files** (`docker-compose.yml`, `deploy-setu.sh`, `setup-deploy-setu-user.sh`,
   `front-door-setu.location`, `install-front-door.sh`) into `/opt/setu/` (`setu-ticks.mjs` only if going back to it).
   They must keep Unix line endings (`droplet/.gitattributes` makes git do that; if copied by hand from Windows, run `sed -i 's/\r$//' /opt/setu/*`).
3. **On the office PC:** a new key, `ssh-keygen -t ed25519 -C setu-ci -f $HOME\.ssh\setu_deploy` (empty passphrase; do not
   overwrite `rone_deploy`, `erp_deploy` or `flowmerce_deploy`). Copy `setu_deploy.pub` to `/opt/setu/deploy-key.pub`.
4. **Umesh, sudo:** `sudo bash /opt/setu/setup-deploy-setu-user.sh`. It ends with "DONE: deploy-setu can only run ...".
   If it prints an ssh allow-list (`allowusers ...`), add `deploy-setu` to it, as was done for `deploy-flowmerce`.
5. **The owner, on the server:** `/opt/setu/.env`, file mode 600 (`chmod 600 /opt/setu/.env`), typed or pasted by the owner
   (never in chat, the repository or GitHub). Start from `.env.example` and the values on Netlify, with these differences:
   - `APP_URL=https://erp.ridhiblockprint.info/setu` (WITH `/setu`, no slash at the end);
   - `AUTH_URL=https://erp.ridhiblockprint.info` (WITHOUT `/setu`, no slash at the end). It must be set: without it
     sign-in sends people to a wrong address;
   - `AUTH_TRUST_HOST=true`;
   - `SCHEDULER=off` (the rehearsal: nothing runs on a timer, Netlify keeps doing that);
   - every other value the same as Netlify, especially `AUTH_SECRET`, `ADDRESS_ENCRYPTION_KEY` and the Supabase addresses;
   - one setting per line, no spaces around `=`; a value with a `$` in it goes inside single quotes.
6. **Image access (Umesh):** the Droplet already signs in to GitHub's image store (ghcr.io) to pull R-one and Flowmerce. The
   same sign-in must be able to read the new private image `ghcr.io/ravikumar7357/creator-setu`. A classic token with
   `read:packages` covers it; a fine-grained token needs this package added. Checked in step 8 (the pull fails if not).
7. **GitHub (Ravi or Umesh, admin):** Settings > Environments > New environment `setu-production` (required reviewer = the
   owner, branch `main` only) and three environment secrets: `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS` (same lines as in
   `flowmerce-production`), `DEPLOY_SSH_KEY` (the whole `setu_deploy` file from step 3).
8. **First image:** Actions > "Creator Setu on the Droplet — build, deploy" > Run workflow on `main`. The checks and the build
   take about 10 minutes and send nothing to the Droplet. Then approve in `setu-production`. The deploy waits up to
   5 minutes for "healthy"; if the app never comes up on the first try it is stopped, so it can't eat the Droplet's memory.
9. **Look at the logs (Umesh, sudo):** `sudo docker logs setu` should show "Ready" and the line
   "scheduler: SCHEDULER is off". `sudo docker ps` shows `setu` as `(healthy)`.
10. **Go live on the address (Umesh, sudo):** `sudo bash /opt/setu/install-front-door.sh`, then open
    `https://erp.ridhiblockprint.info/setu/health` (it shows `"status":"ok"`) and `https://erp.ridhiblockprint.info/setu`.

## The rehearsal (after step 10, while Netlify is still the live site)

This copy uses the **live database**. Everything done here is real. So in the rehearsal only look, sign in and sign out:
do not send messages, create orders or import files.

- Sign in, open Today, Creators, one creator, Orders and Reports. Sign out, and check you are really signed out.
- The address bar must always keep `/setu` (no jump to `https://erp.ridhiblockprint.info/login`).
- A creator's selection or upload link shown on the page must start with `https://erp.ridhiblockprint.info/setu/`.
- The internal check, with no secret on the screen (Umesh, sudo):
  `sudo docker exec setu node -e "fetch('http://127.0.0.1:3000/setu/api/cron/check',{headers:{authorization:'Bearer '+process.env.CRON_SECRET}}).then(r=>r.text()).then(console.log)"`
  Every line in `results` must say `ok`, and `addressKeyFingerprint` must be the same as on Netlify's check.

## Switch day (the droplet becomes the live site)

Pick a quiet hour that is not Monday morning, and not 07:45 to 08:15 IST (the daily job).

1. **Stop Netlify's timers.** Netlify > the site > Site configuration > Environment variables > delete `CRON_SECRET`, then
   Deploys > Trigger deploy > Deploy site (a setting only reaches the functions with a new deploy; this uses build credits).
   After it, Netlify's functions log "APP_URL (or URL) and CRON_SECRET must be set" and call nothing.
   Check it at the next 10-minute mark: Netlify > Logs > Functions > job-tick.
2. **Start the droplet's timers.** `SCHEDULER` is now read by the app itself (the timer inside the `setu` container; the
   compose file already sets `SETU_IN_APP_SCHEDULER=1`). In `/opt/setu/.env` set `SCHEDULER=on`, then make it take effect:
   `sudo /opt/setu/deploy-setu.sh "$(cat /opt/setu/.last_good)"`.
   `sudo docker logs setu` now says "scheduler: SCHEDULER is on", and at the next 10-minute mark (08:30 to 20:20 IST) a line
   `scheduler: job-tick: 200 ...`.
   **Never have both on.** Two schedulers send the Monday email twice and run the daily jobs twice.
3. **Change the outside addresses that point at the app** (every one that holds the old address):
   - **Meta app** (developers.facebook.com > the app):
     - Facebook Login for Business > Settings > Valid OAuth Redirect URIs: add
       `https://erp.ridhiblockprint.info/setu/api/meta/callback` (keep the Netlify one until Netlify is switched off).
     - App settings > Basic: App domains add `erp.ridhiblockprint.info`; Privacy Policy URL
       `https://erp.ridhiblockprint.info/setu/privacy`; Terms of Service URL `.../setu/terms`; User data deletion URL
       `.../setu/data-deletion`. App Review was submitted with the Netlify addresses: ask before changing these while the
       review is open.
   - **Cloudflare R2** (creators' file uploads): the bucket's CORS rule, `AllowedOrigins`, add
     `https://erp.ridhiblockprint.info` (the address only, no `/setu`). Without it uploads from the new address fail.
   - **Umesh's ERP:** the address his ERP posts order updates to becomes
     `https://erp.ridhiblockprint.info/setu/api/erp/orders/<reference>` (same `ERP_SECRET`).
   - **The team:** new bookmark `https://erp.ridhiblockprint.info/setu`; drag the "Check in Creator Setu" button again from
     Add creator (the old one opens Netlify); add the phone home-screen app again.
   - Nothing to change for Amazon (SP-API), Dropbox, YouTube or the AI scoring: they never call Setu back.
4. **Links already sent to creators** (selection and upload links, the weekly email) point at
   `creator-growth-engine.netlify.app`. Keep the Netlify site up until those have been used; later it can be turned into a
   redirect to `https://erp.ridhiblockprint.info/setu`.

## Going back to Netlify (if the droplet copy misbehaves)

The data is in Supabase for both, so nothing has to be copied back.

1. Droplet: `SCHEDULER=off` in `/opt/setu/.env`, then `sudo /opt/setu/deploy-setu.sh "$(cat /opt/setu/.last_good)"`.
2. Netlify: put `CRON_SECRET` back (the old value from the office PC copy), Trigger deploy.
3. Tell the team to use `https://creator-growth-engine.netlify.app` again. The Netlify Meta return address was kept in step 3.

## Database changes (migrations)

The app **never** changes the database structure when it starts. When a release brings a new folder in `prisma/migrations/`,
run it once, **before** approving that release's deploy:

- **As today, from the office PC** (in the Setu folder, with `DIRECT_URL` in `.env`): `pnpm db:migrate`.
- **Or from the new image on the Droplet** (the image carries the schema and the migrations; `<tag>` is the commit of the
  build waiting for approval):
  `cd /opt/setu && sudo env IMAGE_TAG=<tag> docker compose run --rm --no-deps web npx -y prisma@6.19.3 migrate deploy --schema prisma/schema.prisma`
  (it downloads the Prisma tool for that run only; 6.19.3 is the version in pnpm-lock.yaml).

## The memory trial (after Switch day, normal use for a day)

Umesh runs, with sudo, a few times in the day (the last one at the end):

```
sudo docker stats --no-stream setu
sudo docker inspect -f '{{.State.OOMKilled}} restarts={{.RestartCount}}' setu
free -m
```

and looks at DigitalOcean > the Droplet > Insights > Memory for the whole day.

| After a day of normal use | Do this |
|---|---|
| Setu peak under ~380 MB, `OOMKilled=false`, `restarts=0` | Keep 420m |
| Setu peak 380-420 MB, or a restart | Raise `mem_limit`/`memswap_limit` to 450m (the ceiling) |
| `OOMKilled=true`, "heap out of memory" in `docker logs setu`, or a peak at 450m | Go back (below) and resize the Droplet |
| Whole Droplet above ~85% memory for a day (DigitalOcean Insights > Memory) | Resize the Droplet or lower a container's cap, even if Setu is under 420m |

A changed cap takes effect with `sudo /opt/setu/deploy-setu.sh "$(cat /opt/setu/.last_good)"` after editing
`/opt/setu/docker-compose.yml`.

**Way back** (the earlier settings): in `/opt/setu/docker-compose.yml` set `mem_limit`/`memswap_limit` to 640m and
`--max-old-space-size=448`, put the ticks service back (it is in this file's git history before 8 Dec 2026; copy
`setu-ticks.mjs` to `/opt/setu/` too) and remove `SETU_IN_APP_SCHEDULER` (so only one scheduler can run), then
`sudo /opt/setu/deploy-setu.sh "$(cat /opt/setu/.last_good)"`.

## How a change reaches the Droplet

1. A pull request that touches `Creator-Setu/` runs "Creator Setu — checks": lint, type check, tests and the `/setu` build.
   Merge only when green.
2. A merge into `main` that changes `Creator-Setu/` (not its `docs/`, `droplet/`, README or the Netlify files) starts
   "Creator Setu on the Droplet — build, deploy" by itself: the same checks again, then the image.
3. The deploy waits for an approver in `setu-production` (Actions > the run > Review deployments). Approve when nobody is
   in the middle of an import, because Setu is down for about a minute while it switches. Rejecting it leaves the old image.
4. Changes to the files in this folder are NOT deployed by GitHub: copy them to `/opt/setu/` by hand (step 2), then
   `sudo /opt/setu/deploy-setu.sh "$(cat /opt/setu/.last_good)"`.

## Going back (a bad release)

- A deploy that never turns healthy goes back by itself within 5 minutes. By hand:
  `ssh -i setu_deploy deploy-setu@<host> "<older-commit-sha>"`.
- The front door: `sudo cp -p /opt/edge/rone.conf.<time>.bak /opt/edge/conf.d/rone.conf`, then
  `sudo docker exec edge-nginx nginx -t && sudo docker exec edge-nginx nginx -s reload`.
- Stop Setu only: `cd /opt/setu && sudo docker compose down` (everything else keeps running; `/setu` gives a 502).

## Speed (10 Dec 2026)

Umesh measured `/setu/today` at 15 s, `/setu/orders` at 8.5 s and `/setu/health` at 2.9 s. The database is in Virginia and
the Droplet in Bangalore, so every round trip to the database costs about 0.22 s. Two things made that slow:

1. **`pgbouncer=true` in `DATABASE_URL`.** With it, Prisma wraps every query in `BEGIN`, `DEALLOCATE ALL`, the query and
   `COMMIT`: four round trips instead of one. That is why `/health` (a single `SELECT 1`) took 2.9 s. Each query also holds
   its connection about four times longer, so pages queue for the pool and some loads fail with P2024 ("Timed out
   fetching a new connection from the connection pool"). `pgbouncer=true` is for Supabase's transaction pooler (port 6543),
   which suits Netlify's short-lived functions. The Droplet runs one long-lived server, which is what the **session
   pooler** (port 5432, the `DIRECT_URL` address) is for.
2. **Too many queries, run one after another.** Home ran about 70 queries; its nine task queues alone were 36, because
   Prisma runs a nested read as one query per level, one level after the other. Gifts loaded each page of gifts in seven
   steps in a row.

**What to set in `/opt/setu/.env`** (then redeploy or restart `setu`):

```
DATABASE_URL=<the DIRECT_URL value>?connection_limit=5
```

That is the session pooler address with no `pgbouncer=true`. `connection_limit=5` keeps Setu's share of Supabase's pool
small while Netlify is still live. After Switch day, `connection_limit=10` makes Home a little faster (table below).
**Check the pool size first:** Supabase > Project Settings > Database > Connection pooling (Pool Size). Setu's limit plus
what Netlify uses must stay under it. Needs verification on our plan.

**What the code does now** (pull request "Setu speed"): Home's queues are read in two steps of flat queries (36 queries
became 5), a person's four message counts became one read, the four connection-health reads became one, the "has the
daily run run?" check is remembered in the server for 6 hours instead of asked on every Home load, the unused campaign
name in Recent activity is no longer read, and Gifts reads its gifts, items, products, creator records, campaigns and
creators in three steps instead of seven. The pages show exactly the same text as before. That was checked by saving
Home (four ways), Gifts (two ways) and Admin from the old and new code on the same data and comparing them.

**Measured** on the office PC: the local test database (about 2,000 creators) behind a stand-in link that adds 0.11 s
each way and 0.66 s to every new connection, like Bangalore to Virginia. Pages were warmed up first, then loaded five times:

| Page | Before (old code, `pgbouncer=true`, 5) | New code, `pgbouncer=true`, 5 | New code, session pooler, 5 | New code, session pooler, 10 |
|---|---|---|---|---|
| `/health` | 1.3 s | 1.2-1.5 s | 0.25-0.26 s | 0.26 s |
| `/today` | 22-36 s | 11-19 s, some P2024 errors | 1.7-2.0 s | 1.5-2.2 s |
| `/today?all=1` | (not measured) | 15-19 s | 1.8-2.5 s | 1.5-1.8 s |
| `/orders` | 15-24 s | 17-25 s | 1.3-1.7 s | 1.3-1.8 s |

The first load after the server starts is slower (up to about 2.7 s), while the pool opens its connections. A stand-in is
not the real link: **measure on the Droplet** (below).

**On the Droplet, 10 Dec 2026** (Umesh, from the browser): with the session pooler setting and the OLD code (2691d85),
`/setu/today` 15 s → 5.5 s, `/setu/orders` 8.5 s → 4.4 s, `/setu/health` 2.9 s → 0.62 s (4 s on the first call after a
restart). That matches the "old code, session pooler" row measured here (Today about 5.5 s). The new code is the rest.

**Measuring on the Droplet.** Put `SETU_DB_TIMING=1` in `/opt/setu/.env` and restart `setu`. Every database query then
prints one line in `docker logs setu`: the time, how long it took and the query's shape (tables and columns, never the
values). Open a page, then count its lines with `docker logs --since 1m setu | grep -c " db "`. Remove the setting
afterwards; the lines are noisy.

**The biggest win left** is putting the database and the app in the same region: Supabase in Mumbai or Singapore (a
database move), or Setu on a server in the US. Each makes a round trip about 0.01 s instead of 0.22 s.

## Safety rules

- **One scheduler.** Only Netlify's or Setu's own (the timer inside `setu`, or `setu-ticks` if going back to it) may ever be
  on. `SCHEDULER` stays `off` until Switch day.
- Never add `ports:` to the containers. Never edit `/opt/edge/docker-compose.yml`. Never reuse another project's `.env`,
  deploy user or key.
- Never run `docker compose up` here without a tag: there is no `latest` image. Use `deploy-setu.sh` with a tag.
- Secrets live only in `/opt/setu/.env` (mode 600). The image and GitHub hold none.

## Not tested yet

The three shell scripts were checked for syntax only (`bash -n`). The in-app scheduler's timetable is checked by a test
against `setu-ticks.mjs` for every minute of a week. The bash health check was tried with Git Bash against a stand-in server,
not in Docker. The memory numbers are from Windows and Node 24, not the Droplet. The image was NOT built here (no Docker on the office PC): the first real build is step 8.
The compose file, the nginx rule and the workflows have not been run. A `/setu` standalone build was made on the office PC
(it compiles with no database settings, and the Prisma engine for the Droplet's Linux is included).
