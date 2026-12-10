from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
from urllib.parse import urlsplit


class MediaHandler(SimpleHTTPRequestHandler):
    mp4_entry = '/media/header-channel.mp4'
    mp4_media = '/media/protected.mp4'
    hls_entry = '/media/header-hls.m3u8'
    hls_master = '/media/hls/master.m3u8'
    hls_prefix = '/media/hls/'

    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        '.m3u8': 'application/vnd.apple.mpegurl',
        '.ts': 'video/mp2t',
    }

    def protected_path(self, path):
        if path in (self.mp4_entry, self.mp4_media, self.hls_entry):
            return True
        return path.startswith(self.hls_prefix)

    def has_playback_headers(self):
        expected_referer = f'http://127.0.0.1:{self.server.server_port}/header-referer'
        return (self.headers.get('User-Agent') == 'IntegrationAgent' and
                self.headers.get('Referer') == expected_referer)

    def send_head(self):
        path = urlsplit(self.path).path
        if self.protected_path(path):
            if not self.has_playback_headers():
                self.send_error(403)
                return None
            target = {
                self.mp4_entry: self.mp4_media,
                self.hls_entry: self.hls_master,
            }.get(path)
            if target:
                self.send_response(302)
                self.send_header('Location', target)
                self.send_header('Content-Length', '0')
                self.end_headers()
                return None
        return super().send_head()

    def translate_path(self, path):
        if urlsplit(path).path == self.mp4_media:
            return str(Path(self.directory) / 'media' / 'sample.mp4')
        return super().translate_path(path)


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])),
                             partial(MediaHandler, directory=sys.argv[2])) as server:
        server.serve_forever()
