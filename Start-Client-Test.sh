#!/usr/bin/env bash
# Opens the client in a normal window (not full screen, not locked) for testing. Close it with the X.
exec "$(dirname "$0")/Start-Client.sh" --dev "$@"
