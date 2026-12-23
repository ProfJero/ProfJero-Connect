#!/usr/bin/env bash
# Everything that must pass before a merge to main (which deploys).
# Stops at the first failure and exits non-zero, so it can gate a deploy:
#   bash ci/verify.sh && <merge>
# Pass --skip-browser to leave out the Playwright suite (not before a deploy).
set -euo pipefail
cd "$(dirname "$0")/.."

step() { printf '\n=== %s ===\n' "$1"; }

step "Typecheck (API incl. tests)"
npm run typecheck --workspace=@profjero/api

step "API suites"
# npm test runs every suite in order and fails on the first failing one.
npm test --workspace=@profjero/api

step "Build: admin site"
npm run build --workspace=apps/web

step "Build: customer site"
npm run build --workspace=apps/customer

if [[ "${1:-}" != "--skip-browser" ]]; then
  step "Browser tests"
  # Stale dev servers from an earlier run would make Playwright refuse to start.
  for port in 8787 5173 5174; do
    if command -v fuser >/dev/null 2>&1; then fuser -k "$port/tcp" >/dev/null 2>&1 || true; fi
  done
  npx playwright test --trace off --reporter=line
fi

printf '\nAll checks passed.\n'
