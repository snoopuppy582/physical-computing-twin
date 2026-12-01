import {
  BackSide, Color, CylinderGeometry, DynamicDrawUsage, Group, InstancedMesh,
  Matrix4, Mesh, MeshBasicMaterial, Object3D, SphereGeometry, TorusGeometry, Vector3
} from './vendor/three/three.module.js';

// The two arm colors match the mirrored camera overlay. The seated legs are a
// reference pose, so keep them visually separate from the tracked upper body.
const colors = { spine: 0xe9f0ed, left: 0x57f2bf, right: 0xffc75e, legs: 0x99aab1 };
const outline = 0x192b33;
const up = new Vector3(0, 1, 0);
const segments = [];
function chain(names, color, radius) {
  for (let i = 1; i < names.length; i++) {
    segments.push({from: names[i - 1], to: names[i], color, radius});
  }
}
chain(['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head'], colors.spine, .014);
chain(['LeftArm', 'LeftShoulder', 'RightShoulder', 'RightArm'], colors.spine, .012);
chain(['LeftEye', 'RightEye'], colors.spine, .0065);
chain(['LeftUpLeg', 'Hips', 'RightUpLeg'], colors.legs, .014);
for (const side of ['Left', 'Right']) {
  const armColor = colors[side.toLowerCase()];
  const names = (...parts) => parts.map(part => side + part);
  chain(names('Arm', 'ForeArm', 'Hand'), armColor, .015);
  chain(names('Hand', 'HandIndex1', 'HandIndex3'), armColor, .007);
  chain(names('Hand', 'HandPinky1', 'HandPinky3'), armColor, .006);
  chain(names('HandIndex1', 'HandPinky1'), armColor, .005);
  chain(names('UpLeg', 'Leg', 'Foot', 'ToeBase'), colors.legs, .013);
}

export function createSkeletonView(model, parent) {
  const group = new Group();
  group.name = 'Articulated skeleton';
  group.visible = false;
  parent.add(group);
  const bones = new Map(), surfaces = new Map();
  model.traverse(node => {
    if (node.isBone) bones.set(node.name, node);
    if (node.isMesh) surfaces.set(node, node.visible);
  });
  const jointSpecs = new Map();
  for (const {from, to, radius, color} of segments) {
    for (const name of [from, to]) {
      if (radius >= (jointSpecs.get(name)?.radius ?? 0)) jointSpecs.set(name, {radius, color});
    }
  }
  const joints = [...jointSpecs].map(([name, {radius, color}]) =>
    ({name, bone: bones.get(name), radius: radius * 1.48, color, point: new Vector3()}));
  const byName = new Map(joints.map(j => [j.name, j]));
  const rods = segments.map(s => ({...s, start: byName.get(s.from), end: byName.get(s.to)}));
  const fill = new MeshBasicMaterial({toneMapped: false});
  const border = new MeshBasicMaterial({color: outline, side: BackSide, toneMapped: false});
  const jointGeometry = new SphereGeometry(1, 14, 10);
  const rodGeometry = new CylinderGeometry(.71, 1, 1, 10);
  function instances(name, geometry, material, entries, colored) {
    const mesh = new InstancedMesh(geometry, material, entries.length);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    if (colored) entries.forEach((entry, i) => mesh.setColorAt(i, new Color(entry.color)));
    group.add(mesh);
    return mesh;
  }
  const markers = instances('Joint centers', jointGeometry, fill, joints, true);
  const markerEdges = instances('Joint outlines', jointGeometry, border, joints, false);
  const links = instances('Bones', rodGeometry, fill, rods, true);
  const linkEdges = instances('Bone outlines', rodGeometry, border, rods, false);

  // Two open oval hoops show the actual head rotation, including when seen
  // sideways. The offset fits the Head origin (base of skull) of this MPFB rig.
  const head = new Group(), skull = new Group();
  head.matrixAutoUpdate = false;
  group.add(head);
  head.add(skull);
  skull.position.set(0, .088, .033);
  const hoopGeometry = new TorusGeometry(1, .058, 8, 44);
  const hoopEdgeGeometry = new TorusGeometry(1, .084, 8, 44);
  const hoopMaterial = new MeshBasicMaterial({color: colors.spine, toneMapped: false});
  for (const yaw of [0, Math.PI / 2]) {
    const hoop = new Mesh(hoopGeometry, hoopMaterial);
    hoop.rotation.y = yaw;
    hoop.scale.set(.075, .105, .075);
    const edge = new Mesh(hoopEdgeGeometry, border);
    edge.rotation.copy(hoop.rotation);
    edge.scale.copy(hoop.scale);
    skull.add(hoop, edge);
  }

  const inverseParent = new Matrix4();
  const pose = new Object3D(), delta = new Vector3();
  function update() {
    if (!group.visible || !parent.visible) return;
    // Bones and the glyphs are siblings under the moving chair's person root.
    // Undo its world transform once so both follow that root exactly once.
    model.updateWorldMatrix(true, true);
    inverseParent.copy(parent.matrixWorld).invert();
    for (const [i, j] of joints.entries()) {
      j.point.setFromMatrixPosition(j.bone.matrixWorld).applyMatrix4(inverseParent);
      pose.position.copy(j.point);
      pose.quaternion.identity();
      pose.scale.setScalar(j.radius);
      pose.updateMatrix();
      markers.setMatrixAt(i, pose.matrix);
      pose.scale.setScalar(j.radius + .0028);
      pose.updateMatrix();
      markerEdges.setMatrixAt(i, pose.matrix);
    }
    for (const [i, rod] of rods.entries()) {
      delta.subVectors(rod.end.point, rod.start.point);
      const length = delta.length();
      pose.position.copy(rod.start.point).addScaledVector(delta, .5);
      pose.quaternion.setFromUnitVectors(up, delta.normalize());
      pose.scale.set(rod.radius, length, rod.radius);
      pose.updateMatrix();
      links.setMatrixAt(i, pose.matrix);
      pose.scale.set(rod.radius + .0023, length, rod.radius + .0023);
      pose.updateMatrix();
      linkEdges.setMatrixAt(i, pose.matrix);
    }
    for (const batch of [markers, markerEdges, links, linkEdges]) batch.instanceMatrix.needsUpdate = true;
    head.matrix.multiplyMatrices(inverseParent, bones.get('Head').matrixWorld);
    head.matrixWorldNeedsUpdate = true;
  }
  function setMode(mode) {
    if (mode !== 'human' && mode !== 'skeleton') return;
    group.visible = mode === 'skeleton';
    for (const [surface, visible] of surfaces) surface.visible = visible && !group.visible;
    update();
  }
  function dispose() {
    setMode('human');
    group.removeFromParent();
    for (const batch of [markers, markerEdges, links, linkEdges]) batch.dispose();
    for (const resource of [jointGeometry, rodGeometry, hoopGeometry, hoopEdgeGeometry, fill, border, hoopMaterial]) resource.dispose();
  }
  return {setMode, update, dispose};
}
