import * as THREE from './vendor/three/three.module.js';

// Soft, local ambient occlusion on surfaces that cannot receive a Three
// shadow map (in particular the transparent Gaussian render pass).
export function contact(parent, name, w, d, x, y, z, opacity, power = 2) {
  const size = 96;
  const pixels = new Uint8Array(size*size*4);
  for (let j=0; j<size; j++) for (let i=0; i<size; i++) {
    const u = Math.abs((i+.5)*2/size-1), v = Math.abs((j+.5)*2/size-1);
    const r = (u**power + v**power)**(1/power);
    const fade = THREE.MathUtils.smoothstep(r, power > 2 ? .59 : .08, 1);
    pixels.set([255,255,255,Math.round(255*(1-fade)**1.5)],4*(j*size+i));
  }
  const map = new THREE.DataTexture(pixels,size,size);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const patch = new THREE.Mesh(new THREE.PlaneGeometry(w,d),
    new THREE.MeshBasicMaterial({color:0x211b1b,map,transparent:true,opacity,
      depthWrite:false,toneMapped:false}));
  patch.name = name;
  patch.rotation.x = -Math.PI/2;
  patch.position.set(x,y,z);
  patch.renderOrder = 4;
  parent.add(patch);
  return patch;
}

// One alpha-tested layer for all printed legends on a surface.
export function printLayer(parent,name,w,h,x,y,z,draw,rx=0,ry=0) {
  const canvas = globalThis.document?.createElement('canvas');
  const ctx = canvas?.getContext('2d');
  if (!ctx?.scale) return;
  canvas.width = Math.min(2048,Math.max(256,Math.ceil(w*6000)));
  canvas.height = Math.ceil(canvas.width*h/w);
  ctx.scale(canvas.width/w/1000,canvas.height/h/1000);
  ctx.translate(w*500,h*500);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  draw(ctx);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const layer = new THREE.Mesh(new THREE.PlaneGeometry(w,h),
    new THREE.MeshBasicMaterial({map,transparent:true,depthWrite:false,toneMapped:false}));
  layer.name = name;
  layer.position.set(x,y,z);
  layer.rotation.set(rx,ry,0);
  layer.renderOrder = 3;
  parent.add(layer);
}
