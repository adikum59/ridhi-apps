# R-one TEST server (from `dev`) — setup on the Droplet

The backend built from `dev`, next to the live one, at **https://erp.ridhiblockprint.info/test-backend/**.
Cost: ₹0 (same Droplet). It never touches the live server: own folder, own `.env`, own container, own deploy user and key,
own image tags (`test-…`), and **no timed jobs** (`TIMERS=off`).

| | Live | Test |
|---|---|---|
| Built from | `main`, by hand, with approval | `dev`, on every push to `Backend/` |
| Folder | `/opt/rone` | `/opt/rone-test` |
| Container | `rone-backend` (384 MB) | `rone-backend-test` (256 MB) |
| Deploy user | `deploy-rone` | `deploy-rone-test` |
| GitHub environment | `rone-production` | `rone-test` |
| Address | `/` | `/test-backend/` |
| Timed jobs | yes | **no** (`TIMERS=off`) |

The files in this folder are the master copies: `docker-compose.yml`, `deploy.sh`, `setup-deploy-user.sh`, and `rone.conf`
(the live front-door file + one `/test-backend/` block).

The step-by-step setup is in the conversation with Umesh (3 Dec); it uses the Droplet's own safety scripts
(`/opt/rone/nginx/test-front-door.sh` before `install-front-door.sh`), so a front-door mistake is never put live.

**Never** run `docker compose up` by hand in `/opt/rone` (the live folder). In `/opt/rone-test` only through `deploy.sh`.
