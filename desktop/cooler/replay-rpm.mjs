import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {CURVE,FanPlan,MAX,STEP} from '../../desk-rpm.mjs';

// Replay nominal button timings in memory. This script never opens a serial port.
// Treat the first target as already synchronized, and integrate only between samples.
const press=150, rest=360;
export function replay(rows, policy='current') {
  if(!['immediate','margin','current'].includes(policy)) throw Error('Unknown policy');
  if(rows.length<2 || rows.some(([at,cpu],i)=> !Number.isSafeInteger(at) || at<0 ||
     !Number.isFinite(cpu) || cpu<0 || cpu>140 || (i && (at<=rows[i-1][0] || at-rows[i-1][0]>4000))))
    throw Error('Expected ordered CPU readings at intervals of at most 4 seconds');
  const first=rows[0][0], last=rows.at(-1)[0];
  const plan=new FanPlan(CURVE.findLast(([t])=>rows[0][1]>=t)[1]);
  const trace=[],settings=[[first,plan.rpm]];
  let level=null, changes=0, commands=0, fullMs=0, sum=0, elapsed=first, ready=first, finish=Infinity;
  function integrate(t) {
    if(plan.rpm===MAX) fullMs+=t-elapsed;
    sum+=plan.rpm*(t-elapsed);
    elapsed=t;
  }
  for(const [i,[at,cpu]] of rows.entries()) {
    const end=rows[i+1]?.[0] ?? last;
    const previous=plan.target;
    if(policy==='current') plan.sample({cpuC:cpu,cpuAt:at},at);
    else {
      const next=CURVE.findLastIndex(([t])=>cpu>=t);
      level=policy==='margin' && level!==null && next<level
        ? Math.min(level,CURVE.findLastIndex(([t])=>cpu>t-3)) : next;
      plan.target=CURVE[level][1];
      plan.stamp=at;
    }
    if(i && previous!==plan.target) changes++;
    trace.push([at,cpu,plan.target,plan.rpm]);
    // A command already issued must complete, even across a new sample.
    while(elapsed<end) {
      if(!plan.inFlight) {
        const start=Math.max(ready,elapsed);
        if(start>=end || !plan.begin(start)) break;
        finish=start+press;
      }
      if(finish>end) break;
      integrate(finish);
      plan.complete();
      commands++;
      settings.push([finish,plan.rpm]);
      ready=finish+rest;
    }
    integrate(end);
  }
  return {policy,changes,commands,meanRPM:sum/(last-first),fullMs,elapsedMs:last-first,trace,settings};
}
export function analyze(rows) {
  const series=['immediate','margin','current'].map(key=>replay(rows,key));
  return {count:rows.length,step:STEP,curve:CURVE,press,rest,series};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const rows=JSON.parse(readFileSync(new URL('./cpu-20261214-00-02.json',import.meta.url)));
  const result=analyze(rows);
  console.table(result.series.map(({trace,settings,...metrics})=>metrics));
  if(process.argv[2]) writeFileSync(process.argv[2],JSON.stringify(result));
}
