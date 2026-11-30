import {solveMapCamera} from './workspace-map-solve.mjs';

function popcount(value) {
  value -= (value >>> 1) & 0x55555555;
  value = (value & 0x33333333) + ((value >>> 2) & 0x33333333);
  return (((value + (value >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// A query point and a map point must be each other's best descriptor match.
// The nearest / runner-up test also rejects repeated patterns on the desk.
function correspondences(query, anchors, width, height) {
  const forward=new Int16Array(query.length).fill(-1);
  const reverse=new Int16Array(anchors.length).fill(-1);
  const reverseCost=new Uint8Array(anchors.length).fill(129);
  for (let q=0;q<query.length;q++) {
    const d=query[q].d;
    let best=129, next=129, index=-1;
    for (let i=0;i<anchors.length;i++) {
      const a=anchors[i];
      const cost=popcount(d[0]^a[5])+popcount(d[1]^a[6])+popcount(d[2]^a[7])+popcount(d[3]^a[8]);
      if (cost<best) { next=best; best=cost; index=i; }
      else if (cost<next) next=cost;
      if (cost<reverseCost[i]) { reverseCost[i]=cost; reverse[i]=q; }
    }
    if (best<=32 && best<.83*next) forward[q]=index;
  }
  const matches=[];
  for (let q=0;q<query.length;q++) {
    const i=forward[q];
    if (i<0 || reverse[i]!==q) continue;
    const a=anchors[i];
    matches.push({u:query[q].x/width,v:query[q].y/height,world:[a[2],a[3],a[4]],cost:reverseCost[i]});
  }
  matches.sort((a,b)=>a.cost-b.cost);
  return matches;
}

/** Relocalize a full, unmirrored frame against measured points in the home scan. */
export function matchHomeMap(query, atlas, {width,height,onCandidate}={}) {
  if (!query || query.length<10 || !atlas?.views?.length || !width || !height) return null;
  const candidates=atlas.views.map(view=>({view,matches:correspondences(query,view.points,width,height)}))
    .filter(view=>view.matches.length>=10)
    .sort((a,b)=>b.matches.length-a.matches.length);
  const accepted=[];
  for (const {view,matches} of candidates.slice(0,3)) {
    const prior={worldToCamera:view.worldToCamera,intrinsics:view.intrinsics,width:atlas.width,height:atlas.height};
    const camera=solveMapCamera(matches,{width,height,prior});
    onCandidate?.({refId:view.id,matches:matches.length,inliers:camera?.inliers||0});
    if (camera) accepted.push({...camera,refId:view.id,width,height,aspect:width/height});
  }
  accepted.sort((a,b)=>b.inliers-a.inliers || a.medianErrorPx-b.medianErrorPx);
  if (!accepted.length) return null;
  const best=accepted[0];
  for (const alternative of accepted.slice(1)) {
    if (alternative.inliers>=best.inliers*.85 && !posesAgree(best,alternative)) return null;
  }
  return best;
}

export function posesAgree(a,b) {
  if (!a || !b || a.center?.length!==3 || b.center?.length!==3) return false;
  const separation=Math.hypot(...a.center.map((v,i)=>v-b.center[i]));
  if (separation>=.30) return false;
  // Compare both forward and horizontal image axes to catch roll or a mirror.
  const p=a.projection,q=b.projection;
  const forward=p[8]*q[8]+p[9]*q[9]+p[10]*q[10];
  if (forward<=.955) return false;
  function rightAxis(m) {
    const cx=m[0]*m[8]+m[1]*m[9]+m[2]*m[10];
    return [m[0]-cx*m[8],m[1]-cx*m[9],m[2]-cx*m[10]];
  }
  const right=rightAxis(p), other=rightAxis(q);
  return right.reduce((sum,v,i)=>sum+v*other[i],0)>.95*Math.hypot(...right)*Math.hypot(...other);
}
