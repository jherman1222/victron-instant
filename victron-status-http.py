#!/usr/bin/env python3
"""Serve the Victron status file on the LAN address only."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST = "YOUR_PI_IP"
PORT = 8787
STATUS_PATH = Path("/home/jh/.local/share/victron-instant/status.json")


def public_status():
    raw = json.loads(STATUS_PATH.read_text())
    plates = raw.get("Dark Energy Plates") or {}
    orion = raw.get("Orion") or {}
    return {
        "Dark Energy Plates": {
            "voltage": plates.get("voltage"),
            "power": plates.get("power"),
            "yield_today": plates.get("yield_today"),
            "updated": plates.get("updated"),
        },
        "Orion": {
            "voltage": orion.get("voltage"),
            "updated": orion.get("updated"),
        },
    }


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


def main():
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.serve_forever()


if __name__ == "__main__":
    main()
