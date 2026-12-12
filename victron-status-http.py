#!/usr/bin/env python3
"""Serve Victron status JSON on port 8787.

The socket listens on every interface, so the van LAN and Tailscale can
both open it. The phone widget uses the Pi's Tailscale address. This
file does not contain that address.
"""
import json
import socket
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = 8787
STATUS_PATH = Path("/home/jh/.local/share/victron-instant/status.json")
PUBLISHED_TYPES = {"solar", "dc-dc", "battery-monitor"}
PUBLISHED_FIELDS = (
    "voltage",
    "current",
    "power",
    "yield_today",
    "state_of_charge",
    "voltage_high_24h",
    "voltage_low_24h",
    "power_high_24h",
    "samples",
    "updated",
)


def public_status():
    raw = json.loads(STATUS_PATH.read_text())
    if not isinstance(raw, dict):
        raise TypeError("status is not an object")
    published = {}
    for name, body in raw.items():
        if not isinstance(body, dict) or body.get("type") not in PUBLISHED_TYPES:
            continue
        item = {"type": body["type"]}
        for field in PUBLISHED_FIELDS:
            if field in body:
                item[field] = body[field]
        published[name] = item
    return published


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path not in ("/", "/status.json"):
            self.send_error(404)
            return
        try:
            body = json.dumps(public_status()).encode()
        except (OSError, json.JSONDecodeError, TypeError):
            self.send_error(503)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        return


class StatusServer(ThreadingHTTPServer):
    allow_reuse_address = True

    def __init__(self, server_address, handler):
        if server_address and server_address[0] == "::":
            self.address_family = socket.AF_INET6
        super().__init__(server_address, handler)

    def server_bind(self):
        if self.address_family == socket.AF_INET6:
            self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        super().server_bind()


def main():
    try:
        server = StatusServer(("::", PORT), Handler)
    except OSError:
        server = StatusServer(("0.0.0.0", PORT), Handler)
    server.serve_forever()


if __name__ == "__main__":
    main()
