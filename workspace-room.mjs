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
    // The scan also caught a workstation across the room. Only the two
    // monitors in this desk bay belong in its local cutaway.
    const center = new Vector3().fromArray(cover.position).sub(scanOrigin);
    if (Math.hypot(center.x, center.z)*scale > bayRadius) continue;
    const panel = new Mesh(new PlaneGeometry(...cover.size), material);
    panel.position.copy(center);
    panel.quaternion.fromArray(cover.quaternion);
    covers.add(panel);
  }
  return covers;
}

export async function loadWorkstationScan({renderer, onDirty}) {
  const {SparkRenderer, SplatMesh, dyno} = await import('./vendor/spark/spark.module.js');
  const cutDirection = dyno.dynoVec3(new Vector3());
  const cutDepth = dyno.dynoFloat(1);
  const number = value => dyno.dynoConst('float', value);
  const cutaway = dyno.dynoBlock({gsplat:dyno.Gsplat}, {gsplat:dyno.Gsplat}, ({gsplat}) => {
    const {center, y, opacity} = dyno.splitGsplat(gsplat).outputs;
    const depth = dyno.dot(center, cutDirection);
    const foreground = dyno.smoothstep(cutDepth, dyno.add(cutDepth, number(.09)), depth);
    const aboveFloor = dyno.smoothstep(number(.08), number(.14), y);
    const alpha = dyno.mul(opacity, dyno.sub(number(1), dyno.mul(foreground, aboveFloor)));
    return {gsplat: dyno.combineGsplat({gsplat, opacity:alpha})};
  });
  const room = new SplatMesh({url: new URL('room-no-chair.spz', assets).href,
    objectModifier:cutaway, editable:false, raycastable:false});
  const chair = new SplatMesh({url: new URL('chair.spz', assets).href, editable:false, raycastable:false});
  const fixed = new Group();
  const direction = new Vector3();
  let spark;
  let covers;
  try {
    const manifest = fetch(new URL('scene.json', assets)).then(response => {
      if (!response.ok) throw new Error('Room manifest unavailable');
      return response.json();
    });
    const [ , , placement] = await Promise.all([room.initialized, chair.initialized, manifest]);
    room.name = 'Room scan without chair';
    chair.name = 'Separated chair';
    covers = createScreenCovers(placement.screenCovers);
    fixed.add(room, covers);
    align(fixed);
    align(chair);
    spark = new SparkRenderer({renderer, onDirty});
    return {fixed, chair, spark, updateCutaway, dispose};
  } catch (error) {
    dispose();
    throw error;
  }
  function updateCutaway(camera, target) {
    // Slice only the part of the static scan in front of the subject.
    // The moving body, hands and chair stay whole even in the webcam view.
    direction.subVectors(camera.position, target).setY(0).normalize();
    const backLeft = Math.min(1, Math.max(0, -direction.z*2)) * Math.min(1, Math.max(0, -direction.x*2));
    const offset = .16 + .64 * backLeft;
    direction.applyAxisAngle(up, -scanAngle).multiplyScalar(scale);
    if (cutDirection.value.distanceToSquared(direction) < 1e-7 && Math.abs(cutDepth.value-offset) < .001) return;
    cutDirection.value.copy(direction);
    cutDepth.value = offset;
    for (const panel of covers.children) panel.visible = panel.position.dot(direction) < offset;
    room.updateVersion();
  }
  function dispose() {
    fixed.removeFromParent();
    chair.removeFromParent();
    spark?.removeFromParent();
    spark?.dispose();
    room.dispose();
    chair.dispose();
    if (covers) {
      for (const mesh of covers.children) mesh.geometry.dispose();
      covers.children[0]?.material.dispose();
    }
  }
}
