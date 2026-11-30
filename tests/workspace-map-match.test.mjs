import test from 'node:test';
import assert from 'node:assert/strict';
import {describeDeskFrame} from '../workspace-map-describe.mjs';
import {matchHomeMap} from '../workspace-map-match.mjs';
import {createHomeMapTracker} from '../workspace-map-tracker.mjs';

test('flat or masked frames do not provide reference landmarks', () => {
  const w=96,h=80;
  assert.deepEqual(describeDeskFrame(new Uint8Array(w*h).fill(100),w,h),[]);
  const checker=Uint8Array.from({length:w*h},(_,i)=>(((i%w)>>3)^((Math.floor(i/w))>>3))&1?220:20);
  assert.deepEqual(describeDeskFrame(checker,w,h,new Uint8Array(w*h)),[]);
  assert.ok(describeDeskFrame(checker,w,h).length>5);
  assert.equal(matchHomeMap([], {views:[]}, {width:w,height:h}),null);
});

test('room localization requires two agreeing frames and drops a lost pose', async () => {
  const projection=[1,0,.5,0,0,1,.5,0,0,0,1,1];
  const good={projection,center:[0,0,-1],inliers:36,medianErrorPx:.7,refId:'desk'};
  const candidates=[good,good,null,good,good,good,good];
  const surface={width:256,height:192,getContext:()=>({drawImage(){},
    getImageData(){return {data:new Uint8ClampedArray(256*192*4)};}})};
  const tracker=createHomeMapTracker({getAtlas:()=>({}),makeCanvas:()=>surface,match:()=>candidates.shift()});
  const image={width:256,height:192};
  assert.equal(await tracker.observe(image,100),null);
  assert.equal((await tracker.observe(image,1050)).observedAt,1050);
  assert.equal((await tracker.observe(image,1300)).ageMs,250);
  assert.equal(await tracker.observe(image,2000),null);
  assert.equal(await tracker.observe(image,2920),null);
  assert.equal((await tracker.observe(image,3910)).ageMs,0);
  assert.equal(await tracker.observe(image,9000),null);
  tracker.reset();
  assert.equal(await tracker.observe(image,9010),null);
});
