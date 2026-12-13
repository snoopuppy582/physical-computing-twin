import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three/three.module.js';
import {createV10} from '../workspace-v10.mjs';

function fixture() {
  const fan = new THREE.Group(), rotor = new THREE.Group(), hinge = new THREE.Group();
  fan.add(rotor);
  const device = createV10({fan,rotor,hinge,lidWidth:.33,lidHeight:.219});
  return {fan,rotor,hinge,device};
}

test('the pad fits the registered desk in metres and only the impeller spins', () => {
  const {fan,rotor,hinge,device} = fixture();
  assert.equal(hinge.children.length,0);
  assert.equal(device.setTemperatures({cpu:60,gpu:50,threshold:75}), false);
  const shell = fan.getObjectByName('v10-shell');
  const blades = fan.getObjectByName('v10-impeller');
  assert.equal(shell.parent,fan);
  assert.equal(blades.parent,rotor);
  assert.equal(fan.children.length,2);
  const bounds = new THREE.Box3().setFromObject(fan);
  assert.ok(bounds.min.x >= -.18 && bounds.max.x <= .18);
  assert.ok(bounds.min.y >= -.047 && bounds.max.y <= .015);
  assert.ok(bounds.min.z >= -.130 && bounds.max.z <= .137);
  const initial = shell.matrixWorld.clone();
  rotor.rotation.y = 1;
  fan.updateMatrixWorld();
  assert.ok(initial.equals(shell.matrixWorld));
  assert.ok(!initial.equals(blades.matrixWorld));
  device.dispose();
  assert.deepEqual(fan.children,[rotor]);
  assert.equal(rotor.children.length,0);
});

test('hinged readout redraws only on visible changes and ignores bogus temperatures', t => {
  const labels = [], backgrounds = [];
  const ctx = {
    createLinearGradient() { return {addColorStop(i,color) { if (!i) backgrounds.push(color); }}; },
    fillRect() {}, fillText(label) { labels.push(label); }
  };
  const previous = globalThis.document;
  globalThis.document = {createElement:()=>({getContext:()=>ctx})};
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  const {hinge,device} = fixture();
  const screen = hinge.getObjectByName('v10-thermal-display');
  assert.equal(screen.parent,hinge);
  assert.equal(screen.position.z,.0042);
  const texture = screen.material.map;
  const waiting = backgrounds.at(-1);
  assert.ok(labels.includes('—'));
  assert.equal(device.setTemperatures({cpu:62,gpu:53,threshold:75,fanPct:35}),true);
  const before = texture.version, normal = backgrounds.at(-1);
  assert.notEqual(normal,waiting);
  assert.ok(labels.includes('62') && labels.includes('53°C') && labels.includes('75°C'));
  assert.equal(device.setTemperatures({cpu:62.1,gpu:53,threshold:75,fanPct:100}),false);
  assert.equal(texture.version,before);
  assert.ok(device.setTemperatures({cpu:null,gpu:75,threshold:75}));
  const hot = backgrounds.at(-1);
  assert.notEqual(hot,normal);
  assert.notEqual(hot,waiting);
  assert.ok(device.setTemperatures({cpu:82,gpu:null,threshold:75}));
  assert.equal(backgrounds.at(-1),hot);
  assert.ok(device.setTemperatures({cpu:NaN,gpu:141,threshold:75}));
  assert.equal(backgrounds.at(-1),waiting);
  assert.ok(!labels.some(label=>/RPM|NaN|141|undefined/.test(label)));
  let releases = 0;
  texture.addEventListener('dispose',()=>releases++);
  device.dispose();
  device.dispose();
  assert.equal(releases,1);
  assert.equal(hinge.children.length,0);
  assert.equal(device.setTemperatures({cpu:82}),false);
});
