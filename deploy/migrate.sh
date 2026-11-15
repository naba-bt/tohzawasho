#!/bin/sh
# Applies the SQL files in /migrations in name order, once each, recording them in
# schema_migrations. Each file runs in its own transaction, so a failure leaves the database as it was.
# 002_seed.sql is the dev seed (it truncates everything): never applied here.
set -eu

psql -v ON_ERROR_STOP=1 -q -c "CREATE TABLE IF NOT EXISTS public.schema_migrations (
  filename text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
)"

for file in /migrations/*.sql; do
  name=$(basename "$file")
  [ "$name" = "002_seed.sql" ] && continue
  applied=$(psql -At -c "SELECT 1 FROM public.schema_migrations WHERE filename = '$name'")
  [ -n "$applied" ] && continue
  echo "applying $name"
  psql -v ON_ERROR_STOP=1 -q --single-transaction -f "$file" \
    -c "INSERT INTO public.schema_migrations (filename) VALUES ('$name')"
done
echo "migrations up to date"
