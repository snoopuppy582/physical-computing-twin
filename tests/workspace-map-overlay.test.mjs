import test from 'node:test';
import assert from 'node:assert/strict';
import {Matrix4} from '../vendor/three/three.module.js';
import {createMapOverlay} from '../workspace-map-overlay.mjs';
import {mapPoints, coherentPoints, mapDrivesBody} from '../workspace-map-pose.mjs';
import {armDirections} from '../workspace-arm-retarget.mjs';

test('registered joints retain scan coordinates and lost endpoints clear on the next frame', () => {
  const overlay = createMapOverlay();
  const [lines,dots] = overlay.root.children;
  const shoulder = {i:11,x:.25,y:1.1,z:-.25,views:2};
  const elbow = {i:13,x:.5,y:.9,z:-.5,views:3};
  assert.equal(overlay.setJoints(mapPoints([shoulder,elbow,{...shoulder,i:12,views:1}])),2);
  const matrix = new Matrix4();
  dots.getMatrixAt(0,matrix);
  assert.equal(matrix.elements[12],shoulder.x);
  assert.equal(matrix.elements[14],shoulder.z);
  assert.ok(Math.abs(matrix.elements[13]-shoulder.y)<1e-6);
  assert.equal(lines.geometry.drawRange.count,2);
  assert.equal(overlay.setJoints(mapPoints([elbow])),1);
  assert.equal(lines.geometry.drawRange.count,0);
  assert.equal(overlay.setJoints(),0);
  assert.equal(overlay.root.visible,false);
  overlay.dispose();
});

test('registered arm directions control the mesh even without a front frame and fall back segment by segment', () => {
  const landmarks = [];
  for (const [i,y] of [[11,.4],[13,.55],[15,.7]]) landmarks[i] = {x:.6,y,visibility:1};
  const front = {landmarks,aspect:1};
  const sample = (i,y,z) => ({i,x:.26,y,z,views:2});
  const arm = (frame,joints) => armDirections(frame,0,.29,.26,.35,mapPoints(joints));
  const shoulder = sample(11,1.2,.15), elbow = sample(13,1.5,.15), wrist = sample(15,1.5,.4);
  const spatial = arm(null,[shoulder,elbow,wrist]);
  assert.ok(spatial.upper.y > .99);
  assert.ok(spatial.forearm.z > .99);
  const mixed = arm(front,[shoulder,elbow]);
  assert.ok(mixed.upper.y > .99);
  assert.ok(mixed.forearm.y < -.99);
  assert.ok(arm(front,[]).upper.y < -.99);
  assert.equal(arm(null,[]).upper,null);
  assert.equal(mapDrivesBody(mapPoints([shoulder,elbow])),true);
  assert.equal(mapDrivesBody(mapPoints([wrist])),false);
  assert.deepEqual(coherentPoints(mapPoints([shoulder,elbow]),[11,12],i => 'front'+i),['front11','front12']);
});
