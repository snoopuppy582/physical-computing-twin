import * as THREE from './vendor/three/three.module.js';
import { contact, printLayer } from './workspace-surface.mjs';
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
  const metal = surface(0xdfe1e2, .37, .27);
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
  printLayer(hinge,'chin-mark',.033,.008,0,.005,.00338,ctx => {
    ctx.font = 'italic 900 6px Arial';
    ctx.fillStyle = '#a9a9af';
    ctx.fillText('msi',0,0);
  });
  printLayer(hinge,'lid-badge',.042,.048,0,.124,-.00257,ctx => {
    ctx.strokeStyle = ctx.fillStyle = '#949aa0';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(0,-17); ctx.lineTo(15,-13); ctx.quadraticCurveTo(16,9,0,18);
    ctx.quadraticCurveTo(-16,9,-15,-13); ctx.closePath(); ctx.stroke();
    ctx.font = 'italic 900 11px Arial'; ctx.fillText('msi',0,-2);
  },0,Math.PI);
  // The breakout and both cable runs are attached to the actual moving lid.
  const sensor = new THREE.Group();
  sensor.name = 'lid-imu-mount';
  hinge.add(sensor);
  const tape = surface(0x151617,.58), vinyl = surface(0x37373b,.31);
  const patch = (w,h,t,x,y,z,mat,angle=0) => {
    const part = mesh(sensor,roundedPlate(w,h,t,.0008),mat,x,y,z);
    part.rotation.z = angle;
    return part;
  };
  patch(.057,.038,.0006,.133,.198,-.0029,tape,.037);
  patch(.047,.023,.004,.138,.208,-.0054,vinyl);
  patch(.028,.025,.0007,.134,.207,-.0078,tape,-.042);
  patch(.016,.018,.0014,.111,.206,-.0042,surface(0x346699,.43));
  patch(.005,.005,.001,.112,.206,-.0054,tape);
  const pads = surface(0xcab88a,.35,.6);
  for (let i=0;i<6;i++) mesh(sensor,new THREE.CylinderGeometry(.00065,.00065,.00055,8),
    pads,.105+i*.0024,.199,-.0051).rotation.x = Math.PI/2;
  mesh(sensor,new THREE.SphereGeometry(.0011,10,6),new THREE.MeshBasicMaterial({color:0xff3721}),
    .107,.211,-.0052);
  const wire = (pts,r,m) => mesh(sensor,new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(pts.map(p=>new THREE.Vector3(...p))),40,r,8),m);
  wire([[.161,.21,-.005],[.174,.209,-.005],[.177,.185,-.006],
    [.168,.113,-.006],[.172,.041,-.006],[.169,.007,-.003]],.00165,surface(0xe8e5df,.8));
  wire([[.123,.20,-.005],[.148,.175,-.004],[.158,.133,-.004],
    [.157,.056,-.004],[.162,.009,-.004]],.00082,tape);
  patch(.021,.014,.001,.153,.117,-.0051,vinyl,.12);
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
  const shell = surface(0x25272d,.43,.31);
  const graphite = surface(0x13191e,.76,.12);
  const face = surface(0x222329,.57,.12);
  const plate = (w,d,h,r,mat,y,z) => {
    const part = mesh(deck,roundedPlate(w,d,h,r),mat,0,y,z);
    part.rotation.x = -Math.PI/2;
    return part;
  };
  const edge = surface(0xd5d8db,.29,.52);
  plate(lidWidth,lidHeight,.0115,.006,edge,-.00035,0);
  plate(lidWidth-.0018,lidHeight-.001,.002,.0055,shell,.005,0);
  plate(lidWidth-.002,lidHeight-.001,.009,.0055,shell,-.0015,0);
  const port = new THREE.BoxGeometry(.0006,.004,.013);
  for (const sign of [-1,1]) {
    for (const z of [-.041,-.021,.013]) mesh(deck,port,graphite,sign*.165,0,z);
    const grille = new THREE.InstancedMesh(new THREE.BoxGeometry(.0006,.006,.0018),graphite,12);
    for (let i=0;i<12;i++) grille.setMatrixAt(i,new THREE.Matrix4().makeTranslation(
      sign*.165,0,-.098+i*.0032));
    grille.geometry.addEventListener('dispose',()=>grille.dispose());
    deck.add(grille);
  }
  plate(lidWidth-.006,lidHeight-.005,.005,.005,graphite,-.007,0);
  plate(.307,.11,.0007,.003,graphite,.0062,-.03);
  plate(.123,.069,.00045,.003,graphite,.0062,.065);
  plate(.121,.067,.0005,.002,surface(0x2e3037,.33,.17),.00635,.065);
  const rows = [
    'Esc F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12 Ins Del ⏻',
    '` 1 2 3 4 5 6 7 8 9 0 - = Backspace',
    'Tab Q W E R T Y U I O P [ ] \\',
    'Caps A S D F G H J K L ; \' Enter',
    'Shift Z X C V B N M , . / Shift ↑',
    'Ctrl Fn ⊞ Alt _ 한/영 Ctrl ← ↓ →'
  ];
  const widths = {Backspace:2.05,Tab:1.48,Caps:1.75,Enter:2.2,Shift:1.98,
    Ctrl:1.37,Alt:1.25,'한/영':1.25,_:5.65};
  const korean = Object.fromEntries([...'QWERTYUIOPASDFGHJKLZXCVBNM'].map(
    (k,i)=>[k,'ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔㅁㄴㅇㄹㅎㅗㅓㅏㅣㅋㅌㅊㅍㅠㅜㅡ'[i]]));
  const keys = [];
  for (const [row,line] of rows.entries()) {
    let x=-150;
    const labels=line.split(' ');
    const unit=300/labels.reduce((sum,k)=>sum+(widths[k]||1),0);
    for (const label of labels) {
      const w=unit*(widths[label]||1);
      keys.push({x:x+w/2,z:row ? -79+row*18.5 : -76,w:w-2,d:row?16:11,label});
      x+=w;
    }
  }
  const cap = roundedPlate(.93,.93,.0011,.09).rotateX(-Math.PI/2);
  const keycaps = new THREE.InstancedMesh(cap,face,keys.length);
  keys.forEach(({x,z,w,d},i)=>keycaps.setMatrixAt(i,new THREE.Matrix4()
    .makeScale(w/.93/1000,1,d/.93/1000).setPosition(x/1000,.0072,z/1000)));
  cap.addEventListener('dispose',()=>keycaps.dispose());
  deck.add(keycaps);
  printLayer(deck,'rose-key-legends',.305,.11,0,.00782,-.03,ctx=>{
    for (const {x,z,label} of keys) {
      ctx.fillStyle='#ff7498';
      ctx.font=label.length>1?'600 3px Arial':'bold 4px Arial';
      ctx.fillText(label==='_'?'━':label,x-(korean[label]?2:0),z+30);
      if (korean[label]) {
        ctx.font='2.7px "Malgun Gothic"';ctx.fillStyle='#cfc9d4';
        ctx.fillText(korean[label],x+2.6,z+31);
      }
    }
  },-Math.PI/2);
  printLayer(deck,'palm-rest-graphics',.324,.212,0,.00612,0,ctx=>{
    ctx.fillStyle='#101116';
    for (const sign of [-1,1]) for (let i=0;i<45;i++)
      ctx.fillRect(sign*(6+i*3.1),-96,1.3,5);
    for (const [x,color,label] of [[-153,'#173d71','CORE'],[-134,'#467623','RTX']]) {
      ctx.fillStyle=color; ctx.fillRect(x,78,16,15);
      ctx.fillStyle='#dddfe7';ctx.font='bold 3.8px Arial';ctx.fillText(label,x+8,86);
    }
    ctx.fillStyle='#383a44';ctx.fillRect(83,51,68,41);
    ctx.fillStyle='#a6a9b6';ctx.font='bold 4px Arial';ctx.fillText('STEALTH  14  AI  STUDIO',117,59);
    for(let i=0;i<3;i++) {
      ctx.fillStyle='#616571';ctx.fillRect(89+i*20,66,15,9);
      ctx.fillStyle='#969aa6';ctx.fillRect(89+i*20,79,15,1);
    }
  },-Math.PI/2);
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
  const {setTemperatures} = v10;
  contact(fan.getObjectByName('v10-shell'),'pad-contact',.447,.33,0,-.046,.004,.55,6);
  for (const part of [deck,hinge]) part.traverse(child => {
    if (!child.isMesh || child.material.isMeshBasicMaterial) return;
    child.castShadow = child.receiveShadow = true;
  });
  function setView(view) {
    const equipment = view !== 'mirror' && view !== 'front';
    fan.visible = equipment;
    v10.setOpen(view === 'fan');
    hinge.visible = deck.visible = equipment && view !== 'fan';
  }
  let fanDuty = 0, displayedAngle = scannedTilt;

  function setScreenAngle(degrees) {
    displayedAngle = Number.isFinite(degrees)
      ? THREE.MathUtils.clamp(degrees, CLOSED_SCREEN_ANGLE, 90)
      : scannedTilt;
    hinge.rotation.x = -radians(displayedAngle);
  }
  function setFanDuty(percent,rpm=null) {
    v10.setRpm(rpm);
    fanDuty = Number.isFinite(percent) ? THREE.MathUtils.clamp(percent,0,100) : 0;
  }
  function advance(seconds) {
    if (fanDuty <= 0 || !Number.isFinite(seconds) || seconds <= 0) return false;
    rotor.rotation.y = (rotor.rotation.y + fanDuty / 100 * 14 * seconds) % (Math.PI*2);
    return true;
  }
  setScreenAngle(null);
  return {root, hinge, fan, rotor, deck, lidWidth, lidHeight, scannedTilt, closedAngleDeg:CLOSED_SCREEN_ANGLE,
    setScreenAngle, setFanDuty, setView, setTemperatures, advance, dispose:v10.dispose,
    get displayedAngle() { return displayedAngle; }, get fanDuty() { return fanDuty; }};
}
