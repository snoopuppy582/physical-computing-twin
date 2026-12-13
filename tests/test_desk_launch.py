import errno
from http.client import HTTPConnection
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop' / 'cooler'))
import bridge


class DeskLaunchTests(unittest.TestCase):
    def setUp(self):
        with patch.object(bridge, 'ADDRESS', ('127.0.0.1', 0)), patch.object(bridge, 'AngleGateway'):
            self.server = bridge.TemperatureServer()
        self.addCleanup(self.server.server_close)
        threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True).start()
        self.addCleanup(self.server.shutdown)
        address = patch.object(bridge, 'ADDRESS', self.server.server_address)
        address.start()
        self.addCleanup(address.stop)

    def get(self, path, headers=None):
        client = HTTPConnection(*self.server.server_address, timeout=3)
        try:
            client.request('GET', path, headers=headers or {})
            response = client.getresponse()
            response.read()
            return response.status, response.headers.get_content_type()
        finally:
            client.close()

    def test_serves_dashboard_and_modules(self):
        self.assertEqual(self.get(bridge.PANEL_PATH), (200, 'text/html'))
        self.assertEqual(self.get('/desk-app.css'), (200, 'text/css'))
        for path in ('/desk-app.mjs?v=2', '/workspace-viewer.mjs', '/vendor/three/three.module.js'):
            self.assertEqual(self.get(path), (200, 'text/javascript'))
        with patch.object(bridge.webbrowser, 'open') as browser, patch('builtins.print'):
            bridge.open_panel(self.server.server_address)
            browser.assert_called_once_with(f'http://127.0.0.1:{self.server.server_port}/cooler.html?desktop=1')

    def test_private_paths_and_cross_site_requests(self):
        for path in ('/', '/desktop/cooler/bridge.py', '/.git/config', '/vendor/', '/assets/desk/',
                     '/assets/desk/../../desktop/cooler/bridge.py', '/vendor/%2e%2e/desk-app.mjs',
                     '/vendor/..\\desk-app.mjs', '/desk-app.mjs:stream', '/esp32/secrets.h'):
            with self.subTest(path=path):
                self.assertEqual(self.get(path)[0], 404)
        self.assertEqual(self.get(bridge.PANEL_PATH, {'Host': 'example.com'})[0], 403)
        cross = {'Sec-Fetch-Site': 'cross-site', 'Origin': 'https://example.com'}
        self.assertEqual(self.get(bridge.PANEL_PATH, cross)[0], 403)
        cross.update({'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document'})
        self.assertEqual(self.get(bridge.PANEL_PATH, cross)[0], 200)
        self.assertEqual(self.get('/desk-app.mjs', cross)[0], 403)
        self.assertEqual(self.get('/temperatures', cross)[0], 403)

    def test_new_cpu_row_keeps_gpu_timestamp_and_old_responses(self):
        old = dict(cpuC=70, cpuAt=101, gpuC=62, gpuAt=102)
        with patch.object(bridge, 'read_temperatures', return_value=old) as both, \
             patch.object(bridge, 'read_cpu_sample', return_value=dict(cpuC=76, cpuAt=110)) as cpu:
            first = self.server.temperatures()
            self.server.last_cpu_read -= 0.25
            self.assertEqual(self.server.temperatures(), dict(cpuC=76, cpuAt=110, gpuC=62, gpuAt=102))
            self.assertEqual(first['cpuC'], 70)
            self.server.temperatures()
            cpu.assert_called_once()
            both.assert_called_once()

    def test_reopen_local_panel_or_serve_alongside_legacy_bridge(self):
        sample = dict.fromkeys(['cpuC', 'gpuC', 'cpuAt', 'gpuAt'])
        with patch.object(bridge, 'read_temperatures', return_value=sample):
            self.assertTrue(bridge.running_bridge_has_panel())
        with patch.object(sys, 'argv', ['bridge.py', '--open']), patch('builtins.print'), \
             patch.object(bridge, 'TemperatureServer', side_effect=OSError(errno.EADDRINUSE, 'busy')), \
             patch.object(bridge, 'running_bridge_has_panel', side_effect=[True, False]), \
             patch.object(bridge, 'open_panel') as opened, \
             patch.object(bridge.ThreadingHTTPServer, 'serve_forever') as serve:
            bridge.main()
            opened.assert_called_once_with(self.server.server_address)
            serve.assert_not_called()
            bridge.main()
            fallback = opened.call_args.args[0]
            self.assertEqual(fallback[0], '127.0.0.1')
            self.assertNotEqual(fallback[1], self.server.server_port)
            serve.assert_called_once()


if __name__ == '__main__':
    unittest.main()
