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
for cmd in initdb pg_ctl psql pg_dump pg_restore openssl age age-keygen sha256sum; do
  command -v "$cmd" >/dev/null || { printf 'Missing rehearsal tool: %s\n' "$cmd" >&2; exit 2; }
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
# Three directories simulate separate trust boundaries. They are not independent hosts.
mkdir "$cluster/source" "$cluster/vault" "$cluster/recovery"
cleanup() {
  local location
  for location in source recovery; do
    if [[ -f $cluster/$location/data/postmaster.pid ]]; then
      if ! env -i PATH="$PATH" HOME="$cluster" pg_ctl -D "$cluster/$location/data" -m immediate -w stop >/dev/null; then
        printf 'Fixture PostgreSQL did not stop; leaving temporary cluster at %s\n' "$cluster" >&2
        return 1
      fi
    fi
  done
  rm -rf -- "$cluster"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Only freshly initialised password-protected clusters listen, on loopback only.
# A port collision aborts startup before a client runs; ambient PG* is cleared.
port=$((49152 + RANDOM % 16384))
clean() { env -i PATH="$PATH" HOME="$cluster" LC_ALL=C "$@"; }
start_new() {
  local dir=$1 password
  password=$(openssl rand -hex 32)
  printf '%s\n' "$password" >"$dir/init-password"
  printf '127.0.0.1:%s:*:nowtrades_rehearsal:%s\n' "$port" "$password" >"$dir/pgpass"
  clean initdb -D "$dir/data" --username=nowtrades_rehearsal \
    --auth=scram-sha-256 --pwfile="$dir/init-password" --no-locale --encoding=UTF8 >/dev/null
  rm -f -- "$dir/init-password"
  server_args="-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories="
  if ! clean pg_ctl -D "$dir/data" -l "$dir/server.log" -o "$server_args" -w start >/dev/null; then
    cat -- "$dir/server.log" >&2
    return 1
  fi
  db_args=(-h 127.0.0.1 -p "$port" -U nowtrades_rehearsal -w)
  pgpass="$dir/pgpass"
}
sql() { clean env PGPASSFILE="$pgpass" psql "${db_args[@]}" -X -v ON_ERROR_STOP=1 "$@"; }

start_new "$cluster/source"
sql -d postgres -c 'CREATE DATABASE synthetic_source' >/dev/null
sql -d synthetic_source -f "$repo/scripts/neon-adapter/schema.sql" >/dev/null
sql -d synthetic_source >/dev/null <<'SQL'
INSERT INTO nowtrades_collections (name, documents, indexes, updated_at) VALUES
('users', '[{"id":"synthetic-user","email":"backup@example.invalid"}]', '[]', '2026-01-01T00:00:00Z'),
('plans', '[{"id":"synthetic-plan","ownerId":"synthetic-user","revision":1}]',
 '[{"key":{"id":1},"options":{"unique":true}}]', '2026-01-02T00:00:00Z');
-- Not a selected collection: exercise a native relation and its sequence as well.
CREATE TABLE fixture_events (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, label text UNIQUE NOT NULL);
INSERT INTO fixture_events (label) VALUES ('synthetic event');
SQL

fingerprint() {
  sql -d "$1" -At -c 'SELECT name, documents, indexes, updated_at FROM nowtrades_collections ORDER BY name'
}
original=$(fingerprint synthetic_source)
[[ $(printf '%s\n' "$original" | wc -l) -eq 2 ]]

# The recovery identity never goes into the simulated vault or source directory.
identity="$cluster/recovery/identity"
clean age-keygen -o "$identity" 2>/dev/null
recipient=$(clean age-keygen -y "$identity")
archive=synthetic.dump.age
# pipefail prevents publishing a partial stream if pg_dump fails.
clean env PGPASSFILE="$pgpass" pg_dump "${db_args[@]}" --format=custom --no-owner --no-acl \
  --dbname=synthetic_source | clean age -r "$recipient" -o "$cluster/source/$archive"
expected=$(sha256sum <"$cluster/source/$archive")
cp -- "$cluster/source/$archive" "$cluster/vault/$archive"
rm -- "$cluster/source/$archive"
clean pg_ctl -D "$cluster/source/data" -m fast -w stop >/dev/null

# The source is offline from here on; only the copied ciphertext is used.
sealed="$cluster/vault/$archive"
[[ $(sha256sum <"$sealed") == "$expected" ]]
# On decryption failure, never hand partially emitted plaintext to pg_restore.
bytes=$(wc -c <"$sealed")
[[ $bytes -gt 128 ]]
head -c "$((bytes - 8))" "$sealed" >"$cluster/vault/incomplete.age"
if clean age -d -i "$identity" -o "$cluster/recovery/truncated-output" "$cluster/vault/incomplete.age" 2>/dev/null; then
  printf 'Unexpected success decrypting incomplete fixture archive\n' >&2
  exit 1
fi
rm -f -- "$cluster/recovery/truncated-output"
clean age -d -i "$identity" -o "$cluster/recovery/verified.dump" "$sealed"

start_new "$cluster/recovery"
sql -d postgres -c 'CREATE DATABASE synthetic_recovered' >/dev/null
clean env PGPASSFILE="$pgpass" pg_restore "${db_args[@]}" --exit-on-error --single-transaction \
  --no-owner --no-acl --dbname=synthetic_recovered "$cluster/recovery/verified.dump"
rm -- "$cluster/recovery/verified.dump"
[[ $(fingerprint synthetic_recovered) == "$original" ]]
[[ $(sql -d synthetic_recovered -At -c 'SELECT label FROM fixture_events WHERE id=1') == 'synthetic event' ]]
[[ $(sql -d synthetic_recovered -Atq -c "INSERT INTO fixture_events (label) VALUES ('next') RETURNING id") == 2 ]]

clean pg_ctl -D "$cluster/recovery/data" -l "$cluster/recovery/server.log" \
  -o "$server_args" -w restart >/dev/null
[[ $(fingerprint synthetic_recovered) == "$original" ]]
[[ $(sql -d synthetic_recovered -At -c 'SELECT count(*) FROM fixture_events') == 2 ]]
printf 'PASS: encrypted synthetic dump restored to a new cluster with source offline; rows, JSONB, sequence and restart verified.\n'
