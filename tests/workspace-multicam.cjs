/*
 * Real peer + WebGL acceptance test for the three-camera desk twin.
 * node tests/workspace-multicam.cjs <base-url/> <front-photo> <side-photo> <oblique-photo>
 * Optionally append two independently rendered room views (front, side) to check live registration and loss.
 * Append --offline for a loopback server and in-memory signaling without STUN.
 * Use unrelated-to-the-room photos that each contain one visible person.
 * Three independent storage partitions feed actual browser capture/inference.
 * No camera permission or private room photo is required.
 */
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {chromium} = require('playwright');
const prepareCameraContext = require('./workspace-camera-fixture.cjs');

function installCamera(role) {
  if (window !== window.top || !navigator.mediaDevices) return;
  const state = window.multicamTest = {role, opens:0, blocked:false, peers:[], packets:0, maxPacket:0, observations:0, observationBytes:0};
  state.mapResults = [];
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(url, options) {
      super(url, options);
      if (options?.name === 'room-registration') this.addEventListener('message', ({data})=>{
        state.mapResults.push({localized:Boolean(data.camera),at:Date.now()});
        if(state.mapResults.length>200) state.mapResults.shift();
      });
    }
  };
  const RealPeer = RTCPeerConnection;
  window.RTCPeerConnection = class extends RealPeer {
    constructor(...args) { super(...args); state.peers.push(this); }
  };
  const send = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function (payload) {
    if (state.blocked) return;
    if (typeof payload === 'string') {
      state.packets++;
      const bytes = new TextEncoder().encode(payload).length;
      state.maxPacket = Math.max(state.maxPacket, bytes);
      if (this.label === 'desk-observations') {state.observations++; state.observationBytes += bytes;}
    }
    return send.call(this,payload);
  };
  Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {value:async () => []});
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {value:async constraints => {
    state.opens++;
    if (!constraints.video || constraints.audio || !location.pathname.endsWith('/twin-control.html')) {
      throw Error('Unexpected media request');
    }
    let photo = new Image();
    photo.src = new URL('__multicam_fixture__', location.href);
    await photo.decode();
    const canvas = document.createElement('canvas');
    canvas.width=640; canvas.height=480;
    const ctx=canvas.getContext('2d');
    const person=photo;
    state.useRoom=async enable=>{
      if (enable) {
        const room=new Image();
        room.src=new URL('__multicam_room_fixture__', location.href);
        await room.decode();
        photo=room;
      } else photo=person;
      canvas.width=enable?photo.naturalWidth:640;
      canvas.height=enable?photo.naturalHeight:480;
      draw();
    };
    function draw() {
      const scale = Math.min(canvas.width / photo.naturalWidth, canvas.height / photo.naturalHeight);
      const w=photo.naturalWidth*scale, h=photo.naturalHeight*scale;
      ctx.fillStyle='#5a625e';
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(photo,(canvas.width-w)/2,(canvas.height-h)/2,w,h);
    }
    draw();
    const timer=setInterval(draw,67);
    const stream=canvas.captureStream(15);
    const track=stream.getVideoTracks()[0];
    const stop=track.stop.bind(track);
    track.stop=()=>{clearInterval(timer);stop();};
    state.track=track;
    return stream;
  }});
}

const waitOptions = {timeout:85000,polling:120};
function privacyPaths(paths) {
  return [...new Set(paths.filter(path => path.includes('/assets/desk/') || path.includes('/vendor/spark/')))];
}
async function active(page, count) {
  await page.waitForFunction(count => Number(document.querySelector('#multiview-inputs')?.dataset.visibleCount)===count, count, waitOptions);
}
async function observerCount(page, count) {
  await page.waitForFunction(count=>Number(document.querySelector('#human-model')?.dataset.cameraCount)===count,count,waitOptions);
}
async function collectPeer(page) {
  return page.evaluate(()=>({
    opens:multicamTest.opens,
    livePeers:multicamTest.peers.filter(pc=>pc.connectionState==='connected').length,
    rawMediaTracks:multicamTest.peers.flatMap(pc=>pc.getSenders()).filter(sender=>sender.track).length,
    packets:multicamTest.packets, maxPacket:multicamTest.maxPacket, observations:multicamTest.observations,
    meanObservationBytes:multicamTest.observations ? Math.round(multicamTest.observationBytes/multicamTest.observations) : null
  }));
}
async function samplePerformance(host, roles) {
  return host.evaluate(async roles => {
    const display=document.querySelector('#multiview-inputs');
    const ms=Object.fromEntries(roles.map(r=>[r,[]]));
    const counts=Object.fromEntries(roles.map(r=>[r,Number(display.dataset[r+'Frames']||0)]));
    const last={...counts};
    // Count accepted camera observations, not DOM animation ticks. Each role's
    // last inference time is supplied by the device that executed the detector.
    const monitor=new MutationObserver(()=>{
      for(const role of roles) {
        const frames=Number(display.dataset[role+'Frames']);
        const time=Number(display.dataset[role+'Ms']);
        if(frames>last[role] && Number.isFinite(time) && time>=0) ms[role].push(time);
        if(Number.isFinite(frames)) last[role]=frames;
      }
    });
    monitor.observe(display,{attributes:true});
    const start=performance.now();
    await new Promise(resolve=>setTimeout(resolve,8000));
    const seconds=(performance.now()-start)/1000;
    monitor.disconnect();
    return Object.fromEntries(roles.map(r=>{
      const measured=ms[r].sort((a,b)=>a-b);
      const quantile=q=>measured.length?+measured[Math.floor((measured.length-1)*q)].toFixed(1):null;
      const n=last[r]-counts[r];
      return [r,{seconds:+seconds.toFixed(2),observations:n,hz:+(n/seconds).toFixed(1),
        inferenceSamples:measured.length,inferenceMsP50:quantile(.5),inferenceMsP95:quantile(.95)}];
    }));
  },roles);
}
async function main() {
  const offline = process.argv.includes('--offline');
  const [base,...photos]=process.argv.slice(2).filter(arg=>arg!=='--offline');
  if (!base||![3,5].includes(photos.length)) throw Error('Supply 3 people images, plus optionally 2 independent map holdout views.');
  const roles=['front','side','oblique'];
  const room='multi-'+randomUUID();
  const url=(file,query)=>new URL(file+'?'+new URLSearchParams(query)+'#room='+room,base).href;
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:[
    '--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-renderer-backgrounding',
    '--disable-background-timer-throttling','--disable-backgrounding-occluded-windows',
    '--autoplay-policy=no-user-gesture-required'
  ]});
  const contexts={}, pages={}, paths={}, workers={}, errors=[];
  const results={offline};
  try {
    for (const [i,role] of roles.entries()) {
      const context=contexts[role]=await browser.newContext({viewport:i===1?{width:390,height:844}:{width:1280,height:850},isMobile:i===1});
      await prepareCameraContext(context,base,offline);
      context.setDefaultTimeout(85000);
      const bytes=readFileSync(photos[i]);
      await context.route('**/__multicam_fixture__',route=>route.fulfill({body:bytes,contentType:bytes[0]===0x89?'image/png':'image/jpeg'}));
      if (photos[i+3]) {
        const holdout=readFileSync(photos[i+3]);
        await context.route('**/__multicam_room_fixture__',route=>route.fulfill({body:holdout,contentType:'image/png'}));
      }
      await context.addInitScript(installCamera,role);
      context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)));
      const page=pages[role]=await context.newPage();
      paths[role]=[]; workers[role]=[];
      page.on('request',req=>paths[role].push(new URL(req.url()).pathname));
      page.on('worker',worker=>workers[role].push(new URL(worker.url()).pathname));
    }
    const host=pages.front, side=pages.side, oblique=pages.oblique;
    const viewer=pages.viewer=await contexts.front.newPage();
    paths.viewer=[];
    viewer.on('request',req=>paths.viewer.push(new URL(req.url()).pathname));
    await viewer.goto(url('cooler.html',{place:'away'}),{waitUntil:'domcontentloaded'});
    await viewer.locator('#human-model[data-place="away"][data-room-state="away"] canvas').waitFor();
    await host.goto(url('twin-control.html',{view:'workspace',place:'away'}),{waitUntil:'domcontentloaded'});
    await host.locator('input[name="workspace-place"][value="away"]').waitFor({state:'attached'});
    await host.waitForFunction(()=>document.querySelector('input[name="workspace-place"][value="away"]')?.checked,null,waitOptions);
    await host.evaluate(async room=>{
      const {createWorkspaceReceiver}=await import('./workspace-sync.mjs');
      window.multicamSamples=[];
      window.qaReceiver=createWorkspaceReceiver(room,(group,data)=>{
        if(group==='multiview' && data) {
          multicamSamples.push({...data,receivedAt:Date.now()});
          if(multicamSamples.length>800) multicamSamples.shift();
        }
      });
    },room);
    async function invite(role) {
      await host.locator('#'+role+'-invite-start').click();
      const link=host.locator('#'+role+'-link[href]');
      await link.waitFor({state:'attached'});
      const invitation=new URL(await link.getAttribute('href'),base);
      assert.equal(invitation.searchParams.get('view'),'camera');
      assert.equal(new URLSearchParams(invitation.hash.slice(1)).get('room'),room);
      return invitation.href;
    }
    const invitations={side:await invite('side'),oblique:await invite('oblique')};
    assert.notEqual(new URLSearchParams(new URL(invitations.side).hash.slice(1)).get('pair'),new URLSearchParams(new URL(invitations.oblique).hash.slice(1)).get('pair'));
    async function join(page,href) {
      await page.goto(href,{waitUntil:'domcontentloaded'});
      const start=page.locator('#camera-helper-root #side-start');
      await start.waitFor();
      assert.equal(await page.evaluate(()=>multicamTest.opens),0);
      await start.click();
    }
    await Promise.all([
      host.locator('[data-vision="start"]').click(),
      join(side,invitations.side),
      join(oblique,invitations.oblique)
    ]);
    if(process.env.QA_TRACE) console.error('All three camera start buttons clicked.');
    await Promise.all([active(host,3), observerCount(viewer,3)]);
    await host.waitForFunction(()=>multicamSamples.some(s=>s.observed===3 && s.paired>0 && s.coverage>0),null,waitOptions);
    const snapshot=await host.evaluate(()=>multicamSamples.filter(s=>s.observed===3&&s.paired>0).at(-1));
    assert.deepEqual([...snapshot.slots].sort(),[...roles].sort());
    assert.equal(snapshot.localized,0);
    assert.equal(snapshot.joints.length,0);
    results.away={slots:snapshot.slots,coverage:snapshot.coverage,paired:snapshot.paired,localized:snapshot.localized,worldJoints:snapshot.joints.length};
    for(const [name,accessed] of Object.entries(paths)) assert.deepEqual(privacyPaths(accessed),[],name+' fetched home data in away mode');
    results.freshAwayHomeAssetRequests=0;
    for (const [name,started] of Object.entries(workers)) {
      assert.ok(!started.some(path=>path.endsWith('/workspace-map-worker.mjs')),name+' started map matching outside');
    }
    assert.equal(await viewer.evaluate(()=>multicamTest.opens),0);
    const peerResults={};
    for(const role of roles) peerResults[role]=await collectPeer(pages[role]);
    assert.equal(peerResults.front.livePeers,2);
    for(const role of ['side','oblique']) {
      assert.equal(peerResults[role].livePeers,1);
      assert.ok(peerResults[role].packets>0);
      assert.ok(peerResults[role].observations>0 && peerResults[role].meanObservationBytes>0);
    }
    for(const row of Object.values(peerResults)) {
      assert.equal(row.rawMediaTracks,0);
      assert.equal(row.opens,1);
    }
    results.peers=peerResults; results.workers=workers;
    results.performance=await samplePerformance(host,roles);
    for(const role of roles) assert.ok(results.performance[role].observations>0,role+' stopped during the concurrent sample');
    results.timing=await host.evaluate(roles=>{
      const rows=multicamSamples.filter(s=>s.mode==='away'&&s.observed===3&&s.receivedAt>=Date.now()-8200);
      const ids=new Set(), clock={}, ages={}, engines={};
      for(const role of roles) {clock[role]=[]; ages[role]=[]; engines[role]=new Set();}
      for(const row of rows) for(const role of roles) {
        const stat=row.sourceStats?.[role];
        if(!stat || !Number.isFinite(stat.capturedAt)) continue;
        const id=role+':'+stat.capturedAt;
        if(ids.has(id)) continue;
        ids.add(id);
        if(stat.engine) engines[role].add(stat.engine);
        ages[role].push(row.receivedAt-stat.capturedAt);
        if(Number.isFinite(stat.clockUncertaintyMs)) clock[role].push(stat.clockUncertaintyMs);
      }
      function summarize(values,q) {
        return values.length?Math.round(values.sort((a,b)=>a-b)[Math.floor((values.length-1)*q)]):null;
      }
      return Object.fromEntries(roles.map(role=>[role,{engines:[...engines[role]],fusionEngine:rows.at(-1)?.fusionEngine,
        fusionObservedSamples:ages[role].length,captureToRoomReceiptMsP50:summarize(ages[role],.5),
        captureToRoomReceiptMsP95:summarize(ages[role],.95),clockUncertaintyMsP95:summarize(clock[role],.95)}]));
    },roles);

    await side.evaluate(()=>{multicamTest.blocked=true;});
    await Promise.all([active(host,2),observerCount(viewer,2)]);
    await host.waitForFunction(()=>multicamSamples.at(-1)?.slots.join(',').includes('oblique')&&!multicamSamples.at(-1)?.slots.includes('side'),null,waitOptions);
    await side.evaluate(()=>{multicamTest.blocked=false;});
    await active(host,3);
    results.silentSideClearedAndRecovered=true;

    await host.locator('input[name="workspace-place"][value="home"]').check();
    await viewer.locator('#human-model[data-place="home"][data-room-state="ready"]').waitFor();
    await host.waitForFunction(()=>multicamSamples.some(s=>s.mode==='home' && s.observed===3),null,waitOptions);
    assert.ok(privacyPaths(paths.viewer).some(path=>path.endsWith('.spz')),'home scan not requested');
    await Promise.all(roles.map(role=>pages[role].waitForFunction(()=>multicamTest.mapResults.length>=4,null,waitOptions)));
    for (const role of roles) assert.ok(await pages[role].evaluate(()=>multicamTest.mapResults.every(s=>!s.localized)));
    const latest=await host.evaluate(()=>multicamSamples.filter(s=>s.mode==='home'&&s.observed===3).at(-1));
    assert.equal(latest.localized,0,'independent person fixture falsely localized to private home');
    assert.equal(latest.joints.length,0);
    results.unrelatedHomeFramesWorldJoints=0;
    if (photos.length===5) {
      const mapped=[host,side];
      await Promise.all(mapped.map(page=>page.evaluate(()=>multicamTest.useRoom(true))));
      await Promise.all(mapped.map(page=>page.waitForFunction(()=>multicamTest.mapResults.at(-1)?.localized,null,waitOptions)));
      const matchedAt=Date.now();
      await Promise.all(mapped.map(page=>page.evaluate(()=>multicamTest.useRoom(false))));
      await Promise.all(mapped.map(page=>page.waitForFunction(after=>{const r=multicamTest.mapResults.at(-1);return r&&r.at>after+2000&&!r.localized;},matchedAt,waitOptions)));
      await active(host,3);
      results.independentRenderedRoomViewsMatchedThenLost=2;
    }

    await oblique.close();
    await Promise.all([active(host,2),observerCount(viewer,2)]);
    const replacement=pages.oblique=await contexts.oblique.newPage();
    await join(replacement,invitations.oblique);
    await Promise.all([active(host,3),observerCount(viewer,3)]);
    results.independentObliqueCloseAndRejoin=true;
    await host.locator('input[name="workspace-place"][value="away"]').check();
    await viewer.locator('#human-model[data-place="away"][data-room-state="away"]').waitFor();
    await active(host,3);
    const activeModes=await host.evaluate(()=>multicamSamples.at(-1)?.mode);
    assert.equal(activeModes,'away');
    results.modeChangeKeepsAllInputs=true;
    await host.locator('#side-invite-stop').click();
    await host.locator('#oblique-invite-stop').click();
    await active(host,1);
    results.frontOnlyPerformance=await samplePerformance(host,['front']);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({passed:true, ...results},null,2));
  } catch(error) {
    for(const [name,p] of Object.entries(pages)) {
      if(p.isClosed()) continue;
      const status=await p.evaluate(()=>({
        text:[...document.querySelectorAll('#multiview-inputs,#multiview-status,#map-tracking-status,#side-state,#oblique-state,#side-quality,#side-link-state,#viewer-map-status,#side-help')]
          .map(el=>[el.id,el.textContent,el.dataset]),
        engine:document.getElementById('human-model')?.dataset,
        map:window.multicamTest?.mapResults?.slice(-4),
        latest:window.multicamSamples?.slice(-1).map(({joints,...s})=>({...s,joints:joints.length}))
      })).catch(()=>null);
      console.error(JSON.stringify({name,status}));
    }
    console.error(JSON.stringify({errors,workers,homeAssets:Object.fromEntries(Object.entries(paths).map(([key,value])=>[key,privacyPaths(value)]))}));
    throw error;
  } finally {await browser.close();}
}
main().catch(error=>{console.error(String(error.stack||error).replace(/pair=[^&#\s"']+/g,'pair=[private]'));process.exitCode=1;});
