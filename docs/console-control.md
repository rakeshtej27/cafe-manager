# Console stations and control bridges

Cafe Manager now keeps console stations separate from PC hosts and bills console sessions against the same customer balance and time-bank accounts. Station configuration is admin-only. Bridge commands are available to signed-in staff and are recorded in the audit log.

## Add a station

Open **Console desk → Add station** and enter a name, platform, location, and hourly rate. For remote commands, set a private LAN IPv4 bridge address and a unique bridge secret. The bridge address is limited to RFC1918 private IPv4 ranges. Keep the bridge reachable only on the cafe LAN; do not expose it to the public internet.

A station can be registered without a bridge. Session start/end and billing still work; command buttons stay unavailable until a bridge is configured.

## Bridge HTTP contract

The bridge must accept a JSON POST at `{bridge_url}/v1/command` with an `Authorization: Bearer <bridge secret>` header:

```json
{ "command": "power_on" }
```

Supported command values are `power_on`, `power_off`, `display_cut`, `display_restore`, `home`, and `launch`. A launch may include a console-specific title identifier:

```json
{ "command": "launch", "titleId": "provider-specific-id" }
```

Return a 2xx JSON body such as `{"ok":true,"state":"accepted"}` on success. Return a non-2xx status with a short JSON `error` for unsupported commands, pairing/authentication failures, or an unavailable console. The manager applies a 3.5 second timeout and rejects redirects.

The bridge chooses the actual console adapter. HDMI CEC is suitable for supported power/display actions only. Home/menu navigation, title launching, and gameplay input require a separate console network or controller adapter and may not be supported on every model or firmware. Do not acknowledge a command until the adapter has accepted it.

## Billing behavior

Paid sessions use the station rate and the customer’s existing group discount, balance, and prepaid time. Sessions stop and settle when staff ends them or the customer runs out of funds. On an out-of-funds end, the server requests `display_cut` from the configured bridge; it does not force the console to power off. Free/staff sessions are available from the session dialog. Restarting the server settles any console sessions that were left open.

## What this change does not include

This PR includes a Raspberry Pi bridge service in `bridge/` using the Pi's native HDMI-CEC port. Its setup guide is `bridge/SETUP.md`. This service requests console wake/standby; it maps `display_cut` to console standby and `display_restore` to console wake, and returns `videoPathGated:false`. It does not physically gate the video signal, implement gameplay controls, or launch games. Home/launch return HTTP 501. The bridge does not include Xbox SmartGlass or PS Remote Play adapters. HDMI CEC cannot send gameplay buttons.
