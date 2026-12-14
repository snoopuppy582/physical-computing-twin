import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {appendDeskFan,deskFanChart,emptyDeskHistory} from '../desk-history.mjs';
import {replay} from '../desktop/cooler/replay-rpm.mjs';

const collect=(rows)=>rows.reduce((h,[now,rpm,target,simulated=false])=>
  appendDeskFan(h,{now,rpm,target,simulated}),emptyDeskHistory()).fan;

test('session fan statistics integrate settings independently of target changes',()=>{
  const f=collect([[0,null,3500],[500,3500,3500],[800,3500,2100],[1000,3400,2100],
    [1500,3300,2100],[2000,3200,2100],[2900,null,null],[3000,2100,2100]]);
  assert.equal(f.changes,1);
  assert.equal(f.ms,1500);
  assert.equal(f.weighted/f.ms,3400);
  assert.equal(f.maxMs,500);
  assert.match(deskFanChart(f.points),/dh-rpm.*H.*V.*dh-target/);
});

test('disconnected periods, stale gaps and unknown initial settings are not inferred',()=>{
  const f=collect([[0,300,700],[10,3501,42],[40,700,1400],[2600,3500,3500],[3600,3500,3500]]);
  assert.equal(f.ms,1000);
  assert.equal(f.maxMs,1000);
  assert.equal(f.changes,0);
  assert.doesNotMatch(deskFanChart(f.points),/NaN|Infinity/);
  assert.equal(deskFanChart(f.points,64000),'');
  const reset=collect([[0,3500,3500],[1000,3500,3500],[2000,700,700,true]]);
  assert.equal(reset.ms,0);
  assert.equal(reset.points.length,1);
});

test('rolling graph keeps one minute and session statistics retain earlier data',()=>{
  const f=collect(Array.from({length:141},(_,i)=>[i*500,2100,2100]));
  assert.equal(f.ms,70000);
  assert.equal(f.points.length,121);
  assert.equal(f.changes,0);
});

test('six-band replay runs the actual planner and integrates the relay delay',()=>{
  const f=replay([[0,71],[1000,90],[2000,92]]);
  assert.equal(f.changes,1);
  assert.deepEqual(f.settings,[[0,2500],[1150,2600],[1660,2700]]);
  assert.equal(f.meanRPM,(1150*2500+510*2600+340*2700)/2000);
  assert.throws(()=>replay([[1,62],[1,62]]));
});

test('MSI two-hour replay counts targets separately from 100 RPM commands',()=>{
  const rows=JSON.parse(readFileSync(new URL('../desktop/cooler/cpu-20261214-00-02.json',import.meta.url)));
  assert.equal(rows.length,3570);
  for(const [key,n,commands] of [['current',23,173],['immediate',350,1457],['margin',285,1185]]){
    const f=replay(rows,key);
    assert.equal(f.changes,n);
    assert.equal(f.commands,commands);
    assert.equal(f.changes,f.trace.filter((r,i,a)=>i && r[2]!==a[i-1][2]).length);
    assert.equal(f.commands,f.settings.length-1);
    const intervals=f.settings.map(([at,rpm],i)=>[(f.settings[i+1]?.[0]??rows.at(-1)[0])-at,rpm]);
    assert.equal(intervals.reduce((a,[dt,v])=>a+dt*v,0)/f.elapsedMs,f.meanRPM);
    assert.equal(intervals.reduce((a,[dt,v])=>a+(v===3500?dt:0),0),f.fullMs);
  }
});
