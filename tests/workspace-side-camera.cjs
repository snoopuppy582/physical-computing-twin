// Usage: node tests/workspace-side-camera.cjs <base-url/> <profile-photo> [head-forward-photo] [--offline]
// --offline uses a loopback server and in-memory signaling without STUN.
// Requires Playwright and Chromium. By default, signaling uses the public
// broker. CHROME_PATH may select an installed Chrome. Supply an
// image containing a clear eye and shoulder. No physical camera is opened.
// The optional second frame shows the same person's head farther forward
// relative to their shoulder, at the same camera angle. Pixels stay in the helper.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {chromium} = require('playwright');
const prepareCameraContext = require('./workspace-camera-fixture.cjs');

function installProbe(isCamera) {
  if (window !== window.top || !navigator.mediaDevices) return;
  const probe = window.sideTest = {opens:0, blank:false, interruptData:false, channels:[], peers:[]};
  const Channel = window.BroadcastChannel;
  window.BroadcastChannel = class extends Channel {
    constructor(name) { super(name); probe.channels.push(name); }
  };
  const Peer = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Peer {
    constructor(...parameters) { super(...parameters); probe.peers.push(this); }
  };
  if (isCamera) {
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function(data) {
      // Simulate a silent sender only during the stale-data case.
      if (!probe.interruptData) return send.call(this, data);
    };
  }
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
async function shows(page, selector, expected) {
  await page.waitForFunction(({selector,expected}) =>
    document.querySelector(selector)?.textContent.trim() === expected, {selector,expected}, within);
}

async function main() {
  const offline = process.argv.includes('--offline');
  const [base, image, leaning] = process.argv.slice(2).filter(arg=>arg!=='--offline');
  if (!base || !image) throw Error('Pass a base URL and an image file containing a person');
  const photos = {photo:readFileSync(image)};
  if (leaning) photos.lean = readFileSync(leaning);
  const room = 'side-test-' + randomUUID();
  const roomURL = filename => new URL(filename + '#room=' + room, base).href;
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-renderer-backgrounding',
      '--disable-background-timer-throttling','--autoplay-policy=no-user-gesture-required']});
  const results = {offline};
  const diagnostics = [];
  try {
    // Independent storage partitions: BroadcastChannel cannot carry data from
    // the helper to the host. The production WebRTC and broker paths must work.
    const main = await browser.newContext({viewport:{width:1280,height:800}});
    const remote = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors = [];
    for (const context of [main,remote]) {
      await prepareCameraContext(context,base,offline);
      context.setDefaultTimeout(60000);
      context.on('page', page => page.on('pageerror', e => errors.push(e.message)));
      await context.addInitScript(installProbe, context === remote);
    }
    await remote.route('**/__side-test__/*', route => {
      const photo = photos[new URL(route.request().url()).pathname.split('/').pop()];
      return route.fulfill({body:photo,contentType:photo[0] === 0x89 ? 'image/png':'image/jpeg'});
    });
    const host = await main.newPage(), viewer = await main.newPage(), camera = await remote.newPage();
    diagnostics.push([host,'#side-state,#side-help,#side-posture-value'], [viewer,'#side-posture-status'],
      [camera,'#side-link-state,#side-quality,#side-help,#side-value']);
    if (offline) {
      for (const entry of [roomURL('cooler.html?desktop=1&place=away&view=workspace'),
        'https://snoopuppy582.github.io/physical-computing-twin/cooler.html?place=away&view=workspace#room=' + room]) {
        await host.goto(entry, {waitUntil:'domcontentloaded'});
        await host.locator('.multi-tools > summary').click();
        await shows(host, '#map-tracking-status', '사용 안 함');
        await host.locator('#side-invite-start').click();
        await host.locator('#side-qr').waitFor({state:'visible'});
        const url = new URL(await host.locator('#side-link').getAttribute('href'));
        assert.equal(url.origin + url.pathname, 'https://snoopuppy582.github.io/physical-computing-twin/twin-control.html');
        assert.equal(url.searchParams.get('place'),'away');
        assert.equal(url.searchParams.get('view'),'camera');
        assert.equal(new URLSearchParams(url.hash.slice(1)).get('slot'),'side');
        assert.equal(await host.evaluate(() => sideTest.opens),0);
        await host.locator('#side-invite-stop').click();
      }
      results.loopbackAndPagesQR = true;
    }
    await viewer.goto(roomURL('cooler.html?place=away'), {waitUntil:'domcontentloaded'});
    await host.goto(roomURL('twin-control.html?view=workspace&place=away'), {waitUntil:'domcontentloaded'});
    await host.locator('#side-invite-start').click();
    await host.locator('#side-link[href]').waitFor({state:'visible'});
    const invitation = new URL(await host.locator('#side-link').getAttribute('href'), base);
    assert.equal(invitation.searchParams.get('view'),'camera');
    assert.equal(invitation.searchParams.get('place'),'away');
    if (offline) assert.equal(invitation.origin, 'https://snoopuppy582.github.io');
    assert.equal(new URLSearchParams(invitation.hash.slice(1)).get('room'),room);
    assert.ok(new URLSearchParams(invitation.hash.slice(1)).get('pair'));
    await camera.goto(invitation.href,{waitUntil:'domcontentloaded'});
    await camera.locator('#camera-helper-root #side-start').waitFor({state:'visible'});
    assert.equal(await camera.locator('#cooling-panel,#workspace-panel').count(),0);
    assert.equal(await camera.evaluate(() => sideTest.opens),0);
    await camera.locator('#side-start').click();
    await camera.waitForFunction(() => [...document.querySelectorAll('video')].some(v => v.videoWidth > 0), null, within);
    const hostResult = '#side-posture-value', viewerResult = '#side-posture-status';
    const baseline = '기준과 비슷', forward = '앞으로 이동', missing = '—';
    const showBoth = state => Promise.all([shows(host,hostResult,state), shows(viewer,viewerResult,state)]);
    const showAll = state => Promise.all([shows(camera,'#side-value',state), showBoth(state)]);
    await showAll(baseline);
    await shows(viewer,'#pose-status','측면 자세 관측 중');
    assert.equal(await camera.locator('input,#side-scale-reset,#side-screen-reset,button#side-preview').count(),0);
    assert.doesNotMatch(await camera.locator('#camera-helper-root').innerText(), /눈금|줄자|\bcm\b|측정점/);
    assert.ok(await camera.evaluate(() => sideTest.peers.some(p => p.connectionState === 'connected')));
    assert.ok(await camera.evaluate(() => sideTest.peers.every(p => p.getSenders().every(s => !s.track))));
    assert.ok(await camera.evaluate(() => sideTest.channels.every(c => !c.startsWith('physical-computing-twin.workspace.'))));
    results.baselineWithoutCalibrationClicks = true;
    if (leaning) {
      await camera.evaluate(() => sideTest.changePhoto('lean'));
      await showAll(forward);
      await camera.evaluate(() => sideTest.changePhoto('photo'));
      await showAll(baseline);
      results.forwardAndReturn = true;
    }
    await camera.evaluate(() => { sideTest.blank = true; });
    await showAll(missing);
    await camera.evaluate(() => { sideTest.blank = false; });
    await showAll(baseline);
    results.poseLossAndRecovery = true;
    await camera.evaluate(() => { sideTest.interruptData = true; });
    await showBoth(missing);
    await shows(viewer,'#pose-status','기본 착석 자세');
    await camera.evaluate(() => { sideTest.interruptData = false; });
    await showAll(baseline);
    await shows(viewer,'#pose-status','측면 자세 관측 중');
    results.staleAndRecovery = true;

    await camera.close();
    await showBoth(missing);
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
