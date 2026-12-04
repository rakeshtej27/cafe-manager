# LanCache in Cafe Manager

[LanCache](https://lancache.net) keeps one copy of every game and update that your PCs download (Steam, Epic, Battle.net, Riot, Origin/EA and more) and serves it to all PCs at LAN speed. The first PC downloads from the internet, every other PC gets it from the cache.

LanCache is a separate service (Docker). Cafe Manager does not run Docker itself; it asks you how much space to give the cache, prepares the files, and checks that the cache works.

## Set up
1. Pick a Linux machine with **Docker** and a **fixed IP address** on the PCs' network (it can be the Cafe Manager server). It needs a large disk; a Steam library alone is several TB.
2. Console > Setup > **LanCache**: set **How much space should the cache use (GB)**, the **cache folder** on that machine, the **cache IP**, and press Save. Cafe Manager refuses a size bigger than the free space it can see.
3. Press the three Download buttons and put `docker-compose.yml`, `.env` and `install-lancache.sh` in one folder on the cache machine.
4. `sudo sh install-lancache.sh`. It checks the IP and free disk, creates `cache` and `logs` folders and runs `docker compose up -d`.
5. Point the PCs at the cache for DNS:
   - Best: set the DNS server in your **router/DHCP** to the cache IP. Every device on the LAN then benefits.
   - Per PC: Windows `.\windows\install-customer-pc.ps1 -ClientPath C:\CafeClient -LancacheDns 192.168.1.20` (the uninstaller resets DNS); Linux `sudo ./linux/install-customer-pc.sh --client-dir /opt/cafeclient --lancache-dns 192.168.1.20`.
6. In the console the LanCache tab should show **Working** (the cache answers on port 80 and its DNS resolves `lancache.steamcontent.com` to the cache IP).

## Test it
Download a game on one PC, uninstall it, download it again: the second time runs at LAN speed. `docker logs` on the cache machine (or `<cache folder>/logs/access.log`) shows HIT lines.

## Notes
- Keep the cache machine on all the time; if it is off the PCs lose DNS (set a second DNS server in your router only if you accept occasional uncached downloads).
- If the cache is on another VLAN, allow the PCs to reach it on TCP 80, TCP 443 and DNS port 53 (TCP+UDP).
- Port 53 must be free on the cache IP. The script binds only to the cache IP, so `systemd-resolved` on 127.0.0.53 does not conflict.
- Cafe Manager's own "Files and games" (Setup > Apps) is different: it hands out files and game folders that you put on the server. Use LanCache for store downloads and Files for everything you supply yourself.
- Cached HTTPS/CDN coverage changes over time; see lancache.net for the supported services.
