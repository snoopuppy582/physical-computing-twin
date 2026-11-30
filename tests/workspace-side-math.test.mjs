import test from 'node:test';
import assert from 'node:assert/strict';
import {selectSideEye, referenceCmPerPixel, sideDistanceCm} from '../workspace-side-math.mjs';

const point = (x,y,z=0,visibility=1) => ({x,y,z,visibility});
const near = (actual, expected) => assert.ok(Math.abs(actual-expected)<1e-7, `${actual} != ${expected}`);

test('a single visible profile eye suffices and doubtful faces clear the reading', () => {
  const face=[];
  face[2]=point(.64,.15,-.12,.92);
  face[5]=point(.6,.16,-.03,.8);
  face[0]=point(.67,.2);
  assert.deepEqual(selectSideEye([face]), {x:.64,y:.15});
  face[2].presence=.2;
  assert.deepEqual(selectSideEye([face]), {x:.6,y:.16});
  face[5].x=1.02;
  assert.equal(selectSideEye([face]), null);
  face[5].x=.6;
  face[0].visibility=.1;
  assert.equal(selectSideEye([face]), null);
  face[8]=point(.55,.18);
  assert.deepEqual(selectSideEye([face]), {x:.6,y:.16});
  assert.equal(selectSideEye([face,face]), null);
  assert.equal(selectSideEye([]), null);
});

test('similarly visible eyes use relative depth rather than averaging a hidden facial half', () => {
  const face=[];
  face[0]=point(.7,.2);
  face[2]=point(.64,.15,0,.95);
  face[5]=point(.6,.16,-.12,.92);
  assert.deepEqual(selectSideEye([face]), {x:.6,y:.16});
  face[5].visibility=.62;
  assert.deepEqual(selectSideEye([face]), {x:.64,y:.15});
});

test('physically equal ruler and eye spans agree in landscape and portrait', () => {
  for (const [w,h] of [[1280,720],[720,1280]]) {
    const at = (x,y) => ({x:x/w,y:y/h});
    const ratio = referenceCmPerPixel([at(100,100),at(220,260)],w,h,20);
    near(ratio,.1);
    near(sideDistanceCm(at(100,100),at(460,580),ratio,w,h),60);
  }
});

test('uncalibrated, short, outside-frame or unusable geometry yields no metric', () => {
  const a=point(.2,.2), b=point(.201,.202);
  for (const len of [NaN,0,4,101,'10']) assert.equal(referenceCmPerPixel([a,point(.6,.2)],640,480,len),null);
  assert.equal(referenceCmPerPixel([a,b],640,480,10),null);
  assert.equal(referenceCmPerPixel([],640,480,10),null);
  assert.equal(referenceCmPerPixel([a,point(1.01,.2)],640,480,10),null);
  assert.equal(sideDistanceCm(a,point(.6,.2),NaN,640,480),null);
  assert.equal(sideDistanceCm(a,point(.6,.2),1,0,480),null);
  assert.equal(sideDistanceCm(a,null,.5,640,480),null);
  assert.equal(sideDistanceCm(a,point(.8,.7),10,640,480),null);
});
