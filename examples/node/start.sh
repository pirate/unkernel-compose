#!/bin/sh
set -eu
# Reuse installed packages in the named volume across container recreation.
stamp=/app/node_modules/.unkernel-compose-packages
if ! sha256sum -c "$stamp" >/dev/null 2>&1; then
    npm ci --ignore-scripts --no-audit --no-fund
    sha256sum package-lock.json > "$stamp"
fi
exec node server.mjs
