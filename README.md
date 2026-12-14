# DESK TWIN · 게임 개발자의 책상

2026-2 실감피지컬컴퓨팅 텀프로젝트 · 소프트웨어융합학과 문건호

**[장비 없이 체험하기](https://snoopuppy582.github.io/physical-computing-twin/cooler.html?mode=demo#room=moon-2026-proposal)**　·　[실시간 트윈](https://snoopuppy582.github.io/physical-computing-twin/cooler.html#room=moon-2026-proposal)　·　[ESP32 발행기](esp32/environment/main.py)　·　[소스 변경 이력](https://github.com/snoopuppy582/physical-computing-twin/commits/main/)

[![직접 스캔한 책상 위 MSI 노트북과 V10 Pro, 모의 빌드 시 CPU 92°C와 목표 3,500 RPM이 표시된 냉각 제어판](assets/desk/desk-twin-current.png)](https://snoopuppy582.github.io/physical-computing-twin/cooler.html?mode=demo#room=moon-2026-proposal)

*시뮬레이션에서 ‘빌드’를 선택한 화면입니다. 이미지를 누르면 직접 온도와 화면 각도를 바꿔 볼 수 있습니다.*

**[YouTube 시연 영상 · 1분 44초](https://youtu.be/glb-rHrXVR0)**　·　**[MP4 직접 재생](https://snoopuppy582.github.io/physical-computing-twin/media/desk-twin-demo.mp4)**

[00:04 센서 부착](https://snoopuppy582.github.io/physical-computing-twin/media/desk-twin-demo.mp4#t=4)　·　[00:30 냉각 조절](https://snoopuppy582.github.io/physical-computing-twin/media/desk-twin-demo.mp4#t=30)　·　[00:56 덮개와 3D 화면](https://snoopuppy582.github.io/physical-computing-twin/media/desk-twin-demo.mp4#t=56)　·　[01:40 작업 기록](https://snoopuppy582.github.io/physical-computing-twin/media/desk-twin-demo.mp4#t=100)

[사용법](#3-사용법) · [구조와 판정 기준](#4-구조와-판정-기준) · [짝 피드백과 개선 내용](#5-알려진-한계와-짝-피드백)

## 1. 무엇을 만들었나

언리얼 엔진으로 게임을 빌드하다 보면 CPU 온도가 90°C를 넘기도 합니다. 매번 온도를 확인하기 어려워 쿨링패드를 아예 최고 속도로 켜 두곤 했습니다.<br>
노트북을 다시 펼칠 때마다 편했던 화면 각도를 찾는 일도 반복됐습니다.<br>
그래서 집에서 쓰는 책상을 직접 스캔하고, 그 위에 실제 MSI 노트북과 V10 Pro 쿨링패드의 움직임을 재현했습니다.<br>
CPU 온도에 맞춰 풍속을 조절하고, 덮개가 저장해 둔 각도로 돌아오면 빛과 소리로 알려 주는 디지털 트윈입니다.

## 2. 실생활에서 무엇이 편해지나

### 주기능 1 · 빌드 중 냉각 자동 조절

**빌드를 시작하거나 마칠 때마다 작업을 멈추고 쿨링패드 버튼을 누를 필요가 없습니다.**

노트북에서 CPU 온도를 읽고 여섯 단계 중 목표를 고릅니다. USB 릴레이가 V10 Pro의 올림·내림 버튼을 대신 눌러 한 번에 100 RPM씩 맞춥니다. 작업이 끝나면 **기록**에서 온도와 팬 설정이 언제 바뀌었는지 함께 볼 수 있습니다.

### 주기능 2 · 내게 편한 화면 각도 찾기

**노트북을 다시 펼칠 때 초록불을 보고 멈추면 어제 쓰던 화면 각도를 찾을 수 있습니다.**

덮개에 붙인 MPU6050이 기울기를 읽으면 3D 노트북 화면도 같은 방향으로 움직입니다. 웹에서 **현재 각도 저장**을 누르면 ESP32가 기준을 기억합니다. 저장한 각도에 가까워지면 보드에 초록불이 켜지고, 확인음을 켜 두면 복귀 후 한 번 울립니다.

> **선택 기능**　[자세 탭](ARCHIVE.md)에서는 카메라로 작업 중 목과 허리의 기울기를 확인할 수 있습니다. 냉각과 화면 각도 기능은 카메라 없이 쓸 수 있습니다.

## 3. 사용법

### 장비 없이 먼저 체험하기

[시뮬레이션 열기](https://snoopuppy582.github.io/physical-computing-twin/cooler.html?mode=demo#room=moon-2026-proposal) · ESP32, MQTT 브로커, USB 릴레이, 카메라가 필요 없습니다. 실물로 명령을 보내지 않습니다.

1. **냉각**에서 **빌드**를 누릅니다. CPU가 92°C로 바뀌면 목표는 3,500 RPM이 됩니다. **대기**를 누르고 5초 이상 기다리면 1,400 RPM으로 내려갑니다.
2. **화면 각도**에서 슬라이더로 각도를 정하고 **현재 각도 저장**과 **복귀 확인음 켜기**를 선택합니다. 5° 이상 움직여 잠시 기다린 뒤 **저장한 경사로 맞추기**를 누릅니다. LED 표시가 바로 초록색으로 바뀌고 2초 뒤 확인음이 납니다.
3. **기록**에서 최근 1분의 온도·팬 설정·경사 그래프를 봅니다. 기록을 시작한 뒤의 평균 설정, 최대 설정 유지 시간, 목표 변경 횟수와 각도 이탈·복귀 횟수도 확인할 수 있습니다.

### 실제 장비 부착

| V10 Pro 내부 | 노트북 덮개 뒤쪽 |
| --- | --- |
| [![케이스에 고정한 USB 릴레이와 팬을 피해 가장자리를 따라 정리한 파란 배선](assets/build-log/relay-installed.jpg)](assets/build-log/relay-installed.jpg) | [![흰색 노트북 덮개 모서리에 고정한 MPU6050과 케이블](assets/build-log/lid-sensor.jpg)](assets/build-log/lid-sensor.jpg) |
| 글루건으로 릴레이를 고정하고, 팬에 전선이 닿지 않게 케이스 가장자리를 따라 정리했습니다. | 센서가 덮개와 함께 움직이도록 뒷면에 고정하고 X축을 힌지와 나란히 맞췄습니다. 사진의 빨간불은 센서 전원등입니다. |

### 실물로 실행하기

[등록한 트윈 주소](https://snoopuppy582.github.io/physical-computing-twin/cooler.html#room=moon-2026-proposal) · [ESP32 시작 파일 `esp32/environment/main.py`](esp32/environment/main.py) · [MQTT 발행 코드](esp32/environment/workspace_runtime.py)

1. **ESP32 전원과 Wi-Fi**　[보드 설치 안내](esp32/environment/README.md)에 따라 2.4 GHz Wi-Fi를 켜고 ESP32-S3에 전원을 연결합니다.
2. **온도 제어판 실행**　Windows에서 [MSI 온도 제어판.cmd](desktop/cooler/MSI%20온도%20제어판.cmd)를 실행하고 열리는 페이지를 Chrome이나 Edge에서 사용합니다.
3. **기준각 저장**　**화면 각도 → 이 노트북 연결**을 누릅니다. 편한 각도에서 1초간 멈춘 뒤 **현재 각도 저장**을 누릅니다.
4. **자동 냉각 시작**　쿨링패드를 켜고 **냉각** 탭에서 현재 표시창 RPM을 입력한 뒤 **노트북 온도와 쿨링패드 연결**을 누릅니다. 처음 연결할 때 릴레이의 CH340 포트를 선택하면 자동 조절이 시작됩니다.

<details>
<summary>세부 조작 · 수동 제어 및 재동기화 방법</summary>

- **실행 환경**　이 수집기는 제 MSI의 CPU 온도 기록과 Windows에 저장한 MQTT 계정을 사용합니다. 다른 PC에서는 위의 시뮬레이션으로 먼저 체험할 수 있습니다.
- **초기 RPM을 비워 두고 연결할 때**　올림 32회로 3,500 RPM에 맞춘 뒤 온도 기준에 따라 자동 조절합니다.
- **수동 조절**　방향키 `↑`·`→`는 올림, `↓`·`←`는 내림이며 **자동**을 누르면 온도 제어가 다시 시작됩니다.
- **재동기화 및 종료**　실물 버튼을 따로 눌렀다면 연결을 해제하고 표시값을 다시 입력합니다. 종료 전 **기록**에서 USB 명령 CSV를 저장하고 **연결 해제**를 누릅니다.

</details>

## 4. 구조와 판정 기준

| 구성 | 파일과 역할 |
| --- | --- |
| 트윈 화면 | [cooler.html](cooler.html), [desk-app.mjs](desk-app.mjs), [desk-mode.mjs](desk-mode.mjs)에서 실시간과 시뮬레이션을 구분하고 3D 물체 선택에 맞춰 탭을 엽니다. |
| 공간과 장치 | [workspace-room.mjs](workspace-room.mjs)는 방과 의자 스캔을 배치합니다. [노트북](workspace-desk-device.mjs)과 [쿨링패드](workspace-v10.mjs)는 덮개, 팬, 표시창을 갱신합니다. |
| 각도 측정과 제어 | [workspace_runtime.py](esp32/environment/workspace_runtime.py)가 센서값과 응답을 발행하고 [workspace_angle.py](esp32/environment/workspace_angle.py)가 경사와 기준 일치를 판정합니다. [웹](workspace-angle.mjs)과 [로컬 연결 프로그램](desktop/cooler/angle_gateway.py)이 값을 받습니다. |
| 온도와 냉각 | [sensors.py](desktop/cooler/sensors.py)가 CPU 기록과 GPU 온도를 읽습니다. [desk-rpm.mjs](desk-rpm.mjs)가 목표를 정하고 [전송 코드](desk-cooling-worker.mjs)가 Web Serial로 USB 릴레이를 제어합니다. |
| 기록과 자세 | [desk-history.mjs](desk-history.mjs)가 시간별 변화와 통계를 기록합니다. [자세 추정](workspace-vision.mjs)과 [인체 모델](workspace-human.mjs)이 카메라에서 찾은 관절을 화면에 반영합니다. |

### 센서와 트윈이 주고받는 신호

| 방향 | MQTT 토픽 | 내용 |
| --- | --- | --- |
| ESP32 → 트윈 | `khu/pcomp/environment-202611300001/v1/angle` | 약 0.2초마다 경사, 기준각, LED 상태와 명령 처리 결과를 보냅니다. |
| 트윈 → ESP32 | `khu/pcomp/environment-202611300001/v1/reference/set` | 기준각 저장·삭제, LED 제어 복귀를 요청합니다. |

각도는 EMQX를 통해 주고받습니다. 토픽의 숫자는 보드 연결 번호이며 트윈 주소의 방 이름과 구분됩니다. 저장 요청의 ID와 보드가 돌려준 응답 ID를 대조합니다. 냉각은 노트북에서 USB 릴레이로 직접 제어합니다. CH1은 내림, CH2는 올림입니다.

### 냉각과 화면 각도는 언제 바뀌나

| CPU 온도 | 목표 설정 |
| --- | ---: |
| 40°C 미만 | 700 RPM |
| 40°C 이상 55°C 미만 | 1,400 RPM |
| 55°C 이상 70°C 미만 | 2,100 RPM |
| 70°C 이상 80°C 미만 | 2,500 RPM |
| 80°C 이상 90°C 미만 | 3,000 RPM |
| 90°C 이상 | 3,500 RPM |

- **냉각**은 CPU만 기준으로 삼습니다. 처음과 90°C 이상에서는 목표를 바로 정합니다. 그 외에는 같은 방향의 변화가 5초간 이어져야 바꾸고, 내릴 때는 3°C 여유를 둡니다. 예를 들어 80°C에서 3,000으로 올렸다면 77°C 이하로 5초간 내려가야 낮춥니다. CPU 값이 3.5초 넘게 갱신되지 않으면 자동 명령을 보류합니다.
- **화면 각도**는 수직을 0°로 봅니다. 기준 미저장은 파랑, 기준 밖은 빨강, 기준 ±3° 안은 즉시 초록, 센서 오류는 노랑입니다. 기준에서 5° 이상 벗어난 상태를 0.2초 이상 관측한 뒤 돌아와 2초간 안정되면 확인음이 한 번 납니다.

### 확인한 결과

- **화면 각도**　실제 센서를 연결했을 때 웹의 측정값과 3D 덮개 각도가 모두 17.6°였습니다. 저장한 기준은 17.5°였고 보드가 보낸 LED 상태는 초록색이었습니다.
- **쿨링패드**　Python으로 USB 릴레이에 올림 32회를 보내 약 16.7초 뒤 표시창에서 3,500을 확인했습니다. 이어 CPU 49°C에서 내림 21회를 보내 1,400을 확인했습니다.
- **시연 영상**　덮개를 움직이면 화면의 기울기와 3D 노트북이 함께 바뀝니다. 마지막 기록 화면에는 각도 이탈과 복귀가 각각 2회, USB 명령 전송이 수동 19회와 자동 6회로 남았습니다.
- **기록 재생**　두 시간 동안 측정한 CPU 온도 3,570개를 썼습니다. 즉시 바꿀 때보다 목표 변경은 **350회에서 23회**로 줄었지만, 최대 설정 유지 시간은 **3분 7초에서 4분 41초**로 늘었습니다. [제작 사진과 비교 방법](BUILD.md)

### 공간과 모델 출처

- [방과 의자 SPZ](assets/desk/credits.txt)는 집에서 제가 사용하는 책상을 직접 스캔했습니다. 모니터 화면을 지우고 방과 의자를 분리했습니다. 원래 벽과 바닥은 유지하고, 시야를 가리는 부분은 시점에 따라 숨깁니다.
- MSI 노트북과 V10 Pro는 직접 촬영한 실물 사진과 약 33cm인 노트북 폭을 기준으로 코드로 모델링했습니다. 덮개의 회전축과 팬 위치를 맞췄고, 가려진 부품의 깊이는 추정했습니다.
- [인체 GLB](assets/human/README.md)는 met4citizen의 TalkingHead에 공개된 MPFB 모델(CC0)을 웹용으로 경량화했습니다. [자세 참고 그림](assets/ergonomics/README.md)과 [오디오](assets/audio/credits.txt)의 출처도 함께 기록했습니다.

## 5. 알려진 한계와 짝 피드백

### 짝이 사용해 보고 알려 준 점

| 회차 | 받은 피드백 요약 | 반영한 내용 |
| --- | --- | --- |
| 1차 | 장비가 없으면 온도에 따라 팬이 바뀌는지 확인하기 어렵다. | [시뮬레이션](https://snoopuppy582.github.io/physical-computing-twin/cooler.html?mode=demo#room=moon-2026-proposal)에 온도와 각도 슬라이더를 넣었습니다. **빌드 → 대기**를 눌러 목표 풍속이 달라지는 과정을 볼 수 있습니다. |
| 2차 | 팬만 보면 어느 노트북을 식히는지, 지금 얼마나 뜨거운지 알기 어렵다. | 왼쪽 MSI 바로 아래에 V10 Pro를 배치하고 3D 노트북 화면에 온도와 상태 색을 표시했습니다. |
| 3차 | 방 스캔이 사람을 가리고 자세 화면에 묻혀 냉각과 각도 조절을 찾기 어렵다. | 시점별로 시야를 가리는 부분을 숨겼습니다. **냉각**을 첫 화면으로, **화면 각도**를 두 번째로 두고 **자세**는 마지막 탭으로 옮겼습니다. |

**보류한 제안**　방을 다시 스캔하면 노트북과 팬 위치를 다시 맞춰야 해서 기존 스캔을 살렸습니다. 고정 풍속과 자동 조절의 냉각 효과는 같은 작업 부하에서 비교해야 하므로 실측을 후속 실험으로 남겼습니다.

### 측정의 한계

웹의 팬 설정은 처음 입력한 값과 전송한 명령으로 추정합니다. 실물 버튼을 따로 누르거나 명령이 누락되면 표시창과 어긋날 수 있습니다. 이때는 연결을 해제한 뒤 표시창 값을 다시 입력합니다. 목표 변경이 줄어든 결과만으로 실제 회전수나 소음, 온도 하락 폭을 알 수는 없습니다.

## 6. 생성형 AI 사용 내역

OpenAI Codex에 직접 촬영한 기판 사진을 보여 주고 버튼 접점을 확인할 순서와 [배선 안내 그림](v10-button-guide.html)을 함께 만들었습니다.<br>
Codex로 3D 모델 배치, ESP32 기울기 처리, USB 제어와 시뮬레이션 코드를 작성하고 테스트했습니다.<br>
CPU 기록에 세 가지 규칙을 적용하는 분석 코드와 문서 초안에도 Codex를 사용했습니다. 실물 사진과 방 스캔은 직접 촬영했고 대표 이미지는 실행 화면을 캡처했습니다.
