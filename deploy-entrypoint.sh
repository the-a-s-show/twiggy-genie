#!/bin/sh
# Entry point of the single-container image (root Dockerfile). Hosting
# platforms mount persistent disks owned by root, so as root this makes the
# SQLite directory writable, then drops to the unprivileged "node" user and
# runs the normal entrypoint (schema, seed, start).
set -e
db_path="${DATABASE_URL#file:}"
db_dir="$(dirname "$db_path")"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$db_dir"
  chown node:node "$db_dir"
  [ -f "$db_path" ] && chown node:node "$db_path"* 2>/dev/null || true
  exec setpriv --reuid=node --regid=node --init-groups twiggy-entrypoint "$@"
fi
exec twiggy-entrypoint "$@"
