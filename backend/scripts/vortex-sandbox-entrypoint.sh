#!/bin/sh
set -eu

action=${1:-}
workspace=/tmp/vortex-workspace
dependencies_root=/opt/vortex-dependencies
mkdir -p "$workspace"
tar -C /vortex --exclude='./.git' --exclude='./.vortex' --exclude='./node_modules' --exclude='./.next' --exclude='./.env' --exclude='./.env.*' --exclude='./.aws' --exclude='./.codex' -cf - . | tar -C "$workspace" -xf -
ln -s "$dependencies_root/node_modules" "$workspace/node_modules"
cd "$workspace"

export VORTEX_SANDBOX_DEPENDENCIES_ROOT="$dependencies_root"
export PLAYWRIGHT_OUTPUT_DIR=/tmp/playwright-results
export HOME=/tmp/vortex-home
export npm_config_cache=/tmp/npm-cache
export DATABASE_URL=postgresql://vortex:offline@127.0.0.1:1/vortex
export NEXT_TELEMETRY_DISABLED=1
export CI=1
export FORCE_COLOR=0
mkdir -p "$HOME" "$npm_config_cache"

case "$action" in
  typecheck)
    npm exec --offline -- next typegen frontend
    set -- npm run typecheck
    ;;
  lint) set -- npm run lint ;;
  unit-tests) set -- npm test ;;
  production-build) set -- npm run build ;;
  browser-tests) set -- npm run test:e2e ;;
  terminal) set -- /bin/sh -lc "${2:-}" ;;
  *) echo "Sandbox action is not allowlisted." >&2; exit 2 ;;
esac

exec "$@"
