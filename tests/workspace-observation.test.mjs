import assert from 'node:assert/strict';
import test from 'node:test';
import {cameraObservation, watchFrameTime} from '../workspace-observation.mjs';
import {createCameraMap} from '../workspace-camera-map.mjs';
import {cameraInvitationURL, sidePostureReading} from '../workspace-side-host.mjs';

test('phone invitations use HTTPS Pages from local hosts and preserve custom deployments', () => {
  const pages = 'https://snoopuppy582.github.io/physical-computing-twin/';
  for (const base of ['http://127.0.0.1:47831/', 'http://localhost:8000/', 'http://[::1]:8080/', pages, 'https://school.test/class/']) {
    for (const slot of ['side','oblique']) {
      const href = base + 'cooler.html?place=home&view=workspace' + (slot === 'side' ? '&desktop=1' : '');
      const url = new URL(cameraInvitationURL(href, 'qa-room', slot, 'a'.repeat(64), 'away'));
      const expected = new URL('twin-control.html', base.startsWith('http:') ? pages : base);
      assert.equal(url.origin + url.pathname, expected.href);
      assert.deepEqual(Object.fromEntries(url.searchParams), {view:'camera',place:'away'});
      assert.deepEqual(Object.fromEntries(new URLSearchParams(url.hash.slice(1))), {room:'qa-room',pair:'a'.repeat(64),slot});
    }
  }
});

test('side readings carry their place and capture date, with independent neck and torso coverage', () => {
  const now = 10200, place = {mode:'away',epoch:'away-2'};
  const packet = {quality:'no-pose',posture:null,torsoQuality:'tracking',torsoPosture:'forward',
    sceneEpoch:place.epoch,ageMs:80};
  const timing = {captureAt:10040,uncertaintyMs:10};
  assert.deepEqual(sidePostureReading(packet,place,timing,now), {
    quality:'no-pose',posture:null,torsoQuality:'tracking',torsoPosture:'forward',
    mode:'away',sceneEpoch:'away-2',at:10030
  });
  const hiddenTorso = {...packet,quality:'tracking',posture:'back',torsoPosture:'invalid',ageMs:640};
  assert.deepEqual(sidePostureReading(hiddenTorso,place,timing,now), {
    quality:'tracking',posture:'back',torsoQuality:'no-pose',torsoPosture:null,
    mode:'away',sceneEpoch:'away-2',at:9560
  });
  // An old panel session can use the same place label as the current session.
  assert.equal(sidePostureReading({...packet,sceneEpoch:'away-1'},place,timing,now),null);
  assert.equal(sidePostureReading(packet,place,null,now),null);
  assert.equal(sidePostureReading(packet,place,{captureAt:6700,uncertaintyMs:1},now),null);
  assert.equal(sidePostureReading({...packet,ageMs:3500},place,timing,now),null);
  const stopped = {...packet,quality:'off',torsoQuality:'off'};
  assert.equal(sidePostureReading(stopped,place,null,now).torsoPosture,null);
});

test('camera packets contain sparse, confident raw pixels and the capture timestamp', () => {
  const pose = Array.from({length:33}, () => ({x:.25,y:.3333333,z:42,visibility:.9,presence:.8}));
  pose[11].presence = .1;
  pose[12].x = -1;
  const input = {landmarks:[pose],worldLandmarks:[pose],engine:'worker',inferenceMs:18.8};
  const source = {seq:7,timestamp:12,timing:'presentation',width:640,height:480,epoch:'home-1',camera:null};
  const packet = cameraObservation(input,source);
  assert.equal(packet.capturedAt,Math.round(performance.timeOrigin+12));
  assert.deepEqual(packet.landmarks[0],[0,.25,.3333,.8]);
  assert.deepEqual(packet.landmarks.map(p=>p[0]),[0,2,5,7,8,13,14,15,16,23,24,25,26,27,28]);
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

test('a live media clock advancing between pictures does not repeat or refresh the same pose', () => {
  let deliver;
  const quality = {totalVideoFrames:4,droppedVideoFrames:1};
  const video = {currentTime:1, getVideoPlaybackQuality:()=>quality,
    requestVideoFrameCallback(callback){deliver=callback;return 1;}};
  const clock = watchFrameTime(video);
  deliver(100,{mediaTime:1,captureTime:94});
  video.currentTime=1.3;
  assert.equal(clock.takeNewFrame(410).timestamp,94);
  quality.totalVideoFrames++; quality.droppedVideoFrames++;
  assert.equal(clock.takeNewFrame(1500),null);
  quality.totalVideoFrames++;
  assert.deepEqual(clock.takeNewFrame(1510),{timestamp:1510,timing:'read'});
  deliver(1520,{mediaTime:2,captureTime:1505});
  assert.equal(clock.takeNewFrame(1540),null);
  clock.close();
  const restarted = watchFrameTime(video);
  deliver(1640,{mediaTime:2,captureTime:1630});
  assert.equal(restarted.takeNewFrame(1650).timestamp,1630);
  restarted.close();
});

test('video callbacks identify new pictures without playback counters, with a media-time fallback on older browsers', () => {
  let deliver;
  const video = {currentTime:0, requestVideoFrameCallback(callback){deliver=callback;return 1;}};
  const clock = watchFrameTime(video);
  assert.equal(clock.takeNewFrame(1),null);
  deliver(20,{mediaTime:.1});
  video.currentTime=1;
  assert.equal(clock.takeNewFrame(2000).timestamp,20);
  assert.equal(clock.takeNewFrame(2010),null);
  deliver(2020,{mediaTime:1});
  assert.equal(clock.takeNewFrame(2030).timestamp,2020);
  const legacy = {currentTime:1}, legacyClock = watchFrameTime(legacy);
  assert.equal(legacyClock.takeNewFrame(5).timing,'read');
  assert.equal(legacyClock.takeNewFrame(10),null);
  legacy.currentTime=2;
  assert.equal(legacyClock.takeNewFrame(20).timestamp,20);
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
