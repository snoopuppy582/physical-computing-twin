import test from 'node:test';
import assert from 'node:assert/strict';
import {createSidePostureTracker, createTorsoPostureTracker} from '../workspace-side-math.mjs';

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

function seated(mirror = false) {
  const lm = profile({mirror});
  lm[23] = {...lm[11], y:.72};
  lm[24] = {...lm[12], y:.72};
  return lm;
}

for (const mirror of [false, true]) {
  test('torso compares a matched shoulder–hip line independently of head movement, mirror='+mirror,()=>{
    const lm = seated(mirror), tracker = createTorsoPostureTracker();
    assert.equal(repeat(tracker,lm,0,10).posture,'baseline');
    for (const index of [0,2,5,7,8]) lm[index].x += mirror ? -.04 : .04;
    assert.equal(repeat(tracker,lm,1000,4).posture,'baseline');
    // Move the hip back while keeping shoulders/head fixed.
    for (const index of [23,24]) lm[index].x += mirror ? .06 : -.06;
    assert.equal(repeat(tracker,lm,1400,4).posture,'forward');
    for (const index of [23,24]) lm[index].x += mirror ? -.12 : .12;
    assert.equal(repeat(tracker,lm,1800,4).posture,'back');
  });
}
test('a single visible side reacquires its own reference; cross-body pairs supply no trunk reading',()=>{
  const lm = seated(), tracker = createTorsoPostureTracker();
  assert.equal(repeat(tracker,lm,0,10).quality,'tracking');
  for (const i of [5,8,12,24]) lm[i].visibility=.12;
  assert.equal(repeat(tracker,lm,1000,1).quality,'acquiring');
  assert.equal(repeat(tracker,lm,1100,10).quality,'tracking');
  lm[23].presence=.1; lm[24].visibility=.95;
  assert.deepEqual(repeat(tracker,lm,2100,1),{quality:'no-pose',posture:null});
  assert.equal(repeat(createSidePostureTracker(),lm,2100,10).quality,'tracking');
});

test('a turned head over frontal shoulders and frontal eyes over side-on shoulders cannot calibrate',()=>{
  const frontBody = seated(), frontHead = seated();
  frontBody[11] = {...frontBody[11],x:.635,z:-.01};
  frontBody[12] = {...frontBody[12],x:.365,z:.01};
  frontHead[2].x=.515; frontHead[5].x=.585; frontHead[0].x=.55;
  frontHead[7].x=.484; frontHead[8].visibility=.1;
  for (const lm of [frontBody,frontHead]) {
    assert.equal(repeat(createSidePostureTracker(),lm,0,10).quality,'no-pose');
    assert.equal(repeat(createTorsoPostureTracker(),lm,0,10).quality,'no-pose');
  }
});

test('torso loses its baseline after long occlusion and on multiple people',()=>{
  const lm=seated(), tracker=createTorsoPostureTracker();
  assert.equal(repeat(tracker,lm,0,10).quality,'tracking');
  assert.equal(tracker.sample([],640,480,2800).quality,'no-pose');
  assert.equal(repeat(tracker,lm,2900,1).quality,'acquiring');
  repeat(tracker,lm,3000,10);
  assert.equal(tracker.sample([lm,lm],640,480,4100).quality,'no-pose');
  assert.equal(repeat(tracker,lm,4200,1).quality,'acquiring');
});
