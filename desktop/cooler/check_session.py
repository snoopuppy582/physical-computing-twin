"""DESK TWIN live check. Only read two local bridge snapshots, never send commands."""

import argparse
from http.client import HTTPConnection, HTTPException
import json
import time


def snapshot(path):
    if path not in ('/angle', '/temperatures'):
        raise ValueError('Unknown sensor')
    connection = HTTPConnection('127.0.0.1', 47831, timeout=3)
    try:
        connection.request('GET', path)
        reply = connection.getresponse()
        if (reply.status != 200 or reply.getheader('X-Desk-Panel') != '/cooler.html?desktop=1'
                or reply.headers.get_content_type() != 'application/json'):
            return None
        data = json.loads(reply.read(8192))
        return data if isinstance(data, dict) else None
    except (OSError, HTTPException, ValueError, RecursionError):
        return None
    finally:
        connection.close()


def number(value, low, high):
    return type(value) in (float, int) and low <= value <= high


def age_text(age):
    return f'{age / 1000:.1f}초 전' if age >= 0 else f'시계 차이 +{-age / 1000:.1f}초'


def temperatures(data, now):
    if data is None:
        return '온도 수집기에 연결할 수 없습니다.'
    readings = []
    for sensor in ('cpu', 'gpu'):
        value, stamp = data.get(sensor + 'C'), data.get(sensor + 'At')
        if not number(value, 0, 140) or type(stamp) is not int or not 0 < stamp < 2**53:
            text = '측정값 없음'
        else:
            age = now - stamp
            if age < -1000:
                text = '시계 확인'
            elif age > 9000:  # Same freshness rule as cooler-thermal.mjs.
                text = f'오래된 측정값 ({age_text(age)})'
            else:
                text = f'{value:g}°C ({age_text(age)})'
        readings.append(f'{sensor.upper()} {text}')
    return '  |  '.join(readings)


class AngleCheck:
    def __init__(self):
        self.last = None
        self.live = False
        self.low = self.high = None

    def observe(self, sample, now):
        self.live = False
        previous, self.last = self.last, None
        if sample is None:
            return '수집기 응답이 끊겼습니다. 실행 창을 확인하세요.'
        state = sample.get('state')
        if state == 'denied':
            return 'MQTT 계정과 토픽 접근 권한을 확인하세요.'
        if state == 'error':
            return '수집기 설정과 이 PC의 MQTT 계정을 확인하세요.'
        if state != 'connected':
            return '수집기가 MQTT에 연결 중입니다.'
        stamp = sample.get('at')
        if type(stamp) is not int:
            return '보드 신호 대기. 보드 전원, 등록한 Wi-Fi, 통합 프로그램을 확인하세요.'
        age = now - stamp
        if age < -2000 or age > 6000:  # Browser freshness, not network latency.
            return '측정 시각이 범위를 벗어났습니다. 보드 신호와 시계를 확인하세요.'
        value = sample.get('angleDeg')
        if not number(value, -180, 180):
            warning = 'LED 노랑 · ' if sample.get('ledColor') == 'yellow' else ''
            return '보드 응답 있음. ' + warning + '각도가 없어 IMU 배선과 부착 방향을 확인해야 합니다.'
        device, seq = sample.get('device'), sample.get('seq')
        if not isinstance(device, str) or not device or type(seq) is not int or seq < 0:
            return '측정 번호 없음. 최신 MSI 온도 제어판을 다시 실행하세요.'
        self.last = (device, seq, stamp)
        if previous is None or previous[0] != device:
            self.low = self.high = value
            status = '첫 측정'
        elif seq <= previous[1] or stamp <= previous[2]:
            self.last = previous
            status = '새 측정 대기'
        else:
            self.live = True
            self.low, self.high = min(self.low, value), max(self.high, value)
            status = '갱신 확인'
        ref = sample.get('referenceDeg')
        reference = f'기준 {ref:.1f}°' if number(ref, -180, 180) else '기준 미저장'
        if sample.get('ledOwner') == 'flight':
            led = 'LED 비행기 모드'
        elif isinstance(sample.get('ledColor'), str):
            names = {'green': '초록', 'red': '빨강', 'blue': '파랑', 'yellow': '노랑'}
            led = 'LED ' + names.get(sample['ledColor'], '출력 미확인')
        elif sample.get('ledOwner') == 'environment' and type(sample.get('ledGreen')) is bool:
            led = 'LED 초록' if sample['ledGreen'] else 'LED 초록 아님'
        else:
            led = 'LED 상태 미확인'
        return f'{status} #{seq}  {value:.1f}° ({age_text(age)})  {reference}  보드 보고 {led}'

    def result(self):
        if not self.live:
            return '마지막 두 측정에서 연속 갱신을 확인하지 못했습니다. 위 상태를 확인하고 다시 실행하세요.'
        span = self.high - self.low
        movement = '각도 변화 확인' if span >= 3 else '화면을 조금 더 움직여 보세요'
        return f'IMU 갱신 확인. 관찰한 각도 범위 {span:.1f}° · {movement}. 실제 LED는 눈으로 확인하세요.'


def main(seconds):
    print('DESK TWIN | 읽기 전용 점검. 기준 저장 및 릴레이 조작을 하지 않습니다.')
    print('시간은 측정 시각과 PC 현재 시각의 차이입니다. 화면 반영 속도는 별도로 확인하세요.')
    print('화면을 5~10° 움직였다가 원위치에서 2초간 멈춰 주세요.', flush=True)
    check = AngleCheck()
    start = time.monotonic()
    while True:
        sample = snapshot('/angle')
        if sample is None and check.last is None:
            print('로컬 수집기 응답이 없습니다. MSI 온도 제어판.cmd를 실행하고 창을 열어 둔 채 다시 시도하세요.')
            return 2
        print(check.observe(sample, time.time_ns() // 1_000_000), flush=True)
        remaining = seconds - (time.monotonic() - start)
        # Never request a last duplicate just milliseconds after the previous poll.
        if remaining < 0.5:
            break
        time.sleep(min(1, remaining))
    print(check.result())
    print(temperatures(snapshot('/temperatures'), time.time_ns() // 1_000_000))
    return 0 if check.live else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--seconds', type=int, default=12, help='점검 시간(초), 기본 12초')
    args = parser.parse_args()
    if not 2 <= args.seconds <= 120:
        parser.error('2~120초로 지정하세요.')
    try:
        raise SystemExit(main(args.seconds))
    except KeyboardInterrupt:
        print('점검을 종료합니다.')
        raise SystemExit(130)
