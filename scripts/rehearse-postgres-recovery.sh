#!/usr/bin/env bash
# A fixture-only rehearsal. Creates and removes its own private Unix-socket cluster.
set -euo pipefail
umask 077

if (( $# != 0 )); then
  printf 'Usage: bash scripts/rehearse-postgres-recovery.sh (no arguments or external DBs)\n' >&2
  exit 2
fi
if (( EUID == 0 )); then
  printf 'Run this rehearsal as a non-root user with PostgreSQL tools on PATH.\n' >&2
  exit 2
fi
for cmd in initdb pg_ctl psql pg_dump pg_restore; do
  command -v "$cmd" >/dev/null || { printf 'Missing PostgreSQL tool: %s\n' "$cmd" >&2; exit 2; }
done

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cluster=$(mktemp -d /tmp/nt-pg.XXXXXXXX)
cleanup() {
  if [[ -f $cluster/data/postmaster.pid ]]; then
    if ! env -i PATH="$PATH" HOME="$cluster" pg_ctl -D "$cluster/data" -m immediate -w stop >/dev/null; then
      printf 'Fixture PostgreSQL did not stop; leaving temporary cluster at %s\n' "$cluster" >&2
      return 1
    fi
  fi
  rm -rf -- "$cluster"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

clean() { env -i PATH="$PATH" HOME="$cluster" LC_ALL=C "$@"; }
db_args=(-h "$cluster" -p 5432 -U nowtrades_rehearsal -w)
sql() { clean psql "${db_args[@]}" -X -v ON_ERROR_STOP=1 "$@"; }

clean initdb -D "$cluster/data" --username=nowtrades_rehearsal \
  --auth=trust --no-locale --encoding=UTF8 >/dev/null
clean pg_ctl -D "$cluster/data" -l "$cluster/server.log" \
  -o "-k $cluster -c listen_addresses=''" -w start >/dev/null
sql -d postgres -c 'CREATE DATABASE synthetic_source' >/dev/null
sql -d postgres -c 'CREATE DATABASE synthetic_recovered' >/dev/null
sql -d synthetic_source -f "$repo/scripts/neon-adapter/schema.sql" >/dev/null
sql -d synthetic_source >/dev/null <<'SQL'
INSERT INTO nowtrades_collections (name, documents, indexes, updated_at) VALUES
('users', '[{"id":"synthetic-user","email":"backup@example.invalid"}]', '[]', '2026-01-01Z'),
('plans', '[{"id":"synthetic-plan","ownerId":"synthetic-user","revision":1}]',
 '[{"key":{"id":1},"options":{"unique":true}}]', '2026-01-02Z');
SQL

fingerprint() {
  sql -d "$1" -At -c 'SELECT name, documents, indexes, updated_at FROM nowtrades_collections ORDER BY name'
}
original=$(fingerprint synthetic_source)
[[ $(printf '%s\n' "$original" | wc -l) -eq 2 ]]
clean pg_dump "${db_args[@]}" --format=custom --no-owner --no-acl \
  --file="$cluster/synthetic.dump" --dbname=synthetic_source

# Simulate damage only on the freshly seeded source, then restore to a different, empty DB.
sql -d synthetic_source -c "DELETE FROM nowtrades_collections WHERE name='plans'" >/dev/null
[[ $(fingerprint synthetic_source) != "$original" ]]
clean pg_restore "${db_args[@]}" --exit-on-error --single-transaction --no-owner --no-acl \
  --dbname=synthetic_recovered "$cluster/synthetic.dump"
[[ $(fingerprint synthetic_recovered) == "$original" ]]

# Confirm that a clean process can still read both restored rows after a PostgreSQL restart.
clean pg_ctl -D "$cluster/data" -l "$cluster/server.log" \
  -o "-k $cluster -c listen_addresses=''" -w restart >/dev/null
[[ $(fingerprint synthetic_recovered) == "$original" ]]
printf 'PASS: fixture logical backup restored two exact JSONB collections and survived restart.\n'
