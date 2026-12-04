# Cafe Manager: install guide

This guide takes you from nothing to a working cafe: one **server**, the **manager console** you use at the counter,
and a **client** on every customer PC. Do the parts in order. Each step says what you should see when it worked.

**Contents**
1. How the pieces fit, and what you need
2. Install the server (step by step)
3. First-time setup in the manager console
4. Install the client on one customer PC (step by step)
5. Trying server and client on one PC
6. Lock the customer PC down (Windows)
7. Roll out to the other PCs
8. Customer desktop, pictures and order alarm, apps and bills, daily use
9. Security notes, limits, troubleshooting

---

## 1. How the pieces fit, and what you need

| Piece | Where it runs | What it does |
|---|---|---|
| **Server** | One PC that stays on (the counter PC is fine) | Keeps all data (`cafe.db`), does the billing, talks to every PC |
| **Manager console** | A web page served by the server. Open it from any PC or phone on the same network | Where staff start sessions, sell things, print bills, change settings |
| **Client** | Every customer PC | The lock screen and the customer desktop. Talks to the server over the network |

**You need**
- Windows 10 or 11 on the server and on the customer PCs (the server also runs on Linux or macOS).
- **Node.js 22 LTS** from https://nodejs.org (pick the "LTS" button). **Do not use Node 24 or newer**: the database
  package does not install on them yet and `npm install` fails with a long node-gyp error. Check with `node -v`;
  it should print `v22.x.x` (or v20).
- All PCs on the same network (same router). Cable is best for the server.
- Nothing extra for HTTPS: `npm run cert` works without OpenSSL.
- The project folder `cafe-manager` (the zip you downloaded: right-click > Extract All).

**Which terminal?** The commands below work in **PowerShell** (Start > type "PowerShell"). If PowerShell says
"running scripts is disabled on this system" when you run `npm`, run this once and try again:

    Set-ExecutionPolicy -Scope CurrentUser RemoteSigned

**Always run commands inside the project folder.** Open the folder in File Explorer, click the address bar, type
`powershell` and press Enter. A PowerShell opens already in the right place. A quick check: `dir` should list `package.json`.

---

## 2. Install the server

### 2.1 Find the server's address
The customer PCs need to reach the server by its network address, so find it first. In PowerShell:

    ipconfig

Look for **IPv4 Address** under your active adapter, for example `192.168.1.10`. Write it down: it is `SERVER-IP` below.
In your router settings reserve that address for this PC ("DHCP reservation") so it never changes. If it changes,
every client stops finding the server.

### 2.2 Install the packages
Inside the project folder:

    npm install

It takes a minute or two. You should end with a line like `added 200 packages` and no red `ERR!` lines.
(Warnings and "vulnerabilities" messages are normal. Do **not** run `npm audit fix --force`, it can break the install.)

### 2.3 Make the HTTPS certificate (recommended)
HTTPS stops people on the network from reading passwords. Use your own `SERVER-IP` (and a name if you like):

    npm run cert -- 192.168.1.10 cafe-server

- The `--` after `cert` is required. Without it npm swallows your address.
- Write only the address and a name, **not** `https://` and not `--something`.
- OpenSSL is **not required**: if it is missing, the script uses a built-in generator instead.
- Success: it prints that it wrote `certs\server.crt` and `certs\server.key`.
- "Cannot find module 'selfsigned'": run `npm install` again in the project folder.

If you would rather skip HTTPS for a quick test, skip this step. The server then runs on plain `http` and prints a warning.
Redo this step whenever the server's IP changes, then copy the new `server.crt` to every client again.

### 2.4 Start the server
Choose one way.

**Option A: the Server app (easiest).** Double-click `Start-Server-App.bat` (or run `npm run admin`). A control window opens.
Press **Start server**. It shows the addresses, the **PC enrollment key** (with a Copy button), logs, buttons to open the
console, make the certificate, back up now, and to start with Windows. Close it with the X to stop the server (it asks first).
It needs Electron, which `npm install` already fetched. If a window does not open, use Option B.

**Option B: the command line.**

    npm run server

Success: it prints `Cafe manager listening on https://localhost:3000` (or `http://` without a certificate) and
`PC enrollment key: xxxxxxxxxx`. **Copy that key**; each new customer PC needs it once. It is also in the console under Setup > Settings.
Leave this window open while the cafe runs.

### 2.5 Open the manager console
In a browser on the server PC open `https://localhost:3000` (or `http://localhost:3000`). With the self-signed
certificate the browser warns once: choose Advanced > Continue. Sign in as **admin / admin**.

**Immediately change the passwords:** bottom-left "Change password" for admin, and Setup > Operators for the `staff` account.

### 2.6 Let customer PCs reach the server
Windows Firewall must allow port 3000. In PowerShell **as administrator**:

    New-NetFirewallRule -DisplayName "Cafe Manager" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow

Test from another PC on the network: open `https://SERVER-IP:3000` in its browser. If the console loads, the network is fine.

### 2.7 Start the server automatically (optional)
- With the Server app: tick **Start with Windows** and **Start the server automatically**.
- Without it: Task Scheduler > Create Task > "Run whether user is logged on or not", trigger "At startup",
  action: program `node`, arguments `server\index.js`, start in `C:\path\to\cafe-manager`.

---

## 3. First-time setup in the manager console

Go through Setup in this order (all in the left menu, Setup):
1. **Computer groups**: hourly price for each kind of PC (Standard, VIP...).
2. **User groups**: optional discounts (Student 10%...).
3. **Time packages**: e.g. 1 hour for a fixed price.
4. **Product groups and Products**: drinks, snacks, with price, stock and a picture.
5. **Billing**: cafe name, address, phone, GSTIN, CGST/SGST, paper size (see section 8).
6. **Settings**: currency, idle logout, enrollment key, and so on.
7. **Apps**: leave it for later; it is easiest once a customer PC is connected (section 8).
8. **Register > Open shift** before you take any money. Money actions are refused without an open shift.

---

## 4. Install the client on one customer PC

Do this first on **one** PC, test it, and only then repeat it on the rest. There are two ways. **Way A (CafeClient.exe)**
is the easiest: one program, no Node.js and no `npm install` on the customer PC.

### Way A: CafeClient.exe (recommended)
1. Make a folder `C:\CafeClient` on the customer PC and put these in it: `CafeClient.exe`, `Start-Client.bat`,
   `Start-Client-Test.bat`, `Setup-Client.bat`, and the `windows` folder (from the project).
   You get `CafeClient.exe` either from the download that came with the project, or by building it yourself (see "Building
   CafeClient.exe" below).
2. **If you use HTTPS:** copy `certs\server.crt` from the server into `C:\CafeClient` and rename it **`ca.pem`**.
3. Double-click **`Setup-Client.bat`**. It asks three questions and writes `config.json` next to the exe:
   - Server address, for example `https://192.168.1.10:3000` (use `http://` if you skipped HTTPS)
   - Name of this PC (`PC-01`, `PC-02`... unique for every PC)
   - Enrollment key (the one the server printed or showed in Setup > Settings)
4. Double-click **`Start-Client-Test.bat`**. The client opens in a normal window.
   Success: a lock screen appears, and in the manager console the PC shows up as **FREE**. In the console create a test user
   with a deposit (Users), log in on the PC, check the desktop, then log out. Close the test window with the X.
5. For real use double-click **`Start-Client.bat`** (full screen, locked). Windows may show "Windows protected your PC"
   the first time because the exe is not code-signed: choose More info > Run anyway. The lockdown in section 6 starts the
   exe automatically after that.

### Way B: from the project folder (needs Node.js)
1. Install **Node.js 22 LTS** on the PC. Copy the whole `cafe-manager` folder to `C:\CafeClient`, open PowerShell in it, run `npm install`.
2. If you use HTTPS copy `certs\server.crt` to `C:\CafeClient\client\ca.pem`.
3. Run `Setup-Client.bat` (it writes `client\config.json`), or copy `client\config.example.json` to `client\config.json` and edit it:

       { "server": "https://192.168.1.10:3000", "hostName": "PC-01", "enrollKey": "the key", "caFile": "ca.pem" }

4. Test in a window with `Start-Client-Test.bat` (same as `npm run client -- --dev`), real use with `Start-Client.bat`.

After the first successful start the PC holds its own secret, and `enrollKey` can be deleted from `config.json`.

### Building CafeClient.exe yourself
On any PC with Node.js and internet, in the project folder:

    npm run build:client

It takes a few minutes the first time and produces `dist\CafeClient.exe` (about 75 MB, portable, no installer).
Rebuild it after you change anything inside the `client` folder.

### If the lock screen says offline or "Cannot reach ..."
The message names the reason, with technical detail in [brackets]. The same detail is appended to `client-log.txt` next to `config.json`.
- "could not connect" or timeout: wrong server address, or the firewall rule from 2.6 is missing. Open the same address in this PC's browser to test.
- "Missing ca.pem" or a certificate error: `ca.pem` is missing, or it is from an older certificate. Copy the current `certs\server.crt` again.
- "Enrollment key required": `enrollKey` is missing or wrong. Check Setup > Settings on the server.

---

## 5. Trying server and client on one PC

You can test everything on a single PC. Run the server in one terminal and the client in a second one, both from the project folder.

- Use `http://localhost:3000` in `client\config.json` and skip HTTPS (no `ca.pem` needed). **Or** with HTTPS, make the
  certificate with `localhost` included (`npm run cert -- localhost 127.0.0.1`) and copy `certs\server.crt` to `client\ca.pem`.
- Use `Start-Client-Test.bat` (or `npm run client -- --dev`) so the client opens in a window instead of taking over the screen. Close it with the X.
- Never run the lockdown script on the PC you also use as your own workstation unless you keep a separate admin account.

No Electron at all? `node server\simclient.js PC-01 alice pw1` makes a fake PC that connects and logs in a user.

---

## 6. Lock the customer PC down (Windows)

Create or keep a **separate administrator account for yourself** first. Then, in PowerShell **run as administrator**
from `C:\CafeClient`:

    Set-ExecutionPolicy -Scope Process Bypass
    .\windows\install-customer-pc.ps1 -ClientPath C:\CafeClient -AutoLogon -BlockUsb

Type `YES` when asked. It uses `CafeClient.exe` if it is in that folder, otherwise Electron from `node_modules`. It creates a standard user `cafeuser` whose desktop is the cafe client (restarted automatically
if it exits), and for that user only: blocks Task Manager, Registry Editor, command prompt, Run, Control Panel, drive
browsing, Win-key shortcuts and accessibility hotkeys, and makes `C:\CafeClient` read-only. `-BlockUsb` disables USB
storage for everyone on the PC. `-AutoLogon` signs `cafeuser` in at boot (Windows keeps that password in the
registry; the account has no admin rights). Without `-AutoLogon` it prints the account's password once; write it down.

**Extra key blocker (optional).** Install [AutoHotkey v2](https://www.autohotkey.com) on the PC, then add `-KeyBlock`:
`.\windows\install-customer-pc.ps1 -ClientPath C:\CafeClient -AutoLogon -BlockUsb -KeyBlock`. It stops the Windows key,
Ctrl+Esc, Alt+Esc and Ctrl+Shift+Esc for the customer only. Alt+Tab stays on by default so customers can switch between a
game and the cafe desktop; add `-BlockAltTab` if you want it off too. Ctrl+Alt+Del cannot be blocked by any program, so
the installer hides Task Manager, Lock and Sign-out on that screen with Windows policy.

Restart the PC. It should boot straight to the cafe lock screen. **Try it on one PC for a day before doing the rest.**

- Get back to your admin account: Ctrl+Alt+Del > Sign out, then sign in as admin. With auto sign-in, hold Shift during startup.
- Undo everything: `.\windows\uninstall-customer-pc.ps1 -ClientPath C:\CafeClient -RemoveUser`, then restart.
- Also in the BIOS: set a BIOS password and disable booting from USB. Keep Windows Update on.
- The scripts could not be tested by us on a real Windows PC, which is why the one-PC trial matters. The same applies to the newer remote control and screen capture features.

---

## 6b. Linux (server and customer PCs)

Everything above works on Linux too; only the commands differ. The server and manager console are identical.

**Server on Linux.** Install Node.js 22 LTS (not 24+), unzip the project, then:

    npm install
    npm run cert -- 192.168.1.10 cafe-server     # optional HTTPS, no OpenSSL needed
    ./Start-Server.sh                            # or: sudo ./linux/install-server-service.sh  (starts at boot, logs: journalctl -u cafe-server -f)

Open port 3000 if a firewall is on (`sudo ufw allow 3000/tcp`).

**Customer PC on Linux** (Debian / Ubuntu / Mint with LightDM and an X11 session; Wayland cannot be captured or controlled).
1. On any Linux machine with Node 22 run `npm install` then `npm run build:client:linux`. This makes `dist/CafeClient.AppImage`
   (takes a few minutes, needs internet once). Or skip it and run from the project folder with `npm install`.
2. Copy `CafeClient.AppImage`, `Start-Client.sh`, `Start-Client-Test.sh`, `Setup-Client.sh` and the `linux` folder to `/opt/cafeclient` on the customer PC.
3. `sudo apt install xdotool` (needed for remote mouse and keyboard control; screen viewing works without it).
4. With HTTPS copy `certs/server.crt` from the server to `/opt/cafeclient/ca.pem`.
5. `cd /opt/cafeclient && ./Setup-Client.sh` (server address, PC name, enrollment key), then `./Start-Client-Test.sh` to try it in a window.
6. Lock it down: `sudo ./linux/install-customer-pc.sh --client-dir /opt/cafeclient` (add `--block-usb` if wanted), type YES, restart.
   The PC then signs in as `cafeuser` automatically and shows only the cafe client. Text consoles and Ctrl+Alt+Backspace are disabled.
7. Undo: `sudo ./linux/uninstall-customer-pc.sh`. If you cannot reach a shell, boot recovery mode or use SSH. Install SSH first.

Linux notes: installed apps on the customer desktop come from `.desktop` files; restart and shut down use `systemctl`
(the lockdown user needs no extra rights because the client runs them through polkit; if a restart does nothing, run
`sudo systemctl poweroff` once to check, or add a polkit rule). Wake-on-LAN, the manager console and billing behave the same.
These Linux scripts were written but not run on real hardware by us; test one PC for a day before rolling out.

---

## 6c. Running the server in a Proxmox container (LXC), with standby replicas

The server is one Node program with one SQLite database, so it fits a small Debian LXC (1 GB RAM, 8 GB disk is plenty). The manager
console is the web UI: open `https://<container-ip>:3000` from any browser on a staff network.

**Create the primary.** Copy the project folder onto the Proxmox host (any directory), then in the host's shell as root:

    cd cafe-manager
    ./proxmox/create-lxc.sh --id 120 --name cafe1 --bridge vmbr0 --vlan 20 --ip 10.0.20.5/24 --gw 10.0.20.1

(leave out `--ip`/`--gw` for DHCP, leave out `--vlan` for an untagged bridge; `./proxmox/create-lxc.sh --help` lists everything). It downloads the
Debian 12 template, makes an unprivileged container that starts at boot, installs Node 22, the server and an HTTPS certificate for the container's
address, and prints the console URL and the enrollment key. The database, certificates and backups live in `/var/lib/cafe` inside the container, so
Proxmox backups of the container (vzdump) include them. Update later with `./proxmox/update-lxc.sh 120`.
To get the certificate for the PCs: `pct pull 120 /var/lib/cafe/certs/server.crt ./server.crt`, then copy it to each PC as `ca.pem`.

**Add a standby replica (second container, ideally on another Proxmox node).** In the console: Setup > Cluster shows the replication key. Then:

    ./proxmox/create-lxc.sh --id 121 --name cafe2 --vlan 20 --ip 10.0.20.6/24 --gw 10.0.20.1 \
        --role replica --primary https://10.0.20.5:3000 --key <replication key>

The replica copies the primary's database (and certificate) every 20 seconds and shows a status page on its own address. It does not serve PCs or the
console until promoted. You can run as many replicas as you like.
- **Promote**: open the replica's status page, type the replication key, press Promote. It becomes the primary within seconds. (Or `--auto-promote 120` when
  creating it to promote itself after 120 s without the primary; this is off by default because two primaries at once split your data.)
- **PCs follow automatically**: put every server in each PC's `server` setting, primary first: `https://10.0.20.5:3000, https://10.0.20.6:3000`
  (Setup-Client asks for this). After three failed attempts a PC moves to the next address.
- **After a failover** the old primary must not come back as a primary. Turn it into a replica of the new one:
  `pct exec 120 -- bash -c "cd /opt/cafe-manager && npm run cluster -- replica https://10.0.20.6:3000 <new key> && systemctl restart cafe-server"`.
  Customers' running sessions are cut at the switch and restart on login. At most the last 20 seconds of changes can be lost.
- Not possible: two servers serving PCs at the same time (active-active). SQLite has a single writer, so this is active plus warm standby.
- Alternative or addition at the Proxmox level: ZFS replication of the container to another node plus a Proxmox HA group restarts the same container
  elsewhere. Both can be combined.
Without Proxmox the same replica works anywhere with Node 22: `npm run cluster -- replica https://PRIMARY:3000 KEY`, then `./Start-Server.sh` or the systemd service.
Replicas are best run on Linux (`Start-Server.sh` and systemd restart the process after a promotion).

## 6d. PCs and server on different VLANs

PCs open one outgoing connection to the server (TCP 3000), and watching, remote control, diagnostics, orders and billing all travel over it. Nothing connects
from the server to the PCs, so any routing that lets PCs reach the server works.
1. **Firewall/router rules:** allow TCP 3000 from each PC VLAN to the server's address, and from the staff VLAN to it (for the console). Replicas need TCP 3000 to the primary.
2. **PC config:** `server` is the server's address on its own VLAN (`https://10.0.20.5:3000`). Setup-Client checks the connection and says BLOCKED if the firewall stops it.
3. **The server learns each PC's subnet** from the PC itself (shown on the PC card and under Setup > Network, where you can name each subnet, e.g. "VLAN 30 gaming room").
   This also works behind NAT: the console shows both the address the server sees and the PC's own address.
4. **Wake-on-LAN across VLANs:** magic packets are broadcasts that routers drop. The server therefore asks an online PC in the same subnet as the sleeping one to send the packet
   locally (the toast says which PC did). If no other PC in that VLAN is online, only the server's own broadcast is sent, which works only if the server is in that VLAN or the
   router forwards directed broadcasts. Keep one PC per VLAN on, or enable directed-broadcast forwarding for UDP 9 on that VLAN's router interface.
5. A reverse proxy in front of the server is fine; set `CAFE_TRUST_PROXY=1` so rate limits see the real client address, and forward WebSockets.

## 6e. Staff desktop on the PC (v1.7.0)

On a customer PC's lock screen press **Staff sign-in** and sign in with a cafe **admin or staff** account (the server checks it, wrong tries lock the PC's sign-in for a minute, every use is audited).
Staff need the **"Use staff desktop on PCs"** permission (Setup > Permissions, on by default; admins always have it). The PC then leaves customer mode and shows a **normal, unrestricted desktop**
(Windows: Explorer, Start menu, Task Manager, everything; Linux: an XFCE desktop). Nothing is asked of the admin per task. Customers cannot log in until the staff member
uses **Return to customer mode** (the small "Cafe tools" window / `cafe-return` on Linux). The console shows the PC as ADMIN.

- **Windows:** the installer (`install-customer-pc.ps1`) creates a local administrator account `cafestaff` (change with `-StaffUser`, skip with `-NoStaffAccount`; it asks for a password) and turns off UAC
  prompts for administrators. On the staff sign-in sheet staff also type that PC administrator password (kept in memory only, never sent to the server). The desktop runs as that account; when you leave, all its processes are ended.
  Already-installed PCs: re-run the installer, or create the local admin account yourself and set `ConsentPromptBehaviorAdmin=0`.
- **Staff sign-in (v1.7.4):** staff type only their cafe username and password on the lock screen. The Windows administrator account that runs the desktop (default `cafestaff`) has its name and password saved once by an admin in the console: **Setup > Permissions > Staff desktop on Windows PCs**. Run `install-customer-pc.ps1` (add `-StaffPassword 'xxxx'` to skip the prompt) with the same password; it also resets an existing account's password. The server hands the password to a PC only after a successful, permitted staff sign-in and the PC keeps it in memory only. Staff accounts themselves are created in Setup > Operators. On Linux staff still sign in on the greeter with their own Linux account.
- **Server app icon:** the Cafe Server window uses the cafe icon; run `windows\make-server-shortcut.ps1` to put a "Cafe Server" shortcut with that icon on the desktop.
- **Lock-screen guard (v1.8.0):** while nobody is signed in, the client closes every other app window within about a second (WhatsApp and other Store apps, File Explorer, Xbox Game Bar), and takes focus back if the Start menu or another window steals it. During a customer session it still closes Xbox Game Bar and the Xbox app, because they can launch any game outside the cafe app list. It is off in staff mode and in the windowed test mode (`Start-Client-Test`). The installer also switches Game Bar off by policy, removes the Xbox overlay app, and `keyblock.ahk` blocks Win+G. Re-run `install-customer-pc.ps1` on each PC for the policy part; the guard itself comes with the new exe.
- **Files and games (v1.9.0, any size):** Setup > Apps > **Files and games** (admin). Three ways to add: **Upload a file** (no size limit except the server's free disk space), **Add from server folder** (choose "library folders" once, e.g. `D:\Games`; then link a file or a whole game folder; it is used in place and never copied, the server can only see inside those folders), and **To server** on a file in a PC's Files window (copies it from that PC). Press **Add as app** to offer it to customers. A PC downloads it when opened and again only when it changed: `.zip` is unzipped and its folder opened, a linked folder is streamed and unpacked as it arrives (Windows 10+ `tar`, Linux `tar`), `.exe/.msi/.bat` run, `.AppImage/.sh` run on Linux, other files open with the default app. Type a start path such as `Game\game.exe` in Arguments to run a program inside a zip or folder. PC file downloads in the console now stream straight to disk with no size limit. Linux PCs need `unzip`. Replicas do not copy uploads.
- **LanCache (v1.9.0):** Setup > **LanCache** asks how many GB to give the cache, the cache folder, and the cache machine's fixed IP, checks free disk space, and generates `docker-compose.yml`, `.env` and `install-lancache.sh` for you. Run the script on a Linux machine with Docker, then point the PCs' DNS at the cache IP (router/DHCP, or `install-customer-pc.ps1 -LancacheDns IP` / `install-customer-pc.sh --lancache-dns IP`). The tab shows whether the cache answers. See LANCACHE.md.
- **Phone app (v1.8.0):** see MOBILE.md (install from the browser, Android APK, iPhone). GitHub steps are in GITHUB.md.
- **Linux:** installer options `--staff-user NAME` / `--no-staff-desktop`. It installs XFCE and creates the staff account (sudo group); staff log in on the greeter as that user.

## 6f. Permissions, files, networks and isolation (v1.7.0)

- **Setup > Permissions:** choose what staff may do without asking an admin: control PCs (mouse/keyboard), diagnostics, browse and copy PC files, use the staff desktop, adjust non-cash balance. Admins always can.
- **Files:** every PC card has a **Files** button: browse drives, download, upload, new folder, rename, delete on that PC. PCs can never browse the server's files; the server only ever talks to PCs through the PC's own connection.
- **Popups on the PC:** while staff **browse files** or **control** a PC, the customer sees a small notice (top right) naming the staff member. Quietly **watching** shows no popup.
- **Per-PC buttons (v1.7.1):** every PC card has **Lock** (ends the session and locks the screen; asks first if a customer is using it), **Wake** (shown when the PC is offline), and **Reserve** (shows "Reserved" with an optional name/time on the PC's lock screen; customers cannot sign in until you press **Cancel reservation**; staff can still Unlock). A free PC is now labelled **available**.
- **Session ball:** on a customer PC the time/balance bar is now a see-through ball docked at the right edge of the screen. Click it to open the bar (Desktop, Sign out); the arrow hides it again. It opens by itself for messages and low-balance warnings.
- **Icon size (customer desktop):** in the Programs menu the customer picks Small / Medium / Large for the desktop icons (remembered on that PC). The manager console no longer has a size switch.
- **Setup > Network:** shows the server's addresses, every PC's own IP, the IP the server sees, MAC, subnet and VLAN. A PC cannot know its VLAN tag (the switch adds it), so enter the tag next to each subnet once.
  Type a VLAN tag or a subnet (e.g. `30` or `10.0.30.0/24`) in the scan box to find devices there (private ranges, up to /22, admin only); known PCs are matched.
- **Who may reach this server:** "PC networks" and "Staff networks" lists. PCs outside the first list cannot connect; only the staff list can open the console. Empty = no restriction. Save only after checking your own network is listed (the server refuses a lockout from your current address).
- **Isolate the server:** run it with `sudo ./linux/install-server-service.sh` (own `cafe` user, read-only system, data in /var/lib/cafe) or the Proxmox script with `--pc-nets 10.0.30.0/24 --staff-nets 10.0.10.0/24 [--peer-ips ...] [--ssh-from ...] [--pve-firewall]`.
  Only TCP 3000 from those networks is allowed in. Also block PC VLANs from everything else on the server's VLAN at your router.

**Not run on real hardware by us:** the Windows staff desktop launch (explorer as `cafestaff`), UAC settings, the Linux greeter switch, the popups in a real Electron client, nftables/Proxmox firewall rules and scans across real VLANs. The server side
(permissions, file transfer, scan, allowlists, replication) is covered by automated tests. Try everything on one spare PC and container first.

---

## 7. Roll out to the other PCs

For each remaining PC repeat section 4 and 6, changing only `hostName` (Setup-Client.bat asks for it) (`PC-02`, `PC-03`...). A faster way: finish one PC
up to the end of step 4, copy its whole `C:\CafeClient` folder (without `node_modules` if you prefer to run `npm install` fresh)
to the next PC, change `hostName`, then run the lockdown script. When all PCs are in, set **Setup > Settings > host
autoregister** to 0 so unknown PCs can no longer join. To replace a PC's hardware or re-enroll one, delete it in
Setup > Computers and start its client again with the enrollment key.

**Updating later:** unzip the new version over the server folder (and over each client). Keep `client\config.json`,
`client\ca.pem`, `certs\` and `cafe.db`. Restart the server and the clients. If the lockdown is installed, the client
folder is read-only: run the uninstall script, update, and run the install script again.

---

## 8. Customer desktop, pictures, apps, bills and daily use

### The customer desktop

After login the customer sees a laptop-style desktop: wallpaper, program icons (double-click to open), a taskbar
with a Start menu and search, an Order button, the clock, time and balance, and Log out. A slim always-on-top bar
keeps the time and balance visible over full-screen programs. Icons are the programs' own icons; add or remove
programs in Setup > Apps (use the full path, e.g. `C:\Program Files\Google\Chrome\Application\chrome.exe`).
Wallpaper: Setup > Settings > wallpaper = `aurora`, `midnight`, `sunset` or `graphite`.

On logout the client closes every program listed in Setup > Apps (so the next customer does not inherit an open
browser). This is skipped in `--dev` mode. To turn it off, set `"killAppsOnLogout": false` in `client/config.json`.

### Product pictures and the order alarm

Setup > Products > Add / Edit has a **Picture** field. Pick any image; it is shrunk automatically. Pictures show
in Sales (staff) and on the customer's Order screen.

When a customer sends an order from their PC, the console shows an order card (top right, on every tab) and plays
a repeating chime. The chime keeps ringing until the order is **Accepted or Declined** (or the customer logs out,
or 15 minutes pass). Use the **Sound on/off** button in the sidebar to mute. Browsers only allow sound after you
have clicked on the page once; if the page was just opened, click the yellow "enable sound" notice. The Server app's
console window does not have this restriction.

### Apps, who sees what, and bills

**Setup > Apps.** Press *Add from a computer*, pick an online customer PC, and it lists the programs in its Start menu.
Tick the ones to offer and press *Add selected*. Tick rows in the table to enable, disable or remove many at once.
*Add program or website* takes a path or an `https://` address (websites open in the PC's browser).
Each app can be limited to one user group and/or one computer group (for example a games group on VIP PCs only).
This controls which icons appear; it is not licence-key or seat management, and it does not stop someone from running a
program that is already installed if they can reach it some other way.

**Setup > Billing.** Cafe name, address, phone, GSTIN, footer line, bill number prefix and paper (80 mm receipt or A4).
Tax: none, added on top, or already included in prices, with separate CGST and SGST percentages for computer time and for
food and drinks. An optional extra charge (for example a service charge) and round-off to the nearest whole number.
Check the rates with your accountant.

**Printing a bill.** Press *Bill* on a PC card (or open the *Bills* tab and press *Bill* beside any session). The preview
shows the session time and charges plus the food and drinks ordered. *Save and print* gives it a number, keeps an
unchangeable copy, and opens the print dialog. Old bills can be reprinted from the *Bills* tab. To make a counter sale
appear on a PC's bill, pick that computer in *Sales* before taking payment (orders placed from the PC itself are attached
automatically).

### Daily use

- **Computers:** Start for user, Unlock (staff), Log out, Move, Message, Restart, Shut down, Wake (Wake-on-LAN).
- **Users:** Walk-in ticket (cash in, gets a username + PIN), Deposit, Package, Time.
- **Sales:** sell products; customers can also send orders from the PC widget (accept them on the Computers tab).
- **Register:** open a shift at the start, close it at the end and count the drawer.
- **Reports** and **Audit log** (admin only) in the sidebar. Backups are automatic daily into `backups\`
  (Setup > Settings > Back up now), kept for 14 days. Copy that folder off the machine now and then.

Wake-on-LAN: enable it in each PC's BIOS ("Wake on LAN" / "Power on by PCI-E") and in the network adapter's
properties; each PC must have connected once so the server knows its MAC address. Works on the same LAN only.

Idle logout: Setup > Settings > idle logout minutes (0 = off).

## 9. Security notes, limits and troubleshooting

### New in 1.5.0: balance, watching PCs, remote support, terms, wallpapers
- **Balance.** Users tab > a user > Adjust balance, or the Balance button on a PC card while someone is logged in. Pick add or remove,
  amount, cash or non-cash (non-cash is admin only) and a reason. Everything is in the audit log; cash goes to the open register shift.
- **Watch a PC.** Click Watch on a PC card for a live picture of its screen (refreshes every second or two). Staff and admins can watch.
- **Remote control and diagnostics (admin only).** In the Watch window press Take control to use your mouse and keyboard on that PC.
  The customer sees a banner on the screen. Diagnostics runs a fixed list of read-only checks (system info, processes, disk, network, ping).
  Windows needs nothing extra; Linux needs `xdotool` and X11.
- **Terms and conditions.** Setup > Terms: switch it on, edit the title and text, save. Customers must tick accept on every login. Each
  acceptance (user, PC, time, version) is kept under Setup > Terms > acceptance log. Changing the text changes the version.
- **Wallpapers.** Setup > Wallpapers: preview presets, upload your own picture (JPG/PNG/WebP, large pictures are shrunk automatically),
  choose the default for all PCs. Setup > Computers (or the Watch window) can give one PC its own wallpaper. Applied live.
- **Product pictures.** Fixed: transparent PNGs no longer turn black, pictures are stored larger and sharper, and the customer
  PCs refresh their product list when you change a product or stock.

### New in 1.7.0
See 6e and 6f.

### New in 1.6.0: admin mode on PCs, Proxmox, replicas, VLANs
Sections 6c (Proxmox LXC and standby replicas), 6d (VLANs) and 6e (admin mode on the PC) above describe these. The Proxmox scripts, replica failover on real
containers, the on-PC admin panel's UAC/polkit prompts and winget/apt installs, and Wake-on-LAN relay between real VLANs were not run on real hardware by us (the server, replica
copy and promote, relay logic and admin-mode rules are covered by the automated tests). Try each on a spare container and PC first.

### Security notes

- Each PC gets its own secret on first enrollment; a PC name cannot be taken over with only the enrollment key.
  To replace a PC's hardware or re-enroll one, delete the host in Setup > Computers, then start the client with the key.
- Change the enrollment key any time in Setup > Settings. Turn "host autoregister" to 0 once all PCs are in.
- Logins are rate-limited (operators: 5 wrong tries = 60 s lock; customers: 5 wrong tries per username = 30 s).
- Run the server on a private LAN. Do not forward port 3000 to the internet.

### Limits

This is a deterrent, not a security product. Someone with physical access can still boot another OS or reset the PC,
which is why the BIOS password and USB-boot block matter. Nothing here works at BIOS or kernel level, and it does not
manage game licence keys or connect to payment terminals.

### Troubleshooting

- PC shows OFFLINE: wrong `server` URL, missing `ca.pem`, or firewall. `ca.pem` must match the current server.crt.
- "Enrollment key required": add `enrollKey` to config.json, or the PC name already enrolled with a different secret.
- `npm install` fails with node-gyp / better-sqlite3 errors: you have Node 24 or newer. Install Node 22 LTS, delete the `node_modules` folder, run `npm install` again.
- `npm run cert` does nothing useful: you forgot the `--` (`npm run cert -- 192.168.1.10 cafe-server`) or you are not in the project folder.
- Customers cannot log in but staff can: check that the PC shows FREE (not OFFLINE), and that the user has balance or a time package.
- Black screen after lockdown: sign in as admin, run the uninstall script, check `client\config.json` and `npm install` finished.
