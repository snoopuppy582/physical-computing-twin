import {Box3, Matrix4, Ray, Raycaster, Vector2, Vector3} from './vendor/three/three.module.js';

const views = {
  screen:'angle', laptop:'cooling', fan:'cooling',
  person:'workspace', chair:'workspace', desk:'history'
};

const limbs = [['Hips','Spine2',.132], ['Spine2','Neck',.105], ['Neck','Head',.055],
  ['LeftArm','RightArm',.065]];
for (const side of ['Left', 'Right']) {
  limbs.push([side+'Arm',side+'ForeArm',.049], [side+'ForeArm',side+'Hand',.039],
    [side+'Hand',side+'HandMiddle1',.036], [side+'UpLeg',side+'Leg',.075],
    [side+'Leg',side+'Foot',.052], [side+'Foot',side+'ToeBase',.048]);
}

// Work in metres, using the same chair-centred frame as the scan. Only test
// small solids and joint segments, never the splat clouds or skinned triangles.
export function createDeskPicker(camera, device, state, chairOffset) {
  const caster = new Raycaster(), localRay = new Ray(), inverse = new Matrix4();
  const bounds = new Box3(), hit = new Vector3(), a = new Vector3(), b = new Vector3();
  const chair = new Matrix4();

  return function pick(ndc, bones, scan) {
    camera.updateMatrixWorld();
    caster.setFromCamera(ndc, camera);
    const ray = caster.ray;
    let nearest = camera.far, selected = null;
    function consider(name, distance) {
      if (distance >= camera.near && distance < nearest) {
        selected = name;
        nearest = distance;
      }
    }
    function box(name, transform, x0,y0,z0, x1,y1,z1) {
      bounds.min.set(x0,y0,z0);
      bounds.max.set(x1,y1,z1);
      const local = transform ? localRay.copy(ray).applyMatrix4(inverse.copy(transform).invert()) : ray;
      if (!local.intersectBox(bounds, hit)) return;
      if (transform) hit.applyMatrix4(transform);
      if (scan && name === 'desk' && state.cameraView !== 'side' && !scan.containsVisiblePoint(hit)) return;
      consider(name, ray.origin.distanceTo(hit));
    }

    const half = device.lidWidth / 2;
    if (device.hinge.visible) {
      device.hinge.updateWorldMatrix(true, false);
      box('screen', device.hinge.matrixWorld, -half,0,-.003, half,device.lidHeight,.004);
    }
    if (device.fan.visible) {
      device.fan.updateWorldMatrix(true, false);
      box('fan', device.fan.matrixWorld, -.18,-.047,-.13, .18,.015,.137);
    }
    if (device.deck.visible && state.cameraView !== 'fan') {
      device.deck.updateWorldMatrix(true, false);
      box('laptop', device.deck.matrixWorld, -half,-.01,-device.lidHeight/2, half,.008,device.lidHeight/2);
    }
    const closeup = state.cameraView === 'fan' || state.cameraView === 'laptop';
    if (!closeup && bones) {
      // The live joint matrices already include chair motion and standing.
      a.set(0,.088,.033).applyMatrix4(bones.Head.matrixWorld);
      const headRadius = .096;
      const distanceSq = ray.distanceSqToPoint(a);
      if (distanceSq <= headRadius ** 2) {
        ray.closestPointToPoint(a, hit);
        consider('person', ray.origin.distanceTo(hit) - Math.sqrt(headRadius ** 2 - distanceSq));
      }
      for (const [from, to, width] of limbs) {
        a.setFromMatrixPosition(bones[from].matrixWorld);
        b.setFromMatrixPosition(bones[to].matrixWorld);
        const radius = state.bodyMode === 'skeleton' ? .023 : width;
        const d2 = ray.distanceSqToSegment(a, b, hit);
        if (d2 <= radius ** 2) consider('person', ray.origin.distanceTo(hit) - Math.sqrt(radius ** 2 - d2));
      }
    }

    // The scanned tabletop and chair have different outlines from the
    // procedural room. The away scene uses a narrower desk and a stool.
    const away = state.chairType === 'reference';
    const posture = state.cameraView === 'front' || state.cameraView === 'mirror';
    if (away) box('desk', null, -.44,.688,.31, .44,.708,.83);
    else if (!posture) {
      if (scan && state.cameraView !== 'side') box('desk', null, -.83,.65,.15, .34,.684,.58);
      else box('desk', null, -.62,.677,.312, .62,.706,.922);
    }
    if (closeup) return selected;
    chair.makeTranslation(chairOffset);
    if (state.chairType === 'scan') {
      box('chair', chair, -.26,.39,-.22, .23,.5,.19);
      box('chair', chair, -.2,.52,-.34, .2,.76,-.22);
      box('chair', chair, -.2,.76,-.45, .22,1,-.31);
      box('chair', chair, -.09,1,-.45, .15,1.09,-.39);
    } else if (away) box('chair', chair, -.22,.422,-.22, .22,.458,.22);
    else {
      box('chair', chair, -.22,.4,-.2, .22,.47,.2);
      box('chair', chair, -.2,.56,-.29, .2,1.08,-.155);
    }
    box('chair', chair, -.03,.09,-.045, .03,.41,.03);
    return selected;
  };
}

// OrbitControls owns pointer capture. Observe the full gesture alongside it
// so a drag returning to its start, a pinch or a cancelled touch cannot click.
export function bindDeskSelection(container, canvas, pick) {
  const ndc = new Vector2();
  const controller = new AbortController(), {signal} = controller;
  let press;
  function target(event) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    ndc.set(2 * (event.clientX - rect.left) / rect.width - 1, 1 - 2 * (event.clientY - rect.top) / rect.height);
    return Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1 ? pick(ndc) : null;
  }
  function moved(event) {
    return Math.hypot(event.clientX - press.x, event.clientY - press.y) > (event.pointerType === 'touch' ? 8 : 4);
  }
  function cancel() {
    press = null;
    canvas.style.cursor = '';
  }
  canvas.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || press) return cancel();
    press = {id:event.pointerId, x:event.clientX, y:event.clientY, object:target(event)};
  }, {signal});
  canvas.addEventListener('pointermove', event => {
    if (press && (event.pointerId !== press.id || moved(event))) cancel();
    if (event.pointerType !== 'touch' && !press) {
      canvas.style.cursor = event.buttons ? 'grabbing' : target(event) ? 'pointer' : '';
    }
  }, {signal});
  canvas.addEventListener('pointerup', event => {
    const object = press?.object;
    const select = object && event.pointerId === press.id && !moved(event) && target(event) === object;
    cancel();
    if (!select) return;
    if (event.pointerType !== 'touch') canvas.style.cursor = 'pointer';
    container.dispatchEvent(new CustomEvent('desk-select', {detail:{view:views[object], object}, bubbles:true}));
  }, {signal});
  for (const type of ['pointercancel', 'pointerleave', 'wheel']) canvas.addEventListener(type, cancel, {signal});
  return () => { controller.abort(); cancel(); };
}
