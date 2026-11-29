import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three/three.module.js';
import {createDeskDevice, CLOSED_SCREEN_ANGLE} from '../workspace-desk-device.mjs';

const lidHeight = 0.208909;
const front = new THREE.Vector3(.085639, 0, -.996326).normalize();

function lidAxis(device, angle) {
  device.setScreenAngle(angle);
  const upperEdge = device.hinge.localToWorld(new THREE.Vector3(0, lidHeight, 0));
  const pivot = device.hinge.getWorldPosition(new THREE.Vector3());
  return upperEdge.sub(pivot);
}

function close(actual, expected, tolerance = .00001) {
  assert.ok(Math.abs(actual - expected) < tolerance, `expected ${expected}, got ${actual}`);
}

test('lid is registered to the redacted silver laptop in its scanned pose', () => {
  const device = createDeskDevice();
  const [x, y, z] = device.hinge.position.toArray();
  close(x, -.20288239); close(y, .85173285); close(z, .46425117);
  assert.equal(device.root.getObjectByName('workstation-lid-hinge'), device.hinge);
  const open = lidAxis(device, null);
  close(open.length(), lidHeight);
  close(open.y / lidHeight, .970261);
  close(open.dot(front) / lidHeight, -Math.sin(14.0081 * Math.PI/180));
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
  close(closed.y / closed.dot(front), -.51357);
  close(closed.length(), lidHeight);
  assert.ok(closed.dot(front) > 0 && closed.dot(front) < .207);
  assert.deepEqual(device.hinge.position.toArray(), [-.20288239,.85173285,.46425117]);
  lidAxis(device, null);
  close(device.displayedAngle, 14.0081);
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
