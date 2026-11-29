# 보드를 기울여 비행기 움직이기

1. EMQX Cloud에서 본인의 Serverless 배포를 엽니다. **Overview → Connection Information**에서 Address를 복사하고 **CA Certificate**를 내려받습니다. **Access Control → Authentication**에서 MQTT 사용자 이름을 확인합니다. 처음이라면 **Add**로 사용자 이름과 비밀번호를 만듭니다. [EMQX 공식 안내](https://docs.emqx.com/en/cloud/latest/create/serverless.html)
2. ESP32-S3를 USB로 연결합니다. MPU6050의 SDA는 GPIO8, SCL은 GPIO9, VCC는 3V3, GND는 GND에 연결합니다. Thonny가 USB 포트를 사용 중이면 닫습니다.
3. 컴퓨터에 있는 이 폴더에서 **보드 설정.cmd**를 더블클릭합니다. 배포 주소, CA 파일 경로, 2.4 GHz Wi-Fi 이름과 비밀번호, MQTT 사용자 이름과 비밀번호를 입력합니다. 비밀번호를 입력하는 동안 글자는 표시되지 않습니다. USB 전송이 끝나면 센서를 기준 자세로 가만히 둡니다.
4. [비행기 트윈](https://snoopuppy582.github.io/physical-computing-twin/flight.html#room=202611300001&broker=cloud)을 열고 같은 배포 주소와 MQTT 사용자로 연결합니다. 기울기 메시지가 도착하면 보드를 좌우와 앞뒤로 기울입니다.

보드는 TLS 8883으로 `khu/pcomp/flight-202611300001/v2/pose`에 발행하고 브라우저는 WSS 8084로 구독합니다. 수동 권한 규칙을 사용하는 배포라면 해당 토픽의 발행과 구독을 허용합니다. 설정 파일은 USB로 보드에만 저장됩니다. 기존 `main.py`가 다르면 보드에 날짜를 붙여 보관합니다.

다른 컴퓨터에서 설정하려면 Python에 `python -m pip install mpremote`를 설치한 뒤 이 폴더에서 `python setup_board.py`를 실행합니다. 포트를 직접 선택하려면 `python setup_board.py --port COM5`를 사용합니다.
