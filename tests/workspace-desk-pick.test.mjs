import test from 'node:test';
import assert from 'node:assert/strict';
import {OrthographicCamera, Vector3} from '../vendor/three/three.module.js';
import {createDeskDevice} from '../workspace-desk-device.mjs';
import {bindDeskSelection, createDeskPicker} from '../workspace-desk-pick.mjs';

function scene() {
  const camera = new OrthographicCamera(-1.568,1.568,.98,-.98,.05,35);
  const target = new Vector3(0,.78,.22);
  camera.position.set(-2.16,1.66,-1.97).add(target);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  const device = createDeskDevice(), offset = new Vector3();
  const state = {chairType:'reference', cameraView:'three-quarter'};
  const pick = createDeskPicker(camera, device, state, offset);
  const at = (point, scan) => pick(point.clone().project(camera), null, scan);
  return {at, device, state, offset, camera};
}

test('nearest object follows the articulated lid, camera and fan cutaway', () => {
  const {at, device, state, camera} = scene();
  const lid = () => device.hinge.localToWorld(new Vector3(0,device.lidHeight/2,0));
  const original = lid();
  assert.equal(at(original), 'screen');
  assert.equal(at(device.fan.position), 'laptop', 'keys obscure the fan in the normal view');
  device.setScreenAngle(device.closedAngleDeg);
  assert.equal(at(lid()), 'screen');
  assert.notEqual(at(original), 'screen');
  state.cameraView = 'fan';
  device.setView('fan');
  camera.position.set(-.055,.83,-.68).add(device.fan.position);
  camera.lookAt(device.fan.position);
  camera.zoom = 2;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  assert.equal(at(device.fan.position), 'fan');
  assert.equal(at(device.fan.localToWorld(new Vector3(.062,-.01,.12))), 'fan');
  assert.equal(at(device.fan.localToWorld(new Vector3(-.14,-.01,.12))), 'fan');
  assert.equal(at(new Vector3(-1,1.7,0)), null);
  device.setView('mirror');
  state.cameraView = 'mirror';
  state.chairType = 'model';
  assert.notEqual(at(device.fan.position), 'fan');
  assert.notEqual(at(lid()), 'screen');
  assert.equal(at(new Vector3(0,1.7,0)), null);
});

test('reference desk offset moves the fan control and the hit target together', () => {
  const {at, device, state, camera} = scene();
  state.cameraView = 'fan';
  device.setView('fan');
  device.root.position.set(0,.029,.092);
  const control = device.fan.localToWorld(new Vector3(.063,-.014,.122));
  camera.position.set(0,1,0).add(control);
  camera.lookAt(control);
  camera.updateMatrixWorld();
  assert.equal(at(control), 'fan');
  assert.notEqual(at(control.clone().add(new Vector3(0,0,-.04))), 'fan');
});

test('pick regions follow room changes, scan cutaway and chair motion', () => {
  const {at, state, offset} = scene();
  const table = new Vector3(-.55,.674,.35);
  assert.equal(at(table), null);
  assert.equal(at(new Vector3(-.38,.704,.62)), 'desk');
  state.chairType = 'scan';
  const scan = {containsVisiblePoint:() => true};
  assert.equal(at(table, scan), 'desk');
  assert.equal(at(table, {containsVisiblePoint:() => false}), null);
  const back = new Vector3(-.12,.92,-.41);
  assert.equal(at(back, scan), 'chair');
  offset.set(-.25,0,.25);
  assert.equal(at(back, scan), null);
  assert.equal(at(back.add(offset), scan), 'chair');
});

test('only a single stationary primary press on the same object selects it', () => {
  const canvas = new EventTarget(), container = new EventTarget(), events = [];
  canvas.style = {};
  canvas.getBoundingClientRect = () => ({left:50, top:20, width:500, height:300});
  container.addEventListener('desk-select', event => {
    assert.equal(event.bubbles, true);
    events.push(event.detail);
  });
  const unbind = bindDeskSelection(container, canvas, p => p.y > .5 ? null : p.x < 0 ? 'screen' : 'fan');
  const pointer = (type, props) => canvas.dispatchEvent(Object.assign(new Event(type), {
    pointerType:'mouse', button:0, pointerId:1, isPrimary:true, clientX:299, clientY:170, ...props
  }));
  pointer('pointermove');
  assert.equal(canvas.style.cursor, 'pointer');
  pointer('pointerdown'); pointer('pointerup');
  const touch = {pointerType:'touch', clientX:330};
  pointer('pointerdown', touch); pointer('pointerup', touch);
  assert.deepEqual(events, [{view:'angle',object:'screen'}, {view:'cooling',object:'fan'}]);

  pointer('pointerdown'); pointer('pointermove', {clientX:170, buttons:1}); pointer('pointerup');
  pointer('pointerdown'); pointer('pointerup', {clientX:301});
  pointer('pointerdown'); pointer('pointercancel'); pointer('pointerup');
  pointer('pointerdown', touch); pointer('pointerdown', {...touch, pointerId:2, isPrimary:false}); pointer('pointerup', touch);
  pointer('pointerdown', {button:2}); pointer('pointerup', {button:2});
  pointer('pointerdown', {clientY:30}); pointer('pointerup', {clientY:30});
  unbind();
  pointer('pointerdown'); pointer('pointerup');
  assert.equal(canvas.style.cursor, '');
  assert.equal(events.length, 2);
});
