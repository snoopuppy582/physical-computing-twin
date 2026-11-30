const MODEL_DIR = new URL('./vendor/pose/', import.meta.url);
let loading = Promise.resolve();

// MediaPipe's WASM loader temporarily uses a global during startup. Serialize
// model startup within each realm, including rapid stop/start on a single tab.
export function createDetector(isCurrent = () => true) {
  const job = loading.then(async () => {
    if (!isCurrent()) return null;
    const {FilesetResolver, PoseLandmarker} = await import('./vendor/pose/vision_bundle.mjs');
    const files = await FilesetResolver.forVisionTasks(new URL('wasm', MODEL_DIR).href);
    if (!isCurrent()) return null;
    const detector = await PoseLandmarker.createFromOptions(files, {
      baseOptions:{modelAssetPath:new URL('pose_landmarker_lite.task', MODEL_DIR).href},
      runningMode:'VIDEO', numPoses:2, minPoseDetectionConfidence:.5, minPosePresenceConfidence:.55
    });
    if (isCurrent()) return detector;
    detector.close();
    return null;
  });
  loading = job.then(() => {}, () => {});
  return job;
}

function createWorkerClient() {
  const worker = new Worker(new URL('./workspace-pose-worker.js', import.meta.url), {name:'desk-camera-pose'});
  let pending = null, ended = false;
  function finish(error, result) {
    if (!pending) return;
    const request = pending;
    pending = null;
    clearTimeout(request.timeout);
    if (error) request.reject(error);
    else request.resolve(result);
  }
  function close() {
    if (ended) return;
    ended = true;
    worker.terminate();
    finish(new Error('Pose worker closed'));
  }
  worker.onmessage = ({data}) => {
    if (data.error) finish(new Error(data.error));
    else finish(null, data.result);
  };
  worker.onmessageerror = close;
  worker.onerror = event => { event.preventDefault(); close(); };
  function request(message, transfer = []) {
    if (ended || pending) return Promise.reject(new Error('Pose worker unavailable'));
    return new Promise((resolve, reject) => {
      pending = {resolve, reject, timeout:setTimeout(close, message.type === 'init' ? 45000 : 12000)};
      try { worker.postMessage(message, transfer); }
      catch (error) { finish(error); }
    });
  }
  return {request, close};
}

/** One active inference per camera. A slow detector drops overlap instead of
 * queueing stale frames. Consumers receive null for dropped or cancelled work. */
export async function openPoseEngine({isCurrent = () => true, loadFallback = createDetector} = {}) {
  if (!isCurrent()) return null;
  let worker = null, local = null, closed = false, busy = false;
  const alive = () => !closed && isCurrent();
  async function fallback() {
    worker?.close();
    worker = null;
    if (!alive()) return;
    const model = await loadFallback(alive);
    if (alive()) local = model;
    else model?.close();
  }
  function close() {
    closed = true;
    worker?.close();
    worker = null;
    local?.close();
    local = null;
  }
  if (typeof Worker === 'function' && typeof createImageBitmap === 'function' &&
      typeof OffscreenCanvas === 'function') {
    let cancellation;
    try {
      worker = createWorkerClient();
      // Before startup completes the caller has no engine handle to close.
      cancellation = setInterval(() => { if (!alive()) close(); }, 200);
      await worker.request({type:'init'});
    } catch {
      await fallback();
    } finally { clearInterval(cancellation); }
  } else await fallback();
  if (!alive()) { close(); return null; }
  if (!worker && !local) throw new Error('Pose detector could not initialize');

  async function detect(source, timestampMs) {
    if (!alive() || busy) return null;
    busy = true;
    let bitmap;
    try {
      if (worker) {
        try {
          bitmap = await createImageBitmap(source);
          if (!alive()) return null;
          const result = await worker.request({type:'detect', bitmap, timestampMs}, [bitmap]);
          return alive() ? result : null;
        } catch {
          // The source (often a video) may have advanced during recovery. Run
          // fallback on the next frame, with that frame's own timestamp.
          if (alive()) await fallback();
          return null;
        }
      }
      const started = performance.now();
      const {landmarks, worldLandmarks} = local.detectForVideo(source, timestampMs);
      return {landmarks, worldLandmarks, engine:'main', inferenceMs:performance.now()-started};
    } finally {
      bitmap?.close();
      busy = false;
    }
  }
  return {detect, close, get backend() { return worker ? 'worker' : 'main'; }};
}
