# ESP32와 비행기 연결하기

1. EMQX Cloud에서 본인의 Serverless 배포를 엽니다. **Overview → Connection Information**에서 Address를 복사하고 **CA Certificate**를 내려받습니다. **Access Control → Authentication**에서 MQTT 사용자 이름을 확인합니다. 처음이라면 **Add**로 사용자 이름과 비밀번호를 만듭니다. [EMQX 공식 안내](https://docs.emqx.com/en/cloud/latest/create/serverless.html)
2. ESP32-S3를 USB로 연결합니다. MPU6050의 SDA는 GPIO8, SCL은 GPIO9, VCC는 3V3, GND는 GND에 연결합니다. Thonny가 USB 포트를 사용 중이면 닫습니다.
3. 이 폴더의 **보드 설정.cmd**를 실행하고 배포 주소, CA 파일, 2.4 GHz Wi-Fi와 MQTT 계정을 입력합니다. USB 전송 직후 센서를 잠시 가만히 두면 그 자세가 수평이 됩니다.
4. [비행기 페이지](https://snoopuppy582.github.io/physical-computing-twin/flight.html#room=202611300001&broker=cloud)를 열고 같은 배포에 연결합니다.

## 30초 영상 두 편 찍기

1. **① 보드 → 비행기**를 선택합니다. 폰 카메라에 보드와 비행기를 같이 담고 보드를 좌우와 앞뒤로 천천히 기울입니다.
2. **② 비행기 → LED**를 선택합니다. 보드의 RGB LED가 카메라를 향하게 두고 슬라이더를 왼쪽 끝, 가운데, 오른쪽 끝으로 옮깁니다. 비행기가 기울고 LED가 파랑, 초록, 빨강으로 바뀌는 모습을 따로 촬영합니다.

보드는 TLS 8883, 웹페이지는 WSS 8084로 연결합니다. 토픽 `khu/pcomp/flight-202611300001/v2` 아래에서 보드는 `pose`와 `led/status`를 발행하고 `led`를 구독합니다. 웹페이지의 발행과 구독은 그 반대입니다.

수업 자료 「1-2 세션」 5쪽에서 내장 RGB LED의 데이터 핀은 GPIO48입니다. 해당 보드에 처음 설치할 때는 PowerShell에서 `& ".\보드 설정.cmd" --rgb-pin 48`로 실행합니다. 다른 기판이라면 제조사 자료에서 RGB 데이터 핀을 확인합니다. 다음 USB 설정부터는 저장된 핀 번호를 그대로 사용합니다.

다른 PC에서는 `python -m pip install mpremote`로 USB 도구를 설치합니다. 포트를 직접 지정하는 예시는 `python setup_board.py --port COM5`입니다.
