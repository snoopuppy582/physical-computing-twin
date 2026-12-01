import test from 'node:test';
import assert from 'node:assert/strict';
import {createMultiViewFusion,createFusionRunner} from '../workspace-multiview.mjs';

// The virtual fixture supplies known camera geometry, never the landmarks'
// depths to the reconstruction under test. All inputs are image measurements.
const now=100000, W=960, H=540;
const target=[0,1,0], wrist=[.13,.91,.07];
const dot=(a,b)=>a.reduce((n,x,i)=>n+x*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=v=>v.map(x=>x/Math.hypot(...v));
const delta=(a,b)=>a.map((x,i)=>x-b[i]);
function lookAt(center) {
  const forward=unit(delta(target,center));
  const right=unit(cross(forward,[0,1,0]));
  const down=cross(forward,right);
  const rows=[right.map((x,i)=>.85*x+.5*forward[i]),down.map((x,i)=>1.51*x+.5*forward[i]),forward];
  return {center,projection:rows.flatMap(r=>[...r,-dot(r,center)])};
}
function pixel(camera,point) {
  const h=[...point,1],p=camera.projection;
  const q=[0,1,2].map(i=>dot(h,p.slice(i*4,i*4+4)));
  return [q[0]/q[2],q[1]/q[2]];
}
const front=lookAt([0,1.2,2]), side=lookAt([1.6,1.4,.3]), oblique=lookAt([-.8,1.05,1.2]);
const saw=(camera,id=15,xyz=wrist)=>[id,...pixel(camera,xyz),.95];

function put(core,slot,camera,landmarks,{time=now,uncertaintyMs=4,w=W,h=H}={}) {
  core.update(slot,{width:w,height:h,landmarks,engine:'worker',inferenceMs:14},
    {captureAt:time,uncertaintyMs,camera});
}
function triangulatedAt(result,expected) {
  assert.equal(result.joints.length,1);
  const joint=result.joints[0];
  assert.equal(joint.i,15);
  assert.ok(Math.hypot(...delta([joint.x,joint.y,joint.z],expected))<1e-7);
  assert.ok(joint.reprojection<1e-7);
  return joint;
}
function home() {const core=createMultiViewFusion();core.setMode('home');return core;}

test('three calibrated cameras reconstruct a wrist in the original scan frame',()=>{
  const core=home();
  for(const [slot,camera] of [['front',front],['side',side],['oblique',oblique]]) put(core,slot,camera,[saw(camera)]);
  const result=core.snapshot(now);
  assert.equal(result.localized,3);
  assert.equal(result.paired,1);
  assert.equal(triangulatedAt(result,wrist).views,3);
});

test('unregistered viewpoints add coverage without generating room coordinates',()=>{
  const core=home();
  put(core,'front',null,[saw(front,11),saw(front,15)]);
  put(core,'side',null,[saw(side,11),saw(side,16)]);
  const result=core.snapshot(now);
  assert.equal(result.coverage,3);
  assert.equal(result.complementary,1);
  assert.equal(result.paired,1);
  assert.equal(result.localized,0);
  assert.deepEqual(result.joints,[]);
  assert.equal(result.sourceStats.front.engine,'worker');
});

test('away mode discards maps even if clients submit previous home registration',()=>{
  const core=home();
  put(core,'front',front,[saw(front)]);
  put(core,'side',side,[saw(side)]);
  core.setMode('away');
  assert.equal(core.snapshot(now).observed,0);
  put(core,'front',front,[saw(front)]);
  put(core,'side',side,[saw(side)]);
  const r=core.snapshot(now);
  assert.equal(r.paired,1);
  assert.equal(r.localized,0);
  assert.deepEqual(r.joints,[]);
});

test('third image with inconsistent pixels is excluded from the fitted location',()=>{
  const core=home();
  put(core,'front',front,[saw(front)]);
  put(core,'side',side,[saw(side)]);
  put(core,'oblique',oblique,[[15,.86,.15,.9]]);
  assert.equal(triangulatedAt(core.snapshot(now),wrist).views,2);
});

test('low parallax and inconsistent epipolar observations cannot yield depth',()=>{
  const core=home();
  const adjacent=lookAt([.007,1.2,2]);
  put(core,'front',front,[saw(front)]);
  put(core,'side',adjacent,[saw(adjacent)]);
  assert.deepEqual(core.snapshot(now).joints,[]);
  put(core,'side',side,[[15,.5,.04,.9]],{time:now+1});
  assert.deepEqual(core.snapshot(now+1).joints,[]);
});

test('behind-camera points are rejected even with perfectly matching pixels',()=>{
  const core=home();
  const one={center:[-.2,0,0],projection:[1,0,.5,.2,0,1,.5,0,0,0,1,0]};
  const two={center:[.2,0,0],projection:[1,0,.5,-.2,0,1,.5,0,0,0,1,0]};
  for (const [slot,cam] of [['front',one],['side',two]]) put(core,slot,cam,[saw(cam,15,[0,0,-2])]);
  assert.equal(core.snapshot(now).paired,1);
  assert.equal(core.snapshot(now).joints.length,0);
});

test('clock uncertainty or different capture times prevents cross-view fusion',()=>{
  for (const [stamp,uncertaintyMs] of [[now-145,2],[now-50,55],[now,null]]) {
    const core=home();
    put(core,'front',front,[saw(front)]);
    put(core,'side',side,[saw(side)],{time:stamp,uncertaintyMs});
    const r=core.snapshot(now);
    assert.equal(r.observed,2);
    assert.equal(r.paired,0);
    assert.deepEqual(r.joints,[]);
  }
});

test('buffer matches frames by capture time despite different inference latencies',()=>{
  const core=home();
  put(core,'front',front,[saw(front)],{time:now-133});
  put(core,'front',front,[saw(front,15,[.31,1.05,.12])],{time:now});
  put(core,'side',side,[saw(side)],{time:now-130});
  triangulatedAt(core.snapshot(now),wrist);
  // A camera that reports loss of the wrist must invalidate the old pair.
  put(core,'front',front,[saw(front,13)],{time:now+2});
  assert.deepEqual(core.snapshot(now+2).joints,[]);
});

test('camera withdrawal, registration expiry, aspect change and data expiry clear output',()=>{
  const core=home();
  put(core,'front',{...front,validUntil:now+40},[saw(front)]);
  put(core,'side',side,[saw(side)]);
  triangulatedAt(core.snapshot(now),wrist);
  assert.equal(core.snapshot(now+42).joints.length,0);
  put(core,'front',{...front,aspect:1.0},[saw(front)],{time:now+43});
  assert.equal(core.snapshot(now+43).localized,1);
  core.update('front',null);
  assert.deepEqual(core.snapshot(now+100).slots,['side']);
  assert.equal(core.snapshot(now+1600).observed,0);
});

test('invalid indices, low confidence, malformed map or nonfinite input cannot become evidence',()=>{
  const core=home();
  put(core,'front',{...front,center:[0,0,0]},[[15,NaN,.5,.9],[94,.5,.5,1],[11,.5,.5,.2],saw(front,12)]);
  put(core,'side',side,[saw(side,12)]);
  const r=core.snapshot(now);
  assert.equal(r.localized,1);
  assert.equal(r.coverage,1);
  assert.equal(r.joints.length,0);
});

test('right wrist carries only contributors to that joint',()=>{
  const core=home();
  put(core,'front',front,[saw(front,11)]);
  put(core,'side',side,[saw(side,16)]);
  put(core,'oblique',oblique,[saw(oblique,16)]);
  assert.deepEqual(core.snapshot(now).joints.find(j=>j.i===16).sources.sort(),['oblique','side']);
});

test('three-camera history maximizes oldest time, minimizes span, then prefers newest tied frames',()=>{
  const core=home();
  function capture(slot,camera,offsets) {
    for (const offset of offsets)
      put(core,slot,camera,[saw(camera,16)],{time:now+offset,uncertaintyMs:0});
  }
  capture('front',front,[-10,0]);
  capture('side',side,[10,30,50,80]);
  capture('oblique',oblique,[70]);
  assert.deepEqual(core.snapshot(now+80).renderedSources,
    {front:now,side:now+50,oblique:now+70});
});

test('repeated snapshots expire a cached ray and keep the remaining wrist contributors',()=>{
  const core=home();
  put(core,'front',{...front,validUntil:now+5},[saw(front,16)]);
  put(core,'side',side,[saw(side,16)]);
  put(core,'oblique',oblique,[saw(oblique,16)]);
  assert.deepEqual(core.snapshot(now+5).joints[0].sources,['front','side','oblique']);
  const next=core.snapshot(now+6);
  assert.deepEqual(next.joints[0].sources,['side','oblique']);
  assert.deepEqual(next.renderedSources,{side:now,oblique:now});
  assert.equal(core.snapshot(now+551).paired,0);
});

function timedRunner(t) {
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now});
  const messages=[];
  const runner=createFusionRunner(value=>messages.push(value));
  runner.handle({op:'mode',mode:'home',epoch:1});
  messages.length=0;
  t.after(()=>runner.close());
  function frame(slot,time=Date.now(),valid=true) {
    const camera={front,side,oblique}[slot];
    runner.handle({op:'frame',slot,epoch:1,
      frame:{width:valid?W:0,height:H,landmarks:[saw(camera,16)]},
      timing:{captureAt:time,uncertaintyMs:4,camera}});
  }
  return {runner,messages,frame};
}

test('runner immediately emits a complete new batch once and retains the 8 ms fallback',t=>{
  const {frame,messages}=timedRunner(t);
  frame('front'); frame('front'); frame('side');
  frame('front',now+1,false);
  t.mock.timers.tick(3);
  assert.equal(messages.length,0);
  frame('oblique');
  assert.equal(messages.length,1);
  assert.equal(messages[0].joints[0].views,3);
  t.mock.timers.tick(10);
  assert.equal(messages.length,1);
  frame('front'); frame('side'); frame('oblique',now+3);
  t.mock.timers.tick(7);
  assert.equal(messages.length,1);
  t.mock.timers.tick(1);
  assert.equal(messages.length,2);
  assert.equal(messages[1].sourceStats.oblique.capturedAt,now+3);
});

test('runner rejects malformed batch members, resets on withdrawal and mode change, and expires silent peers',t=>{
  const {runner,frame,messages}=timedRunner(t);
  frame('front'); frame('side'); frame('oblique',now,false);
  assert.equal(messages.length,0);
  t.mock.timers.tick(8);
  assert.deepEqual(messages.at(-1).slots,['front','side']);
  frame('front'); frame('side');
  runner.handle({op:'frame',frame:null,slot:'side',epoch:2});
  assert.deepEqual(messages.at(-1).slots,['front']);
  frame('oblique');
  assert.equal(messages.length,2);
  runner.handle({op:'mode',mode:'away',epoch:3});
  assert.equal(messages.at(-1).observed,0);
  t.mock.timers.tick(10);
  assert.equal(messages.length,3);
  frame('front'); frame('side'); frame('oblique');
  assert.equal(messages.at(-1).observed,3);
  t.mock.timers.tick(1600);
  assert.equal(messages.at(-1).observed,0);
  frame('front');
  runner.close();
  const closedCount=messages.length;
  t.mock.timers.tick(1700);
  assert.equal(messages.length,closedCount);
});
