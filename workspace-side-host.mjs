import {workspaceURL} from './cooler-core.mjs';
import {createWorkspaceSender} from './workspace-sync.mjs';

const FRESH_MS = 3500;
const qualityText = {
  tracking: '',
  acquiring: '잠시 같은 자세를 유지하세요.',
  'no-pose': '한 사람의 옆얼굴과 어깨가 함께 보이게 하세요.',
  off: '촬영 기기에서 카메라를 켜세요.'
};
const postureText = {baseline: '기준과 비슷', forward: '앞으로 이동', back: '뒤로 이동'};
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
  const state = el('side-state'), posture = el('side-posture-value'), help = el('side-help');
  const invite = el('side-invite'), inviteLink = el('side-link'), qr = el('side-qr');
  const start = el('side-invite-start'), stop = el('side-invite-stop'), retry = el('side-retry');
  let token = '', link = null, sender = null, generation = 0, connection = 'idle';
  let timer, lastSeq = -1;

  function display(label, note) {
    if (posture.textContent !== label) posture.textContent = label;
    if (help.textContent !== note) help.textContent = note;
    help.hidden = !note;
  }
  function clearReading(note = '') {
    clearTimeout(timer);
    sender?.clear();
    display('—', note);
  }
  function report(packet) {
    if (connection !== 'connected' || packet?.type !== 'side-posture' ||
        typeof packet.quality !== 'string' || !Object.hasOwn(qualityText, packet.quality) ||
        !Number.isSafeInteger(packet.seq) || packet.seq < 0 || packet.seq <= lastSeq) return;
    lastSeq = packet.seq;
    const {quality, ageMs} = packet;
    const tracking = quality === 'tracking';
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs >= FRESH_MS ||
        (tracking && (typeof packet.posture !== 'string' || !Object.hasOwn(postureText, packet.posture)))) {
      clearReading('새 관측을 기다립니다.');
      return;
    }
    const value = tracking ? packet.posture : null;
    const ttlMs = FRESH_MS - ageMs;
    sender?.publish({posture: value, quality, at: Date.now() - ageMs}, {ttlMs});
    display(tracking ? postureText[value] : quality === 'acquiring' ? '기준 잡는 중' : '—', qualityText[quality]);
    clearTimeout(timer);
    timer = setTimeout(() => clearReading('새 관측을 기다립니다.'), ttlMs);
  }
  function updateLink(next) {
    const entered = next !== connection && next === 'connected';
    if (entered) lastSeq = -1;
    connection = next;
    state.textContent = linkText[next] ?? linkText.error;
    retry.hidden = next !== 'disconnected' && next !== 'error';
    if (next === 'connected') {
      invite.hidden = true;
    } else {
      invite.hidden = !token;
      clearReading(next === 'error' || next === 'disconnected' ? '두 기기를 같은 Wi-Fi에 연결한 뒤 다시 시도하세요.' : '');
    }
  }
  function reset(stopCapture = true) {
    if (stopCapture && connection === 'connected') link?.send({type: 'stop-capture'});
    generation++;
    connection = 'idle';
    clearReading();
    sender?.close(); sender = null;
    link?.close(); link = null;
    token = ''; lastSeq = -1;
    qr.removeAttribute('src'); qr.hidden = true;
    inviteLink.removeAttribute('href');
    el('side-copy-status').textContent = '';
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
      sender = createWorkspaceSender(room, 'side-posture');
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
  return {reset};
}
