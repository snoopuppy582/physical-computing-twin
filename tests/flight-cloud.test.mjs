import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';
import {topics} from '../flight-core.mjs';
import {connectFlight,viewerSession} from '../flight-mqtt.mjs';

const room = '202611300001';
const cloud = {host: 'EXAMPLE.a1.emqxsl.com', username: 'test-reader', password: 'mock-only'};
const topic = topics(room);
test('cloud links can prefill a validated hostname only',()=>{
  const hash='#room='+room+'&broker=cloud';
  assert.deepEqual(viewerSession(hash+'&host=EXAMPLE.a1.emqxsl.com&username=u&password=p'),{room,broker:'cloud',host:'example.a1.emqxsl.com'});
  assert.equal(viewerSession(hash+'&host=example.emqxsl.com.attacker.example').host,null);
  assert.equal(viewerSession(hash+'&host=username%40example.emqxsl.com').host,null);
  assert.deepEqual(viewerSession('#room='+room+'&broker=emqx&host=example.emqxsl.com'),{room,broker:'emqx'});
});
const sample = Buffer.from(JSON.stringify({
  v: 2, source: 'sensor', device: 'esp32-s3-test', seq: 1,
  qx: 0.6, qy: 0, qz: 0, qw: 0.8, t: Date.now(),
}));

function mockBroker() {
  const client = new EventEmitter();
  const calls = [], subscriptions = [], publications = [];
  client.connected = false;
  client.subscribe = (filter, options, done) => {
    const list = Array.isArray(filter) ? filter : [filter];
    subscriptions.push(...list);
    done(null, list.map(topic => ({topic, qos: options.qos})));
  };
  client.publish = (topic, body, options) => publications.push({topic, body, options});
  client.end = () => { client.connected = false; };
  return {
    client, calls, subscriptions, publications,
    mqttLib: {connect(url, options) { calls.push({url, options}); return client; }},
    open() { client.connected = true; client.emit('connect'); },
  };
}

test('The cloud viewer authenticates only with its own TLS endpoint and subscribes only to pose', t => {
  t.mock.timers.enable({apis: ['setInterval']});
  const broker = mockBroker(), poses = [];
  const viewer = connectFlight({room, role: 'viewer', broker: 'cloud', cloud,
    mqttLib: broker.mqttLib, onPose: pose => poses.push(pose)});
  t.after(() => viewer.close());
  const [{url, options}] = broker.calls;
  assert.equal(url, 'wss://example.a1.emqxsl.com:8084/mqtt');
  assert.equal(options.username, cloud.username);
  assert.equal(options.password, cloud.password);
  assert.equal(viewer.ready, false);
  broker.open();
  assert.equal(viewer.ready, true);
  assert.deepEqual(broker.subscriptions, [topic.pose]);

  broker.client.emit('message', topic.pose, sample, {retain: true});
  broker.client.emit('message', topic.pose, Buffer.from('not-json'));
  broker.client.emit('message', topic.ping, sample);
  assert.equal(poses.length, 0);
  broker.client.emit('message', topic.pose, sample);
  broker.client.emit('message', topic.pose, sample);
  assert.equal(poses.length, 1);
  assert.equal(poses[0].qx, 0.6);
  assert.equal(poses[0].source, 'sensor');
  t.mock.timers.tick(5000);
  assert.deepEqual(broker.publications, []);
  broker.client.emit('offline');
  assert.equal(viewer.ready, false);
});

test('Invalid cloud host or missing credentials never open a socket', () => {
  const broker = mockBroker();
  for (const override of [{host: 'example.org'}, {host: 'a.emqxsl.com.example.org'},
    {host: 'a.emqxsl.com@outside.example'}, {username: ''}, {password: ''}]) {
    assert.throws(() => connectFlight({room, role: 'viewer', broker: 'cloud',
      cloud: {...cloud, ...override}, mqttLib: broker.mqttLib}));
  }
  assert.equal(broker.calls.length, 0);
});

test('Public viewer and phone still exchange v2 pose and latency messages', t => {
  const senderBroker = mockBroker(), viewerBroker = mockBroker(), poses = [];
  const sender = connectFlight({room, role: 'sender', mqttLib: senderBroker.mqttLib});
  const viewer = connectFlight({room, role: 'viewer', mqttLib: viewerBroker.mqttLib, onPose: p => poses.push(p)});
  t.after(() => { sender.close(); viewer.close(); });
  senderBroker.open();
  viewerBroker.open();
  assert.equal(senderBroker.calls[0].url, 'wss://broker.emqx.io:8084/mqtt');
  assert.deepEqual(senderBroker.subscriptions, [topic.ping]);
  assert.deepEqual(viewerBroker.subscriptions, [topic.pose, topic.pong]);
  sender.send([0, 0, 0, 1], 'sensor');
  const [published] = senderBroker.publications;
  assert.equal(published.topic, topic.pose);
  assert.equal(published.options.retain, false);
  viewerBroker.client.emit('message', topic.pose, Buffer.from(published.body));
  assert.equal(poses[0].qw, 1);
  const ping = Buffer.from(JSON.stringify({id: crypto.randomUUID()}));
  senderBroker.client.emit('message', topic.ping, ping);
  assert.equal(senderBroker.publications[1].topic, topic.pong);
});
