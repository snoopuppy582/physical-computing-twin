import { Group } from './vendor/three/three.module.js';

// Neutral seat top at 0.465 m, feet at the floor, chair facing local +Z.
// The asset contains only the office chair cropped from the redacted desk scan.
export async function loadScannedChair({renderer, scene, onDirty}) {
  const {SparkRenderer, SplatMesh} = await import('./vendor/spark/spark.module.js');
  const url = new URL('./assets/desk/chair.spz', import.meta.url);
  const scan = new SplatMesh({url: url.href, editable: false, raycastable: false});
  let spark;
  const object = new Group();
  object.name = 'Scanned office chair';
  try {
    await scan.initialized;
    scan.rotation.y = 2.1421338066;
    scan.scale.setScalar(0.87);
    object.add(scan);
    spark = new SparkRenderer({renderer, onDirty});
    scene.add(spark);
    onDirty?.();
    return {object, dispose};
  } catch (error) {
    dispose();
    throw error;
  }
  function dispose() {
    object.removeFromParent();
    scan.dispose();
    if (spark) {
      spark.removeFromParent();
      spark.dispose();
    }
  }
}
