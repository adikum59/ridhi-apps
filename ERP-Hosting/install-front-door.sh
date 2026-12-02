#!/bin/bash
# Usage: sudo bash /opt/erp-site/install-front-door.sh
# Puts front-door.conf live as /opt/edge/conf.d/rone.conf (the file that already answers erp.ridhiblockprint.info),
# then tests nginx. If nginx rejects it, the old file is put back BEFORE anything reloads, so every project on the
# Droplet keeps running exactly as before. The old file is kept as /opt/edge/rone.conf.<time>.bak (outside conf.d, so
# nginx never reads it).
# Run it only after the erp-site container is up and the first release is deployed, or "/" gives a 502 until then.
set -euo pipefail

src=/opt/erp-site/front-door.conf
live=/opt/edge/conf.d/rone.conf
cert=/opt/edge/letsencrypt/live/erp.ridhiblockprint.info

[ -s "$src" ] || { echo "$src is missing"; exit 1; }
[ -s "$cert/fullchain.pem" ] && [ -s "$cert/privkey.pem" ] || { echo "the certificate for erp.ridhiblockprint.info is missing in $cert"; exit 1; }
docker ps --format '{{.Names}}' | grep -qx erp-site || { echo "the erp-site container is not running"; exit 1; }

backup="/opt/edge/rone.conf.$(date +%Y%m%d-%H%M%S).bak"
cp -p "$live" "$backup"
echo "kept the old file as $backup"

cp "$src" "$live.new"
mv "$live.new" "$live"

if docker exec edge-nginx nginx -t; then
  docker exec edge-nginx nginx -s reload
  echo "live: https://erp.ridhiblockprint.info/ (ERP pages) and https://erp.ridhiblockprint.info/backend/health"
else
  cp -p "$backup" "$live"
  echo "nginx rejected the new file; the old one was put back and nothing was reloaded."
  exit 1
fi
