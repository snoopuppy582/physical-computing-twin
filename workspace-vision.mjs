import {armJoints, isArmPointDetected, isArmPointVisible} from './workspace-arm-landmarks.mjs';
import {mountChairCamera} from './workspace-chair-camera.mjs?v=desk-control';
import {seatedLeanCue} from './workspace-seated-lean.mjs';
import {drawBody,rightArmStatus,showArmStatus} from './workspace-pose-overlay.mjs';
import {openPoseEngine} from './workspace-inference.mjs';
import {cameraObservation, watchFrameTime} from './workspace-observation.mjs';
import {createCameraMap} from './workspace-camera-map.mjs';
import {createWristAlignmentTracker, palmMidpoint} from './workspace-ergonomic-signals.mjs';
export {createDetector} from './workspace-inference.mjs';

const REFERENCE_KEY = 'workstation.camera.reference.v1';
const FRAME_INTERVAL_MS = 1000 / 15;
const NEAR_RATIO = 1.2;
const RELEASE_RATIO = 1.12;
const HOLD_MS = 2500;
const MAX_SAMPLE_GAP_MS = 2500;
const MIN_STABLE_MS = 850;
const FRESH_FRAME_MS = 1500;

async function cameraSignature(deviceId) {
  if (!deviceId) return '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(deviceId));
  return Array.from(new Uint8Array(digest,0,8), b => b.toString(16).padStart(2,'0')).join('');
}

const faceAndShoulders = { nose: 0, leftEye: 2, rightEye: 5, leftEar: 7, rightEar: 8, leftShoulder: 11, rightShoulder: 12 };
const positions = {...faceAndShoulders, leftElbow: 13, rightElbow: 14, leftWrist: 15, rightWrist: 16};
const pointOK = p => p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
  p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
const visible = p => pointOK(p) && (p.visibility ?? 0) >= .6 && (p.presence ?? 1) >= .6;

export function armTrackingState(landmarks, side) {
  const joints = armJoints[side];
  const wrist = landmarks?.[joints[2]];
  if (isArmPointDetected(wrist)) {
    if (wrist.y < 0) return '손목이 화면 위로 벗어남';
    if (wrist.y > 1) return '손목이 화면 아래로 벗어남';
    if (wrist.x < 0 || wrist.x > 1) return '손목이 화면 옆으로 벗어남';
  }
  const missing = joints.map((index, i) => isArmPointVisible(landmarks?.[index]) ? null :
    ['어깨', '팔꿈치', '손목'][i]).filter(Boolean);
  if (!missing.length) return '추적 중';
  return missing.length === joints.length ? '팔이 보이지 않음' : missing.join('·') + ' 확인 필요';
}

// Two-dimensional projection. The lateral axis points from the opposite
// shoulder to the selected shoulder, so it remains anatomical in a mirror.
export function measureArm(landmarks, side, aspect) {
  if (!landmarks || !Number.isFinite(aspect) || aspect <= 0) return {};
  const [other, shoulder, elbow, wrist] = (side === 'left' ? [12,11,13,15] : [11,12,14,16])
    .map(index => landmarks[index]);
  if (!visible(wrist)) return {reason:'손목이 보이지 않아요'};
  if (!visible(shoulder) || !visible(other)) return {reason:'양쪽 어깨가 보여야 해요'};
  const shoulderX = shoulder.x - other.x;
  const shoulderY = (shoulder.y - other.y) / aspect;
  const shoulderWidth = Math.hypot(shoulderX, shoulderY);
  if (shoulderWidth < .06) return {reason:'양쪽 어깨가 잘 보이게 앉아 주세요'};
  const dx = wrist.x - shoulder.x, dy = (wrist.y - shoulder.y) / aspect;
  const lateral = (dx * shoulderX + dy * shoulderY) / (shoulderWidth * shoulderWidth);
  const height = visible(elbow) ? (elbow.y - wrist.y) / (aspect * shoulderWidth) : null;
  return {lateral, height};
}

// Normalize to image width so aspect ratio does not change the eye-line length.
export function measurePose(poses, aspect) {
  if (!poses?.length) return { reason: '얼굴을 찾는 중' };
  if (poses.length !== 1) return { reason: '한 사람만 화면에 들어와 주세요' };
  const points = {};
  for (const [name, index] of Object.entries(positions)) {
    const p = poses[0][index];
    if (index >= 11 ? isArmPointVisible(p) : visible(p)) points[name] = { x: p.x, y: p.y };
  }
  const { leftEye, rightEye, nose } = points;
  if (!leftEye || !rightEye || !nose || !(aspect > 0)) return {points, reason: '두 눈이 보이도록 정면을 봐 주세요'};
  const dx = leftEye.x - rightEye.x, dy = (leftEye.y - rightEye.y) / aspect;
  const span = Math.hypot(dx, dy);
  if (span < 0.018) return {points, reason: '얼굴이 작게 잡혀 측정을 기다립니다'};
  const center = { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 };
  const noseOffset = ((nose.x - center.x) * dx + (nose.y - center.y) / aspect * dy) / (span * span);
  if (Math.abs(noseOffset) > 0.45 || Math.abs(dy) > span * 0.38) return {points, reason: '고개를 돌리는 동안 측정을 쉽니다'};
  return {points, span};
}

export function angleGate(state, fixed) {
  if (state?.connected && state.targetSaved) {
    if (state.matched !== true) return {reason: '화면을 저장한 기울기에 맞춰 주세요'};
    return {mode: 'imu', angle: Number.isFinite(state.angleDeg) ? state.angleDeg : null};
  }
  if (fixed) return {mode: 'fixed', angle: null};
  return {reason: state?.connected ? '화면 기준각을 저장하거나 아래의 고정 화면 모드를 선택하세요' :
    'IMU를 연결하거나 아래의 고정 화면 모드를 선택하세요'};
}

export function stableSpan(samples) {
  if (samples.length < 3) return null;
  const end = samples.at(-1).time;
  let first = samples.length - 3;
  while (first > 0 && end - samples[first].time < MIN_STABLE_MS) first--;
  const recent = samples.slice(first);
  if (end - recent[0].time < MIN_STABLE_MS || recent.some((s,i) => i > 0 &&
    (s.time <= recent[i-1].time || s.time-recent[i-1].time > MAX_SAMPLE_GAP_MS))) return null;
  const sorted = recent.map(s => s.span).sort((a,b) => a-b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return sorted.at(-1) - sorted[0] <= median * 0.1 ? median : null;
}

export function distanceState(ratio, now, last = {}) {
  if (last.near && ratio >= RELEASE_RATIO) return {near: true, since: last.since};
  if (ratio < NEAR_RATIO) return {near: false, since: null};
  const since = last.since ?? now;
  return {near: now - since >= HOLD_MS, since};
}

function validReference(ref) {
  return ref?.v === 1 && ['imu','fixed'].includes(ref.mode) && ref.span >= .018 && ref.span <= 1 &&
    Number.isFinite(ref.aspect) && ref.aspect > 0 && ref.aspect < 10 &&
    pointOK(ref.points?.nose) && pointOK(ref.points?.leftEye) && pointOK(ref.points?.rightEye) &&
    Object.values(ref.points).every(pointOK);
}

function drawOutline(ctx, width, height, points, reference, wristHand) {
  if (!points) return;
  const coords = p => [(1-p.x)*width, p.y*height];
  const color = reference ? '#ffffe3' : '#ffffff';
  ctx.save();
  ctx.strokeStyle = color; ctx.fillStyle = color;
  ctx.lineWidth = reference ? 2 : 3.5;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(0, 0, 0, .82)'; ctx.shadowBlur = 3;
  if (reference) ctx.setLineDash([6,5]);
  function line(names) {
    ctx.beginPath();
    let active = false;
    for (const name of names) {
      if (!points[name]) { active = false; continue; }
      const [x,y] = coords(points[name]);
      if (active) ctx.lineTo(x,y); else ctx.moveTo(x,y);
      active = true;
    }
    ctx.stroke();
  }
  line(['leftShoulder','rightShoulder']);
  line(['leftEar','leftEye','nose','rightEye','rightEar']);
  if (!reference) {
    ctx.strokeStyle = '#57f2bf';
    line(['leftShoulder','leftElbow','leftWrist']);
    ctx.strokeStyle = '#ffc75e';
    line(['rightShoulder','rightElbow','rightWrist']);
    if (wristHand && points.palm) {
      ctx.strokeStyle = '#80d9ff';
      line([wristHand+'Wrist','palm']);
    }
  }
  for (const p of Object.values(points)) {
    const [x,y] = coords(p);
    ctx.beginPath(); ctx.arc(x,y,reference ? 3 : 4,0,2*Math.PI); ctx.fill();
  }
  ctx.restore();
}

function sameSetup(ref, gate, aspect, cameraId) {
  if (Math.abs(aspect / ref.aspect - 1) > .025 || (ref.cameraId && cameraId && ref.cameraId !== cameraId))
    return '카메라 구성이 바뀌었습니다. 작업 거리 기준을 다시 저장하세요.';
  if (ref.mode !== gate.mode || (gate.mode === 'imu' && ref.angle !== null && gate.angle !== null && Math.abs(ref.angle-gate.angle) > 4))
    return '화면 설정이 바뀌었습니다. 작업 거리 기준을 다시 저장하세요.';
  return '';
}

export function mountVision(container, {
  getAngleState = () => null, onPose = () => {}, onMetrics = () => {}, onHandChange = () => {},
  getWorkspacePlace = () => ({mode:'away',epoch:null}), onObservation = () => {},
  onCameraChange = () => {}, onChairOffset = () => {}, initialHand = 'right', room = 'moon-2026-proposal'
} = {}) {
  container.innerHTML = `
    <section class="wv-card" aria-label="웹캠 자세 추적">
      <div class="wv-tools">
       <div class="wv-input">
        <div class="wv-line"><h3>카메라 입력</h3><button type="button" data-vision="start" class="wv-primary" aria-pressed="false">카메라 켜기</button></div>
        <div class="wv-standby" data-vision="standby"><span class="wv-camera-off">카메라 꺼짐</span></div>
        <div class="wv-preview" data-vision="preview" role="group" aria-label="카메라 미리보기. 의자 영역을 선택할 때 방향키로 이동하고 Enter로 저장합니다." hidden>
          <div class="wv-plot">
            <video data-vision="video" muted playsinline aria-label="내 웹캠 거울 영상"></video>
            <canvas data-vision="canvas" width="640" height="480" aria-label="얼굴·양팔 인식점과 마우스 손의 정렬선"></canvas>
            <span class="wv-chair-bounds" data-vision="chair-bounds" hidden></span>
          </div>
        </div>
        <div class="wv-tracking" data-vision="tracking" hidden>
          <span class="wv-side wv-left">왼팔 <b data-vision="left-arm"></b></span>
          <span data-vision="right-joints"></span><span class="wv-side wv-right">오른팔 <b data-vision="right-arm"></b></span>
          <p data-vision="wrist-guide" hidden>하늘색 선은 마우스 손의 손목에서 검지와 새끼손가락 중간으로 이어집니다.</p>
          <p data-vision="frame-help"></p>
        </div>
        <p class="wv-private">카메라 영상은 이 제어판에서만 보입니다.</p>
       </div>
       <div class="wv-settings">
        <section class="wv-group">
        <div class="wv-line"><h3>작업 거리</h3><span data-vision="state" role="status" class="wv-state">카메라 꺼짐</span></div>
        <div class="wv-metric"><span>기준 대비 얼굴 크기</span><strong data-vision="ratio">—</strong></div>
        <p data-vision="cue" class="wv-cue">편한 작업 거리를 기준으로 저장할 수 있어요.</p>
        <label class="wv-fixed"><input type="checkbox" data-vision="fixed">IMU 없이 화면 각도를 고정하고 사용</label>
        <button type="button" data-vision="save" disabled>작업 거리 기준 저장</button>
        <button type="button" data-vision="clear" class="wv-clear" hidden>저장한 기준 지우기</button>
        </section>
        <section class="wv-group wv-arm">
          <label class="wv-hand">마우스 쓰는 손
            <select data-vision="hand"><option value="right">오른손</option><option value="left">왼손</option></select>
          </label>
          <p class="wv-arm-status" data-vision="arm-status">손목 추적 대기</p>
          <dl>
            <div><dt>어깨에서 손목까지 옆 거리</dt><dd data-vision="lateral">—</dd></div>
            <div><dt>팔꿈치 기준 손목 높이</dt><dd data-vision="height">—</dd></div>
          </dl>
          <p class="wv-unit">화면에 보이는 어깨너비가 1배입니다.</p>
        </section>
        <div class="wv-group wv-chair" data-vision="chair-region" data-state="off" data-offset-z="">
          <label class="wv-fixed"><input type="checkbox" data-vision="chair-enabled">의자 앞뒤 이동 추적</label>
          <div class="wv-chair-detail" data-vision="chair-detail" hidden>
            <p>카메라를 고정하고, 등받이에서 몸에 가리지 않는 무늬나 모서리를 선택하세요. 드래그하면 범위를 바꿀 수 있어요.</p>
            <span data-vision="chair-state" role="status">카메라를 먼저 켜세요.</span>
            <span data-vision="chair-distance"></span>
            <button type="button" data-vision="chair-save" disabled>현재 의자 위치 저장</button>
            <button type="button" data-vision="chair-choice" class="wv-clear" hidden>의자 부분 다시 선택</button>
          </div>
        </div>
       </div>
      </div>
    </section>`;
  const el = key => container.querySelector(`[data-vision="${key}"]`);
  const ui = Object.fromEntries(['preview','standby','video','canvas','tracking','left-arm','right-arm','frame-help','state','ratio','cue','start','save','fixed','clear','hand','arm-status','lateral','height','chair-region','chair-enabled'].map(k => [k,el(k)]));
  const ctx = ui.canvas.getContext('2d');
  const video = ui.video;
  const wristGuide = el('wrist-guide');
  const events = new AbortController();
  const chair = mountChairCamera(container, video, ui.preview, events, onChairOffset);
  const roomMap = createCameraMap();
  const wristTracker = createWristAlignmentTracker();
  let generation = 0, active = false, loaded = false, stream, detector, timer, reference = null;
  let clock = null, observationSeq = 0;
  let aspect = 4/3, points = null, samples = [], near = {}, sampleTime = null, setupKey = '', cameraId = '';
  let overlayPoints=null;
  const jointStatus=el('right-joints');
  let lastFrame = null, frameAt = null, observedAt = null;
  let framePlace = null, wristAlignment = null, wristHand = null;
  let distanceRatio = null, arm = {}, chairAt = null;
  const referenceKey = room === 'moon-2026-proposal' ? REFERENCE_KEY : REFERENCE_KEY + '.' + room;
  ui.hand.value = initialHand === 'left' ? 'left' : 'right';
  try { const saved = JSON.parse(localStorage.getItem(referenceKey)); if (validReference(saved)) reference = saved; } catch {}
  function status(title, cue) { if (ui.state.textContent !== title) ui.state.textContent=title; if (ui.cue.textContent !== cue) ui.cue.textContent=cue; }
  function showArm() {
    arm = measureArm(lastFrame?.landmarks, ui.hand.value, aspect);
    const {reason, lateral, height} = arm;
    const direction = (value, pos, neg, level) => Math.abs(value) < .05 ? level :
      `${value > 0 ? pos : neg} ${Math.abs(value).toFixed(1)}배`;
    ui['arm-status'].textContent = reason || (Number.isFinite(lateral) ? '손목 추적 중' : '손목 추적 대기');
    ui.lateral.textContent = Number.isFinite(lateral) ? direction(lateral, '바깥', '몸쪽', '어깨선') : '—';
    ui.height.textContent = Number.isFinite(height) ? direction(height, '위로', '아래로', '같은 높이') :
      Number.isFinite(lateral) ? '팔꿈치 미인식' : '—';
  }
  function setHand(side) {
    ui.hand.value = side === 'left' ? 'left' : 'right';
    if (wristHand !== ui.hand.value) {
      wristTracker.reset(); wristAlignment = null; wristHand = null;
      if (points) delete points.palm;
    }
    showArm();
    onHandChange(ui.hand.value);
    sendMetrics(); draw();
  }
  function sendMetrics() {
    const state = ui['chair-region'].dataset.state;
    if (!active || !ui['chair-enabled'].checked || ['unconfigured','selected','selecting','weak'].includes(state)) chairAt = null;
    const current = getWorkspacePlace();
    const freshFrame = frameAt !== null && performance.now() - frameAt <= FRESH_FRAME_MS &&
      framePlace?.epoch === current?.epoch && framePlace?.mode === current?.mode;
    const freshPose = Boolean(lastFrame && freshFrame);
    onMetrics({observedAt:freshFrame && (lastFrame || wristAlignment) ? observedAt : null,
      mode:current?.mode ?? null, sceneEpoch:current?.epoch ?? null,
      wristAlignment:freshFrame ? wristAlignment : null, wristHand:freshFrame ? wristHand : null,
      distanceRatio:freshPose ? distanceRatio : null, near:freshPose && distanceRatio !== null ? Boolean(near.near) : null,
      lateral:freshPose ? arm.lateral ?? null : null, height:freshPose ? arm.height ?? null : null,
      handStatus:freshPose ? ui['arm-status'].textContent : '손목 추적 대기',
      chairState:state, chairAt});
  }
  function clearMotion() {
    overlayPoints=null; lastFrame = null; observedAt = null;
    framePlace = null; wristAlignment = wristHand = null; wristTracker.reset();
    showArm();
    resetWindow();
    sendMetrics();
    onPose(null);
  }
  function showTracking(poseCount) {
    const left = armTrackingState(lastFrame?.landmarks, 'left');
    const right = armTrackingState(lastFrame?.landmarks, 'right');
    const help = poseCount > 1 ? '한 사람만 화면에 들어와 주세요.' :
      left === '추적 중' && right === '추적 중' ? '' :
        '손을 들었을 때 손목과 팔꿈치가 영상에 보이도록 뒤로 조금 물러나세요.';
    for (const [key, text] of [['left-arm', left], ['right-arm', right], ['frame-help', help]]) {
      if (ui[key].textContent !== text) ui[key].textContent = text;
    }
    ui['frame-help'].hidden = !help;
  }
  function draw() {
    ctx.clearRect(0,0,ui.canvas.width,ui.canvas.height);
    showArmStatus(jointStatus,rightArmStatus(overlayPoints));
    if (active) {
      drawOutline(ctx,ui.canvas.width,ui.canvas.height,reference?.points,true);
      drawBody(ctx,ui.canvas.width,ui.canvas.height,overlayPoints,true);
      if(wristAlignment && points?.palm && points[wristHand+'Wrist'])drawOutline(ctx,ui.canvas.width,ui.canvas.height,{[wristHand+'Wrist']:points[wristHand+'Wrist'],palm:points.palm},false,wristHand);
    }
    wristGuide.hidden = !active || !wristAlignment;
    ui.clear.hidden = !reference;
  }
  function resetWindow() { samples = []; near = {}; distanceRatio = null; sampleTime = null; ui.ratio.textContent='—'; ui.save.disabled = true; }
  function discardFrame() {
    onObservation(null); frameAt=null; chair.unavailable(); clearMotion();
    showTracking(0); points=null; draw();
  }
  function stop(message = '편한 작업 거리를 기준으로 저장할 수 있어요.') {
    generation++;
    active = loaded = false;
    clearTimeout(timer);
    stream?.getTracks().forEach(t => t.stop()); stream = null;
    video.pause(); video.srcObject = null;
    delete video.dataset.engine;
    detector?.close(); detector = null;
    clock?.close(); clock = null; roomMap.reset();
    onObservation(null);
    points=null; setupKey = ''; cameraId = '';
    frameAt=null; chair.reset(); clearMotion(); draw(); onCameraChange(false);
    ui.preview.hidden = ui.tracking.hidden = true;
    ui.standby.hidden = false; ui.standby.firstElementChild.textContent = '카메라 꺼짐';
    ui.start.setAttribute('aria-pressed','false');
    ui.start.textContent='카메라 켜기'; status('카메라 꺼짐',message);
  }
  function gateNow() { return angleGate(getAngleState(), ui.fixed.checked); }
  function sample(result, now, place) {
    const measured = measurePose(result.landmarks, aspect);
    const chairReading = chair.sample(result.landmarks, measured.span, getAngleState(), now);
    if (Number.isFinite(chairReading?.observedAt)) chairAt = chairReading.observedAt;
    frameAt = now;
    if (framePlace?.epoch !== place?.epoch || framePlace?.mode !== place?.mode) wristTracker.reset();
    framePlace = place;
    observedAt = Math.round(performance.timeOrigin + now);
    const landmarks = result.landmarks?.length === 1 ? result.landmarks[0] : null;
    overlayPoints=landmarks;
    wristHand = ui.hand.value;
    wristAlignment = wristTracker.sample(landmarks, wristHand, video.videoWidth, video.videoHeight, now);
    const hasAnchor = landmarks && (isArmPointVisible(landmarks[11]) || isArmPointVisible(landmarks[12]) ||
      (visible(landmarks[0]) && visible(landmarks[2]) && visible(landmarks[5])));
    lastFrame = hasAnchor ? {landmarks, worldLandmarks:result.worldLandmarks?.[0] ?? [], aspect, leanCue:seatedLeanCue(chairReading)} : null;
    showArm();
    showTracking(result.landmarks?.length ?? 0);
    const gate = gateNow();
    const key = gate.mode ?? '';
    points=measured.points ?? null;
    if (points && wristAlignment) points.palm = palmMidpoint(landmarks, wristHand);
    if (key !== setupKey || (sampleTime !== null && now - sampleTime > MAX_SAMPLE_GAP_MS)) resetWindow();
    setupKey=key;
    if (gate.reason || measured.reason) {
      resetWindow();
      const reason = measured.reason || gate.reason;
      status('비교 대기', reason);
    } else {
      sampleTime=now;
      samples.push({time:now,span:measured.span});
      samples=samples.filter(s => now-s.time <= MAX_SAMPLE_GAP_MS*2);
      ui.save.disabled = stableSpan(samples) === null;
      const mismatch = reference && sameSetup(reference,gate,aspect,cameraId);
      if (reference && !mismatch) {
        const ratio = measured.span/reference.span;
        distanceRatio = ratio;
        near=distanceState(ratio,now,near);
        ui.ratio.textContent=Math.round(ratio*100)+'%';
        status(near.near ? '거리 확인' : '기준 비교 중',near.near ?
          '평소보다 화면에 가까워졌습니다. 거리를 확인하거나 글자를 키워 보세요.' :
          '저장한 위치와 현재 얼굴 크기를 비교하고 있습니다.');
      } else {
        near={}; distanceRatio=null; ui.ratio.textContent='—';
        status('기준 설정',mismatch || '편한 거리에 앉아 정면을 보고 기준을 저장하세요.');
      }
    }
    sendMetrics(); onPose(lastFrame); draw();
  }
  function loop(token) {
    if (token !== generation || !loaded) return;
    let previousTime = -1, previousWidth = 0, previousHeight = 0, previousZoom;
    const run = async () => {
      if (token !== generation || !loaded) return;
      const started = performance.now();
      const place = getWorkspacePlace();
      roomMap.setPlace(place);
      const track = stream?.getVideoTracks()[0];
      if (track?.readyState === 'live' && !track.muted && video.readyState >= 2 && video.currentTime !== previousTime) {
        previousTime=video.currentTime;
        const w = video.videoWidth, h = video.videoHeight, zoom = track.getSettings().zoom;
        const nextAspect = w / h;
        if (w !== previousWidth || h !== previousHeight || zoom !== previousZoom) {
          roomMap.reset(); wristTracker.reset();
          previousWidth = w; previousHeight = h; previousZoom = zoom;
        }
        if (Number.isFinite(nextAspect) && nextAspect > 0 && aspect !== nextAspect) {
          aspect = nextAspect;
          ui.canvas.height = Math.round(ui.canvas.width / aspect);
          resetWindow();
        }
        try {
          const capture = clock.read(started);
          roomMap.tick(video,capture.timestamp,place);
          const result = await detector.detect(video,started);
          if (token !== generation) return;
          const current = getWorkspacePlace();
          if (result && place?.epoch === current?.epoch && place?.mode === current?.mode &&
              w === video.videoWidth && h === video.videoHeight &&
              performance.now()-capture.timestamp < FRESH_FRAME_MS) {
            video.dataset.engine = result.engine;
            if (place?.epoch && place.epoch === current?.epoch) {
              onObservation(cameraObservation(result,{seq:++observationSeq,...capture,width:w,height:h,
                epoch:place.epoch,camera:roomMap.current(capture.timestamp,current)}));
            }
            sample(result,capture.timestamp,place);
          } else {
            discardFrame();
          }
        }
        catch { if (token === generation) stop('윤곽을 읽지 못했습니다. 카메라를 다시 켜 주세요.'); return; }
      }
      // Include inference time in the target period and leave slow devices time to render.
      timer=setTimeout(run,Math.max(16, FRAME_INTERVAL_MS - (performance.now() - started)));
    };
    run();
  }
  async function start() {
    if (active) { stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia) { stop('카메라를 지원하는 브라우저에서 HTTPS로 접속하세요.'); return; }
    const token=++generation;
    active=true; ui.start.setAttribute('aria-pressed','true'); ui.standby.firstElementChild.textContent='카메라 연결 중';
    ui.start.textContent='카메라 끄기'; status('카메라 연결 중','브라우저에서 카메라 접근을 허용해 주세요.');
    try {
      const incoming=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:'user',width:{ideal:640},height:{ideal:480}}});
      if (token!==generation) { incoming.getTracks().forEach(t=>t.stop()); return; }
      stream=incoming;
      const track=incoming.getVideoTracks()[0];
      const signature=await cameraSignature(track.getSettings().deviceId);
      if (token!==generation) return;
      cameraId=signature;
      track.addEventListener('ended',()=>{if(token===generation) stop('카메라 연결이 끊겼습니다.');},{once:true});
      video.srcObject=incoming; await video.play();
      if (token!==generation) return;
      aspect=video.videoWidth/video.videoHeight || 4/3;
      ui.canvas.height=Math.round(ui.canvas.width/aspect);
      ui.preview.hidden = false; ui.standby.hidden = true; onCameraChange(true);
      status('윤곽 모델 준비 중','처음 사용할 때 자세 모델을 불러옵니다.');
      clock = watchFrameTime(video);
      const local=await openPoseEngine({isCurrent:()=>token===generation});
      if (token!==generation) { local?.close(); return; }
      detector=local; loaded=true;
      showTracking(0); ui.tracking.hidden=false;
      loop(token);
    } catch (err) {
      if (token!==generation) return;
      const msgs={NotAllowedError:'카메라 접근이 허용되지 않았습니다. 브라우저의 사이트 권한을 확인하세요.',NotFoundError:'연결된 카메라를 찾을 수 없습니다.',NotReadableError:'다른 앱이 카메라를 사용 중인지 확인하세요.'};
      stop(msgs[err?.name] || '카메라 또는 자세 모델을 열지 못했습니다. 연결을 확인하고 다시 시도하세요.');
    }
  }
  ui.start.addEventListener('click',start,{signal:events.signal});
  ui.hand.addEventListener('change',()=>setHand(ui.hand.value),{signal:events.signal});
  ui['chair-enabled'].addEventListener('change',sendMetrics,{signal:events.signal});
  el('chair-choice').addEventListener('click',sendMetrics,{signal:events.signal});
  ui.fixed.addEventListener('change',()=>{resetWindow(); sendMetrics();},{signal:events.signal});
  ui.save.addEventListener('click',()=>{
    const span=stableSpan(samples), gate=gateNow();
    if (!active || !span || gate.reason || setupKey!==gate.mode || sampleTime===null || performance.now()-sampleTime>FRESH_FRAME_MS) return;
    const outline=Object.fromEntries(Object.entries(points).filter(([key]) => Object.hasOwn(faceAndShoulders,key)));
    reference={v:1,span,aspect,points:outline,mode:gate.mode,angle:gate.angle,cameraId};
    try { localStorage.setItem(referenceKey,JSON.stringify(reference)); } catch {}
    resetWindow(); sendMetrics(); draw(); status('기준 저장됨','현재 작업 거리와 윤곽을 기준으로 저장했습니다.');
  },{signal:events.signal});
  ui.clear.addEventListener('click',()=>{
    reference=null; resetWindow();
    try { localStorage.removeItem(referenceKey); } catch {}
    sendMetrics(); draw(); status(active ? '기준 설정' : '카메라 꺼짐','저장한 기준을 지웠습니다.');
  },{signal:events.signal});
  window.addEventListener('pagehide',()=>stop(),{signal:events.signal});
  // Inference can itself be stalled. Expire displayed measurements even when
  // the next detection has not returned yet, including after a location switch.
  const expiryTimer = setInterval(()=>{
    if (!active || frameAt === null) return;
    const current = getWorkspacePlace();
    if (performance.now()-frameAt > FRESH_FRAME_MS || framePlace?.epoch !== current?.epoch ||
        framePlace?.mode !== current?.mode) {
      roomMap.reset(); discardFrame(); status('비교 대기','새 카메라 프레임을 기다립니다.');
    }
  },250);
  globalThis.screen?.orientation?.addEventListener('change',()=>{
    roomMap.reset(); wristTracker.reset(); wristAlignment = null;
    if (points) delete points.palm;
    sendMetrics(); draw();
  },{signal:events.signal});
  draw();
  const dispose = () => { clearInterval(expiryTimer); events.abort(); stop(); container.replaceChildren(); };
  return Object.assign(dispose,{setHand,toggleCamera:start,isActive:()=>active});
}
