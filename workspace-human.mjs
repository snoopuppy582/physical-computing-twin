import * as THREE from './vendor/three/three.module.js';
import { GLTFLoader } from './vendor/three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from './vendor/three/addons/controls/OrbitControls.js';
import { buildStudio } from './workspace-human-studio.mjs';

const asset = new URL('./assets/human/human.glb', import.meta.url).href;
const vec = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = THREE.MathUtils.clamp;
const sides = ['Left', 'Right'];
const worldPosition = object => object.getWorldPosition(new THREE.Vector3());
const worldRotation = object => object.getWorldQuaternion(new THREE.Quaternion());
const boneDirection = (joint, child) => worldPosition(child).sub(worldPosition(joint)).normalize();

function rotateWorld(joint, rotation) {
  const desired = rotation.clone().multiply(worldRotation(joint));
  joint.quaternion.copy(worldRotation(joint.parent).invert().multiply(desired));
  joint.updateWorldMatrix(false, true);
}

function aim(joint, child, direction) {
  const offset = new THREE.Quaternion().setFromUnitVectors(boneDirection(joint, child), direction.clone().normalize());
  rotateWorld(joint, offset);
}

function axisRotation(joint, axis, radians) {
  rotateWorld(joint, new THREE.Quaternion().setFromAxisAngle(axis, radians));
}

// A second direction preserves the roll of the palm when the elbow bends.
function basis(forward, across) {
  const z = forward.clone().normalize();
  const y = z.clone().cross(across);
  if (y.lengthSq() < .001) return null;
  y.normalize();
  return new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(y.clone().cross(z), y, z)
  );
}

function orientHand(bones, side, direction) {
  const hand = bones[side + 'Hand'];
  const knuckle = bones[side + 'HandMiddle1'];
  const cross = worldPosition(bones[side + 'HandIndex1']).sub(worldPosition(bones[side + 'HandPinky1']));
  const current = basis(boneDirection(hand, knuckle), cross);
  const target = basis(direction, vec(side === 'Left' ? -1 : 1, 0, 0));
  if (current && target) rotateWorld(hand, target.multiply(current.invert()));
}

function usable(point) {
  return point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)
    && (point.visibility ?? 1) >= .6 && (point.presence ?? 1) >= .6;
}

function trackedPoint(frame, index) {
  const screen = frame?.landmarks?.[index];
  const world = frame?.worldLandmarks?.[index];
  if (!usable(screen) || !usable(world) || screen.x <= .008 || screen.x >= .992 || screen.y <= .008 || screen.y >= .992) return null;
  // MediaPipe's camera looks toward the subject, whose front points toward +Z here.
  return vec(world.x, -world.y, -world.z);
}

function segment(a, b) {
  if (!a || !b) return null;
  const delta = b.clone().sub(a);
  const length = delta.length();
  return length >= .05 && length <= .75 ? delta.divideScalar(length) : null;
}

function buildRig(model) {
  const bones = {};
  model.traverse(node => {
    if (node.isBone) bones[node.name] = node;
    if (node.isSkinnedMesh) {
      node.frustumCulled = false;
      node.castShadow = true;
      node.receiveShadow = false;
    }
  });
  const joints = Object.values(bones);
  const rest = joints.map(j => j.quaternion.clone());
  const restore = rotations => joints.forEach((j, i) => j.quaternion.copy(rotations[i]));
  const capture = () => joints.map(j => j.quaternion.clone());
  const pelvis = worldPosition(bones.Hips);
  model.position.sub(pelvis).add(vec(0, .563, -.015));
  model.updateWorldMatrix(true, true);

  function seatedPose(hand, frame) {
    restore(rest);
    model.updateWorldMatrix(true, true);
    for (const side of sides) {
      const sign = side === 'Left' ? 1 : -1;
      aim(bones[side+'UpLeg'], bones[side+'Leg'], vec(sign*.10, -.015, 1));
      aim(bones[side+'Leg'], bones[side+'Foot'], vec(sign*.04, -1, -.04));
      aim(bones[side+'Foot'], bones[side+'ToeBase'], vec(sign*.06, -.47, 1));
    }
    const shoulderLeft = trackedPoint(frame, 11), shoulderRight = trackedPoint(frame, 12);
    const hipLeft = trackedPoint(frame, 23), hipRight = trackedPoint(frame, 24);
    const earLeft = trackedPoint(frame, 7), earRight = trackedPoint(frame, 8);
    // Lower-body landmarks are often outside a laptop webcam. Keep the seated legs fixed.
    // Only follow the torso when the two supporting hips and shoulders are actually visible.
    if (shoulderLeft && shoulderRight && hipLeft && hipRight) {
      const spine = shoulderLeft.clone().add(shoulderRight).sub(hipLeft).sub(hipRight);
      const lean = clamp(Math.atan2(spine.z, spine.y), -.25, .5);
      const sway = clamp(-Math.atan2(spine.x, spine.y), -.22, .22);
      axisRotation(bones.Spine, vec(1,0,0), lean*.58);
      axisRotation(bones.Spine1, vec(1,0,0), lean*.42);
      axisRotation(bones.Spine1, vec(0,0,1), sway);
    }
    if (shoulderLeft && shoulderRight) {
      const axis = shoulderLeft.clone().sub(shoulderRight);
      axisRotation(bones.Spine2, vec(0,1,0), clamp(-Math.atan2(axis.z,axis.x), -.55, .55)*.65);
      axisRotation(bones.Spine2, vec(0,0,1), clamp(Math.atan2(axis.y,axis.x), -.30, .30)*.75);
      if (earLeft && earRight) {
        const headUp = earLeft.clone().add(earRight).sub(shoulderLeft).sub(shoulderRight);
        axisRotation(bones.Neck, vec(1,0,0), clamp(Math.atan2(headUp.z,Math.max(.08,headUp.y))-.16,-.30,.65));
        const across = earLeft.clone().sub(earRight);
        axisRotation(bones.Head, vec(0,1,0), clamp(-Math.atan2(across.z, across.x),-.75,.75));
        axisRotation(bones.Head, vec(0,0,1), clamp(Math.atan2(across.y, across.x),-.36,.36));
      }
    }
    for (const side of sides) {
      const sign = side === 'Left' ? 1 : -1;
      const mousing = side.toLowerCase() === hand;
      const sideIndex = side === 'Left' ? 0 : 1;
      const shoulder = sideIndex === 0 ? shoulderLeft : shoulderRight;
      const elbow = trackedPoint(frame, 13 + sideIndex);
      const wrist = trackedPoint(frame, 15 + sideIndex);
      const upper = segment(shoulder, elbow);
      const forearm = segment(elbow, wrist);
      aim(bones[side+'Arm'], bones[side+'ForeArm'], upper || vec(sign*.13,-.92,mousing ? .20 : .36));
      aim(bones[side+'ForeArm'], bones[side+'Hand'], (upper && forearm) || vec(sign*(mousing ? .15 : -.36),.12,.98));
      const indexTip = trackedPoint(frame, 19 + sideIndex);
      const littleTip = trackedPoint(frame, 17 + sideIndex);
      const fingertips = indexTip && littleTip ? indexTip.add(littleTip).multiplyScalar(.5) : null;
      const measuredHand = upper && forearm && segment(wrist, fingertips);
      orientHand(bones, side, measuredHand || (forearm && upper ? forearm : vec(sign*(mousing ? -.02 : -.16),-.10,1)));
    }
    return capture();
  }
  return { joints, seatedPose, restore, capture };
}

const viewOffsets = {
  'three-quarter': [-2.55, .96, 1.50],
  side: [-3, .20, .03],
  front: [-.22, .78, 3.1]
};

function disposeResources(scene) {
  const geometries = new Set(), materials = new Set(), textures = new Set(), skeletons = new Set();
  scene.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    if (object.skeleton) skeletons.add(object.skeleton);
    if (object.material) for (const mat of [].concat(object.material)) {
      materials.add(mat);
      for (const value of Object.values(mat)) if (value?.isTexture) textures.add(value);
    }
  });
  textures.forEach(texture => { texture.source?.data?.close?.(); texture.dispose(); });
  materials.forEach(material => material.dispose());
  geometries.forEach(geometry => geometry.dispose());
  skeletons.forEach(skeleton => skeleton.dispose());
}

export function mountHuman(container, {onStatus = () => {}} = {}) {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
  canvas.setAttribute('aria-label', '의자에 앉아 노트북을 사용하는 사람의 3D 모형');
  const report = (state, message = '') => {
    container.dataset.humanState = state;
    onStatus({state, message});
  };
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'low-power' });
  } catch {
    report('error', '3D 장면을 열려면 브라우저에서 그래픽 가속을 켜 주세요.');
    return {ready: Promise.resolve(false), setFrame(){}, setHand(){}, setView(){}, setChairOffset(){}, async setChairType(){return false;}, dispose(){}};
  }
  container.append(canvas);
  report('loading', '인체 모델을 불러오는 중');
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.65));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xcbd9d3);
  scene.fog = new THREE.FogExp2(0xcbd9d3, .032);
  scene.add(new THREE.HemisphereLight(0xfffaf0, 0x8b9e92, 1.55));
  const key = new THREE.DirectionalLight(0xffefd9, 2.65);
  key.position.set(-2.5, 4.2, 3.0);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, {left:-1.65,right:1.65,top:1.65,bottom:-1.65,near:.2,far:9});
  key.shadow.normalBias = .009;
  key.shadow.bias = -.0004;
  key.shadow.intensity = .58;
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xecf5ff, 1.12);
  fill.position.set(2, 2.0, -2.0);
  scene.add(fill);
  const studio = buildStudio(THREE, scene);
  const person = new THREE.Group();
  const scanAnchor = new THREE.Group();
  scene.add(person, scanAnchor);
  let scannedChair, scanLoad, requestedChair = 'model';
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .05, 35);
  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, .69, .22);
  controls.enablePan = false;
  controls.minZoom = .7;
  controls.maxZoom = 2.7;
  controls.maxPolarAngle = Math.PI*.49;
  controls.minPolarAngle = Math.PI*.10;
  let disposed = false, raf = 0, rig = null, tween = null, activeFrame = null, hand = 'right';
  function render(at) {
    raf = 0;
    if (disposed || !container.clientWidth || !container.clientHeight) return;
    if (tween && rig) {
      const portion = clamp((at-tween.time)/165, 0, 1);
      const f = portion*(2-portion);
      rig.joints.forEach((joint,i) => joint.quaternion.slerpQuaternions(tween.from[i],tween.to[i],f));
      if (portion >= 1) tween = null;
    }
    renderer.render(scene,camera);
    if (tween) invalidate();
  }
  function invalidate() {
    if (!disposed && !raf) raf = requestAnimationFrame(render);
  }
  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    const aspect = w/h;
    const halfH = Math.max(.87, .94/aspect);
    camera.left = -aspect*halfH;
    camera.right = aspect*halfH;
    camera.top = halfH; camera.bottom = -halfH;
    camera.updateProjectionMatrix();
    renderer.setSize(w,h,false);
    invalidate();
  }
  function setView(name='three-quarter') {
    const orientation = viewOffsets[name] || viewOffsets['three-quarter'];
    camera.position.set(...orientation).add(controls.target);
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    controls.update();
    invalidate();
  }
  function updatePose(immediate=false) {
    if (!rig) return;
    const from = rig.capture();
    const to = rig.seatedPose(hand, activeFrame);
    if (!immediate) {
      rig.restore(from);
      tween = {from,to,time:performance.now()};
    } else tween = null;
    invalidate();
  }
  async function setChairType(type) {
    if (disposed || !['scan','model'].includes(type)) return false;
    requestedChair = type;
    if (type === 'scan' && !scannedChair) {
      scanLoad ??= import('./workspace-scan-chair.mjs')
        .then(module => module.loadScannedChair({renderer,scene,onDirty:invalidate}))
        .then(chair => {
          if (disposed) { chair.dispose(); return false; }
          scannedChair = chair;
          scannedChair.object.visible = requestedChair === 'scan';
          scanAnchor.add(scannedChair.object);
          return true;
        }).catch(() => { scanLoad = null; return false; });
      if (!await scanLoad || disposed || requestedChair !== type) return false;
    }
    studio.chair.visible = type === 'model';
    if (scannedChair) scannedChair.object.visible = type === 'scan';
    invalidate();
    return true;
  }
  setView();
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  controls.addEventListener('change',invalidate);
  resize();
  const ready = new GLTFLoader().loadAsync(asset).then(gltf => {
    if (disposed) { disposeResources(gltf.scene); return false; }
    person.add(gltf.scene);
    rig = buildRig(gltf.scene);
    updatePose(true);
    report('ready');
    return true;
  }).catch(() => {
    if (!disposed) report('error','인체 모델을 불러오지 못했습니다.');
    return false;
  });
  return {
    ready,
    setFrame(frame) { activeFrame = frame; updatePose(); },
    setHand(side) {
      if (!['left','right'].includes(side) || side === hand) return;
      hand = side;
      studio.setHand(hand);
      updatePose();
    },
    setView,
    setChairType,
    setChairOffset({x=0,z=0} = {}) {
      const nextX = clamp(Number(x)||0,-.25,.25), nextZ = clamp(Number(z)||0,-.25,.25);
      person.position.set(nextX,0,nextZ);
      studio.setChairOffset(nextX,nextZ);
      scanAnchor.position.copy(person.position);
      invalidate();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      controls.dispose();
      if (scannedChair) {
        scanAnchor.remove(scannedChair.object);
        scannedChair.dispose();
      }
      disposeResources(scene);
      key.shadow.dispose();
      renderer.dispose();
      canvas.remove();
    }
  };
}
