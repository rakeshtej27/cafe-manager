#!/usr/bin/env bash
# Creates a Cafe Manager server as a Proxmox VE LXC container. Run as root ON THE PROXMOX HOST (a node's shell).
#
#   ./proxmox/create-lxc.sh                                   # prompts for the few things it needs
#   ./proxmox/create-lxc.sh --id 120 --name cafe1 --bridge vmbr0 --vlan 20 --ip 10.0.20.5/24 --gw 10.0.20.1
#   ./proxmox/create-lxc.sh --id 121 --name cafe2 --vlan 20 --ip 10.0.20.6/24 --gw 10.0.20.1 \
#        --role replica --primary https://10.0.20.5:3000 --key <replication key from the primary's Setup > Cluster>
#
# Options (all optional):
#   --id N            container ID (default: next free)       --name NAME     hostname (default cafe-server)
#   --storage S       rootfs storage (default local-lvm)       --disk GB       disk size (default 8)
#   --mem MB          memory (default 1024)                    --cores N       CPU cores (default 2)
#   --bridge B        bridge (default vmbr0)                   --vlan TAG      VLAN tag (default none)
#   --ip CIDR|dhcp    address (default dhcp)                   --gw IP         gateway (needed with a static --ip)
#   --dns IP          DNS server (default: host's)             --tmpl-storage S  where templates live (default local)
#   --role primary|replica     --primary URL     --key KEY     --auto-promote SECONDS (0 = manual)
#   --cert-names "a b"  extra DNS names/IPs for the HTTPS certificate (the container's own IP is always added)
#   --pc-nets "CIDRs"      subnets the customer PCs are in; ONLY these may open the PC connection (TCP 3000)
#   --staff-nets "CIDRs"   subnets staff use the console from; ONLY these may open the console and API
#   --peer-ips "IPs"       other cafe servers (replicas / primary) that may reach TCP 3000
#   --ssh-from "CIDRs"     subnets allowed to SSH to the container (default: no SSH at all; use `pct enter` from the host)
#   --pve-firewall         also write a Proxmox firewall file for the container (you must enable the datacenter firewall yourself)
#   --no-start        do not start it                          --yes           do not ask for confirmation
#
# The container runs the server as a systemd service (starts at boot, restarts on failure). The manager console is the web UI:
#   https://<container-ip>:3000        first sign-in admin / admin (change it)
# Proxmox backups (vzdump) of the container include the database. Replicas: see INSTALL.md section 6c.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
ID=""; NAME="cafe-server"; STORAGE="local-lvm"; DISK=8; MEM=1024; CORES=2; BRIDGE="vmbr0"; VLAN=""; IP="dhcp"; GW=""; DNS=""
TMPLSTORE="local"; PCNETS=""; STAFFNETS=""; PEERS=""; SSHFROM=""; PVEFW=0; ROLE="primary"; PRIMARY=""; KEY=""; AUTO=0; CERTNAMES=""; START=1; YES=0
while [ $# -gt 0 ]; do case "$1" in
  --id) ID="$2"; shift;; --name) NAME="$2"; shift;; --storage) STORAGE="$2"; shift;; --disk) DISK="$2"; shift;; --mem) MEM="$2"; shift;;
  --cores) CORES="$2"; shift;; --bridge) BRIDGE="$2"; shift;; --vlan) VLAN="$2"; shift;; --ip) IP="$2"; shift;; --gw) GW="$2"; shift;;
  --dns) DNS="$2"; shift;; --tmpl-storage) TMPLSTORE="$2"; shift;; --role) ROLE="$2"; shift;; --primary) PRIMARY="$2"; shift;;
  --key) KEY="$2"; shift;; --auto-promote) AUTO="$2"; shift;; --cert-names) CERTNAMES="$2"; shift;; --pc-nets) PCNETS="$2"; shift;; --staff-nets) STAFFNETS="$2"; shift;; --peer-ips) PEERS="$2"; shift;; --ssh-from) SSHFROM="$2"; shift;; --pve-firewall) PVEFW=1;; --no-start) START=0;; --yes) YES=1;;
  -h|--help) sed -n 2,26p "$0"; exit 0;; *) echo "Unknown option $1 (try --help)"; exit 1;; esac; shift; done

command -v pct >/dev/null && command -v pveam >/dev/null || { echo "Run this on a Proxmox VE host (pct / pveam not found)."; exit 1; }
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
[ -f "$here/server/index.js" ] || { echo "Run it from the cafe-manager folder (server/index.js not found next to proxmox/)."; exit 1; }
[ "$ROLE" = primary ] || [ "$ROLE" = replica ] || { echo "--role must be primary or replica"; exit 1; }
if [ "$ROLE" = replica ]; then [ -n "$PRIMARY" ] && [ -n "$KEY" ] || { echo "A replica needs --primary https://IP:3000 and --key <replication key>."; exit 1; }; fi
if [ "$IP" != dhcp ]; then [ -n "$GW" ] || { echo "A static --ip needs --gw."; exit 1; }; fi
[ -n "$ID" ] || ID="$(pvesh get /cluster/nextid)"
pct status "$ID" >/dev/null 2>&1 && { echo "Container $ID already exists."; exit 1; }

net="name=eth0,bridge=$BRIDGE,firewall=$PVEFW"; [ -n "$VLAN" ] && net="$net,tag=$VLAN"
if [ "$IP" = dhcp ]; then net="$net,ip=dhcp"; else net="$net,ip=$IP,gw=$GW"; fi
echo "Container $ID ($NAME, $ROLE): ${CORES} cores, ${MEM} MB, ${DISK} GB on $STORAGE, network $net"
if [ "$YES" = 0 ]; then read -r -p "Create it? [y/N] " a; [ "$a" = y ] || [ "$a" = Y ] || exit 1; fi

echo "== Debian template"
pveam update >/dev/null
TMPL="$(pveam list "$TMPLSTORE" | awk '/debian-12-standard/ {print $1}' | sort | tail -1)"
if [ -z "$TMPL" ]; then
  name="$(pveam available --section system | awk '/debian-12-standard/ {print $2}' | sort | tail -1)"
  [ -n "$name" ] || { echo "No Debian 12 template found. Check the host's internet access."; exit 1; }
  pveam download "$TMPLSTORE" "$name"; TMPL="$TMPLSTORE:vztmpl/$name"
fi

echo "== Creating the container"
args=(create "$ID" "$TMPL" --hostname "$NAME" --cores "$CORES" --memory "$MEM" --swap 512 --rootfs "$STORAGE:$DISK"
      --net0 "$net" --unprivileged 1 --features nesting=1 --onboot 1 --ostype debian --description "Cafe Manager server ($ROLE)")
[ -n "$DNS" ] && args+=(--nameserver "$DNS")
pct "${args[@]}"
if [ "$START" = 0 ]; then echo "Created, not started (--no-start)."; exit 0; fi
pct start "$ID"
echo -n "Waiting for the network"; for i in $(seq 1 40); do pct exec "$ID" -- sh -c 'getent hosts deb.debian.org >/dev/null 2>&1' && break; echo -n .; sleep 2; done; echo
pct exec "$ID" -- sh -c 'getent hosts deb.debian.org >/dev/null 2>&1' || { echo "The container has no working network or DNS (check VLAN tag, gateway, DNS). It is left running so you can look: pct enter $ID"; exit 1; }

echo "== Installing Node.js 22 LTS"
pct exec "$ID" -- bash -c 'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq curl ca-certificates gnupg build-essential python3 >/dev/null && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null && apt-get install -y -qq nodejs >/dev/null && node -v'

echo "== Copying the server"
tmp="$(mktemp /tmp/cafe-XXXXXX.tgz)"
tar -C "$here" --exclude=node_modules --exclude='*.db' --exclude='*.db-*' --exclude=backups --exclude=certs --exclude=dist --exclude=build-client \
    --exclude=client/ca.pem --exclude=client/config.json --exclude=.git -czf "$tmp" .
pct push "$ID" "$tmp" /root/cafe.tgz; rm -f "$tmp"
pct exec "$ID" -- bash -c 'mkdir -p /opt/cafe-manager && tar -xzf /root/cafe.tgz -C /opt/cafe-manager && rm /root/cafe.tgz && cd /opt/cafe-manager && npm install --omit=dev --no-audit --no-fund 2>&1 | tail -2'

CTIP="$(pct exec "$ID" -- sh -c "hostname -I | awk '{print \$1}'" | tr -d '\r\n')"
echo "== Container address: $CTIP"

echo "== Service account and data folder"
pct exec "$ID" -- bash -c 'id cafe >/dev/null 2>&1 || useradd --system --home-dir /var/lib/cafe --shell /usr/sbin/nologin cafe; mkdir -p /var/lib/cafe/certs /var/lib/cafe/backups; chown -R root:root /opt/cafe-manager; chmod -R go-w /opt/cafe-manager'
if [ "$ROLE" = primary ]; then
  echo "== HTTPS certificate"
  pct exec "$ID" -- bash -c "cd /opt/cafe-manager && CAFE_CERT_DIR=/var/lib/cafe/certs node scripts/make-cert.js $CTIP $NAME $CERTNAMES >/dev/null && ls /var/lib/cafe/certs"
fi
envf="CAFE_DB=/var/lib/cafe/cafe.db\nCAFE_BACKUP_DIR=/var/lib/cafe/backups\nCAFE_CERT_DIR=/var/lib/cafe/certs\nNODE_ENV=production\nPORT=3000\n"
[ -n "$PCNETS" ] && envf="${envf}CAFE_PC_NETS=${PCNETS// /,}\n"
[ -n "$STAFFNETS" ] && envf="${envf}CAFE_STAFF_NETS=${STAFFNETS// /,}\n"
if [ "$ROLE" = replica ]; then envf="${envf}CAFE_ROLE=replica\nCAFE_PRIMARY=$PRIMARY\nCAFE_REPL_KEY=$KEY\nCAFE_AUTO_PROMOTE=$AUTO\n"; fi
pct exec "$ID" -- bash -c "printf '$envf' > /etc/cafe-manager.env && chmod 644 /etc/cafe-manager.env && chown -R cafe:cafe /var/lib/cafe && chmod -R go-rwx /var/lib/cafe"
pct exec "$ID" -- bash -c 'cat > /etc/systemd/system/cafe-server.service <<UNIT
[Unit]
Description=Cafe Manager server
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
User=cafe
Group=cafe
WorkingDirectory=/opt/cafe-manager
EnvironmentFile=/etc/cafe-manager.env
ExecStart=/usr/bin/node server/index.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ReadWritePaths=/var/lib/cafe
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=true
RestrictSUIDSGID=true
LockPersonality=true
CapabilityBoundingSet=
AmbientCapabilities=
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload && systemctl enable --now cafe-server'

# Isolation: the container accepts only TCP 3000 from the PC / staff / peer networks (and optional SSH), nothing else.
allow="${PCNETS} ${STAFFNETS} ${PEERS}"; allow="$(echo $allow | tr ' ' ',')"
if [ -n "$allow" ] || [ -n "$SSHFROM" ]; then
  echo "== Container firewall (nftables)"
  rules="flush ruleset\ntable inet cafe {\n chain input {\n  type filter hook input priority 0; policy drop;\n  iif lo accept\n  ct state established,related accept\n  ct state invalid drop\n  ip protocol icmp accept\n  udp sport 67 udp dport 68 accept\n"
  [ -n "$allow" ] && rules="${rules}  ip saddr { $allow } tcp dport 3000 accept\n"
  [ -n "$SSHFROM" ] && rules="${rules}  ip saddr { $(echo $SSHFROM | tr ' ' ',') } tcp dport 22 accept\n"
  rules="${rules} }\n chain forward { type filter hook forward priority 0; policy drop; }\n}\n"
  if pct exec "$ID" -- bash -c "DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nftables >/dev/null && printf '$rules' > /etc/nftables.conf && nft -c -f /etc/nftables.conf && systemctl enable --now nftables && nft -f /etc/nftables.conf"; then echo "  Only TCP 3000 from: ${allow:-nowhere} is accepted."
  else echo "  Could not load nftables inside the container (the host kernel may not allow it). Use --pve-firewall or your network firewall instead."; fi
fi
if [ "$PVEFW" = 1 ]; then
  fw="/etc/pve/firewall/$ID.fw"
  { echo "[OPTIONS]"; echo "enable: 1"; echo "policy_in: DROP"; echo "policy_out: ACCEPT"; echo; echo "[RULES]"
    for n in $(echo "$allow" | tr ',' ' '); do echo "IN ACCEPT -source $n -p tcp -dport 3000 # cafe"; done
    for n in $SSHFROM; do echo "IN ACCEPT -source $n -p tcp -dport 22 # ssh"; done
    echo "IN ACCEPT -p icmp"; } > "$fw"
  echo "  Wrote $fw. It only takes effect once the firewall is enabled for the datacenter (Datacenter > Firewall > Options). Check that your Proxmox host's own access (8006, SSH) is allowed first."
fi
sleep 4
pct exec "$ID" -- systemctl is-active cafe-server >/dev/null || { echo "The service did not start. Look: pct exec $ID -- journalctl -u cafe-server -n 40"; exit 1; }

echo
echo "Done. Cafe Manager ($ROLE) is running in container $ID."
if [ "$ROLE" = primary ]; then
  echo "  Web console:        https://$CTIP:3000    (sign in admin / admin, then change the passwords)"
  echo "  Enrollment key:     $(pct exec "$ID" -- bash -c "journalctl -u cafe-server --no-pager | grep -o 'enrollment key: [0-9a-f]*' | tail -1 | cut -d' ' -f3" | tr -d '\r\n')   (also under Setup > Settings)"
  echo "  Replication key:    Setup > Cluster in the console (needed to add replicas)"
  echo "  PC certificate:     copy /var/lib/cafe/certs/server.crt out with:  pct pull $ID /var/lib/cafe/certs/server.crt ./server.crt   then use it as ca.pem on each PC"
else
  echo "  Standby status page: https://$CTIP:3000  (promote button; needs the replication key)"
  echo "  It copies $PRIMARY's database every 20 s. Put this server second in each PC's 'server' setting."
fi
echo "  Network rules: allow TCP 3000 from the PC VLANs and staff VLAN to $CTIP, nothing else. Setup > Network in the console also has allowlists."
echo "  Update later:   ./proxmox/update-lxc.sh $ID      Logs: pct exec $ID -- journalctl -u cafe-server -f"
