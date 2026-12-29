"""Serves the page on this computer for bench work: http://localhost:8000/

Stands in for worker.js where it matters for the firmware update: GET /api/firmware/<tag>/<file> passes a file of our releases
through. There is no sign-in here, so it listens on this computer only. Saving to the repository does not work locally.
"""
import functools
import http.server
import pathlib
import re
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
FILES = {"esc_programmer.bin", "ota_data_initial.bin", "partition-table.bin", "bootloader.bin"}
SETTINGS = (ROOT / "settings.js").read_text(encoding="utf-8")
OWNER, NAME = (re.search(rf'{key}: "([\w.-]+)"', SETTINGS).group(1) for key in ("owner", "name"))


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if not self.path.startswith("/api/"):
            return super().do_GET()
        match = re.fullmatch(r"/api/firmware/(v\d+\.\d+\.\d+)/([\w.-]+)", self.path)
        if not match or match.group(2) not in FILES:
            return self.send_error(404)
        try:
            url = f"https://github.com/{OWNER}/{NAME}/releases/download/{match.group(1)}/{match.group(2)}"
            with urllib.request.urlopen(url, timeout=30) as response:
                data = response.read()
        except OSError:
            return self.send_error(502)
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 8000), functools.partial(Handler, directory=str(ROOT)))
    print("http://localhost:8000/", flush=True)
    server.serve_forever()
