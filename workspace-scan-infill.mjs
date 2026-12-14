import * as T from './vendor/three/three.module.js';
import {contact} from './workspace-surface.mjs';

const smooth = T.MathUtils.smoothstep;
// Local repair in the chair-centred metre frame. Never touch the compressed
// survey or the registration features used for camera localisation.
export function cleanScan(mesh, transform, device, isChair=false) {
  const point = new T.Vector3(), local = new T.Vector3();
  const pad = new T.Matrix4().compose(device.fan.position,device.fan.quaternion,new T.Vector3(1,1,1)).invert();
  // Fixed original pose, independent of incoming angle while SPZ is decoding.
  const original = new T.Matrix4().compose(device.hinge.position,
    new T.Quaternion().setFromEuler(new T.Euler(-device.scannedTilt*Math.PI/180,
      device.hinge.rotation.y,0,'YXZ')), new T.Vector3(1,1,1)).invert();
  const worldScale = transform.getMaxScaleOnAxis();
  const stats = {culled:0, feathered:0, reduced:0};
  mesh.forEachSplat((i,center,axes,q,opacity,color)=>{
    const {x,y,z} = point.copy(center).applyMatrix4(transform);
    const extent = Math.max(axes.x,axes.y,axes.z)*worldScale;
    let weight = 1, limit = .045;
    if (isChair) {
      // Outside the swept seat, arm pads, headrest and floor assembly.
      const radius = Math.hypot(x,z);
      if (y < .355 || y > 1.115 || radius > .55) weight = 0;
      if (y>1) weight*=1-smooth(Math.abs(z+.43),.032,.058);
      if (y<.705 && z>-.20 && Math.abs(x)>.18 && y>.475) {
        // Keep the two arm pads while thinning edge wisps around the lap.
        weight*=smooth(Math.abs(x),.199,.237)*(1-smooth(z,.135,.193));
      }
      if (y<.72 && z>-.205) {
        weight *= 1-smooth(Math.abs(x),.297,.326);
        weight *= 1-smooth(z,.185,.223);
      }
      if (y > .32 && y < .72 && z > -.19 && Math.abs(x)<.21)
        weight *= 1-smooth(y,.47,.517);

      if (y>.705) {
        weight *= 1-smooth(Math.abs(x),.212,.256);
        if (opacity<.32) weight *= 1-smooth(extent,.007,.019);
      }
      limit = y>.705 ? .011 : .016;
    } else {
      // Restrict cleanup to the volume occupied by replacement geometry.
      // The original walls and floor retain their full splat size and opacity.
      if (Math.abs(x+.379)<.067 && Math.abs(z-.237)<.082 && y>.66 && y<.741) weight=0;
      else if (y>0 && y<.355 && x*x+z*z<.16) {
        // The stationary scan still contains part of the old caster base.
        // Feather only above the floor and within the sweep of the wheels.
        weight *= 1-smooth(y,0,.026)*(1-smooth(Math.hypot(x,z),.31,.4));
        limit = Infinity;
      } else if (Math.abs(x)<.35 && z>-.5 && z<.15 && y>=.355 && y<1.14) weight=0;
      else if (y>.66 && y<1.09 && x>-.1 && x<.415 && z>.14 && z<.68) {
        local.copy(point).applyMatrix4(pad);
        const edge = Math.max(Math.abs(local.x)-.183,Math.abs(local.z)-.148);
        const base = (1-smooth(edge,0,.017))*smooth(y,.668,.681)*(1-smooth(y,.787,.83));
        local.copy(point).applyMatrix4(original);
        const gap = Math.max(Math.abs(local.x)-.169,Math.abs(local.z)-.028,
          -local.y-.012,local.y-device.lidHeight-.008);
        const lid = 1-smooth(gap,0,.018);
        weight *= 1-Math.max(base,lid);
        limit = .013;
        if (opacity<.15) weight*=1-smooth(extent,.015,.047);
      } else return;
    }
    if (weight<.01) { weight=0;stats.culled++; }
    else if (weight<1) stats.feathered++;
    if (extent>limit && weight>0) {
      axes.multiplyScalar(limit/extent);
      stats.reduced++;
    } else if (weight===1) return;
    mesh.packedSplats.setSplat(i,center,axes,q,opacity*weight,color);
  });
  mesh.packedSplats.needsUpdate=true;
  mesh.userData.cleanup=stats;
}

// Mesh infill sits behind photographed surfaces and remains solid when
// the foreground clip retreats during an orbit.
export function createInfill() {
  const fixed = new T.Group(), chair = new T.Group();
  fixed.name='scan-underlay';
  chair.name='chair-underlay';
  const finish = (color,roughness=.8,metalness=0)=>new T.MeshStandardMaterial({color,roughness,metalness});
  const metal = finish(0x47484d,.39,.34), rubber = finish(0x292a31);
  function part(parent,geometry,material,x,y,z) {
    const object = new T.Mesh(geometry,material);
    object.position.set(x,y,z);
    object.receiveShadow = true;
    parent.add(object);
    return object;
  }
  const bar=(parent,w,h,d,mat,x,y,z)=>part(parent,new T.BoxGeometry(w,h,d),mat,x,y,z);
  const trim=finish(0x8c939b,.54,.22);
  const top=bar(fixed,1.258,.027,.55,finish(0xa7b1bb),-.244,.659,.427);
  top.name='continuous-desktop';
  bar(fixed,1.251,.006,.541,trim,-.244,.643,.427);
  // The original floor is about 6 cm below the scan origin here.
  const floorY = -.06;
  for(const x of [-.811,.337]) {
    for(const z of [.219,.636])bar(fixed,.034,.643-floorY,.034,metal,x,(.643+floorY)/2,z);
    bar(fixed,.034,.028,.459,metal,x,.623,.428);
  }
  const mouse=new T.Group();
  mouse.name='mouse-underlay';
  mouse.position.set(-.379,.673,.237);
  fixed.add(mouse);
  bar(mouse,.145,.002,.164,finish(0x313f51,.96),0,.001,0);
  const shell=part(mouse,new T.SphereGeometry(1,28,16),finish(0x7687bb,.47,.08),0,.01,0);
  shell.scale.set(.032,.025,.056);
  const wheel=part(mouse,new T.CylinderGeometry(.008,.008,.005,16),rubber,0,.029,.021);
  wheel.rotation.z=Math.PI/2;
  contact(mouse,'mouse-shadow',.094,.134,.003,.0024,-.002,.48);
  const floorShadow = contact(fixed,'desk-shadow',1.39,.80,-.246,floorY+.003,.384,.45,4);
  contact(chair,'seat-shadow',.97,.79,0,floorY+.004,-.02,.49);
  for(const sign of [-1,1]) contact(chair,'foot-shadow',.20,.31,sign*.166,floorY+.005,.451,.48);
  const post = (r,h,y,mat)=>part(chair,new T.CylinderGeometry(r,r,h,24),mat,0,y,0);
  post(.025,.31,.245,metal);
  post(.036,.20,.136,rubber);
  // Wheel clusters in the original scan are roughly 30 cm from the post.
  const wheelRadius=.302;
  for (let i=0;i<5;i++) {
    const a=i*Math.PI*2/5+.22;
    const spoke=new T.Group();spoke.position.y=floorY+.015;spoke.rotation.y=a;chair.add(spoke);
    bar(spoke,.027,.022,wheelRadius+.01,metal,0,.074,wheelRadius/2).rotation.x=.115;
    bar(spoke,.016,.021,.016,rubber,0,.048,wheelRadius);
    part(spoke,new T.CylinderGeometry(.031,.031,.036,20),rubber,0,.016,wheelRadius).rotation.z=Math.PI/2;
  }
  const cushion=part(chair,new T.SphereGeometry(1,36,20),finish(0x444951),0,.412,-.018);
  cushion.scale.set(.239,.046,.233);
  // Recessed behind the mesh back, following the scanned chair's recline.
  const spine=bar(chair,.048,.586,.027,metal,0,.657,-.316);
  spine.rotation.x=-.442;
  const backRest = part(chair,new T.SphereGeometry(1,32,18),finish(0x525960,.91),0,.745,-.349);
  backRest.scale.set(.207,.248,.033);
  backRest.rotation.x=-.441;
  const headRest = part(chair,new T.SphereGeometry(1,28,12),rubber,.009,1.041,-.435);
  headRest.scale.set(.102,.045,.024);
  function update(closeup) {
    mouse.visible=!closeup;
    floorShadow.visible=!closeup;
  }
  function dispose() {
    for(const group of [fixed,chair]){
      group.removeFromParent();
      group.traverse(node=>{
        node.geometry?.dispose();
        node.material?.map?.dispose();
        node.material?.dispose();
      });
    }
  }
  return {fixed,chair,update,dispose};
}
