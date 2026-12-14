"""Run the original aircraft twin and the screen-angle twin on one ESP32."""

import binascii
import json
import os
import ssl
import time

import esp32
import machine
import network
from umqtt.simple import MQTTClient, MQTTException

import workspace_flight as flight
from workspace_angle import ScreenAngle

RGB = {"yellow": (32, 24, 0), "blue": (0, 0, 32),
       "red": (32, 0, 0), "green": (0, 32, 0)}


def close_bus(bus):
    if bus is not None and hasattr(bus, "deinit"):
        try:
            bus.deinit()
        except OSError:
            pass


def open_imu():
    sda, scl = machine.Pin(8), machine.Pin(9)
    for software in (False, True):
        bus = (machine.SoftI2C(sda=sda, scl=scl, freq=50000, timeout=6000) if software
               else machine.I2C(0, sda=sda, scl=scl, freq=100000))
        for address in (0x68, 0x69):
            try:
                if bus.readfrom_mem(address, 0x75, 1)[0] != 0x68:
                    continue
                bus.writeto_mem(address, 0x6B, b"\x01")
                time.sleep_ms(100)
                bus.writeto_mem(address, 0x1C, b"\x00")
                bus.writeto_mem(address, 0x1A, b"\x03")
                flight.read_accel(bus, address)
                return bus, address
            except OSError:
                pass
        close_bus(bus)
    raise OSError("MPU6050 did not return a full sample")


class ReferenceStore:
    def __init__(self):
        self.nvs = esp32.NVS("workspace")

    def read(self):
        try:
            tenths = self.nvs.get_i32("screen_tenths")
        except OSError as error:
            # ESP_ERR_NVS_NOT_FOUND on a board before its first reference.
            if error.args[0] in (-4354, 4354):
                return None
            raise
        return tenths / 10 if -1800 <= tenths <= 1800 else None

    def write(self, value):
        self.nvs.set_i32("screen_tenths", 9999 if value is None else int(round(value * 10)))
        self.nvs.commit()


class SharedLED:
    """Let the original RGB callback run unchanged; last explicit command owns the pixel."""
    def __init__(self, angle, led, control_topic):
        self.angle = angle
        self.led = led
        self.control = control_topic
        self.client = None
        self.pending = self.opcode = self.output = None

    def receive(self, topic, message):
        if topic == self.control and len(message) <= 240:
            self.pending = message
        elif self.led is not None:
            self.led.receive(topic, message)

    def check_msg(self):
        self.opcode = self.client.check_msg()
        return self.opcode

    def publish(self, topic, payload, qos, retain):
        # FlightLED calls this only after it wrote the actual RGB pixel.
        self.angle.owner = "flight"
        self.output = None
        self.client.publish(topic, payload, qos=qos, retain=retain)

    def poll(self, unix_ms):
        self.pending = None
        if self.led is not None:
            self.led.poll(self)
        else:
            self.check_msg()
        if self.pending is not None and self.opcode is not None and not self.opcode & 1:
            self.angle.command(self.pending, unix_ms())

    def update(self):
        color = self.angle.led_color()
        if color is None:
            return None
        if self.led is None:
            return "unavailable"
        if self.output != color:
            try:
                self.led.pixel[0] = RGB[color]
                self.led.pixel.write()
                self.output = color
            except (OSError, ValueError):
                self.output = None
                return "unavailable"
        return self.output


def run():
    cfg = flight.load_config()
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    tls.verify_mode = ssl.CERT_REQUIRED
    with open(flight.CA_PATH, "rb") as source:
        tls.load_verify_locations(cadata=source.read())
    client_id = b"esp32-" + binascii.hexlify(machine.unique_id())
    device = (client_id + b"-" + binascii.hexlify(os.urandom(4))).decode()
    flight_base = ("khu/pcomp/flight-" + cfg["room"] + "/v2").encode()
    env_base = ("khu/pcomp/environment-" + cfg["room"] + "/v1").encode()
    pose_topic = flight_base + b"/pose"
    angle_topic = env_base + b"/angle"
    store = ReferenceStore()
    screen = ScreenAngle(store.read(), store.write)
    led = flight.setup_led(cfg, flight_base + b"/led")
    controls = SharedLED(screen, led, env_base + b"/reference/set")
    controls.update()
    epoch = 946684800 if time.gmtime(0)[0] == 2000 else 0
    def unix_ms():
        return time.time_ns() // 1000000 + epoch * 1000

    wlan = network.WLAN(network.WLAN.IF_STA if hasattr(network.WLAN, "IF_STA") else network.STA_IF)
    wlan.active(True)
    bus = tilt = client = None
    seq = 0
    now = time.ticks_ms()
    next_sample = next_bus = next_calibrate = next_cloud = next_wifi = now
    retry_ms = 1000
    while True:
        now = time.ticks_ms()
        if bus is None and time.ticks_diff(now, next_bus) >= 0:
            next_bus = time.ticks_add(now, 1500)
            try:
                bus, address = open_imu()
            except (OSError, ValueError):
                bus = None
                screen.reset_sample()
                controls.update()
        if bus is not None and tilt is None and time.ticks_diff(now, next_calibrate) >= 0:
            next_calibrate = time.ticks_add(now, 2500)
            try:
                tilt = flight.calibrate(bus, address)
            except ValueError:
                # The flight's relative zero needs a still board. The screen's
                # absolute gravity angle can already be used while that is pending.
                pass
            except OSError:
                close_bus(bus)
                bus = None
                screen.reset_sample()
                controls.update()
        if not wlan.isconnected() and time.ticks_diff(now, next_wifi) >= 0:
            next_wifi = time.ticks_add(now, 20000)
            try:
                wlan.connect(cfg["wifi_ssid"], cfg["wifi_password"])
            except OSError:
                pass

        try:
            if client is not None and not wlan.isconnected():
                raise OSError("Wi-Fi offline")
            if wlan.isconnected() and client is None and time.ticks_diff(now, next_cloud) >= 0:
                flight.sync_clock()
                client = MQTTClient(client_id, cfg["mqtt_host"], port=8883,
                                    user=cfg["mqtt_username"].encode(),
                                    password=cfg["mqtt_password"].encode(), keepalive=30, ssl=tls)
                client.connect(timeout=5)
                controls.client = client
                client.set_callback(controls.receive)
                # A denied environment topic must not disable an authorized flight subscription.
                for sub in ([led.topic] if led else []) + [controls.control]:
                    try:
                        client.subscribe(sub, qos=0)
                    except MQTTException as error:
                        print("MQTT subscribe denied:", sub, error)
                retry_ms = 1000
                print("Workspace + flight connected")
            now = time.ticks_ms()
            if screen.last is not None and time.ticks_diff(now, screen.last) > 900:
                screen.reset_sample()
                controls.update()
            if client is not None:
                controls.poll(unix_ms)
            if time.ticks_diff(now, next_sample) >= 0:
                next_sample = time.ticks_add(now, flight.PERIOD_MS)
                q = None
                if bus is not None:
                    try:
                        accel = flight.read_accel(bus, address)
                        screen.observe(accel, now)
                        q = tilt.update(accel) if tilt is not None else None
                    except (OSError, ValueError):
                        close_bus(bus)
                        bus = None
                        screen.reset_sample()
                color = controls.update()
                if client is not None:
                    stamp = unix_ms()
                    if q is not None:
                        pose = dict(v=2, source="sensor", device=device, seq=seq, t=stamp,
                                    qx=q[0], qy=q[1], qz=q[2], qw=q[3])
                        client.publish(pose_topic, json.dumps(pose).encode())
                    packet = screen.payload(device, seq, stamp, color)
                    client.publish(angle_topic, json.dumps(packet).encode())
                    seq += 1
        except Exception as error:
            # Sampling and stored-angle control keep running while the broker reconnects.
            if client is not None and client.sock is not None:
                try:
                    client.sock.close()
                except OSError:
                    pass
            client = controls.client = None
            next_cloud = time.ticks_add(time.ticks_ms(), retry_ms)
            retry_ms = min(retry_ms * 2, 16000)
            print("MQTT reconnect:", type(error).__name__)
        time.sleep_ms(15)
