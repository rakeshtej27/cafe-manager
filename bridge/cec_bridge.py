#!/usr/bin/env python3
"""Cafe Manager HDMI-CEC LAN bridge. Python standard library only."""
from __future__ import annotations

import hmac
import json
import logging
import os
import re
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

HOST = os.environ.get("BRIDGE_LISTEN_HOST", "0.0.0.0")
PORT = int(os.environ.get("BRIDGE_PORT", "8080"))
TOKEN = os.environ.get("BRIDGE_TOKEN", "")
CEC_CLIENT = os.environ.get("CEC_CLIENT", "/usr/bin/cec-client")
ALLOWED_CLIENTS = {x.strip() for x in os.environ.get("ALLOWED_CLIENT_IPS", "127.0.0.1").split(",") if x.strip()}
CEC_LOCK = threading.Lock()
LOG = logging.getLogger("cafe-cec-bridge")
PATH_RE = re.compile(r"^/([1-9]|1[0-4])/v1/command$")

if len(TOKEN) < 32:
    raise SystemExit("BRIDGE_TOKEN must be a random secret with at least 32 characters")
if not ALLOWED_CLIENTS:
    raise SystemExit("ALLOWED_CLIENT_IPS must contain at least one Cafe Manager server IP")


def send_cec(command: str) -> tuple[int, str]:
    """Run exactly one validated libCEC command; never invoke a shell."""
    with CEC_LOCK:
        result = subprocess.run(
            [CEC_CLIENT, "-s", "-d", "1", "-c", command],
            capture_output=True,
            text=True,
            timeout=6,
            check=False,
        )
    tail = (result.stdout + "\n" + result.stderr).strip()[-1200:]
    return result.returncode, tail


class Handler(BaseHTTPRequestHandler):
    server_version = "CafeCECBridge/1.0"

    def log_message(self, fmt: str, *args: object) -> None:
        LOG.info("%s - %s", self.client_address[0], fmt % args)

    def send_json(self, status: int, payload: dict) -> None:
        data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        if self.client_address[0] not in ALLOWED_CLIENTS:
            self.send_json(403, {"error": "client IP is not allowed"})
            return
        if urlsplit(self.path).path == "/health":
            self.send_json(200, {"ok": True, "service": "cafe-cec-bridge"})
            return
        self.send_json(404, {"error": "not found"})

    def do_POST(self) -> None:
        if self.client_address[0] not in ALLOWED_CLIENTS:
            self.send_json(403, {"error": "client IP is not allowed"})
            return
        match = PATH_RE.fullmatch(urlsplit(self.path).path)
        if not match:
            self.send_json(404, {"error": "use /<CEC logical address>/v1/command"})
            return
        auth = self.headers.get("Authorization", "")
        supplied = auth[7:] if auth.startswith("Bearer ") else ""
        if not hmac.compare_digest(supplied.encode("utf-8"), TOKEN.encode("utf-8")):
            self.send_json(401, {"error": "invalid bridge key"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length < 1 or length > 2048:
            self.send_json(413, {"error": "request body must be 1–2048 bytes"})
            return
        try:
            body = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeDecodeError):
            self.send_json(400, {"error": "invalid JSON"})
            return
        command = body.get("command") if isinstance(body, dict) else None
        address = int(match.group(1))
        if command in ("power_on", "display_restore"):
            cec_command, effect = f"on {address}", "console_wake_requested"
        elif command in ("power_off", "display_cut"):
            cec_command, effect = f"standby {address}", "console_standby_requested"
        elif command in ("home", "launch"):
            self.send_json(501, {"error": "this CEC bridge does not provide menu or game launch control"})
            return
        else:
            self.send_json(400, {"error": "unsupported command"})
            return
        try:
            code, diagnostic = send_cec(cec_command)
        except FileNotFoundError:
            self.send_json(503, {"error": "cec-client was not found; install cec-utils"})
            return
        except subprocess.TimeoutExpired:
            self.send_json(504, {"error": "CEC command timed out"})
            return
        except OSError as exc:
            LOG.error("CEC execution failed: %s", exc)
            self.send_json(503, {"error": "CEC adapter could not be opened"})
            return
        if code != 0:
            LOG.warning("CEC command returned %s: %s", code, diagnostic)
            self.send_json(502, {"error": "CEC command was not accepted by libCEC"})
            return
        # A successful libCEC process exit confirms a transmission attempt, not a
        # console state change. CEC devices may ignore commands based on settings.
        self.send_json(200, {"ok": True, "sent": True, "confirmed": False,
                             "logicalAddress": address, "effect": effect,
                             "videoPathGated": False})


def main() -> None:
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(message)s")
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    LOG.info("CEC bridge listening on %s:%s; allowed manager IPs: %s", HOST, PORT, ",".join(sorted(ALLOWED_CLIENTS)))
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

