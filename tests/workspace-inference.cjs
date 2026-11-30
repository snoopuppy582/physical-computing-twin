// node tests/workspace-inference.cjs <served-site-url/> <person.jpg>
// Supply a public image with a clearly visible upper body. No physical camera is used.
// Tested with the arms-up frame in Taco Fleur's "Jumping jacks and burpees" (CC BY-SA 4.0).
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {chromium} = require('playwright');

async function exercise(baseURL, browser, photo, blocked) {
  const context = await browser.newContext({serviceWorkers:'block'});
  try {
    const fixture = new URL('__pose-engine-test__.html', baseURL);
    const jpeg = new URL('__pose-engine-person__.jpg', baseURL);
    await context.route(fixture.href, route => route.fulfill({contentType:'text/html',body:'<!doctype html><title>Pose worker test</title>'}));
    await context.route(jpeg.href, route => route.fulfill({contentType:'image/jpeg',body:photo}));
    if (blocked) {
      // Exercise the worker's actual asynchronous startup-error path.
      await context.addInitScript(() => {
        const NativeWorker = window.Worker;
        window.Worker = class extends NativeWorker {
          constructor(_, options) {
            super(new URL('__pose-engine-blocked__.js', document.baseURI), options);
          }
        };
      });
      await context.route('**/__pose-engine-blocked__.js', route =>
        route.fulfill({contentType:'text/javascript',body:'throw new Error("worker startup blocked by test");'}));
    }
    const page = await context.newPage();
    const workers = [];
    page.on('worker', worker => workers.push(new URL(worker.url()).pathname.split('/').pop()));
    await page.goto(fixture.href);
    const result = await page.evaluate(async imageURL => {
      const {openPoseEngine} = await import('./workspace-inference.mjs');
      const {createDetector} = await import('./workspace-vision.mjs');
      let fallbackCalls = 0;
      const options = {isCurrent:() => true, loadFallback:() => {
        fallbackCalls++;
        return createDetector(() => true);
      }};
      const image = new Image();
      image.src = imageURL;
      await image.decode();
      const frame = document.createElement('canvas');
      frame.width = 640;
      frame.height = 480;
      const draw = frame.getContext('2d');
      const scale = Math.min(frame.width / image.width, frame.height / image.height);
      const w = image.width*scale, h = image.height*scale;
      draw.fillStyle = '#646667';
      draw.fillRect(0,0,frame.width,frame.height);
      draw.drawImage(image,(frame.width-w)/2,(frame.height-h)/2,w,h);
      const engine = await openPoseEngine(options);
      try {
        const t = performance.now();
        const output = engine.detect(frame,t);
        const overlap = engine.backend === 'worker' ? await engine.detect(frame,t+1) : null;
        const sample = await output;
        const data = {backend:engine.backend,normalized:sample.landmarks?.[0]?.length,
          world:sample.worldLandmarks?.[0]?.length,overlapDropped:overlap === null,
          inferenceMs:sample.inferenceMs};
        data.orientation = [0,11,12,15,16].map(index => {
          const point = sample.landmarks?.[0]?.[index];
          return point ? [point.x,point.y] : null;
        });
        if (engine.backend === 'worker') {
          const pending = engine.detect(frame,performance.now());
          engine.close();
          data.pendingClosed = (await pending) === null;
          const reopened = await openPoseEngine(options);
          try {
            const again = await reopened.detect(frame,performance.now());
            data.reopened = again.landmarks?.[0]?.length === 33;
          } finally { reopened.close(); }
        }
        return {...data,fallbackCalls};
      } finally { engine.close(); }
    },jpeg.href);
    assert.equal(result.backend,blocked ? 'main' : 'worker');
    assert.equal(result.normalized,33);
    assert.equal(result.world,33);
    assert.ok(Number.isFinite(result.inferenceMs) && result.inferenceMs >= 0);
    assert.equal(result.fallbackCalls,blocked ? 1 : 0);
    if (!blocked) {
      assert.equal(result.overlapDropped,true);
      assert.equal(result.pendingClosed,true);
      assert.equal(result.reopened,true);
      assert.ok(workers.includes('workspace-pose-worker.js'));
    }
    return result;
  } finally { await context.close(); }
}

async function main() {
  const [baseURL, imageFile] = process.argv.slice(2);
  if (!baseURL || !imageFile) throw Error('Pass a served site URL and a person JPEG.');
  const photo = readFileSync(imageFile);
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || undefined,
    args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--mute-audio']});
  try {
    const worker = await exercise(baseURL, browser, photo, false);
    const fallback = await exercise(baseURL, browser, photo, true);
    const maxXYDrift = Math.max(...worker.orientation.map(([x,y],i) =>
      Math.hypot(x-fallback.orientation[i][0], y-fallback.orientation[i][1])));
    assert.ok(maxXYDrift < .05, 'worker and main should agree on nose, shoulders, and wrists in image space');
    console.log(JSON.stringify({passed:true,worker,fallback,maxXYDrift}));
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode=1; });
