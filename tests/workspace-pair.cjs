// Browser acceptance test. Serve the repository over HTTP, then run:
// node tests/workspace-pair.cjs http://127.0.0.1:8000/ [--broker] [--mobile]
// Requires Playwright and its Chromium browser. CHROME_PATH can select system Chrome.
// --broker exercises the public demo broker using a unique room and no credentials.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {chromium} = require('playwright');

const base = new URL(process.argv[2]);
const room = 'qa-' + randomUUID();
const broker = process.argv.includes('--broker');
const width = process.argv.includes('--mobile') ? 390 : 1280;
const checks = [];

// Replace only the MSI bridge. The UI, room transport, 3D, and optional MQTT
// path all run normally. Never request access to a host camera or microphone.
function installFixture() {
  const q = window.fixture = {
    angle: 18, imuOnline:true, lid:'open', reference: 12, cpu: 81, gpu: 64, age: 0, seq: 0, ack: null,
    angleReads: 0, sensorRequests: 0, mediaRequests: 0, soundContexts: 0
  };
  const fetchOriginal = window.fetch.bind(window);
  window.fetch = async (input, options = {}) => {
    const url = new URL(input.url ?? String(input), location.href);
    if (url.origin !== 'http://127.0.0.1:47831') return fetchOriginal(input, options);
    q.sensorRequests++;
    const stamp = Date.now() - q.age;
    if (url.pathname === '/lid') return Response.json({state:q.lid, at:stamp});
    if (url.pathname === '/angle') {
      q.angleReads++;
      if (!q.imuOnline) return Response.json({state:'reconnecting', at:stamp});
      return Response.json({state:'connected',device:'pair-fixture',seq:++q.seq,at:stamp,
        angleDeg:q.angle,referenceDeg:q.reference,stable:true,matched:q.angle===q.reference,
        ledOwner:'environment',ledGreen:q.angle===q.reference,ack:q.ack,result:q.ack?'saved':null});
    }
    if (url.pathname === '/angle/reference' && options.method === 'POST') {
      const {action,id} = JSON.parse(options.body);
      if (action !== 'save') throw Error('Unexpected fixture action: ' + action);
      q.reference = q.angle; q.ack = id;
      return Response.json({ok:true});
    }
    if (url.pathname === '/temperatures') {
      return Response.json({cpuAt:stamp,gpuAt:stamp,cpuC:q.cpu,gpuC:q.gpu});
    }
    throw Error('Unexpected local endpoint: ' + url.pathname);
  };
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => {
    q.mediaRequests++;
    throw Error('Camera capture disabled in this test');
  };
  if (window.AudioContext) {
    window.AudioContext = class extends AudioContext {
      constructor(...args) { super(...args); q.soundContexts++; }
    };
  }
}

const timeout = {timeout:30000, polling:100};
async function textIs(page, id, expected) {
  await page.waitForFunction(([id,v]) => document.getElementById(id)?.textContent.trim() === v,
    [id,String(expected)], timeout);
}
async function readyViewer(page) {
  await page.locator('#human-model[data-human-state="ready"][data-room-state="ready"]').waitFor();
}
async function angle(page, deg) { await page.evaluate(v => { fixture.angle = v; }, deg); }
function mark(name, value = true) { checks.push({name,value}); }

// Observe the actual Three.js joint after a draw without replacing its pose.
async function captureHinge(page) {
  await page.evaluate(async () => {
    const THREE = await import('./vendor/three/three.module.js');
    const proto = THREE.Mesh.prototype;
    const before = proto.onBeforeRender;
    proto.onBeforeRender = function(...args) {
      const scene = args[1];
      const hinge = scene.getObjectByName('workstation-lid-hinge');
      if (hinge) {
        window.drawnHinge = hinge;
        window.drawnRotor = scene.getObjectByName('workstation-fan-rotor');
        proto.onBeforeRender = before;
      }
      return before.apply(this,args);
    };
  });
  await page.locator('button[data-view="laptop"]').click();
  await page.waitForFunction(() => !!window.drawnHinge, null, timeout);
}
async function hingeX(page) { return page.evaluate(() => window.drawnHinge.rotation.x); }

async function main() {
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,
    args:['--mute-audio','--use-angle=swiftshader','--enable-unsafe-swiftshader',
      '--disable-background-timer-throttling','--disable-renderer-backgrounding']});
  let ctx;
  try {
    ctx = await browser.newContext({viewport:{width,height:880},reducedMotion:'reduce'});
    ctx.setDefaultTimeout(45000);
    await ctx.addInitScript(installFixture);
    if (!broker) await ctx.routeWebSocket(/broker\.emqx\.io/, socket => socket.close());
    const errors = [];
    ctx.on('page',p => p.on('pageerror',e => errors.push(e.message)));
    const url = (file, key=room) => new URL(file+'#room='+key, base).href;
    const viewer = await ctx.newPage();
    await viewer.goto(url('cooler.html'), {waitUntil:'domcontentloaded'});
    await readyViewer(viewer);
    await textIs(viewer,'angle-current','—');
    assert.equal(await viewer.locator('#inspector #threshold-slider').count(), 1);
    assert.equal(await viewer.locator('#control-link').count(), 0);
    mark('integrated twin starts with sensors idle and the controls available');

    // A bookmarked controller may still publish to the integrated workspace.
    const control = await ctx.newPage();
    await control.goto(url('twin-control.html?view=workspace'), {waitUntil:'domcontentloaded'});
    assert.equal(new URL(control.url()).hash,'#room='+room);
    await control.locator('#angle-tab').click();
    await control.locator('#angle-connect').click();
    await textIs(viewer,'angle-current',18);
    await captureHinge(viewer);
    const initial = await hingeX(viewer);
    await angle(control,-65);
    await textIs(viewer,'angle-current',-65);
    await viewer.waitForFunction(x=>Math.abs(window.drawnHinge.rotation.x-x)>.8,initial,timeout);
    mark('received IMU changes a rendered lid joint', [initial,await hingeX(viewer)]);
    await control.locator('#angle-save').click();
    await viewer.waitForFunction(()=>document.getElementById('angle-reference').textContent.includes('-65'),null,timeout);
    mark('save reference round trip from controller to board fixture to viewer');
    await control.evaluate(()=>{fixture.imuOnline=false;});
    await textIs(viewer,'angle-current','—'); await textIs(viewer,'lid-status','열림');
    const nominal = await hingeX(viewer);
    await control.evaluate(()=>{fixture.lid='closed';});
    await textIs(viewer,'lid-status','닫힘'); await textIs(viewer,'angle-current','—');
    await viewer.waitForFunction(x=>Math.abs(window.drawnHinge.rotation.x-x)>1,nominal,timeout);
    const folded = await hingeX(viewer);
    mark('OS lid fold moves the actual joint even without an IMU reading',[nominal,folded]);
    await control.evaluate(()=>{fixture.lid='open';fixture.imuOnline=true;});
    await textIs(viewer,'lid-status','열림'); await textIs(viewer,'angle-current',-65);
    await angle(control,-165); await textIs(viewer,'angle-current',-165);
    await viewer.waitForFunction(x=>Math.abs(window.drawnHinge.rotation.x-x)<.001,folded,timeout);
    mark('raw IMU angle remains visible while the mesh stops at its deck');

    await control.locator('#cooling-tab').click();
    await control.locator('#sensor-connect').click();
    await textIs(viewer,'cpu-temp',81); await textIs(viewer,'gpu-temp',64);
    await control.evaluate(()=>{fixture.gpu=null;});
    await textIs(viewer,'gpu-temp','—'); await textIs(viewer,'cpu-temp',81);
    await control.evaluate(()=>{fixture.gpu=64;});
    await textIs(viewer,'gpu-temp',64);
    assert.equal(await control.locator('#human-model canvas,#screen-model canvas').count(),0);
    await angle(control,24); await textIs(viewer,'angle-current',24);
    mark('thermal and lid telemetry coexist after control tab change');
    if (broker) {
      await control.locator('[data-duty="65"]').click();
      await textIs(viewer,'fan-duty',65);
      await textIs(control,'applied-value','65%');
      const rotor = await viewer.evaluate(()=>[drawnRotor.rotation.x,drawnRotor.rotation.y,drawnRotor.rotation.z]);
      await viewer.waitForFunction(([x,y,z])=>Math.abs(drawnRotor.rotation.x-x)+
        Math.abs(drawnRotor.rotation.y-y)+Math.abs(drawnRotor.rotation.z-z)>.02,rotor,timeout);
      await control.locator('[data-duty="0"]').click();
      await textIs(viewer,'fan-duty',0);
      mark('public broker acknowledged both virtual fan commands');
    }
    await control.locator('#audio-mute').click();
    await viewer.waitForFunction(()=>document.querySelector('#sound-status').textContent.includes('음소거'),null,timeout);
    mark('sound setting reflected without playing a second audio stream');

    await viewer.reload({waitUntil:'domcontentloaded'}); await readyViewer(viewer);
    await textIs(viewer,'angle-current',24); await textIs(viewer,'cpu-temp',81);
    await viewer.locator('button[data-body-mode="skeleton"]').click();
    await viewer.locator('#human-model[data-body-mode="skeleton"]').waitFor();
    await viewer.locator('button[data-view="front"]').click();
    assert.equal(await viewer.locator('button[data-view="front"]').getAttribute('aria-pressed'),'true');
    mark('reopened observer recovers current room and switches representation and view');
    const overflow = await viewer.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert.ok(overflow<=1,'viewer horizontal overflow: '+overflow);
    const observerAccess = await viewer.evaluate(()=>[fixture.sensorRequests,fixture.mediaRequests,fixture.soundContexts]);
    assert.deepEqual(observerAccess,[0,0,0]);
    await control.evaluate(()=>{fixture.age=60000;});
    await textIs(viewer,'angle-current','—'); await textIs(viewer,'cpu-temp','—');
    mark('stale sources clear while controller is connected');
    await control.evaluate(()=>{fixture.age=0; fixture.angle=13;});
    await textIs(viewer,'angle-current',13);
    await control.close();
    await textIs(viewer,'angle-current','—'); await textIs(viewer,'gpu-temp','—');
    mark('controller close clears receiver');

    const foreign = await ctx.newPage();
    await foreign.goto(url('twin-control.html?view=angle', 'other-'+room),{waitUntil:'domcontentloaded'});
    await foreign.locator('#angle-connect').click();
    await foreign.waitForFunction(()=>document.querySelector('#angle-current').textContent.includes('18'),null,timeout);
    await foreign.waitForFunction(()=>fixture.angleReads>=3,null,timeout);
    await textIs(viewer,'angle-current','—');
    mark('different room is isolated');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({pass:true,width,broker,checks},null,2));
  } catch (error) {
    const pages = await Promise.all((ctx?.pages() ?? []).map(p=>p.evaluate(()=>({
      path:location.pathname, angle:document.querySelector('#angle-current')?.textContent,
      reference:document.querySelector('#angle-reference')?.textContent, lid:document.querySelector('#lid-status, #lid-state')?.textContent,
      cpu:document.querySelector('#cpu-temp')?.textContent, sound:document.querySelector('#sound-status')?.textContent,
      link:document.querySelector('#connection-label, #link-state')?.textContent, stage:document.querySelector('#human-model')?.dataset?.roomState,
      polls:window.fixture?.angleReads})).catch(()=>null)));
    console.error(JSON.stringify({pass:false,width,broker,checks,pages,error:String(error.stack)}));
    process.exitCode=1;
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
