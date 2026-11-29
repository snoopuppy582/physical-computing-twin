import importlib.util
import json
import pathlib
import unittest


program = pathlib.Path(__file__).resolve().parents[1] / "esp32" / "flight" / "main.py"
spec = importlib.util.spec_from_file_location("flight_firmware", program)
firmware = importlib.util.module_from_spec(spec)
spec.loader.exec_module(firmware)


class Pixel(list):
    def __init__(self):
        super().__init__([None])
        self.writes = 0

    def write(self):
        self.writes += 1


class LEDTests(unittest.TestCase):
    def test_roll_colours(self):
        for roll in range(-60, 61):
            r, g, b = firmware.roll_to_rgb(roll)
            self.assertEqual(r + g + b, 32)
            self.assertEqual((r, g, b),
                             (round(32 * max(roll, 0) / 60), round(32 * (1 - abs(roll) / 60)),
                              round(32 * max(-roll, 0) / 60)))

    def test_invalid_commands(self):
        for patch in ({"v": True}, {"v": 2}, {"id": "two words"}, {"id": ""},
                      {"roll": True}, {"roll": 3.5}, {"roll": -61}, {"roll": 61}):
            wire = {"v": 1, "id": "web-3", "roll": 30}
            wire.update(patch)
            self.assertIsNone(firmware.parse_led_command(json.dumps(wire).encode()))

    def test_write_then_ack_only_for_live_topic(self):
        topic = b"room/led"
        pixel = Pixel()
        led = firmware.FlightLED(48, pixel, topic)
        packet = b'{"v":1,"id":"web-3","roll":-30}'
        events = [(topic, packet, 0x31), (b"room/pose", packet, 0x30),
                  (topic, b"not-json", 0x30), (topic, packet, 0x30)]
        published = []

        class Client:
            def check_msg(self):
                ch, raw, op = events.pop(0)
                led.receive(ch, raw)
                return op

            def publish(self, ch, raw, qos, retain):
                published.append((pixel.writes, ch, json.loads(raw), qos, retain))

        client = Client()
        for _ in range(3):
            led.poll(client)
            self.assertEqual(pixel.writes, 0)
        led.poll(client)
        self.assertEqual(pixel[0], (0, 16, 16))
        self.assertEqual(published, [(1, topic + b"/status", {
            "v": 1, "id": "web-3", "roll": -30, "rgb": [0, 16, 16], "pin": 48,
        }, 0, False)])


if __name__ == "__main__":
    unittest.main()
