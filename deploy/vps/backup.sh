#!/usr/bin/env bash
# Nightly backup of this shop: the database (kept 7 days) and a copy of the pictures.
# Crontab: 45 2 * * * bash /home/deployer/app/stack/azim/azim-backend/deploy/vps/backup.sh >> /home/deployer/azim-backups/backup.log 2>&1
#
# Restore the database: docker exec -i azim-db pg_restore -U azim -d azim --clean --if-exists < FILE
# Restore the pictures: docker cp /home/deployer/azim-backups/uploads/. azim-api:/data/uploads/
set -euo pipefail
# The dump holds password hashes, so only this account may read it.
umask 077
dir="${BACKUP_DIR:-$HOME/azim-backups}"
mkdir -p "$dir/uploads"

file="$dir/db-$(date +%F).dump"
docker exec azim-db pg_dump -U azim -d azim -Fc >"$file.tmp"
docker exec -i azim-db pg_restore --list <"$file.tmp" >/dev/null
mv "$file.tmp" "$file"

# Copies only what is new and never deletes, so a picture removed by mistake stays here. Picture
# names are never reused. One copy, not one a day: the pictures are most of the size.
have=$(mktemp)
trap 'rm -f "$have"' EXIT
ls -1 "$dir/uploads" >"$have"
new=$(docker exec azim-api ls -1 /data/uploads | grep -vxF -f "$have" || true)
if [ -n "$new" ]; then
  printf '%s\n' "$new" | docker exec -i azim-api tar -C /data/uploads -cf - -T - | tar -C "$dir/uploads" -xf -
fi

find "$dir" -maxdepth 1 -name 'db-*.dump' -mtime +7 -delete
echo "$(date '+%F %H:%M') backup written to $file"
