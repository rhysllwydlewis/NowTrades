#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
umask 077
sandbox=$(mktemp -d)
manifest="$sandbox/fixture.json"
log="$sandbox/launcher.log"
launcher_pid=""
cleanup() {
  if [[ -n "$launcher_pid" ]] && kill -0 "$launcher_pid" 2>/dev/null; then
    kill -TERM "$launcher_pid" 2>/dev/null || true
    wait "$launcher_pid" || true
  fi
  rm -rf -- "$sandbox"
}
trap cleanup EXIT
clean_preview_env() {
  env -i PATH="$PATH" HOME="$HOME" USER="${USER:-local}" LANG=C.UTF-8 "$@"
}
clean_preview_env node scripts/exchange-local-preview.cjs --setup
# Start the actual disposable local server in the same process namespace.
env -i PATH="$PATH" HOME="$HOME" USER="${USER:-local}" LANG=C.UTF-8 node scripts/exchange-local-preview.cjs --qa-manifest "$manifest" >"$log" 2>&1 &
launcher_pid=$!
for ((attempt=0; attempt<120; attempt++)); do
  [[ -s "$manifest" ]] && break
  if ! kill -0 "$launcher_pid" 2>/dev/null; then
    printf '%s\n' 'Disposable preview exited before becoming ready.'
    tail -n 20 "$log"
    exit 1
  fi
  sleep 1
done
if [[ ! -s "$manifest" ]]; then
  printf '%s\n' 'Disposable preview did not become ready within 120 seconds.'
  tail -n 20 "$log"
  exit 1
fi
EXCHANGE_LOCAL_PREVIEW_MANIFEST="$manifest" npx --no-install playwright test --config=e2e/local-preview.config.cjs
kill -TERM "$launcher_pid"
wait "$launcher_pid"
launcher_pid=""
if [[ -e "$manifest" ]]; then
  printf '%s\n' 'Disposable preview failed to remove its private fixture manifest.'
  exit 1
fi
printf '%s\n' 'Local Exchange preview verified and disposable runtime stopped.'
