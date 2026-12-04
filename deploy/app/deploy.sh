#!/usr/bin/env bash
# Runs on the server (from the CI workflow): ./deploy.sh <image-tag>
# The image tohzawasho-app:<image-tag> must already be loaded into Docker.
# Order: back up the database, apply new migrations, start the new app, roll back if it is unhealthy.
# Only the app stack is touched; the database container is never started, stopped or recreated here.
set -euo pipefail
cd "$(dirname "$0")"

TAG="${1:?usage: deploy.sh <image-tag>}"
[ -f .env ] || { echo "missing .env: copy env.example to .env and fill it in first" >&2; exit 1; }
if [ "$(docker inspect -f '{{.State.Health.Status}}' tohzawasho-db 2>/dev/null || true)" != "healthy" ]; then
  echo "database is not running: start it once with 'cd ../db && docker compose up -d' (see README)" >&2
  exit 1
fi
# Data and backups sit next to the app/ and db/ folders, shared by both stacks.
mkdir -p ../data/storage ../data/image-cache ../backups
chmod 700 ../backups

app() { docker compose "$@"; }

PREV=""
if [ -n "$(app ps --status running -q app)" ]; then
  PREV=$(app ps -q app | xargs docker inspect -f '{{.Config.Image}}' | sed 's/.*://')
fi

backup="../backups/pre-${TAG}-$(date +%Y%m%d-%H%M%S).sql.gz"
echo "backing up database to $backup"
# Dumps hold every customer's data: owner-only, and no half-written file is left behind if pg_dump fails.
if ! ( umask 077; docker exec tohzawasho-db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "$backup" ); then
  rm -f "$backup"
  echo "database backup failed; not deploying" >&2
  exit 1
fi
ls -1t ../backups/pre-*.sql.gz | tail -n +11 | xargs -r rm --

# The tick (compose service "tick") and the app share CRON_SECRET. If .env has none yet, make one: it is
# only ever sent from the tick container to the app inside the compose network, so nobody has to know it.
if ! grep -Eq '^CRON_SECRET=.+' .env; then
  secret=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  sed -i '/^CRON_SECRET=/d' .env
  printf '\nCRON_SECRET=%s\n' "$secret" >> .env
  echo "generated CRON_SECRET in .env (it protects the tick endpoint)"
fi

# Push notifications (plan 10): the server's own VAPID key pair. Made once, from the app image's own Node (no
# extra tool on the server), and kept in .env: a changed key would end every phone's subscription, so an
# existing pair is never replaced. The private key stays in .env, owner-only, and is never printed.
if ! grep -Eq '^VAPID_PUBLIC_KEY=.+' .env || ! grep -Eq '^VAPID_PRIVATE_KEY=.+' .env; then
  keys=$(docker run --rm --entrypoint node "tohzawasho-app:$TAG" -e "
    const c = require('crypto');
    const jwk = c.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
    const part = (s) => Buffer.from(s, 'base64url');
    console.log(Buffer.concat([Buffer.from([4]), part(jwk.x), part(jwk.y)]).toString('base64url'));
    console.log(jwk.d);")
  vapid_public=$(printf '%s\n' "$keys" | sed -n 1p)
  vapid_private=$(printf '%s\n' "$keys" | sed -n 2p)
  if [ -z "$vapid_public" ] || [ -z "$vapid_private" ]; then
    echo "could not generate the push keys; not deploying" >&2
    exit 1
  fi
  sed -i '/^VAPID_PUBLIC_KEY=/d; /^VAPID_PRIVATE_KEY=/d' .env
  printf '\nVAPID_PUBLIC_KEY=%s\nVAPID_PRIVATE_KEY=%s\n' "$vapid_public" "$vapid_private" >> .env
  echo "generated the push (VAPID) keys in .env"
fi

export APP_TAG="$TAG"
app --profile tools run --rm migrate

if app up -d --wait --wait-timeout 120 app tick caddy; then
  docker tag "tohzawasho-app:$TAG" tohzawasho-app:latest
  echo "deployed $TAG"
else
  echo "new version did not become healthy" >&2
  app logs --tail 60 app >&2 || true
  if [ -n "$PREV" ] && [ "$PREV" != "$TAG" ]; then
    echo "rolling back to $PREV" >&2
    docker tag "tohzawasho-app:$PREV" tohzawasho-app:latest
    APP_TAG="$PREV" app up -d --wait app tick caddy
  fi
  exit 1
fi

# The Caddyfile is mounted into the container as a single file. The upload replaces that file, and a
# running container keeps looking at the old copy, so `up -d` alone never applies a Caddyfile change.
# Recreate Caddy when the file it sees differs from the one on disk, after checking that the new one is
# valid, so a typo cannot take the site down: the running proxy stays as it is and the deploy fails.
caddy_id=$(app ps -q caddy)
if [ "$(docker exec "$caddy_id" sha256sum /etc/caddy/Caddyfile | cut -d' ' -f1)" != "$(sha256sum Caddyfile | cut -d' ' -f1)" ]; then
  echo "Caddyfile changed"
  if ! app run --rm --no-deps -T caddy caddy validate --config /etc/caddy/Caddyfile </dev/null; then
    echo "the new Caddyfile is not valid; the proxy keeps running with the old one" >&2
    exit 1
  fi
  app up -d --force-recreate --no-deps --wait caddy
  echo "caddy recreated with the new Caddyfile"
fi

# Keep the three newest image tags for quick rollbacks, drop the rest (and any untagged leftovers).
# Remove by tag, not by image ID: releases with identical contents share one ID and several tags, and
# `docker rmi <id>` refuses those, so the old images used to pile up. `docker rmi repo:tag` only untags,
# and deletes the image once its last tag is gone.
# Docker does NOT protect a tag a container runs when another tag (here: latest) points at the same image,
# and the list is ordered by build time, not by deploy time (a redeployed old release sits far down it).
# So the tags that must stay usable are named first and never removed, whatever their place in the list:
# the release just deployed, the one it replaced (the next failed deploy rolls back to it), and every tag
# a container of this app still uses.
docker image prune -f >/dev/null || true
# If the keep-list cannot be built (docker ps failing), remove nothing: pruning is best effort and never fails the deploy.
if keep=$({ printf '%s\n' "$TAG" "$PREV"; docker ps -a --format '{{.Image}}' | sed -n 's/^tohzawasho-app://p'; } | sed '/^$/d'); then
  docker image ls tohzawasho-app --format '{{.Tag}}' | grep -vx -e latest -e '<none>' | tail -n +4 \
    | grep -vxF -f <(printf '%s\n' "$keep") \
    | xargs -r -I{} docker rmi "tohzawasho-app:{}" >/dev/null 2>&1 || true
fi

# Prepare the resized menu photos so the first customers after a deploy do not wait for them. Best effort:
# a failure or timeout here never fails the deploy.
timeout 600 ./warm-images.sh || true
