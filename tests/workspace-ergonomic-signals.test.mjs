import test from 'node:test';
import assert from 'node:assert/strict';
import {createWristAlignmentTracker} from '../workspace-ergonomic-signals.mjs';

function handPoints() {
  const p=(x,y,z=0)=>({x,y,z,visibility:.95,presence:.95});
  const lm=[];
  lm[14]=p(.30,.6); lm[16]=p(.45,.60); lm[18]=p(.52,.61); lm[20]=p(.52,.59);
  lm[13]=p(.7,.4); lm[15]=p(.55,.40); lm[17]=p(.55,.52); lm[19]=p(.55,.51);
  return lm;
}
function samples(tracker, lm, side='right', start=0) {
  return [start,start+100,start+200].map(now=>tracker.sample(lm,side,640,480,now));
}
test('projected wrist alignment stabilizes separately for each selected hand',()=>{
  const lm=handPoints(), tracker=createWristAlignmentTracker();
  assert.deepEqual(samples(tracker,lm),[null,null,'aligned']);
  assert.deepEqual(samples(tracker,lm,'left',300),[null,null,'bent']);
  for (const p of lm.filter(Boolean)) p.x=1-p.x;
  assert.deepEqual(samples(tracker,lm,'right',600),[null,null,'aligned']);
});
test('missing digits, short or depth-dominated projections invalidate the wrist immediately',()=>{
  for (const mask of [
    lm=>{lm[20].presence=.2;}, lm=>{lm[14].visibility=.35;}, lm=>{lm[20].x=1.02;},
    lm=>{lm[18].x=lm[20].x=.451;}, lm=>{lm[18].z=lm[20].z=.2;},
    lm=>{lm[14].z=-.5;}, lm=>{delete lm[18].z;}
  ]) {
    const lm=handPoints(), tracker=createWristAlignmentTracker();
    samples(tracker,lm); mask(lm);
    assert.deepEqual(samples(tracker,lm,'right',300),[null,null,null]);
    assert.deepEqual(samples(tracker,handPoints(),'right',600),[null,null,'aligned']);
  }
});
test('repeated timestamps and stale gaps cannot build or revive wrist evidence',()=>{
  const lm=handPoints(), tracker=createWristAlignmentTracker();
  for(let n=0;n<5;n++) assert.equal(tracker.sample(lm,'right',640,480,200),null);
  assert.deepEqual(samples(tracker,lm,'right',1400),[null,null,'aligned']);
  assert.equal(tracker.sample(lm,'right',640,480,5000),null);
});
