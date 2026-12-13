# ESP32-S3 · 화면 기울기와 기준각 LED

[DESK TWIN](../../README.md) · [보드의 main.py](main.py) · [MQTT 발행 코드](workspace_runtime.py) · [기울기 계산과 LED 조건](workspace_angle.py)

## 이미 설정한 보드 점검하기

쿨링패드와 USB 릴레이 없이 진행할 수 있다. ESP32는 2.4GHz Wi-Fi로 접속해 MQTT로 측정값을 보낸다. USB는 전원 공급과 프로그램 설치에 사용한다.

1. MPU6050을 노트북 화면 뒷면에 평행하게 고정한다. X축은 힌지와 나란히, Y축은 화면 위쪽, Z축은 덮개 바깥쪽을 향하게 둔다. 케이블은 힌지와 떨어뜨린다.
2. 보드에 등록한 Wi-Fi를 켜고 ESP32-S3를 USB에 연결한다. 센서를 잠시 가만히 둔다.
3. 이 프로젝트에 사용한 Windows 노트북에서 [MSI 온도 제어판.cmd](../../desktop/cooler/MSI%20온도%20제어판.cmd)를 실행한다. **실시간 → 화면 각도 → 이 노트북 연결**을 선택한다. 다른 PC에서는 **EMQX 직접 연결**을 열고 본인의 브로커 정보와 보드 연결 번호를 입력한다.
4. **실시간 IMU**가 뜨면 덮개를 천천히 뒤로 젖힌다. 수직이 0°이고, 위쪽을 뒤로 젖히면 값이 커진다. 3D 노트북의 화면이 같은 방향으로 움직이는지 본다.
5. 편한 각도에서 1초 멈춘 뒤 **현재 각도 저장**을 누른다. 저장한 각도에서 5~10° 벗어났을 때 LED가 꺼지고, 다시 ±3° 안에 들어와 2초간 유지하면 초록색으로 켜지는지 확인한다. 기준은 ESP32의 비휘발성 메모리에 남는다.

| 보이는 상태 | 확인할 곳 |
| --- | --- |
| 모의 센서 | 페이지 상단의 **실시간**을 선택한다. |
| 측정 대기 또는 덮개 열림만 표시 | 노트북이 보드의 새 기울기 값을 받지 못한 상태다. ESP32 전원, 등록한 Wi-Fi, 연결 번호, 통합 프로그램 설치 여부를 확인한다. |
| ESP32는 연결됐지만 유효한 각도가 없음 | 전원을 분리한 후 MPU6050의 네 선과 부착 방향을 확인한다. 수업용 보드 기준 SDA는 GPIO8, SCL은 GPIO9, VCC는 3V3, GND는 GND다. |
| 기울기 값은 바뀌지만 LED가 반응하지 않음 | 저장한 각도가 표시되는지 확인한다. 비행기 실습에 LED 제어권이 넘어갔다면 **기준각 LED로 복귀**를 누른다. |

## 처음 설치하거나 비행기 실습에서 전환하기

기존에 실시간 기울기가 들어오면 이 절차는 생략한다. 처음 쓰는 보드는 [수업용 보드 설정](../flight/README.md)으로 Wi-Fi, EMQX 인증서와 계정, RGB 핀을 먼저 설정한다. 개인 접속 정보는 저장소에 올리지 않는다.

`mpremote`가 있는 Python 환경에서 이 폴더를 연다. 먼저 `python -m serial.tools.list_ports`로 ESP32 포트를 확인한다. 아래 `COM5`는 예시이며, USB 릴레이와 혼동하지 않도록 설치할 때는 ESP32만 연결한다.

```powershell
python install.py workspace --port COM5
```

[설치 도구](install.py)는 기존 비행기 프로그램을 보드의 `/workspace_flight.py`에 보관하고 두 모듈을 전송한다. 필요한 모듈을 불러올 수 있는지 검사한 후 [main.py](main.py)를 보드의 `/main.py`로 설치한다. Wi-Fi·EMQX 설정과 LED 핀을 그대로 쓴다. 이전 비행기 전용 프로그램으로 돌아갈 때는 같은 포트에서 `python install.py flight --port COM5`를 실행한다.

## 통신 경로

- [비행기 실습 코드](../flight/main.py)는 `/pose`를 발행한다. 통합 프로그램은 이 기능을 유지하면서 `khu/pcomp/environment-<room>/v1/angle`로 화면 경사를 초당 약 5회 발행한다.
- 웹에서 `khu/pcomp/environment-<room>/v1/reference/set`으로 `save`, `clear`, `resume`을 보낸다. 브라우저는 다음 경사 데이터의 `ack`와 `result`로 보드가 명령을 처리했는지 확인한다.
- 여기서 `<room>`은 보드에 설정한 연결 번호다. 이 프로젝트의 [Windows 수집기](../../desktop/cooler/angle_gateway.py)는 `202611300001`을 사용한다. 가상 팬용 페이지 주소에 들어 있는 `moon-2026-proposal`과는 별개다.
