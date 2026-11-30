// node tests/workspace-viewer-location.cjs http://localhost:8000/
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {chromium} = require('playwright');

async function verifyPosture(viewer, host) {
  const waitForRegions = (back, neck, wrist) => viewer.waitForFunction(expected =>
    ['back','neck','wrist'].every((region, index) =>
      document.querySelector(`#viewer-ergonomics [data-region="${region}"]`)?.dataset.state === expected[index]),
    [back, neck, wrist]);

  await host.evaluate(() => {
    const at = Date.now(), context = {mode:'away', sceneEpoch:'away-2'};
    window.sideSender.publish({...context, at, quality:'tracking', posture:'baseline',
      torsoQuality:'tracking', torsoPosture:'forward'});
    window.poseSender.publish({active:true, hand:'right', metrics:{...context, observedAt:at,
      wristHand:'right', wristAlignment:'bent'}}, {ttlMs:0});
  });
  await waitForRegions('forward','baseline','bent');
  // A new session in the same place must not inherit the last camera readings.
  await host.evaluate(() => window.placeSender.publish({mode:'away',sceneEpoch:'away-3'}));
  await waitForRegions('waiting','waiting','waiting');
  await host.evaluate(() => {
    const at = Date.now(), context = {mode:'away', sceneEpoch:'away-3'};
    window.sideSender.publish({...context, at, quality:'no-pose', posture:null,
      torsoQuality:'acquiring', torsoPosture:null});
    window.poseSender.publish({active:true, hand:'left', metrics:{...context, observedAt:at,
      wristHand:'right', wristAlignment:'aligned'}}, {ttlMs:0});
  });
  await waitForRegions('acquiring','unseen','unseen');
  await host.evaluate(() => {
    const at = Date.now(), context = {mode:'away', sceneEpoch:'away-3'};
    window.sideSender.publish({...context, at:at-4000, quality:'tracking', posture:'forward',
      torsoQuality:'tracking', torsoPosture:'forward'});
    window.poseSender.publish({active:true, hand:'left', metrics:{...context, observedAt:at,
      wristHand:'left', wristAlignment:'aligned'}}, {ttlMs:0});
  });
  await waitForRegions('waiting','waiting','aligned');
  await waitForRegions('waiting','waiting','waiting');
}

async function verify() {
  const base = new URL(process.argv[2] || 'http://localhost:8000/');
  const room = 'test-place-' + randomUUID();
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try {
    const context = await browser.newContext();
    const host = await context.newPage();
    await host.route('**/viewer-test-host',route => route.fulfill({contentType:'text/html',body:'<!doctype html>'}));
    await host.goto(new URL('viewer-test-host',base).href);
    await host.evaluate(async room => {
      const {createWorkspaceSender} = await import('./workspace-sync.mjs');
      window.placeSender = createWorkspaceSender(room,'location');
      window.sideSender = createWorkspaceSender(room,'side-posture');
      window.poseSender = createWorkspaceSender(room,'pose');
      window.placeSender.publish({mode:'home',sceneEpoch:'home-1'});
    }, room);
    const viewer = await context.newPage();
    const homeRequests = [], errors = [];
    viewer.on('pageerror',e => errors.push(e.message));
    viewer.on('request',request => {
      const path = new URL(request.url()).pathname;
      if (/\/assets\/desk\/|\/vendor\/spark\/|\/workspace-room\.mjs$/.test(path)) homeRequests.push(path);
    });
    const url = new URL('cooler.html?place=away',base);
    url.hash = 'room=' + room;
    await viewer.goto(url.href,{waitUntil:'domcontentloaded'});
    // The control has responded to the read request with its older state.
    await viewer.locator('#link-state[data-live=true]').waitFor();
    await viewer.locator('#human-model[data-place=away][data-room-state=away][data-human-state=ready]').waitFor();
    assert.deepEqual(homeRequests,[]);
    await host.evaluate(() => window.placeSender.publish({mode:'home',sceneEpoch:'home-2'}));
    await viewer.locator('#human-model[data-place=home][data-room-state=ready]').waitFor({timeout:60000});
    assert.ok(homeRequests.some(path => path.endsWith('room-no-chair.spz')));
    await host.evaluate(() => window.placeSender.publish({mode:'away',sceneEpoch:'away-2'}));
    await viewer.locator('#human-model[data-place=away][data-room-state=away]').waitFor();
    await verifyPosture(viewer, host);
    assert.deepEqual(errors,[]);
    console.log('Location changes, independent posture readings, session boundaries and sample expiry passed.');
  } finally { await browser.close(); }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
