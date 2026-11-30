// Registration evaluates the unmirrored room in a second, lower-rate worker.
// Each camera has at most one registration and one pose inference in flight.
const INTERVAL = 650;
const MAX_AGE = 1800;

export function createCameraMap() {
  let worker, localTracker, snapshot, busy = false, fallback = false;
  let epoch = null, version = 0, lastAttempt = -Infinity, latest = null;
  function reset() {
    version++;
    worker?.terminate();
    worker = null;
    localTracker?.reset();
    localTracker = snapshot = latest = null;
    epoch = null; busy = false; lastAttempt = -Infinity;
  }
  function setPlace(place) {
    const next = place?.mode === 'home' && typeof place.epoch === 'string' ? place.epoch : null;
    if (epoch !== next) { reset(); epoch = next; }
  }
  function accept(camera) {
    busy = false;
    latest = camera && Number.isFinite(camera.observedAt) ? camera : null;
  }
  function tick(video, stamp, place) {
    setPlace(place);
    if (!epoch || busy || stamp - lastAttempt < INTERVAL) return;
    const revision = version;
    lastAttempt = stamp; busy = true;
    if (!fallback && globalThis.Worker && globalThis.OffscreenCanvas && globalThis.createImageBitmap) {
      try {
        if (!worker) {
          worker = new Worker(new URL('./workspace-map-worker.mjs', import.meta.url), {type:'module',name:'room-registration'});
          worker.onmessage = e => { if (version === revision) accept(e.data.camera); };
          worker.onmessageerror = worker.onerror = event => {
            event.preventDefault?.();
            if (version !== revision) return;
            worker?.terminate(); worker = null; fallback = true; accept(null);
          };
        }
        createImageBitmap(video).then(bitmap => {
          if (revision !== version || !worker) { bitmap.close(); return; }
          try { worker.postMessage({bitmap, stamp}, [bitmap]); }
          catch { bitmap.close(); fallback = true; accept(null); }
        }).catch(() => { if (version === revision) {fallback = true; accept(null);} });
        return;
      } catch { fallback = true; }
    }
    // Only the registering frame is copied. Waiting for an import must not
    // silently switch measurements to a newer video frame.
    try {
      snapshot ??= document.createElement('canvas');
      if (snapshot.width !== video.videoWidth || snapshot.height !== video.videoHeight) {
        snapshot.width = video.videoWidth; snapshot.height = video.videoHeight;
      }
      snapshot.getContext('2d').drawImage(video,0,0);
      const image = snapshot;
      import('./workspace-map-tracker.mjs').then(async ({createHomeMapTracker}) => {
        if (revision !== version) return;
        localTracker ??= createHomeMapTracker();
        const camera = await localTracker.observe(image,stamp);
        if (revision === version) accept(camera);
      }).catch(() => { if (revision === version) accept(null); });
    } catch { accept(null); }
  }
  function current(stamp, place) {
    setPlace(place);
    const age = latest ? stamp-latest.observedAt : Infinity;
    if (age < 0 || age > MAX_AGE) return null;
    return {...latest, mappedAt:Math.round(performance.timeOrigin+latest.observedAt), ageMs:Math.round(age)};
  }
  return {tick, current, reset, setPlace};
}
