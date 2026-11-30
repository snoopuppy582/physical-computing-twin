import {pageURL, roomFromURL, workspaceURL, STALE_MS} from './cooler-core.mjs';
import {connectCooler} from './cooler-mqtt.mjs';
import {liveTemperatures, validThreshold} from './cooler-thermal.mjs';
import {createWorkspaceReceiver} from './workspace-sync.mjs';

const $ = id => document.getElementById(id);
const stage = $('human-model');
const number = new Intl.NumberFormat('ko-KR', {maximumFractionDigits:1});
const groups = new Set(['panel', 'pose', 'chair', 'angle', 'lid', 'sound', 'thermal', 'side-distance']);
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
let lastFrame, lastHand, lastZ, lastAngle, lastLid, lastDuty;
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

function updateLink() {
  const connected = linked.size > 0;
  write('link-state', connected ? '제어판 연결됨' : '제어판 대기');
  $('link-state').dataset.live = String(connected);
  if ($('connection-help')) $('connection-help').hidden = connected;
}

function updateSceneStatus() {
  const message = contextLost ? '3D 화면 복구 중' : sceneError || (humanState === 'loading' ? '인체 불러오는 중' : '');
  write('scene-status', message);
  if ($('scene-status')) $('scene-status').hidden = !message;
  const roomMessage = scanState === 'loading' && !sceneError && !contextLost ? '방 스캔 불러오는 중' :
    scanState === 'fallback' && !sceneError ? '방 스캔을 열지 못해 기본 장면을 표시합니다.' : '';
  write('room-status', roomMessage);
  if ($('room-status')) $('room-status').hidden = !roomMessage;
}

function renderPose(now) {
  const pose = state.get('pose');
  const frame = pose?.active && fresh(pose.frameAt, now, 2500) ? pose.frame ?? null : null;
  const hand = pose?.hand === 'left' ? 'left' : 'right';
  if (hand !== lastHand) model?.setHand(hand);
  if (frame !== lastFrame) model?.setFrame(frame);
  lastFrame = frame;
  lastHand = hand;
  const tracking = frame ? 'live' : pose?.active ? 'waiting' : 'off';
  if (stage.dataset.tracking !== tracking) stage.dataset.tracking = tracking;
  write('pose-status', frame ? '상체 추적 중' : pose?.active ? '사람 인식 대기' : '기본 착석 자세');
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

function renderSideDistance(now) {
  const sample = state.get('side-distance');
  let label = '—';
  if (fresh(sample?.at, now, 3500)) {
    if (sample.quality === 'estimated' && Number.isFinite(sample.cm) && sample.cm > 0 && sample.cm <= 300) {
      label = '약 ' + Math.round(sample.cm) + ' cm';
    } else if (sample.quality === 'calibrating') {
      label = '기준점 설정 중';
    } else if (sample.quality === 'no-eye') {
      label = '눈 인식 대기';
    }
  }
  write('side-distance-status', label);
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
  write('fan-duty', value(duty));
  const message = signal === 'active' ? (duty ? 'MQTT 출력 반영' : '정지 명령 반영') :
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
  renderSideDistance(now);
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
    const {mountHuman} = await import('./workspace-human.mjs?v=desk-twin');
    if (token !== generation) return;
    model = mountHuman(stage, {
      onStatus({state, message}) {
        if (token !== generation) return;
        humanState = state;
        sceneError = state === 'error' ? message || '3D 인체를 열지 못했습니다.' : '';
        updateSceneStatus();
      },
      onRoomState(state) {
        if (token !== generation) return;
        scanState = state;
        updateSceneStatus();
      }
    });
    model.setBodyMode(bodyMode);
    model.setView(view);
    // Sources may arrive while loading the renderer. Apply the latest snapshot.
    lastLid = lastAngle = lastFrame = lastZ = lastDuty = lastHand = undefined;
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
  const token = ++generation;
  const control = workspaceURL(location.href, room);
  $('control-link').href = control;
  for (const link of document.querySelectorAll('[data-control-link]')) link.href = control;
  $('viewer-home').href = pageURL(location.href, 'cooler.html', room);
  write('room-label', room);
  state.clear();
  linked.clear();
  duty = lastCommand = lastReport = 0;
  signal = 'waiting';
  ack = null;
  broker = 'connecting';
  humanState = scanState = 'loading';
  sceneError = '';
  contextLost = false;
  lastLid = lastAngle = lastFrame = lastZ = lastDuty = lastHand = undefined;
  selectControls();
  updateLink();
  updateSceneStatus();
  renderSound();
  renderFan();
  tick();
  receiver = createWorkspaceReceiver(room, (group, data, meta) => {
    if (token !== generation || !groups.has(group)) return;
    state.set(group, data);
    if (meta.connected) linked.add(group); else linked.delete(group);
    updateLink();
    const now = Date.now();
    if (group === 'pose') renderPose(now);
    else if (group === 'side-distance') renderSideDistance(now);
    else if (group === 'chair') renderChair(now);
    else if (group === 'angle' || group === 'lid') renderAngle(now);
    else if (group === 'thermal') renderThermal(now);
    else if (group === 'sound') renderSound();
  });
  try {
    mqtt = connectCooler({room, role:'viewer',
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
start();
