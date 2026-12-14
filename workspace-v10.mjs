import * as THREE from './vendor/three/three.module.js';
import {validRPM} from './desk-rpm.mjs';
import {validThreshold} from './cooler-thermal.mjs';

// Approximate V10 Pro proportions from the casing photographs. The construction
// dimensions below are millimetres, converted to room metres once when batched.
const TAU = Math.PI * 2;
const graphite = 0x192330, black = 0x080e19, white = 0xd7dbe0, orange = 0xf05a28;

function rounded(width, depth, r) {
  const x = width/2, y = depth/2, s = new THREE.Shape();
  s.moveTo(-x+r,-y);
  s.lineTo(x-r,-y); s.quadraticCurveTo(x,-y,x,-y+r);
  s.lineTo(x,y-r); s.quadraticCurveTo(x,y,x-r,y);
  s.lineTo(-x+r,y); s.quadraticCurveTo(-x,y,-x,y-r);
  s.lineTo(-x,-y+r); s.quadraticCurveTo(-x,-y,-x+r,-y);
  return s;
}

function plate(shape, height, bevel = 0, curveSegments = 4) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth:height, curveSegments, bevelEnabled:bevel > 0,
    bevelThickness:bevel, bevelSize:bevel, bevelSegments:2
  });
  return g.translate(0, 0, -height/2).rotateX(-Math.PI/2);
}

// Batch each independently visible assembly, including the spinning wheel.
// The local Three build also runs in Node without a browser import map.
function batch(parent, name) {
  const positions = [], normals = [], colors = [];
  function add(source, color, x=0, y=0, z=0, pitch=0, yaw=0) {
    const g = source.rotateY(yaw).rotateX(pitch).translate(x,y,z);
    const {position, normal} = g.attributes, c = new THREE.Color(color);
    for (let i=0, n=g.index?.count ?? position.count; i<n; i++) {
      const j = g.index ? g.index.getX(i) : i;
      positions.push(position.getX(j), position.getY(j), position.getZ(j));
      normals.push(normal.getX(j), normal.getY(j), normal.getZ(j));
      colors.push(c.r,c.g,c.b);
    }
    g.dispose();
  }
  function finish() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions,3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(normals,3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors,3));
    g.scale(.001,.001,.001);
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
      vertexColors:true, roughness:.59, metalness:.17
    }));
    mesh.name = name;
    parent.add(mesh);
    return mesh;
  }
  return {add, finish};
}

function interior(shell) {
  // Coordinates in the inclined chassis, front control panel at +Z.
  const inside = new THREE.Group();
  inside.name = 'v10-open-chassis';
  inside.rotation.x = .068;
  shell.add(inside);
  const {add,finish} = batch(inside,'v10-duct-and-electronics');
  const box = (w,h,d) => new THREE.BoxGeometry(w,h,d);
  const circle = (r,h) => new THREE.CylinderGeometry(r,r,h,48);
  const alloy = 0xb6bbc1, board = 0x1f684c, solder = 0xc3c6bd;
  const screw = (x,y,z) => {
    add(circle(2.35,1.1),alloy,x,y,z);
    for (const angle of [0,Math.PI/2]) add(box(3,.25,.55),0x42454a,x,y+.57,z,0,angle+.3);
  };
  add(plate(rounded(341,236,13),2,1),0xadb2ba,0,-21,-6);
  // Moulded centrifugal blower duct, with a recessed impeller well.
  const duct = rounded(180,175,29);
  const bore = new THREE.Path();
  bore.absarc(0,0,68,0,TAU,true);
  duct.holes.push(bore);
  add(plate(duct,14,1.25,32),0xcaced2,0,-11,0);
  add(plate(rounded(34,108,9),13,1),0xcaced2,-91,-11,26);
  add(circle(67.8,1.2),0x101118,0,-18);
  for(const sign of [-1,1]) {
    add(box(2,12,216),white,sign*155,-13,-4);
    add(box(306,12,2),white,0,-13,sign*94);
    for (const z of [-84,0,83]) {
      add(circle(3.9,15),white,sign*160,-12,z);
      add(circle(1.6,1),0x555960,sign*160,-4.4,z);
    }
    for (const z of [-74,73]) screw(sign*79,-2.3,z);
    for (const z of [-80,-60,59,78]) add(box(8,7,1.7),white,sign*150,-15,z);
  }
  // Two long green factory PCBs and the additional two-channel USB relay.
  for (const [z,len] of [[-105,125],[101,140]]) {
    add(plate(rounded(len,18,1),1.6),board,0,-9,z);
    for (const sign of [-1,1]) screw(sign*(len/2-6),-7.5,z);
    for (let i=-3;i<=3;i++) {
      const x=i*13;
      add(box(11,.24,.46),0x539278,x,-8.1,z+3);
      add(box(.55,.24,6),0x539278,x+5.5,-8.1,z);
      add(circle(.72,.65),solder,x+5.5,-8,z-3);
    }
    for (const x of [-34,29]) add(box(10,4,5),0xe4e1da,x,-11,z-Math.sign(z)*10);
  }
  const relayBlue = 0x183268;
  for (const z of [30,49]) add(plate(rounded(26,17,1),11),0x29447a,-131,-13,z);
  add(plate(rounded(35,49,1),1.5),relayBlue,-132,-6,42);
  for (const x of [-140,-124]) {
    add(box(14,9,7),0x254689,x,-12,21);
    for (const dz of [0,9,22]) {
      for (const dx of [-5,0,5]) add(circle(1.05,1),solder,x+dx,-5,21+dz);
      add(box(10,.3,.46),0x99a4bb,x,-5.12,23+dz);
    }
    add(box(.5,.25,20),0x99a4bb,x,-5.1,34);
  }
  add(box(10,5,6),alloy,-132,-9,68);
  add(box(11,6,14),0xe8e7e1,-132,-9,78);
  const cable = (points,r,color) => add(new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(points.map(v=>new THREE.Vector3(...v))),points.length*5,r,7),color);
  cable([[-132,-9,84],[-127,-11,94],[-111,-12,101],[-88,-12,103],[-76,-12,112]],2.2,0xe1e0da);
  for (let i=0;i<4;i++) {
    const u=i*2.35;
    cable([[-144+i*7,-10,20],[-140+u,-13,7],[-131+u,-15,-34],
      [-137+u,-15,-69],[-115+u,-15,-84+u],[-84+u,-14,-90+u],
      [-55+u,-13,-94+u*.5],[-51+i*4,-10,-102]],1.07,i%2?0x3861af:0x244a99);
  }
  for (const [x,z,a] of [[-130,-29,.1],[-125,-75,.7],[-76,-87,.05]]) {
    add(box(23,1,12),0x1e2027,x,-12,z,0,a);
  }
  for (let i=0;i<3;i++) {
    const x=98+i*2.3;
    cable([[29+i*2,-10,-98],[66,-11,-93+i*2],[x,-14,-70],
      [x+8,-14,-13],[x,-14,60],[79,-13,85+i*2],[29+i*2,-10,94]],1.03,0xdddfe0);
    cable([[-34+i*2,-10,-96],[-29+i*2,-11,-92],[-24+i*2,-12,-88]],1,[0xbd312c,0x24272c,0x355aa9][i]);
  }
  finish();
  return inside;
}

function diffusers(shell) {
  const {add,finish} = batch(shell,'v10-coral-diffuser');
  for (const sign of [-1,1]) {
    add(plate(rounded(5,211,2),3,.65),0xff754e,sign*171,-12,-3,.068);
    for (let i=-6;i<=6;i++)
      add(plate(rounded(3.6,4.5,1),1),0xffdfb3,sign*171,-9.9-i*1.08,i*16,.068);
  }
  add(plate(rounded(318,4,2),2,.5),0xff7041,0,-12,-122,.068);
  const strip = finish();
  strip.material.dispose();
  strip.material = new THREE.MeshBasicMaterial({vertexColors:true,toneMapped:false});

  for (const sign of [-1,1]) {
    const band = new THREE.PlaneGeometry(17,215,8,1).rotateX(-Math.PI/2);
    const attr = band.attributes.position;
    const rgba = [];
    for (let i=0;i<attr.count;i++) rgba.push(1,.145,.045,
      .46*(1-Math.abs(attr.getX(i))/8.5)**2);
    band.setAttribute('color',new THREE.Float32BufferAttribute(rgba,4));
    const m = new THREE.Mesh(band.scale(.001,.001,.001),new THREE.MeshBasicMaterial({
      vertexColors:true,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,toneMapped:false}));
    m.position.set(sign*.171,-.008,-.003); m.rotation.x=.068;
    shell.add(m);
  }
}

function housing(fan) {
  const base = batch(fan,'v10-shell');
  base.add(plate(rounded(340,241,15),9,1.7),0x92969d,0,-30,1,.068);
  base.add(plate(rounded(350,255,14),5,1.1),white,0,-23,1,.068);
  const sides = rounded(352,237,15);
  sides.holes.push(rounded(345,231,13));
  base.add(plate(sides,15,.7).translate(0,0,-9),white,0,-11,0,.068);
  const shell = base.finish();
  shell.material.roughness = .43;
  shell.material.metalness = .04;
  const inside = interior(shell);
  diffusers(shell);
  const {add,finish} = batch(shell, 'v10-cover');
  const box = (w,h,d) => new THREE.BoxGeometry(w,h,d);
  const disk = (r,h) => new THREE.CylinderGeometry(r,r,h,48);
  const slope = .068;
  // The fascia has a steeper rake. End the main shell just underneath its
  // rear edge so it cannot cover the small blue display at oblique angles.
  const frame = rounded(352,237,15);
  const inlet = new THREE.Path();
  for (let i=0; i<56; i++) {
    const a = -i*TAU/56;
    const x = 74*Math.cos(a), y = 74*Math.sin(a)-9;
    if (!i) inlet.moveTo(x,y);
    else inlet.lineTo(x,y);
  }
  frame.holes.push(inlet);
  add(plate(frame,14,1.5).translate(0,0,-9), white, 0,-10,0,slope);

  // Gasket around the air chamber and inset vents to either side of the fan.
  const gasket = rounded(336,218,12);
  gasket.holes.push(rounded(254,173,14));
  add(plate(gasket,6,1), 0x202735, 0,1.5,-10,slope);
  for (const sign of [-1,1]) {
    add(plate(rounded(32,157,5),3,.5), graphite, sign*102,-1,-5,slope);
    for (let i=-8; i<=8; i++) {
      const z = i*8-5;
      add(box(26,1,3.4), 0x495869, sign*102,1-slope*z,z,slope,.22*sign);
      add(box(1,7,3.5), 0x627182, sign*177.5,-10-slope*z,z,slope);
    }
  }
  // Turbine guard with four swept radial braces and a stationary centre badge.
  const ring = new THREE.Shape();
  ring.absarc(0,0,77,0,TAU,false);
  const hole = new THREE.Path();
  hole.absarc(0,0,70,0,TAU,true);
  ring.holes.push(hole);
  const rim = new THREE.ExtrudeGeometry(ring,{depth:4,bevelEnabled:false,curveSegments:30});
  add(rim.rotateX(-Math.PI/2), graphite, 0,-2,0,slope);
  for (let k=0; k<4; k++) {
    const arm = new THREE.Shape();
    arm.moveTo(15,9); arm.lineTo(67,40); arm.lineTo(60,49); arm.lineTo(9,16);
    arm.closePath();
    add(plate(arm,3,.7), graphite, 0,3.1,0,slope,k*TAU/4);
  }
  add(disk(23,5), graphite, 0,3,0,slope);
  add(disk(16,1), 0x40566a, 0,5.7,0,slope);
  add(disk(12,1), 0x18c7c7, 0,6.5,0,slope);

  const cover = finish();
  controls(shell,box,disk);
  shell.traverse(part => {
    if (part.isMesh && !part.material.isMeshBasicMaterial) part.castShadow = part.receiveShadow = true;
  });
  return {shell,inside,cover};
}

function controls(shell,box,disk) {
  const {add,finish} = batch(shell,'v10-controls');
  for (const sign of [-1,1]) {
    for (const z of [-88,86]) {
      const h = z < 0 ? 14 : 4;
      add(plate(rounded(55,16,4),h),graphite,sign*127,-45+h/2,z);
    }
  }
  // Five keycaps: mode, colour, power, minus and plus.
  const tilt = .38;
  add(plate(rounded(354,29,7),12,1.5), white, 0,-17,118,tilt);
  add(plate(rounded(158,21,4),2,.5), graphite, 0,-9,120,tilt);
  for (const sign of [-1,1]) {
    add(plate(rounded(62,18,4),2,.5), 0x616d7d, sign*128,-9,120,tilt);
    add(plate(rounded(48,11,3),3,.5), 0x343e48, sign*128,-7,120,tilt);
    add(plate(rounded(41,6,1),14,1), orange, sign*128,-3,118,tilt);
    add(plate(rounded(38,2,.6),10), graphite, sign*128,-1,115,tilt);
  }
  for (const x of [-65,-44,-21,42,64]) {
    add(plate(rounded(17,15,3),3,.8), orange, x,-6,121,tilt);
  }
  add(plate(rounded(38,15,2),1), black, 10,-7,121,tilt);
  for (const x of [42,64]) add(box(9,.5,1.7),black,x,-3.5,122,tilt);
  add(box(1.7,.5,9),black,64,-3.5,122,tilt);
  for (const dx of [-3,3]) add(box(1.4,.6,8),black,-65+dx,-3.5,122,tilt);
  for (const sign of [-1,1]) add(box(1.4,.6,5),black,-65+1.5*sign,-3,121,tilt,sign*.65);
  for (let i=0; i<3; i++) {
    const angle=i*TAU/3, z=2.6*Math.sin(angle);
    add(disk(2.3,.7),black,-44+2.6*Math.cos(angle),-3.5-z*.4,122+z,tilt);
  }
  const power = new THREE.TorusGeometry(3.7,.75,5,18,TAU-1.1);
  add(power.rotateZ(Math.PI/2+.55).rotateX(-Math.PI/2),black,-21,-3.5,122,tilt);
  add(box(1.5,.5,4),black,-21,-2.6,120,tilt);
  finish();
}

// Mirror the application's estimated setting, never infer RPM from the
// animation speed. With no synchronised value the display reads four dashes.
function makeReadout(shell) {
  const codes = [0x3f,0x06,0x5b,0x4f,0x66,0x6d,0x7d,0x07,0x7f,0x6f];
  const cells = [[0,-5,0],[2.7,-2.5,1],[2.7,2.5,1],[0,5,0],
    [-2.7,2.5,1],[-2.7,-2.5,1],[0,0,0]];
  const geometry = new THREE.BoxGeometry(.0047,.00023,.0009);
  const digits = new THREE.InstancedMesh(geometry,new THREE.MeshBasicMaterial({toneMapped:false}),28);
  geometry.addEventListener('dispose',()=>digits.dispose());
  digits.name='v10-setting';
  digits.position.set(.01,-.0061,.1214);
  digits.rotation.x=.38;
  const transform=new THREE.Matrix4();
  for (let i=0;i<4;i++) cells.forEach(([x,z,v],j)=>{
    transform.makeRotationY(v*Math.PI/2).setPosition((x+i*8.3-12.45)*.001,0,z*.001);
    digits.setMatrixAt(i*7+j,transform);
  });
  shell.add(digits);
  const lit=new THREE.Color(0x70e5ff), dim=new THREE.Color(0x152535);
  let previous;
  function setRpm(rpm) {
    const text=validRPM(rpm) ? String(rpm).padStart(4) : '----';
    if (text===previous) return;
    previous=text;
    digits.userData.setting=text;
    for (let i=0;i<4;i++) {
      const bits=text[i]==='-' ? 64 : codes[text[i]] ?? 0;
      for (let j=0;j<7;j++) digits.setColorAt(i*7+j,(bits & (1<<j)) ? lit : dim);
    }
    digits.instanceColor.needsUpdate=true;
  }
  setRpm(null);
  return setRpm;
}

function impeller(rotor) {
  const {add,finish} = batch(rotor, 'v10-impeller');
  // A dark centrifugal wheel with a broad stepped hub and swept vanes.
  const blade = new THREE.Shape();
  blade.moveTo(34,0);
  blade.quadraticCurveTo(51,-.5,63,-13);
  blade.lineTo(64,-10.5);
  blade.quadraticCurveTo(52,2.5,34,2);
  blade.closePath();
  for (let i=0; i<37; i++) {
    add(plate(blade,9,.24),0x2e3039,0,-11,0,0,i*TAU/37);
  }
  add(new THREE.CylinderGeometry(65.6,65.6,1.5,80),0x13151c,0,-16);
  add(new THREE.CylinderGeometry(36,44,12,64),0x202129,0,-10);
  add(new THREE.CylinderGeometry(35.5,36,1,64),0x34353e,0,-3.5);
  add(new THREE.CylinderGeometry(34.8,35,1.2,64),0x262831,0,-3);
  add(new THREE.CylinderGeometry(1,1.4,.6,16),0x535560,0,-2.2);
  rotor.rotation.order = 'XYZ';
  rotor.rotation.x = .068;
  return finish();
}

function drawScreen(ctx, cpu, gpu, threshold, hot) {
  const present = cpu !== null || gpu !== null;
  const accent = !present ? '#a2b5cd' : hot ? '#ff9661' : '#60e1ff';
  const bg = ctx.createLinearGradient(0,0,896,560);
  bg.addColorStop(0, !present ? '#162435' : hot ? '#571f23' : '#09355e');
  bg.addColorStop(1, '#09121e');
  ctx.fillStyle = bg;
  ctx.fillRect(0,0,896,560);
  function label(text,x,y,size,color,align='left') {
    ctx.font = '700 '+size+'px "Segoe UI", "Malgun Gothic", sans-serif';
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(text,x,y);
  }
  const reading = n => n === null ? '—' : String(n);
  label('CPU',50,94,68,accent);
  label('DESK TWIN',846,83,38,'#c9d9eb','right');
  label(reading(cpu),42,340,310,'#ffffff');
  label('°C',cpu >= 100 ? 600 : 428,255,110,accent);
  // The bar tracks the hotter sensor against the same 0–140 °C input range.
  ctx.fillStyle = '#39465b';
  ctx.fillRect(52,381,792,15);
  ctx.fillStyle = accent;
  ctx.fillRect(52,381,792*Math.max(cpu??0,gpu??0)/140,15);
  if (threshold !== null) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(49+792*threshold/140,369,6,39);
  }
  label('GPU',50,504,42,accent);
  label(reading(gpu)+'°C',165,505,67,'#ffffff');
  label('기준',495,504,42,accent);
  label(reading(threshold)+'°C',846,505,67,'#ffffff','right');
}

function reading(value) {
  return Number.isFinite(value) && value >= 0 && value <= 140 ? Math.round(value) : null;
}

export function createV10({hinge,fan,rotor,lidWidth,lidHeight}) {
  const {shell,inside,cover} = housing(fan);
  const setRpm = makeReadout(shell);
  const wheel = impeller(rotor);
  wheel.receiveShadow = true;
  wheel.material.roughness = .37;
  const parts = [shell,wheel];
  function setOpen(open) {
    inside.visible = open;
    cover.visible = !open;
  }
  setOpen(false);
  const canvas = globalThis.document?.createElement('canvas');
  const ctx = canvas?.getContext('2d', {alpha:false});
  let texture, previous, disposed = false;
  if (ctx) {
    canvas.width = 896;
    canvas.height = 560;
    texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 2;
    const panel = new THREE.Mesh(
      new THREE.PlaneGeometry(lidWidth-.012,lidHeight-.019),
      new THREE.MeshBasicMaterial({map:texture,toneMapped:false})
    );
    panel.name = 'v10-thermal-display';
    panel.position.set(0,lidHeight/2+.002,.0042);
    hinge.add(panel);
    parts.push(panel);
  }
  function setTemperatures({cpu,gpu,threshold}={}) {
    if (!texture || disposed) return false;
    const c = reading(cpu), g = reading(gpu);
    const limit = validThreshold(threshold) ? threshold : null;
    const hot = limit !== null && ((c !== null && cpu >= limit) || (g !== null && gpu >= limit));
    if (previous && previous.c === c && previous.g === g && previous.limit === limit &&
        previous.hot === hot) return false;
    previous = {c,g,limit,hot};
    drawScreen(ctx,c,g,limit,hot);
    texture.needsUpdate = true;
    return true;
  }
  setTemperatures();
  return {setTemperatures, setOpen, setRpm, dispose() {
    if (disposed) return;
    disposed = true;
    for (const part of parts) {
      part.removeFromParent();
      part.traverse(child => {
        child.geometry?.dispose();
        if (child.material?.map !== texture) child.material?.map?.dispose();
        child.material?.dispose();
      });
    }
    texture?.dispose();
  }};
}
