import test from 'node:test';
import assert from 'node:assert/strict';
import {ChairMotion, personExclusion} from '../workspace-chair-motion.mjs';

test('a growing face with unchanged chair texture only affects body state', () => {
  const motion=new ChairMotion();
  motion.calibrate(.1,32);
  motion.observe(1,.1,32,0);
  assert.equal(motion.observe(1.01,.1,32,167).state,'stationary');
  const leaning=motion.observe(.991,.13,32,334);
  assert.equal(leaning.state,'body-only');
  assert.equal(leaning.offsetZ,0);
});

test('near and far have opposite animation offsets and hold their last value on loss', () => {
  const motion=new ChairMotion();
  motion.calibrate(.1,32);
  let now=0;
  const sample=(ratio,face=.1,angle=32)=>motion.observe(ratio,face,angle,now+=167);
  sample(1);
  for(let i=0;i<6;i++) sample(1.32,.132);
  const near=sample(1.5,.15);
  assert.equal(near.state,'nearer');
  assert.equal(near.offsetZ,.18);
  assert.deepEqual([sample(null).offsetZ,sample(1.1).state],[near.offsetZ,'acquiring']);
  for(let i=0;i<6;i++) sample(.82,.082);
  const far=sample(.82,.082);
  assert.equal(far.state,'farther');
  assert.ok(far.offsetZ<0 && far.offsetZ>=-.18);
  assert.equal(sample(1,.15,39).state,'camera-moved');
  assert.equal(sample(null).offsetZ,far.offsetZ);
  motion.calibrate(.12,39);
  assert.equal(motion.offsetZ,0);
});

test('a fresh observation requires two measurements after a long break', () => {
  const motion=new ChairMotion();
  motion.calibrate(null,null);
  motion.observe(1,null,null,0);
  assert.equal(motion.observe(1,null,null,160).state,'stationary');
  assert.equal(motion.observe(1.1,null,null,4000).fresh,false);
  assert.equal(motion.observe(1.1,null,null,4160).fresh,true);
});

test('person mask covers the central torso, head and arms and leaves a side patch usable', () => {
  const pose=[];
  for(const [i,x,y] of [[0,.5,.25],[12,.4,.48],[11,.6,.48],[14,.32,.6],[16,.28,.7]]) {
    pose[i]={x,y,visibility:.95};
  }
  const mask=personExclusion([pose],400,320);
  assert.equal(mask(200,80),true);
  assert.equal(mask(200,221),true);
  assert.equal(mask(120,210),true);
  assert.equal(mask(55,200),false);
  assert.equal(mask(345,188),false);
});
