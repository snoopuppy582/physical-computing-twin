"""Provision the ESP32 flight twin through USB. Run in an interactive terminal."""

import argparse
from datetime import datetime, timezone
import getpass
import json
from pathlib import Path
import re
import secrets
import ssl
import sys
import time


DEFAULT_ROOM = "202611300001"
RGB_PINS = (21, 38, 48)
HOST_PATTERN = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+emqxsl\.com")


def validate_host(value):
    host = value.strip().lower()
    if len(host) > 253 or not HOST_PATTERN.fullmatch(host):
        raise ValueError("Overview의 Address에서 .emqxsl.com으로 끝나는 도메인만 입력하세요.")
    return host


def load_ca(filename):
    path = Path(filename.strip().strip('"').strip("'")).expanduser()
    try:
        contents = path.read_bytes()
    except OSError:
        raise ValueError("CA 인증서 파일을 열 수 없습니다. 내려받은 파일 경로를 확인하세요.") from None
    try:
        if b"-----BEGIN CERTIFICATE-----" in contents:
            if contents.count(b"-----BEGIN CERTIFICATE-----") != 1:
                raise ValueError("expected one CA certificate")
            contents = ssl.PEM_cert_to_DER_cert(contents.decode("ascii").strip())
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_verify_locations(cadata=contents)
    except (ssl.SSLError, UnicodeError, ValueError) as error:
        raise ValueError("인증서를 읽을 수 없습니다. 배포의 CA Certificate 파일을 사용하세요.") from error
    return contents


def select_port():
    from serial.tools.list_ports import comports

    esp_ports = [port.device for port in comports() if port.vid == 0x303A]
    if len(esp_ports) == 1:
        return esp_ports[0]
    return input("ESP32가 연결된 USB 포트 (예: COM5): ").strip()


def ca_path_prompt():
    downloads = Path.home() / "Downloads"
    candidates = [p for p in downloads.glob("emqxsl-ca.*") if p.suffix.lower() in {".crt", ".pem", ".der", ".cer"}]
    if len(candidates) == 1:
        return input("CA Certificate 파일 경로 (Enter: %s): " % candidates[0]).strip() or str(candidates[0])
    return input("다운로드한 CA Certificate 파일 경로: ")


def read_settings(args):
    if not sys.stdin.isatty():
        raise ValueError("비밀번호를 안전하게 입력하려면 터미널 창에서 직접 실행하세요.")
    host = validate_host(args.host or input("EMQX Cloud Address (.emqxsl.com): "))
    ca = load_ca(args.ca or ca_path_prompt())
    ssid = input("보드가 사용할 Wi-Fi 이름 (2.4 GHz): ")
    wifi_password = getpass.getpass("Wi-Fi 비밀번호 (개방망은 Enter): ")
    mqtt_username = input("MQTT 사용자 이름: ").strip()
    mqtt_password = getpass.getpass("MQTT 비밀번호: ")
    if not ssid or not mqtt_username or not mqtt_password:
        raise ValueError("Wi-Fi 이름과 MQTT 사용자 이름, 비밀번호를 입력하세요.")
    config = dict(wifi_ssid=ssid, wifi_password=wifi_password, mqtt_host=host,
                  mqtt_username=mqtt_username, mqtt_password=mqtt_password, room=args.room)
    if args.rgb_pin is not None:
        config["rgb_pin"] = args.rgb_pin
    return json.dumps(config, ensure_ascii=False).encode(), ca


def activate_file(board, temporary, target):
    # LittleFS supports atomic replace. FAT may report EEXIST for an existing file.
    file_switch = """import os
try:
    os.rename(staged_name, target_name)
except OSError as error:
    if error.args[0] != 17:
        raise
    previous_name = staged_name + '.previous'
    os.rename(target_name, previous_name)
    try:
        os.rename(staged_name, target_name)
    except OSError:
        os.rename(previous_name, target_name)
        raise
    os.remove(previous_name)
"""
    board.exec("staged_name=%r\ntarget_name=%r\n" % (temporary, target) + file_switch)


def preserve_rgb_pin(config, previous):
    updated = json.loads(config)
    if "rgb_pin" in updated:
        return config
    try:
        old = json.loads(previous)
    except (ValueError, UnicodeError):
        return config
    pin = old.get("rgb_pin") if isinstance(old, dict) else None
    if type(pin) is int and pin in RGB_PINS:
        updated["rgb_pin"] = pin
        return json.dumps(updated, ensure_ascii=False).encode()
    return config


def upload(board, config, ca, program):
    # Stage and read back every change before activating it.
    suffix = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(2)
    staged = []
    backup = None
    try:
        for name, data in (("flight_config.json", config), ("emqx-ca.der", ca), ("main.py", program)):
            target = "/" + name
            previous = board.fs_readfile(target) if board.fs_exists(target) else None
            if name == "flight_config.json" and previous is not None:
                data = preserve_rgb_pin(data, previous)
            if previous == data:
                continue
            temporary = target + "." + suffix + ".tmp"
            staged.append((temporary, target))
            board.fs_writefile(temporary, data)
            if board.fs_readfile(temporary) != data:
                raise OSError("USB verification failed")
            if name == "main.py" and previous is not None:
                backup = "/main-before-flight-" + suffix + ".py.bak"
                board.fs_writefile(backup, bytes(previous))
                if board.fs_readfile(backup) != previous:
                    raise OSError("USB backup verification failed")
        for temporary, target in staged:
            activate_file(board, temporary, target)
    finally:
        # A disconnect may make cleanup impossible. The next run uses new staging names.
        for temporary, _ in staged:
            try:
                if board.fs_exists(temporary):
                    board.fs_rmfile(temporary)
            except Exception:
                pass
    return backup


def boot_status(serial, topic, timeout=25):
    serial.timeout = 0.25
    deadline = time.monotonic() + timeout
    ready = b"MQTT connected: " + topic.encode()
    failures = {
        b"IMU :": "센서 연결을 확인하세요. SDA는 GPIO8, SCL은 GPIO9이고, 시작할 때는 센서를 가만히 둡니다.",
        b"Wi-Fi :": "Wi-Fi 연결 실패. 2.4 GHz 네트워크 이름과 비밀번호를 확인하세요.",
        b"NTP clock :": "보드의 시간 동기화에 실패했습니다. PC 시각과 인터넷 연결을 확인하세요.",
        b"MQTT TLS/login :": "MQTT 연결 실패. 배포 주소, CA 파일, MQTT 사용자 이름과 비밀번호를 확인하세요.",
        b"IMU or publish :": "기울기를 읽거나 발행하는 데 실패했습니다. 센서 연결과 발행 권한을 확인하세요.",
        b"Flight setup:": "설정 또는 CA 파일을 읽을 수 없습니다. 해당 배포의 CA 파일로 다시 설정하세요.",
    }
    pending = b""
    while time.monotonic() < deadline:
        data = serial.read(max(1, min(serial.in_waiting, 1024)))
        lines = (pending + data).split(b"\n")
        pending = lines.pop()[-2048:]
        for line in lines:
            line = line.strip()
            if line == ready:
                return "보드가 MQTT에 연결됐습니다. 트윈에서 같은 배포에 연결하고 보드를 기울여 보세요."
            for prefix, message in failures.items():
                if line.startswith(prefix):
                    return message
    return "아직 MQTT 연결을 확인하지 못했습니다. 보드를 켜 둔 채 트윈 또는 EMQX의 Clients에서 확인하세요."


def main():
    parser = argparse.ArgumentParser(description="ESP32-S3 비행기 실습 USB 설정")
    parser.add_argument("--port", help="USB 포트 (Espressif USB 기기 하나가 연결돼 있으면 자동 선택)")
    parser.add_argument("--host", help="EMQX Serverless 배포 도메인")
    parser.add_argument("--ca", help="해당 배포에서 내려받은 CA 인증서 경로")
    parser.add_argument("--room", default=DEFAULT_ROOM, help="트윈 URL과 같은 12자리 16진수 room")
    parser.add_argument("--rgb-pin", type=int, choices=RGB_PINS,
                        help="보드 기판이나 제조사 자료에서 확인한 내장 RGB LED의 GPIO 번호")
    args = parser.parse_args()
    args.room = args.room.lower()
    if not re.fullmatch("[0-9a-f]{12}", args.room):
        parser.error("--room에는 12자리 16진수를 입력하세요.")
    try:
        from mpremote.transport_serial import SerialTransport
    except ImportError:
        parser.exit(1, "이 Python 환경에 mpremote가 없습니다. python -m pip install mpremote\n")
    program = Path(__file__).with_name("main.py").read_bytes()
    try:
        config, ca = read_settings(args)
        port = args.port or select_port()
    except ValueError as error:
        parser.exit(1, str(error) + "\n")
    print("%s로 설정을 전송합니다. 비행기가 수평일 때의 자세로 센서를 가만히 두세요." % port)
    board = None
    try:
        board = SerialTransport(port)
        board.enter_raw_repl(soft_reset=False)
        backup = upload(board, config, ca, program)
        if backup:
            print("보드에 보관한 이전 main.py:", backup)
        utc = datetime.now(timezone.utc)
        rtc = (utc.year, utc.month, utc.day, utc.isoweekday(), utc.hour, utc.minute, utc.second, 0)
        board.exec("import machine; machine.RTC().datetime(%r)" % (rtc,))
        # A raw-REPL Ctrl-D skips main.py. Reset from friendly REPL so it starts.
        board.exit_raw_repl()
        board.serial.write(b"\x04")
        board.serial.flush()
        print("USB 전송 완료. 보드의 MQTT 연결을 기다립니다 (최대 25초).", flush=True)
        topic = "khu/pcomp/flight-%s/v2/pose" % args.room
        try:
            print(boot_status(board.serial, topic))
        except OSError:
            print("재시작 중 USB 연결이 끊겼습니다. 트윈 또는 EMQX의 Clients에서 보드 연결을 확인하세요.")
    except Exception as error:
        # Transport tracebacks may include fragments of data written over USB.
        parser.exit(1, "보드 설정을 끝내지 못했습니다 (%s). 포트 번호와 다른 앱의 포트 사용 여부를 "
                    "확인한 뒤 다시 실행하세요.\n" % type(error).__name__)
    finally:
        if board is not None:
            board.close()
    print("토픽:", topic)


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        sys.exit("설정을 중단했습니다.")
