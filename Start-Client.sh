#!/usr/bin/env bash
# Starts the customer PC client on Linux (full screen, locked). Uses CafeClient.AppImage next to this file if present,
# otherwise the project's Electron (run "npm install" once).
cd "$(dirname "$0")"
export APPIMAGE_EXTRACT_AND_RUN=1          # lets the AppImage run without FUSE
if [ -f ./CafeClient.AppImage ]; then chmod +x ./CafeClient.AppImage; exec ./CafeClient.AppImage --no-sandbox "$@"; fi
if [ -x node_modules/electron/dist/electron ]; then exec node_modules/electron/dist/electron --no-sandbox client "$@"; fi
echo "Put CafeClient.AppImage next to this file, or run 'npm install' in this folder first."; exit 1
