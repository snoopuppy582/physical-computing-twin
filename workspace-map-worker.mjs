import {createHomeMapTracker} from './workspace-map-tracker.mjs';

const tracker = createHomeMapTracker();
self.onmessage = async ({data:{bitmap, stamp}}) => {
  try {
    const camera = await tracker.observe(bitmap, stamp);
    self.postMessage({camera});
  } catch {
    self.postMessage({camera:null});
  } finally {
    bitmap.close();
  }
};
