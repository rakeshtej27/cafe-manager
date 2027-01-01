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
Customer UI: full-screen checkout with separate wallet top-up and food ordering sections; quantity-based basket totals; Pine Labs hosted checkout for both flows; product pictures keep their transparency and stay in sync.
Pine Labs payments: wallet top-ups and food orders use Pine Labs hosted checkout. The server verifies signed `payment_link.processed` webhooks and checks the exact INR amount before crediting a wallet or creating a paid food invoice. Paid food orders are then sent to the staff queue; staff only accept/prepare the order and do not verify the payment. Duplicate webhook delivery is idempotent.
Windows lockdown scripts: shell replacement, Task Manager / registry / cmd blocking, USB storage block, optional AutoHotkey key blocker (Win key, Alt+Esc, optionally Alt+Tab), Wake-on-LAN, HTTPS, per-PC secrets.

## Not included
BIOS or kernel-level protection, game licence-key / seat management, and payment terminals. Electron plus Windows policy is a
strong deterrent, not a security product: someone with physical access can still boot another OS, so set a BIOS password and
block USB boot. The Windows and Linux lockdown scripts, the Electron client's newest features (remote control, screen capture, Linux paths) were not run on real PCs, so try them on one machine first.
Run the server on a trusted LAN only.

See INSTALL.md for the full setup guide (HTTPS, enrollment, Windows lockdown, customer desktop).


### Pine Labs automatic payments

Cafe Manager uses **Pine Labs hosted Payment Links** for customer wallet top-ups and food orders. Customers are redirected to Pine Labs to pay; Cafe Manager does not collect or store card/UPI credentials. Payment completion is confirmed by a signed server-to-server webhook, not by the customer's browser returning to the cafe website.

**What happens after a customer pays**

1. The customer selects a wallet top-up amount or submits a food order in the customer checkout.
2. Cafe Manager's server creates a Pine Labs Payment Link and returns the hosted checkout URL to the customer PC.
3. The customer completes (or cancels) payment on Pine Labs' hosted page.
4. Pine Labs sends the `payment_link.processed` event to the Cafe Manager webhook.
5. The server verifies the webhook signature against the raw request body, checks the event/reference, INR currency and exact expected amount, and records the event idempotently.
6. Only after successful verification does Cafe Manager credit the wallet or mark the food order paid. Paid food orders then appear in the staff queue. Staff prepare/accept the order; they do not manually verify payment.

A return/redirect in the customer's browser is **not** proof of payment. If the webhook is missing or invalid, the payment must not be fulfilled automatically.

#### 1. Get Pine Labs credentials

1. Sign in to the **Pine Labs Online merchant dashboard** for your merchant account.
2. Switch to the **UAT / Sandbox** environment first. UAT credentials are separate from production credentials.
3. Open the API/developer integration or credentials area and obtain the UAT **Client ID** and **Client Secret** (OAuth/API credentials).
4. In the dashboard's webhook settings, create or request a webhook signing secret for the UAT merchant account. Copy the secret exactly as supplied.
5. Subscribe the webhook to the `payment_link.processed` event.

Dashboard labels and access can vary by merchant account. If API credentials or webhook settings are not visible, ask your Pine Labs account manager/support to enable Payment Links API access and register the UAT webhook. Ask them specifically for the **webhook signing secret**; do not assume the OAuth Client Secret is also the webhook secret.

#### 2. Make the Cafe Manager server reachable

Pine Labs must be able to send an HTTPS request to your server. A URL such as `http://localhost:3000`, a private LAN IP (for example `192.168.x.x`), or a server accessible only over your cafe Wi-Fi cannot receive provider webhooks.

- Configure a public DNS name for the server, for example `cafe.example.com`.
- Put the server behind a valid HTTPS endpoint using your reverse proxy / hosting platform / TLS setup.
- Make sure requests to `https://cafe.example.com/webhooks/pinelabs` reach the Cafe Manager server on port 3000 (or the internal port used by your deployment).
- Set `CAFE_PUBLIC_URL` to the public HTTPS origin, with no route suffix: `https://cafe.example.com`.

Do not expose the manager console publicly without appropriate network restrictions and strong admin credentials. Only the webhook endpoint needs to be reachable by Pine Labs; keep the rest of the server protected according to your deployment setup.

#### 3. Configure server environment variables

Set these on the **server process / server host**, not in `client/`, browser JavaScript, the manager page, or a committed `.env` file. Use your hosting provider's environment-variable or secrets manager where available.

| Variable | What to enter |
| --- | --- |
| `PINELABS_CLIENT_ID` | Client ID from the Pine Labs UAT API credentials page |
| `PINELABS_CLIENT_SECRET` | Matching UAT Client Secret |
| `PINELABS_WEBHOOK_SECRET` | Dedicated webhook signing secret from Pine Labs webhook setup |
| `PINELABS_ENV` | `sandbox` for UAT; change to `production` only after production activation |
| `CAFE_PUBLIC_URL` | Public HTTPS origin, e.g. `https://cafe.example.com` |
| `PINELABS_BASE_URL` | Optional; set only if Pine Labs gives your merchant a different API base URL |

The webhook secret is Base64-decoded by the integration for signature verification. Store the exact value Pine Labs supplies; do not manually decode/re-encode it. It is a separate setting from `PINELABS_CLIENT_SECRET` unless Pine Labs explicitly confirms otherwise.

**Windows PowerShell (temporary for the current terminal session):**

```powershell
$env:PINELABS_CLIENT_ID = "YOUR_UAT_CLIENT_ID"
$env:PINELABS_CLIENT_SECRET = "YOUR_UAT_CLIENT_SECRET"
$env:PINELABS_WEBHOOK_SECRET = "YOUR_UAT_WEBHOOK_SIGNING_SECRET"
$env:PINELABS_ENV = "sandbox"
$env:CAFE_PUBLIC_URL = "https://cafe.example.com"
npm run server
```

**Linux/macOS shell (temporary for the current terminal session):**

```sh
export PINELABS_CLIENT_ID="YOUR_UAT_CLIENT_ID"
export PINELABS_CLIENT_SECRET="YOUR_UAT_CLIENT_SECRET"
export PINELABS_WEBHOOK_SECRET="YOUR_UAT_WEBHOOK_SIGNING_SECRET"
export PINELABS_ENV="sandbox"
export CAFE_PUBLIC_URL="https://cafe.example.com"
npm run server
```

These examples only set variables for that terminal session. For a permanent installation, add them to the service manager or hosting platform's secret configuration, then restart the Cafe Manager server so it reads the new values. Do not commit real values to Git.

#### 4. Register the webhook in Pine Labs

In Pine Labs Online, open the merchant account's **Webhook** settings (or ask Pine Labs support to configure it) and enter:

- **Webhook URL:** `https://YOUR_PUBLIC_HOST/webhooks/pinelabs`
- **Event:** `payment_link.processed`
- **Environment:** UAT / Sandbox while testing
- **Signing secret:** the UAT webhook signing secret configured as `PINELABS_WEBHOOK_SECRET`

Save the webhook and ask Pine Labs to confirm it is active for your merchant account. If Pine Labs provides a test-event or delivery-history screen, use it to confirm the endpoint is reachable and returns a successful response. The exact dashboard navigation may differ by account; Pine Labs support can register the URL and event if the option is not available to you.

#### 5. Test the full payment flow in UAT

Do this before accepting real customer payments:

1. Restart Cafe Manager after setting the UAT variables. Check the server startup/log output for configuration or authentication errors.
2. Open the customer checkout and start a **wallet top-up** using a small UAT amount. Confirm that it opens the Pine Labs hosted checkout page.
3. Complete the payment using a Pine Labs-supported UAT payment method.
4. In the Pine Labs dashboard, inspect webhook delivery history. Confirm that `payment_link.processed` was delivered to `/webhooks/pinelabs`.
5. Check the Cafe Manager server logs and user wallet. The wallet should receive the exact paid INR amount once, not once per webhook retry.
6. Place a **food order**, complete hosted checkout, and confirm the paid order/invoice appears in the staff queue.
7. If the dashboard allows replaying a webhook, replay the same event. Confirm there is no duplicate wallet credit or duplicate order fulfilment.
8. Test a cancelled/failed checkout. It must not credit the wallet or create a paid food order.
9. Where possible, test invalid signature, wrong amount, wrong currency and unknown payment reference. These must be rejected and must not fulfil the payment.

Keep a record of test references, event IDs and outcomes for support. Never include API credentials, signing secrets, card details or other payment credentials in logs or support screenshots.

#### 6. Switch to production

Only switch after Pine Labs has activated your merchant account for production and the UAT checklist above passes.

1. Obtain the **production** Client ID, Client Secret and production webhook signing secret from Pine Labs. Do not reuse UAT credentials.
2. Register the production webhook URL and subscribe to `payment_link.processed` for the production merchant account.
3. Update the server secrets with the production credentials and set `PINELABS_ENV=production`. Keep `CAFE_PUBLIC_URL` on the public HTTPS origin.
4. Restart the server and verify that the production webhook is active.
5. Make one controlled, low-value live payment and reconcile it in the Pine Labs merchant dashboard and your Cafe Manager records.
6. Confirm settlement, refunds, chargebacks and support procedures with Pine Labs before opening payments to customers.

**Important:** Automated code tests (including webhook signature tests) do not prove that your specific merchant account is activated, that Pine Labs has enabled Payment Links, or that a real webhook can reach your server. Merchant UAT and webhook delivery must be verified with your own Pine Labs account. Never share credentials in chat or commit them to this repository.
