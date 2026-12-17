#!/bin/bash
# Usage: sudo bash /opt/flowdesk-site/install-front-door.sh
# Adds the /flowdesk rule (front-door-flowdesk.location) to the live front-door file for erp.ridhiblockprint.info
# (/opt/edge/conf.d/rone.conf), just before its catch-all "location / {" in the https block, then tests nginx. If nginx rejects
# it, the old file is put back BEFORE anything reloads, so every project on the Droplet keeps running exactly as before.
# The old file is kept as /opt/edge/rone.conf.<time>.bak (outside conf.d, so nginx never reads it).
# Run it only after the flowdesk-site container is up and healthy, or /flowdesk gives a 502 until then.
# Safe to run again: it does nothing if the rule is already there. Nothing of Flowmerce, R-one or RidhiHR360 is touched.
set -euo pipefail

snippet=/opt/flowdesk-site/front-door-flowdesk.location
live=/opt/edge/conf.d/rone.conf
marker='# FLOWDESK (begin)'

[ -s "$snippet" ] || { echo "$snippet is missing"; exit 1; }
[ -f "$live" ] || { echo "$live is missing"; exit 1; }
docker ps --format '{{.Names}}' | grep -qx flowdesk-site || { echo "the flowdesk-site container is not running"; exit 1; }
if grep -qF "$marker" "$live"; then echo "the /flowdesk rule is already in $live; nothing to do"; exit 0; fi

backup="/opt/edge/rone.conf.$(date +%Y%m%d-%H%M%S).bak"
cp -p "$live" "$backup"
echo "kept the old file as $backup"

# Put the snippet before the first "location / {" that comes after "listen 443" (the https block).
awk -v snip="$snippet" '
  /listen 443/ { in443 = 1 }
  in443 && !done && /^[[:space:]]*location \/ \{/ { while ((getline line < snip) > 0) print line; print ""; done = 1 }
  { print }
' "$live" > "$live.new"

if ! grep -qF "$marker" "$live.new"; then
  rm -f "$live.new"
  echo "could not find the https catch-all 'location / {' in $live; nothing was changed"
  exit 1
fi
mv "$live.new" "$live"

if docker exec edge-nginx nginx -t; then
  docker exec edge-nginx nginx -s reload
  echo "live: https://erp.ridhiblockprint.info/flowdesk/"
else
  cp -p "$backup" "$live"
  echo "nginx rejected the new file; the old one was put back and nothing was reloaded."
  exit 1
fi
