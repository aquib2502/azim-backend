# Azim & Co. backend

The API for the shop's catalogue, inventory and content: Express 5, PostgreSQL 17, Prisma.

> **Warning: `docker compose down -v` deletes all data**, the database and every uploaded image.
> `docker volume rm` and `docker volume prune` can do the same. To stop the containers and keep the
> data, use `docker compose down` or `docker compose stop`.

**For a real server** (HTTPS, store, admin and API together) follow
[docs/deployment.md](docs/deployment.md), which uses `docker-compose.prod.yml`. What follows here is
the API and database alone, for development.

## Run it with Docker

Needs Docker Engine 25 or later with Compose 2.23.1 or later.

1. Copy `.env.example` to `.env`. Set `POSTGRES_PASSWORD` (a long one, letters and digits only,
   because it becomes part of a URL) and `ALLOWED_ORIGINS`. The password is fixed when the database
   volume is first created; changing it in `.env` afterwards does not change it in the database.
2. Start it: `docker compose up -d --build --wait`. Migrations are applied each time the API starts.
3. Import the old storefront's content: `docker compose exec api npm run seed`
4. Create your admin account: `docker compose exec api npm run admin:create -- you@example.com`
5. Check it: <http://127.0.0.1:4000/api/v1/health>

The API and the database listen on `127.0.0.1` only. To reach the API from outside, put a reverse
proxy with HTTPS in front of it, and have the proxy **overwrite** `X-Forwarded-For` (not add to
it), or the login and store rate limits can be dodged. Never publish the API port directly. The
container runs in production mode, so its cookies are sent over HTTPS (or to localhost) only.

To update: back up, get the new code, then `docker compose up -d --build --wait`.

The data stays with the project name `azim-backend`, set in `docker-compose.yml`, whatever the folder
is called. Do not change it. A second copy on the same machine shares the same data and containers
unless you give it another name with `COMPOSE_PROJECT_NAME` (and other ports).

## Develop

Needs Node 22.13 or later, and Docker for the database.

```sh
cp .env.example .env
npm install                        # also generates the Prisma client
docker compose up -d --wait db     # the database only
npx prisma migrate deploy
npm run seed
npm run admin:create -- you@example.com
npm run dev                        # http://localhost:4000
```

The `api` container and `npm run dev` both use port 4000, so run one at a time (or set `API_PORT`).
They also share the database but not the images: the container keeps them in a Docker volume,
`npm run dev` in `UPLOAD_DIR`. Images uploaded or seeded by one are missing for the other. To give
`npm run dev` the container's images: `docker compose cp api:/data/uploads/. uploads/`

Checks: `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`. The tests need the
database container and wipe the database named in `TEST_DATABASE_URL`.

## Environment variables

| Name | Docker | `npm run` | Meaning |
|---|---|---|---|
| `POSTGRES_PASSWORD` | required | database only | Password of the database user `azim` |
| `ALLOWED_ORIGINS` | required | required | Store and admin origins, comma separated, no trailing slash |
| `TRUST_PROXY` | optional | optional | Proxies believed about the client's address. Default `loopback, uniquelocal`. Names or address ranges only: the API refuses to start with a number or `true` |
| `INTERNAL_API_KEY` | optional | optional | 32 characters or more. The store's server sends it as `x-internal-key` to skip the store rate limit. Never give it to a browser |
| `API_PORT`, `DB_PORT` | optional | not used | Ports on this machine. Defaults 4000 and 5433 |
| `DATABASE_URL` | set by Compose | required | PostgreSQL connection |
| `TEST_DATABASE_URL` | not used | tests only | Database name must end in `_test` |
| `UPLOAD_DIR` | set by the image | optional | Where images are stored. Default `./uploads` |
| `PORT` | set by the image | optional | Default 4000 |
| `NODE_ENV` | set by the image | optional | `development` (default), `test` or `production` |

## Admin accounts

`npm run admin:create -- <email>` asks for a password of 12 characters or more and does not show it
as you type. The password cannot be passed as an argument or a variable. In Git Bash on Windows, if
the prompt does not appear with `docker compose exec`, put `winpty` in front or use PowerShell.

## Seed

`npm run seed` imports the categories, products, pictures, home page, empty pages and settings of
the old storefront. It adds only what is missing and never overwrites. Once it has finished it does
nothing when run again, so what you later change or delete stays that way. If it stops part way,
run it again.

## Backup

```sh
scripts/backup.sh backups/2026-12-08
```

Writes `db.dump` (the database, `pg_dump -Fc`) and `uploads.tar` (the images) into the directory,
which must not already hold a backup. The database container must be running. Run it from a bash
shell (Git Bash on Windows).

- Copy backups off the server: one on the same machine is lost with it.
- They hold password hashes, so keep them private. `backups/` is ignored by git.
- Do not delete images in the admin while a backup runs.
- `.env` is not included; keep a copy of it somewhere safe.

## Restore

```sh
scripts/restore.sh --yes backups/2026-12-08
```

**This replaces the current database.** Without `--yes` nothing happens. The API is stopped during
the restore and started again afterwards, applying any newer migrations. Images from the backup are
added back; other image files are left where they are.

The backup is loaded into a new database first and swapped in only when complete. If anything fails
before the swap, the current database is not touched and the API stays stopped: fix the reported
problem and run the restore again. If it fails after the swap, the script says that the database has
been restored; see the error it prints and `docker compose logs api`.

### Undo a restore

The database that was replaced is kept as `azim_previous` **until the next successful restore**. So
if you restored the wrong backup, go back to it before restoring anything else:

```sh
docker compose stop api
docker compose exec db psql -U azim -d postgres -v ON_ERROR_STOP=1 --single-transaction -c 'ALTER DATABASE azim RENAME TO azim_wrong' -c 'ALTER DATABASE azim_previous RENAME TO azim'
docker compose up -d --wait api
```

Anything changed since the restore is in `azim_wrong`, not in the database you went back to. Once
you do not need it: `docker compose exec db dropdb -U azim azim_wrong`. Stop `npm run dev` first if
it is running, as a database in use cannot be renamed. Images need nothing: a restore only adds
files, so those of the database you go back to are still there.

### Elsewhere

On a new machine: install Docker, copy the code, `.env` and the backup, then run `scripts/restore.sh --yes <dir>`.

To try a backup without touching the live data, restore it into a separate Compose project:

```sh
COMPOSE_PROJECT_NAME=azim_restore_test API_PORT=4100 DB_PORT=5533 scripts/restore.sh --yes <dir>
docker compose -p azim_restore_test down --rmi local
docker volume rm azim_restore_test_azim_pgdata azim_restore_test_azim_uploads
```

The last two lines remove the test copy. Do not add `-v` to `down`: with `-p` missing or mistyped it
would delete the real data.
