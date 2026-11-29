// Serve the repository over HTTP (or use its HTTPS Pages URL).
// node tests/workspace-pose-pair.cjs <base-url/> <arms-down.jpg> <arms-up.jpg>
// Requires Playwright with Chromium. CHROME_PATH optionally selects system Chrome.
// Supply two front-facing photos of the same person with both wrists visible.
// Tested with frames at 0.04s and 0.54s of Taco Fleur's "Jumping jacks and burpees"
// (CC BY-SA 4.0): https://commons.wikimedia.org/wiki/File:Jumping_jacks_and_burpees.webm
// Images stay in the test browser. No camera, microphone or broker is required.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {chromium} = require('playwright');

function installTestCamera() {
  if (!navigator.mediaDevices || window !== window.top) return;
  window.testPhase = 'down';
  window.testOpens = 0;
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {value: async constraints => {
    window.testOpens++;
    if (!location.pathname.endsWith('/twin-control.html') || constraints.audio) {
      throw Error('Only the control page may request video in this test');
    }
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const context = canvas.getContext('2d');
    const images = {};
    for (const name of ['down', 'up']) {
      const image = new Image();
      image.src = new URL('__test-camera__/' + name + '.jpg', location.href);
      await image.decode();
      images[name] = image;
    }
    function draw() {
      const image = images[window.testPhase];
      const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
      const width = image.width * scale, height = image.height * scale;
      context.fillStyle = '#646667';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, (canvas.width-width)/2, (canvas.height-height)/2, width, height);
    }
    draw();
    const stream = canvas.captureStream(15);
    const timer = setInterval(draw, 67);
    const track = window.testTrack = stream.getVideoTracks()[0];
    const stop = track.stop.bind(track);
    track.stop = () => { clearInterval(timer); stop(); };
    return stream;
  }});
}

// Read world coordinates from the rig that Three.js actually rendered. Camera
// inference, retargeting, the room channel and scene rendering run unchanged.
async function observeAvatar() {
  const THREE = await import('./vendor/three/three.module.js');
  const proto = THREE.SkinnedMesh.prototype;
  const before = proto.onBeforeRender;
  proto.onBeforeRender = function(...args) {
    const bones = new Map(this.skeleton.bones.map(bone => [bone.name, bone]));
    if (['Head','LeftHand','RightHand'].every(name => bones.has(name))) {
      const scene = args[1];
      window.readAvatar = () => {
        const y = name => bones.get(name).getWorldPosition(new THREE.Vector3()).y;
        return {
          left: y('LeftHand') - y('Head'),
          right: y('RightHand') - y('Head'),
          skeleton: scene.getObjectByName('Articulated skeleton')?.visible
        };
      };
      proto.onBeforeRender = before;
    }
    return before.apply(this, args);
  };
}

async function pose(page, raised, skeleton) {
  const sample = await page.waitForFunction(([raised, skeleton]) => {
    const stage = document.querySelector('#human-model');
    const rig = window.readAvatar?.();
    if (!rig || stage?.dataset.tracking !== 'live' || rig.skeleton !== skeleton) return false;
    const matches = [rig.left, rig.right].every(offset => raised ? offset > .018 : offset < -.15);
    return matches ? rig : false;
  }, [raised, skeleton], {timeout:90000, polling:100});
  return sample.jsonValue();
}

async function main() {
  const [baseURL, downFile, upFile] = process.argv.slice(2);
  if (!baseURL || !downFile || !upFile) throw Error('Pass a base URL, arms-down JPEG, and arms-up JPEG');
  const images = {down:readFileSync(downFile), up:readFileSync(upFile)};
  const room = 'pose-' + randomUUID();
  const url = file => new URL(file + '#room=' + room, baseURL).href;
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,
    args:['--mute-audio','--use-angle=swiftshader','--enable-unsafe-swiftshader',
      '--disable-background-timer-throttling','--disable-renderer-backgrounding']});
  try {
    const context = await browser.newContext({viewport:{width:1280,height:800},serviceWorkers:'block'});
    context.setDefaultTimeout(45000);
    const errors = [];
    context.on('page', page => page.on('pageerror', err => errors.push(err.message)));
    await context.addInitScript(installTestCamera);
    await context.routeWebSocket(/broker\.emqx\.io/, socket => socket.close());
    await context.route('**/__test-camera__/*.jpg', route => {
      const name = new URL(route.request().url()).pathname.split('/').pop().split('.')[0];
      return route.fulfill({body:images[name],contentType:'image/jpeg'});
    });
    const control = await context.newPage();
    await control.goto(url('twin-control.html?view=workspace'), {waitUntil:'domcontentloaded'});
    await control.locator('[data-vision="start"]').click();
    await control.locator('[data-vision="tracking"]').waitFor({state:'visible',timeout:90000});
    const viewer = await context.newPage();
    await viewer.goto(url('cooler.html'), {waitUntil:'domcontentloaded'});
    await viewer.evaluate(observeAvatar);
    const down = await pose(viewer, false, false);
    await control.evaluate(() => { window.testPhase = 'up'; });
    const up = await pose(viewer, true, false);
    await control.locator('[data-vision="hand"]').selectOption('left');
    await viewer.waitForFunction(() => document.querySelector('#hand-status')?.textContent.includes('왼손'));
    await viewer.locator('button[data-body-mode="skeleton"]').click();
    await control.locator('#angle-tab').click();
    await control.evaluate(() => { window.testPhase = 'down'; });
    await viewer.bringToFront();
    const loweredSkeleton = await pose(viewer, false, true);
    assert.equal(await control.evaluate(() => window.testTrack.readyState), 'live');
    await control.locator('#camera-stop').click();
    await viewer.waitForFunction(() => document.querySelector('#human-model').dataset.tracking === 'off');
    assert.equal(await control.evaluate(() => window.testTrack.readyState), 'ended');
    assert.equal(await control.evaluate(() => window.testOpens), 1);
    assert.equal(await viewer.evaluate(() => window.testOpens), 0);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({passed:true,down,up,loweredSkeleton,viewerCameraRequests:0}));
  } finally {
    await browser.close();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
