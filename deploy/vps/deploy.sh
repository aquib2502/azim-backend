#!/usr/bin/env bash
# Deploys the latest pushed code: backup, pull, build one image at a time, restart this project only.
# Run on the server: bash ~/app/stack/azim/azim-backend/deploy/vps/deploy.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
cd "$here"

# The server has no swap, so builds run in a builder that cannot take more than this from the other sites.
builder=azim-builder
memory=2g

if [ -n "$(docker ps -q -f name='^azim-db$' -f status=running)" ]; then
  bash "$here/backup.sh"
fi

for repo in azim-backend azim-store azim-admin; do
  git -C "$root/$repo" pull --ff-only
done

docker compose config -q
if ! docker buildx inspect "$builder" >/dev/null 2>&1; then
  docker buildx create --name "$builder" --driver docker-container \
    --driver-opt "memory=$memory,memory-swap=$memory,cpu-quota=100000,cpu-period=100000" >/dev/null
fi
# Removed again whatever happens: an idle builder would hold memory.
trap 'docker buildx rm "$builder" >/dev/null 2>&1 || true' EXIT
for service in azim-api azim-admin azim-store; do
  BUILDX_BUILDER=$builder docker compose build "$service"
done

docker compose up -d --wait
docker image prune -f >/dev/null
docker compose ps
