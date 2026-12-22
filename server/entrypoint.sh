#!/bin/sh
set -e

# Preserve the container's existing data, public, hook and migration paths.

if [ -n "$PB_ADMIN_EMAIL" ] && [ -n "$PB_ADMIN_PASSWORD" ]; then
  echo "Ensuring superuser exists..."
  pocketbase superuser upsert "$PB_ADMIN_EMAIL" "$PB_ADMIN_PASSWORD" \
    --dir=/pb_data --migrationsDir=/pb_migrations
fi

exec pocketbase serve \
  --http=0.0.0.0:8090 \
  --dir=/pb_data \
  --publicDir=/pb_public \
  --hooksDir=/pb_hooks \
  --migrationsDir=/pb_migrations \
  "$@"
