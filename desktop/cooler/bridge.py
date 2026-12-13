"""Loopback bridge for the MSI environment dashboard."""

import argparse
import errno
import json
import re
import shutil
import threading
import time
import webbrowser
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from sensors import read_temperatures, read_cpu_sample
from lid_sensor import read_lid
from angle_gateway import AngleGateway, COMMAND_ID


ADDRESS = ('127.0.0.1', 47831)
PAGES_ORIGIN = 'https://snoopuppy582.github.io'
PANEL_PATH = '/cooler.html?desktop=1'
WEB_ROOT = Path(__file__).resolve().parents[2]
LOCAL_ORIGIN = re.compile(r'http://(?:127\.0\.0\.1|localhost)(?::\d{1,5})?')

# Only public dashboard dependencies, never the desktop, firmware or evidence trees.
PUBLIC_FILE = re.compile(
    r'/(?:cooler\.html|twin-control\.html|flight-(?:mqtt|core)\.mjs|'
    r'(?:desk|workspace|cooler)(?:-[a-z0-9-]+)?\.(?:css|m?js)|'
    r'vendor/(?:mqtt\.min\.js|qrcode\.js|spark/spark\.module\.js|'
    r'three/(?:[\w-]+/)*\w+(?:\.\w+)*\.js|pose/(?:vision_bundle\.mjs|pose_landmarker_lite\.task|'
    r'wasm/vision_wasm_(?:nosimd_)?internal\.(?:js|wasm)))|'
    r'assets/(?:desk/(?:room-no-chair\.spz|chair\.spz|scene\.json|registration/desk-anchors\.json)|'
    r'audio/stream\.ogg|human/human\.glb|ergonomics/osha-[a-z-]+\.(?:jpg|gif)))', re.ASCII)
FILE_TYPES = {
    '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm',
    '.json': 'application/json', '.ogg': 'audio/ogg', '.glb': 'model/gltf-binary',
    '.jpg': 'image/jpeg', '.gif': 'image/gif',
}


class PanelHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        host, port = self.server.server_address
        path = self.path.partition('?')[0]
        navigation = (path == '/cooler.html' and self.headers.get('Sec-Fetch-Mode') == 'navigate'
                      and self.headers.get('Sec-Fetch-Dest') == 'document')
        if (self.headers.get('Host') != f'{host}:{port}' or
                (not navigation and (self.headers.get('Origin') not in (None, f'http://{host}:{port}') or
                                     self.headers.get('Sec-Fetch-Site') == 'cross-site'))):
            self.send_error(403)
            return
        if not PUBLIC_FILE.fullmatch(path):
            self.send_error(404)
            return
        file = WEB_ROOT / path[1:]
        try:
            if file.resolve(strict=True) != file or not file.is_file():
                self.send_error(404)
                return
            source = file.open('rb')
        except (OSError, RuntimeError):
            self.send_error(404)
            return
        with source:
            self.send_response(200)
            self.send_header('Content-Type', FILE_TYPES.get(file.suffix, 'application/octet-stream'))
            self.send_header('Content-Length', str(file.stat().st_size))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Content-Security-Policy', "frame-ancestors 'none'")
            self.end_headers()
            try:
                shutil.copyfileobj(source, self.wfile)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    def log_message(self, *_args):
        pass


class TemperatureServer(ThreadingHTTPServer):
    allow_reuse_address = False

    def __init__(self):
        self.angle = AngleGateway()
        super().__init__(ADDRESS, TemperatureHandler)
        self.sample_lock = threading.Lock()
        self.last_read = float('-inf')
        self.last_cpu_read = float('-inf')
        self.sample = None

    def server_close(self):
        self.angle.close()
        super().server_close()

    def temperatures(self):
        # Read on demand. Multiple tabs share a sample and an idle panel costs no GPU queries.
        with self.sample_lock:
            now = time.monotonic()
            if now - self.last_read >= 1.0:
                self.sample = read_temperatures()
                self.last_read = self.last_cpu_read = time.monotonic()
            elif now - self.last_cpu_read >= 0.20:
                # Keep source timestamps. A quicker refresh does not create new measurements.
                self.sample = {**self.sample, **read_cpu_sample()}
                self.last_cpu_read = time.monotonic()
            return self.sample


class TemperatureHandler(PanelHandler):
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
        self.send_header('X-Desk-Panel', PANEL_PATH)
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
        paths = ('/temperatures', '/angle', '/lid')
        if self.path not in paths:
            return super().do_GET()
        if not self.allowed_request(paths):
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


def running_bridge_has_panel():
    connection = HTTPConnection(*ADDRESS, timeout=5)
    try:
        connection.request('GET', '/temperatures')
        response = connection.getresponse()
        if response.status != 200 or not {'cpuC', 'gpuC', 'cpuAt', 'gpuAt'} <= json.load(response).keys():
            raise ValueError('Unexpected service')
        return response.getheader('X-Desk-Panel') == PANEL_PATH
    except (OSError, HTTPException, ValueError, AttributeError) as error:
        raise SystemExit('온도 수집기 포트를 다른 프로그램이 사용하고 있습니다.') from error
    finally:
        connection.close()


def open_panel(address):
    url = f'http://{address[0]}:{address[1]}{PANEL_PATH}'
    print(url, flush=True)
    webbrowser.open(url)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--open', action='store_true', help='Open the local dashboard')
    args = parser.parse_args()
    try:
        server = TemperatureServer()
    except OSError as error:
        if not args.open or (error.errno != errno.EADDRINUSE and getattr(error, 'winerror', None) != 10048):
            raise
        if running_bridge_has_panel():
            open_panel(ADDRESS)
            return
        # A legacy bridge still owns the sensor port. Keep this local page alive separately.
        server = ThreadingHTTPServer((ADDRESS[0], 0), PanelHandler)
    with server:
        print('MSI 작업 환경 연결 중. 이 창에서 Ctrl+C를 누르면 종료합니다.', flush=True)
        if args.open:
            open_panel(server.server_address)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
