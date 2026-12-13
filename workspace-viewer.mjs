import {simulated, localRoom, connectDemoFan} from './desk-mode.mjs';
import {mountDeskHistory} from './desk-history.mjs?v=v10-1';
import {roomFromURL, STALE_MS} from './cooler-core.mjs';
import {connectCooler} from './cooler-mqtt.mjs';
import {liveTemperatures, validThreshold} from './cooler-thermal.mjs';
import {createWorkspaceReceiver} from './workspace-sync.mjs?v=perf1';
import {mountErgonomics} from './workspace-ergonomics-ui.mjs?v=ergonomics1';

const $ = id => document.getElementById(id);
const stage = $('human-model');
const sessionLog = mountDeskHistory($('desk-history'));
let loggedAt = 0;
if (!simulated) $('usb-body').addEventListener('desk-usb-status', event => sessionLog.recordUSB(event.detail));
const updateErgonomics = mountErgonomics($('viewer-ergonomics'));
const number = new Intl.NumberFormat('ko-KR', {maximumFractionDigits:1});
const groups = new Set(['panel', 'pose', 'chair', 'angle', 'lid', 'sound', 'thermal', 'side-posture', 'location', 'multiview']);
const slotNames = {front:'정면', side:'측면', oblique:'사선'};
const chairLabels = {
  nearer:'앞으로', farther:'뒤로', stationary:'제자리', 'body-only':'상체만 접근',
  acquiring:'기준 확인 중', lost:'추적 끊김 · 위치 유지', 'camera-moved':'화면 이동 · 위치 유지'
};
const poses = document.querySelectorAll('button[data-body-mode]');
const views = document.querySelectorAll('button[data-view]');
let room, receiver, model, mqtt, timer, generation = 0;
let bodyMode = 'human', view = 'three-quarter';
let signal, duty, ack, lastCommand, lastReport, broker;
let sceneError, scanState, humanState, contextLost;
let lastAux;
let recordingUntil=0;
let latencyChannel, mappedTimes={}, frontTime=null;
let lastFrame, lastHand, lastZ, lastAngle, lastLid, lastDuty;
let place, sceneEpoch, lastJoints, placeOpenedAt;
const state = new Map();
const linked = new Set();

function write(id, text) {
  const element = $(id);
  if (element && element.textContent !== text) element.textContent = text;
}

function fresh(at, now, maxAge) {
  return Number.isFinite(at) && at <= now + 1500 && now - at <= maxAge;
}

function value(n) { return Number.isFinite(n) ? number.format(n) : '—'; }

function initialPlace() {
  const explicit = new URL(location.href).searchParams.get('place');
  if (explicit === 'away' || explicit === 'home') return explicit;
  try {
    const saved = localStorage.getItem('desk-twin.place.v1.' + room);
    return saved === 'away' || saved === 'home' ? saved : null;
  } catch { return null; }
}

function selectPlace(mode, updateURL) {
  if ((mode !== 'away' && mode !== 'home') || place === mode) return;
  place = mode;
  sceneEpoch = null;
  stage.dataset.place = mode;
  const url = new URL(location.href);
  url.searchParams.set('place',mode);
  if (updateURL) history.replaceState(history.state,'',url);
  const home = mode === 'home';
  const title = home ? '내 방 디지털 트윈' : '외부 작업 공간';
  write('twin-title',title);
  document.title = 'DESK TWIN · ' + title;
  write('scene-heading',home ? '내 책상' : '기준 모형');
  stage.setAttribute('aria-label',home ? '스캔한 내 책상과 의자, 사람과 노트북의 3D 장면' : '외부에서 관측한 자세와 노트북 경사를 표시하는 기준 모형');
  scanState = home ? 'loading' : 'away';
  if (state.get('multiview')?.mode !== mode) state.delete('multiview');
  lastJoints = undefined;
  model?.setPlace(mode);
  updateSceneStatus();
  renderMultiview(Date.now());
  renderPosture(Date.now());
}

function renderMultiview(now) {
  const latest = state.get('multiview');
  const sample = latest?.mode === place && fresh(latest.updatedAt,now,1800) ? latest : null;
  const slots = Array.isArray(sample?.slots) ? Object.keys(slotNames).filter(slot => sample.slots.includes(slot)) : [];
  const observed = slots.length;
  const located = Math.max(0,Math.min(observed,Number(sample?.localized) || 0));
  const joints = place === 'home' && scanState === 'ready' && located >= 2 && Array.isArray(sample.joints) && sample.joints.length
    ? sample.joints : null;
  if (model && lastAux!==sample?.auxiliary) {
    lastAux=sample?.auxiliary;
    model.setAuxiliary?.(lastAux || []);
  }
  if (joints !== lastJoints) {
    mappedTimes = joints ? sample.renderedSources ?? {} : {};
    const count = model?.setMapJoints(joints || []) || 0;
    stage.dataset.mapJoints = String(count);
    lastJoints = joints;
  }
  const drawn = Number(stage.dataset.mapJoints) || 0;
  if (stage.dataset.cameraCount !== String(observed)) stage.dataset.cameraCount = String(observed);
  write('viewer-camera-count',observed + '/3');
  write('viewer-camera-slots',observed ? slots.map(slot => slotNames[slot]).join(' · ') : '연결 대기');
  let status = '방 스캔과 카메라 위치 일치 대기';
  if (place === 'away') status = '외부 · 카메라 관측';
  else if (drawn) status = '위치 일치 ' + located + '대 · 공간 관절 ' + drawn + '개';
  else if (located) status = '위치 일치 ' + located + '대 · 관절 교차 대기';
  write('viewer-map-status',status);
  const coverage = Number(sample?.coverage) || 0;
  const recovered = Number(sample?.complementary) || 0;
  const coverageLabel = recovered ? '다른 시점이 보완한 관절 ' + recovered + '개' : '보이는 관절 ' + coverage + '개';
  write('viewer-coverage',coverage ? coverageLabel : '');
  $('viewer-coverage').hidden = !coverage;
  $('map-legend').hidden = !drawn;
}

function updateLink() {
  const connected = linked.size > 0;
  write('link-state', simulated ? '시뮬레이션 · 실물 제어 꺼짐' : connected ? '3D 장면 연동 중' : '장면 연결 대기');
  $('link-state').dataset.live = String(connected);
  if ($('connection-help')) $('connection-help').hidden = connected;
}

function updateSceneStatus() {
  const message = contextLost ? '3D 화면 복구 중' : sceneError || (humanState === 'loading' ? '인체 불러오는 중' : '');
  write('scene-status', message);
  if ($('scene-status')) $('scene-status').hidden = !message;
  const roomMessage = ['loading','rendering'].includes(scanState) && !sceneError && !contextLost ? '방 스캔 불러오는 중' :
    scanState === 'fallback' && !sceneError ? '방 스캔을 열지 못해 기본 장면을 표시합니다.' : '';
  write('room-status', roomMessage);
  if ($('room-status')) $('room-status').hidden = !roomMessage;
}

function renderPose(now) {
  const pose = state.get('pose');
  const frame = pose?.active && fresh(pose.frameAt, now, 2500) ? pose.frame ?? null : null;
  const hand = pose?.hand === 'left' ? 'left' : 'right';
  if (hand !== lastHand) model?.setHand(hand);
  if (frame !== lastFrame) { frontTime = frame ? pose.frameAt : null; model?.setFrame(frame); }
  lastFrame = frame;
  lastHand = hand;
  const fromMap = stage.dataset.mapPose === 'true';
  const tracking = frame || fromMap ? 'live' : pose?.active ? 'waiting' : 'off';
  if (stage.dataset.tracking !== tracking) stage.dataset.tracking = tracking;
  const metrics = frame ? pose.metrics : null;
  write('distance-status', Number.isFinite(metrics?.distanceRatio)
    ? (metrics.near ? '가까움 · ' : '') + '얼굴 크기 ' + Math.round(metrics.distanceRatio * 100) + '%' : '—');
  let wrist = '—';
  if (Number.isFinite(metrics?.lateral)) {
    const direction = (v, positive, negative) => number.format(Math.abs(v)) + '배 ' + (v >= 0 ? positive : negative);
    const lateral = Math.abs(metrics.lateral) < .05 ? '어깨선' : direction(metrics.lateral, '바깥', '안쪽');
    wrist = (hand === 'left' ? '왼손' : '오른손') + ' · ' + lateral;
    if (Number.isFinite(metrics.height)) wrist += ' / ' + (Math.abs(metrics.height) < .05 ? '팔꿈치 높이' : direction(metrics.height, '위', '아래'));
  }
  write('hand-status', wrist);
}

function renderPosture(now) {
  const pose = state.get('pose');
  const {neck, back} = updateErgonomics({side:state.get('side-posture'), metrics:pose?.active ? pose.metrics : null,
    hand:pose?.hand, mode:place, sceneEpoch}, now);
  const profile = [neck[0], back[0]];
  const sideTracking = profile.some(status => ['forward','back','baseline'].includes(status));
  write('pose-status', stage.dataset.mapPose === 'true' ? '공간 관절 반영' : lastFrame ? '상체 추적 중' :
    sideTracking ? '측면 자세 관측 중' : profile.includes('acquiring') ? '측면 기준 잡는 중' :
    pose?.active ? '사람 인식 대기' : '기본 착석 자세');
  write('side-posture-status', ['forward','back','baseline','acquiring'].includes(neck[0]) ? neck[1] : '—');
}

function renderChair(now) {
  const chair = state.get('chair');
  const source = Number.isFinite(chair?.z) && ['manual', 'camera'].includes(chair.source) ? chair.source : 'none';
  const z = source === 'none' ? 0 : Math.max(-.25, Math.min(.25, chair.z));
  if (z !== lastZ) {
    model?.setChairOffset({x:0, z});
    lastZ = z;
    stage.dataset.chairZ = String(z);
  }
  if (stage.dataset.chairSource !== source) stage.dataset.chairSource = source;
  let label = '기준 대기';
  if (source === 'manual') label = '수동 배치';
  if (source === 'camera') {
    label = chairLabels[chair.chairState] || (z > .01 ? '앞으로' : z < -.01 ? '뒤로' : '제자리');
    if (!fresh(chair.at, now, 3000) && !['lost', 'camera-moved'].includes(chair.chairState)) label = '최근 위치 유지';
  }
  write('chair-status', label);
}

function renderAngle(now) {
  const angle = state.get('angle');
  const reading = angle?.sample;
  const boardLive = angle?.connection === 'connected' && fresh(reading?.at, now, 6000);
  const degrees = boardLive && Number.isFinite(reading.angleDeg) ? reading.angleDeg : null;
  const lid = state.get('lid');
  const lidState = fresh(lid?.at, now, 6000) && ['open', 'closed'].includes(lid.state) ? lid.state : null;
  if (lastLid !== lidState) {
    model?.setLidState(lidState);
    lastLid = lidState;
  }
  if (degrees !== lastAngle) {
    model?.setScreenAngle(degrees);
    lastAngle = degrees;
  }
  write('angle-current', value(degrees));
  write('lid-status', lidState === 'closed' ? '닫힘' : lidState === 'open' ? '열림' : '수신 대기');
  write('angle-reference', value(boardLive ? reading.referenceDeg : null));
  write('angle-led', !boardLive ? '수신 대기' : reading.ledOwner === 'flight' ? '비행기 실습 사용 중' :
    reading.ledGreen ? '초록 · 기준 일치' : degrees === null ? '측정 대기' :
    Number.isFinite(reading.referenceDeg) ? '꺼짐' : '기준 미설정');
  if ($('angle-led')) $('angle-led').dataset.live = String(Boolean(boardLive && reading.ledGreen));
}

function renderThermal(now) {
  const thermal = state.get('thermal');
  const temperatures = liveTemperatures(thermal, now);
  model?.setTemperatures?.({...temperatures, threshold:validThreshold(thermal?.threshold) ? thermal.threshold : null});
  for (const key of ['cpu','gpu']) {
    const high = validThreshold(thermal?.threshold) && temperatures[key] >= thermal.threshold;
    $(key + '-temp').classList.toggle('is-hot', high);
  }
  if (now - loggedAt >= 960) {
    loggedAt = now;
    const angle = state.get('angle');
    const measured = angle?.connection === 'connected' && fresh(angle.sample?.at, now, 6000)
      && Number.isFinite(angle.sample?.angleDeg);
    const reference = measured && Number.isFinite(angle.sample.referenceDeg);
    sessionLog.update({now, simulated, cpu:temperatures.cpu, gpu:temperatures.gpu,
      cpuAt:temperatures.cpu === null ? null : thermal?.cpuAt,
      gpuAt:temperatures.gpu === null ? null : thermal?.gpuAt,
      angleDeg:measured ? angle.sample.angleDeg : null, referenceDeg:reference ? angle.sample.referenceDeg : null,
      angleAt:measured ? angle.sample.at : null,
      threshold:thermal?.threshold ?? null, duty:signal === 'active' ? duty : null,
      matched:reference ? angle.sample.matched : null});
  }
  write('cpu-temp', value(temperatures.cpu));
  write('gpu-temp', value(temperatures.gpu));
  const setting = thermal?.mode === 'auto' && validThreshold(thermal.threshold) ? '자동 · ' + thermal.threshold + '°C부터 강풍' :
    thermal?.mode === 'manual' ? '수동' : '';
  write('fan-setting', setting);
  if ($('fan-setting')) $('fan-setting').hidden = !setting;
}

function renderSound() {
  const sound = state.get('sound');
  const enabled = [];
  if (sound?.stream) enabled.push(sound.loading ? '시냇물 준비 중' : '시냇물');
  if (sound?.cue) enabled.push('각도 확인음');
  write('sound-status', !sound ? '—' : sound.muted || sound.volume === 0 ? '음소거' : enabled.join(' · ') || '꺼짐');
}

function renderFan() {
  if (lastDuty !== duty) {
    model?.setFanDuty(duty);
    lastDuty = duty;
  }
  write('fan-duty', signal === 'active' ? value(duty) : '—');
  const rotor = document.querySelector('.rotor');
  rotor.classList.toggle('running', signal === 'active' && duty > 0);
  rotor.style.setProperty('--turn', (120 / Math.max(duty, 1)) + 's');
  const message = signal === 'active' ? (duty ? (simulated ? '모의 출력 반영' : 'MQTT 출력 반영') : '정지 명령 반영') :
    signal === 'stale' ? '신호 끊김 · 정지' : broker === 'connected' ? '제어 명령 대기' :
    broker === 'connecting' || broker === 'subscribing' ? 'MQTT 연결 중' : 'MQTT 연결 대기';
  write('fan-status', message);
}

// Only received MQTT commands drive the simulated rotor. Neither the local
// slider nor a telemetry heartbeat confirms that a fan command was delivered.
function report() {
  if (model && !contextLost && stage.querySelector('canvas')) mqtt?.status({duty, signal, ack});
}

function selectControls() {
  for (const button of poses) button.setAttribute('aria-pressed', String(button.dataset.bodyMode === bodyMode));
  for (const button of views) button.setAttribute('aria-pressed', String(button.dataset.view === view));
}

for (const button of poses) button.addEventListener('click', () => {
  bodyMode = button.dataset.bodyMode;
  model?.setBodyMode(bodyMode);
  selectControls();
});
for (const button of views) button.addEventListener('click', () => {
  view = button.dataset.view;
  model?.setView(view);
  selectControls();
});

stage.addEventListener('webglcontextlost', event => {
  event.preventDefault();
  contextLost = true;
  updateSceneStatus();
}, true);
stage.addEventListener('webglcontextrestored', () => {
  contextLost = false;
  model?.setFanDuty(duty);
  updateSceneStatus();
  report();
}, true);

function tick() {
  const now = Date.now();
  renderPose(now);
  renderMultiview(now);
  renderPosture(now);
  renderChair(now);
  renderAngle(now);
  renderThermal(now);
  if (signal === 'active' && now - lastCommand > STALE_MS) {
    duty = 0;
    signal = 'stale';
    renderFan();
    report();
  }
  if (now - lastReport >= 2000) {
    lastReport = now;
    report();
  }
}

async function loadScene(token) {
  try {
    const {mountHuman} = await import('./workspace-human.mjs?v=v10-1');
    if (token !== generation) return;
    model = mountHuman(stage, {place,
      onPoseDrawn(readPose,auxTimes,rightWrist) {
        const times = {...(frontTime ? {front:frontTime} : {}), ...auxTimes,...mappedTimes};
        latencyChannel?.postMessage({epoch:sceneEpoch,times,rightWrist,drawn:Date.now(),pose:Date.now()<recordingUntil?readPose():undefined});
      },
      onStatus({state, message}) {
        if (token !== generation) return;
        humanState = state;
        sceneError = state === 'error' ? message || '3D 인체를 열지 못했습니다.' : '';
        updateSceneStatus();
      },
      onRoomState(state) {
        if (token !== generation) return;
        scanState = state;
        lastJoints = undefined;
        updateSceneStatus();
        renderMultiview(Date.now());
      }
    });
    model.setBodyMode(bodyMode);
    model.setView(view);
    // Sources may arrive while loading the renderer. Apply the latest snapshot.
    lastLid = lastAngle = lastFrame = lastZ = lastDuty = lastHand = lastJoints = undefined;
    tick();
    renderFan();
    report();
  } catch {
    if (token !== generation) return;
    sceneError = '3D 장면을 열지 못했습니다. 페이지를 새로고침해 주세요.';
    updateSceneStatus();
  }
}

function start() {
  room = roomFromURL(location.href);
  latencyChannel=typeof BroadcastChannel==='function'?new BroadcastChannel('desk-latency:'+room):null;
  if(latencyChannel)latencyChannel.onmessage=({data})=>{
    if(data?.op==='record' && data.epoch===sceneEpoch)recordingUntil=Math.min(Date.now()+25000,data.until);
  };
  // Old control tabs replay their original location when a viewer joins.
  // A local location choice takes priority over that replay.
  const linkedPlace = initialPlace();
  placeOpenedAt = linkedPlace ? Date.now() : 0;
  const token = ++generation;
  write('room-label', room);
  state.clear();
  linked.clear();
  loggedAt = 0;
  duty = lastCommand = lastReport = 0;
  signal = 'waiting';
  ack = null;
  broker = 'connecting';
  humanState = scanState = 'loading';
  sceneError = '';
  contextLost = false;
  place = undefined;
  selectPlace(linkedPlace || 'home',false);
  lastLid = lastAngle = lastFrame = lastZ = lastDuty = lastHand = undefined;
  selectControls();
  updateLink();
  updateSceneStatus();
  renderSound();
  renderFan();
  tick();
  receiver = createWorkspaceReceiver(localRoom(room), (group, data, meta) => {
    if (token !== generation || !groups.has(group)) return;
    state.set(group, data);
    if (meta.connected) linked.add(group); else linked.delete(group);
    updateLink();
    const now = Date.now();
    if (group === 'location') {
      if (!data) sceneEpoch = null;
      else if (data.mode === place || meta.updatedAt >= placeOpenedAt) {
        selectPlace(data.mode,true);
        sceneEpoch = data.mode === place && typeof data.sceneEpoch === 'string' ? data.sceneEpoch : null;
      }
      renderPosture(now);
    }
    else if (group === 'multiview') renderMultiview(now);
    else if (group === 'pose') { renderPose(now); renderPosture(now); }
    else if (group === 'side-posture') renderPosture(now);
    else if (group === 'chair') renderChair(now);
    else if (group === 'angle' || group === 'lid') renderAngle(now);
    else if (group === 'thermal') renderThermal(now);
    else if (group === 'sound') renderSound();
  });
  try {
    mqtt = (simulated ? connectDemoFan : connectCooler)({room, role:'viewer',
      onState(status) {
        if (token !== generation) return;
        broker = status;
        if (status !== 'connected') {
          if (signal === 'active') signal = 'stale';
          duty = 0;
          ack = null;
        }
        renderFan();
        if (status === 'connected') report();
      },
      onCommand(message) {
        if (token !== generation || !fresh(message.t, Date.now(), STALE_MS)) return;
        duty = message.duty;
        signal = 'active';
        lastCommand = message.t;
        ack = {device:message.device, seq:message.seq};
        renderFan();
        report();
      }
    });
  } catch {
    broker = 'error';
    renderFan();
  }
  timer = setInterval(tick, 500);
  loadScene(token);
}

function stop() {
  latencyChannel?.close(); latencyChannel=null; mappedTimes={};frontTime=null;
  ++generation;
  clearInterval(timer);
  receiver?.close();
  mqtt?.close();
  model?.dispose();
  receiver = mqtt = model = null;
  state.clear();
  linked.clear();
}

window.addEventListener('pagehide', stop);
window.addEventListener('pageshow', event => { if (event.persisted) start(); });
window.addEventListener('hashchange', () => {
  if (roomFromURL(location.href) !== room) { stop(); start(); }
});
window.addEventListener('storage', event => {
  if (receiver && event.key === 'desk-twin.place.v1.' + room) selectPlace(event.newValue,true);
});
start();
