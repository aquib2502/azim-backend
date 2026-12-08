#!/usr/bin/env bash
# Restores a backup made by backup.sh. It REPLACES the database, and the API is stopped meanwhile.
# The replaced database is kept as azim_previous until the next successful restore (see README.md).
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

sql() { docker compose exec -T db psql -U azim -d postgres -qAt -v ON_ERROR_STOP=1 "$@"; }

docker compose stop api
failure="Restore FAILED. The database was not replaced. The API is stopped: fix the error above and run the restore again."
trap '[ "$?" -eq 0 ] || echo "$failure" >&2' EXIT

# Into a new database first, so a restore that fails leaves the current one as it was.
docker compose exec -T db dropdb -U azim --if-exists azim_restoring
docker compose exec -T db createdb -U azim azim_restoring
docker compose exec -T db pg_restore -U azim -d azim_restoring --exit-on-error <"$dir/db.dump"
docker compose run --rm --no-deps -T api tar -C /data/uploads -xf - <"$dir/uploads.tar"

# The swap is one transaction: it happens whole or not at all, even if the machine dies part way, so
# there is never a moment without an azim database (the API would create an empty one in its place).
databases=$(sql -c 'SELECT datname FROM pg_database')
has() { grep -qx "$1" <<<"$databases"; }
swap=()
if has azim; then
  # Only left behind if an earlier restore was cut off just after its swap.
  sql -c 'DROP DATABASE IF EXISTS azim_older'
  # The last azim_previous steps aside, and is dropped only once this swap has worked.
  if has azim_previous; then swap+=(-c 'ALTER DATABASE azim_previous RENAME TO azim_older'); fi
  swap+=(-c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'azim'")
  swap+=(-c 'ALTER DATABASE azim RENAME TO azim_previous')
fi
swap+=(-c 'ALTER DATABASE azim_restoring RENAME TO azim')
sql --single-transaction "${swap[@]}" >/dev/null

failure="The database HAS BEEN restored, but a later step failed. See the error above; if the API did not start, check: docker compose logs api"
if has azim; then sql -c 'DROP DATABASE IF EXISTS azim_older'; fi
# Starting also applies any migrations newer than the backup.
docker compose up -d --wait api
echo "Restored from $dir"
