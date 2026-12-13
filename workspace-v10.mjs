import * as THREE from './vendor/three/three.module.js';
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

function plate(shape, height, bevel = 0) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth:height, curveSegments:4, bevelEnabled:bevel > 0,
    bevelThickness:bevel, bevelSize:bevel, bevelSegments:2
  });
  return g.translate(0, 0, -height/2).rotateX(-Math.PI/2);
}

// One draw for all fixed coloured parts and one for the turning assembly.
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

function housing(fan) {
  const {add,finish} = batch(fan, 'v10-shell');
  const box = (w,h,d) => new THREE.BoxGeometry(w,h,d);
  const disk = (r,h) => new THREE.CylinderGeometry(r,r,h,48);
  const slope = .068;
  // Lower intake and two separated shell halves with a slim light diffuser.
  add(plate(rounded(340,241,15),9,1.7), 0x919aa6, 0,-30,1,slope);
  add(plate(rounded(350,255,14),5,1.1), white, 0,-23,1,slope);
  add(plate(rounded(351,256,15),2), 0x44b9cd, 0,-19.3,1,slope);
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
  add(disk(77,2), black, 0,-18);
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
    for (const z of [-88,86]) {
      add(plate(rounded(55,16,4),4), graphite, sign*127,-38-slope*z,z,slope);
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

  // Five keycaps: mode, colour, power, minus and plus. The four blue
  // dashes stay unnumbered because the relay gives us no tachometer.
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
  for (let i=0; i<4; i++) add(box(6,.6,2.2),0x36dcff,-2+i*8,-6,121,tilt);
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
  return finish();
}

function impeller(rotor) {
  const {add,finish} = batch(rotor, 'v10-impeller');
  const blade = new THREE.Shape();
  blade.moveTo(13,-4);
  blade.bezierCurveTo(29,-14,53,-20,65,-10);
  blade.quadraticCurveTo(69,3,65,14);
  blade.bezierCurveTo(50,2,37,11,14,5);
  blade.closePath();
  for (let i=0; i<11; i++) {
    const vane = plate(blade,1.4);
    // Pitch each airfoil around its own radius, then distribute about the shaft.
    add(vane.rotateX(.29),i === 0 ? 0x35b4b0 : 0x526a82,0,-8,0,0,i*TAU/11);
  }
  add(new THREE.CylinderGeometry(18,19,12,32),0x687886,0,-9);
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
  const parts = [housing(fan), impeller(rotor)];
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
  return {setTemperatures, dispose() {
    if (disposed) return;
    disposed = true;
    for (const part of parts) {
      part.removeFromParent();
      part.geometry.dispose();
      part.material.dispose();
    }
    texture?.dispose();
  }};
}
