import assert from 'node:assert/strict';
import test from 'node:test';
import {cameraObservation, watchFrameTime} from '../workspace-observation.mjs';
import {createCameraMap} from '../workspace-camera-map.mjs';

test('camera packets contain sparse, confident raw pixels and the capture timestamp', () => {
  const pose = Array.from({length:33}, () => ({x:.25,y:.3333333,z:42,visibility:.9,presence:.8}));
  pose[11].presence = .1;
  pose[12].x = -1;
  const input = {landmarks:[pose],worldLandmarks:[pose],engine:'worker',inferenceMs:18.8};
  const source = {seq:7,timestamp:12,timing:'presentation',width:640,height:480,epoch:'home-1',camera:null};
  const packet = cameraObservation(input,source);
  assert.equal(packet.capturedAt,Math.round(performance.timeOrigin+12));
  assert.deepEqual(packet.landmarks[0],[0,.25,.3333,.8]);
  assert.deepEqual(packet.landmarks.map(p=>p[0]),[0,2,5,7,8,13,14,15,16,23,24]);
  assert.equal(packet.sceneEpoch,'home-1');
  assert.equal(packet.engine,'worker');
  assert.equal(packet.inferenceMs,19);
  assert.equal(packet.worldLandmarks,undefined);
  assert.ok(JSON.stringify(packet).length < 4096);
  for (const landmarks of [[],[pose,pose]]) {
    assert.deepEqual(cameraObservation({...input,landmarks},source).landmarks,[]);
  }
});

test('frame clock reports real capture, presentation, then read-time approximation on stale metadata', () => {
  let deliver, cancelled;
  const video = {currentTime:3,requestVideoFrameCallback(cb){deliver=cb;return 5;},cancelVideoFrameCallback(i){cancelled=i;}};
  const clock = watchFrameTime(video);
  deliver(100,{mediaTime:3,captureTime:91});
  assert.equal(clock.read(110).timestamp,91);
  assert.equal(clock.read(110).timing,'capture');
  video.currentTime=3.2;
  deliver(150,{mediaTime:3.2});
  assert.equal(clock.read(160).timestamp,150);
  assert.equal(clock.read(160).timing,'presentation');
  assert.deepEqual(clock.read(600),{timestamp:600,timing:'read'});
  clock.close();
  assert.equal(cancelled,5);
  assert.deepEqual(watchFrameTime({}).read(10),{timestamp:10,timing:'read'});
});

test('room registration is home only, bounded, expires on capture time and clears on place changes', async t => {
  const workers = [];
  class StubWorker {
    constructor(){this.calls=[]; workers.push(this);}
    postMessage(message,transfer){ this.calls.push(message); assert.deepEqual(transfer,[message.bitmap]); }
    terminate(){this.terminated=true;}
  }
  const globals = {Worker:StubWorker,OffscreenCanvas:class {},
    createImageBitmap:async()=>({close(){}})};
  for (const [name,value] of Object.entries(globals)) {
    const original=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>{if(original)Object.defineProperty(globalThis,name,original);else delete globalThis[name];});
  }
  const map=createCameraMap(), away={mode:'away',epoch:'outside'}, home={mode:'home',epoch:'desk'};
  map.tick({},10,away);
  assert.equal(workers.length,0);
  map.tick({},20,home);
  map.tick({},800,home);
  await Promise.resolve();
  assert.equal(workers.length,1);
  assert.equal(workers[0].calls.length,1);
  workers[0].onmessage({data:{camera:{observedAt:20,refId:'room'}}});
  assert.equal(map.current(200,home).ageMs,180);
  assert.equal(map.current(200,home).mappedAt,Math.round(performance.timeOrigin+20));
  assert.equal(map.current(10,home),null);
  assert.equal(map.current(1821,home),null);
  map.setPlace(away);
  assert.ok(workers[0].terminated);
  workers[0].onmessage({data:{camera:{observedAt:800,refId:'old'}}});
  assert.equal(map.current(900,away),null);
  assert.equal(map.current(900,{mode:'home',epoch:'new'}),null);
  assert.equal(workers.length,1);
  map.reset();
});
