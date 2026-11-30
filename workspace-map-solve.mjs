// P maps a point in the static desk scan's 3D frame to unmirrored image
// coordinates (x/width, y/height), with positive depth in front of the lens.
// This never establishes a conversion from scan units to physical centimetres.
const unknowns = 11;
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const valid = p => Array.isArray(p?.world) && p.world.length === 3 && p.world.every(Number.isFinite) &&
  Number.isFinite(p.u) && Number.isFinite(p.v) && p.u >= 0 && p.u <= 1 && p.v >= 0 && p.v <= 1;

function determinant3(a, b, c) {
  return a[0]*(b[1]*c[2]-b[2]*c[1]) - a[1]*(b[0]*c[2]-b[2]*c[0]) + a[2]*(b[0]*c[1]-b[1]*c[0]);
}

// Camera centre C is the homogeneous null-space of P, i.e. M*C = -p4.
function cameraCenter(p) {
  const a=[p[0],p[4],p[8]], b=[p[1],p[5],p[9]], c=[p[2],p[6],p[10]];
  const t=[-p[3],-p[7],-p[11]], det=determinant3(a,b,c);
  return [determinant3(t,b,c)/det, determinant3(a,t,c)/det, determinant3(a,b,t)/det];
}

// Fix the projective scale by setting mean anchor depth to 1. Centering and
// scaling world coordinates first keeps the small least-squares solve stable.
function fit(points) {
  const center = [0,0,0];
  for (const {world} of points) for (let j=0;j<3;j++) center[j] += world[j]/points.length;
  let variance = 0;
  for (const {world} of points) for (let j=0;j<3;j++) variance += (world[j]-center[j])**2;
  const scale = Math.sqrt(variance/points.length);
  if (scale < 1e-7) return null;
  const stride = unknowns + 1;
  const system = new Float64Array(unknowns*stride);
  const row = new Float64Array(unknowns);
  for (const {world,u,v} of points) {
    const x = (world[0]-center[0])/scale, y = (world[1]-center[1])/scale, z = (world[2]-center[2])/scale;
    for (let axis=0;axis<2;axis++) {
      const target = (axis === 0 ? u : v) - .5;
      const k = 4*axis;
      row.fill(0);
      row[k]=x; row[k+1]=y; row[k+2]=z; row[k+3]=1;
      row[8]=-target*x; row[9]=-target*y; row[10]=-target*z;
      for (let i=0;i<unknowns;i++) {
        if (row[i] === 0) continue;
        for (let j=i;j<unknowns;j++) system[i*stride+j] += row[i]*row[j];
        system[i*stride+unknowns] += row[i]*target;
      }
    }
  }
  for (let i=0;i<unknowns;i++) for (let j=0;j<i;j++) system[i*stride+j] = system[j*stride+i];
  for (let k=0;k<unknowns;k++) {
    let pivot=k;
    for (let i=k+1;i<unknowns;i++) if (Math.abs(system[i*stride+k]) > Math.abs(system[pivot*stride+k])) pivot=i;
    if (Math.abs(system[pivot*stride+k]) < points.length*1e-11) return null;
    if (pivot !== k) for (let j=k;j<stride;j++) {
      const tmp = system[pivot*stride+j];
      system[pivot*stride+j] = system[k*stride+j]; system[k*stride+j] = tmp;
    }
    for (let i=k+1;i<unknowns;i++) {
      const factor = system[i*stride+k]/system[k*stride+k];
      for (let j=k+1;j<stride;j++) system[i*stride+j] -= factor*system[k*stride+j];
    }
  }
  const coef = new Float64Array(12);
  coef[11] = 1;
  for (let i=unknowns-1;i>=0;i--) {
    let rhs = system[i*stride+unknowns];
    for (let j=i+1;j<unknowns;j++) rhs -= system[i*stride+j]*coef[j];
    coef[i] = rhs/system[i*stride+i];
  }
  for (let j=0;j<4;j++) { coef[j]+=.5*coef[8+j]; coef[4+j]+=.5*coef[8+j]; }
  for (let k=0;k<12;k+=4) for (let j=0;j<3;j++) {
    coef[k+j] /= scale;
    coef[k+3] -= center[j]*coef[k+j];
  }
  const norm = Math.hypot(coef[8],coef[9],coef[10]);
  return norm > 1e-9 && Number.isFinite(norm) ? Array.from(coef, value => value/norm) : null;
}

function intrinsicsValid(p, width, height) {
  const a = p.slice(0,3), b = p.slice(4,7), c = p.slice(8,11);
  if (determinant3(a,b,c) <= 0) return false;
  const cx = dot(a,c), cy = dot(b,c);
  if (cx<.12 || cx>.88 || cy<.12 || cy>.88) return false;
  for (let j=0;j<3;j++) { a[j]-=cx*c[j]; b[j]-=cy*c[j]; }
  const fx = Math.sqrt(dot(a,a)), fy = Math.sqrt(dot(b,b));
  const aspect = fx*width/(fy*height);
  return fx>.18 && fx<4 && fy>.18 && fy<5 && aspect>.66 && aspect<1.5 &&
    Math.abs(dot(a,b)) < .22*fx*fy;
}

function score(p, points, width, height, tolerance) {
  const indices = [];
  let squared = 0;
  for (let i=0;i<points.length;i++) {
    const {world:[x,y,z],u,v} = points[i];
    const depth=p[8]*x+p[9]*y+p[10]*z+p[11];
    if (depth<=1e-7) continue;
    const dx=((p[0]*x+p[1]*y+p[2]*z+p[3])/depth-u)*width;
    const dy=((p[4]*x+p[5]*y+p[6]*z+p[7])/depth-v)*height;
    const error=dx*dx+dy*dy;
    if (error<=tolerance*tolerance) { indices.push(i); squared+=error; }
  }
  return {indices, squared};
}

function distributed(points) {
  const means=[0,0,0,0,0];
  for (const p of points) {
    for (let j=0;j<3;j++) means[j]+=p.world[j]/points.length;
    means[3]+=p.u/points.length; means[4]+=p.v/points.length;
  }
  const covariance=[[0,0,0],[0,0,0],[0,0,0]];
  let xx=0, yy=0, xy=0;
  for (const p of points) {
    const d=p.world.map((x,i)=>x-means[i]);
    for (let i=0;i<3;i++) for (let j=0;j<3;j++) covariance[i][j]+=d[i]*d[j];
    const u=p.u-means[3], v=p.v-means[4];
    xx+=u*u; yy+=v*v; xy+=u*v;
  }
  const trace=covariance[0][0]+covariance[1][1]+covariance[2][2];
  return trace>0 && determinant3(...covariance)/trace**3>3e-5 &&
    Math.sqrt(Math.max(0,xx*yy-xy*xy))/points.length>.003;
}

function sampler(n) {
  let seed = 0x51da7ab3 ^ n;
  function rand(limit) {
    seed ^= seed<<13; seed ^= seed>>>17; seed ^= seed<<5;
    return Math.floor((seed>>>0)*limit/4294967296);
  }
  return (points, limit) => {
    const chosen = new Set();
    while (chosen.size<6) chosen.add(rand(limit));
    return Array.from(chosen,i=>points[i]);
  };
}

function priorPose(view, width, height) {
  const r=view?.worldToCamera, k=view?.intrinsics;
  if (r?.length!==3 || !r.every(row=>row?.length===4 && row.every(Number.isFinite)) ||
      k?.length!==4 || !k.every(Number.isFinite) || !(view.width>0 && view.height>0)) return null;
  const rotations=r.map(row=>row.slice(0,3));
  if (Math.abs(determinant3(...rotations)-1)>.01 ||
      rotations.some(row=>Math.abs(dot(row,row)-1)>.01)) return null;
  return {rows:r.map(row=>row.slice()), f:k[0]*width/view.width,
    cx:k[2]*width/view.width,cy:k[3]*height/view.height};
}

function pinholeProjection(pose, width, height) {
  const [right,down,forward]=pose.rows, {f,cx,cy}=pose;
  return [...right.map((v,i)=>(f*v+cx*forward[i])/width),
    ...down.map((v,i)=>(f*v+cy*forward[i])/height),...forward];
}

// A camera-centred SE(3) increment, followed by a positive focal-length
// change. Rodrigues keeps the extrinsic transform rigid throughout refinement.
function stepPose(pose, delta, factor) {
  const [a,b,c,x,y,z,df]=delta.map(value=>value*factor);
  const angle=Math.hypot(a,b,c);
  const sin=angle<1e-8 ? 1 : Math.sin(angle)/angle;
  const cos=angle<1e-8 ? .5 : 2*Math.sin(angle/2)**2/angle**2;
  const dr=[
    [1-cos*(b*b+c*c),cos*a*b-sin*c,cos*a*c+sin*b],
    [cos*b*a+sin*c,1-cos*(a*a+c*c),cos*b*c-sin*a],
    [cos*c*a-sin*b,cos*c*b+sin*a,1-cos*(a*a+b*b)]
  ];
  const rows=dr.map((row,i)=>[0,1,2,3].map(j=>
    row[0]*pose.rows[0][j]+row[1]*pose.rows[1][j]+row[2]*pose.rows[2][j]+(j===3?[x,y,z][i]:0)));
  return {...pose,rows,f:pose.f*Math.exp(df)};
}

function cholesky(normal, rhs) {
  const size=rhs.length, l=new Float64Array(size*size);
  for(let i=0;i<size;i++) for(let j=0;j<=i;j++) {
    let v=normal[i*size+j];
    for(let k=0;k<j;k++) v-=l[i*size+k]*l[j*size+k];
    if(i===j) {
      if(!(v>0)) return null;
      l[i*size+i]=Math.sqrt(v);
    } else l[i*size+j]=v/l[j*size+j];
  }
  const answer=Array.from(rhs);
  for(let i=0;i<size;i++) {
    for(let k=0;k<i;k++) answer[i]-=l[i*size+k]*answer[k];
    answer[i]/=l[i*size+i];
  }
  for(let i=size-1;i>=0;i--) {
    for(let k=i+1;k<size;k++) answer[i]-=l[k*size+i]*answer[k];
    answer[i]/=l[i*size+i];
  }
  return answer;
}

// Candidate descriptors already identify a reference view. Use its pose as
// an initialization, never as an observation. Optimize the true pixel
// reprojection error with a bounded robust kernel and the physical pinhole
// model; the same geometric gates as the unseeded solver apply afterwards.
function solvePinhole(points, view, width, height, tolerance) {
  let pose=priorPose(view,width,height);
  if(!pose) return null;
  const stages=[Math.max(tolerance*7,Math.max(width,height)*.14),tolerance*3,tolerance*1.7];
  function lossAndGradient(model, radius, derivatives) {
    const normal=derivatives ? new Float64Array(49) : null;
    const rhs=derivatives ? new Float64Array(7) : null;
    let loss=0,support=0;
    for(const p of points) {
      const cam=model.rows.map(row=>dot(row,p.world)+row[3]);
      if(cam[2]<=1e-6) { loss+=radius*radius/3; continue; }
      const nx=cam[0]/cam[2], ny=cam[1]/cam[2], f=model.f;
      const du=p.u*width-(model.cx+f*nx), dv=p.v*height-(model.cy+f*ny);
      const square=(du*du+dv*dv)/(radius*radius);
      if(square>=1) { loss+=radius*radius/3; continue; }
      support++;
      const complement=1-square, weight=complement*complement;
      loss+=radius*radius*(1-complement**3)/3;
      if(!derivatives) continue;
      const iz=1/cam[2];
      const ju=[-nx*ny,1+nx*nx,-ny,iz,0,-nx*iz,nx];
      const jv=[-1-ny*ny,nx*ny,nx,0,iz,-ny*iz,ny];
      for(let i=0;i<7;i++) {
        rhs[i]+=weight*f*(ju[i]*du+jv[i]*dv);
        for(let j=0;j<=i;j++) normal[i*7+j]+=weight*f*f*(ju[i]*ju[j]+jv[i]*jv[j]);
      }
    }
    return {loss,normal,rhs,support};
  }
  for(const radius of stages) for(let step=0;step<8;step++) {
    const {loss,normal,rhs,support}=lossAndGradient(pose,radius,true);
    if(support<9) return null;
    for(let i=0;i<7;i++) normal[i*7+i]+=1e-5*(1+normal[i*7+i]);
    const delta=cholesky(normal,rhs);
    if(!delta) return null;
    let improved=false;
    for(const factor of [1,.5,.25,.1]) {
      const candidate=stepPose(pose,delta,factor);
      if(candidate.f<width*.18 || candidate.f>width*4) continue;
      if(lossAndGradient(candidate,radius,false).loss<loss-1e-7) {
        improved=true; pose=candidate; break;
      }
    }
    if(!improved) break;
  }
  return pinholeProjection(pose,width,height);
}

export function solveMapCamera(matches, {width, height, maxErrorPx, trials=320, prior}={}) {
  if (!Array.isArray(matches) || !Number.isFinite(width) || !Number.isFinite(height) || width<16 || height<16) return null;
  const seenWorld=new Set(), seenImage=new Set();
  const points=[];
  for (const p of matches) {
    if (!valid(p)) continue;
    const worldKey=p.world.join(','), imageKey=p.u+','+p.v;
    if (seenWorld.has(worldKey) || seenImage.has(imageKey)) continue;
    seenWorld.add(worldKey); seenImage.add(imageKey); points.push(p);
  }
  const minSupport=Math.max(10,Math.ceil(points.length*.30));
  if (points.length<minSupport) return null;
  const tolerance=maxErrorPx??Math.max(2.6,Math.hypot(width,height)*.008);
  if (!(tolerance>0 && Number.isFinite(tolerance))) return null;
  const draw=sampler(points.length), candidates=[];
  const better=(a,b)=>a.indices.length>b.indices.length || (a.indices.length===b.indices.length && a.squared<b.squared);
  function consider(seed) {
    const p=fit(seed);
    if (!p) return;
    const hypothesis=score(p,points,width,height,tolerance);
    if (hypothesis.indices.length<minSupport) return;
    // Preserve an independent competing consensus (e.g. repeating patterns).
    for (let i=0;i<candidates.length;i++) {
      const prior=candidates[i];
      const overlap=hypothesis.indices.filter(index=>prior.indices.includes(index)).length;
      if (overlap>=.55*Math.min(prior.indices.length,hypothesis.indices.length)) {
        if (better(hypothesis,prior)) candidates[i]=hypothesis;
        return;
      }
    }
    candidates.push(hypothesis);
    if (candidates.length>5) {
      candidates.sort((a,b)=>b.indices.length-a.indices.length||a.squared-b.squared);
      candidates.pop();
    }
  }
  consider(points);
  for (let i=0;i<Math.max(1,Math.min(700,trials));i++) {
    if (candidates.some(c=>c.indices.length===points.length)) break;
    // Atlas matching delivers the strongest matches first; interleave full
    // coverage with draws from the top matches to keep latency predictable.
    const limit=i%3===0 ? Math.min(points.length,Math.max(12,Math.ceil(points.length*.55))) : points.length;
    consider(draw(points,limit));
  }
  const accepted=[];
  function checked(projection) {
    if (!projection || !intrinsicsValid(projection,width,height)) return null;
    const indices=score(projection,points,width,height,tolerance).indices;
    if (indices.length<minSupport || !distributed(indices.map(i=>points[i]))) return null;
    const errors=indices.map(i=>Math.sqrt(score(projection,[points[i]],width,height,tolerance).squared)).sort((a,b)=>a-b);
    const medianErrorPx=errors[Math.floor(errors.length/2)];
    if (medianErrorPx>tolerance*.72) return null;
    return {projection,center:cameraCenter(projection),inliers:indices.length,medianErrorPx};
  }
  for (const candidate of candidates) {
    let indices=candidate.indices, projection;
    for (let step=0;step<3;step++) {
      projection=fit(indices.map(i=>points[i]));
      if (!projection) break;
      const next=score(projection,points,width,height,tolerance).indices;
      if (next.length<minSupport) { projection=null; break; }
      const same=next.length===indices.length && next.every((v,i)=>v===indices[i]);
      indices=next;
      if (same) break;
    }
    const camera=checked(projection);
    if (camera) accepted.push(camera);
  }
  accepted.sort((a,b)=>b.inliers-a.inliers||a.medianErrorPx-b.medianErrorPx);
  const winner=accepted[0];
  if (accepted[1] && accepted[1].inliers>=.85*winner.inliers) return null;
  const physical=prior ? checked(solvePinhole(points,prior,width,height,tolerance)) : null;
  if (!winner) return physical;
  // Prefer a rigid camera with square pixels over a noisier free projective
  // matrix when both are independently supported by the observed landmarks.
  if (physical && physical.inliers>=winner.inliers*.92 &&
      physical.medianErrorPx<=Math.max(winner.medianErrorPx*1.35,.6)) return physical;
  return winner;
}
