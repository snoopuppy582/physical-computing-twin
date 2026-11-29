import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';
import {connectFlight} from '../flight-mqtt.mjs';

const room = '202611300001';
const base = 'khu/pcomp/flight-' + room + '/v2';
const led = base + '/led';
const status = led + '/status';
const pose = base + '/pose';

function openViewer(t, deniedTopic) {
  const client = new EventEmitter();
  const published = [], subscriptions = [], ack = [], statusGrants = [], poses = [];
  client.subscribe = (filter, options, done) => {
    const topics = Array.isArray(filter) ? filter : [filter];
    subscriptions.push(...topics);
    done(null, topics.map(topic => ({topic, qos: topic === deniedTopic ? 128 : options.qos})));
  };
  client.publish = (topic, body, opts) => published.push({topic, body: JSON.parse(body), opts});
  client.end = () => { client.connected = false; };
  const viewer = connectFlight({
    room, broker: 'cloud', role: 'viewer',
    cloud: {host: 'test.emqxsl.com', username: 'test', password: 'not-a-real-password'},
    mqttLib: {connect: () => client},
    onLedAck: data => ack.push(data),
    onLedSubscription: granted => statusGrants.push(granted),
    onPose: data => poses.push(data),
  });
  t.after(() => viewer.close());
  const open = () => { client.connected = true; client.emit('connect'); };
  const emit = (topic, data, retain = false) => {
    client.emit('message', topic, Buffer.from(JSON.stringify(data)), {retain});
  };
  open();
  return {client, viewer, open, emit, published, subscriptions, ack, statusGrants, poses};
}

test('roll commands publish at QoS 0, wait for a matching board response and reject invalid angles', t => {
  const s = openViewer(t);
  assert.deepEqual([...s.subscriptions].sort(), [pose, status].sort());
  assert.equal(s.statusGrants.at(-1), true);
  assert.equal(s.published.length, 0);
  for (const angle of [-61, 61, 1.5, NaN, '30']) assert.equal(s.viewer.sendLed(angle), false);
  assert.equal(s.published.length, 0);

  const cases = [[-60,[0,0,32]], [-19,[0,22,10]], [0,[0,32,0]], [15,[8,24,0]], [60,[32,0,0]]];
  const ids = new Set();
  for (const [roll, rgb] of cases) {
    const command = s.viewer.sendLed(roll);
    assert.equal(typeof command.id, 'string');
    assert.ok(command.id.length > 0);
    assert.deepEqual(command, {v:1, id:command.id, roll});
    const last = s.published.at(-1);
    assert.deepEqual(last.body, command);
    assert.equal(last.topic, led);
    assert.equal(last.opts.qos, 0);
    assert.equal(last.opts.retain, false);
    assert.equal(s.ack.length, ids.size);
    ids.add(command.id);
    const reply = {...command, rgb, pin:48};
    s.emit(status, reply);
    assert.deepEqual(s.ack.at(-1), reply);
    assert.equal(s.ack.length, ids.size);
  }
  assert.equal(ids.size, cases.length);
});

test('delayed, unrelated, malformed, retained and replayed LED acknowledgements cannot replace the latest one', t => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const s = openViewer(t);
  const past = s.viewer.sendLed(-60);
  const current = s.viewer.sendLed(60);
  const reply = {...current, rgb:[32,0,0], pin:38};
  s.emit(status, {...past, rgb:[0,0,32], pin:38});
  s.emit(led, reply);
  s.emit(status, reply, true);
  for (const invalid of [
    {id:'someone-else'}, {v:2}, {roll:0}, {rgb:[0,32,0]}, {rgb:[32,0]},
    {rgb:[32,0,0,0]}, {pin:-1}, {pin:1.4},
  ]) s.emit(status, {...reply, ...invalid});
  assert.equal(s.ack.length, 0);
  s.emit(status, reply);
  s.emit(status, reply);
  assert.equal(s.ack.length, 1);

  const expired = s.viewer.sendLed(-60);
  now += 5100;
  s.emit(status, {...expired, rgb:[0,0,32], pin:48});
  assert.equal(s.ack.length, 1);
  const beforeReconnect = s.viewer.sendLed(0);
  s.client.connected = false;
  s.client.emit('offline');
  assert.equal(s.viewer.sendLed(60), false);
  s.open();
  assert.equal(s.published.length, 4);
  s.emit(status, {...beforeReconnect, rgb:[0,32,0], pin:38});
  assert.equal(s.ack.length, 1);
});

test('a denied LED status subscription leaves incoming IMU control available', t => {
  const s = openViewer(t, status);
  assert.equal(s.statusGrants.at(-1), false);
  assert.equal(s.viewer.ready, true);
  s.emit(pose, {v:2, source:'sensor', device:'esp32-test', seq:1, qx:0, qy:0, qz:0, qw:1, t:Date.now()});
  assert.equal(s.poses.length, 1);
  assert.equal(s.published.length, 0);
});
