# All Islamic Products on the shared VPS

Its own Compose project (`azim-shop`) in `~/app/stack/azim/`, separate from the shared stack.

| Address | Container | Port in Nginx Proxy Manager |
|---|---|---|
| allislamicproducts.com (www redirects to it) | `azim-store` | 3000 |
| admin.allislamicproducts.com | `azim-admin` | 3001 |
| api.allislamicproducts.com | `azim-api` | 4000 |

Scheme `http`, with "Block Common Exploits", a Let's Encrypt certificate and "Force SSL".

## Update after pushing

    bash ~/app/stack/azim/azim-backend/deploy/vps/deploy.sh

It backs up, pulls all three repositories, builds one image at a time with a memory cap, and restarts
only this project. The database and pictures are in the volumes `azim-shop_azim_pgdata` and
`azim-shop_azim_uploads`, which updating does not touch.

**Never** run `docker compose down -v`, `docker volume rm` or `docker system prune --volumes`.

## Admin account

    cd ~/app/stack/azim/azim-backend/deploy/vps
    docker compose exec azim-api npm run admin:create -- you@example.com

## Logs

    docker compose logs --tail 100 azim-api     # or azim-store, azim-admin, azim-db

Each container keeps at most 30 MB.

## Importing a catalogue

A folder with `catalog.json` and `images/`; it only adds what is missing.

    docker compose run --rm --no-deps -v /path/to/folder:/import:ro azim-api npm run catalog:import -- /import
