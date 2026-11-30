import {describeDeskFrame} from './workspace-map-describe.mjs';
import {matchHomeMap, posesAgree} from './workspace-map-match.mjs';

const atlasUrl=new URL('./assets/desk/registration/desk-anchors.json',import.meta.url);
const SAMPLE_MS=900, EXPIRY_MS=1800, SIZE=256;
let sharedAtlas=null;

async function loadAtlas() {
  const response=await fetch(atlasUrl,{credentials:'omit'});
  if (!response.ok) throw new Error('Home landmarks unavailable');
  const data=await response.json();
  if (data.version!==1 || !Array.isArray(data.views) || !data.views.length) throw new Error('Unknown home landmarks');
  return data;
}

/** A fixed camera must pass the map-geometry checks on two successive samples. */
export function createHomeMapTracker({getAtlas,makeCanvas,match=matchHomeMap}={}) {
  let generation=0, busy=false, lastTime=-Infinity, lastSuccess=null, previous=null, surface,ctx;
  function reset() {
    generation++; busy=false; lastTime=-Infinity; lastSuccess=null; previous=null;
  }
  function current(now) {
    if (!lastSuccess || now-lastSuccess.observedAt>EXPIRY_MS || now<lastSuccess.observedAt) return null;
    return {...lastSuccess,ageMs:now-lastSuccess.observedAt};
  }
  async function observe(image,now=performance.now()) {
    if (!image || !Number.isFinite(now)) {reset();return null;}
    if (now<lastTime || now-lastTime>EXPIRY_MS) {previous=null;lastSuccess=null;}
    if (busy || (now>=lastTime && now-lastTime<SAMPLE_MS)) return current(now);
    const version=generation;
    busy=true; lastTime=now;
    try {
      const iw=image.videoWidth||image.width, ih=image.videoHeight||image.height;
      if (!iw || !ih) { previous=null;lastSuccess=null;return null; }
      const ratio=SIZE/Math.max(iw,ih), w=Math.max(1,Math.round(iw*ratio)), h=Math.max(1,Math.round(ih*ratio));
      if (!surface) {
        surface=makeCanvas ? makeCanvas(w,h) : typeof OffscreenCanvas==='function' ? new OffscreenCanvas(w,h) : document.createElement('canvas');
        ctx=surface.getContext('2d',{willReadFrequently:true});
      }
      if (surface.width!==w || surface.height!==h) {surface.width=w;surface.height=h;previous=null;lastSuccess=null;}
      // Copy immediately: the caller can release its bitmap after calling observe.
      ctx.drawImage(image,0,0,w,h);
      const rgba=ctx.getImageData(0,0,w,h).data, luma=new Uint8Array(w*h);
      for(let i=0,j=0;i<luma.length;i++,j+=4) luma[i]=(77*rgba[j]+150*rgba[j+1]+29*rgba[j+2])>>>8;
      const atlas=await (getAtlas ? getAtlas() : (sharedAtlas??=loadAtlas().catch(error=>{sharedAtlas=null;throw error;})));
      if (version!==generation) return null;
      const candidate=match(describeDeskFrame(luma,w,h),atlas,{width:w,height:h});
      if (candidate && posesAgree(previous,candidate)) lastSuccess={...candidate,observedAt:now};
      else lastSuccess=null;
      previous=candidate;
      return current(now);
    } catch {
      if (version===generation) { previous=null;lastSuccess=null; }
      return null;
    } finally {
      if (version===generation) busy=false;
    }
  }
  return {observe,reset};
}
