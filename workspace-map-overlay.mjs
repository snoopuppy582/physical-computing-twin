import * as THREE from './vendor/three/three.module.js';
import {jointIDs} from './workspace-map-pose.mjs';

// The map matcher publishes joints in the same +Y-up frame as the split scan.
const bones = [[0,2],[0,5],[2,7],[5,8],[11,12],[11,13],[13,15],[12,14],[14,16],
  [11,23],[12,24],[23,24]];

export function createMapOverlay() {
  const root = new THREE.Group();
  root.name = 'Home scan triangulated joints';
  const dots = new THREE.InstancedMesh(new THREE.SphereGeometry(.017,10,8),
    new THREE.MeshBasicMaterial({color:0xffc468, transparent:true, toneMapped:false, depthTest:false, depthWrite:false}), jointIDs.length);
  const geometry = new THREE.BufferGeometry();
  const positions = new THREE.Float32BufferAttribute(new Float32Array(bones.length*6),3);
  positions.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position',positions);
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
    color:0xffdc9a, transparent:true, toneMapped:false, depthTest:false, depthWrite:false}));
  dots.frustumCulled = lines.frustumCulled = false;
  lines.renderOrder = 100;
  dots.renderOrder = 101;
  dots.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const translation = new THREE.Matrix4();
  root.add(lines, dots);
  function setJoints(valid = new Map()) {
    dots.count = 0;
    for (const point of valid.values()) {
      dots.setMatrixAt(dots.count++, translation.makeTranslation(point.x,point.y,point.z));
    }
    dots.instanceMatrix.needsUpdate = true;
    let vertex = 0;
    for (const [i,j] of bones) {
      const a = valid.get(i), b = valid.get(j);
      if (!a || !b) continue;
      positions.setXYZ(vertex++,a.x,a.y,a.z);
      positions.setXYZ(vertex++,b.x,b.y,b.z);
    }
    positions.needsUpdate = true;
    geometry.setDrawRange(0,vertex);
    root.visible = dots.count > 0;
    return dots.count;
  }
  setJoints();
  return {root, setJoints, dispose() { dots.dispose(); }};
}
