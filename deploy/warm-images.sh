#!/usr/bin/env bash
# Best effort, run by deploy.sh after a deploy (or by hand: ./warm-images.sh): asks the running app for
# the resized menu photos customers will request, so their first visit does not wait for the single
# CPU to resize them. Cached copies live in data/image-cache and survive deploys, so after the first
# run this is quick. Never fails a deploy.
#   WARM_WIDTHS="384 640 750 828"   widths to prepare (the sizes phones pick for menu cards and the item popup)
set -uo pipefail
cd "$(dirname "$0")"

app=$(docker compose -f docker-compose.app.yml ps -q app 2>/dev/null | head -n1)
[ -n "$app" ] || { echo "warm-images: app container is not running, skipping"; exit 0; }

paths=$(docker exec -i tohzawasho-db sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB" -At' <<'SQL'
select distinct image_url from menu_items where image_url like '/%';
SQL
) || { echo "warm-images: could not read the photo list, skipping"; exit 0; }

printf '%s\n' "$paths" | docker exec -i -e "WIDTHS=${WARM_WIDTHS:-384 640 750 828}" "$app" node --input-type=module -e "$(cat warm-images.js)" \
  || echo "warm-images: warm-up did not finish (photos will be resized on first request instead)"
exit 0
