// The seat and table are independent props. Coordinates are in metres.
export function buildStudio(THREE, scene, device) {
  const room = new THREE.Group();
  const chair = new THREE.Group();
  chair.name = 'office-chair';
  room.add(chair);
  scene.add(room);

  const material = (color, roughness = .65, metalness = 0) =>
    new THREE.MeshStandardMaterial({color, roughness, metalness});
  const frame = material(0x263330, .45, .15);
  const trim = material(0x182421, .65);
  const rubber = material(0x36423d, .92);
  const fabric = material(0x43554d, .97);
  const steel = material(0xbfc9c2, .32, .6);
  const deskMetal = material(0x52665e, .48, .25);
  const wristPad = material(0x536762, .92);
  const laptopBody = material(0x9daea7, .4, .46);
  const keys = material(0x263732, .62);
  const vec = p => new THREE.Vector3(...p);

  function mesh(parent, geometry, mat, x = 0, y = 0, z = 0) {
    const m = new THREE.Mesh(geometry, mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    return m;
  }
  function rounded(w, h, radius) {
    const x = w / 2, y = h / 2, r = Math.min(radius, x, y);
    const shape = new THREE.Shape();
    shape.moveTo(-x + r, -y);
    shape.lineTo(x - r, -y); shape.quadraticCurveTo(x, -y, x, -y + r);
    shape.lineTo(x, y - r); shape.quadraticCurveTo(x, y, x - r, y);
    shape.lineTo(-x + r, y); shape.quadraticCurveTo(-x, y, -x, y - r);
    shape.lineTo(-x, -y + r); shape.quadraticCurveTo(-x, -y, -x + r, -y);
    return shape;
  }
  function roundedBlock(parent, w, d, h, r, bevel, mat, x, y, z) {
    const geometry = new THREE.ExtrudeGeometry(rounded(w, d, r), {
      depth: Math.max(.0001, h - 2 * bevel), bevelEnabled: bevel > 0,
      bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3, curveSegments: 6
    });
    geometry.translate(0, 0, -Math.max(.0001, h - 2 * bevel) / 2);
    geometry.rotateX(-Math.PI / 2);
    return mesh(parent, geometry, mat, x, y, z);
  }
  function strut(parent, start, end, radiusA, radiusB, mat, sides = 12) {
    const a = vec(start), b = vec(end), delta = b.clone().sub(a);
    const part = mesh(parent, new THREE.CylinderGeometry(radiusB, radiusA, delta.length(), sides), mat);
    part.position.copy(a).lerp(b, .5);
    part.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
    return part;
  }
  function pipe(parent, points, r, mat, closed = false) {
    const spline = new THREE.CatmullRomCurve3(points.map(vec), closed, 'centripetal');
    return mesh(parent, new THREE.TubeGeometry(spline, points.length * 5, r, 8, closed), mat);
  }
  function texture(width, height, draw, isColor = true) {
    const c = document.createElement('canvas');
    c.width = width; c.height = height;
    draw(c.getContext('2d'), width, height);
    const tex = new THREE.CanvasTexture(c);
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // A bowed, woven back with a solid perimeter and a separate lumbar spring.
  const knit = texture(32, 32, (g, w, h) => {
    g.fillStyle = '#424242'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#d6d6d6';
    for (let i = 0; i < 32; i += 8) {
      g.fillRect(i, 0, 3, 32);
      g.fillRect(0, i, 32, 3);
    }
  }, false);
  knit.wrapS = knit.wrapT = THREE.RepeatWrapping;
  knit.repeat.set(13, 21);
  const net = new THREE.MeshStandardMaterial({
    color: 0x435e52, alphaMap: knit, alphaTest: .40, side: THREE.DoubleSide, roughness: 1
  });
  const backPoint = (u, v) => {
    const halfWidth = .184 + Math.sin(v * Math.PI) * .032 - .008 * (1 - v);
    return [u * halfWidth,
      .56 + .52 * v - .033 * Math.pow(Math.abs(u), 3) * (v - .35),
      -.184 - .092 * v + .043 * u * u + .025 * Math.sin(v * Math.PI * 1.85)];
  };
  const vertices = [], uv = [], indices = [];
  const nx = 20, ny = 25;
  for (let row = 0; row <= ny; row++) {
    for (let col = 0; col <= nx; col++) {
      vertices.push(...backPoint(2 * col / nx - 1, row / ny));
      uv.push(col / nx, row / ny);
      if (row && col) {
        const i = row * (nx + 1) + col;
        indices.push(i - nx - 2, i - nx - 1, i, i - nx - 2, i, i - 1);
      }
    }
  }
  const backGeometry = new THREE.BufferGeometry();
  backGeometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  backGeometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  backGeometry.setIndex(indices); backGeometry.computeVertexNormals();
  mesh(chair, backGeometry, net);
  const perimeter = [[-.89,0],[0,0],[.89,0],[1,.04],[1,.35],[1,.65],[1,.96],[.91,1],
    [0,1],[-.91,1],[-1,.96],[-1,.65],[-1,.35],[-1,.04]];
  pipe(chair, perimeter.map(([u,v]) => backPoint(u,v)), .013, frame, true);
  for (const sign of [-1, 1]) {
    pipe(chair, [[0,.35,-.04],[.05*sign,.405,-.18],[.098*sign,.55,-.225],
      [.142*sign,.735,-.239]], .017, frame);
  }
  const lumbar = roundedBlock(chair, .263, .085, .024, .03, .005, fabric, 0,.727,-.214);
  lumbar.rotation.x = -1.4;
  roundedBlock(chair,.433,.386,.031,.044,.006,frame,0,.413,-.008);
  roundedBlock(chair,.438,.389,.059,.046,.019,fabric,0,.44,-.002);
  for (const s of [-1,1]) {
    pipe(chair, [[.169*s,.399,-.045],[.234*s,.408,-.073],[.261*s,.445,-.089],
      [.261*s,.59,-.084],[.256*s,.655,-.067]], .0125, frame);
    roundedBlock(chair,.053,.177,.019,.018,.005,rubber,.256*s,.659,-.031);
  }
  strut(chair,[0,.111,-.015],[0,.304,-.015],.035,.035,frame);
  strut(chair,[0,.288,-.015],[0,.406,-.015],.022,.022,steel);
  strut(chair,[0,.083,-.015],[0,.135,-.015],.060,.050,frame);
  for (let n = 0; n < 5; n++) {
    const a = n * Math.PI * 2 / 5 + .22, sx = Math.sin(a), cz = Math.cos(a);
    pipe(chair, [[sx*.026,.112,cz*.026-.015],[sx*.12,.103,cz*.12-.015],
      [sx*.23,.081,cz*.23-.015],[sx*.275,.07,cz*.275-.015]],.014,frame);
    const hubX = sx*.276, hubZ = cz*.276-.015;
    strut(chair,[hubX,.035,hubZ],[hubX,.074,hubZ],.012,.011,frame);
    for (const off of [-.011,.011]) {
      const axis = new THREE.Vector3(cz,0,-sx);
      const wheel = mesh(chair,new THREE.CylinderGeometry(.028,.028,.014,14),rubber,
        hubX+off*cz,.028,hubZ-off*sx);
      wheel.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),axis);
    }
  }
  // Four slim legs and a continuously grained top; the middle is left open for the knees.
  const surface = texture(768, 256, (g,w,h) => {
    g.fillStyle='#c8a27c'; g.fillRect(0,0,w,h);
    let seed=7684;
    const random=()=> ((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
    for (let i=0;i<800;i++) {
      const y=random()*h, phase=random()*6.28, amp=1+random()*2.3;
      g.strokeStyle=i%3 ? 'rgba(77,48,29,.13)' : 'rgba(255,236,201,.22)';
      g.lineWidth=.2+random()*.65; g.beginPath();
      for (let x=0;x<=w;x+=12) {
        const py=y+amp*Math.sin(x/125+phase)+.6*Math.sin(x/41+phase);
        if (!x) g.moveTo(x,py); else g.lineTo(x,py);
      }
      g.stroke();
    }
  });
  const tableTop = material(0xffffff,.63);
  tableTop.map = surface;
  const desk = new THREE.Group();
  room.add(desk);
  roundedBlock(desk,1.24,.61,.028,.021,.003,material(0xb18a68),0,.691,.617);
  const top = mesh(desk,new THREE.ShapeGeometry(rounded(1.237,.607,.021),8),tableTop,0,.7053,.617);
  top.rotation.x = -Math.PI / 2;
  const topUV = top.geometry.attributes.uv, topPositions = top.geometry.attributes.position;
  for (let i=0;i<topUV.count;i++) {
    topUV.setXY(i,topPositions.getX(i)/1.237+.5,topPositions.getY(i)/.607+.5);
  }
  for (const s of [-1,1]) {
    for (const z of [.378,.851]) {
      const x=.548*s;
      const leg=mesh(desk,new THREE.BoxGeometry(.03,.663,.028),deskMetal,x,.34,z);
      leg.rotation.z=.022*s;
      mesh(desk,new THREE.BoxGeometry(.032,.009,.031),rubber,x+.007*s,.005,z);
    }
    mesh(desk,new THREE.BoxGeometry(.028,.028,.49),deskMetal,.543*s,.667,.616);
  }
  // In the fallback room the keyboard meets the same measured hinge used by
  // the scan. The lid and fan are shared between both representations.
  const stand = material(0x758d83,.42,.4);
  const deviceBase = new THREE.Group();
  room.add(deviceBase);
  const laptop = new THREE.Group();
  deviceBase.add(laptop);
  laptop.rotation.set(THREE.MathUtils.degToRad(device.closedAngleDeg + 90),
    device.hinge.rotation.y - Math.PI, 0, 'YXZ');
  laptop.position.copy(device.hinge.position).sub(vec([0,.008,.103]).applyQuaternion(laptop.quaternion));
  for (const s of [-1, 1]) {
    const nose = laptop.localToWorld(vec([s*.12, -.009, -.094]));
    const heel = laptop.localToWorld(vec([s*.12, -.009, .095]));
    strut(deviceBase, [nose.x,.71,nose.z], [heel.x,.71,heel.z], .006,.006,stand);
    strut(deviceBase, [nose.x,.71,nose.z], heel.toArray(), .006,.006,stand);
    strut(deviceBase, nose.toArray(), heel.toArray(), .006,.006,stand);
  }
  roundedBlock(laptop,.329,.214,.012,.011,.002,laptopBody,0,0,0);
  roundedBlock(laptop,.301,.100,.001,.004,0,keys,0,.0064,.017);
  roundedBlock(laptop,.096,.052,.001,.004,0,stand,0,.0064,-.069);
  const keyGeometry=new THREE.BoxGeometry(.0168,.002,.015);
  const capMaterial=material(0x52605c,.5);
  const caps=new THREE.InstancedMesh(keyGeometry,capMaterial,68);
  const matrix=new THREE.Matrix4();
  let count=0;
  for(let row=0;row<5;row++) {
    for(let column=0;column<15;column++) {
      if(row===4 && column>2 && column<10) continue;
      const x=(column-7)*.0195;
      matrix.makeTranslation(x,.0087,.055-row*.019);
      caps.setMatrixAt(count++,matrix);
    }
  }
  laptop.add(caps);
  roundedBlock(laptop,.130,.015,.002,.001,0,capMaterial,-.019,.0087,-.021);
  const mouseGroup=new THREE.Group();desk.add(mouseGroup);
  mouseGroup.position.y=.706;mouseGroup.position.z=.395;
  roundedBlock(mouseGroup,.139,.148,.002,.012,0,wristPad,0,.0013,0);
  const mouseBody=mesh(mouseGroup,new THREE.SphereGeometry(1,18,12),rubber,0,.014,0);
  mouseBody.scale.set(.028,.019,.046);
  mesh(mouseGroup,new THREE.BoxGeometry(.002,.003,.024),trim,0,.031,.016);

  const floor = mesh(room,new THREE.PlaneGeometry(120,120),material(0xc4d1c9,.99),0,-.001,0);
  floor.rotation.x=-Math.PI/2;floor.castShadow=false;
  const shadowMap=texture(128,128,(g,w,h)=>{
    const grad=g.createRadialGradient(w/2,h/2,0,w/2,h/2,w/2);
    grad.addColorStop(0,'rgba(28,48,38,.50)');grad.addColorStop(.4,'rgba(28,48,38,.30)');
    grad.addColorStop(.78,'rgba(28,48,38,.09)');grad.addColorStop(1,'rgba(28,48,38,0)');
    g.fillStyle=grad;g.fillRect(0,0,w,h);
  });
  const shadowMat=new THREE.MeshBasicMaterial({map:shadowMap,transparent:true,depthWrite:false,toneMapped:false,opacity:.6});
  function patch(parent,x,z,w,d) {
    const part=mesh(parent,new THREE.PlaneGeometry(w,d),shadowMat,x,.001,z);
    part.rotation.x=-Math.PI/2;part.castShadow=part.receiveShadow=false;
    return part;
  }
  patch(chair,0,0,1.22,.92);
  patch(desk,0,.63,1.65,1.05);

  const neutral = new THREE.Group();
  neutral.name = 'Unmapped workspace reference';
  const grid = new THREE.GridHelper(5,20,0x899e97,0xaebfb6);
  grid.position.y = .003;
  neutral.add(grid);
  const placeholder = material(0xa9bcb4,.83);
  const supports = material(0x80968d,.8);
  roundedBlock(neutral,.88,.52,.019,.019,.001,placeholder,0,.698,.57);
  for (const x of [-.36,.36]) for (const z of [.38,.76]) {
    mesh(neutral,new THREE.BoxGeometry(.021,.69,.021),supports,x,.346,z);
  }
  const seat = roundedBlock(neutral,.44,.44,.035,.045,.004,placeholder,0,.44,0);
  mesh(seat,new THREE.CylinderGeometry(.024,.03,.413,12),supports,0,-.222,0);
  mesh(seat,new THREE.CylinderGeometry(.16,.165,.015,24),supports,0,-.431,0);
  room.add(neutral);
  neutral.visible = false;

  function setHand(side) {
    mouseGroup.position.x=side==='left' ? .258 : -.258;
  }
  function setChairOffset(x,z) {
    chair.position.set(x,0,z);
    seat.position.set(x,.44,z);
  }
  setHand('right');
  function dispose() {
    const geometries=new Set(), materials=new Set(), textures=new Set();
    room.traverse(o=>{
      if(o.geometry) geometries.add(o.geometry);
      for(const m of [].concat(o.material || [])) {
        materials.add(m);
        [m.map,m.alphaMap].filter(Boolean).forEach(t=>textures.add(t));
      }
    });
    geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());textures.forEach(t=>t.dispose());
    scene.remove(room);
  }
  function setRoomVisible(visible, away = false) {
    desk.visible = visible && !away;
    deviceBase.visible = floor.visible = visible;
    neutral.visible = away;
  }
  function setFanCutaway(enabled) {
    laptop.visible = !enabled;
  }
  return {chair, setRoomVisible, setHand, setChairOffset, setFanCutaway, dispose};
}
