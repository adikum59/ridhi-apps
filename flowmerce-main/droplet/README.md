# Flowmerce on the shared Droplet (`/flowmerce`): the files and the order of work

Written 2 Dec 2026. **Nothing here is installed yet.** The app code is ready and merged (`Flowmerce/docs/operations/hosting-droplet-path.md`).

Flowmerce runs as ONE container, `flowmerce`, next to R-one and RidhiHR360 on the same Droplet, and is reached at
`https://erp.ridhiblockprint.info/flowmerce`. This is a **memory trial**: it is capped at 1 GB first (the Droplet has 2 GB in total),
measured for a day, and the Droplet is resized only if the numbers say so.

## The files

| File | What it is | Where on the Droplet |
|---|---|---|
| `docker-compose.yml` | the container, capped at 1 GB, no published port, health check | `/opt/flowmerce/` |
| `deploy-flowmerce.sh` | switches to a new image, waits for healthy, goes back by itself if it isn't (root-owned) | `/opt/flowmerce/` |
| `setup-deploy-flowmerce-user.sh` | makes the `deploy-flowmerce` login whose key can run only the deploy script | `/opt/flowmerce/` |
| `front-door-flowmerce.location` | the nginx rule for `/flowmerce` | `/opt/flowmerce/` |
| `install-front-door.sh` | adds that rule to the live front-door file, tests nginx, puts the old file back if nginx says no | `/opt/flowmerce/` |
| `../../.github/workflows/flowmerce-droplet.yml` | test, build the image, wait for approval, deploy (starts by itself on a merge into `main` that changes the app in `flowmerce-main/Flowmerce/`, not its docs; or by hand) | GitHub |
| `../../.github/workflows/flowmerce-checks.yml` | the Flowmerce tests and frontend build, on every pull request that touches `flowmerce-main/` | GitHub |

## Order of work (nothing is public until step 9)

0. **You, in Supabase:** the SEO backup bucket and its keys, and the seed copy of the SEO database, as in
   `Flowmerce/docs/operations/hosting-digitalocean.md`, step 1 (bucket `flowmerce-data`, then the S3 keys, then the seed upload with
   `--db "D:\Flowmerce Main\Flowmerce\data\blog-ops.sqlite"`). Keys are shown once; keep them for step 5, never in chat.
1. **Friend, sudo:** `sudo install -d -o ridhi -g ridhi /opt/flowmerce`.
2. **Copy the five server files** (the table above, without the workflow) into `/opt/flowmerce/`.
3. **You, on the office PC:** a new key, `ssh-keygen -t ed25519 -C flowmerce-ci -f $HOME\.ssh\flowmerce_deploy` (empty passphrase; do not
   overwrite `rone_deploy` or `erp_deploy`). Copy `flowmerce_deploy.pub` to `/opt/flowmerce/deploy-key.pub` (strip any Windows line ending).
4. **Friend, sudo:** `sudo bash /opt/flowmerce/setup-deploy-flowmerce-user.sh`.
5. **You, on the server:** `/opt/flowmerce/.env`, file mode 600, typed or pasted by you (never in chat or the repository). Start from
   Flowmerce's own `.env` and follow the table in `hosting-digitalocean.md` step 3, with these differences for the Droplet:
   - **leave out** `HOST`, `PORT`, `GOOGLE_SERVICE_ACCOUNT_FILE`, `ADMIN_PASSWORD`, `FLOWMERCE_TEST_*` and **`CLIENT_IP_HEADER`** (the front door
     passes the visitor's address in `X-Forwarded-For`, which is the default; `do-connecting-ip` is App Platform's and would not exist here);
   - `GOOGLE_SERVICE_ACCOUNT_JSON` is the key file on one line, **inside single quotes**;
   - one setting per line, no spaces around `=`, no wrapped lines (a wrapped line stops Docker Compose reading the whole file);
   - the **rehearsal values**: `SCHEDULER=false`, `ALLOW_LIVE_PUBLISH=false`, `FEDEX_CHECK_MINUTES=0`, `SHIPPING_REFRESH_MINUTES=0`,
     `LITESTREAM_PATH=rehearsal/blog-ops`, `FLOWMERCE_LOGIN_PASSWORD` a new random one (24+ characters). No jobs run and nothing is published.
6. **GitHub:** Settings > Environments > New environment `flowmerce-production` (required reviewer = you, branch `main` only) and three
   environment secrets: `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS` (same lines as in `rone-production`), `DEPLOY_SSH_KEY` (the whole `flowmerce_deploy` file;
   afterwards the row must say "now").
7. **First image:** Actions > "Flowmerce on the Droplet — build, deploy" > Run workflow on `main`. The build takes about 10 minutes and sends nothing to the
   Droplet. Then approve in `flowmerce-production`. The deploy waits up to 5 minutes for "healthy"; if the app never comes up on the first try it
   is stopped, so it can't eat the Droplet's memory.
8. **Look at the logs (friend, sudo):** `sudo docker logs flowmerce` should show the `[flowmerce-hosted]` lines: "loaded the seed copy of the SEO database",
   "continuous backup of the SEO database is running", "frontend is up".
9. **Go live on the address (friend, sudo):** `sudo bash /opt/flowmerce/install-front-door.sh`, then open
   `https://erp.ridhiblockprint.info/flowmerce` and sign in.

## The memory trial (after step 9, normal use for a day)

The friend runs, with sudo, a few times in the day (the last one at the end):

```
sudo docker stats --no-stream flowmerce
sudo docker inspect -f '{{.State.OOMKilled}} restarts={{.RestartCount}}' flowmerce
free -m
```

| What you see | What to do |
|---|---|
| Peak memory under about 700 MB, `OOMKilled=false`, `restarts=0`, the Droplet's other apps normal | **Keep it at 1 GB.** No cost. |
| Peak above about 800 MB, or `OOMKilled=true`, or restarts | **Resize the Droplet** (2 GB to 4 GB, about $6 a month more, the owner's yes first) and set `mem_limit` and `memswap_limit` to `2g` in `docker-compose.yml` |
| In between | Run another day, with more people using it |

Flowmerce's own Insights > Memory page also shows its use. If it stays well under 1 GB, the memory savers in the Dockerfile can be relaxed
later (`CRO_WARM_VIEWS=true`, `CRO_READ_WORKERS=8`).

## How a change reaches the Droplet (since 7 Dec 2026)

1. A pull request that touches `flowmerce-main/` runs "Flowmerce — checks": the Python tests, the frontend tests and the build. Merge only when green.
2. A merge into `main` that changes the app (`flowmerce-main/Flowmerce/`, not its `docs/` or `CHANGELOG.md`) starts "Flowmerce on the
   Droplet — build, deploy" by itself: the same checks again, then the image.
3. The deploy waits for an approver in `flowmerce-production` (Actions > the run > Review deployments). Approve when no one is editing in
   SEO & Blog, because the app is down for a few minutes while it switches. Rejecting it leaves the Droplet on the old image.
4. One run at a time: while a run waits for approval, a newer merge waits behind it without building (a third replaces the second). To get
   the newest change live, approve the waiting run and then the next one, or reject the waiting run so the newest one builds.

## Going back

- A bad deploy goes back by itself within 5 minutes. By hand: `ssh -i flowmerce_deploy deploy-flowmerce@<host> "<older-commit-sha>"`.
- The front door: `sudo cp -p /opt/edge/rone.conf.<time>.bak /opt/edge/conf.d/rone.conf`, then
  `sudo docker exec edge-nginx nginx -t && sudo docker exec edge-nginx nginx -s reload`.
- Stop Flowmerce only: `cd /opt/flowmerce && sudo docker compose down` (R-one, RidhiHR360 and the ERP keep running; `/flowmerce` gives a 502).

## Safety rules

- **One container, one scheduler.** Never run a second copy; only one copy anywhere may have `SCHEDULER=true` (Render, the local `run_seo.bat`
  app, or here). This trial runs with it **off**. Switching it on is "Switch day" in `hosting-digitalocean.md`, with the Render steps replaced by this folder's.
- Never add `ports:` to the container. Never edit `/opt/edge/docker-compose.yml`. Never reuse another project's `.env`, deploy user or key.
- A deploy stops the old container before the new one starts (one container, one SEO backup), so Flowmerce is down for a few minutes. Do not deploy
  while someone is editing in SEO & Blog.
- The database is the ERP's Supabase project (schema `flowmerce`). Flowmerce adds load there; watch it.

## Not tested yet

The three shell scripts were checked for syntax only. The compose file, the nginx rule, the workflow and the image have not been run. The Flowmerce
frontend was built and run under `/flowmerce` on the office PC; the Python API behind it, the signed-in screens with real data, Dropbox thumbnails
and the AI worker callback are checked in the rehearsal (step 8 onwards).
