// Camera models project from the chair-centred scan frame into undistorted,
// unmirrored image fractions. Lengths here are in scan units.
const SLOTS = ['front', 'side', 'oblique'];
const JOINT_IDS = [0, 2, 5, 7, 8, 11, 12, 13, 14, 15,16,23,24,25,26,27,28];
const FRESH_MS = 1500;
const FUSION_AGE_MS = 550;
const ALIGN_MS = 90;
const HISTORY_SIZE = 12;
const MIN_SCORE = .60;
const MIN_RAY_SINE_SQUARED = Math.sin(5 * Math.PI / 180) ** 2;
const pairs = [[0, 1], [0, 2], [1, 2]];

const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];

function cameraModel(camera) {
  if (!camera) return null;
  const p = camera.projection, center = camera.center;
  const vector = (v,n) => (Array.isArray(v) || ArrayBuffer.isView(v)) && v.length===n && v.every(Number.isFinite);
  if (!vector(p,12) || !vector(center,3)) return null;
  const rows = [Array.from(p.slice(0,3)), Array.from(p.slice(4,7)), Array.from(p.slice(8,11))];
  const rowLengths = rows.map(r => Math.hypot(...r));
  if (!rowLengths.every(n => n > 0) ||
      Math.abs(dot(rows[0],cross(rows[1],rows[2]))) < 1e-6 * rowLengths[0]*rowLengths[1]*rowLengths[2]) return null;
  // The supplied centre must really be the null point of the projection.
  if (rows.some((r,i) => Math.abs(dot(r,center) + p[4*i+3]) > .0001 * rowLengths[i])) return null;
  return {p:Array.from(p), rows, center:Array.from(center),
    aspect:Number.isFinite(camera.aspect) ? camera.aspect : null,
    validUntil:Number.isFinite(camera.validUntil) ? camera.validUntil : Infinity};
}

function makeSight(frame, point, slot) {
  const {camera, width, height} = frame;
  if (!camera) return null;
  const [a,b,c] = camera.rows;
  const [u,v,score] = point;
  const dir = cross(a.map((n,i) => n-u*c[i]), b.map((n,i) => n-v*c[i]));
  const length = Math.hypot(...dir);
  if (!Number.isFinite(length) || length < 1e-10) return null;
  const k = (dot(dir,c) >= 0 ? 1 : -1) / length;
  return {camera, width, height, u, v, score, dir:dir.map(d => d*k),
    maxError:frame.maxError, sourceTime:frame.time, slot};
}

function triangulatePair(a, b) {
  const cos = dot(a.dir,b.dir);
  const sinSq = 1-cos*cos;
  if (sinSq < MIN_RAY_SINE_SQUARED) return null;
  const baseline = sub(b.camera.center,a.camera.center);
  const alongA = dot(a.dir,baseline), alongB = dot(b.dir,baseline);
  const rangeA = (alongA - cos*alongB)/sinSq;
  const rangeB = (cos*alongA - alongB)/sinSq;
  if (rangeA < 1e-5 || rangeB < 1e-5) return null;
  const pa = a.camera.center.map((n,i) => n + rangeA*a.dir[i]);
  const pb = b.camera.center.map((n,i) => n + rangeB*b.dir[i]);
  if (Math.hypot(...sub(pa,pb)) > .02 * Math.min(rangeA,rangeB)) return null;
  return pa.map((n,i) => (n+pb[i])/2);
}

function residual(point, sight) {
  const {camera:{p,rows},width,height,u,v} = sight;
  const depth = dot(rows[2],point)+p[11];
  if (depth <= 1e-8) return Infinity;
  const x = (dot(rows[0],point)+p[3])/depth;
  const y = (dot(rows[1],point)+p[7])/depth;
  return Math.hypot((x-u)*width, (y-v)*height);
}

// Minimise the sum of squared perpendicular distances to the inlier rays.
// The pair angle gate has already ensured there is sufficient parallax.
function refine(sights) {
  const m = [[0,0,0],[0,0,0],[0,0,0]], rhs = [0,0,0];
  for (const {dir,score,camera:{center}} of sights) {
    for (let i=0;i<3;i++) {
      for (let j=0;j<3;j++) {
        const w = score * ((i===j ? 1 : 0)-dir[i]*dir[j]);
        m[i][j] += w;
        rhs[i] += w*center[j];
      }
    }
  }
  const cof = [cross(m[1],m[2]),cross(m[2],m[0]),cross(m[0],m[1])];
  const det = dot(m[0],cof[0]);
  return Math.abs(det)>1e-8 ? cof.map(col => dot(col,rhs)/det) : null;
}

function fit(sights) {
  if (sights.length < 2) return null;
  let best = null, ambiguous = false;
  for (const [i,j] of pairs) {
    if (j>=sights.length) continue;
    const p = triangulatePair(sights[i],sights[j]);
    if (!p) continue;
    const pairErrors = sights.map(s => residual(p,s));
    if (!(pairErrors[i]<=sights[i].maxError && pairErrors[j]<=sights[j].maxError)) continue;
    const contributors = sights.filter((s,k) => pairErrors[k]<=s.maxError);
    const refined = contributors.length===2 ? p : refine(contributors);
    if (!refined) continue;
    const errors = contributors.length===2 ? [pairErrors[i],pairErrors[j]] : contributors.map(s => residual(refined,s));
    if (errors.some((e,k) => e>contributors[k].maxError)) continue;
    const views = contributors.length, reprojection = Math.max(...errors);
    const mean = errors.reduce((sum,e) => sum+e,0)/views;
    // Every three-inlier hypothesis refines the same ordered rays to the same point.
    if (views===3) return {point:refined,views,reprojection,mean,contributors};
    // Three mutually inconsistent views can produce two different, apparently
    // valid pairs. Do not pick arbitrarily if their image residuals tie.
    const conflict = best && views===2 && best.views===2 && Math.abs(mean-best.mean)<.5 &&
      Math.hypot(...sub(refined,best.point)) > .03*Math.hypot(...sub(refined,sights[i].camera.center));
    if (!best || views>best.views || (views===best.views && mean<best.mean)) {
      ambiguous = Boolean(conflict);
      best = {point:refined,views,reprojection,mean,contributors};
    } else if (conflict) ambiguous=true;
  }
  return ambiguous ? null : best;
}

function observedFrame(input, timing, camera) {
  if (!input || !Number.isFinite(timing?.captureAt) ||
      !Number.isInteger(input.width) || !Number.isInteger(input.height) ||
      input.width<1 || input.height<1 || input.width>16384 || input.height>16384 ||
      !Array.isArray(input.landmarks) || input.landmarks.length>33) return null;
  const points = new Map();
  for (const item of input.landmarks) {
    if (!Array.isArray(item) || item.length!==4) continue;
    const [id,x,y,score] = item;
    if (JOINT_IDS.includes(id) && [x,y,score].every(Number.isFinite) && score>=MIN_SCORE && score<=1 &&
        x>=0 && x<=1 && y>=0 && y<=1 && (!points.has(id) || points.get(id)[2]<score)) points.set(id,[x,y,score]);
  }
  const uncertainty = timing.uncertaintyMs;
  return {time:timing.captureAt, uncertainty:Number.isFinite(uncertainty)&&uncertainty>=0 ? uncertainty : Infinity,
    body:Array.isArray(input.body) ? input.body.slice(0,24).filter(r=>Array.isArray(r)&&r.length===5 && JOINT_IDS.includes(r[0]) && r.every(Number.isFinite) && r.slice(1,4).every(x=>Math.abs(x)<3) && r[4]>=.55 && r[4]<=1) : [],
    camera, width:input.width, height:input.height, points, sights:new Map(),
    maxError:Math.max(2.5,Math.min(12,.008*Math.hypot(input.width,input.height))),
    engine:['worker','main'].includes(input.engine) ? input.engine : null,
    inferenceMs:Number.isFinite(input.inferenceMs)&&input.inferenceMs>=0 ? input.inferenceMs : null};
}

function compatible(a,b) {
  return Math.abs(a.time-b.time)+a.uncertainty+b.uncertainty<=ALIGN_MS;
}

// Maximize the oldest capture, then minimize the span. Newest-first traversal
// in slot order also preserves which frames win an exact tie.
function aligned(first, second, third) {
  if (!first.length || !second.length || third?.length===0) return null;
  let best = null, bestTime = -Infinity, bestSpan = Infinity;
  // Each history has at most 12 frames. Intersecting masks avoids searching
  // the third camera's full history again for every first/second pair.
  const masks = third && new Map();
  function thirdMatches(frame) {
    if (masks.has(frame)) return masks.get(frame);
    let mask=0;
    for (let k=0;k<third.length;k++) {
      if (compatible(frame,third[k])) mask |= 1 << k;
    }
    masks.set(frame,mask);
    return mask;
  }
  for (let i=first.length-1;i>=0;i--) {
    const a=first[i];
    if (a.time<bestTime) break;
    const possible=third && thirdMatches(a);
    if (third && !possible) continue;
    for (let j=second.length-1;j>=0;j--) {
      const b=second[j], oldest=Math.min(a.time,b.time), newest=Math.max(a.time,b.time);
      if (oldest<bestTime) break;
      if ((oldest===bestTime && newest-oldest>=bestSpan) || !compatible(a,b)) continue;
      if (!third) {
        best=[a,b]; bestTime=oldest; bestSpan=newest-oldest;
        continue;
      }
      let matches=possible & thirdMatches(b);
      while (matches) {
        const k=31-Math.clz32(matches), c=third[k];
        const time=Math.min(oldest,c.time), span=Math.max(newest,c.time)-time;
        if (time<bestTime) break;
        if (time>bestTime || span<bestSpan) {
          best=[a,b,c]; bestTime=time; bestSpan=span;
        }
        // Older third frames can no longer shrink the span or raise the minimum.
        if (c.time<=newest) break;
        matches ^= 1 << k;
      }
    }
  }
  return best;
}

export function createMultiViewFusion() {
  let mode='away';
  const history = new Map(), cameras = new Map();
  function setMode(next) {
    if (next!==mode && (next==='home'||next==='away')) {
      mode=next; history.clear(); cameras.clear();
    }
  }
  function setCamera(slot, camera) {
    if (!SLOTS.includes(slot)) return;
    cameras.set(slot, mode==='home' ? cameraModel(camera) : null);
    history.delete(slot);
  }
  function update(slot, observation, timing) {
    if (!SLOTS.includes(slot)) return;
    if (observation==null) {history.delete(slot);cameras.delete(slot);return;}
    const camera = mode==='home' && Object.hasOwn(timing ?? {},'camera')
      ? cameraModel(timing.camera) : cameras.get(slot) ?? null;
    const sameAspect = !camera?.aspect || Math.abs((observation.width/observation.height)/camera.aspect-1)<.015;
    const frame = observedFrame(observation,timing,sameAspect ? camera : null);
    if (!frame) return;
    const buffer=history.get(slot) ?? [], last=buffer.at(-1);
    if (last && frame.time<=last.time) return;
    if (!frame.points.size || last && (last.width!==frame.width || last.height!==frame.height ||
        Boolean(last.camera)!==Boolean(frame.camera))) buffer.length=0;
    buffer.push(frame);
    if (buffer.length>HISTORY_SIZE) buffer.shift();
    history.set(slot,buffer);
  }
  function snapshot(now=Date.now()) {
    const slots = SLOTS.filter(slot => {
      const f=history.get(slot)?.at(-1);
      return f && now-f.time>=-20 && now-f.time<=FRESH_MS;
    });
    const current=slots.map(slot => history.get(slot).at(-1));
    const latestSets=current.map(f => f.points);
    const covered=JOINT_IDS.filter(i => latestSets.some(points => points.has(i)));
    const front=slots.indexOf('front');
    const complementary=front===-1 ? 0 : covered.filter(i => !latestSets[front].has(i)).length;
    const groups=[];
    const histories=slots.map(slot=>history.get(slot).filter(f=>f.time>=now-FUSION_AGE_MS && f.uncertainty<=ALIGN_MS));
    for (const indices of [[0,1,2], ...pairs]) {
      if (indices.some(i => i>=slots.length)) continue;
      const match=aligned(...indices.map(i=>histories[i]));
      if (match) groups.push({match,indices});
    }
    const renderedSources = {};
    const joints=[], shared=new Set();
    for (const i of covered) {
      for (const {match,indices} of groups) {
        if (!match.every((f,j)=>f.points.has(i) && latestSets[indices[j]].has(i))) continue;
        shared.add(i);
        if (mode!=='home') break;
        const sights=[];
        for (let j=0;j<match.length;j++) {
          const f=match[j];
          if (!f.camera || f.camera.validUntil<now) continue;
          if (!f.sights.has(i)) f.sights.set(i,makeSight(f,f.points.get(i),slots[indices[j]]));
          const sight=f.sights.get(i);
          if (sight) sights.push(sight);
        }
        if (sights.length<2) continue;
        const result=fit(sights);
        if (result) {
          for (const ray of result.contributors) {
            renderedSources[ray.slot]=Math.min(renderedSources[ray.slot] ?? Infinity,ray.sourceTime);
          }
          const [x,y,z]=result.point;
          const joint={i,x,y,z,views:result.views,reprojection:result.reprojection};
          if(i===16) joint.sources=result.contributors.map(ray=>ray.slot);
          joints.push(joint);
        }
        // Respect a failed 3-view fit (conflicting pairs) instead of silently
        // accepting one of the rejected pair-only hypotheses from that capture.
        break;
      }
    }
    const sourceStats=Object.fromEntries(slots.map((slot,j)=>[slot,{
      count:current[j].points.size, engine:current[j].engine, inferenceMs:current[j].inferenceMs,
      capturedAt:current[j].time, clockUncertaintyMs:Number.isFinite(current[j].uncertainty)?current[j].uncertainty:null,
      localized:Boolean(current[j].camera && current[j].camera.validUntil>=now)
    }]));
    const auxiliary=current.flatMap((f,i)=>f.body.length && now-f.time<400 ? [{slot:slots[i],time:f.time,body:f.body}] : []);
    return {auxiliary,mode,observed:slots.length,slots,localized:current.filter(f=>f.camera && f.camera.validUntil>=now).length,
      coverage:covered.length,complementary,paired:shared.size,joints,renderedSources,sourceStats,
      updatedAt:current.length ? Math.max(...current.map(f=>f.time)) : null};
  }
  return {setMode,setCamera,update,snapshot};
}

// Coalesce front, side and oblique results to one fusion/UI update per tick.
// The idle tick also expires a silently suspended source without new inputs.
export function createFusionRunner(emit) {
  const core=createMultiViewFusion();
  const batch=new Map(), publishedTimes=new Map();
  let last='',epoch=0,pending=null;
  function clearBatch() {
    clearTimeout(pending);
    pending=null;
    batch.clear();
  }
  function flush(value=core.snapshot()) {
    clearBatch();
    for (const slot of value.slots) publishedTimes.set(slot,value.sourceStats[slot].capturedAt);
    const serialized=JSON.stringify(value);
    if (serialized===last) return;
    last=serialized;
    emit(value,epoch);
  }
  function schedule(slot,stamp) {
    if (pending===null) pending=setTimeout(flush,8);
    if (!SLOTS.includes(slot) || !Number.isFinite(stamp) || stamp<=(publishedTimes.get(slot) ?? -Infinity)) return;
    if (!batch.has(slot)) batch.set(slot,new Set());
    batch.get(slot).add(stamp);
    if (batch.size!==SLOTS.length) return;
    // update() can reject a malformed or out-of-order frame. Only release the
    // window early when the snapshot contains the new capture from every slot.
    const value=core.snapshot();
    if (SLOTS.every(s=>batch.get(s).has(value.sourceStats[s]?.capturedAt))) flush(value);
  }
  const timer=setInterval(flush,100);
  return {
    handle(message) {
      epoch=message.epoch;
      if (message.op==='mode') {
        core.setMode(message.mode);
        publishedTimes.clear();
        last='';flush();
      } else if (message.op==='camera') {
        core.setCamera(message.slot,message.camera);
        batch.delete(message.slot);
        publishedTimes.delete(message.slot);
      } else if (message.op==='frame') {
        core.update(message.slot,message.frame,message.timing);
        if (message.frame===null) {
          publishedTimes.delete(message.slot);
          last='';flush();
        } else schedule(message.slot,message.timing?.captureAt);
      }
    },
    close() { clearInterval(timer); clearBatch(); }
  };
}
