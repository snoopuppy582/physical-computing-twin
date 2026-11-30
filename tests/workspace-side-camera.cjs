// Usage: node tests/workspace-side-camera.cjs <base-url/> <person-photo> [lean-toward-left-photo]
// Requires Playwright, Chromium and an internet connection to the public
// signaling broker. CHROME_PATH may select an installed Chrome. Supply an
// image containing a clear eye and shoulder. No physical camera is opened.
// A second frame of the subject leaning toward the left-hand screen target
// also checks the direction of distance change. Pixels stay in the helper.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {chromium} = require('playwright');

function installProbe(isCamera) {
  if (window !== window.top || !navigator.mediaDevices) return;
  const probe = window.sideTest = {opens:0, blank:false, channels:[], peers:[]};
  const Channel = window.BroadcastChannel;
  window.BroadcastChannel = class extends Channel {
    constructor(name) { super(name); probe.channels.push(name); }
  };
  const Peer = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Peer {
    constructor(...parameters) { super(...parameters); probe.peers.push(this); }
  };
  Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {value:async () => isCamera
    ? [{kind:'videoinput', deviceId:'fixture', label:'Fixture camera', groupId:'fixture-group'}] : []});
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {value:async constraints => {
    probe.opens++;
    if (!isCamera || !constraints.video || constraints.audio) throw Error('Unexpected request for user media');
    async function load(name) {
      const image = new Image();
      image.src = new URL('__side-test__/' + name, location.href);
      await image.decode();
      return image;
    }
    let picture = await load('photo');
    probe.changePhoto = async name => { picture = await load(name); };
    const canvas = document.createElement('canvas');
    canvas.width = 640; canvas.height = 480;
    const ctx = canvas.getContext('2d');
    function draw() {
      ctx.fillStyle = '#494b4a'; ctx.fillRect(0,0,640,480);
      const f = Math.min(canvas.width / picture.width, canvas.height / picture.height);
      if (!probe.blank) ctx.drawImage(picture, (640-picture.width*f)/2, (480-picture.height*f)/2,
        picture.width*f, picture.height*f);
    }
    draw();
    const stream = canvas.captureStream(15);
    const timer = setInterval(draw, 66);
    const track = stream.getVideoTracks()[0];
    const stop = track.stop.bind(track);
    track.stop = () => { clearInterval(timer); stop(); };
    probe.track = track;
    return stream;
  }});
}

const within = {timeout:60000, polling:120};
async function centimeters(page, selector, min, max) {
  const sample = await page.waitForFunction(({selector,min,max}) => {
    const value = document.querySelector(selector)?.textContent?.match(/\d+(?:[.,]\d+)?/);
    const cm = value ? Number(value[0].replace(',','.')) : NaN;
    return cm >= min && cm <= max && cm;
  }, {selector,min,max}, within);
  return sample.jsonValue();
}
async function unavailable(page, selector) {
  await page.waitForFunction(selector => {
    const el = document.querySelector(selector);
    return el && !/\d/.test(el.textContent);
  }, selector, within);
}
async function setReference(camera, rulerLength) {
  await camera.locator('#side-length').fill(String(rulerLength));
  await camera.locator('#side-length').press('Tab');
  const preview = camera.locator('#side-preview');
  await preview.scrollIntoViewIfNeeded();
  const box = await preview.boundingBox();
  assert.ok(box && box.width > 100 && box.height > 70);
  for (const [x,y] of [[.1,.7],[.4,.7],[.12,.45]]) {
    await preview.click({position:{x:Math.round(x*box.width), y:Math.round(y*box.height)}});
  }
}

async function main() {
  const [base, image, leaning] = process.argv.slice(2);
  if (!base || !image) throw Error('Pass a base URL and an image file containing a person');
  const photos = {photo:readFileSync(image)};
  if (leaning) photos.lean = readFileSync(leaning);
  const room = 'side-test-' + randomUUID();
  const roomURL = filename => new URL(filename + '#room=' + room, base).href;
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-renderer-backgrounding',
      '--disable-background-timer-throttling','--autoplay-policy=no-user-gesture-required']});
  const results = {};
  const diagnostics = [];
  try {
    // Independent storage partitions: BroadcastChannel cannot carry data from
    // the helper to the host. The production WebRTC and broker paths must work.
    const main = await browser.newContext({viewport:{width:1280,height:800}});
    const remote = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors = [];
    for (const context of [main,remote]) {
      context.setDefaultTimeout(60000);
      context.on('page', page => page.on('pageerror', e => errors.push(e.message)));
      await context.addInitScript(installProbe, context === remote);
    }
    await remote.route('**/__side-test__/*', route => {
      const photo = photos[new URL(route.request().url()).pathname.split('/').pop()];
      return route.fulfill({body:photo,contentType:photo[0] === 0x89 ? 'image/png':'image/jpeg'});
    });
    const host = await main.newPage(), viewer = await main.newPage(), camera = await remote.newPage();
    diagnostics.push([host,'#side-state,#side-help,#side-cm'], [viewer,'#side-distance-status'],
      [camera,'#side-link-state,#side-quality,#side-help,#side-value']);
    await viewer.goto(roomURL('cooler.html'), {waitUntil:'domcontentloaded'});
    await host.goto(roomURL('twin-control.html?view=workspace'), {waitUntil:'domcontentloaded'});
    await host.locator('#side-invite-start').click();
    await host.locator('#side-link[href]').waitFor({state:'visible'});
    const invitation = new URL(await host.locator('#side-link').getAttribute('href'), base);
    assert.equal(invitation.searchParams.get('view'),'camera');
    assert.equal(new URLSearchParams(invitation.hash.slice(1)).get('room'),room);
    assert.ok(new URLSearchParams(invitation.hash.slice(1)).get('pair'));
    await camera.goto(invitation.href,{waitUntil:'domcontentloaded'});
    await camera.locator('#camera-helper-root #side-start').waitFor({state:'visible'});
    assert.equal(await camera.locator('#cooling-panel,#workspace-panel').count(),0);
    assert.equal(await camera.evaluate(() => sideTest.opens),0);
    await camera.locator('#side-start').click();
    await camera.waitForFunction(() => [...document.querySelectorAll('video')].some(v => v.videoWidth > 0), null, within);
    await setReference(camera,20);
    const capture = await centimeters(camera,'#side-value',3,160);
    const first = await centimeters(host,'#side-cm',capture-1.5,capture+1.5);
    await centimeters(viewer,'#side-distance-status',first-1.5,first+1.5);
    assert.ok(await camera.evaluate(() => sideTest.peers.some(p => p.connectionState === 'connected')));
    assert.ok(await camera.evaluate(() => sideTest.peers.every(p => p.getSenders().every(s => !s.track))));
    assert.ok(await camera.evaluate(() => sideTest.channels.every(c => !c.startsWith('physical-computing-twin.workspace.'))));
    results.firstCm = first;
    if (leaning) {
      await camera.evaluate(() => sideTest.changePhoto('lean'));
      results.leanCm = await centimeters(viewer,'#side-distance-status',2,first-2);
      await camera.evaluate(() => sideTest.changePhoto('photo'));
      await centimeters(viewer,'#side-distance-status',first-1,first+1);
    }

    // The same image geometry, double ruler length = double physical scale.
    await camera.locator('#side-scale-reset').click();
    await unavailable(host,'#side-cm');
    await setReference(camera,40);
    const scaled = await centimeters(host,'#side-cm',first*2-2,first*2+2);
    await centimeters(viewer,'#side-distance-status',scaled-1.5,scaled+1.5);
    results.doubledScaleCm = scaled;

    await camera.evaluate(() => { sideTest.blank = true; });
    await unavailable(host,'#side-cm');
    await unavailable(viewer,'#side-distance-status');
    await camera.evaluate(() => { sideTest.blank = false; });
    await centimeters(viewer,'#side-distance-status',scaled-2,scaled+2);
    results.eyeLossAndRecovery = true;

    await camera.close();
    await unavailable(host,'#side-cm');
    await unavailable(viewer,'#side-distance-status');
    await host.locator('#side-invite-stop').click();
    assert.equal(await viewer.evaluate(() => sideTest.opens),0);
    assert.equal(await host.evaluate(() => sideTest.opens),0);
    assert.deepEqual(errors,[]);
    results.cameraCloseClearsReading = true;
    console.log(JSON.stringify({passed:true,...results,hostAndViewerCameraRequests:0}));
  } catch (error) {
    for (const [page,selector] of diagnostics) {
      if (page.isClosed()) continue;
      const values = await page.locator(selector).allTextContents().catch(() => []);
      if (values.length) console.error(JSON.stringify(values));
    }
    throw error;
  } finally { await browser.close(); }
}

main().catch(error => {
  // Playwright may include the current invitation in its error stack.
  console.error(String(error.stack || error).replace(/pair=[^&#\s"']+/g,'pair=[test invitation]'));
  process.exitCode = 1;
});
