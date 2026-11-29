from pathlib import Path
import sys
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop' / 'cooler'))
import lid_sensor


class LidTests(unittest.TestCase):
    def test_switch_values(self):
        for value, expected in [(0, 'closed'), (1, 'open')]:
            started = time.time_ns() // 1_000_000
            sample = lid_sensor.read_lid(lambda timeout: value)
            self.assertEqual(sample['state'], expected)
            self.assertGreaterEqual(sample['at'], started)

    def test_missing_switch_and_unavailable_windows_api(self):
        unknown = {'state': None, 'at': None}
        self.assertEqual(lid_sensor.read_lid(lambda timeout: None), unknown)
        with patch.object(sys, 'platform', 'linux'):
            self.assertEqual(lid_sensor.read_lid(), unknown)
        with patch.object(sys, 'platform', 'win32'), patch.object(lid_sensor, '_windows_api', side_effect=OSError):
            self.assertEqual(lid_sensor.read_lid(), unknown)


if __name__ == '__main__':
    unittest.main()
