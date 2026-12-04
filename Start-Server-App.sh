#!/usr/bin/env bash
# Opens the Server control window (needs a desktop session).
cd "$(dirname "$0")"
[ -x node_modules/electron/dist/electron ] || npm install
exec node_modules/electron/dist/electron --no-sandbox admin/main.js
