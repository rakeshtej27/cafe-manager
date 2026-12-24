# Cafe Manager HDMI-CEC bridge

A small Raspberry Pi service that lets Cafe Manager send HDMI-CEC power commands over the cafe LAN. It uses Raspberry Pi's native HDMI-CEC interface and Python's standard library; no Python packages are installed.

It does not sit in the console's video path. Plug the Pi into another HDMI input on the same display and leave the console-to-display cable direct. Standard CEC can request console wake/standby, but it cannot gate HDMI video, send gameplay input, navigate the PS5/Xbox menus reliably, or launch titles. The API maps Cafe Manager's `display_cut`/`display_restore` to console standby/wake and reports `videoPathGated:false`.

## API

The Cafe Manager bridge URL includes the console's logical CEC address, for example `http://192.168.1.50:8080/8`. The app appends `/v1/command` and sends an authenticated JSON POST. Supported operations:

| App command | CEC action | Result |
|---|---|---|
| `power_on` / `display_restore` | `on <logical-address>` | Requests console wake |
| `power_off` / `display_cut` | `standby <logical-address>` | Requests console standby; this is not video-path gating |
| `home` / `launch` | — | HTTP 501; not provided by CEC |

A 200 response means libCEC attempted to transmit. It does not confirm the console changed state.

## Run

1. Install Raspberry Pi OS Lite on a Raspberry Pi with built-in HDMI CEC. Use Ethernet where possible.
2. Connect Pi HDMI to a spare port on the same display as the console. Keep the console connected directly to the display for 4K120/VRR.
3. Install `cec-utils`, confirm the CEC device, and scan the bus as described in `SETUP.md`.
4. Install this folder at `/opt/cafe-cec-bridge`, create the restricted service account, set `/etc/cafe-cec-bridge.env` with a long random `BRIDGE_TOKEN` and Cafe Manager server IP in `ALLOWED_CLIENT_IPS`, then enable the systemd unit.
5. In Cafe Manager Console desk, enter the bridge base URL with the console's logical address in its path (e.g. `http://192.168.1.50:8080/8`) and the same secret.

See `SETUP.md` for exact commands and console settings.

