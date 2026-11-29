"""Read-only loopback endpoint for the cooling stand's GitHub Pages dashboard."""

import argparse
import json
import re
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from sensors import read_temperatures


ADDRESS = ('127.0.0.1', 47831)
PAGES_ORIGIN = 'https://snoopuppy582.github.io'
PANEL_URL = PAGES_ORIGIN + '/physical-computing-twin/twin-control.html'
LOCAL_ORIGIN = re.compile(r'http://(?:127\.0\.0\.1|localhost)(?::\d{1,5})?')


class TemperatureServer(ThreadingHTTPServer):
    allow_reuse_address = False

    def __init__(self):
        super().__init__(ADDRESS, TemperatureHandler)
        self.sample_lock = threading.Lock()
        self.last_read = float('-inf')
        self.sample = None

    def temperatures(self):
        # Read on demand. Multiple tabs share a sample and an idle panel costs no GPU queries.
        with self.sample_lock:
            if time.monotonic() - self.last_read >= 1.0:
                self.sample = read_temperatures()
                self.last_read = time.monotonic()
            return self.sample


class TemperatureHandler(BaseHTTPRequestHandler):
    def allowed_request(self):
        origin = self.headers.get('Origin')
        if self.headers.get('Host') != f'{ADDRESS[0]}:{ADDRESS[1]}':
            self.send_error(403)
            return False
        if origin:
            allowed = origin == PAGES_ORIGIN or LOCAL_ORIGIN.fullmatch(origin)
        else:
            allowed = self.headers.get('Sec-Fetch-Site') != 'cross-site'
        if not allowed:
            self.send_error(403)
            return False
        if self.path != '/temperatures':
            self.send_error(404)
            return False
        return True

    def response_headers(self, status):
        self.send_response(status)
        origin = self.headers.get('Origin')
        if origin:
            self.send_header('Access-Control-Allow-Origin', origin)
        self.send_header('Vary', 'Origin')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')

    def do_OPTIONS(self):
        if self.allowed_request():
            self.response_headers(204)
            self.send_header('Access-Control-Allow-Methods', 'GET')
            self.end_headers()

    def do_GET(self):
        if not self.allowed_request():
            return
        data = json.dumps(self.server.temperatures(), allow_nan=False).encode('utf-8')
        self.response_headers(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass  # The browser closed a polling tab.

    def log_message(self, *_args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--open', action='store_true', help='Open the published dashboard')
    args = parser.parse_args()
    try:
        server = TemperatureServer()
    except OSError as error:
        if getattr(error, 'winerror', None) == 10048 and args.open:
            # Reopening the launcher should take the user back to the current dashboard.
            from urllib.request import urlopen
            try:
                with urlopen(f'http://{ADDRESS[0]}:{ADDRESS[1]}/temperatures', timeout=5) as response:
                    if not {'cpuC', 'gpuC', 'cpuAt', 'gpuAt'} <= json.load(response).keys():
                        raise ValueError('Unexpected service')
            except (OSError, ValueError, AttributeError):
                raise SystemExit('온도 수집기 포트를 다른 프로그램이 사용하고 있습니다.') from error
            webbrowser.open(PANEL_URL)
            return
        raise
    with server:
        print('MSI 온도 수집 중. 이 창에서 Ctrl+C를 누르면 종료합니다.', flush=True)
        if args.open:
            webbrowser.open(PANEL_URL)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
