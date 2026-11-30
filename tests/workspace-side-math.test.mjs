import test from 'node:test';
import assert from 'node:assert/strict';
import {createSidePostureTracker} from '../workspace-side-math.mjs';

function profile({shift=0, mirror=false, zoom=1, pan=0}={}) {
  const landmarks=[];
  const point=(x,y,z=0) => ({x:(mirror ? 1 : 0) + (mirror ? -1 : 1)*(x*zoom+pan), y:y*zoom, z, visibility:.97});
  landmarks[0]=point(.61+shift,.26);
  landmarks[2]=point(.60+shift,.25);
  landmarks[5]=point(.60+shift,.25);
  landmarks[7]=point(.555+shift,.265);
  landmarks[8]=point(.558+shift,.265);
  landmarks[11]=point(.56,.40,-.10);
  landmarks[12]=point(.562,.40,.10);
  return landmarks;
}
function repeat(tracker, face, start, n, {width=640,height=480}={}) {
  let result;
  for (let i=0;i<n;i++) result=tracker.sample([face],width,height,start+i*100);
  return result;
}
for (const mirror of [false,true]) {
  test('no hands-on setup, forward and back classifications for mirror='+mirror,()=>{
    const tracker=createSidePostureTracker();
    const initial=profile({mirror});
    assert.deepEqual(tracker.sample([initial],640,480,0),{quality:'acquiring',posture:null});
    assert.deepEqual(repeat(tracker,initial,100,10),{quality:'tracking',posture:'baseline'});
    assert.equal(repeat(tracker,profile({mirror,shift:.04}),1100,4).posture,'forward');
    assert.equal(repeat(tracker,profile({mirror,shift:-.04}),1500,4).posture,'back');
    assert.equal(repeat(tracker,initial,1900,4).posture,'baseline');
  });
}
test('moving the whole image and uniform crop scaling preserve a neutral posture',()=>{
  const tracker=createSidePostureTracker();
  repeat(tracker,profile(),0,10);
  assert.equal(repeat(tracker,profile({zoom:.87,pan:.08}),1000,5).posture,'baseline');
  assert.equal(repeat(tracker,profile({shift:.005}),1500,5).posture,'baseline');
});
test('profile must be visible and unambiguous even when one ear becomes occluded',()=>{
  const tracker=createSidePostureTracker();
  const face=profile();
  face[8].visibility=.15;
  assert.equal(repeat(tracker,face,0,10).quality,'tracking');
  face[11].visibility=.25;
  assert.equal(repeat(tracker,face,1000,1).quality,'no-pose');
  const front=profile();
  front[8].x=.66;
  assert.equal(tracker.sample([front],640,480,1100).quality,'no-pose');
  front[8].visibility=0;
  front[5].x=.66;
  front[12].z=front[11].z;
  assert.equal(tracker.sample([front],640,480,1200).quality,'no-pose');
  assert.equal(tracker.sample([profile(),profile()],640,480,1300).quality,'no-pose');
  assert.equal(tracker.sample([profile()],0,480,1400).quality,'no-pose');
});
test('temporary occlusion hides the label and prolonged loss reacquires the reference',()=>{
  const tracker=createSidePostureTracker();
  const face=profile();
  repeat(tracker,face,0,10);
  assert.deepEqual(tracker.sample([],640,480,1000),{quality:'no-pose',posture:null});
  assert.equal(tracker.sample([face],640,480,1100).quality,'tracking');
  assert.equal(tracker.sample([],640,480,3100).quality,'no-pose');
  assert.equal(tracker.sample([face],640,480,3200).quality,'acquiring');
  repeat(tracker,face,3300,10);
  assert.equal(tracker.sample([profile({mirror:true})],640,480,4300).quality,'acquiring');
  tracker.reset();
  assert.equal(tracker.sample([face],640,480,4400).quality,'acquiring');
});
test('a changing starting pose has to settle before supplying a baseline',()=>{
  const tracker=createSidePostureTracker();
  for(let i=0;i<20;i++){
    assert.equal(tracker.sample([profile({shift:i%2 ? .05 : 0})],640,480,i*100).quality,'acquiring');
  }
  assert.equal(repeat(tracker,profile(),2000,10).quality,'tracking');
});
