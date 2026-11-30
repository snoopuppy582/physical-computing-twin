import test from 'node:test';
import assert from 'node:assert/strict';
import {makeCameraClock} from '../workspace-camera-clock.mjs';

test('aligns helper capture times despite different wall clocks and accounts for network delay', () => {
  const clock = makeCameraClock();
  let ping;
  assert.equal(clock.map(1900,2000),null);
  clock.ping(packet => {ping=packet;},1000);
  assert.ok(clock.accept({...ping,t1:91008,t2:91012},1020));
  assert.deepEqual(clock.map(91015,1025),{captureAt:1015,uncertaintyMs:9});
  assert.equal(clock.map(92000,1025),null);
  assert.equal(clock.map(91015,21025),null);
});

test('requires matching probes and drops old offsets at reconnect', () => {
  const clock = makeCameraClock();
  let packet;
  clock.ping(value => {packet=value;},400);
  assert.equal(clock.accept({...packet,t0:0,t1:410,t2:412},420),false);
  assert.equal(clock.accept({...packet,t1:410,t2:412},420),true);
  assert.equal(clock.accept({...packet,t1:410,t2:412},420),false);
  clock.reset();
  assert.equal(clock.map(410,420),null);
});
