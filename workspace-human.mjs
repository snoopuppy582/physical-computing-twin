import * as THREE from './vendor/three/three.module.js';
import { GLTFLoader } from './vendor/three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from './vendor/three/addons/controls/OrbitControls.js';
import { buildStudio } from './workspace-human-studio.mjs?v=5';
import { createDeskDevice } from './workspace-desk-device.mjs?v=v10-1';
import { createDeskPicker, bindDeskSelection } from './workspace-desk-pick.mjs?v=v10-1';
import { armDirections } from './workspace-arm-retarget.mjs?v=wrist-source1';
import { createSkeletonView } from './workspace-skeleton.mjs?v=perf1';
import { createMapOverlay } from './workspace-map-overlay.mjs';
import {coherentPoints, mapPoints, mapDrivesBody} from './workspace-map-pose.mjs?v=wrist-source1';

const asset = new URL('./assets/human/human.glb', import.meta.url).href;
const vec = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = THREE.MathUtils.clamp;
const sides = ['Left', 'Right'];
const worldPosition = object => object.getWorldPosition(new THREE.Vector3());
const jointPosition = new THREE.Vector3(), jointScale = new THREE.Vector3();
const jointRotation = new THREE.Quaternion(), parentRotation = new THREE.Quaternion();
const segment = new THREE.Vector3(), targetDirection = new THREE.Vector3();
const offset = new THREE.Quaternion();

// Each caller has refreshed the joint and its ancestors together. Reading their
// matrices directly avoids walking the same chain again for every quaternion.
function rotateWorld(joint, rotation) {
  joint.matrixWorld.decompose(jointPosition, jointRotation, jointScale);
  joint.parent.matrixWorld.decompose(jointPosition, parentRotation, jointScale);
  joint.quaternion.copy(parentRotation.invert().multiply(rotation.multiply(jointRotation)));
}

function aim(joint, child, direction) {
  child.updateWorldMatrix(true, false);
  segment.setFromMatrixPosition(child.matrixWorld).sub(jointPosition.setFromMatrixPosition(joint.matrixWorld)).normalize();
  rotateWorld(joint, offset.setFromUnitVectors(segment, targetDirection.copy(direction).normalize()));
}

function axisRotation(joint, axis, radians) {
  joint.updateWorldMatrix(true, false);
  rotateWorld(joint, offset.setFromAxisAngle(axis, radians));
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
  hand.updateWorldMatrix(true, false);
  // The three knuckles are direct children of this hand on the shipped rig.
  const knuckle = finger => bones[side + 'Hand' + finger + '1'].position.clone().applyMatrix4(hand.matrixWorld);
  const cross = knuckle('Index').sub(knuckle('Pinky'));
  const forward = knuckle('Middle').sub(jointPosition.setFromMatrixPosition(hand.matrixWorld)).normalize();
  const current = basis(forward, cross);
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
  const restore = rotations => joints.forEach((j, i) => j.quaternion.copy(rotations[i]));
  const pelvis = worldPosition(bones.Hips);
  model.position.sub(pelvis).add(vec(0, .563, -.015));
  model.updateWorldMatrix(true, true);
  const shoulderBreadth = worldPosition(bones.LeftArm).distanceTo(worldPosition(bones.RightArm));

  const armLengths = sides.map(side => {
    const sign = side === 'Left' ? 1 : -1;
    aim(bones[side+'UpLeg'], bones[side+'Leg'], vec(sign*.10, -.015, 1));
    aim(bones[side+'Leg'], bones[side+'Foot'], vec(sign*.04, -1, -.04));
    aim(bones[side+'Foot'], bones[side+'ToeBase'], vec(sign*.06, -.47, 1));
    const elbow = worldPosition(bones[side+'ForeArm']);
    return [worldPosition(bones[side+'Arm']).distanceTo(elbow), worldPosition(bones[side+'Hand']).distanceTo(elbow)];
  });
  const seatedRest = joints.map(j => j.quaternion.clone());
  const baseHeight=model.position.y;
  const floor=()=>Math.min(worldPosition(bones.LeftFoot).y,worldPosition(bones.RightFoot).y);
  const seatedFloor=floor();
  let standing=false, lastLegs=null, lastSeen=-Infinity;

  const auxTimes={};
  let rightWrist=null;
  // Analytic two-link reach for the neutral pose only. Recorded joint
  // directions always take priority. Avoid stretching with a distant chair.
  function reachRest(side, lengths, target, pole, palm) {
    const arm=bones[side+'Arm'], elbow=bones[side+'ForeArm'];
    const direction=target.clone().sub(worldPosition(arm));
    const [a,b]=lengths;
    const distance=clamp(direction.length(),Math.abs(a-b)+.001,a+b-.001);
    direction.normalize();
    pole.addScaledVector(direction,-pole.dot(direction)).normalize();
    const along=(a*a+distance*distance-b*b)/(2*distance);
    const bend=Math.sqrt(Math.max(0,a*a-along*along));
    const humerus=direction.clone().multiplyScalar(along).addScaledVector(pole,bend);
    aim(arm,elbow,humerus);
    aim(elbow,bones[side+'Hand'],direction.multiplyScalar(distance).sub(humerus));
    orientHand(bones,side,palm);
  }
  function seatedPose(hand, frame, mapped, auxiliary=[], atDesk=false) {
    for(const key of Object.keys(auxTimes))delete auxTimes[key];
    function backup(indices) {
      let best=null,quality=0;
      for(const source of auxiliary){
        if(Date.now()-source.time>400)continue;
        const score=Math.min(...indices.map(i=>source.points.get(i)?.score ?? 0));
        if(score>quality){best=source;quality=score;}
      }
      if(!best)return null;
      auxTimes[best.slot]=best.time;
      return best.points;
    }
    restore(seatedRest);
    const frontPoint = index => trackedPoint(frame,index);
    function group(indices){
      const points=coherentPoints(mapped,indices,frontPoint);
      if(points.every(Boolean))return points;
      const other=backup(indices);
      return other?indices.map(i=>other.get(i)):points;
    }
    const legs=sides.map((side,i)=>{
      const [hip,knee,ankle]=group([23+i,25+i,27+i]);
      if(!hip || !knee || !ankle)return null;
      const thigh=knee.clone().sub(hip), shin=ankle.clone().sub(knee);
      if(thigh.length()<.07 || shin.length()<.07)return null;
      return [thigh.normalize(),shin.normalize()];
    });
    const now=performance.now();
    if(legs.some(Boolean)){
      lastLegs=legs;lastSeen=now;
      const extension=legs.filter(Boolean).map(([a,b])=>Math.min(a.dot(b),-a.y,-b.y));
      const score=Math.min(...extension);
      if(score>.78)standing=true;
      else if(score<.55)standing=false;
    } else if(!frame && !mapped?.size || now-lastSeen>600){standing=false;lastLegs=null;}
    model.position.y=baseHeight;
    if(lastLegs) for(const [i,side] of sides.entries()){
      const measured=lastLegs[i];
      if(!measured && !standing)continue;
      const [thigh,shin]=measured || [vec(0,-1,0),vec(0,-1,0)];
      aim(bones[side+'UpLeg'],bones[side+'Leg'],thigh);
      aim(bones[side+'Leg'],bones[side+'Foot'],shin);
    }
    if(lastLegs)model.position.y+=clamp(seatedFloor-floor(),-.13,.62);
    const [shoulderLeft,shoulderRight] = group([11,12]);
    if (!shoulderLeft && !shoulderRight && !standing) {
      axisRotation(bones.Spine,vec(1,0,0),.043);
      axisRotation(bones.Neck,vec(1,0,0),.115);
      axisRotation(bones.Head,vec(0,1,0),.158);
    }
    const [trunkLeft,trunkRight,hipLeft,hipRight] = group([11,12,23,24]);
    // With seated hips outside the frame, the relative approach cue can still
    // animate a small torso movement without claiming a measured spine angle.
    let trunkRoll = 0;
    if (trunkLeft && trunkRight && hipLeft && hipRight) {
      const spine = trunkLeft.clone().add(trunkRight).sub(hipLeft).sub(hipRight);
      const lean = clamp(Math.atan2(spine.z, spine.y), -.4, 1.42);
      const sway = clamp(-Math.atan2(spine.x, spine.y), -.85, .85);
      trunkRoll = sway;
      axisRotation(bones.Spine, vec(1,0,0), lean*.58);
      axisRotation(bones.Spine1, vec(1,0,0), lean*.42);
      axisRotation(bones.Spine, vec(0,0,1), sway*.55);
      axisRotation(bones.Spine1, vec(0,0,1), sway*.45);
    } else if (shoulderLeft && shoulderRight && Number.isFinite(frame?.leanCue)) {
      const lean = clamp(frame.leanCue, -1, 1) * .32;
      axisRotation(bones.Spine, vec(1,0,0), lean*.58);
      axisRotation(bones.Spine1, vec(1,0,0), lean*.42);
    }
    if (shoulderLeft && shoulderRight) {
      const axis = shoulderLeft.clone().sub(shoulderRight);
      axisRotation(bones.Spine2, vec(0,1,0), clamp(-Math.atan2(axis.z,axis.x), -.55, .55)*.65);
      const shoulderRoll=clamp(Math.atan2(axis.y,axis.x),-.85,.85);
      if (!hipLeft || !hipRight) {
        axisRotation(bones.Spine,vec(0,0,1),shoulderRoll*.4);
        axisRotation(bones.Spine1,vec(0,0,1),shoulderRoll*.35);
        trunkRoll=shoulderRoll*.75;
      }
      axisRotation(bones.Spine2,vec(0,0,1),clamp(shoulderRoll-trunkRoll,-.28,.28));
      const [neckLeft,neckRight,earLeft,earRight] = coherentPoints(mapped,[11,12,7,8],frontPoint);
      if (neckLeft && neckRight && earLeft && earRight) {
        const headUp = earLeft.clone().add(earRight).sub(neckLeft).sub(neckRight);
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
      let {upper, forearm, hand: palm, wristInput, elbowEstimated} = armDirections(frame, sideIndex, ...armLengths[sideIndex], shoulderBreadth,mapped);
      let wrist=wristInput ? {mode:wristInput,slots:wristInput==='map'?(mapped.get(15+sideIndex)?.sources ?? []):['front'],elbowEstimated} : null;
      const arm=[11+sideIndex,13+sideIndex,15+sideIndex];
      if(!arm.every(i=>mapped?.has(i)) && !arm.every(i=>frontPoint(i))){
        const complete=backup(arm);
        const alternate=complete || backup([arm[0],arm[2]]);
        if(alternate){
          const observed=armDirections(null,sideIndex,...armLengths[sideIndex],shoulderBreadth,alternate);
          if(observed.forearm){
            const source=auxiliary.find(item=>item.points===alternate);
            wrist={mode:'aux',slots:[source.slot],elbowEstimated:observed.elbowEstimated};
          }
          upper=observed.upper ?? upper; forearm=observed.forearm ?? forearm;
        }
      }
      if(side==='Right')rightWrist=wrist;
      if(atDesk && !standing && !upper && !forearm && !palm && !frame && !mapped?.size) {
        const mouse = side==='Right' && mousing;
        const target = mouse ? vec(-.379,.724,.151)
          : side==='Left' ? vec(.141,.766,.303) : vec(-.203,.813,.281);
        reachRest(side,armLengths[sideIndex],target,vec(sign*.58,-1,-.67),
          mouse ? vec(.054,.025,1) : vec(-sign*.16,.09,1));
        continue;
      }
      aim(bones[side+'Arm'], bones[side+'ForeArm'], upper || vec(sign*.13,-.92,mousing ? .20 : .36));
      aim(bones[side+'ForeArm'], bones[side+'Hand'], forearm || vec(sign*(mousing ? .15 : -.36), .12,.98));
      orientHand(bones, side, palm || forearm || vec(sign*(mousing ? -.02 : -.16),-.10,1));
    }
  }
  function readPose(){
    const head=worldPosition(bones.Head), hip=worldPosition(bones.Hips);
    return {standing, headSide:head.x-hip.x, hipHeight:hip.y, right:worldPosition(bones.RightHand).y-worldPosition(bones.RightArm).y,
      left:worldPosition(bones.LeftHand).y-worldPosition(bones.LeftArm).y,
      headHeight:head.y-hip.y, headForward:head.z-hip.z};
  }
  return { get rightWrist(){return rightWrist;}, auxTimes, bones, joints, seatedPose, readPose, get standing(){return standing;} };
}

const viewOffsets = {
  'three-quarter': [-2.25, 1.67, -2.14],
  side: [3, .23, -.16],
  front: [-.22, .78, 3.1],
  mirror: [0, 0, 3.1],
  laptop: [-.52, .65, -1.21],
  fan: [-.23, 1.24, -.82]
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

export function mountHuman(container, {place = 'home', onStatus = () => {}, onRoomState = () => {}, onPoseDrawn = () => {}} = {}) {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
  canvas.setAttribute('aria-hidden', 'true');
  container.dataset.lidState = 'unknown';
  container.dataset.screenState = 'unmeasured';
  container.dataset.mapPose = 'false';
  container.dataset.fanDuty = '0';
  const report = (state, message = '') => {
    container.dataset.humanState = state;
    onStatus({state, message});
  };
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'low-power' });
  } catch {
    report('error', '3D 장면을 열려면 브라우저에서 그래픽 가속을 켜 주세요.');
    function setPlace(value) {
      container.dataset.place = value;
      container.dataset.roomState = value === 'away' ? 'away' : 'fallback';
      onRoomState(container.dataset.roomState);
    }
    setPlace(place);
    return {ready: Promise.resolve(false), setPlace, setMapJoints(){return 0;}, setFrame(){}, setHand(){}, setView(){}, setChairOffset(){}, setBodyMode(){}, setLidState(){}, setScreenAngle(){}, setTemperatures(){}, setFanDuty(){}, async setChairType(){return false;}, dispose(){}};
  }
  container.append(canvas);
  report('loading', '인체 모델을 불러오는 중');
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.65));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xd5d8d8);
  scene.fog = new THREE.FogExp2(0xd5d8d8, .032);
  scene.add(new THREE.HemisphereLight(0xfffbf6, 0x95877d, 1.48));
  const key = new THREE.DirectionalLight(0xfff1df, 2.32);
  key.position.set(-2.8, 4.4, 1.3);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, {left:-1.65,right:1.65,top:1.65,bottom:-1.65,near:.2,far:9});
  key.shadow.normalBias = .0012;
  key.shadow.bias = -.00012;
  key.shadow.intensity = .58;
  scene.add(key,key.target);
  const fill = new THREE.DirectionalLight(0xe6efff, .86);
  fill.position.set(2, 2.0, -2.0);
  scene.add(fill);
  const device = createDeskDevice();
  scene.add(device.root);
  const studio = buildStudio(THREE, scene, device);
  // This scene has one shared keyboard, including in the reference room.
  studio.setFanCutaway(true);
  const person = new THREE.Group();
  const scanAnchor = new THREE.Group();
  const overlay = createMapOverlay();
  scene.add(person, scanAnchor, overlay.root);
  let activePlace, placeRevision = 0, loadController;
  const retiringRooms = new Set();
  let roomScan, roomLoad, skeletonView, requestedChair = 'scan', bodyMode = 'human';
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .05, 35);
  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, .84, .22);
  controls.enablePan = false;
  controls.minZoom = .7;
  controls.maxZoom = 2.7;
  controls.maxPolarAngle = Math.PI*.5;
  controls.minPolarAngle = Math.PI*.10;
  let disposed = false, raf = 0, rig = null, lastPoseTime = null, activeFrame = null, hand = 'right';
  let previousPose;
  let auxiliary=[];
  let mappedPoints = new Map(), mapPoseLive = false, poseDirty = false;
  let activeView = 'three-quarter', lastFanFrame = null, screenAngle = null, lidState = null;
  const pick = createDeskPicker(camera, device, container.dataset, scanAnchor.position);
  const unbindSelection = bindDeskSelection(container, canvas, ndc => pick(ndc, rig?.bones, roomScan));
  function render(now) {
    raf = 0;
    if (disposed || !container.clientWidth || !container.clientHeight) return;
    const drawingPose = poseDirty && !!rig;
    if (poseDirty) { poseDirty = false; updatePose(); }
    if (drawingPose && person.visible) renderer.shadowMap.needsUpdate = true;
    roomScan?.updateCutaway(camera, controls.target, activeView);
    // The rotor is under the laptop. Only the exposed fan needs continuous
    // redraws. Keep the scan idle between observations in all other views.
    if (activeView === 'fan' && device.fan.visible && device.fanDuty > 0) {
      if (lastFanFrame !== null) device.advance(Math.min(.1, (now - lastFanFrame) / 1000));
      lastFanFrame = now;
      invalidate();
    }
    renderer.render(scene,camera);
    if (drawingPose) onPoseDrawn(rig.readPose,rig.auxTimes,rig.rightWrist);
    if (roomScan && container.dataset.roomState === 'rendering' &&
        (roomScan.spark.activeSplats > 0 || !roomScan.spark.visible)) roomState('ready');
  }
  function invalidate() {
    if (!disposed && !raf) raf = requestAnimationFrame(render);
  }
  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    const aspect = w/h;
    const halfH = activeView === 'laptop' ? Math.max(.271, .275/aspect)
      : activeView === 'fan' ? Math.max(.187, .238/aspect)
      : activeView === 'three-quarter' ? Math.max(.903,.961/aspect) : Math.max(.98, .94/aspect);
    camera.left = -aspect*halfH;
    camera.right = aspect*halfH;
    camera.top = halfH; camera.bottom = -halfH;
    camera.updateProjectionMatrix();
    renderer.setSize(w,h,false);
    invalidate();
  }
  function setView(name='three-quarter') {
    activeView = Object.hasOwn(viewOffsets,name) ? name : 'three-quarter';
    container.dataset.cameraView = activeView;
    const orientation = viewOffsets[activeView];
    device.setView(activeView);
    lastFanFrame = null;
    const closeup = activeView === 'laptop' || activeView === 'fan';
    const wasVisible = person.visible;
    person.visible = scanAnchor.visible = !closeup;
    overlay.root.visible = !closeup && mappedPoints.size > 0;
    if (!wasVisible && person.visible) skeletonView?.update();
    applyChair();
    if (activeView === 'laptop') {
      device.hinge.getWorldPosition(controls.target).add(vec(.005,.036,-.067));
    }
    else if (activeView === 'fan') device.fan.getWorldPosition(controls.target).y -= .012;
    else if (activeView === 'three-quarter') controls.target.set(-.14,.707,.153);
    else controls.target.set(0,.68,.22);
    camera.position.set(...orientation).add(controls.target);
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    controls.enableRotate = activeView !== 'mirror';
    controls.update();
    resize();
  }
  function updatePose(immediate=false) {
    if (!rig) return;
    const tracking = activeFrame || mapPoseLive;
    const blend = !immediate && tracking && lastPoseTime !== null;
    if (blend) rig.joints.forEach((joint,i) => previousPose[i].copy(joint.quaternion));
    const atDesk = !!roomScan && activePlace==='home' && activeView==='three-quarter';
    rig.seatedPose(hand,activeFrame,mappedPoints,auxiliary,atDesk);
    const now = performance.now();
    if (blend) {
      // Pose and room observations that arrive together share one update.
      const weight = 1 - Math.exp(-(now-lastPoseTime)/40);
      rig.joints.forEach((joint,i) => joint.quaternion.copy(previousPose[i].slerp(joint.quaternion,weight)));
    }
    if (!rig.standing) {person.position.x=scanAnchor.position.x;person.position.z=scanAnchor.position.z;}
    skeletonView?.update();
    container.dataset.stance=rig.standing?'standing':'seated';
    lastPoseTime = tracking ? now : null;
  }
  function queuePose() {
    poseDirty = true;
    invalidate();
  }
  function applyChair() {
    const away = activePlace === 'away';
    const faceOn = activeView === 'front' || activeView === 'mirror';
    const side = activeView === 'side';
    const useScan = !away && !!roomScan && requestedChair === 'scan' && !faceOn && !side;
    // Silhouettes need the complete reference chair: the back of the
    // scanned seat was unseen during capture and has large holes here.
    studio.setRoomVisible(away || (!faceOn && (!roomScan || side)), away);
    studio.chair.visible = !away && !useScan && person.visible;
    // The reference tabletop begins further from the chair and sits 29 mm
    // higher than the scan. Keep the entire pad on it, including the front.
    const shift = !roomScan || side;
    const dy = (shift ? .029 : 0) - device.root.position.y;
    const dz = (shift ? .092 : 0) - device.root.position.z;
    device.root.position.set(0,shift ? .029 : 0,shift ? .092 : 0);
    if (!person.visible && (dy || dz)) {
      controls.target.y += dy; camera.position.y += dy;
      controls.target.z += dz; camera.position.z += dz;
    }
    // Concentrate texels on the assembly for millimetre-scale relief.
    const span = person.visible ? 1.55 : .39;
    key.target.position.copy(device.fan.position).add(device.root.position);
    if (person.visible) key.target.position.set(0,.56,.15);
    key.target.updateMatrixWorld();
    Object.assign(key.shadow.camera,{left:-span,right:span,top:span,bottom:-span});
    key.shadow.camera.updateProjectionMatrix();
    renderer.shadowMap.needsUpdate = true;
    if (rig && person.visible) queuePose();
    if (roomScan) roomScan.chair.visible = useScan;
    container.dataset.chairType = away ? 'reference' : useScan ? 'scan' : 'model';
    invalidate();
  }
  function roomState(state) {
    container.dataset.roomState = state;
    onRoomState(state);
  }
  function ensureRoom() {
    if (disposed || activePlace !== 'home') return Promise.resolve(false);
    if (roomLoad) return roomLoad;
    const revision = placeRevision;
    loadController = new AbortController();
    const signal = loadController.signal;
    roomState('loading');
    roomLoad = import('./workspace-room.mjs?v=v10-1')
      .then(module => module.loadWorkstationScan({renderer,onDirty:invalidate,device,signal}))
      .then(scan => {
        if (disposed || revision !== placeRevision) { scan.dispose(); return false; }
        roomScan = scan;
        scene.add(scan.fixed, scan.spark);
        scanAnchor.add(scan.chair);
        applyChair();
        roomState('rendering');
        return true;
      }).catch(() => {
        if (!disposed && revision === placeRevision) {
          roomLoad = null;
          applyChair();
          roomState('fallback');
        }
        return false;
      });
    return roomLoad;
  }
  function setMapJoints(joints) {
    mappedPoints = mapPoints(activePlace === 'home' && roomScan ? joints : []);
    const count = overlay.setJoints(mappedPoints);
    if (!person.visible) overlay.root.visible = false;
    mapPoseLive = mapDrivesBody(mappedPoints);
    container.dataset.mapPose = String(mapPoseLive);
    container.dataset.mapJoints = String(count);
    queuePose();
    return count;
  }
  function retireRoom() {
    if (!roomScan) return;
    const cleanup = roomScan.dispose();
    roomScan = null;
    retiringRooms.add(cleanup);
    cleanup.finally(() => retiringRooms.delete(cleanup));
  }
  function setPlace(value) {
    if (!['home','away'].includes(value) || disposed || value === activePlace) return;
    activePlace = value;
    container.dataset.place = value;
    ++placeRevision;
    loadController?.abort();
    roomLoad = null;
    retireRoom();
    setMapJoints([]);
    applyChair();
    if (value === 'home') ensureRoom();
    else roomState('away');
  }
  async function setChairType(type) {
    if (disposed || activePlace !== 'home' || !['scan','model'].includes(type)) return false;
    requestedChair = type;
    applyChair();
    if (type === 'scan' && !roomScan && !await ensureRoom()) return false;
    return !disposed && requestedChair === type;
  }
  function setBodyMode(mode) {
    if (!['human','skeleton'].includes(mode)) return;
    bodyMode = mode;
    container.dataset.bodyMode = mode;
    skeletonView?.setMode(mode);
    renderer.shadowMap.needsUpdate = true;
    invalidate();
  }
  function updateLid() {
    if (device.hinge.visible) renderer.shadowMap.needsUpdate = true;
    device.setScreenAngle(lidState === 'closed' ? device.closedAngleDeg : screenAngle);
    invalidate();
  }
  setBodyMode('human');
  setPlace(place);
  setView();
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  controls.addEventListener('change',invalidate);
  resize();
  const ready = new GLTFLoader().loadAsync(asset).then(gltf => {
    if (disposed) { disposeResources(gltf.scene); return false; }
    person.add(gltf.scene);
    rig = buildRig(gltf.scene);
    previousPose = rig.joints.map(() => new THREE.Quaternion());
    updatePose(true);
    renderer.shadowMap.needsUpdate = true;
    skeletonView = createSkeletonView(gltf.scene, person);
    skeletonView.setMode(bodyMode);
    invalidate();
    report('ready');
    return true;
  }).catch(() => {
    if (!disposed) report('error','인체 모델을 불러오지 못했습니다.');
    return false;
  });
  return {
    ready,
    setAuxiliary(samples) {
      auxiliary=samples.map(s=>({slot:s.slot,time:s.time,points:new Map(s.body.map(([i,x,y,z,score])=>{
        const point=vec(x,y,z);point.score=score;return [i,point];
      }))}));
      queuePose();
    },
    setFrame(frame) { activeFrame = frame; queuePose(); },
    setHand(side) {
      if (!['left','right'].includes(side) || side === hand) return;
      hand = side;
      studio.setHand(hand);
      queuePose();
    },
    setView,
    setChairType,
    setBodyMode,
    setPlace,
    setMapJoints,
    setLidState(value) {
      lidState = value === 'open' || value === 'closed' ? value : null;
      container.dataset.lidState = lidState || 'unknown';
      updateLid();
    },
    setScreenAngle(degrees) {
      screenAngle = Number.isFinite(degrees) ? degrees : null;
      container.dataset.screenState = screenAngle === null ? 'unmeasured' : 'live';
      if (screenAngle === null) delete container.dataset.screenAngle;
      else container.dataset.screenAngle = String(screenAngle);
      updateLid();
    },
    setTemperatures(sample) {
      if (device.setTemperatures(sample)) invalidate();
    },
    setFanDuty(percent,rpm=null) {
      const previous = device.fanDuty;
      device.setFanDuty(percent,rpm);
      container.dataset.fanDuty = String(device.fanDuty);
      if (!device.fanDuty) lastFanFrame = null;
      if (previous !== device.fanDuty) invalidate();
    },
    setChairOffset({x=0,z=0} = {}) {
      const nextX = clamp(Number(x)||0,-.25,.25), nextZ = clamp(Number(z)||0,-.25,.25);
      if(!rig?.standing)person.position.set(nextX,0,nextZ);
      studio.setChairOffset(nextX,nextZ);
      scanAnchor.position.set(nextX,0,nextZ);
      queuePose();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      unbindSelection();
      controls.dispose();
      loadController?.abort();
      retireRoom();
      overlay.dispose();
      skeletonView?.dispose();
      device.dispose();
      disposeResources(scene);
      key.shadow.dispose();
      Promise.allSettled([...retiringRooms]).then(() => renderer.dispose());
      canvas.remove();
    }
  };
}
