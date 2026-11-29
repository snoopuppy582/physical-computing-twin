import { cloudHostname } from './flight-mqtt.mjs';

export const DEFAULT_HOST = 'w66061c1.ala.asia-southeast1.emqxsl.com';
export const DEFAULT_ROOM = '202611300001';
const LOCAL = 'http://127.0.0.1:47831/angle';
const FRESH_MS = 6000;
const outcomes = ['saved', 'cleared', 'resumed', 'hold-still', 'no-reference', 'storage-error'];

function angleValue(n) {
  return Number.isFinite(n) && Math.abs(n) <= 180;
}

export function normalizeAngle(raw, now = Date.now()) {
  if (!raw || !Number.isSafeInteger(raw.at) || now - raw.at > FRESH_MS || raw.at > now + 2000 ||
      !(raw.angleDeg === null || angleValue(raw.angleDeg)) || !(raw.referenceDeg === null || angleValue(raw.referenceDeg)) ||
      typeof raw.matched !== 'boolean' || typeof raw.stable !== 'boolean' ||
      !['environment', 'flight', 'none'].includes(raw.ledOwner) || typeof raw.ledGreen !== 'boolean') return null;
  const measured = raw.angleDeg !== null;
  const sample = {at: raw.at, angleDeg: raw.angleDeg, referenceDeg: raw.referenceDeg, matched: measured && raw.matched,
    stable: measured && raw.stable, ledOwner: raw.ledOwner, ledGreen: measured && raw.ledOwner === 'environment' && raw.ledGreen,
    ack: typeof raw.ack === 'string' ? raw.ack : null, result: outcomes.includes(raw.result) ? raw.result : null};
  // Older versions of the local bridge omit the board session and frame number.
  if (raw.device !== undefined || raw.seq !== undefined) {
    if (typeof raw.device !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(raw.device) ||
        !Number.isSafeInteger(raw.seq) || raw.seq < 0) return null;
    sample.device = raw.device;
    sample.seq = raw.seq;
  }
  return sample;
}

export function readAnglePacket(body, now = Date.now()) {
  if (!body || body.v !== 1 || body.kind !== 'angle' || !Number.isSafeInteger(body.seq) || body.seq < 0 ||
      typeof body.device !== 'string') return null;
  return normalizeAngle({device: body.device, seq: body.seq, at: body.t, angleDeg: body.angle, referenceDeg: body.reference, matched: body.matched,
    stable: body.stable, ledOwner: body.ledOwner, ledGreen: body.green, ack: body.ack, result: body.result}, now);
}

function actions(request, close) {
  return {saveReference: () => request('save'), clearReference: () => request('clear'),
    resumeReference: () => request('resume'), close};
}

// A second computer can connect to the same private deployment over WSS without
// access to the MSI. Credentials live only in this connection's memory.
export function connectAngle({host = DEFAULT_HOST, room = DEFAULT_ROOM, username, password,
  onState = () => {}, onAngle = () => {}, mqttLib = globalThis.mqtt}) {
  host = cloudHostname(host);
  if (!host || !/^[a-f0-9]{12}$/.test(room) || !username?.trim() || !password) {
    throw new Error('EMQX 주소, 연결 번호와 MQTT 계정을 확인해 주세요.');
  }
  if (!mqttLib?.connect) throw new Error('MQTT 모듈을 불러올 수 없습니다.');
  const base = 'khu/pcomp/environment-' + room + '/v1';
  const incoming = base + '/angle';
  let closed = false, ready = false, lastAt = 0;
  const client = mqttLib.connect('wss://' + host + ':8084/mqtt', {
    username: username.trim(), password, clientId: 'env-web-' + crypto.randomUUID().slice(0, 16),
    clean: true, reconnectPeriod: 2500, connectTimeout: 10000, keepalive: 25,
    queueQoSZero: false, resubscribe: false
  });
  function state(value) {
    if (!closed) { ready = value === 'connected'; onState(value); }
  }
  function deny() { state('denied'); closed = true; client.end(true); }
  state('connecting');
  client.on('connect', () => {
    if (closed) return;
    state('subscribing');
    client.subscribe(incoming, {qos: 0}, (error, grants) => {
      if (closed || !client.connected) return;
      if (error || !grants?.some(g => g.topic === incoming && g.qos < 128)) { deny(); return; }
      lastAt = 0; state('connected');
    });
  });
  client.on('message', (topic, bytes, packet) => {
    if (!ready || closed || topic !== incoming || packet?.retain || bytes.length > 1600) return;
    let data;
    try { data = JSON.parse(bytes.toString()); } catch { return; }
    const sample = readAnglePacket(data);
    if (!sample || sample.at <= lastAt) return;
    lastAt = sample.at;
    onAngle(sample);
  });
  for (const event of ['close', 'offline', 'reconnect']) client.on(event, () => state('reconnecting'));
  client.on('error', error => {
    if (!closed && [4, 5, 134, 135].includes(error?.code)) deny();
    else state('error');
  });
  return actions(action => {
    if (closed || !ready || !client.connected || !lastAt || Date.now() - lastAt > FRESH_MS) return null;
    const id = crypto.randomUUID();
    client.publish(base + '/reference/set', JSON.stringify({v: 1, id, action, t: Date.now()}), {qos: 0, retain: false});
    return id;
  }, () => { if (!closed) { closed = true; client.end(true); } });
}

// On the MSI, the loopback process owns the Cloud credentials. Begin polling
// only after a user gesture so the browser can request local network access.
export function connectLocalAngle({onState = () => {}, onAngle = () => {}, onActionError = () => {},
  fetcher = globalThis.fetch} = {}) {
  let closed = false, timer, requestController, lastState, latestAt = 0, first = true;
  const posts = new Set();
  function state(value) {
    if (!closed && lastState !== value) { lastState = value; onState(value); }
  }
  async function poll() {
    requestController = new AbortController();
    const timeout = setTimeout(() => requestController.abort(), first ? 60000 : 3500);
    first = false;
    try {
      const response = await fetcher(LOCAL, {credentials: 'omit', cache: 'no-store', signal: requestController.signal});
      if (!response.ok) throw new Error('수집기 오류');
      const data = await response.json();
      if (closed) return;
      if (data?.state === 'denied') { state('denied'); return; }
      if (data?.state === 'error') { state('error'); return; }
      if (data?.state === 'connecting' || data?.state === 'reconnecting') { state(data.state); return; }
      state('connected');
      const sample = normalizeAngle(data);
      if (sample && sample.at > latestAt) { latestAt = sample.at; onAngle(sample); }
    } catch {
      if (!closed) state('error');
    } finally {
      clearTimeout(timeout);
      if (!closed) timer = setTimeout(poll, 350);
    }
  }
  state('connecting'); poll();
  return actions(action => {
    if (closed || lastState !== 'connected' || !latestAt || Date.now() - latestAt > FRESH_MS) return null;
    const id = crypto.randomUUID(), controller = new AbortController();
    posts.add(controller);
    const timeout = setTimeout(() => controller.abort(), 5000);
    fetcher(LOCAL + '/reference', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({action, id}), credentials: 'omit', cache: 'no-store', signal: controller.signal})
      .then(response => { if (!response.ok) throw new Error('명령 전송 실패'); })
      .catch(() => { if (!closed) onActionError(id); })
      .finally(() => { clearTimeout(timeout); posts.delete(controller); });
    return id;
  }, () => {
    closed = true; clearTimeout(timer); requestController?.abort();
    for (const controller of posts) controller.abort();
  });
}
