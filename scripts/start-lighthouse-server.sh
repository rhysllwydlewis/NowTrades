#!/usr/bin/env bash

set -euo pipefail

# CI-only helper; this does not change production rendering or public page layout.
PORT="${PORT:-3000}"
BASE_URL="http://127.0.0.1:${PORT}"

PORT="$PORT" node scripts/serve-static.js &
server_pid=$!

cleanup() {
  kill "${server_pid}" 2>/dev/null || true
  wait "${server_pid}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

ready=false
for _attempt in $(seq 1 120); do
  if curl --fail --silent --show-error --output /dev/null "${BASE_URL}/"; then
    ready=true
    break
  fi
  sleep 0.25
done

if [[ "${ready}" != "true" ]]; then
  echo "Lighthouse server did not become ready" >&2
  exit 1
fi

# Warm each audited route once so Lighthouse measures page performance rather
# than the one-off cost of the static test server's first request.
# Derive the warmup routes from both Lighthouse configurations to avoid stale
# page URLs after a route is replaced or intentionally retired.
mapfile -t routes < <(node -e 'const configs = [require("./.lighthouserc.json"), require("./.lighthouserc.mobile.json")]; for (const route of new Set(configs.flatMap(c => c.ci.collect.url.map(u => { const p = new URL(u); return p.pathname + p.search; })))) console.log(route);')
if [[ "${#routes[@]}" -eq 0 ]]; then
  echo "No Lighthouse routes configured" >&2
  exit 1
fi
for route in "${routes[@]}"; do
  echo "Warming ${route}"
  curl --fail --silent --show-error --output /dev/null "${BASE_URL}${route}"
done

echo "Lighthouse server warmed"
wait "${server_pid}"