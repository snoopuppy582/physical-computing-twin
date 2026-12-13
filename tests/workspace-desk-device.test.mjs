import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three/three.module.js';
import {createDeskDevice, CLOSED_SCREEN_ANGLE} from '../workspace-desk-device.mjs';

const lidHeight = .219;
const front = new THREE.Vector3(-.07560241, 0, -.99713806).normalize();

function lidAxis(device, angle) {
  device.setScreenAngle(angle);
  const upperEdge = device.hinge.localToWorld(new THREE.Vector3(0, lidHeight, 0));
  const pivot = device.hinge.getWorldPosition(new THREE.Vector3());
  return upperEdge.sub(pivot);
}

function close(actual, expected, tolerance = .00001) {
  assert.ok(Math.abs(actual - expected) < tolerance, `expected ${expected}, got ${actual}`);
}

test('lid is registered to the left black laptop in its scanned pose', () => {
  const device = createDeskDevice();
  const [x, y, z] = device.hinge.position.toArray();
  close(x, .14641); close(y, .78487); close(z, .49335);
  close(device.lidWidth, .33);
  assert.equal(device.root.getObjectByName('workstation-lid-hinge'), device.hinge);
  const open = lidAxis(device, null);
  close(open.length(), lidHeight);
  close(open.y / lidHeight, .93956857);
  close(open.dot(front) / lidHeight, -Math.sin(20.02077 * Math.PI/180));
  const upright = lidAxis(device, 0);
  close(upright.y, lidHeight);
  close(upright.dot(front), 0);
});

test('closing crosses horizontal and stops at the scanned inclined keyboard plane', () => {
  const device = createDeskDevice();
  const horizontal = lidAxis(device, -90);
  close(horizontal.y, 0);
  close(horizontal.dot(front), lidHeight);
  const closed = lidAxis(device, -170);
  assert.equal(device.displayedAngle, CLOSED_SCREEN_ANGLE);
  close(closed.y / closed.dot(front), -Math.tan(9.85 * Math.PI/180));
  close(closed.length(), lidHeight);
  assert.ok(closed.dot(front) > 0 && closed.dot(front) < .219);
  assert.deepEqual(device.hinge.position.toArray(), [.14641,.78487,.49335]);
  lidAxis(device, null);
  close(device.displayedAngle, 20.02077);
});

test('fan command spins only the virtual rotor and an absent command stops it', () => {
  const device = createDeskDevice();
  const fanPosition = device.fan.position.clone();
  assert.equal(device.root.getObjectByName('workstation-fan-rotor'), device.rotor);
  device.setScreenAngle(-50);
  assert.equal(device.advance(.1), false);
  device.setFanDuty(50);
  assert.equal(device.advance(.1), true);
  close(device.rotor.rotation.y, .7);
  device.setFanDuty(150);
  device.advance(.1);
  close(device.rotor.rotation.y, 2.1);
  device.setFanDuty(null);
  assert.equal(device.fanDuty, 0);
  assert.equal(device.advance(.1), false);
  close(device.rotor.rotation.y, 2.1);
  assert.equal(device.displayedAngle, -50);
  assert.ok(fanPosition.equals(device.fan.position));
});

test('the keyboard, closed lid and pad share the black laptop footprint', () => {
  const device = createDeskDevice();
  const display = device.fan.localToWorld(new THREE.Vector3(0,-.014,.122));
  const scannedDisplay = new THREE.Vector3(.14935,.70964,.25252);
  assert.ok(display.distanceTo(scannedDisplay) < .004);
  device.setScreenAngle(device.closedAngleDeg);
  const edge = device.hinge.localToWorld(new THREE.Vector3(0,device.lidHeight,0));
  const expected = device.deck.localToWorld(new THREE.Vector3(0,.011,device.lidHeight/2));
  assert.ok(edge.distanceTo(expected) < 1e-6);
  device.setTemperatures({cpu:88,gpu:59,threshold:75});
  device.setTemperatures({cpu:null,gpu:null,threshold:75});
  assert.equal(device.fanDuty, 0);
  device.dispose();
});

test('face-on posture scenes hide the entire device and the fan view hides only the laptop', () => {
  const device = createDeskDevice();
  for (const [view, expected] of [
    ['front',[false,false,false]], ['mirror',[false,false,false]],
    ['fan',[false,false,true]], ['laptop',[true,true,true]],
    ['three-quarter',[true,true,true]]
  ]) {
    device.setView(view);
    assert.deepEqual([device.hinge.visible,device.deck.visible,device.fan.visible], expected);
  }
});
