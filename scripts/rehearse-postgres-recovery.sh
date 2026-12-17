#!/usr/bin/env bash
# A fixture-only rehearsal. Creates and removes its own private loopback-only cluster.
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
for cmd in initdb pg_ctl psql pg_dump pg_restore openssl; do
  command -v "$cmd" >/dev/null || { printf 'Missing PostgreSQL tool: %s\n' "$cmd" >&2; exit 2; }
done

# Newer pg_restore can emit SET commands that older servers do not support.
major_of() {
  local version
  version=$("$1" --version)
  [[ $version =~ PostgreSQL\)\ ([0-9]+) ]] || return 1
  printf '%s\n' "${BASH_REMATCH[1]}"
}
server_major=$(major_of initdb)
for cmd in pg_ctl psql pg_dump pg_restore; do
  if [[ $(major_of "$cmd") != "$server_major" ]]; then
    printf 'PostgreSQL tools must all match the initdb major version (%s); mismatch: %s\n' \
      "$server_major" "$cmd" >&2
    exit 2
  fi
done
unset cmd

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

# Never inherit DATABASE_URL or PG* variables. A collision aborts at pg_ctl;
# no client runs until the newly initialised, password-protected cluster is up.
port=$((49152 + RANDOM % 16384))
password=$(openssl rand -hex 32)
printf '%s\n' "$password" >"$cluster/init-password"
printf '127.0.0.1:%s:*:nowtrades_rehearsal:%s\n' "$port" "$password" >"$cluster/pgpass"
unset password
clean() { env -i PATH="$PATH" HOME="$cluster" LC_ALL=C PGPASSFILE="$cluster/pgpass" "$@"; }
db_args=(-h 127.0.0.1 -p "$port" -U nowtrades_rehearsal -w)
server_args="-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories="
sql() { clean psql "${db_args[@]}" -X -v ON_ERROR_STOP=1 "$@"; }

clean initdb -D "$cluster/data" --username=nowtrades_rehearsal \
  --auth=scram-sha-256 --pwfile="$cluster/init-password" --no-locale --encoding=UTF8 >/dev/null
rm -f -- "$cluster/init-password"
clean pg_ctl -D "$cluster/data" -l "$cluster/server.log" \
  -o "$server_args" -w start >/dev/null
sql -d postgres -c 'CREATE DATABASE synthetic_source' >/dev/null
sql -d postgres -c 'CREATE DATABASE synthetic_recovered' >/dev/null
sql -d synthetic_source -f "$repo/scripts/neon-adapter/schema.sql" >/dev/null
sql -d synthetic_source >/dev/null <<'SQL'
INSERT INTO nowtrades_collections (name, documents, indexes, updated_at) VALUES
('users', '[{"id":"synthetic-user","email":"backup@example.invalid"}]', '[]', '2026-01-01T00:00:00Z'),
('plans', '[{"id":"synthetic-plan","ownerId":"synthetic-user","revision":1}]',
 '[{"key":{"id":1},"options":{"unique":true}}]', '2026-01-02T00:00:00Z');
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
  -o "$server_args" -w restart >/dev/null
[[ $(fingerprint synthetic_recovered) == "$original" ]]
printf 'PASS: fixture logical backup restored two exact JSONB collections and survived restart.\n'
