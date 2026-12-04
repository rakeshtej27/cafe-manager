#!/usr/bin/env bash
# Pushes the current project files into an existing Cafe Manager container and restarts the service. Run on the Proxmox host.
#   ./proxmox/update-lxc.sh <container-id>
# Keeps the database, certificates and settings (they live in /var/lib/cafe).
set -euo pipefail
ID="${1:?Usage: update-lxc.sh <container-id>}"
here="$(cd "$(dirname "$0")/.." && pwd)"
pct status "$ID" | grep -q running || { echo "Container $ID is not running."; exit 1; }
tmp="$(mktemp /tmp/cafe-XXXXXX.tgz)"
tar -C "$here" --exclude=node_modules --exclude='*.db' --exclude='*.db-*' --exclude=backups --exclude=certs --exclude=dist --exclude=build-client \
    --exclude=client/ca.pem --exclude=client/config.json --exclude=.git -czf "$tmp" .
pct push "$ID" "$tmp" /root/cafe.tgz; rm -f "$tmp"
pct exec "$ID" -- bash -c 'cd /opt/cafe-manager && tar -xzf /root/cafe.tgz && rm /root/cafe.tgz && npm install --omit=dev --no-audit --no-fund 2>&1 | tail -1 && systemctl restart cafe-server && sleep 3 && systemctl is-active cafe-server'
echo "Updated container $ID."
