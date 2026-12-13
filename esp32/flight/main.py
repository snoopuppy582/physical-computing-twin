"""ESP32-S3 양방향 연동: MPU6050 자세 쿼터니언(/pose) 발행 및 웹 슬라이더 RGB 명령(/led) 수신."""

import json
import math
import struct
import time


CONFIG_PATH = "/flight_config.json"
CA_PATH = "/emqx-ca.der"
DEFAULT_ROOM = "202611300001"
PERIOD_MS = 200   # EMQX Serverless 상한(10 msg/s) 준수 및 1초 이내 반영을 위한 5Hz(0.2초) 발행 주기
RGB_LIMIT = 32    # 내장 NeoPixel 눈부심 방지를 위해 최대 밝기를 32로 제한
MAX_ROLL = 60     # 웹 비행기 슬라이더 좌우 롤 범위(-60° ~ +60°)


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
    """초기 정지 자세의 중력 방향을 비행기 +Y(위쪽) 기준으로 맞춰 단위 쿼터니언을 계산한다."""

    def __init__(self, neutral):
        self.up = unit(neutral)
        # 센서 +X축을 초기 수평면에 투영해 기준축을 잡고, 거의 수직이면 +Y축을 대신 사용한다.
        if abs(self.up[0]) < 0.9:
            self.forward = unit(cross(self.up, (1, 0, 0)))
            self.right = cross(self.forward, self.up)
        else:
            self.right = unit(cross((0, 1, 0), self.up))
            self.forward = cross(self.up, self.right)
        self.filtered = self.up
        self.last = (0, 0, 0, 1)

    def update(self, acceleration):
        # 급격한 충격이나 자유낙하 값은 중력 방향 추정에 쓰지 않도록 걸러낸다.
        magnitude = math.sqrt(dot(acceleration, acceleration))
        if not 0.75 <= magnitude <= 1.25:
            return None
        measured = tuple(x / magnitude for x in acceleration)
        # 가속도 노이즈 완화를 위한 지수 이동평균 필터(이전 값 0.25 + 현재 측정값 0.75)
        self.filtered = unit(tuple(0.25 * a + 0.75 * b
                                   for a, b in zip(self.filtered, measured)))
        x = dot(self.filtered, self.forward)
        z = dot(self.filtered, self.right)
        w = 1 + dot(self.filtered, self.up)
        # 보드가 완전히 뒤집혔을 때(180°)는 직전 회전축을 유지해 자세 튀는 현상을 막는다.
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
    # 실습 배선 규격: SDA=GPIO8, SCL=GPIO9에서 MPU6050(0x68/0x69, WHO_AM_I=0x68) 확인
    bus = I2C(0, sda=Pin(8), scl=Pin(9), freq=100000)
    for address in bus.scan():
        if address in (0x68, 0x69) and bus.readfrom_mem(address, 0x75, 1)[0] == 0x68:
            bus.writeto_mem(address, 0x6B, b"\x01")  # 슬립 해제 및 PLL 클록 선택
            time.sleep_ms(100)
            bus.writeto_mem(address, 0x1C, b"\x00")  # 가속도 측정 범위 ±2g
            bus.writeto_mem(address, 0x1A, b"\x03")  # 하드웨어 저역통과 필터(DLPF) 44Hz 적용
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
    # EMQX Cloud TLS(8883) 인증서 유효기간 검증을 위해 보드 RTC 시각을 NTP로 동기화한다.
    if time.gmtime()[0] < 2025:
        import ntptime
        ntptime.settime()
    if time.gmtime()[0] < 2025:
        raise OSError("clock not set; TLS certificate dates cannot be verified")


def parse_led_command(raw):
    if len(raw) > 256:
        return None
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if not isinstance(data, dict) or type(data.get("v")) is not int or data["v"] != 1:
        return None
    command_id, roll = data.get("id"), data.get("roll")
    if not isinstance(command_id, str) or not 1 <= len(command_id) <= 64:
        return None
    if any(c not in "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-" for c in command_id):
        return None
    if type(roll) is not int or not -MAX_ROLL <= roll <= MAX_ROLL:
        return None
    return command_id, roll


def roll_to_rgb(roll):
    # -60° 파랑(0, 0, 32) ↔ 0° 초록(0, 32, 0) ↔ +60° 빨강(32, 0, 0) 3색 선형 보간
    edge = (RGB_LIMIT * abs(roll) + MAX_ROLL // 2) // MAX_ROLL
    return (edge if roll > 0 else 0, RGB_LIMIT - edge, edge if roll < 0 else 0)


class FlightLED:
    def __init__(self, pin, pixel, command_topic):
        self.pin = pin
        self.pixel = pixel
        self.topic = command_topic
        self.status_topic = command_topic + b"/status"
        self.message = None

    def receive(self, topic, raw):
        # set_callback에 등록한 수신 콜백: /led 토픽으로 들어온 명령 페이로드를 보관한다.
        if topic == self.topic and len(raw) <= 256:
            self.message = raw

    def poll(self, client):
        self.message = None
        # 논블로킹 check_msg()로 도착한 LED 명령만 확인해 슬라이더를 멈춰도 0.2초 자세 발행은 계속된다.
        opcode = client.check_msg()
        # 이전 세션의 retain 메시지(opcode 하위 비트 1)는 무시하고 실시간 명령만 처리한다.
        if self.message is None or opcode is None or opcode & 1:
            return
        command = parse_led_command(self.message)
        if command is None:
            return
        command_id, roll = command
        rgb = roll_to_rgb(roll)
        try:
            # 내장 NeoPixel(0번 픽셀)에 변환한 RGB 값을 쓰고 실제 불빛을 갱신한다.
            self.pixel[0] = rgb
            self.pixel.write()
        except (ValueError, OSError) as error:
            print("RGB output:", error)
            return
        # 웹 트윈이 실제 보드 반영 여부를 확인할 수 있도록 /led/status로 응답(ACK)을 돌려준다.
        ack = {"v": 1, "id": command_id, "roll": roll, "rgb": rgb, "pin": self.pin}
        client.publish(self.status_topic, json.dumps(ack).encode(), qos=0, retain=False)


def setup_led(cfg, topic):
    # 보드 기판 규격(수업 키트 ESP32-S3는 GPIO48)에 맞는 내장 RGB 데이터 핀으로 NeoPixel을 초기화한다.
    pin = cfg.get("rgb_pin")
    if type(pin) is not int or pin not in (21, 38, 48):
        print("RGB disabled: set rgb_pin for this board in /flight_config.json")
        return None
    try:
        from machine import Pin
        from neopixel import NeoPixel
        return FlightLED(pin, NeoPixel(Pin(pin, Pin.OUT), 1), topic)
    except (ImportError, ValueError, OSError) as error:
        print("RGB setup:", error)
        return None


def run():
    import binascii
    import machine
    import network
    import os
    import ssl
    from umqtt.simple import MQTTClient, MQTTException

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
    base = ("khu/pcomp/flight-" + cfg["room"] + "/v2").encode()
    topic = base + b"/pose"
    led = setup_led(cfg, base + b"/led")
    # MicroPython 포트별 기준 연도(2000년 vs 1970년 Unix epoch) 차이를 보정한다.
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
            # 내 EMQX Cloud Serverless 브로커에 TLS 8883 포트와 보드 계정으로 연결한다.
            client = MQTTClient(client_id, cfg["mqtt_host"], port=8883,
                                user=cfg["mqtt_username"].encode(),
                                password=cfg["mqtt_password"].encode(),
                                keepalive=30, ssl=tls)
            client.connect(timeout=10)
            print("MQTT connected:", topic.decode())
            led_subscribed = False
            if led is not None:
                # 웹에서 보내는 LED 제어 토픽(/led) 구독 및 수신 콜백 등록
                client.set_callback(led.receive)
                try:
                    client.subscribe(led.topic, qos=0)
                    led_subscribed = True
                    print("RGB subscribed:", led.topic.decode(), "GPIO", led.pin)
                except MQTTException as error:
                    print("RGB subscribe:", error)
            stage = "IMU or publish"
            last_send = time.ticks_ms()
            next_pose = last_send
            while wlan.isconnected():
                if led_subscribed:
                    led.poll(client)
                now = time.ticks_ms()
                remaining = time.ticks_diff(next_pose, now)
                if remaining > 0:
                    # 다음 자세 발행(200ms) 전까지 최대 20ms 간격으로 깨어나 LED 명령을 빠르게 반영한다.
                    time.sleep_ms(min(20, remaining) if led_subscribed else remaining)
                    continue
                next_pose = time.ticks_add(now, PERIOD_MS)
                q = tilt.update(read_accel(bus, address))
                if q is not None:
                    payload = {"v": 2, "source": "sensor", "device": device, "seq": seq,
                               "t": time.time_ns() // 1000000 + epoch * 1000,
                               "qx": q[0], "qy": q[1], "qz": q[2], "qw": q[3]}
                    # 비행기 페이지가 구독하는 /pose 토픽에 보드의 현재 자세 쿼터니언을 발행한다.
                    client.publish(topic, json.dumps(payload).encode(), qos=0, retain=False)
                    seq += 1
                    backoff = 1
                    last_send = now
                elif time.ticks_diff(now, last_send) > 15000:
                    client.ping()
                    last_send = now
            raise OSError("Wi-Fi disconnected")
        except Exception as error:
            print(stage, ":", error, "; retry in", backoff, "s")
        finally:
            if client is not None and client.sock is not None:
                try:
                    client.sock.close()
                except OSError:
                    pass  # 이미 닫힌 소켓 예외 무시
        time.sleep(backoff)
        backoff = min(backoff * 2, 16)


if __name__ == "__main__":
    run()
