import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isRelay, FanPlan, CURVE} from '../desk-rpm.mjs';

const feed = (plan,cpuC,cpuAt=1000,now=cpuAt) => plan.sample({cpuC,cpuAt,gpuC:98,gpuAt:now},now);
test('Only the configured CH340 is eligible and RPM inputs are discrete', () => {
  const device = (usbVendorId,usbProductId) => ({getInfo:()=>({usbVendorId,usbProductId})});
  assert.equal(isRelay(device(0x303a,0x4001)),false);
  assert.equal(isRelay(device(0x1a86,0x7523)),true);
  for (const n of [-1,0,299,3501,3250,3600,'3100',NaN]) assert.throws(()=>new FanPlan(n));
});
test('Blank start sends exactly 32 + steps and only then can auto lower to CPU target', () => {
  const p = new FanPlan(null);
  for (let i=0;i<32;i++) {
    feed(p,62,i*510);
    assert.equal(p.rpm,null);
    assert.equal(p.begin(i*510).step,1);
    assert.equal(p.begin(i*510),null);
    assert.ok(p.complete().homing);
  }
  assert.equal(p.rpm,3500);
  feed(p,62,17000);
  assert.equal(p.target,2100);
  for(let i=0;i<14;i++){
    feed(p,62,17000+i*510);
    assert.equal(p.begin(17000+i*510).step,-1);
    p.complete();
  }
  assert.equal(p.rpm,2100);
  assert.equal(p.begin(24000),null);
});
test('Known RPM skips homing. Arrows interrupt a ramp, respect the step already in flight and latch manual',()=>{
  const p = new FanPlan(1200);
  feed(p,95);
  assert.equal(p.remaining,0);
  assert.equal(p.begin(1000).step,1);
  p.manual(-1);
  p.complete();
  feed(p,96,2000);
  assert.equal(p.target,1200);
  assert.equal(p.begin(2000).step,-1);
  assert.equal(p.complete().automatic,false);
  feed(p,98,8000);
  assert.equal(p.begin(8000),null);
  p.auto();
  feed(p,98,8100);
  assert.equal(p.target,3500);
});
test('Thresholds and limits, independent of GPU',()=>{
  for (const [t,r] of CURVE) {
    const p = new FanPlan(300);
    feed(p,t);
    assert.equal(p.target,r);
    p.manual(-1);
    assert.equal(p.target,300);
  }
  const p = new FanPlan(3500);
  p.manual(1);
  assert.equal(p.target,3500);
});
test('Fresh samples must persist for 5 s, release 3 degrees below threshold, 90 overrides wait',()=>{
  const p = new FanPlan(2100);
  feed(p,62,0);
  for (const t of [1000,3000,5000]) feed(p,71,t);
  assert.equal(p.target,2100);
  feed(p,71,6000);
  assert.equal(p.target,2500);
  for (const t of [8000,10000,12000,14000]) feed(p,68,t);
  assert.equal(p.target,2500);
  for (const t of [16000,18000,20000,22000]) feed(p,67,t);
  assert.equal(p.target,2100);
  feed(p,90,24000);
  assert.equal(p.target,3500);
});
test('No continuing down pulses from a stale, missing or replayed sample',()=>{
  const p = new FanPlan(3500);
  feed(p,42,100);
  assert.equal(p.begin(3900),null);
  feed(p,42,100,5900);
  assert.equal(p.target,null);
  feed(p,null,6500);
  assert.equal(p.begin(6500),null);
  p.manual(-1);
  assert.equal(p.begin(7000).step,-1);
});
