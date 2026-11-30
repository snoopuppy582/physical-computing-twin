import test from 'node:test';
import assert from 'node:assert/strict';
import {solveMapCamera} from '../workspace-map-solve.mjs';

const width=320, height=240;
const options={width,height};
function random(seed) {
  return () => { seed=(Math.imul(1664525,seed)+1013904223)>>>0; return seed/4294967296; };
}
function project(p,[x,y,z]) {
  const d=p[8]*x+p[9]*y+p[10]*z+p[11];
  return [(p[0]*x+p[1]*y+p[2]*z+p[3])/d,(p[4]*x+p[5]*y+p[6]*z+p[7])/d];
}
function frame(point, shift=0) {
  const [x,y,z]=point;
  return [.51+.83*(x+.04+shift)/(z+2.5),.49+(.83*width/height)*(y-.15)/(z+2.5)];
}
function make(n,seed=7) {
  const rand=random(seed);
  return Array.from({length:n},()=>{
    const world=[(rand()-.5)*1.5,(rand()-.5)*1.35,(rand()-.5)*1.3];
    const [u,v]=frame(world);
    return {world,u,v};
  });
}
test('recovers a perspective camera from 3D scan anchors and predicts unseen landmarks',()=>{
  const input=make(32);
  const result=solveMapCamera(input,options);
  assert.ok(result);
  assert.equal(result.inliers,input.length);
  assert.ok(result.medianErrorPx<.01);
  const expectedCenter=[-.04,.15,-2.5];
  for (let i=0;i<3;i++) assert.ok(Math.abs(result.center[i]-expectedCenter[i])<1e-6);
  assert.ok(result.projection[10]>.999, 'cam looks towards positive Z');
  for (const p of make(8,887)) {
    const [u,v]=project(result.projection,p.world);
    assert.ok(Math.hypot((u-p.u)*width,(v-p.v)*height)<.02);
  }
});
test('fits the same viewpoint despite wrong texture matches and pixel noise',()=>{
  const rand=random(398);
  const points=make(48).map((p,i)=>({...p,
    u: i%3===0 ? rand() : p.u+(rand()-.5)/width,
    v: i%3===0 ? rand() : p.v+(rand()-.5)/height}));
  const result=solveMapCamera(points,options);
  assert.ok(result);
  assert.ok(result.inliers>=31 && result.inliers<=33);
  for (const p of make(8,887)) {
    const [u,v]=project(result.projection,p.world);
    assert.ok(Math.hypot((u-p.u)*width,(v-p.v)*height)<1);
  }
});
test('unmatched, coplanar, repeated and underconstrained points do not establish a location',()=>{
  const rand=random(94333);
  assert.equal(solveMapCamera(make(40).map(p=>({...p,u:rand(),v:rand()})),options),null);
  const plane=make(28).map(({world:[x,y]})=>{
    const world=[x,y,.2*x+.3*y]; const [u,v]=frame(world);
    return {world,u,v};
  });
  assert.equal(solveMapCamera(plane,options),null);
  assert.equal(solveMapCamera(Array(40).fill(plane[0]),options),null);
  assert.equal(solveMapCamera(make(7),options),null);
  assert.equal(solveMapCamera(make(30).map(p=>({...p,u:1-p.u})),options),null);
});
test('rejects two competing camera solutions with comparable support',()=>{
  const points=make(50).map((p,i)=>{
    if (i%2===0) return p;
    const [u,v]=frame(p.world,.32);
    return {...p,u,v};
  });
  assert.equal(solveMapCamera(points,options),null);
});

const atlasPrior={
  width, height,
  intrinsics:[.79*width,.79*width,.51*width,.49*height],
  worldToCamera:[
    [Math.cos(.04),0,Math.sin(.04),.08],
    [0,1,0,-.10],
    [-Math.sin(.04),0,Math.cos(.04),2.55]
  ]
};

test('a nearby scan view seeds a rigid fit while live matches determine position and focal length',()=>{
  const rand=random(643), source=make(64,821);
  const points=source.map((p,i)=>({...p,
    u: i%4===0 ? rand() : p.u+(rand()-.5)*1.2/width,
    v: i%4===0 ? rand() : p.v+(rand()-.5)*1.2/height}));
  const fitted=solveMapCamera(points,{...options, prior:atlasPrior});
  assert.ok(fitted && fitted.inliers>=47);
  assert.ok(Math.hypot(...fitted.center.map((v,i)=>v-[-.04,.15,-2.5][i]))<.022);
  const p=fitted.projection, forward=p.slice(8,11);
  const parallel=(values)=>values.reduce((sum,x,i)=>sum+x*forward[i],0);
  const transverse=(values)=>values.map((x,i)=>x-parallel(values)*forward[i]);
  const fx=Math.hypot(...transverse(p.slice(0,3)))*width;
  const fy=Math.hypot(...transverse(p.slice(4,7)))*height;
  assert.ok(Math.abs(fx/fy-1)<1e-6);
  assert.ok(Math.abs(fx/width-.83)<.015);
});

test('an approximate reference pose cannot establish geometry without independent scene support',()=>{
  const withPrior={...options,prior:atlasPrior}, rand=random(994);
  const planar=make(44).map(({world:[x,y]})=>{
    const world=[x,y,.1*x-.4*y], [u,v]=frame(world);
    return {world,u,v};
  });
  assert.equal(solveMapCamera(planar,withPrior),null);
  assert.equal(solveMapCamera(make(40).map(p=>({...p,u:rand(),v:rand()})),withPrior),null);
  assert.equal(solveMapCamera(make(9),withPrior),null);
  const competing=make(50).map((p,i)=>{
    const [u,v]=frame(p.world,i%2===0 ? 0 : .32);
    return {...p,u,v};
  });
  assert.equal(solveMapCamera(competing,withPrior),null);
});
