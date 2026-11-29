import {createWorkspaceAudio} from './workspace-audio.mjs';

const $ = id => document.getElementById(id);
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
let model = null;
let initializeModel = null;
let visionDisposer = null;
let visionGeneration = 0;
let human = null;
let humanReady = false;
let frame = null;
let hand = 'right';
let view = 'three-quarter';
let chosenView = null;
let cameraActive = false;
let chairType = 'scan';
let bodyMode = 'human';
let trackedChairZ = null;
let angleAPI = null;
let displayedAngles = '';
let sound = null;

function write(id, value) {
  const el = $(id);
  if (el.textContent !== value) el.textContent = value;
}

function formatAngle(degrees) {
  return Number.isFinite(degrees) ? displayDegrees.format(degrees) : '—';
}

function freshSample() {
  if (connection !== 'connected' || !Number.isFinite(latest?.angleDeg)) return null;
  const age = Date.now() - latest.at;
  return age >= -1500 && age <= FRESH_MS ? latest : null;
}

function renderAudioNotice(state) {
  const sample = freshSample();
  let message = state.error;
  if (!message && state.muted) message = '전체 음소거 중';
  else if (!message && state.loading) message = '시냇물을 불러오는 중입니다.';
  else if (!message && state.cue && !sample) message = connection === 'connected'
    ? '보드에서 새 각도 신호를 기다리는 중입니다.'
    : '확인음을 들으려면 화면 각도 탭에서 보드를 연결하세요.';
  else if (!message && state.cue && sample.referenceDeg === null) message = '화면 각도 탭에서 기준을 저장하세요.';
  else if (!message && state.cue && sample.ledOwner === 'flight') message = '화면 각도 탭에서 ‘기준각 LED로 복귀’를 누르세요.';
  const notice = $('audio-notice');
  notice.hidden = !message;
  write('audio-notice', message || '');
}

function renderAudio(state) {
  $('audio-stream').checked = state.stream;
  $('audio-cue').checked = state.cue;
  $('audio-mute').setAttribute('aria-pressed', String(state.muted));
  const percent = Math.round(state.volume * 100);
  $('audio-volume').value = String(percent);
  $('audio-volume').setAttribute('aria-valuetext', percent + '%');
  write('audio-level-value', percent + '%');
  renderAudioNotice(state);
}

function openAudioSession() {
  sound = createWorkspaceAudio({onChange: renderAudio});
  renderAudio(sound.state);
}
openAudioSession();
$('audio-stream').addEventListener('change', event => sound?.setStream(event.target.checked));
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
    return 'MSI 온도 수집기 실행과 브라우저의 로컬 네트워크 접근 권한을 확인하세요.';
  }
  if (pending) return '보드에서 명령을 확인하는 중입니다.';
  if (notice) return notice;
  if (!sample) {
    if (connection === 'connected' && latest?.angleDeg === null && Date.now() - latest.at <= FRESH_MS)
      return 'ESP32는 연결됐지만 유효한 각도가 없습니다. 센서의 네 선과 부착 방향을 확인하세요.';
    if (connection === 'connected') return '최근 각도 신호가 없습니다. 보드의 전원과 Wi-Fi를 확인하세요.';
    if (connection === 'reconnecting') return '보드와 다시 연결하는 중입니다.';
    return 'MSI에서 수집기를 실행한 뒤 화면 뒷면의 보드에 연결하세요.';
  }
  if (!Number.isFinite(sample.referenceDeg)) return '화면을 편한 위치에서 잠시 멈추고 현재 각도를 저장하세요.';
  if (sample.matched) return '저장한 화면 각도에 맞았습니다.';
  const difference = (sample.angleDeg - sample.referenceDeg + 540) % 360 - 180;
  if (Math.abs(difference) <= 3) return '기준 각도 근처입니다. 화면을 잠시 멈춰 주세요.';
  return '저장한 위치보다 ' + (difference > 0 ? '뒤' : '앞') + '로 ' + formatAngle(Math.abs(difference)) + '° 기울었습니다.';
}

function renderAngle() {
  if (sound) renderAudioNotice(sound.state);
  const sample = freshSample();
  const current = sample?.angleDeg ?? null;
  const reference = sample?.referenceDeg ?? null;
  const angles = [current, reference].join('/');
  if (model && angles !== displayedAngles) {
    model.setAngles(current, reference);
    displayedAngles = angles;
  }
  write('angle-current', formatAngle(current));
  write('angle-reference', Number.isFinite(reference) ? formatAngle(reference) + '°' : '—');
  const led = !sample ? '—' : sample.ledOwner === 'flight' ? '비행기 실습 사용 중' :
    sample.ledGreen ? '초록 · 기준 일치' : sample.ledOwner === 'environment' ? '초록 꺼짐' : '기준각 대기';
  write('angle-led', led);
  $('angle-led').dataset.match = String(Boolean(sample?.ledGreen));
  write('angle-link-state', sample ? '실시간 IMU' : stateLabels[connection]);
  $('angle-link-state').dataset.live = String(Boolean(sample));
  $('angle-connect').dataset.connected = String(Boolean(transport || inProgress));
  write('angle-connect', transport || inProgress ? '보드 연결 해제' : '이 MSI에서 보드 연결');
  $('angle-save').disabled = !sample?.stable || Boolean(pending);
  $('angle-save').classList.toggle('action-primary', !$('angle-save').disabled);
  $('angle-resume').hidden = !sample || sample.ledOwner !== 'flight' || !Number.isFinite(reference);
  $('angle-resume').disabled = Boolean(pending);
  write('angle-help', statusText(sample));
}

function detachBoard() {
  generation++;
  sound?.resetAngle();
  inProgress = false;
  transport?.close();
  transport = null;
  connection = 'idle';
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
  try {
    angleAPI ??= await import('./workspace-angle.mjs?v=3');
    if (token !== generation) return;
    const listeners = {
      onState(state) {
        if (token !== generation) return;
        connection = state;
        if (state !== 'connected') {
          latest = null;
          sound?.resetAngle();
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
        if (pending && sample.ack === pending.id && sample.result) {
          const results = {
            saved: '보드에 기준 각도를 저장했습니다.', resumed: '기준 각도 LED 제어로 돌아왔습니다.',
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
    transport = method === 'local' ? angleAPI.connectLocalAngle(listeners) : angleAPI.connectAngle({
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
  if (!freshSample() || pending) return;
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
  if (transport || inProgress) detachBoard();
  else attachBoard('local');
});
$('angle-cloud-form').addEventListener('submit', event => {
  event.preventDefault();
  attachBoard('cloud');
});
$('angle-save').addEventListener('click', () => boardCommand('saveReference'));
$('angle-resume').addEventListener('click', () => boardCommand('resumeReference'));

function humanState(state, message) {
  $('human-status').dataset.state = state;
  write('human-status', message);
}

function reflectPose() {
  if (humanReady) humanState(frame ? 'live' : 'ready', frame ? '웹캠 추적 중' : cameraActive ? '사람 인식 대기' : '기본 자세');
  human?.setFrame(frame);
}

function moveChair() {
  const slider = $('chair-position');
  const value = Number(slider.value);
  const automatic = Number.isFinite(trackedChairZ);
  const z = Math.min(.25, Math.max(-.25, -value / 100 + (trackedChairZ ?? 0)));
  slider.disabled = automatic;
  $('human-model').dataset.chairSource = automatic ? 'camera' : 'manual';
  $('human-model').dataset.chairZ = z.toFixed(3);
  slider.setAttribute('aria-valuetext', value === 0 ? '가운데' : (value > 0 ? '뒤로 ' : '앞으로 ') + Math.abs(value) + '단계');
  human?.setChairOffset({x: 0, z});
}

async function selectChair(type) {
  const scene = human;
  if (!scene || !humanReady) return;
  const control = $('chair-type');
  const message = $('chair-message');
  control.disabled = true;
  message.hidden = type !== 'scan';
  message.textContent = type === 'scan' ? '의자 스캔을 불러오는 중입니다.' : '';
  try {
    if (!await scene.setChairType(type)) throw new Error('Chair unavailable');
    if (scene !== human) return;
    chairType = type;
    message.hidden = true;
  } catch {
    if (scene !== human) return;
    chairType = $('human-model').dataset.chairType || 'model';
    control.value = chairType;
    message.textContent = '의자 스캔을 열지 못했습니다. 다시 선택해 주세요.';
    message.hidden = false;
  } finally {
    if (scene === human) control.disabled = false;
  }
}

function selectView(next) {
  view = next;
  $('human-model').dataset.view = next;
  human?.setView(next);
  for (const button of document.querySelectorAll('[data-human-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.humanView === next));
  }
}

function selectBodyMode(next) {
  bodyMode = next;
  $('human-model').dataset.bodyMode = next;
  human?.setBodyMode(next);
  for (const button of document.querySelectorAll('button[data-body-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.bodyMode === next));
  }
}
for (const button of document.querySelectorAll('button[data-body-mode]')) {
  button.addEventListener('click', () => selectBodyMode(button.dataset.bodyMode));
}

for (const button of document.querySelectorAll('[data-human-view]')) {
  button.addEventListener('click', () => {
    chosenView = button.dataset.humanView;
    selectView(chosenView);
  });
}
$('chair-position').addEventListener('input', moveChair);
$('chair-type').addEventListener('change', event => selectChair(event.target.value));
$('human-camera-toggle').addEventListener('click', () => visionDisposer?.toggleCamera());

async function mountPosture(token) {
  const current = () => token === visionGeneration && activeView === 'workspace';
  humanState('loading', '3D 모형 불러오는 중');
  try {
    const {mountHuman} = await import('./workspace-human.mjs?v=6');
    if (!current()) return;
    human = mountHuman($('human-model'), {
      onRoomState(state) {
        if (!current()) return;
        const message = $('room-message');
        message.hidden = state === 'ready';
        if (!message.hidden) message.textContent = state === 'loading'
          ? '내 방 스캔을 불러오는 중입니다.'
          : '방 스캔을 열지 못했습니다.';
      },
      onStatus({state, message}) {
        if (!current()) return;
        humanReady = state === 'ready';
        if (humanReady) reflectPose();
        if (state === 'error') humanState('error', message || '3D 모형을 열지 못했습니다');
      }
    });
    human.setHand(hand);
    selectBodyMode(bodyMode);
    selectView(view);
    moveChair();
    await human.ready;
    if (!current() || !humanReady) return;
    $('chair-type').value = chairType;
    await selectChair(chairType);
  } catch {
    if (current()) humanState('error', '3D 모형을 열지 못했습니다');
  }
}

function mountAngle() {
  if (!initializeModel) {
    initializeModel = import('./workspace-model.mjs').then(({mountScreenModel}) => {
      if (activeView !== 'angle') { initializeModel = null; return; }
      model = mountScreenModel($('screen-model'));
      displayedAngles = 'not-rendered';
      renderAngle();
    }).catch(() => {
      initializeModel = null;
      $('screen-model').textContent = '3D 화면을 불러올 수 없습니다.';
    });
  }
  model?.resize();
  // Prefill only public routing details. Credentials stay in the input fields.
  import('./workspace-angle.mjs?v=3').then(api => {
    angleAPI = api;
    if (!$('angle-host').value) $('angle-host').value = api.DEFAULT_HOST;
    if (!$('angle-room').value) $('angle-room').value = api.DEFAULT_ROOM;
  }).catch(() => {});
}
async function mountWorkspace() {
  const token = ++visionGeneration;
  mountPosture(token);
  try {
    const {mountVision} = await import('./workspace-vision.mjs?v=6');
    if (token !== visionGeneration || activeView !== 'workspace') return;
    visionDisposer = mountVision($('vision-panel'), {
      getAngleState: angleForCamera,
      initialHand: hand,
      onChairOffset(z) {
        if (token !== visionGeneration) return;
        trackedChairZ = Number.isFinite(z) ? z : null;
        moveChair();
      },
      onPose(next) {
        if (token !== visionGeneration) return;
        frame = next;
        reflectPose();
      },
      onHandChange(side) {
        if (token !== visionGeneration) return;
        hand = side;
        human?.setHand(side);
      },
      onCameraChange(active) {
        if (token !== visionGeneration) return;
        cameraActive = active;
        if (!chosenView) selectView('three-quarter');
        write('human-camera-toggle', active ? '카메라 끄기' : '카메라 켜기');
        reflectPose();
      }
    });
    $('human-camera-toggle').disabled = false;
  } catch {
    if (token !== visionGeneration) return;
    $('vision-panel').textContent = '작업 거리 화면을 불러오지 못했습니다. 페이지를 새로고침하세요.';
  }
}

function unmountVision() {
  visionGeneration++;
  visionDisposer?.();
  visionDisposer = null;
  $('vision-panel').replaceChildren();
  $('human-camera-toggle').disabled = true;
  $('chair-type').disabled = true;
  $('chair-type').value = chairType;
  $('chair-message').hidden = true;
  write('human-camera-toggle', '카메라 켜기');
  human?.dispose();
  human = null;
  humanReady = false;
  trackedChairZ = null;
  moveChair();
  delete $('human-model').dataset.roomState;
  $('room-message').hidden = true;
  frame = null;
  cameraActive = false;
  if (!chosenView) selectView('three-quarter');
}

function updateRoute() {
  const url = new URL(location.href);
  const requested = url.searchParams.get('view');
  const next = ['workspace','angle'].includes(requested) ? requested : 'cooling';
  for (const key of ['workspace', 'angle','cooling']) {
    const tab = $(key + '-tab');
    const target = new URL(url);
    if (key === 'cooling') target.searchParams.delete('view');
    else target.searchParams.set('view', key);
    tab.href = target.href;
    if (key === next) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (activeView === next) return;
  if (activeView === 'workspace') unmountVision();
  activeView = next;
  for (const key of ['workspace', 'angle', 'cooling']) $(key + '-panel').hidden = next !== key;
  $('connection').hidden = next !== 'cooling';
  window.dispatchEvent(new Event('dashboardviewchange'));
  if (next === 'workspace') mountWorkspace();
  if (next === 'angle') { renderAngle(); mountAngle(); }
}

for (const id of ['workspace-tab', 'angle-tab', 'cooling-tab']) {
  $(id).addEventListener('click', event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (event.currentTarget.href !== location.href) history.pushState(null, '', event.currentTarget.href);
    updateRoute();
  });
}
window.addEventListener('popstate', updateRoute);
window.addEventListener('pagehide', () => {
  sound?.dispose();
  sound = null;
  audioMenu.open = false;
  detachBoard();
  unmountVision();
  model?.dispose();
  model = null;
  initializeModel = null;
  activeView = null;
  $('angle-password').value = '';
});
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    openAudioSession();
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
  if (activeView === 'angle') renderAngle();
  else if (sound && sound.state.cue && audioMenu.open) renderAudioNotice(sound.state);
}, 500);
updateRoute();
