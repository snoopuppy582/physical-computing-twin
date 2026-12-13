import {workspaceURL} from './cooler-core.mjs';
import {createWorkspaceSender} from './workspace-sync.mjs?v=perf1';
import {makeCameraClock} from './workspace-camera-clock.mjs';

const FRESH_MS = 3500;
const qualityText = {
  tracking: '',
  acquiring: '잠시 같은 자세를 유지하세요.',
  'no-pose': '한 사람의 옆얼굴과 어깨가 함께 보이게 하세요.',
  off: '촬영 기기에서 카메라를 켜세요.'
};
const postureText = {baseline: '기준과 비슷', forward: '앞으로 이동', back: '뒤로 이동'};

export function cameraInvitationURL(href, room, slot, token, mode) {
  // A loopback URL in the QR would open the phone itself, even without the Windows launcher.
  const {hostname} = new URL(href);
  const base = ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
    ? 'https://snoopuppy582.github.io/physical-computing-twin/' : href;
  const url = new URL(workspaceURL(base, room, 'camera'));
  url.searchParams.set('place', mode);
  url.hash = new URLSearchParams({room, pair:token, slot});
  return url.href;
}

function region(quality, posture) {
  if (typeof quality !== 'string' || !Object.hasOwn(qualityText, quality) ||
      (quality === 'tracking' && (typeof posture !== 'string' || !Object.hasOwn(postureText, posture))))
    return {quality:'no-pose', posture:null};
  return {quality, posture:quality === 'tracking' ? posture : null};
}

// A profile can show a shoulder and hip even when the face is out of frame.
// Validate each result on its own and date measured values to the camera frame.
export function sidePostureReading(packet, place, timing, now) {
  if (!place.epoch || packet.sceneEpoch !== place.epoch || !Number.isFinite(packet.ageMs) ||
      packet.ageMs < 0 || packet.ageMs >= FRESH_MS) return null;
  const neck = region(packet.quality, packet.posture);
  const torso = region(packet.torsoQuality, packet.torsoPosture);
  const measured = [neck,torso].some(({quality}) => quality === 'tracking' || quality === 'acquiring');
  let at = now;
  if (measured) {
    if (!Number.isFinite(timing?.captureAt) || !Number.isFinite(timing.uncertaintyMs) || timing.uncertaintyMs < 0)
      return null;
    at = Math.min(now - packet.ageMs, timing.captureAt - timing.uncertaintyMs);
    if (now - at >= FRESH_MS) return null;
  }
  return {...neck, torsoQuality:torso.quality, torsoPosture:torso.posture, at,
    mode:place.mode, sceneEpoch:place.epoch};
}

const linkText = {
  connecting: '연결 준비 중', waiting: '촬영 기기 대기', connected: '측면 카메라 연결됨',
  disconnected: '촬영 기기 연결 끊김', error: '연결을 확인해 주세요.'
};
let qrLibrary;
function drawQR(url) {
  qrLibrary ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('./vendor/qrcode.js', import.meta.url).href;
    script.onload = () => resolve(globalThis.qrcode);
    script.onerror = () => { qrLibrary = null; script.remove(); reject(new Error('QR unavailable')); };
    document.head.append(script);
  });
  return qrLibrary.then(create => {
    const qr = create(0, 'M');
    qr.addData(url, 'Byte');
    qr.make();
    return qr.createDataURL(4, 16);
  });
}

export function mountAuxCamera(room, slot, {getWorkspacePlace,onObservation,onConnection,onSidePosture}) {
  const el = id => document.getElementById(id);
  const field = name => el(slot + '-' + name);
  const state = field('state'), posture = field('posture-value'), help = field('help');
  const invite = field('invite'), inviteLink = field('link'), qr = field('qr');
  const start = field('invite-start'), stop = field('invite-stop'), retry = field('retry');
  const clock = makeCameraClock();
  let token = '', link = null, sender = null, generation = 0, connection = 'idle';
  let timer, pingTimer, lastSeq = -1, lastObservation = -1, confirmedEpoch = null, requestedEpoch = null;

  function syncPlace() {
    const place = getWorkspacePlace();
    if (requestedEpoch !== place.epoch) {
      requestedEpoch = place.epoch;
      lastObservation = -1;
      clearReading();
    }
    if (connection === 'connected' && confirmedEpoch !== place.epoch)
      link?.send({type:'workspace-place', mode:place.mode, epoch:place.epoch});
    if (token && inviteLink.hasAttribute('href')) {
      const url = new URL(inviteLink.href);
      if (url.searchParams.get('place') !== place.mode) {
        url.searchParams.set('place', place.mode);
        showInvite(url.href);
      }
    }
  }
  function showInvite(url) {
    inviteLink.href = url;
    const current = generation;
    drawQR(url).then(src => {
      if (current === generation && inviteLink.href === url) { qr.src=src; qr.hidden=false; }
    }).catch(() => {});
  }

  function display(label, note) {
    if (posture.textContent !== label) posture.textContent = label;
    if (help.textContent !== note) help.textContent = note;
    help.hidden = !note;
  }
  function clearReading(note = '') {
    clearTimeout(timer);
    sender?.clear();
    if (slot === 'side') onSidePosture?.(null);
    display('—', note);
  }
  function report(packet) {
    if (connection !== 'connected' || !packet) return;
    if (packet.type === 'clock-pong') { clock.accept(packet); return; }
    if (packet.type === 'camera-observation') {
      if (!Number.isSafeInteger(packet.seq) || packet.seq <= lastObservation ||
          packet.sceneEpoch !== getWorkspacePlace().epoch) return;
      confirmedEpoch = packet.sceneEpoch;
      lastObservation = packet.seq;
      const timing = clock.map(packet.capturedAt);
      if (timing) onObservation(slot, packet, timing);
      if (slot === 'oblique' && Array.isArray(packet.landmarks)) {
        const count = packet.landmarks.length;
        display(timing && count ? '관측 중' : '—', !timing ? '촬영 시각을 맞추고 있습니다.' :
          count ? '' : '한 사람의 상체가 보이게 하세요.');
        clearTimeout(timer);
        timer = setTimeout(() => clearReading('새 관측을 기다립니다.'),1500);
      }
      return;
    }
    if (slot !== 'side' || packet.type !== 'side-posture' || packet.sceneEpoch !== getWorkspacePlace().epoch ||
        !Number.isSafeInteger(packet.seq) || packet.seq < 0 || packet.seq <= lastSeq) return;
    lastSeq = packet.seq;
    const now = Date.now();
    const reading = sidePostureReading(packet, getWorkspacePlace(), clock.map(packet.capturedAt, now), now);
    if (!reading) {
      clearReading('새 관측을 기다립니다.');
      return;
    }
    const ttlMs = FRESH_MS - (now - reading.at);
    sender?.publish(reading, {ttlMs});
    onSidePosture?.(reading);
    display(reading.quality === 'tracking' ? postureText[reading.posture] :
      reading.quality === 'acquiring' ? '기준 잡는 중' : '—', qualityText[reading.quality]);
    clearTimeout(timer);
    timer = setTimeout(() => clearReading('새 관측을 기다립니다.'), ttlMs);
  }
  function updateLink(next) {
    const entered = next !== connection && next === 'connected';
    if (entered) lastSeq = -1;
    connection = next;
    state.textContent = next === 'connected' && slot === 'oblique' ? '사선 카메라 연결됨' : linkText[next] ?? linkText.error;
    onConnection(slot,next === 'connected');
    retry.hidden = next !== 'disconnected' && next !== 'error';
    if (next === 'connected') {
      invite.hidden = true;
      if (entered) {
        lastObservation = -1; confirmedEpoch = null;
        clock.reset();
        const probe = () => {syncPlace(); clock.ping(packet => link?.send(packet));};
        probe();
        display('—', '촬영 기기에서 카메라를 켜고 촬영 화면을 열어 두세요.');
        clearInterval(pingTimer);
        pingTimer = setInterval(probe,2200);
      }
    } else {
      clearInterval(pingTimer);
      if (lastObservation >= 0) onObservation(slot,null,null);
      lastObservation = -1;
      invite.hidden = !token;
      clearReading(next === 'error' || next === 'disconnected' ?
        '인터넷 연결을 확인하세요. 학교 Wi-Fi에서 연결이 안 되면 두 기기를 같은 핫스팟에 연결하고 다시 시도하세요.' : '');
    }
  }
  function reset(stopCapture = true) {
    if (stopCapture && connection === 'connected') link?.send({type: 'stop-capture'});
    generation++;
    connection = 'idle';
    clearInterval(pingTimer);
    clock.reset();
    onConnection(slot,false);
    onObservation(slot,null,null);
    clearReading();
    sender?.close(); sender = null;
    link?.close(); link = null;
    token = ''; lastSeq = lastObservation = -1; confirmedEpoch = requestedEpoch = null;
    qr.removeAttribute('src'); qr.hidden = true;
    inviteLink.removeAttribute('href');
    field('copy-status').textContent = '';
    invite.hidden = retry.hidden = stop.hidden = true;
    start.hidden = false;
    state.textContent = '연결 전';
  }
  async function open(existingToken = '') {
    reset(false);
    const current = generation;
    start.hidden = true; stop.hidden = false;
    updateLink('connecting');
    try {
      const {createSideToken, openSideLink} = await import('./workspace-side-link.mjs?v=multiview');
      if (current !== generation) return;
      token = existingToken || createSideToken();
      showInvite(cameraInvitationURL(location.href, room, slot, token, getWorkspacePlace().mode));
      invite.hidden = false;
      if (slot === 'side') sender = createWorkspaceSender(room, 'side-posture');
      link = openSideLink({token, role: 'host',
        onState(next) { if (current === generation) updateLink(next); },
        onData(packet) { if (current === generation) report(packet); }
      });
    } catch {
      if (current === generation) updateLink('error');
    }
  }

  start.addEventListener('click', () => open());
  stop.addEventListener('click', () => reset());
  retry.addEventListener('click', () => open(token));
  field('copy').addEventListener('click', async () => {
    const current = generation;
    try {
      await navigator.clipboard.writeText(inviteLink.href);
      if (current === generation) field('copy-status').textContent = '초대 링크를 복사했습니다.';
    } catch {
      if (current === generation) field('copy-status').textContent = '촬영 링크를 길게 누르거나 우클릭해 주소를 복사하세요.';
    }
  });
  return {reset, syncPlace};
}
