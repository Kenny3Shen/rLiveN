import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class PlaylistProbe(BaseHTTPRequestHandler):
    def do_GET(self):
        origin = f"http://127.0.0.1:{self.server.server_port}"
        if self.path == f"{origin}/list.m3u":
            name = "ProxyChannel"
        elif self.path == "/list.m3u":
            name = "DirectChannel"
        else:
            self.send_error(404)
            return
        body = f"#EXTM3U\n#EXTINF:-1,{name}\n{origin}/stream.m3u8\n".encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/vnd.apple.mpegurl")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format, *args):
        pass


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), PlaylistProbe) as server:
        Path(sys.argv[1]).write_text(str(server.server_port), encoding="ascii")
        server.serve_forever()
