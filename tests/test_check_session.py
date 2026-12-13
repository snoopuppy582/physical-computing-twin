"""No broker, serial port or real HTTP bridge required."""

from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop' / 'cooler'))
import check_session as check


NOW = 1_800_000_000_000


def sample(seq=1, **changes):
    data = dict(state='connected', device='imu', seq=seq, at=NOW - 500 + seq * 100,
                angleDeg=16, referenceDeg=16, ledOwner='environment', ledGreen=True)
    return dict(data, **changes)


class SessionTests(unittest.TestCase):
    def setUp(self):
        self.session = check.AngleCheck()

    def test_stream_reference_and_motion(self):
        first = self.session.observe(sample(), NOW)
        self.assertIn('기준 16.0°', first)
        self.assertIn('보드 보고 LED 초록', first)
        self.assertFalse(self.session.live)
        self.session.observe(sample(4, angleDeg=21), NOW)
        self.assertTrue(self.session.live)
        self.assertIn('5.0°', self.session.result())
        self.assertIn('실제 LED는 눈으로', self.session.result())

    def test_replay_same_timestamp_or_different_device_do_not_count(self):
        self.session.observe(sample(), NOW)
        for frame in (sample(), sample(2, at=sample()['at']), sample(0), sample(2, device='other')):
            self.session.observe(frame, NOW)
            self.assertFalse(self.session.live)

    def test_drop_clears_last_session(self):
        self.session.observe(sample(), NOW)
        self.session.observe(sample(2), NOW)
        self.assertTrue(self.session.live)
        self.session.observe(None, NOW)
        self.assertFalse(self.session.live)
        self.session.observe(sample(3, angleDeg=45), NOW)
        self.assertFalse(self.session.live)
        self.session.observe(sample(4, angleDeg=45), NOW)
        self.assertIn('0.0°', self.session.result())

    def test_stale_or_invalid_data_never_pass(self):
        for change in (dict(at=NOW - 6001), dict(at=NOW + 2001), dict(angleDeg=None),
                       dict(angleDeg=float('nan')), dict(angleDeg=True), dict(state='reconnecting'),
                       dict(state='denied'), dict(state='error'), dict(seq=None), dict(at=None)):
            self.session.observe(sample(), NOW)
            self.session.observe(dict(sample(2), **change), NOW)
            self.assertFalse(self.session.live)

    def test_separate_thermal_ages_and_missing_values(self):
        report = check.temperatures(dict(cpuC=54, cpuAt=NOW-1050, gpuC=88, gpuAt=NOW-9001), NOW)
        self.assertIn('CPU 54°C', report)
        self.assertIn('GPU 오래된 측정값', report)
        self.assertNotIn('88°C', report)
        self.assertIn('시계 확인', check.temperatures(dict(cpuC=45, cpuAt=NOW+1001), NOW))
        self.assertIn('측정값 없음', check.temperatures({}, NOW))
        self.assertIn('수집기', check.temperatures(None, NOW))

    @patch.object(check, 'HTTPConnection')
    def test_no_bridge_and_no_control_routes(self, connection):
        client = connection.return_value
        client.request.side_effect = ConnectionRefusedError
        output = StringIO()
        with redirect_stdout(output):
            self.assertEqual(check.main(2), 2)
        self.assertIn('MSI 온도 제어판.cmd', output.getvalue())
        with self.assertRaises(ValueError):
            check.snapshot('/angle/reference')
        connection.assert_called_once_with('127.0.0.1', 47831, timeout=3)
        client.request.assert_called_once_with('GET', '/angle')
        client.close.assert_called_once()

    @patch.object(check, 'HTTPConnection')
    def test_bridge_shape_and_offline_fixture(self, connection):
        client = connection.return_value
        reply = client.getresponse.return_value
        reply.status = 200
        reply.headers.get_content_type.return_value = 'application/json'
        reply.getheader.return_value = '/cooler.html?desktop=1'
        reply.read.return_value = b'{"cpuC":45}'
        self.assertEqual(check.snapshot('/temperatures'), {'cpuC': 45})
        client.request.assert_called_once_with('GET', '/temperatures')
        reply.read.return_value = b'[]'
        self.assertIsNone(check.snapshot('/angle'))
        reply.status = 302
        self.assertIsNone(check.snapshot('/angle'))

    @patch.object(check, 'time')
    @patch.object(check, 'snapshot')
    def test_whole_session_with_local_fixtures(self, snapshot, clock):
        clock.monotonic.side_effect = [0, 0, 1, 2]
        clock.time_ns.return_value = NOW * 1_000_000
        snapshot.side_effect = [sample(), sample(2, angleDeg=22, ledGreen=False), sample(3),
                                dict(cpuC=52, cpuAt=NOW, gpuC=44, gpuAt=NOW)]
        output = StringIO()
        with redirect_stdout(output):
            self.assertEqual(check.main(2), 0)
        report = output.getvalue()
        self.assertIn('각도 변화 확인', report)
        self.assertIn('CPU 52°C', report)
        self.assertIn('GPU 44°C', report)
        self.assertEqual([call[0][0] for call in snapshot.call_args_list],
                         ['/angle', '/angle', '/angle', '/temperatures'])


if __name__ == '__main__':
    unittest.main()
