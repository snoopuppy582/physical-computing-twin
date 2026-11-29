import test from 'node:test';
import assert from 'node:assert/strict';
import { angleGate, armTrackingState, distanceState, measureArm, measurePose, stableSpan } from '../workspace-vision.mjs';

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

test('mouse wrist follows anatomical hand across a mirrored and non-square frame',()=>{
  const p=person();
  const joint=(x,y)=>({x,y,visibility:.96,presence:.95});
  p[13]=joint(.66,.7); p[15]=joint(.8,.64);
  p[14]=joint(.34,.65); p[16]=joint(.38,.71);
  const left=measureArm(p,'left',2), right=measureArm(p,'right',2);
  assert.ok(Math.abs(left.lateral-.5)<1e-9);
  assert.ok(Math.abs(left.height-.1)<1e-9);
  assert.ok(right.lateral<0 && right.height<0);
  const mirrored=p.map(point=>({...point,x:1-point.x}));
  assert.ok(Math.abs(measureArm(mirrored,'right',2).lateral-right.lateral)<1e-9);
});

test('an invisible or out-of-frame wrist cannot produce a distance reading',()=>{
  const p=person();
  p[16]={x:.21,y:1.04,visibility:1};
  assert.equal(measureArm(p,'right',4/3).lateral,undefined);
  p[16]={x:.21,y:.8,visibility:.99,presence:.25};
  assert.equal(measureArm(p,'right',4/3).lateral,undefined);
  p[16].presence=.95;
  assert.ok(Number.isFinite(measureArm(p,'right',4/3).lateral));
  assert.equal(measureArm(p,'right',4/3).height,null);
});

test('the live overlay includes both raised arms and reports the missing joint on its own side',()=>{
  const p = person();
  p[13] = {x:.7,y:.24,visibility:.56};
  p[14] = {x:.3,y:.24,visibility:.9};
  p[15] = {x:.72,y:.04,visibility:.54};
  p[16] = {x:.28,y:.04,visibility:.86};
  const {points} = measurePose([p], 4/3);
  assert.ok(points.leftWrist.y < points.leftEye.y && points.rightWrist.y < points.rightEye.y);
  assert.equal(armTrackingState(p, 'left'), '추적 중');
  p[16].y = -.04;
  assert.equal(armTrackingState(p, 'right'), '손목이 화면 위로 벗어남');
  p[16].visibility = .12;
  assert.equal(armTrackingState(p, 'right'), '손목 확인 필요');
  assert.equal(armTrackingState(p, 'left'), '추적 중');
  assert.equal(measurePose([p], 4/3).points.rightWrist, undefined);
  assert.equal(measureArm(p, 'left', 4/3).lateral, undefined);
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

test('slow renderers can calibrate with three recent stable frames but not across pauses',()=>{
  const samples=[100,1600,3350].map(time=>({time,span:.15}));
  assert.equal(stableSpan(samples),.15);
  assert.equal(stableSpan(samples.slice(1)),null);
  samples[1].span=.18;
  assert.equal(stableSpan(samples),null);
  samples[1].span=.15;
  samples[2].time=4900;
  assert.equal(stableSpan(samples),null);
});
