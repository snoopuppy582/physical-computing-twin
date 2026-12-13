# DESK TWIN
**게임 개발자를 위한 작업 환경 디지털 트윈** · 2026년 2학기 실감피지컬컴퓨팅 · 소프트웨어융합학과 문건호

[**장비 없이 체험하기**](https://snoopuppy582.github.io/physical-computing-twin/cooler.html?mode=demo#room=moon-2026-proposal)　·　[실시간 트윈](https://snoopuppy582.github.io/physical-computing-twin/cooler.html#room=moon-2026-proposal)　·　[ESP32 발행기](esp32/environment/main.py)　·　[분해 사진과 조립 안내서](https://snoopuppy582.github.io/physical-computing-twin/v10-button-guide.html#assembly-overview)

[![직접 스캔한 책상과 왼쪽 MSI 노트북, V10 Pro 냉각 제어판을 한 화면에 배치한 시뮬레이션](assets/desk/desk-twin-demo.png)](https://snoopuppy582.github.io/physical-computing-twin/cooler.html?mode=demo#room=moon-2026-proposal)

*시뮬레이션 화면. ‘빌드’를 누르면 모의 CPU 온도가 88°C로 오르고 책상 위 가상 팬의 출력이 100%로 바뀐다.*

<!-- DEMO_VIDEO: 촬영 후 아래 문장을 로그인 없이 재생 가능한 1~2분 영상 링크로 교체한다. -->
**시연 영상** · 실물 배선과 작동을 확인한 뒤 촬영할 예정이다. 지금은 위 화면을 누르면 시뮬레이션이 열린다.

## 1. 무엇을 만들었나

언리얼 엔진으로 작업하다 보면 노트북 CPU 온도가 90°C를 넘을 때가 있었다. 빌드에 집중하는 사이에 언제부터 뜨거워졌는지 놓치곤 했다.<br>
그래서 집에서 쓰는 책상을 직접 스캔하고, 3D 장면에서 노트북을 누르면 온도와 냉각 제어판이 열리도록 만들었다.<br>
화면 뒤에 부착하는 센서로 기울기를 읽고, 평소에 쓰던 경사로 돌아오면 보드의 LED로 알리도록 설계했다.<br>
작업을 마친 뒤에는 책상을 눌러 최고 온도와 기준을 넘긴 시간, 냉각 명령이 나간 시점을 확인할 수 있다.

## 2. 실생활에서 어떻게 쓰나

**게임을 빌드하는 동안 온도 창을 계속 들여다보지 않아도, 발열이 얼마나 오래 이어졌고 그때 냉각이 어떻게 바뀌었는지 한 화면에서 확인할 수 있다.**

기준을 75°C로 두면 CPU와 GPU 중 하나라도 75°C에 도달할 때 가상 팬이 강해진다. 실물 제어는 새 측정값이 5초 이상 조건을 만족할 때만 풍속을 한 단계 올린다. 이후 유효한 온도가 모두 72°C 이하로 5초 이상 유지되면 한 단계 되돌린다. 올림을 일으킨 센서가 끊기면 복귀를 보류한다.

**왜 5초를 기다리나?** 12월 14일 0시부터 2시까지 MSI에서 기록한 CPU 온도 3,570개를 같은 순서로 다시 넣었다. 75°C 하나로 판정하면 올림과 복귀가 152번, 75°C와 72°C를 나누면 142번, 두 기준에 5초 유지를 더하면 10번이었다. 이 수치는 같은 기록에서 **판정이 바뀐 횟수**다. 실제 팬 동작 횟수나 냉각 효과는 별도 시험이 필요하다.

### 쿨링패드를 열고 풍속 버튼을 찾기까지

V10 Pro를 분해해 보니 USB 허브와 앞쪽 숫자 표시창 기판이 흰색 선 세 가닥으로 이어져 있었다. 먼저 그 선이 꽂힌 J11과 주변 부품을 사진에 표시했다. 사진만으로는 세 선에 어떤 신호가 오가는지 알 수 없었다. 그래서 평소에 손으로 누르던 풍속 버튼을 그대로 활용하기로 했다.

![V10 Pro 표시창 기판 전경과 오른쪽 SW4, SW5 스위치](assets/build-log/button-board.jpg)

*덮개를 열고 찍은 표시창 기판. 오른쪽 SW4와 SW5가 풍속 버튼 후보다.*

| ① [J11과 주변 부품 크게 보기](assets/build-log/j11-map.jpg) | ② [SW4의 네 다리 크게 보기](assets/build-log/sw4-probes.jpg) |
| --- | --- |
| ![J11 커넥터와 주변 전원 부품에 비교할 위치를 표시한 사진](assets/build-log/j11-map.jpg) | ![SW4 금속 다리 네 곳에 1부터 4까지 번호를 붙인 사진](assets/build-log/sw4-probes.jpg) |
| J11과 주변 부품의 번호는 전원 경로를 조사하려고 매긴 것이다. 릴레이 선은 버튼으로 간다. | 1~4는 측정 후보 네 곳이다. 전원을 분리한 상태에서 여섯 조합을 재고, 누를 때만 연결되는 두 곳을 찾는다. |

![스위치마다 확인한 두 접점에 가는 전선을 한 가닥씩 붙이는 납땜 계획도](assets/build-log/solder-plan.png)

버튼 하나에 두 가닥씩, 총 네 가닥을 연결하는 설계다. 풍속을 올리는 버튼의 두 접점은 릴레이의 **COM1·NO1**, 내리는 버튼은 **COM2·NO2**로 이어진다. 기존 버튼도 계속 손으로 누를 수 있게 두 스위치를 각각 병렬로 연결한다.

![노트북에서 쿨링패드 USB 허브를 거쳐 외부 릴레이로 명령을 보내는 배선도](assets/build-log/relay-wiring.png)

노트북이 USB로 명령을 보내면 릴레이가 해당 접점을 약 0.15초 동안 이어 준다. 쿨링패드 기판에서는 손으로 버튼을 한 번 누른 것과 같은 입력을 받도록 설계했다.

<!-- RELAY_RESULT: 실측 후 버튼 대응, 실제 접점 번호, 납땜 사진과 표시창 전후 값을 기록한다. -->
**현재 단계** · 분해와 배선 설계까지 마쳤다. SW4·SW5 중 어느 쪽이 풍속을 올리는지, 실제로 어느 두 다리에 선을 붙일지, 표시창이 한 단계씩 바뀌는지는 실물 시험에서 확인할 항목이다. [측정 순서와 시험 기록표](https://snoopuppy582.github.io/physical-computing-twin/v10-button-guide.html#bench)

## 3. 사용법

### 보드 없이 체험하기

[시뮬레이션 열기](https://snoopuppy582.github.io/physical-computing-twin/cooler.html?mode=demo#room=moon-2026-proposal) · ESP32, 카메라, USB 릴레이, MQTT 브로커 없이 동작한다.

1. **냉각**에서 **온도에 따라 자동**을 선택하고 **빌드 → 대기**를 누른다. 기본 설정에서 모의 CPU 온도가 88°C에서 48°C로 내려가면 가상 팬은 100%에서 35%로 바뀐다.
2. **화면 각도**에서 슬라이더를 움직여 **현재 각도 저장**을 누른다. 각도를 바꾼 뒤 **저장한 경사로 맞추기**를 누르고 2초 뒤 LED 표시를 확인한다.
3. **기록**에서 최근 1분의 온도·경사 그래프와 세션의 평균·최고 온도, 기준 이상 누적 시간, 각도 이탈·복귀 횟수를 확인한다. 최근 변화는 6건까지 보인다.

### 실제 책상에서 사용하기

[실시간 트윈 열기](https://snoopuppy582.github.io/physical-computing-twin/cooler.html#room=moon-2026-proposal) · ESP32 시작 파일 [`esp32/environment/main.py`](esp32/environment/main.py) · [센서 발행 코드](esp32/environment/workspace_runtime.py)

<!-- IMU_MOUNT: 센서 방향과 덮개 고정, ESP32 연결이 함께 보이는 실물 사진 한 장을 이곳에 넣는다. -->
1. **센서 부착** · MPU6050을 화면 뒷면에 평평하게 고정한다. X축은 힌지와 나란히, Y축은 화면 위쪽, Z축은 덮개 바깥쪽을 향하게 한다. [보드 구성과 설치 순서](esp32/environment/README.md)
2. **시작** · 보드에 등록한 2.4GHz Wi-Fi를 켜고 ESP32-S3에 USB 전원을 연결한다. Python 3가 설치된 Windows에서 [MSI 온도 제어판.cmd](desktop/cooler/MSI%20온도%20제어판.cmd)를 더블클릭하고 실행 창을 유지한다.
3. **화면 각도** · **이 노트북 연결**을 누른다. **실시간 IMU**가 뜨면 덮개를 움직여 숫자와 3D 화면이 같은 방향으로 변하는지 확인한다. 편한 위치에서 1초간 멈추고 **현재 각도 저장**을 누른다. 화면을 움직였다가 저장한 경사에 맞춘 뒤 2초 후 실제 초록 LED를 확인한다. [ESP32 실시간 점검.cmd](desktop/cooler/ESP32%20실시간%20점검.cmd)로 수신 순번과 측정값 갱신도 확인할 수 있다.
4. **온도 확인** · **냉각 → 이 노트북 온도 연결**을 누른다. 이 PC에서는 CPU는 `LaptopDiagnosticsCPU`의 기록에서, NVIDIA GPU는 `nvidia-smi`에서 읽는다. 두 값 모두 노트북의 온도다.
5. **실물 풍속 제어** · 배선 검증 후 PC용 Chrome 또는 Edge에서 **실물 쿨링패드 → USB 포트 선택**으로 LCUS-2를 고른다. **실물 제어 켜기**를 누르고 수동으로 한 단계씩 올리고 내리며 쿨러 표시창을 확인한다. 이후 **노트북 온도로 실물 자동 조절**을 별도로 켠다. 종료할 때는 연결을 해제한다.

6. **기록 저장** · 실시간 모드에서 **기록 → CSV 저장**으로 세션 전체의 USB 명령 전송 시각을 내려받는다. [최저 풍속과 자동 조절 비교 방법](desktop/cooler/compare_runs.md)에 따라 같은 작업을 10분씩 실행하면 두 온도 곡선을 겹쳐 볼 수 있다.
7. **자세 관찰(선택)** · 강의실에서는 **다른 장소**로 전환하고 노트북 웹캠을 정면에 둔다. **1/3대 관측 · 정면**을 확인한 뒤 휴대폰으로 측면 QR을 열고 귀부터 골반까지 보이게 세운다. 각 브라우저가 관절을 추정하고 휴대폰은 WebRTC 데이터 채널로 좌표를 보낸다. 사선 카메라는 선택 사항이다.

## 4. 구조와 판정 기준

| 파일 | 하는 일 |
| --- | --- |
| [cooler.html](cooler.html) · [desk-app.mjs](desk-app.mjs) · [desk-mode.mjs](desk-mode.mjs) | 3D 장면과 도구를 한 화면에 배치하고 실시간과 시뮬레이션을 구분한다. |
| [workspace-room.mjs](workspace-room.mjs) · [workspace-desk-device.mjs](workspace-desk-device.mjs) · [workspace-desk-pick.mjs](workspace-desk-pick.mjs) | 책상과 의자를 불러오고 노트북 화면과 팬을 움직인다. 클릭한 물체에 맞춰 도구를 연다. |
| [workspace-v10.mjs](workspace-v10.mjs) · [workspace-viewer.mjs](workspace-viewer.mjs) | 왼쪽 MSI 화면에 온도를 그리고 쿨링패드의 팬과 전면 표시부를 갱신한다. |
| [desktop/cooler](desktop/cooler/) · [cooler-thermal.mjs](cooler-thermal.mjs) | 노트북의 최신 온도와 보드 경사를 웹에 전달하고 가상 팬 출력을 계산한다. |
| [desk-usb.mjs](desk-usb.mjs) · [desk-history.mjs](desk-history.mjs) | Web Serial로 릴레이를 제어하고 온도, 각도와 USB 명령을 세션에 기록한다. |
| [main.py](esp32/environment/main.py) · [workspace_runtime.py](esp32/environment/workspace_runtime.py) · [workspace_angle.py](esp32/environment/workspace_angle.py) | ESP32에서 가속도를 경사로 변환하고 기준을 저장한다. 각도와 LED 상태를 발행한다. |
| [workspace-panel.mjs](workspace-panel.mjs) · [workspace-angle.mjs](workspace-angle.mjs) | 화면 각도와 명령 응답을 표시한다. 자세 탭에서는 카메라를 선택해 사용자 움직임을 볼 수 있다. |

### 어떤 신호가 오가나

| 방향 | MQTT 토픽 또는 연결 방식 |
| --- | --- |
| ESP32 → 화면 각도 | `khu/pcomp/environment-202611300001/v1/angle` · 초당 약 5회 경사, 기준각, LED 상태, 명령 응답을 보낸다. |
| 화면 각도 → ESP32 | `khu/pcomp/environment-202611300001/v1/reference/set` · 기준 저장·삭제·LED 제어 복귀 명령을 보낸다. |
| 가상 팬 제어판 ↔ 3D 장면 | `physical-computing-twin/snoopuppy582/cooler-v1/moon-2026-proposal/` 뒤에 명령은 `command`, 적용 응답은 `status`를 붙인다. |
| 노트북 → 실물 쿨링패드 | 브라우저에서 USB 릴레이로 직접 보낸다. CH1은 풍속을 올리고 CH2는 내리도록 설계했다. |

- **냉각** · 기본 기준은 75°C다. 가상 팬은 기준 이상에서 100%, 기준보다 3°C 이상 낮아지면 35%로 전환한다. 중간 구간은 직전 출력을 유지한다. 실물은 올림과 복귀 각각에 5초 유지 조건을 적용한다.
- **화면 경사** · 수직을 0°로 두고 중력을 기준으로 계산한다. 기준각과의 차이가 ±3° 이내에서 2초간 유지되고 센서가 안정되면 초록 LED를 켠다. 화면과 키보드 사이의 각도를 직접 재지는 않는다.
- **기록** · 약 1초마다 확인한 값으로 통계를 낸다. CPU와 GPU 중 하나라도 기준 이상인 시간을 합산하고 같은 시각의 표본은 평균에 한 번만 넣는다. 수신 공백을 건너뛰며 새로고침하거나 실시간과 시뮬레이션을 전환하면 기록이 초기화된다.

### 공간과 모델 출처

- [책상과 의자 SPZ](assets/desk/credits.txt) · 집에서 직접 스캔했다. 모니터 화면을 지우고 의자 중심 약 1.6m 범위를 잘라 `room-no-chair.spz`와 `chair.spz`로 분리했다. 정면과 거울 시점에서는 인물을 가리는 방 스캔을 숨긴다.
- 왼쪽 MSI 노트북의 가로 **약 33cm**를 모델 폭에 반영했다. 검은 키보드와 V10 Pro 앞판을 기준으로 화면 회전축과 팬을 배치했다. 보이지 않는 내부 팬 위치와 깊이는 추정치다.
- [사용자 모델 GLB](assets/human/README.md) · met4citizen이 TalkingHead에 공개한 MPFB 모델(CC0)을 웹용으로 경량화했다. [자세 참고 그림](assets/ergonomics/README.md) · [작업 소리](assets/audio/credits.txt)
- 기판 사진은 직접 분해하며 촬영했다. 비교 지점과 배선 그림은 [V10 Pro 작업 안내서](v10-button-guide.html)에서 가져왔다.

## 5. 알려진 한계와 짝 피드백

가상 팬의 %는 3D에 적용한 출력이다. USB 기록으로는 명령을 보낸 시점까지 알 수 있고, 실제 풍속 변화는 쿨러 표시창에서 확인해야 한다. 탭이 숨겨지거나 온도 입력이 끊기면 실물 자동 조절을 보류한다. 냉각 전후의 온도 차이는 아직 같은 작업 조건에서 비교하지 않았다.

CPU 원본 기록의 간격은 약 2초다. 웹에서 더 자주 확인해도 새 온도 측정이 빨라지지는 않는다. 화면 부착 상태에서 3D가 1초 안에 반응하는지는 현장에서 확인한다.

**짝 피드백으로 고친 점**<br>
1차에 장비 없이 동작을 확인하기 어렵다는 의견을 받아 냉각을 첫 화면에 두고 온도와 경사 슬라이더를 넣었다.<br>
2차에는 팬의 위치와 열 상태가 모호하다고 해서 왼쪽 MSI와 V10 Pro를 한 장면에 맞추고 화면에 온도와 색을 표시했다.<br>
3차에는 시야를 가리는 스캔을 시점별로 숨기고 자세를 마지막 탭으로 옮겼다. 재촬영은 기존 스캔을 활용해 보류했고, 제안받은 냉각 비교는 배선 검증을 기다리며 분석 도구까지 준비했다.

## 6. 생성형 AI 사용 내역

OpenAI Codex와 함께 기판 사진에서 버튼과 커넥터를 구분하고, 멀티미터로 확인할 지점과 USB 릴레이 배선 계획을 그림으로 정리했다.<br>
3D 장면과 제어판을 통합하고 ESP32 경사 처리, 냉각 조건, 장비 없는 시뮬레이션을 구현할 때 코드 작성과 테스트에 활용했다.<br>
기록한 CPU 온도에 네 가지 제어 규칙을 적용하는 분석과 발표 자료, README 작성에도 Codex를 썼다. 실제 버튼 접점과 풍속 변화는 실물로 확인한다.

---

[카메라 설정과 테스트 방법 · 이전 수업 과제](ARCHIVE.md)
