import test from 'node:test';
import assert from 'node:assert/strict';
import { angleGate, distanceState, measurePose, stableSpan } from '../workspace-vision.mjs';

function person() {
  const p = (x,y) => ({x,y,visibility:1});
  const landmarks=[];
  landmarks[0]=p(.5,.35); landmarks[2]=p(.55,.3); landmarks[5]=p(.45,.3);
  landmarks[11]=p(.65,.6); landmarks[12]=p(.35,.6);
  return landmarks;
}

test('only one frontal face supplies a distance comparison',()=>{
  const p=person();
  assert.equal(measurePose([],4/3).span,undefined);
  assert.equal(measurePose([p,p],4/3).span,undefined);
  assert.ok(Math.abs(measurePose([p],4/3).span-.1)<1e-9);
  p[0].x=.59;
  assert.equal(measurePose([p],4/3).span,undefined);
  p[0].x=.5; p[5].visibility=.35;
  assert.equal(measurePose([p],4/3).span,undefined);
});

test('angle gate accepts an explicit fixed screen or a matched live IMU',()=>{
  assert.ok(angleGate(null,false).reason);
  assert.equal(angleGate(null,true).mode,'fixed');
  assert.ok(angleGate({connected:true,targetSaved:true,matched:false},true).reason);
  assert.equal(angleGate({connected:true,targetSaved:true,matched:true,angleDeg:9},false).angle,9);
});

test('capture needs a stable span and sustained enlargement before prompting',()=>{
  const samples=[0,200,450,650,950].map(time=>({time,span:.15}));
  assert.equal(stableSpan(samples),.15);
  assert.equal(stableSpan(samples.slice(1)),null);
  samples[2].span=.18;
  assert.equal(stableSpan(samples),null);
  const start=distanceState(1.3,100);
  assert.equal(start.near,false);
  const prompted=distanceState(1.25,2600,start);
  assert.equal(prompted.near,true);
  assert.equal(distanceState(1,2800,prompted).near,false);
});
