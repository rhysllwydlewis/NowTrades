#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
if ! command -v node >/dev/null || ! command -v npm >/dev/null || ! node -e "if (process.versions.node.split('.')[0] !== '22') process.exit(1)"; then
  printf '%s\n' 'Install Node.js 22 with npm from https://nodejs.org/en/download before launching.'
  exit 1
fi
node scripts/exchange-local-preview.cjs --check
if [[ ! -f node_modules/pg/package.json ]]; then
  printf '%s\n' "Installing the project's locked free dependencies. First launch only..."
  npm ci --no-audit --no-fund
fi
node scripts/exchange-local-preview.cjs --setup
exec node scripts/exchange-local-preview.cjs
