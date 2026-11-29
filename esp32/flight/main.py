"""ESP32-S3 + MPU6050 -> EMQX Cloud -> flight.html (MicroPython)."""

import json
import math
import struct
import time


CONFIG_PATH = "/flight_config.json"
CA_PATH = "/emqx-ca.der"
DEFAULT_ROOM = "202611300001"
PERIOD_MS = 200


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def cross(a, b):
    return (a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0])


def unit(v):
    length = math.sqrt(sum(x * x for x in v))
    return tuple(x / length for x in v)


class Tilt:
    """Map measured up to the aircraft's +Y. Its nose points toward -Z."""

    def __init__(self, neutral):
        self.up = unit(neutral)
        # Project the sensor's +X (right) onto the starting horizontal plane.
        # If +X is nearly vertical, use +Y (nose) to define the plane instead.
        if abs(self.up[0]) < 0.9:
            self.forward = unit(cross(self.up, (1, 0, 0)))
            self.right = cross(self.forward, self.up)
        else:
            self.right = unit(cross((0, 1, 0), self.up))
            self.forward = cross(self.up, self.right)
        self.filtered = self.up
        self.last = (0, 0, 0, 1)

    def update(self, acceleration):
        # Avoid using free fall or a sharp shove as a gravity measurement.
        magnitude = math.sqrt(dot(acceleration, acceleration))
        if not 0.75 <= magnitude <= 1.25:
            return None
        measured = tuple(x / magnitude for x in acceleration)
        self.filtered = unit(tuple(0.25 * a + 0.75 * b
                                   for a, b in zip(self.filtered, measured)))
        x = dot(self.filtered, self.forward)
        z = dot(self.filtered, self.right)
        w = 1 + dot(self.filtered, self.up)
        # At a full inversion gravity alone does not select a rotation axis.
        if w < 1e-8 and abs(x) + abs(z) < 1e-5:
            axis_x, axis_z = self.last[0], self.last[2]
            if abs(axis_x) + abs(axis_z) < 1e-5:
                axis_x = 1
            self.last = unit((axis_x, 0, axis_z, 0))
        else:
            self.last = unit((x, 0, z, w))
        return self.last


def setup_imu():
    from machine import I2C, Pin
    bus = I2C(0, sda=Pin(8), scl=Pin(9), freq=100000)
    for address in bus.scan():
        if address in (0x68, 0x69) and bus.readfrom_mem(address, 0x75, 1)[0] == 0x68:
            bus.writeto_mem(address, 0x6B, b"\x01")  # Wake with PLL clock.
            time.sleep_ms(100)
            bus.writeto_mem(address, 0x1C, b"\x00")  # +/-2 g.
            bus.writeto_mem(address, 0x1A, b"\x03")  # Accelerometer low-pass, 44 Hz.
            return bus, address
    raise OSError("MPU6050 missing on SDA 8 / SCL 9")


def read_accel(bus, address):
    raw = struct.unpack(">hhh", bus.readfrom_mem(address, 0x3B, 6))
    return tuple(v / 16384 for v in raw)


def calibrate(bus, address):
    print("Hold the IMU still for one second.")
    samples = [0, 0, 0]
    first = read_accel(bus, address)
    for _ in range(32):
        current = read_accel(bus, address)
        drift = sum((x - y) ** 2 for x, y in zip(first, current))
        if not 0.8 ** 2 < dot(current, current) < 1.2 ** 2 or drift > 0.12 ** 2:
            raise ValueError("IMU moved; hold still for calibration")
        for axis in range(3):
            samples[axis] += current[axis]
        time.sleep_ms(30)
    return Tilt(samples)


def load_config():
    with open(CONFIG_PATH) as source:
        cfg = json.load(source)
    for key in ("wifi_ssid", "wifi_password", "mqtt_host", "mqtt_username", "mqtt_password"):
        if not isinstance(cfg.get(key), str) or (key != "wifi_password" and not cfg[key]):
            raise ValueError("missing " + key)
    host = cfg["mqtt_host"].strip().lower()
    if not host.endswith(".emqxsl.com") or not all(
            label and all(c in "abcdefghijklmnopqrstuvwxyz0123456789-" for c in label)
            for label in host.split(".")):
        raise ValueError("use the Serverless deployment hostname")
    room = cfg.get("room", DEFAULT_ROOM)
    if not isinstance(room, str) or len(room) != 12 or any(c not in "0123456789abcdef" for c in room):
        raise ValueError("room must be 12 lowercase hexadecimal digits")
    cfg["mqtt_host"] = host
    cfg["room"] = room
    return cfg


def connect_wifi(wlan, cfg):
    if wlan.isconnected():
        return
    wlan.active(True)
    wlan.disconnect()
    wlan.connect(cfg["wifi_ssid"], cfg["wifi_password"])
    start = time.ticks_ms()
    while not wlan.isconnected():
        if time.ticks_diff(time.ticks_ms(), start) >= 15000:
            raise OSError("Wi-Fi timeout; check 2.4 GHz SSID and password")
        time.sleep_ms(200)


def sync_clock():
    # The RTC may already have valid time after a soft reset or USB setup.
    if time.gmtime()[0] < 2025:
        import ntptime
        ntptime.settime()
    if time.gmtime()[0] < 2025:
        raise OSError("clock not set; TLS certificate dates cannot be verified")


def run():
    import binascii
    import machine
    import network
    import os
    import ssl
    from umqtt.simple import MQTTClient

    try:
        cfg = load_config()
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        tls.verify_mode = ssl.CERT_REQUIRED
        with open(CA_PATH, "rb") as ca:
            tls.load_verify_locations(cadata=ca.read())
    except (OSError, ValueError, TypeError) as error:
        print("Flight setup: check /flight_config.json and /emqx-ca.der.", error)
        return

    sta = network.WLAN.IF_STA if hasattr(network.WLAN, "IF_STA") else network.STA_IF
    wlan = network.WLAN(sta)
    client_id = b"esp32-" + binascii.hexlify(machine.unique_id())
    device = (client_id + b"-" + binascii.hexlify(os.urandom(4))).decode()
    topic = ("khu/pcomp/flight-" + cfg["room"] + "/v2/pose").encode()
    # ESP32 ports have used both the year 2000 and Unix epochs.
    epoch = 946684800 if time.gmtime(0)[0] == 2000 else 0
    seq = 0
    tilt = None
    backoff = 1
    while True:
        client = None
        try:
            stage = "IMU"
            bus, address = setup_imu()
            if tilt is None:
                tilt = calibrate(bus, address)
            stage = "Wi-Fi"
            connect_wifi(wlan, cfg)
            stage = "NTP clock"
            sync_clock()
            stage = "MQTT TLS/login"
            client = MQTTClient(client_id, cfg["mqtt_host"], port=8883,
                                user=cfg["mqtt_username"].encode(),
                                password=cfg["mqtt_password"].encode(),
                                keepalive=30, ssl=tls)
            client.connect(timeout=10)
            print("MQTT connected:", topic.decode())
            stage = "IMU or publish"
            last_send = time.ticks_ms()
            while wlan.isconnected():
                q = tilt.update(read_accel(bus, address))
                now = time.ticks_ms()
                if q is not None:
                    payload = {"v": 2, "source": "sensor", "device": device, "seq": seq,
                               "t": time.time_ns() // 1000000 + epoch * 1000,
                               "qx": q[0], "qy": q[1], "qz": q[2], "qw": q[3]}
                    client.publish(topic, json.dumps(payload).encode(), qos=0, retain=False)
                    seq += 1
                    backoff = 1
                    last_send = now
                elif time.ticks_diff(now, last_send) > 15000:
                    client.ping()
                    last_send = now
                time.sleep_ms(PERIOD_MS)
            raise OSError("Wi-Fi disconnected")
        except Exception as error:
            print(stage, ":", error, "; retry in", backoff, "s")
        finally:
            if client is not None and client.sock is not None:
                try:
                    client.sock.close()
                except OSError:
                    pass  # The network may already have closed this connection.
        time.sleep(backoff)
        backoff = min(backoff * 2, 16)


if __name__ == "__main__":
    run()
