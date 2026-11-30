import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {setTimeout as pause} from 'node:timers/promises';
import {createSideToken, isSideToken, openSideLink} from '../workspace-side-link.mjs';

async function until(check, description) {
  const deadline = Date.now() + 6500;
  while (!check() && Date.now() < deadline) await pause(10);
  assert.ok(check(), description);
}

function makeBroker() {
  const clients = new Set(), packets = [];
  return {packets, connect() {
    const client = new EventEmitter(), topics = new Set();
    clients.add(client);
    client.subscribe = (topic, options, done) => {
      topics.add(topic);
      queueMicrotask(() => done?.(null, [{topic, qos: options.qos}]));
    };
    client.deliver = (topic, data, options) => {
      if (client.connected && topics.has(topic)) {
        client.emit('message', topic, Buffer.from(data), {retain:!!options.retain});
      }
    };
    client.publish = (topic, data, options = {}, done) => {
      packets.push({topic, data: Buffer.from(data).toString(), options});
      queueMicrotask(() => {
        for (const recipient of clients) recipient.deliver(topic, data, options);
        done?.(null);
      });
    };
    client.end = () => {
      client.connected = false;
      clients.delete(client);
    };
    queueMicrotask(() => {
      if (clients.has(client)) { client.connected = true; client.emit('connect'); }
    });
    return client;
  }};
}

class BrowserEvents extends EventTarget {
  notify(name, values) {
    const event = Object.assign(new Event(name), values);
    this.dispatchEvent(event);
    this['on'+name]?.(event);
  }
}

class DataChannel extends BrowserEvents {
  constructor(label) {
    super();
    this.label = label;
    this.readyState = 'connecting';
    this.bufferedAmount = 0;
  }
  send(data) {
    assert.equal(this.readyState, 'open');
    queueMicrotask(() => {
      if (this.other.readyState === 'open') this.other.notify('message', {data});
    });
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    queueMicrotask(() => this.notify('close'));
    this.other?.close();
  }
}

// Both peers must actually finish offer/answer before either side can send.
// A unique fake SDP also makes leaks on the public MQTT broker observable.
function makePeers() {
  const registry = new Map();
  return class Peer extends BrowserEvents {
    constructor() {
      super();
      this.sdp = 'v=0\r\na=fixture-sdp:' + crypto.randomUUID();
      this.connectionState = 'new';
      this.iceConnectionState = 'new';
      this.iceGatheringState = 'complete';
      registry.set(this.sdp, this);
    }
    async createOffer() { return {type:'offer', sdp:this.sdp}; }
    async createAnswer() { return {type:'answer', sdp:this.sdp}; }
    async setLocalDescription(desc) { this.localDescription = desc; }
    createDataChannel(label) { return (this.channel = new DataChannel(label)); }
    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
      const other = registry.get(desc.sdp);
      assert.ok(other, 'unknown remote description');
      if (desc.type === 'offer') {
        this.channel = new DataChannel(other.channel.label);
        this.channel.other = other.channel;
        other.channel.other = this.channel;
        this.notify('datachannel', {channel:this.channel});
      } else {
        for (const peer of [this, other]) {
          peer.connectionState = peer.iceConnectionState = 'connected';
          peer.notify('connectionstatechange');
          peer.channel.readyState = 'open';
          peer.channel.notify('open');
        }
      }
    }
    close() {
      this.connectionState = this.iceConnectionState = 'closed';
      this.channel?.close();
      registry.delete(this.sdp);
    }
  };
}

function makeRoom(t) {
  const mqttLib = makeBroker(), Peer = makePeers();
  const token = createSideToken();
  function open(role, invite = token) {
    const states = [], packets = [];
    const link = openSideLink({token:invite, role, mqttLib, Peer, iceServers:[],
      onState: value => states.push(value), onData: value => packets.push(value)});
    t.after(() => link.close());
    return {link, states, packets};
  }
  return {mqttLib, open, token};
}

test('invitation tokens are 32 random bytes encoded as hex', () => {
  const a = createSideToken(), b = createSideToken();
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.ok(isSideToken(a));
  assert.notEqual(a, b);
  for (const invalid of [null, 'room-1130', a.slice(1), a+'0', 'z'.repeat(64)]) {
    assert.equal(isSideToken(invalid), false);
  }
});

for (const first of ['host', 'camera']) {
  test(first + ' can open first; coordinates go peer-to-peer only', async t => {
    const room = makeRoom(t), other = first === 'host' ? 'camera' : 'host';
    const peers = {[first]:room.open(first)};
    await until(() => peers[first].states.includes('waiting'), 'first role is waiting');
    peers[other] = room.open(other);
    const {host, camera} = peers;
    await until(() => [host, camera].every(p => p.states.at(-1) === 'connected'), 'peers paired');
    const frame = {testMeasurement:'private-eye-distance', at:Date.now()};
    camera.link.send(frame);
    await until(() => host.packets.length === 1, 'host received camera data');
    assert.deepEqual(host.packets, [frame]);
    const wire = JSON.stringify(room.mqttLib.packets);
    assert.ok(room.mqttLib.packets.length);
    for (const secret of [room.token, 'fixture-sdp', frame.testMeasurement]) {
      assert.equal(wire.includes(secret), false);
    }
    assert.ok(room.mqttLib.packets.every(p => !p.options.retain));
  });
}

test('opening another camera with the same QR does not interrupt the active one', async t => {
  const room = makeRoom(t);
  const host = room.open('host'), first = room.open('camera');
  await until(() => first.states.at(-1) === 'connected', 'first camera paired');
  const extra = room.open('camera');
  await until(() => extra.states.includes('waiting'), 'second camera subscribed');
  await pause(150);
  first.link.send({which:'original'});
  await until(() => host.packets.length === 1, 'first camera still active');
  assert.equal(extra.states.includes('connected'), false);
  assert.deepEqual(host.packets, [{which:'original'}]);
});

test('a different invitation cannot observe the session and a replacement can rejoin', async t => {
  const room = makeRoom(t);
  const host = room.open('host'), outsider = room.open('camera', createSideToken());
  await until(() => outsider.states.includes('waiting'), 'different room is listening');
  const first = room.open('camera');
  await until(() => first.states.at(-1) === 'connected', 'first camera connected');
  first.link.send({frame:1});
  await until(() => host.packets.length === 1, 'first camera data arrived');
  assert.equal(outsider.states.includes('connected'), false);
  first.link.close();
  first.link.close();
  await until(() => host.states.at(-1) !== 'connected', 'host notified after close');
  const next = room.open('camera');
  await until(() => next.states.at(-1) === 'connected', 'replacement connected');
  next.link.send({frame:2});
  await until(() => host.packets.length === 2, 'replacement data arrived');
  assert.deepEqual(host.packets, [{frame:1}, {frame:2}]);
  assert.deepEqual(outsider.packets, []);
});
