// A classic worker keeps importScripts available to the local WASM loader.
let detector;
self.onmessage = async ({data}) => {
  try {
    if (data.type === 'init') {
      const {createDetector} = await import('./workspace-inference.mjs');
      detector = await createDetector();
      self.postMessage({result:true});
      return;
    }
    if (data.type !== 'detect' || !detector) throw new Error('Pose worker is not initialized');
    const started = performance.now();
    const {landmarks, worldLandmarks} = detector.detectForVideo(data.bitmap, data.timestampMs);
    self.postMessage({result:{landmarks, worldLandmarks, engine:'worker', inferenceMs:performance.now()-started}});
  } catch (error) {
    self.postMessage({error:String(error?.message || error)});
  } finally {
    data.bitmap?.close();
  }
};
