import { DoubleSide, Euler, Group, MathUtils, Mesh, MeshBasicMaterial, PlaneGeometry, Vector3 } from './vendor/three/three.module.js';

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
    // This lid was erased when the public SPZ was made. Its articulated
    // replacement is in world coordinates and stays with the keyboard.
    if (cover.name === 'middle_screen') continue;
    const center = new Vector3().fromArray(cover.position).sub(scanOrigin);
    if (Math.hypot(center.x, center.z)*scale > bayRadius) continue;
    const panel = new Mesh(new PlaneGeometry(...cover.size), material);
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
  const folded = dyno.dynoFloat(0);
  // In the folded position splats from the photographed keys can protrude
  // through the thin metal lid. Mask the key surface inside its footprint.
  const deckRotation = new Euler(-MathUtils.degToRad(device.closedAngleDeg), device.hinge.rotation.y, 0, 'YXZ');
  const scanAxis = (x,y,z) => dyno.dynoVec3(new Vector3(x,y,z)
    .applyEuler(deckRotation).applyAxisAngle(up,-scanAngle).multiplyScalar(scale));
  const cross = scanAxis(1,0,0), along = scanAxis(0,1,0), normal = scanAxis(0,0,1);
  const keyboard = dyno.dynoVec3(new Vector3(0,device.lidHeight/2,0)
    .applyEuler(deckRotation).add(device.hinge.position).applyAxisAngle(up,-scanAngle).divideScalar(scale));
  const cutaway = dyno.dynoBlock({gsplat:dyno.Gsplat}, {gsplat:dyno.Gsplat}, ({gsplat}) => {
    const {center, y, opacity} = dyno.splitGsplat(gsplat).outputs;
    const depth = dyno.dot(center, cutDirection);
    const foreground = dyno.smoothstep(cutDepth, dyno.add(cutDepth, number(.09)), depth);
    const aboveFloor = dyno.smoothstep(number(.08), number(.14), y);
    const alpha = dyno.mul(opacity, dyno.sub(number(1), dyno.mul(foreground, aboveFloor)));
    const delta = dyno.sub(center,keyboard);
    const within = (axis, limit) => dyno.step(dyno.abs(dyno.dot(delta,axis)),number(limit));
    const keys = dyno.mul(within(cross,device.lidWidth/2+.002),
      dyno.mul(within(along,device.lidHeight/2+.002),within(normal,.018)));
    const unobstructed = dyno.sub(number(1),dyno.mul(keys,folded));
    return {gsplat: dyno.combineGsplat({gsplat, opacity:dyno.mul(alpha,dyno.mul(unobstructed,dyno.step(y,ceiling)))})};
  });
  const room = new SplatMesh({fileBytes:fixedBytes, fileName:'room-no-chair.spz',
    objectModifier:cutaway, editable:false, raycastable:false});
  const chair = new SplatMesh({fileBytes:chairBytes, fileName:'chair.spz', editable:false, raycastable:false});
  const fixed = new Group();
  const direction = new Vector3();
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
    return {fixed, chair, spark, updateCutaway, dispose};
  } catch (error) {
    dispose();
    throw error;
  }
  function updateCutaway(camera, target, view) {
    // Slice only the part of the static scan in front of the subject.
    // The moving body, hands and chair stay whole even in the webcam view.
    direction.subVectors(camera.position, target).setY(0).normalize();
    const backLeft = Math.min(1, Math.max(0, -direction.z*2)) * Math.min(1, Math.max(0, -direction.x*2));
    const closeup = view === 'laptop' || view === 'fan';
    const offset = closeup ? target.dot(direction) + (view === 'fan' ? .115 : .22) : .16 + .64 * backLeft;
    const ceilingY = view === 'fan' ? (device.fan.position.y + .011) / scale : 10;
    const keyMask = MathUtils.clamp((device.closedAngleDeg + 4 - device.displayedAngle) / 4,0,1);
    direction.applyAxisAngle(up, -scanAngle).multiplyScalar(scale);
    if (cutDirection.value.distanceToSquared(direction) < 1e-7 && Math.abs(cutDepth.value-offset) < .001
      && ceiling.value === ceilingY && folded.value === keyMask) return;
    cutDirection.value.copy(direction);
    cutDepth.value = offset;
    ceiling.value = ceilingY;
    folded.value = keyMask;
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
