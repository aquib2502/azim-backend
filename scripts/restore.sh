#!/usr/bin/env bash
# Restores a backup made by backup.sh. It REPLACES the database, and the API is stopped meanwhile.
# Uploaded images are added back; a file the backup does not have is left, as nothing points at it.
#
# Usage: scripts/restore.sh --yes <dir>
set -euo pipefail
# Git Bash on Windows would otherwise rewrite the paths meant for the containers.
export MSYS_NO_PATHCONV=1

usage() { echo "Usage: $0 --yes <dir>" >&2; exit 2; }

confirmed=false
dir=
for arg in "$@"; do
  case $arg in
    --yes) confirmed=true ;;
    -*) usage ;;
    *) [ -z "$dir" ] || usage; dir=$arg ;;
  esac
done
[ -n "$dir" ] || usage
if ! $confirmed; then
  echo "This replaces the current database with the one in $dir. Nothing was changed." >&2
  echo "To go ahead: $0 --yes $dir" >&2
  exit 2
fi
[ -f "$dir/db.dump" ] && [ -f "$dir/uploads.tar" ] || { echo "$dir does not hold db.dump and uploads.tar" >&2; exit 1; }
dir=$(cd "$dir" && pwd)
cd "$(dirname "$0")/.."

# Everything that can be checked is checked before anything changes.
tar -tf - <"$dir/uploads.tar" >/dev/null
docker compose up -d --wait db
docker compose exec -T db pg_restore --list <"$dir/db.dump" >/dev/null
docker compose create --no-recreate api

docker compose stop api
trap 'echo "Restore FAILED and the API is stopped. Fix the error above and run the restore again." >&2' ERR
# Into a new database first, so a restore that fails leaves the current one as it was.
docker compose exec -T db dropdb -U azim --if-exists azim_restoring
docker compose exec -T db createdb -U azim azim_restoring
docker compose exec -T db pg_restore -U azim -d azim_restoring --exit-on-error <"$dir/db.dump"
docker compose run --rm --no-deps -T api tar -C /data/uploads -xf - <"$dir/uploads.tar"

docker compose exec -T db dropdb -U azim --if-exists --force azim
docker compose exec -T db psql -U azim -d postgres -q -v ON_ERROR_STOP=1 -c 'ALTER DATABASE azim_restoring RENAME TO azim'

# Starting also applies any migrations newer than the backup.
docker compose up -d --wait api
echo "Restored from $dir"
