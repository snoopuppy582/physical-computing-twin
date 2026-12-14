import {cleanScan,createInfill} from './workspace-scan-infill.mjs';
import { Group, Mesh, MeshStandardMaterial, BoxGeometry, PlaneGeometry, Vector3, Color, Float32BufferAttribute } from './vendor/three/three.module.js';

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

  for (const cover of data) {
    // The moving screen belongs to the black laptop on the left. The
    // silver laptop beside the books keeps its static privacy panel.
    if (cover.name === 'left_screen') continue;
    const center = new Vector3().fromArray(cover.position).sub(scanOrigin);
    if (Math.hypot(center.x, center.z)*scale > bayRadius) continue;
    const [w,h]=cover.size;
    const panel = new Mesh(new BoxGeometry(w,h,.006),
      new MeshStandardMaterial({color:0x343840,roughness:.41,metalness:.42}));
    // Only reflected light on the privacy glass, no pixels from either display.
    const glass = new PlaneGeometry(w-.014,h-.023,32,8);
    const positions=glass.getAttribute('position'), colors=[];
    const dark = new Color(0x101723), sky = new Color(0x465364);
    for (let i=0;i<positions.count;i++) {
      const t=positions.getX(i)/w+.42*positions.getY(i)/h;
      const glare=.11+.65*Math.exp(-((t+.28)**2)/.045)+.26*(positions.getY(i)/h+.5);
      colors.push(...dark.clone().lerp(sky,glare).toArray());
    }
    glass.setAttribute('color',new Float32BufferAttribute(colors,3));
    const face = new Mesh(glass,new MeshStandardMaterial({vertexColors:true,roughness:.26,metalness:.16}));
    face.position.set(0,.004,.0033);
    panel.add(face);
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
  const cutaway = dyno.dynoBlock({gsplat:dyno.Gsplat}, {gsplat:dyno.Gsplat}, ({gsplat}) => {
    const {center, y, opacity} = dyno.splitGsplat(gsplat).outputs;
    const depth = dyno.dot(center, cutDirection);
    const foreground = dyno.smoothstep(cutDepth, dyno.add(cutDepth, number(.09)), depth);
    const aboveFloor = dyno.smoothstep(number(.08), number(.14), y);
    const alpha = dyno.mul(opacity, dyno.sub(number(1), dyno.mul(foreground, aboveFloor)));
    return {gsplat: dyno.combineGsplat({gsplat, opacity:dyno.mul(alpha,dyno.step(y,number(1.54/scale)))})};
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
  let covers, infill;
  try {
    await Promise.all([room.initialized, chair.initialized]);
    signal?.throwIfAborted();
    room.name = 'Room scan without chair';
    chair.name = 'Separated chair';
    covers = createScreenCovers(placement.screenCovers);
    fixed.add(room, covers);
    align(fixed);
    align(chair);
    fixed.updateMatrix();
    cleanScan(room,fixed.matrix,device);
    cleanScan(chair,fixed.matrix,device,true);
    infill=createInfill();
    // The backing geometry uses world metres under the same movable parents.
    for (const [object,parent] of [[infill.fixed,fixed],[infill.chair,chair]]) {
      object.applyMatrix4(fixed.matrix.clone().invert());
      parent.add(object);
    }
    spark = new RoomRenderer({renderer, onDirty:() => { if (!retiring) onDirty(); },
      blurAmount:.2, minAlpha:1/255, enableLod:false, enableDriveLod:false});
    return {fixed, chair, spark, updateCutaway, containsVisiblePoint, dispose};
  } catch (error) {
    dispose();
    throw error;
  }
  function containsVisiblePoint(worldPoint) {
    // Match the midpoint of the static scan's 9 cm cutaway fade.
    fixed.worldToLocal(localPoint.copy(worldPoint));
    return fixed.visible && (Math.abs(worldPoint.y-.67)<.025 ||
      (room.visible && localPoint.y <= 1.54/scale &&
        (localPoint.y <= .11 || localPoint.dot(cutDirection.value) <= cutDepth.value + .045)));
  }
  function updateCutaway(camera, target, view) {
    // For the two face-on posture views, cutting through the table would
    // leave isolated pixels and floating equipment in front of the hands.
    fixed.visible = view !== 'front' && view !== 'mirror' && view !== 'side';
    const closeup = view === 'laptop' || view === 'fan';
    // Only the continuous desktop is needed behind the close-ups. Avoid
    // sorting an invisible room on every animation frame of the impeller.
    spark.visible = room.visible = covers.visible = fixed.visible && !closeup;
    if (!fixed.visible) return;
    direction.subVectors(camera.position, target).setY(0).normalize();
    infill.update(closeup);
    if (closeup) return;
    const backLeft = Math.min(1, Math.max(0, -direction.z*2)) * Math.min(1, Math.max(0, -direction.x*2));
    // The reverse angle sees the thin scanned edge of the keyboard in
    // front of the torso. Retreat past that edge onto the solid desk.
    const front = Math.min(1,Math.max(0,(direction.z-.22)/.55));
    const offset = .29 + .57 * backLeft - .64 * front*front*(3-2*front);
    direction.applyAxisAngle(up, -scanAngle).multiplyScalar(scale);
    if (cutDirection.value.distanceToSquared(direction) < 1e-7 && Math.abs(cutDepth.value-offset) < .001) return;
    cutDirection.value.copy(direction);
    cutDepth.value = offset;
    for (const panel of covers.children) panel.visible = panel.position.dot(direction) < offset;
    room.updateVersion();
  }
  function dispose() {
    if (retiring) return released;
    retiring = true;
    fixed.removeFromParent();
    chair.removeFromParent();
    spark?.removeFromParent();
    function releaseResources() {
      infill?.dispose();
      spark?.dispose();
      room.dispose();
      chair.dispose();
      if (covers) {
        covers.traverse(mesh=>{ mesh.geometry?.dispose(); mesh.material?.dispose(); });
      }
    }
    released = Promise.allSettled([...pendingSorts]).then(releaseResources);
    return released;
  }
}
