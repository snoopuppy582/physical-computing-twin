// Replay only the current three inputs if the browser cannot start a module
// worker. Keeping local copies of camera frames or videos is unnecessary.
export function createFusionClient(onSnapshot) {
  let worker, runner, closed=false, epoch=0, mode='away', fallingBack=false;
  const cameras=new Map(), frames=new Map();

  function deliver(value, generation, engine) {
    if (!closed && generation===epoch) onSnapshot({...value,fusionEngine:engine});
  }
  async function fallback() {
    if (closed || fallingBack) return;
    fallingBack=true;
    worker?.terminate();
    worker=null;
    const {createFusionRunner}=await import('./workspace-multiview.mjs?v=wrist-source1');
    if (closed) return;
    runner=createFusionRunner((s,generation)=>deliver(s,generation,'main'));
    runner.handle({op:'mode',mode,epoch});
    for (const [slot,camera] of cameras) runner.handle({op:'camera',slot,camera,epoch});
    for (const [slot,{frame,timing}] of frames) runner.handle({op:'frame',slot,frame,timing,epoch});
  }
  try {
    worker=new Worker(new URL('./workspace-multiview-worker.mjs?v=wrist-source1',import.meta.url),{type:'module',name:'workspace-pose-fusion'});
    worker.onmessage=({data})=>deliver(data.snapshot,data.epoch,'worker');
    worker.onerror=error=>{error.preventDefault();fallback();};
  } catch { fallback(); }

  function send(message) {
    if (closed) return;
    if (worker) worker.postMessage({...message,epoch});
    else runner?.handle({...message,epoch});
  }
  return {
    setMode(next) {
      if (closed || !['home','away'].includes(next) || next===mode) return;
      mode=next; epoch++; cameras.clear();frames.clear();
      send({op:'mode',mode});
    },
    setCamera(slot,camera) {
      if (closed) return;
      if (camera) cameras.set(slot,camera); else cameras.delete(slot);
      frames.delete(slot); epoch++;
      send({op:'camera',slot,camera});
    },
    update(slot,frame,timing) {
      if (closed) return;
      if (frame) frames.set(slot,{frame,timing});
      else { frames.delete(slot); cameras.delete(slot); epoch++; }
      send({op:'frame',slot,frame:frame ?? null,timing});
    },
    close() {
      closed=true; cameras.clear();frames.clear();
      worker?.terminate();runner?.close();
    }
  };
}
