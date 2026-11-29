import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {HDRLoader} from 'three/addons/loaders/HDRLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {BROKERS,makeRoom,formatRoom,sessionFromHash,sessionHash,phoneURL,topics,poseQuaternion,displayAngles,DISPLAY_RANGES} from './flight-core.mjs?v=1011-q2';
import {cloudHostname,connectFlight,viewerSession,ledTopic} from './flight-mqtt.mjs?v=1130-led';

const $=id=>document.getElementById(id);
const stage=$('flight-stage'),loading=$('scene-loading');
let session=viewerSession(location.hash),transport=null,modelReady=false,lastPoseAt=0,received=0;
let lastSource='sensor',timer=null,toastTimeout;
let demo=new URLSearchParams(location.hash.slice(1)).get('demo')==='led'?'led':'sensor';
let latestPose=null,ledCount=0,lastAck=null,lastCommand=null,statusAllowed=null;
let lastSentAt=0,sendTimer=null,ackTimer=null;
let phoneRoom;
try{phoneRoom=sessionFromHash(sessionStorage.getItem('flight-session')||'').room;}catch{}
if(!session.room)session.room=phoneRoom||makeRoom();
const isCloud=()=>session.broker==='cloud';
const isLed=()=>isCloud()&&demo==='led';
const freshPose=()=>lastPoseAt>0&&performance.now()-lastPoseAt<1800;

function toast(text){$('toast').textContent=text;$('toast').hidden=false;clearTimeout(toastTimeout);toastTimeout=setTimeout(()=>$('toast').hidden=true,3500);}
function syncSession(){
  const cloud=isCloud();
  const hash=sessionHash(session.room,session.broker)+(cloud&&session.host?'&host='+session.host:'')+(isLed()?'&demo=led':'');
  $('flight-home').href='flight.html#'+hash;
  history.replaceState(null,'',`${location.pathname}${location.search}#${hash}`);
  if(!cloud)phoneRoom=session.room;
  if(!phoneRoom)phoneRoom=makeRoom();
  $('phone-mode').href='#'+sessionHash(phoneRoom,'emqx');
  for(const [id,selected] of [['phone-mode',!cloud],['cloud-mode',cloud]]){
    if(selected)$(id).setAttribute('aria-current','page');else $(id).removeAttribute('aria-current');
  }
  $('cloud-card').hidden=!cloud;$('phone-card').hidden=cloud;$('phone-help').hidden=cloud;$('latency-stat').hidden=cloud;
  $('demo-card').hidden=!cloud;$('led-panel').hidden=!isLed();
  $('sensor-demo').setAttribute('aria-pressed',String(!isLed()));
  $('led-demo').setAttribute('aria-pressed',String(isLed()));
  $('heading-path').textContent=isLed()?'AIRCRAFT → MQTT → LED':cloud?'ESP32 → MQTT → AIRCRAFT':'PHONE → MQTT → AIRCRAFT';
  $('heading-title').textContent=isLed()?'비행기 기울기로 LED 조종하기':cloud?'보드로 조종하는 비행기':'손끝의 움직임이, 비행기의 자세로.';
  $('heading-intro').textContent=isLed()?'슬라이더로 날개를 기울여 보드의 LED 색을 바꿉니다.':cloud?'IMU를 좌우로 기울이거나 앞뒤로 숙여 비행기의 자세를 바꿉니다.':'스마트폰을 기울이면 하늘 위 비행기가 같은 방향으로 반응합니다.';
  $('count-label').textContent=isLed()?'LED 응답':'수신';
  $('received-count').textContent=String(isLed()?ledCount:received);
  $('footer-course').textContent=cloud?'실감피지컬컴퓨팅 · ESP32 자세 연동':'실감피지컬컴퓨팅 · 2026.10.11';
  const duration=cloud?30:10;
  $('timer-title').textContent=duration+'초 측정';$('timer-progress').max=duration;$('timer-progress').setAttribute('aria-label',duration+'초 측정 진행');
  if(cloud){
    if(session.host)$('cloud-host').value=session.host;
    $('cloud-mode').href='#'+hash;
    $('broker-name').textContent='EMQX Cloud · Serverless';
    $('topic-label').textContent=isLed()?'발행 토픽':'구독 토픽';
    $('cloud-topic').textContent=isLed()?ledTopic(session.room):topics(session.room).pose;
    return;
  }
  try{sessionStorage.setItem('flight-session',hash);}catch{}
  $('room-code').textContent=formatRoom(session.room);
  $('broker-name').textContent=`${BROKERS[session.broker].name} · 공개`;
  const link=phoneURL(location.href,session.room,session.broker);
  const manual=new URL(link);manual.searchParams.set('mode','manual');$('manual-link').href=manual.href;
  try{
    const qr=globalThis.qrcode(0,'M');qr.addData(link,'Byte');qr.make();
    $('pairing-qr').innerHTML=qr.createSvgTag({cellSize:4,margin:16,scalable:true,alt:'스마트폰 연결 QR'});
  }catch{$('pairing-qr').textContent='QR을 불러오지 못했습니다. 연결 링크를 복사해 주세요.';}
}
function showAttitude(q){
  targetQuaternion.fromArray(q);
  const angles=displayAngles(q);
  for(const name of ['roll','pitch','yaw']){
    const value=angles[name];$(name+'-value').textContent=value.toFixed(1);
    const amount=value/DISPLAY_RANGES[name]*50;$(name+'-meter').style.left=`${50+Math.min(0,amount)}%`;$(name+'-meter').style.width=`${Math.abs(amount)}%`;
  }
}
function showSensor(pose){
  showAttitude(poseQuaternion(pose));
  $('source-label').textContent=isCloud()?'ESP32 IMU / LIVE':pose.source==='sensor'?'PHONE SENSOR / LIVE':'MQTT CONTROL / LIVE';
  $('input-name').textContent=isCloud()?'ESP32 · IMU':pose.source==='sensor'?'휴대폰 센서':'제어판';
}
function updatePose(pose){
  if(!poseQuaternion(pose))return;
  latestPose=pose;lastSource=pose.source;lastPoseAt=performance.now();received++;
  if(isLed())return;
  $('received-count').textContent=String(received);
  showSensor(pose);
}

function previewSlider(){
  const roll=Number($('roll-slider').value),half=roll*Math.PI/360;
  showAttitude([0,0,Math.sin(half),Math.cos(half)]);
  $('slider-value').textContent=roll+'°';
  $('source-label').textContent='슬라이더';$('input-name').textContent='슬라이더';
}
function cancelLed(){
  clearTimeout(sendTimer);clearTimeout(ackTimer);sendTimer=null;lastCommand=null;
}
function resetLed(){
  cancelLed();lastAck=null;ledCount=0;lastSentAt=0;
  $('led-light').style.backgroundColor='';
  $('led-status').textContent='슬라이더를 움직이거나 현재 각도를 보내세요.';
}
function sendSlider(){
  clearTimeout(sendTimer);sendTimer=null;
  if(!isLed())return;
  const roll=Number($('roll-slider').value);
  const message=transport?.sendLed(roll);
  clearTimeout(ackTimer);
  if(!message){$('led-status').textContent='MQTT 연결 후 현재 각도를 보내세요.';return;}
  lastCommand=message;lastSentAt=performance.now();
  $('led-status').textContent=statusAllowed===false?'명령 전송 · 응답 토픽 구독 권한 확인':'명령 전송 · 보드 응답 대기';
  if(statusAllowed!==false)ackTimer=setTimeout(()=>{
    if(lastCommand===message)$('led-status').textContent='보드 응답 없음 · 현재 각도 다시 보내기';
  },5000);
}
function sliderInput(){
  if(!isLed())return;
  previewSlider();$('led-light').style.backgroundColor='';
  $('led-status').textContent='전송 대기';
  // Coalesce rapid dragging and always send the final angle, even on touch.
  clearTimeout(sendTimer);
  const wait=200-(performance.now()-lastSentAt);
  if(wait<=0)sendSlider();else sendTimer=setTimeout(sendSlider,wait);
}
function acceptLed(ack){
  if(!isLed()||ack.id!==lastCommand?.id||ack.roll!==Number($('roll-slider').value))return;
  clearTimeout(ackTimer);lastCommand=null;
  lastAck={at:performance.now(),roll:ack.roll};ledCount++;
  $('received-count').textContent=String(ledCount);
  $('led-status').textContent='보드 적용 확인 · RGB '+ack.rgb.join(', ');
  $('led-light').style.backgroundColor='rgb('+ack.rgb.map(v=>Math.round(v*255/32)).join(',')+')';
}
function resetTimer(){
  abortTimer('');$('timer-value').textContent='00.0 s';$('timer-progress').value=0;
  $('timer-note').textContent=isLed()?'보드가 응답하면 측정할 수 있습니다.':'센서가 연결되면 사용할 수 있습니다.';
  $('timer-start').disabled=true;$('timer-start').textContent='측정 시작';
}
function selectDemo(next){
  if(!isCloud()||next===demo)return;
  demo=next;resetLed();syncSession();resetTimer();
  if(isLed())previewSlider();
  else if(latestPose&&freshPose())showSensor(latestPose);
  else{showAttitude([0,0,0,1]);$('source-label').textContent='입력 대기';$('input-name').textContent='대기';}
}
$('sensor-demo').addEventListener('click',()=>selectDemo('sensor'));
$('led-demo').addEventListener('click',()=>selectDemo('led'));
$('roll-slider').addEventListener('input',sliderInput);
$('resend-led').addEventListener('click',sendSlider);
function connect(cloud){
  transport?.close();transport=null;lastPoseAt=0;received=0;$('received-count').textContent='0';
  latestPose=null;statusAllowed=null;resetLed();
  $('input-name').textContent='대기';$('source-label').textContent='입력 대기';
  targetQuaternion.identity();
  for(const name of ['roll','pitch','yaw']){
    $(name+'-value').textContent='0.0';$(name+'-meter').style.width='0';$(name+'-meter').style.left='50%';
  }
  syncSession();resetTimer();if(isLed())previewSlider();
  $('broker-pill').classList.remove('is-live','is-error');$('cloud-notice').textContent='';
  if(isCloud()&&!cloud){$('broker-state').textContent='MQTT 연결 전';$('cloud-settings').open=true;return;}
  try{
    transport=connectFlight({...session,cloud,role:'viewer',onPose:updatePose,onLedAck:acceptLed,
      onLedSubscription(ok){statusAllowed=ok;if(!ok&&isLed())$('led-status').textContent='응답 토픽 구독 권한을 확인해 주세요.';},
      onState(state){
        const live=state==='connected',denied=state==='denied',error=state==='error';
        $('broker-pill').classList.toggle('is-live',live);$('broker-pill').classList.toggle('is-error',error||denied);
        $('broker-state').textContent=live?'MQTT 연결됨':denied?'MQTT 접근 거부':error?'MQTT 연결 확인':state==='reconnecting'?'MQTT 재연결 중':'MQTT 연결 중';
        if(isCloud()){
          if(!live){cancelLed();lastAck=null;statusAllowed=null;
            if(isLed()){$('led-light').style.backgroundColor='';$('led-status').textContent='MQTT 연결 대기';}}
          if(live){$('cloud-settings').open=false;$('cloud-password').value='';$('cloud-notice').textContent='자세 토픽을 구독했습니다.';}
          if(denied){$('cloud-settings').open=true;$('cloud-notice').textContent='MQTT 사용자 이름, 비밀번호와 이 토픽의 구독 권한을 확인해 주세요.';}
          if(error||state==='reconnecting')$('cloud-notice').textContent='배포 상태와 호스트 주소를 확인해 주세요. 연결을 다시 시도합니다.';
        }
      },
      onLatency(ms){$('latency-value').textContent=ms===null?'—':`${ms} ms`;}
    });
  }catch(e){$('broker-state').textContent='연결 오류';if(isCloud())$('cloud-notice').textContent=e.message;else toast(e.message);}
}

let renderer,scene,camera,controls,aircraft;
const targetQuaternion=new THREE.Quaternion();
function resetCamera(){
  if(!camera||!controls)return;
  const distance=8.7/Math.min(1,camera.aspect);
  camera.position.copy(new THREE.Vector3(.52,.28,1).normalize().multiplyScalar(distance));
  controls.target.set(0,0,0);controls.update();
}
async function buildScene(){
  renderer=new THREE.WebGLRenderer({antialias:true,alpha:false,powerPreference:'high-performance'});
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.1;
  renderer.domElement.setAttribute('aria-label','MQTT 메시지에 따라 자세가 변하는 3D 비행기');stage.prepend(renderer.domElement);
  scene=new THREE.Scene();scene.background=new THREE.Color('#94c1e1');
  camera=new THREE.PerspectiveCamera(40,1,.1,100);
  controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.enablePan=false;controls.minDistance=5;controls.maxDistance=20;
  controls.minPolarAngle=.25;controls.maxPolarAngle=Math.PI*.72;
  scene.add(new THREE.HemisphereLight(0xe5f4ff,0x53718c,1.4));
  const sun=new THREE.DirectionalLight(0xffffff,2.1);sun.position.set(4,8,5);scene.add(sun);
  aircraft=new THREE.Group();scene.add(aircraft);
  const resize=()=>{const w=stage.clientWidth,h=stage.clientHeight;if(!w||!h)return;renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();};
  new ResizeObserver(resize).observe(stage);resize();resetCamera();
  const skyPromise=new HDRLoader().loadAsync('assets/flight/sky.hdr').then(texture=>{
    texture.mapping=THREE.EquirectangularReflectionMapping;
    scene.background=texture;scene.environment=texture;
    scene.backgroundRotation.y=1.15;scene.environmentRotation.y=1.15;scene.environmentIntensity=.55;
  }).catch(()=>toast('하늘 배경을 불러오지 못해 기본 하늘로 표시합니다.'));
  const gltf=await new GLTFLoader().loadAsync('assets/flight/airplane.glb');
  const model=gltf.scene;
  model.traverse(node=>{if(/^Wheel/.test(node.name))node.visible=false;});
  const body=model.getObjectByName('Airplane1')||model;
  const box=new THREE.Box3().setFromObject(body),center=box.getCenter(new THREE.Vector3()),size=box.getSize(new THREE.Vector3());
  model.position.sub(center);
  const normalized=new THREE.Group();normalized.add(model);normalized.scale.setScalar(4.7/Math.max(size.x,size.y,size.z));
  normalized.quaternion.setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI); // +Z nose → -Z.
  aircraft.add(normalized);await skyPromise;
  modelReady=true;loading.hidden=true;
  let last=performance.now();
  renderer.setAnimationLoop(now=>{
    const dt=Math.min((now-last)/1000,.1);last=now;
    aircraft.quaternion.slerp(targetQuaternion,1-Math.exp(-14*dt));
    controls.update();renderer.render(scene,camera);
  });
  renderer.domElement.addEventListener('webglcontextlost',event=>{event.preventDefault();modelReady=false;loading.hidden=false;loading.textContent='3D 화면이 중단되었습니다. 페이지를 새로고침해 주세요.';});
}

function abortTimer(message){if(!timer)return;clearInterval(timer.interval);timer=null;$('timer-note').textContent=message;$('timer-start').textContent='다시 측정';}
function canMeasure(){
  if(!transport?.ready)return false;
  if(!isLed())return freshPose();
  // A held slider sends no commands. The board's regular pose stream still proves it is online.
  return Boolean(lastAck&&(freshPose()||performance.now()-lastAck.at<5000));
}
$('timer-start').addEventListener('click',()=>{
  if(timer||!canMeasure()||!modelReady)return;
  const started=performance.now(),firstCount=isLed()?ledCount:received,duration=isCloud()?30:10;
  $('timer-start').textContent='측정 중';$('timer-note').textContent=isLed()?'슬라이더를 움직여 LED 색을 바꿔 주세요.':isCloud()?'보드를 좌우·앞뒤로 천천히 기울여 주세요.':'폰을 좌우·앞뒤로 천천히 기울여 주세요.';
  timer={interval:setInterval(()=>{
    const elapsed=Math.min(duration,(performance.now()-started)/1000);
    $('timer-value').textContent=`${elapsed.toFixed(1).padStart(4,'0')} s`;$('timer-progress').value=elapsed;
    if(!canMeasure()){abortTimer('신호가 끊겼습니다. 연결 후 다시 측정해 주세요.');return;}
    if(elapsed>=duration){abortTimer(isLed()?`30초 완료 · LED 응답 ${ledCount-firstCount}회`:`${duration}초 완료 · 메시지 ${received-firstCount}회 수신`);}
  },50)};
});
setInterval(()=>{
  const active=canMeasure();
  $('signal-state').classList.toggle('is-live',Boolean(active));
  $('resend-led').disabled=!isLed()||!transport?.ready;
  if(isLed())$('signal-label').textContent=active?'ESP32 LED 응답 확인':transport?.ready?'LED 명령 확인 대기':'MQTT 연결 대기';
  else if(active)$('signal-label').textContent=isCloud()?'ESP32 자세 수신 중':lastSource==='sensor'?'휴대폰 센서 수신 중':'제어판 메시지 수신 중';
  else if(lastPoseAt)$('signal-label').textContent='입력 신호 없음 · 마지막 자세 유지';
  else $('signal-label').textContent=isCloud()?(transport?.ready?'보드의 첫 자세 메시지를 기다리는 중':'ESP32 연결 대기'):'스마트폰을 연결해 주세요.';
  if(!active){$('latency-value').textContent='—';if(lastPoseAt&&!isLed())$('source-label').textContent='INPUT / PAUSED';}
  $('timer-start').disabled=!active||!modelReady||Boolean(timer);
},250);
$('new-session').addEventListener('click',()=>{session.room=makeRoom();connect();toast('새 QR을 휴대폰으로 찍어 주세요.');});
$('reconnect').addEventListener('click',()=>connect());
$('cloud-form').addEventListener('submit',event=>{
  event.preventDefault();
  session.host=cloudHostname($('cloud-host').value);
  connect({host:$('cloud-host').value,username:$('cloud-user').value,password:$('cloud-password').value});
});
$('copy-link').addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText(phoneURL(location.href,session.room,session.broker));toast('휴대폰 연결 링크를 복사했습니다.');}
  catch{toast('복사 권한이 없습니다. QR 또는 연결 번호를 사용해 주세요.');}
});
$('reset-camera').addEventListener('click',resetCamera);
$('fullscreen').addEventListener('click',async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{toast('브라우저에서 F11을 눌러 전체 화면으로 볼 수 있습니다.');}});
window.addEventListener('hashchange',()=>{
  const next=viewerSession(location.hash);
  if(!next.room)return;
  const nextDemo=new URLSearchParams(location.hash.slice(1)).get('demo')==='led'?'led':'sensor';
  if(next.room!==session.room||next.broker!==session.broker||next.host!==session.host){
    $('cloud-password').value='';$('cloud-host').value=next.host||'';session=next;demo=nextDemo;connect();
  }else if(isCloud()&&demo!==nextDemo){selectDemo(nextDemo);}else syncSession();
});
window.addEventListener('pagehide',()=>{$('cloud-password').value='';transport?.close();});
window.addEventListener('pageshow',event=>{if(event.persisted)connect();});
connect();
buildScene().catch(error=>{loading.hidden=false;loading.textContent='3D 장면을 불러오지 못했습니다. 새로고침하거나 Chrome의 그래픽 가속 설정을 확인해 주세요.';console.error('Flight scene:',error);});
