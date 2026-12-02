# Hosting Flowmerce on the shared Droplet at `/flowmerce`

Written 2 Dec 2026. The **code** is ready (this change); the **server** is not set up yet.

Flowmerce is reached at `https://erp.ridhiblockprint.info/flowmerce`, on the same Droplet (same IP) as the R-one backend and
RidhiHR360, instead of its own address on App Platform (`hosting-digitalocean.md`) or Render (`hosting-render.md`).

## What changed in the code

The frontend can be built to live under a sub-path. The path is set **when the image is built**:

```
docker build --build-arg NEXT_PUBLIC_BASE_PATH=/flowmerce -f Flowmerce/Dockerfile Flowmerce
```

Left empty (the default) nothing changes: local, Render, App Platform and the GitHub Pages demo still serve from `/`.

| Where | What |
|---|---|
| `frontend/next.config.mjs` | `basePath` from `NEXT_PUBLIC_BASE_PATH` (Next.js then serves pages, files and `/api` forwarding under it) |
| `frontend/src/lib/base.js` | One place for the path: `withBase('/api/x')`, `stripBase(...)` |
| `frontend/src/middleware.js` | The sign-in gate adds the path to its redirects, and limits its cookies to `Path=/flowmerce` (never sent to the ERP or the R-one backend on the same address) |
| `frontend/src/lib/api.js` | API calls go to `/flowmerce/api/...`; a signed-out page returns to `/flowmerce/login?next=<the app's own path>` |
| `app/login/page.jsx`, `components/Shell.jsx` | The sign-in form and the Sign out link |
| `components/claude.jsx`, `creativeTags.jsx`, `DropboxPicker.jsx` | Plain `<a href>` and `<img src>` addresses |
| `Dockerfile` | `ARG NEXT_PUBLIC_BASE_PATH` (empty by default) |

## Settings that differ from App Platform / Render

| Setting | On the Droplet | Why |
|---|---|---|
| `NEXT_PUBLIC_BASE_PATH` | `/flowmerce` at **build** time | See above |
| `CLIENT_IP_HEADER` | **leave out** (or `x-real-ip`) | The front door sets `X-Forwarded-For` and `X-Real-IP` to the visitor's address. `do-connecting-ip` is App Platform's header and would not exist here |
| `PORT` | `10000` | As in the Dockerfile |
| `AI_CALLBACK_URL` | `https://erp.ridhiblockprint.info/flowmerce/api/hooks/workflow` | The AI worker's callback must carry the path |
| Health check | `http://127.0.0.1:10000/flowmerce/healthz` | `/healthz` moves under the path too |
| Everything else | as in `hosting-digitalocean.md` | Keys are typed on the server, never into chat or the repository |

## The front door (nginx) rule

Added to the shared front door's file for `erp.ridhiblockprint.info` (the one in `ERP-Hosting/front-door.conf`), next to the
`/backend/` rule. The path is **not** removed: Flowmerce expects to see `/flowmerce/...`.

```nginx
location ~ ^/flowmerce(/|$) {
    set $flowmerce http://flowmerce:10000;
    proxy_pass $flowmerce;
    proxy_read_timeout 180s;   # Refresh / Sync read Shopify and Google first (20-35 s, up to 3 minutes)
    proxy_send_timeout 180s;
    client_max_body_size 25m;
}
```

## The container (on the Droplet)

One container, `flowmerce`, on the `edge` network, **no published port**, `containers: 1` (one scheduler only, and one SEO
database backup). Memory: the guide says **2 GB**; the Droplet needs to be resized first.

## What was tested (locally, 2 Dec 2026)

Built with `NEXT_PUBLIC_BASE_PATH=/flowmerce` and run with `next start`: all 21 pages and the sign-in gate compile; `/flowmerce/healthz`
answers; the root address does not serve the app; signed out, a page goes to `/flowmerce/login?next=...`; wrong and right passwords
redirect correctly; the session cookie is `Path=/flowmerce`; signed in, pages open and the app's API call goes to
`/flowmerce/api/...` (none to the bare `/api/...`); sign out clears the cookie; behind the headers nginx sends
(`Host`, `X-Forwarded-Proto`) the redirect is `https://erp.ridhiblockprint.info/flowmerce/login`.

**Not tested:** the Python API behind it (none was running), the Docker image, the shell's links once signed in with real data,
Dropbox thumbnails, and the AI worker callback. These are checked in the rehearsal on the Droplet (`SCHEDULER=false`).

## Still to do (server side)

1. Resize the Droplet (needs the owner's yes and the cost, about $6 more a month).
2. A GitHub workflow that builds the image with the build argument above and deploys it, like R-one's (manual start, approval).
3. The `.env` on the server, the container, the nginx rule, then the rehearsal and, later, switch day (`hosting-digitalocean.md`).
