import json
import math
import unittest

from workspace_angle import ScreenAngle


def acceleration(degrees):
    theta = math.radians(degrees)
    return 0, math.cos(theta), -math.sin(theta)


def packet(action, request="test", utc=50000):
    return json.dumps(dict(v=1, id=request, action=action, t=utc)).encode()


class WorkspaceAngleTest(unittest.TestCase):
    def test_status_led_priority_and_recovery(self):
        sensor = ScreenAngle(None, lambda _: None)
        self.assertEqual(sensor.led_color(), "yellow")
        for tick in range(0, 1001, 200):
            sensor.observe(acceleration(5), tick)
        self.assertEqual(sensor.led_color(), "blue")
        sensor.command(packet("save"), 50000)
        for tick in range(1200, 3200, 200):
            sensor.observe(acceleration(5), tick)
            self.assertEqual(sensor.led_color(), "green")
            self.assertFalse(sensor.matched)
        sensor.observe(acceleration(5), 3200)
        self.assertEqual(sensor.led_color(), "green")
        self.assertTrue(sensor.payload("test", 1, 50000, "green")["green"])
        sensor.observe(acceleration(9), 3400)
        self.assertEqual(sensor.led_color(), "red")
        sensor.reset_sample()
        self.assertEqual(sensor.led_color(), "yellow")
        sensor.observe(acceleration(5), 3600)
        self.assertEqual(sensor.led_color(), "green")
        self.assertFalse(sensor.matched)
        sensor.command(packet("clear", "clear"), 50000)
        self.assertEqual(sensor.led_color(), "blue")
        sensor.owner = "flight"
        self.assertIsNone(sensor.led_color())
        sensor.command(packet("resume", "again"), 50000)
        self.assertEqual(sensor.led_color(), "blue")

    def test_signed_tilt_works_without_boot_zero(self):
        for degrees in [-75, 0, 17, 80]:
            sensor = ScreenAngle(None, lambda _: None)
            sensor.observe(acceleration(degrees), 0)
            self.assertAlmostEqual(sensor.angle, degrees)
            self.assertFalse(sensor.stable)

    def test_real_match_requires_stable_gravity_hold_and_reference(self):
        saved = []
        sensor = ScreenAngle(None, saved.append)
        for tick in range(0, 1201, 200):
            sensor.observe(acceleration(13), tick)
        sensor.command(packet("save"), 50000)
        self.assertEqual(saved, [13])
        for tick in range(1400, 3400, 200):
            sensor.observe(acceleration(14), tick)
            self.assertFalse(sensor.matched)
        sensor.observe(acceleration(14), 3400)
        self.assertTrue(sensor.matched)
        sensor.observe(acceleration(19), 3600)
        self.assertFalse(sensor.matched)

    def test_invalid_reading_and_elapsed_sampling_gap_clear_match(self):
        sensor = ScreenAngle(25, lambda _: None)
        for tick in range(0, 2401, 200):
            sensor.observe(acceleration(25), tick)
        self.assertTrue(sensor.matched)
        sensor.observe(acceleration(25), 5000)
        self.assertFalse(sensor.matched)
        for bad in ((0, 0, 0), (1, 0, 0), (0, 0, 1.5)):
            sensor.observe(bad, 5200)
            self.assertIsNone(sensor.angle)
            self.assertFalse(sensor.stable)

    def test_reject_delayed_and_moving_save_and_do_not_rewrite_on_retry(self):
        saved = []
        sensor = ScreenAngle(None, saved.append)
        sensor.command(packet("save", utc=0), 50000)
        self.assertIsNone(sensor.ack)
        sensor.command(packet("save"), 50000)
        self.assertEqual(sensor.result, "hold-still")
        for tick in range(0, 1201, 200):
            sensor.observe(acceleration(12), tick)
        sensor.command(packet("save", "another"), 50000)
        sensor.command(packet("save", "another"), 50000)
        self.assertEqual(saved, [12])
        sensor.owner = "flight"
        sensor.command(packet("resume", "resume"), 50000)
        self.assertEqual(sensor.owner, "environment")
        sensor.command(packet("clear", "clear"), 50000)
        self.assertIsNone(sensor.reference)
        self.assertEqual(saved, [12, None])


if __name__ == "__main__":
    unittest.main()
