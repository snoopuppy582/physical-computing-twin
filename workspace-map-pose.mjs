import {Vector3} from './vendor/three/three.module.js';

export const jointIDs = [0,2,5,7,8,11,12,13,14,15,16,23,24,25,26,27,28];
const posePairs = [[11,12],[11,13],[12,14],[13,15],[14,16]];

export function mapPoints(joints = []) {
  const points = new Map();
  for (const p of joints) {
    if (p && jointIDs.includes(p.i) && p.views >= 2 && [p.x,p.y,p.z].every(Number.isFinite)) {
      const point=new Vector3(p.x,p.y,p.z);
      if(p.i===16 && Array.isArray(p.sources))point.sources=p.sources;
      points.set(p.i,point);
    }
  }
  return points;
}

export function mapDirection(points, start, end) {
  const a = points?.get(start), b = points?.get(end);
  if (!a || !b) return null;
  const offset = b.clone().sub(a);
  return offset.lengthSq() > .0001 ? offset.normalize() : null;
}

export function mapDrivesBody(points) {
  return posePairs.some(([a,b]) => mapDirection(points,a,b));
}

// Never subtract a camera-relative landmark from a point in the room map.
export function coherentPoints(points, indices, frontPoint) {
  const allMapped = points && indices.every(i => points.has(i));
  return indices.map(i => allMapped ? points.get(i) : frontPoint(i));
}
