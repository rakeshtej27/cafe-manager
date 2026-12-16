# Cafe Manager

Internet cafe / gaming center PC management (an original take on that kind of software).

- `server/`   Node + Express + Socket.IO + SQLite. Billing engine, REST API, live updates.
- `manager/`  Operator console, served by the server at http://localhost:3000
- `client/`   Electron program for each customer PC (lock screen + desktop); `npm run build:client` packs it into one `CafeClient.exe`

## Get the client programs
Do not commit `CafeClient.exe` / `CafeClient.AppImage` (too big for git). Push a tag (`git tag v1.7.4 && git push --tags`) or run **Actions > Build client** on GitHub; the files are built there and attached to the Release. Or build locally with `npm run build:client`.

## What you need
Windows 10/11 **or Linux** for both the server and the customer PCs (Linux clients: Debian/Ubuntu with X11 is the tested-by-design target), **Node.js 22 LTS** from nodejs.org on the server (not Node 24+, the
database package will not install), and all PCs on the same network. 

## Quick start: server (about 10 minutes)
1. Extract the zip. Open the folder in File Explorer, click the address bar, type `powershell`, press Enter.
2. `npm install` (if PowerShell blocks `npm`, first run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`).
3. Find the server PC's address with `ipconfig` (IPv4 Address, e.g. `192.168.1.10`).
4. Optional but recommended, HTTPS: `npm run cert -- 192.168.1.10 cafe-server` (no OpenSSL needed; note the `--`).
5. Start it: double-click **`Start-Server-App.bat`** and press Start server, or run `npm run server`.
   It prints the **enrollment key**; copy it.
6. Open `https://localhost:3000` (or `http://` without step 4), accept the certificate warning once, sign in
   **admin / admin**, then change the passwords.
7. Allow the port in the firewall (PowerShell as administrator):
   `New-NetFirewallRule -DisplayName "Cafe Manager" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow`

## Quick start: each customer PC (about 5 minutes)
1. Put `CafeClient.exe`, `Start-Client.bat`, `Start-Client-Test.bat`, `Setup-Client.bat` and the `windows` folder in `C:\CafeClient`.
   No Node.js is needed with the exe. (Build the exe with `npm run build:client`, or run from the project folder with `npm install`.)
2. With HTTPS: copy `certs\server.crt` from the server into that folder and rename it `ca.pem`.
3. Double-click **`Setup-Client.bat`** and answer: server address (`https://192.168.1.10:3000`), this PC's name (`PC-01`), the enrollment key.
4. Double-click **`Start-Client-Test.bat`**. The PC should appear as FREE in the manager console. Log in with a test user.
5. Lock it down (optional, test on one PC first): PowerShell as administrator in the folder,
   `Set-ExecutionPolicy -Scope Process Bypass` then `.\windows\install-customer-pc.ps1 -ClientPath C:\CafeClient -AutoLogon -BlockUsb`.

If something does not work, INSTALL.md has the full walk-through, a one-PC test setup, and a troubleshooting list.

## Proxmox, replicas and VLANs
Run the server as an LXC on Proxmox: `./proxmox/create-lxc.sh --vlan 20 --ip 10.0.20.5/24 --gw 10.0.20.1` on the Proxmox host (console at `https://<ip>:3000`).
Add warm standby replicas with `--role replica --primary URL --key KEY` and list all servers in each PC's `server` setting; PCs fail over by themselves.
PCs and server can be on different VLANs: only TCP 3000 from the PCs to the server is needed, and Wake-on-LAN is relayed by a PC in the sleeping PC's own subnet.
Details: INSTALL.md sections 6c and 6d.

## Linux
Server: `./Start-Server.sh` (or `sudo ./linux/install-server-service.sh` to start it at boot). Needs Node.js 22 LTS.
Customer PC: build the client with `npm run build:client:linux` (makes `dist/CafeClient.AppImage`), copy it with
`Start-Client.sh`, `Setup-Client.sh`, `Start-Client-Test.sh` and the `linux` folder to `/opt/cafeclient`, run `./Setup-Client.sh`,
test with `./Start-Client-Test.sh`, then lock it down: `sudo ./linux/install-customer-pc.sh --client-dir /opt/cafeclient`.
Install `xdotool` on the customer PC for remote control; use an X11 session (Wayland blocks screen capture and input injection).

## Other commands
    npm test                                   # end-to-end test with a simulated PC
    node server/simclient.js PC-01 alice pw1   # fake PC, no Electron needed
    npm run build:client                       # builds dist\CafeClient.exe
    npm run build:client:linux                 # builds dist/CafeClient.AppImage (run on Linux)

## Features
Computers: live grid, start session for a user, staff unlock, log out, move session, message / message all,
lock idle, restart, shut down, maintenance mode. Billing per second from a time bank first, then balance, at the
computer group's rate minus the user group's discount; minimum charge; auto logout when funds run out; grace period
for dropped connections.
Users: accounts, groups, deposits, time packages, manual time, walk-in tickets, history, disable.
Sales: product POS with stock, barcode search, cash / card / charge to balance, refunds, customer orders from the PC.
Register: per-operator shifts, opening cash, pay-ins/outs, expected vs counted cash.
Reports: usage, sales, profit, by day / computer / user. Setup: groups, packages, products, apps, operators, settings, audit log.

Apps: pick programs from a customer PC's Start menu, bulk add / remove / enable, websites, and per user group / computer group visibility.
Billing: printable session bill (computer time + food ordered) with cafe name, GSTIN, CGST / SGST, extra charge, round-off, numbered copies and reprint.
Staff desktop on the PC: Staff sign-in gives a full unrestricted desktop (own `cafestaff` admin account, no per-task approval). Setup > Permissions sets what staff may do; Files browser on every PC card; popups on the PC while staff watch / browse / control; Network tab with VLAN tags, scan by VLAN or subnet, and allowlists to isolate the server (INSTALL.md 6e, 6f).
Balance: add or remove money on any user or from a PC's card (reason logged; cash adjustments hit the register, non-cash is admin-only).
Watch / remote support: live view of any PC; admins can also take control (mouse and keyboard) and run read-only diagnostics
(processes, disk, network, system info). The customer sees a banner while it happens, and every action is in the audit log.
Terms and conditions: edited under Setup > Terms; customers must accept on every login, acceptances are logged with the version.
Wallpapers: built-in presets in a dropdown plus your own uploads, as the default or per PC, pushed live.
Customer UI: full-screen checkout with separate wallet top-up and food ordering sections; quantity-based basket totals; UPI QR payment requests for both flows; product pictures keep their transparency and stay in sync.
UPI payments: set the cafe's UPI ID under Setup > Billing. Customer QR requests remain pending until an operator verifies the payment in the UPI account and accepts the request in the manager. The customer's "I've made the payment" action is only a notice; it never credits the wallet or marks an order paid on its own.
Windows lockdown scripts: shell replacement, Task Manager / registry / cmd blocking, USB storage block, optional AutoHotkey key blocker (Win key, Alt+Esc, optionally Alt+Tab), Wake-on-LAN, HTTPS, per-PC secrets.

## Not included
BIOS or kernel-level protection, game licence-key / seat management, and payment terminals. Electron plus Windows policy is a
strong deterrent, not a security product: someone with physical access can still boot another OS, so set a BIOS password and
block USB boot. The Windows and Linux lockdown scripts, the Electron client's newest features (remote control, screen capture, Linux paths) were not run on real PCs, so try them on one machine first.
Run the server on a trusted LAN only.

See INSTALL.md for the full setup guide (HTTPS, enrollment, Windows lockdown, customer desktop).
