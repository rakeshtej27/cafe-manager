#!/usr/bin/env bash
# Starts the cafe server (Linux/macOS). Needs Node.js 22 LTS and one "npm install" first.
# Exit code 75 means "restart me" (a standby replica was just promoted), so this loops.
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Install Node.js 22 LTS first (https://nodejs.org)."; exit 1; }
[ -d node_modules ] || npm install
while true; do node server/index.js; c=$?; [ "$c" = 75 ] || exit $c; echo "Restarting..."; sleep 1; done
