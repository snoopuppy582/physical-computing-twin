import {workspaceURL} from './cooler-core.mjs';
import {createWorkspaceSender} from './workspace-sync.mjs';

const FRESH_MS = 3500;
const qualityText = {
  estimated: '화면이나 카메라를 옮기면 촬영 기기에서 기준을 다시 맞추세요.',
  calibrating: '촬영 기기에서 길이 기준과 화면 중심을 지정하세요.',
  'no-eye': '촬영 기기에서 옆얼굴과 화면이 함께 보이는지 확인하세요.',
  off: '촬영 기기에서 카메라를 켜세요.'
};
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

export function mountSideHost(room) {
  const el = id => document.getElementById(id);
  const state = el('side-state'), cm = el('side-cm'), help = el('side-help');
  const invite = el('side-invite'), inviteLink = el('side-link'), qr = el('side-qr');
  const start = el('side-invite-start'), stop = el('side-invite-stop'), retry = el('side-retry');
  let token = '', link = null, sender = null, generation = 0, connection = 'idle';
  let timer, resetTimer, lastSeq = -1, resetId = null, acknowledged = false;
  let connectedBefore = false;
  let lid = null, latestAngle = null, referenceAngle = null, hadEstimate = false;

  function display(value, note) {
    const label = value == null ? '—' : String(Math.round(value));
    if (cm.textContent !== label) cm.textContent = label;
    if (help.textContent !== note) help.textContent = note;
    help.hidden = !note;
  }
  function clearReading(note = '') {
    clearTimeout(timer);
    sender?.clear();
    display(null, note);
  }
  function sendReset() {
    if (resetId && !acknowledged && connection === 'connected') link?.send({type: 'reset-screen', id: resetId});
  }
  function invalidateScreen() {
    if (connection !== 'connected') return;
    resetId = crypto.randomUUID();
    acknowledged = false;
    referenceAngle = null;
    hadEstimate = false;
    clearReading(lid === 'closed' ? '덮개가 닫혔습니다.' : '화면이 움직였습니다. 촬영 기기에서 화면 중심을 다시 지정하세요.');
    sendReset();
    // The measurement channel may drop packets during a network handover.
    clearInterval(resetTimer);
    resetTimer = setInterval(sendReset, 950);
  }
  function report(packet) {
    if (connection !== 'connected' || packet?.type !== 'distance' || typeof packet.quality !== 'string' || !Object.hasOwn(qualityText, packet.quality)) return;
    if (packet.seq != null) {
      if (!Number.isSafeInteger(packet.seq) || packet.seq < 0 || packet.seq <= lastSeq) return;
      lastSeq = packet.seq;
    }
    if (resetId && packet.resetId !== resetId) return;
    if (resetId && !acknowledged) { acknowledged = true; clearInterval(resetTimer); }
    if (lid === 'closed') return;
    const estimated = packet.quality === 'estimated';
    const age = packet.ageMs ?? 0;
    if (estimated && (!Number.isFinite(age) || age < 0 || age >= FRESH_MS ||
        !Number.isFinite(packet.cm) || packet.cm <= 0 || packet.cm > 300)) {
      clearReading('새 측정값을 기다립니다.');
      return;
    }
    if (packet.quality === 'calibrating' || packet.quality === 'off') {
      hadEstimate = false;
      referenceAngle = null;
    }
    if (estimated) {
      hadEstimate = true;
      if (referenceAngle === null && latestAngle && Date.now()-latestAngle.at < 6000) referenceAngle = latestAngle.angleDeg;
    }
    const value = estimated ? packet.cm : null;
    const ttlMs = FRESH_MS - (estimated ? age : 0);
    sender?.publish({cm: value, quality: packet.quality, at: Date.now() - (estimated ? age : 0)}, {ttlMs});
    display(value, qualityText[packet.quality]);
    clearTimeout(timer);
    timer = setTimeout(() => clearReading('새 측정값을 기다립니다.'), ttlMs);
  }
  function updateLink(next) {
    const entered = next !== connection && next === 'connected';
    if (entered) lastSeq = -1;
    connection = next;
    state.textContent = linkText[next] ?? linkText.error;
    retry.hidden = next !== 'disconnected' && next !== 'error';
    if (next === 'connected') {
      invite.hidden = true;
      if (entered && (connectedBefore || lid === 'closed')) invalidateScreen();
      connectedBefore = true;
    } else {
      invite.hidden = !token;
      clearReading(next === 'error' || next === 'disconnected' ? '두 기기를 같은 Wi-Fi에 연결한 뒤 다시 시도하세요.' : '');
    }
  }
  function reset(stopCapture = true) {
    if (stopCapture && connection === 'connected') link?.send({type: 'stop-capture'});
    generation++;
    connection = 'idle';
    clearInterval(resetTimer);
    clearReading();
    sender?.close(); sender = null;
    link?.close(); link = null;
    token = ''; lastSeq = -1; resetId = null; acknowledged = false; connectedBefore = false;
    referenceAngle = null; hadEstimate = false;
    qr.removeAttribute('src'); qr.hidden = true;
    inviteLink.removeAttribute('href');
    el('side-copy-status').textContent = '';
    invite.hidden = retry.hidden = stop.hidden = true;
    start.hidden = false;
    state.textContent = '연결 전';
  }
  async function open(existingToken = '') {
    reset(false);
    connectedBefore = Boolean(existingToken);
    const current = generation;
    start.hidden = true; stop.hidden = false;
    updateLink('connecting');
    try {
      const {createSideToken, openSideLink} = await import('./workspace-side-link.mjs');
      if (current !== generation) return;
      token = existingToken || createSideToken();
      const url = new URL(workspaceURL(location.href, room, 'camera'));
      url.hash = new URLSearchParams({room, pair: token});
      inviteLink.href = url.href;
      invite.hidden = false;
      drawQR(url.href).then(src => {
        if (current === generation) { qr.src = src; qr.hidden = false; }
      }).catch(() => {});
      sender = createWorkspaceSender(room, 'side-distance');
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
  el('side-copy').addEventListener('click', async () => {
    const current = generation;
    try {
      await navigator.clipboard.writeText(inviteLink.href);
      if (current === generation) el('side-copy-status').textContent = '초대 링크를 복사했습니다.';
    } catch {
      if (current === generation) el('side-copy-status').textContent = '촬영 링크를 길게 누르거나 우클릭해 주소를 복사하세요.';
    }
  });
  return {
    reset,
    observeLid(next) {
      const prior = lid;
      lid = next;
      if (next !== prior && (next === 'closed' || (prior === 'closed' && next === 'open'))) invalidateScreen();
    },
    observeAngle(sample) {
      latestAngle = sample?.stable && Number.isFinite(sample.angleDeg) ? sample : null;
      if (!latestAngle || !hadEstimate || lid === 'closed' || connection !== 'connected') return;
      if (referenceAngle === null) referenceAngle = sample.angleDeg;
      const delta = Math.abs((sample.angleDeg - referenceAngle + 540) % 360 - 180);
      if (delta >= 5) invalidateScreen();
    }
  };
}
