# ERP-Hosting: the whole ERP on one address (Droplet)

One address, two parts (Option A: the folders keep their names):

| You open | You get | Source folder |
|---|---|---|
| `https://erp.ridhiblockprint.info/` | the ERP pages (frontend) | `Replenish-App/` |
| `https://erp.ridhiblockprint.info/backend/` | the R-one backend (`/backend/health` = is it up) | `Backend/` |

The Firebase release of the ERP (1:17 pm / 6:47 pm, `replenish-hosting.yml`) is **not changed**. This runs beside it until the team is
moved over; Firebase stays as the fallback.

## What is in this folder

| File | What it is | Where it goes on the Droplet |
|---|---|---|
| `docker-compose.yml` | the `erp-site` container (nginx, 32 MB) that hands out the built ERP | `/opt/erp-site/` |
| `site.conf` | its cache rules, the same as `Replenish-App/firebase.json` | `/opt/erp-site/` |
| `deploy-erp.sh` | puts a new release in place, moves the `current` link, checks the page, goes back by itself if it fails | `/opt/erp-site/` (owned by root) |
| `setup-deploy-erp-user.sh` | makes the `deploy-erp` login whose key can run only `deploy-erp.sh` | `/opt/erp-site/` |
| `front-door.conf` | `/` to the pages, `/backend/` to the backend; replaces the live `rone.conf` | `/opt/erp-site/` |
| `install-front-door.sh` | puts `front-door.conf` live, tests nginx, puts the old file back if nginx says no | `/opt/erp-site/` |
| `../.github/workflows/erp-droplet.yml` | test, build, approve, send to the Droplet (started by hand only) | GitHub |

## Order of work (nothing is live until step 7)

1. **Server folder** (needs sudo, once): `sudo install -d -o ridhi -g ridhi /opt/erp-site`. Then copy the six server files above into it.
2. **New key** (on the office PC): `ssh-keygen -t ed25519 -C erp-ci -f $HOME\.ssh\erp_deploy` (empty passphrase). Copy `erp_deploy.pub` to
   `/opt/erp-site/deploy-key.pub` (strip any Windows line ending: `tr -d '\r'`).
3. **Deploy login** (sudo): `sudo bash /opt/erp-site/setup-deploy-erp-user.sh`.
4. **The container** (sudo): `cd /opt/erp-site && sudo docker compose up -d`. It is reached only through the front door, no port is published.
5. **GitHub**: Settings > Environments > New environment `erp-production`, required reviewer = you, deployment branch `main`. Three
   environment secrets: `DEPLOY_HOST` (the Droplet's address), `DEPLOY_KNOWN_HOSTS` (same line as in `rone-production`),
   `DEPLOY_SSH_KEY` (the whole `erp_deploy` private file; check the row says "now" afterwards).
6. **First release**: Actions > "ERP on the Droplet — test, build, deploy" > Run workflow on `main` > approve. `/opt/erp-site/current` now
   points at `releases/<commit>`. Nothing is public yet: the front door still sends `/` to the backend.
7. **Go live** (sudo): `sudo bash /opt/erp-site/install-front-door.sh`. It keeps the old `rone.conf` as `/opt/edge/rone.conf.<time>.bak`.
8. **Make sign-in work on the new address**: add `erp.ridhiblockprint.info` to Firebase Authentication > Settings > Authorized domains, and
   check Supabase's allowed origins. Search the code for any hard-coded `fabricrush-replenish.web.app` address.

## Going back

- A bad release: it goes back by itself if the page doesn't come back. By hand: `sudo ln -sfn releases/<older-commit> /opt/erp-site/current`.
- The front door: `sudo cp -p /opt/edge/rone.conf.<time>.bak /opt/edge/conf.d/rone.conf`, then
  `sudo docker exec edge-nginx nginx -t && sudo docker exec edge-nginx nginx -s reload`.
- Stop the ERP container only: `cd /opt/erp-site && sudo docker compose down` (R-one and RidhiHR360 keep running; `/` gives a 502).

## Safety rules

- Never add `ports:` to the container. Never edit `/opt/edge/docker-compose.yml`. This adds its own container and replaces only R-one's own
  `rone.conf`, never RidhiHR360's.
- The new backend address is `/backend/...`. The old root address (`/health`, `/api`, `/save`) stops working once step 7 is done. Nothing calls
  them yet (every Amazon dataset is still owned by Apps Script), so point any monitor at `/backend/health`.
- Pages call the backend with the shared `API_KEY` today (see `Backend/src/lib/env.ts`), and with Firebase sign-in where a route accepts it.

## Not tested yet

Written and checked for syntax only. The first real run happens on the Droplet, one step at a time, as above.
