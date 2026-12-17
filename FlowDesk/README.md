# FlowDesk

Workflow and support board (tickets, projects, comments), served at https://erp.ridhiblockprint.info/flowdesk/

- **Page:** `index.html` + `supabase-config.js` (one static page, no build step, no outside libraries).
- **Login and data:** our own tables in the Ridhi Apps Supabase project, schema `flowdesk` (same idea as Flowmerce's users + sessions):
  `users` (bcrypt hashes), `sessions` (only a hash of the token is stored, 14 days), `access` (person x workspace x role), `roles`
  (`can_write`, `can_manage`), `workspaces` (the board's JSON + a version number), `login_attempts` (5 wrong tries lock an email for 15 min).
  Every table is closed to the browser; the page can only call the functions in `03_table_auth.sql`, and each one re-checks the token and role.
- **Roles** are per workspace: `admin` (edit + manage people), `member` (edit), `viewer` (read only). Change what a role may do in the
  `flowdesk.roles` table. The database enforces read / save / manage-people per workspace; rules inside the ticket JSON
  (for example "only edit your own tickets") are page-only.
- **No sign-up and no email links.** An admin adds people on the **People** screen with a temporary password; the person must choose their
  own password at first login. A forgotten password is reset by an admin (People > Reset password).
- **Hosting:** `droplet/` = one 16 MB nginx container `flowdesk-site` on the shared Droplet, reached only through the front door
  (`/flowdesk/`). The ERP pages are not on that address yet, so Flowdesk has its own container, the same way `/flowmerce` does.
  Nothing of R-one, Flowmerce or RidhiHR360 is touched.

## First time

1. **Supabase dashboard (Ridhi Apps):** Settings > API > Exposed schemas: add `flowdesk`. (Authentication settings are NOT needed:
   this login does not use Supabase Auth.)
2. **SQL editor, in order:** `03_table_auth.sql`, then `04_first_admin.sql` (edit your email, full name, a temporary password first).
   `03` refuses to run if any workspace already holds data, so it can never wipe real tickets. Undo: `drop schema flowdesk cascade;`
3. **Server:** a colleague with sudo runs once:
   ```
   sudo install -d -o ridhi -g ridhi /opt/flowdesk-site /opt/flowdesk-site/site /opt/flowdesk-site/site/flowdesk
   ```
   Then from this folder on your PC (no sudo):
   ```
   scp droplet/docker-compose.yml droplet/site.conf droplet/front-door-flowdesk.location droplet/install-front-door.sh ridhi@143.244.134.189:/opt/flowdesk-site/
   scp index.html supabase-config.js ridhi@143.244.134.189:/opt/flowdesk-site/site/flowdesk/
   ```
   Then the colleague, in this order:
   ```
   cd /opt/flowdesk-site && sudo docker compose up -d
   sudo docker ps --filter name=flowdesk-site           (wait for "healthy")
   sudo bash /opt/flowdesk-site/install-front-door.sh   (adds the /flowdesk rule, tests nginx, puts the old file back if nginx says no)
   ```
4. Open https://erp.ridhiblockprint.info/flowdesk/ and log in as the first admin. You are asked to choose your own password.
   Open **People** and add everyone, with their role per workspace (do the Ridhi and CPC workspaces one tab at a time).

## Later page changes (no sudo, live on reload)
`scp index.html supabase-config.js ridhi@143.244.134.189:/opt/flowdesk-site/site/flowdesk/`

## Old data (from the Firebase version)
Run `02_export_old_data.js` in the OLD Flowdesk's console, then for each workspace:
`update flowdesk.workspaces set version = <v>, json = $j$<json text>$j$ where id = '<id>';`
Do this BEFORE people start working in the new one, or their first saves bump the version.

## Undo
- Door: `sudo cp -p /opt/edge/rone.conf.<time>.bak /opt/edge/conf.d/rone.conf` then
  `sudo docker exec edge-nginx nginx -t && sudo docker exec edge-nginx nginx -s reload`; stop the page with
  `cd /opt/flowdesk-site && sudo docker compose down`.
- Database: `drop schema flowdesk cascade;`

## Test before telling the team
Use `ridhi-staging`: log in, add a card, reload (it must still be there), open a second browser as another person and change the same
card (the second save must say "Someone else saved first"). Log in as a `viewer` and check that a change is refused.
