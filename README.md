# 실감피지컬컴퓨팅

## 노트북 사용 환경 통합 관리 시스템

[사용자 화면](https://snoopuppy582.github.io/physical-computing-twin/cooler.html#room=moon-2026-proposal)에서 내 책상과 의자, 작업 중인 사람, 노트북과 가상 팬을 한 장면으로 본다. **제어판**을 누르면 같은 방의 설정이 새 탭에서 열린다. 두 창을 나란히 두고 쓸 수 있다.

| 제어판에서 할 일 | 사용자 화면에 보이는 변화 |
| --- | --- |
| **카메라와 의자**에서 웹캠을 켠다. 의자도 추적하려면 카메라를 고정하고 보이는 등받이 무늬를 골라 기준을 저장한다. | 3D 인체가 상체와 양팔을 따라 움직인다. 스켈레톤으로 전환할 수 있다. 의자는 등받이 무늬의 크기 변화로 앞뒤 위치를 추정한다. |
| **화면 각도**에서 **이 노트북 연결**을 누른다. 화면 뒤에 붙인 IMU로 편한 경사를 저장한다. | 책상 위 노트북 화면이 기울어진다. Windows에서 받은 덮개 열림·닫힘과 IMU에서 잰 화면 경사를 따로 표시한다. |
| **냉각**에서 이 노트북의 온도를 연결하고 팬 강화 기준을 정한다. | CPU와 GPU 온도가 표시되고, MQTT로 수신한 출력에 따라 가상 팬이 돈다. 실물 팬은 아직 연결 전이다. |
| **작업 소리**에서 시냇물이나 각도 확인음을 켠다. | 사용자 화면에 현재 소리 상태가 표시된다. 소리는 제어판 한 곳에서 재생한다. |

카메라와 센서 정보는 같은 컴퓨터의 같은 브라우저 프로필에서 두 페이지를 열고 같은 방 번호를 사용할 때 공유된다. 웹캠 원본은 제어판에만 남는다. 팔이나 등받이가 가려지면 새 위치를 정할 수 없고, 카메라에 보이지 않는 다리는 기본 착석 자세를 유지한다. 3D 장면은 제어판 연결 전에도 열 수 있다.

MSI에서 온도와 덮개 상태를 읽으려면 [MSI 온도 제어판.cmd](desktop/cooler/MSI%20온도%20제어판.cmd)를 먼저 실행한다. 덮개 상태는 Windows가 알려 주며, 연속적인 경사는 화면 뒤 MPU6050이 읽는다. [부착 방향과 보드 설정](esp32/environment/README.md)

[제어판 바로가기](https://snoopuppy582.github.io/physical-computing-twin/twin-control.html?view=workspace#room=moon-2026-proposal) · [인체 모델 출처](assets/human/README.md) · [책상 스캔](assets/desk/credits.txt) · [시냇물 녹음 출처](assets/audio/credits.txt)

### 두 창의 연동 시험

이 폴더에서 `python -m http.server 8000`을 실행한 뒤 Playwright와 Chromium이 설치된 터미널에서 `node tests/workspace-pair.cjs http://127.0.0.1:8000/`을 실행한다. 시험은 실제 사용자 화면과 제어판을 열고 브리지 입력을 바꿔 본다. `--broker`를 추가하면 별도의 시험용 방에서 가상 팬의 공개 MQTT 통신도 확인한다.

양손이 보이는 정면 사진 두 장으로 인체 추적도 반복해서 시험할 수 있다. `node tests/workspace-pose-pair.cjs http://127.0.0.1:8000/ down.jpg up.jpg`는 제어판에 두 자세를 차례로 입력하고, 사용자 화면의 3D 손목이 양쪽 모두 머리 위로 올라갔다가 내려오는지 확인한다.

## 지난 과제 · FLIGHT / 비행 자세 제어

[비행기 장면](https://snoopuppy582.github.io/physical-computing-twin/flight.html) · [휴대폰 제어 화면](https://snoopuppy582.github.io/physical-computing-twin/phone.html) · [제작 정보·에셋 출처](https://snoopuppy582.github.io/physical-computing-twin/flight-credits.html)

스마트폰의 방향 센서 → MQTT 브로커 → Three.js 비행기 장면. 컴퓨터에 표시된 QR을 휴대폰으로 열고 **센서 시작 → 기준 자세 설정**을 누른 뒤 휴대폰을 기울인다. 두 기기가 인터넷에 연결되어 있으면 같은 Wi-Fi에 있을 필요는 없다.

교수님이 제공한 Week 07의 `phone-pose.html`, `mqtt-pose-twin.html`을 바탕으로 QR 연결, 기준 자세 설정, GLB 비행기·HDR 하늘, 수신 상태와 왕복 지연 표시를 추가했다. PC 제어판의 슬라이더도 실제 MQTT 브로커를 통한다.

## 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 사용자용 3D 트윈. 과거 LMS 링크는 해당 실습으로 이동 |
| `flight.html` | 비행기 장면, QR 연결과 상태 표시 |
| `phone.html` · `phone.js` | 휴대폰 센서 발행기와 PC 직접 조작 |
| `flight.js` | Three.js 장면·기체 자세 보간 |
| `flight-core.mjs` | 연결 번호, 기준 자세 계산, 페이로드 검증 |
| `flight-mqtt.mjs` | MQTT 연결·발행·구독·왕복 지연 측정 |
| `assets/flight/` | Airplane GLB · 1K 하늘 HDR |
| `vendor/` | 고정 버전 Three.js · MQTT.js · QR 라이브러리와 라이선스 |

브로커는 EMQX이며, 연결 문제 시 PC의 연결 정보에서 다시 연결할 수 있다. 연결 번호마다 별도 토픽을 사용한다. 공개 브로커에는 자세·순번·지연 측정 메시지만 보내며, 계정이나 비밀번호를 코드에 넣지 않는다. 연결 번호는 토픽을 구분하며 인증 수단은 아니다.

휴대폰의 센서 각도는 입력 경계에서 쿼터니언으로 바꾼다. 기준 자세의 역쿼터니언과 현재 자세를 곱해 상대 회전을 계산하고, 정규화한 `qx·qy·qz·qw`를 MQTT로 전송한다. 컴퓨터는 수신한 쿼터니언을 기체의 목표 자세로 바로 사용하며 SLERP로 보간한다. 축별 각도 제한과 오일러각을 통한 제어 경로는 없다.

오일러각(YXZ)은 계기 숫자와 휴대폰 자세계 표시에만 사용한다. 수직 자세나 ±180° 경계에서 표시 각도의 표현이 달라질 수 있지만, 이 값은 기체 제어에 다시 입력하지 않는다. PC 제어판은 각 축의 회전 속도(°/s)를 쿼터니언에 누적한다. 슬라이더를 0으로 두거나 ‘회전 멈춤’을 누르면 현재 자세를 유지하고, ‘수평으로’는 기준 자세로 돌아간다.

프로토콜 버전은 2이며 토픽은 `khu/pcomp/flight-<연결 번호>/v2/pose`다. 예시 메시지는 `{"v":2,"qx":0,"qy":0,"qz":0,"qw":1,"source":"sensor","device":"sender-example","seq":1,"t":0}` 형식이다. 네 성분이 모두 있는 유효한 회전만 수신하고, 기존 각도 메시지·0 벡터·잘못된 값·중복 순번은 거부한다. `q`와 `-q`가 같은 회전을 나타내는 특성도 처리한다.

발행 주기는 100ms이며, 화면 전환이나 전송 중지 시 휴대폰의 센서 발행을 중단한다. 컴퓨터는 마지막 수신 자세를 유지하고 신호 중단을 표시한다. **10초 측정 버튼은 메시지 수신을 세는 타이머이며 영상을 녹화하지 않는다.**

## 실행과 확인

GitHub Pages의 HTTPS 주소에서 실행한다. 휴대폰 센서는 보안 연결과 브라우저 권한이 필요하다. PC 장면은 이 폴더에서 `python -m http.server 8765`를 실행하고 `http://localhost:8765/flight.html`로도 확인할 수 있다.

정적 파일·회전 계산·메시지 검증·휴대폰 제어 로직은 코드 테스트로 확인한다. 브로커 통신 검증과 실제 휴대폰 센서·브라우저 렌더링 검증은 별개이며, 최종 촬영 전에 휴대폰으로 연결해 기체 반응을 확인한다.

## 지난 과제

- [9월 20일 · 스플랫 + 메시](https://snoopuppy582.github.io/physical-computing-twin/week03.html): 카페 스플랫과 방문 모델의 10초 시뮬레이션.
- [9월 13일 · 개념화·모델링·스캔](https://snoopuppy582.github.io/physical-computing-twin/week02.html)
