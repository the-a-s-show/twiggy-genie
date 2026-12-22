#!/bin/sh
# Create/upgrade the SQLite schema, seed the catalog from $DATA_DIR, then start.
set -e
cd /app/apps/server

echo "[entrypoint] applying schema to ${DATABASE_URL}"
npx --no-install prisma db push --skip-generate

if [ "${SEED_ON_START:-true}" = "true" ]; then
  if [ -n "$(ls -A "${DATA_DIR:-/app/data}" 2>/dev/null)" ]; then
    # Idempotent upsert: keeps users, carts and orders.
    echo "[entrypoint] seeding catalog from ${DATA_DIR:-/app/data}"
    node dist/db/seed.js
  else
    echo "[entrypoint] ${DATA_DIR:-/app/data} is empty: skipping seed"
  fi
fi

exec node dist/index.js
