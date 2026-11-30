import {drawBody,rightArmStatus,showArmStatus} from './workspace-pose-overlay.mjs';
import {openSideLink} from './workspace-side-link.mjs?v=multiview';
import {createSidePostureTracker, createTorsoPostureTracker} from './workspace-side-math.mjs?v=ergonomics1';
import {openPoseEngine} from './workspace-inference.mjs';
import {cameraObservation, watchFrameTime} from './workspace-observation.mjs';
import {createCameraMap} from './workspace-camera-map.mjs';

const FRAME_PERIOD = 100; // 10 Hz target on a phone; never queue frames.
const MAX_FRAME_AGE = 1300;
const linkLabels = {
  connecting:'제어판 연결 중', waiting:'제어판 대기', connected:'제어판 연결됨',
  disconnected:'연결 끊김', error:'연결할 수 없음'
};
const cameraErrors = {
  NotAllowedError:'이 사이트의 카메라 접근을 허용한 뒤 다시 켜세요.',
  NotFoundError:'연결된 카메라를 찾지 못했습니다.',
  OverconstrainedError:'선택한 카메라를 열 수 없습니다. 다른 카메라를 선택하세요.',
  NotReadableError:'다른 앱이 이 카메라를 사용 중인지 확인하세요.'
};

export function mountSideCamera(container, {token,role='side'}) {
  const oblique = role === 'oblique';
  const tracker = createSidePostureTracker();
  const torsoTracker = createTorsoPostureTracker();
  const map = createCameraMap();
  container.innerHTML = `
    <main class="side-capture" aria-labelledby="side-title">
      <header class="side-heading"><h1 id="side-title">${oblique ? '사선 카메라' : '측면 카메라'}</h1><span id="side-link-state" role="status">제어판 연결 중</span></header>
      <p class="side-intro">${oblique ? '다른 카메라에서 가려지는 팔과 책상이 함께 보이도록 기기를 사선에 고정하세요.' : '기기를 책상 옆에 고정하세요. 귀·어깨·엉덩이가 보이게 편히 앉아 잠시 자세를 유지하면 기준이 잡힙니다.'}</p>
      <div class="side-controls">
        <label>카메라 <select id="side-source"><option value="environment">후면 우선</option><option value="user">전면 우선</option></select></label>
        <button id="side-start" type="button" aria-pressed="false">카메라 켜기</button>
      </div>
      <section class="side-measure" aria-label="자세 추적">
        <div class="side-reading"><div><span>${oblique ? '관절 인식' : '어깨 기준 머리 위치'}</span><strong><output id="side-value">—</output></strong></div><span id="side-quality" role="status">카메라 꺼짐</span></div>
        ${oblique ? '' : '<div class="side-reading"><div><span>허리 · 몸통 기울기</span><strong><output id="side-torso">—</output></strong></div></div>'}
        <div class="side-video-box" hidden><video id="side-preview" aria-label="촬영 미리보기" muted playsinline></video><canvas id="side-overlay" aria-hidden="true"></canvas></div>
        <output id="side-joints" hidden></output>
        <p id="side-help" role="status" hidden></p>
      </section>
    </main>`;
  const el = id => container.querySelector('#side-' + id);
  const video = container.querySelector('video');
  const box = container.querySelector('.side-video-box');
  const overlay=el('overlay'), ctx=overlay.getContext('2d'), joints=el('joints');
  function draw(points){
    ctx.clearRect(0,0,overlay.width,overlay.height);
    drawBody(ctx,overlay.width,overlay.height,points);
    showArmStatus(joints,rightArmStatus(points));
  }
  const select = el('source');
  const startButton = el('start');
  const help = el('help');
  const events = new AbortController();
  const listen = (target, event, callback) => target?.addEventListener(event,callback,{signal:events.signal});
  let link, detector, stream, timer, frameClock, cameraRequest = 0, active = false, disposed = false;
  let place = {mode:'away',epoch:null}, observationSeq = 0, jointCount = 0;
  let hasConnected = false, disconnectTimer;
  let sample = {quality:'no-pose', posture:null}, frameAt = -Infinity;
  let torsoSample = {quality:'no-pose', posture:null};
  let width = 0, height = 0, zoom, seq = 0;
  let note = '', lastVideoTime = -1;

  function clearTracking() {
    draw(null);tracker.reset(); torsoTracker.reset();
    frameAt = -Infinity;
    sample = {quality:'no-pose', posture:null}; jointCount = 0;
    torsoSample = {quality:'no-pose', posture:null};
  }
  function update() {
    const age = performance.now() - frameAt;
    joints.hidden=!stream;
    if(age>MAX_FRAME_AGE)draw(null);
    let {quality, posture} = sample;
    const freshFrame = Boolean(stream && age >= 0 && age <= MAX_FRAME_AGE);
    const torsoQuality = !stream ? 'off' : freshFrame ? torsoSample.quality : 'no-pose';
    const torsoPosture = torsoQuality === 'tracking' ? torsoSample.posture : null;
    if (!stream) {quality='off'; posture=null;}
    else if (age > MAX_FRAME_AGE) {quality='no-pose'; posture=null;}
    const names = {baseline:'기준과 비슷', forward:'앞으로 이동', back:'뒤로 이동'};
    const states = {off:'카메라 꺼짐', acquiring:'첫 자세 확인 중', 'no-pose':'옆모습 인식 대기', tracking:'측면 추적 중'};
    const seen = stream && age <= MAX_FRAME_AGE && jointCount > 0;
    const value = oblique ? (seen ? jointCount + '개' : '—') : names[posture] || '—';
    const message = !stream && active ? '카메라 여는 중' : oblique && stream
      ? (seen ? '사선 추적 중' : '사람 인식 대기') : states[quality];
    if (el('value').textContent !== value) el('value').textContent = value;
    if (el('quality').textContent !== message) el('quality').textContent = message;
    const info = note || (stream && !detector ? '자세 인식 모델을 준비하고 있습니다.' : '');
    if (help.textContent !== info) help.textContent = info;
    help.hidden = !info;
    if (!oblique) {
      const torso = {baseline:'기준과 비슷',forward:'앞으로 기울어짐',back:'뒤로 기울어짐'};
      const label = torso[torsoPosture] || (torsoQuality === 'acquiring' ? '기준 잡는 중' : '—');
      if (el('torso').textContent !== label) el('torso').textContent = label;
      link?.send({type:'side-posture',quality,posture,torsoQuality,torsoPosture,seq:++seq,
        sceneEpoch:place.epoch,capturedAt:freshFrame ? Math.round(performance.timeOrigin + frameAt) : null,
        ageMs:freshFrame ? Math.round(age) : 0});
    }
  }
  function frameSize() {
    const w=video.videoWidth, h=video.videoHeight;
    if (!w || !h || (width===w && height===h)) return;
    clearTracking(); map.reset();
    width=w; height=h;overlay.width=640;overlay.height=Math.max(1,Math.round(640*h/w));
    update();
  }
  listen(video,'resize',frameSize);

  async function listCameras(generation) {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices=(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='videoinput' && d.deviceId);
      if (generation!==cameraRequest || !stream || !devices.length) return;
      const selected=stream.getVideoTracks()[0]?.getSettings().deviceId;
      const options=[new Option('후면 우선','environment'),new Option('전면 우선','user'),
        ...devices.map((d,i)=>new Option(d.label || '카메라 '+(i+1),'device:'+d.deviceId))];
      const previous=select.value;
      select.replaceChildren(...options);
      if (selected && devices.some(d=>d.deviceId===selected)) select.value='device:'+selected;
      else if (options.some(option=>option.value===previous)) select.value=previous;
    } catch { /* The current stream can remain usable with a restricted device list. */ }
  }
  function stop(message='') {
    cameraRequest++; active=false; clearTimeout(timer);
    detector?.close(); detector=null;
    frameClock?.close(); frameClock=null; map.reset();
    if (place.epoch) link?.send({type:'camera-observation',seq:++observationSeq,capturedAt:Date.now(),
      sceneEpoch:place.epoch,width,height,landmarks:[],camera:null,timing:'read',inferenceMs:0});
    stream?.getTracks().forEach(track=>track.stop()); stream=null;
    video.pause(); video.srcObject=null;
    delete video.dataset.engine;
    clearTracking(); width=height=0; zoom=undefined; lastVideoTime=-1;
    box.hidden=true; startButton.textContent='카메라 켜기'; startButton.setAttribute('aria-pressed','false');
    note=message; update();
  }
  async function infer(generation) {
    if (generation!==cameraRequest || !detector) return;
    const now=performance.now();
    const track=stream?.getVideoTracks()[0];
    if (!track || track.readyState!=='live' || track.muted) {
      clearTracking(); lastVideoTime=video.currentTime;
    } else if (video.readyState>=2 && video.currentTime!==lastVideoTime) {
      lastVideoTime=video.currentTime;
      frameSize();
      const currentZoom=track.getSettings().zoom;
      if (zoom!==undefined && currentZoom!==zoom) {
        clearTracking(); map.reset();
      }
      zoom=currentZoom;
      try {
        const capture = frameClock.read(now), scene = place;
        const w = width, h = height;
        map.tick(video, capture.timestamp, scene);
        const result = await detector.detect(video,now);
        if (generation !== cameraRequest) return;
        if (result && scene.epoch === place.epoch && scene.mode === place.mode &&
            w === video.videoWidth && h === video.videoHeight &&
            performance.now() - capture.timestamp < MAX_FRAME_AGE) {
          const packet = cameraObservation(result,{seq:++observationSeq,...capture,width:w,height:h,
            epoch:scene.epoch,camera:map.current(capture.timestamp,place)});
          draw(result.landmarks?.length===1?result.landmarks[0]:null);
          jointCount = packet.landmarks.length;
          if (!oblique) {
            sample=tracker.sample(result.landmarks,w,h,capture.timestamp);
            torsoSample=torsoTracker.sample(result.landmarks,w,h,capture.timestamp);
          }
          frameAt=capture.timestamp;
          video.dataset.engine = result.engine;
          if (scene.epoch && scene.epoch === place.epoch) link?.send(packet);
        } else clearTracking();
      } catch {if (generation === cameraRequest) stop('자세 인식을 다시 시작하려면 카메라를 켜세요.');return;}
    } else if (now-frameAt>MAX_FRAME_AGE) {
      clearTracking();
    }
    update();
    timer=setTimeout(()=>infer(generation),Math.max(16,FRAME_PERIOD-(performance.now()-now)));
  }
  async function start() {
    if (!navigator.mediaDevices?.getUserMedia) {stop('HTTPS로 열린 브라우저에서 카메라를 사용할 수 있습니다.');return;}
    const generation=++cameraRequest;
    active=true; note='브라우저에서 카메라 사용을 허용하세요.';update();
    startButton.textContent='카메라 끄기';startButton.setAttribute('aria-pressed','true');
    const source=select.value;
    const camera=source.startsWith('device:') ? {deviceId:{exact:source.slice(7)}} : {facingMode:{ideal:source}};
    try {
      const acquired=await navigator.mediaDevices.getUserMedia({audio:false,video:{...camera,width:{ideal:960},height:{ideal:540},frameRate:{ideal:15,max:30}}});
      if (generation!==cameraRequest) {acquired.getTracks().forEach(track=>track.stop());return;}
      stream=acquired;
      const track=stream.getVideoTracks()[0];
      track.addEventListener('ended',()=>{if(generation===cameraRequest)stop('카메라 연결이 끊겼습니다.');},{once:true});
      track.addEventListener('mute',()=>{if(generation===cameraRequest){clearTracking();map.reset();update();}});
      video.srcObject=stream;await video.play();
      if (generation!==cameraRequest) return;
      note=''; box.hidden=false;frameSize();update();listCameras(generation);
      frameClock = watchFrameTime(video);
      const model=await openPoseEngine({isCurrent:()=>generation===cameraRequest});
      if (generation!==cameraRequest) {model?.close();return;}
      detector=model; infer(generation);
    } catch (error) {
      if (generation===cameraRequest) stop(cameraErrors[error?.name] || '카메라와 자세 인식 모델을 열지 못했습니다. 다시 시도하세요.');
    }
  }
  listen(startButton,'click',()=>{if(active) stop(); else start();});
  listen(select,'change',()=>{if(active){stop();start();}});
  listen(navigator.mediaDevices,'devicechange',()=>{if(stream)listCameras(cameraRequest);});
  listen(globalThis.screen?.orientation,'change',()=>{
    if (active) {clearTracking();map.reset();update();}
  });
  listen(document,'visibilitychange',()=>{if(document.hidden && active)stop('촬영을 멈췄습니다. 기기를 고정한 뒤 카메라를 다시 켜세요.');});
  listen(window,'pagehide',()=>{if(active)stop();});
  link=openSideLink({token,role:'camera',onState(state){
    const target=el('link-state');
    if (disposed || !target) return;
    target.textContent=linkLabels[state] || linkLabels.error;
    target.dataset.connected=String(state==='connected');
    if (state==='connected') {
      hasConnected=true; clearTimeout(disconnectTimer); disconnectTimer=undefined; update();
    } else if (hasConnected && disconnectTimer===undefined) {
      place={mode:'away',epoch:null}; map.reset(); clearTracking();
      disconnectTimer=setTimeout(()=>{
        disconnectTimer=undefined; hasConnected=false;
        if(active)stop('제어판과 연결이 끊겨 촬영을 멈췄습니다. 연결을 확인하고 다시 켜세요.');
      },12000);
    }
  },onData(message){
    if (message?.type === 'clock-ping' && (typeof message.id === 'string' || Number.isFinite(message.id)) &&
        Number.isFinite(message.t0)) {
      const t1 = Date.now();
      link?.send({type:'clock-pong',id:message.id,t0:message.t0,t1,t2:Date.now()});
      return;
    }
    if (message?.type === 'workspace-place' && ['home','away'].includes(message.mode) &&
        typeof message.epoch === 'string' && message.epoch.length > 0 && message.epoch.length <= 100) {
      if (place.epoch !== message.epoch || place.mode !== message.mode) { map.reset(); clearTracking(); }
      place = {mode:message.mode,epoch:message.epoch};
      return;
    }
    if (message?.type==='stop-capture') {
      stop('제어판에서 연결을 종료해 촬영을 멈췄습니다.'); return;
    }
  }});
  const heartbeat=setInterval(()=>{if(!detector || performance.now()-frameAt>MAX_FRAME_AGE) update();},750);
  return () => {
    if (disposed) return;
    disposed=true; events.abort(); clearInterval(heartbeat);clearTimeout(disconnectTimer);stop();link.close();container.replaceChildren();
  };
}
