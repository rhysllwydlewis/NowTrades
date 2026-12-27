#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
umask 077
sandbox=$(mktemp -d -t nowtrades-exchange-qa.XXXXXXXX)
runtime="$sandbox/runtime"
mkdir -m 700 "$runtime"
manifest="$sandbox/fixture.json"
snapshot="$sandbox/previous-fixture-state.json"
launcher_pid=""
log=""

runtime_is_empty() {
  [[ -z "$(find "$runtime" -maxdepth 1 -name 'nowtrades-exchange-local-*' -print -quit)" ]]
}

stop_instance() {
  local result=0
  local expected_manifest=${1:-removed}
  if [[ -n "$launcher_pid" ]]; then
    if kill -0 "$launcher_pid" 2>/dev/null; then
      kill -TERM "$launcher_pid" 2>/dev/null || result=1
    fi
    wait "$launcher_pid" || result=1
    launcher_pid=""
  fi
  if ! runtime_is_empty; then
    printf '%s\n' 'Disposable preview did not remove its private fixture or runtime.'
    result=1
  fi
  if [[ "$expected_manifest" = preserved ]]; then
    if [[ ! -f "$manifest" || "$(cat "$manifest")" != 'owner replacement sentinel' ]]; then
      printf '%s\n' 'FAIL: shutdown removed or changed the owner replacement file.'
      result=1
    else
      rm -- "$manifest"
      printf '%s\n' 'PASS: shutdown preserved the replaced owner file'
    fi
  elif [[ -e "$manifest" ]]; then
    printf '%s\n' 'Disposable preview did not remove its own private fixture.'
    result=1
  fi
  return "$result"
}

cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$launcher_pid" ]] && ! stop_instance; then status=1; fi
  # Do not remove a PostgreSQL working directory while its process may still
  # exist. The isolated runner is disposable; report a failed cleanup instead.
  if runtime_is_empty; then
    rm -rf -- "$sandbox"
  else
    printf '%s\n' 'FAIL: isolated runtime remains; graceful shutdown could not be verified.'
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT

clean_preview_env() {
  env -i PATH="$PATH" HOME="$HOME" USER="${USER:-local}" LANG=C.UTF-8 \
    TMPDIR="$runtime" TMP="$runtime" TEMP="$runtime" "$@"
}

pg_args=()
if [[ -n "${EXCHANGE_LOCAL_QA_PG_BIN:-}" ]]; then
  # Optional local QA only. The normal CI path uses the pinned platform tools.
  [[ "$EXCHANGE_LOCAL_QA_PG_BIN" = /* && -d "$EXCHANGE_LOCAL_QA_PG_BIN" ]]
  pg_args=(--pg-bin "$EXCHANGE_LOCAL_QA_PG_BIN")
else
  clean_preview_env node scripts/exchange-local-preview.cjs --setup
fi

node tests/helpers/exchange-local-launcher-checks.cjs preflight "$runtime" "${EXCHANGE_LOCAL_QA_PG_BIN:-}"

start_instance() {
  local number=$1
  log="$sandbox/launcher-$number.log"
  env -i PATH="$PATH" HOME="$HOME" USER="${USER:-local}" LANG=C.UTF-8 \
    TMPDIR="$runtime" TMP="$runtime" TEMP="$runtime" \
    node scripts/exchange-local-preview.cjs "${pg_args[@]}" --qa-manifest "$manifest" >"$log" 2>&1 &
  launcher_pid=$!
  for ((attempt=0; attempt<120; attempt++)); do
    # A complete parse avoids a race against a file being written. Never print
    # its content, which includes synthetic passwords and authenticator keys.
    if [[ -s "$manifest" ]] && node -e 'const fs=require("node:fs");try{const d=JSON.parse(fs.readFileSync(process.argv[1]));if(!d.accounts?.length)process.exit(1)}catch{process.exit(1)}' "$manifest"; then
      return
    fi
    if ! kill -0 "$launcher_pid" 2>/dev/null; then
      printf '%s\n' 'Disposable preview exited before becoming ready. Private logs intentionally withheld.'
      return 1
    fi
    sleep 1
  done
  printf '%s\n' 'Disposable preview did not become ready within 120 seconds.'
  return 1
}

start_instance 1
# Failure output may include a typed credential in an action log, even if a
# trace was disabled. Keep it in the same private ephemeral directory and do
# not publish it in the generic CI artifact or console.
if ! EXCHANGE_LOCAL_PREVIEW_MANIFEST="$manifest" node node_modules/@playwright/test/cli.js \
  test --config=e2e/local-preview.config.cjs >"$sandbox/browser.log" 2>&1; then
  printf '%s\n' 'FAIL: actual local preview browser acceptance. Reproduce locally; credential-bearing diagnostics are not published.'
  exit 1
fi
printf '%s\n' 'PASS: actual local preview browser acceptance'
node tests/helpers/exchange-local-launcher-checks.cjs snapshot "$manifest" "$log" "$snapshot"
stop_instance

start_instance 2
node tests/helpers/exchange-local-launcher-checks.cjs reset "$manifest" "$log" "$snapshot"
# This is a new owner-controlled file in our private QA scratch directory,
# not the inode produced by the launcher. Shutdown must leave it alone.
rm -- "$manifest"
(set -o noclobber; printf '%s' 'owner replacement sentinel' >"$manifest")
stop_instance preserved
printf '%s\n' 'Local Exchange preview verified; both disposable runtimes removed.'
