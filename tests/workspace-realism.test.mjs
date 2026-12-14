import test from 'node:test';
import assert from 'node:assert/strict';
import {Matrix4, Vector3} from '../vendor/three/three.module.js';
import {createDeskDevice} from '../workspace-desk-device.mjs';
import {cleanScan,createInfill} from '../workspace-scan-infill.mjs';

test('the registered screen is removed even if the real lid closes during decoding', () => {
  const device = createDeskDevice();
  const edge = device.hinge.localToWorld(new Vector3(.15,.21,0));
  const points = [edge,device.fan.position,new Vector3(-.2,.79,.3),
    new Vector3(-.4,.68,.38),new Vector3(-.21,.43,-.11),new Vector3(.12,.082,.23)];
  const weights = points.map(()=>1);
  const mesh = {
    userData:{},
    forEachSplat(cb) {points.forEach((p,i)=>cb(i,p,new Vector3(.003,.002,.001),null,1,null));},
    packedSplats:{setSplat(i,p,axes,q,alpha) { weights[i]=alpha; }}
  };
  device.setScreenAngle(device.closedAngleDeg);
  cleanScan(mesh,new Matrix4(),device);
  assert.deepEqual(weights,[0,0,1,1,0,0]);
  assert.equal(mesh.packedSplats.needsUpdate,true);
  device.dispose();
});

test('the lid sensor follows the hinge while the relay stays in the open chassis', () => {
  const device = createDeskDevice();
  const find = name=>device.root.getObjectByName(name);
  const sensor=find('lid-imu-mount'), inside=find('v10-open-chassis');
  assert.equal(sensor.parent,device.hinge);
  const tip=()=>sensor.localToWorld(new Vector3(.12,.205,-.004));
  const start=tip();
  device.setScreenAngle(device.closedAngleDeg);
  assert.ok(start.distanceTo(tip())>.22);
  device.setView('fan');
  assert.equal(inside.visible,true);
  assert.equal(find('v10-cover').visible,false);
  const fixed=inside.getWorldQuaternion(device.rotor.quaternion.clone());
  const digits=find('v10-setting');
  assert.equal(digits.userData.setting,'----');
  device.setFanDuty(60,2100);
  assert.equal(digits.userData.setting,'2100');
  device.setFanDuty(70);
  assert.equal(digits.userData.setting,'----');
  device.advance(.1);
  assert.ok(inside.getWorldQuaternion(fixed.clone()).equals(fixed));
  device.setView('laptop');
  assert.equal(inside.visible,false);
  assert.equal(find('v10-cover').visible,true);
  const shadow=find('pad-contact');
  let releases=0;
  shadow.material.map.addEventListener('dispose',()=>releases++);
  device.dispose();
  device.dispose();
  assert.equal(releases,1);
});

test('desk backing survives view switches and the chair moves independently', () => {
  const parts=createInfill();
  const top=parts.fixed.getObjectByName('continuous-desktop');
  const shadow=parts.chair.getObjectByName('seat-shadow');
  const origin=top.getWorldPosition(new Vector3());
  assert.equal(parts.fixed.getObjectByName('floor-infill'),undefined);
  for (const closeup of [false,true,false]) {
    parts.update(closeup);
    assert.equal(top.visible,true);
  }
  parts.chair.position.z=-.2;
  assert.equal(shadow.getWorldPosition(new Vector3()).z,-.22);
  assert.ok(origin.equals(top.getWorldPosition(new Vector3())));
  parts.dispose();
});

test('broad, translucent wall and floor splats survive the local cleanup unchanged', () => {
  const device=createDeskDevice();
  const points=[[-.86,.9,.77],[.45,1.25,.28],[0,0,.06],[-.38,-.02,.24],[.27,.008,-.32]];
  const mesh={userData:{},forEachSplat(cb) {
    points.forEach((p,i)=>cb(i,new Vector3(...p),new Vector3(.096,.058,.02),null,.11,null));
  },packedSplats:{setSplat(){assert.fail('modified survey surface');}}};
  cleanScan(mesh,new Matrix4(),device);
  device.dispose();
});
