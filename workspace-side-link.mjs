import {BROKER_URL} from './cooler-core.mjs';

// Only encrypted rendezvous messages cross the public MQTT service. Measurements
// use the peer data channel. STUN helps peers find each other; a network that
// blocks peer connectivity (e.g. isolated guest Wi-Fi) would also need TURN.
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const SIGNAL_BYTES = 64 * 1024;
const DATA_CHARS = 4096;
const FRAME_CHARS = 8192;
const FRAME_LABEL = 'desk-observations';
const NEGOTIATION_MS = 22000;
const PING_MS = 2500;
const hex = bytes => Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');

export const createSideToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const isSideToken = token => typeof token === 'string' && /^[0-9a-f]{64}$/.test(token);

async function invitation(token) {
  const bytes = Uint8Array.from(token.match(/../g), pair => parseInt(pair, 16));
  const [key, digest] = await Promise.all([
    crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']),
    crypto.subtle.digest('SHA-256', encoder.encode('desk-camera-topic-v1/' + token))
  ]);
  return {key, topic:'khu/pcomp/desk-camera/v1/' + hex(new Uint8Array(digest))};
}

async function seal(key, message) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt({name:'AES-GCM', iv}, key, encoder.encode(JSON.stringify(message)));
  const packed = new Uint8Array(iv.length + body.byteLength);
  packed.set(iv); packed.set(new Uint8Array(body), iv.length);
  return btoa(String.fromCharCode(...packed));
}

async function unseal(key, payload) {
  const bytes = Uint8Array.from(atob(typeof payload === 'string' ? payload : decoder.decode(payload)), char => char.charCodeAt(0));
  if (bytes.length < 29) return null;
  const body = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes.subarray(0,12)}, key, bytes.subarray(12));
  return JSON.parse(decoder.decode(body));
}

// Send a single SDP including ICE candidates, so reordered / late individual
// ICE messages cannot be applied to a new session after a reconnect.
function gather(peer) {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    const timeout = setTimeout(finish, 3500);
    function changed() {
      if (peer.iceGatheringState === 'complete' || peer.signalingState === 'closed') finish();
    }
    function finish() {
      clearTimeout(timeout);
      peer.removeEventListener('icegatheringstatechange', changed);
      peer.removeEventListener('signalingstatechange', changed);
      resolve();
    }
    peer.addEventListener('icegatheringstatechange', changed);
    peer.addEventListener('signalingstatechange', changed);
    changed();
  });
}

export function openSideLink({token, role, onState = () => {}, onData = () => {},
  mqttLib = globalThis.mqtt, Peer = globalThis.RTCPeerConnection,
  iceServers = [{urls:'stun:stun.l.google.com:19302'}]} = {}) {
  if (!isSideToken(token) || !['host','camera'].includes(role)) throw new TypeError('올바르지 않은 카메라 초대입니다.');
  const me = crypto.randomUUID(), other = role === 'host' ? 'camera' : 'host';
  let key, base, mqtt, interval, active, ready = false, closed = false, state;

  function status(value) {
    if (!closed && state !== value) { state = value; onState(value); }
  }
  async function signal(type, to, session, sdp) {
    if (closed || !ready || !mqtt?.connected) return;
    try {
      const content = await seal(key, {type, from:me, to, session, sdp, at:Date.now()});
      if (!closed && ready && mqtt.connected && content.length <= SIGNAL_BYTES)
        mqtt.publish(base + '/' + other, content, {qos:0, retain:false});
    } catch { if (!closed && !active?.live) status('error'); }
  }
  function drop(call, nextState) {
    if (!call || call !== active) return;
    active = null;
    clearTimeout(call.lostTimer);
    for (const channel of [call.control, call.frames]) {
      if (!channel) continue;
      channel.onopen = channel.onclose = channel.onmessage = channel.onerror = null;
      channel.close();
    }
    call.peer.ondatachannel = call.peer.onconnectionstatechange = call.peer.oniceconnectionstatechange = null;
    call.peer.close();
    status(nextState);
  }
  function attach(call, channel) {
    const frames = channel.label === FRAME_LABEL;
    const slot = frames ? 'frames' : 'control';
    if (call !== active || (!frames && channel.label !== 'desk-camera') || call[slot]) {
      channel.close();
      return;
    }
    call[slot] = channel;
    channel.onopen = () => {
      if (!frames && call === active) { call.live = true; status('connected'); }
    };
    channel.onclose = channel.onerror = () => {
      if (frames) { if (call.frames === channel) call.frames = null; }
      else drop(call, 'disconnected');
    };
    channel.onmessage = event => {
      if (active !== call || typeof event.data !== 'string' ||
          event.data.length > (frames ? FRAME_CHARS : DATA_CHARS)) return;
      let value;
      try { value = JSON.parse(event.data); } catch { return; }
      if (value && typeof value === 'object' && !Array.isArray(value) &&
          (value.type === 'camera-observation') === frames) onData(value);
    };
    if (channel.readyState === 'open') channel.onopen();
  }
  function makeCall(remote, id) {
    const peer = new Peer({iceServers});
    const call = active = {peer, remote, id, started:Date.now(), live:false};
    peer.ondatachannel = ({channel}) => attach(call, channel);
    peer.onconnectionstatechange = peer.oniceconnectionstatechange = () => {
      if (['failed','closed'].includes(peer.connectionState) || peer.iceConnectionState === 'failed') {
        drop(call,'disconnected');
      } else if (peer.connectionState === 'disconnected' || peer.iceConnectionState === 'disconnected') {
        call.lostTimer ??= setTimeout(() => drop(call, 'disconnected'), 4500);
      } else {
        clearTimeout(call.lostTimer); call.lostTimer = undefined;
      }
    };
    status('connecting');
    return call;
  }
  async function describe(call, offer) {
    try {
      const {peer} = call;
      if (offer) await peer.setRemoteDescription({type:'offer', sdp:offer});
      const local = offer ? await peer.createAnswer() : await peer.createOffer();
      await peer.setLocalDescription(local);
      await gather(peer);
      if (active !== call || !peer.localDescription) return;
      call.sdp = peer.localDescription.sdp;
      await signal(offer ? 'answer' : 'offer', call.remote, call.id, call.sdp);
    } catch { drop(call, 'error'); }
  }
  async function incoming(topic, payload, packet) {
    if (!ready || closed || topic !== base + '/' + role || packet?.retain || payload.length > SIGNAL_BYTES) return;
    let msg;
    try { msg = await unseal(key, payload); } catch { return; }
    if (!msg || closed || !ready || !Number.isFinite(msg.at) || Math.abs(Date.now()-msg.at) > 120000 ||
        typeof msg.from !== 'string' || msg.from.length > 80 || msg.from === me || (msg.to && msg.to !== me)) return;
    const {type, from, session, sdp} = msg;
    if (type === 'ready' && role === 'camera') {
      if (!active?.live) signal('hello', from);
      return;
    }
    if (type === 'hello' && role === 'host') {
      if (active) {
        if (active.remote === from && !active.live && active.sdp) signal('offer', from, active.id, active.sdp);
      } else {
        try {
          const call = makeCall(from, crypto.randomUUID());
          attach(call, call.peer.createDataChannel('desk-camera'));
          // A new frame supersedes a missing one. A lost observation must not
          // delay later frames or a reliable stop / location change.
          attach(call, call.peer.createDataChannel(FRAME_LABEL, {ordered:false, maxRetransmits:0}));
          await describe(call);
        } catch { if (active) drop(active, 'error'); else status('error'); }
      }
      return;
    }
    if (msg.to !== me || typeof session !== 'string' || !session || session.length > 80 ||
        typeof sdp !== 'string' || !sdp || sdp.length > SIGNAL_BYTES / 1.35) return;
    if (type === 'offer' && role === 'camera') {
      if (!active) {
        try { await describe(makeCall(from, session), sdp); } catch { status('error'); }
      } else if (active.remote === from && active.id === session && active.sdp && !active.live) {
        signal('answer', from, session, active.sdp);
      }
    } else if (type === 'answer' && role === 'host' && active?.id === session &&
        active.remote === from && !active.applyingAnswer) {
      const call = active;
      call.applyingAnswer = true;
      try { await call.peer.setRemoteDescription({type:'answer', sdp}); }
      catch { drop(call, 'error'); }
    }
  }
  function tick() {
    if (active && !active.live && Date.now()-active.started > NEGOTIATION_MS) drop(active, 'error');
    if (role === 'camera' && !active?.live) signal('hello');
  }
  async function start() {
    if (typeof Peer !== 'function' || !mqttLib?.connect || !globalThis.crypto?.subtle) { status('error'); return; }
    const config = await invitation(token);
    if (closed) return;
    key = config.key; base = config.topic;
    mqtt = mqttLib.connect(BROKER_URL, {clientId:'dc-' + me.slice(0,20), clean:true, keepalive:20,
      connectTimeout:10000, reconnectPeriod:2000, resubscribe:false, queueQoSZero:false});
    mqtt.on('connect', () => {
      if (closed) return;
      mqtt.subscribe(base + '/' + role, {qos:0}, (error, grants) => {
        if (closed || !mqtt.connected) return;
        ready = !error && grants?.length > 0 && grants.every(grant => grant.qos < 128);
        if (!ready) { if (!active?.live) status('error'); return; }
        if (!active) status('waiting');
        signal(role === 'host' ? 'ready' : 'hello');
      });
    });
    mqtt.on('message', incoming);
    for (const event of ['close','offline','error']) mqtt.on(event, () => {
      ready = false;
      if (!active?.live) status(event === 'error' ? 'error' : 'disconnected');
    });
    interval = setInterval(tick, PING_MS);
  }
  status('connecting');
  start().catch(() => status('error'));
  return {
    send(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const frames = value.type === 'camera-observation';
      const channel = frames ? active?.frames : active?.control;
      if (channel?.readyState !== 'open' || channel.bufferedAmount > (frames ? 0 : 8192)) return false;
      try {
        const body = JSON.stringify(value);
        if (typeof body !== 'string' || body.length > (frames ? FRAME_CHARS : DATA_CHARS)) return false;
        channel.send(body);
        return true;
      } catch { return false; }
    },
    close() {
      if (closed) return;
      closed = true; ready = false;
      clearInterval(interval);
      drop(active, 'disconnected');
      mqtt?.end(true);
    }
  };
}
