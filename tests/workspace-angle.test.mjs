import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {connectAngle, normalizeAngle, readAnglePacket} from '../workspace-angle.mjs';

function packet(t) {
  return {v: 1, kind: 'angle', device: 'board', seq: 0, t, angle: 0, reference: null,
    stable: true, matched: false, ledOwner: 'none', green: false, ack: null, result: null};
}

test('valid zero degrees and a missing reference stay distinct; deny stale or invalid data', () => {
  const now = Date.now(), raw = packet(now);
  const sample = readAnglePacket(raw, now);
  assert.equal(sample.device, raw.device);
  assert.equal(sample.seq, 0);
  const {device, seq, ...oldBridgeSample} = sample;
  assert.deepEqual(normalizeAngle(oldBridgeSample, now), oldBridgeSample);
  assert.equal(normalizeAngle({...oldBridgeSample, device}, now), null);
  assert.equal(sample.angleDeg, 0);
  assert.equal(sample.referenceDeg, null);
  const missing = readAnglePacket({...raw, angle: null}, now);
  assert.equal(missing.angleDeg, null);
  assert.equal(missing.stable, false);
  assert.equal(readAnglePacket({...raw, angle: 'bad'}, now), null);
  assert.equal(normalizeAngle(sample, now + 7000), null);
  assert.equal(readAnglePacket({...raw, t: now + 2001}, now), null);
});

test('the flight exercise can own the LED while the workspace angle matches', () => {
  const now = Date.now();
  const reading = {...packet(now), reference: 0, matched: true, ledOwner: 'flight', green: false};
  assert.equal(readAnglePacket(reading, now).matched, true);
  assert.equal(readAnglePacket({...reading, green: true}, now).ledGreen, false);
  assert.equal(readAnglePacket({...reading, ledOwner: 'environment', green: true}, now).ledGreen, true);
});

test('only live board readings enable authenticated reference commands; ack comes from board', () => {
  const c = new EventEmitter(), sent = [], seen = [];
  let topic;
  c.subscribe = (name, _options, cb) => { topic = name; cb(null, [{topic, qos: 0}]); };
  c.publish = (...args) => sent.push(args);
  c.end = () => { c.connected = false; };
  const session = connectAngle({username:'test', password:'test',
    mqttLib:{connect:() => c}, onAngle:value => seen.push(value)});
  c.connected = true; c.emit('connect');
  assert.equal(session.saveReference(), null);
  const p = packet(Date.now());
  const emit = (data, retained = false) =>
    c.emit('message', topic, Buffer.from(JSON.stringify(data)), {retain: retained});
  emit(p, true); assert.equal(seen.length, 0);
  emit(p); emit(p); assert.equal(seen.length, 1);
  const id = session.saveReference();
  assert.ok(id);
  assert.equal(sent.length, 1);
  const [outgoing, raw, options] = sent[0];
  assert.equal(outgoing, topic.replace('/angle','/reference/set'));
  assert.equal(JSON.parse(raw).id, id);
  assert.equal(JSON.parse(raw).action, 'save');
  assert.equal(options.retain, false);
  emit({...p, seq: 1, t: p.t + 1, ack: id, result: 'hold-still'});
  assert.equal(seen.at(-1).result, 'hold-still');
  c.emit('offline');
  assert.equal(session.clearReference(), null);
  session.close();
});
