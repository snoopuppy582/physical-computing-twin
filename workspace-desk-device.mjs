import * as THREE from './vendor/three/three.module.js';
import { createV10 } from './workspace-v10.mjs';

// Chair-centred world coordinates, +X to the seated user's left and +Y up.
// The hinge is the intersection of the *left* redacted screen and black
// keyboard planes. The laptop's approximate 33 cm width sets the case size.
// The remaining dimensions and the covered pad internals are estimates.
const hingePoint = [.14641, .78487, .49335];
const hingeYaw = 3.21726728;
const scannedTilt = 20.02077;
const lidWidth = .33, lidHeight = .219;
const deckTilt = 9.85;
export const CLOSED_SCREEN_ANGLE = -90 - deckTilt;
// The front display was observed at (.149, .710, .253) in the room scan.
// The rotor is hidden underneath the laptop. Its centre is inferred.
const fanPoint = [.156, .723, .375];
const fanYaw = 3.202;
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

function makeLid(hinge) {
  const metal = surface(0x272e36, .48, .32);
  const graphite = surface(0x192123, .66);
  const housing = mesh(hinge, roundedPlate(lidWidth,lidHeight,.005,.007),
    metal, 0,lidHeight/2,0);
  housing.name = 'lid-shell';
  mesh(hinge, roundedPlate(lidWidth-.0025,lidHeight-.003,.0012,.006),
    graphite, 0,lidHeight/2,.0026);
  // The thermal panel sits just above this glass, never on the scanned pixels.
  const display = surface(0x203637, .32, .18);
  display.emissive.setHex(0x081113);
  const glass = mesh(hinge, roundedPlate(lidWidth-.011,lidHeight-.018,.0008,.0032),
    display, 0,lidHeight/2+.002,.0035);
  glass.name = 'redacted-display';
  mesh(hinge, new THREE.CircleGeometry(.00135,12), surface(0x496565,.26,.24),
    0,lidHeight-.0034,.0034);
  const barrel = new THREE.CylinderGeometry(.0045,.0045,.045,16);
  for (const x of [-lidWidth*.36, lidWidth*.36]) {
    mesh(hinge, barrel, graphite, x).rotation.z = Math.PI/2;
  }
}

// A rigid, opaque keyboard replaces the incomplete captured palm rest. It
// shares its transform with the click target and with the closed lid.
function makeDeck() {
  const deck = new THREE.Group();
  deck.name = 'black-laptop-base';
  deck.rotation.set(radians(deckTilt), hingeYaw, 0, 'YXZ');
  deck.position.set(0,-.011,lidHeight/2).applyQuaternion(deck.quaternion)
    .add(new THREE.Vector3(...hingePoint));
  const shell = surface(0x2c3139,.58,.38);
  const graphite = surface(0x13191e,.76,.12);
  const face = surface(0x343941,.48,.30);
  const plate = (w,d,h,r,mat,y,z) => {
    const part = mesh(deck,roundedPlate(w,d,h,r),mat,0,y,z);
    part.rotation.x = -Math.PI/2;
    return part;
  };
  plate(lidWidth,lidHeight,.012,.006,shell,0,0);
  plate(lidWidth-.006,lidHeight-.005,.005,.005,graphite,-.007,0);
  plate(.307,.11,.0007,.003,graphite,.0062,-.03);
  plate(.103,.059,.0008,.003,graphite,.0063,.066);
  plate(.100,.056,.0008,.002,face,.0067,.066);
  // Single instanced key bank with a wider space, shift and return.
  const keys = [], matrix = new THREE.Matrix4();
  const rows = [
    [1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],
    [1,1,1,1,1,1,1,1,1,1,1,1,1,1,2],
    [1.5,1,1,1,1,1,1,1,1,1,1,1,1,1,1.5],
    [1.8,1,1,1,1,1,1,1,1,1,1,1,1,2.2],
    [2.3,1,1,1,1,1,1,1,1,1,1,1.7,1,1],
    [1.25,1,1,1,5.5,1,1,1.25,1,1,1]
  ];
  for (const [row, widths] of rows.entries()) {
    let x = -.15;
    const unit = .30 / widths.reduce((sum, n) => sum + n, 0);
    for (const units of widths) {
      const w = units * unit;
      keys.push(matrix.makeScale(w-.0019,.0014,.0154)
        .setPosition(x+w*.5,.0073,-.074+row*.0176).clone());
      x += w;
    }
  }
  const keycaps = new THREE.InstancedMesh(new THREE.BoxGeometry(),face,keys.length);
  keys.forEach((key,i) => keycaps.setMatrixAt(i,key));
  keycaps.geometry.addEventListener('dispose', () => keycaps.dispose());
  deck.add(keycaps);
  mesh(deck,new THREE.BoxGeometry(.021,.0006,.0016),
    new THREE.MeshBasicMaterial({color:0x6bd4be}),.131,.0063,-.094);
  // Side sections between the inclined laptop and the pad's cooling duct.
  const section = new THREE.Shape();
  section.moveTo(-.098,-.008); section.lineTo(.098,-.008);
  section.lineTo(.098,-.024); section.lineTo(-.098,-.039);
  section.closePath();
  const support = new THREE.ExtrudeGeometry(section,{depth:.018,bevelEnabled:false});
  support.translate(0,0,-.009);
  for (const x of [-.132,.132]) mesh(deck,support,graphite,x).rotation.y=-Math.PI/2;
  return deck;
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
  const rotor = new THREE.Group();
  rotor.name = 'workstation-fan-rotor';
  fan.add(rotor);
  const deck = makeDeck();
  root.add(hinge,fan,deck);
  makeLid(hinge);
  const v10 = createV10({root,hinge,fan,rotor,lidWidth,lidHeight});
  const {setTemperatures, dispose} = v10;
  function setView(view) {
    const equipment = view !== 'mirror' && view !== 'front';
    fan.visible = equipment;
    hinge.visible = deck.visible = equipment && view !== 'fan';
  }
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
  return {root, hinge, fan, rotor, deck, lidWidth, lidHeight, closedAngleDeg:CLOSED_SCREEN_ANGLE,
    setScreenAngle, setFanDuty, setView, setTemperatures, advance, dispose,
    get displayedAngle() { return displayedAngle; }, get fanDuty() { return fanDuty; }};
}
