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
- **Hosting:** one 16 MB nginx container `flowdesk-site` on the shared Droplet, reached only through the front door (`/flowdesk/`).
  The ERP pages are not on that address yet, so Flowdesk has its own container, the same way `/flowmerce` does. Nothing of R-one,
  Flowmerce or RidhiHR360 is touched.

## How a change goes live (GitHub does it; nobody copies files)
1. Change the files in `FlowDesk/` on a branch and open a pull request. The workflow **FlowDesk on the Droplet - check, deploy**
   runs the page check (`tests/check-page.js`: scripts parse, no Firebase, every database call the page makes exists in the SQL) and
   a syntax check of the shell scripts.
2. Merge to `main`.
3. GitHub > Actions > **FlowDesk on the Droplet - check, deploy** > Run workflow (branch `main`). After the check, a person approves in the
   `flowdesk-production` environment, and the two page files are sent to the Droplet. It goes live at once, or goes back by itself
   if the page does not come back. Releases are kept (the newest 5).
4. The database is NOT deployed by GitHub: SQL files are run by hand in the Supabase SQL editor.

## One-time setup

**A. Supabase dashboard (Ridhi Apps):** Settings > API > Exposed schemas: add `flowdesk`, Save. (No Authentication settings are needed:
this login does not use Supabase Auth.)

**B. SQL editor, in order:** `03_table_auth.sql`, then `04_first_admin.sql` (edit your email, full name, a temporary password first).
`03` refuses to run if any workspace already holds data. If you ran the first version of `03`, also run `05_login_lockout_fix.sql`.
Undo: `drop schema flowdesk cascade;`

**C. Deploy key (on your PC, once):**
```
ssh-keygen -t ed25519 -f $env:USERPROFILE\.ssh\flowdesk_deploy -C flowdesk-ci -N '""'
```
The private key stays on your PC and goes into GitHub (step E). The public half goes to the server (step D).

**D. Server (needs the sudo password), once.** From the `FlowDesk/droplet` folder of a checkout:
```
ssh -t ridhi@143.244.134.189 "sudo install -d -o ridhi -g ridhi /opt/flowdesk-site"
scp docker-compose.yml site.conf front-door-flowdesk.location install-front-door.sh deploy-flowdesk.sh setup-deploy-flowdesk-user.sh ridhi@143.244.134.189:/opt/flowdesk-site/
scp $env:USERPROFILE\.ssh\flowdesk_deploy.pub ridhi@143.244.134.189:/opt/flowdesk-site/deploy-key.pub
ssh -t ridhi@143.244.134.189 "sudo bash /opt/flowdesk-site/setup-deploy-flowdesk-user.sh"
ssh -t ridhi@143.244.134.189 "cd /opt/flowdesk-site && sudo docker compose up -d"
ssh -t ridhi@143.244.134.189 "sudo docker ps --filter name=flowdesk-site"            (wait for healthy)
ssh -t ridhi@143.244.134.189 "sudo bash /opt/flowdesk-site/install-front-door.sh"    (adds /flowdesk; puts the old file back if nginx says no)
```

**E. GitHub:** Settings > Environments > New environment `flowdesk-production`: required reviewer = you, deployment branches = `main` only.
Add three environment secrets:
- `DEPLOY_HOST` = `143.244.134.189`
- `DEPLOY_SSH_KEY` = the whole text of `flowdesk_deploy` (the private key file; starts with `-----BEGIN OPENSSH PRIVATE KEY-----`)
- `DEPLOY_KNOWN_HOSTS` = the output of `ssh-keyscan -t ed25519 143.244.134.189`

**F. First deploy:** merge the pull request, then run the workflow (see above). Open https://erp.ridhiblockprint.info/flowdesk/, log in as
the first admin, choose your own password, and add everyone on the People screen.

## Old data (from the Firebase version)
Run `02_export_old_data.js` in the OLD Flowdesk's console, then for each workspace:
`update flowdesk.workspaces set version = <v>, json = $j$<json text>$j$ where id = '<id>';`
Do this BEFORE people start working in the new one, or their first saves bump the version.

## Undo
- A bad release: `ssh -t ridhi@143.244.134.189 "sudo ln -sfn releases/<older-commit> /opt/flowdesk-site/current"` (`ls /opt/flowdesk-site/releases`).
- The door: `sudo cp -p /opt/edge/rone.conf.<time>.bak /opt/edge/conf.d/rone.conf` then
  `sudo docker exec edge-nginx nginx -t && sudo docker exec edge-nginx nginx -s reload`; stop the page with
  `cd /opt/flowdesk-site && sudo docker compose down`.
- Database: `drop schema flowdesk cascade;`

## Test before telling the team
Use `ridhi-staging`: log in, add a card, reload (it must still be there), open a second browser as another person and change the same
card (the second save must say "Someone else saved first"). Log in as a `viewer` and check that a change is refused. Enter a wrong
password 5 times for a made-up email: the 6th answer must say "Too many wrong tries".
