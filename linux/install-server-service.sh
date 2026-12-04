#!/usr/bin/env bash
# Installs the cafe server as a locked-down systemd service that starts at boot. Run with sudo from the project folder:
#   sudo ./linux/install-server-service.sh
# The code goes to /opt/cafe-manager (owned by root, read-only to the service); data lives in /var/lib/cafe, the only place the
# service user "cafe" can write. The service has no extra privileges, no home access and only network + unix sockets.
set -e
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
src="$(cd "$(dirname "$0")/.." && pwd)"; dest=/opt/cafe-manager
node="$(command -v node)" || { echo "Node.js 22 LTS is not installed."; exit 1; }
id cafe >/dev/null 2>&1 || useradd --system --home-dir /var/lib/cafe --shell /usr/sbin/nologin cafe
mkdir -p "$dest" /var/lib/cafe/certs /var/lib/cafe/backups
tar -C "$src" --exclude=node_modules --exclude='*.db' --exclude='*.db-*' --exclude=backups --exclude=certs --exclude=dist --exclude=build-client --exclude=.git -cf - . | tar -C "$dest" -xf -
( cd "$dest" && npm install --omit=dev --no-audit --no-fund )
# bring an existing database and certificate along on the first install
[ -f /var/lib/cafe/cafe.db ] || { [ -f "$src/cafe.db" ] && cp "$src/cafe.db" /var/lib/cafe/cafe.db && echo "Copied your existing database."; } || true
[ -f /var/lib/cafe/certs/server.crt ] || { [ -f "$src/certs/server.crt" ] && cp "$src"/certs/server.* /var/lib/cafe/certs/; } || true
printf 'CAFE_DB=/var/lib/cafe/cafe.db\nCAFE_CERT_DIR=/var/lib/cafe/certs\nCAFE_BACKUP_DIR=/var/lib/cafe/backups\nNODE_ENV=production\nPORT=3000\n' > /etc/cafe-manager.env
chown -R root:root "$dest"; chmod -R go-w "$dest"
chown -R cafe:cafe /var/lib/cafe; chmod -R go-rwx /var/lib/cafe
sed -e "s#@DIR@#$dest#" -e "s#@NODE@#$node#" "$dest/linux/cafe-server.service" > /etc/systemd/system/cafe-server.service
systemctl daemon-reload && systemctl enable --now cafe-server
echo "Cafe server is running and will start at boot (as the unprivileged user 'cafe')."
echo "Logs: journalctl -u cafe-server -f     Stop: sudo systemctl stop cafe-server     Update: run this script again from the new folder."
echo "HTTPS certificate: CAFE_CERT_DIR=/var/lib/cafe/certs sudo -E $node $dest/scripts/make-cert.js <server-ip> <name>   then: sudo chown cafe:cafe /var/lib/cafe/certs/*"
echo "The enrollment key is in the log and in the console under Setup > Settings."
