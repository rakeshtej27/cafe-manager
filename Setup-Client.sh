#!/usr/bin/env bash
# Asks 3 questions and writes the client's config.json. Run it once on each customer PC.
cd "$(dirname "$0")"
if [ -f ./CafeClient.AppImage ]; then dir=.; else dir=client; fi
file="$dir/config.json"
esc() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
echo; echo "Cafe client setup. Press Enter to accept the value in [brackets]."; echo
read -r -p "Server address, e.g. https://192.168.1.10:3000 (several, separated by commas: primary first, then standby) [https://192.168.1.10:3000]: " server
server=${server:-https://192.168.1.10:3000}; server=${server// /}
for u in ${server//,/ }; do case "$u" in http://*|https://*) ;; *) echo "Every address must start with http:// or https:// ($u)"; exit 1;; esac; done
read -r -p "Name of this PC, unique, e.g. PC-01 [$(hostname)]: " name; name=${name:-$(hostname)}
read -r -p "Enrollment key from the server (only needed the first time): " key
printf '{\n  "server": "%s",\n  "hostName": "%s",\n  "enrollKey": "%s",\n  "caFile": "ca.pem"\n}\n' "$(esc "$server")" "$(esc "$name")" "$(esc "$key")" > "$file"
echo; echo "Saved $file"
case "$server" in https*) [ -f "$dir/ca.pem" ] || echo "Next: copy certs/server.crt from the server into $dir/ and rename it ca.pem (HTTPS needs it).";; esac
echo; echo "Checking that this PC can reach the server (works across VLANs only if the firewall allows it):"
for u in ${server//,/ }; do
  hp=${u#*://}; hp=${hp%%/*}; h=${hp%%:*}; p=${hp##*:}; [ "$p" = "$hp" ] && { case "$u" in https*) p=443;; *) p=80;; esac; }
  if timeout 4 bash -c "exec 3<>/dev/tcp/$h/$p" 2>/dev/null; then echo "  OK       $u"; else echo "  BLOCKED  $u  (no TCP connection to $h port $p: check the firewall between VLANs, the address, and that the server runs)"; fi
done
echo "Then run ./Start-Client-Test.sh to try it in a window."
