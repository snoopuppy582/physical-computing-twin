"""Loopback bridge for the MSI environment dashboard."""

import argparse
import json
import re
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from sensors import read_temperatures
from lid_sensor import read_lid
from angle_gateway import AngleGateway, COMMAND_ID


ADDRESS = ('127.0.0.1', 47831)
PAGES_ORIGIN = 'https://snoopuppy582.github.io'
PANEL_URL = PAGES_ORIGIN + '/physical-computing-twin/twin-control.html'
LOCAL_ORIGIN = re.compile(r'http://(?:127\.0\.0\.1|localhost)(?::\d{1,5})?')


class TemperatureServer(ThreadingHTTPServer):
    allow_reuse_address = False

    def __init__(self):
        self.angle = AngleGateway()
        super().__init__(ADDRESS, TemperatureHandler)
        self.sample_lock = threading.Lock()
        self.last_read = float('-inf')
        self.sample = None

    def server_close(self):
        self.angle.close()
        super().server_close()

    def temperatures(self):
        # Read on demand. Multiple tabs share a sample and an idle panel costs no GPU queries.
        with self.sample_lock:
            if time.monotonic() - self.last_read >= 1.0:
                self.sample = read_temperatures()
                self.last_read = time.monotonic()
            return self.sample


class TemperatureHandler(BaseHTTPRequestHandler):
    def allowed_request(self, paths, *, origin_required=False):
        origin = self.headers.get('Origin')
        if self.headers.get('Host') != f'{ADDRESS[0]}:{ADDRESS[1]}':
            self.send_error(403)
            return False
        if origin:
            allowed = origin == PAGES_ORIGIN or LOCAL_ORIGIN.fullmatch(origin)
        else:
            allowed = not origin_required and self.headers.get('Sec-Fetch-Site') != 'cross-site'
        if not allowed:
            self.send_error(403)
            return False
        if self.path not in paths:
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
        if not self.allowed_request(('/temperatures', '/angle', '/angle/reference', '/lid'), origin_required=True):
            return
        method = 'POST' if self.path == '/angle/reference' else 'GET'
        if self.headers.get('Access-Control-Request-Method', method) != method:
            self.send_error(405)
            return
        self.response_headers(204)
        self.send_header('Access-Control-Allow-Methods', method)
        if method == 'POST':
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.end_headers()

    def do_GET(self):
        if not self.allowed_request(('/temperatures', '/angle', '/lid')):
            return
        if self.path == '/lid':
            data = read_lid()
        elif self.path == '/angle':
            data = self.server.angle.snapshot()
        else:
            data = self.server.temperatures()
        self.write_json(200, data)

    def do_POST(self):
        if not self.allowed_request(('/angle/reference',), origin_required=True):
            return
        if self.headers.get_content_type() != 'application/json':
            self.write_json(415, {'error': 'json-required'})
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 1 <= length <= 256:
                raise ValueError
            command = json.loads(self.rfile.read(length))
            if not isinstance(command, dict) or set(command) != {'action', 'id'}:
                raise ValueError
            action, token = command['action'], command['id']
            if action not in ('save', 'clear', 'resume') or not isinstance(token, str) or not COMMAND_ID.fullmatch(token):
                raise ValueError
        except (ValueError, UnicodeError):
            self.write_json(400, {'error': 'invalid-command'})
            return
        if self.server.angle.publish(action, token):
            self.write_json(202, {'id': token})
        else:
            self.write_json(503, {'error': 'board-unavailable'})

    def write_json(self, status, payload):
        data = json.dumps(payload, allow_nan=False).encode('utf-8')
        self.response_headers(status)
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
        print('MSI 작업 환경 연결 중. 이 창에서 Ctrl+C를 누르면 종료합니다.', flush=True)
        if args.open:
            webbrowser.open(PANEL_URL)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
