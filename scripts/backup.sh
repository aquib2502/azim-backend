#!/usr/bin/env bash
# Backs up the database (<dir>/db.dump, pg_dump -Fc) and the uploaded images (<dir>/uploads.tar).
# The database must be running; the API may be running or not.
#
# Usage: scripts/backup.sh <dir>
set -euo pipefail
# Git Bash on Windows would otherwise rewrite the paths meant for the containers.
export MSYS_NO_PATHCONV=1
# The dump holds password hashes, so only the account that makes it may read it.
umask 077

[ "$#" -eq 1 ] || { echo "Usage: $0 <dir>" >&2; exit 2; }
mkdir -p "$1"
dir=$(cd "$1" && pwd)
cd "$(dirname "$0")/.."

for file in db.dump uploads.tar; do
  [ ! -e "$dir/$file" ] || { echo "$dir/$file already exists. Use a new directory." >&2; exit 1; }
done
# Only a complete, checked backup gets the final names.
trap 'rm -f "$dir/db.dump.partial" "$dir/uploads.tar.partial"' EXIT

# Builds the image and creates the volume if they are missing, so nothing but tar writes to stdout below.
docker compose create --no-recreate api >&2

docker compose exec -T db pg_dump -U azim -d azim -Fc >"$dir/db.dump.partial"
# After the database: an image uploaded in between is then an extra file, not a missing one.
docker compose run --rm --no-deps -T api tar -C /data/uploads -cf - . >"$dir/uploads.tar.partial"

docker compose exec -T db pg_restore --list <"$dir/db.dump.partial" >/dev/null
tar -tf - <"$dir/uploads.tar.partial" >/dev/null

mv "$dir/db.dump.partial" "$dir/db.dump"
mv "$dir/uploads.tar.partial" "$dir/uploads.tar"
echo "Backup written to $dir"
