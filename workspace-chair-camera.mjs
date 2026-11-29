import {ChairOptics} from './workspace-chair-optics.mjs';
import {ChairMotion, personExclusion} from './workspace-chair-motion.mjs';

const labels = {
  stationary:'의자 제자리', 'body-only':'얼굴 접근 · 의자 제자리', nearer:'의자 앞으로',
  farther:'의자 뒤로', lost:'의자 추적 끊김 · 위치 유지', 'camera-moved':'화면 경사 변경 · 위치 유지',
  acquiring:'의자 무늬 확인 중'
};
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export function mountChairCamera(root, video, preview, events, onChairOffset) {
  const el = name => root.querySelector('[data-vision="chair-'+name+'"]');
  const region=el('region'), toggle=el('enabled'), status=el('state'), save=el('save'), detail=el('detail');
  const choice=el('choice'), distance=el('distance'), canvas=document.createElement('canvas');
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  const bounds=root.querySelector('[data-vision="chair-bounds"]');
  let motion=new ChairMotion(), optics=new ChairOptics(), roi=null, last=null, lastAt=-Infinity, lastZ=null;
  let drag=null, edit=false, observed=null, lastFrame=null;

  function announce(state, message) {
    region.dataset.state=state;
    if(status.textContent!==message) status.textContent=message;
  }
  function move(z) {
    if (z === lastZ) return;
    lastZ=z;
    region.dataset.offsetZ=z===null ? '' : z.toFixed(4);
    onChairOffset(z);
  }
  function editing(value) {
    edit=value;
    preview.classList.toggle('wv-chair-pick',value);
    preview.tabIndex=value ? 0 : -1;
    choice.hidden=!roi || value;
    save.hidden=!value;
  }
  function drawRect(rect, state='select') {
    bounds.hidden=!rect;
    if(!rect) return;
    bounds.dataset.state=state;
    Object.assign(bounds.style,{left:((1-rect.x-rect.w)*100)+'%',top:(rect.y*100)+'%',
      width:rect.w*100+'%',height:rect.h*100+'%'});
  }
  function selectAt(x,y,w=.18,h=.22) {
    roi={x:clamp(x-w/2,0,1-w),y:clamp(y-h/2,0,1-h),w,h};
    drawRect(roi);
    save.disabled=!last;
    announce('selected','선택한 부분이 의자에 있는지 확인하고 저장하세요.');
  }
  function resetCalibration() {
    motion=new ChairMotion(); optics=new ChairOptics(); lastFrame=null;
    observed=null; last=null; lastAt=-Infinity; roi=null; drag=null;
    drawRect(null); move(null); distance.textContent=''; save.disabled=true;
    editing(toggle.checked);
    announce(toggle.checked ? 'unconfigured' : 'off',video.srcObject ? '미리보기에서 등받이의 한 부분을 누르세요.' : '카메라를 먼저 켜세요.');
  }
  toggle.addEventListener('change',()=>{detail.hidden=!toggle.checked; resetCalibration();},{signal:events.signal});
  choice.addEventListener('click',resetCalibration,{signal:events.signal});
  function pointer(event) {
    const box=video.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    return {x:clamp(1-(event.clientX-box.left)/box.width,0,1), y:clamp((event.clientY-box.top)/box.height,0,1)};
  }
  function dragSelection(a,b) {
    const w=Math.abs(a.x-b.x),h=Math.abs(a.y-b.y);
    if(w<.045||h<.045) return selectAt(b.x,b.y);
    selectAt((a.x+b.x)/2,(a.y+b.y)/2,clamp(w,.055,.66),clamp(h,.065,.72));
  }
  preview.addEventListener('pointerdown',e=>{
    if(!edit || e.button!==0 || !video.srcObject) return;
    drag=pointer(e);
    if(drag) {preview.setPointerCapture(e.pointerId); e.preventDefault();}
  },{signal:events.signal});
  preview.addEventListener('pointermove',e=>{
    const p=drag && pointer(e);
    if(p) dragSelection(drag,p);
  },{signal:events.signal});
  preview.addEventListener('pointerup',e=>{
    const p=drag && pointer(e);
    if(p) dragSelection(drag,p);
    drag=null;
  },{signal:events.signal});
  preview.addEventListener('pointercancel',()=>{drag=null;},{signal:events.signal});
  preview.addEventListener('keydown',e=>{
    if(!edit || !video.srcObject) return;
    const step=.025;
    const delta={ArrowLeft:[step,0],ArrowRight:[-step,0],ArrowUp:[0,-step],ArrowDown:[0,step]};
    if(e.key==='Enter' && !save.disabled) {e.preventDefault(); save.click();return;}
    if(!delta[e.key]) return;
    e.preventDefault();
    selectAt((roi?roi.x+roi.w/2:.25)+delta[e.key][0],(roi?roi.y+roi.h/2:.5)+delta[e.key][1],roi?.w,roi?.h);
  },{signal:events.signal});
  save.addEventListener('click',()=>{
    if(!edit || !roi || !last || performance.now()-last.time>1800) return;
    if(!optics.select(last.gray,roi,last.exclude)) {
      announce('weak','무늬나 모서리가 보이는 등받이 부분을 다시 고르세요.');
      return;
    }
    motion.calibrate(last.faceSpan,last.angle);
    observed=null; editing(false); drawRect(roi,'tracking'); move(0);
    announce('acquiring',labels.acquiring);
    distance.textContent='기준 위치';
  },{signal:events.signal});

  function grayFrame() {
    const width=Math.min(360,video.videoWidth), height=Math.round(width * video.videoHeight/video.videoWidth);
    if(!ctx || !width || !height) return null;
    if(canvas.width!==width || canvas.height!==height){canvas.width=width;canvas.height=height;}
    ctx.drawImage(video,0,0,width,height);
    const src=ctx.getImageData(0,0,width,height).data, data=new Uint8Array(width*height);
    for(let i=0,j=0;i<data.length;i++,j+=4) data[i]=(src[j]*77+src[j+1]*150+src[j+2]*29)>>8;
    return {data,width,height};
  }
  function sample(poses, faceSpan, angleState, now) {
    if(!toggle.checked) return null;
    const angle=angleState?.connected ? angleState.angleDeg : null;
    if(now-lastAt<145) return lastFrame?.fresh ? {...lastFrame,faceSpan} : null;
    lastAt=now;
    const gray=grayFrame();
    if(!gray) return null;
    if(last && (gray.width!==last.gray.width || gray.height!==last.gray.height)) resetCalibration();
    const exclude=personExclusion(poses,gray.width,gray.height);
    last={gray,exclude,faceSpan,angle,time:now};
    if(edit) {
      save.disabled=!roi;
      if(!roi) announce('selecting','미리보기에서 등받이의 한 부분을 누르세요.');
      return null;
    }
    if(!motion.reference || !roi) return null;
    observed=optics.track(gray,exclude);
    const reading=motion.observe(observed.ratio,faceSpan,angle,now);
    if (reading.fresh) reading.observedAt = Date.now();
    lastFrame=reading;
    announce(reading.state,labels[reading.state] || '');
    if(reading.fresh) {
      move(reading.offsetZ);
      distance.textContent='기준 대비 의자 무늬 '+Math.round(reading.chairRatio*100)+'%';
      const w=roi.w*reading.chairRatio, h=roi.h*reading.chairRatio;
      drawRect({x:observed.center.x-w/2,y:observed.center.y-h/2,w,h},'tracking');
    } else {
      drawRect(null); distance.textContent='';
    }
    return reading;
  }
  function unavailable() {
    if(toggle.checked && motion.reference) {
      lastFrame=motion.observe(null,null,null,performance.now());
      announce('lost',labels.lost); drawRect(null); distance.textContent='';
    }
  }
  return {sample, unavailable, reset:resetCalibration};
}
