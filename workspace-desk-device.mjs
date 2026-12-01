import * as THREE from './vendor/three/three.module.js';

// The fitted keyboard plane and the screen back meet here. Coordinates are
// in the chair-centred room frame, with the lid's local +Z toward the typist.
const hingePoint = [-.20288239, .85173285, .46425117];
const hingeYaw = 3.055849;
const scannedTilt = 14.0081;
const lidWidth = .329076, lidHeight = .208909;
export const CLOSED_SCREEN_ANGLE = -117.18357;
const fanPoint = [-.169950, .746460, .367588];
const fanYaw = 3.21726728;
const fanWidth = .1044;
const radians = THREE.MathUtils.degToRad;

function roundedPlate(width, height, thickness, radius) {
  const x = width / 2, y = height / 2, r = radius;
  const outline = new THREE.Shape();
  outline.moveTo(-x+r,-y); outline.lineTo(x-r,-y);
  outline.quadraticCurveTo(x,-y,x,-y+r); outline.lineTo(x,y-r);
  outline.quadraticCurveTo(x,y,x-r,y); outline.lineTo(-x+r,y);
  outline.quadraticCurveTo(-x,y,-x,y-r); outline.lineTo(-x,-y+r);
  outline.quadraticCurveTo(-x,-y,-x+r,-y);
  return new THREE.ExtrudeGeometry(outline, {
    depth:thickness, bevelEnabled:false, curveSegments:5
  }).translate(0, 0, -thickness/2);
}

function surface(color, roughness, metalness=0) {
  return new THREE.MeshStandardMaterial({color, roughness, metalness});
}

function mesh(parent, geometry, material, x=0, y=0, z=0) {
  const part = new THREE.Mesh(geometry, material);
  part.position.set(x,y,z);
  parent.add(part);
  return part;
}

function instanceParts(parent, geometry, material, matrices) {
  const parts = new THREE.InstancedMesh(geometry, material, matrices.length);
  matrices.forEach((matrix, index) => parts.setMatrixAt(index, matrix));
  // Each batch owns its geometry. Scene teardown disposes those geometries.
  geometry.addEventListener('dispose', () => parts.dispose());
  parent.add(parts);
}

function cornerPositions(halfWidth, height, halfDepth) {
  const matrices = [];
  for (const x of [-halfWidth, halfWidth]) for (const z of [-halfDepth, halfDepth]) {
    matrices.push(new THREE.Matrix4().makeTranslation(x, height, z));
  }
  return matrices;
}

function makeLid(root, hinge) {
  const metal = surface(0xaeb7bd, .47, .40);
  const graphite = surface(0x192123, .66);
  const housing = mesh(hinge, roundedPlate(lidWidth,lidHeight,.005,.007),
    metal, 0,lidHeight/2,0);
  housing.name = 'lid-shell';
  mesh(hinge, roundedPlate(lidWidth-.0025,lidHeight-.003,.0012,.006),
    graphite, 0,lidHeight/2,.0026);
  // The real display was redacted from the scan. Only its matte glass is represented.
  const display = surface(0x203637, .32, .18);
  const glass = mesh(hinge, roundedPlate(lidWidth-.011,lidHeight-.018,.0008,.0032),
    display, 0,lidHeight/2+.002,.0035);
  glass.name = 'redacted-display';
  mesh(hinge, new THREE.CircleGeometry(.00135,12), surface(0x496565,.26,.24),
    0,lidHeight-.0034,.0034);
  const axle = new THREE.Group();
  axle.position.copy(hinge.position); axle.rotation.y = hingeYaw;
  root.add(axle);
  const barrel = new THREE.CylinderGeometry(.0035,.0035,.037,12);
  for (const x of [-lidWidth*.34, lidWidth*.34]) {
    mesh(axle, barrel, graphite, x).rotation.z = Math.PI/2;
  }
}

function makeFan(fan, rotor) {
  const housing = surface(0x344d45, .60, .17);
  const blade = surface(0x73958c, .48, .2);
  const bolt = surface(0xc3cfca, .44, .51);
  const hub = surface(0x263b34, .64, .20);
  // A 120 mm square housing, scaled together with the room acquisition.
  const frame = new THREE.Shape();
  frame.moveTo(-.055,-.060); frame.lineTo(.055,-.060);
  frame.lineTo(.060,-.055); frame.lineTo(.060,.055); frame.lineTo(.055,.060);
  frame.lineTo(-.055,.060); frame.lineTo(-.060,.055); frame.lineTo(-.060,-.055);
  frame.closePath();
  const opening = new THREE.Path(); opening.absarc(0,0,.053,0,Math.PI*2,true);
  frame.holes.push(opening);
  const border = new THREE.ExtrudeGeometry(frame,{depth:.021,bevelEnabled:false,curveSegments:24});
  border.translate(0,0,-.0105); border.rotateX(-Math.PI/2);
  mesh(fan,border,housing);
  const cap = new THREE.CylinderGeometry(.0035,.0035,.0023,10);
  instanceParts(fan, cap, bolt, cornerPositions(.051, .011, .051));
  const bracket = new THREE.BoxGeometry(.025,.004,.013);
  instanceParts(fan, bracket, housing, cornerPositions(.064, .008, .048));
  // The stationary motor struts sit below the blade plane, on the intake side.
  const strut = new THREE.BoxGeometry(.052, .0025, .004);
  const spokes = [];
  for (let index = 0; index < 4; index++) {
    const bearing = (index + .5) * Math.PI / 2;
    const radius = .029;
    spokes.push(new THREE.Matrix4().makeRotationY(bearing).setPosition(
      radius * Math.cos(bearing), -.008, -radius * Math.sin(bearing)));
  }
  instanceParts(fan, strut, hub, spokes);
  mesh(rotor, new THREE.CylinderGeometry(.014,.014,.012,24),hub);
  const shape = new THREE.Shape();
  shape.moveTo(.009,-.004);
  shape.bezierCurveTo(.022,-.005,.038,-.010,.051,-.004);
  shape.quadraticCurveTo(.052,.005,.046,.013);
  shape.bezierCurveTo(.033,.016,.017,.010,.009,.004);
  shape.closePath();
  const vane = new THREE.ExtrudeGeometry(shape,{depth:.002,bevelEnabled:false,curveSegments:8});
  vane.rotateX(-Math.PI/2);
  const blades = [];
  for (let i=0; i<7; i++) blades.push(new THREE.Matrix4().makeRotationY(i*Math.PI*2/7));
  instanceParts(rotor, vane, blade, blades);
}

export function createDeskDevice() {
  const root = new THREE.Group();
  root.name = 'registered-desk-device';
  const hinge = new THREE.Group();
  hinge.name = 'workstation-lid-hinge';
  hinge.position.fromArray(hingePoint);
  hinge.rotation.order = 'YXZ';
  hinge.rotation.y = hingeYaw;
  const fan = new THREE.Group();
  fan.name = 'virtual-cooling-fan';
  fan.position.fromArray(fanPoint);
  fan.rotation.y = fanYaw;
  fan.scale.setScalar(fanWidth / .12);
  const rotor = new THREE.Group();
  rotor.name = 'workstation-fan-rotor';
  fan.add(rotor);
  root.add(hinge,fan);
  makeLid(root,hinge);
  makeFan(fan,rotor);
  let fanDuty = 0, displayedAngle = scannedTilt;

  function setScreenAngle(degrees) {
    displayedAngle = Number.isFinite(degrees)
      ? THREE.MathUtils.clamp(degrees, CLOSED_SCREEN_ANGLE, 90)
      : scannedTilt;
    hinge.rotation.x = -radians(displayedAngle);
  }
  function setFanDuty(percent) {
    fanDuty = Number.isFinite(percent) ? THREE.MathUtils.clamp(percent,0,100) : 0;
  }
  function advance(seconds) {
    if (fanDuty <= 0 || !Number.isFinite(seconds) || seconds <= 0) return false;
    rotor.rotation.y = (rotor.rotation.y + fanDuty / 100 * 14 * seconds) % (Math.PI*2);
    return true;
  }
  setScreenAngle(null);
  return {root, hinge, fan, rotor, lidWidth, lidHeight, closedAngleDeg:CLOSED_SCREEN_ANGLE, setScreenAngle, setFanDuty, advance,
    get displayedAngle() { return displayedAngle; }, get fanDuty() { return fanDuty; }};
}
