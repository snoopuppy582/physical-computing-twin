import test from 'node:test';
import assert from 'node:assert/strict';
import {rightArmStatus,packetArmStatus,drawBody} from '../workspace-pose-overlay.mjs';

test('anatomical elbow can be lost independently of the visible wrist',()=>{
  const p=[];p[13]={x:.7,y:.3,visibility:.99};p[14]={x:1.1,y:.2,visibility:.99};p[16]={x:.2,y:.1,visibility:.9};
  assert.deepEqual(rightArmStatus(p),['놓침','포착']);
  assert.deepEqual(packetArmStatus([[13,.7,.3,.99],[16,.2,.1,.9]]),rightArmStatus(p));
  p[14].x=.4;p[14].presence=.4;
  assert.deepEqual(rightArmStatus(p),['약함','포착']);
});
test('mirror changes projection, not the identity or shape of the wrist marker',()=>{
  const p=[];p[16]={x:.2,y:.25,visibility:.95};
  for(const mirror of [false,true]){
    const squares=[];
    const ctx=new Proxy({rect:(x,y,w,h)=>squares.push([x+w/2,y+h/2])},{get:(o,k)=>o[k]??(()=>{})});
    drawBody(ctx,640,480,p,mirror);
    assert.deepEqual(squares,[[mirror?512:128,120]]);
  }
});
