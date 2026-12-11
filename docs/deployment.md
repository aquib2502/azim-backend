# Putting the shop on a server

One server runs everything with `docker-compose.prod.yml`:

```
internet ── 80/443 ── proxy (Caddy, HTTPS) ─┬─ store ─┐
                                            └─ admin ─┴─ api ── db (PostgreSQL 17)
                                                          └─ uploaded images
```

Only the proxy is reachable from outside. Do not add `ports:` to any other service: the rate limits
count each visitor by the address the proxy writes, and anyone who reaches a service directly can
write their own.

> **Warning: never run `docker compose down -v` on the server.** It deletes the database, every
> uploaded image and the certificates, and nothing but a backup brings them back. `docker volume rm`,
> `docker volume prune` and `docker system prune --volumes` can do the same. To stop the shop and keep
> everything: `docker compose stop` or `docker compose down` (without `-v`).

## 1. Server

- A Linux server (x86-64) with a public IPv4 address. Not Docker Desktop: there every visitor appears
  to come from one address, so they would all share one rate limit.
- Docker Engine 25 or later with Compose 2.24 or later, git and bash.
- 2 GB of memory with 2 GB of swap or more, and 20 GB of disk. Building needs far more memory than
  running, so build one image at a time (as below).
- Ports 80 and 443 open to the internet, and nothing else but SSH.

## 2. Domains

Choose one address for the shop and one for the admin, for example `www.example.com` and
`admin.example.com`, and point an `A` record for each at the server.

- **Do not add `AAAA` (IPv6) records.** Only IPv4 is published; with Docker's default settings IPv6
  visitors would all look like one address.
- **Do not put a CDN or another proxy in front** (for Cloudflare: "DNS only"). Every visitor would
  then appear to be the CDN. Doing it needs the proxy told to trust the CDN's addresses first.
- Only these two names are served. If `example.com` should also work, add a redirect for it at your
  domain provider or in `deploy/Caddyfile`.

## 3. HTTPS

Caddy gets and renews certificates by itself. It needs the DNS records in place and port 80 open
before the first start. The certificates are kept in the `azim_caddy_data` volume.

## 4. Get the code

The three repositories must be beside each other, with these folder names:

```sh
mkdir -p /srv/azim && cd /srv/azim
git clone <backend repository> azim-backend
git clone <store repository>   azim-store
git clone <admin repository>   azim-admin
```

Check out the same release in all three.

## 5. Environment

> **Warning: `cp .env.production.example .env` replaces an existing `.env` without asking**, and the
> database password and key in it are lost. Do this on a new server only; if `.env` is already there,
> edit it instead.

```sh
cd /srv/azim/azim-backend
cp .env.production.example .env
chmod 600 .env
nano .env
```

| Name | What to put |
|---|---|
| `COMPOSE_FILE` | Leave as it is. It makes `docker compose` and the backup scripts use the production file |
| `SITE_URL` | The shop's address, `https://www.example.com`. No path, no trailing slash. It is used in canonical links, the sitemap and the links in customers' WhatsApp messages |
| `ADMIN_URL` | The admin's address, `https://admin.example.com`, same rules |
| `POSTGRES_PASSWORD` | A long one, letters and digits only (`openssl rand -hex 24`). It is fixed when the database is first created; changing it here later does not change it in the database |
| `INTERNAL_API_KEY` | 32 characters or more (`openssl rand -hex 32`). The store's server uses it; no browser ever sees it |
| `BIND_ADDRESS`, `HTTP_PORT`, `HTTPS_PORT` | Leave out on a real server |

Compose refuses to start while a required value is missing. Keep a copy of `.env` somewhere safe
and away from the server; it is never committed.

Run every command below from `/srv/azim/azim-backend`.

## 6. First run

```sh
docker compose config -q                 # silent when .env is complete
docker compose build api
docker compose build admin
docker compose build store               # needs the internet, for the fonts
docker compose up -d --wait
```

The database is created and the migrations are applied when the API starts. To check them:
`docker compose exec api npx prisma migrate status`.

**Already have data in the development setup?** Bring it across **instead of seeding**. On the
development computer, in `azim-backend`, in a bash shell (Git Bash on Windows):

```sh
docker compose up -d --wait db
bash scripts/backup.sh backups/to-server
ssh user@server mkdir -p /srv/azim/azim-backend/backups
scp -r backups/to-server user@server:/srv/azim/azim-backend/backups/
```

Then on the server:

```sh
bash scripts/restore.sh --yes backups/to-server
```

The backup takes the pictures from the `api` container. Pictures uploaded while running `npm run dev`
are in the `uploads/` folder instead: before backing up, copy them in with
`docker compose create --no-recreate api` and then
`MSYS_NO_PATHCONV=1 docker compose cp uploads/. api:/data/uploads/`.

The admin accounts and their passwords come across too. Skip the seed, create an account only if you
need another, and go on to the checks below.

**Starting fresh?** Import the old storefront's categories, products, pictures and home page (once;
running it again does nothing):

```sh
docker compose exec api npm run seed
```

Create your admin account. It asks for a password of 12 characters or more, twice, and does not show
it as you type. It cannot be passed as an argument or a variable.

```sh
docker compose exec api npm run admin:create -- you@example.com
```

Then check:

- `https://www.example.com` shows the shop with its pictures.
- `https://admin.example.com` lets you log in. Check the WhatsApp number in Settings, write the
  content pages and switch them on, and enter prices and stock.
- `docker compose ps` shows five services, and only `proxy` with published ports.

## 7. Updating without losing data

The data is in Docker volumes that rebuilding and recreating containers do not touch. Their names
start with the project name `azim-shop`, set in `docker-compose.prod.yml`: **do not change it**, or
the shop starts empty.

```sh
cd /srv/azim/azim-backend
bash scripts/backup.sh backups/before-update-$(date +%F-%H%M)
git pull && git -C ../azim-store pull && git -C ../azim-admin pull
docker compose build api
docker compose build admin
docker compose build store
docker compose up -d --wait
```

The shop is unavailable for a few seconds while containers are replaced.

- After changing `SITE_URL`, build `admin` again: its "View store" link is part of the build.
- After changing `deploy/Caddyfile`: `docker compose up -d --force-recreate proxy`.
- Migrations only go forward. To go back to an older release after one that changed the database,
  check out the old code and restore the backup made before the update.
- Old images pile up. `docker image prune` removes the unused ones; never add `--volumes` to any
  prune command.

## 8. Backups

`scripts/backup.sh <dir>` writes the database (`db.dump`) and the images (`uploads.tar`) while the
shop keeps running. Make one every night with `crontab -e`:

```cron
30 2 * * * cd /srv/azim/azim-backend && mkdir -p backups && bash scripts/backup.sh backups/$(date +\%F) >> backups/backup.log 2>&1
```

- They hold password hashes: keep them private.
- Back up `.env` separately; it is not included.
- Do not delete images in the admin while a backup runs.

### Check that it worked

Look the morning after you set it up, and then now and then:

```sh
tail -n 3 backups/backup.log     # the last line is "Backup written to ..." with last night's date
ls -lh backups/$(date +%F)       # db.dump and uploads.tar (the folder appears at 02:30)
```

If the last line is something else, or the two files are not there, that night has no backup; the log
says why.

### Space and old backups

Every backup is a full copy of the database and of all the images, so 14 of them take about 14 times
the space of one. Nothing removes them, and a full disk stops the shop.

```sh
du -sh backups/*                 # what each one takes
df -h .                          # what is left on the disk
rm -r backups/2026-11-01         # removes one old backup; name the folder in full
```

Keep for example the last 14 days and one a month.

### Copy them off the server

**A backup on the same machine is lost with it.** Fetch them regularly, from your own computer, as
the user that makes them (nobody else can read them):

```sh
scp -r user@server:/srv/azim/azim-backend/backups/2026-12-08 .
```

`rsync` or your provider's storage do the same automatically.

### Restore

```sh
bash scripts/restore.sh --yes backups/2026-12-08
```

**This replaces the current database.** The API is stopped meanwhile, so the shop shows errors for a
moment. The replaced database is kept as `azim_previous` until the next successful restore; see
[Restore](../README.md#restore) for how to go back to it and what happens if a restore fails.

On a new server: follow sections 1 to 5 using your saved `.env`, build the three images, copy the
backup there, run `bash scripts/restore.sh --yes <dir>`, then `docker compose up -d --wait`.

Try a backup now and then, in a separate copy that leaves the live data alone:

```sh
COMPOSE_PROJECT_NAME=azim_restore_test bash scripts/restore.sh --yes backups/2026-12-08
COMPOSE_PROJECT_NAME=azim_restore_test docker compose exec db psql -U azim -c 'SELECT count(*) FROM "Product"'
```

Then remove the test copy: its containers and image, and then its two volumes, by their full names.

```sh
docker compose -p azim_restore_test down --rmi local
docker volume rm azim_restore_test_azim_pgdata azim_restore_test_azim_uploads
```

Do not add `-v` to `down`: if `-p azim_restore_test` were missing or mistyped, it would delete the
live shop's data. Without `-v` that mistake only stops the shop and removes its images (build them
again as in [First run](#6-first-run), then `docker compose up -d --wait`).

## 9. When something is wrong

```sh
docker compose ps
docker compose logs --tail 100 proxy     # certificates and HTTPS
docker compose logs --tail 100 api       # a missing or malformed setting is named here
docker compose logs --tail 100 store
```
