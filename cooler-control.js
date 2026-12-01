import { roomFromURL, pageURL, STALE_MS } from './cooler-core.mjs?v=desk-room';
import { connectCooler } from './cooler-mqtt.mjs';
import { SAMPLE_URL, DEFAULT_THRESHOLD, RELEASE_MARGIN, liveTemperatures, automaticDuty, validThreshold } from './cooler-thermal.mjs';
import { createWorkspaceSender } from './workspace-sync.mjs?v=perf1';

const $ = id => document.getElementById(id);
const room = roomFromURL(location.href);
const viewerURL = pageURL(location.href, 'cooler.html', room);
$('viewer-link').href = viewerURL;
$('brand-link').href = viewerURL;
$('room-label').textContent = room;
history.replaceState(null, '', `${location.pathname}${location.search}#${new URLSearchParams({room})}`);

const presets = [...document.querySelectorAll('[data-duty]')];
const modes = [...document.querySelectorAll('input[name="fan-mode"]')];
const thresholdKey = 'cooler-threshold:' + room;
const stateLabels = {connecting: 'MQTT 연결 중', subscribing: '구독 준비 중', connected: 'MQTT 연결됨', reconnecting: 'MQTT 재연결 중', error: '연결 확인 필요'};
const temperatureFormat = new Intl.NumberFormat('ko-KR', {maximumFractionDigits: 1});
const timeFormat = new Intl.DateTimeFormat('ko-KR', {hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false});

let transport = null, requested = 0, activated = false, sent = 0;
let lastStatusAt = 0, lastSentAt = 0, lastMessage = null, throttle = null;
let mode = 'manual', manualDuty = 0, previousAutoDuty = null;
let threshold = DEFAULT_THRESHOLD;
let sample = null, sampling = false, sampleFailed = false;
let pollTimer = null, activeFetch = null;
let thermalSender = createWorkspaceSender(room, 'thermal');
let lastSnapshot = '';

try {
  const saved = Number(localStorage.getItem(thresholdKey));
  if (validThreshold(saved)) threshold = saved;
} catch { /* Private browsing may disable storage. */ }

// Keep each sensor's original measurement time. A live control window or an
// MQTT heartbeat cannot make an old temperature reading current again.
function publishThermal(fresh = liveTemperatures(sample)) {
  if (!thermalSender) return;
  const state = {
    sampling, cpuC: fresh.cpu, cpuAt: fresh.cpu === null ? null : sample.cpuAt,
    gpuC: fresh.gpu, gpuAt: fresh.gpu === null ? null : sample.gpuAt,
    mode, threshold, requestedDuty: requested,
    commandDuty: lastMessage?.duty ?? null, commandAt: lastMessage?.t ?? null
  };
  const key = JSON.stringify(state);
  if (lastSnapshot === key) return;
  lastSnapshot = key;
  // Settings last for the lifetime of this control page; temperatures and
  // commands carry independent expiry times interpreted by the viewer.
  thermalSender.publish(state, {ttlMs: 0});
}

function showDuty(duty) {
  requested = duty;
  $('target-value').textContent = duty;
  $('duty-slider').value = duty;
}

function send() {
  clearTimeout(throttle);
  throttle = null;
  const message = transport?.command(requested);
  if (!message) return;
  lastMessage = message;
  lastSentAt = performance.now();
  $('sent-count').textContent = ++sent;
  $('send-state').textContent = '전송됨 · 수신 확인 중';
  publishThermal();
}

function requestDuty(duty) {
  showDuty(duty);
  if (!transport?.ready) return;
  activated = true;
  if (performance.now() - lastSentAt > 100) send();
  else {
    clearTimeout(throttle);
    throttle = setTimeout(send, 100);
  }
}

function updateAutomatic(temperatures) {
  if (mode !== 'auto') return;
  previousAutoDuty = automaticDuty(temperatures, threshold, previousAutoDuty);
  if (previousAutoDuty === null) {
    showDuty(0);
    if (activated) send();
    activated = false;
    $('mode-note').textContent = '새 온도가 들어올 때까지 자동 출력을 멈춥니다.';
    return;
  }
  $('mode-note').textContent = previousAutoDuty === 100 ? '강화 출력 100%를 선택했습니다.' : '기본 출력 35%를 선택했습니다.';
  if (previousAutoDuty !== requested || !activated) requestDuty(previousAutoDuty);
}

function renderTemperatures() {
  const fresh = liveTemperatures(sample);
  $('cpu-temp').textContent = fresh.cpu === null ? '—' : temperatureFormat.format(fresh.cpu);
  $('gpu-temp').textContent = fresh.gpu === null ? '—' : temperatureFormat.format(fresh.gpu);
  const status = $('sample-state');
  const detail = $('sample-detail');
  if (fresh.lastAt) {
    status.textContent = fresh.cpu !== null && fresh.gpu !== null ? '실시간 수신' : '일부 센서 수신';
    detail.textContent = '최근 측정 ' + timeFormat.format(fresh.lastAt);
  } else if (!sampling) {
    status.textContent = '연결 대기';
    detail.textContent = 'MSI에서 온도 수집기를 실행한 뒤 연결해 주세요.';
  } else if (sampleFailed) {
    status.textContent = '수신 대기';
    detail.textContent = '온도 수집기 실행과 브라우저의 로컬 네트워크 접근 권한을 확인해 주세요.';
  } else {
    status.textContent = sample ? '측정 대기' : '연결 중';
    detail.textContent = sample ? '최근 9초 동안 유효한 측정값이 없습니다.' : '이 노트북의 온도 수집기에 연결하고 있습니다.';
  }
  updateAutomatic(fresh);
  publishThermal(fresh);
}

async function poll(firstRequest = false) {
  const controller = new AbortController();
  activeFetch = controller;
  // The first local request may pause for the browser's network permission.
  const timeout = setTimeout(() => controller.abort(), firstRequest ? 60000 : 3500);
  try {
    const response = await fetch(SAMPLE_URL, { mode: 'cors', credentials: 'omit', cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('온도 수집기 응답 없음');
    const result = await response.json();
    if (controller !== activeFetch) return;
    sample = result;
    sampleFailed = false;
  } catch {
    if (controller !== activeFetch) return;
    sampleFailed = true;
  } finally {
    clearTimeout(timeout);
    if (controller === activeFetch) {
      activeFetch = null;
      renderTemperatures();
      pollTimer = setTimeout(poll, 2000);
    }
  }
}

function setSampling(enabled) {
  clearTimeout(pollTimer);
  const oldFetch = activeFetch;
  activeFetch = null;
  oldFetch?.abort();
  sampling = enabled;
  sample = null;
  sampleFailed = false;
  $('sensor-connect').textContent = enabled ? '온도 연결 해제' : '이 노트북 온도 연결';
  renderTemperatures();
  if (enabled) poll(true);
}

function updateThreshold() {
  $('threshold-slider').value = threshold;
  $('threshold-value').textContent = threshold;
  $('threshold-slider').setAttribute('aria-valuetext', threshold + '도');
  $('threshold-hint').textContent = `자동 모드에서는 CPU와 GPU 중 높은 온도가 ${threshold} °C에 닿으면 100%, ${threshold - RELEASE_MARGIN} °C 이하로 내려가면 35%로 돌립니다.`;
}

function updateControls(connected) {
  const manual = mode === 'manual';
  $('manual-controls').hidden = !manual;
  $('duty-slider').disabled = !connected || !manual;
  for (const button of presets) button.disabled = !connected || !manual;
  if (manual) $('mode-note').textContent = '슬라이더를 움직이거나 버튼을 누르면 전송합니다.';
}

function connect() {
  transport?.close();
  clearTimeout(throttle);
  throttle = null;
  activated = false;
  manualDuty = 0;
  previousAutoDuty = null;
  lastStatusAt = 0;
  lastMessage = null;
  showDuty(0);
  $('applied-value').textContent = '—';
  $('latency-value').textContent = '—';
  $('viewer-state').textContent = '3D 장면의 연결을 기다립니다.';
  try {
    transport = connectCooler({room, role: 'control',
      onState(value) {
        const live = value === 'connected';
        $('connection-label').textContent = stateLabels[value];
        $('connection').classList.toggle('live', live);
        $('connection').classList.toggle('error', value === 'error');
        updateControls(live);
        $('send-state').textContent = live ? (mode === 'auto' ? '자동 제어 대기' : '출력을 선택해 주세요') : '연결 준비 중';
        if (live) {
          $('viewer-state').textContent = '3D 장면의 연결을 기다립니다.';
          updateAutomatic(liveTemperatures(sample));
        } else {
          clearTimeout(throttle);
          activated = false;
          lastStatusAt = 0;
          lastMessage = null;
          $('applied-value').textContent = '—';
          $('viewer-state').textContent = '브로커 연결을 기다립니다.';
        }
      },
      onStatus(message) {
        lastStatusAt = performance.now();
        $('applied-value').textContent = `${Math.round(message.duty)}%`;
        const matched = lastMessage && message.ack?.device === transport.device && message.ack.seq >= lastMessage.seq;
        if (matched) $('send-state').textContent = '3D 장면 수신 확인';
        $('viewer-state').textContent = message.signal === 'active' ?
          (message.duty ? '가상 팬에 반영되었습니다.' : '가상 팬이 정지했습니다.') :
          message.signal === 'stale' ? '입력 대기로 전환되어 가상 팬이 정지했습니다.' : '3D 장면이 연결되었습니다.';
      },
      onLatency(ms) { $('latency-value').textContent = ms === null ? '—' : `${ms} ms`; }
    });
  } catch (error) {
    $('connection-label').textContent = '연결 확인 필요';
    $('viewer-state').textContent = error.message;
  }
}

$('sensor-connect').addEventListener('click', () => setSampling(!sampling));
$('threshold-slider').addEventListener('input', event => {
  threshold = Number(event.target.value);
  updateThreshold();
  updateAutomatic(liveTemperatures(sample));
  publishThermal();
});
$('threshold-slider').addEventListener('change', () => {
  try { localStorage.setItem(thresholdKey, String(threshold)); } catch { /* Storage is optional. */ }
});
for (const input of modes) {
  input.checked = input.value === mode;
  input.addEventListener('change', () => {
    mode = input.value;
    previousAutoDuty = null;
    updateControls(transport?.ready);
    if (mode === 'manual') requestDuty(manualDuty);
    else updateAutomatic(liveTemperatures(sample));
    publishThermal();
  });
}
$('duty-slider').addEventListener('input', event => {
  manualDuty = Number(event.target.value);
  requestDuty(manualDuty);
});
$('duty-slider').addEventListener('change', () => { if (activated) send(); });
for (const button of presets) button.addEventListener('click', () => {
  manualDuty = Number(button.dataset.duty);
  requestDuty(manualDuty);
});
$('reconnect').addEventListener('click', connect);

// Recheck the timestamp before every heartbeat. A sleeping tab must never
// resume a strong output from a sample taken before it went to sleep.
setInterval(() => {
  updateAutomatic(liveTemperatures(sample));
  if (activated && transport?.ready && performance.now() - lastSentAt > 500) send();
}, 2000);
setInterval(() => {
  renderTemperatures();
  if (lastStatusAt && performance.now() - lastStatusAt > STALE_MS) {
    $('applied-value').textContent = '—';
    $('latency-value').textContent = '—';
    $('viewer-state').textContent = '3D 장면의 응답이 없습니다. 장면 페이지를 확인해 주세요.';
    $('send-state').textContent = '장면 응답 대기';
  } else if (!lastStatusAt && activated) {
    $('viewer-state').textContent = '3D 장면의 응답을 기다립니다. 장면 페이지도 열어 주세요.';
  }
}, 500);

window.addEventListener('pagehide', () => {
  thermalSender?.close();
  thermalSender = null;
  lastSnapshot = '';
  setSampling(false);
  if (activated) transport?.command(0);
  transport?.close();
  transport = null;
});
function openCoolingIfNeeded() {
  const view = new URL(location.href).searchParams.get('view');
  if (view !== 'workspace' && view !== 'angle' && !transport) connect();
}
window.addEventListener('dashboardviewchange', openCoolingIfNeeded);
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    thermalSender = createWorkspaceSender(room, 'thermal');
    lastMessage = null;
    renderTemperatures();
  }
  openCoolingIfNeeded();
});
updateThreshold();
renderTemperatures();
openCoolingIfNeeded();
