import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop' / 'cooler'))
from angle_gateway import AngleGateway, TOPIC, normalized_angle, utc_ms


class AngleBridgeTests(unittest.TestCase):
    def setUp(self):
        self.now = utc_ms()
        self.sample = dict(v=1, kind='angle', device='esp32-session', seq=0, t=self.now,
                           angle=-88.2, reference=None, stable=True, matched=False,
                           ledOwner='none', green=False, ack=None, result=None)

    def test_board_frame_and_invalid_angle(self):
        self.assertEqual(normalized_angle(self.sample, self.now)[2]['angleDeg'], -88.2)
        self.assertIsNone(normalized_angle(dict(self.sample, angle=None), self.now)[2]['angleDeg'])
        for update in (dict(angle=float('nan')), dict(seq=-1), dict(t=self.now-11000),
                       dict(t=self.now+2000), dict(result='saved'), dict(green=1)):
            self.assertIsNone(normalized_angle(dict(self.sample, **update), self.now))

    def test_green_from_actual_owner_and_pin_state(self):
        flight = dict(self.sample, matched=True, reference=-88, ledOwner='flight', green=True)
        self.assertFalse(normalized_angle(flight, self.now)[2]['ledGreen'])
        self.assertTrue(normalized_angle(dict(flight, ledOwner='environment'), self.now)[2]['ledGreen'])

    def test_board_led_colors(self):
        frame = dict(self.sample, ledOwner='environment')
        for color in ('red', 'blue', 'yellow', 'green', 'unavailable'):
            data = dict(frame, ledColor=color, green=color == 'green',
                        angle=None if color == 'yellow' else 10)
            self.assertEqual(normalized_angle(data, self.now)[2]['ledColor'], color)
        for bad in ['purple', 'green', []]:
            self.assertIsNone(normalized_angle(dict(frame, ledColor=bad), self.now))


    def test_replays_and_retained_readings_do_not_replace_sample(self):
        gateway = AngleGateway()
        gateway.state = 'connected'
        def packet(value, retain=False):
            gateway._message(None, None, Mock(topic=TOPIC, retain=retain,
                                              payload=json.dumps(value).encode()))
        packet(self.sample, retain=True)
        self.assertIsNone(gateway.sample)
        packet(dict(self.sample, seq=2))
        packet(dict(self.sample, angle=10))
        self.assertEqual(gateway.sample['angleDeg'], -88.2)
        packet(dict(self.sample, seq=3, angle=17))
        self.assertEqual(gateway.sample['angleDeg'], 17)
        self.assertEqual((gateway.sample['device'], gateway.sample['seq']), ('esp32-session', 3))


if __name__ == '__main__':
    unittest.main()
