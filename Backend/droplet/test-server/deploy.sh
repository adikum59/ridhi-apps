#!/bin/bash
# Usage: deploy.sh <image-tag>. Updates the R-one TEST server, waits until it says healthy, and goes back to the last good
# version if it isn't healthy within 2 minutes. The same steps as /opt/rone/deploy.sh, for /opt/rone-test only.
# Refuses any tag that is not a test- tag, so this script can never put a live image here by mistake, and refuses to
# start at all if the .env does not say TIMERS=off (only the live server may run the timers).
set -euo pipefail
[[ "${1:-}" =~ ^test-[a-zA-Z0-9._-]+$ ]] || { echo "bad tag (must start with test-)"; exit 1; }
cd /opt/rone-test
grep -qx 'TIMERS=off' .env || { echo "refused: /opt/rone-test/.env must contain the line TIMERS=off"; exit 1; }

NEW="$1"
OLD="$(cat .last_good 2>/dev/null || true)"
CONTAINER=rone-backend-test
WAIT_SECONDS=120

is_healthy() {
  [ "$(docker inspect --format '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null)" = "healthy" ]
}

export IMAGE_TAG="$NEW"
docker compose pull
docker compose up -d

waited=0
until is_healthy; do
  if [ "$waited" -ge "$WAIT_SECONDS" ]; then
    if [ -n "$OLD" ]; then IMAGE_TAG="$OLD" docker compose up -d; fi
    echo "failed: not healthy after ${WAIT_SECONDS}s, rolled back to ${OLD:-nothing}"
    exit 1
  fi
  sleep 5
  waited=$((waited + 5))
done

echo "$NEW" > .last_good
echo "deployed $NEW"
