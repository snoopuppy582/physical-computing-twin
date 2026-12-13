import { DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, Vector3 } from './vendor/three/three.module.js';

// Both SPZ files are centred on the same point, at floor level under the
// original chair column. The 3D person's forward axis points toward the desk.
const scanOrigin = new Vector3(-1.25022398, -1.218, .912797405);
const scanAngle = 2.1421338066;
const scale = .87;
const assets = new URL('./assets/desk/', import.meta.url);
const up = new Vector3(0, 1, 0);
const bayRadius = 1.6;

function align(object) {
  object.rotation.y = scanAngle;
  object.scale.setScalar(scale);
}

function createScreenCovers(data) {
  const covers = new Group();
  covers.name = 'Redacted laptop and monitor screens';
  const material = new MeshBasicMaterial({color: '#25302f', side: DoubleSide});
  for (const cover of data) {
    // The moving screen belongs to the black laptop on the left. The
    // silver laptop beside the books keeps its static privacy panel.
    if (cover.name === 'left_screen') continue;
    const center = new Vector3().fromArray(cover.position).sub(scanOrigin);
    if (Math.hypot(center.x, center.z)*scale > bayRadius) continue;
    const panel = new Mesh(new PlaneGeometry(...cover.size), material);
    panel.name = cover.name;
    panel.position.copy(center);
    panel.quaternion.fromArray(cover.quaternion);
    covers.add(panel);
  }
  return covers;
}

export async function loadWorkstationScan({renderer, onDirty, device, signal}) {
  signal?.throwIfAborted();
  async function readAsset(name, json = false) {
    const response = await fetch(new URL(name,assets), {signal});
    if (!response.ok) throw new Error('Room scan unavailable');
    return json ? response.json() : new Uint8Array(await response.arrayBuffer());
  }
  const [{SparkRenderer, SplatMesh, dyno}, fixedBytes, chairBytes, placement] = await Promise.all([
    import('./vendor/spark/spark.module.js'), readAsset('room-no-chair.spz?v=clean1'),
    readAsset('chair.spz?v=clean1'), readAsset('scene.json',true)]);
  signal?.throwIfAborted();
  const cutDirection = dyno.dynoVec3(new Vector3());
  const cutDepth = dyno.dynoFloat(1);
  const number = value => dyno.dynoConst('float', value);
  const ceiling = dyno.dynoFloat(10);
  // Keep the scan immutable. Only the left laptop and pad are replaced.
  // Dot products against scan-space axes give distances in world metres.
  const localAxis = (x,y,z) => dyno.dynoVec3(new Vector3(x,y,z)
    .applyQuaternion(device.fan.quaternion).applyAxisAngle(up,-scanAngle).multiplyScalar(scale));
  const across = localAxis(1,0,0), along = localAxis(0,0,1);
  const padCenter = dyno.dynoVec3(device.fan.position.clone().applyAxisAngle(up,-scanAngle).divideScalar(scale));
  const cutaway = dyno.dynoBlock({gsplat:dyno.Gsplat}, {gsplat:dyno.Gsplat}, ({gsplat}) => {
    const {center, y, opacity} = dyno.splitGsplat(gsplat).outputs;
    const depth = dyno.dot(center, cutDirection);
    const foreground = dyno.smoothstep(cutDepth, dyno.add(cutDepth, number(.09)), depth);
    const aboveFloor = dyno.smoothstep(number(.08), number(.14), y);
    const alpha = dyno.mul(opacity, dyno.sub(number(1), dyno.mul(foreground, aboveFloor)));
    const delta = dyno.sub(center,padCenter);
    const within = (axis, limit) => dyno.step(dyno.abs(dyno.dot(delta,axis)),number(limit));
    const onDevice = dyno.mul(dyno.step(number(.678/scale),y),
      dyno.mul(within(across,.185),within(along,.153)));
    const mask = dyno.mul(dyno.sub(number(1),onDevice),dyno.step(y,ceiling));
    return {gsplat: dyno.combineGsplat({gsplat, opacity:dyno.mul(alpha,mask)})};
  });
  const room = new SplatMesh({fileBytes:fixedBytes, fileName:'room-no-chair.spz',
    objectModifier:cutaway, editable:false, raycastable:false});
  const chair = new SplatMesh({fileBytes:chairBytes, fileName:'chair.spz', editable:false, raycastable:false});
  const fixed = new Group();
  const direction = new Vector3(), localPoint = new Vector3();
  let spark, retiring = false, released;
  const pendingSorts = new Set();
  // Spark also starts sorts internally (after a GPU readback or timeout).
  // Its worker rejects outstanding jobs if dispose() terminates it mid-sort.
  class RoomRenderer extends SparkRenderer {
    async driveSort(...args) {
      if (retiring) return;
      const work = super.driveSort(...args);
      pendingSorts.add(work);
      try { await work; } finally { pendingSorts.delete(work); }
    }
    updateInternal(options) {
      return retiring ? Promise.resolve() : super.updateInternal(options);
    }
  }
  let covers;
  try {
    await Promise.all([room.initialized, chair.initialized]);
    signal?.throwIfAborted();
    room.name = 'Room scan without chair';
    chair.name = 'Separated chair';
    covers = createScreenCovers(placement.screenCovers);
    fixed.add(room, covers);
    align(fixed);
    align(chair);
    spark = new RoomRenderer({renderer, onDirty:() => { if (!retiring) onDirty(); },
      enableLod:false, enableDriveLod:false});
    return {fixed, chair, spark, updateCutaway, containsVisiblePoint, dispose};
  } catch (error) {
    dispose();
    throw error;
  }
  function containsVisiblePoint(worldPoint) {
    // Match the midpoint of the static scan's 9 cm cutaway fade.
    fixed.worldToLocal(localPoint.copy(worldPoint));
    return fixed.visible && localPoint.y <= ceiling.value && localPoint.dot(cutDirection.value) <= cutDepth.value + .045;
  }
  function updateCutaway(camera, target, view) {
    // For the two face-on posture views, cutting through the table would
    // leave isolated pixels and floating equipment in front of the hands.
    fixed.visible = view !== 'front' && view !== 'mirror' && view !== 'side';
    if (!fixed.visible) return;
    direction.subVectors(camera.position, target).setY(0).normalize();
    const backLeft = Math.min(1, Math.max(0, -direction.z*2)) * Math.min(1, Math.max(0, -direction.x*2));
    const closeup = view === 'laptop' || view === 'fan';
    const offset = closeup ? target.dot(direction) + (view === 'fan' ? .20 : .30) : .24 + .56 * backLeft;
    const ceilingY = (view === 'fan' ? .677 : view === 'laptop' ? 1.15 : 1.54) / scale;
    direction.applyAxisAngle(up, -scanAngle).multiplyScalar(scale);
    if (cutDirection.value.distanceToSquared(direction) < 1e-7 && Math.abs(cutDepth.value-offset) < .001
      && ceiling.value === ceilingY) return;
    cutDirection.value.copy(direction);
    cutDepth.value = offset;
    ceiling.value = ceilingY;
    for (const panel of covers.children) panel.visible = view !== 'fan' && panel.position.dot(direction) < offset;
    room.updateVersion();
  }
  function dispose() {
    if (retiring) return released;
    retiring = true;
    fixed.removeFromParent();
    chair.removeFromParent();
    spark?.removeFromParent();
    function releaseResources() {
      spark?.dispose();
      room.dispose();
      chair.dispose();
      if (covers) {
        for (const mesh of covers.children) mesh.geometry.dispose();
        covers.children[0]?.material.dispose();
      }
    }
    released = Promise.allSettled([...pendingSorts]).then(releaseResources);
    return released;
  }
}
