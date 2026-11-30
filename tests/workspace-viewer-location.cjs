// node tests/workspace-viewer-location.cjs http://localhost:8000/
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {chromium} = require('playwright');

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
      window.placeSender.publish({mode:'home'});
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
    await host.evaluate(() => window.placeSender.publish({mode:'home'}));
    await viewer.locator('#human-model[data-place=home][data-room-state=ready]').waitFor({timeout:60000});
    assert.ok(homeRequests.some(path => path.endsWith('room-no-chair.spz')));
    await host.evaluate(() => window.placeSender.publish({mode:'away'}));
    await viewer.locator('#human-model[data-place=away][data-room-state=away]').waitFor();
    assert.deepEqual(errors,[]);
    console.log('Explicit away ignored the replay; both later location changes applied.');
  } finally { await browser.close(); }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
