import {integrated, simulated, localRoom, connectDemoAngle} from './desk-mode.mjs';
import * as angleAPI from './workspace-angle.mjs?v=v10-1';
import {createWorkspaceAudio} from './workspace-audio.mjs';
import {roomFromURL} from './cooler-core.mjs?v=desk-room';
import {createWorkspaceSender} from './workspace-sync.mjs?v=perf1';
import {mountCameraInputs} from './workspace-camera-inputs.mjs?v=v10-1';
import {mountErgonomics} from './workspace-ergonomics-ui.mjs?v=ergonomics1';

const angleFields = new Set(['angle-current','angle-reference','angle-led']);
const $ = id => document.getElementById(integrated && angleFields.has(id) ? 'control-' + id : id);
const tools = integrated ? ['cooling','angle','history','workspace'] : ['cooling','angle','workspace'];
const FRESH_MS = 6000;
const displayDegrees = new Intl.NumberFormat('ko-KR', {maximumFractionDigits: 1});
const stateLabels = {
  idle: 'IMU 연결 대기', connecting: '보드 연결 중', subscribing: '센서 구독 중',
  connected: '측정 대기', reconnecting: '재연결 중', denied: '인증 확인', error: '연결 확인'
};

let activeView;
let transport = null;
let connection = 'idle';
let source = 'local';
let inProgress = false;
let generation = 0;
let latest = null;
let pending = null;
let notice = '';
const room = roomFromURL(location.href);
const senders = new Map();
let visionDisposer = null;
let visionLoading = false;
let visionGeneration = 0;
let frame = null;
let frameAt = null;
let metrics = null;
let latestSide = null;
let hand = 'right';
let cameraActive = false;
let manualChairTouched = false;
let trackedChairZ = null;
let lastChairPacket = null;
let localLid = null;
let latestLid = null;
let sound = null;

function publish(group, value, options) {
  if (!senders.has(group)) senders.set(group, createWorkspaceSender(localRoom(room), group));
  senders.get(group).publish(value, options);
}

function release(group) {
  senders.get(group)?.close();
  senders.delete(group);
}

const updateErgonomics = mountErgonomics($('control-ergonomics'));
const cameraInputs = mountCameraInputs(room, publish, {onSidePosture(sample) {
  latestSide = sample;
  if (activeView === 'workspace') renderErgonomics();
}});
publish('panel', {open: true}, {ttlMs: 0});

function renderErgonomics() {
  const {mode, epoch} = cameraInputs.getWorkspacePlace();
  updateErgonomics({side:latestSide, metrics:cameraActive ? metrics : null, hand, mode, sceneEpoch:epoch});
}

function write(id, value) {
  const el = $(id);
  if (el.textContent !== value) el.textContent = value;
}

function formatAngle(degrees) {
  return Number.isFinite(degrees) ? displayDegrees.format(degrees) : '—';
}

function freshBoard() {
  if (connection !== 'connected' || !latest) return null;
  const age = Date.now() - latest.at;
  return age >= -1500 && age <= FRESH_MS ? latest : null;
}

function freshSample() {
  const board = freshBoard();
  return Number.isFinite(board?.angleDeg) ? board : null;
}

function renderAudioNotice(state) {
  const sample = freshSample();
  let message = state.error;
  if (!message && state.muted) message = '전체 음소거 중';
  else if (!message && state.loading) message = '시냇물을 불러오는 중입니다.';
  else if (!message && state.cue && !sample) message = connection === 'connected'
    ? '보드에서 새 각도 신호를 기다리는 중입니다.'
    : '확인음을 들으려면 화면 각도 탭에서 IMU를 연결하세요.';
  else if (!message && state.cue && sample.referenceDeg === null) message = '화면 각도 탭에서 기준을 저장하세요.';
  else if (!message && state.cue && sample.ledOwner === 'flight') message = '화면 각도 탭에서 ‘기준각 LED로 복귀’를 누르세요.';
  const notice = $('audio-notice');
  notice.hidden = !message;
  write('audio-notice', message || '');
}

function renderAudio(state) {
  $('audio-stream').checked = state.stream;
  $('audio-cue').checked = state.cue;
  if ($('angle-cue')) $('angle-cue').checked = state.cue;
  $('audio-mute').setAttribute('aria-pressed', String(state.muted));
  const percent = Math.round(state.volume * 100);
  $('audio-volume').value = String(percent);
  $('audio-volume').setAttribute('aria-valuetext', percent + '%');
  write('audio-level-value', percent + '%');
  renderAudioNotice(state);
  if (senders.has('sound') || state.stream || state.cue || state.muted || state.volume !== .30) {
    const {stream, cue, muted, volume, loading} = state;
    publish('sound', {stream, cue, muted, volume, loading});
  }
}

function openAudioSession() {
  sound = createWorkspaceAudio({onChange: renderAudio});
  renderAudio(sound.state);
}
openAudioSession();
$('audio-stream').addEventListener('change', event => sound?.setStream(event.target.checked));
$('angle-cue')?.addEventListener('change', event => sound?.setCue(event.target.checked));
$('audio-cue').addEventListener('change', event => sound?.setCue(event.target.checked));
$('audio-volume').addEventListener('input', event => sound?.setVolume(Number(event.target.value) / 100));
$('audio-mute').addEventListener('click', () => sound?.setMuted(!sound.state.muted));
const audioMenu = $('audio-menu');
audioMenu.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !audioMenu.open) return;
  audioMenu.open = false;
  audioMenu.querySelector('summary').focus();
});
document.addEventListener('pointerdown', event => {
  if (audioMenu.open && !audioMenu.parentElement.contains(event.target)) audioMenu.open = false;
});

function angleForCamera() {
  const sample = freshSample();
  return {
    connected: Boolean(sample),
    targetSaved: Number.isFinite(sample?.referenceDeg),
    matched: sample && Number.isFinite(sample.referenceDeg) ? sample.matched : null,
    angleDeg: sample?.angleDeg ?? null
  };
}

function statusText(sample) {
  if (connection === 'error' || connection === 'denied') {
    if (source === 'cloud') return '브로커 주소와 MQTT 계정, 보드의 연결 번호를 확인하세요.';
    if (latestLid) return '덮개 상태를 읽었습니다. 화면 기울기는 IMU 연결을 기다립니다.';
    return 'MSI 온도 수집기 실행과 브라우저의 로컬 네트워크 접근 권한을 확인하세요.';
  }
  if (pending) return '보드에서 명령을 확인하는 중입니다.';
  if (notice) return notice;
  if (!sample) {
    if (connection === 'connected' && latest?.angleDeg === null && Date.now() - latest.at <= FRESH_MS)
      return 'ESP32는 연결됐지만 유효한 각도가 없습니다. 센서의 네 선과 부착 방향을 확인하세요.';
    if (latestLid) return '덮개 상태를 읽었습니다. 기울기를 보려면 IMU의 전원과 Wi-Fi를 확인하세요.';
    if (connection === 'connected') return '최근 각도 신호가 없습니다. 보드의 전원과 Wi-Fi를 확인하세요.';
    if (connection === 'reconnecting') return '보드와 다시 연결하는 중입니다.';
    return 'MSI에서 수집기를 실행하고 ‘이 노트북 연결’을 누르세요. 덮개 열림은 Windows가, 기울기는 화면 뒤 IMU가 읽습니다.';
  }
  if (!Number.isFinite(sample.referenceDeg)) return '화면을 편한 위치에서 잠시 멈추고 현재 각도를 저장하세요.';
  if (sample.matched) return '저장한 화면 각도에 맞았습니다.';
  if (sample.ledGreen) return '여기서 멈추세요. 2초간 유지하면 복귀가 확정됩니다.';
  const difference = (sample.angleDeg - sample.referenceDeg + 540) % 360 - 180;
  if (Math.abs(difference) <= 3) return '기준 각도 근처입니다. 화면을 잠시 멈춰 주세요.';
  return '저장한 위치보다 ' + (difference > 0 ? '뒤' : '앞') + '로 ' + formatAngle(Math.abs(difference)) + '° 기울었습니다.';
}

function renderAngle() {
  if (sound) renderAudioNotice(sound.state);
  const sample = freshSample();
  const current = sample?.angleDeg ?? null;
  const reference = sample?.referenceDeg ?? null;
  write('angle-current', formatAngle(current));
  write('angle-reference', Number.isFinite(reference) ? formatAngle(reference) + '°' : '—');
  const board = freshBoard();
  write('angle-led', angleAPI.angleLedLabel(board));
  $('angle-led').dataset.color = board?.ledColor || '';
  $('angle-led').dataset.match = String(Boolean(sample?.ledGreen));
  write('angle-link-state', simulated ? '모의 센서' : sample ? '실시간 IMU' : stateLabels[connection]);
  $('angle-link-state').dataset.live = String(Boolean(sample));
  $('angle-connect').dataset.connected = String(Boolean(transport || inProgress || localLid));
  write('angle-connect', transport || inProgress || localLid ? '연결 해제' : '이 노트북 연결');
  $('angle-save').disabled = !sample?.stable || Boolean(pending);
  $('angle-save').classList.toggle('action-primary', !$('angle-save').disabled);
  $('angle-resume').hidden = board?.ledOwner !== 'flight';
  $('angle-resume').disabled = Boolean(pending);
  write('angle-help', statusText(sample));
}

function detachBoard() {
  generation++;
  localLid?.close();
  localLid = latestLid = null;
  write('lid-state', '—');
  release('lid');
  sound?.resetAngle();
  inProgress = false;
  transport?.close();
  transport = null;
  connection = 'idle';
  release('angle');
  latest = null;
  pending = null;
  notice = '';
  renderAngle();
}

async function attachBoard(method) {
  detachBoard();
  source = method;
  const token = generation;
  inProgress = true;
  connection = 'connecting';
  renderAngle();
  if (!simulated && method === 'local') {
    import('./workspace-lid.mjs').then(({connectLocalLid}) => {
      if (token !== generation) return;
      localLid = connectLocalLid({onLid(sample) {
        if (token !== generation) return;
        latestLid = sample;
        if (sample) publish('lid', sample, {ttlMs: FRESH_MS});
        else release('lid');
        write('lid-state', sample ? (sample.state === 'closed' ? '닫힘' : '열림') : '—');
      }});
      renderAngle();
    }).catch(() => {});
  }
  try {
    const listeners = {
      onState(state) {
        if (token !== generation) return;
        connection = state;
        if (state !== 'connected') {
          latest = null;
          sound?.resetAngle();
          if (senders.has('angle')) publish('angle', {sample: null, connection: state});
        }
        renderAngle();
      },
      onActionError(id) {
        if (token !== generation || pending?.id !== id) return;
        pending = null;
        notice = '명령을 보내지 못했습니다. 보드 연결을 확인한 뒤 다시 시도하세요.';
        clearNoticeLater(token);
        renderAngle();
      },
      onAngle(sample) {
        if (token !== generation) return;
        latest = sample;
        publish('angle', {sample, connection});
        if (pending && sample.ack === pending.id && sample.result) {
          const results = {
            saved: simulated ? '모의 기준 각도를 저장했습니다.' : '보드에 기준 각도를 저장했습니다.', resumed: '기준 각도 LED 제어로 돌아왔습니다.',
            cleared: '보드의 기준 각도를 지웠습니다.', 'hold-still': '화면을 멈춘 뒤 다시 저장하세요.',
            'no-reference': '먼저 현재 각도를 저장하세요.', 'storage-error': '보드가 기준을 저장하지 못했습니다. 다시 시도하세요.'
          };
          notice = results[sample.result] ?? '';
          pending = null;
          clearNoticeLater(token);
        }
        if (!pending) sound?.updateAngle(freshSample());
        renderAngle();
      }
    };
    transport = simulated ? connectDemoAngle(listeners) : method === 'local' ? angleAPI.connectLocalAngle(listeners) : angleAPI.connectAngle({
      ...listeners, host: $('angle-host').value.trim(), room: $('angle-room').value.trim(),
      username: $('angle-user').value.trim(), password: $('angle-password').value
    });
  } catch {
    if (token !== generation) return;
    connection = 'error';
  } finally {
    if (token === generation) {
      inProgress = false;
      renderAngle();
    }
  }
}

let noticeTimeout;
function clearNoticeLater(token) {
  clearTimeout(noticeTimeout);
  noticeTimeout = setTimeout(() => {
    if (token === generation) { notice = ''; renderAngle(); }
  }, 4500);
}

function boardCommand(method) {
  if (!(method === 'resumeReference' ? freshBoard() : freshSample()) || pending) return;
  const id = transport?.[method]();
  notice = '';
  if (id) {
    pending = {id, sent: Date.now()};
    sound?.resetAngle();
  }
  else {
    notice = '명령을 보내지 못했습니다. 보드 연결을 확인하세요.';
    clearNoticeLater(generation);
  }
  renderAngle();
}

$('angle-connect').addEventListener('click', () => {
  if (transport || inProgress || localLid) detachBoard();
  else attachBoard('local');
});
$('angle-cloud-form').addEventListener('submit', event => {
  event.preventDefault();
  attachBoard('cloud');
});
$('angle-save').addEventListener('click', () => boardCommand('saveReference'));
$('angle-resume').addEventListener('click', () => boardCommand('resumeReference'));

function reflectPose() {
  if (!cameraActive) return;
  publish('pose', {active: true, frame, frameAt, hand, metrics});
}

function moveChair() {
  const slider = $('chair-position');
  const manual = Number(slider.value);
  const automatic = Number.isFinite(trackedChairZ);
  const z = Math.min(.25, Math.max(-.25, -manual / 100 + (trackedChairZ ?? 0)));
  const label = manual === 0 ? '가운데' : (manual > 0 ? '뒤로 ' : '앞으로 ') + Math.abs(manual) + '단계';
  slider.disabled = automatic;
  slider.setAttribute('aria-valuetext', label);
  write('chair-position-value', automatic ? '카메라 추적 중' : label);
  if (!automatic && !manualChairTouched) {
    lastChairPacket = null;
    release('chair');
    return;
  }
  const packet = {
    z,
    source: automatic ? 'camera' : 'manual',
    chairState: automatic ? (metrics?.chairState ?? 'acquiring') : 'manual',
    at: automatic ? (metrics?.chairAt ?? null) : null
  };
  if (lastChairPacket && Object.keys(packet).every(key => packet[key] === lastChairPacket[key])) return;
  lastChairPacket = packet;
  publish('chair', packet);
}

$('chair-position').addEventListener('input', () => {
  manualChairTouched = true;
  moveChair();
});
$('camera-stop').addEventListener('click', () => {
  if (cameraActive) visionDisposer?.toggleCamera();
});

function showCameraStop() {
  $('camera-stop').hidden = !cameraActive || activeView === 'workspace';
}

function mountAngle() {
  if (simulated) return;
  if (!$('angle-host').value) $('angle-host').value = angleAPI.DEFAULT_HOST;
  if (!$('angle-room').value) $('angle-room').value = angleAPI.DEFAULT_ROOM;
}

async function mountWorkspace() {
  // The control tab owns the camera even while the student is watching the twin.
  if (visionDisposer || visionLoading) return;
  visionLoading = true;
  const token = ++visionGeneration;
  const current = () => token === visionGeneration;
  try {
    const {mountVision} = await import('./workspace-vision.mjs?v=perf1');
    if (!current()) return;
    visionDisposer = mountVision($('vision-panel'), {
      room,
      initialHand: hand,
      getAngleState: angleForCamera,
      getWorkspacePlace: cameraInputs.getWorkspacePlace,
      onObservation(packet) {
        if (current()) cameraInputs.frontObservation(packet);
      },
      onMetrics(next) {
        if (!current()) return;
        metrics = next;
        if (activeView === 'workspace') renderErgonomics();
        if (Number.isFinite(trackedChairZ)) moveChair();
      },
      onChairOffset(z) {
        if (!current()) return;
        trackedChairZ = Number.isFinite(z) ? z : null;
        moveChair();
      },
      onHandChange(side) {
        if (!current()) return;
        hand = side;
        if (activeView === 'workspace') renderErgonomics();
        reflectPose();
      },
      onPose(next) {
        if (!current()) return;
        frame = next;
        frameAt = frame ? (metrics?.observedAt ?? null) : null;
        reflectPose();
      },
      onCameraChange(active) {
        if (!current()) return;
        cameraActive = active;
        cameraInputs.frontConnection(active);
        if (active) reflectPose();
        else {
          frame = frameAt = metrics = null;
          release('pose');
          trackedChairZ = null;
          moveChair();
        }
        if (activeView === 'workspace') renderErgonomics();
        showCameraStop();
      }
    });
  } catch {
    if (current()) $('vision-panel').textContent = '카메라 설정을 열지 못했습니다. 페이지를 새로고침하세요.';
  } finally {
    if (current()) visionLoading = false;
  }
}

function unmountVision() {
  visionGeneration++;
  visionLoading = false;
  visionDisposer?.();
  visionDisposer = null;
  cameraActive = false;
  frame = frameAt = metrics = null;
  trackedChairZ = null;
  lastChairPacket = null;
  manualChairTouched = false;
  $('chair-position').value = '0';
  moveChair();
  showCameraStop();
  if (!simulated) $('vision-panel').replaceChildren();
}

function updateRoute() {
  const url = new URL(location.href);
  const requested = url.searchParams.get('view');
  const next = tools.includes(requested) ? requested : 'cooling';
  for (const key of tools) {
    const tab = $(key + '-tab');
    const target = new URL(url);
    if (key === 'cooling') target.searchParams.delete('view');
    else target.searchParams.set('view', key);
    tab.href = target.href;
    if (key === next) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  cameraInputs.routeChanged();
  if (activeView === next) return;
  activeView = next;
  showCameraStop();
  for (const key of tools) $(key + '-panel').hidden = next !== key;
  if ($('connection')) $('connection').hidden = next !== 'cooling';
  window.dispatchEvent(new Event('dashboardviewchange'));
  if (next === 'workspace') { renderErgonomics(); if (!simulated) mountWorkspace(); }
  if (next === 'angle') { renderAngle(); mountAngle(); }
}

for (const id of tools.map(key => key + '-tab')) {
  $(id).addEventListener('click', event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (event.currentTarget.href !== location.href) history.pushState(null, '', event.currentTarget.href);
    updateRoute();
  });
}
window.addEventListener('popstate', updateRoute);
window.addEventListener('hashchange', () => {
  if (roomFromURL(location.href) !== room) location.reload();
});
window.addEventListener('pagehide', () => {
  cameraInputs.suspend();
  sound?.dispose();
  sound = null;
  audioMenu.open = false;
  detachBoard();
  unmountVision();
  for (const group of senders.keys()) release(group);
  activeView = null;
  $('angle-password').value = '';
});
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    cameraInputs.restore();
    publish('panel', {open: true}, {ttlMs: 0});
    openAudioSession();
    if (simulated) attachBoard('demo');
    updateRoute();
  }
});
setInterval(() => {
  if (pending && Date.now() - pending.sent > 9000) {
    pending = null;
    notice = '보드의 응답을 확인하지 못했습니다. 연결 상태를 확인하세요.';
    clearNoticeLater(generation);
  }
  if (latest && !freshSample()) sound?.resetAngle();
  if (latestLid && Date.now() - latestLid.at > FRESH_MS) {
    latestLid = null;
    write('lid-state', '—');
    release('lid');
  }
  if (activeView === 'angle') renderAngle();
  else if (sound && sound.state.cue && audioMenu.open) renderAudioNotice(sound.state);
  if (activeView === 'workspace') renderErgonomics();
}, 500);
updateRoute();
if (simulated) attachBoard('demo');
