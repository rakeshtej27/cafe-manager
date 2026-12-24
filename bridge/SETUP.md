# Cafe Manager CEC bridge — parts and setup

This guide installs the small LAN bridge that the Console desk calls. It controls supported power behavior through HDMI-CEC. It does not intercept the console's video cable, so the console-to-display connection stays direct for 4K120/VRR.

## What this bridge can and cannot do

| Cafe Manager action | Bridge behavior |
|---|---|
| Power on / Restore display | Sends CEC `on <logical address>` to request console wake |
| Power off / Cut display | Sends CEC `standby <logical address>` to request console standby |
| Home / Launch | Not supported by HDMI-CEC; bridge returns HTTP 501 |
| Gameplay input | Not supported |
| Signal black-out without putting the console in standby | Not supported; that requires a separate HDMI HPD/video-gating design |

A successful API reply confirms that libCEC attempted to transmit. It does not prove the console changed state. Console settings, model, firmware, rest/standby mode, and the TV's CEC implementation affect the outcome.

## Parts

For one TV with one or more consoles:

- Raspberry Pi 4 or 5 with Raspberry Pi OS Lite (64-bit) and a microSD card (16 GB or larger).
- Official or reputable USB-C power supply for the Pi.
- Ethernet cable and a DHCP reservation for the Pi (recommended). Wi-Fi can work, but Ethernet is preferable for a fixed cafe controller.
- Short HDMI cable from the Pi to a spare HDMI input on the same TV/display that the consoles use.
- Existing certified Ultra High Speed HDMI cable from each PS5/Xbox directly to the TV. Do not route the gaming video through the Pi.

Raspberry Pi has HDMI-CEC hardware built in, so this setup does not need a Pulse-Eight USB-CEC adapter or a custom HDMI board. If the TV does not have a spare HDMI input, this exact setup is not suitable; do not insert an unvalidated adapter into the 4K120 video path as a substitute.

## 1. Connect the CEC bus

1. Leave each console connected directly to the TV on its current 4K120/VRR input.
2. Connect the Pi to another HDMI input on that same display and power it over Ethernet/Wi-Fi.
3. Enable HDMI-CEC on the TV. Manufacturer names include Anynet+, BRAVIA Sync, Simplink, and HDMI Device Link.
4. Connect the Pi and Cafe Manager server to the same LAN. Reserve a fixed Pi address, for example `192.168.1.50`, in the router.

The TV must expose a shared CEC bus across its HDMI ports. Some displays isolate ports or behave differently with an AVR/soundbar in the chain. The scan in the next step proves whether your exact layout shares CEC.

## 2. Install and identify devices

On the Pi:

```sh
sudo apt update
sudo apt install -y python3 cec-utils
cec-client -l
```

You should see the Pi's HDMI CEC adapter. With the TV and console connected and powered or in rest/standby mode, scan the bus:

```sh
echo 'scan' | cec-client -s -d 1
```

Record each console's **logical address** (a decimal number from the `device #` field, commonly `4`, `8`, or `11`). Do not use its physical address such as `2.0.0.0`. If the scan only lists the TV and Pi, the TV is not exposing the console on the same CEC bus; stop here and troubleshoot the display/AVR wiring before installing the service.

Test the target manually before adding the web bridge (replace `8` with the console's logical address):

```sh
echo 'on 8' | cec-client -s -d 1
echo 'standby 8' | cec-client -s -d 1
```

Confirm that the console wakes and enters standby. Restore it with `on 8`. If CEC sends but the console does not react, check the console settings below. Do not assume a transmitted CEC frame means the console accepted it.

## 3. Enable console CEC

**PS5:** open **Settings → System → HDMI → Enable HDMI Device Link**. For wake from rest mode, leave the console in Rest Mode rather than fully powering it off. Sony's setting is documented under [PS5 HDMI Device Link](https://www.playstation.com/en-gb/legal/ecodesign/).

**Xbox Series X|S:** open **Settings → General → TV & display options → Device control → HDMI-CEC**. Enable HDMI-CEC and **Other devices can turn console off** for standby requests. Available options can vary by system update and TV. Microsoft confirms that Xbox Series X|S exchange CEC commands with compatible connected devices in its [October update notes](https://news.xbox.com/en-us/2022/10/19/xbox-october-update-rolls-out-today/).

Use the console's own power button/controller for the first wake if needed, enable CEC, and run the manual commands again. A console fully off may not wake from CEC; behavior is more reliable from Rest/standby when supported.

## 4. Install the service

Copy `cec_bridge.py` and `cafe-cec-bridge.service` from this folder onto the Pi. Then run:

```sh
sudo install -d -o root -g root -m 0755 /opt/cafe-cec-bridge
sudo install -o root -g root -m 0644 cec_bridge.py /opt/cafe-cec-bridge/cec_bridge.py
sudo useradd --system --no-create-home --shell /usr/sbin/nologin --groups video cafe-bridge
```

If `useradd` says the account already exists, keep the existing account. Check the actual CEC device group:

```sh
ls -l /dev/cec*
```

The service uses the `video` group. If your `/dev/cec*` device belongs to a different group, add that group as a `SupplementaryGroups=` entry in the service and restart it.

Create a bridge secret on the Pi (keep it private):

```sh
python3 -c 'import secrets; print(secrets.token_hex(32))'
```

Create `/etc/cafe-cec-bridge.env` with the generated value and the **Cafe Manager server's LAN IP**, not the Pi's address:

```sh
sudo nano /etc/cafe-cec-bridge.env
```

Use this content, replacing both example values:

```ini
BRIDGE_LISTEN_HOST=0.0.0.0
BRIDGE_PORT=8080
BRIDGE_TOKEN=PASTE_THE_64_CHARACTER_SECRET_HERE
ALLOWED_CLIENT_IPS=192.168.1.10
CEC_CLIENT=/usr/bin/cec-client
LOG_LEVEL=INFO
```

For two allowed app servers, separate IPs with commas. Make the file readable only by root:

```sh
sudo chown root:root /etc/cafe-cec-bridge.env
sudo chmod 600 /etc/cafe-cec-bridge.env
sudo install -o root -g root -m 0644 cafe-cec-bridge.service /etc/systemd/system/cafe-cec-bridge.service
sudo systemctl daemon-reload
sudo systemctl enable --now cafe-cec-bridge
sudo systemctl status cafe-cec-bridge --no-pager
```

Check the logs if it fails:

```sh
sudo journalctl -u cafe-cec-bridge -n 100 --no-pager
```

The service only accepts requests from `ALLOWED_CLIENT_IPS`, requires the bearer secret, only allows logical addresses 1–14, and never invokes a shell. Keep port 8080 on the cafe LAN; do not port-forward it to the internet. If you use VLANs, allow TCP from the Cafe Manager server IP to the Pi on port 8080 and block other clients.

## 5. Verify the API from the Cafe Manager server

From the server PC, check health (replace the Pi address):

```sh
curl http://192.168.1.50:8080/health
```

Expected: `{"ok":true,"service":"cafe-cec-bridge"}`.

Test the console command using the same secret configured on the Pi (replace address `8` and secret):

```sh
curl -X POST http://192.168.1.50:8080/8/v1/command -H "Authorization: Bearer PASTE_SECRET" -H "Content-Type: application/json" -d "{\"command\":\"power_on\"}"
```

A successful response includes `"sent":true` and `"confirmed":false`. The latter is deliberate: CEC frame transmission is not a verified console state change.

## 6. Add it in Cafe Manager

1. Sign in as an admin and open **Console desk → Add station**.
2. Enter a station name, platform, location, and hourly rate.
3. Set **Control bridge address** to the Pi IP, port, and console logical address, for example `http://192.168.1.50:8080/8`.
4. Enter the same bridge token in **Bridge key** and save.
5. Verify the station card says **Bridge configured**. Try **Power**; use **Display** to request standby and **Restore** to request wake.
6. Start a free session and confirm the timer advances. Then end it and verify the customer/session ledger if you tested a paid session.

One Pi can serve several consoles on the same TV CEC bus. Add each console in Cafe Manager with the same Pi IP and a different URL suffix, such as `/4` and `/8`. A different TV needs its own CEC bridge unless the installation has a tested shared CEC topology.

## Troubleshooting

- **No adapter from `cec-client -l`:** verify Pi HDMI is connected, reboot with HDMI attached, and check `dmesg | grep -i cec` plus `/dev/cec*` permissions.
- **TV visible, console absent in scan:** enable CEC on the TV and console; try a different TV port; bypass an AVR/switch during diagnosis. Some TVs do not bridge CEC between ports.
- **HTTP 403:** confirm the address Cafe Manager uses is listed in `ALLOWED_CLIENT_IPS`; the bridge sees the server's source IP.
- **HTTP 401:** the secret in Cafe Manager must exactly match `BRIDGE_TOKEN` on the Pi. Restart the service after changing the environment file.
- **HTTP 503 / adapter could not open:** inspect `ls -l /dev/cec*` and add the owning group to the service.
- **HTTP 200 but no console action:** CEC transmission was attempted, not confirmed. Check the logical address, console CEC options, rest mode, TV port behavior, and `cec-client` scan output.
- **Home or Launch returns HTTP 501:** expected; those actions need a separate console-specific control adapter. HDMI-CEC is not a gamepad protocol.
- **Console powers off but screen isn't just blanked:** expected; `display_cut` is mapped to console standby. True signal gating needs a separate HDMI HPD circuit and HDMI 2.1 validation.

## Acceptance checklist

- [ ] Console video cable remains direct to the TV and still negotiates 4K120 with VRR.
- [ ] Pi and Cafe Manager server use reserved LAN IPs.
- [ ] TV CEC scan lists the intended console logical address.
- [ ] Manual `on` and `standby` commands work with console CEC enabled.
- [ ] Bridge service runs as `cafe-bridge` and is reachable only from allowed app server IPs.
- [ ] App bridge key matches Pi environment key and is not shared in screenshots/logs.
- [ ] Cafe Manager action returns a clear error if the bridge is down or the command is unsupported.
- [ ] Paid session test uses a test customer and verifies balance/history after ending.

For reference, Raspberry Pi's native CEC and libCEC setup are documented by [Pulse-Eight](https://support.pulse-eight.com/support/solutions/articles/30000053003-cec-adapter-using-libcec-with-a-raspberry-pi), while the [Linux CEC documentation](https://www.kernel.org/doc/html/next/admin-guide/media/cec.html) lists Raspberry Pi support in the mainline stack.

