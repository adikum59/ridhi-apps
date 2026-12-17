#!/bin/bash
# Usage (only ever run by the deploy key, as root, through sudo): deploy-flowdesk.sh <commit>
# The built Flowdesk site (a folder "flowdesk/" with index.html + supabase-config.js) arrives as a .tar.gz on standard input.
# This puts it in /opt/flowdesk-site/releases/<commit>, checks it, moves the "current" link to it (that is the whole "go live"),
# and asks the flowdesk-site container for the page. If the page does not come back, the link goes back to the last good
# release and this exits with an error. Releases are kept (the newest 5); going back by hand is:
#   ln -sfn releases/<older> /opt/flowdesk-site/current
set -euo pipefail

SHA="${1:-}"
[[ "$SHA" =~ ^[a-f0-9]{7,40}$ ]] || { echo "bad tag"; exit 1; }

BASE=/opt/flowdesk-site
REL="$BASE/releases"
TMP="$REL/.incoming-$SHA"
NEW="$REL/$SHA"
OLD="$(readlink "$BASE/current" 2>/dev/null || true)"   # releases/<commit> of what is live now, or empty
MAX_BYTES=10485760                                        # 10 MB is far more than Flowdesk will ever be

mkdir -p "$REL"
rm -rf "$TMP"
mkdir "$TMP"
trap 'rm -rf "$TMP"' EXIT

# 1. Unpack what was sent. tar itself refuses names with ".." in them; no owners or special permissions are taken over.
head -c "$MAX_BYTES" | tar xzf - -C "$TMP" --no-same-owner --no-same-permissions

# 2. Check it is Flowdesk, not an accident: the two files, a sensible size, the right project, no links, nothing else.
P="$TMP/flowdesk"
[ -s "$P/index.html" ] || { echo "failed: flowdesk/index.html is missing"; exit 1; }
[ -s "$P/supabase-config.js" ] || { echo "failed: flowdesk/supabase-config.js is missing"; exit 1; }
grep -qi '<html' "$P/index.html" || { echo "failed: index.html is not a page"; exit 1; }
[ "$(stat -c %s "$P/index.html")" -ge 20000 ] || { echo "failed: index.html is too small to be Flowdesk"; exit 1; }
grep -q 'xkpktnsdmpkwaingvdbd.supabase.co' "$P/supabase-config.js" || { echo "failed: supabase-config.js does not point at the Ridhi Apps project"; exit 1; }
[ -z "$(find "$TMP" -type l | head -n 1)" ] || { echo "failed: the site contains links"; exit 1; }
[ -z "$(find "$TMP" -type f ! -path "$P/index.html" ! -path "$P/supabase-config.js" | head -n 1)" ] || { echo "failed: unexpected files in the site"; exit 1; }
chmod -R a+rX "$TMP"

# 3. Put it in place and move the link (one atomic step: a visitor sees the old page or the new one, never half).
rm -rf "$NEW"
mv "$TMP" "$NEW"
ln -sfn "releases/$SHA" "$BASE/current.new"
mv -T "$BASE/current.new" "$BASE/current"

# 4. Ask the container for the page. It can take a moment, so a few tries.
ok=no
for i in 1 2 3 4 5 6; do
  if docker exec flowdesk-site sh -c 'wget -qO /tmp/idx http://127.0.0.1:8080/flowdesk/ && grep -qi "<html" /tmp/idx'; then ok=yes; break; fi
  sleep 3
done

if [ "$ok" != yes ]; then
  if [ -n "$OLD" ]; then
    ln -sfn "$OLD" "$BASE/current.new"
    mv -T "$BASE/current.new" "$BASE/current"
  else
    rm -f "$BASE/current"
  fi
  echo "failed: the container did not serve the page, went back to ${OLD:-nothing}"
  exit 1
fi

echo "$SHA" > "$BASE/.last_good"

# 5. Keep the newest 5 releases (never the one that is live).
live="$(readlink "$BASE/current")"
ls -1dt "$REL"/*/ 2>/dev/null | tail -n +6 | while read -r d; do
  d="${d%/}"
  [ "releases/$(basename "$d")" = "$live" ] || rm -rf "$d"
done

echo "deployed $SHA"
