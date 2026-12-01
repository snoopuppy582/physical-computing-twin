// Image coordinates are always the original camera pixels. The mirrored
// self-preview is a display preference and must not enter camera geometry.
const joints = [0, 2, 5, 7, 8, 11, 12, 13, 14, 15,16,23,24,25,26,27,28];
const round = value => Math.round(value * 10000) / 10000;

export function cameraObservation(result, {seq, timestamp, timing, width, height, epoch, camera}) {
  const points = result.landmarks?.length === 1 ? result.landmarks[0] : [];
  const landmarks = [];
  for (const index of joints) {
    const p = points?.[index];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) ||
        p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) continue;
    const confidence = Math.min(p.visibility, p.presence ?? 1);
    if (!Number.isFinite(confidence) || confidence < .35) continue;
    landmarks.push([index, round(p.x), round(p.y), round(Math.min(1, confidence))]);
  }
  // Express auxiliary-camera landmarks in the person's left/up/forward axes.
  // No camera-relative positions from different devices are subtracted.
  const world=result.worldLandmarks?.[0] ?? [];
  const ok=new Map(landmarks.filter(([i,x,y,s])=>s>=.55 &&
    [world[i]?.x,world[i]?.y,world[i]?.z].every(Number.isFinite)).map(r=>[r[0],r[3]]));
  let body=[];
  for(const [l,r] of [[11,12],[23,24]]){
    if(!ok.has(l)||!ok.has(r))continue;
    const a=world[l],b=world[r],dx=a.x-b.x,dz=b.z-a.z,len=Math.hypot(dx,dz);
    if(len<.12)continue;
    const ux=dx/len,uz=dz/len;
    body=Array.from(ok,([i,confidence])=>{
      const q=world[i],x=q.x-(a.x+b.x)/2,z=(a.z+b.z)/2-q.z;
      return [i,round(x*ux+z*uz),round((a.y+b.y)/2-q.y),round(-x*uz+z*ux),confidence];
    });
    break;
  }
  return {body,type:'camera-observation', seq, capturedAt:Math.round(performance.timeOrigin + timestamp),
    readyMs:Math.round(performance.now()-timestamp), timing, width, height, sceneEpoch:epoch, camera, landmarks, engine:result.engine,
    inferenceMs:Math.round(result.inferenceMs)};
}

// captureTime is optional browser metadata for a local frame. Presentation
// time and local read time are approximations and are identified on the wire.
export function watchFrameTime(video) {
  const hasCallbacks = typeof video.requestVideoFrameCallback === 'function';
  let handle, captured = null, capturedCount = null, lastFrame;
  function presentedCount() {
    const quality = video.getVideoPlaybackQuality?.();
    const count = quality?.totalVideoFrames - (quality?.droppedVideoFrames ?? 0);
    return count > 0 ? count : null;
  }
  function presented(now, metadata) {
    const hasCapture = Number.isFinite(metadata.captureTime) && metadata.captureTime >= 0 &&
      metadata.captureTime <= now + 2 && now - metadata.captureTime < 2000;
    capturedCount = presentedCount();
    captured = {mediaTime:metadata.mediaTime, observed:now,
      timestamp:hasCapture ? metadata.captureTime : now, timing:hasCapture ? 'capture' : 'presentation'};
    handle = video.requestVideoFrameCallback(presented);
  }
  if (hasCallbacks) handle = video.requestVideoFrameCallback(presented);
  return {
    read(now) {
      if (captured && now - captured.observed < 350 &&
          Math.abs(captured.mediaTime - video.currentTime) < .07) return captured;
      return {timestamp:now, timing:'read'};
    },
    takeNewFrame(now) {
      // Live video.currentTime can advance while the camera holds one image.
      const count = presentedCount();
      const frame = count ?? (hasCallbacks ? captured?.mediaTime : video.currentTime);
      if (frame == null || frame === lastFrame) return null;
      lastFrame = frame;
      // Keep the original time if inference resumes after this picture froze.
      if (captured && (count === null || count === capturedCount)) return captured;
      return {timestamp:now, timing:'read'};
    },
    close() {
      if (handle != null) video.cancelVideoFrameCallback?.(handle);
      captured = null;
    }
  };
}
