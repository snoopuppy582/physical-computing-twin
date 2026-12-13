"""LCUS-2(WM7008) 두 채널을 버튼 배선 없이 시험하는 도구."""

import argparse
import re
import sys
import time


# LCUS-2 설명서 3쪽. 값은 ASCII 문자열이 아닌 4바이트이며 끝에 개행을 붙이지 않는다.
# https://www.100y.com.tw/pdf_file/57-LCUS-2.pdf#page=3
FRAMES = {
    1: {True: bytes.fromhex("A0 01 01 A2"), False: bytes.fromhex("A0 01 00 A1")},
    2: {True: bytes.fromhex("A0 02 01 A3"), False: bytes.fromhex("A0 02 00 A2")},
}


def send(port, channel, enabled):
    frame = FRAMES[channel][enabled]
    if port is not None:
        if port.write(frame) != len(frame):
            raise OSError("명령 네 바이트가 모두 전송되지 않았습니다.")
        port.flush()
    prefix = "모의" if port is None else "송신"
    state = "ON " if enabled else "OFF"
    print(f"[{prefix}] {channel}번 {state}   {frame.hex(' ').upper()}", flush=True)


def pulse(port, channel):
    print(f"\n{channel}번 릴레이의 LED와 딸깍 소리를 확인하세요.", flush=True)
    try:
        send(port, channel, True)
        time.sleep(0.8)
    finally:
        send(port, channel, False)


def all_off(port):
    # 한 채널에서 오류가 나더라도 다른 채널의 해제는 시도한다.
    try:
        send(port, 1, False)
    finally:
        send(port, 2, False)


def choose_port(list_ports):
    while True:
        devices = {p.device.upper(): p for p in list_ports.comports()}
        print("\n현재 포트")
        for name, info in sorted(devices.items()):
            print(f"  {name:<8} {info.description}")
        if not devices:
            print("  표시할 포트가 없습니다.")
        print("릴레이를 뺐다 꽂으며 Enter로 목록을 갱신하세요. 새로 나타난 COM 이름을 입력하세요.")
        choice = input("COM 이름 / Enter 새로고침 / M 모의 시험 / Q 종료 > ").strip().upper()
        if choice in {"Q", "M"}:
            return choice
        if not choice:
            continue
        if re.fullmatch(r"COM[0-9]+", choice) and choice in devices:
            return devices[choice].device
        print("목록에 표시된 COM 이름을 그대로 입력하세요.")


def simulate():
    print("모의 시험입니다. USB 포트를 열지 않습니다.")
    all_off(None)
    for channel in (1, 2):
        pulse(None, channel)
    print("\n모의 명령 전송 순서가 끝났습니다.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="USB 없이 두 채널의 명령을 표시")
    args = parser.parse_args()

    if args.dry_run:
        simulate()
        return 0

    try:
        import serial
        from serial.tools import list_ports
    except ImportError:
        print("실물 시험에는 pyserial이 필요합니다. 이 Python으로 설치한 뒤 다시 실행하세요.")
        print(f'  "{sys.executable}" -m pip install pyserial')
        return 1

    print("LCUS-2 납땜 전 시험 · 릴레이의 나사 단자는 전부 비워 두세요.")
    name = choose_port(list_ports)
    if name == "Q":
        return 0
    if name == "M":
        simulate()
        return 0

    try:
        with serial.Serial(name, 9600, bytesize=8, parity="N", stopbits=1,
                           timeout=1, write_timeout=1) as port:
            try:
                all_off(port)
                while True:
                    command = input("\n1 또는 2 누른 뒤 Enter (0.8초 켰다 끄기) / Q 종료 > ").strip().upper()
                    if command == "Q":
                        break
                    if command in {"1", "2"}:
                        pulse(port, int(command))
                    else:
                        print("1, 2 또는 Q를 입력하세요.")
            finally:
                all_off(port)
    except OSError as error:
        print(f"\n{name} 통신 오류: {error}")
        print("상태가 불분명하면 릴레이 USB를 빼세요. 데이터 케이블, 포트 번호와 다른 시리얼 프로그램을 확인하세요.")
        return 1
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (EOFError, KeyboardInterrupt):
        print("\n시험을 종료합니다.")
