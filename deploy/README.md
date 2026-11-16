# Deploying to the VPS

`.github/workflows/deploy.yml` builds the Docker image on GitHub, sends it to the server over SSH and runs
`deploy.sh` there. The server only needs Docker; nothing is built on it.

Every push to `development` deploys **only when the repository variable `BUILD` is `true`**. Any other value
(or no variable) skips the job. It can also be started by hand from the Actions tab, but only on the `development` branch, and the same switch applies.

## Two stacks, so a deploy never touches the database

| File | Contains | Who runs it |
|---|---|---|
| `docker-compose.db.yml` | Postgres | You, once (and only when you change database settings) |
| `docker-compose.app.yml` | the app, Caddy, the migration job | `deploy.sh`, on every deploy |

`deploy.sh` never starts, stops or recreates the database container. The two stacks share a Docker network
(`tohzawasho`); the app reaches the database as `tohzawasho-db`. Data lives in `data/postgres` and
`data/storage` on the server's disk, outside any container. `data/image-cache` holds the resized copies of
menu photos that next/image makes; it only saves work, so it needs no backup and can be deleted at any time.

## One-time server setup

Use an Ubuntu LTS image (24.04 or 26.04), not an interim release. Run as root:

```bash
apt update && apt upgrade -y
apt install -y docker.io docker-compose-v2 ufw fail2ban

# A deploy user that can run Docker (docker group access is root-equivalent: key login only)
adduser --disabled-password --gecos "" deploy
usermod -aG docker deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
# put the deploy PUBLIC key in /home/deploy/.ssh/authorized_keys (chmod 600, owner deploy)

# App directory. data/storage must be writable by uid 1000 (the "node" user inside the image)
install -d -o deploy -g deploy /opt/tohzawasho /opt/tohzawasho/data
install -d -o 1000 -g 1000 /opt/tohzawasho/data/storage /opt/tohzawasho/data/image-cache

# Firewall: allow SSH BEFORE enabling it
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw enable
```

Then turn off password logins (`PasswordAuthentication no` and `PermitRootLogin no` in
`/etc/ssh/sshd_config.d/`, then `systemctl restart ssh`), but only after you have confirmed that
`ssh deploy@<server>` works with the key, in a second terminal.

### Start the database (once)

From your Mac, send the two files the database needs, then start it on the server:

```bash
scp deploy/docker-compose.db.yml deploy/env.example deploy@<server>:/opt/tohzawasho/
ssh deploy@<server>
cd /opt/tohzawasho && cp env.example .env && chmod 600 .env && nano .env   # fill in the values
docker compose -f docker-compose.db.yml up -d
```

`.env` holds the database password and SMTP settings and stays on the server only. For a test server with no
domain, keep the first block of `env.example` (`APP_DOMAIN=:80`, `COOKIE_SECURE=false`,
`NEXT_PUBLIC_APP_URL=http://<server-ip>`, no trailing slash). Plain HTTP is for testing only; the session cookie is only marked
`Secure` once `COOKIE_SECURE` is removed.

For production: point an `A` record for your domain at the server, use the production lines in `env.example`
(Caddy then fetches the HTTPS certificate on first start; ports 80 and 443 must be reachable) and delete
`COOKIE_SECURE`.

## One-time GitHub setup

Create a key pair just for deploys, on your Mac (no passphrase, so CI can use it):

```bash
ssh-keygen -t ed25519 -N "" -C "github-deploy" -f ./deploy_key
ssh-keyscan -t ed25519 <server-ip> > known_hosts_line    # check the fingerprint against the Vultr console
```

Add `deploy_key.pub` to `/home/deploy/.ssh/authorized_keys` on the server. Then, in GitHub, Settings >
Secrets and variables > Actions:

| Kind | Name | Value |
|---|---|---|
| Secret | `SSH_PRIVATE_KEY` | the whole contents of the `deploy_key` file (private half), including the `-----BEGIN` and `-----END` lines. Lets GitHub log in to the server. |
| Secret | `SSH_KNOWN_HOSTS` | the whole contents of `known_hosts_line`. Pins the server's identity so GitHub cannot be tricked into connecting to an impostor. |
| Secret | `SSH_HOST` | the server's IP address (or hostname), for example `203.0.113.5`. |
| Secret | `SSH_USER` | the Linux user GitHub logs in as: `deploy`. |
| Variable | `BUILD` | the on/off switch. `true` = every push to `development` is deployed. Anything else, or not set = deploys are skipped. |
| Variable (optional) | `SSH_PORT` | only if SSH listens on a port other than 22. |
| Variable (optional) | `DEPLOY_PATH` | only if the app directory is not `/opt/tohzawasho`. |

The deploy refuses to run when `NEXT_PUBLIC_APP_URL` is `https://` but `COOKIE_SECURE=false` is still in `.env`.

The public URL is **not** a GitHub setting. The build reads `NEXT_PUBLIC_APP_URL` (and the optional
`NEXT_PUBLIC_STORAGE_BASE_URL`) from the server's `.env` over SSH, so the server's `.env` is the only place
it is configured. The value is compiled into the app (and into every QR code), so changing it needs a new
build: edit `.env` on the server, then run the workflow again.

Put the private key in a **secret**, not a variable: variables are plain text that anyone with repo access can
read. Delete the local `deploy_key` files once they are stored.

## What a deploy does

1. Reads the public URL from the server's `.env`, runs the tests, then builds the image (layer-cached) on the runner.
2. Copies the compose files, `Caddyfile`, the scripts and `db/local/*.sql` to the server (never `.env` or data).
3. Streams the image into the server's Docker.
4. `deploy.sh`: checks the database is up, dumps it to `backups/` (last 10 kept), applies new migrations
   (each in a transaction, tracked in `schema_migrations`; `002_seed.sql` is never applied), starts the new app,
   waits for its health check (`/api/health`, which runs `SELECT 1`, so a wrong database URL or password fails it), and if it does not come up healthy switches back to the previous image. `latest` is only pointed at the new image after it started healthy.
5. `warm-images.sh` (best effort, never fails a deploy): asks the new app for the resized menu photos phones request
   (widths 384, 640, 750, 828; override with `WARM_WIDTHS`). The first visit to a menu would otherwise wait while the
   single CPU resizes dozens of photos, so photos appear late or not at all. The result is cached in `data/image-cache`,
   so later deploys find most of it already done. Run it by hand after importing data or adding many photos.

Migrations only move forward: a rollback restores the old app, not the old schema, so write migrations that
the previous app version can still run against (add columns, do not drop or rename them in one step).

## First deploy and data

The first deploy creates the full schema in the empty database. The real data comes from the Supabase export
(`scripts/migrate/import.mjs`, `docs/data-migration-runbook.md`): the database is published on the server's
loopback only, so open a tunnel and run the importer from your Mac:

```bash
ssh -N -L 5433:127.0.0.1:5432 deploy@<server>
node scripts/migrate/import.mjs --file migration-data/export.json \
  --db postgres://tohzawasho:<password>@localhost:5433/tohzawasho_prod --wipe --allow-any-db
```

Run the import **once**, before any QR is printed (QR tokens are generated during the import). `--wipe` empties the
database: never run it again after go-live. The same tunnel works for pgAdmin.

## Backups

`deploy.sh` only takes a pre-deploy dump on the same disk. That does not survive losing the server: add a nightly
`pg_dump` plus a copy of `data/storage` to somewhere off the server.
