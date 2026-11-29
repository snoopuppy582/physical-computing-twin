import * as THREE from './vendor/three/three.module.js';

const width = 2.8, height = 1.72, hingeY = .28, hingeZ = -.85;
const radians = THREE.MathUtils.degToRad;

function roundedPlate(w, h, depth, corner) {
  const x = -w / 2, y = -h / 2, r = corner;
  const shape = new THREE.Shape();
  shape.moveTo(x + r, y);
  shape.lineTo(-x - r, y);
  shape.quadraticCurveTo(-x, y, -x, y + r);
  shape.lineTo(-x, -y - r);
  shape.quadraticCurveTo(-x, -y, -x - r, -y);
  shape.lineTo(x + r, -y);
  shape.quadraticCurveTo(x, -y, x, -y - r);
  shape.lineTo(x, y + r);
  shape.quadraticCurveTo(x, y, x + r, y);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: false, curveSegments: 5
  });
  return geometry.translate(0, 0, -depth / 2);
}

function makeScene() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x142d2b);
  scene.fog = new THREE.FogExp2(0x142d2b, .045);
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, .1, 45);
  camera.position.set(5.3, 3.15, 5.1);
  camera.lookAt(0, 1.00, -.24);
  camera.updateMatrixWorld();
  scene.add(new THREE.HemisphereLight(0xf4fffa, 0x698477, 2.05));
  const key = new THREE.DirectionalLight(0xfff3dc, 2.2);
  key.position.set(-3, 5, 3);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x90e7ca, 2.4);
  rim.position.set(3, 2, -4);
  scene.add(rim);
  const grid = new THREE.GridHelper(24, 72, 0x36514b, 0x36514b);
  grid.material.transparent = true;
  grid.material.opacity = .47;
  scene.add(grid);

  const metal = color => new THREE.MeshStandardMaterial({color, roughness: .48, metalness: .4});
  const silver = metal(0xb9cbc4), graphite = metal(0x354540), keys = metal(0x273835);
  function mesh(parent, geometry, material, x, y, z) {
    const object = new THREE.Mesh(geometry, material);
    object.position.set(x, y, z);
    parent.add(object);
    return object;
  }
  function deckPlate(w, h, d, r, mat, y, z) {
    const plate = mesh(scene, roundedPlate(w, h, d, r), mat, 0, y, z);
    plate.rotation.x = -Math.PI / 2;
    return plate;
  }
  for (const x of [-.83, .83]) {
    mesh(scene, new THREE.BoxGeometry(.14, .18, 1.30), graphite, x, .097, .02);
  }
  deckPlate(width + .06, 1.86, .08, .09, silver, .227, .015);
  deckPlate(2.37, .79, .012, .04, graphite, .273, -.20);
  const keyboard = new THREE.InstancedMesh(new THREE.BoxGeometry(.144, .015, .113), keys, 60);
  const transform = new THREE.Matrix4();
  for (let row = 0; row < 5; row++) {
    for (let column = 0; column < 12; column++) {
      transform.makeTranslation((column - 5.5) * .181, .291, -.486 + .147 * row);
      keyboard.setMatrixAt(12 * row + column, transform);
    }
  }
  scene.add(keyboard);
  deckPlate(.82, .40, .008, .034, metal(0x9baba7), .272, .536);
  const hinge = mesh(scene, new THREE.CylinderGeometry(.055, .055, 1.94, 16), graphite, 0, hingeY, hingeZ);
  hinge.rotation.z = Math.PI / 2;

  const lid = new THREE.Group();
  lid.position.set(0, hingeY, hingeZ);
  scene.add(lid);
  mesh(lid, roundedPlate(width, height, .062, .075), silver, 0, height / 2, 0);
  const screen = new THREE.MeshBasicMaterial({color: 0x294a48});
  mesh(lid, roundedPlate(width - .095, height - .11, .012, .045), graphite, 0, height / 2 + .008, .036);
  mesh(lid, roundedPlate(width - .18, height - .22, .006, .025), screen, 0, height / 2 + .012, .045);
  const pcb = new THREE.MeshBasicMaterial({color: 0x79d4a3});
  mesh(lid, new THREE.BoxGeometry(.23, .22, .036), pcb, width / 2 - .142, height - .105, -.052);
  mesh(lid, new THREE.BoxGeometry(.092, .082, .016), graphite, width / 2 - .142, height - .105, -.080);

  const ghost = new THREE.Group();
  ghost.position.copy(lid.position);
  scene.add(ghost);
  const edge = width / 2 + .055, top = height + .055;
  const positions = [[-edge, 0, 0], [-edge, top, 0], [edge, top, 0], [edge, 0, 0], [-edge, 0, 0]];
  const geometry = new THREE.BufferGeometry().setFromPoints(positions.map(p => new THREE.Vector3(...p)));
  const outline = new THREE.Line(geometry, new THREE.LineDashedMaterial({
    color: 0xffd590, dashSize: .12, gapSize: .065, depthTest: false, transparent: true, opacity: .94
  }));
  outline.computeLineDistances();
  outline.renderOrder = 2;
  ghost.add(outline);
  function setAngles(live, reference) {
    // Positive pitch moves the panel away from the user; zero is vertical.
    lid.rotation.x = -radians(live ?? 0);
    screen.color.setHex(live === null ? 0x29403e : 0x33756c);
    ghost.visible = reference !== null;
    ghost.rotation.x = -radians(reference ?? 0);
  }
  setAngles(null, null);
  return {scene, camera, setAngles};
}

// Orthographic side elevation when acceleration is unavailable.
function drawElevation(canvas, live, reference) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width, h = canvas.height;
  const unit = Math.min(w / 4.8, h / 3.05);
  ctx.fillStyle = '#142d2b';
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.translate(w / 2 - .50 * unit, h * .76);
  ctx.scale(unit, -unit);
  ctx.strokeStyle = '#3c544f';
  ctx.lineWidth = .012;
  ctx.beginPath(); ctx.moveTo(-6, -.21); ctx.lineTo(6, -.21); ctx.stroke();
  ctx.strokeStyle = '#c2d0c9';
  ctx.lineCap = 'round';
  ctx.lineWidth = .085;
  ctx.beginPath(); ctx.moveTo(-.08, 0); ctx.lineTo(1.8, 0); ctx.stroke();
  function line(angle, stroke, dashed) {
    const tilt = radians(angle);
    ctx.setLineDash(dashed ? [.11, .06] : []);
    ctx.lineWidth = dashed ? .036 : .076;
    ctx.strokeStyle = stroke;
    ctx.beginPath(); ctx.moveTo(0, 0);
    ctx.lineTo(-height * Math.sin(tilt), height * Math.cos(tilt)); ctx.stroke();
  }
  line(live ?? 0, live === null ? '#879d94' : '#82d4b4', false);
  if (reference !== null) line(reference, '#ffd590', true);
  ctx.restore();
}

export function mountScreenModel(container) {
  let canvas = document.createElement('canvas');
  let renderer = null, model = null;
  let current = null, target = null;
  try {
    const context = canvas.getContext('webgl2', {antialias: true});
    if (context) {
      renderer = new THREE.WebGLRenderer({canvas, context, antialias: true, alpha: false});
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      model = makeScene();
    }
  } catch {
    renderer?.dispose();
    renderer = null;
    canvas = document.createElement('canvas');
  }
  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.renderer = renderer ? 'three' : 'elevation';
  Object.assign(canvas.style, {width: '100%', height: '100%', display: 'block'});
  container.append(canvas);

  function draw() {
    if (renderer) renderer.render(model.scene, model.camera);
    else drawElevation(canvas, current, target);
  }
  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    if (renderer) {
      const aspect = w / h;
      const halfHeight = Math.max(2.00, 3.12 / aspect);
      Object.assign(model.camera, {left: -halfHeight * aspect, right: halfHeight * aspect, top: halfHeight, bottom: -halfHeight});
      model.camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    } else {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    draw();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  return {
    setAngles(currentDeg, referenceDeg) {
      const live = Number.isFinite(currentDeg) ? currentDeg : null;
      const ref = Number.isFinite(referenceDeg) ? referenceDeg : null;
      if (live === current && ref === target) return;
      current = live; target = ref;
      model?.setAngles(live, ref);
      draw();
    },
    resize,
    dispose() {
      observer.disconnect();
      if (model) {
        const materials = new Set(), geometries = new Set();
        model.scene.traverse(object => {
          if (object.geometry) geometries.add(object.geometry);
          if (object.material) materials.add(object.material);
          if (object.isInstancedMesh) object.dispose();
        });
        for (const item of [...geometries, ...materials]) item.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
      }
      canvas.remove();
    }
  };
}
