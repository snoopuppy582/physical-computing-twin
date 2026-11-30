import {openSideLink} from './workspace-side-link.mjs';
import {referenceCmPerPixel, selectSideEye, sideDistanceCm} from './workspace-side-math.mjs';

const FRAME_PERIOD = 100; // 10 Hz target on a phone; never queue frames.
const MAX_EYE_AGE = 1300;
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

export function mountSideCamera(container, {token}) {
  container.innerHTML = `
    <main class="side-capture" aria-labelledby="side-title">
      <header class="side-heading"><h1 id="side-title">측면 카메라</h1><span id="side-link-state" role="status">제어판 연결 중</span></header>
      <p class="side-intro">기기를 책상 옆에 고정해 눈과 노트북 화면의 옆선이 함께 보이게 하세요.</p>
      <div class="side-controls">
        <label>카메라 <select id="side-source"><option value="environment">후면 우선</option><option value="user">전면 우선</option></select></label>
        <button id="side-start" type="button" aria-pressed="false">카메라 켜기</button>
      </div>
      <section class="side-measure" aria-label="측면 거리 보정과 측정">
        <div class="side-reading"><div><span>눈에서 화면 중앙까지</span><strong><output id="side-value">—</output> <small>cm</small></strong></div><span id="side-quality" role="status">카메라 꺼짐</span></div>
        <div class="side-video-box" hidden>
          <button type="button" id="side-preview" aria-label="측면 영상에 기준점 지정" aria-describedby="side-help">
            <video muted playsinline></video><canvas aria-hidden="true"></canvas>
          </button>
        </div>
        <p id="side-help">카메라를 켜면 영상에서 자의 두 눈금과 화면 중앙을 차례로 찍습니다.</p>
        <div class="side-tools" hidden>
          <label>두 눈금 사이 길이 <span><input id="side-length" type="number" value="20" min="5" max="100" step="any" inputmode="decimal"> cm</span></label>
          <div><button id="side-scale-reset" type="button">전체 보정 다시</button><button id="side-screen-reset" type="button">화면 위치 다시 지정</button></div>
        </div>
      </section>
      <details class="side-guide"><summary>거리 보정 방법</summary>
        <p>자는 눈과 화면 중앙을 잇는 옆면과 같은 깊이에 놓고, 자의 넓은 면이 카메라를 향하게 하세요. 영상에서 두 눈금을 지정한 다음, 화면 옆선의 높이 중간을 찍으세요.</p>
        <p>표시값은 옆에서 보이는 거리의 추정치입니다. 화면만 기울이면 화면 위치를 다시 지정하고, 카메라를 옮기거나 배율을 바꾸면 전체를 다시 보정하세요.</p>
      </details>
    </main>`;
  const el = id => container.querySelector('#side-' + id);
  const video = container.querySelector('video');
  const canvas = container.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const box = container.querySelector('.side-video-box');
  const preview = el('preview');
  const tools = container.querySelector('.side-tools');
  const select = el('source');
  const length = el('length');
  const startButton = el('start');
  const help = el('help');
  const events = new AbortController();
  const listen = (target, event, callback) => target?.addEventListener(event,callback,{signal:events.signal});
  let link, detector, stream, timer, cameraRequest = 0, active = false, disposed = false;
  let hasConnected = false, disconnectTimer;
  let points = [], screenPoint = null, eye = null, frameAt = -Infinity;
  let width = 0, height = 0, zoom, resetId, seq = 0;
  let keyPoint = null, note = '', lastVideoTime = -1;

  function scale() {
    return referenceCmPerPixel(points,width,height,length.valueAsNumber);
  }
  function reading(now) {
    if (!stream) return {cm:null,quality:'off'};
    const calibration = scale();
    if (!screenPoint || !calibration) return {cm:null,quality:'calibrating'};
    if (!eye || now-frameAt > MAX_EYE_AGE) return {cm:null,quality:'no-eye'};
    const distance = sideDistanceCm(eye,screenPoint,calibration,width,height);
    return distance === null || distance < .5 ? {cm:null,quality:'no-eye'} : {cm:Math.round(distance),quality:'estimated'};
  }
  function update() {
    const now = performance.now();
    const sample = reading(now);
    const labels = {off:'카메라 꺼짐',calibrating:'기준 설정 중','no-eye':'눈 인식 대기',estimated:'측면 추정'};
    el('value').textContent = sample.cm === null ? '—' : String(sample.cm);
    const quality = el('quality');
    const message = sample.quality === 'off' && active ? '카메라 여는 중' : labels[sample.quality];
    if (quality.textContent !== message) quality.textContent = message;
    const info = note || (!stream ? '카메라를 켜면 영상에서 자의 두 눈금과 화면 중앙을 차례로 찍습니다.' :
      !length.validity.valid || !Number.isFinite(length.valueAsNumber) ? '두 눈금 사이의 실제 길이를 5~100cm로 입력하세요.' :
      !points.length ? '영상에서 자의 첫 번째 눈금을 찍으세요.' :
      points.length === 1 ? '입력한 길이만큼 떨어진 두 번째 눈금을 찍으세요.' :
      !screenPoint ? '노트북 화면 옆선에서 화면 중앙 높이를 찍으세요.' :
      !detector ? '눈 인식 모델을 준비하고 있습니다.' :
      sample.quality === 'no-eye' ? '한 사람의 눈과 옆얼굴이 카메라에 보이게 하세요.' :
      '측면 카메라에서 거리를 읽고 있습니다.');
    if (help.textContent !== info) help.textContent = info;
    el('screen-reset').disabled = !screenPoint;
    el('scale-reset').disabled = !points.length;
    link?.send({type:'distance',...sample,seq:++seq,
      ageMs:sample.quality === 'estimated' ? Math.round(now-frameAt) : 0,
      ...(resetId ? {resetId} : {})});
  }
  function draw() {
    ctx.clearRect(0,0,canvas.width,canvas.height);
    if (!width || !height) return;
    const radius = Math.max(4,Math.min(width,height)*.012);
    function mark(point,color) {
      if (!point) return;
      ctx.beginPath(); ctx.arc(point.x*width,point.y*height,radius,0,Math.PI*2);
      ctx.fillStyle=color; ctx.fill(); ctx.lineWidth=Math.max(1.4,radius*.3); ctx.strokeStyle='#172723'; ctx.stroke();
    }
    function line(a,b,color) {
      if (!a || !b) return;
      ctx.beginPath(); ctx.moveTo(a.x*width,a.y*height); ctx.lineTo(b.x*width,b.y*height);
      ctx.lineWidth=Math.max(2,radius*.5); ctx.strokeStyle=color; ctx.stroke();
    }
    line(points[0],points[1],'#ffe39b');
    line(screenPoint,eye,'#8dffde');
    for (const point of points) mark(point,'#ffce71');
    mark(screenPoint,'#9cf9ff'); mark(eye,'#90ffc2');
    if (keyPoint) mark(keyPoint,'#ffffff');
  }
  function clearCalibration() {
    points=[]; screenPoint=null; keyPoint=null;
  }
  function frameSize() {
    const w=video.videoWidth, h=video.videoHeight;
    if (!w || !h) return;
    if (w === width && h === height) return;
    if (width && height) {
      clearCalibration(); eye=null; note='영상 크기가 바뀌었습니다. 자의 첫 번째 눈금을 다시 찍으세요.';
    }
    width=w; height=h;
    canvas.width=w; canvas.height=h;
    preview.style.setProperty('--side-aspect',String(w/h));
    draw(); update();
  }
  function pick(point) {
    if (!stream || !width || !height || screenPoint) return;
    note=''; keyPoint=null;
    if (!Number.isFinite(length.valueAsNumber) || !length.validity.valid) {
      length.focus();
    } else if (points.length === 1 && referenceCmPerPixel([...points,point],width,height,length.valueAsNumber) === null) {
      note='두 점이 너무 가깝습니다. 영상에서 더 길게 보이는 눈금을 사용하세요.';
    } else if (points.length < 2) {
      points.push(point);
    } else screenPoint=point;
    draw(); update();
  }
  listen(preview,'click',event => {
    const rect=preview.getBoundingClientRect();
    if (event.detail===0) { pick(keyPoint || {x:.5,y:.5}); return; }
    if (!rect.width || !rect.height) return;
    pick({x:(event.clientX-rect.left)/rect.width,y:(event.clientY-rect.top)/rect.height});
  });
  listen(preview,'keydown',event => {
    const directions={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    if (!directions[event.key] || screenPoint) return;
    event.preventDefault();
    const [dx,dy]=directions[event.key];
    const nudge=event.shiftKey ? .05 : .005;
    const bounded=value=>Math.min(1,Math.max(0,value));
    keyPoint={x:bounded((keyPoint?.x ?? .5)+dx*nudge),y:bounded((keyPoint?.y ?? .5)+dy*nudge)};
    draw();
  });
  listen(el('scale-reset'),'click',()=>{clearCalibration();note='';draw();update();});
  function clearScreen() {screenPoint=null;keyPoint=null;note='';draw();update();}
  listen(el('screen-reset'),'click',clearScreen);
  listen(length,'input',()=>{note='';update();});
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
    stream?.getTracks().forEach(track=>track.stop()); stream=null;
    video.pause(); video.srcObject=null;
    clearCalibration(); eye=null; frameAt=-Infinity; width=height=0; zoom=undefined; lastVideoTime=-1;
    box.hidden=tools.hidden=true; startButton.textContent='카메라 켜기'; startButton.setAttribute('aria-pressed','false');
    note=message; draw(); update();
  }
  function infer(generation) {
    if (generation!==cameraRequest || !detector) return;
    const now=performance.now();
    const track=stream?.getVideoTracks()[0];
    if (!track || track.readyState!=='live' || track.muted) {
      eye=null; frameAt=-Infinity; lastVideoTime=video.currentTime;
    } else if (video.readyState>=2 && video.currentTime!==lastVideoTime) {
      lastVideoTime=video.currentTime;
      frameSize();
      const currentZoom=track.getSettings().zoom;
      if (zoom!==undefined && currentZoom!==zoom) {
        clearCalibration(); note='카메라 배율이 바뀌었습니다. 자의 첫 번째 눈금을 다시 찍으세요.';
      }
      zoom=currentZoom;
      try {
        eye=selectSideEye(detector.detectForVideo(video,now).landmarks);
        frameAt=now;
      } catch {stop('눈 인식을 다시 시작하려면 카메라를 켜세요.');return;}
    } else if (now-frameAt>MAX_EYE_AGE) eye=null;
    draw(); update();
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
      track.addEventListener('mute',()=>{if(generation===cameraRequest){eye=null;frameAt=-Infinity;draw();update();}});
      video.srcObject=stream;await video.play();
      if (generation!==cameraRequest) return;
      note=''; box.hidden=tools.hidden=false;frameSize();update();listCameras(generation);
      const {createDetector}=await import('./workspace-vision.mjs?v=side-metric');
      const model=await createDetector(()=>generation===cameraRequest);
      if (generation!==cameraRequest) {model?.close();return;}
      detector=model; infer(generation);
    } catch (error) {
      if (generation===cameraRequest) stop(cameraErrors[error?.name] || '카메라와 눈 인식 모델을 열지 못했습니다. 다시 시도하세요.');
    }
  }
  listen(startButton,'click',()=>{if(active) stop(); else start();});
  listen(select,'change',()=>{if(active){stop();start();}});
  listen(navigator.mediaDevices,'devicechange',()=>{if(stream)listCameras(cameraRequest);});
  listen(globalThis.screen?.orientation,'change',()=>{
    if (active) {clearCalibration();eye=null;note='기기 방향이 바뀌었습니다. 처음부터 다시 보정하세요.';draw();update();}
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
      disconnectTimer=setTimeout(()=>{
        disconnectTimer=undefined; hasConnected=false;
        if(active)stop('제어판과 연결이 끊겨 촬영을 멈췄습니다. 연결을 확인하고 다시 켜세요.');
      },12000);
    }
  },onData(message){
    if (message?.type==='stop-capture') {
      stop('제어판에서 연결을 종료해 촬영을 멈췄습니다.'); return;
    }
    if (message?.type!=='reset-screen' || typeof message.id!=='string' || !message.id || message.id.length>128) return;
    if (resetId!==message.id) {resetId=message.id;clearScreen();}
    else update();
  }});
  const heartbeat=setInterval(()=>{if(!detector || performance.now()-frameAt>MAX_EYE_AGE) update();},750);
  return () => {
    if (disposed) return;
    disposed=true; events.abort(); clearInterval(heartbeat);clearTimeout(disconnectTimer);stop();link.close();container.replaceChildren();
  };
}
